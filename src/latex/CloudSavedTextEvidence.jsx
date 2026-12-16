import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useLanguage } from '../shared/locale.jsx';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { Button, Loader, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { fingerprintSavedImageEvidence, fingerprintSavedTextEvidence, isSavedImageEvidenceReason, isSavedTextEvidencePath,
  maxSavedTextEvidenceBytes, readCloudFileEvidence, revokeCloudFileEvidence, savedFileEvidenceAction, shareCloudFileEvidence } from './accountCloudFileEvidence.js';
import { newId, projectMaps } from './project.js';
import { isSavedImageEvidencePath, maxSavedImageEvidenceBytes, maxSavedImageEvidenceDimension,
  maxSavedImageEvidencePixels, maxSavedImageEvidenceReasonLength, savedImageEvidenceMediaType } from './savedImageEvidence.js';

const unconfirmed = error => !error.status || [408, 429].includes(error.status) || error.status >= 500 && error.status !== 507;
const accessLost = error => [401, 403].includes(error.status) || error.code === 'review-session-changed';
const issue = code => Object.assign(new Error(code), { code });
const emptySelection = { path: '', thread: '', why: '' };

function problem(error, t, formatNumber, image) {
  if (error.code === 'project-recovery-read-only') return accountQuotaMessage(error.code, t);
  if (error.code === 'cloud-evidence-location') {
    return t('无法在当前 PDF 中核实这条证据的位置。', 'Could not verify this evidence in the current PDF.');
  }
  if (image && error.code === 'cloud-evidence-size') return t('请选择不超过 {bytes} 字节、每边不超过 {dimension} 像素且总像素不超过 {pixels} 的 PNG。',
    'Choose a PNG of at most {bytes} bytes, {dimension} pixels per side, and {pixels} pixels total.', {
      bytes: formatNumber(maxSavedImageEvidenceBytes), dimension: formatNumber(maxSavedImageEvidenceDimension), pixels: formatNumber(maxSavedImageEvidencePixels),
    });
  if (error.code === 'cloud-evidence-size') return t('请选择不超过 {bytes} 字节的 UTF-8 .txt 文件。',
    'Choose a UTF-8 .txt file of at most {bytes} bytes.', { bytes: formatNumber(maxSavedTextEvidenceBytes) });
  if (['revision-conflict', 'cloud-evidence-source-changed', 'review-source-unavailable'].includes(error.code)) {
    return t('已保存的文件发生了变化。请刷新并重新预览。', 'The saved file changed. Refresh and preview it again.');
  }
  if (error.code === 'cloud-evidence-input') return image ? t('请选择受支持的静态 PNG。', 'Choose a supported static PNG.') :
    t('请选择非空且内容可读的 .txt 文件。', 'Choose a nonempty .txt file with readable text.');
  if (error.code === 'cloud-evidence-limit') return t('此任务的证据共享已达到限额。', 'Evidence sharing for this task reached a limit.');
  return t('无法确认此已保存文件的证据操作。', 'Could not confirm this saved file evidence action.');
}

function FileSummary({ file }) {
  const { t, formatNumber } = useLanguage();
  return <ul className="latex-cloud-task-instructions">
    <li><bdi>{file.path}</bdi></li>
    <li>{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(file.revision) })}</li>
    <li>{t('{bytes} 字节', '{bytes} bytes', { bytes: formatNumber(file.byteLength) })}</li>
    <li>{t('关联批注线程 {id}', 'Linked review thread {id}', { id: formatNumber(file.threadId) })}</li>
    {file.mediaType === savedImageEvidenceMediaType &&
      <li>{t('{width} × {height} 像素', '{width} × {height} pixels', { width: formatNumber(file.width), height: formatNumber(file.height) })}</li>}
  </ul>;
}

export function SavedEvidenceImage({ path, binary, width, height, loaded }) {
  const blob = useMemo(() => new Blob([binary], { type: savedImageEvidenceMediaType }), [binary]);
  const url = useBlobUrl(blob);
  return url && <img src={url} alt={path} width={width} height={height}
    style={{ display: 'block', maxInlineSize: '100%', maxBlockSize: '40dvh', width: 'auto', height: 'auto' }}
    onLoad={({ currentTarget }) => loaded?.(currentTarget.naturalWidth === width && currentTarget.naturalHeight === height)}
    onError={() => loaded?.(false)} />;
}

export function CloudSavedTextEvidence({ projectId, task, owner, checkpoint, mayShare, revision,
  doc, readSavedSource, readSavedBinary, locateCloudEvidence, Actor, checkSession }) {
  const { t, formatNumber } = useLanguage();
  const { id: taskId, threadIds } = task;
  const fieldId = useId();
  const fileLabel = fieldId + '-file';
  const threadLabel = fieldId + '-thread';
  const reasonLabel = fieldId + '-reason';
  const scope = useMemo(() => ({ projectId, task: { id: taskId, threadIds }, checkpointOwner: owner }), [projectId, taskId, owner, threadIds]);
  const [open, setOpen] = useState(false);
  const [generation, bump] = useState(0);
  const [listing, setListing] = useState(null);
  const [unavailable, setUnavailable] = useState(false);
  const [selection, setSelection] = useState(emptySelection);
  const [prepared, setPrepared] = useState(null);
  const [loadedImage, setLoadedImage] = useState(null);
  const [pending, setPending] = useState(null);
  const [confirmRevoke, setConfirmRevoke] = useState(null);
  const [running, setRunning] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [previewFocus, focusPreview] = useFocusRequest();
  const [statusFocus, focusStatus] = useFocusRequest({ preventScroll: true });
  const active = useRef(null);
  const latest = useRef(null);
  const head = listing?.savedHead;
  const includeImages = typeof readSavedBinary === 'function';
  const canPreviewImage = includeImages && typeof DecompressionStream === 'function';
  const imagesEnabled = canPreviewImage && listing?.imageAttachments !== undefined;
  latest.current = { open, mayShare, revision, head, readSavedSource, readSavedBinary, imagesEnabled };
  const canPick = Boolean(mayShare && doc && readSavedSource && head && head.revision === revision);
  const files = doc && projectMaps(doc).files;
  const imagePaths = canPreviewImage && files ? [...files].filter(([path, file]) => isSavedImageEvidencePath(path) && file instanceof Uint8Array)
    .map(([path]) => path) : [];
  const textPaths = canPick ? [...files].filter(([path, file]) => isSavedTextEvidencePath(path) && file instanceof Y.Text).map(([path]) => path) : [];
  const paths = [...textPaths, ...(canPick && imagesEnabled ? imagePaths : [])].sort();
  const selectedImage = imagesEnabled && imagePaths.includes(selection.path);
  const mixedFiles = Boolean(imagesEnabled && imagePaths.length);
  const attachments = [...(listing?.attachments ?? []), ...(listing?.imageAttachments ?? [])];

  function sameSession(capability) {
    return latest.current.open && capability?.checkpointOwner === owner && checkpoint.getCapability() === capability &&
      !checkpoint.hasSessionChanged();
  }

  function exactPreview(candidate) {
    const current = latest.current;
    return candidate && current.mayShare && current.revision === candidate.revision &&
      current.head?.snapshotId === candidate.snapshotId && current.head.revision === candidate.revision &&
      sameSession(candidate.capability) && (candidate.binary ? current.imagesEnabled &&
        current.readSavedBinary(candidate.path, candidate.revision) === candidate.binary :
        current.readSavedSource(candidate.path, candidate.revision) === candidate.text);
  }

  const canLocateImages = Boolean(locateCloudEvidence && imagesEnabled && head && head.revision === revision &&
    sameSession(checkpoint.getCapability()));
  const preview = exactPreview(prepared) ? prepared : null;
  const readyToShare = preview && (!preview.binary || loadedImage === preview);
  const reload = () => bump(value => value + 1);
  const scopeFailure = useEffectEvent((failure) => {
    if (accessLost(failure)) {
      setListing(null);
      setPrepared(null);
      setLoadedImage(null);
      setPending(null);
      checkSession?.();
      return;
    }
    if (failure.status === 404) setUnavailable(true);
    else setError(failure);
  });

  useEffect(() => {
    if (!open) return;
    return checkpoint.subscribeAiTaskChange?.(id => { if (id === taskId) reload(); });
  }, [open, checkpoint, taskId]);

  useEffect(() => {
    if (!open) return;
    const capability = checkpoint.getCapability();
    if (!sameSession(capability)) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readCloudFileEvidence(scope, { signal, includeImages }).then((result) => {
      if (signal.aborted || !sameSession(capability)) return;
      setListing(result);
      setUnavailable(false);
      setConfirmRevoke(id => [...result.attachments, ...(result.imageAttachments ?? [])].some(record => record.id === id) ? id : null);
    }).catch((failure) => { if (!signal.aborted && sameSession(capability)) scopeFailure(failure); });
    return () => controller.abort();
  }, [open, checkpoint, scope, revision, generation, includeImages]);

  useEffect(() => () => active.current?.abort(), []);

  function toggle(event) {
    const visible = event.currentTarget.open;
    setOpen(visible);
    if (visible) return;
    active.current?.abort();
    setListing(null);
    setUnavailable(false);
    setSelection(emptySelection);
    setPrepared(null);
    setLoadedImage(null);
    setPending(null);
    setConfirmRevoke(null);
    setNotice(null);
    setError(null);
  }

  async function run(action, perform) {
    const capability = checkpoint.getCapability();
    if (active.current || !sameSession(capability)) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setRunning(action);
    setError(null);
    setNotice(null);
    try { await perform(signal, capability); }
    catch (failure) {
      if (!signal.aborted) {
        setError(failure);
        if (accessLost(failure)) {
          setListing(null);
          setPrepared(null);
          setLoadedImage(null);
          setPending(null);
          checkSession?.();
        }
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setRunning('');
      }
    }
  }

  function prepare() {
    const threadId = Number(selection.thread);
    const path = selection.path;
    if (!canPick || !paths.includes(path) || !threadIds.includes(threadId) || selectedImage && !isSavedImageEvidenceReason(selection.why)) return;
    void run('preview', async (signal, capability) => {
      const base = { path, threadId, revision, snapshotId: head.snapshotId, capability };
      let candidate;
      if (selectedImage) {
        const binary = readSavedBinary(path, revision);
        if (!(binary instanceof Uint8Array) || files.get(path) !== binary) throw issue('revision-conflict');
        const stamp = await fingerprintSavedImageEvidence(binary, signal);
        candidate = { ...base, ...stamp, binary, why: selection.why.trim() };
      } else {
        const file = files.get(path);
        if (!(file instanceof Y.Text)) throw issue('revision-conflict');
        if (file.length > maxSavedTextEvidenceBytes) throw issue('cloud-evidence-size');
        const text = readSavedSource(path, revision);
        if (text === null) throw issue('revision-conflict');
        const stamp = await fingerprintSavedTextEvidence(text);
        candidate = { ...base, ...stamp, text };
      }
      signal.throwIfAborted();
      if (!exactPreview(candidate)) throw issue('revision-conflict');
      setLoadedImage(null);
      setPrepared(candidate);
      focusPreview();
    });
  }

  function share() {
    if (!readyToShare || !exactPreview(preview)) return;
    const operation = pending ?? { id: newId(), body: JSON.stringify(savedFileEvidenceAction(preview)) };
    void run('share', async (signal, capability) => {
      setPending(operation);
      let receipt;
      try { receipt = await shareCloudFileEvidence(scope, operation, preview, { signal }); }
      catch (failure) {
        if (!signal.aborted && !unconfirmed(failure)) {
          setPrepared(null);
          setLoadedImage(null);
          setPending(null);
          reload();
        }
        throw failure;
      }
      signal.throwIfAborted();
      if (!sameSession(capability)) return;
      setPrepared(null);
      setLoadedImage(null);
      setPending(null);
      setSelection(emptySelection);
      setNotice(receipt.revokedAt ? 'revoked' : 'shared');
      reload();
      focusStatus();
    });
  }

  function locateImage(record) {
    if (!canLocateImages || pending || record.revision !== revision || !listing.imageAttachments.includes(record)) return;
    void run('locate', async signal => {
      if (!await locateCloudEvidence({ scope, record, imageSnapshotId: head.snapshotId }, signal)) {
        throw issue('cloud-evidence-location');
      }
    });
  }

  function revoke(record) {
    const { id } = record;
    const image = record.mediaType === savedImageEvidenceMediaType;
    if (!attachments.includes(record) || confirmRevoke !== id) return;
    void run('revoke', async (signal, capability) => {
      await revokeCloudFileEvidence(scope, id, { signal, image });
      signal.throwIfAborted();
      if (!sameSession(capability)) return;
      setConfirmRevoke(null);
      const bucket = image ? 'imageAttachments' : 'attachments';
      setListing(current => current?.[bucket] ? { ...current, [bucket]: current[bucket].filter(item => item.id !== id) } : current);
      setNotice('revoked');
      reload();
      focusStatus();
    });
  }

  function choose(name, value) {
    setSelection(current => ({ ...current, ...(name === 'path' && { why: '' }), [name]: value }));
    setPrepared(null);
    setLoadedImage(null);
    setError(null);
  }

  function imageLoaded(candidate, valid) {
    if (!exactPreview(candidate)) return;
    setLoadedImage(valid ? candidate : null);
    if (!valid) setError(issue('cloud-evidence-input'));
  }

  const listIncludesImages = Boolean(listing?.imageAttachments?.length);
  const hasImageEvidence = mixedFiles || listIncludesImages || !listing && imagePaths.length > 0;
  const title = hasImageEvidence ? t('已保存文件证据', 'Saved file evidence') : t('已保存文本文件证据', 'Saved text file evidence');
  return <details className="latex-cloud-ai-evidence" onToggle={toggle}>
    <summary>{title}</summary>
    {open && <section aria-label={title} className="latex-cloud-evidence-content">
      {unavailable ? <p className="muted">{hasImageEvidence ? t('当前会话无法共享已保存的文件。', 'Saved file sharing is unavailable in this session.') :
        t('当前会话无法共享已保存的文本文件。', 'Saved text file sharing is unavailable in this session.')}</p> : <>
        <Button disabled={Boolean(running)} onClick={() => { setError(null); setPrepared(null); setLoadedImage(null); setPending(null); reload(); }}>
          {t('刷新共享证据', 'Refresh shared evidence')}</Button>
        {running && <Loader>{t('正在处理共享证据…', 'Working on shared evidence…')}</Loader>}
        {error && <p role="alert">{pending && preview
          ? t('尚未确认共享结果。可重试同一条证据。', 'Sharing is unconfirmed. You can retry the same evidence.') : problem(error, t, formatNumber, selectedImage)}</p>}
        {notice && <p role="status" tabIndex={-1} ref={statusFocus}>{notice === 'shared'
          ? t('已确认共享证据。', 'Evidence sharing confirmed.') : t('这条证据已不再共享。', 'This evidence is no longer shared.')}</p>}
        {attachments.map(record => <article className="latex-cloud-thread latex-cloud-evidence-record" key={record.id} aria-label={record.path}>
          <FileSummary file={record} />
          {record.why && <p className="latex-cloud-task-instructions" dir="auto">{record.why}</p>}
          <Actor actor={record.actor} committedAt={record.sharedAt} />
          <div className="latex-inline-actions">
            {canLocateImages && record.mediaType === savedImageEvidenceMediaType && record.revision === revision &&
              <Button disabled={Boolean(running || pending)} onClick={() => locateImage(record)}>
                {t('在 PDF 上查看', 'Show on PDF')}</Button>}
            <Button disabled={Boolean(running)} aria-expanded={confirmRevoke === record.id}
              onClick={() => setConfirmRevoke(confirmRevoke === record.id ? null : record.id)}>{confirmRevoke === record.id
                ? t('取消', 'Cancel') : t('撤回证据共享', 'Revoke evidence sharing')}</Button>
            {confirmRevoke === record.id && <Button variant="danger" disabled={Boolean(running)} onClick={() => revoke(record)}>
              {t('确认撤回', 'Confirm revocation')}</Button>}
          </div>
        </article>)}
        {listing && mayShare && !canPick && <p className="muted">{t('请先确认当前云端保存版本。', 'Confirm the current saved cloud version first.')}</p>}
        {prepared && !preview && <p role="status">{t('文件预览已过期。请刷新并重新预览。', 'The file preview is out of date. Refresh and preview it again.')}</p>}
        {canPick && paths.length > 0 && <div className="latex-dialog-form">
          <label><span id={fileLabel}>{mixedFiles ? t('已保存的项目文件', 'Saved project file') : t('已保存的 .txt 文件', 'Saved .txt file')}</span>
            <select aria-labelledby={fileLabel} value={selection.path} disabled={Boolean(running || pending)}
              onChange={event => choose('path', event.target.value)}>
              <option value="">{t('请选择文件', 'Choose a file')}</option>
              {paths.map(path => <option key={path} value={path}>{path}</option>)}
            </select>
          </label>
          <label><span id={threadLabel}>{t('关联批注线程', 'Linked review thread')}</span>
            <select aria-labelledby={threadLabel} value={selection.thread} disabled={Boolean(running || pending)}
              onChange={event => choose('thread', event.target.value)}>
              <option value="">{t('请选择批注线程', 'Choose a review thread')}</option>
              {threadIds.map(id => <option key={id} value={String(id)}>{t('线程 {number}', 'Thread {number}', { number: formatNumber(id) })}</option>)}
            </select>
          </label>
          {selectedImage && <label><span id={reasonLabel}>{t('为什么这条证据相关', 'Why this evidence belongs here')}</span>
            <textarea aria-labelledby={reasonLabel} value={selection.why} maxLength={maxSavedImageEvidenceReasonLength} required dir="auto"
              disabled={Boolean(running || pending)} onChange={event => choose('why', event.target.value)} />
          </label>}
          {!preview && <Button disabled={Boolean(running || pending || !selection.path || !selection.thread ||
            selectedImage && !isSavedImageEvidenceReason(selection.why))} onClick={prepare}>
            {t('预览要共享的文件', 'Preview the file to share')}</Button>}
          {preview && <section aria-label={preview.binary ? t('要共享的图片', 'Image to share') : t('要共享的文本', 'Text to share')}
            tabIndex={-1} ref={previewFocus}>
            <p>{preview.binary ? t('有权读取此项目和任务共享证据的已连接应用可读取这份图片副本。',
              'Connected apps with access to shared evidence for this project and task can read this copy of the image.') :
              t('有权读取此项目和任务共享证据的已连接应用可读取这份文本副本。',
              'Connected apps with access to shared evidence for this project and task can read this copy of the text.')}</p>
            <FileSummary file={preview} />
            {preview.binary ? <><p className="latex-cloud-task-instructions" dir="auto">{preview.why}</p>
              <SavedEvidenceImage path={preview.path} binary={preview.binary} width={preview.width} height={preview.height}
                loaded={valid => imageLoaded(preview, valid)} /></> :
              <pre className="latex-cloud-task-instructions" dir="auto">{preview.text}</pre>}
            <Button variant="primary" disabled={Boolean(running || !readyToShare)} onClick={share}>{pending
              ? t('重试共享同一条证据', 'Retry sharing this evidence') : t('共享证据', 'Share evidence')}</Button>
          </section>}
        </div>}
        {canPick && paths.length === 0 && <p className="muted">{imagesEnabled
          ? t('此云端版本没有可共享的 .txt 或 .png 文件。', 'This cloud version has no .txt or .png files available to share.')
          : t('此云端版本没有可共享的 .txt 文件。', 'This cloud version has no .txt files available to share.')}</p>}
      </>}
    </section>}
  </details>;
}
