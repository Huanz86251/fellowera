import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useState } from 'react';
import { ClipboardPaste, Plus, Table2, X } from 'lucide-react';
import { Button, Dialog, IconButton, Loader } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { quotedRecordDelimiter, readDelimited, sniffDelimiter } from '../../shared/tabular.js';
import { tableCellLimit, tableColumnsLimit, tableFontSizes, tableRowsLimit, tableSpec } from './table-spec.js';

const emptyRow = (width) => Array.from({ length: width }, () => '');
const originsFor = (length, previous) => Array.from({ length }, (_, index) => previous[index] ?? null);

export function TableDialog({ initial, editing, browse, close, place, working, placementError }) {
  const { t, formatNumber } = useLanguage();
  const [rows, setRows] = useState(() => initial?.rows ?? [emptyRow(3), emptyRow(3), emptyRow(3)]);
  const [header, setHeader] = useState(initial?.header ?? true);
  const [headerColumn, setHeaderColumn] = useState(initial?.headerColumn ?? false);
  const [rowOrigins, setRowOrigins] = useState(() => initial?.rows.map((_, index) => index) ?? []);
  const [columnOrigins, setColumnOrigins] = useState(() => initial?.rows[0].map((_, index) => index) ?? []);
  const [color, setColor] = useState(initial?.color ?? '#e4f0e8');
  const [fontSize, setFontSize] = useState(initial?.fontSize ?? 13);
  const [paste, setPaste] = useState(false);
  const [error, setError] = useState('');
  const width = rows[0].length;
  function change(y, x, value) {
    setRows((current) => current.map((row, i) => i === y ? row.map((cell, j) => j === x ? value : cell) : row));
  }
  function resize(next, keptRows = rowOrigins, keptColumns = columnOrigins) {
    setRows(next);
    if (editing) {
      setRowOrigins(originsFor(next.length, keptRows));
      setColumnOrigins(originsFor(next[0].length, keptColumns));
    }
  }
  function importCells(event) {
    if (working) return;
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    if (!paste && !/[\n\t]/.test(text)) return;
    event.preventDefault();
    try {
      const result = [];
      readDelimited(text, quotedRecordDelimiter(text) ?? sniffDelimiter(text), (row) => {
        if (result.length >= tableRowsLimit || row.length > tableColumnsLimit || row.some((item) => item.length > tableCellLimit)) {
          throw new Error(t('每次可加入 12 行、8 列，单元格最多 160 字。', 'Use up to 12 rows, 8 columns and 160 characters per cell.'));
        }
        result.push(row);
      });
      if (!result.length) return;
      const columns = Math.max(...result.map((row) => row.length));
      resize(result.map((row) => Array.from({ length: columns }, (_, index) => row[index] ?? '')));
      setPaste(false); setError('');
    } catch (failure) { setError(failure.message); }
  }
  const spec = tableSpec({ rows, header, headerColumn, color, fontSize });
  return <Dialog wide title={editing ? t('编辑 PDF 表格', 'Edit PDF table') : t('在 PDF 中插入表格', 'Insert a table in PDF')}
    dismiss={working ? () => {} : close}
    description={editing ? t('修改单元格或调整行列，然后在原位置保存。', 'Change cells or adjust the rows and columns, then save at the current position.') :
      t('填写格子，或粘贴从 Excel 复制的区域。完成后在页面上选位置。', 'Fill in the cells or paste a range from Excel, then position the table on the page.')}>
    <fieldset className="pdf-table-maker" onPaste={importCells} disabled={Boolean(working)}>
      <div className="table-maker-actions">
        <Button icon={Plus} disabled={rows.length >= tableRowsLimit} onClick={() => resize([...rows, emptyRow(width)])}>{t('加一行', 'Add row')}</Button>
        <Button icon={Plus} disabled={width >= tableColumnsLimit} onClick={() => resize(rows.map((row) => [...row, '']))}>{t('加一列', 'Add column')}</Button>
        <Button icon={ClipboardPaste} aria-expanded={paste} onClick={() => setPaste(!paste)}>{t('粘贴表格', 'Paste table')}</Button>
        <span>{formatNumber(rows.length)} × {formatNumber(width)}</span>
      </div>
      {paste && <label className="field">{t('在这里粘贴单元格', 'Paste cells here')}<textarea autoFocus rows={2} readOnly /></label>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      <div className="table-maker-scroll"><table style={{ '--table-header-color': color }}>
        <tbody>{rows.map((row, i) => <tr key={i}>
          {row.map((value, j) => <td key={j} className={i === 0 && header || j === 0 && headerColumn ? 'table-maker-header' : undefined}><textarea value={value} maxLength={tableCellLimit} dir="auto" rows={value.includes('\n') ? 2 : 1}
            aria-label={t('第 {row} 行第 {column} 列', 'Row {row} column {column}', {
              row: formatNumber(i + 1), column: formatNumber(j + 1),
            })}
            onChange={(event) => change(i, j, event.target.value)} /></td>)}
          <td className="table-maker-delete"><IconButton icon={X} label={t('删除第 {row} 行', 'Remove row {row}', { row: formatNumber(i + 1) })}
            disabled={rows.length === 1} onClick={() => resize(rows.filter((_, index) => index !== i), rowOrigins.filter((_, index) => index !== i))} /></td>
        </tr>)}
        <tr>{rows[0].map((_, j) => <td className="table-maker-delete" key={j}><IconButton icon={X}
          label={t('删除第 {column} 列', 'Remove column {column}', { column: formatNumber(j + 1) })} disabled={width === 1}
          onClick={() => resize(rows.map((row) => row.filter((_, index) => index !== j)), rowOrigins, columnOrigins.filter((_, index) => index !== j))} /></td>)}<td /></tr>
        </tbody>
      </table></div>
      <div className="table-maker-actions">
        <label className="check-label"><input type="checkbox" checked={header} onChange={(event) => setHeader(event.target.checked)} />{t('第一行是表头', 'Header row')}</label>
        <label className="check-label"><input type="checkbox" checked={headerColumn} onChange={(event) => setHeaderColumn(event.target.checked)} />{t('第一列是行标题', 'Header column')}</label>
        {(header || headerColumn) && <label className="field">{t('表头底色', 'Header fill')}<input type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label>}
        <label className="field">{t('字号', 'Font size')}<select value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))}>
          {tableFontSizes.map((n) => <option key={n}>{n}</option>)}</select></label>
      </div>
    </fieldset>
    {placementError && <p className="error-text" role="alert"><FailureMessage failure={placementError} /></p>}
    {working && <Loader>{working}</Loader>}
    <div className="dialog-actions">
      {browse && <Button onClick={browse} disabled={Boolean(working)}>{t('查看本页表格', 'See tables on this page')}</Button>}
      <Button onClick={close} disabled={Boolean(working)}>{t('取消', 'Cancel')}</Button>
      <Button icon={Table2} variant="primary" disabled={Boolean(working) || !spec} onClick={() => place(spec, editing ? { rowOrigins, columnOrigins } : undefined)}>
        {editing ? t('保存表格', 'Save table') : t('放置表格', 'Place table')}</Button>
    </div>
  </Dialog>;
}
