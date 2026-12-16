import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { noteRevisionSource } from '../pdf-note-revision-fixture.mjs';
import { editorPdfTool, readerPdfTool } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const noteText = 'Check the entry before release · 复核 🧪';

async function downloadedPdf(page, scope = page, action = 'Download PDF') {
  const [download] = await Promise.all([page.waitForEvent('download'), button(scope, action).click()]);
  return PDFDocument.load(await readFile(await download.path()), { updateMetadata: false });
}

function pageNotes(pdf) {
  return pdf.getPages().map(({ node }) => (node.Annots()?.asArray() ?? [])
    .map((ref) => pdf.context.lookup(ref))
    .filter((item) => item instanceof PDFDict && item.get(PDFName.of('Subtype')) === PDFName.of('Text'))
    .map((item) => item.get(PDFName.of('Contents')).decodeText()));
}

test('keeps an unposted sticky note on its original PDF page through tools, download, and explicit discard', async ({ page, context, baseURL }) => {
  test.setTimeout(65_000);
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:/u, (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'sticky-note-draft.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await noteRevisionSource()),
  });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet');
  await expect(sheet.getByAltText('Preview of page 1')).toBeVisible();
  await (await editorPdfTool(page, 'Review')).click();
  const review = page.getByRole('region', { name: 'PDF review' });
  const field = review.getByRole('textbox', { name: 'Note text', exact: true });
  const overlay = sheet.locator('.pending-review-note');
  const notePosition = () => overlay.evaluate(({ style }) => [style.left, style.top, style.width, style.height]);
  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 142, y: 125 } });
  await field.fill(noteText);
  const firstPoint = await notePosition();
  await sheet.click({ position: { x: 192, y: 153 } });
  await expect(field).toHaveValue(noteText);
  const pinned = await notePosition();
  expect(pinned).not.toEqual(firstPoint);

  await button(page, 'Forms').click();
  await page.getByRole('region', { name: 'Fill forms' }).getByRole('textbox', { name: 'Project name', exact: true }).fill('Final form value');
  await (await editorPdfTool(page, 'Review')).click();
  await expect(field).toHaveValue(noteText);
  expect(await notePosition()).toEqual(pinned);
  await button(review, 'Mark text').click();
  await expect(field).toHaveCount(0);
  await button(review, 'Add sticky note').click();
  await expect(field).toHaveValue(noteText);
  expect(await notePosition()).toEqual(pinned);

  await button(page, 'Page 2').click();
  await expect(sheet.getByAltText('Preview of page 2')).toBeVisible();
  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 160, y: 110 } });
  await expect(review.getByText('Unposted sticky note on page 1.', { exact: true })).toBeVisible();
  await expect(button(review, 'Save note')).toHaveCount(0);
  await expect(overlay).toHaveCount(0);
  await button(page, 'Page 1').click();
  await expect(sheet.getByAltText('Preview of page 1')).toBeVisible();
  await expect(field).toHaveValue(noteText);
  expect(await notePosition()).toEqual(pinned);

  await button(page, 'Back to reading').click();
  const confirm = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(confirm).toBeVisible();
  await button(confirm, 'Keep editing').click();
  await expect(field).toHaveValue(noteText);
  await button(page, 'Download PDF').click();
  const reminder = page.getByRole('dialog', { name: 'Unposted sticky note on page 1.', exact: true });
  await expect(button(reminder, 'Back to note')).toBeFocused();
  const unposted = await downloadedPdf(page, reminder, 'Download without this note');
  expect(pageNotes(unposted)).toEqual([[], []]);
  expect(unposted.getForm().getTextField('Project name').getText()).toBe('Final form value');
  await expect(field).toHaveValue(noteText);

  await button(review, 'Save note').click();
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText(noteText);
  const posted = await downloadedPdf(page);
  expect(pageNotes(posted)).toEqual([[noteText], []]);

  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 210, y: 170 } });
  await field.fill('Discard this unposted draft');
  await button(page, 'Page 2').click();
  await button(review, 'Go to page 1').click();
  await expect(field).toHaveValue('Discard this unposted draft');
  await button(page, 'Page 2').click();
  await button(review, 'Discard note').click();
  await expect(button(review, 'Go to page 1')).toHaveCount(0);
  await expect(field).toHaveCount(0);
  expect(pageNotes(await downloadedPdf(page))).toEqual([[noteText], []]);
});

test('keeps an unposted sticky note on its original PDF page when saving from the keyboard or another tool', async ({ page }) => {
  test.setTimeout(65_000);
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Note check.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await noteRevisionSource()),
  });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet[aria-busy=false]');
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await (await editorPdfTool(page, 'Review')).click();
  const review = page.getByRole('region', { name: 'PDF review' });
  const field = review.getByRole('textbox', { name: 'Note text', exact: true });
  const marker = sheet.locator('.pending-review-note');
  const position = () => marker.evaluate(({ style }) => [style.left, style.top]);
  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 162, y: 151 } });
  const original = await position();
  await field.fill('   ');
  expect(pageNotes(await downloadedPdf(page))).toEqual([[], []]);
  await field.fill(noteText);
  await field.press('Control+s');
  const prompt = page.getByRole('dialog', { name: 'Unposted sticky note on page 1.', exact: true });
  const back = button(prompt, 'Back to note');
  await expect(back).toBeFocused();
  await expect(prompt.getByRole('textbox', { name: 'Note text' })).toHaveValue(noteText);
  await back.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(field).toHaveValue(noteText);
  await button(page, 'Page 2').click();
  await button(page, 'Forms').click();
  await button(page, 'Download PDF').click();
  await expect(back).toBeFocused();
  await back.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(noteText);
  await expect(marker).toBeVisible();
  expect(await position()).toEqual(original);
  expect(downloads).toHaveLength(1);
  await button(review, 'Save note').click();
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText(noteText);
  expect(pageNotes(await downloadedPdf(page))).toEqual([[noteText], []]);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  expect(pageNotes(await downloadedPdf(page))).toEqual([[], []]);
  await button(page, 'Redo PDF edit').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  expect(pageNotes(await downloadedPdf(page))).toEqual([[noteText], []]);
  expect(downloads).toHaveLength(4);
});

test('keeps an unposted sticky note on its original PDF page through print, compression and sharing', async ({ page }) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Delivery with note.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await noteRevisionSource()),
  });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet[aria-busy=false]');
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await (await editorPdfTool(page, 'Review')).click();
  const review = page.getByRole('region', { name: 'PDF review' });
  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 150, y: 130 } });
  const field = review.getByRole('textbox', { name: 'Note text', exact: true });
  await field.fill(noteText);
  const prompt = page.getByRole('dialog', { name: 'Unposted sticky note on page 1.', exact: true });
  const back = button(prompt, 'Back to note');
  await field.press('Control+p');
  await expect(back).toBeFocused();
  await expect(prompt.getByText('Print PDF', { exact: true })).toBeVisible();
  await expect(page.locator('iframe.native-print-frame')).toHaveCount(0);
  await back.press('Escape');
  await button(page, 'Compress PDF').click();
  await expect(back).toBeFocused();
  await expect(prompt.getByText('Compress PDF', { exact: true })).toBeVisible();
  await back.press('Escape');
  await button(page, 'Forms').click();
  const project = page.getByRole('region', { name: 'Fill forms' }).getByRole('textbox', { name: 'Project name', exact: true });
  await project.fill('Harbor review');
  await button(page, 'Share PDF').click();
  await expect(back).toBeFocused();
  await expect(prompt.getByText('Share PDF', { exact: true })).toBeVisible();
  const share = page.getByRole('dialog', { name: 'Share this PDF', exact: true });
  await expect(share).toHaveCount(0);
  await button(prompt, 'Continue without this note').click();
  const skipped = await downloadedPdf(page, share, 'Download file');
  expect(pageNotes(skipped)).toEqual([[], []]);
  expect(skipped.getForm().getTextField('Project name').getText()).toBe('Harbor review');
  await button(page, 'Share PDF').click();
  await back.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(noteText);
  await button(review, 'Save note').click();
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText(noteText);
  await button(page, 'Share PDF').click();
  const posted = await downloadedPdf(page, share, 'Download file');
  expect(pageNotes(posted)).toEqual([[noteText], []]);
  expect(posted.getForm().getTextField('Project name').getText()).toBe('Harbor review');
});

test('keeps an unposted sticky note on its original PDF page through reader labels and history', async ({ page, context, baseURL }) => {
  test.setTimeout(65_000);
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:/u, (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'sticky-note-page-labels.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await noteRevisionSource()),
  });
  await button(page, 'Edit PDF').click();
  await button(page, 'Page 2').click();
  const sheet = page.locator('.edit-sheet');
  const physicalPage = sheet.getByAltText('Preview of page 2');
  await expect(physicalPage).toBeVisible();

  const navigation = page.getByRole('complementary', { name: 'Edit page navigation', exact: true });
  const current = navigation.locator('[aria-current=page]');
  const review = page.getByRole('region', { name: 'PDF review', exact: true });
  const field = review.getByRole('textbox', { name: 'Note text', exact: true });
  const save = button(review, 'Save note');
  await (await editorPdfTool(page, 'Review')).click();
  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 154, y: 122 } });
  await field.fill(noteText);
  await expect(save).toBeEnabled();

  const label = 'Review folio';
  await (await readerPdfTool(page, 'Reader page labels')).click();
  const labels = page.getByRole('dialog', { name: 'Reader page labels', exact: true });
  await labels.getByLabel('First physical page', { exact: true }).fill('2');
  await labels.getByLabel('Last physical page', { exact: true }).fill('2');
  await labels.getByLabel('Label style').selectOption('prefix');
  await labels.getByLabel('Text', { exact: true }).fill(label);
  await button(labels, 'Stage range').click();
  await button(labels, 'Apply to PDF').click();
  await expect(labels).toHaveCount(0);

  async function expectEditableDraft() {
    await expect(current).toContainText('Page 2');
    await expect(physicalPage).toBeVisible();
    if (!await review.isVisible()) await (await editorPdfTool(page, 'Review')).click();
    const keepEditing = button(review, 'Keep editing');
    if (await keepEditing.isVisible()) await keepEditing.click();
    await expect(field).toHaveValue(noteText);
    await expect(field).toBeEditable();
    await expect(save).toBeEnabled();
    await expect(sheet.locator('.pending-review-note')).toBeVisible();
  }

  await expect(current).toContainText(label);
  await expectEditableDraft();
  await button(page, 'Undo PDF edit').click();
  await expect(current).not.toContainText(label);
  await expectEditableDraft();
  await button(page, 'Redo PDF edit').click();
  await expect(current).toContainText(label);
  await expectEditableDraft();

  await save.click();
  await expect(review.getByRole('region', { name: 'Selected comment', exact: true })).toContainText(noteText);
  expect(pageNotes(await downloadedPdf(page))).toEqual([[], [noteText]]);
});
