import { expect, test } from '@playwright/test';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { dateTimeBatchWorkbook, numericBatchWorkbook } from '../pdf-batch-fill-fixture.mjs';
import { calculatedFormPdf, dateTimeFormPdf, numericFormPdf } from '../pdf-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const designer = (page) => page.getByRole('region', { name: 'Design fillable form', exact: true });
const dialogOf = (page) => page.getByRole('dialog', { name: 'Field formats', exact: true });
const name = PDFName.of;

async function openForm(page, bytes, file) {
  await writeFile(file, bytes);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Supply order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await button(page, 'Fill form').click();
}

async function chooseDesign(page) {
  const design = button(page, 'Design form');
  if (page.viewportSize().width <= 720 && !await design.isVisible()) await button(page, 'Editing tools').click();
  await design.click();
}

async function chooseField(page, label) {
  await button(designer(page), 'Field formats').click();
  const dialog = dialogOf(page);
  const target = dialog.getByRole('combobox', { name: 'Field to format', exact: true });
  await expect(target).toBeFocused();
  await target.selectOption({ label });
  return dialog;
}

async function openRange(dialog) {
  await dialog.getByText('Input range', { exact: true }).click();
  return {
    minimum: dialog.getByRole('textbox', { name: 'Minimum', exact: true }),
    maximum: dialog.getByRole('textbox', { name: 'Maximum', exact: true }),
  };
}

async function apply(page, dialog, label = 'Apply number settings') {
  await button(dialog, label).click();
  await expect(dialog).toHaveCount(0);
  await expect(button(designer(page), 'Field formats')).toBeFocused();
}

function nativeField(pdf, label) {
  const field = pdf.getForm().getTextField(label);
  const actions = field.acroField.dict.lookup(name('AA'));
  return {
    value: field.getText(), placements: field.acroField.getWidgets().length, readOnly: field.isReadOnly(),
    defaults: field.acroField.dict.lookup(name('DV'))?.decodeText(),
    actions: Object.fromEntries((actions?.keys() ?? []).map((event) =>
      [event.decodeText(), actions.lookup(event).lookup(name('JS')).decodeText()])),
  };
}

function calculationOrder(pdf) {
  return pdf.getForm().acroForm.dict.lookup(name('CO')).asArray().map((ref) =>
    pdf.context.lookup(ref).lookup(name('T')).decodeText());
}

async function download(page, run, filename) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const output = run.outputPath(filename);
  await (await pending).saveAs(output);
  return PDFDocument.load(await readFile(output), { updateMetadata: false });
}

test('authors native currency and percentage appearances and removes format without altering the calculation', async ({ page }, run) => {
  test.setTimeout(100_000);
  await openForm(page, await calculatedFormPdf(), run.outputPath('number-design-source.pdf'));
  await chooseDesign(page);
  let dialog = await chooseField(page, 'Order total');
  await dialog.getByRole('textbox', { name: 'Decimal places' }).fill('3');
  await dialog.getByRole('combobox', { name: 'Separators' }).selectOption('4');
  await dialog.getByRole('textbox', { name: 'Currency symbol' }).fill('CHF');
  await dialog.getByRole('combobox', { name: 'Symbol position' }).selectOption('prefix');
  await dialog.getByRole('combobox', { name: 'Negative numbers' }).selectOption('0');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText("CHF 12'347.750");
  await dialog.getByRole('textbox', { name: 'Try a value' }).fill("-CHF 1'234.5675");
  await expect(dialog.getByLabel('Sample appearance')).toHaveText("-CHF 1'234.568");
  await page.screenshot({ path: run.outputPath('currency-design.png') });
  await apply(page, dialog);

  dialog = await chooseField(page, 'Discount rate');
  await dialog.getByRole('textbox', { name: 'Decimal places' }).fill('2');
  await dialog.getByRole('combobox', { name: 'Separators' }).selectOption('2');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText('12,50%');
  await dialog.getByRole('textbox', { name: 'Try a value' }).fill('17,555%');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('17,56%');
  await apply(page, dialog);
  const authored = await download(page, run, 'authored-number-formats.pdf');
  const total = nativeField(authored, 'Order total');
  const discount = nativeField(authored, 'Discount rate');
  expect(total).toMatchObject({ value: '12347.75', placements: 2, readOnly: true,
    actions: { F: 'AFNumber_Format(3, 4, 0, 0, "CHF ", true);', K: 'AFNumber_Keystroke(3, 4, 0, 0, "CHF ", true);',
      C: 'AFSimple_Calculate("SUM", ["Line subtotal", "Delivery charge"]);' } });
  expect(discount).toMatchObject({ value: '0.125', actions: {
    F: 'AFPercent_Format(2, 2);', K: 'AFPercent_Keystroke(2, 2);', V: 'AFRange_Validate(true, 0, true, 1);',
  } });
  expect(calculationOrder(authored)).toEqual(['Line subtotal', 'Order total']);
  expect(nativeField(authored, 'Order reference').value).toBe('000071');

  dialog = await chooseField(page, 'Order total');
  await dialog.getByRole('combobox', { name: 'Display format' }).selectOption('plain');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText('12347.75');
  await apply(page, dialog);
  const removed = await download(page, run, 'removed-currency-format.pdf');
  expect(nativeField(removed, 'Order total')).toEqual({ ...total, actions: { C: total.actions.C } });
  expect(calculationOrder(removed)).toEqual(calculationOrder(authored));
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  const undone = await download(page, run, 'restored-currency-format.pdf');
  expect(nativeField(undone, 'Order total')).toEqual(total);
  expect(nativeField(undone, 'Discount rate')).toEqual(discount);

  dialog = await chooseField(page, 'Order reference');
  await dialog.getByRole('combobox', { name: 'Display format' }).selectOption('number');
  await dialog.getByRole('textbox', { name: 'Decimal places' }).fill('0');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText('71');
  await apply(page, dialog);
  const added = await download(page, run, 'added-number-format.pdf');
  expect(nativeField(added, 'Order reference')).toMatchObject({ value: '000071',
    actions: { F: 'AFNumber_Format(0, 0, 0, 0, "", false);', K: 'AFNumber_Keystroke(0, 0, 0, 0, "", false);' } });
  expect(calculationOrder(added)).toEqual(calculationOrder(authored));
});

test('keeps a localized unsubmitted answer while designing a CJK currency format at 320 pixels', async ({ page }, run) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 320, height: 820 });
  await openForm(page, await numericFormPdf(), run.outputPath('narrow-number-design-source.pdf'));
  const canvas = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const amount = canvas.getByRole('textbox', { name: 'Unit amount', exact: true });
  await amount.click();
  await amount.fill('-1.250,52 €');
  await amount.blur();
  await chooseDesign(page);
  let dialog = await chooseField(page, 'Unit amount');
  await dialog.getByRole('textbox', { name: 'Decimal places' }).fill('3');
  await dialog.getByRole('combobox', { name: 'Separators' }).selectOption('4');
  await dialog.getByRole('textbox', { name: 'Currency symbol' }).fill('元');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText("1'234.500 元");
  await expect(dialog.getByText('Answer kept as a draft')).toBeVisible();
  await expect(dialog.getByText('-1250.52', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(button(dialog, 'Apply number settings')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: run.outputPath('currency-design-narrow.png') });
  await apply(page, dialog);

  dialog = await chooseField(page, 'Unit amount');
  await expect(dialog.getByText('-1250.52', { exact: true })).toBeVisible();
  await button(dialog, 'Cancel').click();
  await button(page, 'Undo PDF edit').click();
  dialog = await chooseField(page, 'Unit amount');
  await expect(dialog.getByText('-1.250,52 €', { exact: true })).toBeVisible();
  await button(dialog, 'Cancel').click();
  await button(page, 'Redo PDF edit').click();
  await button(designer(page), 'Try filling').click();
  await expect(amount).toHaveValue("(1'250.520 元)");
  const filled = await download(page, run, 'currency-design-filled.pdf');
  expect(nativeField(filled, 'Unit amount')).toMatchObject({ value: '-1250.52', defaults: '1234.5', placements: 2,
    actions: { F: 'AFNumber_Format(3, 4, 3, 0, " 元", false);', V: 'AFRange_Validate(true, -5000, true, 5000);' } });
  expect(nativeField(filled, 'Order reference').value).toBe('000071');
  expect(filled.getPage(1).getRotation().angle).toBe(90);
});

test('authors a linked amount range and applies the same limits to manual entries, JSON and XFDF', async ({ page }, run) => {
  test.setTimeout(115_000);
  const bytes = await calculatedFormPdf();
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  await openForm(page, bytes, run.outputPath('form-range-source.pdf'));
  await chooseDesign(page);
  let dialog = await chooseField(page, 'Unit amount');
  const bounds = await openRange(dialog);
  await bounds.minimum.fill('1234,5');
  await bounds.maximum.fill('1500.25');
  const sample = dialog.getByRole('textbox', { name: 'Try a value' });
  await sample.fill('1234,5');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('1.234,50 €');
  await sample.fill('1500,25');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('1.500,25 €');
  await sample.fill('1500,251');
  const limits = 'Range 1234,5 to 1500,25';
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('Outside allowed range');
  await expect(dialog.getByText('Allowed values · ' + limits)).toBeVisible();
  await page.screenshot({ path: run.outputPath('author-linked-field-range.png') });
  await apply(page, dialog);
  dialog = await chooseField(page, 'Order total');
  const totalBounds = await openRange(dialog);
  await totalBounds.maximum.fill('15005,25');
  await apply(page, dialog);
  const authored = await download(page, run, 'form-range-authored.pdf');
  const validator = 'AFRange_Validate(true, 1234.5, true, 1500.25);';
  const originalAmount = nativeField(source, 'Unit amount');
  const editedAmount = { ...originalAmount, actions: { ...originalAmount.actions, V: validator } };
  expect(nativeField(authored, 'Unit amount')).toEqual(editedAmount);
  expect(calculationOrder(authored)).toEqual(calculationOrder(source));
  const originalTotal = nativeField(source, 'Order total');
  expect(nativeField(authored, 'Order total')).toEqual({ ...originalTotal,
    actions: { ...originalTotal.actions, V: 'AFRange_Validate(false, 0, true, 15005.25);' } });

  await button(designer(page), 'Try filling').click();
  const formPanel = page.getByRole('region', { name: 'Fill forms', exact: true });
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const amount = fields.getByRole('textbox', { name: 'Unit amount', exact: true });
  const units = fields.getByRole('textbox', { name: 'Units', exact: true });
  const reference = fields.getByRole('textbox', { name: 'Order reference', exact: true });
  await amount.click();
  await amount.fill('1500,251');
  await reference.fill('000099');
  await button(formPanel, 'Apply all fields').click();
  await expect(formPanel.getByRole('alert')).toHaveText('Adjust the value for “Unit amount”. ' + limits + '.');
  await expect(reference).toHaveValue('000099');
  await amount.click();
  await amount.fill('1500,25');
  await units.click();
  await units.fill('11');
  await button(formPanel, 'Apply all fields').click();
  await expect(formPanel.getByRole('alert')).toContainText('Order total');
  await expect(formPanel.getByRole('alert')).toContainText('Maximum 15005,25');
  await units.click();
  await units.fill('10');
  await button(formPanel, 'Apply all fields').click();
  await expect(amount).toHaveValue('1.500,25 €');
  const manual = await download(page, run, 'form-range-manual.pdf');
  expect(nativeField(manual, 'Unit amount')).toEqual({ ...editedAmount, value: '1500.25' });
  expect(nativeField(manual, 'Order total').value).toBe('15005.25');
  expect(nativeField(manual, 'Order reference').value).toBe('000099');

  await button(formPanel, 'Form data').click();
  const exchange = page.getByRole('dialog', { name: 'Form data', exact: true });
  const file = exchange.getByLabel('Choose form data file', { exact: true });
  await file.setInputFiles({ name: 'Boundary.json', mimeType: 'application/json',
    buffer: Buffer.from('{"Unit amount":1500.250000000000000001,"Order reference":"000102"}') });
  await expect(exchange.getByRole('checkbox', { name: 'Select Unit amount', exact: true })).toBeDisabled();
  await expect(exchange.getByText('Outside allowed range · ' + limits)).toBeVisible();
  await button(exchange, 'Apply selected values').click();
  await expect(exchange).toHaveCount(0);
  await expect(amount).toHaveValue('1.500,25 €');
  await expect(reference).toHaveValue('000102');

  await button(formPanel, 'Form data').click();
  await file.setInputFiles({ name: 'Minimum.xfdf', mimeType: 'application/vnd.adobe.xfdf',
    buffer: Buffer.from('<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields><field name="Unit amount"><value>1.234,50 €</value></field></fields></xfdf>') });
  await expect(exchange.getByRole('checkbox', { name: 'Select Unit amount', exact: true })).toBeChecked();
  await button(exchange, 'Apply selected values').click();
  await expect(exchange).toHaveCount(0);
  const imported = await download(page, run, 'form-range-imported.pdf');
  expect(nativeField(imported, 'Unit amount')).toEqual(editedAmount);
  expect(nativeField(imported, 'Order total').value).toBe('12347.75');
  expect(nativeField(imported, 'Order reference').value).toBe('000102');
});

test('sets percent limits at 320 pixels and delivers only worksheet rows at or inside both edges', async ({ page }, run) => {
  test.setTimeout(115_000);
  await page.setViewportSize({ width: 320, height: 820 });
  const bytes = await numericFormPdf();
  await openForm(page, bytes, run.outputPath('percent-range-source.pdf'));
  await chooseDesign(page);
  let dialog = await chooseField(page, 'Discount rate');
  let bounds = await openRange(dialog);
  await bounds.minimum.fill('25%');
  await bounds.maximum.fill('20%');
  await expect(dialog.getByText('The minimum must be less than or equal to the maximum.')).toBeVisible();
  await expect(button(dialog, 'Apply number settings')).toBeDisabled();
  await bounds.minimum.fill('12,5%');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(button(dialog, 'Apply number settings')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: run.outputPath('author-percent-range-narrow.png') });
  await apply(page, dialog);
  const originalFile = run.outputPath('percent-range-authored.pdf');
  const authored = await download(page, run, 'percent-range-authored.pdf');
  const rate = nativeField(authored, 'Discount rate');
  expect(rate.value).toBe('0.125');
  expect(rate.actions.V).toBe('AFRange_Validate(true, 0.125, true, 0.2);');

  dialog = await chooseField(page, 'Discount rate');
  bounds = await openRange(dialog);
  await bounds.minimum.fill('');
  await bounds.maximum.fill('10%');
  await expect(dialog.getByText('Saved answer is outside the new range.', { exact: true })).toBeVisible();
  await apply(page, dialog);
  const capped = await download(page, run, 'percent-range-max-only.pdf');
  expect(nativeField(capped, 'Discount rate')).toEqual({ ...rate, actions: { ...rate.actions, V: 'AFRange_Validate(false, 0, true, 0.1);' } });
  dialog = await chooseField(page, 'Discount rate');
  bounds = await openRange(dialog);
  await bounds.maximum.fill('');
  await apply(page, dialog);
  const removed = await download(page, run, 'percent-range-cleared.pdf');
  const { V, ...formatActions } = rate.actions;
  expect(nativeField(removed, 'Discount rate')).toEqual({ ...rate, actions: formatActions });
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  const restored = await download(page, run, 'percent-range-restored.pdf');
  expect(nativeField(restored, 'Discount rate')).toEqual(nativeField(capped, 'Discount rate'));

  const worksheet = await numericBatchWorkbook([
    ['1234.5', '0.125', '89'], ['1234.5', '0.12499', '90'],
    ['1234.5', '0.2', '91'], ['1234.5', '0.20001', '92'],
  ]);
  await writeFile(run.outputPath('percent-range-boundaries.xlsx'), worksheet);
  const batch = await page.context().newPage();
  try {
    await batch.goto('./?lang=en');
    await button(batch, 'Fill PDF from spreadsheet').click();
    const delivery = batch.getByRole('dialog', { name: 'Fill PDF from spreadsheet', exact: true });
    await expect(button(delivery, 'Choose PDF template')).toBeEnabled();
    await delivery.getByLabel('Choose PDF template', { exact: true }).setInputFiles(originalFile);
    await expect(button(delivery, 'Choose worksheet file')).toBeEnabled();
    await delivery.getByLabel('Choose worksheet file', { exact: true }).setInputFiles({
      name: 'Rates.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(worksheet),
    });
    await delivery.getByLabel('Range (first row has column names)', { exact: true }).fill('A1:C5');
    await button(delivery, 'Read range').click();
    await button(delivery, 'Review copies').click();
    await expect(delivery.getByText('2 selected · 2 need review')).toBeVisible();
    for (const row of [3, 5]) {
      await expect(delivery.getByRole('checkbox', { name: 'Include row ' + row })).toBeDisabled();
      await delivery.getByRole('button', { name: new RegExp('^Row ' + row + '\\b', 'u') }).click();
      await expect(delivery.getByText('Outside allowed range · Range 12.5% to 20%')).toBeVisible();
    }
    const downloadEvent = batch.waitForEvent('download');
    const output = run.outputPath('percent-range-batch.zip');
    await button(delivery, 'Download PDF ZIP').click();
    await (await downloadEvent).saveAs(output);
    const archive = new ZipReader(new BlobReader(new Blob([await readFile(output)])));
    try {
      const members = (await archive.getEntries()).filter((member) => member.filename.endsWith('.pdf'));
      expect(members.map((member) => member.filename)).toEqual(['percent-range-authored - 2.pdf', 'percent-range-authored - 4.pdf']);
      for (const [index, member] of members.entries()) {
        const file = await member.getData(new Uint8ArrayWriter());
        await writeFile(run.outputPath(member.filename), file);
        const fields = (await PDFDocument.load(file)).getForm();
        expect(fields.getTextField('Discount rate').getText()).toBe(index === 0 ? '0.125' : '0.2');
        expect(fields.getTextField('Order reference').getText()).toBe(index === 0 ? '000089' : '000091');
      }
    } finally { await archive.close(); }
  } finally { await batch.close(); }
});

async function dateFormat(page, field, category, pattern) {
  const dialog = await chooseField(page, field);
  await dialog.getByRole('combobox', { name: 'Display format', exact: true }).selectOption(category);
  if (pattern) await dialog.getByRole('combobox', { name: 'Date and time pattern', exact: true }).selectOption(pattern);
  return dialog;
}

test('authors native date and time formats, preserving linked values and draft history on a narrow screen', async ({ page }, run) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 320, height: 820 });
  await openForm(page, await dateTimeFormPdf(), run.outputPath('date-time-source.pdf'));
  const canvas = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const date = canvas.getByRole('textbox', { name: 'Inspection date', exact: true });
  await date.fill('2040-02-29');
  await chooseDesign(page);
  let dialog = await dateFormat(page, 'Inspection date', 'date', 'dd.mm.yyyy');
  const sample = dialog.getByRole('textbox', { name: 'Try a value', exact: true });
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText('29.02.2028');
  await expect(dialog.getByText('29.02.2040', { exact: true })).toBeVisible();
  await sample.fill('29.02.2100');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('Invalid calendar date');
  await sample.fill('29.02.2000');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('29.02.2000');
  await expect(button(dialog, 'Apply field format')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: run.outputPath('author-date-format-narrow.png') });
  await apply(page, dialog, 'Apply field format');

  await button(page, 'Undo PDF edit').click();
  dialog = await chooseField(page, 'Inspection date');
  await expect(dialog.getByText('2040-02-29', { exact: true })).toBeVisible();
  await button(dialog, 'Cancel').click();
  await button(page, 'Redo PDF edit').click();

  dialog = await dateFormat(page, 'Inspection time', 'time', 'h:MM:ss tt');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText('11:59:00 PM');
  await sample.fill('13:00:00 PM');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('Invalid time');
  await sample.fill('12:00:00 am');
  await expect(dialog.getByLabel('Sample appearance')).toHaveText('12:00:00 AM');
  await apply(page, dialog, 'Apply field format');
  dialog = await dateFormat(page, 'Inspection window', 'date-time', 'yyyy-mm-dd HH:MM:ss');
  await expect(dialog.getByLabel('Saved answer appearance')).toHaveText('2028-02-29 14:30:00');
  await apply(page, dialog, 'Apply field format');
  await button(designer(page), 'Try filling').click();
  await expect(date).toHaveValue('29.02.2040');
  const saved = await download(page, run, 'date-time-authored.pdf');
  expect(nativeField(saved, 'Inspection date')).toEqual({ value: '29.02.2040', defaults: '29.02.2032', placements: 2, readOnly: false,
    actions: { F: 'AFDate_FormatEx("dd.mm.yyyy");', K: 'AFDate_KeystrokeEx("dd.mm.yyyy");' } });
  expect(nativeField(saved, 'Inspection time')).toEqual({ value: '11:59:00 PM', defaults: '12:05:00 AM', placements: 2, readOnly: false,
    actions: { F: 'AFTime_FormatEx("h:MM:ss tt");', K: 'AFTime_KeystrokeEx("h:MM:ss tt");' } });
  expect(nativeField(saved, 'Inspection window')).toMatchObject({ value: '2028-02-29 14:30:00',
    actions: { F: 'AFDate_FormatEx("yyyy-mm-dd HH:MM:ss");', K: 'AFDate_KeystrokeEx("yyyy-mm-dd HH:MM:ss");' } });
  expect(nativeField(saved, 'Inspection reference').value).toBe('000041');
  expect(saved.getPage(1).getRotation().angle).toBe(90);

  await chooseDesign(page);
  dialog = await dateFormat(page, 'Inspection date', 'plain');
  await apply(page, dialog, 'Apply field format');
  const cleared = await download(page, run, 'date-time-cleared.pdf');
  expect(nativeField(cleared, 'Inspection date')).toEqual({ ...nativeField(saved, 'Inspection date'), actions: {} });
  expect(nativeField(cleared, 'Inspection time')).toEqual(nativeField(saved, 'Inspection time'));
});

test('checks imported native time and leap dates while filling and reviewing JSON and XFDF', async ({ page }, run) => {
  test.setTimeout(90_000);
  await openForm(page, await dateTimeFormPdf({ native: true }), run.outputPath('date-time-native.pdf'));
  const filling = page.getByRole('region', { name: 'Fill forms', exact: true });
  const canvas = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const time = canvas.getByRole('textbox', { name: 'Inspection time', exact: true });
  const reference = canvas.getByRole('textbox', { name: 'Inspection reference', exact: true });
  await expect(time).toHaveAccessibleDescription('Time format HH:MM');
  await reference.fill('000039');
  await time.fill('27:99');
  await button(filling, 'Apply all fields').click();
  await expect(filling.getByRole('alert')).toHaveText('Enter a valid time for “Inspection time” in HH:MM format.');
  await expect(reference).toHaveValue('000039');
  await time.fill('0:05');
  await button(filling, 'Apply all fields').click();
  await expect(time).toHaveValue('00:05');
  const manual = await download(page, run, 'date-time-manual.pdf');
  expect(nativeField(manual, 'Inspection time').value).toBe('00:05');

  const dialog = page.getByRole('dialog', { name: 'Form data', exact: true });
  const file = dialog.getByLabel('Choose form data file', { exact: true });
  await button(filling, 'Form data').click();
  await file.setInputFiles({ name: 'Inspection dates.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ 'Inspection date': '29.02.2100', 'Inspection window': '2028-02-29 24:00:00',
      'Inspection time': '23:59' })) });
  await expect(dialog.getByText('Invalid calendar date · DD.MM.YYYY', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Invalid date or time · YYYY-MM-DD HH:MM:ss', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Select Inspection date', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('checkbox', { name: 'Select Inspection window', exact: true })).toBeDisabled();
  await button(dialog, 'Apply selected values').click();
  await expect(time).toHaveValue('23:59');

  await button(filling, 'Form data').click();
  await file.setInputFiles({ name: 'Inspection dates.xfdf', mimeType: 'application/vnd.adobe.xfdf',
    buffer: Buffer.from('<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields>' +
      '<field name="Inspection time"><value>24:00</value></field>' +
      '<field name="Inspection date"><value>29.02.2032</value></field></fields></xfdf>') });
  await expect(dialog.getByText('Invalid time · HH:MM', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Select Inspection time', exact: true })).toBeDisabled();
  await button(dialog, 'Apply selected values').click();
  const imported = await download(page, run, 'date-time-imported.pdf');
  expect(nativeField(imported, 'Inspection time').value).toBe('23:59');
  expect(nativeField(imported, 'Inspection date').value).toBe('29.02.2032');
  expect(nativeField(imported, 'Inspection reference').value).toBe('000039');
  expect(nativeField(imported, 'Inspection time').actions).toEqual(nativeField(manual, 'Inspection time').actions);
});

test('places complete native calendar fields and fills them with browser controls on a rotated crop', async ({ page }, run) => {
  test.setTimeout(110_000);
  page.setDefaultTimeout(12_000);
  await page.addInitScript(() => {
    const native = HTMLInputElement.prototype.showPicker;
    window.temporalPickers = [];
    HTMLInputElement.prototype.showPicker = function () {
      native.call(this);
      window.temporalPickers.push(this.type);
    };
  });
  await openForm(page, await dateTimeFormPdf({ native: true }), run.outputPath('calendar-placement-source.pdf'));
  await chooseDesign(page);
  const panel = designer(page);
  const paper = page.locator('.edit-sheet');
  const canvas = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await button(page, 'Page 2').click();

  async function place(kind, label, pattern, value, y, { invalid, required } = {}) {
    if (await button(panel, 'Add another field').count()) await button(panel, 'Add another field').click();
    const type = panel.getByRole('combobox', { name: 'Field type', exact: true });
    await expect(type).toBeEnabled();
    await type.selectOption(kind);
    await panel.getByLabel('Field name', { exact: true }).fill(label);
    await panel.getByRole('combobox', { name: 'Date and time pattern', exact: true }).selectOption(pattern);
    const initial = panel.getByLabel('Reset default (optional)', { exact: true });
    const start = button(panel, 'Place field on page');
    if (invalid) {
      await initial.fill(invalid);
      await expect(initial).toHaveAttribute('aria-invalid', 'true');
      await expect(start).toBeDisabled();
    }
    await initial.fill(value);
    if (required) await panel.getByLabel('Required', { exact: true }).check();
    await start.click();
    await expect(panel.getByText('Click or drag on the page to place the field.', { exact: true })).toBeVisible();
    const box = await paper.boundingBox();
    await page.mouse.move(box.x + box.width * .32, box.y + box.height * y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .92, box.y + box.height * (y + .08), { steps: 8 });
    await page.mouse.up();
    await expect(button(panel, 'Add another field')).toBeVisible();
    await expect(button(paper, label)).toBeVisible();
  }

  await place('date', 'Renewal date', 'dd/mm/yy', '29/02/28', .12, { invalid: '31/04/28', required: true });
  await place('time', 'Meeting time', 'h:MM:ss tt', '', .25);
  await place('date-time', 'Starts at', 'yyyy-mm-dd HH:MM:ss', '2028-02-29 14:30:19', .38);
  await button(page, 'Undo PDF edit').click();
  await expect(button(paper, 'Starts at')).toHaveCount(0);
  await button(page, 'Redo PDF edit').click();
  await expect(button(paper, 'Starts at')).toBeVisible();
  await button(panel, 'Try filling').click();

  const date = canvas.getByRole('textbox', { name: 'Renewal date', exact: true });
  await expect(date).toHaveValue('');
  await date.fill('29/02/28');
  await date.press('Alt+ArrowDown');
  let dialog = page.getByRole('dialog', { name: 'Choose date', exact: true });
  const day = dialog.getByLabel('Date', { exact: true });
  await expect(day).toBeFocused();
  await expect(day).toHaveValue('2028-02-29');
  await expect.poll(() => page.evaluate(() => window.temporalPickers)).toContain('date');
  await day.fill('2050-01-01');
  await expect(button(dialog, 'Use selected value')).toBeDisabled();
  await day.fill('2028-03-01');
  await expect(dialog.getByLabel('Selected value')).toHaveText('01/03/28');
  await button(dialog, 'Use selected value').click();
  await expect(date).toHaveValue('01/03/28');
  await expect(date).toBeFocused();

  await button(canvas, 'Choose time').click();
  dialog = page.getByRole('dialog', { name: 'Choose time', exact: true });
  const time = dialog.getByLabel('Time', { exact: true });
  await expect(time).toHaveAttribute('step', '1');
  await time.fill('00:05:00');
  await expect(dialog.getByLabel('Selected value')).toHaveText('12:05:00 AM');
  await button(dialog, 'Use selected value').click();
  const meeting = canvas.getByRole('textbox', { name: 'Meeting time', exact: true });
  await expect(meeting).toHaveValue('12:05:00 AM');
  await expect(meeting).toBeFocused();
  await meeting.press('Tab');
  const combined = canvas.getByRole('textbox', { name: 'Starts at', exact: true });
  await expect(combined).toBeFocused();
  await combined.fill('2028-02-29 14:30:19');
  await combined.press('Alt+ArrowDown');
  dialog = page.getByRole('dialog', { name: 'Choose date and time', exact: true });
  await expect(dialog.getByLabel('Time', { exact: true })).toHaveValue('14:30:19');
  await dialog.getByLabel('Date', { exact: true }).fill('2032-02-29');
  await expect(dialog.getByLabel('Selected value')).toHaveText('2032-02-29 14:30:19');
  await button(dialog, 'Use selected value').click();
  const saved = await download(page, run, 'calendar-placement-filled.pdf');
  expect(nativeField(saved, 'Renewal date')).toMatchObject({ value: '01/03/28', defaults: '29/02/28', placements: 1,
    actions: { F: 'AFDate_FormatEx("dd/mm/yy");', K: 'AFDate_KeystrokeEx("dd/mm/yy");' } });
  expect(saved.getForm().getTextField('Renewal date').isRequired()).toBe(true);
  expect(nativeField(saved, 'Meeting time')).toMatchObject({ value: '12:05:00 AM', placements: 1,
    actions: { F: 'AFTime_FormatEx("h:MM:ss tt");', K: 'AFTime_KeystrokeEx("h:MM:ss tt");' } });
  expect(nativeField(saved, 'Starts at')).toMatchObject({ value: '2032-02-29 14:30:19', defaults: '2028-02-29 14:30:19',
    actions: { F: 'AFDate_FormatEx("yyyy-mm-dd HH:MM:ss");', K: 'AFDate_KeystrokeEx("yyyy-mm-dd HH:MM:ss");' } });
  expect(nativeField(saved, 'Inspection date').placements).toBe(2);
  expect(saved.getPage(1).getRotation().angle).toBe(90);
  expect(saved.getPage(1).getCropBox()).toEqual({ x: 20, y: 30, width: 565, height: 420 });
});

test('keeps a narrow form draft when the browser declines automatic calendar opening', async ({ page }, run) => {
  test.setTimeout(85_000);
  page.setDefaultTimeout(12_000);
  await page.setViewportSize({ width: 320, height: 820 });
  await page.addInitScript(() => {
    window.deniedCalendar = 0;
    HTMLInputElement.prototype.showPicker = () => {
      window.deniedCalendar++;
      throw new DOMException('Calendar opens from the input only.', 'SecurityError');
    };
  });
  await openForm(page, await dateTimeFormPdf({ native: true }), run.outputPath('calendar-narrow-source.pdf'));
  await button(page, 'Field list').click();
  const fields = page.getByRole('region', { name: 'Fill forms', exact: true });
  const field = fields.locator('form').filter({ has: page.getByRole('textbox', { name: 'Inspection date', exact: true }) });
  const answer = field.getByRole('textbox', { name: 'Inspection date', exact: true });
  const trigger = button(field, 'Choose date');
  await answer.fill('30.02.2028');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Choose date', exact: true });
  const date = dialog.getByLabel('Date', { exact: true });
  await expect(date).toBeFocused();
  await expect(date).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.deniedCalendar)).toBe(1);
  await date.fill('2032-02-29');
  await expect(button(dialog, 'Use selected value')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: run.outputPath('calendar-narrow.png') });
  await button(dialog, 'Cancel').click();
  await expect(trigger).toBeFocused();
  await expect(answer).toHaveValue('30.02.2028');
  await trigger.click();
  await date.fill('2032-02-29');
  await button(dialog, 'Use selected value').click();
  await expect(answer).toHaveValue('29.02.2032');
  const saved = await download(page, run, 'calendar-narrow-filled.pdf');
  expect(nativeField(saved, 'Inspection date')).toMatchObject({ value: '29.02.2032', placements: 2 });
  expect(nativeField(saved, 'Inspection reference').value).toBe('000041');
});

test('fills native calendar fields from typed Excel dates and times and excludes invalid rows', async ({ page }, run) => {
  test.setTimeout(100_000);
  const template = run.outputPath('date-time-template.pdf');
  const workbook = run.outputPath('date-time-cells.xlsx');
  await writeFile(template, await dateTimeFormPdf({ native: true }));
  await writeFile(workbook, await dateTimeBatchWorkbook());
  await page.goto('./?lang=en');
  await button(page, 'Fill PDF from spreadsheet').click();
  const dialog = page.getByRole('dialog', { name: 'Fill PDF from spreadsheet', exact: true });
  await expect(button(dialog, 'Choose PDF template')).toBeEnabled();
  await dialog.getByLabel('Choose PDF template', { exact: true }).setInputFiles(template);
  await expect(button(dialog, 'Choose worksheet file')).toBeEnabled();
  await dialog.getByLabel('Choose worksheet file', { exact: true }).setInputFiles(workbook);
  await dialog.getByLabel('Range (first row has column names)', { exact: true }).fill('A1:C7');
  await button(dialog, 'Read range').click();
  await button(dialog, 'Review copies').click();
  await expect(dialog.getByText('2 selected · 4 need review')).toBeVisible();
  const row = (index) => dialog.getByRole('button', { name: new RegExp('^Row ' + index + '\\b', 'u') });
  await row(2).click();
  await expect(dialog.getByText('2/29/28', { exact: true })).toBeVisible();
  await expect(dialog.getByText('12:00', { exact: true })).toBeVisible();
  for (const index of [3, 5, 6, 7]) {
    await expect(dialog.getByRole('checkbox', { name: 'Include row ' + index })).toBeDisabled();
    await row(index).click();
    await expect(dialog.getByText(index === 3 ? 'Invalid calendar date · DD.MM.YYYY' : 'Invalid time · HH:MM')).toBeVisible();
  }
  const pending = page.waitForEvent('download');
  await button(dialog, 'Download PDF ZIP').click();
  const output = run.outputPath('date-time-batch.zip');
  await (await pending).saveAs(output);
  const archive = new ZipReader(new BlobReader(new Blob([await readFile(output)])));
  try {
    const members = (await archive.getEntries()).filter((member) => member.filename.endsWith('.pdf'));
    expect(members.map(({ filename }) => filename)).toEqual(['date-time-template - 2.pdf', 'date-time-template - 4.pdf']);
    for (const [index, member] of members.entries()) {
      const bytes = await member.getData(new Uint8ArrayWriter());
      await writeFile(run.outputPath(member.filename), bytes);
      const pdf = await PDFDocument.load(bytes);
      expect(nativeField(pdf, 'Inspection date').value).toBe(index === 0 ? '29.02.2028' : '01.03.2028');
      expect(nativeField(pdf, 'Inspection time').value).toBe(index === 0 ? '12:00' : '23:59');
      expect(nativeField(pdf, 'Inspection reference').value).toBe(index === 0 ? '000073' : '000075');
      expect(nativeField(pdf, 'Inspection date').placements).toBe(2);
    }
  } finally { await archive.close(); }
});
