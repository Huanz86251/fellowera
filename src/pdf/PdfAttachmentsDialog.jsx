import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, Eye, FileArchive, FileSpreadsheet, MapPin, Paperclip, Pencil, Plus, Trash2, X } from 'lucide-react';
import { cleanFilename, saveCopy } from '../shared/io.js';
import { normalizeDigits } from '../shared/locale-number.js';
import { useLanguage } from '../shared/locale.jsx';
import { attachmentOpenFailure } from './PdfAttachmentsEntry.jsx';
import { Button, Dialog, DiagnosticDetails, DownloadCopyNotice, Empty, IconButton, Loader, Pagination, Segmented, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { attachmentAddOps, attachmentRemoveOps, downloadAttachmentData, loadNativeAttachments, runAttachmentObjectTask } from './attachment-client.js';
import { cancellable, startEditor } from './edit/session.js';
import { AttachmentPlacement, EmbeddedAttachmentPreview, makeAttachmentPreview } from './PdfAttachmentPreview.jsx';
import { usePdfRequest } from './usePdfValue.js';
import { attachmentArchiveName, attachmentLimitNotice, attachmentLimits, attachmentName, canReadAttachment, filterPdfAttachments, makeAttachmentArchive,
  resolveDocumentAttachmentNames, stagePdfAttachments } from './pdf-attachments.js';
import { pdfAttachmentsTitle } from './tool-catalog.js';
import './pdf-attachments.css';

const pageSize = 16;
const removeAllowed = (row, document, pin) => row.kind === 'document' ? document : row.kind === 'pin' && pin && !row.locked;
const readFailures = {
  download: ['无法下载附件。', 'Could not download the attachment.'],
  zip: ['无法创建附件 ZIP。', 'Could not create the attachment ZIP.'],
  table: ['无法打开内嵌的表格。', 'Could not open the attached spreadsheet.'],
};
const fileRelationships = {
  Source: ['原始文件', 'Source file'],
  Data: ['关联数据', 'Related data'],
  Alternative: ['替代版本', 'Alternative version'],
  Supplement: ['补充文件', 'Supporting file'],
  EncryptedPayload: ['加密附件', 'Encrypted attachment'],
  FormData: ['表单数据', 'Form data'],
  Schema: ['数据结构说明', 'Data schema'],
};

function attachmentOrigin(row, t, formatNumber) {
  if (row.kind === 'document') return t('文档附件', 'Document attachment');
  if (row.kind === 'pin') return t('第 {page} 页的附件', 'Pinned on page {page}', { page: formatNumber(row.page) });
  return Object.hasOwn(fileRelationships, row.relationship) ? t(...fileRelationships[row.relationship]) : t('关联文件', 'Associated file');
}

// Preserve the original file specification for lookups and metadata verification.
const displayName = (name) => cleanFilename(name) || attachmentName(name);
const attachmentLabelKey = (name) => displayName(name).normalize('NFC').trim().replace(/\s+/gu, ' ');

function duplicateAttachmentLabels(rows, t, formatNumber) {
  const byName = new Map();
  for (const row of rows) {
    const name = attachmentLabelKey(row.name);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(row);
  }

  const labels = new Map();
  // A filename can include the same location text as a generated label.
  const used = new Set(byName.keys());
  for (const copies of byName.values()) {
    if (copies.length < 2) continue;
    const byOrigin = new Map();
    for (const row of copies) {
      const origin = attachmentOrigin(row, t, formatNumber);
      if (!byOrigin.has(origin)) byOrigin.set(origin, []);
      byOrigin.get(origin).push(row);
    }
    for (const [origin, entries] of byOrigin) {
      let ordinal = 1;
      for (const { key, name: originalName } of entries) {
        const name = displayName(originalName);
        let label = `${name} (${origin})`;
        if (entries.length > 1 || used.has(attachmentLabelKey(label))) {
          do {
            const item = t('第 {count} 项', 'Item {count}', { count: formatNumber(ordinal++) });
            label = `${name} (${origin} · ${item})`;
          } while (used.has(attachmentLabelKey(label)));
        }
        used.add(attachmentLabelKey(label));
        labels.set(key, label);
      }
    }
  }
  return labels;
}

function ReaderAttachments({ source, signal, close, ...props }) {
  const { t, direction } = useLanguage();
  const [attempt, retry] = useState(0);
  const native = usePdfRequest(attempt, signal, async (request) => {
    const opened = await startEditor(source.file, { password: source.password, signal: request });
    try {
      const { pages } = await cancellable(opened.document.pages.list(), request);
      return { doc: opened.document, pages };
    } catch (error) {
      await opened.close();
      throw error;
    }
  });
  if (native.value) return <AttachmentList {...props} {...native.value} signal={signal}
    close={close} loadFile={() => source.file} revision={0} />;
  return <Dialog title={t(...pdfAttachmentsTitle)} dir={direction} dismiss={close}>
    {native.error ? <><p role="alert">{t(...attachmentOpenFailure)}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={native.error} />
      <Button onClick={() => retry(attempt + 1)}>{t('重试', 'Retry')}</Button></> :
      <Loader>{t('正在读取附件…', 'Reading attachments…')}</Loader>}
  </Dialog>;
}

export function PdfAttachmentsDialog(props) {
  return props.doc ? <AttachmentList {...props} /> : <ReaderAttachments {...props} />;
}

function AttachmentList({ doc, pages, revision, signal, filename, currentPage, loadFile, encrypted, canRead, canEditDocument,
  canEditPin, canEditDetails, initialMode = 'list', onEdit, locate, render, preview, place, mutate, updateDetails, tableWorkspace, close, report }) {
  const { direction, t, formatNumber } = useLanguage();
  const [attempt, retry] = useState(0);
  const version = revision + ':' + attempt;
  const native = usePdfRequest(version, signal, (request) => loadNativeAttachments(doc, pages, request));
  const associated = usePdfRequest(encrypted ? null : version, signal, async (request) => {
    const file = await loadFile(request);
    const list = await runAttachmentObjectTask('list', { file }, request);
    return { ...list, file };
  });
  const rows = useMemo(() => [...resolveDocumentAttachmentNames(native.value?.rows ?? [], associated.value?.documentNames, associated.pending),
    ...(associated.value?.rows ?? [])], [native.value, associated.value, associated.pending]);
  const labels = useMemo(() => duplicateAttachmentLabels(rows, t, formatNumber), [rows, t, formatNumber]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [offset, setOffset] = useState(0);
  const [checked, setChecked] = useState(new Set());
  const [active, setActive] = useState(null);
  const [mode, setMode] = useState(initialMode);
  const [status, setStatus] = useState('');
  const [issue, setIssue] = useState('');
  const [job, setJob] = useState('');
  const [archiveProgress, setArchiveProgress] = useState(null);
  const lock = useRef(false);
  const operation = useRef(null);
  const [search, focusSearch] = useFocusRequest();
  const [detailButton, focusDetails] = useFocusRequest();
  const selected = rows.filter(({ key }) => checked.has(key));
  const inventory = associated.pending ? native.value?.rows ?? [] : rows;
  const selectionComplete = !associated.pending || selected.length === inventory.filter(({ key }) => checked.has(key)).length;
  const matched = useMemo(() => filterPdfAttachments(rows, query, kind), [rows, query, kind]);
  const start = Math.min(offset, Math.max(0, Math.ceil(matched.length / pageSize) - 1) * pageSize);
  // Expose native rows early only when the remaining scan can append, not insert
  // above a tap in progress (legacy document names can be pending confirmation).
  const pendingPrefix = native.pending || (associated.pending && rows.length !== inventory.length);
  const visible = pendingPrefix ? [] : matched.slice(start, start + pageSize);
  const hiddenSelection = selected.length - matched.filter(({ key }) => checked.has(key)).length;
  const row = active && rows.find(({ key }) => key === active);
  const editable = canEditDocument || canEditPin;
  const canStartAdding = editable && !native.pending && native.value && !native.value.issues.length;
  const adding = mode === 'add' && canStartAdding;
  const removable = selected.filter((item) => removeAllowed(item, canEditDocument, canEditPin));
  const count = rows.length;

  function toggle(key) {
    setChecked((prior) => {
      const next = new Set(prior);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function browse(keepDetails = false) {
    setMode('list');
    setIssue('');
    if (keepDetails) focusDetails();
    else focusSearch();
  }
  function show(item) {
    setActive(item.key);
    setMode('list');
    setIssue('');
    setStatus('');
    focusDetails();
  }
  function dismiss() {
    if (job === 'edit') return;
    operation.current?.abort();
    close();
  }
  function read(item, request) {
    if (!canRead) throw new Error(t('该 PDF 限制提取附件。', 'This PDF restricts attachment extraction.'));
    return downloadAttachmentData(doc, item, associated.value?.file, request);
  }
  async function run(kind, action) {
    if (lock.current) return;
    lock.current = true;
    setJob(kind);
    setIssue('');
    setStatus('');
    setArchiveProgress(null);
    const controller = new AbortController();
    operation.current = controller;
    const request = AbortSignal.any([signal, controller.signal]);
    try { return await action(request); }
    catch (error) {
      if (!request.aborted && error.name !== 'AbortError') {
        const reason = readFailures[kind];
        setIssue(reason ? { reason, detail: error.message } : error.message);
      }
    } finally {
      lock.current = false;
      operation.current = null;
      if (!request.aborted) setJob('');
    }
  }
  async function download(item) {
    await run('download', async (request) => {
      const name = attachmentName(item.name);
      const result = await saveCopy(name, item.sizeBytes ?? 0, async () =>
        new Blob([await read(item, request)], { type: 'application/octet-stream' }), request);
      setStatus(<DownloadCopyNotice name={name} written={result === 'written'} />);
    });
  }
  async function downloadSelected() {
    await run('zip', async (request) => {
      const name = attachmentArchiveName(filename);
      const size = selected.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0);
      const total = selected.length;
      const result = await saveCopy(name, size, () => {
        setArchiveProgress({ completed: 0, total });
        return makeAttachmentArchive(selected, read, request, (completed) => {
          if (!request.aborted) setArchiveProgress({ completed, total });
        });
      }, request);
      setStatus(<DownloadCopyNotice name={name} written={result === 'written'} />);
    });
  }
  async function openTable(item) {
    await run('table', async (request) => {
      const blob = new Blob([await read(item, request)]);
      await tableWorkspace.open(blob, attachmentName(item.name), request);
      close();
    });
  }
  function applyEdit(action, message, after = () => {}) {
    return run('edit', async () => {
      const result = await action(setIssue);
      if (!result) return;
      after();
      browse();
      setStatus(message);
      report(message);
    });
  }
  const allowDownloads = canRead && selectionComplete && selected.length > 0 && selected.every(canReadAttachment);
  const scanFailed = Boolean(native.error || native.value?.issues.length || associated.error);
  const partial = scanFailed || (encrypted && canRead);
  const archive = job === 'zip' ? archiveProgress : null;
  const packing = archive && archive.completed < archive.total;
  return <Dialog title={t(...pdfAttachmentsTitle)} className="pdf-attachments" dir={direction} dismiss={dismiss}>
    <div className="attachments-file"><Paperclip size={16} aria-hidden="true" /><span title={filename} dir="auto">{filename}</span>
      <strong>{count === 1 ? t('1 个文件', '1 file') : t('{count} 个文件', '{count} files', { count: formatNumber(count) })}</strong></div>
    {(mode === 'list' || mode === 'add' && !adding) && <>
      <div className="attachments-toolbar">
        <input ref={search} type="search" aria-label={t('搜索附件', 'Search attachments')} value={query}
          placeholder={t('搜索文件名或说明', 'Search names or descriptions')} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
        <select aria-label={t('附件位置', 'Attachment location')} value={kind}
          onChange={(event) => { setKind(event.target.value); setOffset(0); }}>
          <option value="">{t('所有位置', 'All locations')}</option>
          <option value="document">{t('文档附件', 'Document attachments')}</option>
          <option value="pin">{t('页面附件', 'Page attachments')}</option>
          <option value="associated">{t('关联文件', 'Associated files')}</option>
        </select>
        {editable && <Button icon={Plus} variant="primary" disabled={Boolean(job) || !canStartAdding}
          onClick={() => { setIssue(''); setStatus(''); setMode('add'); }}>{t('添加文件', 'Add files')}</Button>}
        {onEdit && <Button icon={Pencil} disabled={Boolean(job)} onClick={onEdit}>{t('编辑附件', 'Edit attachments')}</Button>}
      </div>
      {!canRead && <p className="muted">{t('此 PDF 的权限限制下载和预览附件。', 'This PDF restricts downloading and previewing attachments.')}</p>}
      {visible.length ? <div className="attachments-content">
        <div>
          <ul className="attachment-list" aria-label={t('文件', 'Files')}>
            {visible.map((item) => {
              const filename = displayName(item.name);
              const name = labels.get(item.key) ?? filename;
              return <li key={item.key} className={active === item.key ? 'attachment-list-active' : ''}>
                <input type="checkbox" aria-label={t('选择 {name}', 'Select {name}', { name })} checked={checked.has(item.key)}
                  onChange={() => toggle(item.key)} disabled={Boolean(job)} />
                <button type="button" className="attachment-name" aria-pressed={active === item.key} title={filename}
                  disabled={Boolean(job)} onClick={() => show(item)}>
                  <strong dir="auto">{filename}</strong><span>{attachmentOrigin(item, t, formatNumber)}</span>
                </button>
                <IconButton icon={ArrowDownToLine} label={t('下载 {name}', 'Download {name}', { name })}
                  disabled={Boolean(job) || !canRead || !canReadAttachment(item)} onClick={() => download(item)} />
              </li>;
            })}
          </ul>
          {matched.length > pageSize && <Pagination offset={start} total={matched.length} size={pageSize}
            onChange={setOffset} countLabel={t('个文件', 'files')} />}
        </div>
        {row && <AttachmentDetails key={version + row.key} row={row} signal={signal} read={read} detailButton={detailButton}
          canRead={canRead} busy={Boolean(job)} locate={locate} openTable={tableWorkspace && !tableWorkspace.hasWorkbook &&
            /\.(xlsx|xlsm|csv|tsv)$/i.test(row.name) ? () => openTable(row) : undefined}
          download={() => download(row)} edit={canEditDetails && removeAllowed(row, canEditDocument, canEditPin) ?
            () => { setIssue(''); setMode('details'); } : undefined} />}
      </div> : !native.pending && !associated.pending && !partial &&
        <Empty icon={Paperclip} title={count ? t('没有符合条件的附件', 'No matching attachments') : t('没有附件', 'No attachments')}>
          {count ? t('换一个搜索词或位置。', 'Try a different search or location.') : editable ?
            t('可将文件附在整份 PDF 上，或把它放到页面上。', 'Attach files to the PDF or pin a file to a page.') : undefined}
        </Empty>}
      {selected.length > 0 && <div className="attachment-selection">
        <strong>{t('已选 {count} 项', '{count} selected', { count: formatNumber(selected.length) })}</strong>
        {hiddenSelection > 0 && <span className="muted">{t('有 {count} 个已选文件被筛选隐藏', '{count} hidden by filters',
          { count: formatNumber(hiddenSelection) })}</span>}
        <Button onClick={() => setChecked(new Set())} disabled={Boolean(job)}>{t('清除选择', 'Clear selection')}</Button>
        {canRead && <Button icon={FileArchive} disabled={Boolean(job) || !allowDownloads || selected.length > attachmentLimits.count}
          onClick={downloadSelected}>{t('下载 ZIP', 'Download ZIP')}</Button>}
        {removable.length > 0 && <Button icon={Trash2} disabled={Boolean(job) || !selectionComplete}
          onClick={() => { setIssue(''); setStatus(''); setMode('remove'); }}>{t('移除所选', 'Remove selected')}</Button>}
      </div>}
      {(native.pending || associated.pending) && <Loader>{t('正在检查附件和关联文件…', 'Checking attachments and associated files…')}</Loader>}
      {partial && <div className="attachment-notice" role="status">
        <span>{t('部分附件位置读取失败，附件列表可能不完整。', 'Some attachment locations could not be read. The list may be incomplete.')}</span>
        {scanFailed && <Button onClick={() => retry(attempt + 1)} disabled={Boolean(job) || native.pending || associated.pending}>{t('重试', 'Retry')}</Button>}
      </div>}
    </>}
    {adding && <AttachmentAdd {...{ pages, currentPage, signal, render, preview, place, canEditDocument, canEditPin }}
      rows={inventory} busy={Boolean(job)} goBack={browse} save={(ops, count) => applyEdit((fail) => mutate(ops, fail),
        t('已添加附件数：{count}', 'Attachments added: {count}', { count: formatNumber(count) }))} />}
    {mode === 'details' && row && <AttachmentEditDetails row={row} rows={inventory} busy={Boolean(job)} goBack={() => browse(true)}
      save={(changes) => applyEdit((fail) => updateDetails(row, changes, fail), t('已保存附件详情。', 'Attachment details saved.'))} />}
    {mode === 'remove' && <section className="attachment-form">
      <h3>{t('移除 {count} 个附件条目？', 'Remove {count} attachment entries?', { count: removable.length }, 'Remove {count} attachment entry?')}</h3>
      <ul className="attachment-remove-list">{removable.map((item) => <li key={item.key}><bdi>{displayName(item.name)}</bdi></li>)}</ul>
      <p>{t('通过 PDF 其他位置关联的文件，仍可在相应位置找到。', 'Files linked elsewhere in this PDF stay available at those locations.')}</p>
      {removable.length !== selected.length && <p>{t('其余选中文件受权限或关联关系保护，将保留。', 'The other selected files have restrictions or associations that keep them in the PDF.')}</p>}
      <div className="attachments-toolbar">
        <Button onClick={() => browse()} disabled={Boolean(job)}>{t('返回', 'Back')}</Button>
        <Button icon={Trash2} variant="primary" disabled={Boolean(job) || !selectionComplete || !removable.length}
          onClick={() => applyEdit((fail) => mutate(attachmentRemoveOps(removable), fail), t('已移除附件条目。可在编辑器撤销。',
            'Attachment entries removed. You can undo this in the editor.'), () => {
              const removed = new Set(removable.map(({ key }) => key));
              setChecked(new Set([...checked].filter((key) => !removed.has(key))));
              if (removed.has(active)) setActive(null);
            })}>{t('确认移除', 'Remove entries')}</Button>
      </div>
    </section>}
    {issue && (!issue.reason ? <p className="attachment-notice" role="alert"><FailureMessage failure={issue} /></p> : <>
      <p className="attachment-notice" role="alert">{t(...issue.reason)}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={issue.detail} />
    </>)}
    {job && <Loader value={packing ? archive.completed : undefined} max={packing ? archive.total : undefined}
      phase={archive ? (packing ? 'zip-members' : 'zip-finish') : job}>
      {packing ? t('正在打包 {current} / {total}', 'Packing {current} of {total}',
        { current: formatNumber(archive.completed), total: formatNumber(archive.total) }) : archive ?
        t('正在准备 ZIP…', 'Preparing ZIP…') : status || t('正在处理附件…', 'Working with attachments…')}
    </Loader>}
    {!job && status && <p role="status" className="attachment-notice" dir={direction}><span>{status}</span></p>}
  </Dialog>;
}

function AttachmentDetails({ row, signal, read, detailButton, canRead, busy, locate, edit, openTable, download }) {
  const { t, formatNumber, locale } = useLanguage();
  const [attempt, preview] = useState(0);
  const result = usePdfRequest(attempt || null, signal, async (request) => row.sizeBytes > attachmentLimits.preview ? { limited: true } :
    makeAttachmentPreview(attachmentName(row.name), await read(row, request), request));
  const enabled = canRead && canReadAttachment(row);
  return <section className="attachment-details" aria-label={t('文件详情', 'File details')}>
    <h3 ref={detailButton} tabIndex={-1} dir="auto">{displayName(row.name)}</h3>
    <p className="attachment-detail-meta" title={row.mimeType ?? undefined}>{attachmentOrigin(row, t, formatNumber)}
      {row.sizeBytes != null && <> · <bdi dir="ltr">{sizeLabel(row.sizeBytes, locale)}</bdi></>}</p>
    {row.description && <p className="attachment-description" dir="auto">{row.description}</p>}
    {row.kind === 'associated' && row.pages.length > 0 && <p className="attachment-detail-meta">{t('关联页面', 'Associated pages')} {row.pages.map(formatNumber).join(', ')}</p>}
    {!canReadAttachment(row) && <p className="muted">{t('该附件超过 64 MiB。', 'This attachment exceeds 64 MiB.')}</p>}
    <div className="attachment-detail-actions">
      {enabled && <Button icon={Eye} disabled={busy || result.pending}
        onClick={() => preview(attempt + 1)}>{result.error ? t('重试预览', 'Retry preview') : t('预览文件', 'Preview file')}</Button>}
      {enabled && <Button icon={ArrowDownToLine} disabled={busy} onClick={download}>{t('下载文件', 'Download file')}</Button>}
      {openTable && enabled && <Button icon={FileSpreadsheet} disabled={busy} onClick={openTable}>{t('打开表格', 'Open spreadsheet')}</Button>}
      {locate && row.page && <Button icon={MapPin} disabled={busy}
        onClick={() => locate(row)}>{t('查看第 {page} 页', 'Go to page {page}', { page: formatNumber(row.page) })}</Button>}
      {edit && <Button icon={Pencil} disabled={busy} onClick={edit}>{t('编辑文件详情', 'Edit file details')}</Button>}
    </div>
    {result.pending && <Loader>{t('正在读取预览…', 'Reading preview…')}</Loader>}
    {result.error && <><p role="alert">{t('无法预览这份附件。', 'Could not preview this attachment.')}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={result.error} /></>}
    <EmbeddedAttachmentPreview preview={result.value} />
  </section>;
}

function AttachmentAdd({ pages, currentPage, rows, signal, canEditDocument, canEditPin, render, preview, place, busy, goBack, save }) {
  const { locale, t, formatNumber } = useLanguage();
  const input = useRef(null);
  const [picker, focusPicker] = useFocusRequest();
  useEffect(() => { focusPicker(); }, [focusPicker]);
  const nextFile = useRef(0);
  const [files, setFiles] = useState([]);
  const [purpose, setPurpose] = useState(canEditDocument ? 'document' : 'pin');
  const [pageNumber, setPageNumber] = useState(() => new Intl.NumberFormat(locale, { useGrouping: false }).format(currentPage));
  const [rect, setRect] = useState(null);
  const [error, setError] = useState('');
  const pinned = purpose === 'pin';
  const physical = normalizeDigits(pageNumber).trim();
  const page = /^\d+$/u.test(physical) ? pages[Number(physical) - 1] : undefined;
  const prepared = stagePdfAttachments(files, rows, pinned);
  function add(batch) {
    if (busy || !batch?.length) return;
    try {
      const next = [...files, ...Array.from(batch, (file) => ({ id: nextFile.current++, file, description: '' }))];
      stagePdfAttachments(next, rows, pinned);
      setFiles(next);
      setError('');
    } catch (error) { setError(error.message === attachmentLimitNotice[1] ? t(...attachmentLimitNotice) : error.message); }
  }
  return <section className="attachment-form" aria-label={t('添加附件', 'Add attachments')}>
    <Segmented label={t('附件放置方式', 'Attachment placement')} value={purpose} onChange={(next) => { setPurpose(next); setRect(null); }}
      items={[{ id: 'document', label: t('附在文档中', 'Attach to document'), disabled: !canEditDocument || busy },
        { id: 'pin', label: t('放在页面上', 'Pin to a page'), disabled: !canEditPin || busy }]} />
    <div className="attachment-drop" onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => { event.preventDefault(); event.stopPropagation(); add(event.dataTransfer.files); }}>
      <input ref={input} type="file" multiple={!pinned} hidden aria-label={t('选择附件文件', 'Choose files to attach')}
        disabled={busy} onChange={(event) => { add(event.target.files); event.target.value = ''; }} />
      <Button ref={picker} icon={Plus} disabled={busy} onClick={() => input.current.click()}>{t('选择文件', 'Choose files')}</Button>
      <span>{t('也可以将文件拖到这里', 'Or drop files here')}</span>
      <span className="muted">{t(...attachmentLimitNotice)}</span>
    </div>
    {files.length > 0 && <ul className="attachment-staged">
      {files.map(({ id, file, description }, index) => <li key={id}>
        <div><strong dir="auto">{prepared[index].name}</strong><span dir="ltr">{sizeLabel(file.size, locale)}</span></div>
        <label className="field"><span>{t('说明（可选）', 'Description (optional)')}</span>
          <input value={description} maxLength={1000} disabled={busy}
            onChange={(event) => setFiles(files.map((entry) => entry.id === id ? { ...entry, description: event.target.value } : entry))} /></label>
        <IconButton icon={X} label={t('取消添加 {file}', 'Unstage {file}', { file: prepared[index].name })}
          disabled={busy} onClick={() => setFiles(files.filter((entry) => entry.id !== id))} />
      </li>)}
    </ul>}
    {pinned && <>
      {files.length !== 1 ? <p>{t('每个页面图标可放置一个附件。', 'Choose one file for each page pin.')}</p> :
        <div className="attachment-pin">
          <label className="field"><span>{t('实际页码', 'Physical page number')}</span>
            <input type="text" inputMode="numeric" dir="ltr" aria-invalid={Boolean(physical && !page) || undefined} value={pageNumber} disabled={busy}
              onChange={(event) => { setPageNumber(event.target.value); setRect(null); }} /></label>
          {page ? <AttachmentPlacement page={page} preview={preview} render={render} signal={signal} rect={rect}
            choose={(point) => { if (!busy) setRect(place(page, point)); }} /> :
            <p>{t('输入 {first} 到 {last} 之间的页码。', 'Enter a page from {first} to {last}.',
              { first: formatNumber(1), last: formatNumber(pages.length) })}</p>}
          <p>{rect ? t('已选位置，可点预览重新放置。', 'Position selected. Select the preview again to move it.') :
            t('点击预览，选择放置位置。使用键盘时，按 Enter 放在页面中央。', 'Select a spot on the preview. With the keyboard, press Enter to use the page center.')}</p>
        </div>}
    </>}
    {error && <p role="alert"><FailureMessage failure={error} /></p>}
    <div className="attachments-toolbar">
      <Button icon={ArrowLeft} disabled={busy} onClick={() => goBack()}>{t('返回', 'Back')}</Button>
      <Button icon={pinned ? MapPin : Paperclip} variant="primary" disabled={busy || !files.length || pinned && (!rect || !page || files.length !== 1)}
        onClick={() => save(attachmentAddOps(prepared, pinned ? page : null, rect), prepared.length)}>
        {pinned ? t('放置附件', 'Place attachment') : t('附加文件', 'Attach files')}
      </Button>
    </div>
  </section>;
}

function AttachmentEditDetails({ row, rows, busy, goBack, save }) {
  const { t } = useLanguage();
  const [name, setName] = useState(displayName(row.name));
  const [description, setDescription] = useState(row.description ?? '');
  const normalized = name === displayName(row.name) ? row.name : attachmentName(name.trim());
  const duplicate = normalized !== row.name && rows.some((item) => item.key !== row.key && item.kind === row.kind &&
    [item.name, item.ref?.key].some((value) => value?.normalize('NFKC').toLowerCase() === normalized.normalize('NFKC').toLowerCase()));
  return <form className="attachment-form" onSubmit={(event) => {
    event.preventDefault();
    if (!busy && !duplicate && name.trim()) save({ name: normalized, description });
  }}>
    <label className="field"><span>{t('文件名', 'Filename')}</span>
      <input value={name} maxLength={240} onChange={(event) => setName(cleanFilename(event.target.value))} disabled={busy} required /></label>
    {normalized !== row.name && normalized !== name && <p>{t('保存为 ', 'Save as ') + normalized}</p>}
    {duplicate && <p role="alert">{t('该位置已有同名文件。', 'This location already contains a file with that name.')}</p>}
    <label className="field"><span>{t('说明', 'Description')}</span>
      <textarea rows={4} value={description} maxLength={1000} onChange={(event) => setDescription(event.target.value)} disabled={busy} /></label>
    <div className="attachments-toolbar">
      <Button icon={ArrowLeft} onClick={goBack} disabled={busy}>{t('返回', 'Back')}</Button>
      <Button type="submit" variant="primary" disabled={busy || duplicate || !name.trim() || normalized === row.name && description === (row.description ?? '')}>
        {t('保存详情', 'Save details')}</Button>
    </div>
  </form>;
}
