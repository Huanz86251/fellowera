import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { duplexBlankPdf } from '../pdf-blank-pages-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const preview = (dialog, page) => button(dialog, 'Preview page ' + page);
const check = (dialog, page) => dialog.getByRole('checkbox', { name: 'Remove page ' + page, exact: true });
const workerCount = (page) => page.workers().filter((worker) =>
  /\/blank-pages\.worker(?:[.-])/u.test(new URL(worker.url()).pathname)).length;
const editor = (page) => page.getByRole('region', { name: 'PDF editor' });
const overview = (page) => page.getByRole('dialog', { name: 'Page overview', exact: true });
const review = (page) => page.getByRole('dialog', { name: 'Find blank PDF pages', exact: true });
const refs = (pdf) => pdf.getPages().map((item) => item.ref.objectNumber);
const name = PDFName.of;

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Duplex inspection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function find(page, query, result) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill(query);
  await page.getByRole('option', { name: result }).click();
}

async function download(page, path) {
  const pending = page.waitForEvent('download');
  await button(editor(page), 'Download PDF').click();
  await (await pending).saveAs(path);
  return PDFDocument.load(await readFile(path), { throwOnInvalidObject: true, updateMetadata: false });
}

function sameTagRoots(before, after) {
  const bindings = (pdf) => {
    const root = pdf.catalog.lookup(name('StructTreeRoot'));
    const children = root.lookup(name('K')).asArray().map((ref) => pdf.context.lookup(ref));
    return {
      children: children.map((item) => ['S', 'Pg', 'K'].map((key) => String(item.get(name(key))))),
      parents: String(root.lookup(name('ParentTree')).lookup(name('Nums'))),
    };
  };
  expect(bindings(after)).toEqual(bindings(before));
}

test('reviews blank backs before one native page removal and reopens both retained navigation targets', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const bytes = await duplexBlankPdf();
  await writeFile(evidence.outputPath('blank-before.pdf'), bytes);
  const original = await PDFDocument.load(bytes);
  const external = unexpectedPdfRequests(page, baseURL);
  await open(page, bytes);
  await find(page, 'remove blank pages', /^Find blank PDF pages Opens editor$/u);
  const dialog = review(page);
  await expect(dialog).toContainText('Checked 14 of 14 pages');
  for (const index of [2, 9, 11]) await expect(check(dialog, index)).toBeChecked();
  await expect(check(dialog, 6)).not.toBeChecked();
  await preview(dialog, 6).click();
  await expect(dialog.getByRole('img', { name: 'Original page 6' })).toBeVisible();
  await button(dialog, 'Enlarge').click();
  await expect(dialog.locator('.blank-review-paper')).toHaveClass(/enlarged/u);
  await page.screenshot({ path: evidence.outputPath('blank-edges.png') });
  await button(dialog, 'Fit page').click();
  await button(dialog, 'Keep 10').click();
  await preview(dialog, 7).click();
  await expect(dialog.getByRole('region', { name: 'Selected page preview' })).toContainText('Ink on the scan');
  await expect(check(dialog, 7)).toHaveCount(0);
  await preview(dialog, 8).click();
  await expect(dialog.getByRole('region', { name: 'Selected page preview' })).toContainText('Referenced by a link');
  await expect(check(dialog, 8)).toHaveCount(0);
  await button(dialog, 'Review 4').click();
  await expect.poll(() => workerCount(page)).toBe(0);
  await button(dialog, 'Remove 3 pages').click();
  await expect(overview(page)).toContainText('Removed 3 pages. You can undo this edit.');
  await expect(button(overview(page), 'Find blank pages')).toBeFocused();
  await button(overview(page), 'Return to editing').click();
  const result = await download(page, evidence.outputPath('blank-removed.pdf'));
  expect(refs(result)).toEqual(refs(original).filter((_, index) => ![1, 8, 10].includes(index)));
  expect(result.getForm().getTextField('Register ID').getText()).toBe('003021');
  expect(result.getPage(3).getRotation().angle).toBe(270);
  expect(result.getPage(3).node.lookup(name('UserUnit')).asNumber()).toBe(1.25);
  sameTagRoots(original, result);
  await button(editor(page), 'Back to reading').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 1 of 11');
  await button(page.locator('.pdf-sheet-wrap'), 'Open the reserved separator').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 7 of 11');
  await button(page.getByRole('list', { name: 'Bookmark list' }), 'Inspection register').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 4 of 11');
  await expect(page.locator('[data-pdf-paper="4"]')).toContainText('Inspection register');
  expect(external).toEqual([]);
});

test('applies a reviewed group with live form drafts and undoes and redoes that group', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const bytes = await duplexBlankPdf();
  const original = await PDFDocument.load(bytes);
  await open(page, bytes);
  await button(page, 'Fill form').click();
  const fields = editor(page).getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Register ID', { exact: true }).fill('093100');
  await find(page, 'remove blank pages', /^Find blank PDF pages$/u);
  const dialog = review(page);
  await expect(dialog).toContainText('Checked 14 of 14 pages');
  await check(dialog, 6).check();
  await check(dialog, 11).uncheck();
  await button(dialog, 'Remove 3 pages').click();
  const organizer = overview(page);
  await expect(organizer).toContainText('Removed 3 pages');
  await button(organizer, 'Return to editing').click();
  const applied = await download(page, evidence.outputPath('blank-editor-applied.pdf'));
  expect(refs(applied)).toEqual(refs(original).filter((_, index) => ![1, 5, 8].includes(index)));
  expect(applied.getForm().getTextField('Register ID').getText()).toBe('093100');
  await button(editor(page), 'Undo PDF edit').click();
  const undone = await download(page, evidence.outputPath('blank-editor-undone.pdf'));
  expect(refs(undone)).toEqual(refs(original));
  expect(undone.getForm().getTextField('Register ID').getText()).toBe('093100');
  await button(editor(page), 'Redo PDF edit').click();
  const redone = await download(page, evidence.outputPath('blank-editor-redone.pdf'));
  expect(refs(redone)).toEqual(refs(applied));
  expect(redone.getForm().getTextField('Register ID').getText()).toBe('093100');
});

test('stops and resumes narrow blank scanning with the review choices and overview selection retained', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.holdBlankRaster = true;
      window.blankRasters = 0;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          const path = new URL(url, location.href).pathname;
          super(url, options);
          this.blankWorker = /\/blank-pages\.worker(?:[.-])/u.test(path);
        }
        postMessage(message, ...rest) {
          if (this.blankWorker && message?.action === 'check-scan' && ++window.blankRasters >= 3 && window.holdBlankRaster) {
            if (window.failBlankRaster) queueMicrotask(() => this.dispatchEvent(new ErrorEvent('error')));
            return;
          }
          super.postMessage(message, ...rest);
        }
      };
    });
    await open(page, await duplexBlankPdf());
    await find(page, 'organize pages', /^Organize pages Opens editor$/u);
    const organizer = overview(page);
    await button(organizer, 'More page actions').tap();
    await organizer.getByRole('textbox', { name: 'Page range to select' }).fill('1,4,8');
    await button(organizer, 'Select range').tap();
    await button(organizer, 'More page actions').tap();
    await button(organizer, 'Find blank pages').tap();
    const dialog = review(page);
    await expect(dialog).toContainText('Checked 13 of 14 pages');
    await expect.poll(() => workerCount(page)).toBe(1);
    await check(dialog, 2).uncheck();
    await check(dialog, 6).check();
    await button(dialog, 'Stop scan').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => workerCount(page)).toBe(0);
    await expect(button(dialog, 'Continue scan')).toBeFocused();
    await dialog.getByRole('combobox', { name: 'Pages to check' }).selectOption('selected');
    await expect(dialog).toContainText('Checked 3 of 3 pages');
    await expect(button(dialog, 'Remove 0 pages')).toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Pages to check' }).selectOption('all');
    await expect(check(dialog, 2)).not.toBeChecked();
    await expect(check(dialog, 6)).toBeChecked();
    await page.evaluate(() => { window.failBlankRaster = true; });
    await button(dialog, 'Continue scan').press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('Stopped. You can continue reviewing.');
    await expect(dialog).toContainText('Checked 13 of 14 pages');
    await expect(check(dialog, 2)).not.toBeChecked();
    await expect(check(dialog, 6)).toBeChecked();
    await page.evaluate(() => { window.holdBlankRaster = false; });
    await button(dialog, 'Continue scan').press('Enter');
    await expect(dialog).toContainText('Checked 14 of 14 pages');
    await expect(dialog.getByRole('combobox', { name: 'Pages to check' })).toBeFocused();
    await expect(check(dialog, 9)).toBeChecked();
    await preview(dialog, 6).tap();
    await expect(dialog.getByRole('img', { name: 'Original page 6' })).toBeVisible();
    await dialog.getByRole('img', { name: 'Original page 6' }).evaluate((image) => image.scrollIntoView({ block: 'center' }));
    const fit = await dialog.boundingBox();
    expect(fit.x).toBeGreaterThanOrEqual(0);
    expect(fit.x + fit.width).toBeLessThanOrEqual(320);
    for (const control of [button(dialog, 'Close dialog'), button(dialog, 'Back to page overview')]) {
      await expect.poll(() => control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })).toBe(true);
    }
    await page.screenshot({ path: evidence.outputPath('blank-mobile.png') });
    await button(dialog, 'Back to page overview').tap();
    await expect(organizer).toContainText('3 of 14 pages selected');
    await expect(button(organizer, 'Find blank pages')).toBeFocused();
    await button(organizer, 'Back to pages').tap();
    for (const index of [1, 4, 8]) await expect(button(organizer, 'Page ' + index)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => workerCount(page)).toBe(0);
  } finally { await page.close(); }
});

test('reviews pages added to the working copy and keeps one page in an all-blank document', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const pdf = await PDFDocument.create();
  pdf.addPage([260, 400]);
  await open(page, await pdf.save());
  await find(page, 'organize pages', /^Organize pages Opens editor$/u);
  const organizer = overview(page);
  await button(organizer, 'Add blank page').click();
  await expect(organizer).toContainText(/of 2 pages selected/u);
  await button(organizer, 'Find blank pages').click();
  const dialog = review(page);
  await expect(dialog).toContainText('Checked 2 of 2 pages');
  await expect(check(dialog, 1)).toBeChecked();
  await expect(check(dialog, 2)).toBeChecked();
  await expect(button(dialog, 'Remove 2 pages')).toBeDisabled();
  await expect(dialog.getByRole('alert')).toContainText('Keep at least one page in the PDF.');
  await check(dialog, 1).uncheck();
  await button(dialog, 'Remove 1 page').click();
  await expect(organizer).toContainText('Removed 1 page.');
  await button(organizer, 'Return to editing').click();
  expect((await download(page, evidence.outputPath('blank-one-left.pdf'))).getPageCount()).toBe(1);
  await button(editor(page), 'Undo PDF edit').click();
  expect((await download(page, evidence.outputPath('blank-added-undo.pdf'))).getPageCount()).toBe(2);
});
