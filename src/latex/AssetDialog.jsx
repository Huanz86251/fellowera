import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useMemo, useRef, useState } from 'react';
import { Table2, Upload } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { assetInsertion, assetName, longtableRowLimit, tableRowLimit, tableSource } from './authoring.js';
import { clipboardTable, clipboardTableText, tableClipboard } from './clipboardTable.js';
import { sameTypesetting } from './project.js';
import { PreparedTrialDialog } from './ReferenceFormatReview.jsx';
import { pdfLineRegions } from './synctex.js';
import { TableGrid } from './TableGrid.jsx';
import { documentLoadsBooktabs, longtableColumnError, longtableInsertion, repeatableTableRows } from './tableInsertion.js';
import { usePreparedTrial } from './usePreparedTrial.js';
import { createWorksheetLink, newWorksheetBinding, worksheetBindingMarker } from './worksheetTable.js';
import { worksheetDecimalLimit, worksheetDraftCell, worksheetDraftRows } from './worksheetDisplay.js';
import { useWorksheetRange, WorksheetRangeFields, worksheetFileTypes } from './WorksheetRangeFields.jsx';

const precisionChoices = Array.from({ length: worksheetDecimalLimit + 1 }, (_, places) => places);
const sameGrid = (left, right) => left.length === right?.length && left.every((row, index) => row.length === right[index].length);

function longtableTrialResult(plan, trial) {
  const problem = trial?.issues.find((issue) => issue.severity === 'error');
  if (problem || !trial?.result) {
    const columnRecovery = !plan.fullWidth && longtableColumnError(problem, plan.path, plan.line, plan.last);
    return { problem: { ...problem, columnRecovery } };
  }
  const pages = pdfLineRegions(trial.result.map, plan.path, plan.printedLines).map(({ page, marks }) => ({ page, marks: marks.slice(0, 1) }));
  return pages.length ? { verified: trial, previewTarget: { pages, revealLeadingWord: true } } : {
    problem: { unprinted: true, path: plan.path, line: plan.line },
  };
}

export function AssetDialog({ file: initialFile, clipboard, grid, existing, location, project, opened, dismiss, submit, amend, review, report, compile, busy }) {
  const { t } = useLanguage();
  const [chosenFile, setChosenFile] = useState(null);
  const file = initialFile ?? chosenFile;
  const canChooseFile = !initialFile && !grid && !existing;
  const pasted = canChooseFile && !file;
  const filePicker = useRef(null);
  const [pasteField, focusPaste] = useFocusRequest();
  const firstCell = useRef(null);
  const [action, focusAction] = useFocusRequest();
  const [rangeField, focusRange] = useFocusRequest();
  const [original] = useState(opened ?? project);
  const [pasteText, setPasteText] = useState(() => clipboardTableText(clipboard ?? []));
  const [fit, setFit] = useState(existing?.fit ?? null);
  const [gridLines, setGridLines] = useState(existing?.border ?? Boolean(grid));
  const worksheet = useWorksheetRange(file, longtableRowLimit, undefined, undefined, true);
  const [precision, setPrecision] = useState(null);
  const decimalPlaces = precision?.file === file ? precision?.places : undefined;
  const worksheetRows = useMemo(() => worksheetDraftRows(worksheet.rows, worksheet.decimalCells), [worksheet.rows, worksheet.decimalCells]);
  const booktabs = useMemo(() => existing?.booktabs || Boolean(file && documentLoadsBooktabs(original)), [existing, file, original]);
  const [sheetEdits, setSheetEdits] = useState(null);
  const [tableRows, setRows] = useState(clipboard ?? grid ?? existing?.rows ?? null);
  const [currentCell, setCurrentCell] = useState([0, 0]);
  const importedRows = sheetEdits && sheetEdits.source === worksheet.rows ? sheetEdits.rows : worksheetRows;
  const draftRows = file ? importedRows : tableRows;
  const rows = useMemo(() => file ? draftRows?.map(row => row.map(cell => worksheetDraftCell(cell, decimalPlaces))) : draftRows,
    [draftRows, file, decimalPlaces]);
  const [caption, setCaption] = useState(existing?.caption ?? '');
  const [label, setLabel] = useState(existing?.label ?? '');
  const [header, setHeader] = useState(existing?.header ?? true);
  const [layout, setLayout] = useState('');
  const [headerRows, setHeaderRows] = useState(null);
  const [continued, setContinued] = useState('');
  const [zoomLevel, setZoomLevel] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const paginated = !existing && (layout === 'longtable' || !layout && rows?.length > tableRowLimit);
  const oversized = !paginated && rows?.length > tableRowLimit;
  const wrap = fit ?? Boolean(!file || paginated);
  const repeatLimit = repeatableTableRows(rows?.length ?? 0, continued);
  const repeat = headerRows ?? Math.min(1, repeatLimit);
  const stale = !sameTypesetting(original, project);
  const staleNotice = t('项目已变化。请重新打开插入工具，确认当前插入位置。', 'The project changed. Reopen the insertion tool to confirm its location.');
  const { attempt, begin, clear } = usePreparedTrial(async (plan, signal) => longtableTrialResult(plan, await compile(plan.draft, signal)));
  const destination = location?.path || project.main;

  function fillPaste(data) {
    setPasteText(data.text);
    setError('');
    try {
      const parsed = clipboardTable(data, true, { rowLimit: longtableRowLimit, breakText: '\n' });
      if (!data.text && parsed) setPasteText(clipboardTableText(parsed));
      setRows(parsed);
    }
    catch (failure) { setRows(null); setError(failure.message); }
  }

  function editRows(next) {
    if (file) setSheetEdits({ source: worksheet.rows, rows: next });
    else setRows(next);
    if (pasted) setPasteText(clipboardTableText(next));
  }

  function prepareLongtable(additions, fullWidth = false, worksheetBinding) {
    const sourceNote = worksheetBinding ? worksheetBindingMarker(worksheetBinding.id) : '';
    const plan = longtableInsertion(original, location, rows, {
      caption, label: label.trim(), repeat, continued, fit: wrap, grid: gridLines, booktabs,
    }, additions, fullWidth, sourceNote);
    void begin(worksheetBinding ? { ...plan, worksheetBinding } : plan);
  }

  function showError(failure) {
    if (failure.code === 'table-key') {
      const { path, line } = failure.location;
      setError(t('这个引用标签已使用。', 'This reference key already exists.') + ' ' + path + ':' + line);
    } else setError(failure.message);
  }

  async function insert(event) {
    event.preventDefault();
    const key = label.trim();
    if (key && !/^[\w:.-]+$/.test(key)) { setError(t('引用标签可用字母、数字、冒号、点和连字符。', 'Use letters, digits, colon, dots or hyphens in the reference key.')); return; }
    if (paginated && key && !caption.trim()) { setError(t('请输入题注，再给表格添加引用标签。', 'Add a caption before assigning a table reference key.')); return; }
    if (paginated && (stale || busy)) return;
    setSaving(true);
    setError('');
    try {
      const asset = file ? assetName(file.name, project, 'data') : null;
      const additions = asset ? { [asset.path]: new Uint8Array(await file.arrayBuffer()) } : {};
      const canLink = asset && !existing && sameGrid(rows, worksheet.rows);
      const worksheetBinding = canLink ? newWorksheetBinding(await createWorksheetLink(asset.path, worksheet,
        paginated ? repeat : 0, paginated ? repeat : Number(header || gridLines), { decimalPlaces })) : null;
      if (paginated) { prepareLongtable(additions, false, worksheetBinding); return; }
      const sourceNote = worksheetBinding ? worksheetBindingMarker(worksheetBinding.id) : '';
      const snippet = tableSource(rows, caption, key, header, wrap, gridLines, sourceNote, booktabs);
      if (review) { await review(snippet); return; }
      if (existing) amend(snippet);
      else {
        const change = assetInsertion(project, location, snippet);
        submit({ ...change, additions, project, ...(worksheetBinding && { undoPath: change.path, worksheetBinding }) });
      }
      dismiss();
    } catch (failure) {
      showError(failure);
      if (!paginated) report(<FailureMessage failure={failure} />, true);
    } finally { setSaving(false); }
  }

  if (attempt) {
    const { plan, problem, previewTarget } = attempt;
    const tablePages = previewTarget?.pages.map(({ page }) => page);
    const first = tablePages?.[0], last = tablePages?.at(-1);
    const pageList = tablePages?.length > 1 && last - first + 1 === tablePages.length
      ? first + '–' + last : tablePages?.join(', ');
    function recoverColumns() {
      try { prepareLongtable(plan.additions, true, plan.worksheetBinding); }
      catch (failure) { clear(); showError(failure); focusAction(); }
    }
    return <PreparedTrialDialog attempt={attempt} stale={stale} busy={busy} zoomLevel={zoomLevel} onZoomChange={setZoomLevel}
      title={t('跨页表格预览', 'Multipage table preview')} backLabel={t('返回表格', 'Back to table')}
      applyLabel={t('插入已核对的表格', 'Insert reviewed table')} staleNotice={staleNotice}
      failureMessage={problem?.unprinted
        ? t('试编译没有排版这张表。请选择本次编译包含的正文位置。', 'The trial did not typeset this table. Choose a location included in the manuscript.')
        : t('表格试编译未完成。可以重试或返回调整。', 'The table preview did not compile. Retry or adjust the table.')}
      back={() => { clear(); focusAction(); }} retry={() => begin(plan)}
      recovery={problem?.columnRecovery && <Button variant="primary" onClick={recoverColumns} disabled={stale || busy}>
        {t('预览全宽表格页', 'Preview full-width table pages')}
      </Button>}
      apply={(change, verified) => { submit({ ...change, project: change.current, verified }); dismiss(); }}>
      <div className="latex-native-trial-context latex-multipage-context" role="group" aria-label={t('表格插入位置', 'Table insertion location')}>
        <Table2 size={18} aria-hidden="true" />
        <div className="latex-native-trial-cell">
          <strong>{t('{rows} 行 × {columns} 列', '{rows} rows × {columns} columns', { rows: rows.length, columns: rows[0].length })}</strong>
          {pageList && <span>{t('PDF 第 {pagelist} 页', 'PDF pages {pagelist}', { pagelist: pageList })}</span>}
        </div>
        <code title={plan.path + ':' + plan.line}><span>{plan.path}</span>:{plan.line}</code>
      </div>
      {(problem?.columnRecovery || plan.fullWidth) && <p className="latex-help">{t(
        '全宽预览会将表格排在独立的单栏页面，之后恢复双栏。表格前后会分页。',
        'The table starts a new single-column page. Two-column text resumes on a new page after the table.')}</p>}
      <details className="latex-reference-format-source">
        <summary>{t('查看待写入源码', 'Review source changes')}</summary>
        <pre className="latex-table-source">{plan.snippet}</pre>
      </details>
    </PreparedTrialDialog>;
  }

  return <Dialog title={existing ? t('编辑表格', 'Edit table') : grid ? t('插入表格', 'Insert table') : pasted ? t('粘贴表格', 'Paste table') : t('从表格插入', 'Insert spreadsheet cells')}
    initialFocus={existing || grid || clipboard ? firstCell : canChooseFile ? pasteField : undefined} dismiss={dismiss} wide className="latex-writing-dialog latex-insertion-dialog">
    <form className="latex-dialog-form" onSubmit={insert}>
      <div className="latex-asset-heading"><Table2 size={19} /> <strong>{file?.name || (existing ? t('项目表格', 'Project table') : grid ? t('新表格', 'New table') : t('剪贴板', 'Clipboard'))}</strong><code>{destination}</code></div>
      {canChooseFile && <div className="latex-grid-tools">
        <input ref={filePicker} type="file" accept={worksheetFileTypes} hidden aria-label={t('工作簿文件', 'Spreadsheet file')}
          onChange={(event) => {
            const [selected] = event.currentTarget.files || [];
            event.currentTarget.value = '';
            if (selected) {
              setChosenFile(selected);
              setSheetEdits(null);
              setError('');
            }
          }} />
        <Button type="button" icon={Upload} onClick={({ currentTarget }) => {
          currentTarget.focus({ preventScroll: true });
          filePicker.current?.click();
        }}>{file ? t('更换工作簿', 'Choose another spreadsheet') : t('选择工作簿', 'Choose spreadsheet')}</Button>
        {file && <Button type="button" onClick={() => { setChosenFile(null); setError(''); focusPaste(); }}>
          {t('改为粘贴单元格', 'Paste cells instead')}</Button>}
      </div>}
      {file && <>
        <WorksheetRangeFields state={worksheet} rangeRef={rangeField} />
        {worksheet.decimalCells && <label>{t('小数位数', 'Decimal places')}
          <select value={decimalPlaces ?? ''} onChange={(event) => {
            const { value } = event.target;
            setPrecision({ file, places: value === '' ? undefined : Number(value) });
          }}>
            <option value="">{t('显示值', 'Displayed values')}</option>
            {precisionChoices.map(places => <option key={places} value={places}>≤ {places}</option>)}
          </select>
        </label>}
        {worksheet.fullRange && worksheet.fullRange !== worksheet.range && <div className="latex-grid-tools">
          <Button type="button" onClick={() => { worksheet.enter(worksheet.fullRange); focusRange(); }}>
            {t('使用整张工作表', 'Use entire worksheet')}</Button>
        </div>}
      </>}
      {pasted && <label>{t('粘贴单元格', 'Paste cells')}<textarea ref={pasteField} rows={2} value={pasteText}
        placeholder={t('从 Excel 或网页复制单元格后粘贴到这里', 'Paste copied cells from a spreadsheet or webpage')}
        onPaste={(event) => { event.preventDefault(); fillPaste(tableClipboard(event.clipboardData)); }}
        onChange={(event) => fillPaste({ text: event.target.value })} /></label>}
      {!existing && <div className="latex-form-row">
        <label>{t('表格分页', 'Table layout')}<select value={paginated ? 'longtable' : 'single'} onChange={(event) => { setLayout(event.target.value); setError(''); }}>
          <option value="single">{t('单页表格', 'Single-page table')}</option>
          <option value="longtable">{t('允许跨页', 'Across pages')}</option>
        </select></label>
        {paginated && <label>{t('每页重复的首部行数', 'Initial rows to repeat')}<input type="number" min="0" max={repeatLimit} step="1"
          value={repeat} onChange={(event) => setHeaderRows(Number(event.target.value))} /></label>}
      </div>}
      {draftRows && <TableGrid rows={draftRows} displayCell={cell => worksheetDraftCell(cell, decimalPlaces)}
        update={editRows} firstCell={firstCell} current={currentCell} setCurrent={setCurrentCell}
        rowLimit={existing ? tableRowLimit : longtableRowLimit} />}
      <div className="latex-form-row">
        <label>{t('题注（可选）', 'Caption (optional)')}<input value={caption} maxLength={180} onChange={(event) => setCaption(event.target.value)} /></label>
        <label>{t('引用标签（可选）', 'Reference key (optional)')}<input value={label} maxLength={80} placeholder="tab:example" onChange={(event) => setLabel(event.target.value)} /></label>
      </div>
      {paginated ? <label>{t('续页提示（可选）', 'Continuation notice (optional)')}<input value={continued} maxLength={120}
        onChange={(event) => setContinued(event.target.value)} /></label>
        : <label className="latex-checkbox"><input type="checkbox" checked={header || gridLines} disabled={gridLines} onChange={(event) => setHeader(event.target.checked)} />{t('首行下方加表头线', 'Rule below first row')}</label>}
      <label className="latex-checkbox"><input type="checkbox" checked={wrap} onChange={(event) => setFit(event.target.checked)} />
        {t('自动换行以适应版心', 'Wrap cells to fit the text width')}</label>
      <label className="latex-checkbox"><input type="checkbox" checked={gridLines} onChange={(event) => setGridLines(event.target.checked)} />
        {t('绘制单元格边框', 'Draw cell borders')}</label>
      {file && <p className="latex-help">{t('按显示值插入。保留原来的行列数，即可在表格编辑器里用新版工作簿更新数据。', 'Imports displayed values. Keep the same grid dimensions to refresh from a revised workbook in the table editor.')}</p>}
      {oversized && <p className="latex-help" role="status">{t('单页表格最多 36 行。请改用跨页表格，或缩小选区。', 'A single-page table accepts up to 36 rows. Choose Across pages or shorten the range.')}</p>}
      {paginated && stale && <p className="latex-help" role="status">{staleNotice}</p>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      <div className="dialog-actions"><Button type="button" onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button ref={action} type="submit" variant="primary" disabled={saving || !rows || oversized || paginated && (stale || busy)}>
          {paginated ? t('预览 PDF', 'Preview PDF') : review ? t('核对表格修改', 'Review table changes') :
          existing ? t('保存并重新编译', 'Save and recompile') : t('插入并编译', 'Insert and compile')}</Button></div>
    </form>
  </Dialog>;
}
