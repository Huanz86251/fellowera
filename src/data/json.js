import { compareLosslessNumber, isLosslessNumber, stringify } from 'lossless-json';
import { parseWithDuplicates } from './lossless-parser.js';
import { StructuredIssue } from './diagnostics.js';
import { previewPrefix } from '../shared/text-segments.js';

export { previewPrefix };

export const limits = Object.freeze({
  jsonBytes: 48 * 1024 * 1024,
  jsonDepth: 1024,
  arrayItemSourceBytes: 16 * 1024 * 1024,
  lineBytes: 8 * 1024 * 1024,
  linePreviewBytes: 64 * 1024,
  lineCount: 20_000_000,
  editChars: 1_000_000,
  searchMatches: 10_000,
  historyBytes: 16 * 1024 * 1024,
});

const own = Object.hasOwn;
const keyCache = new WeakMap();
const encoder = new TextEncoder();
const jsonEscapes = /["\\\u0000-\u001f\uD800-\uDFFF]/gu;
const shortJsonEscapes = '"\\\b\t\n\f\r';
const editPrettyLines = 4_000;
export const byteLength = (text) => encoder.encode(text).length;

function depthLimit() {
  return new StructuredIssue('json-depth', 'This JSON exceeds the supported nesting depth.', { limit: limits.jsonDepth });
}

// Bound the recursive lossless parser before reaching the browser stack.
// Brackets and escaped quotes inside strings are ordinary data.
function checkDepth(text, depth) {
  if (depth + text.length <= limits.jsonDepth) return;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '[' || c === '{')) {
      if (++depth > limits.jsonDepth) throw depthLimit();
    } else if (!quoted && (c === ']' || c === '}') && --depth < 0) return;
  }
}

export function parseJson(text, onDuplicateKey) {
  return parseAtDepth(text, 0, onDuplicateKey);
}

function parseAtDepth(text, depth, onDuplicateKey) {
  checkDepth(text, depth);
  try {
    return parseWithDuplicates(text.replace(/^\uFEFF/, ''), typeof onDuplicateKey === 'function' ? onDuplicateKey : undefined);
  } catch (error) {
    if (error instanceof RangeError) throw depthLimit();
    throw error;
  }
}

function jsonLocation(text, offset) {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset; index++) {
    if (text[index] === '\r' && text[index + 1] === '\n' && index + 1 < offset) index++;
    else if (text[index] !== '\r' && text[index] !== '\n') continue;
    line++;
    lineStart = index + 1;
  }
  return { offset, line, column: offset - lineStart + 1 };
}

export function parseDocumentJson(text) {
  let conflict;
  let count = 0;
  const bom = Number(text.startsWith('\uFEFF'));
  const value = parseJson(text, ({ key, position, newValue }) => {
    count++;
    conflict ??= { key: key.length <= 96 ? key : previewPrefix(key, 96) + '…', ...jsonLocation(text, position - 1 + bom) };
    return newValue;
  });
  return { value, ...(conflict && { duplicateKeys: { ...conflict, count } }) };
}

export function jsonSyntaxLocation(text, error) {
  const message = error.message;
  const position = / at position (\d+)$/u.exec(message);
  if (!position) return undefined;
  const offset = Number(position[1]) + Number(text.startsWith('\uFEFF'));
  if (!Number.isSafeInteger(offset) || offset > text.length) return undefined;
  let kind = 'syntax';
  if (message.startsWith('End of string ')) kind = 'string';
  else if (message.includes('reached end of input')) kind = 'end';
  else if (message.startsWith('Comma ')) kind = 'comma';
  else if (message.startsWith('Colon ')) kind = 'colon';
  else if (text[offset] === ']' || text[offset] === '}') {
    let previous = offset - 1;
    while (previous >= 0 && /[\t\n\r ]/u.test(text[previous])) previous--;
    if (text[previous] === ',') kind = 'trailing-comma';
  }
  if (kind === 'syntax') {
    if (message.startsWith('Quoted object key expected')) kind = 'quoted-key';
    else if (/^(Object value|Array item|JSON value) expected/u.test(message)) kind = 'value';
  }
  return { ...jsonLocation(text, offset), kind };
}

export function parseDraftJson(text, depth = 0) {
  try { return parseAtDepth(text, depth); }
  catch (error) {
    if (error.issue === 'json-depth') throw error;
    throw new StructuredIssue('draft-json', error.message);
  }
}

export const formatJson = (value, indent) => stringify(value, null, indent);

export function formatJsonArrayRecord(value) {
  const text = formatJson(value);
  // Each container requires two delimiters. Reserve one level for the output array.
  if (text.length >= limits.jsonDepth * 2) checkDepth(text, 1);
  return text;
}

export function formatJsonlRecord(value, record, row) {
  const line = formatJson(value) + '\n';
  if (line.length > limits.lineBytes || (line.length * 3 > limits.lineBytes && byteLength(line) > limits.lineBytes)) {
    throw new StructuredIssue('jsonl-output-record-size', 'A converted JSONL record exceeds 8 MiB including its line ending.',
      { record, limit: limits.lineBytes, ...(row !== undefined && { row }) });
  }
  return line;
}

export function kindOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (isLosslessNumber(value)) return 'number';
  return typeof value;
}

export function members(value) {
  const kind = kindOf(value);
  if (kind === 'array') return { count: value.length, key: (index) => index };
  if (kind !== 'object') return { count: 0, key: () => undefined };
  let keys = keyCache.get(value);
  if (!keys) {
    keys = Object.keys(value);
    keyCache.set(value, keys);
  }
  return { count: keys.length, key: (index) => keys[index] };
}

export function summarize(value, max = 108) {
  const kind = kindOf(value);
  if (kind === 'array' || kind === 'object') {
    const { count, key } = members(value);
    const table = count > 0 && Array.from({ length: Math.min(count, 4) }, (_, index) => value[key(index)])
      .filter((item) => kindOf(item) === 'object').length >= Math.min(count, kind === 'array' ? 1 : 2);
    return { kind, count, table };
  }
  const text = kind === 'string' ? value : String(value);
  return {
    kind,
    preview: previewPrefix(text, max),
    length: text.length,
    truncated: text.length > max,
    link: kind === 'string' && text.length <= 4096 ? webLink(text) : undefined,
    xml: kind === 'string' && /^\s*<(?:\?|!--|!DOCTYPE\s|[\p{L}\p{Nl}_:][\p{L}\p{Nl}\p{M}\p{Nd}_:.·-]*(?:\s|\/?>))/u.test(text),
  };
}

export function webLink(text) {
  if (!/^https?:\/\/[^\s]+$/i.test(text)) return undefined;
  try {
    const url = new URL(text);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch { /* A malformed URL is ordinary text. */ }
  return undefined;
}

export function atPath(value, path) {
  for (const segment of path) {
    const kind = kindOf(value);
    if ((kind !== 'array' && kind !== 'object') || !own(value, segment)) return undefined;
    if (kind === 'array' && (!/^(0|[1-9]\d*)$/.test(segment) || Number(segment) >= value.length)) return undefined;
    value = value[segment];
  }
  return value;
}

export function pathLabel(path) {
  return '$' + path.map((key) => {
    if (typeof key === 'number') return '[' + key + ']';
    if (/^[A-Za-z_$][\w$]*$/.test(key)) return '.' + key;
    return '[' + JSON.stringify(key) + ']';
  }).join('');
}

export const jsonPointer = (path) => path.map((part) => '/' + String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('');

export function readableJsonPointerFragment(fragment) {
  if (!fragment.startsWith('#')) return fragment;
  try {
    const label = decodeURIComponent(fragment);
    return label.startsWith('#/') && !/[\p{Cc}\p{Bidi_Control}]/u.test(label) ? label : fragment;
  } catch { return fragment; }
}

export const anyIndex = Symbol('any array index');

export function readPath(source, { wildcard = false } = {}) {
  // Whitespace in an explicit JSON Pointer belongs to the field name.
  const text = source.startsWith('/') ? source : source.trim();
  if (!text || text === '$') return [];
  if (text.startsWith('/')) {
    if (/~(?![01])/.test(text)) throw new StructuredIssue('path-pointer', 'Use ~0 for ~ and ~1 for / in a JSON Pointer.');
    return text.slice(1).split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
  }
  const path = [];
  let rest = text.startsWith('$') ? text.slice(1) : '.' + text;
  while (rest) {
    const token = /^(?:\.([\p{ID_Start}_$][\p{ID_Continue}$]*)|\[(\d+|\*|"(?:[^"\\]|\\.)*")\])/u.exec(rest);
    if (!token) throw new StructuredIssue('path-syntax', 'Use a path like $.status, $["field.name"], or /status.');
    if (token[1]) path.push(token[1]);
    else if (token[2] === '*') {
      if (!wildcard) throw new StructuredIssue('path-single', 'Use a path that selects one field or item.');
      path.push(anyIndex);
    } else if (token[2].startsWith('"')) {
      try { path.push(JSON.parse(token[2])); }
      catch (error) { throw new StructuredIssue('path-syntax', error.message); }
    } else {
      // A long numeric field name cannot be an array index. Keep its
      // digits intact when resolving the same path on an object.
      const index = Number(token[2]);
      path.push(Number.isSafeInteger(index) ? index : token[2]);
    }
    rest = rest.slice(token[0].length);
  }
  return path;
}

export function canonicalPath(value, input) {
  const path = [];
  for (const segment of input) {
    const key = Array.isArray(value) && /^(0|[1-9]\d*)$/.test(segment) ? Number(segment) : String(segment);
    value = atPath(value, [key]);
    if (value === undefined) throw new StructuredIssue('path-missing', 'That path does not exist.');
    path.push(key);
  }
  return path;
}

export function listChildren(value, offset, size) {
  const { count, key } = members(value);
  const children = [];
  for (let i = offset; i < Math.min(count, offset + size); i++) {
    const name = key(i);
    children.push({ key: name, ...summarize(value[name]) });
  }
  return children;
}

function quotedJsonLength(text, max) {
  let size = text.length + 2;
  if (size > max) return size;
  for (const [character] of text.matchAll(jsonEscapes)) {
    size += shortJsonEscapes.includes(character) ? 1 : 5;
    if (size > max) break;
  }
  return size;
}

export function boundedText(root, max = limits.editChars, indent, prettyLineLimit = Infinity) {
  // Measure the serialization before allocating it. The budget counts UTF-16
  // units, including the escapes, separators and indentation in the output.
  let size = 0;
  let formatting = 0;
  let lines = 1;
  const indentWidth = typeof indent === 'string' ? Math.min(indent.length, 10) :
    typeof indent === 'number' && indent >= 1 ? Math.min(Math.trunc(indent), 10) : 0;
  let pretty = indentWidth > 0;
  const compactFallback = Number.isFinite(prettyLineLimit);
  for (const { value, key, path: { length: depth } } of walk(root, false)) {
    if (pretty) formatting += indentWidth * depth;
    if (typeof key === 'string') {
      if (pretty) formatting++;
      size += 1 + quotedJsonLength(key, max - size - 1 - (compactFallback ? 0 : formatting));
    }
    const kind = kindOf(value);
    if (kind === 'string') size += quotedJsonLength(value, max - size - (compactFallback ? 0 : formatting));
    else if (kind === 'array' || kind === 'object') {
      const { count } = members(value);
      size += count ? count + 1 : 2;
      if (pretty && count) {
        lines += count + 1;
        formatting += count + 1 + indentWidth * depth;
      }
    } else {
      size += typeof value === 'number' && !Number.isFinite(value) ? 4 : String(value).length;
    }
    if (pretty && compactFallback && (lines > prettyLineLimit || size + formatting > max)) {
      pretty = false;
      formatting = 0;
    }
    if (size + formatting > max) return null;
  }
  const text = formatJson(root, pretty ? indent : undefined);
  return text.length > max ? null : text;
}

export function boundedEditText(value) {
  return boundedText(value, limits.editChars, 2, editPrettyLines);
}

export function* walk(root, paths = true) {
  const stack = [{ value: root, key: null, children: members(root), index: -1 }];
  while (stack.length) {
    const item = stack.at(-1);
    if (item.index === -1) {
      item.index = 0;
      yield { value: item.value, key: item.key, path: paths ? stack.slice(1).map((node) => node.key) : { length: stack.length - 1 } };
    } else if (item.index < item.children.count) {
      const key = item.children.key(item.index++);
      const value = item.value[key];
      stack.push({ value, key, children: members(value), index: -1 });
    } else {
      stack.pop();
    }
  }
}

function setKey(parent, key, value) {
  Object.defineProperty(parent, key, { value, enumerable: true, configurable: true, writable: true });
  keyCache.delete(parent);
}

function deleteKey(parent, key) {
  delete parent[key];
  keyCache.delete(parent);
}

function insertKey(parent, key, value, position) {
  // Preserve insertion order when undoing a deletion or renaming a key.
  const tail = Object.keys(parent).slice(position);
  const entries = tail.map((name) => [name, parent[name]]);
  for (const name of tail) deleteKey(parent, name);
  setKey(parent, key, value);
  for (const [name, child] of entries) setKey(parent, name, child);
}

function memberPosition(container, key) {
  return Array.isArray(container) ? key : Object.keys(container).indexOf(key);
}

function placeMember(container, key, value, position) {
  if (Array.isArray(container)) container.splice(position, 0, value);
  else insertKey(container, key, value, position);
}

function takeMember(container, key) {
  if (Array.isArray(container)) container.splice(key, 1);
  else deleteKey(container, key);
}

export function moveBranch(origin, rawSource, destination, rawTarget, placement = 'inside', name) {
  const source = canonicalPath(origin.value, rawSource);
  const target = canonicalPath(destination.value, rawTarget);
  if (!source.length) throw new Error('Select a branch inside the record to move.');
  if (!['inside', 'before', 'after'].includes(placement)) throw new Error('Choose a valid drop position.');
  const same = origin === destination;
  if (same && source.length <= target.length && source.every((key, index) => key === target[index])) {
    throw new Error('A branch cannot be moved onto itself or a child.');
  }
  if (placement !== 'inside' && !target.length) throw new Error('Choose a branch next to the new position.');

  const fromPath = source.slice(0, -1);
  const toPath = placement === 'inside' ? target.slice() : target.slice(0, -1);
  const from = atPath(origin.value, fromPath);
  const to = atPath(destination.value, toPath);
  if (!['object', 'array'].includes(kindOf(to))) throw new Error('Choose a group or list to receive the branch.');
  const key = source.at(-1);
  const newKey = typeof name === 'string' ? name : String(key);
  const value = from[key];
  if (!Array.isArray(to) && own(to, newKey) && (to !== from || newKey !== key)) {
    throw new StructuredIssue('field-exists', 'That group already has a field with this name.');
  }
  // A previously valid subtree can exceed the limit only when moved deeper.
  if (toPath.length > fromPath.length) {
    const remaining = limits.jsonDepth - toPath.length - 1;
    for (const node of walk(value, false)) {
      if (node.path.length === remaining && ['object', 'array'].includes(kindOf(node.value))) throw depthLimit();
    }
  }
  const oldPosition = memberPosition(from, key);
  const before = placement === 'inside' ? members(to).count : memberPosition(to, target.at(-1)) + Number(placement === 'after');
  const position = before - Number(from === to && oldPosition < before);
  const inserted = Array.isArray(to) ? position : newKey;
  if (from === to && position === oldPosition && inserted === key) throw new Error('The branch is already at that position.');
  if (same && Array.isArray(from) && fromPath.every((part, index) => toPath[index] === part) && toPath[fromPath.length] > key) {
    toPath[fromPath.length]--;
  }
  return {
    source,
    path: [...toPath, inserted],
    change: {
      redo: () => { takeMember(from, key); placeMember(to, inserted, value, position); },
      undo: () => { takeMember(to, inserted); placeMember(from, key, value, oldPosition); },
      retained: 0,
    },
  };
}

export function mutation(box, path, { action, text, name }) {
  const value = atPath(box.value, path);
  if (value === undefined) throw new StructuredIssue('path-missing', 'This value is no longer available.');
  const key = path.at(-1);
  const parent = path.length ? atPath(box.value, path.slice(0, -1)) : null;
  if (text?.length > limits.editChars) throw new StructuredIssue('draft-size', 'The draft exceeds the 1 million character edit limit.');

  switch (action) {
    case 'set': {
      const next = parseDraftJson(text, path.length);
      const put = parent === null ? (newValue) => { box.value = newValue; } : (newValue) => setKey(parent, key, newValue);
      return { redo: () => put(next), undo: () => put(value), retained: (boundedText(value)?.length ?? limits.historyBytes) + text.length };
    }
    case 'add': {
      const next = parseDraftJson(text, path.length + 1);
      if (Array.isArray(value)) return { redo: () => value.push(next), undo: () => value.pop(), retained: text.length };
      if (kindOf(value) !== 'object') throw new Error('Select an object or array to add a child.');
      if (own(value, name)) throw new StructuredIssue('field-exists', 'That field name already exists.');
      return { redo: () => setKey(value, name, next), undo: () => deleteKey(value, name), retained: text.length };
    }
    case 'remove': {
      if (parent === null) throw new Error('Choose a field or array item to remove.');
      const retained = boundedText(value)?.length ?? limits.historyBytes;
      if (Array.isArray(parent)) return { redo: () => parent.splice(key, 1), undo: () => parent.splice(key, 0, value), retained };
      const position = Object.keys(parent).indexOf(String(key));
      return { redo: () => deleteKey(parent, key), undo: () => insertKey(parent, key, value, position), retained };
    }
    case 'rename': {
      if (kindOf(parent) !== 'object') throw new Error('Choose an object field to rename.');
      if (name === key) throw new StructuredIssue('field-unchanged', 'Enter a different field name.');
      if (own(parent, name)) throw new StructuredIssue('field-exists', 'That field name already exists.');
      const position = Object.keys(parent).indexOf(String(key));
      const rename = (from, to) => { deleteKey(parent, from); insertKey(parent, to, value, position); };
      return { redo: () => rename(key, name), undo: () => rename(name, key), retained: String(key).length + name.length };
    }
    default: throw new Error('Unknown edit.');
  }
}

const textOrder = new Intl.Collator(undefined, { numeric: true });
const exponentToken = text => /[eE]([+-]?\d+)$/.exec(text)?.[1] ?? '0';

export function compareScalar(a, b) {
  if (isLosslessNumber(a) && isLosslessNumber(b)) {
    if (a.value === b.value) return 0;
    const exponentA = exponentToken(a.value);
    const exponentB = exponentToken(b.value);
    if (Math.abs(Number(exponentA)) < 1e15 && Math.abs(Number(exponentB)) < 1e15) return compareLosslessNumber(a, b);
    const aa = exactNumberParts(a.value, exponentA);
    const bb = exactNumberParts(b.value, exponentB);
    if (!aa || !bb) throw new Error('Numeric comparisons support exponent tokens of up to 4,096 digits.');
    if (aa.sign !== bb.sign) return Math.sign(aa.sign - bb.sign);
    if (!aa.sign) return 0;
    if (aa.power !== bb.power) return aa.power < bb.power ? -aa.sign : aa.sign;
    return aa.digits < bb.digits ? -aa.sign : aa.digits > bb.digits ? aa.sign : 0;
  }
  if (typeof a === 'string' && typeof b === 'string') return textOrder.compare(a, b);
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return NaN;
}

// A suffix regex retries every interior zero when the last digit is nonzero.
export function trimTrailingZeros(digits) {
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  return digits.slice(0, end);
}

export function exactNumberParts(text, exponent = exponentToken(text)) {
  const normalized = exponent.replace(/^([+-]?)0+/, '$1');
  const exponentDigits = normalized.length - Number(/^[+-]/u.test(normalized));
  if (exponentDigits > 4096) return null;
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = text.replace(/^-/, '').split(/[eE]/)[0].split('.');
  const untrimmed = whole + fraction;
  const first = untrimmed.search(/[1-9]/);
  if (first === -1) return { sign: 0, digits: '', power: 0n };
  return {
    sign: negative ? -1 : 1,
    digits: trimTrailingZeros(untrimmed.slice(first)),
    power: BigInt(normalized === '+' || normalized === '-' ? '0' : normalized) + BigInt(whole.length - first - 1),
  };
}

export class EditHistory {
  #changes = [];
  #cursor = 0;
  #base = 0;
  #saved;
  #retained = 0;
  constructor({ originalSaved = true } = {}) {
    this.#saved = originalSaved ? 0 : -1;
  }
  get state() {
    return {
      dirty: this.#base + this.#cursor !== this.#saved,
      canUndo: this.#cursor > 0,
      canRedo: this.#cursor < this.#changes.length,
      edits: this.#cursor + this.#base,
    };
  }
  commit(change) {
    change.redo();
    if (this.#saved > this.#base + this.#cursor) this.#saved = -1;
    for (const item of this.#changes.splice(this.#cursor)) this.#retained -= item.retained;
    this.#changes.push(change);
    this.#cursor++;
    this.#retained += change.retained;
    while (this.#changes.length > 1 && (this.#changes.length > 60 || this.#retained > limits.historyBytes)) {
      this.#retained -= this.#changes.shift().retained;
      this.#base++;
      this.#cursor--;
    }
  }
  undo() {
    if (!this.#cursor) return;
    const change = this.#changes[--this.#cursor];
    change.undo();
    return change;
  }
  redo() {
    if (this.#cursor >= this.#changes.length) return;
    const change = this.#changes[this.#cursor++];
    change.redo();
    return change;
  }
  markSaved() { this.#saved = this.#base + this.#cursor; }
  get original() { return this.#base + this.#cursor === 0; }
}
