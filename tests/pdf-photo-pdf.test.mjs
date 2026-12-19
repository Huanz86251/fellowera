import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { PhotoPdfWriter } from '../src/pdf/photo-pdf.js';
import { defaultPhotoLayout, photoPageLayout, photoPdfLimits, photoPdfName } from '../src/pdf/photo-pdf-layout.js';
import { movePhotoBreak, photoBandLayout, photoBreakBounds, photoRecognitionRanges, photoRowActivity, photoSplitGeometry, photoSplitKey, photoSplitRanges, quietPhotoBreak, suggestPhotoBreaks } from '../src/pdf/photo-pagination.js';
import { joinRecognizedCjkWords } from '../src/pdf/ocr-review.js';
import { photoRecognitionBounds, readPhotoRecognitionSpan } from '../src/pdf/searchable-coverage.js';

function chunk(type, data) {
  const label = Buffer.from(type), length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  let crc = -1; for (const byte of Buffer.concat([label, data])) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1; }
  const sum = Buffer.alloc(4); sum.writeUInt32BE((crc ^ -1) >>> 0); return Buffer.concat([length, label, data, sum]);
}
function transparentPng() {
  const header = Buffer.alloc(13); header.writeUInt32BE(2); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  return new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 128, 0, 255, 0, 0]))), chunk('IEND', Buffer.alloc(0))], { type: 'image/png' });
}

test('lays out mixed photograph proportions without clipping and honors paper, orientation, margins and DPI', () => {
  const portrait = photoPageLayout(800, 1200, defaultPhotoLayout), wide = photoPageLayout(1200, 800, defaultPhotoLayout);
  assert.ok(portrait.pageWidth < portrait.pageHeight && wide.pageWidth > wide.pageHeight);
  assert.ok(Math.abs(portrait.width / portrait.height - 2 / 3) < 1e-10);
  for (const layout of [portrait, wide]) assert.ok(layout.x >= 10 * 72 / 25.4 - 1e-8 && layout.y >= 10 * 72 / 25.4 - 1e-8);
  const letter = photoPageLayout(800, 1200, { ...defaultPhotoLayout, paper: 'letter', orientation: 'landscape', margin: 0 });
  assert.deepEqual([letter.pageWidth, letter.pageHeight], [792, 612]);
  const native = photoPageLayout(1200, 800, { ...defaultPhotoLayout, paper: 'image', dpi: 300, margin: 0 });
  assert.deepEqual([native.pageWidth, native.pageHeight, native.width, native.height], [288, 192, 288, 192]);
  const custom = photoPageLayout(800, 1200, { ...defaultPhotoLayout, paper: 'custom', width: 150, height: 200 });
  assert.ok(Math.abs(custom.pageWidth - 150 * 72 / 25.4) < 1e-8);
});

test('rejects invalid dimensions and margins before placing image content', () => {
  for (const changes of [{ margin: -1 }, { margin: 51 }, { margin: '' }, { paper: 'unknown' }, { orientation: 'sideways' },
    { paper: 'custom', width: 49 }, { paper: 'custom', height: 1001 }, { paper: 'image', dpi: 0 }]) {
    assert.throws(() => photoPageLayout(100, 100, { ...defaultPhotoLayout, ...changes }));
  }
  assert.throws(() => photoPageLayout(0, 100, defaultPhotoLayout));
  assert.throws(() => photoPageLayout(100, 100, { ...defaultPhotoLayout, paper: 'custom', width: 50, height: 50, margin: 30 }));
});

test('creates ordered native PDF pages with Unicode bookmarks, a white background and the original image alpha', async () => {
  const writer = await PhotoPdfWriter.create({ ...defaultPhotoLayout, bookmarks: true }, '本地照片');
  const photo = { blob: transparentPng(), width: 2, height: 1 };
  await writer.append({ ...photo, name: '第一页.png' }); await writer.append({ ...photo, name: 'Second.png' });
  const saved = await PDFDocument.load(await (await writer.finish()).arrayBuffer());
  assert.equal(saved.getCreator(), 'FellowEra');
  assert.equal(saved.getTitle(), '本地照片'); assert.equal(saved.getPageCount(), 2);
  const outline = saved.catalog.lookup(PDFName.of('Outlines')), first = outline.lookup(PDFName.of('First'));
  assert.equal(first.lookup(PDFName.of('Title')).decodeText(), '第一页.png');
  assert.equal(first.lookup(PDFName.of('Next')).lookup(PDFName.of('Title')).decodeText(), 'Second.png');
  assert.equal(first.lookup(PDFName.of('Dest')).get(0).toString(), saved.getPage(0).ref.toString());
  const refs = saved.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const image = saved.context.lookup(refs.values()[0]), mask = image.dict.lookup(PDFName.of('SMask'));
  assert.deepEqual(Array.from(inflateSync(mask.getContents())), [128, 0]);
  assert.deepEqual(Array.from(inflateSync(image.getContents())), [255, 0, 0, 0, 255, 0]);
  assert.deepEqual(saved.getPages().map((page) => page.getSize()), [{ width: 841.8897637795277, height: 595.2755905511812 }, { width: 841.8897637795277, height: 595.2755905511812 }]);
});

test('refuses empty or excessive output and supplies a portable PDF filename', async () => {
  assert.equal(photoPdfName('../a\\b:试卷.pdf'), '..-a-b-试卷.pdf'); assert.equal(photoPdfName('  '), 'Photos.pdf');
  assert.equal(photoPdfName('北'.repeat(94)), '北'.repeat(78) + '.pdf');
  assert.equal(photoPdfName('𐐷'.repeat(70)), '𐐷'.repeat(59) + '.pdf');
  const writer = await PhotoPdfWriter.create(defaultPhotoLayout);
  await assert.rejects(writer.finish(), /at least one/);
  await assert.rejects(writer.append({ blob: { size: photoPdfLimits.outputBytes + 1 }, width: 2, height: 1 }), /128 MiB/);
  const mismatch = await PhotoPdfWriter.create(defaultPhotoLayout);
  await assert.rejects(mismatch.append({ blob: transparentPng(), width: 99, height: 1 }), /dimensions changed/);
});

test('retains logical photo dimensions at the selected DPI independently of bounded output pixels and accepts positive subpoint pages', async () => {
  const options = { ...defaultPhotoLayout, paper: 'image', dpi: 300, margin: 0 };
  const reduced = await PhotoPdfWriter.create(options);
  await reduced.append({ blob: transparentPng(), width: 2, height: 1, logicalWidth: 6000, logicalHeight: 3000 });
  const large = await PDFDocument.load(await (await reduced.finish()).arrayBuffer());
  assert.deepEqual(large.getPage(0).getSize(), { width: 1440, height: 720 });
  const tiny = await PhotoPdfWriter.create(options);
  await tiny.append({ blob: transparentPng(), width: 2, height: 1 });
  const small = await PDFDocument.load(await (await tiny.finish()).arrayBuffer());
  assert.deepEqual(small.getPage(0).getSize(), { width: .48, height: .24 });
});

test('splits full paper width into contiguous ordered bands with the requested overlap and a top-aligned final band', () => {
  const source = { width: 900, height: 11780, logicalWidth: 900, logicalHeight: 11780 };
  for (const overlap of [0, 3, 5, 10]) {
    const geometry = photoSplitGeometry(source, defaultPhotoLayout, overlap);
    const cuts = suggestPhotoBreaks(geometry), ranges = photoSplitRanges(geometry, cuts);
    assert.equal(ranges[0].start, 0);
    assert.equal(ranges.at(-1).end, source.height);
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index], page = photoBandLayout(geometry, range);
      assert.equal(page.width, geometry.availableWidth);
      assert.ok(Math.abs(page.y + page.height - (geometry.pageHeight - geometry.margin)) < 1e-8);
      assert.ok(page.y >= geometry.margin - 1e-8);
      if (index) assert.equal(ranges[index - 1].end - range.start, geometry.overlap);
    }
  }
});

test('suggests quiet cuts on dark screens and keeps both overlap edges away from the text where space permits', () => {
  const width = 160, height = 825, pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const ink = y % 52 < 18 && x > 20 && x < 130 && x % 7 < 4;
    const value = ink ? 233 : 34, offset = (y * width + x) * 4;
    pixels.set([value, value, value, 255], offset);
  }
  const activity = photoRowActivity(pixels, width, height);
  assert.equal(quietPhotoBreak(activity, 50, height), false);
  assert.equal(quietPhotoBreak(activity, 38, height), true);
  const geometry = { height, capacity: 214, overlap: 10 };
  const cuts = suggestPhotoBreaks(geometry, activity);
  assert.ok(cuts.length >= 3 && cuts.every((cut) => quietPhotoBreak(activity, cut, height) && quietPhotoBreak(activity, cut - 10, height)));
  assert.notDeepEqual(cuts, suggestPhotoBreaks(geometry));
  assert.doesNotThrow(() => photoSplitRanges(geometry, cuts));
  const full = { height: 6000, capacity: 100, overlap: 0 };
  const activityAtLimit = new Uint8Array(full.height);
  activityAtLimit.fill(1, 94, 106);
  const atLimit = suggestPhotoBreaks(full, activityAtLimit);
  assert.equal(atLimit[0], 100);
  assert.equal(photoSplitRanges(full, atLimit).length, 60);
});

test('rejects invalid strips and reflows only following pages when an earlier manual cut would strand content', () => {
  const geometry = { height: 520, capacity: 200, overlap: 15 }, cuts = [170, 340];
  assert.doesNotThrow(() => photoSplitRanges(geometry, cuts));
  const { min, max } = photoBreakBounds(geometry, cuts, 0);
  assert.equal(min, 100); assert.equal(max, 200);
  assert.throws(() => photoSplitRanges(geometry, [154, 340]), /review/i);
  assert.deepEqual(movePhotoBreak(geometry, cuts, 0, 175), [175, 340]);
  const moved = movePhotoBreak(geometry, cuts, 1, 260);
  assert.equal(moved[0], 170); assert.equal(moved[1], 260);
  assert.equal(photoSplitRanges(geometry, moved).at(-1).end, 520);
  assert.throws(() => photoSplitRanges(geometry, [170, 160]), /review/i);
  assert.throws(() => suggestPhotoBreaks({ height: 6101, capacity: 100, overlap: 1 }), /60 pages/);
  const settings = { rotation: 90 };
  assert.equal(photoSplitKey(settings, defaultPhotoLayout), photoSplitKey(settings, { ...defaultPhotoLayout, quality: 'balanced', bookmarks: true }));
  assert.notEqual(photoSplitKey(settings, defaultPhotoLayout), photoSplitKey({ rotation: 0 }, defaultPhotoLayout));
  assert.notEqual(photoSplitKey(settings, defaultPhotoLayout), photoSplitKey(settings, { ...defaultPhotoLayout, paper: 'letter' }));
});

test('writes distinct photo strips and targets one outline entry at the first page of each source', async () => {
  const options = { ...defaultPhotoLayout, bookmarks: true };
  const writer = await PhotoPdfWriter.create(options);
  const source = { width: 2, height: 5, logicalWidth: 2, logicalHeight: 5 };
  const photo = { blob: transparentPng(), width: 2, height: 1 };
  for (const [start, end] of [[0, 2], [2, 4], [4, 5]]) {
    await writer.append({ ...photo, name: '长票据.png', band: { source, overlap: 0, start, end } });
  }
  await writer.append({ ...photo, name: 'Cover.png' });
  const pdf = await PDFDocument.load(await (await writer.finish()).arrayBuffer());
  assert.equal(pdf.getPageCount(), 4);
  const root = pdf.catalog.lookup(PDFName.of('Outlines'));
  assert.equal(root.lookup(PDFName.of('Count')).asNumber(), 2);
  const first = root.lookup(PDFName.of('First')), last = root.lookup(PDFName.of('Last'));
  assert.equal(first.lookup(PDFName.of('Title')).decodeText(), '长票据.png');
  assert.equal(first.lookup(PDFName.of('Dest')).get(0).toString(), pdf.getPage(0).ref.toString());
  assert.equal(last.lookup(PDFName.of('Dest')).get(0).toString(), pdf.getPage(3).ref.toString());
});

test('gives the overlapping text rows one owner and keeps a word that spans the middle intact', () => {
  const ranges = [{ start: 0, end: 185 }, { start: 130, end: 300 }, { start: 245, end: 400 }];
  const activity = new Uint8Array(400);
  activity.fill(1, 146, 172);
  const owned = photoRecognitionRanges(ranges, activity);
  assert.deepEqual(owned, [{ start: 0, end: 139 }, { start: 139, end: 272 }, { start: 272, end: 400 }]);
  assert.ok(owned.some(({ start, end }) => start <= 146 && end >= 172));
  assert.deepEqual(photoRecognitionRanges(ranges, activity.fill(1)),
    [{ start: 0, end: 157 }, { start: 157, end: 272 }, { start: 272, end: 400 }]);
});

test('keeps adjoining recognized Han words searchable as a phrase and preserves real column gaps', () => {
  const word = (text, x, line) => ({ text, x, y: 41, width: 24, height: 14, baseline: 55, line });
  const joined = joinRecognizedCjkWords([
    word('现场', 10, 0), word('验收', 35, 0), word('记 录', 60, 0), word('正常', 120, 0), word('后续', 152, 1),
  ]);
  assert.deepEqual(joined.map(({ text, x, width }) => ({ text, x, width })), [
    { text: '现场验收记录', x: 10, width: 74 }, { text: '正常', x: 120, width: 24 }, { text: '后续', x: 152, width: 24 },
  ]);
});

test('keeps a text footprint only with its original images and neighbouring bands', async () => {
  const writer = await PhotoPdfWriter.create(defaultPhotoLayout);
  const source = { width: 100, height: 220, logicalWidth: 100, logicalHeight: 220 };
  const photo = { blob: transparentPng(), width: 2, height: 1, name: 'Repeated rows.png' };
  const band = { source, overlap: 10, photoGroup: '1-2-3-4' };
  await writer.append({ ...photo, band: { ...band, start: 0, end: 140, index: 0 }, textRows: { start: 0, end: 137 } });
  await writer.append({ ...photo, band: { ...band, start: 135, end: 220, index: 1 }, textRows: { start: 137, end: 220 } });
  const bytes = await (await writer.finish()).arrayBuffer();
  const pdf = await PDFDocument.load(bytes);
  const [first, second] = pdf.getPages();
  const firstSpan = readPhotoRecognitionSpan(first), secondSpan = readPhotoRecognitionSpan(second);
  assert.ok(firstSpan && secondSpan);
  assert.deepEqual(photoRecognitionBounds(firstSpan, null, secondSpan), firstSpan.text);
  assert.deepEqual(photoRecognitionBounds(secondSpan, firstSpan, null), secondSpan.text);
  const images = first.node.Resources().lookup(PDFName.of('XObject'));
  const ref = images.values()[0], image = pdf.context.lookup(ref);
  const pixels = inflateSync(image.getContents());
  pixels[0] ^= 1;
  pdf.context.assign(ref, PDFRawStream.of(image.dict, deflateSync(pixels)));
  const reopened = await PDFDocument.load(await pdf.save());
  assert.equal(readPhotoRecognitionSpan(reopened.getPage(0)), null);
  assert.deepEqual(photoRecognitionBounds(readPhotoRecognitionSpan(reopened.getPage(1)), null, null), secondSpan.image);
  pdf.removePage(0);
  const retained = await PDFDocument.load(await pdf.save());
  assert.deepEqual(photoRecognitionBounds(readPhotoRecognitionSpan(retained.getPage(0)), null, null), secondSpan.image);
  second.drawRectangle({ x: 17, y: 20, width: 4, height: 4 });
  assert.equal(readPhotoRecognitionSpan(second), null);
});
