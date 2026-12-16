import { inflateSync } from 'node:zlib';
import { contentOperations, contentTokens } from '../src/pdf/content-stream.js';
import { admitTexCmType1Font, checkTexGlyphString, texCmType1Name } from './latex-saved-pdf-type1.mjs';

const maxObjectNumber = 4_096;
const maxObjects = 2_048;
const maxTokens = 80_000;
const maxDepth = 16;
const maxDecodedStream = 1024 * 1024;
const maxDecodedPdf = 4 * 1024 * 1024;
const maxPageContent = 128 * 1024;
const maxPageOperations = 4_096;

const positive = token => /^\d+$/u.test(token ?? '');
const dictionary = value => value instanceof Map;
const reference = value => value && Number.isInteger(value.number);
const whitespace = value => /[\0\t\n\f\r ]/u.test(value ?? '');
function nameValue(value, fail) {
  if (/#(?![0-9a-f]{2})/iu.test(value) || value.length > 3 * 127 + 1) fail('unavailable');
  const name = value.replace(/#([0-9a-f]{2})/giu, (_, byte) => String.fromCharCode(Number.parseInt(byte, 16)));
  if (name.length > 128) fail('unavailable');
  return name;
}

function reader(source, offset, budget, fail) {
  const tokens = contentTokens(source, offset);
  const queue = [];
  const peek = (index = 0) => {
    while (queue.length <= index) {
      const token = tokens.next().value;
      if (!token) return undefined;
      if (--budget.tokens < 0) fail('size');
      queue.push(token);
    }
    return queue[index];
  };
  return {
    peek,
    take() { const token = peek(); if (token) queue.shift(); return token; },
  };
}

function expect(parser, value, fail) {
  const token = parser.take();
  if (token?.value !== value) fail('unavailable');
  return token;
}

function integer(parser, fail) {
  const token = parser.take()?.value;
  if (!positive(token) || !Number.isSafeInteger(Number(token))) fail('unavailable');
  return Number(token);
}

function readValue(parser, fail, depth = 0) {
  if (depth > maxDepth) fail('size');
  const token = parser.take()?.value;
  if (token === '<<') {
    const dict = new Map();
    while (parser.peek()?.value !== '>>') {
      const name = parser.take()?.value;
      if (!name?.startsWith('/')) fail('unavailable');
      const key = nameValue(name, fail);
      if (dict.has(key)) fail('unavailable');
      dict.set(key, readValue(parser, fail, depth + 1));
    }
    parser.take();
    return dict;
  }
  if (token === '[') {
    const values = [];
    while (parser.peek()?.value !== ']') values.push(readValue(parser, fail, depth + 1));
    parser.take();
    return values;
  }
  if (token?.startsWith('/')) return nameValue(token, fail);
  if (token === 'null') return null;
  if (token === '' || token === 'true' || token === 'false') return token;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(token ?? '') || !Number.isFinite(Number(token))) fail('unavailable');
  if (positive(token) && positive(parser.peek()?.value) && parser.peek(1)?.value === 'R') {
    const number = Number(token);
    const generation = integer(parser, fail);
    parser.take();
    if (number < 1 || number > maxObjectNumber || generation > 65_535) fail('unavailable');
    return { number, generation };
  }
  return Number(token);
}

function readStream(bytes, source, dictionaryValue, start, budget, fail) {
  if (!dictionary(dictionaryValue) || dictionaryValue.has('/F') || dictionaryValue.has('/FFilter') ||
    dictionaryValue.has('/FDecodeParms') || dictionaryValue.get('/DecodeParms') != null) fail('unavailable');
  const length = dictionaryValue.get('/Length');
  const filter = dictionaryValue.get('/Filter');
  if (!Number.isSafeInteger(length) || length < 0 || ![null, undefined, '/FlateDecode'].includes(filter)) fail('unavailable');
  if (source.startsWith('\r\n', start)) start += 2;
  else if (source[start] === '\n') start++;
  else fail('unavailable');
  const end = start + length;
  const tail = /^(?:\r\n|\r|\n)?endstream(?=[\0\t\n\f\r ])/u.exec(source.slice(end, end + 13));
  if (!tail || (!/^[\r\n]/u.test(tail[0]) && !/[\r\n]/u.test(source[end - 1]))) fail('unavailable');
  // Every stream is visited, including cross-reference, compressed objects and other pages.
  const remaining = Math.min(maxDecodedStream, budget.decoded);
  if (length > remaining || remaining <= 0) fail('size');
  let data = bytes.subarray(start, end);
  if (filter === '/FlateDecode') {
    try {
      const decoded = inflateSync(data, { maxOutputLength: remaining, info: true });
      if (decoded.engine.bytesWritten !== length) fail('unavailable');
      data = decoded.buffer;
    } catch (error) { fail(error?.code === 'ERR_BUFFER_TOO_LARGE' ? 'size' : 'unavailable'); }
  }
  budget.decoded -= data.length;
  return { data, end: end + tail[0].length };
}

function compressedObjects(object, entries, budget, fail) {
  const first = object.value.get('/First');
  const count = object.value.get('/N');
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(first) ||
      first < 1 || first >= object.data.length) fail('unavailable');
  if (count > maxObjects) fail('size');
  const source = Buffer.from(object.data.buffer, object.data.byteOffset, object.data.byteLength).toString('latin1');
  const header = reader(source.slice(0, first), 0, budget, fail);
  const indexes = [];
  for (let index = 0; index < count; index++) {
    const number = integer(header, fail);
    const at = integer(header, fail) + first;
    if (number < 1 || number > maxObjectNumber || at >= source.length ||
      (index === 0 ? at !== first : at <= indexes.at(-1).at)) fail('unavailable');
    indexes.push({ number, at });
  }
  if (header.peek() || !whitespace(source[first - 1])) fail('unavailable');
  for (const [index, { number, at }] of indexes.entries()) {
    const entry = entries.get(number);
    if (entry?.type !== 2 || entry.owner !== object.number || entry.index !== index || entry.object) fail('unavailable');
    const parser = reader(source.slice(at, indexes[index + 1]?.at), 0, budget, fail);
    const value = readValue(parser, fail);
    // Compressed objects cannot be streams, including malformed nested filter pipelines.
    if (parser.peek()) fail('unavailable');
    entry.object = { number, generation: 0, value };
  }
}

function putEntry(entries, number, entry, fail) {
  if (number < 0 || number > maxObjectNumber || entries.has(number)) fail('unavailable');
  entries.set(number, entry);
}

function classicEntries(parser, entries, fail) {
  while (parser.peek()?.value !== 'trailer') {
    const start = integer(parser, fail);
    const count = integer(parser, fail);
    if (count < 1 || start + count > maxObjectNumber + 1) fail('size');
    for (let number = start; number < start + count; number++) {
      const at = integer(parser, fail);
      const generation = integer(parser, fail);
      const state = parser.take()?.value;
      if (generation > 65_535 || !['n', 'f'].includes(state)) fail('unavailable');
      putEntry(entries, number, { type: state === 'n' ? 1 : 0, at, generation }, fail);
    }
  }
  parser.take();
  return readValue(parser, fail);
}

function streamEntries(object, entries, fail) {
  const dictionaryValue = object.value;
  const widths = dictionaryValue.get('/W');
  const span = dictionaryValue.get('/Index') ?? [0, dictionaryValue.get('/Size')];
  if (!Array.isArray(widths) || widths.length !== 3 ||
      !widths.every(width => Number.isInteger(width) && width >= 0 && width <= 4) ||
      widths[1] === 0 || !Array.isArray(span) || span.length % 2 !== 0 || !span.length) fail('unavailable');
  let offset = 0;
  const field = (width, fallback = 0) => {
    if (!width) return fallback;
    let result = 0;
    for (let byte = 0; byte < width; byte++) {
      if (offset >= object.data.length) fail('unavailable');
      result = result * 256 + object.data[offset++];
    }
    return result;
  };
  for (let index = 0; index < span.length; index += 2) {
    const start = span[index];
    const count = span[index + 1];
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(count) || count < 1) fail('unavailable');
    if (start + count > maxObjectNumber + 1) fail('size');
    for (let number = start; number < start + count; number++) {
      const type = field(widths[0], 1);
      const second = field(widths[1]);
      const third = field(widths[2]);
      if (![0, 1, 2].includes(type) || second > 0x7fff_ffff || third > 65_535) fail('unavailable');
      putEntry(entries, number, type === 2 ? { type, owner: second, index: third } :
        { type, at: second, generation: third }, fail);
    }
  }
  if (offset !== object.data.length) fail('unavailable');
  return dictionaryValue;
}

function crossReferences(bytes, fail) {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/u.test(source)) fail('unavailable');
  const eof = /(?:\r\n|\r|\n)startxref[\t ]*(?:\r\n|\r|\n)(\d+)[\t ]*(?:\r\n|\r|\n)%%EOF[\0\t\n\f\r ]*$/u.exec(source);
  if (!eof) fail('unavailable');
  const xrefAt = Number(eof[1]);
  const budget = { tokens: maxTokens, decoded: maxDecodedPdf };
  const direct = new Map();
  let parser = reader(source, 0, budget, fail);
  while (parser.peek() && !['xref', 'startxref'].includes(parser.peek().value)) {
    const at = parser.peek().at;
    const number = integer(parser, fail);
    const generation = integer(parser, fail);
    if (direct.size >= maxObjects) fail('size');
    if (number < 1 || number > maxObjectNumber || generation > 65_535 || direct.has(number)) fail('unavailable');
    expect(parser, 'obj', fail);
    const value = readValue(parser, fail);
    if (dictionary(value) && value.has('/Linearized')) fail('unavailable');
    const object = { number, generation, at, value };
    if (parser.peek()?.value === 'stream') {
      const stream = readStream(bytes, source, value, parser.take().end, budget, fail);
      object.data = stream.data;
      parser = reader(source, stream.end, budget, fail);
    }
    expect(parser, 'endobj', fail);
    direct.set(number, object);
  }
  const entries = new Map();
  let trailer;
  if (parser.peek()?.value === 'xref') {
    if (parser.take().at !== xrefAt) fail('unavailable');
    trailer = classicEntries(parser, entries, fail);
  } else {
    const object = [...direct.values()].at(-1);
    if (object?.at !== xrefAt || !object?.data || object.value.get('/Type') !== '/XRef') fail('unavailable');
    trailer = streamEntries(object, entries, fail);
  }
  if (expect(parser, 'startxref', fail).at !== eof.index + (eof[0].startsWith('\r\n') ? 2 : 1) ||
      integer(parser, fail) !== xrefAt || parser.peek()) fail('unavailable');
  if (!dictionary(trailer) || ['/Prev', '/XRefStm', '/Encrypt'].some(key => trailer.has(key))) fail('unavailable');
  const size = trailer.get('/Size');
  if (!Number.isInteger(size) || size < 1 || entries.get(0)?.type !== 0) fail('unavailable');
  if (size > maxObjectNumber + 1 || entries.size > maxObjects + 1) fail('size');
  if ([...entries.keys()].some(number => number >= size)) fail('unavailable');
  for (const object of direct.values()) {
    const entry = entries.get(object.number);
    if (entry?.type !== 1 || entry.at !== object.at || entry.generation !== object.generation) fail('unavailable');
    entry.object = object;
  }
  for (const object of direct.values()) {
    if (object.data && object.value.get('/Type') === '/ObjStm') compressedObjects(object, entries, budget, fail);
  }
  if ([...entries.values()].some(entry => entry.type !== 0 && !entry.object)) fail('unavailable');
  return { entries, root: trailer.get('/Root') };
}

const standardFont = /^\/(?:Courier(?:-Bold(?:Oblique)?|-Oblique)?|Helvetica(?:-Bold(?:Oblique)?|-Oblique)?|Times-(?:Roman|Bold(?:Italic)?|Italic))$/u;
const textNumbers = new Map([
  ['q', 0], ['Q', 0], ['cm', 6], ['BT', 0], ['ET', 0], ['Tc', 1], ['Tw', 1], ['Tz', 1], ['TL', 1],
  ['Tr', 1], ['Ts', 1], ['Td', 2], ['TD', 2], ['Tm', 6], ['T*', 0], ['g', 1], ['rg', 3], ['k', 4],
]);
const contentNumber = value => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value ?? '') && Math.abs(Number(value)) <= 16_384;

const texTextOperations = new Set(['BT', 'ET', 'Tf', 'Td', 'TJ']);
const maxTexFonts = 8;

function supportedOperands(op, operands) {
  const numbers = textNumbers.get(op);
  if (numbers !== undefined) return operands.length === numbers && operands.every(contentNumber);
  if (op === 'Tf') return operands.length === 2 && operands[0].startsWith('/') && contentNumber(operands[1]);
  if (op === "'" || op === 'Tj') return operands.length === 1 && operands[0] === '';
  if (op === '"') return operands.length === 3 && operands.slice(0, 2).every(contentNumber) && operands[2] === '';
  if (op !== 'TJ') return false;
  return operands[0] === '[' && operands.at(-1) === ']' &&
    operands.slice(1, -1).every(value => value === '' || contentNumber(value));
}

function checkPageContent(page, resolve, fail) {
  const contents = page.page.get('/Contents');
  const content = (Array.isArray(contents) && contents.length === 1) ? contents[0] : contents;
  const stream = resolve(content)?.data;
  if (!stream?.length) fail('unavailable');
  if (stream.length > maxPageContent) fail('size');
  const resources = resolve(page.resources)?.value;
  const fonts = dictionary(resources) && resolve(resources.get('/Font'))?.value;
  if (!dictionary(fonts)) fail('unavailable');
  let operations = 0;
  let saves = 0;
  let inText = false;
  let onlyTexOperations = true;
  let texEncoding;
  let fontResource;
  let fontSize;
  let fontOperation;
  let previousRun;
  let texFonts = 0;
  const verifiedFonts = new Map();
  const texRuns = [];
  const source = Buffer.from(stream.buffer, stream.byteOffset, stream.byteLength).toString('latin1');
  for (const { value, operands: tokens } of contentOperations(source)) {
    const operands = tokens.map(token => token.value);
    if (++operations > maxPageOperations) fail('size');
    if (!supportedOperands(value, operands)) fail('unavailable');
    if (value === 'q' && ++saves > maxDepth) fail('size');
    if (value === 'Q' && --saves < 0) fail('unavailable');
    if (value === 'BT' || value === 'ET') {
      if (inText === (value === 'BT')) fail('unavailable');
      inText = !inText;
    } else if (!texTextOperations.has(value) || !inText || (value === 'TJ' && texEncoding === undefined)) {
      onlyTexOperations = false;
    }
    if (value === 'Tr' && Number(operands[0]) !== 0) fail('unavailable');
    if (value === 'TJ' && texEncoding) {
      let glyphs = 0;
      for (const token of tokens) {
        if (token.value === '') glyphs += checkTexGlyphString(source.slice(token.at, token.end), texEncoding, fail);
      }
      if (glyphs) {
        // A single Tf preserves the text matrix. A Td, even with dy=0, may
        // independently position a column that happens to look like a word gap.
        const continues = previousRun?.operation === operations - 2 && fontOperation === operations - 1 &&
          previousRun.resource !== fontResource && previousRun.size === fontSize;
        texRuns.push({ glyphs, size: fontSize, continues });
        previousRun = { operation: operations, resource: fontResource, size: fontSize };
      }
    }
    if (value !== 'Tf') continue;
    const resource = nameValue(operands[0], fail);
    const size = Number(operands[1]);
    if (Math.abs(size) > 128) fail('unavailable');
    if (size <= 0) onlyTexOperations = false;
    if (!verifiedFonts.has(resource)) {
      const font = resolve(fonts.get(resource))?.value;
      if (!dictionary(font)) fail('unavailable');
      if (texCmType1Name.test(font.get('/BaseFont'))) {
        if (++texFonts > maxTexFonts) fail('size');
        verifiedFonts.set(resource, admitTexCmType1Font(font, resolve, fail).encoding);
      } else {
        if (font.get('/Type') !== '/Font' || font.get('/Subtype') !== '/Type1' || !standardFont.test(font.get('/BaseFont')) ||
            [...font.keys()].some(key => !['/Type', '/Subtype', '/BaseFont', '/Name', '/Encoding'].includes(key)) ||
            ![undefined, '/StandardEncoding', '/WinAnsiEncoding', '/MacRomanEncoding'].includes(font.get('/Encoding'))) fail('unavailable');
        verifiedFonts.set(resource, null);
      }
    }
    texEncoding = verifiedFonts.get(resource);
    fontResource = resource;
    fontSize = size;
    fontOperation = operations;
  }
  if (saves || inText || (texFonts && (!onlyTexOperations || texFonts !== fonts.size))) fail('unavailable');
  return texFonts ? texRuns : null;
}

// Admission deliberately covers only one structurally complete revision. PDF.js
// must never be the first decoder of an unbounded input or inline image.
export function admitSavedPdfContainer(bytes, selectedPage, maxPages, fail) {
  const { entries, root } = crossReferences(bytes, fail);
  const resolve = value => {
    if (!reference(value)) return { value };
    const object = entries.get(value.number)?.object;
    if (!object || object.generation !== value.generation) fail('unavailable');
    return object;
  };
  const catalog = resolve(root)?.value;
  if (!reference(root) || !dictionary(catalog) || catalog.get('/Type') !== '/Catalog') fail('unavailable');
  const pages = [];
  const visited = new Set();
  const visit = (ref, parent, resources, depth) => {
    if (depth > maxDepth || visited.size >= maxObjects) fail('size');
    if (!reference(ref) || visited.has(ref.number)) fail('unavailable');
    visited.add(ref.number);
    const page = resolve(ref)?.value;
    if (!dictionary(page)) fail('unavailable');
    const actualParent = page.get('/Parent');
    if (parent && (!reference(actualParent) || actualParent.number !== parent.number ||
        actualParent.generation !== parent.generation)) fail('unavailable');
    const ownResources = page.get('/Resources') ?? resources;
    if (page.get('/Type') === '/Page') {
      if (pages.length >= maxPages) fail('size');
      pages.push({ page, resources: ownResources, ref });
      return;
    }
    const children = page.get('/Kids');
    const count = page.get('/Count');
    if (page.get('/Type') !== '/Pages' || !Array.isArray(children) || !children.length ||
      !Number.isInteger(count) || count < 1 || (!parent && actualParent)) fail('unavailable');
    if (count > maxPages) fail('size');
    const start = pages.length;
    for (const child of children) visit(child, ref, ownResources, depth + 1);
    if (pages.length - start !== count) fail('unavailable');
  };
  visit(catalog.get('/Pages'), null, undefined, 0);
  const selected = pages[selectedPage - 1];
  if (!selected) fail('unavailable');
  const texRuns = checkPageContent(selected, resolve, fail);
  return { pages: pages.length, ref: selected.ref, texRuns };
}
