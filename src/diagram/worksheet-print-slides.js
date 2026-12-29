import { maxColumns, maxRows } from '../spreadsheet/cells.js';
import { printGridIndex, printGridSize, validatePrintGrids } from '../spreadsheet/print-layout.js';
import { planWorksheetSlides } from './worksheet-slides.js';
import { worksheetRangeText } from './worksheet-range.js';

export function worksheetPrintAreas(layout, used) {
  // Some writers expand B:D to B1:D1048576. Clip only axes that span the
  // entire sheet, preserving deliberate blank space in bounded rectangles.
  return (layout.areas ?? [used]).map((area) => ({
    ...area,
    bottom: area.top === 0 && area.bottom === maxRows - 1 ? used.bottom : area.bottom ?? used.bottom,
    right: area.left === 0 && area.right === maxColumns - 1 ? used.right : area.right ?? used.right,
  }));
}

function axisRuns(first, last, repeat) {
  if (!repeat) return [{ first, last }];
  const before = { first, last: Math.min(last, repeat.first - 1) };
  const after = { first: Math.max(first, repeat.last + 1), last };
  return [repeat, ...[before, after].filter((run) => run.first <= run.last)];
}

function savedStarts(boundaries, first, last, acrossFirst, acrossLast, runs, repeat) {
  const locations = new Map();
  for (const boundary of boundaries) {
    const { position } = boundary;
    if (position <= first || position > last || boundary.first > acrossLast || boundary.last < acrossFirst) continue;
    if (!locations.has(position)) locations.set(position, []);
    locations.get(position).push(boundary);
  }
  const starts = [];
  let omitted = false;
  for (const [position, spans] of locations) {
    let covered = acrossFirst - 1;
    for (const span of spans.sort((a, b) => a.first - b.first)) {
      if (span.first > covered + 1) break;
      covered = Math.max(covered, span.last);
    }
    const offset = printGridIndex(runs, position);
    if (covered >= acrossLast && offset >= Math.max(1, repeat)) starts.push(offset);
    else omitted = true;
  }
  return { starts: starts.sort((a, b) => a - b), omitted };
}

export function savedWorksheetSlideSections(areas, layout) {
  const repeatRows = layout.titles.rows ? printGridSize([layout.titles.rows]) : 0;
  const repeatColumns = layout.titles.columns ? printGridSize([layout.titles.columns]) : 0;
  return areas.map((area) => {
    const { top, bottom, left, right } = area;
    const rows = axisRuns(top, bottom, layout.titles.rows);
    const columns = axisRuns(left, right, layout.titles.columns);
    const y = savedStarts(layout.breaks.rows, top, bottom, left, right, rows, repeatRows);
    const x = savedStarts(layout.breaks.columns, left, right, top, bottom, columns, repeatColumns);
    return { area, grid: { rows, columns }, repeatRows, repeatColumns, rowBreaks: y.starts, columnBreaks: x.starts, omitted: y.omitted || x.omitted };
  });
}

export async function planSavedWorksheetSlides(sections, snapshots, name, signal) {
  const plans = [];
  let count = 0;
  let reduced = false;
  for (const [index, section] of sections.entries()) {
    const { grid, area, repeatRows, repeatColumns, rowBreaks, columnBreaks } = section;
    const plan = await planWorksheetSlides({ ...snapshots[index], row: area.top, column: area.left, grid, area },
      { name, repeatRows, repeatColumns, rowBreaks, columnBreaks }, signal);
    const first = count;
    count += plan.count;
    reduced ||= plan.reduced;
    plans.push({ first, end: count, plan, area: worksheetRangeText(area) });
  }
  const page = (index) => plans.find(({ end }) => index < end);
  return {
    title: name, saved: true, count, sections: plans.length, reduced, omitted: sections.some((section) => section.omitted), box: plans[0].plan.box,
    hasFormatting: plans.some(({ plan }) => plan.hasFormatting),
    conditionalIncomplete: plans.some(({ plan }) => plan.conditionalIncomplete),
    rangeAt(index) {
      const { first, plan } = page(index);
      return plan.rangeAt(index - first);
    },
    slideAt(index, keepFormatting) {
      const { first, plan, area } = page(index);
      return { ...plan.slideAt(index - first, keepFormatting), area };
    },
  };
}

export function savedWorksheetSlideGrids(sections) {
  const grids = sections.map(({ grid }) => grid);
  validatePrintGrids(grids);
  return grids;
}
