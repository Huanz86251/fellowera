import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRight, FileSpreadsheet, Plus, ShieldCheck } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, WaitProgress, number, useFocusRequest } from '../shared/ui.jsx';
import { pageSelection, pastePageRange } from './delivery.js';
import { OcrLanguage } from './OcrLanguage.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { TableColumnGuides, TableRegionFields, TableReviewGrid, TableScanCheck, TableSourcePreview } from './TableExtractView.jsx';
import { appendTableRow, editTableCell, nextScanCell, scanCellsToCheck, tableGrid, tablePageLimit, tableRegionLimit, tableReviewCellBox } from './table-grid.js';
import { extractPdfTables, tablePagePreview } from './table-source.js';
import { suggestedTableNumbers, tableWorkbookPages, tableWorkbookSheets } from './table-workbook.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import './table-extract.css';

export function TableExtractDialog({ filename, page, pages, source, reader, loadFile, close, report, ocrLanguage, tableWorkbookCodec, tableWorkspace }) {
  const { t, language, locale } = useLanguage();
  const { opened, locked, sourceError, sourceProgress, lifetime } = usePdfExtractionSource({ source, reader, loadFile });
  const [range, setRange] = useState(String(page));
  const [preview, setPreview] = useState(page);
  const [shared, setShared] = useState([]);
  const [regions, setRegions] = useState(new Map());
  const [separate, setSeparate] = useState(false);
  const [areaIndex, setAreaIndex] = useState(0);
  const [addingArea, setAddingArea] = useState(false);
  const [suggestAligned, setSuggestAligned] = useState(true);
  const [ocrMode, setOcrMode] = useState('auto');
  const [recognitionLanguage, setRecognitionLanguage] = useState(() => ocrLanguage || defaultOcrLanguage(locale));
  const [picture, setPicture] = useState(null);
  const [error, setError] = useState('');
  const [outcomes, setOutcomes] = useState(null);
  const [adjustment, setAdjustment] = useState(null);
  const [reviewedTables, setReviewedTables] = useState(new Map());
  const [selectedCell, setSelectedCell] = useState(null);
  const [focusCell, setFocusCell] = useState(null);
  const [limitedPages, setLimitedPages] = useState([]);
  const [progress, setProgress] = useState(null);
  const [exporting, setExporting] = useState(null);
  const [layout, setLayout] = useState('combined');
  const [header, setHeader] = useState(true);
  const [omitHeaders, setOmitHeaders] = useState(true);
  const [numeric, setNumeric] = useState(new Map());
  const [decimal, setDecimal] = useState('.');
  const task = useRef(null);
  const exportJob = useRef(null);
  const [stepHeading, focusStep] = useFocusRequest();
  const [workbookButton, focusWorkbookButton] = useFocusRequest();
  const [sourcePane, focusSource] = useFocusRequest();
  const [addAreaButton, focusAddArea] = useFocusRequest();
  const pageLimit = Math.min(tablePageLimit, pages);
  const selected = pageSelection(range, pages, pageLimit);
  const pageNumber = selected?.includes(preview) ? preview : selected?.[0] ?? page;
  const pictureOnPage = picture?.number === pageNumber ? picture : null;
  const regionForPage = (number) => regions.get(number) ?? shared;
  const areas = regionForPage(pageNumber);
  const selectedArea = Math.min(areaIndex, Math.max(areas.length - 1, 0));
  const region = addingArea ? null : areas[selectedArea];
  const review = Boolean(outcomes && !adjustment);
  const pageTables = review ? outcomes.filter((result) => result.number === pageNumber) : [];
  const record = pageTables.find(({ id }) => id === reviewedTables.get(pageNumber)) ??
    pageTables.find((result) => result.grid?.cells.length) ?? pageTables[0];
  const grid = record?.grid;
  const tableIndex = outcomes?.indexOf(record) ?? -1;
  const pending = useMemo(() => (outcomes ?? []).flatMap(({ id, number, grid, recognized, included }, tableIndex) =>
    recognized && grid && included !== false ? scanCellsToCheck(grid).map((cell) => ({ ...cell, id, number, tableIndex })) : []), [outcomes]);
  const active = grid && selectedCell?.id === record.id ? selectedCell : null;
  const activeValue = active && grid.cells[active.row]?.[active.column];
  const activeCell = active && tableReviewCellBox(record, active.row, active.column);
  const numericKey = layout === 'table' ? record?.id : layout === 'page' ? pageNumber : 'combined';
  const tables = useMemo(() => tableWorkbookPages(outcomes ?? [], { layout, header, omitHeaders }), [outcomes, layout, header, omitHeaders]);
  const suggestedNumbers = useMemo(() => new Map(tables.map((table) =>
    [table.id ?? table.number ?? 'combined', suggestedTableNumbers(table, decimal)])), [tables, decimal]);
  const numbersFor = (key) => numeric.get(key) ?? suggestedNumbers.get(key);
  const numericColumns = numbersFor(numericKey) ?? new Set();
  const hasNumericColumns = tables.some(({ id, number }) => numbersFor(id ?? number ?? 'combined')?.size);
  const extracted = outcomes?.filter((result) => result.grid?.cells.length) ?? [];
  const canExcludeTable = extracted.length > 1 && Boolean(grid?.cells.length);
  const sourcePageCount = new Set(extracted.map(({ number }) => number)).size;
  const omitted = (selected?.length ?? 0) - sourcePageCount;
  const multipleOnPage = extracted.length > sourcePageCount || layout === 'table';
  const boxMarks = review ? pageTables : areas.map((box, id) => ({ box, id, table: id + 1 }));
  const saving = Boolean(exporting);
  const busy = Boolean(progress || exporting);
  const outputName = filename.replace(/\.pdf$/i, '') + '-tables.xlsx';

  const { visible: showingWorkbook, hasWorkbook } = tableWorkspace ?? {};
  useEffect(() => {
    if (hasWorkbook && !showingWorkbook) focusWorkbookButton();
  }, [hasWorkbook, showingWorkbook, focusWorkbookButton]);

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    tablePagePreview(opened, pageNumber, signal).then((blob) => {
      if (!signal.aborted) setPicture({ number: pageNumber, blob });
    }).catch((issue) => { if (!signal.aborted) setPicture({ number: pageNumber, error: issue.message }); });
    return () => controller.abort();
  }, [opened, pageNumber]);

  function setAreaSelection(next, pageOnly) {
    if (pageOnly) setRegions((current) => new Map(current).set(pageNumber, next));
    else {
      setShared(next);
      setRegions((current) => { const updated = new Map(current); updated.delete(pageNumber); return updated; });
    }
  }

  function draw(area) {
    setError('');
    if (addingArea) {
      if (areas.length >= tableRegionLimit) return;
      setAreaSelection([...areas, area], separate);
      setAreaIndex(areas.length);
      setAddingArea(false);
    } else {
      const next = [...areas];
      next[selectedArea] = area;
      setAreaSelection(next, separate);
    }
  }

  function removeArea() {
    const next = areas.filter((_, index) => index !== selectedArea);
    setAreaSelection(next, separate || regions.has(pageNumber));
    setAreaIndex(Math.min(selectedArea, Math.max(next.length - 1, 0)));
  }

  function useSharedAreas() {
    setRegions((current) => { const next = new Map(current); next.delete(pageNumber); return next; });
    setSeparate(false);
    setAreaIndex(0);
  }

  async function extract(event) {
    event.preventDefault();
    if (!opened || task.current) return;
    if (!selected) {
      setError(t('请填写有效页码，一次最多 {count} 页。', 'Enter valid pages, up to {count} at a time.', { count: pageLimit }));
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    task.current = controller;
    setError('');
    setProgress({ done: 0, total: selected.length });
    try {
      const { results, limited } = await extractPdfTables({ reader: opened, selected, regionForPage, ocrMode, language: recognitionLanguage, signal, suggestAligned, trimBlankTail: true,
        progress: (value) => { if (!signal.aborted) setProgress(value); } });
      signal.throwIfAborted();
      const populated = results.filter(({ grid }) => grid?.cells.length);
      if (adjustment && !populated.length) {
        setError(results.find(({ error }) => error)?.error || t('没有匹配内容', 'No matches'));
        return;
      }
      const samePage = new Set(populated.map(({ number }) => number)).size < populated.length;
      setLayout(samePage ? 'table' : new Set(populated.map(({ grid }) => grid.columns.length)).size > 1 ? 'page' : 'combined');
      setNumeric(new Map());
      setReviewedTables(new Map());
      setLimitedPages(limited);
      setOutcomes(results);
      setAdjustment(null);
      focusStep();
    } catch (issue) {
      if (!signal.aborted) setError(issue.message);
    } finally {
      task.current = null;
      if (!lifetime.current.aborted) setProgress(null);
    }
  }

  function changeGrid(update) {
    setOutcomes((current) => current.map((item) => item.id === record.id ? update(item) : item));
  }

  function changeRows(update, structure = false) {
    changeGrid((item) => ({ ...item, edited: true, layoutEdited: structure || item.layoutEdited,
      grid: { ...item.grid, cells: update(item.grid.cells) } }));
    if (structure) setSelectedCell(null);
  }

  function switchTable(number, id) {
    setPreview(number);
    setReviewedTables((current) => new Map(current).set(number, id));
    setSelectedCell(null);
  }

  function nextCellToCheck() {
    const next = nextScanCell(pending, { tableIndex, row: active?.row ?? -1, column: active?.column ?? -1 });
    if (!next) return;
    switchTable(next.number, next.id);
    setFocusCell(next);
  }

  function decideCell(text) {
    const { row, column } = active;
    changeRows((cells) => editTableCell(cells, row, column, text));
    setFocusCell({ ...active });
  }

  function guideColumns(columns) {
    try {
      const updated = tableGrid(record.input, columns);
      changeGrid((item) => ({ ...item, edited: false, layoutEdited: false, grid: updated, guideRevision: (item.guideRevision ?? 0) + 1 }));
      setSelectedCell(null);
      setNumeric((current) => {
        const next = new Map(current);
        next.delete(pageNumber);
        next.delete(record.id);
        next.delete('combined');
        return next;
      });
      setError('');
    } catch (issue) { setError(issue.message); }
  }

  async function exportTable(destination) {
    if (busy || exportJob.current || !tables.length) return;
    const controller = new AbortController();
    const sessionSignal = lifetime.current;
    const signal = AbortSignal.any([sessionSignal, controller.signal]);
    exportJob.current = controller;
    setExporting(destination);
    setError('');
    try {
      const build = async () => {
        const sheets = tableWorkbookSheets(tables, { header, decimal, signal, numericColumns: (key) => numbersFor(key ?? 'combined'),
          stringCell: tableWorkbookCodec.stringCell,
          combinedName: t('提取的表格', 'Extracted table'),
          pageName: (page) => t('第 {page} 页', 'Page {page}', { page }),
          tableName: (page, table) => t('第 {page} 页 · 表 {table}', 'Page {page} · Table {table}', { page, table }) });
        return (await tableWorkbookCodec.write({ name: outputName, sheets })).blob;
      };
      if (destination === 'workbook') {
        const blob = await build();
        signal.throwIfAborted();
        await tableWorkspace.open(blob, outputName, signal);
      } else {
        await saveCopy(outputName, 0, build, signal);
        if (!signal.aborted) report(t('已下载 Excel 工作簿。', 'Downloaded the Excel workbook.'));
      }
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(destination === 'workbook' ?
        t('工作簿打不开。可以重试，也可以下载 Excel。', 'Could not open the workbook. Try again or download Excel.') : issue.message);
    } finally {
      if (exportJob.current === controller) {
        exportJob.current = null;
        if (!sessionSignal.aborted) setExporting(null);
      }
    }
  }

  function cancelOpening() {
    exportJob.current?.abort();
    exportJob.current = null;
    setExporting(null);
    focusWorkbookButton();
  }

  function startAgain() {
    if (extracted.length) {
      setAdjustment({ range, preview, shared, regions, separate, areaIndex, suggestAligned, ocrMode, recognitionLanguage, selectedCell });
    } else setOutcomes(null);
    setSelectedCell(null);
    setFocusCell(null);
    setAddingArea(false);
    setError('');
    focusStep();
  }

  function endAdjustment() {
    setRange(adjustment.range);
    setPreview(adjustment.preview);
    setShared(adjustment.shared);
    setRegions(adjustment.regions);
    setSeparate(adjustment.separate);
    setAreaIndex(adjustment.areaIndex);
    setSuggestAligned(adjustment.suggestAligned);
    setOcrMode(adjustment.ocrMode);
    setRecognitionLanguage(adjustment.recognitionLanguage);
    setSelectedCell(adjustment.selectedCell);
    setAddingArea(false);
    setError('');
    setAdjustment(null);
    focusStep();
  }

  const title = t('PDF 转 Excel', 'PDF to Excel');
  const previewLabel = t('预览页', 'Preview page');
  const heading = review ? t('核对要导出的数据', 'Review the extracted cells') : t('选择页码和表格区域', 'Choose pages and table area');
  const checkedRows = tables.reduce((sum, table) => sum + table.cells.length, 0);
  const rowTotal = { count: number(checkedRows) };
  const sheetTotal = { count: tables.length };
  const rowLabel = checkedRows === 1 ? t('{count} 行', '{count} row', rowTotal) : t('{count} 行', '{count} rows', rowTotal);
  const sheetLabel = tables.length === 1 ? t('{count} 张工作表', '{count} sheet', sheetTotal) :
    t('{count} 张工作表', '{count} sheets', sheetTotal);
  const sourceType = grid && (grid.kind === 'ruled' ? t('按表格线分格', 'Grid lines detected') : record.suggested ?
    t('根据文字对齐建议的范围', 'Area suggested from text alignment') : t('按文字位置分格', 'Aligned by text position'));
  return <Dialog wide active={!showingWorkbook} className="table-extract-dialog" title={title} dismiss={close}>
    <div className="table-extract-document"><FileSpreadsheet size={17} aria-hidden="true" /><span>{filename}</span>
      <span className="table-local"><ShieldCheck size={14} aria-hidden="true" />{t('本机处理', 'On this device')}</span>
    </div>
    {locked && <p role="status" className="muted">{t('这个 PDF 禁止复制内容，无法提取表格。', 'This PDF restricts copying its contents, including table extraction.')}</p>}
    {!opened && !locked && !sourceError && <Loader {...sourceProgress}>{t('正在准备 PDF…', 'Preparing the PDF…')}</Loader>}
    {opened && <div className={'table-extract-layout' + (review ? ' is-review' : '')}>
      <section ref={sourcePane} tabIndex={-1} className="table-source-side" aria-label={t('PDF 原页', 'Source PDF page')}>
        <div className="table-source-bar"><strong>{t('PDF 原页', 'Source PDF')}</strong>
          <label><span>{previewLabel}</span><select aria-label={previewLabel} disabled={busy} value={pageNumber} onChange={(event) => {
            setPreview(Number(event.target.value));
            setSelectedCell(null);
            setAreaIndex(0);
            setAddingArea(false);
          }}>
            {(selected ?? [page]).map((item) => <option key={item} value={item}>{number(item)}</option>)}
          </select></label></div>
        <TableSourcePreview key={pageNumber} number={pageNumber} picture={pictureOnPage?.blob} loading={!pictureOnPage} previewError={pictureOnPage?.error}
          box={review ? record?.box : region} grid={review ? grid : null} areas={boxMarks}
          activeCell={activeCell} activeInk={Boolean(activeValue?.unread)} revealCell={activeCell}
          activeArea={review ? record?.id : addingArea ? undefined : selectedArea} onDraw={!review && !busy ? draw : undefined} revealSelection={review} />
      </section>
      <section className="table-extract-panel" aria-label={heading}>
        <h3 ref={stepHeading} tabIndex={-1}>{heading}</h3>
        {!review ? <form className="table-extract-setup" onSubmit={extract}>
          <label className="field">{t('提取页码', 'Pages to extract')}
            <input aria-label={t('提取页码', 'Pages to extract')} value={range}
              onPaste={pastePageRange} disabled={busy} placeholder="1–3, 6" spellCheck={false}
              onChange={(event) => { setRange(event.target.value); setAreaIndex(0); setAddingArea(false); setError(''); }} />
          </label>
          <p className="muted table-field-note">{t('可输入 1–3, 6 等范围，一次最多 {count} 页。',
            'Use ranges such as 1–3, 6. Select up to {count} pages at a time.', { count: pageLimit })}</p>
          <div className="table-region-card">
            <p>{addingArea ? t('拖动框选另一张表，或在下方填写新区域的位置。', 'Draw around another table, or enter the new area’s coordinates below.') :
              region ? t('已框选区域。可以拖动重画。', 'Area selected. Drag to redraw it.') :
                t('在原页拖动框选。也可以让 FellowEra 从整页检测表格。', 'Drag over a table, or let FellowEra detect tables on the full page.')}</p>
            {!areas.length && ocrMode !== 'always' && <label className="table-check"><input type="checkbox" checked={suggestAligned} disabled={busy}
              onChange={(event) => setSuggestAligned(event.target.checked)} />
              {t('从无框线页面建议独立表格', 'Suggest separate borderless tables')}</label>}
            {selected?.length > 1 && <label className="table-check"><input type="checkbox" checked={separate} disabled={busy}
              onChange={(event) => setSeparate(event.target.checked)} />{t('下次框选仅应用于当前预览页', 'Apply the next selection to this page only')}</label>}
            {selected?.length > 1 && <p className="muted table-field-note">{regions.has(pageNumber) ?
              t('当前页有单独的选区设置。', 'This page uses its own area settings.') :
              t('共同区域应用于未单独框选的页面。', 'Shared areas apply to pages without separate selections.')}</p>}
            <fieldset disabled={busy}>
              {areas.length > 1 && !addingArea && <label className="field">{t('当前框选区域', 'Selected area')}
                <select value={selectedArea} onChange={(event) => setAreaIndex(Number(event.target.value))}>
                  {areas.map((_, index) => <option value={index} key={index}>{t('区域 {area}', 'Area {area}', { area: index + 1 })}</option>)}
                </select>
              </label>}
              <TableRegionFields area={region} change={draw} />
              <div className="table-compact-actions">
                {addingArea ? <Button onClick={() => { setAddingArea(false); focusAddArea(); }}>{t('取消添加区域', 'Cancel adding area')}</Button> : <>
                  {region && <Button ref={addAreaButton} icon={Plus} disabled={areas.length >= tableRegionLimit}
                    onClick={() => { setAddingArea(true); focusSource(); }}>
                    {t('添加表格区域', 'Add table area')}</Button>}
                  {region && <Button onClick={removeArea}>{areas.length > 1 ?
                    t('移除当前区域', 'Remove selected area') : t('清除框选', 'Clear selection')}</Button>}
                  {regions.has(pageNumber) && <Button onClick={useSharedAreas}>{t('使用共同区域', 'Use shared areas')}</Button>}
                </>}
              </div>
            </fieldset>
          </div>
          <div className="table-recognition-settings">
            <label className="field">{t('扫描文字识别', 'Scan recognition')}<select aria-label={t('扫描文字识别', 'Scan recognition')} disabled={busy}
              value={ocrMode} onChange={(event) => setOcrMode(event.target.value)}>
              <option value="auto">{t('无可选文字时识别', 'When selectable text is missing')}</option>
              <option value="always">{t('识别所选区域的画面', 'Recognize the selected image')}</option>
              <option value="off">{t('仅使用可选文字', 'Selectable text only')}</option>
            </select></label>
            {ocrMode !== 'off' && <OcrLanguage value={recognitionLanguage} change={setRecognitionLanguage} disabled={busy} />}
          </div>
          {progress ? <div className="table-progress"><RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.done} max={progress.total}>{progress.recognizing ? progress.table ?
            t('正在识别第 {page} 页的表 {table}…', 'Recognizing page {page}, table {table}…', { page: progress.page, table: progress.table }) :
            t('正在识别第 {page} 页…', 'Recognizing page {page}…', { page: progress.page }) :
            t('已处理 {done} / {total} 页', '{done} of {total} pages processed', { done: progress.done, total: progress.total })}</RecognitionLoader>
            <Button onClick={() => task.current?.abort()}>{t('取消提取', 'Cancel extraction')}</Button></div> : <>
            {adjustment && <Button icon={ArrowLeft} onClick={endAdjustment}>{t('返回', 'Back')}</Button>}
            <button type="submit" disabled={addingArea} className="button primary table-extract-run">{t('提取并核对', 'Extract and review')}<ArrowRight size={16} aria-hidden="true" /></button>
          </>}
        </form> : <div className="table-extract-review">
          {(pageTables.length > 1 || canExcludeTable) && <div className="table-review-choice">
            {pageTables.length > 1 && <label className="field">{t('核对的表格', 'Table to review')}
              <select value={record?.id ?? ''} disabled={saving}
                onChange={(event) => switchTable(pageNumber, event.target.value)}>
                {pageTables.map(({ id, table, included, grid }) => <option value={id} key={id}>
                  {grid?.cells.length ? t('表格 {table}', 'Table {table}', { table }) : t('区域 {area} · 无数据', 'Area {area} · no data', { area: table })}
                  {included === false ? t(' · 已排除', ' · excluded') : ''}
                </option>)}
              </select>
            </label>}
            {canExcludeTable && <label className="table-check"><input type="checkbox"
              checked={record.included !== false} disabled={saving}
              onChange={(event) => { const included = event.target.checked; changeGrid((item) => ({ ...item, included })); }} />
              {t('导出此表', 'Include this table')}</label>}
          </div>}
          <TableScanCheck count={pending.length} next={nextCellToCheck} disabled={saving} cell={activeValue} decide={decideCell}
            showSource={activeCell && (activeValue?.unread || activeValue?.low) ? focusSource : undefined} />
          {grid ? <>
            <div className="table-result-info"><strong>{t('{rows} 行 · {columns} 列', '{rows} rows · {columns} columns', {
              rows: number(grid.cells.length), columns: grid.columns.length + 1,
            })}</strong>
              <span>{sourceType} · {record.recognized ? t('扫描识别', 'Scanned text') : t('PDF 文字', 'PDF text')}</span></div>
            {record.suggested && <p className="muted table-field-note">
              {t('核对标出的范围。需要其他文字时，可以调整选区或关闭表格建议。',
                'Check the marked area. Adjust selection or turn off suggestions to include other text.')}</p>}
            {record.ignored > 0 && <p role="status" className="table-warning">{t('有竖排或旋转的文字。可返回选择扫描识别。',
              'Some text is vertical or rotated. Go back to recognize the selected image.')}</p>}
            {grid.cells.some((row) => row.some((cell) => cell.crossing)) && <p className="table-warning" role="status">
              {t('请对照原页核对标出的单元格。', 'Check the marked cells against the source page.')}</p>}
            <fieldset className="table-review-controls" disabled={saving}>
              <TableReviewGrid key={record.id} grid={grid} header={header} numeric={numericColumns} codec={tableWorkbookCodec}
                focusCell={focusCell?.id === record.id ? focusCell : null}
                onFocusCell={(row, column) => { setSelectedCell({ id: record.id, row, column }); setFocusCell(null); }}
                toggleNumber={(col) => setNumeric((current) => {
                  const next = new Set(current.get(numericKey) ?? suggestedNumbers.get(numericKey));
                  if (next.has(col)) next.delete(col);
                  else next.add(col);
                  return new Map(current).set(numericKey, next);
                })}
                update={(row, col, text) => changeRows((cells) => editTableCell(cells, row, col, text))}
                remove={(remove) => changeRows((cells) => cells.filter((_, index) => index !== remove), true)}
                add={() => changeRows((cells) => appendTableRow(cells, grid.columns.length + 1), true)} />
              <TableColumnGuides key={record.id + ':' + (record.guideRevision ?? 0)} columns={grid.columns} edited={record.edited} columnName={tableWorkbookCodec.columnName}
                apply={guideColumns} restore={() => guideColumns(undefined)} reportError={setError} />
            </fieldset>
          </> : <p className="table-warning" role="status">{record?.error || t('这一页选区没有文字。可调整范围或扫描识别后重试。',
            'No text was found in this area. Adjust the selection or recognize the image and try again.')}</p>}
          <div className="table-export-settings">
            <div className="table-export-options">
              {extracted.length > 1 && <label className="field">{t('工作表布局', 'Worksheet layout')}
                <select aria-label={t('工作表布局', 'Worksheet layout')} value={layout} disabled={saving}
                  onChange={(event) => setLayout(event.target.value)}>
                  <option value="combined">{t('合并到一个工作表', 'Combine into one worksheet')}</option>
                  {(sourcePageCount > 1 || layout === 'page') && <option value="page">{t('每页一个工作表', 'One worksheet per page')}</option>}
                  {multipleOnPage && <option value="table">{t('每张表一个工作表', 'One worksheet per table')}</option>}
                </select></label>}
              {hasNumericColumns && <label className="field">{t('小数分隔符', 'Decimal separator')}<select aria-label={t('小数分隔符', 'Decimal separator')}
                disabled={saving} value={decimal} onChange={(event) => setDecimal(event.target.value)}>
                <option value=".">1,234.56</option><option value=",">1.234,56</option></select></label>}
            </div>
            <div className="table-export-checks">
              <label className="table-check"><input type="checkbox" checked={header} disabled={saving} onChange={(event) => setHeader(event.target.checked)} />
                {t('首行是表头', 'First row is a header')}</label>
              {layout !== 'table' && extracted.length > (layout === 'page' ? sourcePageCount : 1) && <label className="table-check">
                <input type="checkbox" checked={omitHeaders} disabled={!header || saving}
                onChange={(event) => setOmitHeaders(event.target.checked)} />{t('跳过后续页重复的表头', 'Skip repeated headers')}</label>}
            </div>
            {tables.some(({ mixedColumns }) => mixedColumns) && <p className="table-warning">{t('合并的表格列数或表头不同，数据会按列位置对齐。',
              'The combined tables have different columns or headers. Cells align by column position.')}</p>}
            {limitedPages.length > 0 && <p className="table-warning" role="status">
              {t('第 {pages} 页达到提取上限。可缩小页码范围或手动框选要保留的区域。',
                'Extraction reached its limit on pages {pages}. Try fewer pages or draw the areas you need.',
                { pages: limitedPages.join(language === 'zh' ? '、' : ', ') })}</p>}
            {omitted > 0 && <p className="table-warning" role="status">{omitted === 1 ?
              t('1 页未提取到数据，导出将跳过。', 'One page has no extracted data and will be skipped.') :
              t('{count} 页未提取到数据，导出将跳过。', '{count} pages have no extracted data and will be skipped.', { count: omitted })}</p>}
            {pending.length > 0 && <p className="table-warning">{pending.length === 1 ?
              t('有 {count} 格需对照原图', '{count} cell to check against the scan', { count: pending.length }) :
              t('有 {count} 格需对照原图', '{count} cells to check against the scan', { count: pending.length })}</p>}
          </div>
          <div className="table-extract-footer">
            <Button icon={ArrowLeft} onClick={startAgain} disabled={saving}>{t('调整选区', 'Adjust selection')}</Button>
            <span aria-live="polite">{rowLabel} · {sheetLabel}</span>
            <div className="table-extract-actions">
              {exporting && <WaitProgress inline label={exporting === 'workbook' ?
                t('正在打开工作簿…', 'Opening workbook…') : t('正在生成…', 'Creating…')} />}
              {exporting === 'workbook' && <Button onClick={cancelOpening}>
                {t('取消打开工作簿', 'Cancel opening workbook')}</Button>}
              <Button icon={ArrowDownToLine} variant={tableWorkspace ? '' : 'primary'} disabled={!tables.length || saving} onClick={() => exportTable('download')}>
                {exporting === 'download' ? t('正在生成…', 'Creating…') : t('下载 Excel', 'Download Excel')}</Button>
              {tableWorkspace && <Button ref={workbookButton} icon={FileSpreadsheet} variant="primary"
                disabled={saving || !hasWorkbook && !tables.length} onClick={hasWorkbook ? tableWorkspace.resume : () => exportTable('workbook')}>
                {hasWorkbook ? t('返回工作簿', 'Return to workbook') : exporting === 'workbook' ?
                  t('正在打开工作簿…', 'Opening workbook…') : t('打开表格工作区', 'Open in spreadsheet')}</Button>}
            </div>
          </div>
        </div>}
      </section>
    </div>}
    {(error || sourceError) && <p role="alert" className="error-text table-extract-error">{error || sourceError}</p>}
  </Dialog>;
}
