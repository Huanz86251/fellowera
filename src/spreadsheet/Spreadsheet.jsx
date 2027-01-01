import { useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeftRight, ChevronLeft, ChevronRight, Filter, Pencil, Search, Table2, X } from 'lucide-react';
import { Button, Dialog, DownloadCopyNotice, IconButton, Loader, Pagination, useFocusRequest, useRemote } from '../shared/ui.jsx';
import { downloadBlob } from '../shared/io.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { useLanguage } from '../shared/locale.jsx';
import { tableStatus } from '../shared/table-summary.js';
import { normalizeDecimal, normalizeDigits } from '../shared/locale-number.js';
import { preserveTextBreaks, textareaText } from '../shared/textarea-text.js';
import { address, bounds, cellText, columnName, coordinates, keyOf, readRange, worksheetCellTextIssue, worksheetCellTextLimit, worksheetDecimal } from './cells.js';
import { worksheetPdfLimits, worksheetSourceEncodings } from './format.js';
import { worksheetIssue } from './diagnostics.js';
import { copyWorksheetCell } from './worksheet-clipboard.js';
import { missingFormulaNotice } from '../shared/formula-notice.js';
import { WorkbookFailure } from './WorkbookFeedback.jsx';
import { SheetGrid, SheetSelectionSummary, segmentAt, segmentSize } from './SheetGrid.jsx';
import './spreadsheet.css';

const asRange = (area) => address(area.top, area.left) + ':' + address(area.bottom, area.right);
const sheetView = (info) => info.header ? { header: true, headerRow: info.headerRow ?? 0 } : {};
const workbookExportPresets = new Map([['workbook-export-xlsx', 'xlsx'], ['workbook-export-csv', 'csv']]);

function stepSearchHit(results, previous, delta) {
  if (!previous || !results.length) return 0;
  const anchor = keyOf(previous.row, previous.col);
  if (delta < 0) {
    const index = results.findLastIndex(({ row, col }) => keyOf(row, col) < anchor);
    return index < 0 ? results.length - 1 : index;
  }
  const index = results.findIndex(({ row, col }) => keyOf(row, col) > anchor);
  return index < 0 ? 0 : index;
}

export default function Spreadsheet({ session, info, onInfo, onDraftChange, report, font, findSignal, writing, active = true,
  isDocumentWriting, downloadRef, onOpenCopy, allowEncodingCopy }) {
  const i18n = useLanguage();
  const { t, direction, formatNumber, locale } = i18n;
  const { client } = session;
  const exportPreset = workbookExportPresets.get(session.initialAction);
  const [picked, setSelection] = useState(null);
  const [jump, setJump] = useState(null);
  const [segment, setSegment] = useState(0);
  const [view, setView] = useState(() => sheetView(info));
  const [pendingHeader, setPendingHeader] = useState(null);
  const filterCount = view.filters?.length || Number(Boolean(view.filter));
  const outside = picked && (picked.index !== info.index || picked.area.bottom >= info.height || picked.area.right >= info.width);
  // Redo can restore the same data revision without restoring a removed sort.
  const locating = picked?.positionRevision !== undefined && picked.positionRevision !== info.revision;
  const selection = outside || locating ? null : picked;
  const clipboard = useScopedCopy(selection, { active, signal: session.signal, format: info.revision });
  const [query, setQuery] = useState('');
  const [addressInput, setAddressInput] = useState('A1');
  const addressVersion = useRef(0);
  const [searchResult, setSearchResult] = useState(null);
  const searchGeneration = useRef(0);
  const pendingFind = useRef(null);
  const [requestedDialog, setDialog] = useState(() => exportPreset ? { type: 'convert' } : null);
  const dialog = locating ? null : requestedDialog;
  const [hasCellDraft, setHasCellDraft] = useState(false);
  const [hasInlineDraft, setHasInlineDraft] = useState(false);
  const [dialogError, setDialogError] = useState(null);
  const [working, setWorking] = useState(null);
  const task = useRef(false);
  const inlineEdit = useRef(null);
  const pendingPick = useRef(null);
  const lastMutation = useRef(null);
  const displayedRevision = useRef(info.revision);
  useLayoutEffect(() => { displayedRevision.current = info.revision; }, [info.revision]);
  const searchId = useId();
  const [searchInput, focusSearch] = useFocusRequest();
  const gridRef = useRef(null);
  const [exportButton, focusExport] = useFocusRequest();
  const findSeen = useRef(findSignal);
  const state = useRemote(client, 'value', selection ? info.index + ':' + info.revision + ':' + address(selection.row, selection.col) : null, selection);
  const busy = Boolean(working || writing || locating);
  const readOnly = Boolean(info.preview || info.readOnly);
  const hasDraft = hasCellDraft || hasInlineDraft;
  const matches = searchResult?.sheet === info.index && searchResult.dataRevision === info.dataRevision ? searchResult : null;

  useImperativeHandle(downloadRef, () => ({
    session,
    prepareCopy() {
      if (dialog) return false;
      const current = latestInfo();
      const commit = inlineEdit.current?.commit(current.dataRevision);
      if (commit) return commit;
      if (task.current) return false;
      return current;
    },
  }));
  useLayoutEffect(() => {
    if (!hasDraft || !onDraftChange) return;
    onDraftChange(session, true);
    return () => onDraftChange(session, false);
  }, [session, hasDraft, onDraftChange]);
  useEffect(() => {
    if (findSeen.current !== findSignal) { findSeen.current = findSignal; focusSearch(); }
  }, [findSignal, focusSearch]);
  useEffect(() => {
    setSearchResult((result) => result?.sheet === info.index && result.dataRevision === info.dataRevision ? result : null);
  }, [info.index, info.dataRevision]);
  useEffect(() => { if (segment > segmentAt(Math.max(0, info.visible - 1))) setSegment(0); }, [info.visible, segment]);

  useLayoutEffect(() => {
    // Undoing a paste can remove a header row or a column used by a rule.
    const removed = rule => rule?.col >= info.width;
    if (Boolean(view.header) !== Boolean(info.header) || removed(view.sort) || removed(view.filter) || view.filters?.some(removed)) {
      setView({ ...view, header: info.header, headerRow: info.headerRow,
        sort: removed(view.sort) ? null : view.sort, filter: removed(view.filter) ? null : view.filter,
        filters: view.filters?.filter(rule => !removed(rule)) });
    }
  }, [info.width, info.header, info.headerRow, view]);

  useLayoutEffect(() => {
    if (!outside && !locating) return;
    let current = true;
    function clear() {
      if (!current) return;
      setSelection(value => value === picked ? null : value);
      setAddressInput(value => value === address(picked.row, picked.col) ? 'A1' : value);
    }
    if (outside) return clear();
    // Edits and history changes can move either endpoint or filter it out.
    // Interior cells still belong to the physical range even when hidden.
    const rows = [picked.row];
    if (filterCount && picked.anchor.row !== picked.row) rows.push(picked.anchor.row);
    Promise.all(rows.map(row => client.call('locate', { row }))).then(locations => {
      if (!current) return;
      if (locations.some(({ position }) => position < 0)) return clear();
      setSelection(value => value === picked ? { ...picked, position: locations[0].position, positionRevision: info.revision } : value);
    }, clear);
    return () => { current = false; };
  }, [outside, locating, picked, client, filterCount, info.revision]);

  async function run(message, fn) {
    if (task.current || writing || isDocumentWriting() || session.signal.aborted) return;
    task.current = true;
    setWorking({ message });
    setDialogError(null);
    const progress = (meter, label = message) => {
      if (!session.signal.aborted) setWorking({ ...meter, message: label });
    };
    try { return await fn(progress); }
    catch (error) {
      if (error.name !== 'AbortError' && !session.signal.aborted) {
        if (dialog) setDialogError(error);
        else report(<WorkbookFailure error={error} />, true);
      }
    }
    finally { task.current = false; if (!session.signal.aborted) setWorking(null); }
  }
  function displayAddress(value) {
    // The user can type a new destination while a search or view change is pending.
    setAddressInput(current => current === addressInput ? value : current);
  }
  function choose(next, extend = false, reveal = false, addressAtSubmit) {
    const anchor = extend ? selection?.anchor ?? selection ?? next : next;
    setSelection({ ...next, anchor, area: bounds(anchor, next), index: info.index,
      positionRevision: view.sort || filterCount ? info.revision : undefined });
    if (addressAtSubmit === undefined || addressAtSubmit === addressVersion.current) {
      displayAddress(address(next.row, next.col));
    }
    if (reveal) { setSegment(segmentAt(next.position)); setJump({ ...next }); }
  }
  function resetGrid() {
    setSelection(null); displayAddress('A1'); setJump(null); setSegment(0);
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }
  function latestInfo() {
    return lastMutation.current?.revision > info.revision ? lastMutation.current : info;
  }
  function commitDraft() {
    return inlineEdit.current?.commit(latestInfo().dataRevision);
  }
  function pickCell(next, extend, jumpToCell) {
    // A failed edit can also request a jump back to its own virtual row.
    const moving = selection && (next.row !== selection.row || next.col !== selection.col);
    const commit = moving && commitDraft();
    if (!commit) {
      choose(next, extend, jumpToCell);
      return true;
    }
    const done = commit.then((updated) => {
      if (!updated) return false;
      // The edit may have moved the destination in the current view.
      if (view.sort || filterCount) return run(t('正在定位…', 'Finding cell…'), () => reveal(next, { extend }));
      choose(next, extend, jumpToCell);
      return true;
    }).finally(() => { if (pendingPick.current?.done === done) pendingPick.current = null; });
    pendingPick.current = { next, done };
    return done;
  }
  async function switchSheet(index) {
    if (index === info.index) return;
    const generation = searchGeneration.current;
    const commit = commitDraft();
    if (commit && !await commit) return;
    await run(t('正在打开工作表…', 'Opening worksheet…'), async (progress) => {
      const next = await client.call('sheet', { index }, progress);
      onInfo(next);
      resetGrid(); setView(sheetView(next));
      if (generation === searchGeneration.current && !pendingFind.current) updateQuery('');
    });
  }
  async function applyView(next) {
    const commit = commitDraft();
    if (commit && !await commit) return;
    await run(t('正在整理工作表…', 'Updating worksheet view…'), async (progress) => {
      onInfo(await client.call('query', next, progress));
      setView(next); resetGrid(); setDialog(null);
    });
  }
  async function toggleHeader(header) {
    // Reflect the click immediately. The grid and exports keep the accepted
    // view until both the inline edit and the worker query have succeeded.
    setPendingHeader(header);
    try { await applyView({ ...view, header, headerRow: header ? headerRow : null }); }
    finally { setPendingHeader(null); }
  }
  function sortColumn(col) {
    const current = view.sort;
    return applyView({ ...view, sort: current?.col === col ? current.desc ? null : { col, desc: true } : { col, desc: false } });
  }
  async function reveal(next, { allowReset = false, focus, origin, isCurrent, extend = false, addressAtSubmit } = {}) {
    async function locate() {
      try {
        const { position } = await client.call('locate', next);
        return isCurrent && !isCurrent() ? null : position;
      } catch (error) {
        if (isCurrent && !isCurrent()) return null;
        throw error;
      }
    }
    let position = await locate();
    if (position === null) return false;
    if (position < 0 && allowReset && filterCount > 0) {
      const nextView = { ...view, filter: null, filters: [] };
      const nextInfo = await client.call('query', nextView);
      function showUnfiltered() {
        // Undo or redo can already have published a newer revision of the worker's view.
        if (nextInfo.revision > displayedRevision.current) onInfo(nextInfo);
        setView(current => ({ ...current, filter: null, filters: [] }));
      }
      async function restoreView() {
        if (session.signal.aborted) return;
        try { onInfo(await client.call('query', view)); }
        catch (error) {
          // A rejected restore leaves Current view exports on the unfiltered rows.
          if (!session.signal.aborted) showUnfiltered();
          throw error;
        }
      }
      try {
        position = isCurrent && !isCurrent() ? null : await locate();
      } catch (error) {
        await restoreView();
        throw error;
      }
      if (position !== null && position >= 0) showUnfiltered();
      else {
        await restoreView();
        if (position === null) return false;
      }
    }
    if (position < 0) throw worksheetIssue('sheet-filter-hidden', 'This cell is hidden in the current view.');
    const movedFocus = origin && document.activeElement !== origin && document.activeElement !== document.body;
    choose({ ...next, position, focus: movedFocus ? false : focus }, extend, true, addressAtSubmit);
    return true;
  }
  async function go(event) {
    event.preventDefault();
    const next = coordinates(normalizeDigits(addressInput));
    if (!next || next.row >= info.height || next.col >= info.width) {
      report(t('请输入本工作表中的地址，例如 A1。', 'Enter a cell address in the sheet, such as A1.'), true);
      return;
    }
    const generation = addressVersion.current;
    const origin = document.activeElement;
    const isCurrent = () => generation === addressVersion.current && !session.signal.aborted;
    const commit = commitDraft();
    if ((commit && !await commit) || !isCurrent()) return;
    void run(t('正在定位…', 'Finding cell…'), () => reveal(next, { origin, isCurrent }));
  }
  function updateQuery(value) {
    pendingFind.current = null;
    searchGeneration.current++;
    setQuery(value);
    setSearchResult(null);
  }
  function find(event) {
    event.preventDefault();
    if (busy) {
      pendingFind.current = query.trim() ? { addressAtSubmit: addressVersion.current } : null;
      return;
    }
    return runSearch();
  }
  // Resume only the last explicit submission, using the newly accepted worksheet and view.
  const resumeFind = useEffectEvent(request => { void runSearch(0, request.addressAtSubmit); });
  useEffect(() => {
    if (!active || dialog) pendingFind.current = null;
    if (busy || !pendingFind.current) return;
    const request = pendingFind.current;
    pendingFind.current = null;
    resumeFind(request);
  }, [active, busy, dialog]);
  async function runSearch(delta = 0, addressAtSubmit = addressVersion.current) {
    if (!query.trim() || (delta && !matches?.matches.length)) return;
    const previous = delta ? matches.matches[matches.hit] : null;
    const generation = searchGeneration.current;
    const isCurrent = () => searchGeneration.current === generation && !session.signal.aborted;
    const current = latestInfo();
    const commit = inlineEdit.current?.commit(current.dataRevision);
    const ready = commit ? await commit : current;
    if (!ready || !isCurrent()) return;
    // A committed edit can add or remove hits. Continue from the old cell
    // address in the new results instead of using its previous index.
    const cached = previous && matches.dataRevision === ready.dataRevision && matches.sheet === ready.index ? matches : null;
    const message = cached ? t('正在定位…', 'Finding cell…') : t('正在查找工作表…', 'Searching the worksheet…');
    return run(message, async (progress) => {
      const result = cached ?? await client.call('find', { query }, progress);
      if (!isCurrent()) return;
      const hit = stepSearchHit(result.matches, previous, delta);
      const next = { ...result, hit, sheet: ready.index, dataRevision: ready.dataRevision };
      if (!cached) setSearchResult(next);
      const target = result.matches[hit];
      if (!target) return;
      if (await reveal(target, { allowReset: true, focus: false, isCurrent, addressAtSubmit }) && cached && isCurrent()) setSearchResult(next);
    });
  }
  function findShortcut(event) {
    if (event.defaultPrevented || isCompositionKey(event) || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'f' || event.target.closest('dialog[open], textarea, select, [contenteditable=true], input:not([type=search])')) return;
    event.preventDefault();
    focusSearch();
  }
  function searchKey(event) {
    if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey || isCompositionKey(event) || !matches?.matches.length) return;
    event.preventDefault();
    void runSearch(event.shiftKey ? -1 : 1);
  }
  async function openEdit(next = selection) {
    if (!next || info.preview) return;
    // A double-click can arrive while its first click is committing the previous cell.
    const pending = pendingPick.current;
    if (pending) {
      if (pending.next.row !== next.row || pending.next.col !== next.col || !await pending.done) return;
    } else if (busy || next !== selection && !await pickCell(next)) return;
    return run(t('正在读取单元格…', 'Reading cell…'), async () => {
      const value = await client.call('value', next);
      const draft = inlineEdit.current?.draft();
      const pendingText = draft?.row === next.row && draft.col === next.col && !value.locked && value.cell?.type !== 'e'
        ? draft.text : undefined;
      setDialog({ type: 'cell', at: next, value, pendingText });
    });
  }
  function mutate(action, payload, onCommitted) {
    return run(t('正在应用改动…', 'Applying changes…'), async () => {
      const result = await client.call(action, payload);
      const updated = result.info ?? result;
      lastMutation.current = updated;
      onCommitted?.();
      onInfo(updated);
      if (action === 'replace') report(t('已替换 {count} 个单元格。', 'Updated {count} cells.', { count: result.count }, 'Updated {count} cell.'));
      setDialog(null);
      return updated;
    });
  }
  function copyCurrent(event) {
    const area = selection?.area;
    const draft = inlineEdit.current?.draft();
    if (area && (area.top !== area.bottom || area.left !== area.right)) {
      void convert({ format: 'tsv', scope: 'range', range: asRange(area), displayValues: true, clipboardDraft: draft }, 'copy');
      return true;
    }
    if (draft) return copyWorksheetCell(event.clipboardData, draft.text);
    if (state.pending || !state.value) return false;
    const { cell, text } = state.value;
    // An unavailable calculation is not an instruction to erase the destination.
    if (!text && (cell?.formula !== undefined || cell?.staleResult)) return false;
    return copyWorksheetCell(event.clipboardData, text, cell?.type === 's');
  }
  async function pasteCurrent({ text, singleCell }) {
    const target = { row: selection.row, col: selection.col, text, locale };
    // Treat the pending edit and its replacement as two independently undoable actions.
    const commit = commitDraft();
    if (commit && !await commit) return;
    return singleCell ? mutate('edit', { ...target, type: 'auto' }) : mutate('paste', target);
  }
  async function convert(options, action = 'download') {
    const delivered = await run(t('正在生成表格副本…', 'Preparing the table copy…'), async (progress) => {
      const getCopy = () => client.call('convert', { ...options, openInReader: action === 'open', copyToClipboard: action === 'copy' }, (meter) => {
        const { scanned, total } = meter;
        const label = total > 0 && scanned > 0 ? t('已处理 {total} 行中的 {count} 行', 'Processed {count} of {total} rows', {
          count: formatNumber(scanned), total: formatNumber(total),
        }) : undefined;
        progress(meter, label);
      });
      if (action === 'copy') {
        const copied = await clipboard.copy(async () => {
          const { blob } = await getCopy();
          if (blob.size > 1_000_000) throw worksheetIssue('sheet-copy-range', 'Choose a smaller range to copy.');
          const text = await blob.text();
          session.signal.throwIfAborted();
          return text.replace(/^\uFEFF/, '');
        });
        if (copied) report(t('已复制所选内容。', 'Copied the selected cells.'));
        return copied;
      }
      const result = await getCopy();
      if (options.format === 'pdf') {
        progress({ phase: 'worksheet-pdf' }, t('正在绘制 PDF…', 'Drawing PDF pages…'));
        const { workbookPdf } = await import('../pdf/edit/workbook-pdf.js');
        const { blob } = await workbookPdf({ ...result, orientation: options.orientation }, session.signal, (done, total) =>
          progress({ scanned: done, total, phase: 'worksheet-pdf' },
            t('PDF 已绘制 {total} 行中的 {count} 行', 'Drawn {count} of {total} PDF rows', { count: formatNumber(done), total: formatNumber(total) })));
        result.blob = blob;
      }
      session.signal.throwIfAborted();
      if (action === 'open') { onOpenCopy(result.blob, result.name); return; }
      downloadBlob(result.blob, result.name);
      report(<DownloadCopyNotice name={result.name} />);
      return true;
    });
    if (delivered && dialog?.type === 'convert' && !session.signal.aborted) closeExport();
  }
  function closeExport() {
    setDialog(null);
    focusExport();
  }
  function openUtf8Copy(encoding) {
    return run(t('正在生成表格副本…', 'Preparing the table copy…'), async () => {
      const { blob, name } = await client.call('utf8Copy', { encoding });
      session.signal.throwIfAborted();
      setDialog(null);
      onOpenCopy(blob, name);
    });
  }
  async function show(type) {
    const commit = commitDraft();
    if (commit && !await commit) return;
    setDialogError(null);
    setDialog({ type });
  }
  const segments = segmentAt(Math.max(0, info.visible - 1)) + 1;
  const formula = state.value?.cell?.formula;
  const headerRow = view.headerRow ?? 0;
  const displayedValue = formula === undefined ? state.value?.text : '=' + formula;
  const emptyCell = t('空单元格', 'Empty cell');
  const selectCell = t('选择一个单元格', 'Select a cell');
  const searchLabel = t('查找工作表内容', 'Find in this sheet');
  const utf8CopyLabel = t('打开 UTF-8 副本', 'Open UTF-8 copy');
  const legacy = Object.hasOwn(worksheetSourceEncodings, info.textEncoding);
  const encodingCopy = legacy && allowEncodingCopy && !info.preview ? {
    title: utf8CopyLabel, initial: info.textEncoding, examples: info.encodingExamples, open: openUtf8Copy,
  } : null;
  const historyChange = info.historyChange;
  const changedSheet = historyChange && historyChange.sheetIndex !== info.index ? info.sheets[historyChange.sheetIndex] : null;
  const [changeBefore, changeAfter] = (historyChange?.action === 'redo' ?
    t('已重做工作表 {sheet} 上的一次编辑。', 'Redid an edit on {sheet}.') :
    t('已撤销工作表 {sheet} 上的一次编辑。', 'Undid an edit on {sheet}.')).split('{sheet}');
  return <section className="spreadsheet" dir={direction} aria-label={t('电子表格工作区', 'Spreadsheet workspace')} onKeyDown={findShortcut}>
    <header className="sheet-tools">
      <form className="sheet-search" onSubmit={find}>
        <label className="sr-only" htmlFor={searchId}>{searchLabel}</label>
        <input id={searchId} ref={searchInput} type="search" dir="auto" value={query} placeholder={searchLabel} onChange={(event) => updateQuery(event.target.value)} onKeyDown={searchKey} />
        <IconButton type="submit" label={t('查找', 'Find')} icon={Search} aria-busy={busy || undefined} />
      </form>
      <div className="sheet-actions">
        <label className="sheet-header-option">
          <input type="checkbox" checked={pendingHeader ?? Boolean(view.header)} disabled={busy || pendingHeader !== null}
            onChange={event => void toggleHeader(event.target.checked)} />
          {headerRow ? t('第 {row} 行是表头', 'Row {row} is the header', { row: formatNumber(headerRow + 1) }) :
            t('首行是表头', 'First row is a header')}
        </label>
        <Button icon={Filter} aria-pressed={filterCount > 0} disabled={busy} onClick={() => show('filter')}>{t('筛选', 'Filter')}</Button>
        <Button icon={ArrowLeftRight} disabled={busy || readOnly || info.protectedSheet} onClick={() => show('replace')}>{t('替换', 'Replace')}</Button>
        <Button ref={exportButton} icon={ArrowDownToLine} disabled={busy || Boolean(info.preview)} variant="primary" onClick={() => show('convert')}>{t('导出表格', 'Export table')}</Button>
      </div>
    </header>
    {legacy && <div className="sheet-results">
      <span role="status">{t('原文件编码', 'Original file encoding')} · <bdi>{worksheetSourceEncodings[info.textEncoding]}</bdi></span>
      <span>{t('修改后的副本保存为带 BOM 的 UTF-8。原文件保持不变。',
        'Edited copies use UTF-8 with a byte-order mark. The original file stays unchanged.')}</span>
      {encodingCopy && <Button disabled={busy} onClick={() => show('encoding')}>{utf8CopyLabel}</Button>}
    </div>}
    {info.readOnly && !info.preview && <div className="sheet-results" role="status">{t('只读', 'Read only')}</div>}
    {info.preview && <div className="sheet-results" role="status">
      {info.preview.columns ? t('只读预览 · {rows} 行，前 {columns} 列', 'Read-only preview · {rows} rows and first {columns} columns', {
        rows: info.preview.rows, columns: info.preview.columns,
      }, 'Read-only preview · {rows} row and first {columns} columns', info.preview.rows) : t('只读预览 · 已打开前 {count} 行', 'Read-only preview · First {count} rows opened', { count: formatNumber(info.preview.rows) })}
    </div>}
    {(info.grid?.charts > 0 || info.grid?.images > 0) && <div className="sheet-results">
      <span>{t('工作表含 {charts} 个图表和 {images} 张图片。可在工作簿副本中查看。',
        'This sheet has {charts} charts and {images} images. Open the workbook copy to view them.', {
          charts: formatNumber(info.grid.charts ?? 0), images: formatNumber(info.grid.images ?? 0),
        })}</span>
    </div>}
    {!info.formulasStale && info.missingFormulaCell && <div className="sheet-results" role="status">
      {missingFormulaNotice(t, info.missingFormulaCell)}
    </div>}
    {info.formulasStale && <div className="sheet-results" role="status">
      {t('改动后公式尚未重算。请用 Excel 或 LibreOffice 打开工作簿副本重新计算。',
        'Formulas have not recalculated after your changes. Open the workbook copy in Excel or LibreOffice to recalculate.')}
    </div>}
    {(matches || filterCount > 0 || view.sort) && <div className="sheet-results">
      {matches && <>
        <span role="status">{matches.total ? <><bdi>{formatNumber(matches.hit + 1)} / {formatNumber(matches.total)}</bdi>
          {matches.total > 500 && <> · {t('可定位前 {count} 项', 'First {count} matches available', { count: formatNumber(500) })}</>}</> :
          t('没有匹配内容', 'No matches')}</span>
        <IconButton label={t('上一处匹配', 'Previous match')} icon={ChevronLeft} disabled={!matches.total} aria-disabled={busy || undefined} onClick={() => runSearch(-1)} />
        <IconButton label={t('下一处匹配', 'Next match')} icon={ChevronRight} disabled={!matches.total} aria-disabled={busy || undefined} onClick={() => runSearch(1)} />
        <IconButton label={t('关闭查找结果', 'Clear find results')} icon={X} onClick={() => { updateQuery(''); focusSearch(); }} />
      </>}
      {filterCount > 0 && <Button icon={X} aria-label={t('清除筛选', 'Clear filter')}
        onClick={() => applyView({ ...view, filter: null, filters: [] })} disabled={busy}>
        {t('{count} 个筛选条件', '{count} filter conditions', { count: filterCount }, '{count} filter condition')}</Button>}
      {view.sort && <Button icon={X} aria-label={t('清除排序', 'Clear sort')} onClick={() => applyView({ ...view, sort: null })} disabled={busy}>
        {t('按 {name} 列排序', 'Sorted by column {name}', { name: columnName(view.sort.col) })} <span aria-hidden="true">{view.sort.desc ? '↓' : '↑'}</span></Button>}
    </div>}
    <div className="formula-bar">
      <form onSubmit={go}>
        <input dir="ltr" aria-label={t('转到单元格地址', 'Go to cell address')} value={addressInput} maxLength={12}
          onChange={(event) => { addressVersion.current++; setAddressInput(event.target.value); }} />
        <button type="submit" className="button" disabled={busy}>{t('转到', 'Go')}</button>
      </form>
      <button className="cell-formula" title={state.value?.cell?.formula || state.value?.text} type="button" disabled={!selection || busy || Boolean(info.preview)} onClick={() => openEdit()}>
        <span aria-hidden="true">ƒx</span>
        <span className="cell-formula-value">
          <bdi dir={formula === undefined ? 'auto' : 'ltr'} className={displayedValue ? undefined : 'cell-formula-hint'}>
            {displayedValue || (selection ? emptyCell : selectCell)}
          </bdi>
          <bdi className="cell-formula-sizer" aria-hidden="true">{selectCell}</bdi>
          <bdi className="cell-formula-sizer" aria-hidden="true">{emptyCell}</bdi>
        </span>
        <Pencil size={15} aria-hidden="true" />
      </button>
    </div>
    <SheetGrid client={client} info={info} selection={selection} pick={pickCell} onEdit={openEdit} onCopy={copyCurrent}
      onPaste={readOnly ? undefined : pasteCurrent}
      onQuickEdit={readOnly ? undefined : ({ row, col, sheet }, text) => mutate('edit', { row, col, sheet, text, locale, type: 'auto' })}
      onDraftChange={setHasInlineDraft} segment={segment} jump={jump}
      sort={{ ...view.sort, change: (col) => { if (!busy) void sortColumn(col); } }} header={view.header} headerRow={headerRow} busy={busy} font={font}
      gridRef={gridRef} inlineEditRef={inlineEdit} />
    <footer className="sheet-footer">
      <div className="sheet-tabs" aria-label={t('工作表', 'Worksheets')}>
        {info.sheets.map((sheet, index) => <button key={index} type="button" aria-current={info.index === index ? 'true' : undefined}
          disabled={busy} onClick={() => switchSheet(index)} title={sheet.name}>
          <Table2 size={14} /><bdi>{sheet.name}</bdi>{sheet.hidden && <small>{t('隐藏', 'Hidden')}</small>}</button>)}
      </div>
      <div className="sheet-status">
        {working ? <WorkbookWait progress={working} /> : <span>{tableStatus(i18n, info.visible, info.width, info.height)}</span>}
        <span role="status" aria-atomic="true" className={changedSheet ? undefined : 'sr-only'}>
          {changedSheet && <span key={info.revision}>{changeBefore}<bdi>{changedSheet.name}</bdi>{changeAfter}</span>}
        </span>
        {selection && (selection.area.top !== selection.area.bottom || selection.area.left !== selection.area.right) && <bdi dir="ltr">{asRange(selection.area)}</bdi>}
        <SheetSelectionSummary client={client} info={info} selection={selection} />
        {segments > 1 && <div className="sheet-segments">
          <IconButton icon={ChevronLeft} label={t('前 {count} 行', 'Previous {count} rows', { count: formatNumber(segmentSize) })} disabled={segment === 0 || busy} onClick={() => { setJump(null); setSegment(segment - 1); }} />
          <span title={t('每段最多 {count} 行，地址栏可直接定位。', 'Each section has up to {count} rows. Jump directly using an address.', { count: formatNumber(segmentSize) })}>{formatNumber(segment + 1)} / {formatNumber(segments)}</span>
          <IconButton icon={ChevronRight} label={t('后 {count} 行', 'Next {count} rows', { count: formatNumber(segmentSize) })} disabled={segment + 1 >= segments || busy} onClick={() => { setJump(null); setSegment(segment + 1); }} />
        </div>}
      </div>
    </footer>
    {dialog?.type === 'cell' && <CellDialog data={dialog} format={info.format} close={() => setDialog(null)}
      busy={busy} error={dialogError} onDraftChange={readOnly ? undefined : setHasCellDraft}
      commit={(text, type) => {
        const target = { ...dialog.at, sheet: info.index };
        const discardInline = () => inlineEdit.current?.discard(target);
        if (type === 'e') {
          discardInline();
          setDialog(null);
          return;
        }
        return mutate('edit', { ...target, text, type, locale }, discardInline);
      }} />}
    {dialog?.type === 'encoding' && encodingCopy && <EncodingCopyDialog {...encodingCopy} close={() => setDialog(null)}
      busy={busy} progress={working} error={dialogError} clearError={() => setDialogError(null)} />}
    {dialog?.type === 'filter' && <FilterDialog client={client} info={info} view={view} start={selection?.col ?? 0} close={() => setDialog(null)} busy={busy} error={dialogError} apply={applyView} />}
    {dialog?.type === 'replace' && <ReplaceDialog info={info} start={selection?.col ?? 0} close={() => setDialog(null)} busy={busy} error={dialogError} apply={(values) => mutate('replace', values)} />}
    {dialog?.type === 'convert' && <ExportDialog encodingCopy={encodingCopy} client={client} revision={info.revision} sourceFormat={info.format} preset={exportPreset} selection={selection} header={view.header} headerRow={headerRow} formulasStale={info.formulasStale} missingFormulaCell={info.missingFormulaCell}
      filtered={filterCount > 0} close={closeExport} busy={busy} progress={working} error={dialogError} clearError={() => setDialogError(null)} apply={convert} />}
  </section>;
}

function WorkbookWait({ progress }) {
  return <Loader value={progress.read ?? progress.scanned} max={progress.total} phase={progress.phase}>{progress.message}</Loader>;
}

// Browsers can drop focus when a pending submission disables its controls.
// On rejection, allow keyboard correction without stealing a later focus.
function WorksheetForm({ busy, error, onSubmit, children }) {
  const retry = useRef(null);
  useLayoutEffect(() => {
    if (busy) return;
    const control = retry.current;
    retry.current = null;
    if (error && control?.isConnected &&
        (document.activeElement === document.body || document.activeElement === control.closest('dialog'))) {
      control.focus();
    }
  }, [busy, error]);
  return <form onSubmit={event => {
    if (!busy) retry.current = event.currentTarget.contains(document.activeElement) ? document.activeElement : null;
    onSubmit(event);
  }}>{children}</form>;
}

function EncodingCopyDialog({ title, initial, examples, close, busy, progress, error, clearError, open }) {
  const { t } = useLanguage();
  const field = useRef(null);
  const [encoding, setEncoding] = useState(initial);
  return <Dialog title={title} dismiss={busy ? undefined : close} initialFocus={field}
    description={t('副本从原文件内容生成。', 'The copy uses the original file’s contents.')}>
    <WorksheetForm busy={busy} error={error} onSubmit={(event) => { event.preventDefault(); if (!busy) open(encoding); }}>
      <label className="field">{t('原文件编码', 'Original file encoding')}
        <select ref={field} dir="ltr" value={encoding} disabled={busy} onChange={(event) => {
          setEncoding(event.target.value); clearError();
        }}>
          {Object.entries(worksheetSourceEncodings).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <div aria-live="polite">{examples?.[encoding] && <bdi className="sheet-encoding-example">{examples[encoding]}</bdi>}</div>
      {progress && <WorkbookWait progress={progress} />}
      {error && <div className="error-text" role="alert"><WorkbookFailure error={error} action="save" /></div>}
      <div className="dialog-actions"><Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" aria-disabled={busy}>{title}</button></div>
    </WorksheetForm>
  </Dialog>;
}

function CellDialog({ data, format, close, busy, error, onDraftChange, commit }) {
  const { t } = useLanguage();
  const { cell, locked, isoDate } = data.value;
  const formula = cell?.formula;
  const valueLabel = cell?.staleResult ? t('结果待重新计算', 'Result needs recalculation') :
    formula !== undefined ? t('上次计算结果', 'Last calculated value') : t('单元格内容', 'Cell value');
  const originalError = !locked && cell?.type === 'e';
  const originalType = isoDate ? 'd' : cell?.type;
  const initialType = originalError || ['d', 'n', 'b'].includes(originalType) ? originalType : 's';
  const [type, setType] = useState(initialType);
  const [text, setText] = useState(data.pendingText ?? (cell?.type === 'b' ? cellText(cell) : cell?.raw ?? ''));
  const initialText = useRef(text);
  const field = useRef(null);
  const errorId = useId();
  const limit = worksheetCellTextLimit(format, text);
  const tooLong = !locked && text.length > limit;
  const feedback = tooLong ? worksheetCellTextIssue(limit) : error;
  const hasDraft = !locked && (text !== initialText.current || type !== initialType);
  useLayoutEffect(() => {
    if (!hasDraft || !onDraftChange) return;
    onDraftChange(true);
    return () => onDraftChange(false);
  }, [hasDraft, onDraftChange]);
  function submit(event) {
    event.preventDefault();
    if (locked || busy || tooLong) return;
    void commit(text, type);
  }
  return <Dialog title={t('单元格 {address}', 'Cell {address}', { address: address(data.at.row, data.at.col) })} dismiss={busy ? undefined : close}
    initialFocus={field}
    description={locked ? t('此处由公式、工作表保护或合并区域管理。', 'This cell is managed by a formula, worksheet protection, or a merged range.') : undefined}>
    <WorksheetForm busy={busy} error={error} onSubmit={submit}>
      {formula !== undefined && <p className="cell-source-formula"><code dir="ltr">={formula || t('共享公式', 'Shared formula')}</code></p>}
        {!locked && format === 'xlsx' && <label className="field">{t('值类型', 'Value type')}<select disabled={busy} value={type} onChange={(event) => {
          const selected = event.target.value;
          setType(selected);
          if (selected === 'e') setText(cell.raw);
        }}>
          {originalError && <option value="e">{t('原值', 'Original value')}</option>}
          {isoDate && <option value="d">{t('日期', 'Date')}</option>}
          <option value="s">{t('文字', 'Text')}</option><option value="n">{t('数字', 'Number')}</option><option value="b">{t('是 / 否', 'True / False')}</option>
        </select></label>}
        <label className="field">{valueLabel}
          <textarea ref={field} disabled={busy} rows={4} dir={type === 'n' || type === 'd' || formula !== undefined ? 'ltr' : 'auto'}
            inputMode={type === 'n' ? 'decimal' : undefined} value={textareaText(text)} readOnly={locked}
            aria-invalid={tooLong || undefined} aria-describedby={feedback ? errorId : undefined} onChange={(event) => {
            const { value, selectionEnd } = event.currentTarget;
            if (event.nativeEvent.inputType === 'historyUndo' && value === textareaText(initialText.current)) {
              setText(initialText.current);
            } else {
              setText((previous) => preserveTextBreaks(previous, value, selectionEnd ?? 0));
            }
            if (type === 'e') setType('s');
          }} /></label>
      {feedback && <div id={errorId} className="error-text" role="alert"><WorkbookFailure error={feedback} /></div>}
      <div className="dialog-actions"><Button disabled={busy} onClick={close}>{locked ? t('关闭', 'Close') : t('取消', 'Cancel')}</Button>
        {!locked && <Button type="submit" variant="primary" disabled={busy || tooLong}>{t('应用修改', 'Apply cell edit')}</Button>}</div>
    </WorksheetForm>
  </Dialog>;
}

function ColumnInput({ info, value, onChange, names, disabled }) {
  const { t } = useLanguage();
  const optionsId = useId();
  return <label className="field">{t('列（例如 B）', 'Column (such as B)')}
    <input disabled={disabled} required dir="ltr" value={value} onChange={(event) => onChange(event.target.value)} maxLength={3} list={optionsId} />
    <datalist id={optionsId}>{Array.from({ length: Math.min(info.width, 65) }, (_, i) =>
      <option key={i} value={columnName(i)} label={names?.[i]?.value} />)}</datalist>
  </label>;
}

function FilterDialog({ client, info, view, start, apply, close, busy, error }) {
  const { t, locale } = useLanguage();
  const newCondition = () => ({ col: start, kind: 'contains', value: '', upper: '' });
  const [conditions, setConditions] = useState(() =>
    (view.filters?.length ? view.filters : [view.filter ?? newCondition()]).map((rule, id) => ({ ...rule, column: columnName(rule.col), id })));
  const nextId = useRef(conditions.length);
  const [header, setHeader] = useState(Boolean(view.header));
  const [headerInput, setHeaderInput] = useState(String((view.headerRow ?? 0) + 1));
  const headerRow = Number(normalizeDigits(headerInput)) - 1;
  const validHeader = Number.isInteger(headerRow) && headerRow >= 0 && headerRow < info.height;
  const names = useRemote(client, 'window', header && validHeader ? [info.index, info.revision, headerRow].join(':') : null,
    { offset: headerRow, count: 1, left: 0, columns: 65, physical: true }).value?.rows?.[0]?.cells;
  const numeric = (kind) => kind === 'above' || kind === 'below' || kind === 'between';
  const rules = conditions.map(({ column, kind, value, upper }) => ({
    col: coordinates(normalizeDigits(column.trim()) + '1')?.col,
    kind,
    value: numeric(kind) ? normalizeDecimal(value, locale) : value,
    ...(kind === 'between' && { upper: normalizeDecimal(upper ?? '', locale) }),
  }));
  const valid = (!header || validHeader) && rules.every((rule) => rule.col >= 0 && rule.col < info.width);
  function update(id, change) {
    setConditions((current) => current.map((rule) => rule.id === id ? { ...rule, ...change } : rule));
  }
  return <Dialog title={t('筛选工作表', 'Filter worksheet')} dismiss={busy ? undefined : close}
    description={t('只显示符合全部条件的行。你仍可导出完整工作表。', 'Show rows that match all conditions. You can still export the entire sheet.')}>
    <WorksheetForm busy={busy} error={error} onSubmit={(event) => {
      event.preventDefault();
      if (valid && !busy) apply({ ...view, header, headerRow: header ? headerRow : null, filter: null, filters: rules, decimal: worksheetDecimal(locale) });
    }}>
      <label className="check-label"><input disabled={busy} type="checkbox" checked={header} onChange={(event) => setHeader(event.target.checked)} />
        {t('保留表头行', 'Keep a header row')}</label>
      {header && <label className="field">{t('表头行号', 'Header row number')}
        <input disabled={busy} required dir="ltr" inputMode="numeric" value={headerInput} onChange={(event) => setHeaderInput(event.target.value)} /></label>}
      {conditions.map(({ id, column, kind, value, upper }, index) => <fieldset key={id} className="sheet-filter-condition" disabled={busy}>
        {conditions.length > 1 && <legend>{t('条件 {number}', 'Condition {number}', { number: index + 1 })}</legend>}
        <div className="sheet-field-row"><ColumnInput info={info} value={column} names={names} onChange={(value) => update(id, { column: value })} />
          <label className="field">{t('条件', 'Condition')}<select value={kind} onChange={(event) => update(id, { kind: event.target.value })}>
            <option value="contains">{t('包含', 'Contains')}</option><option value="equals">{t('等于', 'Equals')}</option>
            <option value="not-equals">{t('不等于', 'Does not equal')}</option><option value="starts">{t('开头是', 'Starts with')}</option>
            <option value="above">{t('大于', 'Greater than')}</option><option value="below">{t('小于', 'Less than')}</option>
            <option value="between">{t('介于', 'Between')}</option><option value="empty">{t('为空', 'Is empty')}</option>
          </select></label></div>
        {kind !== 'empty' && <label className="field">{kind === 'between' ? t('下限', 'Minimum') : t('匹配值', 'Match value')}
          <input required dir={numeric(kind) ? 'ltr' : 'auto'} inputMode={numeric(kind) ? 'decimal' : undefined} value={value} maxLength={1024}
            onChange={(event) => update(id, { value: event.target.value })} /></label>}
        {kind === 'between' && <label className="field">{t('上限', 'Maximum')}
          <input required dir="ltr" inputMode="decimal" value={upper ?? ''} maxLength={1024}
            onChange={(event) => update(id, { upper: event.target.value })} /></label>}
        <Button icon={X} onClick={() => setConditions((current) => current.filter((rule) => rule.id !== id))}>{t('移除条件', 'Remove condition')}</Button>
      </fieldset>)}
      {conditions.length < 4 && <Button disabled={busy} onClick={() => {
        const rule = newCondition();
        const id = nextId.current++;
        setConditions((current) => [...current, { ...rule, column: columnName(rule.col), id }]);
      }}>{t('添加条件', 'Add condition')}</Button>}
      {error && <div className="error-text" role="alert"><WorkbookFailure error={error} /></div>}
      <div className="dialog-actions"><Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!valid || busy}>{t('应用筛选', 'Apply filter')}</button></div>
    </WorksheetForm>
  </Dialog>;
}

function ReplaceDialog({ start, info, apply, close, busy, error }) {
  const { t } = useLanguage();
  const [column, setColumn] = useState(columnName(start));
  const [allColumns, setAllColumns] = useState(false);
  const [find, setFind] = useState('');
  const [replacement, setReplacement] = useState('');
  const cell = coordinates(normalizeDigits(column.trim()) + '1');
  const valid = (allColumns || cell && cell.col < info.width) && find && find !== replacement;
  return <Dialog title={t('批量替换文字', 'Replace text')} dismiss={busy ? undefined : close}
    description={t('只替换当前视图中的文字单元格。可一次撤销所有替换。', 'Replace text cells in the current view. Undo restores the entire batch.')}>
    <WorksheetForm busy={busy} error={error} onSubmit={(event) => { event.preventDefault(); if (valid && !busy) apply({ col: allColumns ? null : cell.col, find, replacement }); }}>
      <label className="check-label"><input disabled={busy} type="checkbox" checked={allColumns} onChange={(event) => setAllColumns(event.target.checked)} />
        {t('所有列', 'All columns')}</label>
      {!allColumns && <ColumnInput info={info} value={column} disabled={busy} onChange={setColumn} />}
      <label className="field">{t('查找文字', 'Find text')}<input disabled={busy} value={find} onChange={(event) => setFind(event.target.value)} required maxLength={1024} /></label>
      <label className="field">{t('替换成', 'Replace with')}<input disabled={busy} value={replacement} onChange={(event) => setReplacement(event.target.value)} maxLength={4096} /></label>
      {error && <div className="error-text" role="alert"><WorkbookFailure error={error} /></div>}
      <div className="dialog-actions"><Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!valid || busy}>{t('替换当前视图', 'Replace in current view')}</button></div>
    </WorksheetForm>
  </Dialog>;
}

const columnTypePageSize = 12;

function ColumnTypePreview({ types, offset, setOffset, textColumns, setTextColumns, header, setHeader, decimal, setDecimal, busy, clearError }) {
  const { t } = useLanguage();
  const { columns = [], suggestion } = types.value ?? {};
  function changeDecimal(separator) {
    setDecimal(separator);
    setOffset(0);
    clearError();
  }
  const pageOffset = Math.min(offset, Math.max(0, Math.ceil(columns.length / columnTypePageSize) - 1) * columnTypePageSize);
  return <fieldset className="sheet-column-types">
    <legend>{t('列类型', 'Column types')}</legend>
    <div className="sheet-field-row">
      <label className="field">{t('小数分隔符', 'Decimal separator')}
        <select value={decimal} dir="ltr" disabled={busy} onChange={event => changeDecimal(event.target.value)}>
          <option value=".">1.23</option><option value=",">1,23</option>
        </select>
      </label>
      <label className="check-label"><input type="checkbox" checked={header} disabled={busy}
        onChange={event => { setHeader(event.target.checked); setOffset(0); clearError(); }} />{t('首行是表头', 'First row is a header')}</label>
    </div>
    {suggestion && !textColumns.includes(suggestion.col) && <div className="sheet-decimal-suggestion" role="status">
      <span><bdi>{suggestion.label || columnName(suggestion.col)}</bdi> · <bdi dir="ltr">{suggestion.example}</bdi> → {t('数字', 'Number')}</span>
      <Button disabled={busy} onClick={() => changeDecimal(suggestion.separator)}>
        {t('本次导出使用 {example} 格式', 'Use {example} for this export', { example: '1' + suggestion.separator + '23' })}
      </Button>
    </div>}
    {types.pending && <Loader>{t('正在读取列类型…', 'Reading column types…')}</Loader>}
    {types.failure && <div role="alert" className="error-text"><WorkbookFailure error={types.failure} action="types" /></div>}
    {columns.length > 0 && <ul className="sheet-type-options">
      {columns.slice(pageOffset, pageOffset + columnTypePageSize).map(({ col, type, label, example }) => {
        const name = columnName(col);
        return <li key={col}><label className="field">
          <span><bdi dir="ltr">{name}</bdi>{label ? <> · <bdi>{label}</bdi></> : null} <small className="muted"><bdi>{example}</bdi></small></span>
          <select aria-label={t('列 {name} 的类型', 'Type for column {name}', { name })} disabled={busy} value={textColumns.includes(col) ? 's' : type}
            onChange={event => {
              setTextColumns(current => event.target.value === 's' ? [...current, col] : current.filter(item => item !== col));
              clearError();
            }}>
            <option value={type}>{type === 'd' ? t('日期', 'Date') : t('数字', 'Number')}</option>
            <option value="s">{t('文本', 'Text')}</option>
          </select>
        </label></li>;
      })}
    </ul>}
    {columns.length > columnTypePageSize && <Pagination offset={pageOffset} total={columns.length} size={columnTypePageSize}
      onChange={setOffset} countLabel={t('列', 'Columns')} />}
    {types.value && <small className="muted">{t('其他列保留为文本。', 'Other columns stay as text.')}</small>}
  </fieldset>;
}

function ExportDialog({ encodingCopy, client, revision, sourceFormat, preset, selection, header: hasHeader, headerRow, formulasStale, missingFormulaCell, filtered, close, busy, progress, error, clearError, apply }) {
  const { t, formatNumber } = useLanguage();
  const hasRange = selection && (selection.area.top !== selection.area.bottom || selection.area.left !== selection.area.right);
  const [inspectEncoding, setInspectEncoding] = useState(false);
  const [format, setFormat] = useState(preset ?? 'xlsx');
  const [scope, setScope] = useState(hasRange ? 'range' : preset && !filtered ? 'sheet' : 'view');
  const [range, setRange] = useState(selection ? asRange(selection.area) : 'A1');
  const [headerOverride, setHeader] = useState();
  const [displayValues, setDisplayValues] = useState(false);
  const [orientation, setOrientation] = useState('auto');
  const [omitEmpty, setOmitEmpty] = useState(false);
  const [distinct, setDistinct] = useState(false);
  const [numberSelection, setNumberSelection] = useState('');
  const [decimal, setDecimal] = useState(() => preset === 'xlsx' && formatNumber(1.1).includes(',') ? ',' : '.');
  const [suggestTypes, setSuggestTypes] = useState(true);
  const [textColumns, setTextColumns] = useState([]);
  const [typeOffset, setTypeOffset] = useState(0);
  const [rangeField, focusRange] = useFocusRequest();
  const [openTrigger, focusOpen] = useFocusRequest();
  const submittedRange = useRef(null);
  const isJson = format === 'json' || format === 'jsonl';
  const openAsLines = format === 'json' && error?.issue === 'sheet-json-open-size';
  const copyFormat = isJson ? format : 'tsv';
  let valid = true;
  const rangeAddress = normalizeDigits(range);
  let exportRange;
  if (scope === 'range') try { exportRange = readRange(rangeAddress); } catch { valid = false; }
  const hasSelectedHeader = scope !== 'range' || exportRange?.top === headerRow;
  const header = headerOverride ?? Boolean(hasHeader && hasSelectedHeader);
  const excelSource = sourceFormat === 'xlsx' || sourceFormat === 'xlsm';
  const delimitedValues = excelSource && (format === 'csv' || format === 'tsv');
  const canSuggestTypes = sourceFormat === 'csv' && preset === 'xlsx' && format === 'xlsx';
  const showColumnTypes = canSuggestTypes && suggestTypes;
  const showNumberOptions = !excelSource && format === 'xlsx' && !showColumnTypes;
  const selectedColumns = showNumberOptions ? numberSelection.trim().split(/[\s,]+/u).filter(Boolean).map((column) => coordinates(column + '1')) : [];
  const invalidColumns = selectedColumns.includes(null);
  valid = valid && !invalidColumns;
  const numberColumns = invalidColumns ? [] : [...new Set(selectedColumns.map(({ col }) => col))];
  const firstRowHeader = headerOverride === true;
  const options = { format, scope, range: rangeAddress, header, firstRowHeader, displayValues, orientation, numberColumns, decimal, clean: { omitEmpty, distinct, keepHeader: header } };
  const preview = useRemote(client, 'previewNumbers', valid && numberColumns.length ? JSON.stringify([revision, scope, rangeAddress, header, firstRowHeader, numberColumns, decimal]) : null, options);
  const types = useRemote(client, 'previewColumnTypes', valid && showColumnTypes ? JSON.stringify([revision, scope, rangeAddress, header, decimal]) : null,
    { scope, range: rangeAddress, header, decimal, revision, suggestDecimal: true });
  const canDownload = valid && !busy && (!showColumnTypes || Boolean(types.value));
  const typedOptions = showColumnTypes ? { ...options, columnTypes: { revision, textColumns } } : options;
  useEffect(() => {
    if (busy || !error) return;
    const attempt = submittedRange.current;
    submittedRange.current = null;
    if (error.issue === 'sheet-json-open-size' || error.issue === 'sheet-jsonl-open-line-size') {
      const frame = openTrigger.current?.ownerDocument;
      if (frame && frame.activeElement === frame.body) focusOpen();
      return;
    }
    const field = rangeField.current;
    if (error.issue !== 'sheet-range-extent' || !field || !attempt || attempt.range !== rangeAddress) return;
    const { activeElement, body } = field.ownerDocument;
    if (activeElement === body || activeElement === attempt.focus) focusRange();
  }, [busy, error, rangeAddress, rangeField, focusRange, openTrigger, focusOpen]);

  function changeSetting(setValue, value) {
    setValue(value);
    clearError();
  }

  function submit(next, action) {
    const field = rangeField.current;
    submittedRange.current = field ? { range: next.range, focus: field.ownerDocument.activeElement } : null;
    return apply(next, action);
  }

  function openExport() {
    if (!openAsLines) return submit(options, 'open');
    changeSetting(setFormat, 'jsonl');
    return submit({ ...options, format: 'jsonl' }, 'open');
  }

  if (inspectEncoding && encodingCopy) return <EncodingCopyDialog {...encodingCopy} busy={busy} progress={progress}
    error={error} clearError={clearError} close={() => { clearError(); setInspectEncoding(false); }} />;
  const description = excelSource ? [
    t('生成数据副本。要保留整份 Excel 工作簿的工作表、公式和格式，请用上方的「下载副本」。',
      'Create a data copy. To keep the workbook’s worksheets, formulas and formatting, use Download copy above.'),
    formulasStale ? t('公式结果尚未重新计算。导出会留空这些值。', 'Formula results are out of date. Their exported values will be blank.') :
      missingFormulaCell ? missingFormulaNotice(t, missingFormulaCell) : t('导出使用工作簿已保存的公式结果。', 'Exports use the formula results saved in the workbook.'),
  ].join(' ') : t('「下载副本」以 {format} 格式保存整个文件。导出时，可选择文件格式和范围。',
    'Download copy saves the entire file in {format}. Choose the format and scope for this export.', { format: sourceFormat.toUpperCase() });
  return <Dialog title={t('导出表格', 'Export table')} dismiss={busy ? undefined : close} description={description}>
    <WorksheetForm busy={busy} error={error} onSubmit={(event) => { event.preventDefault(); if (canDownload) submit(typedOptions); }}>
      {encodingCopy && <div className="sheet-encoding-choice">
        <span>{t('预览', 'Preview')} · <bdi>{worksheetSourceEncodings[encodingCopy.initial]}</bdi></span>
        <Button disabled={busy} onClick={() => { clearError(); setInspectEncoding(true); }}>{encodingCopy.title}</Button>
        {encodingCopy.examples?.[encodingCopy.initial] &&
          <bdi className="sheet-encoding-example">{encodingCopy.examples[encodingCopy.initial]}</bdi>}
      </div>}
      <div className="sheet-field-row"><label className="field">{t('文件格式', 'Output format')}<select value={format} disabled={busy} onChange={(event) => changeSetting(setFormat, event.target.value)}>
        <option value="xlsx">Excel · XLSX</option><option value="csv">CSV</option><option value="tsv">TSV</option><option value="json">JSON</option><option value="jsonl">JSONL</option><option value="pdf">PDF</option>
      </select></label><label className="field">{t('范围', 'Export scope')}<select value={scope} disabled={busy} onChange={(event) => changeSetting(setScope, event.target.value)}>
        <option value="view">{t('当前视图', 'Current view')}</option><option value="sheet">{t('完整工作表', 'Entire sheet')}</option><option value="range">{t('指定单元格范围', 'Cell range')}</option>
      </select></label></div>
      {scope === 'range' && <label className="field">{t('范围地址', 'Range address')}
        <input ref={rangeField} dir="ltr" value={range} disabled={busy} onChange={(event) => changeSetting(setRange, event.target.value)} placeholder="A1:D20" /></label>}
      {(isJson || format === 'pdf') && <label className="check-label"><input type="checkbox" checked={header} disabled={busy} onChange={(event) => changeSetting(setHeader, event.target.checked)} />
        {isJson ? t('以第一行作为字段名', 'Use the first row as field names') : t('每页重复第一行表头', 'Repeat the first row as headers')}</label>}
      {delimitedValues && <label className="field">{t('单元格值', 'Cell values')}
        <select disabled={busy} value={displayValues ? 'display' : 'raw'} onChange={(event) => setDisplayValues(event.target.value === 'display')}>
          <option value="raw">{t('原始值', 'Raw values')}</option>
          <option value="display">{t('显示值', 'Displayed values')}</option>
        </select></label>}
      {format === 'pdf' && <><label className="field">{t('页面方向', 'Page orientation')}
        <select disabled={busy} value={orientation} onChange={(event) => setOrientation(event.target.value)}>
          <option value="auto">{t('自动', 'Auto')}</option><option value="portrait">{t('纵向', 'Portrait')}</option>
          <option value="landscape">{t('横向', 'Landscape')}</option>
        </select></label><p className="muted">{t('最多 {rows} 行、{columns} 列、{cells} 个单元格。宽表格会跨页排版。', 'Up to {rows} rows, {columns} columns, and {cells} cells. Wide tables continue on more pages.',
        { rows: formatNumber(worksheetPdfLimits.rows), columns: formatNumber(worksheetPdfLimits.columns), cells: formatNumber(worksheetPdfLimits.cells) })}</p></>}
      {canSuggestTypes && <label className="check-label"><input type="checkbox" checked={suggestTypes} disabled={busy}
        onChange={event => changeSetting(setSuggestTypes, event.target.checked)} />{t('建议数字和日期类型', 'Suggest number and date types')}</label>}
      {showColumnTypes && <ColumnTypePreview types={types} offset={typeOffset} setOffset={setTypeOffset} textColumns={textColumns}
        setTextColumns={setTextColumns} header={header} setHeader={setHeader} decimal={decimal} setDecimal={setDecimal}
        busy={busy} clearError={clearError} />}
      {showNumberOptions && <details className="table-export-clean">
        <summary>{t('将选定列转成数字', 'Convert selected columns to numbers')}</summary>
        <div className="sheet-field-row"><label className="field">{t('列', 'Columns')}
          <input value={numberSelection} placeholder="B, D" dir="ltr" aria-invalid={invalidColumns} disabled={busy}
            onChange={(event) => changeSetting(setNumberSelection, event.target.value)} /></label>
          <label className="field">{t('小数分隔符', 'Decimal separator')}<select value={decimal} dir="ltr" disabled={busy}
            onChange={(event) => changeSetting(setDecimal, event.target.value)}><option value=".">1.23</option><option value=",">1,23</option></select></label>
        </div>
        <label className="check-label"><input type="checkbox" checked={header} disabled={busy} onChange={(event) => setHeader(event.target.checked)} />
          {t('首行是表头', 'First row is a header')}</label>
        {preview.value?.length > 0 && <ul className="sheet-number-preview" aria-label={t('预览', 'Preview')}>
          {preview.value.map(({ address: cell, text, number }) => <li key={cell}><bdi dir="ltr">{cell}</bdi>{' · '}
            <bdi>{text}</bdi>{' → '}{number === null ? t('保留文字', 'Keep text') : <bdi dir="ltr">{number}</bdi>}</li>)}
        </ul>}
      </details>}
      <details className="table-export-clean"><summary>{t('清理导出数据', 'Clean exported data')}</summary>
        <label className="check-label"><input type="checkbox" checked={omitEmpty} disabled={busy} onChange={(event) => changeSetting(setOmitEmpty, event.target.checked)} />{t('去除空白行', 'Remove empty rows')}</label>
        <label className="check-label"><input type="checkbox" checked={distinct} disabled={busy} onChange={(event) => changeSetting(setDistinct, event.target.checked)} />{t('去除重复行', 'Remove duplicate rows')}</label>
      </details>
      {progress && <WorkbookWait progress={progress} />}
      {error && <div className="error-text" role="alert"><WorkbookFailure error={error} action="save" /></div>}
      <div className="dialog-actions"><Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
        {isJson && <Button ref={openTrigger} disabled={!valid || busy} onClick={openExport}>{openAsLines ? t('按 JSONL 打开', 'Open as JSONL') :
          t('在 FellowEra 中查看', 'Open in FellowEra')}</Button>}
        <Button disabled={!valid || busy} onClick={() => submit({ ...options, format: copyFormat, displayValues: true }, 'copy')}>
          {t('复制', 'Copy')} <bdi dir="ltr">({copyFormat.toUpperCase()})</bdi>
        </Button>
        <button type="submit" className="button primary" disabled={!canDownload}>{busy ? t('正在生成…', 'Preparing…') : t('下载导出文件', 'Download export')}</button></div>
    </WorksheetForm>
  </Dialog>;
}
