import { PDFCrossRefSection, PDFCrossRefStream, PDFRef,
  PDFTrailer, PDFTrailerDict } from 'pdf-lib';
import { readPreviousCrossReference } from '../revision-reference.js';

const encoder = new TextEncoder();
const newLine = encoder.encode('\n');
const endObject = encoder.encode('\nendobj\n');
const objectParts = (ref, body) => [encoder.encode(`${ref.objectNumber} ${ref.generationNumber} obj\n`), body, endObject];
const partLength = (part) => part instanceof Uint8Array ? part.length : part.sizeInBytes();
const totalLength = (parts) => parts.reduce((length, part) => length + partLength(part), 0);

export function nextPdfRevisionObjectNumber(bytes, context) {
  return readPreviousCrossReference(bytes, context).size;
}

export function appendPdfRevision(bytes, context, objects) {
  const { previous, offsetOrigin, stream, size } = readPreviousCrossReference(bytes, context);
  const parts = [bytes, newLine];
  const entries = [];
  // Every written offset uses the same origin as the earlier sections in the chain.
  let crossRefOffset = bytes.length + newLine.length - offsetOrigin;
  for (const [ref, object] of [...objects].sort(([first], [second]) => first.objectNumber - second.objectNumber)) {
    entries.push([ref, crossRefOffset]);
    const record = objectParts(ref, object);
    parts.push(...record);
    crossRefOffset += totalLength(record);
  }
  const trailer = context.obj({ ...context.trailerInfo, Size: stream ? size + 1 : size, Prev: previous });
  if (stream) {
    const streamRef = PDFRef.of(size);
    const section = PDFCrossRefStream.create(trailer);
    for (const [ref, offset] of entries) section.addUncompressedEntry(ref, offset);
    section.addUncompressedEntry(streamRef, crossRefOffset);
    parts.push(...objectParts(streamRef, section));
  } else {
    const section = PDFCrossRefSection.createEmpty();
    for (const [ref, offset] of entries) section.addEntry(ref, offset);
    parts.push(section, PDFTrailerDict.of(trailer), newLine);
  }
  parts.push(PDFTrailer.forLastCrossRefSectionOffset(crossRefOffset), newLine);

  const output = new Uint8Array(totalLength(parts));
  let offset = 0;
  for (const part of parts) {
    if (part instanceof Uint8Array) {
      output.set(part, offset);
      offset += part.length;
    } else offset += part.copyBytesInto(output, offset);
  }
  return output;
}
