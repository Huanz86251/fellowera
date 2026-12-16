import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { repeatedInspectionPdf } from '../pdf-duplicate-pages-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const review = (page) => page.getByRole('dialog', { name: 'Find repeated PDF pages', exact: true });
const overview = (page) => page.getByRole('dialog', { name: 'Page overview', exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor' });
const check = (scope, number) => scope.getByRole('checkbox', { name: 'Remove page ' + number, exact: true });
const duplicateWorker = /\/duplicate-pages\.worker(?:[.-])/u;
const runningWorkers = (page) => page.workers().filter((worker) => duplicateWorker.test(new URL(worker.url()).pathname)).length;
const refs = (pdf) => pdf.getPages().map(({ ref }) => ref.objectNumber);

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Inspection copies.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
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

test('checks artwork and invisible OCR, keeps referenced copies and downloads the reviewed order', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const bytes = await repeatedInspectionPdf();
  const original = await PDFDocument.load(bytes);
  await writeFile(evidence.outputPath('repeated-source.pdf'), bytes);
  const external = unexpectedPdfRequests(page, baseURL);
  await open(page, bytes);
  await find(page, 'remove duplicate pdf pages', /^Find repeated PDF pages Opens editor$/u);
  const dialog = review(page);
  await button(dialog, 'Find repeated pages').click();
  await expect(button(dialog, 'Matching 2')).toBeVisible();
  await expect(button(dialog, 'Similar scans 1')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Pages 1, 2, 5, 6/u })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('button', { name: /Pages 9, 10/u })).toHaveCount(1);
  await expect(dialog.getByText('Contains a form, link or annotation')).toBeVisible();
  await dialog.getByLabel('Copy A', { exact: true }).selectOption('6');
  await expect(dialog.getByText('Referenced by a link or document structure')).toBeVisible();
  await expect(check(dialog, 6)).toHaveCount(0);
  await expect(dialog.getByRole('img', { name: 'Page 6 · Signature', exact: true })).toBeVisible();
  await button(dialog, 'Slider').click();
  const divider = dialog.getByRole('slider', { name: 'Copy comparison divider' });
  await divider.focus();
  await divider.press('ArrowRight');
  await expect(divider).toHaveValue('51');
  await button(dialog, 'Prefer page 1').click();
  await expect(check(dialog, 1)).not.toBeChecked();
  await expect(button(dialog, 'Remove 2 pages')).toBeEnabled();
  await page.screenshot({ path: evidence.outputPath('repeated-desktop.png') });

  const textDetails = dialog.locator('details.duplicate-text-details');
  await textDetails.getByText('Selectable text', { exact: true }).click();
  await expect(textDetails.getByText('Inspection card 071', { exact: false })).toHaveCount(2);
  await textDetails.getByText('Selectable text', { exact: true }).click();
  const search = dialog.getByRole('searchbox', { name: 'Find a page or label' });
  await search.fill('4');
  await expect(dialog.getByText('No groups match this filter.')).toBeVisible();
  await search.fill('Signature');
  await expect(dialog.getByRole('button', { name: /Pages 1, 2, 5, 6/u })).toHaveCount(1);
  await search.clear();
  await button(dialog, 'Similar scans 1').click();
  await expect(check(dialog, 7)).not.toBeChecked();
  await expect(check(dialog, 8)).not.toBeChecked();
  await expect(dialog.getByText('These scans look similar.', { exact: false })).toBeVisible();
  await expect(dialog.getByText('Mark changed areas')).toBeVisible();
  await check(dialog, 8).check();
  await expect(check(dialog, 7)).toBeDisabled();
  await check(dialog, 8).uncheck();
  await expect.poll(() => runningWorkers(page)).toBe(0);
  await button(dialog, 'Remove 2 pages').click();
  await expect(overview(page)).toContainText('Removed 2 pages. You can undo this edit.');
  await expect(button(overview(page), 'Find repeated pages')).toBeFocused();
  await button(overview(page), 'Return to editing').click();
  const result = await download(page, evidence.outputPath('repeated-result.pdf'));
  expect(refs(result)).toEqual(refs(original).filter((_, index) => ![1, 9].includes(index)));
  expect(result.getForm().getTextField('Register ID').getText()).toBe('003021');
  await button(editor(page), 'Back to reading').click();
  await button(page.getByRole('list', { name: 'Bookmark list' }), 'Signature copy').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 5 of 11');
  expect(external).toEqual([]);
});

test('stops a live confirmation at 320 pixels and resumes the same selected pages', async ({ browser }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true });
  try {
    await context.addInitScript(() => {
      window.delayedDuplicateConfirmation = 0;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          const path = new URL(url, location.href).pathname;
          this.duplicateReview = /\/duplicate-pages\.worker(?:[.-])/u.test(path);
        }
        postMessage(message, transfer) {
          if (this.duplicateReview && message.action === 'hash-raster') {
            if (!window.delayedDuplicateConfirmation) {
              window.delayedDuplicateConfirmation++;
              return;
            }
            if (window.failDuplicateConfirmation) {
              queueMicrotask(() => this.dispatchEvent(new ErrorEvent('error')));
              return;
            }
          }
          return super.postMessage(message, transfer);
        }
      };
    });
    const page = await context.newPage();
    await open(page, await repeatedInspectionPdf());
    await find(page, 'organize pages', /^Organize pages Opens editor$/u);
    const organizer = overview(page);
    await button(organizer, 'More page actions').tap();
    await organizer.getByRole('textbox', { name: 'Page range' }).fill('7-10');
    await button(organizer, 'Select range').click();
    await button(organizer, 'More page actions').tap();
    await button(organizer, 'Find repeated pages').tap();
    const dialog = review(page);
    await dialog.getByLabel('Pages to check').selectOption('selected');
    await button(dialog, 'Find repeated pages').tap();
    await expect.poll(() => page.evaluate(() => window.delayedDuplicateConfirmation)).toBe(1);
    await expect.poll(() => runningWorkers(page)).toBe(1);
    await button(dialog, 'Stop scan').press('Enter');
    await expect.poll(() => runningWorkers(page)).toBe(0);
    await expect(dialog).toContainText('Verified 0 of 2 possible matches');
    await expect(button(dialog, 'Continue scan')).toBeFocused();
    await page.evaluate(() => { window.failDuplicateConfirmation = true; });
    await button(dialog, 'Continue scan').press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('Stopped. You can continue reviewing.');
    await expect(dialog).toContainText('Verified 0 of 2 possible matches');
    await page.evaluate(() => { window.failDuplicateConfirmation = false; });
    await button(dialog, 'Continue scan').press('Enter');
    await expect(button(dialog, 'Matching 1')).toBeVisible();
    await expect(button(dialog, 'Similar scans 1')).toBeVisible();
    await expect(dialog.locator('.duplicate-group').first()).toBeFocused();
    await expect(dialog.getByRole('button', { name: /Pages 9, 10/u })).toHaveCount(1);
    await expect(dialog.getByRole('button', { name: /Pages 1, 2, 5, 6/u })).toHaveCount(0);
    await button(dialog, 'Similar scans 1').tap();
    await check(dialog, 8).tap();
    await expect(button(dialog, 'Remove 2 pages')).toBeVisible();
    const bounds = await button(dialog, 'Remove 2 pages').boundingBox();
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: evidence.outputPath('repeated-mobile.png') });
    await button(dialog, 'Back to overview').tap();
    await expect(organizer).toContainText('4 of 13 pages selected');
    await expect(button(organizer, 'Find repeated pages')).toBeFocused();
  } finally { await context.close(); }
});

test('checks copies added in the editor and keeps the last page through grouped undo', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  const original = await PDFDocument.create();
  original.addPage([480, 620]).drawText('One copy is enough', { x: 60, y: 460 });
  await open(page, await original.save());
  await find(page, 'organize pages', /^Organize pages Opens editor$/u);
  const organizer = overview(page);
  await expect(button(organizer, 'Find repeated pages')).toBeDisabled();
  await button(organizer, 'Duplicate selected').click();
  await expect(button(organizer, 'Find repeated pages')).toBeEnabled();
  await button(organizer, 'Find repeated pages').click();
  const dialog = review(page);
  await button(dialog, 'Find repeated pages').click();
  await expect(button(dialog, 'Matching 1')).toBeVisible();
  await expect(check(dialog, 1)).toBeDisabled();
  await expect(check(dialog, 2)).toBeChecked();
  await button(dialog, 'Prefer last').click();
  await expect(check(dialog, 1)).toBeChecked();
  await expect(check(dialog, 2)).toBeDisabled();
  await button(dialog, 'Remove 1 page').click();
  await expect(organizer).toContainText('Removed 1 page.');
  await button(organizer, 'Return to editing').click();
  const applied = await download(page, evidence.outputPath('repeated-single-retained.pdf'));
  expect(applied.getPageCount()).toBe(1);
  expect(refs(applied)).not.toEqual(refs(original));
  await button(editor(page), 'Undo PDF edit').click();
  const undone = await download(page, evidence.outputPath('repeated-restored.pdf'));
  expect(undone.getPageCount()).toBe(2);
  expect(refs(undone)[1]).toEqual(refs(applied)[0]);
  await button(editor(page), 'Redo PDF edit').click();
  const redone = await download(page, evidence.outputPath('repeated-redone.pdf'));
  expect(refs(redone)).toEqual(refs(applied));
});

test('removes a manually reviewed scan while retaining live values through undo and redo', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  const bytes = await repeatedInspectionPdf();
  const original = await PDFDocument.load(bytes);
  await open(page, bytes);
  await button(page, 'Open page jump').click();
  const jump = page.getByRole('dialog', { name: 'Jump to page', exact: true }).getByLabel('Jump to page', { exact: true });
  await jump.fill('#13');
  await expect(jump).toHaveValue('#13');
  await jump.press('Enter');
  await expect(page.locator('.pdf-location')).toContainText('Page 13 of 13');
  await button(page, 'Fill form').click();
  const fields = editor(page).getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Register ID', { exact: true }).first().fill('093100');
  await find(page, 'find duplicate pages', /^Find repeated PDF pages$/u);
  const dialog = review(page);
  await dialog.getByLabel('Pages to check', { exact: true }).selectOption('range');
  await dialog.getByLabel('Physical page numbers', { exact: true }).fill('7-8');
  await button(dialog, 'Find repeated pages').click();
  await expect(button(dialog, 'Similar scans 1')).toBeVisible();
  await expect(button(dialog, 'Remove 0 pages')).toBeDisabled();
  await check(dialog, 7).check();
  await button(dialog, 'Remove 1 page').click();
  await expect(overview(page)).toContainText('Removed 1 page.');
  await button(overview(page), 'Return to editing').click();
  const result = await download(page, evidence.outputPath('repeated-scan-result.pdf'));
  expect(refs(result)).toEqual(refs(original).filter((_, index) => index !== 6));
  expect(result.getForm().getTextField('Register ID').getText()).toBe('093100');
  await button(editor(page), 'Undo PDF edit').click();
  const undone = await download(page, evidence.outputPath('repeated-scan-undone.pdf'));
  expect(refs(undone)).toEqual(refs(original));
  expect(undone.getForm().getTextField('Register ID').getText()).toBe('093100');
  await button(editor(page), 'Redo PDF edit').click();
  const redone = await download(page, evidence.outputPath('repeated-scan-redone.pdf'));
  expect(refs(redone)).toEqual(refs(result));
  expect(redone.getForm().getTextField('Register ID').getText()).toBe('093100');
});
