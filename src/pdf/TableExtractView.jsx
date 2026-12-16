import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { Crosshair, Minus, Plus, RotateCcw, ScanSearch, Trash2, ZoomIn } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, Pagination, useBlobUrl, useCapturedGestureTouch, useFocusRequest } from '../shared/ui.jsx';
import { pdfRegionStyle as boxStyle, usePdfRegionGesture } from './region-selection.jsx';
import { tableColumnLimit, tableRowLimit } from './table-grid.js';

export { PdfRegionFields as TableRegionFields } from './region-selection.jsx';

const percent = (value) => (value * 100) + '%';
export function TableSourcePreview({ picture, loading, previewError, number, box, grid, areas = [], activeArea,
  activeCell, activeInk, onDraw, revealSelection, revealCell, showGuides = true }) {
  const { t } = useLanguage();
  const url = useBlobUrl(picture);
  const pane = useRef(null);
  const paper = useRef(null);
  const { draft, handlers, isCaptured } = usePdfRegionGesture(onDraw);
  useCapturedGestureTouch(paper, isCaptured, Boolean(url && onDraw));
  const [zoom, setZoom] = useState(false);
  const selection = draft ?? box;
  const zoomed = Boolean(zoom && grid && box);
  const zoomBox = zoomed ? box : null;
  const revealBox = revealCell ?? (revealSelection ? box : null);
  function alignPreview() {
    if (!pane.current || !paper.current || (!zoomed && !revealBox)) return;
    const viewport = pane.current.getBoundingClientRect();
    const page = paper.current.getBoundingClientRect();
    const target = revealCell ?? box;
    const top = page.top + target.y * page.height - viewport.top;
    if (zoomed) pane.current.scrollTo({ left: pane.current.scrollLeft + page.left - viewport.left + target.x * page.width - 10,
      top: pane.current.scrollTop + top - 10 });
    else if (top < 0 || top + target.height * page.height > viewport.height) pane.current.scrollTo({ top: pane.current.scrollTop + top - 10 });
  }
  useLayoutEffect(() => {
    if (zoomed || revealBox) alignPreview();
    else pane.current?.scrollTo(0, 0);
  }, [zoomBox, revealBox, url]);
  return <>
    {grid && box && <div className="table-source-tools"><Button icon={ZoomIn} aria-pressed={Boolean(zoomed)} onClick={() => setZoom(!zoom)}>
      {zoomed ? t('查看整页', 'Show full page') : t('放大表格区域', 'Zoom to table')}</Button></div>}
    <div ref={pane} className="table-source-scroll">
    {previewError && <p className="error-text" role="alert">{previewError}</p>}
    {loading && <Loader>{t('正在打开原页…', 'Opening the PDF page…')}</Loader>}
    {url && <div ref={paper} className={'table-source-paper' + (onDraw ? ' can-draw' : '') + (zoomed ? ' is-zoomed' : '')}
      style={zoomed ? { width: Math.min(6, Math.max(1.6, 1 / box.width)) * 100 + '%' } : undefined} {...handlers}>
      <img src={url} draggable={false} onLoad={alignPreview}
        alt={t('PDF 第 {page} 页，供框选和核对', 'PDF page {page} for selection and review', { page: number })} />
      {areas.map(({ id, box: area, table, suggested }) => area && id !== activeArea && <div key={id}
        className={'table-selection table-selection-neighbor' + (suggested ? ' table-selection-suggestion' : '')}
        aria-hidden="true" style={boxStyle(area)}>
        <span className="table-area-number">{table}</span>
      </div>)}
      {selection && <div className="table-selection" aria-hidden="true" style={boxStyle(selection)}>
        {areas.length > 1 && !draft && <span className="table-area-number">
          {areas.find(({ id }) => id === activeArea)?.table}</span>}
        {showGuides && grid?.columns.map((value) => <span className="table-guide-vertical" key={value} style={{ left: percent(value) }} />)}
        {showGuides && grid?.rows.map((value) => <span className="table-guide-horizontal" key={value} style={{ top: percent(value) }} />)}
      </div>}
      {activeCell && !draft && <div className={'table-active-cell' + (activeInk ? ' table-active-ink' : '')}
        aria-hidden="true" style={boxStyle(activeCell)} />}
      {onDraw && !draft && !box && <span className="table-source-hint"><Crosshair size={14} aria-hidden="true" />
        {t('拖动框选', 'Drag to select')}</span>}
    </div>}
    </div>
  </>;
}

export function TableScanCheck({ count, next, cell, decide, showSource, disabled }) {
  const { t } = useLanguage();
  if (!count) return null;
  const suggestion = cell?.unread?.suggestion;
  return <div className="table-compact-actions table-cell-check">
    <span role="status">{count === 1 ?
      t('有 {count} 格需对照原图', '{count} cell to check against the scan', { count }) :
      t('有 {count} 格需对照原图', '{count} cells to check against the scan', { count })}</span>
    {suggestion && <div className="table-scan-suggestion" role="group" aria-label={t('建议的单元格文字', 'Suggested cell text')}>
      <strong>{t('单格重读建议', 'Suggested text')}</strong>
      <p>{suggestion.additions.map(({ start, end }, index) => <Fragment key={start}>
        {suggestion.text.slice(suggestion.additions[index - 1]?.end ?? 0, start)}<mark>{suggestion.text.slice(start, end)}</mark>
      </Fragment>)}{suggestion.text.slice(suggestion.additions.at(-1).end)}</p>
    </div>}
    <div className="table-compact-actions">
      {showSource && <Button onClick={showSource} disabled={disabled}>{t('查看原页位置', 'Show on PDF')}</Button>}
      {suggestion && <Button variant="primary" onClick={() => decide(suggestion.text)} disabled={disabled}>
        {t('采用建议文字', 'Use suggested text')}</Button>}
      {(cell?.unread || cell?.low) && <Button onClick={() => decide(cell.text)} disabled={disabled}>
        {cell.text ? t('保留识别文字', 'Keep text') : t('保留空白', 'Keep blank')}</Button>}
      <Button icon={ScanSearch} onClick={next} disabled={disabled}>{t('下一格待核对', 'Next cell to check')}</Button>
    </div>
  </div>;
}

export function TableColumnGuides({ columns, edited, columnName, apply, restore, reportError, disabled }) {
  const { t } = useLanguage();
  const [marks, setMarks] = useState(() => columns.map((mark) => String(Math.round(mark * 1000) / 10)));
  function add() {
    const stops = [0, ...marks.map(Number), 100];
    let gap = 0;
    for (let i = 1; i < stops.length - 1; i++) if (stops[i + 1] - stops[i] > stops[gap + 1] - stops[gap]) gap = i;
    const middle = String(Math.round((stops[gap] + stops[gap + 1]) * 5) / 10);
    setMarks([...marks.slice(0, gap), middle, ...marks.slice(gap)]);
  }
  function save() {
    const next = marks.map((mark) => Number(mark) / 100);
    const steps = [0, ...next, 1];
    if (steps.slice(1).some((value, index) => !Number.isFinite(value) || value - steps[index] < .0049)) {
      reportError(t('请按从左到右输入分隔线，每列至少相隔 0.5%。', 'Enter guides from left to right, with at least 0.5% between them.'));
      return;
    }
    apply(next);
  }
  return <details className="table-column-guides">
    <summary>{t('调整列分隔线', 'Adjust column guides')}</summary>
    <p className="muted">{edited ? t('应用分隔线会重新读取这张表，清除该表的单元格改动。', 'Applying guides rereads this table and clears its cell edits.') :
      t('分隔线位置以框选区域的宽度为准。', 'Positions are percentages of the selected table width.')}</p>
    <div className="table-guide-inputs">{marks.map((mark, index) => <label className="table-guide-input" key={index}>
      <span>{columnName(index)} / {columnName(index + 1)}</span>
      <input type="number" min="0.5" max="99.5" step="0.1" aria-label={t('分隔线 {guide} (%)', 'Guide {guide} (%)', { guide: index + 1 })}
        disabled={disabled} value={mark} onChange={(event) => setMarks(marks.map((old, i) => i === index ? event.target.value : old))} />
      <IconButton icon={Minus} disabled={disabled} label={t('删除分隔线 {guide}', 'Remove guide {guide}', { guide: index + 1 })}
        onClick={() => setMarks(marks.filter((_, i) => i !== index))} />
    </label>)}</div>
    <div className="table-compact-actions">
      <Button icon={Plus} disabled={disabled || marks.length >= tableColumnLimit - 1} onClick={add}>{t('添加分隔线', 'Add guide')}</Button>
      <Button icon={RotateCcw} disabled={disabled} onClick={restore}>{t('恢复检测结果', 'Restore detection')}</Button>
      <Button disabled={disabled} onClick={save}>{t('应用分隔线', 'Apply guides')}</Button>
    </div>
  </details>;
}

export function TableReviewGrid({ grid, header, numeric, codec, toggleNumber, update, remove, add, onFocusCell, focusCell, picker, mergedAt }) {
  const { t } = useLanguage();
  const [from, setFrom] = useState(0);
  const [cellInput, requestCellFocus] = useFocusRequest();
  const revealRow = picker?.revealRow ?? focusCell?.row;
  const pageSize = Math.max(14, Math.min(30, Math.floor(300 / (grid.columns.length + 1))));
  useLayoutEffect(() => {
    if (Number.isInteger(revealRow)) setFrom(Math.floor(revealRow / pageSize) * pageSize);
    if (focusCell) requestCellFocus();
  }, [revealRow, focusCell, requestCellFocus, pageSize]);
  const offset = Math.min(Math.floor(from / pageSize), Math.max(0, Math.floor((grid.cells.length - 1) / pageSize))) * pageSize;
  const columns = Array.from({ length: grid.columns.length + 1 }, (_, col) => codec.columnName(col));
  return <div className="table-review-grid">
    <div className="table-cell-scroll" tabIndex="0" aria-label={t('可以滚动和修改的表格', 'Scrollable, editable table')}>
      <table>
        <thead><tr><th scope="col">#</th>{columns.map((name, col) => <th scope="col" key={name}><div className="table-col-header">
          <span>{name}</span>{toggleNumber && <label><input type="checkbox" checked={numeric.has(col)} onChange={() => toggleNumber(col)}
            aria-label={t('将 {column} 列转为数字', 'Export column {column} as numbers', { column: name })} />{t('数字', 'Number')}</label>}
        </div></th>)}{remove && <th scope="col"><span className="sr-only">{t('行操作', 'Row actions')}</span></th>}</tr></thead>
        <tbody>{grid.cells.slice(offset, offset + pageSize).map((row, index) => {
          const number = offset + index;
          return <tr key={number} className={header && !number ? 'table-header-row' : ''}>
            <th scope="row">{number + 1}</th>
            {row.map((cell, col) => {
              const address = columns[col] + (number + 1);
              const merge = mergedAt?.(number, col);
              const mergeLabel = merge && t('已合并 {range}', 'Merged {range}', { range: merge.label });
              const picked = picker?.contains(number, col);
              const style = cell.low || cell.crossing || cell.unread ? 'table-review-needed' : cell.edited ? 'table-cell-edited' : '';
              const suggestion = cell.unread?.suggestion;
              const unread = cell.unread && (suggestion && !suggestion.correction ?
                t('这一格有重读建议，请对照原页。', 'A reread found possible additions. Compare them with the PDF page.') :
                t('这一格有未读出的痕迹，请对照原页。', 'There are unread marks in this cell. Check the PDF page.'));
              return <td key={col} className={style} data-merged={merge ? '' : undefined}>
                {merge?.anchor && <span className="table-merged-label">{mergeLabel}</span>}
                {picker ? <button type="button" className="table-cell-pick" aria-label={t('选择 {address}', 'Select {address}', { address })}
                  aria-pressed={Boolean(picked)} onClick={() => picker.select(number, col)}>
                  {cell.text || <span className="muted">{address}</span>}
                </button> : <textarea ref={focusCell?.row === number && focusCell.column === col ? cellInput : undefined}
                  aria-label={t('单元格 {address}', 'Cell {address}', { address })} maxLength={codec.maxText} value={cell.text}
                  readOnly={Boolean(cell.readOnly)} onFocus={onFocusCell ? () => onFocusCell(number, col) : undefined}
                  placeholder={unread && !cell.text ? t('核对原图', 'Check scan') : undefined} aria-description={unread || undefined}
                  title={unread || (cell.low ? t('识别结果可能有误，请对照原页。', 'Check this recognition result against the PDF.') : cell.crossing ?
                    t('有文字跨过列分隔线。', 'Text crosses a column guide.') : mergeLabel)}
                  onChange={(event) => update(number, col, event.target.value)} rows={Math.min(4, Math.max(1, cell.text.split('\n').length))} />}
              </td>;
            })}
            {remove && <td><IconButton icon={Trash2} disabled={Boolean(picker)}
              label={t('删除第 {row} 行', 'Remove row {row}', { row: number + 1 })} onClick={() => remove(number)} /></td>}
          </tr>;
        })}</tbody>
      </table>
    </div>
    {(add || grid.cells.length > pageSize) && <div className="table-grid-footer">
      {add && <Button icon={Plus} disabled={Boolean(picker) || grid.cells.length >= tableRowLimit} onClick={() => { add(); setFrom(Math.floor(grid.cells.length / pageSize) * pageSize); }}>
        {t('添加行', 'Add row')}</Button>}
      {grid.cells.length > pageSize && <Pagination offset={offset} total={grid.cells.length} size={pageSize} onChange={setFrom} countLabel={t('行', 'rows')} />}
    </div>}
  </div>;
}
