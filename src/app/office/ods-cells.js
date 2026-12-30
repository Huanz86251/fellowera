// Calc supports 16,384 columns. Store contiguous hidden intervals, never
// expand XML repeats into individual column declarations or cells.
const limit = 16384;
const rowLimit = 1048576;

export function calcCells(read, select) {
  const ranges = [];
  // With multiple print areas, keep the first language of the earliest
  // area encountered. A hit in area zero can be used immediately.
  let areas = [], rowStart = 0, priority = 0, preferred;
  function begin(printAreas) {
    areas = printAreas;
    preferred = undefined;
  }
  function remember(language, order) {
    if (!order) select(language);
    else if (!preferred || order < preferred.order) preferred = { order, language };
  }
  function finish() {
    if (preferred) select(preferred.language);
  }

  const defaults = [];
  let width = 0;
  let column = 0;
  let styleColumn, rowStyle;

  // Both hidden columns and column styles are sorted, disjoint runs.
  function containing(runs, start) {
    let low = 0;
    let high = runs.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (runs[mid].end <= start) low = mid + 1;
      else high = mid;
    }
    if (runs[low]?.start <= start) return runs[low];
  }

  function firstVisible(start, end) {
    const first = containing(ranges, start)?.end ?? start;
    if (first < end) return first;
  }

  function declaredDefault(tag) {
    const name = read(tag, 'default-cell-style-name');
    if (name && name.length <= 256) return Array.from(name).join('');
  }

  function defaultStyle() {
    return rowStyle ?? containing(defaults, styleColumn)?.style;
  }

  // A merge can start on a hidden row but print on a later visible row.
  // Retain only languages whose span reaches farther than earlier ones.
  const pending = [];
  let furthest = 0;
  const merges = new WeakMap();
  let row = 0, hiddenRow = false;
  function defer(language, parents) {
    if (!hiddenRow) {
      if (!priority) return false;
      remember(language, priority);
      return true;
    }
    const through = merges.get(parents.findLast(tag => merges.has(tag)));
    if (!through) return false;
    if (furthest <= row) pending.length = 0;
    const previous = pending.at(-1);
    if (pending.length < limit && (!previous || through > previous.through || priority !== previous.priority)) {
      pending.push({ through, language, priority });
      furthest = Math.max(furthest, through);
    }
    return true;
  }

  function count(tag, name, max = limit) {
    const n = Number(read(tag, name));
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : 1;
  }

  function hidden(tag) {
    if (tag.local === 'table') {
      row = 0;
      furthest = 0;
      pending.length = 0;
      hiddenRow = false;
      width = 0;
      ranges.length = 0;
      defaults.length = 0;
      rowStyle = undefined;
    } else if (tag.local === 'table-column' && width < limit) {
      const start = width;
      width = Math.min(limit, width + count(tag, 'number-columns-repeated'));
      const style = declaredDefault(tag);
      if (style) defaults.push({ start, end: width, style });
      // Collapsing an outline alone does not stop Calc printing its cells.
      const visibility = read(tag, 'visibility');
      if (visibility === 'collapse' || visibility === 'filter') {
        const last = ranges.at(-1);
        if (last?.end === start) last.end = width;
        else ranges.push({ start, end: width });
      }
    } else if (tag.local === 'table-row') {
      column = 0;
      rowStyle = declaredDefault(tag);
      const visibility = read(tag, 'visibility');
      hiddenRow = visibility === 'collapse' || visibility === 'filter';
      if (!hiddenRow && pending.length) {
        for (const cell of pending) {
          if (cell.through <= row) continue;
          remember(cell.language, cell.priority);
          if (!cell.priority) break;
        }
        furthest = 0;
        pending.length = 0;
      }
      rowStart = row;
      row += count(tag, 'number-rows-repeated', rowLimit);
    } else if (tag.local === 'table-cell' || tag.local === 'covered-table-cell') {
      const span = hiddenRow && count(tag, 'number-rows-spanned', rowLimit);
      if (span > 1) merges.set(tag, row + span - 1);
      const skipped = tag.local === 'covered-table-cell' || span === 1;
      priority = 0;
      if (!ranges.length && !defaults.length && !areas.length) return skipped;
      const start = column;
      column += count(tag, 'number-columns-repeated');
      if (skipped) return true;
      // Repeated cells take the first visible column's style. For a merge
      // the style still belongs to its anchor, even if that column is hidden.
      const end = Math.max(column, start + count(tag, 'number-columns-spanned'));
      let first;
      if (areas.length) {
        // The source is row-major, while a later cell may print on an earlier page.
        const bottom = row + count(tag, 'number-rows-spanned', rowLimit) - 1;
        for (const area of areas) {
          if (area.top < bottom && rowStart < area.bottom) {
            first = firstVisible(Math.max(area.left, start), Math.min(area.right, end));
            if (first !== undefined) {
              if (span > 1) merges.set(tag, Math.min(bottom, area.bottom));
              break;
            }
          }
          priority++;
        }
      } else first = firstVisible(start, end);
      if (first === undefined) return true;
      styleColumn = first < column ? first : start;
    }
  }

  return { hidden, defer, defaultStyle, begin, finish };
}
