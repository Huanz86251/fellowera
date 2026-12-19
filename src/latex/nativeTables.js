import { alignmentRowBreak, cellText, literalReplacement, literalSource, longtableRowLimit, matchText, renderedStructureAt, sourceCommands, sourceLines, sourcePoint,
  tableColumnLimit, tableRowLimit, texGroup, textWrappers } from './authoring.js';
import { applySourcePatches, validateFiles } from './project.js';

const tabularEnvironments = new Set(['tabular', 'tabular*', 'tabularx', 'longtable']);
const longtableSections = new Map([
  ['endfirsthead', 'first-head'], ['endhead', 'head'], ['endfoot', 'foot'], ['endlastfoot', 'last-foot'],
]);
const longtableBreaks = new Set(['newpage', 'pagebreak', 'nopagebreak']);
const ruleCommands = new Map([
  ['hline', 0], ['toprule', 0], ['midrule', 0], ['bottomrule', 0], ['addlinespace', 0],
  ['cline', 1], ['cmidrule', 1], ['hhline', 1], ['noalign', 1], ['specialrule', 3],
]);
const balancedCellLimit = 128 * 1024;
const explicitAlignment = new Set(['cr', 'crcr', 'span', 'omit', 'catcode', 'scantokens']);

function tableError(code, message) {
  return Object.assign(new Error(message), { code });
}

function commandAt(code, at) {
  const match = /^\\([A-Za-z@]+|.)/s.exec(code.slice(at, at + 128));
  return match ? { name: match[1], to: at + match[0].length } : null;
}

function columnKinds(format, nesting = 0) {
  if (nesting > 6) return null;
  const types = [];
  for (let at = 0; at < format.length; ) {
    const token = format[at++];
    if (/[\s|]/.test(token)) continue;
    if (/[lcrX]/.test(token)) { types.push(token === 'X' ? 'paragraph' : 'cell'); continue; }
    if (token === 'S') {
      types.push('cell');
      at = texGroup(format, at, '[', ']')?.to ?? at;
      continue;
    }
    if (!/[pmb@!><*D]/.test(token)) return null;
    const field = texGroup(format, at);
    if (!field) return null;
    at = field.to;
    if (/[pmb]/.test(token)) types.push('paragraph');
    else if (token === '*') {
      const repeats = Number(field.text.trim());
      const nested = texGroup(format, at);
      if (!/^\s*\d+\s*$/.test(field.text) || repeats < 1 || repeats > tableColumnLimit || !nested) return null;
      const group = columnKinds(nested.text, nesting + 1);
      if (!group || group.length * repeats + types.length > tableColumnLimit) return null;
      for (let index = 0; index < repeats; ++index) types.push(...group);
      at = nested.to;
    } else if (token === 'D') {
      const output = texGroup(format, at), precision = output && texGroup(format, output.to);
      if (!precision) return null;
      types.push('cell');
      at = precision.to;
    }
    if (types.length > tableColumnLimit) return null;
  }
  return types.length && types.length <= tableColumnLimit ? types : null;
}

function tableBounds(code) {
  const open = [], tables = [];
  for (const command of sourceCommands(code)) {
    if (command.name !== 'begin' && command.name !== 'end') continue;
    const group = texGroup(code, command.to);
    if (!tabularEnvironments.has(group?.text)) continue;
    if (command.name === 'begin') open.push({ name: group.text, from: command.from, argumentsFrom: group.to });
    else if (open.at(-1)?.name === group.text) tables.push({ ...open.pop(), bodyEnd: command.from, to: group.to });
  }
  return tables;
}

export function nativeTableSourceBounds(source) {
  return tableBounds(literalSource(source));
}

function trimmedRange(code, from, to) {
  while (from < to && /\s/.test(code[from])) ++from;
  while (to > from && /\s/.test(code[to - 1])) --to;
  return { from, to };
}

function multirowBody(code, from) {
  const command = commandAt(code, from);
  if (command?.name !== 'multirow') return null;
  const position = texGroup(code, command.to, '[', ']');
  const height = texGroup(code, position?.to ?? command.to);
  if (!height || !/^\s*[1-9]\d*\s*$/.test(height.text)) return null;
  const struts = texGroup(code, height.to, '[', ']');
  const width = texGroup(code, struts?.to ?? height.to);
  const shift = width && texGroup(code, width.to, '[', ']');
  const body = width && texGroup(code, shift?.to ?? width.to);
  return body && { body, rowSpan: Number(height.text) };
}

function readCell(source, code, range, column, kinds, protectedSpans) {
  const slot = trimmedRange(code, range.from, range.to);
  let { from, to } = slot, span = 1, rowSpan = 1, kind = kinds[column];
  // An inline verb may be the whole cell. Use its actual source when the mask removed all its text.
  const verb = protectedSpans.find(([start, end]) => start >= range.from && end <= range.to && source[start] === '\\');
  if (from === to && verb) [from, to] = verb;
  if (code.startsWith('\\multicolumn', from) && commandAt(code, from)?.name === 'multicolumn') {
    const count = texGroup(code, from + '\\multicolumn'.length);
    const format = count && texGroup(code, count.to);
    const body = format && texGroup(code, format.to);
    if (!body || body.to !== to || !/^\s*[1-9]\d*\s*$/.test(count.text)) return null;
    const alignment = columnKinds(format.text);
    span = Number(count.text);
    if (alignment?.length !== 1 || span > kinds.length - column) return null;
    kind = alignment[0];
    ({ from, to } = trimmedRange(code, body.start, body.end));
  }
  const vertical = multirowBody(code, from);
  const multirow = vertical?.body.to === to;
  if (multirow) {
    rowSpan = vertical.rowSpan;
    ({ from, to } = trimmedRange(code, vertical.body.start, vertical.body.end));
  }
  // Keep standard formatting wrappers in the authored cell and edit their contents.
  for (let depth = 0; depth < 8 && from < to; ++depth) {
    const command = code[from] === '\\' && commandAt(code, from);
    const group = code[from] === '{' ? texGroup(code, from)
      : command && textWrappers.has(command.name) ? texGroup(code, command.to) : null;
    if (group?.to !== to) break;
    const inner = trimmedRange(code, group.start, group.end);
    ({ from, to } = inner);
  }
  if (verb && !multirow && span === 1) {
    from = Math.min(from, verb[0]);
    to = Math.max(to, verb[1]);
  }
  const raw = source.slice(from, to);
  const value = raw ? cellText(raw) : '';
  const preservesComment = protectedSpans.some(([start, end]) => start < to && end > from && source[start] === '%');
  return { column, span, rowSpan, multirow, kind, from, to, slotFrom: range.from, slotTo: range.to,
    mode: value === null ? 'latex' : 'text', value: value ?? raw, preservesComment };
}

function ruleEnd(code, command) {
  if (!ruleCommands.has(command.name) && command.name !== 'rowcolor') return null;
  let at = texGroup(code, command.to, '[', ']')?.to ?? command.to;
  if (command.name === 'cmidrule') at = texGroup(code, at, '(', ')')?.to ?? at;
  const required = command.name === 'rowcolor' ? 1 : ruleCommands.get(command.name);
  for (let index = 0; index < required; ++index) {
    const group = texGroup(code, at);
    if (!group) return null;
    at = group.to;
  }
  if (command.name === 'rowcolor') {
    at = texGroup(code, at, '[', ']')?.to ?? at;
    at = texGroup(code, at, '[', ']')?.to ?? at;
  }
  return at;
}

function captionRow(code, from, to) {
  let at = trimmedRange(code, from, to).from;
  const command = commandAt(code, at);
  if (command?.name !== 'caption') return false;
  at = command.to + Number(code[command.to] === '*');
  const caption = texGroup(code, texGroup(code, at, '[', ']')?.to ?? at);
  if (!caption || caption.to > to) return false;
  at = trimmedRange(code, caption.to, to).from;
  if (at === to) return true;
  const label = commandAt(code, at);
  const key = label?.name === 'label' && texGroup(code, label.to);
  return Boolean(key && key.to <= to && !code.slice(key.to, to).trim());
}

function parseRows(source, code, start, end, kinds, protectedSpans, longtable) {
  const rows = [], environments = [], parts = [], layoutRows = [];
  const rowLimit = longtable ? longtableRowLimit : tableRowLimit;
  let partStart = start, partFirst = 0;
  let math = null, ranges = [], slot = start, rowStart = start, lastRule = start;
  function reset(next) {
    ranges = [];
    rowStart = lastRule = slot = next;
  }
  function endPart(kind, stop, next) {
    parts.push({ kind, from: partStart, to: stop, first: partFirst, count: rows.length - partFirst });
    for (let index = partFirst; index < rows.length; ++index) rows[index].part = kind;
    partStart = next;
    partFirst = rows.length;
  }
  function finish(stop, next, separator = null) {
    if (longtable && !ranges.length && captionRow(code, slot, stop)) {
      layoutRows.push(source.slice(trimmedRange(code, slot, stop).from, next));
      reset(next);
      return true;
    }
    if (rows.length >= rowLimit || !ranges.length && !code.slice(slot, stop).trim() && !separator) return false;
    const cells = [];
    let column = 0;
    for (const range of [...ranges, { from: slot, to: stop }]) {
      if (column >= kinds.length) return false;
      const cell = readCell(source, code, range, column, kinds, protectedSpans);
      if (!cell) return false;
      cells.push(cell);
      column += cell.span;
    }
    if (column !== kinds.length) return false;
    let after = next;
    const newline = code.indexOf('\n', next);
    if (newline >= 0 && newline < end && !code.slice(next, newline).trim()) after = newline + 1;
    rows.push({ id: rows.length, from: Math.min(cells[0].from, trimmedRange(code, Math.max(rowStart, lastRule), stop).from),
      to: next, after, ended: Boolean(separator), separator, cells });
    reset(next);
    return true;
  }
  for (let at = start; at < end; ) {
    const token = code[at];
    if (token === '{') {
      const group = texGroup(code, at);
      if (!group || group.to > end) return null;
      at = group.to;
      continue;
    }
    if (token === '}') return null;
    if (token === '$') {
      const delimiter = code[at + 1] === '$' ? '$$' : '$';
      if (!math) math = delimiter;
      else if (math === delimiter) math = null;
      at += delimiter.length;
      continue;
    }
    if (token === '&' && !math && !environments.length) {
      ranges.push({ from: slot, to: at });
      slot = ++at;
      continue;
    }
    if (token !== '\\') { ++at; continue; }
    const command = commandAt(code, at);
    if (!command) return null;
    if (command.name === '(' || command.name === '[') math = command.name === '(' ? ')' : ']';
    else if (command.name === math) math = null;
    else if (command.name === 'begin' || command.name === 'end') {
      const group = texGroup(code, command.to);
      if (!group) return null;
      if (command.name === 'begin') environments.push(group.text);
      else if (environments.pop() !== group.text) return null;
      at = group.to;
      continue;
    } else if (!math && !environments.length) {
      const part = longtable && longtableSections.get(command.name);
      if (part) {
        if (parts.some(({ kind }) => kind === part)) return null;
        if ((ranges.length || code.slice(slot, at).trim()) && !finish(at, at)) return null;
        endPart(part, at, command.to);
        reset(command.to);
        at = command.to;
        continue;
      }
      if (longtable && command.name === 'kill') {
        const first = ranges[0]?.from ?? slot;
        layoutRows.push(source.slice(trimmedRange(code, first, at).from, command.to));
        reset(command.to);
        at = command.to;
        continue;
      }
      if (command.name === '\\' || command.name === 'tabularnewline') {
        const starred = command.to + Number(code[command.to] === '*');
        const next = alignmentRowBreak(code, starred, end);
        if (next === null || !finish(at, next, code.slice(at, command.to))) return null;
        at = next;
        continue;
      }
      if (explicitAlignment.has(command.name) || command.name === 'fi' ||
          command.name.startsWith('if') && command.name !== 'iff') return null;
      if (!ranges.length && !code.slice(slot, at).trim()) {
        const breakPage = longtable && longtableBreaks.has(command.name);
        const next = breakPage ? texGroup(code, command.to, '[', ']')?.to ?? command.to : ruleEnd(code, command);
        if (next !== null && next <= end) {
          if (breakPage) layoutRows.push(source.slice(at, next));
          if (command.name !== 'rowcolor') lastRule = next;
          else rowStart = at;
          slot = at = next;
          continue;
        }
      }
    }
    at = command.to;
  }
  if (math || environments.length) return null;
  if (ranges.length || code.slice(slot, end).trim()) {
    const { to } = trimmedRange(code, slot, end);
    if (!finish(to, to)) return null;
  }
  if (!rows.length) return null;
  if (longtable) endPart('body', end, end);
  return { rows, parts, rowLimit, layoutRows };
}

function markCoveredRows(rows, origins) {
  for (const { id, cell } of origins) {
    const bottom = id + cell.rowSpan;
    const right = cell.column + cell.span;
    if (bottom > rows.length) return false;
    for (let row = id + 1; row < bottom; ++row) {
      if (rows[row].part !== rows[id].part) return false;
      for (const item of rows[row].cells) {
        if (item.column >= right || item.column + item.span <= cell.column) continue;
        if (item.column < cell.column || item.column + item.span > right || item.covered ||
            item.multirow || item.value !== '') return false;
        item.covered = [id, cell.column];
      }
    }
  }
  return true;
}

function readTable(source, code, bounds, protectedSpans) {
  if (bounds.to - bounds.from > balancedCellLimit) return null;
  let at = bounds.argumentsFrom;
  const longtable = bounds.name === 'longtable';
  if (!longtable && bounds.name !== 'tabular') {
    const width = texGroup(code, at);
    if (!width) return null;
    at = width.to;
  }
  const format = texGroup(code, texGroup(code, at, '[', ']')?.to ?? at);
  if (!format || format.to >= bounds.bodyEnd) return null;
  const kinds = columnKinds(format.text);
  if (!kinds) return null;
  const inside = protectedSpans.filter(([from, to]) => from >= format.to && to <= bounds.bodyEnd);
  const parsed = parseRows(source, code, format.to, bounds.bodyEnd, kinds, inside, longtable);
  if (!parsed) return null;
  const { rows } = parsed;
  const nativeMerges = [...sourceCommands(code.slice(format.to, bounds.bodyEnd))].filter(({ name }) => name === 'multirow');
  const origins = rows.flatMap(({ id, cells }) => cells.filter((cell) => cell.multirow).map((cell) => ({ id, cell })));
  if (origins.length !== nativeMerges.length || !markCoveredRows(rows, origins)) return null;
  const bodyMerged = origins.some(({ id }) => !longtable || rows[id].part === 'body');
  return { ...bounds, ...parsed, kinds, formatEnd: format.to, multirow: origins.length > 0, bodyMerged };
}

export function nativeTable(files, location) {
  const { path, line } = location;
  const source = files[path];
  if (typeof source !== 'string' || !Number.isInteger(line) || line < 1) return null;
  const lines = sourceLines(source);
  const row = lines[line - 1];
  if (!row) return null;
  const protectedSpans = [];
  const code = literalSource(source, (from, to) => protectedSpans.push([from, to]));
  const precise = Number.isInteger(location.from);
  const start = precise ? location.from : row.start, end = precise ? start + 1 : row.start + Math.max(1, row.raw.length);
  const matches = tableBounds(code).filter((table) => table.from < end && table.to > start);
  if (!matches.length || matches.length > 1 && !precise) return null;
  const found = readTable(source, code, matches[0], protectedSpans);
  if (!found) return null;
  const hit = found.rows.flatMap(({ id, cells }) => cells.map((cell) => ({ id, cell }))).find(({ cell }) =>
    precise ? start >= cell.slotFrom && start <= cell.slotTo : cell.slotFrom < end && cell.slotTo >= start);
  const first = found.parts.find(({ kind, count }) => kind === 'body' && count)?.first ?? 0;
  return { ...found, native: true, path, line: sourcePoint(source, found.from).line, last: sourcePoint(source, found.to).line,
    selection: hit ? hit.cell.covered ?? [hit.id, hit.cell.column] : [first, 0], raw: source.slice(found.from, found.to) };
}

export function nativeTableSelection(table, printedText) {
  const literal = matchText(printedText);
  if (!literal) return null;
  let selection = null;
  for (const { id, cells } of table.rows) {
    for (const cell of cells) {
      if (cell.covered) continue;
      // A macro or unparsed expression can emit the same text as a different source cell.
      if (cell.mode !== 'text') return null;
      if (!cell.value.split('\n').some((line) => matchText(line) === literal)) continue;
      if (selection) return null;
      selection = [id, cell.column];
    }
  }
  return selection;
}

export function nativeTableCell(files, target) {
  if (target?.kind !== 'cell') return null;
  const table = nativeTable(files, target);
  const row = table?.rows[table.selection[0]];
  const cell = row?.cells.find(({ column }) => column === table.selection[1]);
  return cell && !cell.covered && cell.slotFrom <= target.from && target.to <= cell.slotTo ? table : null;
}

function printedLongtableCell(table, source, candidates, text) {
  const atPoint = candidates.filter(({ vertical, horizontal }) => vertical <= 2.5 && horizontal <= 1.5);
  const words = atPoint.filter(({ kind }) => kind === 'x');
  const witness = words.length ? words : atPoint.filter(({ horizontalChild }) => horizontalChild);
  if (!witness.length || witness.some(({ path }) => path !== table.path)) return null;
  const lines = sourceLines(source);
  const matched = witness.map(({ line }) => {
    const offset = lines[line - 1];
    return offset && table.rows.filter(({ from, to }) => from < offset.start + offset.raw.length && to > offset.start);
  });
  if (matched.some((rows) => rows?.length !== 1 || rows[0] !== matched[0]?.[0])) return null;
  return nativeTableSelection({ rows: matched[0] }, text);
}

export function nativeTableAtPrinted(files, { candidates, text = '', provePrinted, point }, target) {
  const exact = nativeTableCell(files, target);
  const table = exact || renderedStructureAt(files, candidates, nativeTable);
  if (!table) return null;
  const longtable = table.name === 'longtable';
  let selection = null;
  if (provePrinted?.()) {
    selection = longtable ? printedLongtableCell(table, files[table.path], candidates, text)
      : exact?.selection ?? nativeTableSelection(table, text);
  }
  return { ...table, selection, ...(longtable && { printedPage: point?.page }) };
}

export function nativeTableRow(kinds, id, part) {
  return { id, part, cells: kinds.map((kind, column) => ({ kind, column, span: 1, rowSpan: 1, mode: 'text', value: '' })) };
}

export function pasteNativeTableRange(table, rows, [row, column], values, newId) {
  const bottom = row + values.length, right = column + values[0].length;
  if (right > table.kinds.length) throw tableError('columns', 'Choose a worksheet range that fits the table columns.');
  if (bottom > table.rowLimit) throw tableError('row-limit', 'The pasted range would exceed ' + table.rowLimit + ' rows.');
  const part = rows[row].part;
  if (part && part !== 'body' && (bottom > rows.length || rows[bottom - 1].part !== part)) {
    throw tableError('table-part', 'Keep the pasted range within this section of the long table.');
  }
  if (table.bodyMerged && bottom > rows.length) throw tableError('merged-rows', 'The range must fit the rows of this vertically merged table.');
  const next = rows.slice();
  while (next.length < bottom) next.push(nativeTableRow(table.kinds, newId(), part));
  for (let index = row; index < bottom; ++index) {
    const cells = next[index].cells;
    const target = values[index - row];
    const replaced = cells.filter((cell) => cell.column < right && cell.column + cell.span > column);
    if (replaced.length !== target.length || replaced.some(({ span, rowSpan, covered, multirow }) => span !== 1 || rowSpan !== 1 || covered || multirow)) {
      throw tableError('overlap', 'Choose a range of unmerged cells for this paste.');
    }
    if (replaced.some(({ preservesComment }) => preservesComment)) {
      throw tableError('comments', 'Edit the cells with inline LaTeX comments individually.');
    }
    next[index] = { ...next[index], cells: cells.map((cell) => cell.column >= column && cell.column < right
      ? { ...cell, value: target[cell.column - column], mode: 'text' } : cell) };
  }
  return next;
}

function cellValue(cell, leading = false) {
  const value = cell.value.replace(/\r\n?/g, '\n');
  const encoded = cell.mode === 'latex' ? value : literalReplacement({ kind: cell.kind, tableCell: true }, value);
  // A bracket or star at the start of a row can become a preceding row-break option.
  return leading && /^[\[*]/.test(encoded.trimStart()) ? '{' + encoded + '}' : encoded;
}

function rowCellPatches(original, row, source) {
  return original.cells.flatMap((cell, index) => {
    const draft = row.cells[index];
    if (draft.value === cell.value && draft.mode === cell.mode) return [];
    const nakedStart = !index && !cell.multirow && cell.span === 1 &&
      literalSource(source.slice(cell.slotFrom, cell.from)).trim() === '';
    const insert = cellValue(draft, nakedStart);
    return insert === source.slice(cell.from, cell.to) ? [] : [{ from: cell.from, to: cell.to, insert }];
  });
}

function nextRowPatches(table, source, rows) {
  const changes = [];
  const terminators = new Map();
  const separator = table.rows.findLast((row) => row.ended)?.separator ?? '\\tabularnewline';
  for (const original of table.rows) {
    const row = rows.find(({ id }) => id === original.id);
    if (!row) {
      changes.push({ from: original.from, to: original.to, insert: '' });
      continue;
    }
    const replacements = rowCellPatches(original, row, source);
    const following = rows[rows.indexOf(row) + 1];
    if (!original.ended && following && following.part === original.part) {
      let tail = replacements.find(({ from, to }) => from === original.to && to === from);
      if (!tail) {
        tail = { from: original.to, to: original.to, insert: '' };
        replacements.push(tail);
      }
      tail.insert += ' ' + separator;
      terminators.set(original.id, tail);
    }
    changes.push(...replacements);
  }
  for (let index = 0; index < rows.length; ) {
    const row = rows[index];
    if (table.rows[row.id]) { ++index; continue; }
    const previous = table.rows[rows[index - 1]?.id];
    const inserted = [];
    while (rows[index] && !table.rows[rows[index].id]) {
      inserted.push(rows[index].cells.map((cell, c) => cellValue(cell, c === 0)).join(' & ') + ' ' + (previous?.separator ?? separator));
      ++index;
    }
    const following = table.rows[rows[index]?.id];
    const example = previous ?? following ?? table.rows[0];
    const sampleIndent = source.slice(source.lastIndexOf('\n', example.from - 1) + 1, example.from);
    const indent = /^[ \t]*$/.test(sampleIndent) ? sampleIndent : '  ';
    const at = previous?.after ?? following?.from ?? table.rows[0].from;
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const opening = source[at - 1] === '\n' ? '' : newline;
    const insert = opening + inserted.map((line) => indent + line).join(newline) + newline;
    const terminator = terminators.get(previous?.id);
    if (terminator && terminator.from === at) terminator.insert += insert;
    else changes.push({ from: at, to: at, insert });
  }
  return changes;
}

const countLines = (text) => text.split('\n').length - 1;

function orderedRowError() {
  return tableError('row-order-layout', 'This layout has custom row boundaries. To update cells, keep the manuscript order and clear row additions and removals.');
}

function orderedRowBlocks(table, source, start) {
  const body = table.rows.slice(start);
  const part = table.parts.find(({ kind }) => kind === 'body');
  const boundary = part?.from ?? table.rows[start - 1]?.after ?? table.formatEnd;
  const lineBreak = source.indexOf('\n', boundary);
  const bodyStart = boundary && source[boundary - 1] === '\n' ? boundary : lineBreak + 1;
  let after = bodyStart;
  return body.map((row, index) => {
    const first = source.lastIndexOf('\n', row.from - 1) + 1;
    if (!bodyStart || first < after || source.slice(first, row.from).trim() ||
        row.after <= row.to || source[row.after - 1] !== '\n') throw orderedRowError();
    const gap = source.slice(after, first);
    // A table rule belongs to its physical slot. Standalone notes after it
    // belong to the next row, along with inline comments and cell wrappers.
    const simple = /^([ \t]*\\hline[ \t]*\r?\n)?((?:[ \t]*(?:%[^\n]*)?\r?\n)*)$/.exec(gap);
    if (index && !simple) throw orderedRowError();
    const note = simple?.[2] ?? /(?:^|\n)((?:[ \t]*(?:%[^\n]*)?\r?\n)*)$/.exec(gap)?.[1] ?? '';
    const from = first - (index || note.includes('%') ? note.length : 0);
    const rule = index ? simple[1] ?? '' : '';
    const block = { row, from, to: row.after, first, rule, ruleFrom: after };
    after = row.after;
    return block;
  });
}

function sourceRowLines(source, blocks) {
  const lines = new Map();
  for (const { row, from, to } of blocks) {
    const line = sourcePoint(source, from).line;
    const length = countLines(source.slice(from, to));
    for (let offset = 0; offset < length; ++offset) lines.set(line + offset, row.id);
  }
  return lines;
}

export function nativeTableRowLines(table, source, start) {
  try { return sourceRowLines(source, orderedRowBlocks(table, source, start)); }
  catch (error) {
    if (error.code !== 'row-order-layout') throw error;
    return new Map();
  }
}

function orderedBodyPatches(table, source, rows, start) {
  const desired = rows.slice(start);
  const original = table.rows.slice(start);
  if (desired.length === original.length && desired.every(({ id }, index) => id === original[index].id)) return null;
  if (!original.length || !desired.length || rows.slice(0, start).some(({ id }, index) => id !== table.rows[index]?.id))
    throw orderedRowError();

  const blocks = orderedRowBlocks(table, source, start);
  const rules = blocks.slice(1).map(({ rule, ruleFrom }) => ({ text: rule, from: ruleFrom }));
  if (rules.some(({ text }) => Boolean(text) !== Boolean(rules[0].text))) throw orderedRowError();
  const index = new Map(blocks.map((block) => [block.row.id, block]));
  const fixed = table.rows.slice(0, start).flatMap((row, at) => rowCellPatches(row, rows[at], source));
  const from = blocks[0].from, to = blocks.at(-1).to;
  const originalLine = sourcePoint(source, from).line;
  const lines = new Map(Array.from({ length: countLines(source.slice(from, to)) }, (_, offset) => [originalLine + offset, null]));
  let line = originalLine + fixed.reduce((sum, patch) =>
    sum + countLines(patch.insert) - countLines(source.slice(patch.from, patch.to)), 0);
  const sample = blocks[0];
  const indent = source.slice(sample.first, sample.row.from);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const separator = original.findLast(({ ended }) => ended)?.separator ?? '\\tabularnewline';
  const output = [];

  function write(text, oldFrom, oldTo) {
    if (oldFrom !== undefined) {
      const sourceLine = sourcePoint(source, oldFrom).line;
      for (let offset = 0; offset < countLines(source.slice(oldFrom, oldTo)); ++offset) {
        lines.set(sourceLine + offset, line + Math.min(offset, Math.max(0, countLines(text) - 1)));
      }
    }
    output.push(text);
    line += countLines(text);
  }

  for (const [at, row] of desired.entries()) {
    if (at && rules.length) {
      const rule = rules[Math.min(at - 1, rules.length - 1)];
      const realSlot = at - 1 < rules.length;
      write(rule.text, realSlot ? rule.from : undefined, rule.from + rule.text.length);
    }
    const block = index.get(row.id);
    if (!block) {
      write(indent + row.cells.map((cell, column) => cellValue(cell, column === 0)).join(' & ') + ' ' + separator + newline);
      continue;
    }
    const changes = rowCellPatches(block.row, row, source);
    if (!block.row.ended && at < desired.length - 1) {
      const tail = changes.find((patch) => patch.from === block.row.to && patch.to === block.row.to);
      if (tail) tail.insert += ' ' + separator;
      else changes.push({ from: block.row.to, to: block.row.to, insert: ' ' + separator });
    }
    const bytes = applySourcePatches({ row: source.slice(block.from, block.to) }, {
      row: changes.map((patch) => ({ ...patch, from: patch.from - block.from, to: patch.to - block.from })),
    }).row;
    write(bytes, block.from, block.to);
  }
  return { patches: [...fixed, { from, to, insert: output.join('') }], lines, rows: sourceRowLines(source, blocks) };
}

export function nativeTablePlan(project, table, rows, selection = table.selection, rowOrder) {
  const source = project.files[table.path];
  if (source?.slice(table.from, table.to) !== table.raw) throw tableError('stale', 'The table source changed. Open it again to review.');
  if (!rows.length || rows.length > table.rowLimit) throw tableError('row-count', 'Keep between 1 and ' + table.rowLimit + ' table rows.');
  if (table.bodyMerged && (rows.length !== table.rows.length || rows.some((row, index) => row.id !== table.rows[index]?.id))) {
    throw tableError('row-structure', 'Edit the rows of a vertically merged table in source.');
  }
  const ordering = rowOrder && orderedBodyPatches(table, source, rows, rowOrder.start);
  const changes = { [table.path]: ordering?.patches ?? nextRowPatches(table, source, rows) };
  if (!changes[table.path].length) return null;
  const files = applySourcePatches({ ...project.files }, changes);
  validateFiles(files);
  const candidate = nativeTable(files, { path: table.path, line: table.line, from: table.from });
  if (candidate?.rows.length !== rows.length || candidate.kinds.length !== table.kinds.length ||
      candidate.parts.length !== table.parts.length || candidate.parts.some((part, index) => {
        const before = table.parts[index];
        return part.kind !== before.kind || part.kind !== 'body' && part.count !== before.count;
      }) ||
      candidate.layoutRows.length !== table.layoutRows.length || candidate.layoutRows.some((row, index) => row !== table.layoutRows[index]) ||
      candidate.rows.some((row, index) => row.part !== rows[index].part || row.cells.length !== rows[index].cells.length ||
        row.cells.some((cell, column) => cell.span !== rows[index].cells[column].span ||
          cell.rowSpan !== rows[index].cells[column].rowSpan || cell.multirow !== Boolean(rows[index].cells[column].multirow) ||
          Boolean(cell.covered) !== Boolean(rows[index].cells[column].covered)))) {
    throw tableError('cell-structure', 'Keep LaTeX expressions inside their cells. Use the grid to add or remove rows.');
  }
  if (rowOrder && candidate.rows.slice(rowOrder.start).some((row, index) => {
    const key = row.cells[rowOrder.column];
    return key.mode !== 'text' || key.value !== rows[rowOrder.start + index].cells[rowOrder.column].value;
  })) throw tableError('row-order-layout', 'The compiled rows could not preserve the selected identifiers in source.');

  const row = candidate.rows[Math.min(selection[0], candidate.rows.length - 1)];
  const cell = row.cells.find(({ column, span }) => selection[1] >= column && selection[1] < column + span) ?? row.cells[0];
  const focus = { path: table.path, ...sourcePoint(files[table.path], cell.from) };
  const printed = [cell, ...row.cells].find(({ value, mode }) => mode === 'text' && value.trim());
  const focusText = printed?.value.split('\n').find((line) => line.trim() && line.trim().length <= 100)?.trim() || '';
  const first = row.cells[0];
  const heading = first.covered
    ? candidate.rows[first.covered[0]].cells.find(({ column }) => column === first.covered[1])
    : first;
  const rowLabel = heading !== cell && heading.mode === 'text' ? heading.value.trim().split('\n')[0] : '';
  const part = candidate.parts.find(({ kind }) => kind === row.part);
  const focusCell = { row: row.id - (part?.first ?? 0), column: cell.column, span: cell.span, rowLabel, ...(part && { part: part.kind }) };
  return { path: table.path, line: table.line, focus, focusText, focusCell, focusPage: table.printedPage,
    changes, ...(ordering && { sourceLineMoves: { path: table.path, lines: ordering.lines, rows: ordering.rows } }),
    current: project, draft: { ...project, files } };
}
