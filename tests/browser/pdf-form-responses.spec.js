import { documentStorage } from './document-storage.js';
import { expect, test } from '@playwright/test';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { signatureFixtures } from '../pdf-certificate-fixture.mjs';
import { calculatedFormPdf } from '../pdf-fixture.mjs';
import { exchangeFormPdf, sampleFormXfdf } from '../pdf-form-data-fixture.mjs';
import { pageDeletionFormPdf } from '../pdf-form-page-removal-fixture.mjs';
import { formResponsePair } from '../pdf-form-responses-fixture.mjs';
import { editorPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page) => page.getByRole('dialog', { name: 'Collect form responses', exact: true });
const filePicker = (panel) => panel.getByLabel('Choose response files', { exact: true });
const fileRow = (panel, name) => panel.getByRole('listitem').filter({ has: panel.page().getByText(name, { exact: true }) });
const pdfFile = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const dataFile = (name, data) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(data) });

async function start(page) {
  await page.goto('./?lang=en');
  await button(page, 'Collect form responses').click();
  await expect(dialog(page)).toBeVisible();
}

async function finder(page) {
  await button(page, 'Find PDF tools').click();
  const tools = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await tools.getByRole('combobox').fill('PDF forms to Excel');
  await tools.getByRole('option', { name: /^Collect form responses/u }).click();
  await expect(dialog(page)).toBeVisible();
}

async function save(page, panel, output) {
  const saving = page.waitForEvent('download');
  await button(panel, 'Download Excel').click();
  await (await saving).saveAs(output);
}

async function worksheets(output) {
  const reader = new ZipReader(new BlobReader(new Blob([await readFile(output)])));
  try {
    const entries = await reader.getEntries();
    return await Promise.all(entries.filter(({ filename }) => /^xl\/worksheets\/sheet\d+\.xml$/u.test(filename))
      .map((entry) => entry.getData(new TextWriter())));
  } finally { await reader.close(); }
}

test('opens localized PDF response collection from a mixed chooser and drop', async ({ page }, evidence) => {
  test.setTimeout(105_000);
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const msg = (key, values = {}) => messages[key].replace(/\{(\w+)\}/gu, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar').format;
  const [a] = await formResponsePair();
  const locked = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  const inputs = [pdfFile('Response A.pdf', a), dataFile('Submission.xfdf', sampleFormXfdf),
    dataFile('Exact values.json', '{"Applicant":"زيارة","Account.reference":"00303","Literal":"=1+1"}'),
    pdfFile('Unreadable.pdf', '%PDF-1.7\ninvalid'), pdfFile('Protected.pdf', locked)];
  await writeFile(evidence.outputPath('response-a.pdf'), a);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./pdf-form-responses-to-excel-ar.html');
  const picker = page.locator('input[type=file]').first();
  const choose = button(page, msg('Choose response files'));
  await expect(choose).toBeVisible();
  await expect(picker).toHaveAttribute('multiple', '');
  const pickerFormats = (await picker.getAttribute('accept')).split(',');
  expect(pickerFormats).toEqual(expect.arrayContaining(['.pdf', '.xfdf', '.json']));
  await picker.setInputFiles(inputs);
  const panel = page.getByRole('dialog', { name: msg('Collect form responses'), exact: true });
  await expect(panel).toHaveAttribute('dir', 'rtl', { timeout: 22_000 });
  const names = panel.locator('.response-files li strong');
  await expect(names).toHaveText(inputs.map(({ name }) => name));
  await expect(panel.getByText(msg('Ready to read'), { exact: true })).toHaveCount(inputs.length);
  await expect(panel.getByText(msg('Opening password required'), { exact: true })).toHaveCount(0);
  await button(panel, msg('Read responses')).click();
  await expect(panel.getByText(msg('{count} included · {attention} need attention',
    { count: number(3), attention: number(2) }), { exact: true })).toBeVisible({ timeout: 28_000 });
  await expect(fileRow(panel, 'Unreadable.pdf')).toContainText(msg('Could not read this file'));
  await expect(fileRow(panel, 'Protected.pdf')).toContainText(msg('Opening password required'));
  await expect(fileRow(panel, 'Response A.pdf').getByRole('checkbox', {
    name: msg('Include {name}', { name: 'Response A.pdf' }), exact: true,
  })).toBeChecked();
  await button(panel, msg('Preview workbook')).click();
  await panel.locator('summary').filter({ hasText: msg('Choose columns') }).click();
  await panel.getByRole('textbox', { name: msg('Find response fields') }).fill('Account');
  await expect(panel.getByRole('checkbox', { name: msg('Export field {field}', { field: 'Account.reference' }), exact: true })).toBeChecked();
  expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: evidence.outputPath('ar-response-preview.png') });
  const downloading = page.waitForEvent('download');
  await button(panel, msg('Download Excel')).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(msg('PDF form responses.xlsx'));
  const output = evidence.outputPath('arabic-mixed-responses.xlsx');
  await download.saveAs(output);
  const [values, status] = await worksheets(output);
  for (const token of ['Response A.pdf', 'Submission.xfdf', 'Exact values.json', '000081', '00303', '=1+1']) {
    expect(values).toContain(token);
  }
  for (const token of ['<f>', 'LOCAL-ONLY-018', 'DEVICE-TEST', 'WITHHELD-NOTE', 'Unreadable.pdf', 'Protected.pdf']) {
    expect(values).not.toContain(token);
    expect(status).not.toContain(token);
  }
  expect(status).toContain(msg('Missing'));
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(choose).toBeFocused();

  const dropped = await page.evaluateHandle((files) => {
    const data = new DataTransfer();
    for (const { name, bytes, type } of files) {
      data.items.add(new File([Uint8Array.from(atob(bytes), (byte) => byte.charCodeAt(0))], name, { type }));
    }
    return data;
  }, inputs.slice(0, 2).map(({ name, mimeType, buffer }) => ({ name, type: mimeType, bytes: buffer.toString('base64') })));
  await page.locator('.discovery-scroll').dispatchEvent('drop', { dataTransfer: dropped });
  await expect(names).toHaveText(['Response A.pdf', 'Submission.xfdf']);
  await expect(panel.getByText(msg('Ready to read'), { exact: true })).toHaveCount(2);
  await dropped.dispose();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await picker.setInputFiles(Array.from({ length: 121 }, (_, index) => dataFile('Response ' + (index + 1) + '.json', '{"Value":"001"}')));
  await expect(panel.getByRole('alert')).toHaveText(msg('Collect up to 120 files at a time.'));
  await expect(panel.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(names).toHaveCount(120);
});

test('collects mixed responses with a bad file, reviews columns and exports native literal values', async ({ page }, evidence) => {
  test.setTimeout(80_000);
  const [a, b] = await formResponsePair();
  await writeFile(evidence.outputPath('response-a.pdf'), a);
  await writeFile(evidence.outputPath('response-b.pdf'), b);
  const reference = await PDFDocument.create();
  reference.addPage().drawText('No fields');
  await start(page);
  const panel = dialog(page);
  await filePicker(panel).setInputFiles([pdfFile('Response A.pdf', a), pdfFile('Unreadable.pdf', '%PDF-1.7\ninvalid'),
    pdfFile('Response B.pdf', b), pdfFile('Reference only.pdf', await reference.save()), dataFile('Submission.xfdf', sampleFormXfdf),
    dataFile('Exact values.json', '{"Applicant":"上门回访","Account.reference":90071992547409931}')]);
  await button(panel, 'Read responses').click();
  await expect(panel.getByText('4 included · 2 need attention', { exact: true })).toBeVisible();
  await expect(fileRow(panel, 'Unreadable.pdf')).toContainText('Could not read this file');
  await expect(fileRow(panel, 'Reference only.pdf')).toContainText('No fillable PDF fields');
  await button(panel, 'Move up Response B.pdf').click();
  await fileRow(panel, 'Response B.pdf').dragTo(fileRow(panel, 'Response A.pdf'));
  await button(panel, 'Preview workbook').click();
  await panel.getByText('Choose columns', { exact: false }).click();
  const search = panel.getByRole('textbox', { name: 'Find response fields' });
  await search.fill('Processing');
  await panel.getByRole('checkbox', { name: 'Export field Processing', exact: true }).uncheck();
  await search.fill('Device access code');
  await expect(panel.getByText('No matching fields.')).toBeVisible();
  await search.fill('Account');
  await expect(panel.getByRole('checkbox', { name: 'Export field Account.reference', exact: true })).toBeChecked();
  await panel.locator('summary').filter({ hasText: 'Choose columns' }).click();
  await button(panel, 'Next columns page').click();
  const table = panel.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Visit notes', exact: true })).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: 'Response A.pdf' })).toContainText('Blank');
  await expect(table.getByRole('row').filter({ hasText: 'Response B.pdf' })).toContainText('Missing');
  await expect(table.getByRole('row').nth(1)).toContainText('Response B.pdf');
  await page.screenshot({ path: evidence.outputPath('responses-desktop.png') });
  const output = evidence.outputPath('form-responses.xlsx');
  await save(page, panel, output);
  const [values, status] = await worksheets(output);
  for (const value of ['Response A.pdf', 'Response B.pdf', '000081', '000082', '90071992547409931', '=1+1', '北区服务组']) expect(values).toContain(value);
  for (const token of ['<f>', 'LOCAL-ONLY-018', 'DEVICE-TEST', 'WITHHELD-NOTE', 'Do not export', 'Device access code', 'Processing']) {
    expect(values).not.toContain(token);
    expect(status).not.toContain(token);
  }
  expect(status).toContain('Unavailable');
  expect(status).toContain('Blank');
  expect(status).toContain('Missing');
});

test('stops a response read at 390 pixels, keeps completed data and checks protected and signed PDFs locally', async ({ page, baseURL }, evidence) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    let blocked = false;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        const asset = new URL(url, location.href).pathname;
        super(url, options);
        this.readsFormData = asset.includes('form-data.worker');
      }
      postMessage(message, ...rest) {
        if (!blocked && this.readsFormData && message?.action === 'read' && message.payload?.file?.name === 'Pending.xfdf') {
          blocked = true;
          return;
        }
        super.postMessage(message, ...rest);
      }
    };
  });
  const external = unexpectedPdfRequests(page, baseURL);
  const signed = await readFile(new URL('certified-fill.pdf', signatureFixtures));
  const locked = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  await start(page);
  const panel = dialog(page);
  await filePicker(panel).setInputFiles([pdfFile('Signed.pdf', signed), dataFile('Pending.xfdf', sampleFormXfdf), pdfFile('Protected.pdf', locked)]);
  await button(panel, 'Read responses').click();
  const dataWorkers = () => page.workers().filter((worker) => /\/form-data\.worker(?:-|[.])/u.test(new URL(worker.url()).pathname));
  await expect.poll(() => dataWorkers().length).toBe(1);
  await button(panel, 'Stop reading').click();
  await expect(panel.getByText('Stopped. Files already read are still available.')).toBeVisible();
  await expect.poll(() => dataWorkers().length).toBe(0);
  await expect(fileRow(panel, 'Signed.pdf').getByRole('checkbox')).toBeChecked();
  await button(panel, 'Read responses').click();
  const protectedRow = fileRow(panel, 'Protected.pdf');
  await expect(protectedRow).toContainText('Opening password required');
  await button(protectedRow, 'Enter password').click();
  const input = protectedRow.getByLabel('PDF password', { exact: true });
  await expect(input).toBeFocused();
  await input.fill('incorrect');
  await button(protectedRow, 'Unlock and read').click();
  await expect(protectedRow).toContainText('Password did not unlock the file');
  await button(protectedRow, 'Enter password').click();
  await input.fill('form-fixture-fill');
  await button(protectedRow, 'Unlock and read').click();
  await expect(protectedRow).toContainText('PDF restricts extraction');
  await expect(panel.getByText('2 included · 1 need attention', { exact: true })).toBeVisible();
  await button(panel, 'Preview workbook').click();
  await expect(button(panel, 'Download Excel')).toBeInViewport({ ratio: 1 });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: evidence.outputPath('responses-mobile.png') });
  await save(page, panel, evidence.outputPath('signed-and-portable.xlsx'));
  await button(panel, 'Close dialog').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(external).toEqual([]);
  expect(await documentStorage(page)).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
});

test('opens from the reader and sends the current edit draft to a linked workbook with return context', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(pdfFile('Service order.pdf', await exchangeFormPdf()));
  await expect(button(page, 'Fill form')).toBeVisible();
  await finder(page);
  let panel = dialog(page);
  await button(panel, 'Read responses').click();
  await button(panel, 'Preview workbook').click();
  await expect(panel.getByRole('table')).toContainText('Initial draft');
  await button(panel, 'Close dialog').click();
  await expect(button(page, 'Find PDF tools')).toBeFocused();
  await button(page, 'Fill form').click();
  const applicant = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Applicant', { exact: true });
  await applicant.fill('草稿 000092');
  await finder(page);
  panel = dialog(page);
  await button(panel, 'Read responses').click();
  await button(panel, 'Preview workbook').click();
  await expect(panel.getByRole('table')).toContainText('草稿 000092');
  await save(page, panel, evidence.outputPath('current-draft.xlsx'));
  await button(panel, 'Open in workspace').click();
  await expect(button(page, 'Back to PDF')).toBeVisible();
  await expect(page.getByRole('gridcell', { name: '草稿 000092', exact: true })).toBeVisible();
  await button(page, 'Back to PDF').click();
  await expect(panel.getByRole('table')).toContainText('草稿 000092');
  await button(panel, 'Close dialog').click();
  await expect(applicant).toHaveValue('草稿 000092');
  await expect(page.getByText('1 field edited', { exact: true })).toBeVisible();
});

test('collects dependent PDF calculations with their unsaved inputs into Excel', async ({ page }, evidence) => {
  const original = await calculatedFormPdf({ order: 'reverse' });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(pdfFile('Order draft.pdf', original));
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const units = fields.getByLabel('Units', { exact: true });
  await units.fill('12');
  await expect(fields.locator('output[aria-label="Order total"]')).toHaveText('14.816,75 €');
  await (await editorPdfTool(page, 'Review')).click();
  await expect(fields).toHaveCount(0);

  await finder(page);
  const panel = dialog(page);
  await filePicker(panel).setInputFiles(pdfFile('Original order.pdf', original));
  await button(panel, 'Read responses').click();
  await button(panel, 'Preview workbook').click();
  const output = evidence.outputPath('calculated-draft.xlsx');
  await save(page, panel, output);
  const { read, utils } = await import('xlsx');
  const workbook = read(await readFile(output));
  const rows = utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
  expect(rows).toMatchObject([
    { Units: '12', 'Line subtotal': '14814', 'Order total': '14816.75' },
    { Units: '10', 'Line subtotal': '12345', 'Order total': '12347.75' },
  ]);
  await button(panel, 'Close dialog').click();
  await (await editorPdfTool(page, 'Forms')).click();
  await expect(units).toHaveValue('12');
  await expect(page.getByText('1 field edited', { exact: true })).toBeVisible();
});

test('keeps failed PDF calculations unavailable until the draft can be calculated', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(pdfFile('Limited total.pdf', await calculatedFormPdf({ maximum: 15_000 })));
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const units = fields.getByLabel('Units', { exact: true });
  const { read, utils } = await import('xlsx');

  async function collect(amount, filename) {
    await units.fill(amount);
    await finder(page);
    const panel = dialog(page);
    await button(panel, 'Read responses').click();
    await button(panel, 'Preview workbook').click();
    const output = evidence.outputPath(filename);
    await save(page, panel, output);
    const workbook = read(await readFile(output));
    const rows = workbook.SheetNames.map((name) => utils.sheet_to_json(workbook.Sheets[name], { defval: '' }));
    await button(panel, 'Close dialog').click();
    await expect(units).toHaveValue(amount);
    return rows;
  }

  expect(await collect('13', 'unavailable-total.xlsx')).toMatchObject([
    [{ Units: '13', 'Line subtotal': '16048.5', 'Order total': '' }],
    [{ Units: 'Filled', 'Line subtotal': 'Filled', 'Order total': 'Unavailable' }],
  ]);
  expect(await collect('12', 'recalculated-total.xlsx')).toMatchObject([
    [{ Units: '12', 'Line subtotal': '14814', 'Order total': '14816.75' }],
    [{ Units: 'Filled', 'Line subtotal': 'Filled', 'Order total': 'Filled' }],
  ]);
});

test('keeps saved responses on surviving pages through a native delete, download and undo', async ({ page, baseURL }, evidence) => {
  test.setTimeout(70_000);
  page.setDefaultTimeout(15_000);
  const source = await pageDeletionFormPdf();
  const key = PDFName.of;
  const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const input = await load(source);
  const pageRefs = input.getPages().map(({ ref }) => String(ref));
  const originalShared = input.getForm().getTextField('shared').acroField.dict.lookup(key('Kids')).get(1);
  const origin = new URL(baseURL).origin;
  const outside = unexpectedPdfRequests(page, baseURL);
  await page.route('**/*', (route) => {
    const request = route.request();
    const address = new URL(request.url());
    if (/^https?:$/u.test(address.protocol) && (address.origin !== origin || request.method() !== 'GET')) {
      return route.abort();
    }
    return route.continue();
  });

  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(pdfFile('Source form.pdf', source));
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(page, 'Page overview').click();
  const organizer = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(organizer, 'Page 2').click();
  await button(organizer, 'Delete selected').click();
  const confirmation = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await expect(confirmation.getByText('Delete page 2? This can be undone.')).toBeVisible();
  await button(confirmation, 'Confirm deletion').click();
  await expect(organizer.locator('.page-overview-card')).toHaveCount(2);
  await button(organizer, 'Return to editing').click();
  async function downloadPdf() {
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
    return readFile(await download.path());
  }
  const deleted = await downloadPdf();
  const reopened = await load(deleted);
  expect(reopened.getPages().map(({ ref }) => String(ref))).toEqual([pageRefs[0], pageRefs[2]]);
  const form = reopened.getForm();
  expect(form.getFields().map((field) => field.getName())).toEqual(['kept', 'shared', 'unplaced']);
  expect(form.getTextField('kept').getText()).toBe('Alpha');
  const shared = form.getTextField('shared');
  expect(shared.getText()).toBe('00303');
  const sharedWidgets = shared.acroField.dict.lookup(key('Kids')).asArray().map(String);
  expect(sharedWidgets).toEqual([String(originalShared)]);
  expect(reopened.getPage(1).node.Annots().asArray().map(String)).toEqual(sharedWidgets);
  expect(shared.acroField.getWidgets().map(({ dict }) => String(dict.get(key('P'))))).toEqual([pageRefs[2]]);

  const undo = button(page, 'Undo PDF edit');
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(undo).toBeDisabled();
  const restored = await downloadPdf();
  expect(restored).toEqual(Buffer.from(source));

  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(pdfFile('Retained form.pdf', deleted));
  await button(page, 'Fill form').click();
  const filling = page.getByRole('group', { name: 'Fillable fields on the page' });
  await expect(filling.getByLabel('kept', { exact: true })).toHaveValue('Alpha');
  const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
  await button(rail, 'Page 2').click();
  await expect(filling.getByLabel('shared', { exact: true })).toHaveValue('00303');
  await expect(filling.getByLabel('removed', { exact: true })).toHaveCount(0);
  await finder(page);
  const panel = dialog(page);
  await button(panel, 'Read responses').click();
  await button(panel, 'Preview workbook').click();
  const table = panel.getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveText(['Source file', 'kept', 'shared']);
  await expect(table.getByRole('cell')).toHaveText(['Alpha', '00303']);
  const output = evidence.outputPath('retained-form-responses.xlsx');
  await save(page, panel, output);
  const [values, status] = await worksheets(output);
  expect(values).toMatch(/<c r="C2"[^>]* t="inlineStr"><is><t xml:space="preserve">00303<\/t>/u);
  for (const sheet of [values, status]) {
    expect(sheet).not.toContain('removed');
    expect(sheet).not.toContain('Bravo');
  }
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('page-form-source.pdf'), source);
    await writeFile(evidence.outputPath('page-form-deleted.pdf'), deleted);
    await writeFile(evidence.outputPath('page-form-undo.pdf'), restored);
  }
});

test('keeps whole characters in response previews and the complete field in Excel', async ({ page }, evidence) => {
  const prefix = 'field '.repeat(19) + 'Site ';
  const note = prefix + '📎 notes';
  const exact = 'r'.repeat(118) + '📎';
  await start(page);
  const panel = dialog(page);
  await filePicker(panel).setInputFiles(dataFile('Notes.json', JSON.stringify({ Field: note, Exact: exact })));
  await button(panel, 'Read responses').click();
  await button(panel, 'Preview workbook').click();
  const table = panel.getByRole('table');
  const summary = table.locator('summary');
  await expect(summary).toHaveText(prefix + '…');
  await expect(table.getByText(exact, { exact: true })).toBeVisible();
  await summary.click();
  await expect(table.getByText(note, { exact: true })).toBeVisible();
  const path = evidence.outputPath('notes.xlsx');
  await save(page, panel, path);
  const [sheet] = await worksheets(path);
  expect(sheet).toContain(note);
  expect(sheet).toContain(exact);
});
