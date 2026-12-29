import { useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { address, columnName, containsCell, worksheetWindowColumns } from './cells.js';
import { gridWidthUnits } from './grid-display.js';
import { columnAt, gridColumnLayout, gridMergeIndex, hiddenBefore, mergeFragments } from './worksheet-grid-layout.js';
import { readWorksheetClipboard } from './worksheet-clipboard.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { useRemote } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { worksheetBarArtwork } from './worksheet-data-bars.js';

export const segmentSize = 10_000;
const minimumColumn = 54;
const maximumColumn = 320;
// Clipboard events can target the selected cell text while the grid has focus.
const gridOwnsClipboard = ({ currentTarget }) => currentTarget.ownerDocument.activeElement === currentTarget;

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const span = (start, end) => Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index);
const anchorKey = (row, col) => row + ':' + col;
export const segmentAt = (position) => Math.floor(position / segmentSize);

function visualStyle(format, rowSize, font) {
  if (!format) return {};
  return {
    ...(format.fill && { backgroundColor: format.fill }),
    ...(format.color && { color: format.color }),
    ...(format.bold && { fontWeight: 700 }),
    ...(format.italic && { fontStyle: 'italic' }),
    ...(format.underline || format.strike ? { textDecoration: [format.underline && 'underline', format.strike && 'line-through'].filter(Boolean).join(' ') } : {}),
    ...(format.fontSize && { fontSize: Math.max(10, Math.min(rowSize - 3, format.fontSize * font / 11)) }),
    ...(format.align && { textAlign: format.align }),
    ...(format.vertical && { alignItems: { top: 'start', center: 'center', bottom: 'end' }[format.vertical] }),
  };
}

export function SheetSelectionSummary({ client, info, selection }) {
  const { t, locale } = useLanguage();
  const area = selection?.index === info.index ? selection.area : null;
  const range = area && (area.top !== area.bottom || area.left !== area.right) ?
    address(area.top, area.left) + ':' + address(area.bottom, area.right) : null;
  const stats = useRemote(client, 'stats', range ? [info.index, info.dataRevision, range].join(':') : null,
    { range, sheet: info.index, dataRevision: info.dataRevision });
  const display = useMemo(() => new Intl.NumberFormat(locale, { maximumSignificantDigits: 14 }).format, [locale]);
  if (!stats.value) return null;
  const { numeric, count, sum, average, min, max } = stats.value;
  const items = [[t('计数', 'Count'), count]];
  if (numeric) items.push([t('求和', 'Sum'), sum], [t('平均值', 'Mean'), average], [t('最小值', 'Minimum'), min], [t('最大值', 'Maximum'), max]);
  return <div className="sheet-selection-stats" aria-label={t('选区统计', 'Selection statistics')}>
    {items.filter(([, value]) => value !== null).map(([label, value]) => <span key={label}>{label} <bdi>{display(value)}</bdi></span>)}
  </div>;
}

export function SheetGrid({ client, info, selection, pick, onEdit, onQuickEdit, onDraftChange, onPaste, onCopy, segment, jump, sort, header,
  headerRow = 0, busy, font, gridRef, inlineEditRef, physical = false }) {
  const { t, formatNumber } = useLanguage();
  const missingResult = t('未保存结果', 'Result not saved');
  const staleResult = t('结果待重新计算', 'Result needs recalculation');
  const autoFitHint = t('双击或按 Home 键以适应列宽', 'Double-click or press Home to fit the column');
  const localScroller = useRef(null);
  const scroller = gridRef ?? localScroller;
  const idPrefix = useId() + '-cell-';
  const rowSize = Math.max(18, font + 5);
  const headerSize = Math.max(23, font + 5);
  const railSize = Math.max(35, 16 + String(info.height).length * 7);
  const grid = !physical ? info.grid : null;
  const visible = physical ? info.height : info.visible;
  const headerPosition = header && !physical && visible > 0 ? info.headerPosition ?? headerRow : -1;
  const pinHeader = headerPosition >= 0;
  const letterBand = pinHeader && !grid ? 0 : headerSize;
  const [manualWidths, setManualWidths] = useState({});
  const [viewport, setViewport] = useState({ x: 0, y: 0, w: 960, h: 420 });
  const [inline, setInline] = useState(null);
  // Process opens an empty editor before the IME has accepted any text.
  // Cancelling that first candidate must not turn into a Delete on blur.
  const awaitingText = inline?.startedByIme && !inline.text;
  const hasDraft = Boolean(inline) && !awaitingText;
  useLayoutEffect(() => {
    if (!hasDraft || !onDraftChange) return;
    onDraftChange(true);
    return () => onDraftChange(false);
  }, [hasDraft, onDraftChange]);
  const input = useRef(null);
  const composingInput = useRef(null);
  const inlineCommit = useRef(null);
  const refocusInline = useRef(null);
  const resizing = useRef(null);
  const { columns, positions, edges } = useMemo(() => {
    const widths = new Float32Array(info.width);
    for (const [left, right, width] of grid?.columnWidths ?? []) widths.fill(width, left, right + 1);
    return gridColumnLayout(info.width, grid?.hiddenColumns, railSize, (col) => {
      const missingUnits = info.columnMissingResults?.[col] ? gridWidthUnits(info.formulasStale ? staleResult : missingResult) : 0;
      const units = physical ? 0 : Math.max(info.columnUnits?.[col] ?? 0, missingUnits);
      const nativeWidth = widths[col] * font * 0.53;
      const measured = nativeWidth ? nativeWidth + 12 : units ? units * font * 0.64 + (pinHeader ? 32 : 15) : Math.max(72, font * 6);
      return manualWidths[info.index + ':' + col] ?? clamp(Math.ceil(measured), minimumColumn, maximumColumn);
    });
  }, [info.width, info.columnUnits, info.columnMissingResults, info.formulasStale, info.index, font, grid, railSize, missingResult,
    staleResult, physical, pinHeader, manualWidths]);

  const base = segment * segmentSize;
  const height = Math.max(0, Math.min(segmentSize, visible - base));
  const nativeRows = grid?.frozenRows ?? 0;
  const frozenCount = Math.min(nativeRows - hiddenBefore(grid?.hiddenRows, nativeRows), visible, 80,
    Math.max(0, Math.floor((viewport.h - letterBand) / rowSize) - 2));
  const extraHeader = pinHeader && headerPosition >= frozenCount;
  const pinnedCount = frozenCount + Number(extraHeader);
  const stickyHeight = letterBand + pinnedCount * rowSize;
  const sectionFrozen = Math.max(0, frozenCount - base);
  const sectionHeader = Number(extraHeader && headerPosition >= base && headerPosition < base + height);
  const rowTop = useCallback((position) =>
    stickyHeight + (position - base - sectionFrozen - Number(sectionHeader && position > headerPosition)) * rowSize,
  [stickyHeight, base, sectionFrozen, sectionHeader, headerPosition, rowSize]);
  const pinnedRows = useCallback((position) => position < frozenCount || extraHeader && position === headerPosition,
    [frozenCount, extraHeader, headerPosition]);

  const nativeColumns = grid?.frozenColumns ?? 0;
  let frozenColumns = Math.min(nativeColumns - hiddenBefore(grid?.hiddenColumns, nativeColumns), 32, columns.length);
  while (frozenColumns > 0 && edges[frozenColumns] > viewport.w - 80) frozenColumns--;
  const stickyWidth = edges[frozenColumns];
  const offset = sectionFrozen + Math.floor(viewport.y / rowSize / 8) * 8;
  const left = Math.max(frozenColumns, Math.floor(columnAt(edges, viewport.x + stickyWidth) / 4) * 4);
  const right = Math.min(columns.length, left + worksheetWindowColumns - frozenColumns, columnAt(edges, viewport.x + viewport.w) + 6);
  const fixedSlots = span(0, frozenColumns);
  const movingSlots = span(left, right);
  const slots = [...fixedSlots, ...movingSlots];
  const columnIndices = slots.map((slot) => columns[slot]);
  const columnSlots = new Map(slots.map((slot, index) => [slot, index]));
  const rows = Math.min(96, Math.ceil(viewport.h / rowSize) + 12);
  const keyBase = [info.index, info.revision, physical, columnIndices.join(',')].join(':');
  const windowColumns = { left: columnIndices[0] ?? 0, columns: columnIndices.length, columnIndices };
  const request = useRemote(client, 'window', [keyBase, base + offset, rows].join(':'),
    { offset: base + offset, count: Math.min(rows, Math.max(0, height - offset)), ...windowColumns, physical });
  const frozen = useRemote(client, 'window', frozenCount ? keyBase + ':frozen:' + frozenCount : null,
    { offset: 0, count: frozenCount, ...windowColumns, physical });
  const extra = useRemote(client, 'window', extraHeader ? keyBase + ':header:' + headerRow : null,
    { offset: headerRow, count: 1, ...windowColumns, physical: true });
  const bodyRows = (request.value?.rows ?? []).map((entry, index) => ({ ...entry, position: request.value.offset + index }))
    .filter(({ position }) => !pinnedRows(position));
  const stickyRows = (frozen.value?.rows ?? []).map((entry, index) => ({ ...entry, position: index, index }));
  if (extra.value?.rows[0]) stickyRows.push({ ...extra.value.rows[0], position: headerPosition, index: frozenCount });

  const findMerges = useMemo(() => gridMergeIndex(grid?.merges), [grid?.merges]);
  const bodyMerges = mergeFragments(bodyRows, slots, columns, findMerges, ({ position }) => position - Number(sectionHeader && position > headerPosition));
  const stickyMerges = mergeFragments(stickyRows, slots, columns, findMerges, ({ index }) => index);
  const allRows = [...stickyRows, ...bodyRows];
  const anchors = new Map([...bodyMerges.anchors, ...stickyMerges.anchors]);
  const visibleAnchors = new Map();
  const missingAnchors = [];
  for (const [key, { row, col }] of anchors) {
    const entry = allRows.find((entry) => entry.row === row);
    const slot = columnSlots.get(positions[col]);
    if (entry && slot !== undefined) visibleAnchors.set(key, entry.cells[slot]);
    else if (missingAnchors.length < 64) missingAnchors.push({ row, col });
  }
  const mergeData = useRemote(client, 'window', missingAnchors.length ?
    [info.index, info.revision, 'anchors', JSON.stringify(missingAnchors)].join(':') : null,
  { offset: 0, count: 0, left: 0, columns: 0, columnIndices: [], anchors: missingAnchors, physical: true });
  for (const { row, col, cell } of mergeData.value?.anchors ?? []) visibleAnchors.set(anchorKey(row, col), cell);

  const selectedId = selection?.index === info.index ? address(selection.row, selection.col) : undefined;
  const revealedJump = useRef(null);
  const contentWidth = edges.at(-1);
  const activeRendered = Boolean(selectedId && (
    allRows.some(({ row }) => row === selection.row) && columnSlots.has(positions[selection.col]) ||
    anchors.has(anchorKey(selection.row, selection.col))));
  // A virtual row can leave the DOM while the same cell is still selected.
  useLayoutEffect(() => {
    if (!inline) refocusInline.current = null;
    else if (inline.id !== selectedId || inline.sheet !== info.index || inline.dataRevision !== info.dataRevision) setInline(null);
  }, [inline, selectedId, info.index, info.dataRevision]);
  useImperativeHandle(inlineEditRef, () => ({
    commit: commitInline,
    draft() {
      if (!hasDraft || inline.sheet !== info.index || inline.id !== selectedId || inline.dataRevision !== info.dataRevision) return;
      return { ...inline.at, sheet: inline.sheet, dataRevision: inline.dataRevision, text: input.current?.value ?? inline.text };
    },
    discard({ row, col, sheet }) {
      setInline((current) => current?.sheet === sheet && current.at.row === row && current.at.col === col ? null : current);
    },
  }));

  const sync = useCallback(() => {
    const box = scroller.current;
    setViewport({ x: box.scrollLeft, y: box.scrollTop, w: box.clientWidth, h: box.clientHeight });
  }, [scroller]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(sync);
    observer.observe(scroller.current);
    sync();
    return () => observer.disconnect();
  }, [scroller, sync]);
  // Only a worksheet change starts at column A. Paging rows keeps the current columns.
  useLayoutEffect(() => { scroller.current.scrollLeft = 0; }, [scroller, info.index]);
  useLayoutEffect(() => { scroller.current.scrollTop = 0; sync(); }, [segment, info.index, scroller, sync]);
  const revealCell = useCallback((target) => {
    const col = positions[target.col];
    if (col < 0 || col === undefined) return;
    const box = scroller.current;
    const y = rowTop(target.position);
    const x = edges[col];
    const columnSize = edges[col + 1] - x;
    if (!pinnedRows(target.position)) {
      if (target.centerRow) box.scrollTop = y + (rowSize - stickyHeight - box.clientHeight) / 2;
      else if (y < box.scrollTop + stickyHeight) box.scrollTop = y - stickyHeight;
      else if (y + rowSize > box.scrollTop + box.clientHeight) box.scrollTop = y + rowSize - box.clientHeight;
    }
    if (col >= frozenColumns) {
      if (x < box.scrollLeft + stickyWidth) box.scrollLeft = x - stickyWidth;
      else if (x + columnSize > box.scrollLeft + box.clientWidth) box.scrollLeft = x + columnSize - box.clientWidth;
    }
    sync();
    if (target.focus !== false) box.focus({ preventScroll: true });
  }, [rowTop, pinnedRows, rowSize, edges, positions, stickyHeight, stickyWidth, frozenColumns, scroller, sync]);
  useLayoutEffect(() => {
    if (!jump || segmentAt(jump.position) !== segment || revealedJump.current === jump) return;
    revealedJump.current = jump;
    revealCell(jump);
  }, [jump, segment, revealCell]);
  useLayoutEffect(() => {
    if (!inline || refocusInline.current !== inline || !input.current) return;
    // A jump can replace the virtual window. Focus its editor only after the scroll settles.
    if (scroller.current.scrollLeft !== viewport.x || scroller.current.scrollTop !== viewport.y) return;
    refocusInline.current = null;
    input.current.focus({ preventScroll: true });
  }, [inline, activeRendered, viewport, scroller]);

  function revealDraft(draft) {
    // Mounted cells can still sit behind frozen rows or columns. Only change
    // the row section if the draft is outside it and isn't pinned.
    refocusInline.current = draft;
    const target = { ...draft.at, focus: false };
    if (segmentAt(target.position) === segment || pinnedRows(target.position)) revealCell(target);
    else pick(target, true, true);
  }

  function choose(at, extend = false) {
    if (busy) return;
    pick(at, extend);
    scroller.current.focus({ preventScroll: true });
  }
  function commitInline(dataRevision = info.dataRevision) {
    if (inlineCommit.current) return inlineCommit.current;
    if (!inline) return;
    if (!onQuickEdit || inline.sheet !== info.index || inline.id !== selectedId) return Promise.resolve(false);
    if (inline.dataRevision !== dataRevision || awaitingText) {
      setInline(null);
      return;
    }
    const text = input.current?.value ?? inline.text;
    const draft = text === inline.text ? inline : { ...inline, text };
    if (draft !== inline) setInline(draft);
    const pending = onQuickEdit({ ...draft.at, sheet: draft.sheet }, text).then((updated) => {
      if (updated) setInline((current) => current === draft ? null : current);
      else if (scroller.current) revealDraft(draft);
      return updated || false;
    }).finally(() => { inlineCommit.current = null; });
    inlineCommit.current = pending;
    return pending;
  }
  async function inlineKey(event) {
    event.stopPropagation();
    if (composingInput.current === event.currentTarget || isCompositionKey(event)) return;
    if (event.key === 'Escape' || event.key === 'Enter' && awaitingText) {
      event.preventDefault();
      if (!inlineCommit.current) {
        setInline(null);
        scroller.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (inlineCommit.current) return;
    const field = event.currentTarget;
    const { ownerDocument } = field;
    if (await commitInline()) {
      if (ownerDocument.activeElement === field || ownerDocument.activeElement === ownerDocument.body) {
        scroller.current?.focus({ preventScroll: true });
      }
    }
  }
  async function key(event) {
    if (event.target !== event.currentTarget || event.defaultPrevented) return;
    // The first Process key lets an input method start typing in the selected cell.
    const startComposition = event.key === 'Process' && !event.nativeEvent.isComposing;
    if (!startComposition && isCompositionKey(event)) return;
    if (event.ctrlKey || event.metaKey || event.altKey || busy) return;
    if (['Enter', 'F2'].includes(event.key) && selection && onEdit) { event.preventDefault(); onEdit(); return; }
    if (onQuickEdit && selection && activeRendered && !info.protectedSheet &&
        (event.key.length === 1 || event.key === 'Delete' || startComposition)) {
      if (!startComposition) event.preventDefault();
      const source = allRows.find(({ row }) => row === selection.row);
      const cell = visibleAnchors.get(anchorKey(selection.row, selection.col)) ?? source?.cells[columnSlots.get(positions[selection.col])];
      if (cell?.locked || cell?.formula) return;
      const text = event.key.length === 1 ? event.key : '';
      const draft = { id: selectedId, sheet: info.index, dataRevision: info.dataRevision, startedByIme: startComposition,
        at: { row: selection.row, col: selection.col, position: selection.position }, text };
      setInline(draft);
      revealDraft(draft);
      return;
    }
    const page = Math.max(1, Math.floor((viewport.h - stickyHeight) / rowSize) - 1);
    const movement = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-page, 0], PageDown: [page, 0] };
    if (!Object.hasOwn(movement, event.key) || !visible || !columns.length) return;
    event.preventDefault();
    const [dy, dx] = movement[event.key];
    const pos = clamp((selection?.position ?? base) + (selection ? dy : 0), 0, visible - 1);
    const slot = clamp((positions[selection?.col] ?? 0) + (selection ? dx : 0), 0, columns.length - 1);
    const col = columns[slot];
    try {
      const entry = allRows.find(({ position }) => position === pos) ??
        (await client.call('window', { offset: pos, count: 1, left: col, columns: 1, physical })).rows[0];
      if (!entry) return;
      const merged = [...findMerges([entry])].find((area) => containsCell(area, entry.row, col));
      if (merged && selection && containsCell(merged, selection.row, selection.col) && dx) {
        const end = dx > 0 ? merged.right + 1 : merged.left - 1;
        const beyond = dx > 0 ? columns.find((next) => next >= end) : columns.findLast((next) => next <= end);
        if (beyond !== undefined) pick({ row: entry.row, col: beyond, position: pos }, event.shiftKey, true);
        return;
      }
      pick({ row: merged?.top ?? entry.row, col: merged?.left ?? col, position: pos }, event.shiftKey, true);
    } catch { /* The enclosing workspace reports worker and file errors. */ }
  }

  function resizeColumn(col, width) {
    setManualWidths(current => ({ ...current, [info.index + ':' + col]:
      width === undefined ? undefined : clamp(width, minimumColumn, maximumColumn) }));
  }
  function resizeHandle(col, name, width) {
    if (physical) return null;
    return <span className="sheet-resize-column" role="separator" aria-orientation="vertical" aria-label={name}
      aria-valuemin={minimumColumn} aria-valuemax={maximumColumn} aria-valuenow={Math.min(width, maximumColumn)} tabIndex={0}
      title={autoFitHint} aria-description={autoFitHint}
      onClick={event => event.stopPropagation()}
      onPointerDown={event => {
        if (event.button !== 0) return;
        resizing.current = { col, x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = resizing.current;
        if (start?.col === col) resizeColumn(col, start.width + event.clientX - start.x);
      }}
      onLostPointerCapture={() => { resizing.current = null; }}
      onDoubleClick={event => { event.stopPropagation(); resizeColumn(col, undefined); }}
      onKeyDown={event => {
        if (isCompositionKey(event) || !['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
        event.preventDefault();
        resizeColumn(col, event.key === 'Home' ? undefined : width + (event.key === 'ArrowRight' ? 8 : -8));
      }} />;
  }
  const sortState = col => sort?.col === col ? sort.desc ? 'descending' : 'ascending' : undefined;
  const rowHeader = (top) => ({ top, height: rowSize, width: railSize });

  function renderRow({ row, cells, position, index }) {
    const frozenRow = index !== undefined;
    const dataHeader = pinHeader && row === headerRow;
    const mergedCells = (frozenRow ? stickyMerges : bodyMerges).cells.get(row);
    const top = frozenRow ? letterBand + index * rowSize : rowTop(position);
    function renderCell(slot) {
      const merge = mergedCells?.get(slot);
      if (merge && (merge.row !== row || merge.slot !== slot)) return null;
      const col = columns[slot];
      const at = { row: merge?.area.top ?? row, col: merge?.area.left ?? col, position };
      const heading = dataHeader && !merge;
      const id = address(at.row, at.col);
      const column = columnName(col);
      const start = merge?.left ?? slot;
      const width = edges[(merge?.right ?? slot) + 1] - edges[start];
      const primary = !merge || merge.area.top === row || !allRows.some(({ row }) => row === merge.area.top);
      const active = primary && selectedId === id;
      const cell = merge ? visibleAnchors.get(anchorKey(at.row, at.col)) : cells[columnSlots.get(slot)];
      const withoutResult = cell?.missingResult || cell?.staleResult;
      const value = cell?.staleResult ? staleResult : cell?.missingResult ? missingResult : cell?.value || cell?.href;
      const shaded = selection?.area && containsCell(selection.area, at.row, at.col);
      const editing = active && inline?.id === id;
      const bar = cell?.appearance?.dataBar;
      const cellHeight = merge ? (merge.end - merge.start + 1) * rowSize : rowSize;
      return <div key={col} className={'sheet-cell type-' + (cell?.type ?? 'empty') + (shaded ? ' in-selection' : '') + (active ? ' chosen' : '')}
        id={primary ? idPrefix + id : undefined} data-cell={primary ? id : undefined}
        role={heading ? 'columnheader' : 'gridcell'} aria-colindex={start + 2} aria-selected={Boolean(shaded)}
        aria-colspan={merge ? merge.right - merge.left + 1 : undefined} aria-rowspan={merge ? merge.end - merge.start + 1 : undefined}
        aria-sort={heading ? sortState(col) : undefined} aria-label={heading ? value || column : undefined}
        title={cell?.original ?? value} style={{ left: edges[start], width,
          ...(merge && { height: cellHeight }), ...visualStyle(cell?.appearance, rowSize, font) }}
        onClick={(event) => choose(at, event.shiftKey)}
        onDoubleClick={onEdit ? () => onEdit(at) : undefined}>
        {cell?.formula && <i className="sheet-formula-mark" aria-label={t('公式', 'Formula')} />}
        {cell?.comment !== undefined && <i className="sheet-comment-mark" aria-label={t('批注', 'Comment')} title={cell.comment} />}
        {bar && <span className="sheet-data-bar" aria-hidden="true">{worksheetBarArtwork(bar, width, cellHeight).map((shape, index) =>
          <i key={index} style={{ left: shape.x * 100 + '%', top: shape.y * 100 + '%', width: shape.width * 100 + '%',
            height: shape.height * 100 + '%', background: shape.fade ?
              'linear-gradient(to ' + shape.fade + ',' + shape.color + ',' + shape.endColor + ')' : shape.color }} />)}</span>}
        {editing ? <input className="sheet-inline-edit" aria-label={t('编辑单元格 {cell}', 'Edit cell {cell}', { cell: id })}
          ref={input} dir="auto" value={inline.text} readOnly={Boolean(inlineCommit.current)}
          onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            if (!inlineCommit.current) setInline({ ...inline, text: event.target.value,
              startedByIme: inline.startedByIme && composingInput.current === event.currentTarget });
          }}
          onCompositionStart={(event) => { composingInput.current = event.currentTarget; }}
          onCompositionEnd={(event) => {
            composingInput.current = null;
            if (inline.startedByIme && event.data) setInline({ ...inline, text: event.currentTarget.value, startedByIme: false });
          }}
          onBlur={() => { composingInput.current = null; }}
          onKeyDown={inlineKey} /> :
          primary && (bar?.showValue !== false || withoutResult) && <bdi className={'sheet-cell-text' + (withoutResult ? ' sheet-missing-result' : '')}
            dir={cell?.type === 'n' && !withoutResult ? 'ltr' : 'auto'}>
            {cell?.href ? <a href={cell.href} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}>{value}</a> : value}
          </bdi>}
        {heading && sort && <button className="sheet-heading-sort" type="button"
          aria-label={t('按 {name} 列排序', 'Sort column {name}', { name: column })}
          onClick={event => { event.stopPropagation(); sort.change(col); }} />}
        {heading && resizeHandle(col, column, width)}
      </div>;
    }
    return <div className={'sheet-row' + (dataHeader ? ' sheet-data-header' : '')} key={row} role="row"
      aria-rowindex={position + (letterBand ? 2 : 1)} style={{ top, height: rowSize }}>
      {!!fixedSlots.length && <div className="sheet-frozen-columns" role="presentation" style={{ width: stickyWidth }}>{fixedSlots.map(renderCell)}</div>}
      <span className={frozenRow ? 'sheet-frozen-number' : 'sr-only'} role="rowheader" aria-colindex={1}>{row + 1}</span>
      {movingSlots.map(renderCell)}
    </div>;
  }

  function letter(slot) {
    const col = columns[slot];
    const name = columnName(col);
    const width = edges[slot + 1] - edges[slot];
    return <span role="columnheader" className="sheet-letter" key={col} aria-colindex={slot + 2}
      aria-sort={pinHeader ? undefined : sortState(col)} style={{ left: edges[slot], width }}>
      {sort && !pinHeader ? <button type="button" aria-label={t('按 {name} 列排序', 'Sort column {name}', { name })} onClick={() => sort.change(col)}>{name}
        {sort.col === col && <span aria-hidden="true">{sort.desc ? '↓' : '↑'}</span>}</button> : <span>{name}</span>}
      {resizeHandle(col, name, width)}
    </span>;
  }
  const hiddenCount = (grid?.hiddenRowCount ?? 0) + (grid?.hiddenColumnCount ?? 0);
  const descriptionId = hiddenCount ? idPrefix + 'hidden' : undefined;
  return <>
    {descriptionId && <div className="sheet-visibility" id={descriptionId}>
      {grid.hiddenRowCount > 0 && <span>{t('隐藏行 {count}', 'Hidden rows {count}', { count: formatNumber(grid.hiddenRowCount) })}</span>}
      {grid.hiddenColumnCount > 0 && <span>{t('隐藏列 {count}', 'Hidden columns {count}', { count: formatNumber(grid.hiddenColumnCount) })}</span>}
    </div>}
    <div className="sheet-scroll" dir="ltr" ref={scroller} onScroll={sync} onKeyDown={key} role="grid" tabIndex="0"
      aria-label={t('工作表单元格', 'Worksheet cells')} aria-describedby={descriptionId}
      aria-rowcount={visible + Number(Boolean(letterBand))} aria-colcount={columns.length + 1}
      aria-activedescendant={selectedId && activeRendered ? idPrefix + selectedId : undefined}
      onCopy={(event) => { if (gridOwnsClipboard(event) && selection && onCopy?.(event)) event.preventDefault(); }}
      onPaste={(event) => {
        if (!gridOwnsClipboard(event) || !selection || busy || !onPaste) return;
        const value = readWorksheetClipboard(event.clipboardData);
        if (!value) return;
        event.preventDefault(); event.stopPropagation(); onPaste(value);
      }}>
      <div className="sheet-plane" style={{ width: contentWidth,
        height: stickyHeight + (height - sectionFrozen - sectionHeader) * rowSize, '--sheet-first': railSize + 'px',
        '--sheet-row-size': rowSize + 'px', '--sheet-letter-size': headerSize + 'px' }}>
        <div className="sheet-head" style={{ height: stickyHeight }}>
          {letterBand > 0 && <div className="sheet-column-band" role="row" style={{ height: headerSize }} aria-rowindex={1}>
            {movingSlots.map(letter)}
            {!!fixedSlots.length && <div className="sheet-frozen-columns" role="presentation" style={{ width: stickyWidth }}>{fixedSlots.map(letter)}</div>}
            <span role="columnheader" className="sheet-corner" aria-label={t('行号', 'Row numbers')}>#</span>
          </div>}
          {stickyRows.map(renderRow)}
        </div>
        <div className="sheet-row-band" aria-hidden="true" style={{ width: railSize, marginTop: -stickyHeight }}>
          {bodyRows.map((entry) =>
            <span className={'sheet-row-label' + (selection?.row === entry.row ? ' active' : '')} key={entry.row}
              style={rowHeader(rowTop(entry.position))}>{entry.row + 1}</span>)}
        </div>
        {bodyRows.map(renderRow)}
        {height === 0 && <p className="sheet-message" dir="auto">{t('没有可显示的行。', 'No rows to show.')}</p>}
        {height > 0 && columns.length === 0 && <p className="sheet-message" dir="auto">{t('没有可显示的列。', 'No columns to show.')}</p>}
        {request.error && <p className="sheet-message error-text" role="alert">{request.error}</p>}
      </div>
    </div>
  </>;
}
