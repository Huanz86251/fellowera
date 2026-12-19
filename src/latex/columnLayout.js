import { literalReplacement, plainText, safeTextContext, sourceLines } from './authoring.js';
import { paragraphSource } from './compose.js';
import { scanLiveSourceSyntax } from './liveSourceSyntax.js';
import { literalSource, splitsSurrogatePair } from './sourceSyntax.js';

const layoutStart = '% FellowEra content layout';
const layoutEnd = '% End FellowEra content layout';
const blockEnd = '% End FellowEra content block';
// The opening marker selects the exact delimiters for the entire layout.
// Do not rewrite old source before measuring positions or pairing anchors.
const formats = new Map([
  [layoutStart, { layoutEnd, blockEnd }],
  ['% Strata content layout', { layoutEnd: '% End Strata content layout', blockEnd: '% End Strata content block' }],
]);
const markers = new Set([...formats].flatMap(([start, format]) => [start, format.layoutEnd, format.blockEnd]));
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

const floatEnvironment = /^(?:(?:sideways)?(?:figure|table)|algorithm|listing)\*?$/;
const outsideCommands = new Set(['marginpar', 'documentclass', 'usepackage', 'includeonly']);

// Ask the syntax reader about actual commands. Examples in verbatim blocks,
// comments, macro definitions and unknown conditional branches stay editable.
export function columnBlockProblem({ mode, value }, project) {
  if (mode === 'text') return null;
  const marker = value.split(/\r\n?|\n/).find((line) => markers.has(line));
  if (marker) return marker;
  if (!value.includes('\\')) return null;
  let problem = null;
  let preamble;
  scanLiveSourceSyntax(value, {
    onCommand(name) {
      if (outsideCommands.has(name)) problem ??= '\\' + name;
    },
    onOpen({ name, next }) {
      if (problem) return;
      if (name === 'document') { problem = name; return; }
      if (!floatEnvironment.test(name)) return;
      // Beamer defines non-floating figure/table environments. The float
      // package's exact [H] form is also an in-place box, unlike [h] or [ht].
      preamble ??= literalSource((project?.files?.[project.main] ?? '').split(/\\begin\s*\{document\}/, 1)[0]);
      if (/^(?:figure|table)$/.test(name) && /\\documentclass\s*(?:\[[^\]]*\]\s*)?\{beamer\}/.test(preamble)) return;
      if (/^\s*\[H\]/.test(value.slice(next).replace(/%[^\r\n]*/g, '')) && (!project ||
        /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*(?:float|floatrow|algorithm|algorithm2e)\s*[,}]/.test(preamble))) return;
      problem = name;
    },
  });
  return problem;
}

// Split only literal text into an unused block on the same side. Never
// overwrite a hidden second row or cut a command or UTF-16 surrogate pair.
export function splitColumnText(blocks, index, offset) {
  const block = blocks[index];
  if (![0, 1].includes(index) || block?.mode !== 'text' || blocks[index + 2]?.value ||
    !Number.isInteger(offset) || splitsSurrogatePair(block.value, offset)) return null;
  const before = block.value.slice(0, offset), after = block.value.slice(offset);
  if (offset < 1 || !before.trim() || !after.trim()) return null;
  const result = blocks.slice();
  while (result.length < 4) result.push({ mode: 'text', value: '' });
  result[index] = { mode: 'text', value: before };
  result[index + 2] = { mode: 'text', value: after };
  return result;
}

// Reopening or resizing a layout must not rewrite explicit spacing that an
// earlier version saved. Only use this encoder while the text is unchanged.
function legacyColumnBody(text) {
  return text.split('\n\n').map(part => literalReplacement({ kind: 'text' }, part)).join('\n\n');
}

export function columnBody({ mode, value, legacyValue }, project) {
  const text = value.replace(/\r\n?/g, '\n');
  if (mode === 'text' && value === legacyValue) return legacyColumnBody(text);
  if (mode === 'text') return text.trim() ? paragraphSource(text, { preserveSpaces: true }) : '\\null';
  const problem = columnBlockProblem({ mode, value: text }, project);
  if (problem) throw new Error('Move ' + problem + ' outside the column layout.');
  return text;
}

export function columnPlainText(raw) {
  if (raw === '\\null') return '';
  const parts = raw.split('\n\n').map(plainText);
  if (parts.includes(null)) return null;
  const value = parts.join('\n\n');
  return columnBody({ mode: 'text', value }) === raw || legacyColumnBody(value) === raw ? value : null;
}

export function columnLayoutSource({ blocks, widths, spacing, leftShare, project }) {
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
      columnBody(block, project),
      blockEnd,
      closePair[column],
    ]);
    rows.push(['\\noindent', ...pair, '\\par'].join('\n'));
  }
  return [layoutStart, rows.join('\n' + spacings[spacing].row + '\n'), layoutEnd].join('\n');
}

function layoutRows(source) {
  return sourceLines(source.replace(/\r(?!\n)/gu, '\n')).map((row) =>
    row.raw.endsWith('\r') ? { ...row, raw: row.raw.slice(0, -1) } : row);
}

function readRow(rows, start, format) {
  const legacy = !format;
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
    const delimiter = legacy ? close : format.blockEnd;
    while (rows[boundary] && rows[boundary].raw !== delimiter && !markers.has(rows[boundary].raw)) boundary++;
    if (boundary <= bodyFrom || rows[boundary]?.raw !== delimiter) return null;
    const last = legacy ? boundary : boundary + 1;
    if (rows[last]?.raw !== close) return null;
    const bodyLines = rows.slice(bodyFrom, boundary).map(({ raw }) => raw);
    const body = bodyLines.join('\n');
    const text = columnPlainText(body);
    const preserve = text !== null && columnBody({ mode: 'text', value: text }) !== body;
    blocks.push({ first, last, mode: text === null ? 'source' : 'text', value: text ?? body,
      ...(preserve && { legacyValue: text }) });
    widths.push(Number(match[1].padEnd(4, '0')));
    precision.push(match[1].length);
    next = last + 1;
  }
  if (rows[next]?.raw !== '\\par') return null;
  return { blocks, widths, precision, next: next + 1 };
}

function readLayout(rows, first) {
  const format = formats.get(rows[first].raw);
  const legacy = !format;
  const row = readRow(rows, first + (legacy ? 0 : 1), format);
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
    const second = readRow(rows, next + 1, format);
    if (!second || second.widths.some((value, index) => value !== row.widths[index] || second.precision[index] !== row.precision[index])) return null;
    blocks.push(...second.blocks);
    next = second.next;
  }
  if (!legacy && rows[next]?.raw !== format.layoutEnd) return null;
  return { spacing, widths: preset || 'custom', leftShare: preset ? undefined : share,
    blocks, first, last: legacy ? next - 1 : next };
}

export function generatedColumnLayout(files, { path, line }) {
  const source = files[path];
  if (typeof source !== 'string' || !line || !/\.tex$/i.test(path)) return null;
  const rows = layoutRows(source);
  const found = rows.findLastIndex(({ raw }, index) => index < line && formats.has(raw));
  const legacy = rows.findLastIndex(({ raw }, index) => index < line && raw === '\\noindent'
    && rows[index + 1]?.raw.startsWith('\\begin{minipage}[t]') && rows[index + 2]?.raw === '\\raggedright');
  const marked = found < 0 ? null : readLayout(rows, found);
  const layout = marked && line <= marked.last + 1 ? marked
    : legacy < 0 ? null : readLayout(rows, legacy);
  if (!layout || line > layout.last + 1 || !safeTextContext(rows, layout.first + 1)) return null;
  return {
    path,
    line: layout.first + 1,
    last: layout.last + 1,
    from: rows[layout.first].start,
    to: rows[layout.last].start + rows[layout.last].raw.length,
    blocks: layout.blocks.map(({ first, last, ...block }) => block),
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
  if (!target || target.blocks.some((block) => columnBlockProblem(block, project))) return null;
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
  const insert = columnLayoutSource({ ...target, widths: 'custom', leftShare, project });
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
      !source.includes('\\begin{minipage}[t]')) continue;
    const rows = layoutRows(source);
    for (let index = 0; index < rows.length; index++) {
      const marked = formats.has(rows[index].raw);
      const legacy = rows[index].raw === '\\noindent' &&
        rows[index + 1]?.raw.startsWith('\\begin{minipage}[t]') && rows[index + 2]?.raw === '\\raggedright';
      if (!marked && !legacy) continue;
      const layout = readLayout(rows, index);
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
