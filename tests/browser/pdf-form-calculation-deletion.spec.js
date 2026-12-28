import { expect, test } from '@playwright/test';
import { editorPdfTool } from './pdf-reader-tool.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { calculatedFormPdf } from '../pdf-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const designer = (page) => page.getByRole('region', { name: 'Design fillable form', exact: true });
const pageFields = (page) => page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
const name = PDFName.of;

async function openForm(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Order design.pdf', mimeType: 'application/pdf', buffer: bytes });
  await button(page, 'Fill form').click();
}

async function removeUnits(page) {
  const design = designer(page);
  await button(design, 'Units').click();
  await button(design, 'Delete field').click();
  await button(design, 'Confirm field deletion').click();
}

async function download(page, proof, label) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const path = proof.outputPath(`${label}.pdf`);
  await (await pending).saveAs(path);
  const bytes = await readFile(path);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return { bytes, pdf, form: pdf.getForm() };
}

test('protects a calculated input until its existing rule is repaired', async ({ page, baseURL }, proof) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = Buffer.from(await calculatedFormPdf());
  await writeFile(proof.outputPath('source.pdf'), source);
  const outside = unexpectedPdfRequests(page, baseURL);
  await openForm(page, source);
  await (await editorPdfTool(page, 'Design form')).click();
  const design = designer(page);
  await removeUnits(page);
  const retained = await download(page, proof, 'after-attempt');
  expect(retained.form.getFieldMaybe('Units')?.getName()).toBe('Units');
  expect(retained.bytes.equals(source)).toBe(true);
  await expect(design.getByRole('alert')).toContainText('The calculation for “Line subtotal” uses this field. Edit that calculation in Field calculations');
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();

  await button(design, 'Field calculations').click();
  const dialog = page.getByRole('dialog', { name: 'Field calculations', exact: true });
  await dialog.getByRole('combobox', { name: 'Result field', exact: true }).selectOption({ label: 'Line subtotal' });
  const inputs = dialog.getByRole('region', { name: 'Fields to calculate from', exact: true });
  await inputs.getByRole('checkbox', { name: 'Discount rate', exact: true }).check();
  await inputs.getByRole('checkbox', { name: 'Units', exact: true }).uncheck();
  await button(dialog, 'Apply calculation').click();
  await expect(dialog).toHaveCount(0);

  await removeUnits(page);
  await expect(button(design, 'Units')).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  await expect(button(design, 'Units')).toBeVisible();
  await button(page, 'Redo PDF edit').click();
  await expect(button(design, 'Units')).toHaveCount(0);
  const designed = await download(page, proof, 'repaired-design');
  const rule = designed.form.getTextField('Line subtotal').acroField.dict.lookup(name('AA')).lookup(name('C')).lookup(name('JS')).decodeText();
  expect(rule).toBe('AFSimple_Calculate("PRD", new Array("Unit amount", "Discount rate"));');
  expect(designed.form.getFieldMaybe('Units')).toBeUndefined();

  await openForm(page, designed.bytes);
  const fields = pageFields(page);
  const amount = fields.getByRole('textbox', { name: 'Unit amount', exact: true });
  await amount.click();
  await amount.press('Control+a');
  await amount.pressSequentially('80');
  await expect(amount).toHaveValue('80');
  await expect(fields.locator('output[aria-label="Order total"]')).toHaveText('12,75 €');
  const result = await download(page, proof, 'filled-reopened');
  expect(result.form.getTextField('Unit amount').getText()).toBe('80');
  expect(result.form.getTextField('Line subtotal').getText()).toBe('10');
  expect(result.form.getTextField('Order total').getText()).toBe('12.75');
  expect(result.form.getTextField('Order total').acroField.getWidgets()).toHaveLength(2);
  expect(result.form.getFieldMaybe('Units')).toBeUndefined();
  expect(outside).toEqual([]);
});
