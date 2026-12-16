import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { mixedPaperPdf } from '../pdf-page-size-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const resizeTitle = 'Resize PDF pages';

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Mixed paper.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function resizeDialog(page) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('fit to a4');
  await page.getByRole('option', { name: /^Resize PDF pages/u }).click();
  const dialog = page.getByRole('dialog', { name: resizeTitle, exact: true });
  await expect(dialog.getByRole('region', { name: 'Page size plan' })).toBeVisible();
  return dialog;
}

async function deliver(page, trigger, evidence) {
  const pending = page.waitForEvent('download');
  await trigger.click();
  await (await pending).saveAs(evidence);
  return PDFDocument.load(await readFile(evidence), { updateMetadata: false, throwOnInvalidObject: true });
}

function pageSizes(doc) {
  return doc.getPages().map((page) => [page.getWidth(), page.getHeight(), page.getRotation().angle]);
}

test('fits a mixed packet to selected Letter pages, compares native paper at one scale and activates a retained named link', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const original = await mixedPaperPdf();
  await writeFile(evidence.outputPath('mixed-before.pdf'), original);
  const external = unexpectedPdfRequests(page, baseURL);
  await open(page, original);
  const dialog = await resizeDialog(page);
  await dialog.getByLabel('Pages to resize').selectOption('range');
  await dialog.getByLabel('Page range', { exact: true }).fill('1–2');
  await dialog.getByLabel('Paper size').selectOption('letter');
  await dialog.getByLabel('Margin on each side').fill('12');
  await expect(dialog.getByRole('status')).toHaveText('2 pages to resize');
  await page.screenshot({ path: evidence.outputPath('mixed-paper-settings.png') });
  await button(dialog, 'Preview resized pages').click();
  const pair = dialog.locator('.paper-comparison-pair img');
  await expect(pair).toHaveCount(2);
  await expect.poll(() => pair.evaluateAll((elements) => elements.every((item) => item.naturalWidth > 0))).toBe(true);
  const scales = await pair.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().width / element.naturalWidth));
  expect(Math.abs(scales[0] - scales[1])).toBeLessThan(.015);
  await page.screenshot({ path: evidence.outputPath('mixed-paper-preview.png') });
  const doc = await deliver(page, button(dialog, 'Download resized PDF'), evidence.outputPath('mixed-letter.pdf'));
  expect(pageSizes(doc)).toEqual([[612, 792, 0], [792, 612, 90], [720, 480, 0]]);
  expect(doc.getForm().getTextField('Shipment reference').getText()).toBe('007419');
  await button(dialog, 'Open resized PDF').click();
  await expect(dialog).toHaveCount(0);
  await button(page.locator('.pdf-sheet-wrap'), 'Go to worksheet').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 3');
  await expect(page.locator('[data-pdf-paper="2"]')).toContainText('Quarterly worksheet');
  expect(external).toEqual([]);
  await expect.poll(() => page.workers().filter((worker) => /\/page-size\.worker(?:[.-])/u.test(new URL(worker.url()).pathname)).length).toBe(0);
});

test('resizes the working copy with pending field values and restores native page sizes with editor undo and redo', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await open(page, await mixedPaperPdf());
  await button(page, 'Fill form').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  const fields = editor.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Shipment reference', { exact: true }).fill('090012');
  const dialog = await resizeDialog(page);
  await dialog.getByLabel('Pages to resize').selectOption('current');
  await dialog.getByLabel('Paper size').selectOption('custom');
  await dialog.getByLabel('Units').selectOption('in');
  await dialog.getByLabel('Paper width', { exact: true }).fill('8');
  await dialog.getByLabel('Paper height', { exact: true }).fill('10');
  await dialog.getByLabel('Margin on each side').fill('.25');
  await dialog.getByLabel('Content scale').selectOption('shrink');
  await button(dialog, 'Preview resized pages').click();
  await button(dialog, 'Apply in editor').click();
  await expect(dialog).toHaveCount(0);
  const applied = await deliver(page, button(editor, 'Download PDF'), evidence.outputPath('editor-applied.pdf'));
  expect(pageSizes(applied)).toEqual([[576, 720, 0], [500, 740, 90], [720, 480, 0]]);
  expect(applied.getForm().getTextField('Shipment reference').getText()).toBe('090012');
  await button(editor, 'Undo PDF edit').click();
  const original = await deliver(page, button(editor, 'Download PDF'), evidence.outputPath('editor-undone.pdf'));
  expect(pageSizes(original)).toEqual([[240, 360, 0], [500, 740, 90], [720, 480, 0]]);
  expect(original.getForm().getTextField('Shipment reference').getText()).toBe('090012');
  await button(editor, 'Redo PDF edit').click();
  const redone = await deliver(page, button(editor, 'Download PDF'), evidence.outputPath('editor-redone.pdf'));
  expect(pageSizes(redone)).toEqual(pageSizes(applied));
});

test('uses narrow controls to keep a blocked page and stops a live resize worker before retrying', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.holdPaperSize = true;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          const path = new URL(url, location.href).pathname;
          super(url, options);
          this.resizeWorker = /\/page-size\.worker(?:[.-])/u.test(path);
        }
        postMessage(message, ...rest) {
          if (this.resizeWorker && message?.action === 'resize' && window.holdPaperSize) return;
          super.postMessage(message, ...rest);
        }
      };
    });
    await open(page, await mixedPaperPdf({ crossing: true }));
    const dialog = await resizeDialog(page);
    await expect(dialog).toContainText('Annotation extends beyond the original crop');
    await expect(button(dialog, 'Preview resized pages')).toBeDisabled();
    await dialog.getByLabel('Keep 1 blocked page unchanged').check();
    await dialog.getByLabel('Paper size').selectOption('a5');
    await button(dialog, 'Preview resized pages').tap();
    const workers = () => page.workers().filter((worker) => /\/page-size\.worker(?:[.-])/u.test(new URL(worker.url()).pathname)).length;
    await expect.poll(workers).toBe(1);
    await button(dialog, 'Stop preparing').tap();
    await expect.poll(workers).toBe(0);
    await expect(dialog.getByLabel('Paper size')).toHaveValue('a5');
    await expect(dialog.getByLabel('Keep 1 blocked page unchanged')).toBeChecked();
    await page.evaluate(() => { window.holdPaperSize = false; });
    await button(dialog, 'Preview resized pages').tap();
    const save = button(dialog, 'Download resized PDF');
    await expect(save).toBeEnabled();
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    await page.screenshot({ path: evidence.outputPath('mixed-paper-mobile.png') });
    const result = await deliver(page, save, evidence.outputPath('excluded-crop.pdf'));
    const sizes = pageSizes(result);
    expect(sizes[0][0]).toBeCloseTo(148 * 72 / 25.4, 4);
    expect(sizes[1]).toEqual([500, 740, 90]);
    expect(sizes[2][1]).toBeCloseTo(210 * 72 / 25.4, 4);
    await button(dialog, 'Close').tap();
    await expect.poll(workers).toBe(0);
  } finally { await page.close(); }
});
