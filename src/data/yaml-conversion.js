import { LosslessNumber, isLosslessNumber } from 'lossless-json';
import { Document, Lexer, LineCounter, Scalar, isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { StructuredIssue } from './diagnostics.js';
import { boundedText, byteLength, jsonSyntaxLocation, parseDocumentJson, walk } from './json.js';

const inputBytes = 2 * 1024 * 1024;
const outputBytes = 8 * 1024 * 1024;
const maxDepth = 100;
const maxValues = 100_000;
const unpaired = /[\uD800-\uDFFF]/u;

function tooLarge() {
  throw new StructuredIssue('export-size', 'Use a smaller or less deeply nested selection.');
}

// YAML's native number value is already rounded. Keep the scalar's original
// digits, adapting only syntax that JSON does not accept.
function numberFromSource(source) {
  if (/^0[ox]/u.test(source)) return new LosslessNumber(BigInt(source).toString());
  const decimal = source.replace(/^\+/u, '').replace(/^(-?)0+(?=\d)/u, '$1')
    .replace(/^\./u, '0.').replace(/^-\./u, '-0.').replace(/\.(?=[eE]|$)/u, '.0');
  return new LosslessNumber(decimal);
}

function readYaml(text) {
  // Bound dense collections before the parser allocates a node for each item.
  // A long quoted string or block of text still counts as a single scalar.
  if (text.length >= maxValues) {
    let fields = 0;
    let entries = 0;
    let tokens = 0;
    for (const part of new Lexer().lex(text)) {
      if (part === ':') fields++;
      if (part === '-' || part === ',') entries++;
      if (++tokens > maxValues * 12 || fields > maxValues || entries > maxValues) tooLarge();
    }
  }
  const lineCounter = new LineCounter();
  // Check duplicate keys once per mapping below, in linear time. Never revive
  // third-party types or call toJS() on arbitrary tags or complex mapping keys.
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: false,
    schema: 'core', resolveKnownTags: false, version: '1.2' });
  function fail(issue, offset) {
    const loc = lineCounter.linePos(offset ?? 0);
    throw new StructuredIssue(issue, 'Review the source at this position.', {
      line: loc.line, column: loc.col, offset: offset ?? 0,
    });
  }
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem || !doc.contents || doc.directives.yaml.version !== '1.2') {
    fail(problem?.code === 'MULTIPLE_DOCS' || problem?.code === 'TAG_RESOLVE_FAILED' ||
      doc.directives.yaml.version !== '1.2' ? 'yaml-unsupported' : 'yaml-syntax', problem?.pos[0]);
  }
  const anchors = new Map();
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
    if (isMap(node)) {
      value = Object.create(null);
      for (const pair of node.items) {
        const key = read(pair.key, depth + 1);
        if (typeof key !== 'string' || Object.hasOwn(value, key)) fail('yaml-key', pair.key?.range[0]);
        if (key === '<<' && pair.key.type === Scalar.PLAIN && !pair.key.tag) fail('yaml-unsupported', pair.key.range[0]);
        value[key] = read(pair.value, depth + 1);
      }
    } else if (isSeq(node)) value = node.items.map((item) => read(item, depth + 1));
    else if (isScalar(node)) {
      value = node.value;
      if (typeof value === 'number') {
        try { value = numberFromSource(node.source); }
        catch { fail('yaml-number', node.range[0]); }
      }
    } else fail('yaml-unsupported', node.range?.[0]);
    if (binding) Object.assign(binding, { complete: true, value });
    return value;
  }
  return read(doc.contents, 0);
}

function readJson(text) {
  let parsed;
  try { parsed = parseDocumentJson(text); }
  catch (error) {
    if (error.message.includes('nested too deeply')) tooLarge();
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

export function yamlFromValue(value) {
  checkExpansion(value);
  if (boundedText(value, outputBytes, 2) === null) tooLarge();
  const document = new Document(value, { customTags: [exactNumber], aliasDuplicateObjects: false });
  // Keep common field names readable. Quote ambiguous keys and string
  // values, including identifiers like "0001", dates, "yes" and "null".
  visit(document, { Pair(_, pair) {
    const key = pair.key.value;
    if (/^[A-Za-z_][\w.-]{0,1023}$/u.test(key) && !/^(?:n|no|y|yes|on|off|true|false|null)$/iu.test(key)) {
      pair.key.type = Scalar.PLAIN;
    }
  } });
  const output = document.toString({ lineWidth: 0, defaultStringType: Scalar.QUOTE_DOUBLE, doubleQuotedAsJSON: true })
    // JSON allows raw C1 controls. Escape them inside our quoted YAML strings.
    .replace(/[\u007F-\u009F\u2028\u2029\uFFFE\uFFFF]/gu, (char) =>
      '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  if (byteLength(output) > outputBytes) tooLarge();
  return output;
}

export function convertYamlJson(text, from) {
  if (text.length > inputBytes || byteLength(text) > inputBytes) tooLarge();
  text = text.replace(/^\uFEFF/u, '');
  try {
    if (from === 'json') return yamlFromValue(readJson(text));
    if (from !== 'yaml') throw new TypeError('Expected yaml or json.');
    if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f\ufffe\uffff]/u.test(text)) {
      throw new StructuredIssue('yaml-syntax', 'Escape non-printable characters inside YAML strings.');
    }
    const value = readYaml(text);
    checkExpansion(value);
    const output = boundedText(value, outputBytes, 2);
    if (output === null || byteLength(output) >= outputBytes) tooLarge();
    return output + '\n';
  } catch (error) {
    if (error instanceof RangeError) tooLarge();
    throw error;
  }
}
