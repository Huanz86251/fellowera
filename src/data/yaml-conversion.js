import { LosslessNumber, isLosslessNumber } from 'lossless-json';
import { Composer, CST, Document, Lexer, LineCounter, Parser, Scalar, isAlias, isMap, isScalar, isSeq, visit } from 'yaml';
import { yamlInputBytes as inputBytes } from './yaml-limits.js';
import { StructuredIssue } from './diagnostics.js';
import { boundedText, byteLength, jsonSyntaxLocation, parseDocumentJson, walk } from './json.js';

const outputBytes = 8 * 1024 * 1024;
const maxDepth = 100;
const maxValues = 100_000;
const yamlNamespace = 'tag:yaml.org,2002:';
const unpaired = /[\uD800-\uDFFF]/u;

function tooLarge() {
  throw new StructuredIssue('export-size', 'Use a smaller or less deeply nested selection.');
}

// YAML's native number value is already rounded. Keep the scalar's original
// digits, adapting only syntax that JSON does not accept.
function numberFromSource(node) {
  const source = node.source.replaceAll('_', '');
  const sign = source.startsWith('-') ? '-' : '';
  const magnitude = source.replace(/^[-+]/u, '');
  if (['OCT', 'HEX', 'BIN'].includes(node.format)) {
    const digits = node.format === 'OCT' && !magnitude.startsWith('0o') ? '0o' + magnitude : magnitude;
    return new LosslessNumber(sign + BigInt(digits).toString());
  }
  if (node.format === 'TIME') {
    // YAML 1.1 base-60 numbers can have a decimal fraction in the last field.
    const [whole, fraction] = magnitude.split('.');
    const fields = whole.split(':');
    if (fields.length > maxDepth) tooLarge();
    const result = fields.reduce((total, field) => total * 60n + BigInt(field), 0n);
    return new LosslessNumber(sign + result + (fraction ? '.' + fraction : ''));
  }
  const decimal = source.replace(/^\+/u, '').replace(/^(-?)0+(?=\d)/u, '$1')
    .replace(/^\./u, '0.').replace(/^-\./u, '-0.').replace(/\.(?=[eE]|$)/u, '.0');
  return new LosslessNumber(decimal);
}

function importTags(tags) {
  const supported = tags.filter(({ tag }) => /:(?:map|seq|str|null|bool|float|int)$/u.test(tag));
  // Only the legacy schema has base-60 numbers. Keep the 1.2 rules intact.
  if (!supported.some(tag => tag.format === 'TIME')) return supported;
  return supported.map(tag => {
    if (tag.tag === yamlNamespace + 'int') {
      // A leading zero is reserved for octal, binary or hex. Preserve
      // identifiers like 08 and clock labels like 08:30 as text.
      if (!tag.format) return { ...tag, test: /^[-+]?(?:0|[1-9][0-9_]*)$/u };
      if (tag.format === 'TIME') return { ...tag, test: /^[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+$/u };
    }
    // Neither a directory named "." nor a seat like "E10" has a mantissa.
    if (tag.tag === yamlNamespace + 'float' && tag.test.test('.')) {
      return { ...tag, test: /^[-+]?(?:[0-9][0-9_]*\.[0-9_]*|\.[0-9][0-9_]*)$/u };
    }
    if (tag.tag === yamlNamespace + 'float' && tag.format === 'EXP') {
      return { ...tag, test: /^[-+]?(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9][0-9_]*)[eE][-+]?[0-9]+$/u };
    }
    return tag;
  });
}

// A legacy directive can itself end with a NEL, LS or PS. Probe the lexer
// with length-preserving breaks. Keep the original 1.2 text, including any
// quoted example of a version directive and separators inside comments.
function legacyBreaks(text) {
  if (!text.includes('%YAML') || !/[\u0085\u2028\u2029]/u.test(text)) return text;
  const normalized = text.replace(/[\u0085\u2028\u2029]/gu, '\n');
  let offset = 0, start = 0, result = '';
  let scalar = false, directives = false, legacy = false;
  for (const token of new Lexer().lex(normalized)) {
    if (token === CST.DOCUMENT) directives = false;
    else if (token === CST.SCALAR) scalar = true;
    else if (token !== CST.FLOW_END) {
      if (!scalar && token.startsWith('%') && (legacy || !offset || /[\n\uFEFF]/u.test(text[offset - 1]))) {
        result += (legacy ? normalized : text).slice(start, offset);
        start = offset;
        if (!directives) legacy = false;
        if (token.startsWith('%YAML')) legacy = /^%YAML[ \t]+1\.1[ \t]*$/u.test(token);
        directives = true;
      }
      scalar = false;
      offset += token.length;
    }
  }
  return result + (legacy ? normalized : text).slice(start);
}

// YAML 1.2.2 §8.1.1.2 clips or keeps a physical final break. The reader also
// adds one after unterminated text and can discard explicitly indented spaces.
function blockString(node, text) {
  const [begin, end] = node.range;
  const token = node.srcToken;
  const header = token?.props[0].source;
  const indent = Number(header?.match(/[1-9]/u)?.[0]);
  if (!indent) {
    // Preserve the YAML Test Suite's whitespace-only endings (JEF9, L24T).
    if (end === text.length && node.value.endsWith('\n') && /[^ ]/u.test(text.slice(text.lastIndexOf('\n') + 1))) {
      return { ...node, value: node.value.slice(0, -1) };
    }
    return node;
  }

  // The lexer can stop at the first blank line less indented than the first
  // text line. Recover only blank lines, never the next field's indentation.
  const spaces = /[ \r\n]*/uy;
  spaces.lastIndex = end;
  const tail = spaces.exec(text)[0];
  const extra = spaces.lastIndex === text.length ? tail : tail.slice(0, tail.lastIndexOf('\n') + 1);
  const source = token.source;
  const width = token.indent + indent;
  const blank = !/[^ \r\n]/u.test(source);
  let value = node.value;
  if (blank || extra) {
    // Only de-indent missing lines. Re-parsing a long run of blank lines
    // would allocate a second syntax tree for the same input.
    const missing = blank ? source + extra : extra;
    let suffix = missing.replaceAll('\r\n', '\n').replace(/^ +/gmu, line => line.slice(width));
    if (!header.includes('+')) {
      const last = suffix.lastIndexOf(' ');
      suffix = last < 0 ? '' : suffix.slice(0, last + (header.includes('-') ? 1 : 2));
    }
    if (blank) value = suffix;
    else if (suffix) value += (header.includes('-') ? '\n' : '') + suffix;
  } else if (value.endsWith('\n') && source.length - source.lastIndexOf('\n') - 1 > width) {
    value = value.slice(0, -1);
  }
  return { ...node, value, range: [begin, end + extra.length] };
}

// A raw LS or PS in a YAML 1.1 literal is data, unlike NEL. Restore the
// physical break for each retained line. A folded value can lose locations,
// so flag ambiguous breaks for review instead of silently substituting spaces.
function legacyValue(node, sourceText, text, fail) {
  const [begin, end] = node.range;
  const literal = node.type === Scalar.BLOCK_LITERAL;
  const block = literal || node.type === Scalar.BLOCK_FOLDED;
  const content = block ? text.indexOf('\n', begin) + 1 : begin;
  if (content < begin || content >= end) return node.value;
  let raw = sourceText.slice(content, end);
  if (raw === text.slice(content, end) || !/[\u2028\u2029]/u.test(raw)) return node.value;
  if (!literal) {
    if (block && !node.value.endsWith('\n')) raw = raw.replace(/[\r\n\u0085\u2028\u2029]+$/u, '');
    if (/[\u2028\u2029]/u.test(raw)) fail('yaml-unsupported', begin);
    return node.value;
  }
  const breaks = raw.match(/[\n\u0085\u2028\u2029]/gu);
  let index = 0;
  return node.value.replace(/\n/gu, () => {
    const separator = breaks[index++];
    return separator === '\u2028' || separator === '\u2029' ? separator : '\n';
  });
}

// The parser measures the distance to the colon in UTF-16 units. Only
// excuse its length diagnostic for a verified simple key within the limit.
function checkKeyLengths(token, text, allowed) {
  CST.visit(token, ({ start, key, sep }) => {
    if (!key || !sep) return;
    const colon = sep.find(part => part.type === 'map-value-ind')?.offset;
    if (colon === undefined) return;
    const first = start.find(part => part.type === 'anchor' || part.type === 'tag')?.offset ?? key.offset;
    const length = colon - first;
    if (length > 1024 && length <= 2048 && [...text.slice(first, colon)].length <= 1024) {
      // Block mappings report the key. Flow sequence pairs report the colon.
      allowed.add(key.offset);
      allowed.add(colon);
    }
  });
}

function readYaml(sourceText, notices) {
  const text = legacyBreaks(sourceText);
  const checkSeparators = text !== sourceText && /[\u2028\u2029]/u.test(sourceText);
  const allowedKeys = text.length > 1024 && /[\u{10000}-\u{10ffff}]/u.test(text) ? new Set() : null;
  // Bound dense collections before the parser allocates a node for each item.
  // A long quoted string or block of text still counts as a single scalar.
  if (text.length >= maxValues) {
    let fields = 0;
    let entries = 0;
    let tokens = 0;
    for (const part of new Lexer().lex(text)) {
      if (part === ':') fields++;
      if (part === '-' || part === ',' || part === '---') entries++;
      if (++tokens > maxValues * 12 || fields > maxValues || entries > maxValues) tooLarge();
    }
  }
  const lineCounter = new LineCounter();
  // Respect explicit YAML 1.1 directives, but only instantiate JSON-compatible
  // types. Read mappings ourselves so aliases, merges and tags stay inert.
  const parser = new Parser(lineCounter.addNewLine);
  const composer = new Composer({
    uniqueKeys: false, resolveKnownTags: false, version: '1.2',
    keepSourceTokens: /[|>][+-]?[1-9]/u.test(text),
    customTags: importTags,
  });
  function fail(issue, offset) {
    const loc = lineCounter.linePos(offset ?? 0);
    throw new StructuredIssue(issue, 'Review the source at this position.', {
      line: loc.line, column: loc.col, offset: offset ?? 0,
    });
  }
  // The composer accepts a second version or tag handle and silently uses the
  // last declaration. Check tokens so quoted strings and block scalars stay inert.
  function* checkedTokens() {
    const seen = new Set();
    for (const token of parser.parse(text)) {
      if (token.type === 'document') {
        seen.clear();
        if (allowedKeys) checkKeyLengths(token, text, allowedKeys);
      }
      if (token.type === 'directive') {
        const [directive, handle] = token.source.split(/[ \t]+/u, 2);
        if (directive === '%YAML' || (directive === '%TAG' && handle)) {
          const key = directive === '%YAML' ? directive : '%TAG ' + handle;
          if (seen.has(key)) fail('yaml-syntax', token.offset);
          seen.add(key);
        }
      }
      yield token;
    }
  }

  const anchors = new Map();
  let mergeBudget = maxValues;

  function readMap(node, depth) {
    const result = Object.create(null);
    let merge;
    for (const pair of node.items) {
      let key = read(pair.key, depth + 1);
      if (key === '<<' && pair.key.type === Scalar.PLAIN && !pair.key.tag) {
        if (merge) fail('yaml-key', pair.key.range[0]);
        // Read now for source-order anchor lookup. Apply defaults last so
        // explicit keys always win, even if they precede the merge.
        merge = { value: read(pair.value, depth + 1), offset: pair.value?.range[0] ?? pair.key.range[0] };
        continue;
      }
      if (isLosslessNumber(key)) {
        notices.add('keys');
        key = key.toString();
      }
      if (typeof key !== 'string' || Object.hasOwn(result, key)) fail('yaml-key', pair.key?.range[0]);
      result[key] = read(pair.value, depth + 1);
    }
    if (merge) {
      notices.add('merge');
      for (const source of Array.isArray(merge.value) ? merge.value : [merge.value]) {
        if (!source || Object.getPrototypeOf(source) !== null) fail('yaml-merge', merge.offset);
        // Bound work before materialising repeated merges. Even an empty
        // source or a key overridden by every destination costs a visit.
        if (--mergeBudget < 0) tooLarge();
        for (const key in source) {
          if (--mergeBudget < 0) tooLarge();
          if (!Object.hasOwn(result, key)) result[key] = source[key];
        }
      }
    }
    return result;
  }

  function read(node, depth) {
    if (depth > maxDepth) tooLarge();
    if (!node) return null;
    if (isAlias(node)) {
      const target = anchors.get(node.source);
      if (!target?.complete) fail('yaml-alias', node.range[0]);
      return target.value;
    }
    // Bind the name before reading children. A reference back to an
    // incomplete container is a cycle, which JSON cannot express.
    const binding = node.anchor ? {} : null;
    if (binding) anchors.set(node.anchor, binding);
    let value;
    if (isMap(node)) value = readMap(node, depth);
    else if (isSeq(node)) value = node.items.map((item) => read(item, depth + 1));
    else if (isScalar(node)) {
      const block = node.type === Scalar.BLOCK_LITERAL || node.type === Scalar.BLOCK_FOLDED;
      const scalar = block && typeof node.value === 'string' ? blockString(node, text) : node;
      value = checkSeparators && typeof scalar.value === 'string' && scalar.range
        ? legacyValue(scalar, sourceText, text, fail) : scalar.value;
      if (typeof value === 'number') {
        try { value = numberFromSource(node); }
        catch (error) {
          if (error instanceof StructuredIssue) throw error;
          fail('yaml-number', node.range[0]);
        }
      }
    } else fail('yaml-unsupported', node.range?.[0]);
    if (node.tag && node.tag !== '!' && !node.tag.startsWith(yamlNamespace)) {
      notices.add('tags');
      value = { [node.tag]: value };
    }
    if (binding) Object.assign(binding, { complete: true, value });
    return value;
  }
  // Stream the documents so a large Kubernetes manifest does not hold
  // every syntax tree in memory. An anchor never crosses a document boundary.
  const values = [];
  for (const doc of composer.compose(checkedTokens())) {
    anchors.clear();
    const problem = doc.errors.find(error => error.code !== 'KEY_OVER_1024_CHARS' ||
      !allowedKeys?.has(error.pos[0])) ?? doc.warnings.find(({ code, pos }) => {
      // A trailing colon is legal in a name. The exact alias must still resolve
      // to a complete node in this document. Parser errors remain fatal.
      if (code === 'BAD_ALIAS' && text[pos[0]] === ':') return false;
      if (code !== 'TAG_RESOLVE_FAILED') return true;
      // A custom tag can be represented as a key. A malformed standard
      // tag (e.g. !!int hello) must still produce a source diagnostic.
      const tag = doc.directives.tagName(text.slice(...pos), () => {});
      return !tag || tag.startsWith(yamlNamespace);
    });
    if (problem) fail(problem.code === 'TAG_RESOLVE_FAILED' || problem.code === 'BAD_DIRECTIVE'
      ? 'yaml-unsupported' : 'yaml-syntax', problem.pos[0]);
    // The composer creates a zero-width placeholder for a standalone '...'.
    // An explicit empty document ('---') and an explicit null must still count.
    if (doc.directives.docEnd && !doc.directives.docStart && doc.range[0] === doc.range[1]) continue;
    if (doc.directives.yaml.version === '1.1') notices.add('legacy');
    if (values.length >= maxValues) tooLarge();
    values.push(read(doc.contents, 0));
  }
  if (!values.length) fail('yaml-syntax', 0);
  if (values.length === 1) return values[0];
  notices.add('documents');
  return values;
}

function readJson(text) {
  let parsed;
  try { parsed = parseDocumentJson(text); }
  catch (error) {
    if (error.issue === 'json-depth') tooLarge();
    throw new StructuredIssue('json-syntax', 'Check the JSON syntax.', jsonSyntaxLocation(text, error));
  }
  if (parsed.duplicateKeys) throw new StructuredIssue('yaml-key', 'Use unique keys.', parsed.duplicateKeys);
  return parsed.value;
}

function checkExpansion(value) {
  // Also bound the expanded size of references, even for nested aliases.
  let remaining = maxValues;
  let characters = outputBytes;
  for (const item of walk(value, false)) {
    if (--remaining < 0 || item.path.length > maxDepth) tooLarge();
    const key = typeof item.key === 'string' ? item.key : '';
    const text = typeof item.value === 'string' ? item.value : '';
    characters -= key.length + text.length;
    if (characters < 0) tooLarge();
    if (unpaired.test(key) || unpaired.test(text)) {
      throw new StructuredIssue('export-unpaired-surrogate', 'Use valid Unicode text.');
    }
  }
}

const exactNumber = {
  identify: isLosslessNumber, tag: 'tag:yaml.org,2002:float', default: true,
  stringify: (node) => node.value.toString(),
};

function exportTags(tags) {
  // Escape controls before the YAML writer measures each key. Expanding a
  // character afterwards can invalidate a key at the 1024-character boundary.
  return tags.map(tag => tag.tag !== yamlNamespace + 'str' ? tag : {
    ...tag,
    stringify: (...args) => tag.stringify(...args).replace(/[\u007F-\u009F\u2028\u2029\uFFFE\uFFFF]/gu, char =>
      '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')),
  }).concat(exactNumber);
}

export function yamlFromValue(value) {
  checkExpansion(value);
  if (boundedText(value, outputBytes, 2) === null) tooLarge();
  const document = new Document(value, { customTags: exportTags, aliasDuplicateObjects: false });
  // Keep common field names readable. Quote ambiguous keys and string
  // values, including identifiers like "0001", dates, "yes" and "null".
  visit(document, { Pair(_, pair) {
    const key = pair.key.value;
    if (/^[A-Za-z_][\w.-]{0,1023}$/u.test(key) && !/^(?:n|no|y|yes|on|off|true|false|null)$/iu.test(key)) {
      pair.key.type = Scalar.PLAIN;
    }
  } });
  const output = document.toString({ lineWidth: 0, defaultStringType: Scalar.QUOTE_DOUBLE, doubleQuotedAsJSON: true });
  if (byteLength(output) > outputBytes) tooLarge();
  return output;
}

export function convertYamlJson(text, from, notices = new Set()) {
  if (text.length > inputBytes || byteLength(text) > inputBytes) tooLarge();
  const hasBom = text.startsWith('\uFEFF');
  if (hasBom) text = text.slice(1);
  try {
    if (from === 'json') return yamlFromValue(readJson(text));
    if (from !== 'yaml') throw new TypeError('Expected yaml or json.');
    if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f\ufffe\uffff]/u.test(text)) {
      throw new StructuredIssue('yaml-syntax', 'Escape non-printable characters inside YAML strings.');
    }
    // YAML permits a bare CR as a line break. The lexer recognizes LF and
    // CRLF, so replace only lone CRs to preserve the original source offsets.
    const value = readYaml(text.replace(/\r(?!\n)/gu, '\n'), notices);
    checkExpansion(value);
    const output = boundedText(value, outputBytes, 2);
    if (output === null || byteLength(output) >= outputBytes) tooLarge();
    return output + '\n';
  } catch (error) {
    if (error instanceof RangeError) tooLarge();
    // Paste may retain a byte order mark even when file decoding strips it.
    if (hasBom && Number.isInteger(error.details?.offset)) error.details.offset++;
    throw error;
  }
}
