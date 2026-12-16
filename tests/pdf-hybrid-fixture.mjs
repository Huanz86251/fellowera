import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { degrees, PDFCrossRefSection, PDFCrossRefStream, PDFDocument, PDFName, PDFObjectStream,
  PDFRef, PDFString, PDFTrailer, PDFTrailerDict } from 'pdf-lib';
import { editablePdf } from './pdf-fixture.mjs';

const name = PDFName.of;
export const hybridLink = 'https://example.invalid/retained-reference';

function encodeSupplement(bytes, supplement, primary, filter) {
  const latin = bytes.toString('latin1');
  const begin = latin.indexOf('\nstream\n', supplement) + 8;
  const header = latin.slice(supplement, begin);
  const length = Number(/\/Length (\d+)/u.exec(header)[1]);
  const columns = /\/W \[ ([\d ]+) \]/u.exec(header)[1].split(' ').map(Number).reduce((sum, width) => sum + width, 0);
  const predictor = `<< /Predictor 12 /Columns ${columns} >>`;
  const entries = {
    array: '[/FlateDecode]',
    'array-null': '[/FlateDecode]\n/DecodeParms [null]',
    'array-up': `[/FlateDecode]\n/DecodeParms [${predictor}]`,
    'array-direct-up': `[/FlateDecode]\n/DecodeParms ${predictor}`,
    'name-up': `/FlateDecode\n/DecodeParms ${predictor}`,
    'array-extra-params': '[/FlateDecode]\n/DecodeParms [null null]',
    'hex-and-flate': '[/ASCIIHexDecode /FlateDecode]\n/DecodeParms [null null]',
    unknown: '[/UnknownFilter]',
  };
  assert.ok(Object.hasOwn(entries, filter));
  let data = bytes.subarray(begin, begin + length);
  if (filter.endsWith('-up')) {
    const decoded = inflateSync(data);
    assert.equal(decoded.length % columns, 0);
    const predicted = Buffer.alloc(decoded.length / columns * (columns + 1));
    for (let row = 0; row < decoded.length / columns; row++) {
      const encoded = row * (columns + 1), source = row * columns;
      predicted[encoded] = 2;
      for (let column = 0; column < columns; column++) {
        predicted[encoded + 1 + column] = decoded[source + column] - (row ? decoded[source + column - columns] : 0);
      }
    }
    data = deflateSync(predicted);
  } else if (filter === 'hex-and-flate') data = Buffer.from(data.toString('hex') + '>');
  const dict = header.replace('/Filter /FlateDecode', '/Filter ' + entries[filter]).replace(`/Length ${length}`, `/Length ${data.length}`);
  const next = primary + dict.length - header.length + data.length - length;
  const footer = latin.slice(primary).replace(/(startxref\s+)\d+/u, (_, prefix) => prefix + next);
  return Buffer.concat([bytes.subarray(0, supplement), Buffer.from(dict, 'latin1'), data,
    bytes.subarray(begin + length, primary), Buffer.from(footer, 'latin1')]);
}

export async function hybridPdf({ free, rotation = 0, filter, destination }) {
  const source = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const stamp = new Date('2026-01-01T12:00:00Z');
  source.setCreationDate(stamp);
  source.setModificationDate(stamp);
  source.setTitle('Save compatibility record');
  const { context } = source;
  const page = source.getPage(0);
  if (rotation) page.setRotation(degrees(rotation));
  const target = destination ? context.register(context.obj({ D: [source.getPage(1).ref, 'XYZ', 44, 215, null] })) : undefined;
  if (destination === 'legacy') source.catalog.set(name('Dests'), context.obj({ Detail: target }));
  // A typed string must still select the tree target when a legacy name has the same spelling.
  if (destination === 'tree') source.catalog.set(name('Dests'), context.obj({ Detail: [page.ref, 'Fit'] }));
  const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref,
    Rect: [22, 278, 136, 298], Border: [0, 0, 0], Contents: PDFString.of('Retained reference'),
    A: destination ? { S: 'GoTo', D: destination === 'tree' ? PDFString.of('Detail') : name('Detail') } :
      { S: 'URI', URI: PDFString.of(hybridLink) } }));
  page.node.addAnnot(link);
  await source.attach(Uint8Array.from([10, 20, 30, 40]), 'reference.bin', { description: 'Local reference', creationDate: stamp, modificationDate: stamp });
  await source.flush();
  if (destination === 'tree') source.catalog.lookup(name('Names')).set(name('Dests'), context.obj({ Names: [PDFString.of('Detail'), target] }));
  const compressed = target ?? link;

  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = parts[0].length;
  const push = (bytes) => { parts.push(bytes); offset += bytes.byteLength; };
  const append = (ref, object) => {
    const bytes = Buffer.alloc(object.sizeInBytes());
    assert.equal(object.copyBytesInto(bytes, 0), bytes.length);
    push(Buffer.from(String(ref).replace(/ R$/u, ' obj') + '\n'));
    push(bytes);
    push(Buffer.from('\nendobj\n'));
  };
  const table = PDFCrossRefSection.createEmpty();
  table.addDeletedEntry(PDFRef.of(0, 65535), free ? compressed.objectNumber : 0);
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (ref === compressed) { if (free) table.addDeletedEntry(ref, 0); }
    else {
      table.addEntry(ref, offset);
      append(ref, object);
    }
  }
  const packedRef = PDFRef.of(context.largestObjectNumber + 1);
  const streamRef = PDFRef.of(context.largestObjectNumber + 2);
  const pack = PDFObjectStream.withContextAndObjects(context, [[compressed, context.lookup(compressed)]]);
  table.addEntry(packedRef, offset);
  append(packedRef, pack);
  const supplement = offset;
  const tail = { ...context.trailerInfo, Size: streamRef.objectNumber + 1 };
  const crossRef = PDFCrossRefStream.create(context.obj(tail));
  crossRef.addCompressedEntry(compressed, packedRef, 0);
  crossRef.addUncompressedEntry(streamRef, supplement);
  table.addEntry(streamRef, supplement);
  append(streamRef, crossRef);
  const primary = offset;
  push(Buffer.from(table.toString()));
  push(Buffer.from(PDFTrailerDict.of(context.obj({ ...tail, XRefStm: supplement })).toString() + '\n'));
  push(Buffer.from(PDFTrailer.forLastCrossRefSectionOffset(primary).toString() + '\n'));
  const bytes = Buffer.concat(parts);
  return filter ? encodeSupplement(bytes, supplement, primary, filter) : bytes;
}
