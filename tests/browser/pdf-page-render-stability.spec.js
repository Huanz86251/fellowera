import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { concatTransformationMatrix, degrees, drawObject, PDFDocument, PDFHexString, PDFName, popGraphicsState, pushGraphicsState, rgb, StandardFonts } from 'pdf-lib';
import config from '../../playwright.config.js';
import { embedPdfSubset } from '../../src/pdf/font.js';
import { openingViewFixture } from '../pdf-opening-view-fixture.mjs';
import { imageSourceLimitPdf } from '../pdf-page-image-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

test.use({
  launchOptions: { ...config.use.launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] },
  viewport: { width: 320, height: 640 },
});

async function paintedFrames(stage, pages) {
  return stage.evaluate(async (element, pages) => {
    const selectors = pages ? pages.map((page) => `[data-pdf-paper="${page}"] canvas`) : ['.pdf-sheet canvas'];
    const dimensions = new Set();
    const scrollLeft = new Set();
    let blank = 0;
    const started = performance.now();
    do {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (selectors.some((selector) => {
        const canvas = element.querySelector(selector);
        const paper = canvas?.getBoundingClientRect();
        return !paper?.width || !paper.height || !canvas.width || !canvas.height;
      })) blank++;
      dimensions.add(element.clientWidth + 'x' + element.clientHeight);
      scrollLeft.add(element.scrollLeft);
    } while (performance.now() - started < 350);
    return { blank, dimensions: [...dimensions], scrollLeft: [...scrollLeft] };
  }, pages);
}

test('reports omitted source artwork in the PDF reader without replacing the text or download', async ({ page }, proof) => {
  await page.setViewportSize({ width: 1320, height: 880 });
  const source = Buffer.from(await imageSourceLimitPdf({ reader: true }));
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Large reader images.pdf', mimeType: 'application/pdf', buffer: source });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const layout = page.getByLabel('PDF page layout', { exact: true });
  const stage = page.locator('.pdf-stage');
  const warning = page.locator('.pdf-image-limit-status');
  const text = (number) => stage.locator(`[data-pdf-paper="${number}"] .textLayer`);
  const shown = (number) => expect(text(number)).toContainText('Selectable page ' + number);
  const warned = (number) => expect(warning).toContainText(`Page ${number} has an image too large for this preview.`);
  const next = () => button('Next PDF page').click();
  const previous = () => button('Previous PDF page').click();

  await layout.selectOption('SinglePage');
  await shown(1);
  await expect(warning).toHaveCount(0);
  await next();
  await shown(2);
  await warned(2);
  await page.screenshot({ path: proof.outputPath('incomplete-reader-page.png') });
  const [download] = await Promise.all([page.waitForEvent('download'), button('Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
  await button('Reading').click();
  await expect(page.locator('.reading-paper')).toContainText('Selectable page 2');
  await expect(warning).toHaveCount(0);
  await button('Pages').click();
  await next();
  await shown(3);
  await expect(warning).toHaveCount(0);
  await page.getByLabel('PDF zoom', { exact: true }).selectOption('height');
  await shown(3);
  await stage.evaluate((element) => { element.scrollLeft = 96; });
  await expect.poll(() => stage.evaluate((element) => element.scrollLeft)).toBe(96);
  const layer = page.getByRole('checkbox', { name: 'Large artwork', exact: true });
  const [frames] = await Promise.all([paintedFrames(stage), layer.check()]);
  await warned(3);
  await shown(3);
  expect(frames.blank).toBe(0);
  await expect.poll(() => stage.evaluate((element) => element.scrollLeft)).toBe(96);
  await layer.uncheck();
  await shown(3);
  await expect(warning).toHaveCount(0);

  await layout.selectOption('TwoPageRight');
  await shown(2);
  await shown(3);
  await warned(2);
  await stage.evaluate((element) => { element.scrollLeft = 96; });
  await expect.poll(() => stage.evaluate((element) => element.scrollLeft)).toBe(96);
  const [spreadFrames] = await Promise.all([paintedFrames(stage, [2, 3]), layer.check()]);
  await expect(warning).toHaveCount(1);
  await expect(warning).toHaveText('Pages 2 and 3 have images too large for this preview. Download the PDF to view it in another reader.');
  await expect.poll(() => stage.evaluate((element) => element.scrollLeft)).toBe(96);
  await page.screenshot({ path: proof.outputPath('incomplete-reader-spread.png') });
  const [clearedSpreadFrames] = await Promise.all([paintedFrames(stage, [2, 3]), layer.uncheck()]);
  await warned(2);
  expect([spreadFrames.blank, clearedSpreadFrames.blank]).toEqual([0, 0]);
  expect([spreadFrames.scrollLeft, clearedSpreadFrames.scrollLeft]).toEqual([[96], [96]]);
  await expect.poll(() => stage.evaluate((element) => element.scrollLeft)).toBe(96);

  await layout.selectOption('SinglePage');
  await shown(3);
  await expect(warning).toHaveCount(0);
  await next();
  await shown(4);
  await expect(warning).toHaveCount(0);

  await previous();
  await previous();
  await previous();
  await shown(1);
  await layout.selectOption('TwoPageLeft');
  await shown(2);
  await warned(2);
  await layout.selectOption('OneColumn');
  await shown(1);
  await expect(warning).toHaveCount(0);
  await next();
  await shown(2);
  await warned(2);
});

test('keeps portrait and landscape PDF pages painted in a short viewport with classic scrollbars', async ({ page }, testInfo) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([480, 470]).drawText('Portrait reading sample', { x: 48, y: 400 });
  pdf.addPage([1800, 110]).drawText('Landscape reading sample', { x: 48, y: 65 });
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'Two page formats.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });

  await page.getByLabel('PDF page layout').selectOption('SinglePage');
  const stage = page.locator('.pdf-stage');
  const canvas = stage.locator('.pdf-sheet canvas');
  await expect(canvas).toBeVisible();
  await expect.poll(() => stage.evaluate((element) => element.offsetWidth - element.clientWidth)).toBeGreaterThan(0);
  await expect.poll(() => stage.evaluate((element) => element.clientHeight)).toBeGreaterThanOrEqual(175);
  const tools = page.getByRole('button', { name: 'Find PDF tools', exact: true });
  const download = page.getByRole('button', { name: 'Download this PDF', exact: true });
  const word = page.getByRole('button', { name: 'PDF to Word', exact: true });
  await expect(tools).toBeInViewport({ ratio: 1 });
  await expect(download).toBeInViewport({ ratio: 1 });
  await expect(word).toBeHidden();
  const portrait = await paintedFrames(stage);
  await testInfo.attach('portrait reading geometry', { body: JSON.stringify(portrait), contentType: 'application/json' });
  expect(portrait).toMatchObject({ blank: 0, dimensions: [expect.any(String)] });

  await page.setViewportSize({ width: 320, height: 700 });
  await page.getByRole('button', { name: 'Next PDF page', exact: true }).click();
  await page.getByLabel('PDF zoom').selectOption('height');
  await expect(stage.getByLabel('PDF page 2', { exact: true }).locator('canvas')).toBeVisible();
  await expect.poll(() => stage.evaluate((element) => element.offsetHeight - element.clientHeight)).toBeGreaterThan(0);
  const landscape = await paintedFrames(stage);
  await testInfo.attach('landscape reading geometry', { body: JSON.stringify(landscape), contentType: 'application/json' });
  expect(landscape).toMatchObject({ blank: 0, dimensions: [expect.any(String)] });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(await readerPdfTool(page, 'PDF to Word')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('PDF zoom')).toHaveValue('height');
  await expect(stage.getByLabel('PDF page 2', { exact: true }).locator('canvas')).toBeVisible();
});

async function inspectionPacket(fillable = false) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const fontData = await readFile(new URL('../../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  const font = await embedPdfSubset(pdf, fontData, new AbortController().signal);
  // An ordinary shared scan image brings the file close to the reported size.
  const side = 1090;
  const pixels = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    pixels[y * side + x] = x % 96 < 2 || y % 96 < 2 ? 180 : 235 + (x * 13 + y * 7) % 18;
  }
  const scan = context.register(context.stream(pixels, { Type: 'XObject', Subtype: 'Image', Width: side, Height: side,
    ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  for (let index = 0; index < 32; index++) {
    const page = pdf.addPage([595, 842]);
    const image = page.node.newXObject('InspectionScan', scan);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(240, 0, 0, 240, 50, 330), drawObject(image), popGraphicsState());
    page.drawRectangle({ x: 50, y: 669, width: 495, height: 91, color: index % 2 ? rgb(.86, .92, .98) : rgb(.84, .95, .84) });
    page.drawText(`检验记录 第 ${index + 1} 页`, { font, x: 74, y: 710, size: 25 });
    page.drawText('调度交接 · 复核设备编号', { font, x: 53, y: 603, size: 17 });
    if (index === 0) page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Name: 'Comment',
      Rect: [309, 670, 333, 694], Contents: PDFHexString.fromText('稳定预览批注'), F: 4 })));
  }
  if (fillable) {
    const field = pdf.getForm().createTextField('Intake reference');
    field.setText('Original intake');
    field.addToPage(pdf.getPage(0), { x: 55, y: 636, width: 240, height: 24, font: await pdf.embedFont(StandardFonts.Helvetica) });
  }
  pdf.catalog.set(PDFName.of('PageLayout'), PDFName.of('SinglePage'));
  return pdf.save({ useObjectStreams: false });
}

async function editorFrames(stage) {
  return stage.evaluate(async (element) => {
    const frames = [];
    let firstPaint;
    const start = performance.now();
    do {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const image = element.querySelector('.edit-sheet > img');
      const width = image?.getBoundingClientRect().width ?? 0;
      const painted = Boolean(width && image.naturalWidth);
      const now = performance.now();
      if (painted && firstPaint === undefined) firstPaint = now;
      if (firstPaint !== undefined) frames.push({ painted, width, stageWidth: element.clientWidth,
        loader: Boolean(element.querySelector('.edit-loading')), top: element.scrollTop, left: element.scrollLeft });
    } while (firstPaint === undefined ? performance.now() - start < 5000 : performance.now() - firstPaint < 800);
    return { count: frames.length, missing: frames.filter(({ painted }) => !painted).length,
      loader: frames.filter(({ loader }) => loader).length, stageWidths: [...new Set(frames.map(({ stageWidth }) => stageWidth))],
      paperWidths: [...new Set(frames.map(({ width }) => width))], scroll: [...new Set(frames.map(({ top }) => top))],
      horizontalScroll: [...new Set(frames.map(({ left }) => left))] };
  });
}

async function editInspectionPacket(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?lang=zh');
  const bytes = await inspectionPacket();
  expect(bytes.byteLength).toBeGreaterThan(1_100_000);
  expect(bytes.byteLength).toBeLessThan(1_450_000);
  await page.locator('input[type=file]').first().setInputFiles({ name: '检验记录.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.locator('.pdf-location-target')).toHaveAttribute('data-page-count', '1 / 32');
  await page.getByRole('button', { name: '编辑 PDF', exact: true }).click();
  const stage = page.locator('.edit-stage');
  await expect(stage).toBeVisible();
  await expect(page.getByRole('combobox', { name: '页面缩放', exact: true })).toHaveValue('width');
  return { stage, bytes };
}

test('keeps the fit-width editor preview painted on a localized 32-page CJK document', async ({ page }, testInfo) => {
  const { stage, bytes } = await editInspectionPacket(page);
  const result = await editorFrames(stage);
  await testInfo.attach('fit-width editor paint frames', { body: JSON.stringify({ bytes: bytes.length, ...result }), contentType: 'application/json' });
  expect(result.count).toBeGreaterThan(10);
  expect(result).toMatchObject({ missing: 0, loader: 0, stageWidths: [expect.any(Number)], paperWidths: [expect.any(Number)] });
  await expect.poll(() => stage.evaluate((element) => element.offsetWidth - element.clientWidth)).toBeGreaterThan(0);
});

async function holdEditorImages(page) {
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    const revoke = URL.revokeObjectURL;
    const hold = [], revoked = [];
    window.editorImageProof = { hold, revoked };
    HTMLImageElement.prototype.decode = function () {
      return decode.call(this).then(() => new Promise((release) => { hold.push({ url: this.src, release }); }));
    };
    URL.revokeObjectURL = function (url) { revoked.push(url); return revoke.call(this, url); };
  });
  const pending = () => page.evaluate(() => window.editorImageProof.hold.length);
  const release = (index) => page.evaluate((slot) => window.editorImageProof.hold[slot].release(), index);
  return { pending, release };
}

test('retains the painted PDF page until the first editor decode', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const pdf = await PDFDocument.create();
  pdf.addPage([520, 720]);
  const second = pdf.addPage([510, 690]);
  second.setRotation(degrees(90));
  second.setCropBox(31, 46, 434, 591);
  second.drawRectangle({ x: 0, y: 0, width: 510, height: 690, color: rgb(.21, .48, .72) });
  second.drawText('Blue field, second page', { x: 74, y: 549, size: 22 });
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Two survey pages.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await page.getByLabel('PDF page layout', { exact: true }).selectOption('SinglePage');
  await page.getByRole('button', { name: 'Next PDF page', exact: true }).click();
  await expect(page.locator('.pdf-stage [data-pdf-paper="2"] .textLayer')).toContainText('Blue field, second page');

  const { pending, release } = await holdEditorImages(page);
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const snapshot = document.querySelector('.edit-entry-paint canvas');
      if (!snapshot?.width || !snapshot.height) return;
      const [red, , blue, alpha] = snapshot.getContext('2d').getImageData(snapshot.width >> 1, snapshot.height >> 1, 1, 1).data;
      window.editorEntryProof = { snapshot, colored: blue > red && alpha === 255, pointer: getComputedStyle(snapshot).pointerEvents,
        hidden: snapshot.parentElement.getAttribute('aria-hidden'), interactive: Boolean(document.querySelector('.edit-sheet')) };
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const { colored, pointer, hidden, interactive } = window.editorEntryProof ?? {};
    return { colored, pointer, hidden, interactive };
  })).toEqual({ colored: true, pointer: 'none', hidden: 'true', interactive: false });
  await expect.poll(pending).toBe(1);
  await release(0);
  await expect(page.getByRole('img', { name: 'Preview of page 2', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const { snapshot } = window.editorEntryProof;
    return [snapshot.isConnected, snapshot.width, snapshot.height];
  })).toEqual([false, 0, 0]);
});

test('keeps a same-page editor frame through decoding and discards a canceled page frame', async ({ page }, testInfo) => {
  const { stage } = await editInspectionPacket(page);
  const sheet = stage.locator('.edit-sheet');
  const image = sheet.locator('img').first();
  const note = sheet.getByRole('button', { name: '稳定预览批注', exact: true });
  await expect(note).toBeVisible();
  const original = await image.getAttribute('src');
  await stage.evaluate((element) => { element.scrollTop = 147; });
  await expect.poll(() => stage.evaluate((element) => element.scrollTop)).toBe(147);
  const { pending, release } = await holdEditorImages(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(pending).toBe(1);
  await expect(sheet).toHaveAttribute('aria-busy', 'true');
  await expect(image).toHaveAttribute('src', original);
  await expect(note).toHaveCount(0);
  const during = await editorFrames(stage);
  expect(during).toMatchObject({ missing: 0, loader: 0, scroll: [147] });
  const transition = editorFrames(stage);
  await release(0);
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await expect(image).not.toHaveAttribute('src', original);
  await expect(note).toBeVisible();
  const repainted = await transition;
  expect(repainted).toMatchObject({ missing: 0, loader: 0, scroll: [147] });

  await page.setViewportSize({ width: 1360, height: 900 });
  await expect.poll(pending).toBe(2);
  const canceled = await page.evaluate(() => window.editorImageProof.hold[1].url);
  await page.locator('.edit-page-card').filter({ hasText: '第 2 页' }).click();
  await expect.poll(pending).toBe(3);
  await expect(sheet).toHaveCount(0);
  await release(1);
  await expect.poll(() => page.evaluate((url) => window.editorImageProof.revoked.includes(url), canceled)).toBe(true);
  await expect(sheet).toHaveCount(0);
  await release(2);
  await expect(image).toHaveAttribute('alt', '第 2 页预览');
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await expect(note).toHaveCount(0);
  const recovered = await editorFrames(stage);
  expect(recovered).toMatchObject({ missing: 0, loader: 0 });
  await testInfo.attach('held and recovered editor frames', { body: JSON.stringify({ during, repainted, recovered }), contentType: 'application/json' });
});

test('keeps the center of the visible edited PDF and keyboard focus through magnification', async ({ page }, proof) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  await page.goto('./?lang=en');
  const original = await openingViewFixture({ action: 'fit', layout: 'SinglePage' });
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'Valve details.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original),
  });
  await expect(page.getByLabel('PDF page 5', { exact: true }).locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const zoom = editor.getByLabel('Page zoom', { exact: true });
  const zoomIn = editor.getByRole('button', { name: 'Zoom in', exact: true });
  const zoomOut = editor.getByRole('button', { name: 'Zoom out', exact: true });
  const stage = editor.locator('.edit-stage');
  const sheet = stage.locator('.edit-sheet');
  const image = sheet.locator('img');
  await expect(image).toHaveAttribute('alt', 'Preview of page 5');
  await zoom.selectOption('2');
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await stage.evaluate((element) => element.scrollTo(395, 355));
  const { pending, release } = await holdEditorImages(page);
  await zoomIn.focus();
  const monitor = await stage.evaluateHandle((element) => {
    let frame;
    const frames = [];
    function sample() {
      const raster = element.querySelector('.edit-sheet > img');
      const paper = raster?.getBoundingClientRect();
      const { x, y } = element.getBoundingClientRect();
      const centerX = x + element.clientLeft + element.clientWidth / 2;
      const centerY = y + element.clientTop + element.clientHeight / 2;
      return { view: [x, y, element.clientWidth, element.clientHeight], scroll: [element.scrollLeft, element.scrollTop],
        anchor: paper?.width ? [(centerX - paper.x) / paper.width, (centerY - paper.y) / paper.height] : null,
        dimensions: paper && [paper.width, paper.height], painted: Boolean(raster?.naturalWidth && paper?.width),
        physicalPage: raster?.alt, loading: Boolean(element.querySelector('.edit-loading')),
        focus: document.activeElement?.getAttribute('aria-label') };
    }
    function observe() {
      frames.push(sample());
      frame = requestAnimationFrame(observe);
    }
    frame = requestAnimationFrame(observe);
    return { sample, stop: () => { cancelAnimationFrame(frame); return frames; } };
  });
  const sample = () => monitor.evaluate((observer) => observer.sample());
  const before = await sample();
  expect(before.scroll).toEqual([395, 355]);
  const previous = await image.getAttribute('src');
  await page.keyboard.press('Enter');
  await expect(zoom).toHaveValue('2.5');
  await expect.poll(pending).toBe(1);
  await expect(sheet).toHaveAttribute('aria-busy', 'true');
  await expect(image).toHaveAttribute('src', previous);
  await page.keyboard.press('Enter');
  await page.evaluate(async () => { for (let index = 0; index < 16; index++) await new Promise(requestAnimationFrame); });
  const during = await sample();
  await release(0);
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await expect(image).not.toHaveAttribute('src', previous);
  const after = await sample();
  const frames = await monitor.evaluate((observer) => observer.stop());
  await proof.attach('edited PDF magnification frames', { body: JSON.stringify({ before, during, after, frames }),
    contentType: 'application/json' });
  expect(frames.length).toBeGreaterThan(16);
  expect(after.dimensions[0]).toBeGreaterThan(before.dimensions[0] * 1.2);
  for (const frame of [...frames, during, after]) {
    expect(frame).toMatchObject({ view: before.view, loading: false, painted: true, physicalPage: 'Preview of page 5', focus: 'Zoom in' });
    expect(Math.abs((frame.anchor[0] - before.anchor[0]) * frame.dimensions[0])).toBeLessThanOrEqual(1);
    expect(Math.abs((frame.anchor[1] - before.anchor[1]) * frame.dimensions[1])).toBeLessThanOrEqual(1);
  }
  await expect(zoomIn).toBeFocused();
  await expect(zoomIn).toBeDisabled();
  expect(await pending()).toBe(1);

  await zoomOut.press('Enter');
  await expect(zoom).toHaveValue('2');
  await expect.poll(pending).toBe(2);
  const zoomedOut = await sample();
  await stage.hover();
  await page.mouse.wheel(75, 45);
  await expect.poll(async () => (await sample()).scroll[0]).toBeGreaterThan(zoomedOut.scroll[0] + 40);
  await expect.poll(async () => (await sample()).scroll[1]).toBeGreaterThan(zoomedOut.scroll[1] + 25);
  const scrolled = await sample();
  await release(1);
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  const repainted = await sample();
  expect(repainted.scroll).toEqual(scrolled.scroll);
  await expect(zoomOut).toBeFocused();

  await zoom.selectOption('1');
  await expect.poll(pending).toBe(3);
  await release(2);
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await zoomOut.press('Enter');
  await expect(zoom).toHaveValue('0.75');
  await expect.poll(pending).toBe(4);
  await expect(zoomOut).toBeFocused();
  await page.keyboard.press('Enter');
  await release(3);
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await expect(zoomOut).toBeFocused();
  await expect(zoomOut).toBeDisabled();
  await page.keyboard.press('Tab');
  await expect(zoom).toBeFocused();
  expect(await pending()).toBe(4);
  await proof.attach('zoom out and user scroll', { body: JSON.stringify({ zoomedOut, scrolled, repainted }),
    contentType: 'application/json' });
  await monitor.dispose();
});

async function openZoomedInspectionForm(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?lang=en');
  const source = Buffer.from(await inspectionPacket(true));
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Intake.pdf', mimeType: 'application/pdf', buffer: source });
  await page.getByRole('button', { name: 'Fill form', exact: true }).click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const field = editor.getByRole('group', { name: 'Fillable fields on the page', exact: true }).getByLabel('Intake reference');
  await expect(field).toHaveValue('Original intake');
  await field.fill('Confirmed intake 731');
  await editor.getByRole('combobox', { name: 'Page zoom', exact: true }).selectOption('2.5');
  const stage = editor.locator('.edit-stage');
  const sheet = stage.locator('.edit-sheet');
  const image = sheet.locator('img').first();
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  const original = await image.getAttribute('src');
  await stage.evaluate((element) => element.scrollTo(45, 160));
  const position = () => stage.evaluate((element) => [element.scrollLeft, element.scrollTop]);
  await expect.poll(position).toEqual([45, 160]);
  return { editor, field, stage, sheet, image, original, position };
}

test('downloads pending PDF form values without a blank frame, scroll reset or lost keyboard focus', async ({ page }, proof) => {
  test.setTimeout(60_000);
  const { editor, field, stage, sheet, image, original } = await openZoomedInspectionForm(page);
  const { pending, release } = await holdEditorImages(page);

  const download = editor.getByRole('button', { name: 'Download PDF', exact: true });
  await download.focus();
  const saved = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  await expect.poll(pending).toBe(1);
  const during = await editorFrames(stage);
  const pendingImage = await image.count() ? await image.getAttribute('src') : null;
  const staleFields = await field.count();
  await release(0);
  const output = await saved;
  const bytes = await readFile(await output.path());
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await expect(image).not.toHaveAttribute('src', original);
  const after = await editorFrames(stage);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(pdf.getPageCount()).toBe(32);
  expect(pdf.getForm().getTextField('Intake reference').getText()).toBe('Confirmed intake 731');
  await proof.attach('download paint and viewport', { body: JSON.stringify({ during, after, pendingFrameHeld: pendingImage === original, staleFields }),
    contentType: 'application/json' });
  expect(during.count).toBeGreaterThan(10);
  expect(during).toMatchObject({ missing: 0, loader: 0, scroll: [160], horizontalScroll: [45] });
  expect(after).toMatchObject({ missing: 0, loader: 0, scroll: [160], horizontalScroll: [45] });
  expect(pendingImage).toBe(original);
  expect(staleFields).toBe(0);
  await expect(download).toBeFocused();

  const again = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  await readFile(await (await again).path());
  await expect(download).toBeFocused();
});

test('keeps the zoomed PDF form frame and viewport through undo and redo', async ({ page }, proof) => {
  test.setTimeout(60_000);
  const { editor, field, stage, sheet, image, position } = await openZoomedInspectionForm(page);
  const readFormDownload = async (name) => {
    const [download] = await Promise.all([page.waitForEvent('download'),
      editor.getByRole('button', { name: 'Download PDF', exact: true }).click()]);
    const path = proof.outputPath(`${name}.pdf`);
    await download.saveAs(path);
    const pdf = await PDFDocument.load(await readFile(path), { updateMetadata: false });
    expect(pdf.getPageCount()).toBe(32);
    return pdf.getForm().getTextField('Intake reference').getText();
  };

  expect(await readFormDownload('applied-form')).toBe('Confirmed intake 731');
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  const { pending, release } = await holdEditorImages(page);
  for (const [index, [command, value]] of [
    ['Undo', 'Original intake'], ['Redo', 'Confirmed intake 731'],
  ].entries()) {
    await stage.evaluate((element) => element.scrollTo(45, 160));
    await expect.poll(position).toEqual([45, 160]);
    const original = await image.getAttribute('src');
    await editor.getByRole('button', { name: `${command} PDF edit`, exact: true }).click();
    await expect.poll(pending).toBe(index + 1);
    const held = {
      previousImage: await image.count() ? await image.getAttribute('src') === original : false,
      loader: await stage.locator('.edit-loading').count(),
      position: await position(),
      interactiveFields: await field.count(),
    };
    const frames = held.previousImage ? await editorFrames(stage) : null;
    await release(index);
    await expect(sheet).toHaveAttribute('aria-busy', 'false');
    await expect(image).not.toHaveAttribute('src', original);
    await expect(field).toHaveValue(value);
    const repainted = await editorFrames(stage);
    await proof.attach(`${command.toLowerCase()} paint and viewport`, {
      body: JSON.stringify({ held, frames, repainted }), contentType: 'application/json',
    });
    expect.soft(held).toEqual({ previousImage: true, loader: 0, position: [45, 160], interactiveFields: 0 });
    if (frames) expect.soft(frames).toMatchObject({ missing: 0, loader: 0, scroll: [160], horizontalScroll: [45] });
    expect.soft(repainted).toMatchObject({ missing: 0, loader: 0, scroll: [160], horizontalScroll: [45] });
    expect(await readFormDownload(command.toLowerCase() + '-form')).toBe(value);
  }
});

test('keeps a zoomed form preview in place while opening image export and returning', async ({ page }, proof) => {
  test.setTimeout(60_000);
  const { field, stage, sheet, image, original, position } = await openZoomedInspectionForm(page);
  const { pending, release } = await holdEditorImages(page);

  await (await readerPdfTool(page, 'PDF to images')).click();
  const dialog = page.getByRole('dialog', { name: 'PDF to images', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Image format', exact: true }).selectOption('png');
  await expect.poll(pending).toBe(1);
  await expect(dialog.getByRole('img', { name: 'Image preview of page 1', exact: true })).toBeVisible();
  const held = {
    position: await position(),
    pageVisible: await image.count() ? await image.getAttribute('src') === original : false,
    activeFields: await field.count(),
  };
  const [download] = await Promise.all([page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download previewed page', exact: true }).click()]);
  expect(download.suggestedFilename()).toMatch(/page 1\.png$/u);
  expect((await readFile(await download.path())).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await release(0);
  await expect(sheet).toHaveAttribute('aria-busy', 'false');
  await expect(image).not.toHaveAttribute('src', original);
  const after = await editorFrames(stage);
  await proof.attach('image export and return position', { body: JSON.stringify({ held, after }), contentType: 'application/json' });
  expect(held).toEqual({ position: [45, 160], pageVisible: true, activeFields: 0 });
  expect(after).toMatchObject({ missing: 0, loader: 0, scroll: [160], horizontalScroll: [45] });
  await expect(field).toHaveValue('Confirmed intake 731');
});
