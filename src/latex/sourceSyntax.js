export const texTextEscapes = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '#': '\\#', '$': '\\$', '%': '\\%', '&': '\\&', '_': '\\_',
  '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '|': '\\textbar{}', '<': '\\textless{}', '>': '\\textgreater{}',
};
const escapePattern = /[\\{}#$%&_~^|<>]/g;
export const escapeText = (text) => text.replace(escapePattern, (character) => texTextEscapes[character]);
export const texEscape = (text) => escapeText(String(text).replace(/\s+/g, ' ').trim());

export function sourceLineRange(source, from, to) {
  const lineBreak = /\r\n?|\n/gu;
  let fromLine = 1;
  let toLine = 1;
  while (lineBreak.test(source) && lineBreak.lastIndex < to) {
    toLine++;
    if (lineBreak.lastIndex <= from) fromLine++;
  }
  return { fromLine, toLine };
}

export function sourceSpanForLines(source, fromLine, toLine) {
  if (typeof source !== 'string' || !Number.isSafeInteger(fromLine) || !Number.isSafeInteger(toLine) ||
      fromLine < 1 || toLine < fromLine) return null;
  const lineBreak = /\r\n?|\n/gu;
  let lineStart = 0;
  let from;
  for (let line = 1; line <= toLine; line++) {
    const next = lineBreak.exec(source);
    if (line === fromLine) from = lineStart;
    if (line === toLine) {
      const to = next?.index ?? source.length;
      return { from, to, endColumn: to - lineStart + 1 };
    }
    if (!next) return null;
    lineStart = lineBreak.lastIndex;
  }
  return null;
}

export function splitsSurrogatePair(source, offset) {
  const before = source.charCodeAt(offset - 1);
  const after = source.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

export function stripComment(line) {
  let escaped = false;
  for (let i = 0; i < line.length; ++i) {
    if (line[i] === '%' && !escaped) return line.slice(0, i);
    escaped = line[i] === '\\' && !escaped;
  }
  return line;
}

export function sourceLines(source) {
  let start = 0;
  // Keep the CR of a CRLF pair in raw so joining masked rows with LF
  // preserves every source offset. A lone CR ends a comment on its own.
  return source.split(/\n|\r(?!\n)/u).map((raw) => {
    const row = { raw, code: stripComment(raw), start };
    start += raw.length + 1;
    return row;
  });
}

export const isLiteralEnvironment = name =>
  /^(?:verbatim\*?|(?:[BL]?Verbatim|SaveVerbatim|VerbatimOut)\*?|lstlisting|minted|comment)$/u.test(name);
export const isInlineVerb = name => name === 'verb' || name === 'Verb' || name === 'SaveVerb';
const inlineMarker = /\\(?:[vV]erb|SaveVerb)(?![A-Za-z@])/u;

function* literalFences(source) {
  for (const match of source.matchAll(/\\(begin|end)\s*\{([a-zA-Z*]+)\}/gu)) {
    if (isLiteralEnvironment(match[2])) yield match;
  }
}

export function hasLiteralMarkup(source) {
  return inlineMarker.test(source) || !literalFences(source).next().done;
}

function horizontalSkip(source, at) {
  while (source[at] === ' ' || source[at] === '\t') at++;
  return at;
}

// fancyvrb takes an optional star and options, then a storage name for
// SaveVerb. A broken inline example must never mask the following line.
export function inlineVerb(source, from, name) {
  let at = horizontalSkip(source, from);
  if (source[at] === '*') at = horizontalSkip(source, at + 1);
  function incomplete() {
    while (at < source.length && source[at] !== '\r' && source[at] !== '\n') at++;
    return { to: at, closed: false };
  }
  if (name !== 'verb' && source[at] === '[') {
    const options = texGroup(source, at, '[', ']', true);
    if (!options) return incomplete();
    at = horizontalSkip(source, options.to);
  }
  if (name === 'SaveVerb') {
    const key = source[at] === '{' && texGroup(source, at, '{', '}', true);
    if (!key) return incomplete();
    at = horizontalSkip(source, key.to);
  }
  if (at >= source.length || source[at] === '\r' || source[at] === '\n') return incomplete();
  const delimiter = String.fromCodePoint(source.codePointAt(at));
  at += delimiter.length;
  while (at < source.length && source[at] !== '\r' && source[at] !== '\n') {
    if (source.startsWith(delimiter, at)) return { to: at + delimiter.length, closed: true };
    at++;
  }
  return { to: at, closed: false };
}

function maskVerb(row, start, onMask) {
  if (!inlineMarker.test(row)) return row;
  const pieces = [];
  let end = 0;
  for (const { name, from, to } of sourceCommands(row)) {
    if (from < end || !isInlineVerb(name)) continue;
    const verb = inlineVerb(row, to, name);
    pieces.push(row.slice(end, from));
    end = verb.closed ? verb.to : row.length;
    pieces.push(' '.repeat(end - from));
    onMask?.(start + from, start + end + Number(!verb.closed));
  }
  return pieces.length ? pieces.join('') + row.slice(end) : row;
}

// TeX still executes commands before a literal environment opens on the same line.
export function literalSource(source, onMask, { keepFencePrefix = true, onFenceStart, onFenceEnd } = {}) {
  const rows = sourceLines(source);
  const code = rows.map(({ raw, start }) => {
    const row = stripComment(maskVerb(raw, start, onMask));
    if (row.length < raw.length) onMask?.(start + row.length, start + raw.length + 1);
    return row.padEnd(raw.length);
  }).join('\n');
  let active;
  return rows.map(({ start, raw }) => {
    const row = code.slice(start, start + raw.length);
    const previous = active;
    let fences = [...literalFences(row)];
    if (fences.length) {
      const commands = new Set(Array.from(sourceCommands(row), ({ from }) => from));
      fences = fences.filter(({ index }) => commands.has(index));
    }
    for (const fence of fences) {
      const [, command, name] = fence;
      if (command === 'begin' && !active) {
        active = name;
        onFenceStart?.(name, start + fence.index, start + fence.index + fence[0].length);
      }
      if (command === 'end' && active === name) {
        active = null;
        onFenceEnd?.(name, start + fence.index, start + fence.index + fence[0].length);
      }
    }
    if (!previous && !fences.length) return row;
    const prefix = keepFencePrefix && !previous ? fences.find(([, command]) => command === 'begin')?.index ?? 0 : 0;
    onMask?.(start + prefix, start + raw.length + 1);
    return row.slice(0, prefix) + ' '.repeat(raw.length - prefix);
  }).join('\n');
}

export function* sourceCommands(source) {
  // A backslash followed by a backslash is already one complete token.
  // Rescanning the run behind every pair made long literal examples quadratic.
  for (const match of source.matchAll(/\\([a-zA-Z@]+|[^\n])/g)) {
    yield { name: match[1], from: match.index, to: match.index + match[0].length };
  }
}

export const texBranches = ['if', 'ifcat', 'ifnum', 'ifdim', 'ifodd', 'ifvmode', 'ifhmode', 'ifmmode', 'ifinner', 'ifvoid', 'ifhbox',
  'ifvbox', 'ifx', 'ifeof', 'iftrue', 'iffalse', 'ifcase', 'ifdefined', 'ifcsname', 'iffontchar', 'ifpdf', 'ifxetex', 'ifluatex',
  'ifPDFTeX', 'ifXeTeX', 'ifLuaTeX'];

export function* topLevelCommands(code, knownBranches = new Set(texBranches), onConditionalSelection) {
  let depth = 0, groups = 0, branches = 0, cursor = 0, skipToken = -1;
  for (const command of sourceCommands(code)) {
    const { name, from, to } = command;
    for (; cursor < from; cursor++) {
      if (code[cursor] === '{') depth++;
      if (code[cursor] === '}') depth = Math.max(0, depth - 1);
    }
    cursor = to;
    if (depth || from === skipToken) continue;
    if (name === 'newif') {
      const target = /^(\s*)\\(if[A-Za-z@]+)/u.exec(code.slice(to, to + 256));
      if (target) { knownBranches.add(target[2]); skipToken = to + target[1].length; }
    } else if (knownBranches.has(name)) branches++;
    else if (name === 'fi') branches = Math.max(0, branches - 1);
    else if (branches > 0) {
      if (name === 'input' || name === 'includeonly') onConditionalSelection?.();
      continue;
    }
    else if (name === 'begingroup') groups++;
    else if (name === 'endgroup') groups = Math.max(0, groups - 1);
    else if (!groups) yield command;
  }
}

export function texGroup(source, offset, opening = '{', closing = '}', singleLine = false) {
  while (/\s/.test(source[offset] || '') && offset < source.length) offset++;
  if (source[offset] !== opening) return null;
  let depth = 1, braces = 0, escaped = false;
  for (let i = offset + 1; i < source.length; i++) {
    const character = source[i];
    if (singleLine && (character === '\r' || character === '\n')) return null;
    if (!escaped) {
      if (opening !== '{' && character === '{') braces++;
      if (opening !== '{' && character === '}') braces--;
      if (!braces && character === opening) depth++;
      if (!braces && character === closing && --depth === 0) return { from: offset, start: offset + 1, end: i, to: i + 1, text: source.slice(offset + 1, i) };
    }
    escaped = character === '\\' && !escaped;
  }
  return null;
}
