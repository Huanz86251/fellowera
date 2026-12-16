import { PDFArray, PDFContext, PDFDict, PDFHexString, PDFName, PDFNumber, PDFObjectParser, PDFRef, PDFString } from 'pdf-lib';
import { inflateBounded, readRaster } from './compression-images.js';
import { pdfTreePairs } from './pdf-object-graph.js';
import { isEmbeddedFile } from './privacy-structure.js';
import { terminalPdfFooter, terminalPdfTailLimit } from './terminal-pdf-footer.js';

const decoder = new TextDecoder('latin1');
const encoder = new TextEncoder();
const terminalMarker = encoder.encode('startxref');
const utf8Bom = Uint8Array.of(0xef, 0xbb, 0xbf);
const trailerKeys = new Set(['Size', 'Root', 'Info', 'ID']);
const revisionTrailerKeys = new Set([...trailerKeys, 'Prev']);
const streamKeys = new Set([...trailerKeys, 'Type', 'Length', 'Filter', 'W', 'Index', 'DecodeParms']);
const revisionStreamKeys = new Set([...streamKeys, 'Prev']);
const upKeys = new Set(['Predictor', 'Columns', 'Colors', 'BitsPerComponent']);
const streamDictionaryLimit = 2048;
const streamEntryLimit = 65536;
const classicLiveEntry = /^(\d{10}) (\d{5}) n ?$/u;
const name = PDFName.of;
const embeddedFilePlatforms = ['UF', 'F', 'Unix', 'Mac', 'DOS'].map(name);

function nextTerminalMarker(bytes, from = 0) {
  for (let offset = bytes.indexOf(terminalMarker[0], from); offset >= 0; offset = bytes.indexOf(terminalMarker[0], offset + 1)) {
    if (bytes[offset + 1] === terminalMarker[1] && terminalMarker.every((byte, index) => bytes[offset + index] === byte)) return offset;
  }
  return -1;
}

function matchingObjectHeader(bytes, offset, number, generation) {
  const header = /^(\d+)[\t ]+(\d+)[\t ]+obj(?=[\0\t\n\f\r <])/u.exec(decoder.decode(bytes.subarray(offset, offset + 48)));
  return header && Number(header[1]) === number && Number(header[2]) === generation ? header[0] : null;
}

function classicEntries(bytes, tableOffset, rows, collect) {
  if (!/^0000000000 65535 f ?$/u.test(rows[0])) return null;
  const generations = [65535];
  const objects = collect ? [] : undefined;
  for (let number = 1; number < rows.length; number++) {
    const entry = classicLiveEntry.exec(rows[number]);
    if (!entry) return null;
    const offset = Number(entry[1]);
    const generation = Number(entry[2]);
    if (offset <= 0 || offset >= tableOffset) return null;
    if (!matchingObjectHeader(bytes, offset, number, generation)) return null;
    generations.push(generation);
    objects?.push({ offset, number, generation });
  }
  return { generations, objects };
}

function readClassicTrailer(trailerText, allowedKeys = trailerKeys) {
  const packet = /^trailer\s+(<<[\s\S]*>>\s*)$/u.exec(trailerText)?.[1];
  if (!packet) return null;
  try {
    const parser = PDFObjectParser.forBytes(encoder.encode(packet), PDFContext.create());
    const trailer = parser.parseObject();
    return trailer instanceof PDFDict && parser.bytes.done() && trailer.keys().every((key) => allowedKeys.has(key.decodeText())) ? trailer : null;
  } catch { return null; }
}

function classicReference(bytes, start, before, validOffset, collect) {
  const tables = [...before.matchAll(/^xref\r?\n0 ([1-9]\d*)\r?\n/gmu)];
  const table = tables.pop();
  if (!table || tables.length && !collect) return null;
  const offset = start + table.index;
  if (!validOffset(offset)) return null;
  const count = Number(table[1]);
  const lines = before.slice(table.index + table[0].length).split(/\r?\n/u);
  if (count < 2 || count >= lines.length) return null;
  const entries = classicEntries(bytes, offset, lines.slice(0, count), collect);
  const trailer = entries && readClassicTrailer(lines.slice(count).join('\n').trim());
  const root = trailer?.get(name('Root'));
  if (integer(trailer?.get(name('Size'))) !== count || !(root instanceof PDFRef) ||
      root.objectNumber < 1 || entries.generations[root.objectNumber] !== root.generationNumber) return null;
  const priorTableHeaders = tables.map((header) => ({ start: start + header.index, end: start + header.index + header[0].length }));
  return { offset, objects: entries.objects, priorTableHeaders, trailer };
}

const integer = (value) => value instanceof PDFNumber && Number.isSafeInteger(value.asNumber()) ? value.asNumber() : NaN;
const integers = (value) => value instanceof PDFArray ? value.asArray().map(integer) : [];

function indexedPage(bytes, { offset, number, generation }, end) {
  if (end <= offset || end - offset > terminalPdfTailLimit) return null;
  const header = matchingObjectHeader(bytes, offset, number, generation);
  if (!header) return null;
  const body = bytes.subarray(offset + header.length, end);
  try {
    const parser = PDFObjectParser.forBytes(body, PDFContext.create());
    const page = parser.parseObject();
    return page instanceof PDFDict && page.get(name('Type')) === name('Page') &&
      /^\s*endobj[\t\r\n ]*$/u.test(decoder.decode(body.subarray(parser.bytes.offset()))) ? page : null;
  } catch { return null; }
}

function onlyPageRotation(before, after) {
  if (!before || !after) return false;
  const rotate = name('Rotate');
  const oldAngle = before.get(rotate)?.toString();
  const newAngle = after.get(rotate);
  return [0, 90, 180, 270].includes(integer(newAngle)) && newAngle.toString() !== oldAngle &&
    [...new Set([...before.keys(), ...after.keys()])].every((key) =>
      key === rotate || before.get(key, true)?.toString() === after.get(key, true)?.toString());
}

function previousRevisionFooter(bytes, start, before, first) {
  if (first < start || !/^%PDF-\d\.\d\b/u.test(decoder.decode(bytes.subarray(0, 9))) ||
      nextTerminalMarker(bytes, first + terminalMarker.length) !== start + before.length) return null;
  const end = before.indexOf('%%EOF', first - start);
  if (end < 0) return null;
  const priorEnd = end + '%%EOF'.length;
  const prior = terminalPdfFooter(before.slice(0, priorEnd));
  return prior?.marker === first - start ? { ...prior, end: priorEnd } : null;
}

function classicRotationReference(bytes, start, before, prior, validOffset) {
  const priorEnd = prior.end;
  const previous = classicReference(bytes, start, before.slice(0, prior.marker), (offset) => offset === prior.offset, true);
  if (!previous || previous.priorTableHeaders.length) return null;

  const appended = before.slice(priorEnd);
  const tables = [...appended.matchAll(/^xref\r?\n/gmu)];
  if (tables.length !== 1) return null;
  const [table] = tables;
  const offset = start + priorEnd + table.index;
  if (!validOffset(offset)) return null;
  const body = appended.slice(table.index + table[0].length);
  const trailerIndex = body.search(/^trailer\s/mu);
  if (trailerIndex < 0) return null;
  const trailer = readClassicTrailer(body.slice(trailerIndex).trim(), revisionTrailerKeys);
  if (integer(trailer?.get(name('Prev'))) !== prior.offset || [...trailerKeys].some((key) =>
    trailer.get(name(key), true)?.toString() !== previous.trailer.get(name(key), true)?.toString())) return null;

  const originals = previous.objects.sort((left, right) => left.offset - right.offset);
  const spans = new Map(originals.map((entry, index) => [entry.number, { ...entry, end: originals[index + 1]?.offset ?? prior.offset }]));
  const lines = body.slice(0, trailerIndex).trimEnd().split(/\r?\n/u);
  const revised = new Map();
  for (let index = 0; index < lines.length;) {
    const section = /^([1-9]\d*) ([1-9]\d*)$/u.exec(lines[index++]);
    if (!section) return null;
    const [number, count] = section.slice(1).map(Number);
    if (!Number.isSafeInteger(number) || count > lines.length - index) return null;
    for (let row = 0; row < count; row++) {
      const entry = classicLiveEntry.exec(lines[index++]);
      const current = number + row;
      const priorEntry = spans.get(current);
      if (!entry || !priorEntry || revised.has(current)) return null;
      const position = Number(entry[1]);
      const generation = Number(entry[2]);
      if (generation !== priorEntry.generation || position < start + priorEnd || position >= offset) return null;
      revised.set(current, { number: current, generation, offset: position });
    }
  }
  const ordered = [...revised.values()].sort((left, right) => left.offset - right.offset);
  if (!ordered.length || !/^\s*$/u.test(before.slice(priorEnd, ordered[0].offset - start))) return null;
  for (const [index, entry] of ordered.entries()) {
    const original = spans.get(entry.number);
    const oldPage = indexedPage(bytes, original, original.end);
    const revisedPage = indexedPage(bytes, entry, ordered[index + 1]?.offset ?? offset);
    if (!onlyPageRotation(oldPage, revisedPage)) return null;
  }
  return { offset };
}

function pngUpParameters(parameters, columns) {
  if (!(parameters instanceof PDFDict) || !parameters.keys().every((key) => upKeys.has(key.decodeText())) ||
      integer(parameters.get(name('Predictor'))) !== 12 || integer(parameters.get(name('Columns'))) !== columns) return false;
  const colors = parameters.get(name('Colors'), true);
  const bits = parameters.get(name('BitsPerComponent'), true);
  return (colors === undefined || integer(colors) === 1) && (bits === undefined || integer(bits) === 8);
}

function streamDictionary(bytes, number, previous) {
  try {
    const parser = PDFObjectParser.forBytes(bytes, PDFContext.create());
    const dictionary = parser.parseObject();
    const keys = previous ? revisionStreamKeys : streamKeys;
    if (!(dictionary instanceof PDFDict) || !parser.bytes.done() ||
        !dictionary.keys().every((key) => keys.has(key.decodeText())) || dictionary.get(name('Type')) !== name('XRef')) return null;
    const size = integer(dictionary.get(name('Size')));
    const length = integer(dictionary.get(name('Length')));
    const width = integers(dictionary.get(name('W')));
    const index = dictionary.has(name('Index')) ? integers(dictionary.get(name('Index'))) : [0, size];
    const filter = dictionary.get(name('Filter'));
    const parameters = dictionary.get(name('DecodeParms'), true);
    const root = dictionary.get(name('Root'));
    const info = dictionary.get(name('Info'));
    const id = dictionary.get(name('ID'));
    const validIndex = previous
      ? index.length === 6 && index[0] === 0 && index[1] === 1 && index[2] > 0 && index[2] < previous.size &&
        index[2] !== previous.number && index[3] === 1 && index[4] === number && index[5] === 1 &&
        number === previous.size && size === previous.size + 1 && integer(dictionary.get(name('Prev'))) === previous.offset
      : index.length === 2 && index[0] === 0 && index[1] === size;
    const validRef = (ref) => ref instanceof PDFRef && ref.objectNumber > 0 &&
      ref.objectNumber < size && ref.objectNumber !== number && ref.generationNumber < 65535;
    if (!(size >= 2 && size <= streamEntryLimit && number < size && length > 0) ||
        !validIndex ||
        width.length !== 3 || width[0] !== 1 || !(width[1] >= 1 && width[1] <= 4 && width[2] >= 0 && width[2] <= 2) ||
        filter !== undefined && filter !== name('FlateDecode') || !validRef(root) || info !== undefined && !validRef(info) ||
        id !== undefined && (!(id instanceof PDFArray) || id.size() !== 2 ||
          !id.asArray().every((value) => value instanceof PDFHexString || value instanceof PDFString))) return null;
    const pngUp = parameters !== undefined;
    if (pngUp && (filter !== name('FlateDecode') || !pngUpParameters(parameters, width[0] + width[1] + width[2]))) return null;
    return { size, length, width, index, filter, pngUp, dictionary };
  } catch { return null; }
}

function readField(rows, offset, width) {
  let value = 0;
  for (let index = 0; index < width; index++) value = value * 256 + rows[offset + index];
  return value;
}

function streamEntries(bytes, offset, number, [typeWidth, offsetWidth, generationWidth], rows, collect) {
  const rowWidth = typeWidth + offsetWidth + generationWidth;
  const self = number * rowWidth;
  if (rows[0] !== 0 || rows[self] !== 1 || readField(rows, self + typeWidth, offsetWidth) !== offset ||
      readField(rows, self + typeWidth + offsetWidth, generationWidth) !== 0) return null;
  const objects = collect ? [] : undefined;
  for (let row = rowWidth; row < rows.length; row += rowWidth) {
    const type = rows[row];
    if (type === 0 || row === self) continue;
    const target = readField(rows, row + typeWidth, offsetWidth);
    const generation = readField(rows, row + typeWidth + offsetWidth, generationWidth);
    const objectNumber = row / rowWidth;
    if (type === 1 && target > 0 && target < offset && matchingObjectHeader(bytes, target, objectNumber, generation)) {
      objects?.push({ offset: target, number: objectNumber, generation });
      continue;
    }
    if (type === 2 && target > 0 && target * rowWidth < rows.length && target !== number && rows[target * rowWidth] === 1) continue;
    return null;
  }
  return { offset, objects };
}

function hasHybridTrailer(bytes, start, before, streamOffset) {
  for (const marker of before.matchAll(/^trailer[\t \r\n]+(?=<<)/gmu)) {
    const begin = marker.index + marker[0].length;
    const header = /^(<<[\s\S]*?>>)/u.exec(before.slice(begin, begin + streamDictionaryLimit));
    if (!header) continue;
    try {
      const trailer = PDFObjectParser.forBytes(bytes.subarray(start + begin, start + begin + header[0].length), PDFContext.create()).parseObject();
      if (trailer instanceof PDFDict && integer(trailer.get(name('XRefStm'))) === streamOffset) return true;
    } catch { /* An ordinary stream can contain text resembling a trailer. */ }
  }
  return false;
}

async function streamSection(bytes, start, before, validOffset, previous) {
  const terminator = /\r?\nendstream\r?\nendobj[\t \r\n]+$/u.exec(before);
  if (!terminator) return null;
  const candidates = [];
  for (const header of before.matchAll(/^([1-9]\d*)[\t ]+0[\t ]+obj[\t ]*\r?\n/gmu)) {
    const offset = start + header.index;
    if (!validOffset(offset)) continue;
    // The primary stream follows a body object. A preceding classic trailer is a hybrid layout.
    const preceding = before.slice(Math.max(0, header.index - 64), header.index);
    if (!/(?:^|\n)endobj[\t \r\n]+$/u.test(preceding)) continue;
    const begin = header.index + header[0].length;
    const prefix = /^(<<[\s\S]*?>>)[\t \r\n]+stream\r?\n/u.exec(before.slice(begin, begin + streamDictionaryLimit));
    if (!prefix) continue;
    const number = Number(header[1]);
    const parsed = streamDictionary(bytes.subarray(start + begin, start + begin + prefix[1].length), number, previous);
    const data = begin + prefix[0].length;
    if (!parsed || data + parsed.length !== terminator.index) continue;
    candidates.push({ offset, number, parsed, headerIndex: header.index, data: bytes.subarray(start + data, start + terminator.index) });
  }
  if (candidates.length !== 1) return null;
  const [{ offset, number, parsed, headerIndex, data }] = candidates;
  const { size, width, index, filter, pngUp, dictionary } = parsed;
  if (hasHybridTrailer(bytes, start, before.slice(0, headerIndex), offset)) return null;
  const columns = width[0] + width[1] + width[2];
  const stride = columns + (pngUp ? 1 : 0);
  const count = previous ? 3 : size;
  const length = count * stride;
  try {
    const decoded = filter ? await inflateBounded(data, length) : data;
    if (decoded.length !== length) return null;
    if (pngUp) {
      for (let row = 0; row < decoded.length; row += stride) {
        if (decoded[row] !== 2) return null;
      }
    }
    const rows = pngUp ? await readRaster(decoded, columns, count, 1, 12, false) : decoded;
    return { offset, number, dictionary, size, width, index, rows };
  } catch { return null; }
}

async function streamReference(bytes, start, before, validOffset, collect) {
  const section = await streamSection(bytes, start, before, validOffset);
  return section && streamEntries(bytes, section.offset, section.number, section.width, section.rows, collect);
}

function streamEntry({ width: [type, offset, generation], rows }, index) {
  const row = index * (type + offset + generation);
  return [rows[row], readField(rows, row + type, offset), readField(rows, row + type + offset, generation)];
}

async function streamRotationReference(bytes, start, before, prior, reportedOffset, validOffset) {
  const previousEnd = start + prior.end;
  if (reportedOffset < previousEnd) return null;
  const previous = await streamSection(bytes, start, before.slice(0, prior.marker), (offset) => offset === prior.offset);
  if (!previous || !streamEntries(bytes, previous.offset, previous.number, previous.width, previous.rows)) return null;
  const revised = await streamSection(bytes, previousEnd, before.slice(prior.end), validOffset, previous);
  if (!revised || ['Root', 'Info', 'ID'].some((key) =>
    revised.dictionary.get(name(key), true)?.toString() !== previous.dictionary.get(name(key), true)?.toString())) return null;
  const [free, freeTarget, freeGeneration] = streamEntry(revised, 0);
  const [type, offset, generation] = streamEntry(revised, 1);
  const [self, selfOffset, selfGeneration] = streamEntry(revised, 2);
  const number = revised.index[2];
  const [priorType, , priorGeneration] = streamEntry(previous, number);
  if (free !== 0 || freeTarget !== 0 || freeGeneration !== 65535 || type !== 1 || (priorType !== 1 && priorType !== 2) ||
      generation !== (priorType === 1 ? priorGeneration : 0) || self !== 1 || selfOffset !== revised.offset || selfGeneration !== 0 ||
      offset < previousEnd || offset >= revised.offset || !/^[\t\r\n ]*$/u.test(before.slice(prior.end, offset - start))) return null;
  const page = indexedPage(bytes, { offset, number, generation }, revised.offset);
  if (![0, 90, 180, 270].includes(integer(page?.get(name('Rotate'))))) return null;
  return { offset: revised.offset, previousEnd, pageRef: String(PDFRef.of(number, generation)) };
}

function indexedEmbeddedStreams(pdf) {
  const names = pdf.catalog.lookup(name('Names'));
  if (!(names instanceof PDFDict)) return new Map();
  const files = new Map();
  for (const [, raw] of pdfTreePairs(names.lookup(name('EmbeddedFiles')), 'Names', 24_000)) {
    const spec = pdf.context.lookup(raw);
    if (!(spec instanceof PDFDict) || spec.get(name('Type')) !== name('Filespec')) continue;
    const embedded = spec.lookup(name('EF'));
    if (!(embedded instanceof PDFDict)) continue;
    // Match PDF.js's first present platform entry, even when its value is invalid or null.
    const platform = embeddedFilePlatforms.find((key) => embedded.get(key, true) !== undefined);
    const ref = platform && embedded.get(platform, true);
    if (!(ref instanceof PDFRef)) continue;
    const stream = pdf.context.lookup(ref);
    if (isEmbeddedFile(stream)) files.set(ref, stream);
  }
  return files;
}

function embeddedPayload(bytes, offset, limit, stream) {
  const header = decoder.decode(bytes.subarray(offset, Math.min(limit, offset + streamDictionaryLimit)));
  const prefix = /^(\d+[\t ]+\d+[\t ]+obj[\0\t\n\f\r ]+)(<<[\s\S]*?>>)[\t \r\n]+stream\r?\n/u.exec(header);
  if (!prefix) return null;
  const begin = offset + prefix[1].length;
  const parser = PDFObjectParser.forBytes(bytes.subarray(begin, begin + prefix[2].length), PDFContext.create());
  const dictionary = parser.parseObject();
  if (!(dictionary instanceof PDFDict) || !parser.bytes.done() || dictionary.get(name('Type')) !== name('EmbeddedFile') ||
      ['F', 'FFilter', 'FDecodeParms'].some((key) => dictionary.has(name(key)))) return null;
  const length = integer(dictionary.get(name('Length')));
  const start = offset + prefix[0].length;
  const end = start + length;
  if (!(length > 0 && end < limit)) return null;
  const ending = decoder.decode(bytes.subarray(end, Math.min(limit, end + 64)));
  if (!/^\r?\nendstream[\t \r\n]+endobj(?=[\0\t\n\f\r ])/u.test(ending)) return null;
  const contents = stream.getContents();
  if (contents.length !== length || !contents.every((value, index) => bytes[start + index] === value)) return null;
  return { start, end };
}

function onlyEmbeddedMarkers(bytes, first, terminal, reference, pdf) {
  try {
    const streams = indexedEmbeddedStreams(pdf);
    if (!streams.size) return false;
    const objects = reference.objects.sort((a, b) => a.offset - b.offset);
    const tables = reference.priorTableHeaders ?? [];
    let index = -1, payload, marker = first, table = 0;
    for (; marker >= 0 && marker < terminal; marker = nextTerminalMarker(bytes, marker + 1)) {
      if (payload && marker + terminalMarker.length <= payload.end) continue;
      while (objects[index + 1]?.offset <= marker) index++;
      const object = objects[index];
      if (!object) return false;
      const stream = streams.get(PDFRef.of(object.number, object.generation));
      if (!stream) return false;
      payload = embeddedPayload(bytes, object.offset, objects[index + 1]?.offset ?? reference.offset, stream);
      if (!payload || marker < payload.start || marker + terminalMarker.length > payload.end) return false;
      while (tables[table]?.start < payload.end) {
        const header = tables[table++];
        if (header.start < payload.start || header.end > payload.end) return false;
      }
    }
    return marker === terminal && table === tables.length;
  } catch {
    return false;
  }
}

async function terminalCorrection(bytes, reportedOffset, pdf, allowRotation = false) {
  const suffix = bytes.subarray(-terminalPdfTailLimit);
  const start = bytes.length - suffix.length;
  const tail = decoder.decode(suffix);
  const footer = terminalPdfFooter(tail);
  if (!footer || footer.offset !== reportedOffset) return null;
  const marker = start + footer.marker;
  if (reportedOffset >= marker) return null;
  // An earlier marker can belong to a prior host revision or to a stored file.
  const first = nextTerminalMarker(bytes);
  const earlier = first !== marker;
  if (earlier && !pdf) return null;
  const before = tail.slice(0, footer.marker);
  const validOffset = (offset) => offset > 0 && reportedOffset !== offset && String(offset).length === footer.digits.length;
  const prior = earlier && allowRotation && previousRevisionFooter(bytes, start, before, first);
  if (prior) {
    const rotation = classicRotationReference(bytes, start, before, prior, validOffset) ??
      await streamRotationReference(bytes, start, before, prior, reportedOffset, validOffset);
    if (rotation) return { ...rotation, digitsOffset: start + footer.digitsOffset };
  }
  const reference = classicReference(bytes, start, before, validOffset, earlier) ??
    await streamReference(bytes, start, before, validOffset, earlier);
  if (!reference || earlier && !onlyEmbeddedMarkers(bytes, first, marker, reference, pdf)) return null;
  return { offset: reference.offset, digitsOffset: start + footer.digitsOffset };
}

export async function correctTerminalCrossReference(input, reportedOffset, pdf, verifyStreamRotation) {
  const bytes = input instanceof Uint8Array ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  const absolute = await terminalCorrection(bytes, reportedOffset, pdf, true);
  // Reuse the entire positional proof relative to the PDF header after a UTF-8 BOM.
  const afterBom = utf8Bom.every((value, index) => bytes[index] === value) &&
    /^%PDF-\d\.\d\b/u.test(decoder.decode(bytes.subarray(utf8Bom.length, utf8Bom.length + 9)));
  const relative = afterBom ? await terminalCorrection(bytes.subarray(utf8Bom.length), reportedOffset, pdf) : null;
  if (absolute && relative) return null;
  const correction = absolute ?? relative;
  if (!correction) return null;
  const corrected = bytes.slice();
  corrected.set(encoder.encode(String(correction.offset)), correction.digitsOffset + (relative ? utf8Bom.length : 0));
  if (correction.pageRef && !await verifyStreamRotation?.(bytes.subarray(0, correction.previousEnd), corrected, correction.pageRef)) return null;
  return corrected.buffer;
}
