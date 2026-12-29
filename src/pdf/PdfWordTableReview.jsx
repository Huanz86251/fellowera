import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Crosshair, Plus, ScanSearch, Table2, Trash2 } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { TableColumnGuides, TableRegionFields, TableReviewGrid, TableScanCheck, TableSourcePreview } from './TableExtractView.jsx';
import { scanCoversArea } from './pdf-word-mixed.js';
import { addWordCellMerge, indexWordCellMerges, removeWordMergeRow, wordCellRangeFits } from './pdf-word-table-model.js';
import { appendTableRow, editTableCell, nextScanCell, scanCellsToCheck, tableCellBox, tableGrid, tableRegionLimit, tableReviewCellBox } from './table-grid.js';
import { extractPdfTables, suggestPdfTables, tablePagePreview } from './table-source.js';
import { usePdfCopyOperation } from './usePdfCopyOperation.js';
import { overlapArea } from './viewport.js';
import './table-extract.css';

const empty = [];
const suggestionsPerView = 6;

function readCellRange(text, grid, codec) {
  if (!text || !grid) return undefined;
  try {
    const range = codec.readRange(text);
    if (wordCellRangeFits(range, grid.cells.length, grid.columns.length + 1)) return range;
  } catch { /* Keep the selection editable while the user enters the second address. */ }
  return undefined;
}

function rangeBox(box, grid, { top, left, bottom, right }) {
  const first = tableCellBox(box, grid, top, left);
  const last = tableCellBox(box, grid, bottom, right);
  return { ...first, width: last.x + last.width - first.x, height: last.y + last.height - first.y };
}

function overlapsMerge({ top, left, bottom, right }, index) {
  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) if (index[row]?.[col]) return true;
  }
  return false;
}

function includesCell(range, row, col) {
  return range && row >= range.top && row <= range.bottom && col >= range.left && col <= range.right;
}

function reviewGrid(grid, area, mergeIndex, preview) {
  if (!mergeIndex.length && !preview) return grid;
  const cells = grid.cells.map((row, r) => row.map((cell, c) => {
    const merge = cell.crossing && (mergeIndex[r]?.[c] ?? (includesCell(preview, r, c) ? preview : undefined));
    if (!merge || !cell.sourceRuns?.length) return cell;
    const { x, width } = rangeBox(area, grid, merge);
    const crossing = cell.sourceRuns.some(({ run }) => {
      const slack = Math.max(2, run.width * .1);
      return run.x + slack < x || run.x + run.width - slack > x + width;
    });
    return crossing ? cell : { ...cell, crossing: false };
  }));
  return { ...grid, cells };
}

export function PdfWordTableReview({ reader, signal, page, scan, mixed, language, tables, reserved, detected = empty, codec, cancel, apply }) {
  const { t } = useLanguage();
  const [preview, setPreview] = useState(null);
  const [regions, setRegions] = useState(tables);
  const [active, setActive] = useState(tables[0]?.id);
  const [draft, setDraft] = useState(tables.length ? null : { box: null });
  const [cell, setCell] = useState(null);
  const [focusCell, setFocusCell] = useState(null);
  const [picking, setPicking] = useState(null);
  const [suggestions, setSuggestions] = useState(null);
  const [mergeOffset, setMergeOffset] = useState(0);
  const [reviewHeading, focusReview] = useFocusRequest();
  const [sourcePane, focusSource] = useFocusRequest();
  const [rangeInput, focusRange] = useFocusRequest();
  const [mergeButton, focusMergeButton] = useFocusRequest();
  const [suggestedApply, focusSuggestedApply] = useFocusRequest();
  const job = usePdfCopyOperation(signal);
  const [ocrLoad, setOcrLoad] = useState(null);
  const current = regions.find(({ id }) => id === active);
  const grid = current?.grid;
  const merges = current?.merges ?? empty;
  const mergeIndex = useMemo(() => indexWordCellMerges(merges), [merges]);
  const activeSuggestion = picking?.suggestion;
  const reviewedGrid = useMemo(() => reviewGrid(grid, current?.input.area, mergeIndex, activeSuggestion),
    [grid, current?.input.area, mergeIndex, activeSuggestion]);
  const uncertainCells = useMemo(() => current?.recognized ? scanCellsToCheck(grid) : empty, [current?.recognized, grid]);
  const rules = current?.input.rules;
  const mergeSuggestions = rules && !current.layoutEdited && grid.columns === rules.columns ?
    (rules.mergeSuggestions ?? empty).filter((option) => !current.separateMerges?.has(option) && !overlapsMerge(option, mergeIndex)) : empty;
  const suggestionOffset = Math.min(mergeOffset, Math.max(0, Math.floor((mergeSuggestions.length - 1) / suggestionsPerView) * suggestionsPerView));
  const activeMerge = cell ? mergeIndex[cell[0]]?.[cell[1]] : undefined;
  const activeValue = cell && grid?.cells[cell[0]]?.[cell[1]];
  const range = readCellRange(picking?.text, grid, codec);
  const invalidRange = Boolean(picking?.text.includes(':') && !range);
  const nextMerges = range && addWordCellMerge(merges, range, grid.cells.length, grid.columns.length + 1);
  const focusedRange = picking ? range : activeValue?.unread ? undefined : activeMerge;
  const activeCell = !draft && current ? focusedRange && !current.layoutEdited ? rangeBox(current.box, grid, focusedRange) :
    !picking && cell && tableReviewCellBox(current, ...cell) : undefined;
  const working = Boolean(job.busy);
  const changed = regions !== tables;
  const capacity = tableRegionLimit - regions.length;
  const scannedDraft = Boolean(draft?.box && mixed && scanCoversArea(draft.box, mixed.areas));
  const separate = ({ box }) => !regions.some((region) => overlapArea(box, region.box) > 0);
  const unreviewed = suggestions?.tables.filter(separate) ?? empty;
  const detectedAreas = detected.map((table, index) => ({ ...table, id: `detected-${index + 1}`, table: index + 1 })).filter(separate);
  const marks = [...regions.map(({ id, box }, index) => ({ id, box, table: index + 1 })),
    ...(!draft?.box ? unreviewed.map(({ id, box, table }) => ({ id, box, table, suggested: true })) : [])];

  useEffect(() => {
    const controller = new AbortController();
    const previewSignal = AbortSignal.any([signal, controller.signal]);
    tablePagePreview(reader, page, previewSignal).then((picture) => { if (!previewSignal.aborted) setPreview({ picture }); })
      .catch((issue) => { if (!previewSignal.aborted) setPreview({ error: issue.message }); });
    return () => controller.abort();
  }, [reader, signal, page]);

  function choose(id) {
    setActive(id);
    setCell(null);
    setFocusCell(null);
    setPicking(null);
    setMergeOffset(0);
    job.setError('');
  }

  function draw(box) {
    setDraft((value) => ({ ...value, box }));
    job.setError('');
  }

  function startDraw(region) {
    setDraft({ id: region?.id, box: region?.box ?? null, scanned: Boolean(region?.recognized) });
    setCell(null);
    setPicking(null);
    job.setError('');
    focusReview();
  }

  function readArea({ box, id, scanned = Boolean(scan) }) {
    if (!box) return;
    if (regions.some((region) => region.id !== id && overlapArea(region.box, box) > 0)) {
      job.setError(t('表格区域有重叠。请分别框选每张表。', 'The selections overlap. Draw a separate area for each table.'));
      return;
    }
    setOcrLoad(null);
    void job.run('read', async (jobSignal) => {
      const protectedScan = scanned && Boolean(mixed);
      if (protectedScan && !scanCoversArea(box, mixed.areas)) {
        throw new Error(t('请框选扫描图片内的表格。', 'Select a table inside its scanned picture.'));
      }
      const retained = scan ?? (protectedScan ? mixed.records.find(({ box: source, scan }) =>
        (scan?.words.length || scan?.unread.length) && scanCoversArea(box, [source]))?.scan : undefined);
      const { results } = await extractPdfTables({ reader, selected: [page], regionForPage: () => box,
        ocrMode: scanned ? retained ? 'auto' : 'always' : 'off', language, scanForPage: retained ? () => retained : undefined,
        protectSelectable: protectedScan,
        retainRuns: true, reviewMerges: true, signal: jobSignal,
        progress: state => { if (!jobSignal.aborted) setOcrLoad(state.ocrLoad); } });
      jobSignal.throwIfAborted();
      const found = results[0];
      if (!found?.grid?.cells.length || found.ignored) {
        throw new Error(found?.error || (scanned ? t('这处没有读到表格文字。请扩大选区或重试。', 'No table wording was recognized here. Enlarge the area or try again.') :
          t('请框住可选中文字的完整表格。', 'Draw around a complete table with selectable text.')));
      }
      const next = { ...found, id: id ?? crypto.randomUUID(), header: id ? current?.header ?? true : true };
      setRegions((previous) => id ? previous.map((item) => item.id === id ? next : item) : [...previous, next]);
      choose(next.id);
      setDraft(null);
      focusReview();
    });
  }

  function findAreas() {
    void job.run('find', async (jobSignal) => {
      const found = await suggestPdfTables(reader, page, reserved, jobSignal);
      jobSignal.throwIfAborted();
      setSuggestions(found);
      focusReview();
    });
  }

  function reviewSuggestions(selected) {
    const next = selected.map((item) => ({ ...item, id: crypto.randomUUID(), header: true,
      grid: tableGrid(item.input, item.grid.columns, { retainRuns: true }) }));
    setRegions((previous) => [...previous, ...next]);
    choose(next[0].id);
    setDraft(null);
    focusReview();
  }

  function update(change) {
    setRegions((previous) => previous.map((item) => item.id === active ? change(item) : item));
  }

  function editRows(change, structure = false, removedRow) {
    update((item) => ({ ...item, edited: true, layoutEdited: structure || item.layoutEdited,
      grid: { ...item.grid, cells: change(item.grid.cells) },
      ...(removedRow !== undefined && { merges: removeWordMergeRow(item.merges ?? empty, removedRow) }) }));
    if (structure) setCell(null);
  }

  function labelRange({ top, left, bottom, right }) {
    return `${codec.address(top, left)}:${codec.address(bottom, right)}`;
  }

  function pickCell(row, column) {
    const address = codec.address(row, column);
    setPicking(({ start }) => start ? { start: null, text: `${start}:${address}` } : { start: address, text: address });
  }

  function nextUncertainCell() {
    const next = nextScanCell(uncertainCells, cell && { row: cell[0], column: cell[1] });
    if (next) setFocusCell({ ...next });
  }

  function decideCell(text) {
    const [row, column] = cell;
    editRows((rows) => editTableCell(rows, row, column, text));
    setFocusCell({ row, column });
  }

  function closePicker() {
    setPicking(null);
    focusMergeButton();
  }

  function previewSuggestedMerge(suggestion) {
    setPicking({ start: null, text: labelRange(suggestion), suggestion });
    focusSuggestedApply();
  }

  function keepSeparate() {
    update((item) => ({ ...item, separateMerges: new Set([...(item.separateMerges ?? empty), activeSuggestion]) }));
    closePicker();
  }

  function applyMerge() {
    if (!nextMerges) return;
    update((item) => ({ ...item, edited: true, merges: nextMerges }));
    setCell([range.top, range.left]);
    closePicker();
  }

  function splitMerge() {
    update((item) => ({ ...item, edited: true, merges: merges.filter((merge) => merge !== activeMerge) }));
    focusMergeButton();
  }

  function changeGuides(columns) {
    try {
      const next = tableGrid(current.input, columns, { retainRuns: true });
      update((item) => ({ ...item, edited: false, layoutEdited: false, grid: next, merges: empty,
        guideRevision: (item.guideRevision ?? 0) + 1 }));
      setCell(null);
      setPicking(null);
      job.setError('');
    } catch (issue) { job.setError(issue.message); }
  }

  function removeArea() {
    const remaining = regions.filter(({ id }) => id !== active);
    setRegions(remaining);
    choose(remaining[0]?.id);
  }

  return <Dialog wide title={t('核对 Word 表格', 'Review Word tables')} dismiss={cancel}
    className="table-extract-dialog word-area-dialog">
    <div className={'table-extract-layout' + (draft ? '' : ' is-review')}>
      <section ref={sourcePane} tabIndex={-1} className="table-source-side" aria-label={t('PDF 原页', 'Source PDF page')}>
        <div className="table-source-bar"><strong>{t('原页 · 第 {page} 页', 'Original · Page {page}', { page })}</strong></div>
        <TableSourcePreview number={page} picture={preview?.picture} loading={!preview} previewError={preview?.error}
          box={draft ? draft.box : current?.box} areas={marks} activeArea={draft ? draft.id : active}
          grid={draft ? undefined : current?.layoutEdited ? { ...grid, rows: [] } : grid}
          activeCell={activeCell} activeInk={Boolean(!picking && activeValue?.unread)} onDraw={draft && !working ? draw : undefined} revealSelection={!draft}
          revealCell={activeSuggestion || current?.recognized ? activeCell : undefined} showGuides={!activeSuggestion} />
      </section>
      <section className="table-extract-panel table-extract-review" aria-label={t('本页表格', 'Tables on this page')}>
        <h3 ref={reviewHeading} tabIndex={-1}>{draft ? t('框选原页表格', 'Select a table on the original') : t('核对单元格', 'Review table cells')}</h3>
        {!draft?.box && detectedAreas.length > 0 && !picking && capacity > 0 && <section className="word-table-suggestions" aria-label={t('已识别的表格', 'Detected tables')}>
          <strong>{t('已识别的表格', 'Detected tables')}</strong>
          {detectedAreas.map(({ id, box, table, rows, columns, scanned }) => <Button key={id} icon={Table2} disabled={working}
            onClick={() => readArea({ box, scanned })}>{scanned ? t('核对扫描表格 {table}', 'Review scanned table {table}', { table }) :
              t('核对已识别表格 {table}', 'Review detected table {table}', { table })} · {rows} × {columns}</Button>)}
        </section>}
        {!scan && !draft?.box && capacity > 0 && !suggestions && <Button className="word-table-find" icon={ScanSearch} disabled={working} onClick={findAreas}>
          {t('查找本页表格', 'Find tables on this page')}</Button>}
        {!draft?.box && unreviewed.length > 0 && <section className="word-table-suggestions" aria-label={t('建议的表格', 'Suggested tables')}>
          <div className="word-table-suggestion-title"><strong>{t('建议的表格', 'Suggested tables')}</strong>
            {unreviewed.length > 1 && <Button disabled={working || unreviewed.length > capacity} onClick={() => reviewSuggestions(unreviewed)}>
              {t('核对全部建议', 'Review all suggestions')}</Button>}
          </div>
          <div className="word-table-suggestion-list">{unreviewed.map((item) => {
            const { table, grid } = item;
            const wording = grid.cells[0].filter(({ text }) => text).slice(0, 3).map(({ text }) => text).join(' · ')
              .replace(/\s+/gu, ' ').slice(0, 112);
            return <button key={item.id} type="button" className="button word-table-suggestion" disabled={working || !capacity}
              aria-label={t('核对建议表格 {table}', 'Review suggested table {table}', { table }) + ' · ' + wording}
              onClick={() => reviewSuggestions([item])}>
              <Table2 size={16} aria-hidden="true" /><span className="word-table-suggestion-number">{table}</span>
              <span className="word-table-suggestion-wording" title={wording}>{wording}</span>
              <span className="word-table-suggestion-size">{grid.cells.length} × {grid.columns.length + 1}</span>
            </button>;
          })}</div>
        </section>}
        {!draft?.box && suggestions?.limited && <p role="status" className="table-field-note muted">
          {t('查找达到本页上限。可手动框选其他表格。', 'The search reached its page limit. You can draw other table areas.')}</p>}
        {!draft?.box && suggestions && !suggestions.limited && !suggestions.tables.length && <p role="status" className="table-field-note muted">
          {t('本页没有可建议的表格。可手动框选。', 'No clear table areas found. You can draw an area.')}</p>}
        {draft ? <div className="table-region-card">
          <p>{t('框住表格的全部行列，留出表外的标题和正文。', 'Draw around the whole table and leave the surrounding heading and text outside.')}</p>
          <fieldset disabled={working}>
            <TableRegionFields area={draft.box} change={draw} />
            <div className="table-compact-actions">
              {(draft.id || regions.length > 0) && <Button onClick={() => { setDraft(null); job.setError(''); }}>{t('取消框选', 'Cancel selection')}</Button>}
              {!draft.scanned || scan ? <Button icon={ScanSearch} variant="primary" disabled={!draft.box} onClick={() => readArea({ ...draft, scanned: Boolean(scan) })}>
                {t('读取选区', 'Read selected area')}</Button> : null}
              {mixed && (scannedDraft || draft.scanned) && <Button icon={ScanSearch} variant={draft.scanned ? 'primary' : undefined} disabled={!scannedDraft}
                onClick={() => readArea({ ...draft, scanned: true })}>{t('识别选区中的扫描文字', 'Recognize table in selected scan')}</Button>}
            </div>
          </fieldset>
        </div> : <>
          <div className="table-review-choice">
            {regions.length > 1 && <label className="field">{t('核对的表格', 'Table to review')}
              <select value={active} disabled={working} onChange={(event) => choose(event.target.value)}>
                {regions.map(({ id, grid }, index) => <option value={id} key={id}>
                  {t('表格 {table}', 'Table {table}', { table: index + 1 })} · {grid.cells.length} × {grid.columns.length + 1}
                </option>)}
              </select>
            </label>}
            {current && <label className="table-check"><input type="checkbox" checked={current.header} disabled={working}
              onChange={(event) => { const header = event.target.checked; update((item) => ({ ...item, header })); }} />
              {t('首行是表头', 'First row is a header')}</label>}
          </div>
          {grid && <fieldset className="table-review-controls" disabled={working}>
            {picking ? <div className="word-cell-merge-panel">
              <label className="field">{t('要合并的单元格', 'Cell range to merge')}
                <input ref={rangeInput} value={picking.text} placeholder="A1:B2" spellCheck="false" autoComplete="off"
                  aria-invalid={invalidRange}
                  onChange={(event) => setPicking({ start: null, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (isCompositionKey(event)) return;
                    if (event.key === 'Enter' && nextMerges) { event.preventDefault(); applyMerge(); }
                  }} />
              </label>
              <p className="muted">{activeSuggestion ?
                t('核对原页高亮处，确认这些单元格属于同一格。', 'Check the highlighted original to confirm these cells belong together.') :
                t('点选两个对角单元格，或输入范围。', 'Pick two opposite corner cells or enter their range.')}</p>
              {invalidRange && <p role="status" className="table-warning">{t('请输入这张表内的有效范围。', 'Enter a valid range inside this table.')}</p>}
              {range && !nextMerges && !picking.start && <p role="status" className="table-warning">
                {t('请选择多个单元格，完整包含范围内已有的合并。', 'Select several cells and include the full area of any existing merge.')}</p>}
              <div className="table-compact-actions">
                <Button onClick={closePicker}>{t('取消合并选择', 'Cancel merge selection')}</Button>
                {activeSuggestion && <Button onClick={keepSeparate}>{t('保留独立单元格', 'Keep cells separate')}</Button>}
                <Button ref={suggestedApply} variant="primary" disabled={!nextMerges} onClick={applyMerge}>{t('合并所选单元格', 'Merge selected cells')}</Button>
              </div>
            </div> : <div className="table-compact-actions">
              <Button ref={mergeButton} disabled={grid.cells.length === 1 && !grid.columns.length}
                onClick={() => { setPicking({ start: null, text: '' }); focusRange(); }}>{t('合并单元格', 'Merge cells')}</Button>
              {merges.length > 0 && <Button disabled={!activeMerge} onClick={splitMerge}>
                {activeMerge ? t('拆分 {range}', 'Split {range}', { range: labelRange(activeMerge) }) : t('拆分单元格', 'Split cells')}</Button>}
            </div>}
            {!picking && mergeSuggestions.length > 0 && <section className="word-table-suggestions" aria-label={t('建议合并', 'Suggested merges')}>
              <strong>{t('建议合并', 'Suggested merges')}</strong>
              <div className="word-table-suggestion-list">{mergeSuggestions.slice(suggestionOffset, suggestionOffset + suggestionsPerView).map((option) => {
                const label = labelRange(option);
                const wording = grid.cells.slice(option.top, option.bottom + 1)
                  .map((row) => row.slice(option.left, option.right + 1).find((cell) => cell.text.trim())?.text)
                  .find(Boolean)?.replace(/\s+/gu, ' ').slice(0, 112);
                return <button key={label} type="button" className="button word-table-suggestion"
                  aria-label={t('核对建议合并 {label}', 'Review suggested merge {label}', { label })} onClick={() => previewSuggestedMerge(option)}>
                  <span className="word-table-suggestion-number">{label}</span>
                  {wording && <span className="word-table-suggestion-wording" title={wording}>{wording}</span>}
                </button>;
              })}</div>
              {mergeSuggestions.length > suggestionsPerView && <Pagination offset={suggestionOffset} total={mergeSuggestions.length}
                size={suggestionsPerView} onChange={setMergeOffset} countLabel={t('条建议', 'suggestions')} />}
            </section>}
            {!picking && <TableScanCheck count={uncertainCells.length} next={nextUncertainCell} cell={activeValue} decide={decideCell}
              showSource={activeCell && (activeValue?.unread || activeValue?.low) ? focusSource : undefined} />}
            <TableReviewGrid key={active} grid={reviewedGrid} header={current.header} codec={codec} focusCell={focusCell}
              onFocusCell={(row, col) => { setCell([row, col]); setFocusCell(null); }}
              picker={picking && { select: pickCell, revealRow: activeSuggestion?.top,
                contains: (row, col) => includesCell(range, row, col) }}
              mergedAt={(row, col) => {
                const merge = mergeIndex[row]?.[col];
                return merge && { label: labelRange(merge), anchor: merge.top === row && merge.left === col };
              }}
              update={(row, col, text) => editRows((rows) => editTableCell(rows, row, col, text))}
              remove={grid.cells.length > 1 ? (row) => editRows((rows) => rows.filter((_, r) => r !== row), true, row) : undefined}
              add={() => editRows((rows) => appendTableRow(rows, grid.columns.length + 1), true)} />
            <TableColumnGuides key={active + ':' + (current.guideRevision ?? 0)} edited={current.edited} columns={grid.columns} disabled={Boolean(picking)}
              columnName={codec.columnName} apply={changeGuides} restore={() => changeGuides()} reportError={job.setError} />
          </fieldset>}
          {!grid && <p className="muted">{t('应用后，本页将恢复原来的转换结果。', 'Applying will restore the original conversion for this page.')}</p>}
          <div className="table-compact-actions">
            <Button icon={Plus} disabled={working || regions.length >= tableRegionLimit} onClick={() => startDraw()}>
              {t('添加表格区域', 'Add table area')}</Button>
            {current && <>
              <Button icon={Crosshair} disabled={working} onClick={() => startDraw(current)}>{t('重画选区', 'Redraw area')}</Button>
              <Button icon={Trash2} disabled={working} onClick={removeArea}>{t('移除此选区', 'Remove this area')}</Button>
            </>}
          </div>
        </>}
        {reviewedGrid && !draft && reviewedGrid.cells.some((row) => row.some(({ crossing }) => crossing)) &&
          <p role="status" className="table-warning">{t('标出的文字跨过了列分隔线，请调整分隔线或修改相应单元格。',
            'Marked text crosses a column guide. Adjust the guides or correct those cells.')}</p>}
        {job.error && <p role="alert" className="error-text table-extract-error"><FailureMessage failure={job.error} /></p>}
      </section>
    </div>
    <div className="table-extract-footer">
      {working && <RecognitionLoader ocrLoad={job.busy === 'read' && ocrLoad}>{job.busy === 'find' ? t('正在查找本页表格…', 'Finding tables on this page…') :
        job.busy === 'read' ? t('正在读取表格…', 'Reading the table…') : t('正在更新 Word 预览…', 'Updating the Word preview…')}</RecognitionLoader>}
      <div className="table-extract-actions">
        {working ? <Button onClick={job.stop}>{t('停止', 'Stop')}</Button> :
          <Button icon={ArrowLeft} onClick={cancel}>{t('返回 Word 预览', 'Back to Word preview')}</Button>}
        <Button variant="primary" disabled={!changed || working || Boolean(draft || picking)}
          onClick={() => void job.run('apply', (jobSignal) => apply(regions, jobSignal))}>
          {t('应用到 Word', 'Apply to Word')}</Button>
      </div>
    </div>
  </Dialog>;
}
