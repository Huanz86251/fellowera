import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { privacyPdf } from '../pdf-fixture.mjs';
import { readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const name = PDFName.of;
const button = (root, name) => root.getByRole('button', { name, exact: true });
const inspector = (page) => page.getByRole('dialog', { name: 'Check PDF privacy', exact: true });
const evidence = process.env.STRATA_PRIVACY_EVIDENCE;

async function open(page, bytes, filename) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function previewPixels(image) {
  return image.evaluate(async (element) => {
    await element.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 192;
    canvas.height = 256;
    canvas.getContext('2d').drawImage(element, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  });
}

async function download(page, dialog, filename) {
  const [saved] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download reviewed PDF').click()]);
  expect(saved.suggestedFilename()).toBe(filename);
  const bytes = await readFile(await saved.path());
  if (evidence) await writeFile(join(evidence, filename), bytes);
  return PDFDocument.load(bytes, { updateMetadata: false });
}

test('reviews hidden content before sharing, compares page images and exports the checked native PDF', async ({ page }) => {
  const bytes = await privacyPdf();
  if (evidence) await writeFile(join(evidence, 'privacy-source.pdf'), bytes);
  const outside = unexpectedPdfRequests(page, test.info().project.use.baseURL);
  await open(page, bytes, 'privacy.pdf');
  await expect(page.locator('a.pdf-link-overlay')).toHaveAttribute('href', 'https://example.org/release');
  await button(page, 'Share PDF').click();
  await button(page.getByRole('dialog', { name: 'Share this PDF' }), 'Check PDF privacy').click();
  const dialog = inspector(page);
  const hidden = dialog.getByRole('checkbox', { name: /^Annotations hidden on screen/ });
  await expect(hidden).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /^Document properties and XMP/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /^Scripts and automatic actions/ })).not.toBeChecked();
  await button(dialog, 'Preview pages and layers').click();
  const sourcePreview = dialog.getByRole('img', { name: 'Source PDF · Page 1', exact: true });
  const defaultPixels = await previewPixels(sourcePreview);
  const layers = dialog.getByRole('combobox', { name: 'Reveal hidden layer in preview' });
  const defaultUrl = await sourcePreview.getAttribute('src');
  await layers.selectOption({ label: 'Internal draft layer' });
  await expect(sourcePreview).not.toHaveAttribute('src', defaultUrl);
  expect(await previewPixels(sourcePreview)).not.toBe(defaultPixels);
  await layers.selectOption({ label: 'Default appearance' });
  await expect.poll(() => previewPixels(sourcePreview)).toBe(defaultPixels);

  await button(dialog, 'Select all').click();
  await dialog.getByRole('checkbox', { name: /^Hidden layer content and layer controls/ }).uncheck();
  await dialog.getByRole('checkbox', { name: /^Form fields/ }).uncheck();
  await dialog.getByRole('checkbox', { name: /^External link addresses/ }).uncheck();
  await dialog.getByText('Checked categories · 13').click();
  await expect(dialog.locator('.privacy-coverage')).toContainText('Bookmarks · 0');
  await expect(dialog.locator('.privacy-coverage')).toContainText('outside cropped edges');
  await dialog.getByText('Checked categories · 13').click();
  await button(dialog, 'Prepare reviewed copy').click();
  await expect(dialog.getByText('Checked the rewritten copy. All selected counts are zero.')).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Reviewed copy · Page 1', exact: true })).toBeVisible();
  if (evidence) await page.screenshot({ path: join(evidence, 'privacy-desktop.png') });
  await button(dialog, 'Next preview page').click();
  await expect(dialog.getByRole('img', { name: 'Reviewed copy · Page 2', exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Preview file' }).selectOption({ label: 'Source PDF' });
  await expect(dialog.getByRole('img', { name: 'Source PDF · Page 2', exact: true })).toBeVisible();

  const copy = await download(page, dialog, 'privacy.reviewed.pdf');
  expect(copy.getPageCount()).toBe(2);
  expect(copy.getPage(1).getCropBox()).toEqual({ x: 15, y: 21, width: 480, height: 350 });
  expect(copy.getPage(1).getRotation().angle).toBe(90);
  expect(copy.catalog.has(name('Metadata'))).toBe(false);
  expect(copy.catalog.has(name('PieceInfo'))).toBe(false);
  expect(copy.catalog.has(name('OpenAction'))).toBe(false);
  expect(copy.catalog.lookup(name('AcroForm'), PDFDict).has(name('XFA'))).toBe(false);
  expect(copy.catalog.has(name('OCProperties'))).toBe(true);
  expect(copy.getForm().getTextField('Case number').getText()).toBe('KEEP-081');
  await button(dialog, 'Close').click();
  await expect(page.locator('a.pdf-link-overlay')).toHaveAttribute('href', 'https://example.org/release');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('selectively checks the editing copy with its latest form entry', async ({ page }) => {
  // Editable AcroForm only. The full privacy test above keeps the alternate XFA template.
  await open(page, await privacyPdf({ xfa: false }), 'in-progress.pdf');
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page' });
  await fields.getByLabel('Case number', { exact: true }).fill('READY-204');
  await button(page, 'Editing tools').click();
  await (await readerPdfTool(page, 'Check PDF privacy')).click();
  const dialog = inspector(page);
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: /^Document properties and XMP/ }).check();
  await expect(dialog.getByRole('checkbox', { name: /^Review notes and replies/ })).not.toBeChecked();
  await button(dialog, 'Prepare reviewed copy').click();
  await expect(dialog.getByText(/Findings remain in other categories \(\d+\)\./)).toBeVisible();
  const copy = await download(page, dialog, 'in-progress.edited.reviewed.pdf');
  expect(copy.getForm().getTextField('Case number').getText()).toBe('READY-204');
  expect(copy.context.trailerInfo.Info).toBeUndefined();
  const annotations = copy.getPage(0).node.Annots().asArray().map((ref) => copy.context.lookup(ref));
  expect(annotations.some((annotation) => annotation.get(name('Subtype')) === name('Text'))).toBe(true);
  await button(dialog, 'Close').click();
  await expect(fields.getByLabel('Case number', { exact: true })).toHaveValue('READY-204');
});

test('keeps protection read-only and fits the privacy controls on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const marked = await PDFDocument.load(await privacyPdf(), { updateMetadata: false });
  const signature = marked.context.register(marked.context.obj({ Type: name('Sig'), ByteRange: [0, 120, 180, 80] }));
  marked.catalog.set(name('Perms'), marked.context.obj({ DocMDP: signature }));
  await open(page, await marked.save({ updateFieldAppearances: false }), 'signed-sample.pdf');
  await (await readerPdfTool(page, 'Check PDF privacy')).click();
  const dialog = inspector(page);
  await expect(dialog.getByText('You can review the findings. The digitally signed PDF is kept intact.')).toBeVisible();
  await expect(dialog.getByText('Private application data', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Prepare reviewed copy')).toHaveCount(0);
  await button(dialog, 'Preview pages and layers').click();
  await expect(dialog.getByRole('img', { name: 'Source PDF · Page 1', exact: true })).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  if (evidence) await page.screenshot({ path: join(evidence, 'privacy-mobile-readonly.png') });
  await button(dialog, 'Close').click();

  const encrypted = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await open(page, encrypted, 'locked.pdf');
  await page.getByLabel('PDF password', { exact: true }).fill('synthetic-fixture-reader');
  await button(page, 'Unlock').click();
  await (await readerPdfTool(page, 'Check PDF privacy')).click();
  await expect(dialog.getByText('Open an unencrypted copy to check this password-protected PDF.')).toBeVisible();
  await expect(button(dialog, 'Download reviewed PDF')).toHaveCount(0);
});
