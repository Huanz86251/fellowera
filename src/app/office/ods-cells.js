// Calc supports 16,384 columns. Store contiguous hidden intervals, never
// expand XML repeats into individual column declarations or cells.
const limit = 16384;
const rowLimit = 1048576;

export function calcCells(read, select) {
  const ranges = [];
  let width = 0;
  let column = 0;

  // A merge can start on a hidden row but print on a later visible row.
  // Retain only languages whose span reaches farther than earlier ones.
  const pending = [];
  const merges = new WeakMap();
  let row = 0, hiddenRow = false;
  function defer(language, parents) {
    if (!hiddenRow) return false;
    const through = merges.get(parents.findLast(tag => merges.has(tag)));
    if (!through) return false;
    if (pending.at(-1)?.through <= row) pending.length = 0;
    if (pending.length < limit && through > (pending.at(-1)?.through ?? row)) pending.push({ through, language });
    return true;
  }

  function count(tag, name, max = limit) {
    const n = Number(read(tag, name));
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : 1;
  }

  function hidden(tag) {
    if (tag.local === 'table') {
      row = 0;
      pending.length = 0;
      hiddenRow = false;
      width = 0;
      ranges.length = 0;
    } else if (tag.local === 'table-column' && width < limit) {
      const start = width;
      width = Math.min(limit, width + count(tag, 'number-columns-repeated'));
      // Collapsing an outline alone does not stop Calc printing its cells.
      const visibility = read(tag, 'visibility');
      if (visibility === 'collapse' || visibility === 'filter') {
        const last = ranges.at(-1);
        if (last?.end === start) last.end = width;
        else ranges.push({ start, end: width });
      }
    } else if (tag.local === 'table-row') {
      column = 0;
      const visibility = read(tag, 'visibility');
      hiddenRow = visibility === 'collapse' || visibility === 'filter';
      if (!hiddenRow && pending.length) {
        const first = pending.find(cell => cell.through > row);
        if (first) select(first.language);
        pending.length = 0;
      }
      row += count(tag, 'number-rows-repeated', rowLimit);
    } else if (tag.local === 'table-cell' || tag.local === 'covered-table-cell') {
      const span = hiddenRow && count(tag, 'number-rows-spanned', rowLimit);
      if (span > 1) merges.set(tag, row + span - 1);
      const skipped = tag.local === 'covered-table-cell' || span === 1;
      if (!ranges.length) return skipped;
      const start = column;
      column += count(tag, 'number-columns-repeated');
      if (skipped) return true;
      // A single repeated cell can cross thousands of disjoint intervals.
      let low = 0;
      let high = ranges.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (ranges[mid].end <= start) low = mid + 1;
        else high = mid;
      }
      const range = ranges[low];
      // Covered cells advance the cursor separately. A merged cell prints
      // if any part of its span is visible, just like a repeated cell.
      return range && range.start <= start && column <= range.end &&
        start + count(tag, 'number-columns-spanned') <= range.end;
    }
  }

  return { hidden, defer };
}
