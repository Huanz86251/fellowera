import { PDFArray, PDFContext, PDFCrossRefStream, PDFDict, PDFName, PDFNull, PDFNumber, PDFObjectParser, PDFRawStream,
  PDFRef, PDFTrailer } from 'pdf-lib';
import { readRaster } from './stream-predictors.js';
import { readPreviousCrossReference } from './revision-reference.js';

const decoder = new TextDecoder('latin1');
const encoder = new TextEncoder();
const name = PDFName.of;
const sectionLimit = 2 * 1024 * 1024;
const entryLimit = 65_536;
const revisionLimit = 32;
const supplementName = encoder.encode('/XRefStm');
const endObject = encoder.encode('endobj');

export function mayHaveHybridIndex(bytes) {
  for (let offset = bytes.indexOf(supplementName[0]); offset >= 0; offset = bytes.indexOf(supplementName[0], offset + 1)) {
    if (bytes[offset + 1] === supplementName[1] &&
        supplementName.every((byte, index) => bytes[offset + index] === byte)) return true;
  }
  return false;
}

function number(object) {
  const value = object instanceof PDFNumber ? object.asNumber() : NaN;
  return Number.isSafeInteger(value) && value >= 0 ? value : NaN;
}

function numbers(object) {
  return object instanceof PDFArray ? object.asArray().map(number) : [];
}

function readTable(bytes, offset, end, context) {
  const start = offset + 4;
  const body = decoder.decode(bytes.subarray(start, end));
  const marker = /^trailer[\t\n\r ]+(?=<<)/mu.exec(body);
  if (!marker) return null;
  const trailerStart = start + marker.index + marker[0].length;
  const parser = PDFObjectParser.forBytes(bytes.subarray(trailerStart, end), context);
  const dictionary = parser.parseObject();
  const entries = new Map();
  const lines = body.slice(0, marker.index).trim().split(/\r\n?|\n/u);
  for (let row = 0; row < lines.length;) {
    const range = /^(\d+)[\t ]+(\d+)[\t ]*$/u.exec(lines[row++]);
    if (!range) return null;
    const first = Number(range[1]);
    const count = Number(range[2]);
    if (count < 1 || first + count > entryLimit || count > lines.length - row) return null;
    for (let index = first; index < first + count; index++) {
      const entry = /^(\d{10})[\t ](\d{5})[\t ]([nf])[\t ]*$/u.exec(lines[row++]);
      if (!entry || entries.has(index)) return null;
      entries.set(index, [entry[3] === 'n' ? 1 : 0, Number(entry[1]), Number(entry[2])]);
    }
  }
  return dictionary instanceof PDFDict ? { dictionary, entries, after: trailerStart + parser.bytes.offset() } : null;
}

function readFields(bytes, state, width) {
  let value = 0;
  for (let column = 0; column < width; column++) value = value * 256 + bytes[state.offset++];
  return value;
}

async function readStream(bytes, offset, end, context, signal) {
  if (offset < 1 || offset >= end) return null;
  const header = /^(\d+)[\t ]+\d+[\t ]+obj(?=[\0\t\n\f\r <])/u.exec(decoder.decode(bytes.subarray(offset, offset + 48)));
  if (!header) return null;
  const start = offset + header[0].length;
  const parser = PDFObjectParser.forBytes(bytes.subarray(start, Math.min(end, offset + sectionLimit)), context);
  const stream = parser.parseObject();
  if (!(stream instanceof PDFRawStream) || stream.dict.get(name('Type')) !== name('XRef') ||
      stream.getContents().length !== number(stream.dict.get(name('Length')))) return null;
  const { dict: dictionary } = stream;
  const size = number(dictionary.get(name('Size')));
  const width = numbers(dictionary.get(name('W')));
  const ranges = dictionary.has(name('Index')) ? numbers(dictionary.get(name('Index'))) : [0, size];
  if (size < 1 || !(size <= entryLimit) || width.length !== 3 ||
      !width.every((value, index) => value >= 0 && value <= [1, 4, 4][index]) ||
      !ranges.length || ranges.length % 2 || ranges.some((value) => !(value >= 0 && value <= size))) return null;
  let count = 0;
  let last = 0;
  for (let pair = 0; pair < ranges.length; pair += 2) {
    const [first, length] = [ranges[pair], ranges[pair + 1]];
    if (!length || first < last || first + length > size) return null;
    count += length;
    last = first + length;
  }
  const columns = width.reduce((total, value) => total + value, 0);
  const rawFilter = dictionary.get(name('Filter'));
  const filterArray = rawFilter instanceof PDFArray;
  if (filterArray && rawFilter.size() !== 1) return null;
  const filter = filterArray ? rawFilter.get(0) : rawFilter;
  let parameters = dictionary.get(name('DecodeParms'));
  if (filterArray && parameters !== undefined) {
    if (!(parameters instanceof PDFArray) || parameters.size() !== 1) return null;
    const first = parameters.get(0);
    parameters = first === PDFNull ? undefined : first;
  }
  if (!columns || filter !== undefined && filter !== name('FlateDecode') ||
      parameters !== undefined && (!(parameters instanceof PDFDict) || filter === undefined)) return null;
  const parameter = (key, fallback) => parameters?.has(name(key)) ? number(parameters.get(name(key))) : fallback;
  const predictor = parameter('Predictor', 1);
  if (!(predictor === 1 || predictor >= 10 && predictor <= 15 &&
      parameter('Columns', 1) === columns && parameter('Colors', 1) === 1 && parameter('BitsPerComponent', 8) === 8)) return null;
  const rows = await readRaster(stream.getContents(), columns, count, 1, predictor, Boolean(filter), signal);
  const entries = new Map();
  const state = { offset: 0 };
  for (let pair = 0; pair < ranges.length; pair += 2) {
    const [first, length] = [ranges[pair], ranges[pair + 1]];
    for (let index = first; index < first + length; index++) {
      const type = width[0] ? readFields(rows, state, width[0]) : 1;
      if (type > 2) return null;
      entries.set(index, [type, readFields(rows, state, width[1]), readFields(rows, state, width[2])]);
    }
  }
  return { dictionary, entries, after: start + parser.bytes.offset() };
}

function matchesObjectReference(bytes, number, offset, generation) {
  if (offset <= 0 || offset >= bytes.length || generation >= 65535) return false;
  const header = /^(\d+)[\t ]+(\d+)[\t ]+obj(?=[\0\t\n\f\r <])/u.exec(decoder.decode(bytes.subarray(offset, offset + 48)));
  return header && Number(header[1]) === number && Number(header[2]) === generation;
}

function writeView(bytes, context, entries, trailer, size, origin) {
  const crossRefOffset = bytes.length + 1 - origin;
  const streamRef = PDFRef.of(size);
  const index = PDFCrossRefStream.create(context.obj({ ...trailer, Size: size + 1 }));
  for (const [number, [type, value, third]] of [...entries].sort(([a], [b]) => a - b)) {
    if (number === 0) continue;
    const ref = PDFRef.of(number, type === 2 ? 0 : third);
    if (type === 0) index.addDeletedEntry(ref, value);
    if (type === 1) index.addUncompressedEntry(ref, value);
    if (type === 2) index.addCompressedEntry(ref, PDFRef.of(value), third);
  }
  index.addUncompressedEntry(streamRef, crossRefOffset);
  const header = encoder.encode(`\n${size} 0 obj\n`);
  const footer = encoder.encode(`\nendobj\n${PDFTrailer.forLastCrossRefSectionOffset(crossRefOffset)}\n`);
  const view = new Uint8Array(bytes.length + header.length + index.sizeInBytes() + footer.length);
  view.set(bytes);
  view.set(header, bytes.length);
  const end = bytes.length + header.length + index.copyBytesInto(view, bytes.length + header.length);
  view.set(footer, end);
  return view;
}

function matchesRevisionFooter(bytes, after, end, reported, isTable, context) {
  const parser = PDFObjectParser.forBytes(bytes.subarray(after, end), context);
  parser.skipWhitespaceAndComments();
  if (!isTable && !parser.matchKeyword(endObject)) return false;
  parser.skipWhitespaceAndComments();
  const footer = /^startxref[\t\r\n ]+(\d+)[\t\r\n ]+%%EOF(?=[\t\r\n ]|$)/u
    .exec(decoder.decode(bytes.subarray(after + parser.bytes.offset(), Math.min(end, after + parser.bytes.offset() + 128))));
  return Number(footer?.[1]) === reported;
}

async function primarySections(bytes, snapshot, context, signal) {
  if (snapshot && (!snapshot.chainValid || snapshot.signatures.length ||
      snapshot.revisions.at(-1)?.end !== bytes.length || snapshot.revisions.length > revisionLimit)) return null;
  const { previous: terminal, offsetOrigin: origin } = readPreviousCrossReference(bytes, context);
  const nativeOffsets = snapshot?.revisions.map(({ xrefOffset }) => xrefOffset);
  const snapshotOrigin = nativeOffsets ? nativeOffsets.at(-1) - terminal : 0;
  if (snapshotOrigin !== 0 && snapshotOrigin !== origin) return null;

  const sections = [];
  let limit = bytes.length;
  let reported = terminal;
  while (sections.length < revisionLimit) {
    signal?.throwIfAborted();
    const offset = reported + origin;
    if (!Number.isSafeInteger(offset) || !(reported > 0 && offset < limit) ||
        nativeOffsets && nativeOffsets.at(-1 - sections.length) !== reported + snapshotOrigin) return null;
    const isTable = /^xref(?=[\t\r\n ])/u.test(decoder.decode(bytes.subarray(offset, offset + 5)));
    const end = Math.min(limit, offset + sectionLimit);
    const section = isTable ? readTable(bytes, offset, end, context) : await readStream(bytes, offset, end, context, signal);
    if (!section || section.dictionary.has(name('Encrypt')) ||
        !matchesRevisionFooter(bytes, section.after, end, reported, isTable, context)) return null;
    sections.push({ ...section, offset, isTable });
    const previous = section.dictionary.get(name('Prev'));
    if (previous === undefined) {
      return !nativeOffsets || nativeOffsets.length === sections.length ? { origin, sections: sections.reverse() } : null;
    }
    limit = offset;
    reported = number(previous);
  }
  return null;
}

async function buildView(bytes, snapshot, signal) {
  const context = PDFContext.create();
  const chain = await primarySections(bytes, snapshot, context, signal);
  if (!chain) return null;
  const { origin, sections } = chain;
  const active = new Map();
  const trailer = {};
  let size = 0;
  let hybrid = false;
  for (const { dictionary, entries, isTable, offset } of sections) {
    signal?.throwIfAborted();
    const declared = number(dictionary.get(name('Size')));
    if (!(declared > 0 && declared <= entryLimit)) return null;
    size = Math.max(size, declared);
    for (const key of ['Root', 'Info', 'ID']) {
      const value = dictionary.get(name(key), true);
      if (value !== undefined) trailer[key] = value;
    }
    const supplemental = dictionary.get(name('XRefStm'));
    if (supplemental !== undefined) {
      if (!isTable) return null;
      const stream = await readStream(bytes, number(supplemental) + origin, offset, context, signal);
      if (!stream || stream.dictionary.has(name('Encrypt'))) return null;
      // The supplemental stream takes precedence over placeholders in its own classic table.
      for (const [ref, entry] of stream.entries) entries.set(ref, entry);
      hybrid = true;
    }
    for (const [ref, entry] of entries) active.set(ref, entry);
  }
  if (!hybrid || !(trailer.Root instanceof PDFRef)) return null;
  const root = active.get(trailer.Root.objectNumber);
  if (!(root && (root[0] === 1 && root[2] === trailer.Root.generationNumber ||
      root[0] === 2 && trailer.Root.generationNumber === 0))) return null;
  for (const [ref, entry] of active) {
    const [type, value, generation] = entry;
    if (ref >= size || generation > 65535 || ref === 0 && type !== 0 ||
        type === 1 && !matchesObjectReference(bytes, ref, value + origin, generation)) return null;
    if (type === 2) {
      const container = active.get(value);
      if (!container || container[0] !== 1 || container[2] !== 0 || ref === value) return null;
    }
  }
  // Local tools get one index for the active objects. The uploaded bytes remain intact.
  return writeView(bytes, context, active, trailer, size, origin);
}

export async function prepareHybridWorkingCopy(bytes, snapshot, signal) {
  try {
    return await buildView(bytes, snapshot, signal);
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
