import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { previewSavedPdfEvidence, readSavedPdfEvidence, readSavedPdfEvidenceQuote, revokeSavedPdfEvidence,
  savedPdfEvidenceAction, shareSavedPdfEvidence } from './accountCloudPdfEvidence.js';
import { SavedPdfSourcePage } from './SavedPdfSourcePage.jsx';
import { newId, projectMaps } from './project.js';
import { sha256 } from './reviewExchange.js';
import { isSavedPdfEvidencePath, isSavedPdfExcerptQuote, maxSavedPdfEvidenceBytes,
  maxSavedPdfEvidencePage, maxSavedPdfExcerptBytes } from './savedPdfEvidence.js';

const roleLost = error => error.status === 401 || error.status === 403 || error.code === 'review-session-changed';
const sourceChanged = error => ['revision-conflict', 'mcp-file-visibility-conflict', 'cloud-evidence-source-changed',
  'review-source-unavailable'].includes(error.code);
const uncertain = error => !error.status || error.status === 408 || error.status === 429 || error.status >= 500 && error.status !== 507;
const selectionChanged = () => Object.assign(new Error('The saved PDF changed.'), { code: 'revision-conflict' });
const encoder = new TextEncoder();

function pdfProblem(error, t, formatNumber) {
  if (error.code === 'project-recovery-read-only') return accountQuotaMessage(error.code, t);
  if (sourceChanged(error)) return t('已保存的文件发生了变化。请刷新并重新预览。', 'The saved file changed. Refresh and preview it again.');
  if (error.code === 'cloud-evidence-limit') return t('此任务的证据共享已达到限额。', 'Evidence sharing for this task reached a limit.');
  if (error.code === 'cloud-evidence-missing') return t('无法共享此 PDF。请核对文件的 AI 访问权限。',
    'This PDF is unavailable to share. Check its AI file access.');
  if (error.code === 'cloud-evidence-size') return t('请选择不超过 {bytes} 字节的 PDF。',
    'Choose a PDF of at most {bytes} bytes.', { bytes: formatNumber(maxSavedPdfEvidenceBytes) });
  if (error.code === 'pdf-excerpt-size') return t('此 PDF 超出了可核对的文本层限制。', 'This PDF exceeds the limits for checking its text layer.');
  if (['cloud-evidence-input', 'pdf-excerpt-input', 'pdf-excerpt-unavailable'].includes(error.code)) {
    return t('请核对 PDF 实际页码和原文。该引文必须在这一页的文本层中出现一次。',
      'Check the physical page number and the exact quote. The quote must appear once in that page’s text layer.');
  }
  return t('无法确认此已保存文件的证据操作。', 'Could not confirm this saved file evidence action.');
}

function PdfSource({ record }) {
  const { t, formatNumber } = useLanguage();
  return <ul className="latex-cloud-task-instructions">
    <li><bdi>{record.path}</bdi> · {t('PDF 实际第 {page} 页', 'Physical PDF page {page}', { page: formatNumber(record.page) })}</li>
    <li>{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(record.revision) })}</li>
    {record.threadId > 0 && <li>{t('关联批注线程 {id}', 'Linked review thread {id}', { id: formatNumber(record.threadId) })}</li>}
  </ul>;
}

export function CloudSavedPdfEvidence({ projectId, task, owner, checkpoint, mayShare, revision, doc,
  readSavedBinary, Actor, checkSession, onHasShared }) {
  const { t, formatNumber, direction } = useLanguage();
  const fieldId = useId();
  const fileLabel = fieldId + '-file';
  const threadLabel = fieldId + '-thread';
  const pageLabel = fieldId + '-page';
  const quoteLabel = fieldId + '-quote';
  const countId = fieldId + '-count';
  const threadKey = task.threadIds.join(',');
  const scope = useMemo(() => ({ projectId, task: { id: task.id, threadIds: threadKey ? threadKey.split(',').map(Number) : [] },
    checkpointOwner: owner }), [projectId, task.id, threadKey, owner]);
  const [listing, setListing] = useState(null);
  const [generation, setGeneration] = useState(0);
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(() => ({ path: '', thread: task.threadIds.length === 1 ? String(task.threadIds[0]) : '', page: '', quote: '' }));
  const [prepared, setPrepared] = useState(null);
  const [sourcePage, setSourcePage] = useState(null);
  const [detail, setDetail] = useState(null);
  const [revokeId, setRevokeId] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [previewFocus, focusPreview] = useFocusRequest();
  const [quoteInput, focusQuoteInput] = useFocusRequest();
  const [sourcePageTrigger, focusSourcePageTrigger] = useFocusRequest({ preventScroll: true });
  const [excerptHeading, focusExcerptHeading] = useFocusRequest({ preventScroll: true });
  const [statusFocus, focusStatus] = useFocusRequest({ preventScroll: true });
  const disclosure = useRef(null);
  const active = useRef(null);
  const current = useRef(null);

  const head = listing?.savedHead;
  const canPrepare = Boolean(mayShare && readSavedBinary && head && head.revision === revision);
  const paths = canPrepare && doc ? [...projectMaps(doc).files.keys()].filter(path =>
    isSavedPdfEvidencePath(path) && readSavedBinary(path, revision)?.byteLength > 0).sort() : [];
  const binary = paths.includes(selection.path) ? readSavedBinary(selection.path, revision) : null;
  const oversized = binary && binary.byteLength > maxSavedPdfEvidenceBytes;
  const quote = selection.quote.trim();
  const quoteBytes = encoder.encode(quote).byteLength;
  const validQuote = isSavedPdfExcerptQuote(quote);
  const page = Number(selection.page);
  const threadId = Number(selection.thread);
  const source = binary && !oversized && Number.isSafeInteger(page) && page > 0 && page <= maxSavedPdfEvidencePage
    ? { threadId, revision, path: selection.path, page } : null;
  const pickKey = source && JSON.stringify([head.snapshotId, listing.epoch, source]);
  const action = source && task.threadIds.includes(threadId) && validQuote ? {
    ...source, snapshotId: head.snapshotId, epoch: listing.epoch, quote,
  } : null;
  const actionKey = action && JSON.stringify(action);
  current.current = { open, scope, actionKey, pickKey, readSavedBinary, listing, revision, generation, sourcePage };

  function sameSession(capability) {
    return Boolean(owner) && capability?.checkpointOwner === owner && checkpoint.getCapability() === capability && !checkpoint.hasSessionChanged();
  }

  function sameSelection(candidate) {
    const state = current.current;
    return Boolean(candidate && state.open && state.scope === candidate.scope && state.actionKey === candidate.actionKey &&
      state.readSavedBinary(candidate.data.path, candidate.data.revision) === candidate.binary && sameSession(candidate.capability));
  }

  function samePageContext(candidate) {
    const state = current.current;
    return Boolean(candidate && state.open && disclosure.current?.open && state.scope === candidate.scope &&
      state.revision === candidate.revision && state.generation === candidate.generation && sameSession(candidate.capability));
  }

  function sameDetailContext(candidate) {
    return samePageContext(candidate) && current.current.listing === candidate.listing;
  }

  function readDetailSource(candidate) {
    const state = current.current;
    if (!sameDetailContext(candidate) || !Number.isSafeInteger(candidate.revision) || candidate.revision < 1) return null;
    const bytes = state.readSavedBinary?.(candidate.record.path, candidate.revision);
    return bytes?.byteLength > 0 && bytes.byteLength <= maxSavedPdfEvidenceBytes ? bytes : null;
  }

  function samePicker(candidate) {
    const state = current.current;
    return Boolean(candidate?.pickKey && state.pickKey === candidate.pickKey &&
      samePageContext(candidate) && state.readSavedBinary(candidate.path, candidate.revision) === candidate.binary);
  }

  const preview = sameSelection(prepared) ? prepared : null;
  const visibleDetail = sameDetailContext(detail) ? detail : null;
  const detailSource = !visibleDetail?.failed && !visibleDetail?.sourceUnavailable ? readDetailSource(visibleDetail) : null;
  const pickingQuote = samePicker(sourcePage?.target);
  const pageReview = sourcePage && (pickingQuote || sourcePage.target === preview ||
    sourcePage.target === visibleDetail && sourcePage.binary === detailSource) ? sourcePage : null;
  const refresh = () => setGeneration(value => value + 1);

  function clearSourcePage() {
    current.current.sourcePage?.controller.abort();
    setSourcePage(null);
  }

  function clearReceiptReview() {
    const read = active.current?.kind === 'read' ? active.current : null;
    if (current.current.sourcePage || read?.sourceTrigger === document.activeElement) focusExcerptHeading();
    read?.controller.abort();
    clearSourcePage();
    setDetail(null);
  }

  const loadListing = useEffectEvent(async signal => {
    const capability = checkpoint.getCapability();
    if (!sameSession(capability)) return;
    try {
      const result = await readSavedPdfEvidence(scope, { signal });
      if (!signal.aborted && sameSession(capability)) setListing(result);
    } catch (failure) {
      if (signal.aborted || !sameSession(capability)) return;
      if (failure.status === 404 || roleLost(failure)) setListing(null);
      else setError(failure);
      if (roleLost(failure)) checkSession?.();
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void loadListing(controller.signal);
    return () => controller.abort();
  }, [checkpoint, scope, revision, generation]);

  useEffect(() => checkpoint.subscribeAiTaskChange?.(id => {
    if (id !== task.id) return;
    clearReceiptReview();
    refresh();
  }), [checkpoint, task.id]);

  useEffect(() => checkpoint.subscribe?.(clearReceiptReview), [checkpoint]);

  useEffect(() => {
    if (sourcePage && !pageReview) {
      clearSourcePage();
      focusExcerptHeading();
    }
    if (detail && !visibleDetail) setDetail(null);
  }, [sourcePage, pageReview, detail, visibleDetail, focusExcerptHeading]);

  const hasShared = Boolean(listing?.attachments.length);
  useEffect(() => {
    onHasShared?.(hasShared);
    return () => onHasShared?.(false);
  }, [hasShared, onHasShared]);

  useEffect(() => () => active.current?.controller.abort(), [checkpoint, scope, revision]);

  function choose(event) {
    const { name, value } = event.target;
    setSelection(prior => ({ ...prior, [name]: value }));
    setPrepared(null);
    setError(null);
    setNotice(null);
  }

  async function run(kind, perform, sourceTrigger) {
    const capability = checkpoint.getCapability();
    if (!open || active.current || !sameSession(capability)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { kind, controller, sourceTrigger };
    active.current = request;
    setBusy(kind);
    setNotice(null);
    setError(null);
    try { await perform(signal, capability); }
    catch (failure) {
      if (signal.aborted || !sameSession(capability)) return;
      setError(failure);
      if ((failure.status === 404 && failure.code !== 'cloud-evidence-missing') || roleLost(failure)) setListing(null);
      if (roleLost(failure)) checkSession?.();
      if (sourceChanged(failure) || roleLost(failure)) {
        setPrepared(null);
        refresh();
      }
    } finally {
      if (active.current === request) {
        active.current = null;
        setBusy('');
      }
    }
  }

  function prepare(event) {
    event.preventDefault();
    if (!action || preview?.operation) return;
    void run('preview', async (signal, capability) => {
      if (current.current.readSavedBinary(action.path, action.revision) !== binary) throw selectionChanged();
      setPrepared(null);
      const [data, digest] = await Promise.all([previewSavedPdfEvidence(scope, action, { signal }), sha256(binary)]);
      if (signal.aborted) return;
      const candidate = { data, capability, binary, scope, actionKey };
      if (data.sha256 !== digest || !sameSelection(candidate)) throw selectionChanged();
      setPrepared(candidate);
      focusPreview();
    });
  }

  function openSourcePage(target, record, quote, binary, trigger) {
    const file = new Blob([binary], { type: 'application/pdf' });
    sourcePageTrigger.current = trigger;
    setSourcePage({ target, record, quote, binary, file, controller: new AbortController() });
  }

  function viewSourcePage(event) {
    if (!sameSelection(preview) || active.current) return;
    openSourcePage(preview, preview.data, preview.data.quote, preview.binary, event.currentTarget);
  }

  function selectSourceQuote(event) {
    if (!source || active.current || preview?.operation) return;
    const candidate = { ...source, pickKey, capability: checkpoint.getCapability(), scope, generation, binary };
    if (!samePicker(candidate)) return;
    openSourcePage(candidate, source, '', binary, event.currentTarget);
  }

  function applySourceQuote(review, value) {
    if (current.current.sourcePage !== review || review.controller.signal.aborted ||
        !samePicker(review.target) || !isSavedPdfExcerptQuote(value)) return;
    setSelection(prior => ({ ...prior, quote: value }));
    setPrepared(null);
    setError(null);
    setNotice(null);
    clearSourcePage();
    focusQuoteInput();
  }

  function closeSourcePage() {
    clearSourcePage();
    if (sourcePageTrigger.current?.isConnected) focusSourcePageTrigger();
    else focusExcerptHeading();
  }

  function viewDetail(record, sourceTrigger) {
    if (active.current) return;
    const original = sourceTrigger && readDetailSource(visibleDetail);
    if (sourceTrigger) {
      if (visibleDetail?.record !== record || !original) return;
    } else {
      setDetail(null);
      if (visibleDetail?.record === record && !visibleDetail.failed) return;
    }
    void run('read', async (signal, capability) => {
      const candidate = { record, capability, scope, listing, revision, generation };
      try {
        // A fresh owner read checks the receipt's current source identity and policy.
        // The original page itself only needs the locally confirmed bytes.
        const quote = await readSavedPdfEvidenceQuote(scope, record, { signal });
        if (signal.aborted || !sameDetailContext(candidate)) return;
        const digest = original && readDetailSource(candidate) === original && await sha256(original).catch(() => null);
        if (signal.aborted || !sameDetailContext(candidate)) return;
        const canOpen = original && digest === record.sha256 && readDetailSource(candidate) === original;
        const reviewed = { ...candidate, quote, sourceUnavailable: Boolean(sourceTrigger && !canOpen) };
        setDetail(reviewed);
        if (canOpen) openSourcePage(reviewed, record, quote, original, sourceTrigger);
        else if (sourceTrigger === document.activeElement) focusExcerptHeading();
      } catch (failure) {
        if (roleLost(failure)) throw failure;
        if (!signal.aborted && sameDetailContext(candidate)) {
          setDetail({ ...candidate, failed: true });
          if (sourceTrigger === document.activeElement) focusExcerptHeading();
        }
      }
    }, sourceTrigger);
  }

  function share() {
    if (!sameSelection(preview)) return;
    const operation = preview.operation ?? { id: newId(), body: JSON.stringify(savedPdfEvidenceAction(preview.data)) };
    void run('share', async signal => {
      setPrepared({ ...preview, operation });
      try {
        const receipt = await shareSavedPdfEvidence(scope, operation, preview.data, { signal });
        if (signal.aborted || !sameSelection(preview)) return;
        setPrepared(null);
        setSelection(value => ({ ...value, quote: '' }));
        setNotice(receipt.revokedAt ? 'revoked' : 'shared');
        refresh();
        focusStatus();
      } catch (failure) {
        if (!signal.aborted && !uncertain(failure) && sameSelection(preview)) setPrepared({ ...preview, operation: null });
        throw failure;
      }
    });
  }

  function revoke(id) {
    if (id !== revokeId || !listing.attachments.some(record => record.id === id)) return;
    if (visibleDetail?.record.id === id) setDetail(null);
    void run('revoke', async (signal, capability) => {
      await revokeSavedPdfEvidence(scope, id, { signal });
      if (signal.aborted || !sameSession(capability)) return;
      setListing(value => value && { ...value, attachments: value.attachments.filter(record => record.id !== id) });
      setRevokeId(null);
      setNotice('revoked');
      refresh();
      focusStatus();
    });
  }

  function toggle(event) {
    if (event.target !== event.currentTarget) return;
    const visible = event.currentTarget.open;
    setOpen(visible);
    if (visible) { refresh(); return; }
    active.current?.controller.abort();
    active.current = null;
    setBusy('');
    setRevokeId(null);
    clearSourcePage();
    setDetail(null);
    setPrepared(value => value?.operation ? value : null);
  }

  if (!listing) return null;
  const title = t('已保存的 PDF 摘录', 'Saved PDF excerpts');
  const pickTitle = t('从已保存的 PDF 页选择引文', 'Select quote from saved PDF page');
  const quoteHelp = t('请选用在指定实际页上只出现一次的引文。', 'Use a quote that occurs once on the selected physical page.');
  const quoteCount = t('{bytes} / {limit} 个 UTF-8 字节', '{bytes} of {limit} UTF-8 bytes', {
    bytes: formatNumber(quoteBytes), limit: formatNumber(maxSavedPdfExcerptBytes),
  });
  const locked = Boolean(busy || preview?.operation);
  return <details ref={disclosure} className="latex-cloud-ai-evidence" onToggle={toggle}>
    <summary ref={excerptHeading}>{title}</summary>
    {open && <section className="latex-cloud-evidence-content" aria-label={title}>
      {busy && <Loader>{t('正在处理共享证据…', 'Working on shared evidence…')}</Loader>}
      {error && <p role="alert">{preview?.operation ?
        t('尚未确认共享结果。可重试同一条证据。', 'Sharing is unconfirmed. You can retry the same evidence.') : pdfProblem(error, t, formatNumber)}</p>}
      {notice && <p role="status" tabIndex={-1} ref={statusFocus}>{notice === 'shared' ?
        t('已确认共享证据。', 'Evidence sharing confirmed.') : t('这条证据已不再共享。', 'This evidence is no longer shared.')}</p>}
      {listing.attachments.map(record => <article key={record.id} className="latex-cloud-thread latex-cloud-evidence-record" aria-label={record.path}>
        <PdfSource record={record} />
        <Actor actor={record.actor} committedAt={record.sharedAt} />
        <div className="latex-inline-actions">
          <Button className="latex-cloud-evidence-action" aria-disabled={locked} aria-expanded={visibleDetail?.record === record && !visibleDetail.failed}
            onClick={() => { if (!locked) viewDetail(record); }}>
            {visibleDetail?.record === record && !visibleDetail.failed ? t('收起证据', 'Hide evidence') : t('查看证据', 'View evidence')}
          </Button>
          <Button disabled={locked} aria-expanded={revokeId === record.id} onClick={() => setRevokeId(revokeId === record.id ? null : record.id)}>
            {revokeId === record.id ? t('取消', 'Cancel') : t('撤回证据共享', 'Revoke evidence sharing')}</Button>
          {revokeId === record.id && <Button variant="danger" disabled={locked} onClick={() => revoke(record.id)}>
            {t('确认撤回', 'Confirm revocation')}</Button>}
        </div>
        {visibleDetail?.record === record && (visibleDetail.failed ?
          <p role="status">{t('无法打开这条共享引文。', 'The shared quote could not be opened.')}</p> :
          <>
            <blockquote className="latex-cloud-task-instructions" dir="auto">{visibleDetail.quote}</blockquote>
            {detailSource ? <div className="latex-inline-actions">
              <Button aria-haspopup="dialog" aria-disabled={locked} onClick={event => { if (!locked) viewDetail(record, event.currentTarget); }}>
                {t('查看已保存的 PDF 页', 'Review saved PDF page')}
              </Button>
            </div> : <p role="status">
              {t('当前草稿没有可核对的 PDF 原件。', 'The verified PDF source is unavailable in this draft.')}
            </p>}
          </>)}
      </article>)}
      {mayShare && !canPrepare && <p role="status">{t('请先确认当前云端保存版本。', 'Confirm the current saved cloud version first.')}</p>}
      {prepared && !preview && <p role="status">{t('文件预览已过期。请刷新并重新预览。', 'The file preview is out of date. Refresh and preview it again.')}</p>}
      {canPrepare && !paths.length && <p className="muted">{t('此云端版本中没有已保存的 PDF。', 'This cloud version has no saved PDFs.')}</p>}
      {canPrepare && paths.length > 0 && <form className="latex-dialog-form" onSubmit={prepare}>
        <label><span id={fileLabel}>{t('已保存的 PDF 文件', 'Saved PDF file')}</span>
          <select name="path" aria-labelledby={fileLabel} dir="auto" value={selection.path} disabled={locked} onChange={choose}>
            <option value="">{t('请选择文件', 'Choose a file')}</option>
            {paths.map(path => <option key={path} value={path}>{path}</option>)}
          </select>
        </label>
        <label><span id={threadLabel}>{t('关联批注线程', 'Linked review thread')}</span>
          <select name="thread" aria-labelledby={threadLabel} value={selection.thread} disabled={locked} onChange={choose}>
            <option value="">{t('请选择批注线程', 'Choose a review thread')}</option>
            {task.threadIds.map(id => <option key={id} value={String(id)}>{t('线程 {number}', 'Thread {number}', { number: formatNumber(id) })}</option>)}
          </select>
        </label>
        <label><span id={pageLabel}>{t('PDF 实际页码', 'Physical PDF page')}</span>
          <input name="page" aria-labelledby={pageLabel} dir="ltr" type="number" min={1} max={maxSavedPdfEvidencePage} value={selection.page} disabled={locked} onChange={choose} />
        </label>
        <div className="latex-inline-actions">
          <Button aria-haspopup="dialog" disabled={!source || locked} onClick={selectSourceQuote}>{pickTitle}</Button>
        </div>
        <label><span id={quoteLabel}>{t('PDF 文本层中的准确引文', 'Exact quote from the PDF text layer')}</span>
          <textarea ref={quoteInput} name="quote" aria-labelledby={quoteLabel} dir="auto" rows={2} spellCheck={false} value={selection.quote} disabled={locked}
            aria-describedby={countId} aria-invalid={Boolean(quote && !validQuote)} onChange={choose} />
        </label>
        <div id={countId} className="muted">{quoteHelp} <bdi>{quoteCount}</bdi></div>
        {oversized && <p role="status">{t('请选择不超过 {bytes} 字节的 PDF。', 'Choose a PDF of at most {bytes} bytes.',
          { bytes: formatNumber(maxSavedPdfEvidenceBytes) })}</p>}
        {!preview && <Button type="submit" disabled={!action || locked}>{t('预览要共享的引文', 'Preview quote to share')}</Button>}
      </form>}
      {preview && <section tabIndex={-1} ref={previewFocus} aria-label={t('要共享的 PDF 引文', 'PDF quote to share')}>
        <PdfSource record={preview.data} />
        <blockquote className="latex-cloud-task-instructions" dir="auto">{preview.data.quote}</blockquote>
        <p>{t('可以读取此任务证据的已连接应用将能读取 PDF 文本层中的这段准确引文。',
          'Connected apps with access to this task’s evidence can read this exact quote from the PDF text layer.')}</p>
        <div className="latex-inline-actions">
          <Button variant="primary" disabled={Boolean(busy)} onClick={share}>{preview.operation ?
            t('重试共享同一条证据', 'Retry sharing this evidence') : t('共享证据', 'Share evidence')}</Button>
          <Button aria-haspopup="dialog" disabled={Boolean(busy)} onClick={viewSourcePage}>
            {t('查看已保存的 PDF 页', 'Review saved PDF page')}</Button>
        </div>
      </section>}
      {pageReview && <Dialog wide dir={direction} title={pickingQuote ? pickTitle : t('已保存 PDF 的来源页', 'Saved PDF source page')}
        className="latex-cloud-evidence-dialog" dismiss={closeSourcePage}>
        <PdfSource record={pageReview.record} />
        {pageReview.quote && <blockquote className="latex-cloud-task-instructions" dir="auto">{pageReview.quote}</blockquote>}
        <div className="latex-cloud-pdf-evidence-page">
          <SavedPdfSourcePage file={pageReview.file} page={pageReview.record.page}
            quote={pageReview.quote} sourceSignal={pageReview.controller.signal}
            onUseQuote={pickingQuote ? value => applySourceQuote(pageReview, value) : undefined} />
        </div>
        <div className="dialog-actions"><Button onClick={closeSourcePage}>{t('返回证据', 'Back to evidence')}</Button></div>
      </Dialog>}
    </section>}
  </details>;
}
