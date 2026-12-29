import { documentStorage } from './document-storage.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import { parseFormData } from '../../src/pdf/form-data-io.js';
import { signatureFixtures } from '../pdf-certificate-fixture.mjs';
import { fixedListPdf } from '../pdf-fixed-list-fixture.mjs';
import { exchangeFormPdf, sampleFormXfdf, siteNotes } from '../pdf-form-data-fixture.mjs';
import { calculatedFormPdf, numericFormPdf } from '../pdf-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const modal = (page, name = 'Form data') => page.getByRole('dialog', { name, exact: true });
const panel = (page) => page.getByRole('region', { name: 'Fill forms', exact: true });
const surface = (page) => page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
const value = (page, name) => surface(page).getByLabel(name, { exact: true });
const row = (dialog, name) => dialog.getByRole('listitem').filter({ has: dialog.page().getByRole('checkbox', { name: 'Select ' + name, exact: true }) });
const workerAsset = (worker) => /\/form-data\.worker(?:-|[.])/u.test(new URL(worker.url()).pathname);

async function load(page, buffer, lang = 'en') {
  await page.goto('./?lang=' + lang);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Service order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(buffer) });
}

async function openViaFinder(page, lang = 'en') {
  await button(page, lang === 'en' ? 'Find PDF tools' : '查找 PDF 工具').click();
  const tools = page.getByRole('dialog', { name: lang === 'en' ? 'Find a PDF tool' : '查找 PDF 工具' });
  await tools.getByRole('combobox').fill('XFDF');
  await tools.getByRole('option', { name: lang === 'en' ? /^Form data/u : /^表单数据/u }).click();
}

async function loadXfdf(dialog, source, filename = 'Service case.xfdf') {
  await dialog.getByLabel('Choose form data file', { exact: true }).setInputFiles({ name: filename, mimeType: 'application/vnd.adobe.xfdf', buffer: Buffer.from(source) });
}

async function collect(page, control, path) {
  const event = page.waitForEvent('download');
  await control.click();
  await (await event).saveAs(path);
  return readFile(path);
}

test('reviews only the selected portable changes and recalculates the saved PDF fields in dependency order', async ({ page }, evidence) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 320, height: 820 });
  const source = await calculatedFormPdf({ order: 'reverse' });
  await writeFile(evidence.outputPath('calculation-reverse.pdf'), source);
  await load(page, source);
  await button(page, 'Fill form').click();
  await button(panel(page), 'Field list').click();
  const delivery = panel(page).getByRole('textbox', { name: 'Delivery charge', exact: true });
  await delivery.click();
  await delivery.fill('7');
  const open = () => button(panel(page), 'Form data').click();
  await open();
  const dialog = modal(page);
  const preview = dialog.getByRole('region', { name: 'Calculated results', exact: true });
  await dialog.getByLabel('Choose form data file', { exact: true }).setInputFiles({
    name: 'Selected.json', mimeType: 'application/json', buffer: Buffer.from('{"Units":12,"Delivery charge":9,"Order total":999}'),
  });
  await expect(row(dialog, 'Order total')).toContainText('Calculated field');
  await expect(row(dialog, 'Order total').getByRole('checkbox')).toBeDisabled();
  await expect(preview).toContainText('14.823,00 €');
  const deliveryReview = row(dialog, 'Delivery charge');
  await expect(deliveryReview).toContainText('PDF after applying');
  await deliveryReview.getByRole('checkbox').uncheck();
  await expect(deliveryReview).toContainText('PDF if applied');
  const total = preview.getByText('14.816,75 €', { exact: true });
  await expect(total).toBeInViewport({ ratio: 1 });
  expect(await total.evaluate((word) => {
    const { x, y, width, height } = word.getBoundingClientRect();
    return word.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: evidence.outputPath('calculated-import-narrow.png') });
  await button(dialog, 'Apply selected values').click();
  await expect(dialog).toHaveCount(0);
  await expect(delivery).toHaveValue('7,00 €');
  await delivery.click();
  await delivery.fill('2,75');
  const savedBytes = await collect(page, button(page, 'Download PDF'), evidence.outputPath('calculation-imported.pdf'));
  const saved = (await PDFDocument.load(savedBytes, { updateMetadata: false })).getForm();
  expect(saved.getTextField('Line subtotal').getText()).toBe('14814');
  expect(saved.getTextField('Order total').getText()).toBe('14816.75');
  expect(saved.getTextField('Delivery charge').getText()).toBe('2.75');

  await open();
  await loadXfdf(dialog, '<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields>' +
    '<field name="Unit amount"><value>0,123456789 €</value></field></fields></xfdf>');
  await expect(preview).toContainText('4,23 €');
  await button(dialog, 'Apply selected values').click();
  await expect(dialog).toHaveCount(0);
  await open();
  await button(dialog, 'Export values').click();
  const exported = await collect(page, button(dialog, 'Download JSON'), evidence.outputPath('calculation-exported.json'));
  expect(JSON.parse(exported)).toMatchObject({ 'Unit amount': '0.123456789', 'Line subtotal': '1.481481', 'Order total': '4.231481' });
});

test('keeps focused import fields clear of the pinned calculation summary at 320 pixels', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  await load(page, await calculatedFormPdf({ order: 'reverse' }));
  await button(page, 'Fill form').click();
  await button(panel(page), 'Form data').click();
  const dialog = modal(page);
  await dialog.getByLabel('Choose form data file', { exact: true }).setInputFiles({
    name: 'Answers.json', mimeType: 'application/json',
    buffer: Buffer.from('{"Units":12,"Delivery charge":9,"Unit amount":1235,"Order reference":"000072","Discount rate":"12%"}'),
  });
  await expect(dialog.getByRole('region', { name: 'Calculated results' })).toContainText('14.829,00 €');
  await button(dialog, 'Apply selected values').focus();
  for (const name of ['Discount rate', 'Order reference', 'Unit amount', 'Delivery charge', 'Units']) {
    await page.keyboard.press('Shift+Tab');
    const checkbox = row(dialog, name).getByRole('checkbox');
    await expect(checkbox).toBeFocused();
    expect(await checkbox.evaluate((control) => {
      const { x, y, width, height } = control.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === control;
    })).toBe(true);
  }
  await button(dialog, 'Close dialog').click();
  await expect(dialog).toHaveCount(0);
  await expect(button(panel(page), 'Form data')).toBeFocused();
});

test('reviews typed JSON and XFDF numbers against native rules and exports their exact values', async ({ page }, evidence) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 320, height: 790 });
  await load(page, await numericFormPdf());
  await button(page, 'Fill form').click();
  const trigger = button(panel(page), 'Form data');
  await trigger.click();
  const dialog = modal(page);
  const apply = button(dialog, 'Apply selected values');
  const source = '{"Discount rate":"200%","Unit amount":5000.000000000000000001,"Units":4999.5,"Order reference":"000099"}';
  await dialog.getByLabel('Choose form data file', { exact: true }).setInputFiles({
    name: 'Review answers.json', mimeType: 'application/json', buffer: Buffer.from(source),
  });
  await expect(row(dialog, 'Unit amount')).toContainText('Outside allowed range · Range -5000 to 5000');
  await expect(row(dialog, 'Unit amount')).toContainText('5000.000000000000000001');
  await expect(row(dialog, 'Discount rate')).toContainText('Outside allowed range · Range 0% to 100%');
  await expect(row(dialog, 'Discount rate').getByRole('checkbox')).toBeDisabled();
  await expect(row(dialog, 'Units')).toContainText('5,000');
  await page.screenshot({ path: evidence.outputPath('numeric-portable-review.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await apply.focus();
  await apply.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await loadXfdf(dialog, '<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields>' +
    '<field name="Unit amount"><value>-5.000,00 €</value></field>' +
    '<field name="Discount rate"><value>9.95%</value></field><field name="Units"><value>bad</value></field></fields></xfdf>');
  await expect(row(dialog, 'Units')).toContainText('Invalid number');
  await expect(row(dialog, 'Discount rate')).toContainText('10.0%');
  await apply.focus();
  await apply.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const bytes = await collect(page, button(page, 'Download PDF'), evidence.outputPath('numeric-imported.pdf'));
  const form = (await PDFDocument.load(bytes, { updateMetadata: false })).getForm();
  const expected = { 'Unit amount': '-5000', 'Discount rate': '0.0995', Units: '4999.5', 'Order reference': '000099' };
  for (const [name, next] of Object.entries(expected)) expect(form.getTextField(name).getText()).toBe(next);
  await trigger.click();
  await button(dialog, 'Export values').click();
  const json = await collect(page, button(dialog, 'Download JSON'), evidence.outputPath('numeric-export.json'));
  expect(JSON.parse(json)).toEqual(expected);
});

for (const { id, format, width, dir, total } of [
  { id: 'fr', format: 'json', width: 1080, dir: 'ltr', total: 1_000 },
  { id: 'ar', format: 'xfdf', width: 390, dir: 'rtl', total: 10 },
]) {
  test('reviews and downloads localized portable form values in ' + id, async ({ page }, run) => {
    test.setTimeout(75_000);
    const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const label = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu,
      (placeholder, name) => values[name] ?? placeholder);
    for (const key of ['Form data', 'Select {field}', '{count} values · {attention} need review', '{count} unavailable for export']) {
      expect(label(key)).not.toBe(key);
    }
    await page.setViewportSize({ width, height: 844 });
    await load(page, await exchangeFormPdf(), id);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await button(page, label('Fill form')).click();
    const fields = page.getByRole('region', { name: label('Fill forms'), exact: true });
    const canvas = page.getByRole('group', { name: label('Fillable fields on the page'), exact: true });
    await canvas.getByLabel('Processing', { exact: true }).selectOption('Deferred');
    const trigger = button(fields, label('Form data'));
    await trigger.click();
    const dialog = modal(page, label('Form data'));
    await expect(dialog).toHaveAttribute('dir', dir);
    await button(dialog, label('Paste data')).click();
    await expect(dialog.getByRole('textbox', { name: label('JSON or XFDF contents'), exact: true })).toHaveAttribute('dir', 'ltr');
    await button(dialog, label('Paste data')).click();
    const xfdf = sampleFormXfdf.replace('北区服务组', 'North depot').replace(siteNotes, 'Site note\nGate 000071');
    const portable = Object.fromEntries(parseFormData(xfdf).entries);
    const initial = Object.keys(portable).length;
    for (let index = initial; index < total; index++) portable['Absent fixture field ' + index] = 'Ignore';
    await dialog.getByLabel(label('Choose form data file'), { exact: true }).setInputFiles({
      name: 'Field answers.' + format,
      mimeType: format === 'json' ? 'application/json' : 'application/vnd.adobe.xfdf',
      buffer: Buffer.from(format === 'json' ? JSON.stringify(portable) : xfdf),
    });
    const counts = await page.evaluate(({ id, total, attention }) => {
      const show = new Intl.NumberFormat(id).format;
      return { total: show(total), attention: show(attention), selected: show(6), unavailable: show(2) };
    }, { id, total, attention: total - initial + 3 });
    await expect(dialog.getByText(label('{count} values · {attention} need review',
      { count: counts.total, attention: counts.attention }), { exact: true })).toBeVisible();
    await expect(dialog.getByText(label('{count} selected', { count: counts.selected }), { exact: true })).toBeVisible();
    const choice = (field) => dialog.getByRole('checkbox', { name: label('Select {field}', { field }), exact: true });
    await expect(choice('Account.reference')).toBeChecked();
    await expect(choice('Case identifier')).toBeDisabled();
    await button(dialog, label('Apply selected values')).press('Enter');
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(button(fields, label('Fixed form copy'))).toBeFocused();
    await trigger.click();
    await button(dialog, label('Export values')).click();
    await expect(dialog.getByText(label('{count} unavailable for export', { count: counts.unavailable }), { exact: true })).toBeVisible();
    await expect(choice('Account.reference')).toBeChecked();
    await expect(choice('Do not export')).toHaveCount(0);
    await expect(choice('Device access code')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    const pendingDownload = page.waitForEvent('download');
    await button(dialog, label(format === 'json' ? 'Download JSON' : 'Download XFDF')).click();
    const delivery = await pendingDownload;
    expect(delivery.suggestedFilename()).toBe('Service order-form-data.' + format);
    const path = run.outputPath('localized-form-values.' + format);
    await delivery.saveAs(path);
    const bytes = await readFile(path, 'utf8');
    const output = format === 'json' ? JSON.parse(bytes) : Object.fromEntries(parseFormData(bytes).entries);
    expect(output).toMatchObject({ 'Account.reference': '000071', Applicant: 'North depot',
      'Needs follow-up': format === 'json' ? true : 'Yes', Processing: 'Deferred', 'Case identifier': 'AUTO-017' });
    expect(output).not.toHaveProperty('Do not export');
    expect(output).not.toHaveProperty('Device access code');
  });
}

test('reviews XFDF, preserves another form draft and round-trips selected values, history and exports', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const source = await exchangeFormPdf();
  await writeFile(evidence.outputPath('form-original.pdf'), source);
  await load(page, source);
  await button(page, 'Edit PDF').click();
  await button(page, 'Forms').click();
  await button(panel(page), 'Fill on page').click();
  await value(page, 'Processing').selectOption('Deferred');
  const trigger = button(panel(page), 'Form data');
  await trigger.click();
  const dialog = modal(page);
  await loadXfdf(dialog, sampleFormXfdf);
  await expect(row(dialog, 'Processing')).toContainText('Current draft');
  await expect(row(dialog, 'Processing')).toContainText('Deferred');
  await expect(row(dialog, 'Processing')).toContainText('Choice unavailable');
  await expect(row(dialog, 'Case identifier')).toContainText('Read-only field');
  await expect(row(dialog, 'Missing field')).toContainText('Field absent from PDF');
  await expect(row(dialog, 'Custom code').getByRole('checkbox')).not.toBeChecked();
  await row(dialog, 'Custom code').getByRole('checkbox').check();
  await expect(dialog.getByText('7 selected', { exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('form-values-review.png') });
  await button(dialog, 'Apply selected values').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(value(page, 'Applicant')).toHaveValue('北区服务组');
  await expect(value(page, 'Processing')).toHaveValue('Deferred');
  await button(page, 'Undo PDF edit').click();
  await expect(value(page, 'Applicant')).toHaveValue('Initial draft');
  await expect(value(page, 'Processing')).toHaveValue('Deferred');
  await button(page, 'Redo PDF edit').click();
  await expect(value(page, 'Applicant')).toHaveValue('北区服务组');
  await expect(value(page, 'Processing')).toHaveValue('Deferred');
  await expect(panel(page).getByText('1 field edited')).toBeVisible();

  await button(panel(page), 'Form data').click();
  await button(dialog, 'Export values').click();
  await dialog.getByRole('checkbox', { name: 'Include blank fields' }).check();
  const json = await collect(page, button(dialog, 'Download JSON'), evidence.outputPath('form-values.json'));
  const xfdf = await collect(page, button(dialog, 'Download XFDF'), evidence.outputPath('form-values.xfdf'));
  const exported = JSON.parse(json);
  expect(exported).toMatchObject({ Applicant: '北区服务组', 'Account.reference': '000071', 'Visit notes': siteNotes,
    'Needs follow-up': true, 'Site access': 'Escorted', 'Dispatch areas': ['South', 'West'], 'Custom code': '', Processing: 'Deferred' });
  expect(exported).not.toHaveProperty('Do not export');
  expect(exported).not.toHaveProperty('Device access code');
  expect(Object.fromEntries(parseFormData(xfdf.toString()).entries)).toMatchObject({ Applicant: '北区服务组', 'Account.reference': '000071',
    'Needs follow-up': 'Yes', 'Dispatch areas': ['South', 'West'], 'Custom code': '', Processing: 'Deferred' });
  await button(dialog, 'Close dialog').click();
  await expect(panel(page).getByText('1 field edited')).toBeVisible();
  const output = await collect(page, button(page, 'Download PDF'), evidence.outputPath('form-filled.pdf'));
  const doc = await PDFDocument.load(output, { updateMetadata: false });
  const form = doc.getForm();
  expect(form.getTextField('Applicant').getText()).toBe('北区服务组');
  expect(form.getTextField('Applicant').acroField.getWidgets()).toHaveLength(2);
  expect(form.getTextField('Visit notes').getText()).toBe(siteNotes);
  expect(form.getTextField('Account.reference').getText()).toBe('000071');
  expect(form.getTextField('Case identifier').getText()).toBe('AUTO-017');
  expect(form.getCheckBox('Needs follow-up').isChecked()).toBe(true);
  expect(form.getOptionList('Dispatch areas').getSelected()).toEqual(['South', 'West']);
  expect(form.getRadioGroup('Site access').getSelected()).toBe('Escorted');
  expect(form.getDropdown('Processing').getSelected()).toEqual(['Deferred']);
  expect(form.getDropdown('Custom code').getSelected()).toEqual([]);
  expect(doc.getPage(2).getRotation().angle).toBe(90);
});

test('saves the selected PDF list row when two choices share a code', async ({ page }, evidence) => {
  const name = 'Approved operations';
  const source = Buffer.from(await fixedListPdf(['Morning berth', 'Evening berth', 'Review sheet'], {
    selected: [0, 2], codes: ['B-17', 'B-17', 'R-03'], missing: false,
  }));
  await writeFile(evidence.outputPath('original-list.pdf'), source);
  await load(page, source);
  await button(page, 'Fill form').click();
  const control = value(page, name);
  const labels = () => control.locator('option:checked').allTextContents();
  await expect.poll(labels).toEqual(['Morning berth', 'Review sheet']);
  await control.selectOption([{ label: 'Evening berth' }, { label: 'Review sheet' }]);
  await expect.poll(labels).toEqual(['Evening berth', 'Review sheet']);

  async function download(filename) {
    return collect(page, button(page, 'Download PDF'), evidence.outputPath(filename));
  }
  async function readSelection(bytes) {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const field = document.getForm().getOptionList(name).acroField.dict;
    return {
      indices: field.lookup(PDFName.of('I'), PDFArray).asArray().map((index) => index.asNumber()),
      values: field.lookup(PDFName.of('V'), PDFArray).asArray().map((code) => code.decodeText()),
    };
  }
  const expected = { indices: [1, 2], values: ['B-17', 'R-03'] };
  expect(await readSelection(await download('reselected-list.pdf'))).toEqual(expected);
  await button(page, 'Undo PDF edit').click();
  await expect.poll(labels).toEqual(['Morning berth', 'Review sheet']);
  expect((await download('undo-list.pdf')).equals(source)).toBe(true);
  await button(page, 'Redo PDF edit').click();
  await expect.poll(labels).toEqual(['Evening berth', 'Review sheet']);
  expect(await readSelection(await download('redo-list.pdf'))).toEqual(expected);
});

test('keeps both selected list rows when importing their exported PDF form data', async ({ page }, evidence) => {
  const name = 'Approved operations';
  const codes = ['B-17', 'B-17'];
  const source = Buffer.from(await fixedListPdf(['First berth', 'Second berth', 'North storage'],
    { selected: [0, 1], codes: [...codes, 'N-03'], missing: false }));
  await load(page, source);
  await button(page, 'Fill form').click();
  await button(panel(page), 'Form data').click();
  const dialog = modal(page);
  await button(dialog, 'Export values').click();
  const json = await collect(page, button(dialog, 'Download JSON'), evidence.outputPath('same-rows.json'));
  const xfdf = await collect(page, button(dialog, 'Download XFDF'), evidence.outputPath('same-rows.xfdf'));
  expect(JSON.parse(json)[name]).toEqual(codes);
  expect(Object.fromEntries(parseFormData(xfdf.toString()).entries)[name]).toEqual(codes);

  await button(dialog, 'Import values').click();
  const picker = dialog.getByLabel('Choose form data file', { exact: true });
  for (const [filename, mimeType, buffer] of [
    ['Same rows.json', 'application/json', json], ['Same rows.xfdf', 'application/vnd.adobe.xfdf', xfdf],
  ]) {
    await picker.setInputFiles({ name: filename, mimeType, buffer });
    await expect(dialog.getByRole('heading', { name: filename, exact: true })).toBeVisible();
    await expect(row(dialog, name)).toContainText('Already matches');
    await expect(row(dialog, name).getByRole('checkbox')).toBeDisabled();
    await expect(button(dialog, 'Apply selected values')).toBeDisabled();
  }
  await button(dialog, 'Close dialog').click();
  const output = await collect(page, button(page, 'Download PDF'), evidence.outputPath('same-rows.pdf'));
  expect(output.equals(source)).toBe(true);
});

test('discards a superseded import review even if the newly selected data cannot be read', async ({ page }, evidence) => {
  await load(page, await exchangeFormPdf());
  await button(page, 'Fill form').click();
  await value(page, 'Processing').selectOption('Deferred');
  await button(panel(page), 'Form data').click();
  const dialog = modal(page);
  const apply = button(dialog, 'Apply selected values');
  async function choose(text) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(dialog, 'Open data file').click()]);
    await chooser.setFiles(text === null ? [] : {
      name: 'Dispatch answers.json', mimeType: 'application/json', buffer: Buffer.from(text),
    });
  }

  await choose('{"Applicant":"Prior answer"}');
  await expect(row(dialog, 'Applicant')).toContainText('Prior answer');
  await expect(apply).toBeEnabled();
  await choose(null);
  await expect(row(dialog, 'Applicant')).toContainText('Prior answer');
  await expect(apply).toBeEnabled();

  await choose('{"Applicant":"Corrected answer');
  await expect(dialog.getByRole('alert')).toContainText('reached end of input');
  await expect(apply).toHaveCount(0);
  await expect(row(dialog, 'Applicant')).toHaveCount(0);
  await button(dialog, 'Export values').click();
  const exported = await collect(page, button(dialog, 'Download JSON'), evidence.outputPath('draft-after-replacement.json'));
  expect(JSON.parse(exported)).toMatchObject({ Applicant: 'Initial draft', Processing: 'Deferred' });

  await button(dialog, 'Import values').click();
  await choose('{"Applicant":"Corrected answer"}');
  await expect(row(dialog, 'Applicant')).toContainText('Corrected answer');
  await apply.click();
  await expect(dialog).toHaveCount(0);
  await expect(value(page, 'Processing')).toHaveValue('Deferred');
  const output = await collect(page, button(page, 'Download PDF'), evidence.outputPath('same-name-recovered.pdf'));
  const form = (await PDFDocument.load(output, { updateMetadata: false })).getForm();
  expect(form.getTextField('Applicant').getText()).toBe('Corrected answer');
  expect(form.getDropdown('Processing').getSelected()).toEqual(['Deferred']);
});

test('recovers from a rejected pasted file, reviews JSON on a narrow display and releases its workers', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        const asset = new URL(url, location.href).pathname;
        super(url, options);
        this.readsFormData = asset.includes('form-data.worker');
      }
      postMessage(message, ...rest) {
        if (this.readsFormData && message?.action === 'read' && message.payload?.file?.name === 'Stop test.xfdf') return;
        super.postMessage(message, ...rest);
      }
    };
  });
  const external = unexpectedPdfRequests(page, baseURL);
  await load(page, await exchangeFormPdf());
  await openViaFinder(page);
  const dialog = modal(page);
  await loadXfdf(dialog, sampleFormXfdf, 'Stop test.xfdf');
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(1);
  await button(dialog, 'Stop reading').click();
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(0);
  await button(dialog, 'Paste data').click();
  const paste = dialog.getByRole('textbox', { name: 'JSON or XFDF contents', exact: true });
  await expect(paste).toBeFocused();
  await paste.fill('<!DOCTYPE xfdf SYSTEM "https://example.org/test.dtd"><xfdf xmlns="http://ns.adobe.com/xfdf/"><fields/></xfdf>');
  await button(dialog, 'Review pasted values').click();
  await expect(dialog.getByRole('alert')).toContainText('document type');
  await expect(paste).toHaveValue(/example\.org/u);
  await paste.fill('{"Account":{"reference":90071992547409931},"Applicant":"回访-01","No match":{"value":"sample"}}');
  await button(dialog, 'Review pasted values').click();
  await expect(row(dialog, 'Account.reference')).toContainText('90071992547409931');
  await dialog.getByRole('combobox', { name: 'Review filter' }).selectOption('attention');
  await expect(row(dialog, 'No match.value')).toContainText('Field absent from PDF');
  await expect(row(dialog, 'Applicant')).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Review filter' }).selectOption('changes');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const applicant = row(dialog, 'Applicant');
  await applicant.getByText('Applicant', { exact: true }).click();
  await expect(applicant.getByRole('checkbox')).not.toBeChecked();
  await expect(button(dialog, 'Apply selected values')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: evidence.outputPath('form-data-narrow.png') });
  await button(dialog, 'Close dialog').click();
  const output = await collect(page, button(page, 'Download PDF'), evidence.outputPath('form-unapplied.pdf'));
  expect((await PDFDocument.load(output)).getForm().getTextField('Account.reference').getText()).toBe('000014');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().map(worker => worker.url())).toEqual([]);
  expect(external).toEqual([]);
  expect(await documentStorage(page)).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
  expect(page.workers().filter(workerAsset)).toHaveLength(0);
});

test('applies only allowed fields in a signed incremental form data copy', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const original = await readFile(new URL('certified-fill.pdf', signatureFixtures));
  await writeFile(evidence.outputPath('signed-original.pdf'), original);
  await load(page, original);
  await expect(page.getByText('Certified PDF · Fill fields and save a new revision')).toBeVisible({ timeout: 20_000 });
  await openViaFinder(page);
  const dialog = modal(page);
  await loadXfdf(dialog, '<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields>' +
    '<field name="Reference"><value>BLOCK-THIS</value></field><field name="Site"><value>Bay 22</value></field>' +
    '<field name="Confirmed"><value>Yes</value></field></fields></xfdf>');
  await expect(row(dialog, 'Reference')).toContainText('Locked by signature');
  await expect(row(dialog, 'Reference').getByRole('checkbox')).toBeDisabled();
  await button(dialog, 'Apply selected values').click();
  await expect(dialog).toHaveCount(0);
  const bytes = await collect(page, button(page, 'Download PDF'), evidence.outputPath('signed-form-data.pdf'));
  expect(bytes.subarray(0, original.length)).toEqual(original);
  const form = (await PDFDocument.load(bytes, { updateMetadata: false })).getForm();
  expect(form.getTextField('Reference').getText()).toBe('APP-081');
  expect(form.getTextField('Site').getText()).toBe('Bay 22');
  expect(form.getCheckBox('Confirmed').isChecked()).toBe(true);
  await button(page, 'Find PDF tools').click();
  const tools = modal(page, 'Find a PDF tool');
  await tools.getByRole('combobox').fill('restore form defaults');
  await tools.getByRole('option', { name: /^Restore form defaults/u }).click();
  const reset = modal(page, 'Restore form defaults');
  await expect(reset.getByText('Bay 4', { exact: true })).toBeVisible();
  await expect(reset.getByRole('checkbox', { name: 'Restore Reference', exact: true })).toHaveCount(0);
  await button(reset, 'Apply reset').click();
  await expect(reset).toHaveCount(0);
  const restored = await collect(page, button(page, 'Download PDF'), evidence.outputPath('signed-reset.pdf'));
  expect(restored.subarray(0, original.length)).toEqual(original);
  const defaults = (await PDFDocument.load(restored, { updateMetadata: false })).getForm();
  expect(defaults.getTextField('Reference').getText()).toBe('APP-081');
  expect(defaults.getTextField('Site').getText()).toBe('Bay 4');
  expect(defaults.getCheckBox('Confirmed').isChecked()).toBe(false);
});

test('writes both shared-code rows to the PDF after replacing a different selection from XFDF', async ({ page }, evidence) => {
  const name = 'Approved operations';
  const source = await fixedListPdf(['First berth', 'Storage', 'Last berth', 'Dispatch'],
    { selected: [1, 3], codes: ['B-17', 'N-03', 'B-17', 'D-04'], missing: false });
  await load(page, source);
  await button(page, 'Fill form').click();
  const labels = () => value(page, name).locator('option:checked').allTextContents();
  await expect.poll(labels).toEqual(['Storage', 'Dispatch']);
  await button(panel(page), 'Form data').click();
  const dialog = modal(page);
  await loadXfdf(dialog, '<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields><field name="Approved operations">' +
    '<value>B-17</value><value>B-17</value></field></fields></xfdf>');
  await button(dialog, 'Apply selected values').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(labels).toEqual(['First berth', 'Last berth']);
  const bytes = await collect(page, button(page, 'Download PDF'), evidence.outputPath('shared-code.pdf'));
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const field = document.getForm().getOptionList(name).acroField.dict;
  expect(field.lookup(PDFName.of('I'), PDFArray).asArray().map((index) => index.asNumber())).toEqual([0, 2]);
  expect(field.lookup(PDFName.of('V'), PDFArray).asArray().map((code) => code.decodeText())).toEqual(['B-17', 'B-17']);
  await button(page, 'Undo PDF edit').click();
  await expect.poll(labels).toEqual(['Storage', 'Dispatch']);
  await button(page, 'Redo PDF edit').click();
  await expect.poll(labels).toEqual(['First berth', 'Last berth']);
});

test('shows both list labels in the default review and restores both rows in the saved PDF', async ({ page }, evidence) => {
  const name = 'Approved operations';
  const source = await fixedListPdf(['First berth', 'Storage', 'Last berth', 'Dispatch'],
    { selected: [1, 3], codes: ['B-17', 'N-03', 'B-17', 'D-04'], missing: false });
  const document = await PDFDocument.load(source);
  const list = document.getForm().getOptionList(name).acroField;
  const defaults = list.getOptions().filter((_, index) => index === 0 || index === 2).map(({ value }) => value);
  list.dict.set(PDFName.of('DV'), document.context.obj(defaults));
  await load(page, await document.save({ updateFieldAppearances: false }));
  await button(page, 'Fill form').click();
  await button(panel(page), 'Restore defaults').click();
  const review = modal(page, 'Restore form defaults');
  await expect(review.getByText('First berth · Last berth', { exact: true })).toBeVisible();
  await button(review, 'Apply reset').click();
  await expect(review).toHaveCount(0, { timeout: 20_000 });
  const labels = () => value(page, name).locator('option:checked').allTextContents();
  await expect.poll(labels).toEqual(['First berth', 'Last berth']);
  const bytes = await collect(page, button(page, 'Download PDF'), evidence.outputPath('list-defaults.pdf'));
  const saved = await PDFDocument.load(bytes);
  const field = saved.getForm().getOptionList(name).acroField.dict;
  expect(field.lookup(PDFName.of('I'), PDFArray).asArray().map((index) => index.asNumber())).toEqual([0, 2]);
  expect(field.lookup(PDFName.of('V'), PDFArray).asArray().map((code) => code.decodeText())).toEqual(['B-17', 'B-17']);
});

test('keeps whole characters in form data previews and the original text on export', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 360, height: 790 });
  const prefix = 'field '.repeat(29) + 'Lab ';
  const note = prefix + '👩🏾‍🔬 visit';
  await load(page, await exchangeFormPdf());
  await openViaFinder(page);
  const dialog = modal(page);
  await loadXfdf(dialog, '<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields>' +
    '<field name="Visit notes"><value>' + note + '</value></field></fields></xfdf>');
  const field = row(dialog, 'Visit notes');
  const summary = field.locator('summary').first();
  await expect(summary).toHaveText(prefix + '…');
  await summary.click();
  await expect(summary.locator('..').locator('bdi')).toHaveText(note);
  await button(dialog, 'Apply selected values').click();
  await expect(dialog).toHaveCount(0);
  await openViaFinder(page);
  await button(dialog, 'Export values').click();
  const exported = await collect(page, button(dialog, 'Download JSON'), evidence.outputPath('notes.json'));
  expect(JSON.parse(exported)['Visit notes']).toBe(note);
});
