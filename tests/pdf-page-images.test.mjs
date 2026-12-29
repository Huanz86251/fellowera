import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFBool, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { editPageImages } from '../src/pdf/edit/page-images.js';
import { pageImageFixture, replacementPng } from './pdf-image-edit-fixture.mjs';

const inspect = (bytes, pageIndex = 0, change) => editPageImages({ file: new Blob([bytes]), pageIndex, change });
const name = PDFName.of;
const resources = (page) => page.node.Resources().lookup(name('XObject'), PDFDict);
const resourceName = (image) => name(image.resource.slice(1));

test('recognizes an explicit non-mask image and cleans the former resource only where unused', async () => {
  const source = await pageImageFixture();
  const { images: [first] } = await inspect(source);
  const original = await PDFDocument.load(source);
  const originalImage = resources(original.getPage(0)).lookup(resourceName(first), PDFRawStream);
  originalImage.dict.set(name('ImageMask'), PDFBool.False);
  const preview = resources(original.getPage(0)).get(resourceName(first));
  original.getPage(0).node.set(name('Thumb'), preview);
  original.getPage(1).node.set(name('Thumb'), preview);
  const declared = await original.save({ updateFieldAppearances: false });
  const { images: [side] } = await inspect(declared, 1);
  assert.deepEqual(side.pixels, [8, 4]);
  const blob = new Blob([replacementPng], { type: 'image/png' });
  const result = await inspect(declared, 1, { action: 'replace', image: side, blob });
  const written = await PDFDocument.load(result.bytes);
  assert.equal(resources(written.getPage(1)).has(resourceName(side)), false);
  assert.ok(resources(written.getPage(0)).has(resourceName(first)));
  assert.equal(written.getPage(1).node.has(name('Thumb')), false);
  assert.equal(written.getPage(0).node.has(name('Thumb')), true);
  assert.deepEqual((await inspect(result.bytes)).images, (await inspect(declared)).images);

  const single = await PDFDocument.create();
  const [copy] = await single.copyPages(original, [1]);
  single.addPage(copy);
  const standalone = await single.save({ updateFieldAppearances: false });
  const removed = await inspect(standalone, 0, { action: 'remove', image: side });
  assert.deepEqual(removed.images, []);
  const cleaned = await PDFDocument.load(removed.bytes);
  assert.equal(resources(cleaned.getPage(0)).has(resourceName(side)), false);
  assert.ok(cleaned.context.enumerateIndirectObjects().every(([, object]) => !(object instanceof PDFRawStream) ||
    object.dict.get(name('Subtype')) !== name('Image')));

  originalImage.dict.set(name('ImageMask'), PDFBool.True);
  const stencil = await inspect(await original.save({ updateFieldAppearances: false }));
  assert.deepEqual(stencil.images, []);
  assert.equal(stencil.skipped, true);
});

test('keeps a former image name when a Form or Type 3 glyph may use it', async () => {
  const source = await pageImageFixture();
  const { images: [target] } = await inspect(source, 1);
  for (const owner of ['form', 'glyph']) {
    const pdf = await PDFDocument.load(source);
    const page = pdf.getPage(1);
    const stream = pdf.context.flateStream(target.resource + ' Do', owner === 'form' ?
      { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: {} } : {});
    const ref = pdf.context.register(stream);
    if (owner === 'form') resources(page).set(name('NestedForm'), ref);
    else {
      const subtype = pdf.context.register(name('Type3'));
      const font = pdf.context.obj({ Type: 'Font', Subtype: subtype, CharProcs: { A: ref }, Resources: {} });
      page.node.Resources().lookup(name('Font'), PDFDict).set(name('LegacyGlyph'), font);
    }
    const bytes = await pdf.save({ updateFieldAppearances: false });
    const changed = await inspect(bytes, 1, { action: 'remove', image: target });
    assert.equal(changed.images.length, 0);
    const native = await PDFDocument.load(changed.bytes);
    assert.ok(resources(native.getPage(1)).has(resourceName(target)), owner);
  }
});

test('reports read bytes for the original and current copies before scanning images', async () => {
  const bytes = await pageImageFixture();
  const file = new Blob([bytes]);
  const progress = [];
  const result = await editPageImages({ file, original: file, pageIndex: 0 }, (status) => progress.push(status));
  assert.deepEqual(progress[0], { read: 0, total: file.size * 2 });
  assert.deepEqual(progress.at(-2), { read: file.size * 2, total: file.size * 2 });
  assert.deepEqual(progress.at(-1), { scanning: true });
  assert.equal(result.images.length, 2);
});

test('moves, turns and replaces one invocation while keeping the repeated XObject and page geometry', async () => {
  const source = await pageImageFixture({ clipped: true });
  const read = await inspect(source);
  assert.equal(read.skipped, true);
  assert.equal(read.images.length, 2);
  const [first, second] = read.images;
  assert.equal(first.resource, second.resource);
  assert.deepEqual(first.rect, { x: 68, y: 254, width: 224, height: 112 });

  const rect = { x: 92, y: 271, width: 179.2, height: 89.6 };
  const moved = await inspect(source, 0, { action: 'frame', image: first, rect });
  assert.equal(moved.selected, first.id);
  const turned = await inspect(moved.bytes, 0, { action: 'right', image: moved.images[0] });
  assert.ok(Math.abs(turned.images[0].rect.width - rect.height) < 1e-5);
  assert.ok(Math.abs(turned.images[0].rect.height - rect.width) < 1e-5);

  const replacement = new Blob([replacementPng], { type: 'image/png' });
  const result = await inspect(turned.bytes, 0, { action: 'replace', image: turned.images[0], blob: replacement });
  assert.deepEqual(result.images[0].pixels, [6, 6]);
  assert.ok(Math.abs(result.images[0].rect.width - result.images[0].rect.height) < 1e-5);
  assert.notEqual(result.images[0].resource, first.resource);
  assert.deepEqual(result.images[1], second);
  const original = await PDFDocument.load(source);
  const saved = await PDFDocument.load(result.bytes);
  assert.equal(contentText(pageContentStreams(saved.getPage(1))), contentText(pageContentStreams(original.getPage(1))));
  assert.deepEqual(saved.getPage(1).getCropBox(), original.getPage(1).getCropBox());
  assert.equal(saved.getPage(1).getRotation().angle, 90);

  const removed = await inspect(result.bytes, 0, { action: 'remove', image: result.images[0] });
  assert.equal(removed.images.length, 1);
  assert.equal(removed.images[0].resource, first.resource);
  assert.equal(removed.skipped, true);
});

test('edits a rotated image relative to the visible crop with reversed page corners', async () => {
  const pdf = await PDFDocument.load(await pageImageFixture());
  const page = pdf.getPage(1);
  page.node.set(name('MediaBox'), pdf.context.obj([540, 0, 0, 720]));
  page.node.set(name('CropBox'), pdf.context.obj([506, 671, 38, 57]));
  const source = await pdf.save();
  const request = { file: new Blob([source]), pageIndex: 1, pageSize: { width: 468, height: 614 } };
  const { images: [image] } = await editPageImages(request);
  assert.deepEqual(image.rect, { x: 108, y: 166, width: 232, height: 116 });
  const rect = { ...image.rect, x: 60, y: 90 };
  const moved = await editPageImages({ ...request, change: { action: 'frame', image, rect } });
  const { images: [saved] } = await inspect(moved.bytes, 1);
  assert.deepEqual(saved.rect, rect);
  assert.deepEqual(saved.matrix, [232, 0, 0, 116, 98, 465]);
  const copy = (await PDFDocument.load(moved.bytes)).getPage(1);
  assert.deepEqual(copy.getCropBox(), page.getCropBox());
  assert.deepEqual(copy.getMediaBox(), page.getMediaBox());
  assert.equal(copy.getRotation().angle, 90);
  await assert.rejects(editPageImages({ ...request, pageSize: { width: 470, height: 614 } }), /page/);
  await assert.rejects(inspect(source, 1, { action: 'frame', image, rect: { ...rect, x: 250 } }), /bounds/);
  page.node.set(name('CropBox'), pdf.context.obj([640, 671, 550, 57]));
  await assert.rejects(inspect(await pdf.save(), 1), /page/);
});

test('bounds rotated crop-relative positions and rejects a stale source or a signature marker', async () => {
  const source = await pageImageFixture();
  const { images: [image] } = await inspect(source, 1);
  assert.deepEqual(image.rect, { x: 108, y: 166, width: 232, height: 116 });
  const turned = await inspect(source, 1, { action: 'left', image });
  assert.deepEqual(turned.images[0].rect, { x: 166, y: 108, width: 116, height: 232 });
  await assert.rejects(() => inspect(turned.bytes, 1, { action: 'remove', image }), /selection/);
  await assert.rejects(() => inspect(source, 1, { action: 'frame', image, rect: { ...image.rect, x: -10 } }), /bounds/);

  const signed = await pageImageFixture({ signed: true });
  await assert.rejects(() => inspect(signed), /signed/);
  await assert.rejects(() => editPageImages({ file: new Blob([source]), original: new Blob([signed]), pageIndex: 0 }), /signed/);
});
