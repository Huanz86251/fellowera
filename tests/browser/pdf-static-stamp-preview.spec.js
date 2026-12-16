import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, rgb } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';

const crop = [27, 37, 436, 506];
const normalRect = [80, 174, 198, 214];
const uprightRect = [260, 174, 378, 214];
const name = PDFName.of;
const button = (page, label) => page.getByRole('button', { name: label, exact: true });

async function stampsPdf({ blend = false, fixedFlags = 20 } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([460, 520]);
  page.setCropBox(crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]);
  page.setRotation(degrees(90));
  page.node.set(name('UserUnit'), PDFNumber.of(1.25));
  if (blend) page.drawRectangle({ x: 27, y: 37, width: 409, height: 469, color: rgb(.75, .75, 0) });
  page.drawText('Synthetic stamp geometry', { x: 44, y: 470, size: 12 });
  const { context } = pdf;
  function stamp(Rect, F, label, paint, multiply) {
    const state = multiply ? '/Backdrop gs ' : '';
    const resources = multiply ? { ExtGState: { Backdrop: { Type: 'ExtGState', BM: 'Multiply' } } } : {};
    const normal = context.register(context.flateStream(`${state}${paint} rg 0 0 118 40 re f 0 0 0 rg 6 6 14 27 re f`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 118, 40], Resources: resources,
    }));
    return context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect, F, Name: 'Approved',
      Contents: PDFString.of(label), AP: { N: normal } }));
  }
  page.node.addAnnot(stamp(normalRect, 4, 'Rotating stamp', '1 .45 0'));
  page.node.addAnnot(stamp(uprightRect, fixedFlags, 'Upright stamp', '0 .72 .72', blend));
  pdf.addPage([420, 540]).drawText('A page without PDF annotations', { x: 35, y: 480, size: 12 });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

async function ink(surface) {
  return surface.evaluate(async (element) => {
    const canvas = element instanceof HTMLCanvasElement ? element : document.createElement('canvas');
    if (canvas !== element) {
      await element.decode();
      canvas.width = element.naturalWidth;
      canvas.height = element.naturalHeight;
      canvas.getContext('2d').drawImage(element, 0, 0);
    }
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    const colors = { upright: [width, height, -1, -1], ordinary: [width, height, -1, -1] };
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index], g = data[index + 1], b = data[index + 2];
      const box = r < 25 && g > 145 && g < 215 && b > 145 && b < 215 ? colors.upright :
        r > 230 && g > 90 && g < 145 && b < 30 ? colors.ordinary : null;
      if (!box) continue;
      const x = index / 4 % width, y = Math.floor(index / 4 / width);
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
    }
    return Object.fromEntries(Object.entries(colors).map(([id, [left, top, right, bottom]]) =>
      [id, [left / width, top / height, (right + 1 - left) / width, (bottom + 1 - top) / height]]));
  });
}

const expectedUpright = [177 / 469, 233 / 409, 118 / 469, 40 / 409];
const expectedOrdinary = [137 / 469, 53 / 409, 40 / 469, 118 / 409];
const near = (actual, expected) => expected.forEach((value, index) => expect(Math.abs(actual[index] - value)).toBeLessThan(.006));
const rectOf = (dict) => dict.lookup(name('Rect')).asArray().map((value) => value.asNumber());

test('keeps the static stamp, selection and movement aligned on a desktop rotated crop', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1.5 });
  try {
    const page = await context.newPage();
    test.setTimeout(70_000);
    const source = await stampsPdf();
    await writeFile(evidence.outputPath('fixed-stamp-source.pdf'), source);
    await page.goto(toolHref('pdf-viewer', 'en'));
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Inspection stamps.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
    });
    const reader = page.locator('[data-pdf-paper="1"] canvas');
    await expect(reader).toBeVisible();
    const readPaint = await ink(reader);
    near(readPaint.upright, expectedUpright);
    near(readPaint.ordinary, expectedOrdinary);
    await button(page, 'Edit PDF').click();
    const sheet = page.locator('.edit-sheet');
    const image = sheet.locator('img');
    const stamp = button(sheet, 'Upright stamp');
    await expect(stamp).toBeVisible();
    await expect.poll(async () => {
      const box = await stamp.boundingBox();
      return box.width / box.height;
    }).toBeGreaterThan(2.8);
    const editPaint = await ink(image);
    near(editPaint.upright, expectedUpright);
    near(editPaint.ordinary, expectedOrdinary);
    await stamp.click();
    await expect(stamp).toHaveAttribute('aria-pressed', 'true');
    await expect(stamp).toBeInViewport();
    const paper = await sheet.boundingBox();
    const before = await stamp.boundingBox();
    near([(before.x - paper.x) / paper.width, (before.y - paper.y) / paper.height,
      before.width / paper.width, before.height / paper.height], expectedUpright);
    const dx = 41, dy = -30;
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + dx, before.y + before.height / 2 + dy, { steps: 6 });
    await page.mouse.up();
    await expect(button(page, 'Undo PDF edit')).toBeEnabled();
    await expect.poll(async () => (await stamp.boundingBox())?.x).toBeCloseTo(before.x + dx, 0);
    const shifted = await stamp.boundingBox();
    expect(Math.abs(shifted.y - before.y - dy)).toBeLessThan(2);
    const movedPaint = await ink(image);
    near(movedPaint.upright, [expectedUpright[0] + dx / paper.width, expectedUpright[1] + dy / paper.height, ...expectedUpright.slice(2)]);
    near(movedPaint.ordinary, expectedOrdinary);
    const pages = page.getByRole('complementary', { name: 'Edit page navigation' });
    await pages.locator('.edit-page-card').nth(1).click();
    await expect(image).toHaveAttribute('alt', 'Preview of page 2');
    await pages.locator('.edit-page-card').nth(0).click();
    await expect(stamp).toBeVisible();
    await expect.poll(async () => {
      const box = await stamp.boundingBox();
      return box.width / box.height;
    }).toBeGreaterThan(2.8);
    near((await ink(image)).upright, movedPaint.upright);

    async function download(filename) {
      const pending = page.waitForEvent('download');
      await button(page, 'Download PDF').click();
      const path = evidence.outputPath(filename);
      await (await pending).saveAs(path);
      return readFile(path);
    }
    const result = await download('fixed-stamp-moved.pdf');
    const reopened = await PDFDocument.load(result, { updateMetadata: false });
    const target = reopened.getPage(0);
    const entries = target.node.Annots().asArray().map((ref) => reopened.context.lookup(ref, PDFDict));
    expect(target.getRotation().angle).toBe(90);
    expect(entries.map((entry) => entry.lookup(name('F')).asNumber())).toEqual([4, 20]);
    expect(rectOf(entries[0])).toEqual(normalRect);
    const rect = rectOf(entries[1]);
    expect(Math.abs(rect[0] - uprightRect[0] - dy * 409 / paper.height)).toBeLessThan(1);
    expect(Math.abs(rect[3] - uprightRect[3] - dx * 469 / paper.width)).toBeLessThan(1);
    expect(rect[2] - rect[0]).toBeCloseTo(118, 2);
    expect(rect[3] - rect[1]).toBeCloseTo(40, 2);
    expect(entries[1].lookup(name('AP'), PDFDict).has(name('N'))).toBe(true);
    await button(page, 'Undo PDF edit').click();
    await expect.poll(async () => (await stamp.boundingBox())?.x).toBeCloseTo(before.x, 0);
    expect(await download('fixed-stamp-undo.pdf')).toEqual(Buffer.from(source));
  } finally { await context.close(); }
});

test('keeps a multiplying stamp blended against the page color', async ({ page }, evidence) => {
  const source = await stampsPdf({ blend: true });
  await writeFile(evidence.outputPath('blending-stamp-source.pdf'), source);
  await page.goto(toolHref('pdf-viewer', 'en'));
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Blending stamp.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  const reader = page.locator('[data-pdf-paper="1"] canvas');
  await expect(reader).toBeVisible();
  const { original, rejected } = await reader.evaluate((canvas) => {
    const context = canvas.getContext('2d');
    const rgba = (x, y) => Array.from(context.getImageData(Math.floor(x * canvas.width / 469), Math.floor(y * canvas.height / 409), 1, 1).data);
    return { original: rgba(147, 261), rejected: rgba(211, 248) };
  });
  expect(original[0]).toBeLessThan(5);
  expect(original[1]).toBeGreaterThan(125);
  expect(original[1]).toBeLessThan(150);
  expect(original.slice(2)).toEqual([0, 255]);
  expect(rejected).toEqual([191, 191, 0, 255]);
});

test('keeps an upright stamp visible after dragging it near the displayed page edge', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const original = await stampsPdf();
  await writeFile(evidence.outputPath('fixed-stamp-edge-source.pdf'), original);
  await page.goto(toolHref('pdf-viewer', 'en'));
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Edge stamp.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original),
  });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet');
  const stamp = button(sheet, 'Upright stamp');
  await stamp.click();
  await expect(stamp).toHaveAttribute('aria-pressed', 'true');
  await expect(stamp).toBeInViewport();
  const paper = await sheet.boundingBox();
  const before = await stamp.boundingBox();
  const bottom = paper.y + paper.height - before.height - 12;
  const x = before.x + before.width / 2;
  await page.mouse.move(x, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, bottom + before.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await expect.poll(async () => {
    const box = await stamp.boundingBox();
    return box ? Math.abs(box.y - bottom) : Infinity;
  }).toBeLessThan(2);
  const pixels = await ink(sheet.locator('img'));
  near(pixels.upright, [expectedUpright[0], (bottom - paper.y) / paper.height, ...expectedUpright.slice(2)]);
  near(pixels.ordinary, expectedOrdinary);
  const downloading = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const target = evidence.outputPath('fixed-stamp-edge.pdf');
  await (await downloading).saveAs(target);
  const pdf = await PDFDocument.load(await readFile(target));
  const [ordinary, upright] = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref, PDFDict));
  const raw = rectOf(upright);
  expect(raw[2]).toBeGreaterThan(crop[2]);
  expect(raw[2] - raw[0]).toBeCloseTo(118, 2);
  expect(raw[3] - raw[1]).toBeCloseTo(40, 2);
  expect(upright.lookup(name('F')).asNumber()).toBe(20);
  expect(rectOf(ordinary)).toEqual(normalRect);
});

test('aligns and scales the visible upright stamp from the desktop object inspector', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const source = await stampsPdf();
  await writeFile(evidence.outputPath('inspector-stamp-source.pdf'), source);
  await page.goto(toolHref('pdf-viewer', 'en'));
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Inspector geometry.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet');
  const stamp = button(sheet, 'Upright stamp');
  const ordinary = button(sheet, 'Rotating stamp');
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  await stamp.click();
  await expect(stamp).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Zoom in').click();
  await expect(stamp).toBeVisible();
  async function position(item, expected, color) {
    const normalized = expected.map((value, index) => value / (index % 2 ? 409 : 469));
    await expect.poll(() => item.evaluate((node, target) => {
      const actual = ['left', 'top', 'width', 'height'].map((key) => Number.parseFloat(node.style[key]) / 100);
      return Math.max(...actual.map((value, index) => Math.abs(value - target[index])));
    }, normalized)).toBeLessThan(.004);
    near((await ink(sheet.locator('img')))[color], normalized);
  }
  await position(stamp, [177, 233, 118, 40], 'upright');
  for (const [action, frame] of [
    ['Align to left margin', [12, 233, 118, 40]],
    ['Align to top margin', [12, 12, 118, 40]],
    ['Center vertically', [12, 184.5, 118, 40]],
    ['Align to right margin', [339, 184.5, 118, 40]],
    ['Center horizontally', [175.5, 184.5, 118, 40]],
    ['Align to bottom margin', [175.5, 357, 118, 40]],
    ['Shrink image', [181.4, 359, 106.2, 36]],
    ['Enlarge image', [176.09, 357.2, 116.82, 39.6]],
  ]) {
    await button(inspector, action).click();
    await position(stamp, frame, 'upright');
  }
  near((await ink(sheet.locator('img'))).ordinary, expectedOrdinary);

  async function download(filename) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const target = evidence.outputPath(filename);
    await (await pending).saveAs(target);
    return readFile(target);
  }
  const saved = await PDFDocument.load(await download('inspector-stamp-adjusted.pdf'));
  const [standard, upright] = saved.getPage(0).node.Annots().asArray().map((ref) => saved.context.lookup(ref, PDFDict));
  expect(rectOf(standard)).toEqual(normalRect);
  expect(upright.lookup(name('F')).asNumber()).toBe(20);
  const rect = rectOf(upright);
  expect(Math.abs(rect[0] - 384.2)).toBeLessThan(.15);
  expect(Math.abs(rect[3] - 213.09)).toBeLessThan(.15);
  expect(Math.abs(rect[2] - rect[0] - 116.82)).toBeLessThan(.15);
  expect(Math.abs(rect[3] - rect[1] - 39.6)).toBeLessThan(.15);
  await button(page, 'Undo PDF edit').click();
  await position(stamp, [181.4, 359, 106.2, 36], 'upright');
  await ordinary.click();
  await expect(ordinary).toHaveAttribute('aria-pressed', 'true');
  await button(inspector, 'Center horizontally').click();
  await position(ordinary, [214.5, 53, 40, 118], 'ordinary');
});

test('keeps a zoomed upright stamp and the keyboard alignment controls in view', async ({ page }) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(toolHref('pdf-viewer', 'en'));
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Acceptance mark.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await stampsPdf()),
  });
  await button(page, 'Edit PDF').click();
  const stamp = button(page.locator('.edit-sheet[aria-busy=false]'), 'Upright stamp');
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  await stamp.click();
  await page.getByRole('combobox', { name: 'Page zoom' }).selectOption('2.5');
  await expect.poll(async () => (await stamp.boundingBox())?.width ?? 0).toBeGreaterThan(350);
  async function position(x, y) {
    await expect.poll(() => stamp.evaluateAll(([node], [left, top]) => {
      if (!node?.isConnected) return Infinity;
      const paper = node.closest('.edit-sheet').querySelector('img').getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return Math.max(Math.abs((rect.left - paper.left) / paper.width * 469 - left),
        Math.abs((rect.top - paper.top) / paper.height * 409 - top));
    }, [x, y])).toBeLessThan(.25);
    await expect(stamp).toBeInViewport({ ratio: .999 });
  }
  const left = button(inspector, 'Align to left margin');
  await left.focus();
  await page.keyboard.press('Enter');
  await position(12, 233);
  await expect(left).toBeFocused();
  for (const [label, x, y] of [
    ['Align to right margin', 339, 233], ['Align to top margin', 339, 12], ['Align to bottom margin', 339, 357],
  ]) {
    await page.keyboard.press('Tab');
    const action = button(inspector, label);
    await expect(action).toBeFocused();
    await page.keyboard.press('Enter');
    await position(x, y);
    await expect(action).toBeFocused();
  }
  await button(inspector, 'Align to bottom margin').click();
  await button(page, 'Undo PDF edit').click();
  await position(339, 12);
  await button(page, 'Redo PDF edit').click();
  await position(339, 357);
  await stamp.click();
  const shrink = button(inspector, 'Shrink image');
  await shrink.click();
  await expect(shrink).toBeFocused();
  await expect.poll(async () => (await stamp.boundingBox())?.width ?? Infinity).toBeLessThan(370);
  await expect(stamp).toBeInViewport({ ratio: .999 });

  // History from page one must not scroll page two to the old signature's coordinates.
  const pages = page.getByRole('complementary', { name: 'Edit page navigation' });
  await pages.locator('.edit-page-card').nth(1).click();
  const paper = page.locator('.edit-sheet[aria-busy=false] img');
  await expect(paper).toHaveAttribute('alt', 'Preview of page 2');
  const scroll = () => page.locator('.edit-stage').evaluate((node) => [node.scrollLeft, node.scrollTop]);
  const before = await scroll();
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  await expect(paper).toHaveAttribute('alt', 'Preview of page 2');
  expect(await scroll()).toEqual(before);
});

test('keeps positioning controls disabled for a locked desktop stamp', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await stampsPdf({ fixedFlags: 148 });
  await page.goto(toolHref('pdf-viewer', 'en'));
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Locked geometry.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  await button(page, 'Edit PDF').click();
  const stamp = button(page.locator('.edit-sheet'), 'Upright stamp');
  await stamp.click();
  await expect(stamp).toHaveAttribute('aria-pressed', 'true');
  await expect(stamp).toHaveClass(/fixed-mark/u);
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  for (const action of ['Align to left margin', 'Align to right margin', 'Align to top margin', 'Align to bottom margin',
    'Center horizontally', 'Center vertically', 'Shrink image', 'Enlarge image']) {
    await expect(button(inspector, action)).toBeDisabled();
  }
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
});
