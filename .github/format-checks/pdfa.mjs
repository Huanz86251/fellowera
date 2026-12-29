// Use the same archive writer as the browser with a deterministic opaque RGB canvas.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { archiveWriter } from '../../src/pdf/archive/archive-file.js';
import { vectorSource } from '../../src/pdf/archive/vector.js';

const output = argv[2];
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
const url = 'https://example.org/report%20index?section=4#table';
for (const kind of ['text', 'image', 'both']) {
  let input = source, saved;
  if (kind === 'both') {
    const URI = PDFHexString.of(Buffer.from(url).toString('hex').replace(/.{13}/gu, '$&\n '));
    const link = source.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [5, 20, 100, 33],
      Border: [0, 0, 0], A: { S: 'URI', URI } });
    source.getPage(0).node.addAnnot(source.context.register(link));
    saved = await source.save();
    input = await vectorSource(new Blob([saved]), 1, signal);
  }
  const writer = await archiveWriter(kind === 'image' ? undefined : input);
  if (kind !== 'image') assert.equal(writer.appendVector(0, input.getPage(0).getSize()), true);
  if (kind !== 'text') await writer.append(canvas, { width: 430, height: 180 }, signal);
  const bytes = new Uint8Array(await (await writer.finish(signal)).arrayBuffer());
  await writeFile(join(output, kind + '.pdf'), bytes);
  if (kind === 'both') {
    const links = execFileSync('pdfinfo', ['-url', join(output, 'both.pdf')], { encoding: 'utf8', timeout: 15000 });
    assert.ok(links.trim().split('\n').some(line => line.trim().split(/\s+/u).at(-1) === url), links);
    for (const [command, options] of [['pdftotext', ['-', '-']], ['pdftoppm', ['-singlefile', '-scale-to', '900', '-']]]) {
      const page = inputBytes => execFileSync(command, ['-f', '1', '-l', '1', ...options],
        { input: inputBytes, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
      const before = page(saved);
      assert.ok(before.length > 100 && before.equals(page(bytes)), command + ' changed on page one');
    }
    console.log('Poppler verified the original web address, searchable text and pixels in the mixed PDF/A copy.');
    const invalid = await PDFDocument.load(bytes, { updateMetadata: false });
    invalid.catalog.delete(PDFName.of('Metadata'));
    await writeFile(join(output, 'missing-xmp.pdf'), await invalid.save());
  }
}
