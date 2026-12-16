import { readingLayout } from './layout.js';
import { wordBoxUnion, wordTagRegion } from './pdf-word-tags.js';

export function wordTableFragments(records, selected) {
  const pages = new Map();
  const incomplete = new Set();
  for (const record of records) {
    const rows = Array.from({ length: record.rowCount }, () => new Set());
    let splitCell = false;
    for (const cell of record.cells) {
      const owners = new Set(cell.places.flatMap((part) => part.marks.length ? [part.page] : []));
      if (!owners.size && cell.page) owners.add(cell.page);
      if (owners.size > 1) splitCell = true;
      for (const owner of owners) rows[cell.row].add(owner);
    }
    // A completely empty row between two rows on the same page still belongs to that page.
    for (let index = 0; index < rows.length;) {
      if (rows[index].size) { index++; continue; }
      let end = index + 1;
      while (end < rows.length && !rows[end].size) end++;
      const previous = rows[index - 1], following = rows[end];
      const owner = previous?.size === 1 ? previous.values().next().value : undefined;
      if (owner && following?.size === 1 && following.has(owner)) {
        for (let to = index; to < end; to++) rows[to].add(owner);
      }
      index = end;
    }
    if (splitCell || rows.some((owners) => owners.size !== 1)) {
      for (const page of record.pages) if (selected.has(page)) incomplete.add(page);
      continue;
    }
    const owners = rows.map((row) => row.values().next().value);
    for (let first = 0; first < owners.length;) {
      const page = owners[first];
      let end = first + 1;
      while (owners[end] === page) end++;
      if (selected.has(page)) {
        const cells = record.cells.flatMap((cell) => {
          const from = Math.max(first, cell.row), to = Math.min(end, cell.row + cell.rowSpan);
          if (to <= from) return [];
          const continuation = cell.row < first;
          const location = continuation ? undefined : cell.places.find((part) => part.page === page);
          return [{ row: from - first, column: cell.column, rowSpan: to - from, colSpan: cell.colSpan,
            header: cell.role === 'TH', scope: cell.scope, marks: location?.marks ?? [],
            bounds: !continuation && cell.layoutPage === page ? cell.bounds : undefined,
            declaredWidth: cell.declaredWidth,
            rectangles: location?.rectangles ?? [] }];
        });
        if (!pages.has(page)) pages.set(page, []);
        pages.get(page).push({ rowCount: end - first, columns: record.columns, cells });
      }
      first = end;
    }
  }
  return { pages, incomplete };
}

function columnEdges(count, cells) {
  const edges = Array.from({ length: count + 1 }, () => []);
  const widths = Array.from({ length: count }, () => []);
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const { column, colSpan, layout, declaredWidth } of cells) {
    if (layout) {
      edges[column].push(layout.x);
      edges[column + colSpan].push(layout.x + layout.width);
    }
    if (colSpan === 1 && declaredWidth) widths[column].push(declaredWidth);
  }
  const points = edges.map(median);
  if (points.every((point, index) => Number.isFinite(point) && (!index || point > points[index - 1]))) {
    return points.map((point) => (point - points[0]) / (points.at(-1) - points[0]));
  }
  const steps = widths.map(median);
  const total = steps.reduce((sum, step) => sum + step, 0);
  if (total > 0 && Number.isFinite(total)) {
    const boundaries = [0];
    for (const step of steps.slice(0, -1)) boundaries.push(boundaries.at(-1) + step / total);
    return [...boundaries, 1];
  }
  return edges.map((_, index) => index / count);
}

export function recoverWordTaggedTables(fragments, view, marked, project) {
  const output = { tables: [], used: new Set(), review: false };
  if (!fragments?.length) return output;
  if (!marked) return { ...output, review: true };
  const occupied = (item) => output.used.has(item);
  for (const fragment of fragments) {
    const rows = Array.from({ length: fragment.rowCount }, () => []);
    const used = new Set();
    const positions = [];
    let failed = false;
    for (const { row, column, rowSpan, colSpan, header, scope, marks, bounds, rectangles, declaredWidth } of fragment.cells) {
      const { layout, region } = wordTagRegion(view, bounds, rectangles);
      const runs = marked.take(marks, region, used, occupied);
      if (!runs) { failed = true; break; }
      const layoutText = readingLayout(runs, view.width, project, { retainRuns: true, retainGeometry: true, detectColumns: false });
      const lines = layoutText.lines ?? [];
      const parts = lines.flatMap((line, index) => [...(index ? [{ text: '\n' }] : []), ...(line.parts ?? [{ text: line.text }])]);
      const text = parts.map((part) => part.text).join('') || layoutText.text || '';
      rows[row].push({ text, ...(parts.length && { parts }), column, rowSpan, colSpan, header, scope });
      const box = region ?? wordBoxUnion(runs.map(marked.bounds));
      positions.push({ column, colSpan, layout, box, declaredWidth });
    }
    const area = wordBoxUnion(positions.flatMap(({ box }) => box ? [box] : []));
    if (failed || !used.size || !area?.width || !area.height) { output.review = true; continue; }
    for (const row of rows) row.sort((left, right) => left.column - right.column);
    for (const item of used) output.used.add(item);
    output.tables.push({ kind: 'table', cells: rows, columns: columnEdges(fragment.columns, positions), area });
  }
  return output;
}
