import { readerPdfTool } from './pdf-reader-tool.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { rasterTextPages } from './scan-fixture.js';
import { nativeScanControl, taggedScanControl } from '../pdf-scan-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';
import { toolHref } from '../../src/app/web-locales.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const dialog = (page) => page.getByRole('dialog', { name: 'Straighten scanned pages', exact: true });
const evidence = process.env.STRATA_SCAN_EVIDENCE;
const angleField = (panel) => panel.getByLabel('Correction angle (°)', { exact: true });

async function skewedDocument(page, extra = 0) {
  const normal = await rasterTextPages(page, [
    ['Harbor inspection record', 'Gross weight 1480 kg', 'Seal number 006418', 'Pallet count 17', 'Loading complete'],
    ['现场验收记录', '设备运行正常', '已核对登记编号', 'Harbor route approved', 'Storage bay 27'],
  ]);
  const tilted = await page.evaluate(async (images) => {
    const result = [];
    for (const [index, image] of images.entries()) {
      const canvas = document.createElement('canvas'); canvas.width = 900; canvas.height = 1220;
      const ctx = canvas.getContext('2d');
      const data = Uint8Array.from(atob(image), (letter) => letter.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([data], { type: 'image/png' }));
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.translate(450, 610); ctx.rotate([3.2, -2.4][index] * Math.PI / 180);
      ctx.drawImage(bitmap, -450, -610); bitmap.close();
      result.push(canvas.toDataURL('image/png').split(',')[1]);
    }
    return result;
  }, normal.map((image) => image.toString('base64')));
  const pdf = await PDFDocument.create();
  pdf.setTitle('Synthetic skewed inspection');
  pdf.addPage([450, 610]).drawImage(await pdf.embedPng(Buffer.from(tilted[0], 'base64')), { x: 0, y: 0, width: 450, height: 610 });
  const turned = pdf.addPage([676, 508]);
  turned.setCropBox(17, 23, 610, 450); turned.setRotation(degrees(90));
  turned.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.2));
  turned.drawImage(await pdf.embedPng(Buffer.from(tilted[1], 'base64')), { x: 627, y: 23, width: 450, height: 610, rotate: degrees(90) });
  const cover = pdf.addPage([450, 610]);
  cover.drawText('Original electronic cover', { x: 30, y: 530, size: 20 });
  const field = pdf.getForm().createTextField('Tracking ID');
  field.setText('KEEP-041'); field.addToPage(cover, { x: 30, y: 450, width: 170, height: 28 });
  cover.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [30, 360, 220, 390],
    A: { S: 'URI', URI: PDFString.of('https://example.com/inspection') }, Border: [0, 0, 0] })));
  await pdf.attach(new TextEncoder().encode('source control attachment'), 'control.txt');
  for (let index = 0; index < extra; index++) { const [copy] = await pdf.copyPages(pdf, [0]); pdf.addPage(copy); }
  return Buffer.from(await pdf.save());
}

async function open(page, bytes) {
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Tilted report.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
}

async function launch(page) {
  await page.keyboard.press('Control+/');
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('deskew');
  await finder.getByRole('option', { name: 'Straighten scanned pages', exact: true }).click();
  await expect(dialog(page).getByText(/pages available/)).toBeVisible();
}

async function download(page, panel, label = 'Download straightened PDF') {
  const [item] = await Promise.all([page.waitForEvent('download'), button(panel, label).click()]);
  return readFile(await item.path());
}

async function saveEvidence(name, bytes) {
  if (evidence) { await mkdir(evidence, { recursive: true }); await writeFile(join(evidence, name), bytes); }
}

async function text(bytes, number) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const words = await (await pdf.getPage(number)).getTextContent();
    return words.items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ');
  } finally { await task.destroy(); }
}

for (const width of [1440, 1920]) {
  test(`keeps the scan straightening dialog steady during startup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      const gate = window.straightenStartup = {};
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          this.inspection = /scan-correction\.worker(?:[-.]|\?)/u.test(new URL(url, location.href).pathname);
        }
        postMessage(message, transfer) {
          if (!this.inspection || message.action !== 'inspect' || gate.inspection) return super.postMessage(message, transfer);
          gate.inspection = () => super.postMessage(message, transfer);
        }
      };
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        if (gate.preview || !document.querySelector('.straighten-pdf-dialog[open] .scan-angle-workspace'))
          return encode.call(this, callback, ...args);
        return encode.call(this, blob => { gate.preview = () => callback(blob); }, ...args);
      };
    });
    await page.goto(toolHref('straighten-pdf', 'en'));
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),
      button(page.locator('.tool-page-actions'), 'Choose PDF').press('Enter')]);
    await picker.setFiles({ name: 'Port survey.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await taggedScanControl()) });
    const panel = dialog(page);
    const close = button(panel, 'Close');
    const angle = angleField(panel);
    const frame = () => panel.evaluate(node => {
      const rect = element => element.getBoundingClientRect().toJSON();
      return [node, node.querySelector('.dialog-heading'), node.querySelector('.dialog-actions')].map(rect);
    });
    await expect(button(panel, 'Close dialog')).toBeFocused();
    await expect.poll(() => page.evaluate(() => Boolean(window.straightenStartup.inspection))).toBe(true);
    await close.focus();
    const start = await frame();
    await page.evaluate(() => window.straightenStartup.inspection());
    await expect.poll(() => page.evaluate(() => Boolean(window.straightenStartup.preview))).toBe(true);
    await expect(panel.getByText('Rendering the source page…', { exact: true })).toBeVisible();
    expect(await frame()).toEqual(start);
    const angleBefore = await angle.boundingBox();
    expect(angleBefore.y + angleBefore.height).toBeLessThan(start[2].y);
    await page.evaluate(() => window.straightenStartup.preview());
    await expect.poll(() => panel.locator('.scan-angle-paper img').first().evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    expect(await frame()).toEqual(start);
    expect(await angle.boundingBox()).toEqual(angleBefore);
    await expect(close).toBeFocused();
    await angle.fill('-1\u200e2');
    await expect(angle).toHaveAttribute('aria-invalid', 'true');
    await angle.fill('-12');
    await button(panel, 'Review straightened copy').press('Enter');
    const save = button(panel, 'Download straightened PDF');
    await expect(save).toBeEnabled();
    const saved = await PDFDocument.load(await download(page, panel), { throwOnInvalidObject: true, updateMetadata: false });
    expect(saved.getForm().getTextField('Tracking ID').getText()).toBe('S-0072');
    expect(saved.getPage(0).getCropBox()).toEqual({ x: 23, y: 44, width: 376, height: 480 });
    expect(saved.getPage(0).getRotation().angle).toBe(90);
  });
}

test('reopens a desktop straightened PDF with the visible figure inside its review and close-up', async ({ page }, run) => {
  test.setTimeout(55_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  await page.goto('./?lang=en');
  const original = Buffer.from(await taggedScanControl());
  const outside = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (origin !== url.origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, original);
  await launch(page);
  const panel = dialog(page);
  const panelWidth = () => panel.evaluate((node) => node.getBoundingClientRect().width);
  expect(await panelWidth()).toBeGreaterThanOrEqual(1000);
  await angleField(panel).fill('-12');
  await button(panel, 'Review straightened copy').click();
  await expect(panel.locator('.delivery-comparison img').nth(1)).toBeVisible();
  expect(await panelWidth()).toBeGreaterThanOrEqual(1000);
  expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE === '1') await panel.screenshot({ path: run.outputPath('deskew-desktop-comparison.png') });
  const saved = await download(page, panel);
  const output = await PDFDocument.load(saved, { updateMetadata: false });
  expect(output.getForm().getTextField('Tracking ID').getText()).toBe('S-0072');
  expect(output.getPage(0).getCropBox()).toEqual({ x: 23, y: 44, width: 376, height: 480 });
  expect(output.getPage(0).getRotation().angle).toBe(90);
  await button(panel, 'Close').click();
  expect(await download(page, page, 'Download this PDF')).toEqual(original);
  await button(page, 'Close file').click();
  await open(page, saved);
  await (await readerPdfTool(page, 'Check PDF delivery')).click();
  const preflight = page.getByRole('dialog', { name: 'Check PDF delivery', exact: true });
  await button(preflight, 'Figure descriptions, page 1').click();
  const review = page.getByRole('dialog', { name: 'Review a PDF page', exact: true });
  const frame = review.locator('.figure-preview-frame');
  const outline = frame.locator('.figure-location');
  await expect(outline).toBeVisible();
  const findMarker = () => frame.evaluate(async (container) => {
    const preview = container.querySelector('img');
    await preview.decode();
    const canvas = document.createElement('canvas');
    canvas.width = preview.naturalWidth;
    canvas.height = preview.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(preview, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const bounds = container.querySelector('.figure-location')?.style;
    const [left, top, width, height] = ['left', 'top', 'width', 'height'].map((key) => parseFloat(bounds?.[key]) / 100);
    let count = 0;
    let inside = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 160 || pixels[i + 1] > 60 || pixels[i + 2] > 65) continue;
      const x = ((i / 4) % canvas.width + .5) / canvas.width;
      const y = (Math.floor(i / 4 / canvas.width) + .5) / canvas.height;
      count++;
      if (x >= left && x <= left + width && y >= top && y <= top + height) inside++;
    }
    return { count, inside };
  });
  const full = await findMarker();
  expect(full.count).toBeGreaterThan(100);
  expect(full.inside / full.count).toBeGreaterThan(.97);
  const zoom = review.getByLabel('Page zoom');
  await zoom.selectOption('figure');
  await expect(review.getByText('Figure close-up · Page 1', { exact: true })).toBeVisible();
  const detail = await findMarker();
  expect(detail.count).toBeGreaterThan(100);
  expect(detail.inside / detail.count).toBeGreaterThan(.97);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: run.outputPath('deskew-figure-closeup.png') });
    await writeFile(run.outputPath('deskew-figures-source.pdf'), original);
    await writeFile(run.outputPath('deskew-figures-output.pdf'), saved);
    await writeFile(run.outputPath('deskew-figure-pixels.json'), JSON.stringify({ full, detail }) + '\n');
  }
  expect(outside).toEqual([]);
});

test('detects tilt independently across repeated scans, blank sheets and opposite slopes', async ({ page }) => {
  test.setTimeout(65_000);
  const models = [];
  page.on('request', request => {
    if (request.url().endsWith('/eng.traineddata.gz')) models.push(request.url());
  });
  await page.addInitScript(() => Object.defineProperty(window, 'caches', { value: undefined }));
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.load(await skewedDocument(page));
  // Two identical scans really do have the same slope. The blank pages do not.
  const [duplicate] = await pdf.copyPages(pdf, [0]);
  pdf.insertPage(1, duplicate);
  pdf.insertPage(2, [450, 610]);
  pdf.insertPage(4, [450, 610]);
  await open(page, Buffer.from(await pdf.save()));
  await launch(page);
  const panel = dialog(page);
  const detect = button(panel, 'Detect tilt on selected pages');
  await detect.click();
  await expect(detect).toBeEnabled({ timeout: 40_000 });
  for (const [index, expected] of [-3.2, -3.2, 0, 2.4, 0].entries()) {
    await panel.getByRole('button', { name: new RegExp('^Page ' + (index + 1) + ' ') }).click();
    expect(Number(await angleField(panel).inputValue()), 'page ' + (index + 1)).toBeCloseTo(expected, 0);
  }
  await expect(panel.getByText('3 pages adjusted · 5 pages available', { exact: true })).toBeVisible();
  expect(models).toHaveLength(1);
});

test('straightens bilingual scans with existing OCR, preserves a live cover and searches the reopened correction', async ({ page }) => {
  test.setTimeout(65_000);
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]); });
  await page.goto('./?lang=en');
  const original = await skewedDocument(page);
  await open(page, original);
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const ocr = page.getByRole('dialog', { name: 'Make PDF searchable', exact: true });
  await ocr.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(ocr, 'Recognize scanned text').click();
  const searchable = await download(page, ocr, 'Download searchable PDF');
  await button(ocr, 'Close').click(); await button(page, 'Close file').click();
  await open(page, searchable);
  await launch(page);
  const panel = dialog(page);
  await button(panel, 'Detect tilt on selected pages').click();
  await expect(panel.getByText('2 pages adjusted · 2 pages available', { exact: true })).toBeVisible();
  expect(Number(await angleField(panel).inputValue())).toBeCloseTo(-3.2, 0);
  await panel.getByRole('button', { name: /^Page 2 / }).click();
  expect(Number(await angleField(panel).inputValue())).toBeCloseTo(2.4, 0);
  await panel.getByRole('button', { name: /^Page 3 / }).click();
  await expect(panel.getByText(/This page has fillable fields/)).toBeVisible();
  await expect(angleField(panel)).toBeDisabled();
  await button(panel, 'Review straightened copy').click();
  await expect(panel.getByLabel('Comparison page', { exact: true })).toHaveValue('1');
  const output = await download(page, panel);
  await saveEvidence('searchable-tilted-source.pdf', searchable);
  await saveEvidence('straightened-searchable-result.pdf', output);
  expect(await text(output, 1)).toBe(await text(searchable, 1));
  expect(await text(output, 1)).toContain('1480');
  expect(await text(output, 1)).toContain('006418');
  expect(await text(output, 2)).toBe(await text(searchable, 2));
  expect((await text(output, 2)).replaceAll(' ', '')).toContain('现场验收记录');
  const copy = await PDFDocument.load(output);
  expect(copy.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-041');
  expect(copy.getPage(1).getCropBox()).toEqual({ x: 17, y: 23, width: 610, height: 450 });
  expect(copy.getPage(1).getRotation().angle).toBe(90);
  if (evidence) await page.screenshot({ path: join(evidence, 'straightened-copy.png') });
  await button(panel, 'Close').click();
  const [unchanged] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await unchanged.path())).toEqual(searchable);
  await button(page, 'Close file').click(); await open(page, output);
  await button(page, 'Find').click(); await page.getByLabel('Find PDF text').fill('006418');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  const origin = new URL(page.url()).origin;
  expect(requests.every(([url, method]) => new URL(url).origin === origin && method === 'GET')).toBe(true);
});

test('retains page angles through ranges and bounded page lists and retries a failed copy on a phone', async ({ page }) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker; let failed = false;
    window.Worker = class extends BrowserWorker {
      postMessage(message, transfer) {
        if (message.action === 'fix' && message.payload?.angles && !failed) { failed = true; throw new Error('Synthetic straightening failure'); }
        return super.postMessage(message, transfer);
      }
    };
  });
  await page.goto('./?lang=en'); await open(page, await skewedDocument(page, 12)); await launch(page);
  const panel = dialog(page);
  let releaseModel;
  const modelGate = new Promise((resolve) => { releaseModel = resolve; });
  await page.route('**/eng.traineddata.gz', async (route) => { await modelGate; await route.continue().catch(() => {}); });
  await button(panel, 'Detect tilt on selected pages').click();
  await expect(panel.locator('.download-file')).toContainText('eng.traineddata.gz');
  await button(panel, 'Stop').click();
  releaseModel(); await page.unroute('**/eng.traineddata.gz');
  await expect(button(panel, 'Detect tilt on selected pages')).toBeEnabled();
  await expect(angleField(panel)).toHaveValue('0');
  await angleField(panel).fill('-2.6');
  await panel.getByRole('button', { name: /^Page 2 / }).click(); await angleField(panel).fill('1.2');
  await panel.getByLabel('Pages to straighten').selectOption('range'); await panel.getByLabel('Page range', { exact: true }).fill('1-2');
  await expect(angleField(panel)).toHaveValue('1.2');
  await panel.getByRole('button', { name: /^Page 1 / }).click(); await expect(angleField(panel)).toHaveValue('-2.6');
  await panel.getByLabel('Page range', { exact: true }).fill('1-15');
  await expect(panel.getByRole('navigation', { name: 'Pages for straightening' }).locator('.scan-page-row')).toHaveCount(12);
  await panel.getByLabel('Straighten page 1', { exact: true }).uncheck();
  await panel.getByLabel('Straighten page 1', { exact: true }).check(); await expect(angleField(panel)).toHaveValue('-2.6');
  await button(panel, 'Next pages page').click(); await expect(panel.getByRole('button', { name: /^Page 15 / })).toBeVisible();
  await button(panel, 'Previous pages page').click(); await expect(angleField(panel)).toHaveValue('-2.6');
  await expect(panel.getByRole('img', { name: 'Angle correction preview' })).toBeVisible();
  await expect(panel.getByRole('img', { name: 'Original PDF page' })).toHaveCount(0);
  await button(panel, 'Zoom preview').click(); await expect(button(panel, 'Fit preview')).toHaveAttribute('aria-pressed', 'true');
  await button(panel, 'Review straightened copy').click();
  await expect(panel.getByRole('alert')).toContainText('Synthetic straightening failure');
  await expect(angleField(panel)).toHaveValue('-2.6');
  await button(panel, 'Review straightened copy').click();
  const output = await download(page, panel);
  expect((await PDFDocument.load(output)).getPageCount()).toBe(15);
  expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await saveEvidence('straightened-mobile-result.pdf', output);
  if (evidence) await page.screenshot({ path: join(evidence, 'straightened-mobile.png') });
  await button(panel, 'Close').click(); await button(page, 'Close file').click();
  // OCR closes immediately. The shared PDF parser has a 15-second idle lease.
  await expect.poll(() => page.workers().some(worker => worker.url().includes('/engines/ocr/'))).toBe(false);
  await expect.poll(() => page.workers().length, { timeout: 20_000 }).toBe(0);
});

test('straightens the current editing copy with native mark appearances and leaves its undo history available', async ({ page }) => {
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    window.Worker = class extends BrowserWorker {
      postMessage(message, transfer) {
        if (message.action === 'GetDocRequest' && window.failCorrectionPreview) {
          window.failCorrectionPreview = false; throw new Error('Synthetic correction preview failure');
        }
        return super.postMessage(message, transfer);
      }
    };
  });
  await page.goto('./?lang=en'); const original = Buffer.from(await nativeScanControl()); await open(page, original);
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await button(editor, 'Add text').click();
  await editor.getByRole('complementary', { name: 'Edit options' }).getByRole('textbox', { name: 'Text', exact: true }).fill('Reviewed before straightening');
  await button(editor, 'Place in the middle').click(); await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  const working = await download(page, editor, 'Download PDF');
  await page.evaluate(() => { window.failCorrectionPreview = true; });
  await (await editorPdfTool(page, 'Straighten scanned pages')).click();
  const panel = dialog(page); await expect(angleField(panel)).toBeEnabled(); await angleField(panel).fill('-2');
  await expect(panel.getByRole('alert')).toContainText('Synthetic correction preview failure');
  await button(panel, 'Retry page preview').click();
  await expect(panel.getByRole('img', { name: 'Angle correction preview' })).toBeVisible();
  await expect(angleField(panel)).toHaveValue('-2');
  await button(panel, 'Review straightened copy').click();
  const output = await download(page, panel);
  const copy = await PDFDocument.load(output);
  const notes = copy.getPage(0).node.Annots().asArray().map((ref) => copy.context.lookup(ref));
  const note = notes.find((item) => item.lookup(PDFName.of('Contents'))?.decodeText?.() === 'Reviewed before straightening');
  expect(note).toBeTruthy(); expect(note.lookup(PDFName.of('AP'))).toBeTruthy();
  expect(copy.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-041');
  expect((await text(output, 1))).toContain('Retain selectable original wording');
  await saveEvidence('straightened-editor-original.pdf', working); await saveEvidence('straightened-editor-result.pdf', output);
  await button(panel, 'Close').click(); await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await (await editorPdfTool(page, 'Straighten scanned pages')).click(); await expect(angleField(panel)).toBeEnabled(); await angleField(panel).fill('-2');
  await button(panel, 'Review straightened copy').click(); await button(panel, 'Open straightened copy').click();
  await expect(page.getByRole('heading', { name: /Tilted report.*straightened/, level: 1 })).toBeVisible();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'PDF editor', exact: true })).toHaveCount(0);
  await button(page, 'Close file').click(); await button(page, 'Discard changes').click();
  await expect.poll(() => page.workers().length).toBe(0);
});
