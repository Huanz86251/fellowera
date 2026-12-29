import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream, degrees, rgb } from 'pdf-lib';
import { appendReviewedTextLayer, appendTextLayer, englishOcrTextLayer } from '../../src/pdf/searchable-layer.js';

const layer = { width: 200, height: 100, words: [
  { text: 'Harbor', x: 12, y: 12, width: 60, height: 17, baseline: 25, line: 1 },
  { text: '0017', x: 101, y: 62, width: 42, height: 17, baseline: 75, line: 2 },
] };
const placements = [
  { x: 26, y: 130, sx: 1, sy: 1 },
  { x: 55, y: 100, sx: 1.5, sy: 0.8 },
  { x: 40, y: 125, sx: 1.25, sy: 1.25, rotated: true },
  { x: 60, y: 100, sx: 1.4, sy: 1.6, nested: true },
];

async function sample(mode) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, { x, y, sx, sy, rotated, nested }] of placements.entries()) {
    const page = pdf.addPage([400, 400]);
    const locate = (a, b) => rotated ? [400 - b, a] : [a, b];
    const rotate = degrees(rotated ? 90 : 0);
    page.setRotation(rotate);
    const [labelX, labelY] = locate(20, 355);
    page.drawText('Visible', { x: labelX, y: labelY, font, size: 15, rotate });
    for (const word of layer.words) {
      const [left, bottom] = locate(x + sx * word.x, y + sy * (layer.height - word.baseline));
      page.drawRectangle({ x: left, y: bottom, width: sx * word.width, height: sy * (word.baseline - word.y),
        color: rgb(0.8, 0.88, 0.96), rotate });
    }
    if (mode === 'source') continue;
    // Move only the hidden words in the first negative control.
    const left = x + (mode === 'shifted' ? 16 : 0);
    const corners = [locate(left, y), locate(left + layer.width * sx, y), locate(left, y + layer.height * sy)];
    if (nested) await appendTextLayer(pdf, index + 1, await englishOcrTextLayer(layer), corners);
    else appendReviewedTextLayer(pdf, index + 1, { ...layer, corners }, font);
  }
  return pdf.save();
}

// The second control paints the same glyphs at their correct positions.
async function visibleCopy(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  let changed = 0;
  for (const [ref, stream] of pdf.context.enumerateIndirectObjects()) {
    if (!(stream instanceof PDFRawStream) || stream.dict.get(PDFName.of('Subtype')) !== PDFName.of('Form')) continue;
    const source = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    if (!source.includes('3 Tr')) continue;
    const edited = pdf.context.flateStream(Buffer.from(source.replace('3 Tr', '0 Tr'), 'latin1'));
    for (const [key, value] of stream.dict.entries()) {
      if (!['/Length', '/Filter'].includes(key.toString())) edited.dict.set(key, value);
    }
    pdf.context.assign(ref, edited);
    changed++;
  }
  assert.equal(changed, placements.length);
  return pdf.save();
}

const hidden = await sample('hidden');
await writeFile(join(argv[2], 'source.pdf'), await sample('source'));
await writeFile(join(argv[2], 'hidden.pdf'), hidden);
await writeFile(join(argv[2], 'shifted.pdf'), await sample('shifted'));
await writeFile(join(argv[2], 'visible.pdf'), await visibleCopy(hidden));
