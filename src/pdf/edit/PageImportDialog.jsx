import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { RecognitionLoader } from '../RecognitionLoader.jsx';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Bookmark, Check, Eye, FileCheck2, FilePlus2, Files, GripVertical, Image, Table2, X } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, Empty, IconButton, Loader, Pagination, Segmented, number, sizeLabel, useFocusRequest } from '../../shared/ui.jsx';
import { BookmarkList } from '../BookmarkList.jsx';
import { bookmarkTree, selectSourceBookmarks } from '../bookmarks.js';
import { pageSelection, pastePageRange } from '../delivery.js';
import { startPdf } from '../engine.js';
import { PhotoPageOptions } from '../PhotoPageOptions.jsx';
import { defaultOcrLanguage } from '../ocr-languages.js';
import { PhotoSourceReview, PhotoSourceTask, stalePhotoBreaks } from '../PhotoSourceReview.jsx';
import { defaultPhotoLayout, photoPaperBox, photoPdfLimits } from '../photo-pdf-layout.js';
import { readPageAssemblySource } from '../tagged-pages-client.js';
import { usePdfValue } from '../usePdfValue.js';
import { PageThumbnail } from './PageThumbnail.jsx';
import { assemblyBatchSize, assemblyPageOrder, assemblySourceLabel, assemblySourceOrdinals, pageImportBatchLimit } from './page-import.js';
import { pageImportFileLimit, readPageImportBookmarks, renderImportPage } from './page-source-preview.js';
import { photoInputBytes } from './photo-input.js';
import { readPhotoThumbnail } from './photo-processor.js';
import { isPhotoInput, neutralPhotoSettings, photoInputAccept } from './photo-settings.js';
import './file-picker.css';
import './page-import.css';

const pageWindow = 24;
const mappingWindow = 8;
const resultWindow = 8;
const emptyBookmarks = { items: [], incomplete: false };
const pdfAccept = '.pdf,application/pdf';

function GeneratedPagesPlacement({ row, targets, order, sourceLabel, busy, update }) {
  const { t } = useLanguage();
  const destination = targets.find(({ id }) => id === row.placement?.source);
  const first = order.findIndex(({ id }) => id === row.id);
  return <fieldset className="page-import-generated-placement" disabled={busy}>
    <label className="field">{row.photo ? t('照片放在哪里', 'Photo placement') : t('工作表放在哪里', 'Worksheet placement')}
      <select value={row.placement?.source ?? ''} onChange={(event) => {
        const target = targets.find(({ id }) => id === Number(event.target.value));
        update({ placement: target ? { source: target.id, page: String(target.numbers[0]) } : null });
      }}>
        <option value="">{t('按文件顺序放置', 'In file order')}</option>
        {row.placement && !destination && <option value={row.placement.source} disabled>{t('原目标已不可用', 'Previous destination unavailable')}</option>}
        {targets.map((target) => <option key={target.id} value={target.id}>
          {t('插到此文件的某一页前 · ', 'Before a page of ') + sourceLabel(target)}
        </option>)}
      </select>
    </label>
    {destination && <label className="field">{t('插入到来源第几页前', 'Before source page')}
      <input value={row.placement.page} inputMode="numeric" maxLength={7} onChange={(event) =>
        update({ placement: { ...row.placement, page: event.target.value } })} />
    </label>}
    {first >= 0 && <p className="muted">{t('从合并后的第 {page} 页开始。', 'Starts on page {page} of the result.', { page: number(first + 1) })}</p>}
  </fieldset>;
}

function AssemblyOrder({ selected, order, sourceLabel }) {
  const { t } = useLanguage();
  const names = new Map(selected.map((row) => [row.id, { name: sourceLabel(row), photo: row.photo, worksheet: row.worksheet }]));
  const sections = [];
  for (const [index, { id }] of order.entries()) {
    const previous = sections.at(-1);
    if (previous?.id === id) previous.last = index + 1;
    else sections.push({ id, first: index + 1, last: index + 1 });
  }
  return <details className="page-import-assembly-order" open>
    <summary>{t('合并页序 · {count} 页', 'Result order · {count} pages', { count: order.length })}</summary>
    <ol>{sections.map(({ id, first, last }) => <li key={first}>
      <span>{first === last ? t('第 {page} 页', 'Page {page}', { page: number(first) }) : t('第 {first}–{last} 页', 'Pages {first}–{last}', { first: number(first), last: number(last) })}</span>
      <span dir="auto">{names.get(id).photo && <Image size={14} aria-hidden="true" />}
        {names.get(id).worksheet && <Table2 size={14} aria-hidden="true" />}{names.get(id).name}
        {names.get(id).worksheet && <small>{names.get(id).worksheet.sheet} · {names.get(id).worksheet.range}</small>}</span>
    </li>)}</ol>
  </details>;
}

function AlternateSourceOptions({ row, busy, update }) {
  const { t } = useLanguage();
  return <fieldset className="page-import-alternate-source" disabled={busy}>
    <label className="field">{t('取页方向', 'Page direction')}
      <select value={row.reversePages ? 'reverse' : 'forward'} onChange={(event) => update({ reversePages: event.target.value === 'reverse' })}>
        <option value="forward">{t('按所选页序', 'Selected order')}</option>
        <option value="reverse">{t('反转所选页序', 'Reverse selected order')}</option>
      </select>
    </label>
    <label className="field">{t('每次取几页', 'Pages at a time')}
      <input value={row.pagesPerTurn ?? '1'} inputMode="numeric" maxLength={15}
        aria-invalid={assemblyBatchSize(row.pagesPerTurn) === null}
        onChange={(event) => update({ pagesPerTurn: event.target.value })} />
    </label>
  </fieldset>;
}

function AlternateOrder({ selected, order, trailing, sourceLabel, busy, offset, setOffset, activeRow, returnRef, review }) {
  const { t } = useLanguage();
  const start = Math.min(offset, Math.floor((order.length - 1) / resultWindow) * resultWindow);
  const visible = order.slice(start, start + resultWindow);
  const sources = new Map(selected.map((row) => [row.id, row]));
  return <details className="page-import-assembly-order page-import-alternating-order" open>
    <summary ref={visible.some(({ id, page }) => activeRow === id + ':' + page) ? undefined : returnRef}>
      {t('核对交替页序 · {count} 页', 'Review alternating order · {count} pages', { count: number(order.length) })}</summary>
    {trailing.length > 0 && <ul className="page-import-trailing">
      {trailing.map(({ row, pages }) => <li key={row.id}>{t('其他来源取完后，继续放入“{file}”的 {count} 页。',
        pages === 1 ? '{count} page from “{file}” will follow after another file runs out.'
          : '{count} pages from “{file}” will follow after another file runs out.', { count: number(pages), file: sourceLabel(row) })}</li>)}
    </ul>}
    <ol start={start + 1}>{visible.map((entry, index) => {
      const { id, page } = entry, source = sources.get(id);
      const label = sourceLabel(source);
      const result = start + index + 1;
      const key = id + ':' + page;
      const generated = source.photo || source.worksheet;
      const caption = source.photo ? t('照片第 {page} 页', 'Photo page {page}', { page: number(page) }) :
        source.worksheet ? source.worksheet.sheet + ' · ' + source.worksheet.range :
          t('来源第 {page} 页', 'Source page {page}', { page: number(page) });
      return <li key={key}>
        <span>{t('第 {page} 页', 'Page {page}', { page: number(result) })}</span>
        {generated ? <span dir="auto">{label}<small>{caption}</small></span> :
          <Button icon={Eye} ref={activeRow === key ? returnRef : undefined} disabled={busy} onClick={() => review(entry)}
            aria-label={t('预览“{file}”原第 {page} 页', 'Preview {file}, source page {page}', { file: label, page: number(page) })}>
            <span dir="auto">{label}<small>{caption}</small></span>
          </Button>}
      </li>;
    })}</ol>
    {order.length > resultWindow && <Pagination offset={start} size={resultWindow} total={order.length}
      onChange={setOffset} countLabel={t('页结果', 'result pages')} />}
  </details>;
}

export function PageImportDialog({ doc, files, workbookCodec, WorksheetReview, initialSlot, destination, targetName, targets, revision, targetPreview,
  allowReadingTags, busy, progress, close, insert, replace, combine, active: visible = true }) {
  const { locale, t, formatNumber, direction } = useLanguage();
  const replacing = Boolean(targets?.length);
  const combining = Boolean(combine);
  const inserting = !replacing && !combining;
  const pageNumber = combining ? number : formatNumber;
  const physicalNumber = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }).format, [locale]);
  const bookmarkModeId = useId();
  const layerNoteId = useId();
  const sourceCountNote = useId();
  const [rows, setRows] = useState([]), [active, setActive] = useState(null), [preview, setPreview] = useState(null);
  const [slot, setSlot] = useState(() => inserting ? physicalNumber(initialSlot) : String(initialSlot));
  const [viewPage, setViewPage] = useState(null), [error, setError] = useState('');
  const [insertionProgress, setInsertionProgress] = useState(null);
  const [bookmarkMode, setBookmarkMode] = useState(() => combining ? 'group' : 'keep');
  const [alternate, setAlternate] = useState(false);
  const [resultOffset, setResultOffset] = useState(0);
  const [keepOpening, setKeepOpening] = useState(true);
  const [keepReadingTags, setKeepReadingTags] = useState(true);
  const [mappingOffset, setMappingOffset] = useState(0), [applying, setApplying] = useState(false), [canceled, setCanceled] = useState(false);
  const [photoLayout, setPhotoLayout] = useState(defaultPhotoLayout), [photoTask, setPhotoTask] = useState(null);
  const [recognizePhotos, setRecognizePhotos] = useState(false), [ocrLanguage, setOcrLanguage] = useState(() => defaultOcrLanguage(locale));
  const nextId = useRef(0), initialized = useRef(false), lastOpened = useRef(null);
  const applyJob = useRef(null), lastPair = useRef(null), lastResult = useRef(null), drag = useRef(null);
  const [previewHeading, focusPreview] = useFocusRequest();
  const [openedPage, focusOpenedPage] = useFocusRequest();
  const [bookmarkHeading, focusBookmarks] = useFocusRequest();
  const [mappingButton, focusMapping] = useFocusRequest();
  const [resultButton, focusResult] = useFocusRequest();
  const [applyButton, focusApply] = useFocusRequest({ preventScroll: true });
  const [stopButton, focusStop] = useFocusRequest({ preventScroll: true });
  const sourceInput = useRef(null);
  const returnToApply = useRef(false);
  const current = rows.find(({ id }) => id === active) ?? rows[0];
  const sourceOrdinals = useMemo(() => assemblySourceOrdinals(rows, !combining), [combining, rows]);
  const sourceLabel = ({ id, file }) => assemblySourceLabel(file.name, sourceOrdinals.get(id), formatNumber);
  const livePreview = visible && preview?.key === current?.id + ':' + current?.attempt ? preview : null;
  const reader = livePreview?.reader;
  const render = useCallback((index, width, signal) => renderImportPage(reader, index, width, signal, replacing), [reader, replacing]);
  const selection = current?.numbers ?? [];
  const [orderPrefix, orderSuffix] = t('页面顺序 · {order}', 'Page order · {order}').split('{order}');
  const displayedOrder = (numbers) => numbers.slice(0, 12).map(combining ? number : physicalNumber).join(', ') + (numbers.length > 12 ? ' …' : '');
  const sourceOutline = current?.outline ?? emptyBookmarks;
  const bookmarks = useMemo(() => bookmarkTree(sourceOutline.items), [sourceOutline]);
  const targetOutline = usePdfValue(replacing || combining ? null : doc.id, () => doc.outline.get());
  const outlineUnavailable = Boolean(targetOutline.error || targetOutline.value?.incomplete);
  const mode = replacing || outlineUnavailable ? 'none' : bookmarkMode;
  const selected = useMemo(() => rows.flatMap((row) => {
    if (!combining && row.issue) return [];
    const total = row.workbook ? row.worksheet?.total : row.photo ? (row.split?.cuts.length ?? 0) + 1 : row.total;
    const generated = row.worksheet || row.photo && row.preview;
    const numbers = generated ? Array.from({ length: total }, (_, index) => index + 1) : row.numbers;
    const ordinal = sourceOrdinals.get(row.id);
    const bookmarkFilename = combining ? row.file.name : assemblySourceLabel(row.file.name, ordinal, formatNumber);
    return numbers.length ? [{ ...row, total, numbers, sourceOrdinal: ordinal,
      bookmarks: selectSourceBookmarks(row.outline.items, numbers, mode, bookmarkFilename),
      keepTags: allowReadingTags && keepReadingTags && row.tagged && !row.encrypted,
    }] : [];
  }), [combining, rows, mode, allowReadingTags, keepReadingTags, sourceOrdinals, formatNumber]);
  const taggedInputs = selected.filter(({ tagged }) => tagged);
  const pendingRange = !combining && rows.find(({ rangePending }) => rangePending);
  const count = selected.reduce((total, { numbers }) => total + numbers.length, 0);
  const bookmarkCount = selected.reduce((total, { bookmarks }) => total + bookmarks.length, 0);
  const position = assemblyBatchSize(slot);
  const photoRows = rows.filter(({ photo }) => photo);
  const worksheetRows = rows.filter(({ workbook }) => workbook);
  const unprepared = worksheetRows.find(({ worksheet }) => !worksheet);
  // Reserve the order controls before scans finish so pending taps stay on the same source.
  const pdfCount = rows.length - photoRows.length - worksheetRows.length;
  const placedSources = selected.filter(({ photo, workbook }) => !photo && !workbook);
  const photoPages = selected.filter(({ photo }) => photo).reduce((total, row) => total + row.total, 0);
  const stalePhoto = photoRows.find((row) => stalePhotoBreaks(row, photoLayout));
  const { order, unplaced, invalidSize, needsPdfs, trailing } = useMemo(() => combining ? assemblyPageOrder(selected, alternate) : { order: [] },
    [combining, selected, alternate]);
  const showOrder = order.length > 0 && (alternate || photoRows.length > 0 || worksheetRows.length > 0);
  let invalidPaper = false;
  try {
    for (const { preview: photo } of photoRows) if (photo) photoPaperBox(photo.logicalWidth, photo.logicalHeight, photoLayout);
  } catch { invalidPaper = true; }
  const fits = combining ? selected.length >= 2 && !unplaced && !invalidSize && !needsPdfs && !stalePhoto && !invalidPaper && photoPages <= photoPdfLimits.pages &&
    !unprepared && rows.every((row) => (row.workbook || (row.photo ? row.preview : row.total)) && !row.issue) : replacing ?
    count === targets.length && !pendingRange : position !== null && position <= destination + 1 && !pendingRange;
  const first = order.length ? selected.find(({ id }) => id === order[0].id) : null;
  const openingIndex = first?.opening ? order.findIndex(({ id, page }) => id === first.id && page === first.opening.page) : -1;
  const possible = reader && current?.extractAllowed && (!(replacing || combining) || !current.encrypted);
  const byRange = possible ? pageSelection(current.range, current.total, current.total) : null;
  const mappings = replacing ? selected.flatMap((row) => row.numbers.map((number) => ({ row, number }))) : [];
  const comparison = replacing && viewPage != null ? targets[mappings.findIndex(({ row, number }) => row.id === current.id && number === viewPage)] : null;
  const pendingPhoto = (row) => row?.photo && !row.preview && !row.issue;
  const queued = combining && (current?.photo || current?.workbook || current?.total || current?.issue) ?
    pendingPhoto(current) ? current : rows.find((row) => row.id !== current.id && !row.workbook && !row.issue && (row.photo ? !row.preview : !row.total)) : null;
  const reviewing = photoTask && rows.find(({ id }) => id === photoTask.id);
  const addLabel = combining ? t('添加文件', 'Add files') : t('添加来源 PDF', 'Add source PDFs');
  const accepted = combining ? [pdfAccept, photoInputAccept, workbookCodec?.inputAccept].filter(Boolean).join(',') : pdfAccept;

  async function inspectForAssembly(row, signal) {
    const details = await readPageAssemblySource(row.file, signal);
    if (details.status === 'encrypted') throw new Error(t('请选择这份 PDF 的已解锁副本。', 'Choose an unlocked copy of this PDF.'));
    if (details.status === 'signed') throw new Error(t('请选择这份 PDF 的未签名副本。', 'Choose an unsigned copy of this PDF.'));
    if (!details.total) throw new Error(t('这份 PDF 没有可合并的页面。', 'This PDF has no pages to combine.'));
    return { ...details, extractAllowed: true, encrypted: false };
  }

  function acceptScan(row, details) {
    setRows((all) => all.map((item) => item.id === row.id && item.attempt === row.attempt ? { ...item, ...details,
      numbers: !item.total && details.extractAllowed && (combining || replacing && details.total === 1 && !details.encrypted) ?
        Array.from({ length: details.total }, (_, index) => index + 1) : item.numbers } : item));
  }

  function sourceIssue(row, issue, issueDetail) {
    setRows((all) => all.map((item) => item.id === row.id && item.attempt === row.attempt ? { ...item, issue, issueDetail } : item));
  }

  useEffect(() => {
    if (!initialized.current) { initialized.current = true; addFiles(files); }
    return () => { applyJob.current?.abort(); applyJob.current = null; };
  }, []);
  useEffect(() => {
    if (!visible || !current || current.photo || current.workbook || photoTask) return;
    const control = new AbortController();
    const key = current.id + ':' + current.attempt;
    if (!combining && current.issue) {
      setPreview({ key, issue: current.issue, issueDetail: current.issueDetail });
      return;
    }
    let source;
    let locked = false;
    setPreview(null);
    (async () => {
      if (combining && current.issue) throw new Error(current.issue);
      const scan = combining && !current.total ? await inspectForAssembly(current, control.signal) : null;
      control.signal.throwIfAborted();
      source = startPdf(current.file, control.signal, () => { locked = true; void source.close(); });
      const { total, extractAllowed, encrypted } = await source.info;
      if (combining && (encrypted || !extractAllowed || (scan?.total ?? current.total) !== total)) {
        throw new Error(t('无法确认来源 PDF 的页数或权限。', 'The page count or permissions for this PDF could not be verified.'));
      }
      const [tagged, outline] = await Promise.all([
        scan?.tagged ?? current.tagged ?? source.hasReadingTags().catch(() => false),
        scan?.outline ?? current.outline ?? (extractAllowed ? readPageImportBookmarks(current.file, source, control.signal)
          .catch(() => ({ items: [], incomplete: true })) : emptyBookmarks),
      ]);
      control.signal.throwIfAborted();
      acceptScan(current, { total, extractAllowed, encrypted, tagged, outline,
        ...(scan && { opening: scan.opening, layered: scan.layered }) });
      setPreview({ key, reader: source });
    })().catch((issue) => {
      if (control.signal.aborted) return;
      source?.close();
      const issueDetail = !combining && !locked ? issue.message : undefined;
      const message = locked ? t('打开这份 PDF 需要密码。请选择已解锁的副本。',
        'This PDF requires a password to open. Choose an unlocked copy.') : !combining ?
        t('无法打开来源 PDF。', 'Could not open the source PDF.') : issue.message;
      sourceIssue(current, message, issueDetail);
      setPreview({ key, issue: message, issueDetail });
    });
    return () => { control.abort(); source?.close(); };
  }, [visible, current?.id, current?.attempt, photoTask]);
  useEffect(() => {
    if (!visible || !queued || photoTask || applying) return;
    const control = new AbortController();
    const inspect = queued.photo ? readPhotoThumbnail(queued.file, queued.settings, control.signal).then((preview) => ({ preview })) :
      inspectForAssembly(queued, control.signal);
    inspect.then((details) => {
      if (!control.signal.aborted) acceptScan(queued, details);
    }).catch((issue) => { if (!control.signal.aborted) sourceIssue(queued, issue.message); });
    return () => control.abort();
  }, [visible, queued?.id, queued?.attempt, queued?.settings, photoTask, applying]);
  useEffect(() => {
    if (visible && reader && viewPage != null) focusPreview();
  }, [visible, reader, viewPage, focusPreview]);
  useLayoutEffect(() => {
    if (applying || busy || !returnToApply.current) return;
    returnToApply.current = false;
    if (document.activeElement === document.body) focusApply();
  }, [applying, busy, focusApply]);

  function addFiles(incoming) {
    if (busy || applyJob.current || !incoming?.length) return;
    const added = [], failures = [];
    let bytes = rows.reduce((total, { file }) => total + file.size, 0);
    let photos = photoRows.length;
    for (const file of incoming) {
      let issue;
      const photo = combining && isPhotoInput(file);
      const workbook = combining && workbookCodec?.isInput(file);
      if (!file.size || (!photo && !workbook && !(/\.pdf$/iu.test(file.name) || file.type === 'application/pdf'))) issue = combining ?
        t('请选择 PDF、照片、XLSX、CSV 或 TSV。', 'Choose a PDF, photo, XLSX, CSV or TSV file.') : t('请选择 PDF 文件。', 'Choose a PDF file.');
      else if (photo && file.size > photoInputBytes) issue = t('单张照片不能超过 30 MiB。', 'Each photo can be up to 30 MiB.');
      else if (photo && photos >= photoPdfLimits.files) issue = t('最多选择 100 张照片。', 'Use up to 100 photos.');
      else if (!photo && file.size > pageImportFileLimit) issue = workbook ?
        t('每份来源工作簿须在 64 MiB 以内。', 'Each source workbook can be up to 64 MiB.') :
        t('每份来源 PDF 须在 64 MiB 以内。', 'Each source PDF can be up to 64 MiB.');
      else if (bytes + file.size > pageImportBatchLimit) issue = t('来源文件合计须在 128 MiB 以内。', 'The source files can total up to 128 MiB.');
      if (issue) failures.push(file.name + ' · ' + issue);
      else {
        bytes += file.size;
        if (photo) photos++;
        added.push({ id: ++nextId.current, file, attempt: 0, numbers: [], offset: 0, range: '',
          ...(photo || workbook ? { photo, workbook, ...(photo && { settings: neutralPhotoSettings }), outline: emptyBookmarks, extractAllowed: true } : {}) });
      }
    }
    if (added.length) { setRows((all) => [...all, ...added]); setActive((id) => id ?? added[0].id); }
    setError(failures.join('\n'));
  }

  function update(id, patch) { setRows((all) => all.map((row) => row.id === id ? { ...row, ...patch } : row)); setError(''); }
  function choose(id) { setActive(id); lastOpened.current = null; setViewPage(null); setError(''); }
  function move(index, delta) {
    setRows((all) => {
      const next = all.slice();
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next;
    });
    setError('');
  }
  function remove(id) {
    const remaining = rows.filter((row) => row.id !== id);
    setRows(remaining);
    if (current.id === id) choose(remaining[0]?.id ?? null);
  }
  function selectSourcePages(numbers) {
    update(current.id, combining ? { numbers } : { numbers, range: '', rangePending: false });
  }
  function toggle(index) {
    selectSourcePages(selection.includes(index) ? selection.filter((item) => item !== index) : [...selection, index]);
  }
  function inspect(index, origin = index) { lastOpened.current = origin; setViewPage(index); }
  function returnToPages() {
    setViewPage(null);
    if (lastOpened.current === 'bookmarks') focusBookmarks();
    else if (lastOpened.current === 'mapping') focusMapping();
    else if (lastOpened.current === 'result') {
      const index = order.findIndex(({ id, page }) => lastResult.current === id + ':' + page);
      if (index >= 0) setResultOffset(Math.floor(index / resultWindow) * resultWindow);
      focusResult();
    } else focusOpenedPage();
  }
  function reviewResult({ id, page }) {
    lastResult.current = id + ':' + page;
    choose(id);
    inspect(page, 'result');
  }
  function reviewPair(row, number, index) {
    lastPair.current = index;
    choose(row.id);
    inspect(number, 'mapping');
  }
  async function applySelection() {
    setError('');
    if (applyJob.current || !fits) return;
    const reportFailure = (message, detail) => setError(detail ? { message, detail } : message);
    if (inserting) {
      try {
        return await insert(selected, position, reportFailure, ({ phase, done, total }) => setInsertionProgress({ phase, value: done, max: total }));
      } finally { setInsertionProgress(null); }
    }
    const controller = new AbortController();
    applyJob.current = controller;
    setApplying(true);
    setCanceled(false);
    if (replacing && document.activeElement === applyButton.current) focusStop();
    try {
      if (combining) await combine(selected, { alternate, bookmarkMode, keepOpening: keepOpening && openingIndex >= 0,
        photoOptions: { ...photoLayout, ocr: recognizePhotos ? ocrLanguage : null } }, controller.signal, setError);
      else await replace(selected, controller.signal, reportFailure);
    }
    finally {
      if (applyJob.current === controller) {
        applyJob.current = null;
        if (replacing && document.activeElement === stopButton.current) returnToApply.current = true;
        setApplying(false);
      }
    }
  }
  function stopSelection() {
    if (replacing && document.activeElement === stopButton.current) returnToApply.current = true;
    applyJob.current?.abort();
    setCanceled(true);
  }

  return <><Dialog title={combining ? t('合并 PDF', 'Merge PDFs') : replacing ? t('替换页面内容', 'Replace page content') : t('从 PDF 选页插入', 'Insert selected PDF pages')}
    wide active={visible && !photoTask} dir={combining ? undefined : direction}
    initialFocus={!combining && !files.length ? sourceInput : undefined}
    className={'pdf-page-import-dialog' + (combining ? ' pdf-combine-dialog' : replacing ? ' pdf-replacement-dialog' : ' pdf-insertion-dialog')}
    dismiss={busy ? () => {} : close}
    description={replacing ? t('挑选替换页，按原件页码顺序一一配对。原有书签、链接、批注和表单保留在原位置。',
      'Pair each selected page with new artwork. Existing bookmarks, links, comments and form fields stay in place.') :
      combining ? t('排列 PDF、照片和工作表，选好内容后预览合并结果。', 'Arrange PDFs, photos and worksheet ranges, then review the combined pages.') :
        t('从来源文件挑选页面，再决定它们插入的位置。', 'Choose pages from your source files and set where they go.')}
    onPaste={(event) => { if (!busy && event.clipboardData.files.length) { event.preventDefault(); addFiles(event.clipboardData.files); } }}>
    <div className="page-import-intake"
      onDragOver={(event) => { if (!busy && event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={(event) => { if (event.dataTransfer.files.length) { event.preventDefault(); addFiles(event.dataTransfer.files); } }}>
      <label className={'button edit-file-button' + (busy ? ' is-disabled' : '')}><FilePlus2 size={16} />
        {addLabel}
        <input ref={sourceInput} type="file" multiple accept={accepted} aria-label={addLabel} disabled={Boolean(busy)}
          onChange={(event) => { addFiles(event.target.files); event.target.value = ''; }} />
      </label>
      <span>{combining ? t('也可拖入或粘贴 PDF、照片或工作表文件', 'Drop or paste PDFs, photos or spreadsheet files') : t('也可拖入或粘贴 PDF', 'Or drop or paste PDFs here')}</span>
    </div>
    {(pdfCount >= 2 || alternate) && combining && <div className="page-import-order-mode">
      <Segmented label={t('合并页序', 'Order of combined pages')} value={alternate ? 'alternate' : 'files'}
        items={[
          { id: 'files', label: t('逐份文件', 'File by file'), disabled: Boolean(busy) },
          { id: 'alternate', label: t('交替取页', 'Alternate pages'), disabled: Boolean(busy) || placedSources.length < 2 && !alternate },
        ]}
        onChange={(value) => { setAlternate(value === 'alternate'); setError(''); }} />
      {alternate && <p className="muted">{t('适合把分开扫描的正反面配回去。逐份文件设置取页方向和每次页数。',
        'Bring separately scanned fronts and backs together. Choose the direction and pages at a time for each PDF.')}</p>}
    </div>}
    {!rows.length ? <Empty icon={Files} title={combining ? t('添加要合并的文件', 'Add files to combine') : t('添加要取页的 PDF', 'Add the PDFs you want pages from')} /> :
      <div className={'page-import-workspace' + (combining && rows.length === 1 ? ' single-source' : '')}>
        <aside aria-label={combining ? t('文件顺序', 'File order') : replacing ? t('来源及配对顺序', 'Sources in pairing order') : t('来源及插入顺序', 'Sources in insertion order')}>
          <ol className="page-import-sources">
            {rows.map((row, index) => <li key={row.id} className={row.id === current.id ? 'current' : ''}
              onDragOver={(event) => { if (combining && !busy && drag.current != null) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
              onDrop={(event) => {
                if (!combining || busy || drag.current == null) return;
                event.preventDefault(); event.stopPropagation();
                const from = rows.findIndex(({ id }) => id === drag.current);
                if (from !== -1 && from !== index) move(from, index - from);
                drag.current = null;
              }}>
              {combining && <span className="page-import-grip" draggable={!busy} aria-hidden="true"
                onDragStart={(event) => { drag.current = row.id; event.dataTransfer.setData('application/x-strata-pdf-source', String(row.id)); event.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => { drag.current = null; }}><GripVertical size={17} /></span>}
              <button type="button" className="page-import-source" disabled={Boolean(busy)} aria-pressed={row.id === current.id}
                aria-describedby={row.layered ? layerNoteId + '-' + row.id : undefined}
                aria-label={t('查看来源 {file}', 'Review source {file}', { file: sourceLabel(row) })} onClick={() => choose(row.id)}>
                <strong dir="auto">{sourceLabel(row)}</strong>
                <small>{row.issue ? t('需要处理', 'Needs attention') : row.workbook ? row.worksheet ?
                  row.worksheet.sheet + ' · ' + row.worksheet.range + ' · ' + t('{count} 页', '{count} pages', { count: row.worksheet.total }, '{count} page') :
                  t('请选择工作表区域', 'Choose a worksheet range') : row.photo ? row.preview ?
                  t('照片 · {count} 页', 'Photo · {count} pages', { count: (row.split?.cuts.length ?? 0) + 1 }, 'Photo · {count} page') :
                  t('正在读取照片', 'Reading photo') : row.total ?
                  t('{selected} / {total} 页已选', '{selected} of {total} selected', {
                    selected: pageNumber(row.numbers.length), total: pageNumber(row.total),
                  }) : sizeLabel(row.file.size, locale)}</small>
                {inserting && row.numbers.length > 0 && !row.issue && <small>
                  {orderPrefix}<bdo dir="ltr">{displayedOrder(row.numbers)}</bdo>{orderSuffix}</small>}
              </button>
              <div className="page-import-order">
                {rows.length > 1 && <>
                  <IconButton icon={ArrowUp} label={t('上移来源 {file}', 'Move source up {file}', { file: sourceLabel(row) })} disabled={Boolean(busy) || index === 0} onClick={() => move(index, -1)} />
                  <IconButton icon={ArrowDown} label={t('下移来源 {file}', 'Move source down {file}', { file: sourceLabel(row) })} disabled={Boolean(busy) || index === rows.length - 1} onClick={() => move(index, 1)} />
                </>}
                <IconButton icon={X} label={t('移除来源 {file}', 'Remove source {file}', { file: sourceLabel(row) })} disabled={Boolean(busy)} onClick={() => remove(row.id)} />
              </div>
              {row.layered && <small className="page-import-layer-note" id={layerNoteId + '-' + row.id}>
                {t('生成合并副本前会核查图层的默认显示状态。', 'Default layer visibility will be checked before creating the combined PDF.')}
              </small>}
            </li>)}
          </ol>
        </aside>
        <section className={'page-import-source-detail' + (current.photo ? ' photo-pdf-detail' : '')} aria-label={t('来源页面', 'Source pages')}>
          {current.photo ? <>
            {current.issue ? <><p role="alert" className="error-text"><FailureMessage failure={current.issue} /></p>
              <Button disabled={Boolean(busy)} onClick={() => update(current.id, { attempt: current.attempt + 1, issue: null })}>{t('重试照片', 'Retry photo')}</Button></> :
              <PhotoSourceReview row={current} layout={photoLayout} busy={Boolean(busy)}
                review={(type) => setPhotoTask({ type, id: current.id })} update={(patch) => update(current.id, patch)} />}
            <GeneratedPagesPlacement row={current} targets={placedSources} order={order} sourceLabel={sourceLabel} busy={Boolean(busy)}
              update={(patch) => update(current.id, patch)} />
            <PhotoPageOptions layout={photoLayout} change={(key, value) => setPhotoLayout((previous) => ({ ...previous, [key]: value }))}
              title={t('照片生成的页面', 'Pages made from photos')} busy={Boolean(busy)} recognize={recognizePhotos} ocrLanguage={ocrLanguage}
              setRecognize={setRecognizePhotos} setOcrLanguage={setOcrLanguage} />
          </> : current.workbook ? <>
            {visible && <WorksheetReview key={current.id} row={current} workbookCodec={workbookCodec} busy={Boolean(busy)}
              remainingBytes={pageImportBatchLimit - rows.reduce((bytes, row) => bytes +
                (row.id === current.id || row.photo ? 0 : row.workbook ? row.worksheet?.file.size ?? 0 : row.file.size), 0)}
              update={(patch) => update(current.id, patch)} />}
            <GeneratedPagesPlacement row={current} targets={placedSources} order={order} sourceLabel={sourceLabel} busy={Boolean(busy)}
              update={(patch) => update(current.id, patch)} />
          </> : !livePreview ? <Loader>{t('正在读取来源 PDF…', 'Opening the source PDF…')}</Loader> : livePreview.issue ? <>
            <p role="alert" className="error-text"><FailureMessage failure={livePreview.issue} /></p>
            {livePreview.issueDetail && <DiagnosticDetails label={t('技术细节', 'Technical details')} message={livePreview.issueDetail} />}
            <Button disabled={Boolean(busy)} onClick={() => update(current.id, { attempt: current.attempt + 1, issue: null, issueDetail: null })}>
              {t('重试来源', 'Retry source')}</Button>
          </> : <>
            {!current.extractAllowed && <p role="status" className="page-import-note">{t('来源 PDF 的权限限制了复制页面。', 'The source PDF restricts copying pages.')}</p>}
            {replacing && current.encrypted && <p role="status" className="page-import-note">{t('请选择未加密的替换来源。', 'Choose an unencrypted replacement source.')}</p>}
            {current.tagged && <p className="page-import-note">{t('这份 PDF 含有阅读结构标签。', 'This PDF contains reading structure tags.')}</p>}
            {alternate && <AlternateSourceOptions row={current} busy={Boolean(busy)} update={(patch) => update(current.id, patch)} />}
            {!replacing && sourceOutline.incomplete && <p className="page-import-note">{t('只读到了部分来源书签。保存时可保留已读取的项目。',
              'Only the available source bookmarks can be kept.')}</p>}
            {bookmarks.nodes.size > 0 && <details className="page-import-outline" key={current.id}>
              <summary ref={bookmarkHeading}><Bookmark size={15} aria-hidden="true" />
                {t('来源书签', 'Source bookmarks')} <small>{number(bookmarks.nodes.size)}</small></summary>
              <BookmarkList tree={bookmarks} canOpen={(item) => !busy && Boolean(item.pageNumber)}
                open={(item) => inspect(item.pageNumber, 'bookmarks')} />
            </details>}
            {viewPage != null ? <div className="page-import-full">
              <div className="page-import-controls">
                <Button icon={ArrowLeft} onClick={returnToPages}>{lastOpened.current === 'result' ?
                  t('返回交替页序', 'Back to result order') : t('返回缩略图', 'Back to thumbnails')}</Button>
                <strong ref={previewHeading} tabIndex={-1}>{t('来源第 {page} 页', 'Source page {page}', { page: pageNumber(viewPage) })}</strong>
                <Button disabled={!possible || Boolean(busy)} aria-pressed={selection.includes(viewPage)} onClick={() => toggle(viewPage)}>
                  {selection.includes(viewPage) ? t('取消选择此页', 'Deselect this page') : t('选择此页', 'Select this page')}</Button>
              </div>
              {comparison ? <div className="page-replacement-compare">
                <figure><figcaption>{t('原第 {page} 页', 'Current page {page}', { page: pageNumber(comparison.index + 1) })}</figcaption>
                  <PageThumbnail doc={doc} page={comparison} revision={revision} preview={targetPreview} width={620} /></figure>
                <figure><figcaption>{t('来自 {file} 的第 {page} 页', 'Page {page} from {file}', {
                  file: sourceLabel(current), page: pageNumber(viewPage),
                })}</figcaption>
                  <PageThumbnail page={{ index: viewPage - 1 }} sourceKey={livePreview.key} render={render} width={620} /></figure>
              </div> : <PageThumbnail page={{ index: viewPage - 1 }} sourceKey={livePreview.key} render={render} width={880} />}
            </div> : <>
              <div className="page-import-controls">
                <Button disabled={!possible || Boolean(busy)} onClick={() => selectSourcePages(Array.from({ length: current.total }, (_, index) => index + 1))}>
                  {t('选择全部页', 'Select all pages')}</Button>
                <Button disabled={!possible || !selection.length || Boolean(busy)} onClick={() => selectSourcePages([])}>{t('清除选页', 'Clear source selection')}</Button>
                <form className="page-organizer-range" onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy && byRange) update(current.id, { numbers: byRange, rangePending: false,
                    offset: Math.floor((byRange[0] - 1) / pageWindow) * pageWindow });
                }}>
                  <input dir={combining ? undefined : 'ltr'} value={current.range} onPaste={pastePageRange} placeholder={t('例如 3, 1-2', 'e.g. 3, 1-2')}
                    disabled={!possible || Boolean(busy)}
                    aria-label={t('来源页码范围', 'Source page range')} onChange={(event) => {
                      const range = event.target.value;
                      update(current.id, { range, rangePending: !combining && Boolean(range.trim()) });
                    }} />
                  <button className="button" type="submit" disabled={!byRange || Boolean(busy)}>{t('按页码选择', 'Select by range')}</button>
                </form>
              </div>
              {possible && current.range.trim() && !byRange && <p className="muted page-import-note">{t('请输入 1 到 {total} 之间的页码或范围。',
                'Enter page numbers or ranges between 1 and {total}.', { total: pageNumber(current.total) })}</p>}
              <p className="muted page-import-order-note">{selection.length ? <>{orderPrefix}<bdo dir="ltr">{displayedOrder(selection)}</bdo>{orderSuffix}</> :
                replacing ? t('按点击顺序配对，也可按顺序输入页码。', 'Pick pages in pairing order or enter an ordered range.') :
                  combining ? t('点选缩略图，或直接输入合并后的页面顺序。', 'Pick thumbnails or enter the order you want the pages to appear.') :
                    t('按选择顺序插入。也可以按顺序输入页码。', 'Pages are inserted in selection order. You can also enter an ordered range.')}</p>
              <div className="page-organizer-grid page-import-grid">
                {Array.from({ length: Math.max(0, Math.min(pageWindow, current.total - current.offset)) }, (_, index) => {
                  const page = current.offset + index + 1;
                  const order = selection.indexOf(page);
                  const label = t('来源第 {page} 页', 'Source page {page}', { page: pageNumber(page) });
                  return <div key={page} className={'page-overview-card' + (order >= 0 ? ' picked' : '')}>
                    <button type="button" className="page-overview-pick" disabled={!possible || Boolean(busy)} aria-pressed={order >= 0}
                      aria-label={label} onClick={() => toggle(page)}>
                      <span aria-hidden="true" className="page-overview-check">{order >= 0 && <Check size={13} />}</span>
                      <PageThumbnail page={{ index: page - 1 }} sourceKey={livePreview.key} render={render} width={170} />
                      <span>{label}</span>
                    </button>
                    <Button className="page-overview-inspect" icon={Eye} ref={lastOpened.current === page ? openedPage : undefined} disabled={Boolean(busy)}
                      aria-label={t('预览来源第 {page} 页', 'Preview source page {page}', { page: pageNumber(page) })} onClick={() => inspect(page)}>{t('预览', 'Preview')}</Button>
                  </div>;
                })}
              </div>
              {current.total > pageWindow && <Pagination offset={current.offset} size={pageWindow} total={current.total}
                onChange={(offset) => update(current.id, { offset })} countLabel={t('页', 'source pages')} />}
            </>}
          </>}
        </section>
      </div>}
    {replacing ? <section className="page-replacement-plan" aria-label={t('页面配对', 'Page pairing')}>
      <header>
        <div><strong>{t('页面配对', 'Page pairing')}</strong><span dir="auto">{targetName}</span></div>
        <span role="status" className={count > targets.length ? 'error-text' : 'muted'}>
          {t('已选择 {count} 个来源页，需 {total} 页', '{count} selected · {total} needed', {
            count: pageNumber(count), total: pageNumber(targets.length),
          })}</span>
      </header>
      <p className="muted">{t('替换内容等比居中，沿用原页面的大小和方向。点配对可对照预览。',
        'New artwork fits within the original page size and orientation. Open a pair to review both pages.')}</p>
      {pendingRange && <p role="status" className="muted">{t('请确认「{file}」输入的页码范围，或清空输入框。',
        'Select the page range for “{file}” or clear it.', { file: sourceLabel(pendingRange) })}</p>}
      <ol>
        {targets.slice(mappingOffset, mappingOffset + mappingWindow).map((page, entry) => {
          const index = mappingOffset + entry, pair = mappings[index];
          return <li key={page.index}>
            <span>{t('原第 {page} 页', 'Current page {page}', { page: pageNumber(page.index + 1) })}</span>
            {pair ? <button className="button" type="button" disabled={Boolean(busy)} ref={lastPair.current === index ? mappingButton : undefined}
              onClick={() => reviewPair(pair.row, pair.number, index)}><Eye size={15} aria-hidden="true" />
              <span dir="auto">{sourceLabel(pair.row)} · {t('第 {page} 页', 'Page {page}', { page: pageNumber(pair.number) })}</span></button> :
              <span className="muted">{t('等待选择来源页', 'Choose a source page')}</span>}
          </li>;
        })}
      </ol>
      {targets.length > mappingWindow && <Pagination offset={mappingOffset} size={mappingWindow} total={targets.length}
        onChange={setMappingOffset} countLabel={t('组配对', 'pairs')} />}
    </section> : combining ? null : <div className="page-import-target">
      <div><strong dir="auto">{targetName}</strong><p className="muted">{position !== null && position <= destination + 1 ? position <= destination ?
        t('插入到原第 {page} 页前', 'Before original page {page}', { page: physicalNumber(position) }) : t('插入到文档末尾', 'At the end of the document') :
        t('请输入 1 到 {total} 之间的页码。', 'Enter a page number from 1 to {total}.', { total: physicalNumber(destination + 1) })}</p></div>
      <label className="field">{t('插入到第几页前', 'Insert before page')}<input type="text" inputMode="numeric" dir="ltr" value={slot}
        onChange={(event) => setSlot(event.target.value)} disabled={Boolean(busy)} /></label>
      <Button onClick={() => setSlot(physicalNumber(destination + 1))} disabled={Boolean(busy)}>{t('移到末尾', 'Use end')}</Button>
      {pendingRange && <p role="status" className="muted">{t('请确认「{file}」输入的页码范围，或清空输入框。',
        'Select the page range for “{file}” or clear it.', { file: sourceLabel(pendingRange) })}</p>}
    </div>}
    {showOrder && (alternate ? <AlternateOrder selected={selected} order={order} trailing={trailing} sourceLabel={sourceLabel} busy={Boolean(busy)}
      offset={resultOffset} setOffset={setResultOffset}
      activeRow={lastResult.current} returnRef={resultButton} review={reviewResult} /> : <AssemblyOrder selected={selected} order={order} sourceLabel={sourceLabel} />)}
    {!replacing && rows.length > 0 && <div className="page-import-bookmark-setting">
      <div className="field">
        <label htmlFor={bookmarkModeId}>{t('结果中的书签', 'Bookmarks in the result')}</label>
        <select id={bookmarkModeId} value={mode} onChange={(event) => setBookmarkMode(event.target.value)} disabled={Boolean(busy) || outlineUnavailable}>
          <option value="keep">{t('保留来源书签', 'Keep source bookmarks')}</option>
          <option value="group">{t('按来源文件分组保留', 'Group bookmarks by source file')}</option>
          <option value="files">{t('每份来源文件创建一个书签', 'One bookmark per source file')}</option>
          <option value="none">{combining ? t('不添加书签', 'No bookmarks') : t('只插入页面', 'Insert pages only')}</option>
        </select>
      </div>
      {outlineUnavailable ? <p className="muted">{t('当前 PDF 的目录无法编辑。仍可插入页面。',
        'The current PDF outline is unavailable for editing. Pages can still be inserted.')}</p> :
        count > 0 && <p className="muted" role="status">{bookmarkCount ? t('将添加 {count} 个书签',
          bookmarkCount === 1 ? '{count} bookmark will be added' : '{count} bookmarks will be added', { count: pageNumber(bookmarkCount) }) :
          t('只添加所选页面', 'Only the selected pages will be added')}</p>}
    </div>}
    {combining && openingIndex >= 0 && <div className="page-import-tag-setting">
      <label><input type="checkbox" checked={keepOpening} disabled={Boolean(busy)} onChange={(event) => setKeepOpening(event.target.checked)} />
        {t('沿用首份文件的打开位置', 'Keep the first file’s opening view')}</label>
      <p className="muted">{t('合并后打开第 {page} 页。', 'Opens on page {page} of the result.', {
        page: number(keepOpening ? openingIndex + 1 : 1),
      })}</p>
    </div>}
    {taggedInputs.length > 0 && <div className="page-import-tag-setting">
      <label><input type="checkbox" checked={allowReadingTags && keepReadingTags && taggedInputs.some(({ encrypted }) => !encrypted)}
        disabled={Boolean(busy) || !allowReadingTags || taggedInputs.every(({ encrypted }) => encrypted)}
        onChange={(event) => { setKeepReadingTags(event.target.checked); setError(''); }} />
        {t('保留来源阅读结构', 'Keep source reading structure')}</label>
      <p className="muted">{!allowReadingTags || taggedInputs.some(({ encrypted }) => encrypted) ?
        t('受保护的文件需要使用未加密副本来迁移阅读结构。', 'Transferring reading structure requires unlocked copies of protected PDFs.') :
        replacing ? t('沿用来源内容的标题、表格和图片说明等标签。', 'Use source headings, table structure and figure descriptions for the replacement artwork.') :
          t('保留所选页的标题、表格层级与图片说明等标签。', 'Carry headings, table structure, figure descriptions and other tags for the selected pages.')}</p>
    </div>}
    {error && (typeof error === 'string' ? <p role="alert" className="error-text page-import-error"><FailureMessage failure={error} /></p> :
      <div role="alert" className="page-import-error"><p className="error-text"><FailureMessage failure={error.message} /></p>
        <DiagnosticDetails label={t('技术细节', 'Technical details')} message={error.detail} /></div>)}
    {combining && rows.length === 1 && <p id={sourceCountNote} role="status" className="muted">
      {t('再添加一个文件即可合并。', 'Add one more file to combine.')}
    </p>}
    {needsPdfs && <p role="status" className="muted">{t('至少为两份 PDF 选择页面后才可交替取页。',
      'Select pages from at least two PDFs to alternate them.')}</p>}
    {invalidSize && <p role="alert" className="error-text">{t('请为“{file}”输入大于零的每次页数。',
      'Enter a positive page count for each turn from “{file}”.', { file: sourceLabel(invalidSize) })}</p>}
    {unplaced && <p role="alert" className="error-text">{t('请为“{value}”选择一个仍在结果中的目标页。', 'Choose a destination page still selected for “{value}”.', { value: sourceLabel(unplaced) })}</p>}
    {unprepared && <p className="muted">{t('预览“{value}”的工作表打印页后即可继续。', 'Preview the worksheet pages from “{value}” to continue.', { value: sourceLabel(unprepared) })}{' '}
      {current.id !== unprepared.id && <Button disabled={Boolean(busy)} onClick={() => choose(unprepared.id)}>{t('选择区域', 'Choose range')}</Button>}</p>}
    {stalePhoto && <p role="status" className="muted">{t('请复查“{value}”的分页。', 'Review the page breaks for “{value}”.', { value: sourceLabel(stalePhoto) })}{' '}
      <Button disabled={Boolean(busy)} onClick={() => choose(stalePhoto.id)}>{t('查看照片', 'Show photo')}</Button></p>}
    {invalidPaper && <p role="alert" className="error-text">{t('请检查照片的纸张大小和页边距。', 'Check the paper size and margins for the photos.')}</p>}
    {photoPages > photoPdfLimits.pages && <p role="alert" className="error-text">{t('照片最多可生成 300 页。请减少照片或改用更高的纸张。',
      'Photos can add up to 300 pages. Choose fewer photos or taller paper.')}</p>}
    {canceled && !busy && <p role="status" className="muted">{combining ?
      t('合并已停止。可以继续调整文件和选页。', 'Combination stopped. Your files and page selections are ready to edit.') :
      t('已取消替换。页面配对仍可继续调整。', 'Replacement canceled. Your page pairs are still selected.')}</p>}
    {busy && <RecognitionLoader {...(inserting ? insertionProgress : progress)}>{busy}</RecognitionLoader>}
    <div className="dialog-actions">
      {showOrder && <span className="page-import-summary" aria-live="polite">
        {t('共 {count} 页', order.length === 1 ? '{count} page' : '{count} pages', { count: number(order.length) })}</span>}
      {applying ? <Button ref={stopButton} disabled={canceled} onClick={stopSelection}>
        {combining ? t('停止合并', 'Stop combining') : t('停止替换', 'Stop replacement')}</Button> : <Button onClick={close} disabled={Boolean(busy)}>{t('取消', 'Cancel')}</Button>}
      <Button ref={applyButton} icon={replacing ? FileCheck2 : FilePlus2} variant="primary"
        disabled={Boolean(busy) || applying || !fits || !count || bookmarkCount > 0 && targetOutline.pending}
        aria-describedby={combining && rows.length === 1 ? sourceCountNote : undefined}
        onClick={() => { void applySelection(); }}>
        {combining ? t('预览合并结果', 'Review combined PDF') : replacing ?
          t('替换 {count} 页', targets.length === 1 ? 'Replace {count} page' : 'Replace {count} pages', { count: pageNumber(targets.length) }) :
          count ? t('插入 {count} 页', count === 1 ? 'Insert {count} page' : 'Insert {count} pages', { count: pageNumber(count) }) :
            t('插入所选页', 'Insert selected pages')}
      </Button>
    </div>
  </Dialog>
    {visible && reviewing && <PhotoSourceTask row={reviewing} task={photoTask.type} layout={photoLayout} close={() => setPhotoTask(null)}
      update={(patch) => update(reviewing.id, patch)} />}
  </>;
}
