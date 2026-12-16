import { alignmentRowBreak, alignmentRowStart, literalReplacement, literalSource, sourceCommands, tableRowLimit } from './authoring.js';
import { mathBlocks } from './mathEditing.js';
import { formulaArgumentIssue, formulaDraftMarker } from './compose.js';
import { matrixFences } from './mathPalette.js';

const delimiters = new Set(matrixFences.map(([name]) => name));
const matrixEnvironments = new Set([...delimiters, 'smallmatrix']);
const explicitAlignment = new Set(['begin', 'end', 'cr', 'crcr', 'tabularnewline', 'span', 'omit', 'multicolumn', 'noalign', 'catcode', 'scantokens']);
export const matrixColumnLimit = 10;
const rowSeparator = '\\\\';

function matrixRow(frame, to, breakTo, breakSyntaxEnd = breakTo) {
  return { from: frame.rowFrom, to, breakTo, breakSyntaxEnd, cells: [...frame.cells, { from: frame.cellFrom, to }] };
}

export function nativeMatrices(value) {
  const code = literalSource(value);
  const tokens = /\\(begin|end)\s*\{([a-zA-Z]+\*?)\}|\\\\\*?|\\([a-zA-Z@]+)|\\[^\n]|[{}&]/g;
  const stack = [], matrices = [];
  let depth = 0, conditional = 0;
  for (let match; (match = tokens.exec(code));) {
    const [token, boundary, environment, command] = match;
    const from = match.index, to = tokens.lastIndex;
    if (boundary === 'begin') {
      stack.push({ environment, from, to, depth, rowFrom: to, cellFrom: to, cells: [],
        rows: matrixEnvironments.has(environment) && !conditional ? [] : null });
      continue;
    }
    const frame = stack.at(-1);
    if (boundary === 'end') {
      if (!frame || frame.environment !== environment || frame.depth !== depth) return [];
      stack.pop();
      if (!frame.rows || frame.ambiguous) continue;
      if (!frame.rows.length || frame.cells.length || code.slice(frame.rowFrom, from).trim()) {
        frame.rows.push(matrixRow(frame, from, null));
      }
      const columns = frame.rows[0].cells.length;
      if (frame.rows.some((row) => row.cells.length !== columns)) continue;
      matrices.push({ environment, from: frame.from, to, columns, rows: frame.rows,
        beginName: frame.to - environment.length - 1, endName: to - environment.length - 1 });
      continue;
    }
    if (token === '{') depth++;
    if (token === '}' && --depth < 0) return [];
    if (command === 'fi') conditional--;
    else if (command !== 'iff' && command?.startsWith('if')) conditional++;
    if (conditional < 0) return [];
    if (conditional || command === 'fi' || ['catcode', 'scantokens'].includes(command)) {
      for (const ancestor of stack) ancestor.ambiguous = true;
    }
    if (!frame?.rows || frame.depth !== depth || frame.ambiguous) continue;
    if (explicitAlignment.has(command)) frame.ambiguous = true;
    if (token === '&') {
      frame.cells.push({ from: frame.cellFrom, to: from });
      frame.cellFrom = to;
    }
    if (token.startsWith(rowSeparator)) {
      const breakSyntaxEnd = alignmentRowBreak(code, to);
      if (breakSyntaxEnd === null) { frame.ambiguous = true; continue; }
      const comment = /^[ \t]*%[^\r\n]*(?:\r?\n|$)/.exec(value.slice(breakSyntaxEnd))?.[0];
      const breakTo = breakSyntaxEnd + (comment?.length ?? 0);
      frame.rows.push(matrixRow(frame, from, breakTo, breakSyntaxEnd));
      frame.cells = [];
      frame.rowFrom = frame.cellFrom = breakTo;
      tokens.lastIndex = breakTo;
    }
  }
  if (depth || conditional || stack.length) return [];
  return matrices.sort((a, b) => a.from - b.from);
}

export function nativeMatrixCells(matrix, axis, index) {
  return axis === 'row' ? matrix.rows[index].cells : matrix.rows.map((row) => row.cells[index]);
}

function contentStart(code, range) {
  const text = code.slice(range.from, range.to);
  return text.trim() ? range.to - text.trimStart().length : range.from;
}

function contentEnd(code, range) {
  return range.from + code.slice(range.from, range.to).trimEnd().length;
}

function deletionEnd(value, range) {
  return range.from + value.slice(range.from, range.to).trimEnd().length;
}

function rowIndent(code, rows) {
  for (const row of rows) {
    const spaces = code.slice(row.from, contentStart(code, row));
    const line = /\r?\n[ \t]*$/.exec(spaces)?.[0];
    if (line) return line;
  }
  return ' ';
}

function appendNativeRows(value, code, rows, contents) {
  const last = rows.at(-1);
  const indent = rowIndent(code, rows);
  const at = last.breakTo ?? contentEnd(code, last);
  const separator = last.breakTo === null ? ' ' + rowSeparator : '';
  const prefix = value[at - 1] === '\n' ? indent.slice(indent.lastIndexOf('\n') + 1) : indent;
  const insert = separator + prefix + contents.join(' ' + rowSeparator + indent);
  return { from: at, to: at, insert };
}

function rowEdit(value, code, matrix, index, operation) {
  const rows = matrix.rows;
  const row = rows[index], next = rows[index + 1];
  if (operation === 'remove') {
    const previous = rows[index - 1];
    const from = next ? row.from : previous.to;
    let to = next ? next.from : row.breakTo ?? deletionEnd(value, row);
    const insert = next ? '' : value.slice(previous.breakSyntaxEnd, previous.breakTo);
    if ((insert || value[from - 1]).endsWith('\n')) to += /^[ \t]*\r?\n/.exec(value.slice(to))?.[0].length ?? 0;
    return { from, to, insert };
  }
  const target = operation === 'before' ? row : next;
  const contents = Array(matrix.columns).fill(formulaDraftMarker).join(' & ');
  const indent = rowIndent(code, rows);
  if (target) {
    const at = contentStart(code, target);
    return { from: at, to: at, insert: contents + ' ' + rowSeparator + indent };
  }
  return appendNativeRows(value, code, rows, [contents]);
}

function columnEdit(value, code, row, index, operation) {
  const cell = row.cells[index];
  if (operation === 'remove') {
    if (index) return { from: row.cells[index - 1].to, to: deletionEnd(value, cell) };
    const leading = /^\s*/.exec(value.slice(cell.from, cell.to))[0].length;
    const next = row.cells[1];
    const padding = /^[ \t]*/.exec(value.slice(next.from, next.to))[0].length;
    return { from: cell.from + leading, to: next.from + padding };
  }
  const before = operation === 'before';
  const at = before ? contentStart(code, cell) : contentEnd(code, cell);
  return { from: at, to: at, insert: before ? formulaDraftMarker + ' & ' : ' & ' + formulaDraftMarker };
}

export function changeNativeMatrix(value, matrix, { axis, index, operation, environment }) {
  let patches;
  if (axis === 'delimiters') {
    if (!delimiters.has(environment) || !delimiters.has(matrix.environment) || environment === matrix.environment) return null;
    patches = [matrix.beginName, matrix.endName].map((from) => ({ from, to: from + matrix.environment.length, insert: environment }));
  } else {
    if (!['row', 'column'].includes(axis) || !['before', 'after', 'remove'].includes(operation)) return null;
    const size = axis === 'row' ? matrix.rows.length : matrix.columns;
    if (!Number.isInteger(index) || index < 0 || index >= size ||
        (operation === 'remove' ? size < 2 : axis === 'column' && size >= matrixColumnLimit)) return null;
    const code = literalSource(value);
    patches = axis === 'row' ? [rowEdit(value, code, matrix, index, operation)]
      : matrix.rows.map((row) => columnEdit(value, code, row, index, operation));
  }
  return applyMatrixPatches(value, patches);
}

function applyMatrixPatches(value, patches) {
  let output = '', copied = 0, selection;
  for (const { from, to, insert = '' } of patches) {
    output += value.slice(copied, from);
    const blank = insert.indexOf(formulaDraftMarker);
    if (blank >= 0 && !selection) {
      const start = output.length + blank;
      selection = { from: start, to: start + formulaDraftMarker.length };
    }
    output += insert;
    copied = to;
  }
  const anchor = patches[0].from;
  return { value: output + value.slice(copied), selection: selection ?? { from: anchor, to: anchor } };
}


const literalNumber = /^[+\-−]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const cellCommands = /^(?:label|tag|notag|nonumber|refstepcounter|input|include|endinput|catcode|scantokens|def|gdef|edef|xdef|newcommand|renewcommand|let|placeholder)$/;

function matrixCellSource(value, asLatex) {
  if (!value.trim()) return '';
  if (!asLatex) {
    return literalNumber.test(value) ? value.replace('−', '-')
      : '\\text{' + literalReplacement({ kind: 'cell' }, value) + '}';
  }
  const source = value.trim();
  if (literalSource(source) !== source || mathBlocks(source, { includeUnclosed: true }).length || formulaArgumentIssue(source) ||
      [...sourceCommands(source)].some(({ name }) => cellCommands.test(name))) return null;
  const specimen = '\\begin{matrix}' + source + '\\end{matrix}';
  const [outer] = nativeMatrices(specimen);
  return outer?.from === 0 && outer.to === specimen.length && outer.rows.length === 1 && outer.columns === 1
    ? source : null;
}

function matrixDataIssue(rows) {
  const width = rows[0]?.length;
  if (!width || rows.some((row) => row.length !== width)) return 'shape';
  if (rows.length > tableRowLimit || width > matrixColumnLimit) return 'limit';
  const length = rows.reduce((total, row) => row.reduce((sum, cell) => sum + cell.length, total), 0);
  return length > 18000 ? 'length' : null;
}

function matrixCellAt(value, asLatex, row, column, width) {
  const source = matrixCellSource(value, asLatex);
  // A blank final row in a one-column matrix needs a TeX atom.
  if (row > 0 && width === 1 && source === '') return '{}';
  // Keep a leading bracket or star separate from the preceding native row break.
  return row > 0 && column === 0 && source !== null ? alignmentRowStart(source) : source;
}

export function matrixFromData(rows, environment, asLatex = false) {
  const issue = matrixDataIssue(rows);
  if (issue) return { issue };
  if (!delimiters.has(environment)) return { issue: 'shape' };
  const nextHeight = rows.length, nextWidth = rows[0].length;
  const cells = [];
  for (const [row, entries] of rows.entries()) {
    const line = [];
    for (const [column, incoming] of entries.entries()) {
      const source = matrixCellAt(incoming, asLatex, row, column, nextWidth);
      if (source === null) return { issue: 'cell', row, column };
      line.push({ incoming, source });
    }
    cells.push(line);
  }
  const contents = cells.map((line) => '  ' + line.map(({ source }) => source).join(' & '));
  const body = contents.join(' ' + rowSeparator + '\n');
  const value = '\\begin{' + environment + '}\n' + body + '\n\\end{' + environment + '}';
  if (value.length > 18000) return { issue: 'length' };
  return { value, cells, rowStart: 0, columnStart: 0, nextHeight, nextWidth };
}

export function pasteNativeMatrix(value, matrix, rowStart, columnStart, rows, asLatex = false) {
  const dataIssue = matrixDataIssue(rows);
  if (dataIssue) return { issue: dataIssue };
  const height = rows.length, width = rows[0].length;
  if (!Number.isInteger(rowStart) || !Number.isInteger(columnStart) ||
      rowStart < 0 || rowStart > matrix.rows.length || columnStart < 0 || columnStart > matrix.columns) return { issue: 'shape' };
  const nextHeight = Math.max(matrix.rows.length, rowStart + height);
  const nextWidth = Math.max(matrix.columns, columnStart + width);
  if (nextWidth > Math.max(matrix.columns, matrixColumnLimit)) return { issue: 'limit' };

  const code = literalSource(value);
  const cells = [], patches = [];
  for (let r = 0; r < height; r++) {
    const line = [];
    for (let c = 0; c < width; c++) {
      const row = rowStart + r, column = columnStart + c;
      const incoming = rows[r][c];
      const source = matrixCellAt(incoming, asLatex, row, column, nextWidth);
      if (source === null) return { issue: 'cell', row, column };
      const cell = matrix.rows[row]?.cells[column];
      const from = cell ? contentStart(code, cell) : 0;
      const to = cell ? contentEnd(code, cell) : 0;
      const before = value.slice(from, to);
      line.push({ incoming, source, before, changed: source !== before });
    }
    cells.push(line);
  }

  function pasted(row, column) {
    return cells[row - rowStart]?.[column - columnStart];
  }

  matrix.rows.forEach((row, r) => {
    row.cells.forEach((cell, c) => {
      const incoming = pasted(r, c);
      if (incoming?.changed) patches.push({ from: contentStart(code, cell), to: contentEnd(code, cell), insert: incoming.source });
    });
    if (nextWidth > matrix.columns) {
      const at = contentEnd(code, row.cells.at(-1));
      const added = Array.from({ length: nextWidth - matrix.columns }, (_, c) => pasted(r, matrix.columns + c)?.source ?? '');
      patches.push({ from: at, to: at, insert: ' & ' + added.join(' & ') });
    }
  });

  if (nextHeight > matrix.rows.length) {
    const added = Array.from({ length: nextHeight - matrix.rows.length }, (_, r) =>
      Array.from({ length: nextWidth }, (_, c) => pasted(matrix.rows.length + r, c)?.source ?? '').join(' & '));
    patches.push(appendNativeRows(value, code, matrix.rows, added));
  }
  const plan = patches.length ? applyMatrixPatches(value, patches) : { value };
  if (plan.value.length > 18000) return { issue: 'length' };
  if (patches.length) {
    const updated = nativeMatrices(plan.value).find(({ from }) => from === matrix.from);
    if (!updated || updated.columns !== nextWidth || updated.rows.length !== nextHeight) return { issue: 'shape' };
    const updatedCode = literalSource(plan.value);
    for (const [r, line] of cells.entries()) {
      for (const [c, { source }] of line.entries()) {
        const { from, to } = updated.rows[rowStart + r].cells[columnStart + c];
        if (updatedCode.slice(from, to).trim() !== source) return { issue: 'shape' };
      }
    }
  }
  const overwritten = cells.flat().filter(({ changed, before }) => changed && before && before !== '{}' && before !== formulaDraftMarker).length;
  return { ...plan, cells, rowStart, columnStart, nextHeight, nextWidth, overwritten, changed: patches.length > 0 };
}

function topMatrices(value) {
  let end = 0;
  return nativeMatrices(value).filter(({ from, to }) => {
    if (from < end) return false;
    end = to;
    return true;
  });
}

function breakSyntax(value, row) {
  return row.breakSyntaxEnd === null ? '' : value.slice(row.to, row.breakSyntaxEnd).replace(/\s/g, '');
}

function retainCells(before, after, previous, next) {
  if (previous.environment !== next.environment || previous.columns !== next.columns ||
      previous.rows.length !== next.rows.length) return null;
  let result = '', copied = previous.from;
  for (let index = 0; index < previous.rows.length; index++) {
    const left = previous.rows[index], right = next.rows[index];
    if (breakSyntax(before, left) !== breakSyntax(after, right)) return null;
    left.cells.forEach((cell, column) => {
      const candidate = right.cells[column];
      const oldCode = before.slice(cell.from, cell.to).trim();
      const newCode = after.slice(candidate.from, candidate.to).trim();
      const from = oldCode ? contentStart(before, cell) : cell.to;
      result += before.slice(copied, from) + retainMatrixFormatting(oldCode, newCode);
      copied = from + oldCode.length;
    });
  }
  return result + before.slice(copied, previous.to);
}

export function retainMatrixFormatting(before, after) {
  if (before === after) return before;
  if (!before.includes('\\begin') || !after.includes('\\begin')) return after;
  const previous = topMatrices(before), next = topMatrices(after);
  if (!previous.length || previous.length !== next.length) return after;
  let result = '', leftAt = 0, rightAt = 0;
  for (let index = 0; index < previous.length; index++) {
    const left = previous[index], right = next[index];
    const prefix = before.slice(leftAt, left.from);
    if (prefix.trim() !== after.slice(rightAt, right.from).trim()) return after;
    const matrix = retainCells(before, after, left, right);
    if (matrix === null) return after;
    result += prefix + matrix;
    leftAt = left.to;
    rightAt = right.to;
  }
  const tail = before.slice(leftAt);
  return tail.trim() === after.slice(rightAt).trim() ? result + tail : after;
}
