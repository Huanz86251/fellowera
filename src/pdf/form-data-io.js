import { isLosslessNumber } from 'lossless-json';
import { parseJson } from '../data/json.js';
import { boundedXmlText, createXfdfParser, escapeXfdf, readXfdfText, xfdfDeclaration, xfdfMime, xfdfNamespace } from './xfdf-xml.js';

const fieldLimit = 20_000;
const depthLimit = 48;
export const formDataLimit = 8 * 1024 * 1024;
const sizeError = 'Form data can be up to 8 MiB.';

function addValue(result, name, value) {
  if (!name || name.length > 2048) throw new Error('A field name is missing or too long.');
  if (result.has(name)) throw new Error('More than one entry uses the field name “' + name + '”.');
  if (result.size >= fieldLimit) throw new Error('The data file exceeds 20,000 field values.');
  result.set(name, value);
}

function scalar(value) {
  if (isLosslessNumber(value)) return value.toString();
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  return undefined;
}

function jsonFields(text) {
  const root = parseJson(text);
  if (!root || typeof root !== 'object' || Array.isArray(root) || isLosslessNumber(root)) {
    throw new Error('Use a JSON object keyed by the names of PDF fields.');
  }
  const result = new Map();
  function visit(node, prefix, depth) {
    if (depth > depthLimit) throw new Error('The JSON uses too many nested field groups.');
    for (const [part, raw] of Object.entries(node)) {
      const name = prefix ? prefix + '.' + part : part;
      if (!part || name.length > 2048) throw new Error('A field name is missing or too long.');
      if (Array.isArray(raw)) {
        if (raw.length > fieldLimit) throw new Error('A JSON field contains too many choices.');
        const values = raw.map(scalar);
        addValue(result, name, values.every((item) => typeof item === 'string') ? values : undefined);
      } else if (raw && typeof raw === 'object' && !isLosslessNumber(raw)) {
        visit(raw, name, depth + 1);
      } else {
        addValue(result, name, scalar(raw));
      }
    }
  }
  visit(root, '', 1);
  return result;
}

function xfdfFields(text) {
  const parser = createXfdfParser();
  const stack = [];
  const result = new Map();
  let hasFields = false;
  let root = false;
  parser.on('opentag', (tag) => {
    const parent = stack.at(-1);
    if (stack.length >= depthLimit + 3) throw new Error('The XFDF uses too many nested field groups.');
    const local = tag.uri === xfdfNamespace ? tag.local : null;
    let frame = {};
    if (!parent) {
      if (local !== 'xfdf') throw new Error('This XML is missing the standard XFDF root.');
      frame = { kind: 'root' };
      root = true;
    } else if (parent.kind === 'root' && local === 'fields') {
      if (hasFields) throw new Error('The XFDF contains more than one fields section.');
      hasFields = true;
      frame = { kind: 'fields' };
    } else if ((parent.kind === 'fields' || parent.kind === 'field') && local === 'field') {
      const part = tag.attributes.name?.value;
      if (!part) throw new Error('An XFDF field is missing its name.');
      const name = parent.name ? parent.name + '.' + part : part;
      if (name.length > 2048) throw new Error('An XFDF field name is too long.');
      parent.child = true;
      frame = { kind: 'field', name, values: [] };
    } else if (parent.kind === 'field' && local === 'value') {
      frame = { kind: 'value', text: '' };
    } else if (parent.kind === 'value' || parent.kind === 'field') parent.unsupported = true;
    stack.push(frame);
  });
  const append = (part) => {
    const frame = stack.at(-1);
    if (frame?.kind === 'value') frame.text += part;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const frame = stack.pop();
    if (frame.kind === 'value') {
      const field = stack.at(-1);
      if (frame.unsupported) field.unsupported = true;
      if (field.values.length >= fieldLimit) throw new Error('An XFDF field contains too many choices.');
      field.values.push(frame.text);
    } else if (frame.kind === 'field' && (!frame.child || frame.values.length || frame.unsupported)) {
      const value = frame.values.length === 1 ? frame.values[0] : frame.values;
      addValue(result, frame.name, frame.unsupported ? undefined : value);
    }
  });
  parser.write(text).close();
  if (!root || !hasFields) throw new Error('This XFDF contains no form field values.');
  return result;
}

export function parseFormData(text) {
  const source = boundedXmlText(text, formDataLimit, sizeError);
  const format = source.trimStart().startsWith('<') ? 'xfdf' : 'json';
  const entries = [...(format === 'xfdf' ? xfdfFields(source) : jsonFields(source))];
  if (!entries.length) throw new Error('There are no field values to review.');
  return { format, entries };
}

export async function readFormData(file) {
  return parseFormData(await readXfdfText(file, formDataLimit, sizeError));
}

const xml = (value) => escapeXfdf(value, 'A field contains a character that XFDF cannot represent. Download JSON to preserve it.');

export function createFormDataCopy(rows, format) {
  const entries = rows.map(({ name, json }) => [name, json]);
  if (format === 'json') return new Blob([JSON.stringify(Object.fromEntries(entries), null, 2) + '\n'], {
    type: 'application/json',
  });
  const root = new Map();
  for (const { name, xfdf } of rows) {
    let children = root;
    let node;
    const parts = name.split('.');
    if (parts.length > depthLimit) throw new Error('A field name has more levels than the XFDF writer supports.');
    for (const part of parts) {
      if (!part) throw new Error('A field name contains an empty group. Download JSON to preserve the name.');
      if (!children.has(part)) children.set(part, { children: new Map() });
      node = children.get(part);
      children = node.children;
    }
    node.values = Array.isArray(xfdf) && xfdf.length ? xfdf : [Array.isArray(xfdf) ? '' : xfdf];
  }
  function writeFields(children) {
    return [...children].map(([name, node]) => '<field name="' + xml(name) + '">' +
      (node.values ?? []).map((value) => '<value>' + xml(value) + '</value>').join('') +
      writeFields(node.children) + '</field>').join('');
  }
  return new Blob([xfdfDeclaration + '<xfdf xmlns="' + xfdfNamespace +
    '" xml:space="preserve"><fields>' + writeFields(root) + '</fields></xfdf>\n'], { type: xfdfMime });
}
