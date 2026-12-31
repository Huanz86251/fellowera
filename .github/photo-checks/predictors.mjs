import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, stdin } from 'node:process';
import { text } from 'node:stream/consumers';
import { PDFDocument, PDFRawStream, concatTransformationMatrix, drawObject } from 'pdf-lib';
import { stampPng } from '../../src/pdf/edit/stamp-png.js';
import { openEmbeddedImages } from '../../src/pdf/embedded-images.js';

const { cases, stamp } = JSON.parse(await text(stdin));
const pdf = await PDFDocument.create({ updateMetadata: false });
function plane(width, height, channels, hex, predictor, layout, mask) {
  const params = pdf.context.obj({ Predictor: predictor, Colors: channels, Columns: width, BitsPerComponent: 8 });
  const dict = pdf.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8,
    ColorSpace: channels === 1 ? 'DeviceGray' : 'DeviceRGB', Filter: 'FlateDecode', DecodeParms: params,
    ...(mask && { SMask: mask }),
  });
  const { context } = pdf;
  const filter = context.obj('Filter');
  const decode = context.obj('DecodeParms');
  if (layout === 'array' || layout === 'array-ref' || layout === 'item-ref' || layout === 'shared') {
    const item = layout === 'item-ref' || layout === 'shared' ? context.register(params) : params;
    const array = context.obj([item]);
    dict.set(filter, context.obj([layout === 'shared' ? context.register(dict.get(filter)) : dict.get(filter)]));
    dict.set(decode, layout === 'array-ref' || layout === 'shared' ? context.register(array) : array);
  } else if (layout === 'endpoints' || layout === 'inverted') {
    const limits = [0, 1].map(value => context.register(context.obj(value)));
    if (layout === 'inverted') limits.reverse();
    const range = context.obj(Array.from({ length: channels * 2 }, (_, i) => limits[i % 2]));
    dict.set(context.obj('Decode'), context.register(range));
  } else if (layout === 'number') {
    const key = context.obj('Predictor');
    params.set(key, context.register(params.get(key)));
  } else if (layout !== 'direct') {
    assert.ok(['ColorSpace', 'Filter', 'DecodeParms'].includes(layout));
    const key = context.obj(layout);
    dict.set(key, context.register(dict.get(key)));
  }
  return pdf.context.register(PDFRawStream.of(dict, Buffer.from(hex, 'hex')));
}

for (const { width, height, channels, color, predictor, alpha, alphaPredictor, layout } of cases) {
  const maskLayout = layout === 'inverted-mask' ? 'inverted' : layout;
  const mask = alpha && plane(width, height, 1, alpha, alphaPredictor, maskLayout);
  const colorLayout = layout === 'inverted-mask' ? 'direct' : layout;
  const ref = plane(width, height, channels, color, predictor, colorLayout, mask);
  const page = pdf.addPage([width, height]);
  page.pushOperators(concatTransformationMatrix(width, 0, 0, height, 0, 0), drawObject(page.node.newXObject('Scan', ref)));
}

const bytes = await pdf.save();
await writeFile(join(argv[2], 'scans.pdf'), bytes);
const source = await openEmbeddedImages({ file: new Blob([bytes]), allowCopy: true });
const results = [];
for (const index of cases.keys()) {
  const page = source.scan(index + 1);
  if (page.status !== 'ready') {
    results.push('scan-' + page.reason);
    continue;
  }
  assert.equal(page.images.length, 1);
  const result = await source.load(page.images[0].id);
  if (result.status === 'ready') await writeFile(join(argv[2], index + '.png'), result.bytes);
  results.push(result.status === 'ready' ? 'ready' : 'load-' + result.reason);
}
// Use the editor's PNG writer. There is no native canvas fallback in this fixture.
const data = new Uint8ClampedArray(await readFile(join(argv[2], 'stamp.rgba')));
const image = await stampPng({ ...stamp, getContext: () => ({ getImageData: () => ({ data }) }) });
await writeFile(join(argv[2], 'stamp.png'), new Uint8Array(await image.arrayBuffer()));
console.log(JSON.stringify(results));
