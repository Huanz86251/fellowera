import { documentStorage } from './document-storage.js';
import { expect, test } from '@playwright/test';
import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { signatureFixtures } from '../pdf-certificate-fixture.mjs';
import { fixedListPdf } from '../pdf-fixed-list-fixture.mjs';
import { batchFillTemplatePdf, batchFillWorkbook, calculatedBatchWorkbook, northNotes, numericBatchWorkbook } from '../pdf-batch-fill-fixture.mjs';
import { calculatedFormPdf, numericFormPdf } from '../pdf-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const panel = (page) => page.getByRole('dialog', { name: 'Fill PDF from spreadsheet', exact: true });
const item = (dialog, row) => dialog.getByRole('button', { name: new RegExp('^Row ' + row + '\\b', 'u') });
const file = (name, buffer, mimeType = 'application/pdf') => ({ name, mimeType, buffer: Buffer.from(buffer) });

async function welcome(page) {
  await page.goto('./?lang=en');
  await button(page, 'Fill PDF from spreadsheet').click();
  await expect(panel(page)).toBeVisible();
}

async function findTool(page) {
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('Excel to PDF form');
  await finder.getByRole('option', { name: /^Fill PDF from spreadsheet/u }).click();
  await expect(panel(page)).toBeVisible();
}

async function choosePdf(dialog, data) {
  await expect(button(dialog, 'Choose PDF template')).toBeEnabled();
  await dialog.getByLabel('Choose PDF template', { exact: true }).setInputFiles(data);
}

async function chooseTable(dialog, data) {
  await expect(button(dialog, 'Choose worksheet file')).toBeEnabled();
  await dialog.getByLabel('Choose worksheet file', { exact: true }).setInputFiles(data);
  await expect(dialog.getByLabel('Range (first row has column names)', { exact: true })).toBeVisible();
}

async function save(page, dialog, name, output) {
  const created = page.waitForEvent('download');
  await button(dialog, name).click();
  await (await created).saveAs(output);
}

async function archive(output) {
  const reader = new ZipReader(new BlobReader(new Blob([await readFile(output)])));
  try {
    const entries = await reader.getEntries();
    return new Map(await Promise.all(entries.map(async (entry) => [entry.filename, await entry.getData(
      entry.filename.endsWith('.pdf') ? new Uint8ArrayWriter() : new TextWriter())])));
  } finally { await reader.close(); }
}

test('opens localized spreadsheet batch fill for an initial and replacement PDF', async ({ page }, evidence) => {
  test.setTimeout(120_000);
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const msg = (key, values = {}) => messages[key].replace(/\{(\w+)\}/gu, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar').format;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./fill-pdf-from-spreadsheet-ar.html');
  const picker = page.locator('input[type=file]').first();
  const source = await batchFillTemplatePdf();
  await writeFile(evidence.outputPath('source.pdf'), source);
  await picker.setInputFiles(file('Work-orders.pdf', source));
  const dialog = page.getByRole('dialog', { name: msg('Fill PDF from spreadsheet'), exact: true });
  await expect(dialog).toHaveAttribute('dir', 'rtl', { timeout: 25_000 });
  await expect(dialog.getByText('Work-orders.pdf', { exact: true })).toBeVisible({ timeout: 25_000 });
  const worksheet = msg('Choose worksheet file');
  await expect(button(dialog, worksheet)).toBeEnabled();
  await dialog.getByLabel(worksheet, { exact: true }).setInputFiles(file('Dispatch.csv',
    'Applicant,Account.reference,Delivery file\r\n北区巡检,00017,dispatch-a\r\n山田,00029,dispatch-b\r\n', 'text/csv'));
  const range = dialog.getByLabel(msg('Range (first row has column names)'), { exact: true });
  await range.fill('Z1:Z3');
  await button(dialog, msg('Read range')).click();
  await expect(dialog.getByRole('alert')).toHaveText(msg('Could not read the worksheet. Check the file and selected range.'));
  const diagnostics = dialog.locator('details.structured-diagnostic');
  await expect(diagnostics.getByText('Choose a range within the worksheet.')).toBeHidden();
  await diagnostics.getByText(msg('Technical details'), { exact: true }).click();
  await expect(diagnostics.locator('[lang="en"][dir="ltr"]')).toHaveText('Choose a range within the worksheet.');
  await range.fill('A1:C3');
  await button(dialog, msg('Read range')).click();
  await dialog.getByRole('textbox', { name: msg('Find PDF fields') }).fill('Account.reference');
  await expect(dialog.getByRole('combobox', { name: msg('Match field {field}', { field: 'Account.reference' }), exact: true })).toHaveValue('1');
  await dialog.getByLabel(msg('Name copies from'), { exact: true }).selectOption({ label: 'Delivery file (C)' });
  await button(dialog, msg('Review copies')).click();
  await expect(dialog.getByText(msg('{count} selected · {attention} need review', { count: number(2), attention: number(0) }))).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: msg('Include row {row}', { row: number(2) }) })).toBeChecked();
  await expect(dialog.getByRole('heading', { name: msg('Fields for row {row}', { row: number(2) }) })).toBeVisible();
  await expect(dialog.getByText('00017', { exact: true })).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: evidence.outputPath('ar-review.png') });

  await button(dialog, msg('Preview this PDF')).click();
  const sampleDownload = msg('Download this PDF');
  await expect(button(dialog, sampleDownload)).toBeEnabled({ timeout: 18_000 });
  const sample = evidence.outputPath('sample.pdf');
  await save(page, dialog, sampleDownload, sample);
  await button(dialog, msg('Back to review')).click();
  const output = evidence.outputPath('submitted-copies.zip');
  await save(page, dialog, msg('Download PDF ZIP'), output);
  const copies = await archive(output);
  expect([...copies.keys()]).toEqual(['dispatch-a.pdf', 'dispatch-b.pdf', 'batch-index.csv']);
  expect(copies.get('batch-index.csv')).toMatch(/2,dispatch-a\.pdf,Ready\r\n3,dispatch-b\.pdf,Ready/u);
  for (const [name, id, applicant] of [['dispatch-a.pdf', '00017', '北区巡检'], ['dispatch-b.pdf', '00029', '山田']]) {
    const doc = await PDFDocument.load(copies.get(name), { updateMetadata: false });
    const form = doc.getForm();
    expect(form.getTextField('Account.reference').getText()).toBe(id);
    expect(form.getTextField('Applicant').getText()).toBe(applicant);
    expect(form.getTextField('Applicant').acroField.getWidgets()).toHaveLength(2);
    expect(form.getTextField('Case identifier').getText()).toBe('AUTO-017');
    expect(form.getTextField('Device access code').getText()).toBe('DEVICE-TEST');
  }
  const samplePdf = await PDFDocument.load(await readFile(sample), { updateMetadata: false });
  expect(samplePdf.getForm().getTextField('Account.reference').getText()).toBe('00017');

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await picker.setInputFiles(file('Second template.pdf', await batchFillTemplatePdf({ distinctChoices: true })));
  await expect(dialog.getByText('Second template.pdf', { exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(dialog.getByLabel(msg('Range (first row has column names)'), { exact: true })).toHaveCount(0);
});

test('previews calculated workbook copies and leaves out a row whose resulting total exceeds the form limit', async ({ page }, evidence) => {
  test.setTimeout(80_000);
  const source = await calculatedFormPdf({ order: 'absent', maximum: 20_000 });
  const workbook = await calculatedBatchWorkbook();
  await writeFile(evidence.outputPath('calculation-orders.xlsx'), workbook);
  await writeFile(evidence.outputPath('calculation-template.pdf'), source);
  await welcome(page);
  const dialog = panel(page);
  await choosePdf(dialog, file('Calculated order.pdf', source));
  await chooseTable(dialog, file('Calculated orders.xlsx', workbook, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
  await dialog.getByLabel('Range (first row has column names)', { exact: true }).fill('A1:E4');
  await button(dialog, 'Read range').click();
  await expect(dialog.getByRole('combobox', { name: 'Match field Order total', exact: true })).toHaveCount(0);
  await button(dialog, 'Review copies').click();
  await expect(dialog.getByText('2 selected · 1 need review')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Include row 3' })).toBeDisabled();
  const results = dialog.getByRole('region', { name: 'Calculated results', exact: true });
  await item(dialog, 3).click();
  await expect(results).toContainText('Maximum 20000');
  await item(dialog, 2).click();
  await expect(results).toContainText('4,23 €');
  await page.screenshot({ path: evidence.outputPath('calculated-workbook-review.png') });
  const zip = evidence.outputPath('calculated-orders.zip');
  await save(page, dialog, 'Download PDF ZIP', zip);
  const copies = await archive(zip);
  expect([...copies.keys()]).toEqual(['Calculated order - 2.pdf', 'Calculated order - 4.pdf', 'batch-index.csv']);
  const expected = [['0.123456789', '1.481481', '4.231481', '000073'], ['100.25', '300.75', '303.5', '000075']];
  for (const [index, [name, bytes]] of [...copies].slice(0, 2).entries()) {
    await writeFile(evidence.outputPath(name), bytes);
    const form = (await PDFDocument.load(bytes, { updateMetadata: false })).getForm();
    expect(['Unit amount', 'Line subtotal', 'Order total', 'Order reference'].map((name) => form.getTextField(name).getText()))
      .toEqual(expected[index]);
  }
});

test('uses exact worksheet numbers and excludes rows outside native PDF field limits', async ({ page }, evidence) => {
  test.setTimeout(80_000);
  const source = await numericFormPdf();
  const workbook = await numericBatchWorkbook();
  await writeFile(evidence.outputPath('numeric-orders.xlsx'), workbook);
  await welcome(page);
  const dialog = panel(page);
  await choosePdf(dialog, file('Supply order.pdf', source));
  await chooseTable(dialog, file('Supply orders.xlsx', workbook, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
  await dialog.getByLabel('Range (first row has column names)', { exact: true }).fill('A1:C4');
  await button(dialog, 'Read range').click();
  await button(dialog, 'Review copies').click();
  await expect(dialog.getByText('2 selected · 1 need review')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Include row 3' })).toBeDisabled();
  await item(dialog, 3).click();
  await expect(dialog.getByText('Outside allowed range · Range -5000 to 5000')).toBeVisible();
  await item(dialog, 2).click();
  await expect(dialog.getByText('(1.234,56 €)', { exact: true })).toBeVisible();
  await expect(dialog.getByText('7.5%', { exact: true })).toBeVisible();
  await expect(dialog.getByText('000089', { exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('numeric-batch-review.png') });
  const output = evidence.outputPath('numeric-forms.zip');
  await save(page, dialog, 'Download PDF ZIP', output);
  const entries = await archive(output);
  expect([...entries.keys()]).toEqual(['Supply order - 2.pdf', 'Supply order - 4.pdf', 'batch-index.csv']);
  const expected = [['-1234.555', '0.07495', '000089'], ['5000', '1', '000091']];
  for (const [index, [name, bytes]] of [...entries].slice(0, 2).entries()) {
    await writeFile(evidence.outputPath(name), bytes);
    const form = (await PDFDocument.load(bytes, { updateMetadata: false })).getForm();
    const values = ['Unit amount', 'Discount rate', 'Order reference'].map((fieldName) => form.getTextField(fieldName).getText());
    expect(values).toEqual(expected[index]);
  }
});

test('maps a chosen XLSX range and downloads editable PDF copies with native values and glyphs', async ({ page }, evidence) => {
  test.setTimeout(90_000);
  const source = await batchFillTemplatePdf();
  const workbook = await batchFillWorkbook();
  await writeFile(evidence.outputPath('source.pdf'), source);
  await writeFile(evidence.outputPath('source.xlsx'), workbook);
  await welcome(page);
  const dialog = panel(page);
  await choosePdf(dialog, file('Service form.pdf', source));
  await chooseTable(dialog, file('Dispatch.xlsx', workbook, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
  await dialog.getByLabel('Worksheet', { exact: true }).selectOption({ label: 'Dispatch' });
  await dialog.getByLabel('Range (first row has column names)', { exact: true }).fill('B3:J7');
  await button(dialog, 'Read range').click();
  const map = dialog.getByRole('region', { name: 'Field mapping' });
  await expect(map.getByText('Read-only field', { exact: true })).toBeVisible();
  await map.getByRole('textbox', { name: 'Find PDF fields' }).fill('Account');
  await expect(map.getByRole('combobox', { name: 'Match field Account.reference', exact: true })).toHaveValue('1');
  await dialog.getByLabel('Name copies from', { exact: true }).selectOption({ label: 'Delivery file (I)' });
  await button(dialog, 'Review copies').click();
  await expect(dialog.getByText('3 selected · 1 need review')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Include row 6' })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'Include row 7' }).uncheck();
  await item(dialog, 6).click();
  await expect(dialog.getByText('Choice unavailable', { exact: true })).toBeVisible();
  await item(dialog, 4).click();
  await expect(dialog.getByText('000081', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Keep template value', { exact: true }).last()).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('row-review.png') });
  await button(dialog, 'Preview this PDF').click();
  await expect(dialog.getByRole('img', { name: 'Filled copy page 1', exact: true })).toBeVisible();
  await button(dialog, 'Next comparison page').click();
  await button(dialog, 'Next comparison page').click();
  await expect(dialog.getByRole('img', { name: 'Filled copy page 3', exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('filled-page-preview.png') });
  await save(page, dialog, 'Download this PDF', evidence.outputPath('preview.pdf'));
  await button(dialog, 'Back to review').click();
  await expect(dialog.getByRole('checkbox', { name: 'Include row 7' })).not.toBeChecked();
  const output = evidence.outputPath('forms.zip');
  await save(page, dialog, 'Download PDF ZIP', output);
  const entries = await archive(output);
  expect([...entries.keys()]).toEqual(['service.pdf', 'service (2).pdf', 'batch-index.csv']);
  expect(entries.get('batch-index.csv')).toContain('4,service.pdf,Ready');
  const first = await PDFDocument.load(entries.get('service.pdf'));
  const second = await PDFDocument.load(entries.get('service (2).pdf'));
  const a = first.getForm(), b = second.getForm();
  expect(first.getPage(2).getRotation().angle).toBe(90);
  expect(a.getTextField('Applicant').getText()).toBe('北区巡检');
  expect(a.getTextField('Applicant').acroField.getWidgets()).toHaveLength(2);
  expect(a.getTextField('Visit notes').getText()).toBe(northNotes);
  expect(a.getTextField('Account.reference').getText()).toBe('000081');
  expect(b.getTextField('Account.reference').getText()).toBe('000082');
  expect(a.getTextField('Case identifier').getText()).toBe('AUTO-017');
  expect(a.getTextField('Device access code').getText()).toBe('DEVICE-TEST');
  expect(a.getCheckBox('Needs follow-up').isChecked()).toBe(true);
  expect(b.getCheckBox('Needs follow-up').isChecked()).toBe(false);
  expect(a.getOptionList('Dispatch areas').getSelected()).toEqual(['South', 'West']);
});

test('rejects a signed template and recovers a stopped local CSV batch at 390 pixels', async ({ page, baseURL }, evidence) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const external = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== new URL(baseURL).origin || request.method() !== 'GET')) external.push(request.url());
  });
  await welcome(page);
  const dialog = panel(page);
  const signed = await readFile(new URL('certified-fill.pdf', signatureFixtures));
  await choosePdf(dialog, file('Signed form.pdf', signed));
  await expect(dialog.getByText('Choose an unsigned template for batch filling.')).toBeVisible();
  await choosePdf(dialog, file('Narrow template.pdf', await batchFillTemplatePdf()));
  await chooseTable(dialog, file('Narrow.csv', 'Applicant,Needs follow-up\r\n后续巡检,\r\nCheck B,', 'text/csv'));
  await button(dialog, 'Read range').click();
  await dialog.getByRole('checkbox', { name: 'Clear mapped fields with empty cells' }).check();
  await button(dialog, 'Review copies').click();
  await expect(dialog.getByText('Clear field', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Download PDF ZIP')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: evidence.outputPath('narrow-review.png') });
  let arrive, release;
  const requested = new Promise((resolve) => { arrive = resolve; });
  const delay = new Promise((resolve) => { release = resolve; });
  const font = '**/engines/pdf-edit/NotoSansCJKsc-Regular.otf';
  await page.route(font, async (route) => { arrive(); await delay; await route.abort().catch(() => {}); });
  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  try {
    await button(dialog, 'Download PDF ZIP').click();
    await requested;
    await button(dialog, 'Stop').click();
  } finally { release(); await page.unroute(font); }
  await expect(dialog.getByText('Stopped. You can continue reviewing.')).toBeVisible();
  expect(downloads).toEqual([]);
  const output = evidence.outputPath('resumed.zip');
  await save(page, dialog, 'Download PDF ZIP', output);
  const entries = await archive(output);
  expect([...entries.keys()]).toEqual(['Narrow template - 2.pdf', 'Narrow template - 3.pdf', 'batch-index.csv']);
  const copy = await PDFDocument.load(entries.get('Narrow template - 2.pdf'));
  expect(copy.getForm().getTextField('Applicant').getText()).toBe('后续巡检');
  expect(copy.getForm().getCheckBox('Needs follow-up').isChecked()).toBe(false);
  await button(dialog, 'Close dialog').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(external).toEqual([]);
  expect(await documentStorage(page)).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
});

test('uses a protected reader template and carries an editor draft into copies', async ({ page }, evidence) => {
  test.setTimeout(85_000);
  await page.goto('./?lang=en');
  const protectedFile = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  await page.locator('input[type=file]').first().setInputFiles(file('Restricted form.pdf', protectedFile));
  await page.getByLabel('PDF password', { exact: true }).fill('form-fixture-fill');
  await button(page, 'Unlock').click();
  await expect(button(page, 'Fill form')).toBeVisible();
  await page.evaluate(() => {
    const show = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      if (this.classList.contains('batch-fill-dialog')) {
        HTMLDialogElement.prototype.showModal = show;
        const picker = [...this.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Choose worksheet file');
        this.dataset.worksheetAtOpen = picker?.disabled ? 'disabled' : 'enabled';
      }
      return show.call(this);
    };
  });
  await findTool(page);
  let dialog = panel(page);
  await expect(dialog).toHaveAttribute('data-worksheet-at-open', 'disabled');
  await chooseTable(dialog, file('Protected.csv', 'Applicant\r\nAllowed applicant', 'text/csv'));
  await button(dialog, 'Read range').click();
  await button(dialog, 'Review copies').click();
  await save(page, dialog, 'Download PDF ZIP', evidence.outputPath('protected.zip'));
  await button(dialog, 'Close dialog').click();
  await button(page, 'Close file').click();

  await page.locator('input[type=file]').first().setInputFiles(file('Draft form.pdf', await batchFillTemplatePdf({ distinctChoices: true })));
  await button(page, 'Fill form').click();
  const app = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Applicant', { exact: true });
  await app.fill('手工草稿');
  await findTool(page);
  dialog = panel(page);
  await chooseTable(dialog, file('Choices.tsv', 'Processing\r\nDeferred', 'text/tab-separated-values'));
  await button(dialog, 'Read range').click();
  await button(dialog, 'Review copies').click();
  const output = evidence.outputPath('draft.zip');
  await save(page, dialog, 'Download PDF ZIP', output);
  const copy = await PDFDocument.load((await archive(output)).get('Draft form - 2.pdf'));
  expect(copy.getForm().getTextField('Applicant').getText()).toBe('手工草稿');
  const processing = copy.getForm().getDropdown('Processing');
  expect(processing.getSelected()).toEqual(['Deferred']);
  const normal = processing.acroField.getWidgets()[0].dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFRawStream);
  expect(normal.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict).keys()
    .some((key) => key.decodeText().startsWith('ChoiceLabel-'))).toBe(true);
  await button(dialog, 'Close dialog').click();
  await expect(app).toHaveValue('手工草稿');
  await expect(page.getByText('1 field edited', { exact: true })).toBeVisible();
});

test('uses draft and worksheet list rows with shared export codes in each PDF copy', async ({ page }, evidence) => {
  test.setTimeout(70_000);
  const name = 'Approved operations';
  const codes = ['A', 'A', 'B', 'B'];
  const source = await fixedListPdf(['North', 'South', 'East', 'West'], { selected: [0, 2], codes, missing: false });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(file('Regions.pdf', source));
  await button(page, 'Fill form').click();
  const list = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel(name, { exact: true });
  await list.selectOption([{ label: 'South' }, { label: 'East' }]);
  await expect(list.locator('option:checked')).toHaveText(['South', 'East']);
  await findTool(page);
  const dialog = panel(page);
  await expect(dialog.getByText('Regions.pdf', { exact: true })).toBeVisible({ timeout: 25_000 });
  const rows = ['Editable ID,Approved operations', 'keep,', 'south,South', 'north,North', 'both,"[""South"",""North""]"',
    'mixed,"[""South"",""B"",""B""]"'];
  await chooseTable(dialog, file('Regions.csv', rows.join('\r\n'), 'text/csv'));
  await button(dialog, 'Read range').click();
  await button(dialog, 'Review copies').click();
  await expect(dialog.getByText('5 selected · 0 need review')).toBeVisible();
  await item(dialog, 4).click();
  await expect(dialog.getByText('South (A) · East (B)', { exact: true })).toBeVisible();
  await expect(dialog.getByText('North (A)', { exact: true })).toBeVisible();
  await item(dialog, 5).click();
  await expect(dialog.getByText('North (A) · South (A)', { exact: true })).toBeVisible();
  const output = evidence.outputPath('regions.zip');
  await save(page, dialog, 'Download PDF ZIP', output);
  const copies = await archive(output);
  for (const [i, expected] of [[1, 2], [1], [0], [0, 1], [1, 2, 3]].entries()) {
    const bytes = copies.get('Regions - ' + (i + 2) + '.pdf');
    const form = (await PDFDocument.load(bytes, { updateMetadata: false })).getForm();
    const field = form.getOptionList(name);
    const indices = field.acroField.dict.lookup(PDFName.of('I'), PDFArray).asArray().map((index) => index.asNumber());
    expect.soft(indices, 'worksheet row ' + (i + 2)).toEqual(expected);
    expect.soft(field.getSelected()).toEqual(expected.map((index) => codes[index]));
  }
});

test('keeps whole characters in batch fill previews and the worksheet value in the PDF', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const prefix = 'field '.repeat(19) + 'A Caf';
  const value = prefix + 'e\u0301 visit';
  await welcome(page);
  const dialog = panel(page);
  await choosePdf(dialog, file('Visits.pdf', await batchFillTemplatePdf()));
  await chooseTable(dialog, file('Visits.csv', 'Applicant,Visit notes\r\nRobin,' + value + '\r\n', 'text/csv'));
  await button(dialog, 'Read range').click();
  await button(dialog, 'Review copies').click();
  const summary = dialog.locator('.batch-fill-row-detail summary').first();
  await expect(summary).toHaveText(prefix + '…');
  await summary.click();
  await expect(summary.locator('..').locator('bdi')).toHaveText(value);
  await button(dialog, 'Preview this PDF').click();
  await expect(button(dialog, 'Download this PDF')).toBeEnabled({ timeout: 18_000 });
  const path = evidence.outputPath('visit.pdf');
  await save(page, dialog, 'Download this PDF', path);
  const pdf = await PDFDocument.load(await readFile(path), { updateMetadata: false });
  expect(pdf.getForm().getTextField('Visit notes').getText()).toBe(value);
});
