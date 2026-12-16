import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { calculatedFormPdf } from '../pdf-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const designer = (page) => page.getByRole('region', { name: 'Design fillable form', exact: true });
const editor = (page) => page.getByRole('dialog', { name: 'Field calculations', exact: true });
const inputs = (scope) => scope.getByRole('region', { name: 'Fields to calculate from', exact: true });
const results = (scope) => scope.getByRole('region', { name: 'Calculated results', exact: true });
const pdfName = PDFName.of;

async function openDesigner(page, sourcePath) {
  const buffer = Buffer.from(await calculatedFormPdf({ withCalculations: false }));
  if (sourcePath) await writeFile(sourcePath, buffer);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Order design.pdf', mimeType: 'application/pdf', buffer });
  await button(page, 'Fill form').click();
  if (page.viewportSize().width <= 720) await button(page, 'Editing tools').click();
  await button(page, 'Design form').click();
}

async function chooseTarget(page, name) {
  await button(designer(page), 'Field calculations').click();
  const dialog = editor(page);
  const target = dialog.getByRole('combobox', { name: 'Result field', exact: true });
  await expect(target).toBeFocused();
  await target.selectOption({ label: name });
  return dialog;
}

async function chooseRule(dialog, operation, names) {
  await dialog.getByRole('combobox', { name: 'Calculation', exact: true }).selectOption(operation);
  for (const name of names) await inputs(dialog).getByRole('checkbox', { name, exact: true }).check();
}

async function apply(page, dialog) {
  await button(dialog, 'Apply calculation').click();
  await expect(dialog).toHaveCount(0);
  await expect(button(designer(page), 'Field calculations')).toBeFocused();
}

async function download(page, run, fileName) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const file = run.outputPath(fileName);
  await (await pending).saveAs(file);
  const pdf = await PDFDocument.load(await readFile(file), { updateMetadata: false });
  const form = pdf.getForm();
  const order = form.acroForm.dict.lookup(pdfName('CO'))?.asArray().map((ref) =>
    pdf.context.lookup(ref).lookup(pdfName('T')).decodeText()) ?? [];
  const calculation = (name) => {
    const field = form.getTextField(name);
    const actions = field.acroField.dict.lookup(pdfName('AA'));
    return {
      value: field.getText(), locked: field.isReadOnly(), placements: field.acroField.getWidgets().length,
      script: actions.lookup(pdfName('C'))?.lookup(pdfName('JS')).decodeText(),
      format: actions.lookup(pdfName('F')).lookup(pdfName('JS')).decodeText(),
    };
  };
  return { pdf, form, order, calculation };
}

test('authors dependent formulas, tries values locally and keeps the native order through removal and undo', async ({ page }, run) => {
  test.setTimeout(110_000);
  await openDesigner(page, run.outputPath('calculation-design-source.pdf'));
  let dialog = await chooseTarget(page, 'Order total');
  await chooseRule(dialog, 'SUM', ['Line subtotal', 'Delivery charge']);
  await expect(results(dialog)).toContainText('12.347,75 €');
  await dialog.getByText('Try sample values', { exact: true }).click();
  const charge = dialog.getByRole('textbox', { name: 'Delivery charge', exact: true });
  await charge.click();
  await charge.fill('11,00');
  await expect(results(dialog)).toContainText('12.356,00 €');
  await apply(page, dialog);
  const first = await download(page, run, 'authored-total-first.pdf');
  expect(first.order).toEqual(['Order total']);
  expect(first.form.getTextField('Delivery charge').getText()).toBe('2.75');
  expect(first.calculation('Order total')).toMatchObject({ value: '12347.75', locked: true, placements: 2 });

  dialog = await chooseTarget(page, 'Line subtotal');
  await chooseRule(dialog, 'PRD', ['Unit amount', 'Units']);
  const cycle = inputs(dialog).getByRole('checkbox', { name: 'Order total', exact: true });
  await cycle.check();
  await expect(dialog.getByRole('alert')).toContainText('circular dependency');
  await expect(button(dialog, 'Apply calculation')).toBeDisabled();
  await cycle.uncheck();
  const order = dialog.getByRole('region', { name: 'Calculation order', exact: true });
  await expect(order.getByRole('listitem').locator('bdi')).toHaveText(['Line subtotal', 'Order total']);
  await expect(button(order, 'Move Order total earlier')).toBeDisabled();
  await dialog.getByText('Try sample values', { exact: true }).click();
  const units = dialog.getByRole('textbox', { name: 'Units', exact: true });
  await units.click();
  await units.fill('12');
  await expect(results(dialog)).toContainText('14.816,75 €');
  await page.screenshot({ path: run.outputPath('calculation-design-trial.png') });
  await apply(page, dialog);

  await button(designer(page), 'Try filling').click();
  const overlay = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const input = overlay.getByRole('textbox', { name: 'Units', exact: true });
  await input.click();
  await input.fill('12');
  await expect(overlay.locator('output[aria-label="Order total"]')).toHaveText('14.816,75 €');
  await button(page.locator('.edit-page-list'), 'Page 2').click();
  await expect(overlay.locator('output[aria-label="Order total"]')).toHaveText('14.816,75 €');
  const authored = await download(page, run, 'authored-calculations-filled.pdf');
  expect(authored.order).toEqual(['Line subtotal', 'Order total']);
  expect(authored.calculation('Line subtotal')).toMatchObject({ value: '14814', locked: true, placements: 1,
    script: 'AFSimple_Calculate("PRD", new Array("Unit amount", "Units"));' });
  expect(authored.calculation('Order total')).toMatchObject({ value: '14816.75', locked: true, placements: 2,
    script: 'AFSimple_Calculate("SUM", new Array("Line subtotal", "Delivery charge"));' });
  expect(authored.pdf.getPage(1).getRotation().angle).toBe(90);

  await button(page, 'Design form').click();
  dialog = await chooseTarget(page, 'Order total');
  await dialog.getByRole('combobox', { name: 'Calculation', exact: true }).selectOption('');
  await expect(dialog.getByRole('checkbox', { name: 'Make the result field read-only' })).not.toBeChecked();
  await apply(page, dialog);
  const removed = await download(page, run, 'authored-calculation-removed.pdf');
  expect(removed.order).toEqual(['Line subtotal']);
  expect(removed.calculation('Order total')).toMatchObject({ script: undefined, value: '14816.75', locked: false,
    format: authored.calculation('Order total').format, placements: 2 });
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  const undone = await download(page, run, 'authored-calculation-undo.pdf');
  expect(undone.order).toEqual(authored.order);
  expect(undone.calculation('Order total')).toEqual(authored.calculation('Order total'));
});

test('finds an operand and authors a minimum at a 320 pixel viewport, then reorders independent results', async ({ page }, run) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 320, height: 820 });
  await openDesigner(page);
  const dialog = await chooseTarget(page, 'Line subtotal');
  await dialog.getByRole('combobox', { name: 'Calculation', exact: true }).selectOption('MIN');
  const search = dialog.getByRole('textbox', { name: 'Find input fields', exact: true });
  await search.fill('unit');
  await expect(inputs(dialog).getByRole('checkbox')).toHaveCount(2);
  await inputs(dialog).getByRole('checkbox', { name: 'Units', exact: true }).check();
  await inputs(dialog).getByRole('checkbox', { name: 'Unit amount', exact: true }).check();
  await expect(results(dialog)).toContainText('10,00 €');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: run.outputPath('calculation-design-narrow.png') });
  await apply(page, dialog);
  const saved = await download(page, run, 'authored-calculation-narrow.pdf');
  expect(saved.order).toEqual(['Line subtotal']);
  expect(saved.calculation('Line subtotal')).toMatchObject({ value: '10', locked: true, placements: 1,
    script: 'AFSimple_Calculate("MIN", new Array("Units", "Unit amount"));' });

  const add = await chooseTarget(page, 'Order total');
  await chooseRule(add, 'SUM', ['Units', 'Delivery charge']);
  await apply(page, add);
  const independent = await download(page, run, 'authored-independent-order.pdf');
  expect(independent.order).toEqual(['Line subtotal', 'Order total']);

  const edit = await chooseTarget(page, 'Order total');
  const order = edit.getByRole('region', { name: 'Calculation order', exact: true });
  await expect(button(edit, 'Apply calculation')).toBeDisabled();
  await button(order, 'Move Order total earlier').click();
  await expect(order.getByRole('listitem').locator('bdi')).toHaveText(['Order total', 'Line subtotal']);
  await apply(page, edit);
  const reordered = await download(page, run, 'authored-order-only.pdf');
  expect(reordered.order).toEqual(['Order total', 'Line subtotal']);
  expect(reordered.calculation('Order total')).toEqual(independent.calculation('Order total'));
  expect(reordered.calculation('Line subtotal')).toEqual(independent.calculation('Line subtotal'));
});
