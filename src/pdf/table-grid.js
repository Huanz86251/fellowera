export const tablePageLimit = 24;
export const tableRegionLimit = 12;
export const tableColumnLimit = 64;
export const tableRowLimit = 500;

const center = (run) => run.y + run.height * .6;
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rulingTolerance = (scale) => Math.max(2, scale * 1.6);

function completeOuterEdges(guides, strokes, tolerance) {
  if (guides.length < 2) return guides;
  const first = guides[0];
  const last = guides.at(-1);
  const across = strokes.filter(({ start, end }) => start <= first + tolerance && end >= last - tolerance);
  if (across.length < 3 || across.length < Math.ceil(strokes.length * .7)) return guides;
  const minimum = Math.ceil(across.length * .7);
  function supportedEdge(key) {
    const points = across.map((stroke) => stroke[key]);
    const edge = median(points);
    return points.filter((point) => Math.abs(point - edge) <= tolerance).length >= minimum ? edge : null;
  }
  // Repeated stroke endpoints can define an outer cell when its perpendicular border is absent.
  const start = supportedEdge('start');
  const end = supportedEdge('end');
  return [...(start !== null && start < first - 2 * tolerance ? [start] : []),
    ...guides, ...(end !== null && end > last + 2 * tolerance ? [end] : [])];
}

export function tableRuleAreas(horizontal, vertical, width, height, scale) {
  function candidates(strokes, minimum) {
    return strokes.filter((edge) => edge.end - edge.start >= minimum)
      .sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 512);
  }
  const across = candidates(horizontal, Math.max(14 * scale, width * .06));
  const down = candidates(vertical, Math.max(14 * scale, height * .04));
  const roots = Array.from({ length: across.length + down.length }, (_, index) => index);
  const count = new Uint16Array(roots.length);
  const tolerance = rulingTolerance(scale);
  function root(index) {
    while (roots[index] !== index) {
      roots[index] = roots[roots[index]];
      index = roots[index];
    }
    return index;
  }
  across.forEach((row, i) => down.forEach((col, j) => {
    if (col.at < row.start - tolerance || col.at > row.end + tolerance ||
        row.at < col.start - tolerance || row.at > col.end + tolerance) return;
    const k = across.length + j;
    roots[root(k)] = root(i);
    count[i]++;
    count[k]++;
  }));
  const groups = new Map();
  [...across, ...down].forEach((edge, index) => {
    if (count[index] < 2) return;
    const id = root(index);
    if (!groups.has(id)) groups.set(id, { horizontal: [], vertical: [] });
    groups.get(id)[index < across.length ? 'horizontal' : 'vertical'].push(edge);
  });
  const grids = [];
  for (const strokes of groups.values()) {
    const columns = completeOuterEdges(separate(strokes.vertical.map((edge) => edge.at), tolerance), strokes.horizontal, tolerance);
    const rows = completeOuterEdges(separate(strokes.horizontal.map((edge) => edge.at), tolerance), strokes.vertical, tolerance);
    if (columns.length < 2 || rows.length < 2 || columns.length + rows.length < 5) continue;
    const size = (columns.at(-1) - columns[0]) * (rows.at(-1) - rows[0]);
    const strength = size * Math.sqrt((columns.length - 1) * (rows.length - 1));
    if (strength > 0) grids.push({ strength, columns, rows, strokes });
  }
  return grids.sort((a, b) => b.strength - a.strength).map(({ columns, rows, strokes }) => ({ columns, rows, strokes }));
}

export const tableRules = (...geometry) => tableRuleAreas(...geometry)[0] ?? null;

export function trimBlankTableTail({ area, rulings, scale, runs, recognized, unread = [], ignored }) {
  const { rows, strokes } = rulings;
  if (recognized || unread.length || ignored || rows.length < 3) return area;
  const tolerance = rulingTolerance(scale);
  const end = rows.at(-1);
  // Clipped vertical strokes can infer an edge without a horizontal rule.
  if (Math.abs(end - area.height * scale) > tolerance || strokes.horizontal.some(({ at }) => Math.abs(at - end) <= tolerance)) return area;
  const height = rows.at(-2) / scale;
  if (height < 10 || height >= area.height || runs.some(({ y, height: runHeight }) => y + runHeight > area.y + height)) return area;
  return { ...area, height };
}

function separate(values, tolerance) {
  const groups = [];
  for (const value of values.sort((a, b) => a - b)) {
    if (groups.length && value - groups.at(-1)[0] <= tolerance) groups.at(-1).push(value);
    else groups.push([value]);
  }
  return groups.map(median);
}

export function runInTableArea(run, { x, y, width, height }) {
  const middle = run.x + run.width * .5;
  const baseline = center(run);
  return middle >= x && middle <= x + width && baseline >= y && baseline <= y + height;
}

function physicalLines(runs, size) {
  const lines = [];
  for (const run of [...runs].sort((a, b) => center(a) - center(b) || a.x - b.x)) {
    const previous = lines.at(-1);
    if (previous && center(run) - previous.y <= Math.max(1.4, Math.min(run.height, size) * .37)) previous.runs.push(run);
    else lines.push({ y: center(run), runs: [run] });
  }
  for (const line of lines) line.runs.sort((a, b) => a.x - b.x);
  return lines;
}

function whitespaceColumns(lines, area, size) {
  if (lines.length < 2) return [];
  const events = [];
  const put = (start, end, whitespace) => {
    if (end > start) events.push({ at: start, whitespace, count: 1 }, { at: end, whitespace, count: -1 });
  };
  for (const line of lines) {
    let right = -Infinity;
    for (const run of line.runs) {
      if (run.x - right >= Math.max(size * .73, 4) && Number.isFinite(right)) put(right + size * .2, run.x - size * .2, true);
      put(run.x, run.x + run.width, false);
      right = Math.max(right, run.x + run.width);
    }
  }
  events.sort((a, b) => a.at - b.at);
  const gaps = [];
  const support = Math.max(2, Math.ceil(lines.filter((line) => line.runs.length > 1).length * .43));
  const conflicts = Math.floor(lines.length * .12);
  let whitespace = 0;
  let occupied = 0;
  let previous;
  for (const event of events) {
    if (previous !== undefined && event.at > previous && whitespace >= support && occupied <= conflicts) {
      if (gaps.at(-1)?.end === previous) gaps.at(-1).end = event.at;
      else gaps.push({ start: previous, end: event.at });
    }
    if (event.whitespace) whitespace += event.count;
    else occupied += event.count;
    previous = event.at;
  }
  return gaps.filter((gap) => gap.end - gap.start >= Math.max(2, size * .27))
    .map(({ start, end }) => (start + (end - start) * .58 - area.x) / area.width)
    .filter((fraction) => fraction > .005 && fraction < .995);
}

function columnOf(run, area, guides) {
  const fraction = (run.x + run.width * .5 - area.x) / area.width;
  const index = guides.findIndex((boundary) => fraction < boundary);
  return index < 0 ? guides.length : index;
}

function rowOf(run, area, guides) {
  const index = guides.findIndex((edge) => (center(run) - area.y) / area.height < edge);
  return index < 0 ? guides.length : index;
}

export function tableContainsBox(area, box) {
  return box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width &&
    box.y + box.height <= area.y + area.height;
}

function openRows(lines, area, guides, size) {
  const fragments = lines.map((line) => {
    const columns = new Set(line.runs.map((run) => columnOf(run, area, guides)));
    return { ...line, columns, anchor: columns.size > 1 || columns.has(0) };
  });
  const anchors = fragments.filter((line) => line.anchor);
  const step = anchors.length >= 3 ? median(anchors.slice(1).map((line, index) => line.y - anchors[index].y)) : 0;
  const rows = [];
  for (const line of fragments) {
    const previous = rows.at(-1);
    const gap = previous ? line.y - previous.last : 0;
    if (previous && !line.anchor && gap < Math.min(size * 1.65, step * .69) &&
        previous.columns.has(line.columns.values().next().value)) {
      previous.lines.push(line);
      previous.last = line.y;
    } else rows.push({ lines: [line], columns: line.columns, first: line.y, last: line.y });
  }
  return { groups: rows.map((row) => row.lines), guides: rows.slice(1).map((row, index) =>
    ((row.first + rows[index].last) / 2 - area.y) / area.height) };
}

function fixedRows(lines, area, guides) {
  const groups = Array.from({ length: guides.length + 1 }, () => []);
  for (const line of lines) {
    // Within a ruled grid each run keeps its own baseline for independently aligned cells.
    const split = new Map();
    for (const run of line.runs) {
      const row = rowOf(run, area, guides);
      if (!split.has(row)) split.set(row, []);
      split.get(row).push(run);
    }
    for (const [row, runs] of split) groups[row].push({ runs });
  }
  return { groups, guides };
}

function cellLine(runs, sourceRuns, offset) {
  const rtl = runs.filter((run) => run.rtl).length > runs.length / 2;
  const ordered = rtl ? [...runs].reverse() : runs;
  let text = '';
  let previous;
  for (const run of ordered) {
    if (previous) {
      const gap = rtl ? previous.x - (run.x + run.width) : run.x - (previous.x + previous.width);
      const adjoiningHan = /\p{Script=Han}$/u.test(previous.text) && /^\p{Script=Han}/u.test(run.text);
      if (!adjoiningHan && (previous.spaceAfter || run.spaceBefore || gap > run.height * .13)) text += ' ';
    }
    sourceRuns?.push({ run, offset: offset + text.length });
    text += run.text;
    previous = run;
  }
  return text;
}

export function tableGrid({ area, runs, rules, unread = [] }, adjustedColumns, { retainRuns = false } = {}) {
  const size = median(runs.map((run) => run.height)) ?? 10;
  const lines = physicalLines(runs, size);
  const columns = adjustedColumns ?? rules?.columns ?? whitespaceColumns(lines, area, size);
  const rows = rules ? fixedRows(lines, area, rules.rows) : openRows(lines, area, columns, size);
  if (columns.length + 1 > tableColumnLimit || rows.groups.length > tableRowLimit) {
    throw new Error('Select a smaller table. Each page can have up to 500 rows and 64 columns.');
  }
  const fractions = columns.map((guide) => area.x + guide * area.width);
  const cells = rows.groups.map((group) => {
    const row = Array.from({ length: columns.length + 1 }, () => ({ text: '', low: false, crossing: false }));
    for (const line of group) {
      const parts = Array.from({ length: row.length }, () => []);
      for (const run of line.runs) parts[columnOf(run, area, columns)].push(run);
      parts.forEach((pieces, col) => {
        if (!pieces.length) return;
        const cell = row[col];
        if (cell.text) cell.text += '\n';
        const sourceRuns = retainRuns ? (cell.sourceRuns ??= []) : undefined;
        cell.text += cellLine(pieces, sourceRuns, cell.text.length);
        cell.low ||= pieces.some((run) => Number.isFinite(run.confidence) && run.confidence < 76);
        cell.crossing ||= pieces.some((run) => {
          const slack = Math.max(2, run.width * .1);
          return fractions.some((mark) => mark > run.x + slack && mark < run.x + run.width - slack);
        });
      });
    }
    return row;
  });
  const grid = { columns, rows: rows.guides, cells, kind: rules ? 'ruled' : 'aligned' };
  for (const ink of unread) {
    const row = rowOf(ink, area, grid.rows), col = columnOf(ink, area, columns);
    const cell = cells[row]?.[col];
    if (cell?.text === (ink.original ?? '') && tableContainsBox(tableCellBox(area, grid, row, col), ink)) cell.unread ??= ink;
  }
  return grid;
}

function rowSections(line, size) {
  const sections = [];
  for (const run of line.runs) {
    const right = run.x + run.width;
    const last = sections.at(-1);
    if (last && run.x - last.right < Math.max(4, Math.min(size, run.height) * .73)) last.right = Math.max(last.right, right);
    else sections.push({ left: run.x, right });
  }
  return { ...line, sections };
}

function alignedRows(left, right, size) {
  const tolerance = Math.max(1.9, size * .48);
  let matches = 0;
  for (let i = 0, j = 0; i < left.length && j < right.length;) {
    const a = left[i], b = right[j];
    const leading = a.left - b.left, trailing = a.right - b.right;
    if (Math.min(Math.abs(leading), Math.abs(trailing), Math.abs(leading + trailing) / 2) <= tolerance) {
      matches++;
      i++;
      j++;
    } else if (leading + trailing < 0) i++;
    else j++;
  }
  return matches >= Math.max(2, Math.ceil(Math.min(left.length, right.length) * .55));
}

function wrappedLines(lines, previous, step, size) {
  return lines.every(({ y, sections }) => {
    const [part] = sections;
    if (sections.length !== 1 || y - previous.y >= Math.min(size * 1.65, step * .69)) return false;
    // A continued description stays within the same secondary column. A new value in the first column starts a row.
    return previous.sections.slice(1).some(({ left }, index) => Math.abs(left - part.left) <= Math.max(2, size * .5) &&
      part.right < (previous.sections[index + 2]?.left ?? Infinity) - 1);
  });
}

function completeBand(rows, anchors, spacing, size) {
  const last = anchors.at(-1);
  let end = last + 1;
  while (end < rows.length && wrappedLines([rows[end]], rows[last], spacing, size)) end++;
  return rows.slice(anchors[0], end);
}

function* alignedBands(lines, size) {
  const rows = lines.map((line) => rowSections(line, size));
  let anchors = [];
  let gaps = [];
  for (const [index, row] of rows.entries()) {
    if (row.sections.length < 2) continue;
    const previous = rows[anchors.at(-1)];
    const gap = previous ? row.y - previous.y : 0;
    const spacing = gaps.length ? median(gaps.slice(-5)) : gap;
    if (previous && (gap > Math.min(size * 4.2, spacing * 1.8) || !alignedRows(previous.sections, row.sections, size) ||
        !wrappedLines(rows.slice(anchors.at(-1) + 1, index), previous, spacing, size))) {
      if (anchors.length >= 3) yield completeBand(rows, anchors, spacing, size);
      anchors = [];
      gaps = [];
    }
    if (anchors.length) gaps.push(gap);
    anchors.push(index);
  }
  if (anchors.length >= 3) yield completeBand(rows, anchors, median(gaps.slice(-5)), size);
}

const countsAsData = (value) => /\p{N}/u.test(value) && /^[\p{N}\p{Sc}\s.,+−%:/()\-]+$/u.test(value);
const compactCell = (value) => value.length <= 26 && value.split(/\s+/u).length <= 4 && !/^[•▪◦●]/u.test(value);

function credibleCells({ cells, columns }) {
  const width = columns.length + 1;
  if (width < 2 || cells.length < 3 || cells.some((row) => row.some(({ crossing }) => crossing))) return false;
  const filled = cells.map((row) => row.filter(({ text }) => text).length);
  if (filled.filter((count) => count >= 2).length < cells.length * .8 ||
      filled.reduce((sum, count) => sum + count, 0) < width * cells.length * .6) return false;
  const vertical = Array.from({ length: width }, (_, index) => cells.map((row) => row[index].text).filter(Boolean));
  if (vertical.some((values) => values.length < cells.length * .5)) return false;
  // Parallel paragraphs share indents. Look for a repeated data column or compact cells on both sides of a gutter.
  const data = vertical.some((values) => values.filter(countsAsData).length >= Math.max(2, values.length * .55));
  const compact = vertical.filter((values) => values.filter(compactCell).length >= values.length * .72).length;
  return data || (cells.length >= 4 && compact >= Math.max(2, width - 1));
}

function alignedCandidates(lines, allRuns, page, size, maximum) {
  const candidates = [];
  for (const band of alignedBands(lines, size)) {
    const runs = band.flatMap((line) => line.runs);
    const x = Math.max(page.x, Math.min(...runs.map((run) => run.x)) - 1.25);
    const y = Math.max(page.y, Math.min(...runs.map((run) => run.y)) - 1.25);
    const right = Math.min(page.x + page.width, Math.max(...runs.map((run) => run.x + run.width)) + 1.25);
    const bottom = Math.min(page.y + page.height, Math.max(...runs.map((run) => run.y + run.height)) + 1.25);
    const area = { x, y, width: right - x, height: bottom - y };
    if (area.width < 10 || area.height < 10) continue;
    const input = { area, runs };
    let grid;
    try { grid = tableGrid(input); } catch { continue; }
    if (!credibleCells(grid)) continue;
    // The same displayed box must own precisely these runs on a subsequent read.
    const members = new Set(runs);
    const inside = allRuns.filter((run) => runInTableArea(run, area));
    if (inside.length !== runs.length || inside.some((run) => !members.has(run) ||
        run.x < x - .75 || run.x + run.width > right + .75)) continue;
    candidates.push({ input, grid });
    if (candidates.length >= maximum) break;
  }
  return candidates;
}

function sameRowPositions(left, right, size) {
  const a = left.input.area, b = right.input.area;
  const tolerance = size * .75;
  if (Math.abs(a.y - b.y) > tolerance || Math.abs(a.y + a.height - b.y - b.height) > tolerance) return false;
  const rowEdges = ({ input: { area }, grid }) => grid.rows.map((fraction) => area.y + fraction * area.height);
  const first = rowEdges(left), second = rowEdges(right);
  const common = first.filter((y) => second.some((value) => Math.abs(y - value) <= tolerance)).length;
  return common >= Math.max(first.length, second.length) * .8;
}

function sideBySideTables(lines, allRuns, page, size, maximum) {
  const runs = lines.flatMap((line) => line.runs).sort((a, b) => a.x - b.x);
  let right = -Infinity;
  let gap = size * 5;
  let divider;
  for (const run of runs) {
    if (Number.isFinite(right) && run.x - right > gap) {
      gap = run.x - right;
      divider = (run.x + right) / 2;
    }
    right = Math.max(right, run.x + run.width);
  }
  if (divider === undefined || maximum < 2) return [];
  const left = alignedCandidates(physicalLines(runs.filter((run) => run.x < divider), size), allRuns, page, size, maximum);
  const rightSide = alignedCandidates(physicalLines(runs.filter((run) => run.x >= divider), size), allRuns, page, size, maximum);
  if (!left.length || !rightSide.length) return [];
  // Identically aligned halves may be one wide table. Keep that candidate together.
  if (left.length === rightSide.length && left.every((table, index) => sameRowPositions(table, rightSide[index], size))) return [];
  return [...left, ...rightSide].sort((first, second) => first.input.area.y - second.input.area.y || first.input.area.x - second.input.area.x);
}

export function alignedTableSuggestions(runs, page, reserved = []) {
  const eligible = runs.filter((run) => !run.unsupported && !reserved.some((area) => runInTableArea(run, area)));
  if (eligible.length < 6) return [];
  const size = median(eligible.map(({ height }) => height));
  const lines = physicalLines(eligible, size);
  const tables = [];
  let start = 0;
  const maximum = tableRegionLimit + 1;
  for (let i = 1; i <= lines.length && tables.length < maximum; i++) {
    if (lines[i] && lines[i].y - lines[i - 1].y <= size * 4.2) continue;
    const band = lines.slice(start, i);
    start = i;
    if (band.length < 3) continue;
    const remaining = maximum - tables.length;
    const split = sideBySideTables(band, runs, page, size, remaining);
    tables.push(...(split.length ? split.slice(0, remaining) : alignedCandidates(band, runs, page, size, remaining)));
  }
  return tables;
}

export function tableCellBox(box, grid, row, col) {
  const left = grid.columns[col - 1] ?? 0, right = grid.columns[col] ?? 1;
  const top = grid.rows[row - 1] ?? 0, bottom = grid.rows[row] ?? 1;
  return { x: box.x + left * box.width, y: box.y + top * box.height,
    width: (right - left) * box.width, height: (bottom - top) * box.height };
}

export function tableReviewCellBox({ box, input, grid, layoutEdited }, row, col) {
  const cell = grid.cells[row]?.[col];
  if (!cell) return undefined;
  if (!cell.unread) return layoutEdited ? undefined : tableCellBox(box, grid, row, col);
  const { x, y, width, height } = cell.unread;
  const { area } = input;
  const scaleX = box.width / area.width, scaleY = box.height / area.height;
  return { x: box.x + (x - area.x) * scaleX, y: box.y + (y - area.y) * scaleY, width: width * scaleX, height: height * scaleY };
}

export function scanCellsToCheck(grid) {
  const unread = [], uncertain = [];
  for (const [row, cells] of grid.cells.entries()) for (const [column, cell] of cells.entries()) {
    if (cell.unread) unread.push({ row, column });
    else if (cell.low) uncertain.push({ row, column });
  }
  return [...unread, ...uncertain];
}

export function nextScanCell(cells, current) {
  if (!current) return cells[0];
  const currentTable = current.tableIndex ?? 0;
  const active = cells.findIndex(({ row, column, tableIndex = 0 }) =>
    tableIndex === currentTable && row === current.row && column === current.column);
  if (active >= 0) return cells[active + 1] ?? cells[0];
  return cells.find(({ row, column, tableIndex = 0 }) => tableIndex > currentTable ||
    tableIndex === currentTable && (row > current.row || row === current.row && column > current.column)) ?? cells[0];
}

export function editTableCell(rows, row, column, text) {
  return rows.map((cells, r) => r === row ?
    cells.map((cell, c) => {
      if (c !== column) return cell;
      const { unread, ...previous } = cell;
      return { ...previous, text, low: false, crossing: false,
        ...(cell.sourceRuns && { sourceText: cell.sourceText ?? cell.text }) };
    }) : cells);
}

export function appendTableRow(rows, columns) {
  return rows.length >= tableRowLimit ? rows :
    [...rows, Array.from({ length: columns }, () => ({ text: '', low: false, crossing: false }))];
}
