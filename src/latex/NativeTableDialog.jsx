import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Rows3, Table2, Trash2 } from 'lucide-react';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { cellText, literalReplacement, tableRowLimit } from './authoring.js';
import { tableClipboard, tableClipboardRange } from './clipboardTable.js';
import { nativeTablePlan, nativeTableRow, pasteNativeTableRange } from './nativeTables.js';
import { sameTypesetting } from './project.js';
import { PreparedTrialDialog } from './ReferenceFormatReview.jsx';
import { TableCells, TableRowWindow, tableCellLabel, tablePartLabels } from './TableGrid.jsx';
import { usePreparedTrial } from './usePreparedTrial.js';
import { readWorksheetLink } from './worksheetTable.js';
import { WorksheetUpdateDialog } from './WorksheetUpdateDialog.jsx';
import { readWorksheetDrop, useWorksheetRange, WorksheetRangeFields, worksheetFileTypes } from './WorksheetRangeFields.jsx';

const tableErrorText = {
  columns: '选区超出表格宽度。请缩小选区，或从更靠左的单元格开始。',
  'table-part': '请让选区留在此表格分区内。',
  'merged-rows': '请缩小选区，使其落在纵向合并表格的现有行内。',
  overlap: '选区覆盖了合并单元格。请选择一片未合并的区域。',
  comments: '请单独编辑含有行内 LaTeX 注释的单元格。',
  stale: '表格源码已变化。请重新打开后再编辑。',
  'row-structure': '请在源码里调整纵向合并表格的行。',
  'cell-structure': '请把 LaTeX 表达式保留在单元格内。可用表格按钮增删行。',
};

export function NativeTableDialog({ table, initialIntake, original, project, bindings, reviewLines, compile, busy, apply, dismiss }) {
  const language = useLanguage();
  const { t } = language;
  const parts = table.parts.filter(({ count }) => count);
  const initialPart = table.rows[table.selection?.[0]]?.part ??
    parts.find(({ kind }) => kind === 'body')?.kind ?? parts[0]?.kind;
  const [part, setPart] = useState(initialPart);
  const currentPart = parts.find(({ kind }) => kind === part);
  const sectionStart = currentPart?.first ?? 0;
  const pageSize = table.multirow ? table.rowLimit : tableRowLimit;
  const [windowPage, setWindowPage] = useState(() => Math.floor(((table.selection?.[0] ?? sectionStart) - sectionStart) / pageSize));
  const [rows, setRows] = useState(table.rows);
  const [selection, selectCell] = useState(table.selection);
  const [error, setError] = useState('');
  const [updatingWorksheet, setUpdatingWorksheet] = useState(false);
  const origin = useMemo(() => readWorksheetLink(original.files[table.path], table, bindings), [original, table, bindings]);
  const [worksheetAction, focusWorksheetAction] = useFocusRequest();
  const [intake, setIntake] = useState(() => initialIntake ? { ...initialIntake, position: table.selection } : null);
  const [focusedCell, focusCell] = useFocusRequest();
  const [workbookLauncher, focusWorkbookLauncher] = useFocusRequest();
  const added = useRef(0), filePicker = useRef(null), pastePanel = useRef(null), grid = useRef(null);
  const worksheet = useWorksheetRange(updatingWorksheet ? null : intake?.file);
  const [row, column] = selection ?? [];
  const selected = rows[row]?.cells.find((cell) => cell.column === column);
  const pasteTarget = intake?.position;
  const pasteValues = intake?.values ?? worksheet.rows;
  const revealIntakeRow = Boolean(initialIntake && pasteTarget && (!intake.file || worksheet.sheets));
  const partCount = currentPart && part !== 'body' ? currentPart.count : rows.length - sectionStart;
  const firstRow = sectionStart + windowPage * pageSize;
  const canChangeRows = (!part || part === 'body') && !table.bodyMerged;
  const stale = !sameTypesetting(original, project);
  const staleNotice = t('项目已变化。请重新打开表格后再编辑。', 'The project changed. Reopen the table to edit the current source.');
  const newId = () => 'new-' + ++added.current;
  const { attempt, begin, clear } = usePreparedTrial(async (plan, signal) => {
    const trial = await compile(plan.draft, signal);
    const issue = trial?.issues.find(({ severity }) => severity === 'error');
    return issue || !trial?.result ? { problem: issue || {} } : { verified: trial };
  });

  useLayoutEffect(() => {
    const surface = grid.current;
    if (!part || !surface) return;
    const cell = focusedCell.current;
    if (!cell) { surface.scrollTo(0, 0); return; }
    const bounds = surface.getBoundingClientRect(), target = cell.getBoundingClientRect();
    if (target.bottom > bounds.bottom || target.top < bounds.top) surface.scrollTop += target.top - bounds.top - 32;
    if (target.right > bounds.right) surface.scrollLeft += target.right - bounds.right + 3;
    if (target.left < bounds.left) surface.scrollLeft += target.left - bounds.left - 3;
    if (revealIntakeRow) cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [part, windowPage, selection, attempt, focusedCell, revealIntakeRow]);

  function showError(failure) {
    const translations = { ...tableErrorText, 'row-limit': '粘贴后的表格将超过 ' + table.rowLimit + ' 行。',
      'row-count': '表格需保留 1 至 ' + table.rowLimit + ' 行。' };
    setError(Object.hasOwn(translations, failure.code) ? t(translations[failure.code], failure.message) : failure.message);
  }

  function chooseCell(position) {
    selectCell(position);
    if (intake) setIntake({ ...intake, position });
  }

  function showRows(section, window) {
    setPart(section);
    setWindowPage(window);
    chooseCell(null);
    setError('');
  }

  function updateCell(r, c, patch) {
    setRows(rows.map((item, index) => index !== r ? item : {
      ...item, cells: item.cells.map((cell) => cell.column === c ? { ...cell, ...patch } : cell),
    }));
    setError('');
  }

  function setMode(raw) {
    if (!selected) return;
    if (raw) updateCell(row, selected.column, { mode: 'latex', value: literalReplacement({ kind: selected.kind, tableCell: true }, selected.value) });
    else updateCell(row, selected.column, { mode: 'text', value: cellText(selected.value) ?? selected.value });
    focusCell();
  }

  function changeRows(insert) {
    const next = rows.slice();
    const at = row + Number(insert);
    next.splice(at, Number(!insert), ...(insert ? [nativeTableRow(table.kinds, newId(), part)] : []));
    const nextRow = Math.min(next.length - 1, at);
    const cell = next[nextRow].cells.find((item) => item.column <= column && item.column + item.span > column);
    setRows(next);
    setWindowPage(Math.floor((nextRow - sectionStart) / pageSize));
    selectCell([nextRow, cell?.column ?? 0]);
    setError('');
    focusCell();
  }

  function place(values, position) {
    try {
      setRows(pasteNativeTableRange(table, rows, position, values, newId));
      chooseCell(position);
      setError('');
      focusCell();
      return true;
    } catch (failure) { showError(failure); return false; }
  }

  function paste(event, r, c) {
    try {
      const values = tableClipboardRange(tableClipboard(event.clipboardData));
      if (!values) return;
      event.preventDefault();
      place(values, [r, c]);
    } catch (failure) { event.preventDefault(); setError(failure.message); }
  }

  function chooseFile(file) {
    setIntake({ file, position: selection });
    setError('');
  }

  function closeIntake() {
    setIntake(null);
    if (selected) focusCell();
    else focusWorkbookLauncher();
  }

  function choosePasteCell() {
    const surface = grid.current;
    surface.focus({ preventScroll: true });
    surface.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function drop(event) {
    const pick = readWorksheetDrop(event);
    if (pick?.file) chooseFile(pick.file);
    else if (pick) setError(t('请一次拖入一个工作簿。', 'Drop one workbook at a time.'));
  }

  function preview(event) {
    event.preventDefault();
    if (!selected) return;
    setError('');
    try {
      const plan = nativeTablePlan(original, table, rows, selection);
      if (!plan) { setError(t('请先修改表格内容。', 'Change the table before previewing.')); return; }
      void begin(plan);
    } catch (failure) { showError(failure); }
  }

  if (attempt) {
    const { plan } = attempt;
    const { row, column, span, rowLabel, part } = plan.focusCell;
    return <PreparedTrialDialog attempt={attempt} stale={stale} busy={busy}
      title={t('表格预览', 'Table preview')} backLabel={t('返回表格', 'Back to table')} applyLabel={t('应用表格修改', 'Apply table changes')}
      locateText={plan.focusText}
      staleNotice={staleNotice} failureMessage={t('未能完成表格试编译。可重试或返回检查单元格。', 'Table compilation did not finish. Retry or review the cells.')}
      back={() => { clear(); focusCell(); }} retry={() => begin(plan)} apply={apply}>
      <div className="latex-native-trial-context" role="group" aria-label={t('核对的单元格', 'Cell under review')}>
        <Table2 size={18} aria-hidden="true" />
        <div className="latex-native-trial-cell">
          <strong>{part && t(...tablePartLabels[part]) + ' · '}{tableCellLabel(language, row, column, span)}</strong>
          {rowLabel && <span title={rowLabel}>{rowLabel}</span>}
        </div>
        <code title={table.path + ':' + plan.focus.line}><span>{table.path}</span>:{plan.focus.line}</code>
      </div>
    </PreparedTrialDialog>;
  }

  if (updatingWorksheet) return <WorksheetUpdateDialog table={table} rows={rows} origin={origin} original={original} bindings={bindings}
    project={project} reviewLines={reviewLines} initialFile={intake?.file} compile={compile} busy={busy} apply={apply}
    back={() => { setUpdatingWorksheet(false); focusWorksheetAction(); }} />;

  const refreshWorksheet = origin && <Button ref={worksheetAction} icon={FileSpreadsheet} onClick={() => setUpdatingWorksheet(true)} disabled={stale}>
    {t('更新链接工作簿', 'Refresh linked worksheet')}
  </Button>;
  const intakeLabel = intake?.file ? t('从工作簿粘贴', 'Paste from workbook') : t('粘贴复制的单元格', 'Paste copied cells');
  const pasteRow = pasteTarget && pasteTarget[0] - sectionStart + 1;
  const intakePanel = intake && <section className="latex-native-workbook" aria-label={intakeLabel} ref={pastePanel}
    tabIndex={initialIntake ? -1 : undefined}>
    <div className="latex-asset-heading"><strong>{intake.file?.name ?? t('剪贴板选区', 'Copied range')}</strong>
      {pasteTarget && <code>{t('粘贴到第 {row} 行、第 {column} 列', 'Paste to row {row}, column {column}', { row: pasteRow, column: pasteTarget[1] + 1 })}</code>}</div>
    {intake.file ? <WorksheetRangeFields state={worksheet} />
      : <p className="latex-help">{t('{rows} 行 × {columns} 列', '{rows} rows × {columns} columns', { rows: pasteValues.length, columns: pasteValues[0].length })}</p>}
    <div className="latex-grid-tools">
      <Button onClick={closeIntake}>{intake.file ? t('关闭工作簿', 'Close workbook') : t('取消粘贴', 'Cancel paste')}</Button>
      {intake.file && refreshWorksheet}
      {pasteTarget ? <Button variant="primary" aria-label={t('将选区粘贴到表格', 'Paste range into table')}
        onClick={() => { if (place(pasteValues, pasteTarget)) setIntake(null); }} disabled={!pasteValues || stale}>
        {t('粘贴选区', 'Paste range')}</Button>
        : <Button variant="primary" aria-label={t('选择起始单元格', 'Choose starting cell')} onClick={choosePasteCell} disabled={stale}>
          {t('选择单元格', 'Choose cell')}</Button>}
    </div>
  </section>;

  return <Dialog title={t('编辑表格', 'Edit table')} initialFocus={initialIntake ? pastePanel : focusedCell} dismiss={dismiss} wide
    className="latex-writing-dialog latex-content-dialog latex-native-table-dialog">
    <form className="latex-dialog-form latex-content-form" data-longtable={part ? true : undefined} onSubmit={preview} onDrop={drop}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}>
      <div className="latex-content-fields">
        <div className="latex-asset-heading"><Table2 size={18} /><code>{table.path}:{table.line}</code></div>
        {(!intake || intake.file) && <div className="latex-grid-tools">
          {!intake && canChangeRows && <>
            <Button icon={Rows3} aria-label={t('在下方添加行', 'Add row below')} disabled={!selected || rows.length >= table.rowLimit}
              onClick={() => changeRows(true)}>{t('加行', 'Add row')}</Button>
            <Button icon={Trash2} disabled={!selected || partCount <= 1} onClick={() => changeRows(false)}>{t('删除行', 'Delete row')}</Button>
          </>}
          {!intake && refreshWorksheet}
          <Button icon={FileSpreadsheet} ref={workbookLauncher} onClick={() => filePicker.current?.click()}>
            {intake?.file ? t('更换工作簿', 'Change workbook') : t('打开工作簿', 'Open workbook')}</Button>
        </div>}
        <input type="file" hidden ref={filePicker} accept={worksheetFileTypes} aria-label={t('选择工作簿', 'Choose workbook')}
          onChange={(event) => { if (event.target.files[0]) chooseFile(event.target.files[0]); event.target.value = ''; }} />
        {initialIntake && intakePanel}
        {part && <div className="latex-native-table-navigation">
          <label>{t('表格分区', 'Table section')}<select value={part} onChange={(event) => showRows(event.target.value, 0)}>
            {parts.map(({ kind }) => <option key={kind} value={kind}>{t(...tablePartLabels[kind])}</option>)}
          </select></label>
          <TableRowWindow count={partCount} pageSize={pageSize} page={windowPage} choose={(next) => showRows(part, next)} />
        </div>}
        {!selected && !intake && <p className="latex-help" role="status">{t('请先选择要编辑的单元格。', 'Choose the cell to edit.')}</p>}
        <TableCells rows={rows.slice(firstRow, Math.min(sectionStart + partCount, firstRow + pageSize))}
          width={table.kinds.length} selection={selection ?? []} surface={grid} focusedCell={focusedCell} onFocus={chooseCell}
          firstRow={firstRow} sectionStart={sectionStart}
          onEdit={(r, c, value) => updateCell(r, c, { value })} onPaste={paste} label={t('表格单元格', 'Table cells')} />
        {!intake && <label className="latex-checkbox latex-native-cell-mode">
          <input type="checkbox" checked={selected?.mode === 'latex'} disabled={!selected} onChange={(event) => setMode(event.target.checked)} />
          {t('将当前单元格作为 LaTeX 编辑', 'Edit current cell as LaTeX')}
        </label>}
        {!initialIntake && intakePanel}
        {stale && <p className="latex-help" role="status">{staleNotice}</p>}
        {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      </div>
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={busy || stale || !selected || Boolean(intake) || rows === table.rows}>{t('预览 PDF', 'Preview PDF')}</Button>
      </div>
    </form>
  </Dialog>;
}
