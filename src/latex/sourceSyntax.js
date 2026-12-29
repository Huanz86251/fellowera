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

function maskVerb(row, start, onMask) {
  if (!row.includes('\\verb')) return row;
  const pieces = [];
  let end = 0;
  for (const { name, from, to } of sourceCommands(row)) {
    if (name !== 'verb' || from < end) continue;
    let delimiterAt = to + Number(row[to] === '*');
    while (/[ \t]/.test(row[delimiterAt] || '')) delimiterAt++;
    const delimiter = delimiterAt < row.length ? String.fromCodePoint(row.codePointAt(delimiterAt)) : '';
    const closing = delimiter ? row.indexOf(delimiter, delimiterAt + delimiter.length) : -1;
    pieces.push(row.slice(end, from));
    end = closing < 0 ? row.length : closing + delimiter.length;
    pieces.push(' '.repeat(end - from));
    onMask?.(start + from, start + end + Number(closing < 0));
  }
  return pieces.length ? pieces.join('') + row.slice(end) : row;
}

export function literalSource(source, onMask, { keepFencePrefix = false, onFenceStart, onFenceEnd } = {}) {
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
    let fences = [...row.matchAll(/\\(begin|end)\s*\{(verbatim\*?|lstlisting|minted|comment)\}/g)];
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
  for (const match of source.matchAll(/\\([a-zA-Z@]+|[^\n])/g)) {
    let before = match.index;
    while (before > 0 && source[before - 1] === '\\') before--;
    if ((match.index - before) % 2) continue;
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

export function texGroup(source, offset, opening = '{', closing = '}') {
  while (/\s/.test(source[offset] || '') && offset < source.length) offset++;
  if (source[offset] !== opening) return null;
  let depth = 1, braces = 0, escaped = false;
  for (let i = offset + 1; i < source.length; i++) {
    const character = source[i];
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
