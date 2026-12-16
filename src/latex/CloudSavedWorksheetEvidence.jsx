import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { previewSavedWorksheetEvidence, readSavedWorksheetEvidence, revokeSavedWorksheetEvidence,
  savedWorksheetEvidenceAction, savedWorksheetMaxColumns, savedWorksheetMaxRows, savedWorksheetRange,
  shareSavedWorksheetEvidence } from './accountCloudWorksheetEvidence.js';
import { newId, projectMaps } from './project.js';
import { WorksheetCells } from './SavedWorksheetCells.jsx';
import { isSavedWorksheetEvidencePath, maxSavedWorksheetEvidenceBytes, savedWorksheetProjectEditors } from './savedWorksheetEvidence.js';

const scopeLost = error => [401, 403].includes(error.status) || error.code === 'review-session-changed';
const sourceChanged = error => ['revision-conflict', 'mcp-file-visibility-conflict', 'cloud-evidence-source-changed',
  'review-source-unavailable'].includes(error.code);
const unconfirmed = error => !error.status || [408, 429].includes(error.status) || error.status >= 500 && error.status !== 507;
const stale = () => Object.assign(new Error('The saved worksheet changed.'), { code: 'revision-conflict' });

function WorksheetSummary({ record }) {
  const { t, formatNumber } = useLanguage();
  return <ul className="latex-cloud-task-instructions">
    <li><bdi>{record.path}</bdi></li>
    <li><bdi>{record.sheet.name}</bdi> · <bdi dir="ltr">{record.range}</bdi></li>
    <li>{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(record.revision) })}</li>
    <li>{t('关联批注线程 {id}', 'Linked review thread {id}', { id: formatNumber(record.threadId) })}</li>
  </ul>;
}

function worksheetProblem(error, t) {
  if (error.code === 'project-recovery-read-only') return accountQuotaMessage(error.code, t);
  if (sourceChanged(error)) return t('已保存的文件发生了变化。请刷新并重新预览。', 'The saved file changed. Refresh and preview it again.');
  if (error.code === 'cloud-evidence-limit') return t('此任务的证据共享已达到限额。', 'Evidence sharing for this task reached a limit.');
  if (['cloud-evidence-size', 'worksheet-evidence-size'].includes(error.code)) return t('工作簿或选中的单元格超出共享限制。',
    'The workbook or selected cells exceed the sharing limits.');
  if (['cloud-evidence-input', 'worksheet-evidence-input'].includes(error.code)) {
    return t('请检查工作表和范围后重试。', 'Check the worksheet and range, then try again.');
  }
  if (error.code === 'cloud-evidence-missing') return t('无法共享此工作簿。请核对文件的 AI 访问权限。',
    'This workbook is unavailable to share. Check its AI file access.');
  return t('无法确认此已保存文件的证据操作。', 'Could not confirm this saved file evidence action.');
}

export function CloudSavedWorksheetEvidence({ projectId, task, owner, checkpoint, mayShare, revision, doc, readSavedBinary, Actor, checkSession, onHasShared,
  worksheetHandoff, entryHeading }) {
  const { t, formatNumber } = useLanguage();
  const fieldId = useId();
  const workbookLabel = fieldId + '-workbook';
  const threadLabel = fieldId + '-thread';
  const sheetLabel = fieldId + '-sheet';
  const rangeLabel = fieldId + '-range';
  const rangeDetails = fieldId + '-range-details';
  const threadKey = task.threadIds.join(',');
  const scope = useMemo(() => ({ projectId, task: { id: task.id, threadIds: threadKey ? threadKey.split(',').map(Number) : [] },
    checkpointOwner: owner }), [projectId, task.id, threadKey, owner]);
  const enteringFromSelection = Boolean(worksheetHandoff);
  const threadChoices = worksheetHandoff ? task.threadIds.filter(id => id === worksheetHandoff.threadId) : task.threadIds;
  const [listing, setListing] = useState(null);
  const [generation, setGeneration] = useState(0);
  const [open, setOpen] = useState(enteringFromSelection);
  const [selection, setSelection] = useState(() => ({ path: '', thread: threadChoices.length === 1 ? String(threadChoices[0]) : '', sheet: '', range: '' }));
  const [preparedWorkbook, setWorkbook] = useState(null);
  const [preparedRange, setPreview] = useState(null);
  const [pending, setPending] = useState(null);
  const [revokeId, setRevokeId] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [sheetFocus, focusSheet] = useFocusRequest();
  const [previewFocus, focusPreview] = useFocusRequest();
  const [statusFocus, focusStatus] = useFocusRequest({ preventScroll: true });
  const workbookField = useRef(null);
  const summary = useRef(null);
  const focusedEntry = useRef(false);
  const active = useRef(null);
  const current = useRef(null);
  const head = listing?.savedHead;
  const canPrepare = Boolean(mayShare && readSavedBinary && head && head.revision === revision);
  const paths = canPrepare && doc ? [...projectMaps(doc).files.keys()].filter(path =>
    isSavedWorksheetEvidencePath(path) && readSavedBinary(path, revision)).sort() : [];
  const threadId = Number(selection.thread);
  const target = paths.includes(selection.path) && threadChoices.includes(threadId) ? {
    threadId, path: selection.path, revision, snapshotId: head.snapshotId, epoch: listing.epoch,
  } : null;
  current.current = { scope, open, target, selection, readSavedBinary, checkSession, worksheetHandoff };

  function sameSession(capability) {
    const handoff = current.current.worksheetHandoff;
    return Boolean(owner) && capability?.checkpointOwner === owner && checkpoint.getCapability() === capability && !checkpoint.hasSessionChanged() &&
      (!handoff || handoff.isCurrent());
  }
  function sameFile(prepared) {
    const state = current.current;
    const chosen = state.target;
    const prior = prepared?.target;
    return Boolean(state.open && prepared && state.scope === prepared.scope && sameSession(prepared.capability) && chosen &&
      chosen.revision === prior.revision && chosen.snapshotId === prior.snapshotId && chosen.epoch === prior.epoch &&
      chosen.path === prior.path && chosen.threadId === prior.threadId &&
      state.readSavedBinary(prior.path, prior.revision) === prepared.binary);
  }
  function sameRange(prepared) {
    const draft = current.current.selection;
    return sameFile(prepared) && draft.sheet === String(prepared.data.sheet.index) && draft.range === prepared.input &&
      draft.audience === prepared.data.audience;
  }

  const workbook = sameFile(preparedWorkbook) ? preparedWorkbook : null;
  const preview = sameRange(preparedRange) ? preparedRange : null;
  const sheet = workbook?.data.sheets.find(({ index }) => String(index) === selection.sheet);
  const range = savedWorksheetRange(selection.range);
  const workbookTooLarge = target && readSavedBinary(target.path, target.revision)?.byteLength > maxSavedWorksheetEvidenceBytes;
  const locked = busy === 'share' || busy === 'revoke' || Boolean(preview && pending);
  const refresh = () => setGeneration(value => value + 1);

  useEffect(() => {
    const capability = checkpoint.getCapability();
    if (!sameSession(capability)) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readSavedWorksheetEvidence(scope, { signal }).then(result => {
      if (!signal.aborted && sameSession(capability)) setListing(result);
    }, failure => {
      if (signal.aborted || !sameSession(capability)) return;
      if (failure.status === 404 || scopeLost(failure)) {
        setListing(null);
        if (enteringFromSelection) setError(failure);
        if (scopeLost(failure)) current.current.checkSession?.();
      } else setError(failure);
    });
    return () => controller.abort();
  }, [scope, checkpoint, owner, revision, generation, enteringFromSelection]);

  useLayoutEffect(() => {
    const heading = entryHeading?.current;
    if (!listing || !open || focusedEntry.current || !heading) return;
    focusedEntry.current = true;
    if (heading.ownerDocument.activeElement === heading) (workbookField.current ?? summary.current)?.focus();
  }, [entryHeading, listing, open]);

  useEffect(() => checkpoint.subscribeAiTaskChange?.(id => {
    if (id === task.id) refresh();
  }), [checkpoint, task.id]);

  const hasShared = Boolean(listing?.attachments.length);
  useEffect(() => {
    onHasShared?.(hasShared);
    return () => onHasShared?.(false);
  }, [onHasShared, hasShared]);

  function stop() {
    active.current?.abort();
    active.current = null;
    setBusy('');
  }
  function clearAudience() {
    setSelection(prior => prior.audience ? { ...prior, audience: undefined } : prior);
  }
  useEffect(() => {
    stop();
    clearAudience();
    setWorkbook(null);
    setPreview(null);
    setPending(null);
    setRevokeId(null);
    return () => active.current?.abort();
  }, [scope, checkpoint, revision]);

  function choose(field, value) {
    if (locked) return;
    stop();
    const workbookChanged = field === 'path' || field === 'thread';
    setSelection(prior => ({ ...prior, audience: undefined, [field]: value, ...(workbookChanged && { sheet: '', range: '' }) }));
    if (workbookChanged) setWorkbook(null);
    setPreview(null);
    setPending(null);
    setError(null);
    setNotice(null);
  }

  async function run(kind, action) {
    const capability = checkpoint.getCapability();
    if (!open || active.current || !sameSession(capability)) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(kind);
    setError(null);
    setNotice(null);
    try { await action(signal, capability); }
    catch (failure) {
      if (signal.aborted || !sameSession(capability)) return;
      setError(failure);
      if (scopeLost(failure)) {
        setListing(null);
        current.current.checkSession?.();
      }
      if (sourceChanged(failure) || scopeLost(failure)) {
        clearAudience();
        setWorkbook(null);
        setPreview(null);
        setPending(null);
        refresh();
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy('');
      }
    }
  }

  function prepare(event) {
    event.preventDefault();
    if (!target || locked || workbookTooLarge || workbook && (!sheet || !range)) return;
    const binary = readSavedBinary(target.path, target.revision);
    const { range: input, audience } = selection;
    if (!binary) return;
    const request = workbook ? { ...target, sheetIndex: sheet.index, range, ...(audience && { audience }) } : target;
    void run('preview', async (signal, capability) => {
      const data = await previewSavedWorksheetEvidence(scope, request, { signal });
      if (signal.aborted) return;
      const prepared = { scope, target, binary, capability, data, input };
      if (!sameFile(prepared) || (workbook && (data.sha256 !== workbook.data.sha256 || data.sheet.name !== sheet.name ||
          !sameRange(prepared)))) throw stale();
      if (!workbook) {
        if (!data.sheets.length) throw Object.assign(new Error('No available worksheets.'), { code: 'cloud-evidence-missing' });
        setWorkbook(prepared);
        setSelection(prior => ({ ...prior, sheet: data.sheets.length === 1 ? String(data.sheets[0].index) : '' }));
        focusSheet();
      } else {
        setPending(null);
        setPreview(prepared);
        focusPreview();
      }
    });
  }

  function share() {
    if (!preview || !sameRange(preview)) return;
    const operation = pending ?? { id: newId(), body: JSON.stringify(savedWorksheetEvidenceAction(preview.data)) };
    void run('share', async signal => {
      setPending(operation);
      try {
        const receipt = await shareSavedWorksheetEvidence(scope, operation, preview.data, { signal });
        if (signal.aborted || !sameRange(preview)) return;
        setNotice(receipt.revokedAt ? 'revoked' : 'shared');
        clearAudience();
        setPreview(null);
        setPending(null);
        refresh();
        focusStatus();
      } catch (failure) {
        if (!signal.aborted && !unconfirmed(failure)) setPending(null);
        throw failure;
      }
    });
  }

  function revoke(record) {
    if (locked || revokeId !== record.id || !listing.attachments.includes(record)) return;
    void run('revoke', async (signal, capability) => {
      await revokeSavedWorksheetEvidence(scope, record.id, { signal });
      if (signal.aborted || !sameSession(capability)) return;
      setListing(value => value && { ...value, attachments: value.attachments.filter(item => item.id !== record.id) });
      setRevokeId(null);
      setNotice('revoked');
      refresh();
      focusStatus();
    });
  }

  function toggle(event) {
    const visible = event.currentTarget.open;
    if (visible === open) return;
    setOpen(visible);
    if (visible) { refresh(); return; }
    stop();
    clearAudience();
    setWorkbook(null);
    setPreview(null);
    setPending(null);
  }

  const title = t('已保存工作表证据', 'Saved worksheet evidence');
  const sharingWithEditors = preview?.data.audience === savedWorksheetProjectEditors;
  const requestReady = target && !workbookTooLarge && (!workbook || sheet && range);
  if (!listing) return !enteringFromSelection ? null : error ? <>
    <p role="alert">{worksheetProblem(error, t)}</p>
    <Button onClick={() => { setError(null); refresh(); }}>{t('重试', 'Retry')}</Button>
  </> : <Loader>{t('正在处理共享证据…', 'Working on shared evidence…')}</Loader>;
  return <details className="latex-cloud-ai-evidence" open={enteringFromSelection ? open : undefined} onToggle={toggle}>
    <summary ref={summary}>{title}</summary>
    {open && <section aria-label={title} className="latex-cloud-evidence-content">
      {busy && <Loader>{t('正在处理共享证据…', 'Working on shared evidence…')}</Loader>}
      {error && <p role="alert">{pending && preview ?
        t('尚未确认共享结果。可重试同一条证据。', 'Sharing is unconfirmed. You can retry the same evidence.') : worksheetProblem(error, t)}</p>}
      {notice && <p role="status" tabIndex={-1} ref={statusFocus}>{notice === 'shared' ?
        t('已确认共享证据。', 'Evidence sharing confirmed.') : t('这条证据已不再共享。', 'This evidence is no longer shared.')}</p>}
      {listing.attachments.map(record => <article key={record.id} className="latex-cloud-thread latex-cloud-evidence-record" aria-label={record.path}>
        <WorksheetSummary record={record} />
        {record.audience === savedWorksheetProjectEditors && <p className="muted">
          {t('也已与项目编辑者共享', 'Also shared with project editors')}
        </p>}
        <Actor actor={record.actor} committedAt={record.sharedAt} />
        <div className="latex-inline-actions">
          <Button disabled={Boolean(busy || pending && preview)} aria-expanded={revokeId === record.id}
            onClick={() => setRevokeId(revokeId === record.id ? null : record.id)}>{revokeId === record.id ?
              t('取消', 'Cancel') : t('撤回证据共享', 'Revoke evidence sharing')}</Button>
          {revokeId === record.id && <Button variant="danger" disabled={Boolean(busy)} onClick={() => revoke(record)}>
            {t('确认撤回', 'Confirm revocation')}</Button>}
        </div>
      </article>)}
      {mayShare && !canPrepare && <p role="status">{t('请先确认当前云端保存版本。', 'Confirm the current saved cloud version first.')}</p>}
      {preparedRange && !preview && <p role="status">{t('文件预览已过期。请刷新并重新预览。', 'The file preview is out of date. Refresh and preview it again.')}</p>}
      {canPrepare && !paths.length && <p className="muted">{t('此云端版本没有已保存的 XLSX 工作簿。', 'This cloud version has no saved XLSX workbooks.')}</p>}
      {canPrepare && paths.length > 0 && <form className="latex-dialog-form" onSubmit={prepare}>
        <label><span id={workbookLabel}>{t('已保存的 XLSX 工作簿', 'Saved XLSX workbook')}</span>
          <select ref={workbookField} aria-labelledby={workbookLabel} dir="auto" value={selection.path} disabled={locked}
            onChange={event => choose('path', event.target.value)}>
            <option value="">{t('请选择文件', 'Choose a file')}</option>
            {paths.map(path => <option value={path} key={path}>{path}</option>)}
          </select>
        </label>
        <label><span id={threadLabel}>{t('关联批注线程', 'Linked review thread')}</span>
          <select aria-labelledby={threadLabel} value={selection.thread} disabled={locked || enteringFromSelection}
            onChange={event => choose('thread', event.target.value)}>
            <option value="">{t('请选择批注线程', 'Choose a review thread')}</option>
            {threadChoices.map(id => <option key={id} value={String(id)}>{t('线程 {number}', 'Thread {number}', { number: formatNumber(id) })}</option>)}
          </select>
        </label>
        {workbook && <>
          <label><span id={sheetLabel}>{t('工作表', 'Worksheet')}</span>
            <select aria-labelledby={sheetLabel} ref={sheetFocus} dir="auto" value={selection.sheet} disabled={locked}
              onChange={event => choose('sheet', event.target.value)}>
              <option value="">{t('请选择工作表', 'Choose a worksheet')}</option>
              {workbook.data.sheets.map(({ index, name }) => <option key={index} value={String(index)}>{name}</option>)}
            </select>
          </label>
          <label><span id={rangeLabel}>{t('单元格范围', 'Cell range')}</span>
            <input aria-labelledby={rangeLabel} aria-describedby={rangeDetails} dir="ltr" value={selection.range}
              placeholder="A1:D2" spellCheck={false} disabled={locked}
              aria-invalid={Boolean(selection.range && !range)}
              onChange={event => choose('range', event.target.value)} />
            <small id={rangeDetails}>{t('范围最多可包含 {rows} 行和 {columns} 列。', 'A range can contain up to {rows} rows and {columns} columns.',
              { rows: formatNumber(savedWorksheetMaxRows), columns: formatNumber(savedWorksheetMaxColumns) })}</small>
          </label>
          <label className="latex-checkbox">
            <input type="checkbox" checked={selection.audience === savedWorksheetProjectEditors} disabled={locked || !sheet || !range}
              onChange={event => choose('audience', event.target.checked ? savedWorksheetProjectEditors : undefined)} />
            {t('同时与项目编辑者共享', 'Also share with project editors')}
          </label>
        </>}
        {workbookTooLarge && <p role="status">{t('请选择不超过 {bytes} 字节的 XLSX 工作簿。', 'Choose an XLSX workbook of at most {bytes} bytes.',
          { bytes: formatNumber(maxSavedWorksheetEvidenceBytes) })}</p>}
        {!preview && <Button type="submit" disabled={Boolean(busy || locked || !requestReady)}>{workbook ?
          t('预览要共享的范围', 'Preview range to share') : t('选择工作表', 'Choose worksheet')}</Button>}
      </form>}
      {preview && <section tabIndex={-1} ref={previewFocus} aria-label={t('要共享的工作表范围', 'Worksheet range to share')}>
        <WorksheetSummary record={preview.data} />
        <p>{sharingWithEditors ? t('项目编辑者及有权读取此任务证据的已连接应用可读取选中的单元格。',
          'Project editors and connected apps with access to this task’s evidence can read the selected cells.') :
          t('有权读取此任务证据的已连接应用可读取选中的单元格。',
          'Connected apps with access to this task’s evidence can read the selected cells.')}</p>
        <WorksheetCells cells={preview.data.cells} />
        <Button variant="primary" disabled={Boolean(busy)} onClick={share}>{pending ?
          t('重试共享同一条证据', 'Retry sharing this evidence') : sharingWithEditors ?
            t('与编辑者及获准应用共享', 'Share with editors and authorized apps') : t('共享证据', 'Share evidence')}</Button>
      </section>}
    </section>}
  </details>;
}
