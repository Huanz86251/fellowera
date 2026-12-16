import { plainText, safeTextContext, sourceLines } from './authoring.js';
import { paragraphSource } from './compose.js';

const layoutStart = '% Strata content layout';
const layoutEnd = '% End Strata content layout';
const blockEnd = '% End Strata content block';
const markers = new Set([layoutStart, layoutEnd, blockEnd]);
const spacings = {
  compact: { width: 98, row: '\\smallskip' },
  standard: { width: 96, row: '\\medskip' },
  wide: { width: 92, row: '\\bigskip' },
};
const proportions = ['equal', 'left', 'right'];
const closePair = ['\\end{minipage}\\hfill%', '\\end{minipage}'];

export function validColumnShare(value) {
  return Number.isFinite(value) && value >= 1 && value <= 99 &&
    Math.abs(value * 10 - Math.round(value * 10)) < 1e-8;
}

export function columnGeometry(widths, spacing, leftShare) {
  const { width } = spacings[spacing];
  const total = width * 100;
  const wide = Math.floor(width * 2 / 3) * 100;
  const left = widths === 'custom' ? Math.round(width * leftShare)
    : widths === 'left' ? wide : widths === 'right' ? total - wide : total / 2;
  return [left / 100, (total - left) / 100];
}

export function columnBody({ mode, value }) {
  const text = value.replace(/\r\n?/g, '\n');
  if (mode === 'text') return text.trim() ? paragraphSource(text) : '\\null';
  if (text.split('\n').some((line) => markers.has(line))) {
    throw new Error('Keep the layout boundary comments outside the block content.');
  }
  return text;
}

export function columnPlainText(raw) {
  if (raw === '\\null') return '';
  const parts = raw.split('\n\n').map(plainText);
  if (parts.includes(null)) return null;
  const value = parts.join('\n\n');
  return columnBody({ mode: 'text', value }) === raw ? value : null;
}

export function columnLayoutSource({ blocks, widths, spacing, leftShare }) {
  const validWidths = widths === 'custom' ? validColumnShare(leftShare) : proportions.includes(widths);
  if (![2, 4].includes(blocks.length) || !validWidths || !Object.hasOwn(spacings, spacing)) {
    throw new Error('Choose a supported row count, column width and spacing.');
  }
  const sizes = columnGeometry(widths, spacing, leftShare);
  const rows = [];
  for (let index = 0; index < blocks.length; index += 2) {
    const pair = blocks.slice(index, index + 2).flatMap((block, column) => [
      '\\begin{minipage}[t]{' + (sizes[column] / 100).toFixed(widths !== 'custom' ? 2 : 4) + '\\linewidth}',
      '\\vspace{0pt}',
      '\\raggedright',
      columnBody(block),
      blockEnd,
      closePair[column],
    ]);
    rows.push(['\\noindent', ...pair, '\\par'].join('\n'));
  }
  return [layoutStart, rows.join('\n' + spacings[spacing].row + '\n'), layoutEnd].join('\n');
}

function readRow(rows, start, legacy) {
  if (rows[start]?.raw !== '\\noindent') return null;
  let next = start + 1;
  const blocks = [];
  const widths = [];
  const precision = [];
  for (const close of closePair) {
    const first = next;
    const match = /^\\begin\{minipage\}\[t\]\{0\.(\d{2,4})\\linewidth\}$/.exec(rows[next]?.raw);
    if (!match || !legacy && rows[next + 1]?.raw !== '\\vspace{0pt}') return null;
    const align = next + (legacy ? 1 : 2);
    if (rows[align]?.raw !== '\\raggedright') return null;
    const bodyFrom = align + 1;
    let boundary = bodyFrom;
    const delimiter = legacy ? close : blockEnd;
    while (rows[boundary] && rows[boundary].raw !== delimiter && !markers.has(rows[boundary].raw)) boundary++;
    if (boundary <= bodyFrom || rows[boundary]?.raw !== delimiter) return null;
    const last = legacy ? boundary : boundary + 1;
    if (rows[last]?.raw !== close) return null;
    const bodyLines = rows.slice(bodyFrom, boundary).map(({ raw }) => raw);
    const body = bodyLines.join('\n');
    const text = columnPlainText(body);
    blocks.push({ first, last, mode: text === null ? 'source' : 'text', value: text ?? body });
    widths.push(Number(match[1].padEnd(4, '0')));
    precision.push(match[1].length);
    next = last + 1;
  }
  if (rows[next]?.raw !== '\\par') return null;
  return { blocks, widths, precision, next: next + 1 };
}

function readLayout(rows, first, legacy) {
  const row = readRow(rows, first + (legacy ? 0 : 1), legacy);
  if (!row) return null;
  const total = row.widths[0] + row.widths[1];
  const spacing = Object.keys(spacings).find((name) => (!legacy || name === 'standard') && spacings[name].width * 100 === total);
  if (!spacing) return null;
  const matches = (widths, share) => columnGeometry(widths, spacing, share)
    .every((value, index) => Math.round(value * 100) === row.widths[index]);
  const preset = row.precision.every((length) => length === 2) && proportions.find((widths) => matches(widths));
  const share = Math.round(row.widths[0] * 1000 / total) / 10;
  if (!preset && (legacy || !validColumnShare(share) || !matches('custom', share))) return null;
  let next = row.next;
  const blocks = row.blocks;
  if (!legacy && rows[next]?.raw === spacings[spacing].row) {
    const second = readRow(rows, next + 1, false);
    if (!second || second.widths.some((value, index) => value !== row.widths[index] || second.precision[index] !== row.precision[index])) return null;
    blocks.push(...second.blocks);
    next = second.next;
  }
  if (!legacy && rows[next]?.raw !== layoutEnd) return null;
  return { spacing, widths: preset || 'custom', leftShare: preset ? undefined : share,
    blocks, first, last: legacy ? next - 1 : next };
}

export function generatedColumnLayout(files, { path, line }) {
  const source = files[path];
  if (typeof source !== 'string' || !line || !/\.tex$/i.test(path)) return null;
  const rows = sourceLines(source);
  const found = rows.findLastIndex(({ raw }, index) => index < line && raw === layoutStart);
  const legacy = rows.findLastIndex(({ raw }, index) => index < line && raw === '\\noindent'
    && rows[index + 1]?.raw.startsWith('\\begin{minipage}[t]') && rows[index + 2]?.raw === '\\raggedright');
  const marked = found < 0 ? null : readLayout(rows, found, false);
  const layout = marked && line <= marked.last + 1 ? marked
    : legacy < 0 ? null : readLayout(rows, legacy, true);
  if (!layout || line > layout.last + 1 || !safeTextContext(rows, layout.first + 1)) return null;
  return {
    path,
    line: layout.first + 1,
    last: layout.last + 1,
    from: rows[layout.first].start,
    to: rows[layout.last].start + rows[layout.last].raw.length,
    blocks: layout.blocks.map(({ mode, value }) => ({ mode, value })),
    selected: Math.max(0, layout.blocks.findIndex(({ first, last }) => line - 1 >= first && line - 1 <= last)),
    widths: layout.widths,
    leftShare: layout.leftShare,
    spacing: layout.spacing,
  };
}

export function columnFitPlan(project, issues, issue) {
  if (issue.type !== 'width') return null;
  const { key, path } = issue.box.anchor;
  const target = generatedColumnLayout(project.files, issue.box.anchor);
  if (!target) return null;
  const sizes = columnGeometry(target.widths, target.spacing, target.leftShare);
  const total = sizes[0] + sizes[1];
  const minimum = [10, 10];
  for (const { type, box } of issues) {
    if (type !== 'width' || box.anchor.key !== key) continue;
    const side = box.anchor.block % 2;
    const width = box.bounds.right - box.bounds.left;
    if (!(width > 0)) return null;
    const measured = box.inkRight - box.inkLeft;
    const combined = width * total / sizes[side];
    // Round upward in tenths of a percentage point and leave room for TeX rounding.
    minimum[side] = Math.max(minimum[side], Math.ceil(1000 * (measured + 2) / combined));
  }
  if (minimum[0] + minimum[1] > 1000) return null;
  const previous = sizes[0] * 1000 / total;
  const leftShare = Math.max(minimum[0], Math.min(1000 - minimum[1], Math.round(previous))) / 10;
  if (!validColumnShare(leftShare)) return null;
  const insert = columnLayoutSource({ ...target, widths: 'custom', leftShare });
  const current = project.files[path];
  if (current.slice(target.from, target.to) === insert) return null;
  return { target, insert, leftShare, originalShare: Math.round(previous) / 10, key, box: issue.box,
    project: { ...project, files: { ...project.files, [path]: current.slice(0, target.from) + insert + current.slice(target.to) } },
  };
}

export function columnLayoutAnchors(files) {
  const anchors = new Map();
  for (const [path, source] of Object.entries(files)) {
    if (!/\.tex$/i.test(path) || typeof source !== 'string' ||
      !source.includes(layoutStart) && !source.includes('\\begin{minipage}[t]')) continue;
    const rows = sourceLines(source);
    for (let index = 0; index < rows.length; index++) {
      const marked = rows[index].raw === layoutStart;
      const legacy = rows[index].raw === '\\noindent' &&
        rows[index + 1]?.raw.startsWith('\\begin{minipage}[t]') && rows[index + 2]?.raw === '\\raggedright';
      if (!marked && !legacy) continue;
      const layout = readLayout(rows, index, legacy);
      if (!layout || !safeTextContext(rows, index + 1)) continue;
      const key = path + ':' + (index + 1);
      layout.blocks.forEach(({ first, last }, block) => {
        anchors.set(path + ':' + (last + 1), { key, path, line: first + 1, block, count: layout.blocks.length });
      });
      index = layout.last;
    }
  }
  return anchors;
}
