import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { layeredPdf } from '../pdf-layers-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const layerChoice = (dialog) => dialog.getByRole('checkbox', { name: /^Hidden layer content and layer controls/ });
const evidence = process.env.STRATA_LAYER_EVIDENCE;

async function open(page, bytes, filename) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function inspect(page, launch) {
  await (launch ?? await readerPdfTool(page, 'Check PDF privacy')).click();
  const dialog = page.getByRole('dialog', { name: 'Check PDF privacy', exact: true });
  await expect(layerChoice(dialog)).not.toBeChecked();
  return dialog;
}

test('removes hidden layer data in the browser and reopens a copy with editable form fields', async ({ page }) => {
  const source = await layeredPdf();
  if (evidence) await writeFile(join(evidence, 'layer-source.pdf'), source);
  await open(page, source, 'default-view.pdf');
  const dialog = await inspect(page);
  await button(dialog, 'Clear selection').click();
  await layerChoice(dialog).check();
  await button(dialog, 'Preview pages and layers').click();
  const original = dialog.getByRole('img', { name: 'Source PDF · Page 1', exact: true });
  await expect(original).toBeVisible();
  const before = await original.getAttribute('src');
  await dialog.getByRole('combobox', { name: 'Reveal hidden layer in preview' }).selectOption({ label: 'Internal prototype' });
  await expect(original).not.toHaveAttribute('src', before);
  await button(dialog, 'Prepare reviewed copy').click();
  await expect(dialog.getByText('Checked the rewritten copy. All selected counts are zero.')).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Reviewed copy · Page 1', exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Reveal hidden layer in preview' })).toHaveCount(0);
  if (evidence) await page.screenshot({ path: join(evidence, 'layer-preview.png') });
  await button(dialog, 'Next preview page').click();
  await expect(dialog.getByRole('img', { name: 'Reviewed copy · Page 2', exact: true })).toBeVisible();
  const [saved] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download reviewed PDF').click()]);
  expect(saved.suggestedFilename()).toBe('default-view.reviewed.pdf');
  const output = await readFile(await saved.path());
  if (evidence) await writeFile(join(evidence, 'layer-output.pdf'), output);
  const native = await PDFDocument.load(output, { updateMetadata: false });
  expect(native.catalog.has(PDFName.of('OCProperties'))).toBe(false);
  expect(native.getForm().getTextField('Reference number').getText()).toBe('FORM-VISIBLE-47');

  await open(page, output, 'default-view.reviewed.pdf');
  await expect(page.locator('a.pdf-link-overlay')).toHaveAttribute('href', 'https://example.org/layer-release');
  await button(page, 'Fill form').click();
  const field = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Reference number', { exact: true });
  await expect(field).toHaveValue('FORM-VISIBLE-47');
  await field.fill('CHECKED-632');
  await expect(field).toHaveValue('CHECKED-632');
  const [edited] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const final = await PDFDocument.load(await readFile(await edited.path()), { updateMetadata: false });
  expect(final.getForm().getTextField('Reference number').getText()).toBe('CHECKED-632');
});

test('reports unverified layer geometry and allows other privacy choices on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const pdf = await PDFDocument.load(await layeredPdf(), { updateMetadata: false });
  const clipping = pdf.context.register(pdf.context.flateStream('/OC /Draft BDC 24 36 42 82 re W n EMC'));
  pdf.getPage(0).node.addContentStream(clipping);
  await open(page, await pdf.save({ updateFieldAppearances: false }), 'clipped.pdf');
  const dialog = await inspect(page, await readerPdfTool(page, 'Check PDF privacy'));
  await layerChoice(dialog).check();
  await button(dialog, 'Prepare reviewed copy').click();
  await expect(dialog.getByRole('alert')).toContainText('The layer cleanup could not be verified.');
  await expect(button(dialog, 'Download reviewed PDF')).toHaveCount(0);
  await layerChoice(dialog).uncheck();
  await button(dialog, 'Prepare reviewed copy').click();
  await expect(button(dialog, 'Download reviewed PDF')).toBeVisible();
  for (const name of ['Review notes and replies 1', 'Hidden layer content and layer controls 3',
    'Bookmarks 1', 'External link addresses 1', 'Form fields 1']) {
    await expect(dialog.getByRole('checkbox', { name, exact: true })).not.toBeChecked();
  }
  await expect(dialog.getByText('Findings remain in other categories (5).')).toBeVisible();
});
