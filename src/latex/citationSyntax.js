import { sourceCommands, texGroup } from './authoring.js';

const names = new Set([
  'cite', 'citep', 'citet', 'citealp', 'citealt', 'citenum', 'citeauthor', 'citeyear', 'citeyearpar', 'citetalias', 'citepalias',
  'autocite', 'parencite', 'textcite', 'footcite', 'footcitetext', 'smartcite', 'supercite', 'fullcite', 'footfullcite',
  'citeurl', 'citetitle', 'citedate', 'nocite',
]);
export const citationCommand = (name) => names.has(name.toLowerCase());
export const validReferenceKey = (value) => typeof value === 'string' && /^[\p{L}\p{N}:._+/!@-]+$/u.test(value);

export const citationLookback = 4096;
const citationStart = new RegExp(String.raw`\\(?:${[...names].join('|')})(?![a-zA-Z@])`, 'i');

export const hasCitationPrefix = (source) => citationStart.test(source);

function skipSpace(source, offset) {
  while (offset < source.length && /\s/.test(source[offset])) offset++;
  return offset;
}

function keyArgumentStart(code, command, caret) {
  let start = skipSpace(code, command.to);
  if (code[start] === '*') start = skipSpace(code, start + 1);
  for (let count = 0; count < 2 && code[start] === '['; count++) {
    const note = texGroup(code, start, '[', ']');
    if (!note || (caret !== undefined && caret < note.to)) return null;
    start = skipSpace(code, note.to);
  }
  return start;
}

// A key may only exist after TeX expands a macro or substitutes a parameter.
// Treat such keys as unknown during cleanup, even in later multicite arguments.
export function hasComputedCitations(code) {
  for (const command of sourceCommands(code)) {
    const plural = /s$/iu.test(command.name) && citationCommand(command.name.slice(0, -1));
    if (!plural && !citationCommand(command.name)) continue;
    let start = keyArgumentStart(code, command);
    for (;;) {
      if (start === null || code[start] === '\\' || code[start] === '#' || (plural && code[start] === '(')) return true;
      if (code[start] !== '{') break;
      const keys = texGroup(code, start);
      if (!keys || /[\\#]/u.test(keys.text)) return true;
      if (!plural) break;
      start = skipSpace(code, keys.to);
      if (code[start] !== '[' && code[start] !== '{') break;
      start = keyArgumentStart(code, { to: start });
    }
  }
  return false;
}

function keyArgument(code, command, caret) {
  let start = keyArgumentStart(code, command, caret);
  if (start === null || code[start] !== '{' || (caret !== undefined && caret <= start)) return null;
  start++;

  const limit = caret === undefined ? code.length : Math.min(code.length, caret + citationLookback);
  const boundary = /[{}\\]/.exec(code.slice(start, limit));
  if (boundary?.[0] === '}') return { start, end: start + boundary.index, closed: true };
  if (caret === undefined || (boundary && start + boundary.index < caret)) return null;
  const lineEnd = code.indexOf('\n', caret);
  if (code.slice(caret, lineEnd < 0 ? code.length : lineEnd).trim()) return null;
  return { start, end: caret, closed: false };
}

function* keySlots(code, { start, end }) {
  let offset = start;
  for (const text of code.slice(start, end).split(',')) {
    const key = text.trim();
    const from = offset + (key ? text.indexOf(key) : 0);
    yield { key, from, to: from + key.length, left: offset, right: offset + text.length };
    offset += text.length + 1;
  }
}

export function literalCitation(code, command) {
  const argument = keyArgument(code, command);
  if (!argument) return null;
  const inclusion = command.name.toLowerCase() === 'nocite';
  const keys = [...keySlots(code, argument)].filter(({ key }) => validReferenceKey(key) || (inclusion && key === '*'));
  return { from: command.from, to: argument.end + 1, keys, inclusion };
}

export function citationSlot(source, code, position, masks = []) {
  if (masks.some(([from, to]) => from <= position && position < to)) return null;
  const start = Math.max(0, position - citationLookback);
  let scanFrom = start;
  while (scanFrom && code[scanFrom - 1] === '\\') scanFrom--;
  const commands = [...sourceCommands(code.slice(scanFrom, position))];
  for (const command of commands.reverse()) {
    if (!citationCommand(command.name)) continue;
    command.from += scanFrom;
    command.to += scanFrom;
    if (command.from < start) break;
    const argument = keyArgument(code, command, position);
    if (!argument || position > argument.end) continue;
    const slots = [...keySlots(code, argument)];
    const active = slots.find(({ left, right }) => left <= position && position <= right);
    if (!active) continue;
    const from = active.key ? active.from : position;
    const keyEnd = active.key ? active.to : position;
    if (position < from || source.slice(from, keyEnd) !== code.slice(from, keyEnd) || /[\n\[\]#%$&^~]/.test(active.key)) return null;
    // BibLaTeX keeps whitespace after the key. Remove horizontal padding and
    // suppress an end-of-line space without losing the author's line break.
    const tail = source.slice(keyEnd, active.right);
    const padding = /^[ \t\r]*/.exec(tail)[0].length;
    const remainder = tail.slice(padding);
    if (!/^(?:(?:%[^\n]*)?\n[ \t\r]*)*$/.test(remainder) || /\n[ \t\r]*\n/.test(remainder)) return null;
    return { from, to: keyEnd + padding, commandFrom: command.from, closed: argument.closed,
      join: remainder.startsWith('\n') ? '%' : '', query: code.slice(from, position).trim(),
      siblings: slots.filter((slot) => slot !== active).map(({ key }) => key).filter(validReferenceKey),
      signature: source.slice(command.from, argument.end + Number(argument.closed)) };
  }
  return null;
}
