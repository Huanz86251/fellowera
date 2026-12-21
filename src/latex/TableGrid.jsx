import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useState } from 'react';
import { Columns3, Rows3, Trash2 } from 'lucide-react';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { tableColumnLimit, tableRowLimit } from './authoring.js';
import { clipboardTable, tableClipboard } from './clipboardTable.js';

export function tableCellLabel({ t, formatNumber }, row, column, span = 1) {
  const values = {
    row: formatNumber(row + 1),
    column: formatNumber(column + 1),
    last: formatNumber(column + span),
  };
  return span > 1
    ? t('第 {row} 行，第 {column} 至 {last} 列', 'Row {row}, columns {column}–{last}', values)
    : t('第 {row} 行第 {column} 列', 'Row {row}, column {column}', values);
}

export function TableCells({ rows, width, selection, onFocus, onPaste, onEdit, firstCell, focusedCell, surface, label,
  firstRow = 0, sectionStart = 0 }) {
  const language = useLanguage();
  const { t, formatNumber } = language;
  const [row, column] = selection;
  return <div className="latex-table-preview" ref={surface} role={surface ? 'region' : undefined}
    tabIndex={surface ? -1 : undefined} aria-label={label || t('待插入表格', 'Table to insert')}>
    <table>
      <thead><tr><td />{Array.from({ length: width }, (_, c) => <th key={c} scope="col">{formatNumber(c + 1)}</th>)}</tr></thead>
      <tbody>{rows.map(({ cells, id }, index) => {
        const r = firstRow + index, displayRow = r - sectionStart;
        return <tr key={id}><th scope="row">{formatNumber(displayRow + 1)}</th>
          {cells.map(({ column: c, value, span, mode, rowSpan, covered }) => {
            if (covered) return null;
            const current = r === row && c === column;
            return <td key={c} data-current={current} colSpan={span} rowSpan={rowSpan} data-latex={mode === 'latex' ? true : undefined}>
              <textarea rows={Math.min(3, value.split('\n').length)} value={value} aria-label={tableCellLabel(language, displayRow, c, span)}
                title={mode === 'latex' ? t('LaTeX 源码', 'LaTeX source') : undefined}
                ref={(node) => {
                  if (!r && !c && firstCell) firstCell.current = node;
                  if (current && focusedCell) focusedCell.current = node;
                }}
                onFocus={() => onFocus([r, c])}
                onPaste={(event) => onPaste(event, r, c)}
                onChange={(event) => onEdit(r, c, event.target.value)} />
            </td>;
          })}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export const tablePartLabels = {
  body: ['正文数据行', 'Body rows'],
  'first-head': ['首页表头', 'First-page header'],
  head: ['续页表头', 'Repeated header'],
  foot: ['续页页脚', 'Page footer'],
  'last-foot': ['末页页脚', 'Final footer'],
};

export function TableRowWindow({ count, pageSize, page, choose, label }) {
  const { t } = useLanguage();
  if (count <= pageSize) return null;
  return <label>{label ?? t('可见行', 'Visible rows')}<select value={page} onChange={(event) => choose(Number(event.target.value))}>
    {Array.from({ length: Math.ceil(count / pageSize) }, (_, index) => <option key={index} value={index}>
      {index * pageSize + 1}–{Math.min(count, (index + 1) * pageSize)}
    </option>)}
  </select></label>;
}

export function TableGrid({ rows, displayCell, update, firstCell, current, setCurrent, rowLimit = tableRowLimit }) {
  const { t } = useLanguage();
  const [error, setError] = useState('');
  const [focusedCell, focusCell] = useFocusRequest();
  const width = rows[0].length;
  const row = Math.min(current[0], rows.length - 1);
  const column = Math.min(current[1], width - 1);
  const page = Math.floor(row / tableRowLimit);
  const firstRow = page * tableRowLimit;

  function change(axis, add) {
    const index = axis === 'row' ? row : column;
    if (axis === 'row') {
      const next = rows.slice();
      next.splice(index + Number(add), Number(!add), ...(add ? [Array(width).fill('')] : []));
      update(next);
      setCurrent([Math.min(index + Number(add), next.length - 1), column]);
    } else {
      update(rows.map((items) => {
        const next = items.slice();
        next.splice(index + Number(add), Number(!add), ...(add ? [''] : []));
        return next;
      }));
      const nextWidth = width + (add ? 1 : -1);
      setCurrent([row, Math.min(index + Number(add), nextWidth - 1)]);
    }
    setError('');
    focusCell();
  }

  function paste(event, r, c) {
    try {
      const matrix = clipboardTable(tableClipboard(event.clipboardData), false, { rowLimit, breakText: '\n' });
      if (!matrix || matrix.length === 1 && matrix[0].length === 1) return;
      event.preventDefault();
      const height = Math.max(rows.length, r + matrix.length);
      const columns = Math.max(width, c + matrix[0].length);
      if (height > rowLimit || columns > tableColumnLimit) {
        setError(t('粘贴后的表格超过 {rows} 行或 {columns} 列。',
          'The pasted range would exceed {rows} rows or {columns} columns.',
          { rows: rowLimit, columns: tableColumnLimit }));
        return;
      }
      update(Array.from({ length: height }, (_, i) => Array.from({ length: columns }, (_, j) =>
        matrix[i - r]?.[j - c] ?? rows[i]?.[j] ?? '')));
      setError('');
    } catch (failure) { event.preventDefault(); setError(failure.message); }
  }

  return <div className="latex-table-grid">
    <div className="latex-grid-tools">
      <Button type="button" icon={Rows3} aria-label={t('在下方添加行', 'Add row below')} disabled={rows.length >= rowLimit}
        onClick={() => change('row', true)}>{t('加行', 'Add row')}</Button>
      <Button type="button" icon={Columns3} aria-label={t('在右侧添加列', 'Add column after')} disabled={width >= tableColumnLimit}
        onClick={() => change('column', true)}>{t('加列', 'Add column')}</Button>
      <Button type="button" icon={Trash2} disabled={rows.length <= 1} onClick={() => change('row', false)}>{t('删除行', 'Delete row')}</Button>
      <Button type="button" icon={Trash2} disabled={width <= 1} onClick={() => change('column', false)}>{t('删除列', 'Delete column')}</Button>
    </div>
    {rows.length > tableRowLimit && <div className="latex-native-table-navigation">
      <TableRowWindow count={rows.length} pageSize={tableRowLimit} page={page}
        choose={(next) => setCurrent([next * tableRowLimit, column])} />
    </div>}
    <TableCells rows={rows.slice(firstRow, firstRow + tableRowLimit).map((items, index) => ({
      id: firstRow + index, cells: items.map((item, column) => ({ column, value: displayCell(item), span: 1 })),
    }))}
      width={width} selection={[row, column]} onFocus={setCurrent} onPaste={paste} firstCell={firstCell} focusedCell={focusedCell}
      firstRow={firstRow}
      onEdit={(r, c, value) => update(rows.map((items, i) => i !== r ? items : items.map((old, j) => j !== c ? old : value)))} />
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
  </div>;
}
