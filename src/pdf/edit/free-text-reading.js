import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
import { contentText } from '../content-stream.js';
import { appendPdfRevision } from './incremental-revision.js';

const key = PDFName.of;
const rtlWord = /^[\p{Script=Arabic}\p{Script=Hebrew}]+$/u;

// PDFium places the glyphs of a horizontal RTL word from left to right,
// but labels the whole run in logical order. A geometric extractor then
// reverses it twice. Describe painting order with ReversedChars and retain
// the original logical word in Alt and the complete note in Contents.
function markPaintOrder(stream, contents) {
  return stream.replace(/\/Span <<\/ActualText <(FEFF[0-9A-F]{4,4096})>>> BDC(\n[^\n]+\n[^\n]+\nEMC)/gu, (span, hex, paint) => {
    const word = PDFHexString.of(hex).decodeText();
    if (!rtlWord.test(word) || /[^\p{Letter}]/u.test(word) || !contents.includes(word)) return span;
    const physical = [...word].reverse().join('');
    if (physical === word) return span;
    return '/ReversedChars BMC\n/Span <</ActualText ' + PDFHexString.fromText(physical) +
      ' /Alt <' + hex + '>>> BDC' + paint + '\nEMC';
  });
}

export async function markFreeTextReading(bytes, created, signal) {
  if (!created.size) return bytes;
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context } = pdf;
  const edits = new Map();
  for (const [number, text] of created) {
    signal.throwIfAborted();
    const note = context.lookup(PDFRef.of(number));
    if (!(note instanceof PDFDict) || note.lookup(key('Subtype')) !== key('FreeText') ||
        note.lookup(key('Contents'))?.decodeText?.() !== text) continue;
    const ref = note.lookupMaybe(key('AP'), PDFDict)?.get(key('N'));
    const stream = context.lookup(ref);
    if (!(ref instanceof PDFRef) || !(stream instanceof PDFRawStream)) continue;
    const original = contentText([stream], 2 * 1024 * 1024);
    const updated = markPaintOrder(original, text);
    if (updated === original) continue;
    const replacement = context.flateStream(updated);
    for (const [name, value] of stream.dict.entries()) {
      if (!['/Filter', '/Length', '/DecodeParms'].includes(name.toString())) replacement.dict.set(name, value);
    }
    edits.set(ref, replacement);
  }
  return edits.size ? appendPdfRevision(bytes, context, edits) : bytes;
}
