import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PDFDocument, concatTransformationMatrix, degrees, drawObject } from 'pdf-lib';

// The page's rotation and drawing operators determine orientation. A camera's
// EXIF tag must not change the pixels when the existing PDF is compressed.
export async function checkEmbeddedPhotos(page, folder) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  for (let tag = 1; tag <= 8; tag++) {
    const jpeg = await doc.embedJpg(await readFile(join(folder, 'embedded-' + tag + '.jpg')));
    const sheet = doc.addPage([jpeg.width, jpeg.height]);
    sheet.drawImage(jpeg);
    sheet.setRotation(degrees(90 * (tag % 4)));
  }
  const scan = await readFile(join(folder, 'scan.jpg'));
  const ref = doc.context.register(doc.context.stream(deflateSync(scan), {
    Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', Width: 800, Height: 560,
    BitsPerComponent: 8, Filter: ['FlateDecode', 'DCTDecode'],
  }));
  const sheet = doc.addPage([800, 560]);
  sheet.pushOperators(concatTransformationMatrix(800, 0, 0, 560, 0, 0), drawObject(sheet.node.newXObject('Scan', ref)));
  sheet.setRotation(degrees(90));
  const before = await doc.save();
  await writeFile(join(folder, 'original.pdf'), before);
  const { output, stats } = await compressScan(page, before, { quality: 72, edge: 400 });
  await writeFile(join(folder, 'compressed.pdf'), Uint8Array.from(output));
  assert.equal(stats.resampled, 9, 'All eight camera orientations and the wrapped grayscale scan must be resized');
}

export async function compressScan(page, before, options) {
  return page.evaluate(async ({ input, options }) => {
    const { compressPdf } = await import('/src/pdf/compression-client.js');
    const file = new File([Uint8Array.from(atob(input), c => c.charCodeAt(0))], 'scan.pdf');
    const result = await compressPdf(file, options, AbortSignal.timeout(30000), () => {});
    if (!result.compressed) throw new Error('Expected smaller photos, got ' + result.status);
    return { output: Array.from(new Uint8Array(await result.compressed.arrayBuffer())), stats: result.stats, risk: result.detailRisk };
  }, { input: Buffer.from(before).toString('base64'), options });
}
