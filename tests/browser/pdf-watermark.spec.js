import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { ownedPageObjects } from '../../src/pdf/page-objects.js';
import { inspectWatermarks, prepareWatermarks } from '../../src/pdf/watermark-file.js';
import { defaultWatermark } from '../../src/pdf/watermark.js';
import { repeatedInspectionPdf } from '../pdf-duplicate-pages-fixture.mjs';
import { watermarkImage } from '../pdf-watermark-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const title = 'Add or edit PDF watermarks';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const workers = (page) => page.workers().filter((worker) => /\/watermark\.worker(?:[.-])/u.test(new URL(worker.url()).pathname)).length;
const spin = (dialog, name) => dialog.getByRole('spinbutton', { name, exact: true });
const select = (dialog, name) => dialog.getByRole('combobox', { name, exact: true });

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Inspection packet.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function tool(page) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('add watermark');
  await page.getByRole('option', { name: /^Add or edit PDF watermarks/u }).click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog.getByText('Watermark settings', { exact: true })).toBeVisible({ timeout: 15_000 });
  return dialog;
}

async function range(dialog, value) {
  await select(dialog, 'Page scope').selectOption('range');
  await dialog.getByLabel('Physical page numbers', { exact: true }).fill(value);
}

async function preview(dialog, action = 'Preview watermark') {
  await button(dialog, action).click();
  await expect(button(dialog, 'Apply in editor')).toBeEnabled();
  const comparison = dialog.getByRole('region', { name: 'Review the watermarked PDF' });
  await expect(comparison).toBeFocused();
  return comparison;
}

async function deliver(page, scope, evidence, name) {
  const pending = page.waitForEvent('download');
  await button(scope, 'Download PDF').click();
  const path = evidence.outputPath(name);
  await (await pending).saveAs(path);
  const bytes = await readFile(path);
  return { bytes, groups: (await inspectWatermarks(bytes)).groups };
}

test('places bilingual text on a range and groups the applied edit in PDF history', async ({ page, baseURL }, evidence) => {
  test.setTimeout(80_000);
  const bytes = await repeatedInspectionPdf();
  await writeFile(evidence.outputPath('watermark-source.pdf'), bytes);
  const external = unexpectedPdfRequests(page, baseURL);
  await open(page, bytes);
  const dialog = await tool(page);
  await range(dialog, '8–10');
  await dialog.getByRole('textbox', { name: 'Watermark text', exact: true }).fill('内部审阅 INTERNAL 014\nReview before signing');
  await spin(dialog, 'Text size (pt)').fill('32');
  await spin(dialog, 'Opacity (%)').fill('32');
  await expect(dialog.getByText('3 of 13 pages selected')).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Original page 8', exact: true })).toBeVisible();
  const pin = dialog.getByRole('button', { name: /^Watermark position/u });
  await pin.press('Shift+ArrowRight');
  await expect(spin(dialog, 'Horizontal position (%)')).toHaveValue('60');
  const box = await pin.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 15, { steps: 5 });
  await page.mouse.up();
  await expect(spin(dialog, 'Horizontal position (%)')).not.toHaveValue('60');
  await select(dialog, 'Placement preset').selectOption('4');
  await page.screenshot({ path: evidence.outputPath('watermark-settings.png') });

  const comparison = await preview(dialog);
  const jump = comparison.getByRole('textbox', { name: 'Comparison page', exact: true });
  await jump.fill('9'); await jump.press('Enter');
  await expect(comparison.getByRole('img', { name: 'Updated page 9' })).toBeVisible();
  await expect.poll(() => workers(page)).toBe(1);
  await page.screenshot({ path: evidence.outputPath('watermark-comparison.png') });
  const result = await deliver(page, dialog, evidence, 'watermark-text.pdf');
  expect(result.groups[0].pages).toEqual([8, 9, 10]);
  await button(dialog, 'Apply in editor').click();
  await expect(dialog).toBeHidden();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  expect((await deliver(page, editor, evidence, 'watermark-applied.pdf')).groups[0].pages).toEqual([8, 9, 10]);
  await button(editor, 'Undo PDF edit').click();
  await expect(button(editor, 'Redo PDF edit')).toBeEnabled();
  expect((await deliver(page, editor, evidence, 'watermark-undone.pdf')).groups).toEqual([]);
  await button(editor, 'Redo PDF edit').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  const reopen = await tool(page);
  await expect(select(reopen, 'Choose watermark')).toContainText('内部审阅 INTERNAL 014');
  expect(external).toEqual([]);
});

test('recovers a transparent image from a downloaded PDF and selectively updates or removes it', async ({ page }, evidence) => {
  test.setTimeout(85_000);
  const bytes = await repeatedInspectionPdf();
  await writeFile(evidence.outputPath('watermark-source.pdf'), bytes);
  await open(page, bytes);
  let dialog = await tool(page);
  await button(dialog, 'Image').click();
  await dialog.getByLabel('Choose image', { exact: true }).setInputFiles({ name: 'Review mark.png', mimeType: 'image/png', buffer: watermarkImage });
  await expect(dialog.getByRole('img', { name: 'Selected watermark image' })).toBeVisible();
  await range(dialog, '8-10');
  await spin(dialog, 'Clockwise rotation (°)').fill('27');
  await spin(dialog, 'Opacity (%)').fill('65');
  await preview(dialog);
  const initial = await deliver(page, dialog, evidence, 'watermark-image.pdf');
  expect(initial.groups[0].pages).toEqual([8, 9, 10]);
  await open(page, initial.bytes);
  dialog = await tool(page);
  await select(dialog, 'Choose watermark').selectOption(initial.groups[0].id);
  await expect(dialog.getByLabel('Replace image')).toBeVisible();
  await expect(spin(dialog, 'Opacity (%)')).toHaveValue('65');
  await select(dialog, 'Layer').selectOption('behind');
  await select(dialog, 'Placement preset').selectOption('8');
  await range(dialog, '8, 9, 11');
  await preview(dialog);
  const updated = await deliver(page, dialog, evidence, 'watermark-image-updated.pdf');
  expect(updated.groups[0].pages).toEqual([8, 9, 11]);
  expect(updated.groups[0].settings.layer).toBe('behind');
  await open(page, updated.bytes);
  dialog = await tool(page);
  await select(dialog, 'Choose watermark').selectOption(updated.groups[0].id);
  await button(dialog, 'Remove').click();
  await range(dialog, '8–10');
  await expect(dialog.getByText('2 of 13 pages selected')).toBeVisible();
  await preview(dialog, 'Preview removal');
  const removed = await deliver(page, dialog, evidence, 'watermark-image-removed.pdf');
  expect(removed.groups[0].pages).toEqual([11]);
});

test('removes a managed watermark while keeping another drawing with the same resource', async ({ page }, evidence) => {
  const source = await prepareWatermarks(await repeatedInspectionPdf(), { selected: [8],
    settings: { ...defaultWatermark, kind: 'image', imageName: 'Shared artwork.png', x: 50, y: 20, width: 36 },
    photo: new Blob([watermarkImage]), signal: new AbortController().signal });
  const document = await PDFDocument.load(source.bytes);
  const name = PDFName.of, native = document.getPage(7);
  const [mark] = ownedPageObjects(native, name('StrataWatermark'), 'StrataWatermark');
  const inline = 'q 2 0 0 2 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G ID % EI Q ';
  const reused = inline + 'q 130 0 0 130 70 80 cm ' + mark.key.asString().replace('-', '#2d') + ' Do Q\n';
  native.node.addContentStream(document.context.register(document.context.flateStream(reused)));
  const bytes = await document.save({ updateFieldAppearances: false });
  await writeFile(evidence.outputPath('shared-drawing-source.pdf'), bytes);
  await open(page, bytes);
  const dialog = await tool(page);
  await select(dialog, 'Choose watermark').selectOption((await inspectWatermarks(bytes)).groups[0].id);
  await button(dialog, 'Remove').click();
  await preview(dialog, 'Preview removal');
  const clean = await deliver(page, dialog, evidence, 'shared-drawing-kept.pdf');
  expect(clean.groups).toEqual([]);
  const reopened = await PDFDocument.load(clean.bytes, { throwOnInvalidObject: true });
  expect(reopened.getPage(7).node.Resources().lookup(name('XObject')).get(mark.key)).toBeDefined();
});

test('stops a live build and keeps placement settings at 320 pixels', async ({ browser }, evidence) => {
  test.setTimeout(65_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
  try {
    await context.addInitScript(() => {
      let held = false;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          const target = new URL(url, location.href);
          super(url, options);
          this.watermark = /\/watermark\.worker(?:[.-])/u.test(target.pathname);
        }
        postMessage(message, transfer) {
          if (this.watermark && message.action === 'prepare' && !held) { held = true; return; }
          return super.postMessage(message, transfer);
        }
      };
    });
    const page = await context.newPage();
    await open(page, await repeatedInspectionPdf());
    const dialog = await tool(page);
    await range(dialog, '9-10');
    await select(dialog, 'Placement preset').selectOption('0');
    await expect.poll(() => workers(page)).toBe(1);
    const inspector = page.workers().find((worker) => /watermark\.worker/u.test(worker.url()));
    await button(dialog, 'Preview watermark').tap();
    expect(page.workers()).toContain(inspector);
    await expect.poll(() => workers(page)).toBe(1);
    await button(dialog, 'Stop').tap();
    await expect.poll(() => workers(page)).toBe(0);
    await expect(dialog.getByLabel('Physical page numbers')).toHaveValue('9-10');
    await expect(select(dialog, 'Placement preset')).toHaveValue('0');
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: evidence.outputPath('watermark-narrow.png') });
    await preview(dialog);
    await button(dialog, 'Change settings').tap();
    await expect(dialog.getByRole('heading', { name: 'Watermark settings' })).toBeFocused();
    await expect(dialog.getByLabel('Physical page numbers')).toHaveValue('9-10');
  } finally { await context.close(); }
});
