// Use the same archive writer as the browser with a deterministic opaque RGB canvas.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { archiveWriter } from '../../src/pdf/archive/archive-file.js';
import { vectorSource } from '../../src/pdf/archive/vector.js';

const output = process.argv[2];
const signal = AbortSignal.timeout(30000);
const source = await vectorSource(new Blob([await readFile('public/latex/sample.pdf')]), 1, signal);
const canvas = {
  width: 920, height: 360,
  getContext: () => ({
    getImageData: (x, y, w, h) => ({
      data: Uint8ClampedArray.from({ length: 4 * w * h }, (_, n) => n % 4 === 3 ? 255 : (n + y) % 251),
    }),
  }),
};
for (const kind of ['text', 'image', 'both']) {
  const writer = await archiveWriter(kind === 'image' ? undefined : source);
  if (kind !== 'image') assert.equal(writer.appendVector(0, source.getPage(0).getSize()), true);
  if (kind !== 'text') await writer.append(canvas, { width: 430, height: 180 }, signal);
  const bytes = new Uint8Array(await (await writer.finish(signal)).arrayBuffer());
  await writeFile(join(output, kind + '.pdf'), bytes);
  if (kind === 'both') {
    const invalid = await PDFDocument.load(bytes, { updateMetadata: false });
    invalid.catalog.delete(PDFName.of('Metadata'));
    await writeFile(join(output, 'missing-xmp.pdf'), await invalid.save());
  }
}
