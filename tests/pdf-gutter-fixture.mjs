import { PDFDocument, PDFName, StandardFonts, degrees, rgb, setTextRenderingMode } from 'pdf-lib';
import { appendPageObjects } from '../src/pdf/page-objects.js';

export function gutterRaster(kind, position = 58, width = 620, height = 410) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const seam = position / 100;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / width, v = y / height, offset = (y * width + x) * 4;
      const grain = (x * 121 + y * 83) % 11 - 5;
      const backing = 244 + grain + Math.round((u - .5) * 9);
      let tone = backing;
      if (kind === 'spine') tone -= Math.round(108 * Math.exp(-(((u - seam) / .024) ** 2)));
      const pair = u > .12 && u < seam - .039 || u > seam + .039 && u < .9;
      const panels = u > .09 && u < .30 || u > .37 && u < .63 || u > .70 && u < .91;
      if ((kind === 'ambiguous' ? panels : pair) && v > .07 && v < .92 && y % 18 < 5 && (x * 13 + Math.floor(y / 18) * 21) % 59 < 45) {
        tone *= .25;
      }
      if (kind === 'artwork') {
        const shade = Math.round(38 * Math.sin(u * 14 + v * 25));
        rgba.set([112 + shade, 160 + grain, 217 - shade, 255], offset);
      } else if (kind === 'crossing' && v > .24 && v < .60 && Math.abs(u - seam) < .25) {
        rgba.set([166, 58 + grain, 54, 255], offset);
      } else rgba.set([tone, tone, tone, 255], offset);
    }
  }
  return { rgba, width, height, axis: 'vertical' };
}

export function transposeRaster({ rgba, width, height }) {
  const flipped = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = (y * width + x) * 4;
    flipped.set(rgba.subarray(from, from + 4), (x * height + y) * 4);
  }
  return { rgba: flipped, width: height, height: width, axis: 'horizontal' };
}

function drawRaster(pdf, page, sample, matrix) {
  const { rgba, width, height } = sample;
  const pixels = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; j < pixels.length; i += 4, j += 3) pixels.set(rgba.subarray(i, i + 3), j);
  const image = pdf.context.register(pdf.context.flateStream(pixels, { Type: 'XObject', Subtype: 'Image', Width: width,
    Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  appendPageObjects(page, [{ ref: image, matrix, prefix: 'BookScan' }]);
}

export async function gutterSpreadPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cover = pdf.addPage([352, 480]);
  cover.drawText('Scanned book cover', { x: 32, y: 398, size: 24, font });
  const words = pdf.addPage([720, 480]);
  words.drawRectangle({ x: 0, y: 0, width: 720, height: 480, color: rgb(.97, .96, .94) });
  const edge = 720 * .46;
  for (let line = 1; line <= 14; line++) {
    const left = 'Larch specimen ' + String(line).padStart(2, '0');
    const right = 'Spruce sample ' + String(line).padStart(2, '0');
    const y = 444 - line * 27;
    words.drawText(left, { x: edge - 16 - font.widthOfTextAtSize(left, 18), y, size: 18, font });
    words.drawText(right, { x: edge + 13, y, size: 18, font });
  }
  const scanned = pdf.addPage([500, 744]);
  scanned.setRotation(degrees(90));
  scanned.setCropBox(17, 12, 466, 708);
  scanned.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.25));
  drawRaster(pdf, scanned, gutterRaster('spine'), [0, 708, -466, 0, 483, 12]);
  scanned.pushOperators(setTextRenderingMode(3));
  scanned.drawText('Typed OCR left', { x: 308, y: 105, rotate: degrees(90), size: 17, font });
  scanned.drawText('Typed OCR right', { x: 308, y: 489, rotate: degrees(90), size: 17, font });
  const art = pdf.addPage([720, 480]);
  drawRaster(pdf, art, gutterRaster('artwork'), [720, 0, 0, 480, 0, 0]);
  const refs = pdf.context;
  cover.node.addAnnot(refs.register(refs.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, 330, 200, 364],
    Dest: [scanned.ref, PDFName.of('XYZ'), 308, 489, 1.35] })));
  return pdf.save();
}
