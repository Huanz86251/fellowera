import { graphemeSegments } from '../shared/text-segments.js';
import { wordApostrophes } from '../shared/case-offset.js';
import { bookFormat } from '../spreadsheet/format.js';
import { bibliographyKeys } from './bibtexEntries.js';
import { mathCatalogue } from './mathPalette.js';
import { tableRowLimit, longtableRowLimit, tableColumnLimit } from './tableLimits.js';
import { escapeText, hasLiteralMarkup, texEscape, texTextEscapes, literalSource, sourceCommands, sourceLines, splitsSurrogatePair, stripComment, texGroup } from './sourceSyntax.js';

export { escapeText, texEscape, literalSource, sourceCommands, sourceLines, stripComment, texGroup };

export { tableRowLimit, longtableRowLimit, tableColumnLimit };
export const workbookOpenedEvent = 'strata:latex-workbook-opened';
export const formulaToolsUsedEvent = 'strata:latex-formula-tools-used';

export const textWrappers = new Set(['emph', 'textbf', 'textit', 'textsl', 'textsc', 'textsf', 'textrm', 'textnormal', 'underline', 'mbox']);
export const textEnvironments = new Set(['document', 'abstract', 'quote', 'quotation', 'center', 'flushleft', 'flushright',
  'itemize', 'enumerate', 'description', 'minipage', 'proof', 'theorem', 'lemma', 'proposition', 'corollary',
  'definition', 'remark', 'example', 'table', 'table*', 'tabular', 'tabular*', 'tabularx', 'longtable']);

const decodeTokens = new Map(Object.entries(texTextEscapes).map(([key, value]) => [value, key]));
const explicitSpace = '\\ {}';
const explicitBreak = '\\newline{}';
decodeTokens.set(explicitSpace, ' ');
decodeTokens.set(explicitBreak, '\n');
decodeTokens.set('\\leavevmode' + explicitBreak, '\n');
decodeTokens.set('``', '“');
decodeTokens.set("''", '”');
const encodedToken = /\\(?:text(?:backslash|asciitilde|asciicircum|bar|less|greater)\{\}|(?:leavevmode\\)?newline\{\}| \{\}|[{}#$%&_])/g;
// The paired quotes occupy two source positions but just one printed glyph.
// Keep them out of the repeated formattingGroup pattern (overlapping tokens).
const printedToken = new RegExp(encodedToken.source + "|``|''", 'g');
const imageFormats = /\.(?:png|jpe?g|pdf)$/i;
const tableEnvironments = /\\(begin|end)\{(tabular\*?|tabularx|longtable|array)\}/g;
export const isImageAsset = (name) => imageFormats.test(name);
export const isTableAsset = (name) => ['xlsx', 'csv', 'tsv'].includes(bookFormat(name));

// A clipboard run can end inside a quotation (e.g. before a bold word).
// Keep the direction across runs, without changing a measurement like 5".
export function proseQuotes(text, context = {}) {
  const result = text.replace(/"/g, (_, at) => {
    const before = text[at - 1] ?? context.previous ?? '';
    if (!context.open && /[0-9]/.test(before)) return '"';
    const opening = !context.open && (!before || /[\s\p{Ps}\p{Pi}:;=—–，。！？：；]/u.test(before)
      || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(before) && /[^\s\p{P}]/u.test(text[at + 1] ?? ''));
    context.open = opening;
    return opening ? '“' : '”';
  });
  if (text) context.previous = text.at(-1);
  return result;
}

export function texQuotes(text) {
  return text.replaceAll('“', '``').replaceAll('”', "''");
}

function encodeLiteral(target, text) {
  const lines = text.replace(/\r\n?/g, '\n').replaceAll('\t', '  ').split('\n');
  const escaped = lines.map((line) => escapeText(line).replace(/^ +| {2,}| +$/g, (spaces) => explicitSpace.repeat(spaces.length)));
  if (target.kind === 'cell' && escaped.length > 1) return '\\shortstack[l]{' + escaped.join('\\\\') + '}';
  // Shift+Enter at the beginning must start horizontal mode before \newline.
  const prefix = escaped.length > 1 && !escaped[0] ? '\\leavevmode' : '';
  return prefix + escaped.join(explicitBreak);
}

function encodeRun(target, text) {
  const raw = encodeLiteral(target, text);
  return target.style ? formatPrintedTarget({ ...target, raw }, target.style) : raw;
}

export function literalReplacement(target, text) {
  return formattedReplacement(target, text, target.style);
}

export function toggleInlineStyle(style = defaultInlineStyle, key) {
  if (key === 'weight') return { ...style, weight: style.weight === 'bold' ? 'normal' : 'bold' };
  if (key === 'shape') return { ...style, shape: style.shape === 'italic' ? 'upright' : 'italic' };
  throw new TypeError('Unknown inline style toggle.');
}

// The outer title group and the document class can supply their own font.
// Keep those declarations outside the edit and emit only the local overrides.
export function formatPrintedTarget(target, style) {
  const inherited = target.inheritedStyle;
  if (!inherited) return inlineFormat(target.raw, style);
  const overrides = { ...style };
  for (const key of Object.keys(defaultInlineStyle)) {
    if (overrides[key] === inherited[key]) overrides[key] = '';
  }
  return inlineFormat(target.raw, overrides);
}

export function formattedReplacement(target, text, style, start = 0, end = text.length) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > text.length ||
      splitsSurrogatePair(text, start) || splitsSurrogatePair(text, end)) throw new RangeError('Invalid text selection.');
  if ((target.kind === 'paragraph' && !target.tableCell) || target.kind === 'heading') {
    // Normalise before splitting styles so a selection crossing two spaces
    // or a quote still applies to the intended characters.
    const normal = value => target.preserveSpaces ? value.replace(/\r\n?/g, '\n') :
      value.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ');
    const whole = start === end || start === 0 && end === text.length;
    if (!whole) {
      start = normal(text.slice(0, start)).length;
      end = normal(text.slice(0, end)).length;
    }
    text = proseQuotes(normal(text));
    if (target.kind === 'heading' && text.includes('\n')) throw new Error('Apply line breaks in this heading from the source editor.');
    if (whole) { start = 0; end = text.length; }
    // Keep font declarations local to each paragraph. A single newline
    // remains an explicit line break, including in older saved drafts.
    let cursor = 0;
    return text.split(/(\n(?: ?\n)+)/).map((part, index) => {
      const a = Math.max(start - cursor, 0), b = Math.min(end - cursor, part.length);
      cursor += part.length;
      if (index % 2) return '\n\n';
      if (!part) return '';
      return texQuotes(a < b ? formatRun(target, part, style, a, b) : encodeRun(target, part));
    }).join('');
  }
  return formatRun(target, text, style, start, end);
}

function formatRun(target, text, style, start, end) {
  const styled = { ...target, style };
  if (start === end || (start === 0 && end === text.length)) return encodeRun(styled, text);
  if (target.kind === 'cell' && /[\r\n]/.test(text)) {
    // A table cell must retain one shortstack, even when the style spans rows.
    const lines = text.split(/\r\n?|\n/);
    let offset = 0;
    const rows = lines.map((line) => {
      const a = Math.max(start - offset, 0), b = Math.min(end - offset, line.length);
      offset += line.length;
      offset += text.startsWith('\r\n', offset) ? 2 : 1;
      return a < b ? formatRun(target, line, style, a, b) : encodeRun(target, line);
    });
    return '\\shortstack[l]{' + rows.join('\\\\') + '}';
  }
  // Keep ordinary word separators outside the font commands. Otherwise TeX
  // would swallow a leading space, or we'd need a visible \ {} in the source.
  const separator = i => i > 0 && i + 1 < text.length && text[i] === ' ' && !/\s/.test(text[i - 1] + text[i + 1]);
  const part = (from, to, run) => {
    if (from === to) return '';
    const left = separator(from) ? ' ' : '';
    const right = to - from > left.length && separator(to - 1) ? ' ' : '';
    const body = text.slice(from + left.length, to - right.length);
    return left + (body ? encodeRun(run, body) : '') + right;
  };
  return part(0, start, target) + part(start, end, styled) + part(end, text.length, target);
}

function decodedText(source, tokens) {
  if (!source || /[\\{}$%^&#_~]/.test(source.replace(encodedToken, ''))) return null;
  return source.replace(tokens, (token) => decodeTokens.get(token));
}

export function plainText(source) {
  return decodedText(source, printedToken);
}

function redefinesHfill([path, text]) {
  if (!/\.(?:tex|sty|cls)$/iu.test(path) || typeof text !== 'string' || !text.includes('\\hfill')) return false;
  const code = literalSource(text);
  for (const command of sourceCommands(code)) {
    if (command.name === 'let' || command.name === 'futurelet') {
      if (/^\s*\\hfill(?![A-Za-z@])/u.test(code.slice(command.to))) return true;
    } else if (texDeclaration(code, command)?.name === '\\hfill') return true;
  }
  return false;
}

export function passageSourceFiles(files, { path, from, to, raw }) {
  const source = files[path];
  if (typeof source !== 'string' || /[\r\n]/u.test(raw) || source.slice(from, to) !== raw) return files;
  const start = source.lastIndexOf('\n', from - 1) + 1;
  const prefix = /^[ \t]*\\hfill[ \t]+/u.exec(source.slice(start, from))?.[0];
  if (!start || !prefix) return files;
  const prior = source.slice(source.lastIndexOf('\n', start - 2) + 1, start - 1);
  const breaksParagraph = /^[ \t]*\\(?:par|newpage|clearpage|begin[ \t]*\{document\})[ \t\r]*$/u;
  if (!/^[ \t\r]*$/u.test(prior) && !breaksParagraph.test(stripComment(prior))) return files;
  const end = source.indexOf('\n', to);
  const row = stripComment(source.slice(start, end < 0 ? source.length : end));
  const suffix = plainText(row.slice(prefix.length).trimEnd());
  if (to > start + row.length || !suffix || /[\r\n]/u.test(suffix) || Object.entries(files).some(redefinesHfill)) return files;
  // Preserve the authored offsets while this read-only locator checks the printed suffix.
  return { ...files, [path]: source.slice(0, start) + ' '.repeat(prefix.length) + source.slice(start + prefix.length) };
}

export function sourcePoint(source, offset) {
  const prefix = source.slice(0, offset).replace(/\r\n?/g, '\n');
  return { line: prefix.split('\n').length, column: prefix.length - prefix.lastIndexOf('\n') };
}

export function texDeclaration(code, command) {
  if (/^(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|newenvironment|renewenvironment)$/.test(command.name)) {
    const start = command.to + Number(code[command.to] === '*');
    const bracketed = texGroup(code, start);
    const bare = !bracketed && /^\s*(\\(?:[A-Za-z@]+|.))/.exec(code.slice(start));
    if (!bracketed && !bare) return null;
    const name = bracketed ? bracketed.text.trim() : bare[1];
    const afterName = bracketed?.to ?? start + bare[0].length;
    const arity = texGroup(code, afterName, '[', ']');
    const defaultValue = arity && texGroup(code, arity.to, '[', ']');
    const body = texGroup(code, defaultValue?.to ?? arity?.to ?? afterName);
    if (!body) return null;
    const environment = command.name.endsWith('environment');
    const to = environment ? texGroup(code, body.to)?.to ?? body.to : body.to;
    const count = arity?.text.trim() ?? '0';
    const parameters = !defaultValue && /^[0-9]$/.test(count)
      ? Array.from({ length: Number(count) }, (_part, index) => '#' + (index + 1)).join('') : undefined;
    return { name, parameters, body, to, environment };
  }
  if (/^(?:def|gdef|edef|xdef)$/.test(command.name)) {
    const signature = /^\s*(\\(?:[A-Za-z@]+|.))([^{}]*)\{/.exec(code.slice(command.to));
    if (!signature) return null;
    const body = texGroup(code, command.to + signature[0].length - 1);
    return body && { name: signature[1], parameters: signature[2], body, to: body.to };
  }
  return null;
}

export function alignmentRowBreak(code, at, end = code.length) {
  const option = texGroup(code, at, '[', ']');
  if (option) return option.to <= end ? option.to : null;
  return code.slice(at, end).trimStart().startsWith('[') ? null : at;
}

export function alignmentRowStart(value) {
  return /^[\[*]/.test(value) ? '{}' + value : value;
}

export const sourceIndexName = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export function* indexEntryRanges(code) {
  let end = 0;
  for (const command of sourceCommands(code)) {
    if (command.from < end || command.name !== 'index') continue;
    const name = texGroup(code, command.to, '[', ']');
    if (name && !sourceIndexName.test(name.text.trim())) continue;
    const group = texGroup(code, name?.to ?? command.to);
    if (!group) continue;
    end = group.to;
    yield { from: command.from, to: end, name: name?.text.trim(), value: group.text };
  }
}

export function sourceScope(code, offset) {
  const frames = [{ name: null, from: -1, cell: -1 }];
  let braces = 0;
  let conditional = 0, explicitGroups = 0;
  const tokens = /\\newif\s*\\if[A-Za-z@]+|\\(begin|end)\s*\{([^{}\n]+)\}|\\(if[A-Za-z@]*|fi)(?![A-Za-z@])|\\[A-Za-z@]+|\\[^\n]|[{}&]/g;
  for (const match of code.slice(0, offset).matchAll(tokens)) {
    const [token, boundary, name, condition] = match;
    if (boundary === 'begin') frames.push({ name, from: match.index, cell: -1 });
    else if (boundary === 'end') {
      if (frames.at(-1).name !== name) return null;
      frames.pop();
    } else if (condition === 'fi') conditional--;
    else if (condition) conditional++;
    else if (!braces && (token === '\\begingroup' || token === '\\bgroup')) explicitGroups++;
    else if (!braces && (token === '\\endgroup' || token === '\\egroup')) explicitGroups--;
    else if (token === '{') braces++;
    else if (token === '}') braces--;
    else if (!braces && ['&', '\\\\', '\\cr', '\\crcr', '\\tabularnewline'].includes(token)) {
      frames.at(-1).cell = match.index;
    }
    if (braces < 0 || conditional < 0) return null;
  }
  const open = frames.slice(1);
  return { environments: open.map(({ name }) => name), environmentStarts: open.map(({ from }) => from),
    alignmentCell: frames.at(-1).cell, braces, conditional, explicitGroups };
}

export function atDocumentLevel(code, offset, environment) {
  const scope = sourceScope(code, offset);
  if (!scope) return false;
  const { environments, braces, conditional } = scope;
  return !braces && !conditional && (environment
    ? environments.length === 1 && environments[0] === environment
    : environments.length === 0);
}

function cellRanges(row) {
  const code = row.code.replace(/\s*\\\\(?:\s*\[[^\]]*\])?\s*$/, '');
  const cells = [];
  let from = 0;
  let escaped = false;
  let braces = 0;
  for (let i = 0; i <= code.length; ++i) {
    const ch = code[i];
    if (!escaped && ch === '{') ++braces;
    if (!escaped && ch === '}') --braces;
    if (i === code.length || !escaped && ch === '&' && braces === 0) {
      cells.push({ raw: code.slice(from, i), from: row.start + from, kind: 'cell' });
      from = i + 1;
    }
    escaped = ch === '\\' && !escaped;
  }
  return cells;
}

function headingRange(row, command, line) {
  const { starred, group } = headingArgument(row.code, command);
  if (!group) return null;
  const headingType = sectionLevels.includes(command.name) ? command.name : undefined;
  const prefix = fontPrefix(group.text);
  const inheritedStyle = currentStyle(prefix);
  if (headingType) inheritedStyle.weight ||= 'bold';
  return { raw: group.text.slice(prefix.length), from: row.start + group.start + prefix.length, line, kind: 'heading', headingType,
    numbered: headingType && !starred, inheritedStyle };
}

// TeX prints a stored title at \maketitle. SyncTeX normally points at that
// command, not the editable declaration. Resolve only unambiguous local fields.
function titleDeclarations(source, rows, line) {
  const declarations = new Map();
  for (let i = 0; i < line - 1; i++) {
    const row = rows[i];
    if (!/^\s*\\(?:title|author|date)\b/.test(row.code)) continue;
    const command = sourceCommands(row.code).next().value;
    if (declarations.has(command.name)) return [];
    declarations.set(command.name, headingRange(row, command, i + 1));
  }
  const code = literalSource(source);
  return [...declarations.values()].filter(range => range && safeTextContext(rows, range.line) &&
    code.slice(range.from, range.from + range.raw.length) === range.raw &&
    (atDocumentLevel(code, rows[range.line - 1].start) || atDocumentLevel(code, rows[range.line - 1].start, 'document')));
}

function visualRanges(source, line, rows = sourceLines(source)) {
  const row = rows[line - 1];
  if (!row) return [];
  const prefix = source.slice(0, row.start);
  const state = [...prefix.matchAll(tableEnvironments)].at(-1);
  if (state?.[1] === 'begin' && /\\\\(?:\s*\[[^\]]*\])?\s*$/.test(row.code)) return cellRanges(row);
  if (/^\s*\\(?:maketitle|titlepage)\s*$/.test(row.code)) return titleDeclarations(source, rows, line);
  const command = sourceCommands(row.code).next().value;
  if (command && !row.code.slice(0, command.from).trim() &&
      (sectionLevels.includes(command.name) || command.name === 'title' || command.name === 'author')) {
    const heading = headingRange(row, command, line);
    if (heading) return [heading];
  }
  // A previous PDF edit can wrap the very first word or the entire line.
  // Let styleRuns verify the wrapper before offering another selection edit.
  if (state?.[1] !== 'begin' && !/^\s*\\(?!text(?:bf|it)\{)/u.test(row.code.replace(encodedToken, ''))) {
    const title = scopedTitle(row);
    if (title) return [title];
    // End an editable paragraph before trailing index commands so a replacement preserves them.
    let end = row.code.length;
    for (const { from, to } of [...indexEntryRanges(row.code)].reverse()) {
      if (row.code.slice(to, end).trim()) break;
      end = from;
    }
    return [{ raw: row.code.slice(0, end), from: row.start, kind: 'paragraph' }];
  }
  return [];
}

export function matchText(text) {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function printedLineKey(text) {
  return wordApostrophes(matchText(text));
}

function caretBoundaries(text) {
  const points = [];
  let keyOffset = 0;
  for (const word of text.matchAll(/\S+/gu)) {
    if (points.length) keyOffset++;
    for (const { segment, index } of graphemeSegments(word[0])) {
      points.push({ raw: word.index + index, key: keyOffset });
      keyOffset += segment.normalize('NFKC').length;
    }
    points.push({ raw: word.index + word[0].length, key: keyOffset });
  }
  return points;
}

function nearestCaretBoundary(points, column, offset) {
  const next = points.findIndex((point) => point[column] >= offset);
  if (next < 0) return points.at(-1);
  return next > 0 && offset - points[next - 1][column] < points[next][column] - offset ? points[next - 1] : points[next];
}

function equivalentCaret(text, printed, offset, key) {
  if (text === printed) return offset;
  const rendered = caretBoundaries(printed);
  const source = caretBoundaries(text);
  if (rendered.at(-1)?.key !== key.length || source.at(-1)?.key !== key.length) return null;
  const at = nearestCaretBoundary(rendered, 'raw', offset).key;
  return nearestCaretBoundary(source, 'key', at).raw;
}

export function inlineTextCaret(text, printed, offset, locateLine) {
  const key = printedLineKey(printed);
  if (!key || !Number.isInteger(offset) || offset < 0 || offset > printed.length) return null;
  if (printedLineKey(text) === key) return equivalentCaret(text, printed, offset, key);
  const lines = text.split('\n');
  const matching = [];
  let start = 0;
  for (const [index, line] of lines.entries()) {
    if (printedLineKey(line) === key) matching.push({ index, start, line });
    start += line.length + 1;
  }
  const lineIndex = matching.length > 1 ? locateLine?.(lines) : matching[0]?.index;
  const place = matching.find(({ index }) => index === lineIndex);
  if (!place) return null;
  const at = equivalentCaret(place.line, printed, offset, key);
  return at === null ? null : place.start + at;
}

export function nearbySource(items, limit = 10) {
  return items.filter((point) => point.vertical <= 4 && point.horizontal <= 28 && point.score <= items[0].score + 20).slice(0, limit);
}

export function cellText(raw) {
  const stack = /^\\shortstack\[l\]\{(.*)\}$/.exec(raw);
  if (!stack) return decodedText(raw, encodedToken);
  const lines = stack[1].split(/\\\\/).map((line) => line ? decodedText(line, encodedToken) : '');
  return lines.includes(null) ? null : lines.join('\n');
}

const literalFlowKey = (value) => wordApostrophes(value).normalize('NFKC').replace(/\s+/gu, '');
const flowEscapes = new RegExp(encodedToken.source, 'y');
const visibleReferences = new Map([
  ['cite', /^\[(?:\?|\d+(?:[,;–-]\d+)*)\]/u], ['ref', /^\d+(?:\.\d+)*/u],
  ['pageref', /^\d+/u], ['eqref', /^\(\d+(?:\.\d+)*\)/u],
]);

const proseMarks = new Map([
  ['--', '–'], ['---', '—'], ['\x60\x60', '“'], ["''", '”'], ['~', ''], ['\\ ', ''],
  ['\\,', ''], ['\\;', ''], ['\\:', ''], ['\\!', ''], ['\\quad', ''], ['\\qquad', ''],
  ['\\LaTeX', /^(?:LaTeX|LATEX)/u], ['\\TeX', /^(?:TeX|TEX)/u], ['\\ldots', '...'], ['\\dots', '...'],
  ['\\textendash', '–'], ['\\textemdash', '—'], ['\\nobreakspace', ''],
]);

// Match the glyphs inside inline math, never a wildcard spanning unrelated prose.
// PDF fonts can put a bar before its base or encode a combining accent after it.
const mathGlyphs = new Map([
  ...mathCatalogue.filter(({ source }) => /^\\[A-Za-z]+$/u.test(source)).map(({ source, sample }) => [source.slice(1), sample]),
  ['leq', '≤'], ['geq', '≥'], ['neq', '≠'], ['sqrt', '√'], ['sum', '∑'], ['int', '∫'],
]);

function mathKey(source) {
  if (!source.trim() || source.length > 384 || /[$&%#]/u.test(source)) return null;
  let depth = 0;
  for (const ch of source) {
    if (ch === '{') depth++;
    if (ch === '}' && --depth < 0) return null;
  }
  if (depth) return null;
  const visible = source.replace(/\\([a-zA-Z]+|.)/gu, (token, name) => {
    if (/^(?:bar|overline|frac|dfrac|tfrac|mathrm|mathit|mathbf|text|left|right|[,;:! ])$/u.test(name)) return '';
    return mathGlyphs.get(name) ?? token;
  });
  return visible.includes('\\') ? null : literalFlowKey(visible.replace(/[{}_^]/gu, '')).replaceAll('−', '-');
}

function printedMath(text, start, math) {
  let key = '', end = start;
  while (end < text.length && key.length < math.length) {
    const ch = text[end++];
    if (!/[\u0304\u0305]/u.test(ch)) key += ch === '−' ? '-' : ch === '·' ? '⋅' : ch;
  }
  if (key !== math) return null;
  while (/[\u0304\u0305]/u.test(text[end])) end++;
  return text.slice(start, end);
}

function protectedProseParts(row, line, inheritedStyle) {
  if (!row.code.trim() || row.code.length > 12_000) return null;
  const parts = [];
  let from = 0;
  function addText(to) {
    const raw = row.code.slice(from, to), value = raw.trim();
    if (!value) return true;
    const text = plainText(value);
    if (text === null) return false;
    const start = row.start + from + raw.indexOf(value);
    parts.push({ key: literalFlowKey(text), literal: { line, from: start, to: start + value.length, text } });
    return true;
  }
  const tokens = /\\([a-zA-Z@]+|.)|\$|~|\{(?=\\)|---?|\x60\x60|''/gu;
  for (let token; (token = tokens.exec(row.code));) {
    if (parts.length >= 96) return null;
    const [raw, name] = token;
    flowEscapes.lastIndex = token.index;
    // Keep escaped user characters within the editable range.
    if (name && flowEscapes.exec(row.code)) { tokens.lastIndex = flowEscapes.lastIndex; continue; }
    if (!addText(token.index)) return null;
    if (raw === '{' || name === 'textbf' || name === 'textit') {
      // A previous PDF edit may have formatted only part of this sentence.
      // Reuse the same font parser as ordinary styling to keep it editable.
      const group = texGroup(row.code, name ? tokens.lastIndex : token.index);
      if (!group) return null;
      const runs = styleRuns(row.code.slice(token.index, group.to), row.start + token.index, inheritedStyle);
      if (!runs?.length || runs.length + parts.length > 96) return null;
      for (const { raw, from, style, inheritedStyle, groupFrom, groupTo } of runs) {
        const text = plainText(raw);
        if (!text) return null;
        parts.push({ key: literalFlowKey(text), literal: {
          line, raw, text, style, inheritedStyle, from: groupFrom ?? from, to: groupTo ?? from + raw.length,
        } });
      }
      tokens.lastIndex = group.to;
    } else if (raw === '$' || name === '(') {
      const close = raw === '$' ? '$' : '\\)';
      const end = row.code.indexOf(close, tokens.lastIndex);
      if (end < 0) return null;
      const math = mathKey(row.code.slice(tokens.lastIndex, end));
      if (!math) return null;
      parts.push({ math });
      tokens.lastIndex = end + close.length;
    } else if (proseMarks.has(raw)) {
      const key = proseMarks.get(raw);
      if (key) parts.push(key instanceof RegExp ? { pattern: key } : { key });
      if (name && row.code.startsWith('{}', tokens.lastIndex)) tokens.lastIndex += 2;
    } else {
      const pattern = visibleReferences.get(name);
      const wrapper = textWrappers.has(name);
      if (!pattern && !wrapper && !['label', 'footnote', 'thanks'].includes(name)) return null;
      const group = texGroup(row.code, tokens.lastIndex);
      if (!group) return null;
      if (wrapper) {
        const text = plainText(group.text);
        if (!text?.trim()) return null;
        parts.push({ key: literalFlowKey(text) });
      } else if (name === 'footnote' || name === 'thanks') {
        parts.push({ pattern: /^(?:\d+|[*†‡§¶∗])/u });
      } else {
        if (!/^[\p{L}\p{N}:._/-]+(?:\s*,\s*[\p{L}\p{N}:._/-]+)*$/u.test(group.text.trim())) return null;
        if (pattern) parts.push({ pattern });
      }
      tokens.lastIndex = group.to;
    }
    from = tokens.lastIndex;
  }
  return addText(row.code.length) && parts.length ? parts : null;
}

function printedProse(flow, visible) {
  if (!flow || flow.items.length > 18_000 || flow.items[flow.index] !== visible || !Number.isInteger(flow.offset) ||
      flow.offset < 0 || flow.offset > visible.length || splitsSurrogatePair(visible, flow.offset)) return null;
  const prefix = literalFlowKey(visible.slice(0, flow.offset));
  if (prefix + literalFlowKey(visible.slice(flow.offset)) !== literalFlowKey(visible)) return null;
  const keys = [], boundaries = new Set([0]);
  let start = 0, point;
  for (const [index, item] of flow.items.entries()) {
    if (index === flow.index) point = start + prefix.length;
    const key = literalFlowKey(item);
    start += key.length;
    if (start > 120_000) return null;
    keys.push(key);
    boundaries.add(start);
  }
  // A caret just after a separator belongs to the next word. Remember
  // that side before dropping PDF inter-item spacing from the proof.
  const right = flow.offset === 0 || /\s/u.test(visible[flow.offset - 1]);
  const left = flow.offset === visible.length || /\s/u.test(visible[flow.offset]);
  return { text: keys.join(''), boundaries, point, right, left };
}

// Only discard a discretionary hyphen between PDF items if the next
// source letter continues the same word. An authored hyphen matches first.
function matchProseWord(text, start, key, boundaries, point) {
  if (text.startsWith(key, start)) return { end: start + key.length, printOffset: point - start };
  if (text[start] !== key[0] || !text.slice(start, start + key.length).includes('-')) return null;
  let at = start, printOffset = point - start;
  for (let i = 0; i < key.length; ++i) {
    if (i && text[at] === '-' && key[i] !== '-' && boundaries.has(at + 1) &&
        /\p{L}/u.test(key[i - 1]) && /\p{L}/u.test(key[i])) {
      if (at < point) printOffset--;
      at++;
    }
    if (text[at++] !== key[i]) return null;
  }
  return { end: at, printOffset };
}

function printedProseLiteral(parts, { text, boundaries, point, right, left }) {
  let located, count = 0;
  for (const from of boundaries) {
    let at = from, target;
    for (const { key, literal, pattern, math } of parts) {
      if (key !== undefined) {
        const hit = matchProseWord(text, at, key, boundaries, point);
        if (!hit) { at = -1; break; }
        if (literal && (point > at || point === at && right) &&
            (point < hit.end || point === hit.end && left)) {
          target = { ...literal, printOffset: hit.printOffset };
        }
        at = hit.end;
      } else {
        const part = math ? printedMath(text, at, math) : pattern.exec(text.slice(at, at + 96))?.[0];
        if (!part) { at = -1; break; }
        at += part.length;
      }
    }
    if (at <= from || !boundaries.has(at)) continue;
    if (++count > 1) return null;
    located = target;
  }
  return located;
}

function proseCaret(text, offset, right) {
  let at = 0;
  for (const word of text.matchAll(/\S+/gu)) {
    const key = literalFlowKey(word[0]);
    if (offset < at + key.length || offset === at + key.length && (!right || word.index + word[0].length === text.length)) {
      const raw = equivalentCaret(word[0], key, offset - at, key);
      return raw === null ? null : word.index + raw;
    }
    at += key.length;
  }
  return null;
}

function completeVisualWord(source, target, printed, offset) {
  if (target.kind !== 'paragraph' || target.style !== defaultInlineStyle) return target;
  const row = sourceLines(source)[target.line - 1];
  if (target.from < row.start || target.to > row.start + row.code.length) return target;
  const [start, end] = [target.from - row.start, target.to - row.start];
  const before = /^\p{Script=Latin}/u.test(target.raw) && /[\p{Script=Latin}\p{M}]+$/u.exec(row.code.slice(0, start))?.[0] || '';
  const after = /\p{Script=Latin}\p{M}*$/u.test(target.raw) && /^[\p{Script=Latin}\p{M}]+/u.exec(row.code.slice(end))?.[0] || '';
  if (!before && !after) return target;
  const caret = inlineTextCaret(target.text, printed, offset);
  const raw = before + target.raw + after;
  return { ...target, from: target.from - before.length, to: target.to + after.length, raw, text: plainText(raw),
    caret: caret === null ? null : before.length + caret };
}

// A PDF text item can straddle multiple source lines. Verify the complete
// paragraph, but give the editor just one literal on its original source line.
// Submissions must not consume a newline, a comment, or any protected token.
function paragraphProofs(rows, line, range) {
  if (range) {
    const parts = protectedProseParts({ code: range.raw, start: range.from }, line, range.inheritedStyle);
    if (!parts) return [];
    return range.numbered ? [parts, [{ pattern: /^\d+(?:\.\d+)*\.?/u }, ...parts]] : [parts];
  }
  const center = protectedProseParts(rows[line - 1], line);
  if (!center) return [];
  const paragraph = [...center];
  let length = rows[line - 1].code.length;
  for (const step of [-1, 1]) {
    for (let i = line + step; Math.abs(i - line) <= 12; i += step) {
      const row = rows[i - 1];
      if (!row || (length += row.code.length) > 12_000) break;
      const parts = protectedProseParts(row, i);
      if (!parts || paragraph.length + parts.length > 128) break;
      if (step === -1) paragraph.unshift(...parts);
      else paragraph.push(...parts);
    }
  }
  return paragraph.length > center.length ? [paragraph, center] : [center];
}

export function visualTarget(files, candidates, visibleText, { printedFlow, offset } = {}) {
  const visible = printedLineKey(visibleText);
  if (!visible) return null;
  const matches = new Map();
  const wraps = new Map();
  const protectedRows = new Map();
  const parsed = new Map();
  for (const position of nearbySource(candidates)) {
    const source = files[position.path];
    if (typeof source !== 'string') continue;
    if (!parsed.has(position.path)) parsed.set(position.path, sourceLines(source));
    const rows = parsed.get(position.path);
    const line = mappedTextLine(rows, position.line);
    if (!line || !safeTextContext(rows, line)) continue;
    const ranges = visualRanges(source, line, rows);
    if (printedFlow && !ranges.some(({ kind }) => kind === 'cell')) {
      const headings = ranges.filter(({ kind }) => kind === 'heading');
      for (const range of headings.length ? headings : [null]) {
        const mapped = range?.line ?? line;
        protectedRows.set(position.path + ':' + mapped, { position, rows, line: mapped, range });
      }
    }
    for (const range of ranges) {
      const { raw, from: start, kind, headingType, inheritedStyle } = range;
      const value = raw.trim();
      const displayed = kind === 'cell' ? cellText(value) : plainText(value);
      if (!displayed) continue;
      const from = start + raw.indexOf(value);
      const target = { ...position, line: range.line ?? line, from, to: from + value.length, text: displayed, kind,
        ...(headingType && { headingType }), ...(inheritedStyle && { style: inheritedStyle, inheritedStyle, raw: value }) };
      const key = position.path + ':' + from;
      if (printedLineKey(displayed) === visible) matches.set(key, target);
      else if (range.numbered && visible.replace(sectionNumber, '') === printedLineKey(displayed)) {
        const title = visibleText.replace(sectionNumber, '');
        matches.set(key, { ...target, caret: inlineTextCaret(displayed, title, offset - (visibleText.length - title.length)) });
      }
      else if (displayed.includes('\n') && displayed.split('\n').some((part) => printedLineKey(part) === visible)) wraps.set(key, target);
    }
  }
  if (matches.size + wraps.size > 1) return null;
  const exact = matches.values().next().value ?? wraps.values().next().value;
  if (exact) {
    // Identical paragraphs are editable only when all nearby SyncTeX hits
    // identify the same source line, including hits beyond the search cap.
    if (exact.kind === 'paragraph') {
      const rows = parsed.get(exact.path);
      const row = rows[exact.line - 1];
      const value = row.code.trim();
      if (rows.some(other => other !== row && other.code.trim() === value) &&
          (!matches.size || nearbySource(candidates, candidates.length).some(point =>
            point.path !== exact.path || mappedTextLine(rows, point.line) !== exact.line))) return null;
    }
    return exact;
  }
  const plain = visualStyleTarget(files, candidates, candidates, visibleText, { renderedApostrophe: true });
  if (plain) return printedFlow ? completeVisualWord(files[plain.path], plain, visibleText, offset) : plain;
  const proof = protectedRows.size && printedProse(printedFlow(), visibleText);
  if (!proof) return null;
  let verified;
  for (const { position, rows, line, range } of protectedRows.values()) {
    for (const parts of paragraphProofs(rows, line, range)) {
      const found = printedProseLiteral(parts, proof);
      if (!found) continue;
      const { printOffset, ...target } = found;
      const source = files[position.path];
      const row = rows[target.line - 1];
      const context = sourceScope(literalSource(source), row.start);
      if (!context || context.braces || context.conditional || context.explicitGroups ||
          context.environments.some((name) => !textEnvironments.has(name) || /^(?:tabular|longtable|table)/u.test(name))) continue;
      if (verified && (verified.path !== position.path || verified.from !== target.from || verified.to !== target.to)) return null;
      const caret = proseCaret(target.text, printOffset, proof.right);
      if (caret === null) return null;
      verified = { ...position, kind: range?.kind ?? 'paragraph', caret,
        ...(range && { headingType: range.headingType, style: range.inheritedStyle, inheritedStyle: range.inheritedStyle,
          raw: source.slice(target.from, target.to) }), ...target };
    }
  }
  return verified ?? null;
}

const families = { serif: '\\rmfamily', sans: '\\sffamily', mono: '\\ttfamily' };
const weights = { bold: '\\bfseries', normal: '\\mdseries' };
const shapes = { italic: '\\itshape', upright: '\\upshape' };
export const defaultInlineStyle = { family: '', weight: '', shape: '', size: '' };

function preamblePackages(preamble) {
  return new Set([...preamble.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)]
    .flatMap((match) => match[1].split(',').map((part) => part.trim())));
}

export function pdfFontFamilies(text, source, files = {}) {
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return Object.keys(families);
  const preamble = literalSource(source).split(/\\begin\s*\{document\}/)[0];
  const definitions = [preamble];
  for (const name of preamblePackages(preamble)) {
    const style = files[name + '.sty'];
    if (typeof style === 'string') definitions.push(literalSource(style).split(/\\endinput\b/)[0]);
  }
  const cjkFonts = { serif: 'main', sans: 'sans', mono: 'mono' };
  return Object.keys(cjkFonts).filter((family) => {
    const command = new RegExp('\\\\setCJK' + cjkFonts[family] + 'font\\b');
    return definitions.some(code => command.test(code));
  });
}

const fontCommands = String.raw`\\(?:rmfamily|sffamily|ttfamily|bfseries|mdseries|itshape|upshape|fontsize\{[.\d]+pt\}\{[.\d]+pt\}\\selectfont)`;
const formattingGroup = new RegExp(String.raw`\{((?:` + fontCommands + String.raw`)+) ((?:` + encodedToken.source + String.raw`|[^\\{}$%^&#_~])*)\}`, 'g');
const literalTokens = new RegExp(printedToken.source + '|[\\s\\S]', 'gu');
const sectionNumber = /^\s*\d+(?:\.\d+)*\.?\s+/u;
const namedSize = /\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b/;
const titleFont = new RegExp('^(?:' + fontCommands + '|' + namedSize.source + ')(?![A-Za-z@])');

function fontPrefix(raw) {
  let text = raw.trimStart();
  while (true) {
    const declaration = titleFont.exec(text);
    if (!declaration) break;
    text = text.slice(declaration[0].length).trimStart();
  }
  return raw.slice(0, raw.length - text.length);
}

function scopedTitle(row) {
  // The starter document uses {\Huge\bfseries Title\par}. Keep the
  // paragraph ending inside its font group, even after a size change.
  const group = texGroup(row.code, 0);
  if (!group || !/^(?:\\\\)?$/.test(row.code.slice(group.to).trim())) return null;
  const prefix = fontPrefix(group.text);
  const text = group.text.slice(prefix.length);
  if (!prefix.trim() || (!namedSize.test(prefix) && !/\\par\s*$/.test(text))) return null;
  return { kind: 'heading', raw: text.replace(/\\par\s*$/, ''), from: row.start + group.start + prefix.length,
    inheritedStyle: currentStyle(prefix) };
}

export function literalTextRange(raw, expected, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start ||
      end > expected.length || plainText(raw) !== expected) return null;
  const offsets = new Map([[0, 0]]);
  let length = 0;
  for (const token of raw.matchAll(literalTokens)) {
    length += (decodeTokens.get(token[0]) ?? token[0]).length;
    offsets.set(length, token.index + token[0].length);
  }
  return offsets.has(start) && offsets.has(end) ? { from: offsets.get(start), to: offsets.get(end) } : null;
}

function visibleMap(raw) {
  if (!plainText(raw)) return null;
  let text = '';
  const positions = [];
  for (const token of raw.matchAll(literalTokens)) {
    const source = { start: token.index, end: token.index + token[0].length };
    const value = (decodeTokens.get(token[0]) ?? token[0]).normalize('NFKC');
    if (/^\s+$/u.test(value)) {
      if (!text || text.endsWith(' ')) continue;
      text += ' ';
      positions.push(source);
    } else {
      text += value;
      for (let i = 0; i < value.length; i++) positions.push(source);
    }
  }
  return { text, positions };
}

function currentStyle(commands) {
  const keyFor = (options) => Object.keys(options).find((key) => commands.includes(options[key])) || '';
  return { family: keyFor(families), weight: keyFor(weights), shape: keyFor(shapes),
    size: /\\fontsize\{([\d.]+)pt\}/.exec(commands)?.[1] ?? '' };
}

function selectionPattern(selected, renderedApostrophe) {
  // A hyphen drawn at a line break can be discretionary or present in the source.
  const parts = selected.split(/(?<=\p{L})-[^\S\n]*\n\s*(?=\p{L})/u);
  const escaped = parts.map((part) => {
    const literal = matchText(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Consider both source spellings in the same match so duplicate passages stay ambiguous.
    return renderedApostrophe ? literal.replace(/(?<=\p{L})’(?=\p{L})/gu, "['’]") : literal;
  });
  return escaped.join('(?:- ?)?');
}

const formattingStart = new RegExp('\\{((?:' + fontCommands + ')+) |\\\\(textbf|textit)\\{', 'g');

function styleRuns(raw, offset, inheritedStyle, depth = 0) {
  if (depth > 8) return null;
  const runs = [];
  let previous = 0;
  function literal(end) {
    const value = raw.slice(previous, end);
    if (value.trim() && !plainText(value)) return false;
    if (value.trim()) runs.push({ raw: value, from: offset + previous, style: inheritedStyle ?? defaultInlineStyle, inheritedStyle });
    return true;
  }
  // Only descend into formatting groups generated by inlineFormat. An
  // unrelated command still makes the entire region ineligible.
  for (const match of raw.matchAll(formattingStart)) {
    if (match.index < previous) continue;
    const start = match.index + match[0].length;
    const group = texGroup(raw, match[2] ? start - 1 : match.index);
    if (!group || !literal(match.index)) return null;
    const body = raw.slice(start, group.end);
    const style = currentStyle(match[1] ?? (match[2] === 'textbf' ? weights.bold : shapes.italic));
    if (inheritedStyle) {
      for (const key of Object.keys(style)) style[key] ||= inheritedStyle[key];
    }
    if (plainText(body)) {
      runs.push({ raw: body, from: offset + start, style, inheritedStyle, groupFrom: offset + match.index, groupTo: offset + group.to });
    } else {
      const children = styleRuns(body, offset + start, style, depth + 1);
      if (!children) return null;
      runs.push(...children);
    }
    previous = group.to;
  }
  return literal(raw.length) ? runs : null;
}

function styleMatches(raw, offset, pattern, inheritedStyle) {
  const runs = styleRuns(raw, offset, inheritedStyle);
  if (!runs) return [];
  return runs.flatMap((run) => {
    const grouped = run.groupFrom !== undefined;
    if (grouped && new RegExp('^(?:' + pattern + ')$', 'u').test(matchText(plainText(run.raw)))) {
      return [{ from: run.groupFrom, to: run.groupTo, raw: run.raw, style: run.style, inheritedStyle: run.inheritedStyle }];
    }
    const indexed = visibleMap(run.raw);
    if (!indexed) return [];
    const hits = [];
    for (const match of indexed.text.matchAll(new RegExp('(?=(' + pattern + '))', 'gu'))) {
      const at = match.index;
      const end = at + match[1].length - 1;
      const beginToken = indexed.positions[at], endToken = indexed.positions[end];
      if (indexed.positions[at - 1] === beginToken || indexed.positions[end + 1] === endToken) continue;
      hits.push({ from: run.from + beginToken.start, to: run.from + endToken.end,
        raw: run.raw.slice(beginToken.start, endToken.end), style: run.style, inheritedStyle: grouped ? run.style : run.inheritedStyle });
      if (hits.length > 1) break;
    }
    return hits;
  });
}

export function safeTextContext(rows, line) {
  const before = rows.slice(0, line - 1);
  let prefix = before.map(({ code }) => code).join('\n');
  if (hasLiteralMarkup(prefix)) {
    // A brace or a math shift printed as code must not disable the next
    // paragraph. Never offer a text edit inside the literal itself.
    let active = false;
    prefix = literalSource(before.map(({ raw, code }) => raw ?? code).join('\n'), undefined, {
      onFenceStart() { active = true; },
      onFenceEnd() { active = false; },
    });
    if (active) return false;
  }
  const env = [];
  let braces = 0;
  let display = false;
  for (const match of prefix.matchAll(/\\(begin|end)\s*\{([^{}]+)\}|\\([()[\]])|\\[^a-z]|\\[a-z]+|\$\$?|[{}]/gi)) {
    const [token, kind, name, math] = match;
    if (kind === 'begin') env.push(name);
    else if (kind === 'end' && env.at(-1) === name) env.pop();
    else if (math) display = math === '[' || math === '(';
    else if (token === '$' || token === '$$') display = !display;
    else if (token === '{') braces++;
    else if (token === '}') braces--;
  }
  return !display && !braces && env.every((name) => !/^(?:verbatim|lstlisting|minted|equation|align|gather|multline|math|displaymath|tikzpicture|cases)/i.test(name));
}

export function mappedTextLine(rows, line) {
  const row = rows[line - 1];
  if (!row) return 0;
  // TeX can attribute paragraph glyphs to the line that ends it.
  const boundary = /^\s*\\par\b/.test(row.code) ||
    /^\s*(?:\\(?:clearpage|cleardoublepage|newpage|end\s*\{[^{}]+\}|\[|begin\s*\{(?:equation|align|alignat|flalign|gather|multline|displaymath|eqnarray)\*?\}))?\s*$/.test(row.code);
  return line - Number(boundary);
}

export function visualStyleTarget(files, first, last, selected, { renderedApostrophe = false } = {}) {
  if (!selected.trim() || selected.length > 2500 || !first.length || !last.length) return null;
  const pattern = selectionPattern(selected, renderedApostrophe);
  const matches = new Map();
  const parsed = new Map();
  for (const start of nearbySource(first)) {
    const source = files[start.path];
    if (typeof source !== 'string') continue;
    if (!parsed.has(start.path)) parsed.set(start.path, sourceLines(source));
    const rows = parsed.get(start.path);
    const startLine = mappedTextLine(rows, start.line);
    if (!startLine || !safeTextContext(rows, startLine)) continue;
    for (const end of nearbySource(last)) {
      if (end.path !== start.path) continue;
      const endLine = mappedTextLine(rows, end.line);
      if (endLine < startLine || endLine > startLine + 12) continue;
      let ranges;
      if (endLine === startLine) ranges = visualRanges(source, startLine, rows);
      else {
        const lines = rows.slice(startLine - 1, endLine);
        if (lines.some(({ code, raw }) => code !== raw || !code.trim())) continue;
        ranges = [{ raw: lines.map(({ raw }) => raw).join('\n'), from: lines[0].start }];
      }
      for (const range of ranges) {
        if (range.raw.length > 12_000) continue;
        const prefix = range.numbered && sectionNumber.exec(selected)?.[0];
        const unnumbered = prefix && selected.slice(prefix.length);
        const match = unnumbered && printedLineKey(sourceTitle(range.raw)) === printedLineKey(unnumbered)
          ? selectionPattern(unnumbered, renderedApostrophe) : pattern;
        if (!match) continue;
        for (const found of styleMatches(range.raw, range.from, match, range.inheritedStyle)) {
          matches.set(start.path + ':' + found.from + ':' + found.to, { ...found, path: start.path, line: range.line ?? startLine,
            text: plainText(found.raw), kind: range.kind ?? 'paragraph', ...(range.headingType && { headingType: range.headingType }) });
          if (matches.size > 1) return null;
        }
      }
    }
  }
  return matches.values().next().value ?? null;
}

export function inlineFormat(raw, style) {
  const size = Number(style.size);
  if (style.size && (!Number.isFinite(size) || size < 6 || size > 48)) throw new Error('Enter a font size between 6 and 48 pt.');
  const sizeCommand = size ? '\\fontsize{' + size + 'pt}{' + +(size * 1.2).toFixed(2) + 'pt}\\selectfont' : '';
  const commands = [(families[style.family] || ''), (weights[style.weight] || ''), (shapes[style.shape] || ''), sizeCommand].join('');
  // A single style can use a standard LaTeX argument. Use textit for
  // explicit italic, since emph toggles back to upright in italic text.
  if (commands === weights.bold) return '\\textbf{' + raw + '}';
  if (commands === shapes.italic) return '\\textit{' + raw + '}';
  return commands ? '{' + commands + ' ' + raw + '}' : raw;
}

export function assetName(name, project, category) {
  const suffix = /\.[\w]{1,12}$/.exec(name)?.[0] || '';
  const stem = name.slice(0, name.length - suffix.length).normalize('NFKD')
    .replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 110) || 'asset';
  const safeName = stem + suffix;
  const root = project.main.slice(0, project.main.lastIndexOf('/') + 1);
  const exists = new Set(Object.keys(project.files).map((path) => path.toLowerCase()));
  const folder = category + '/';
  let relative = folder + safeName;
  for (let i = 2; exists.has((root + relative).toLowerCase()); ++i) relative = folder + stem + '-' + i + suffix;
  return { path: root + relative, relative };
}

function insertionPosition(source, location, main) {
  const { line, before } = location ?? {};
  const rows = sourceLines(source);
  const begin = rows.findIndex(({ code }) => /\\begin\s*\{document\}/.test(code));
  const end = rows.findIndex(({ code }) => /\\end\s*\{document\}/.test(code));
  if (main && (begin === -1 || end <= begin)) throw new Error('Put \\begin{document} and \\end{document} on separate lines before inserting.');
  if (line && line > begin + 1 && (end === -1 || line <= end) && line <= rows.length) {
    const row = rows[line - 1];
    const at = before ? row.start : row.start + row.raw.length - Number(row.raw.endsWith('\r'));
    const prefix = rows.slice(0, before ? line - 1 : line).map(item => item.code).join('\n');
    const open = [];
    for (const [, kind, name] of prefix.matchAll(/\\(begin|end)\s*\{([^{}]+)\}/g)) {
      if (kind === 'begin') open.push(name);
      else if (open.at(-1) === name) open.pop();
    }
    const content = row.code.replace(/^\s*\\(?:section|subsection|subsubsection)\*?\{[^{}]*}\s*$/, '');
    if (open.every((name) => name === 'document') && (before || !/[{}\\$&]/.test(content))) return at;
  }
  return end >= 0 ? rows[end].start : source.length;
}

// A block launched from the PDF must never silently fall back to the end
// of the document. Use the next line boundary even for a styled paragraph.
export function printedInsertionLocation(project, target) {
  if (target.kind !== 'paragraph') return null;
  const { path, to } = target;
  const source = project.files[path];
  const newline = /\r\n?|\n/gu;
  newline.lastIndex = to;
  const boundary = newline.test(source) ? newline.lastIndex : source.length;
  const location = { path, line: target.line + source.slice(target.from, to).split(/\r\n?|\n/u).length, before: true };
  try {
    return insertionPosition(source, location, path === project.main) === boundary ? location : null;
  } catch {
    return null;
  }
}

export function assetInsertion(project, location, snippet, neededPackage) {
  const entry = location?.path;
  const path = entry && typeof project.files[entry] === 'string' && /\.tex$/i.test(entry) ? entry : project.main;
  const source = project.files[path];
  const main = project.files[project.main];
  if (typeof main !== 'string' || typeof source !== 'string') throw new Error('Choose a main .tex document before inserting.');
  const at = insertionPosition(source, location, path === project.main);
  return assetInsertionAt(project, path, at, snippet, neededPackage);
}

export function assetInsertionAt(project, path, at, snippet, neededPackage) {
  const source = project.files[path];
  if (typeof source !== 'string' || !Number.isInteger(at) || at < 0 || at > source.length)
    throw new Error('The source insertion position is no longer available.');
  // An LF immediately after a lone CR would collapse two physical breaks into one.
  const gap = source[at - 1] === '\r' ? '\r\r' : '\n\n';
  const changes = { [path]: [{ from: at, to: at, insert: gap + snippet.trim() + gap }] };
  const line = sourcePoint(source, at).line + 2;
  return withPreamblePackages(project, { path, line, changes }, neededPackage);
}

export function preamblePackagePatch(project, neededPackage, { afterPackages = false, verifiedMissing = false, configuration = '' } = {}) {
  if (!neededPackage) return null;
  const main = project.files[project.main];
  const code = literalSource(main);
  let classEnd;
  let preambleEnd;
  for (const command of sourceCommands(code)) {
    if (command.name === 'documentclass' && classEnd === undefined && atDocumentLevel(code, command.from)) {
      const options = texGroup(code, command.to, '[', ']');
      classEnd = texGroup(code, options?.to ?? command.to)?.to;
    }
    if (command.name === 'begin' && texGroup(code, command.to)?.text === 'document' && atDocumentLevel(code, command.from)) {
      preambleEnd = command.from;
      break;
    }
  }
  const preamble = code.slice(0, preambleEnd);
  const loaded = preamblePackages(preamble);
  const missing = neededPackage.split(',').filter((name) => verifiedMissing || !loaded.has(name));
  if (!missing.length && !configuration) return null;
  if (classEnd === undefined) throw new Error('Add a document class before inserting the required package.');
  const rowBreak = main.indexOf('\n', classEnd);
  const rowEnd = rowBreak === -1 ? main.length : rowBreak;
  const splitLine = Boolean(code.slice(classEnd, rowEnd).trim());
  let begin = splitLine ? classEnd : rowEnd;
  let insert = '\n\\usepackage{' + missing.join(',') + '}' + (splitLine ? '\n' : '');
  if (afterPackages) {
    if (preambleEnd === undefined) throw new Error('Add a document body before inserting the required package.');
    const lineStart = main.lastIndexOf('\n', preambleEnd - 1) + 1;
    const sharesLine = Boolean(code.slice(lineStart, preambleEnd).trim());
    begin = sharesLine ? preambleEnd : lineStart;
    const nextBreak = main.indexOf('\n', preambleEnd);
    const openingLineEnd = nextBreak === -1 ? lineStart - 1 : nextBreak;
    const newline = main[openingLineEnd - 1] === '\r' ? '\r\n' : '\n';
    insert = (sharesLine ? newline : '') + (missing.length ? '\\usepackage{' + missing.join(',') + '}' + newline : '') +
      configuration.replaceAll('\n', newline);
  }
  return { patch: { from: begin, to: begin, insert }, packages: missing };
}

export function withPreamblePackages(project, plan, neededPackage, options) {
  const planned = preamblePackagePatch(project, neededPackage, options);
  if (!planned) return plan;
  const { patch } = planned;
  const before = plan.path === project.main && patch.from <= plan.changes[plan.path][0].from;
  const changes = { ...plan.changes, [project.main]: [...(plan.changes[project.main] || []), patch] };
  return { ...plan, changes, line: plan.line + (before ? patch.insert.split('\n').length - 1 : 0) };
}

export function figureCaptionSource(value, mode = 'text') {
  if (mode === 'text') return texEscape(value);
  if (mode !== 'latex') throw new Error('Choose plain text or LaTeX for the figure caption.');
  const source = String(value).trim().replace(/\r?\n/g, ' ');
  let braces = 0;
  for (const token of source.matchAll(/\\.|[{}%]/g)) {
    if (token[0] === '%') throw new Error('Escape percent signs as \\% in a LaTeX caption.');
    if (token[0] === '{') braces++;
    if (token[0] === '}' && --braces < 0) throw new Error('Balance braces in the LaTeX caption before applying.');
  }
  if (braces) throw new Error('Balance braces in the LaTeX caption before applying.');
  return source;
}

export const latexCaptionMarker = '  % FellowEra LaTeX caption';

export function figureSource(relative, caption, label, width, { captionMode = 'text', fitPage = false } = {}) {
  const content = caption ? figureCaptionSource(caption, captionMode) : '';
  return ['\\begin{figure}[htbp]', '  \\centering',
    '  \\includegraphics[width=' + width + '\\linewidth' + (fitPage ? ',height=0.75\\textheight,keepaspectratio' : '') + ']{' + relative + '}',
    content && captionMode === 'latex' ? latexCaptionMarker : '',
    content ? '  \\caption{' + content + '}' : '',
    label ? '  \\label{' + label + '}' : '', '\\end{figure}'].filter(Boolean).join('\n');
}

export function tableColumns(columns, fit, grid, alignment, proportions) {
  const equal = grid ? '(\\linewidth-\\arrayrulewidth)/' + columns + '-\\arrayrulewidth' : '\\linewidth/' + columns;
  const formats = Array.from({ length: columns }, (_, index) => {
    const direction = alignment?.[index] ?? 'l';
    if (!fit) return direction;
    const share = proportions?.[index]?.toFixed(3);
    const unit = share ? share + '\\linewidth' + (grid ? '-' + share + '\\arrayrulewidth-\\arrayrulewidth' : '') : equal;
    const column = 'p{\\dimexpr' + unit + '-2\\tabcolsep\\relax}';
    if (direction === 'l') return column;
    return '>{\\' + (direction === 'c' ? 'centering' : 'raggedleft') + '\\arraybackslash}' + column;
  });
  return grid ? '|' + formats.join('|') + '|' : formats.join('');
}

function tableCells(row, fit) {
  const kind = fit ? 'paragraph' : 'cell';
  return row.map((text) => literalReplacement({ kind, tableCell: true }, text));
}

export function preparedTableRow(cells) {
  // A leading bracket after a row break is otherwise parsed as row spacing.
  return '  ' + (/^\s*\[/.test(cells[0]) ? '{}' : '') + cells.join(' & ') + ' \\\\';
}

export function tableRowSource(row, fit) {
  return preparedTableRow(tableCells(row, fit));
}

export function tableRules(grid, booktabs) {
  return booktabs && !grid ? { top: '  \\toprule', middle: '  \\midrule', bottom: '  \\bottomrule' }
    : { top: '  \\hline', middle: '  \\hline', bottom: '  \\hline' };
}

export function tabularLines(rows, columns, header, grid = false, booktabs = false) {
  const { top, middle, bottom } = tableRules(grid, booktabs);
  const headerEnd = Number(header) - 1;
  const body = rows.flatMap((row, index) => [
    preparedTableRow(row),
    ...(index < rows.length - 1 && (grid || index === headerEnd) ? [middle] : []),
  ]);
  return ['  \\begin{tabular}{' + columns + '}', top, ...body, bottom, '  \\end{tabular}'];
}

export function tableSource(rows, caption, label, header, fit = false, grid = false, sourceNote = '', booktabs = false) {
  return ['\\begin{table}[htbp]', '  \\centering',
    caption ? '  \\caption{' + texEscape(caption) + '}' : '',
    label ? '  \\label{' + label + '}' : '',
    sourceNote && '  ' + sourceNote,
    ...tabularLines(rows.map((row) => tableCells(row, fit)), tableColumns(rows[0].length, fit, grid), header, grid, booktabs),
    '\\end{table}'].filter(Boolean).join('\n');
}

export function sameGeneratedText(canonical, saved) {
  return canonical === saved || canonical.replace(/\\text(?:bar|less|greater)\{\}/g, (command) => decodeTokens.get(command)) === saved;
}

export function generatedTable(files, { path, line }) {
  const source = files[path];
  if (typeof source !== 'string') return null;
  const rows = sourceLines(source);
  const first = rows.slice(0, line).findLastIndex(({ raw }) => raw === '\\begin{table}[htbp]');
  if (first < 0) return null;
  const last = rows.findIndex(({ raw }, index) => index > first && raw === '\\end{table}');
  if (last < line - 1) return null;
  const table = rows.slice(first, last + 1);
  const begin = table.findIndex(({ raw }) => /^  \\begin\{tabular\}\{.+\}$/.test(raw));
  const end = table.findIndex(({ raw }) => raw === '  \\end{tabular}');
  if (begin < 2 || end <= begin + 2) return null;
  const format = /^  \\begin\{tabular\}\{(.+)\}$/.exec(table[begin].raw)[1];
  const border = format.startsWith('|');
  const fit = /^(\|)?p\{/.test(format);
  const body = table.slice(begin + 1, end);
  const data = body.filter(({ raw }) => / \\\\$/.test(raw))
    .map((row) => cellRanges(row).map(({ raw }) => raw.trim() ? cellText(raw.trim()) : ''));
  if (!data.length || data.length > tableRowLimit || !data[0].length || data[0].length > tableColumnLimit ||
    data.some((row) => row.length !== data[0].length || row.some((cell) => cell === null))) return null;
  const captionLine = table.slice(2, begin).find(({ raw }) => raw.startsWith('  \\caption{'));
  const caption = captionLine ? plainText(captionLine.raw.slice(11, -1)) : '';
  const labelLine = table.slice(2, begin).find(({ raw }) => raw.startsWith('  \\label{'));
  const label = labelLine ? labelLine.raw.slice(9, -1) : '';
  const booktabs = !border && body[0]?.raw === '  \\toprule';
  const header = data.length > 1 && body[2]?.raw === tableRules(border, booktabs).middle;
  const from = rows[first].start;
  const to = rows[last].start + rows[last].raw.length;
  // The generated form can be rebuilt without discarding a hand-written command or custom layout.
  if (caption === null || label && !/^[\w:.-]+$/.test(label) ||
    !sameGeneratedText(tableSource(data, caption, label, header, fit, border, '', booktabs), source.slice(from, to))) return null;
  return { path, line: first + 1, last: last + 1, from, to, rows: data, caption, label, header, fit, border,
    ...(booktabs && { booktabs }) };
}

export function renderedStructureAt(files, candidates, read) {
  const nearby = candidates.filter(({ vertical, horizontal, left, right }) =>
    vertical <= 2.5 && horizontal <= 1.5 && right - left >= 8).slice(0, 8);
  if (!nearby.length) return null;
  const first = read(files, nearby[0]);
  if (!first) return null;
  for (const candidate of nearby.slice(1)) {
    if (candidate.path === first.path && candidate.line >= first.line && candidate.line <= first.last) continue;
    const other = read(files, candidate);
    if (other) return null;
  }
  return first;
}

export function generatedTableAt(files, candidates) {
  return renderedStructureAt(files, candidates, generatedTable);
}

export function referenceDefinitions(files, { positions = false } = {}) {
  const output = [];
  for (const [path, data] of Object.entries(files)) {
    if (typeof data !== 'string') continue;
    const kind = /\.bib$/i.test(path) ? 'cite' : 'ref';
    const rows = sourceLines(data);
    if (kind === 'cite') {
      let line = 1;
      for (const { key, from, to } of bibliographyKeys(data)) {
        while (line < rows.length && rows[line].start <= from) line++;
        output.push({ kind, name: key, path, line, ...(positions ? { from, to } : {}) });
      }
      continue;
    }
    const code = literalSource(data);
    let index = 0;
    for (const command of sourceCommands(code)) {
      if (command.name !== 'label') continue;
      const argument = texGroup(code, command.to);
      if (!argument || !/^[^{}\\\s]+$/.test(argument.text)) continue;
      while (rows[index + 1]?.start <= command.from) index++;
      output.push({ kind, name: argument.text, path, line: index + 1, ...(positions ? { from: command.from, to: argument.to } : {}) });
    }
  }
  return output;
}

export function findReferences(files) {
  const used = new Set();
  return referenceDefinitions(files).filter(({ kind, name }) => {
    const key = kind + ':' + name;
    if (used.has(key)) return false;
    used.add(key);
    return true;
  });
}

function headingArgument(code, command) {
  const starred = code[command.to] === '*';
  const at = command.to + Number(starred);
  const shortTitle = texGroup(code, at, '[', ']');
  return { starred, group: texGroup(code, shortTitle?.to ?? at) };
}

export const sectionLevels = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

export function* headingSpans(source, code = literalSource(source)) {
  let line = 1;
  let lineStart = 0;
  let newline = code.indexOf('\n');
  let skip = 0;
  for (const command of sourceCommands(code)) {
    if (command.from < skip) continue;
    const declaration = texDeclaration(code, command);
    if (declaration) {
      skip = declaration.to;
      continue;
    }
    if (!sectionLevels.includes(command.name)) continue;
    const { starred, group } = headingArgument(code, command);
    if (!group) continue;
    skip = group.to;
    while (newline !== -1 && newline < command.from) {
      line++;
      lineStart = newline + 1;
      newline = code.indexOf('\n', lineStart);
    }
    yield { line, column: command.from - lineStart + 1, type: command.name, title: sourceTitle(group.text), starred,
      from: command.from, to: group.to, titleFrom: group.start, titleTo: group.end };
  }
}

export function outline(source, { positions = false } = {}) {
  return [...headingSpans(source)]
    .filter(({ type }) => /^(?:chapter|section|subsection|subsubsection)$/.test(type))
    .map(({ line, column, type, title }) => ({ line, type, title, ...(positions && { column }) }));
}

export function sourceTitle(source, depth = 0) {
  let text = source;
  for (let pass = 0; pass < 8; pass++) {
    const plain = text.replace(formattingGroup, (_, commands, value) => value);
    if (plain === text) break;
    text = plain;
  }
  if (depth < 8) {
    const changes = [];
    let skip = 0;
    for (const command of sourceCommands(text)) {
      if (command.from < skip || !/^(?:textbf|textit|textsl|textsc|textnormal|textrm|textsf|texttt|emph|underline|mbox)$/.test(command.name)) continue;
      const group = texGroup(text, command.to);
      if (group) { changes.push({ from: command.from, to: group.to, text: sourceTitle(group.text, depth + 1) }); skip = group.to; }
    }
    for (const change of changes.reverse()) text = text.slice(0, change.from) + change.text + text.slice(change.to);
  }
  return plainText(text) ?? text;
}
