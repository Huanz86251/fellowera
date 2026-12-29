import { readerPdfTool } from './pdf-reader-tool.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFBool, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { fixedListPdf } from '../pdf-fixed-list-fixture.mjs';
import { staleFormAppearancePdf } from '../pdf-fixed-form-appearance-fixture.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { formCalculationScript } from '../../src/pdf/form-actions.js';

const evidence = process.env.STRATA_FIXED_FORM_EVIDENCE;
const button = (root, name) => root.getByRole('button', { name, exact: true });
const dialogOf = (page) => page.getByRole('dialog', { name: 'Fixed form copy', exact: true });
const controls = (page) => page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
const openPdf = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const linkUrl = 'https://example.org/fixed-form-guide';
const hasFixedFormWorker = (page) => page.workers().some((worker) =>
  /\/fixed-form\.worker(?:-[\w-]+)?\.js$/.test(new URL(worker.url()).pathname));

async function open(page, bytes, name, locale = 'en') {
  await page.goto('./?lang=' + locale);
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function download(page, action) {
  const pending = page.waitForEvent('download');
  await action.click();
  const file = await pending;
  return { bytes: await readFile(await file.path()), name: file.suggestedFilename() };
}

async function invoiceWithCalculations() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([420, 580]);
  const form = pdf.getForm();
  function add(name, value, row, operation, sources) {
    const field = form.createTextField(name);
    field.setText(value);
    field.addToPage(page, { x: 50, y: 500 - row * 60, width: 250, height: 22 });
    if (operation) {
      field.enableReadOnly();
      field.acroField.dict.set(PDFName.of('AA'), pdf.context.obj({ C: {
        S: PDFName.of('JavaScript'), JS: PDFHexString.fromText(formCalculationScript(operation, sources)),
      } }));
    }
    return field.ref;
  }
  const cases = add('Cases', '4', 0);
  pdf.context.lookup(cases).set(PDFName.of('TU'), PDFHexString.fromText('Cases ordered'));
  add('Unit rate', '8.5', 1);
  const subtotal = add('Subtotal', '34', 2, 'PRD', ['Cases', 'Unit rate']);
  add('Insurance', '2.5', 3);
  const total = add('Total', '36.5', 4, 'SUM', ['Subtotal', 'Insurance']);
  add('Delivery note', 'Gate 8', 5);
  form.acroForm.dict.set(PDFName.of('CO'), pdf.context.obj([subtotal, total]));
  return Buffer.from(await pdf.save({ updateFieldAppearances: false, useObjectStreams: false }));
}

for (const id of ['en', 'ar']) {
  test('protects retained calculations before downloading a partial fixed form in ' + id, async ({ page }, run) => {
    const messages = id === 'en' ? {} : JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8')).messages;
    const label = (key) => messages[key] ?? key;
    const source = await invoiceWithCalculations();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(toolHref('flatten-pdf-form-fields', id));
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, label('Choose PDF')).click()]);
    await picker.setFiles({ name: 'Invoice.pdf', mimeType: 'application/pdf', buffer: source });
    const dialog = page.getByRole('dialog', { name: label('Fixed form copy'), exact: true });
    const field = (name) => dialog.getByRole('checkbox', { name, exact: true });
    const cases = field('Cases ordered');
    const prepare = button(dialog, label('Prepare fixed copy'));
    const warning = dialog.getByText(label('This selection would break calculations.'), { exact: true });
    await button(dialog, label('Clear selection')).click();
    await field('Delivery note').check();
    await cases.check();
    await expect(cases).toHaveAccessibleDescription('Cases');
    await expect(prepare).toBeDisabled();
    await expect(warning).toBeVisible();
    await expect(dialog.getByText(label('Keep the inputs below editable, or also select the results that depend on them.'), { exact: true })).toBeVisible();
    await expect(dialog.locator('.fixed-form-conflicts li')).toHaveText('Subtotal · ' + label('Depends on') + ' Cases');
    await expect(button(dialog, label('Download fixed copy'))).toHaveCount(0);
    if (id === 'ar') {
      await expect(dialog).toHaveAttribute('dir', 'rtl');
      await expect(warning).not.toHaveText('This selection would break calculations.');
    }
    await dialog.screenshot({ path: run.outputPath('calculation-dependency.png'), animations: 'disabled' });

    await field('Subtotal').check();
    await expect(prepare).toBeDisabled();
    await expect(dialog.locator('.fixed-form-conflicts li')).toHaveText('Total · ' + label('Depends on') + ' Subtotal');
    await field('Subtotal').uncheck();
    await cases.uncheck();
    await expect(warning).toHaveCount(0);
    await prepare.click();
    const control = await download(page, button(dialog, label('Download fixed copy')));
    const controlForm = (await openPdf(control.bytes)).getForm();
    expect(controlForm.getFieldMaybe('Delivery note')).toBeUndefined();
    expect(controlForm.getTextField('Cases').getText()).toBe('4');
    expect(controlForm.getTextField('Total').acroField.dict.has(PDFName.of('AA'))).toBe(true);

    await field('Delivery note').uncheck();
    await cases.check();
    await field('Subtotal').check();
    await field('Total').check();
    await expect(warning).toHaveCount(0);
    await prepare.click();
    const complete = await download(page, button(dialog, label('Download fixed copy')));
    const completeForm = (await openPdf(complete.bytes)).getForm();
    expect(completeForm.getFields().map((entry) => entry.getName())).toEqual(['Unit rate', 'Insurance', 'Delivery note']);
    expect(completeForm.getTextField('Unit rate').getText()).toBe('8.5');
    await button(dialog, label('Close')).click();
    expect((await download(page, button(page, label('Download this PDF')))).bytes).toEqual(source);
    await writeFile(run.outputPath('invoice-source.pdf'), source);
    await writeFile(run.outputPath('invoice-calculations-retained.pdf'), control.bytes);
    await writeFile(run.outputPath('invoice-calculations-fixed.pdf'), complete.bytes);
  });
}

test('opens the localized field flattening task directly for an initial and replacement PDF', async ({ page }, run) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const label = (key) => messages[key] ?? key;
  const fixture = await openPdf(await fillableWorkOrderPdf());
  const form = fixture.getForm();
  form.getTextField('Applicant').setText('Archive receipt 000071');
  const source = Buffer.from(await fixture.save());
  const origin = new URL(run.project.use.baseURL).origin;
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  async function choose(action, name, bytes) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), action.click()]);
    await picker.setFiles({ name, mimeType: 'application/pdf', buffer: bytes });
  }
  const path = toolHref('flatten-pdf-form-fields', 'ar');
  await page.goto(path);
  await choose(button(page, label('Choose PDF')), 'Archive form.pdf', source);
  const dialog = page.getByRole('dialog', { name: label('Fixed form copy'), exact: true });
  await expect(dialog).toHaveAttribute('dir', 'rtl');
  await expect(dialog.getByText('Archive receipt 000071', { exact: true })).toBeVisible({ timeout: 15_000 });
  await button(dialog, label('Clear selection')).click();
  await dialog.getByRole('checkbox', { name: 'Applicant', exact: true }).check();
  await button(dialog, label('Prepare fixed copy')).click();
  const comparison = dialog.getByRole('region', { name: label('Fixed form comparison'), exact: true });
  await expect(comparison).toBeVisible({ timeout: 15_000 });
  const output = await download(page, button(dialog, label('Download fixed copy')));
  expect(output.name).toBe('Archive form.fields-fixed.pdf');
  const copy = await openPdf(output.bytes);
  expect(copy.getForm().getFieldMaybe('Applicant')).toBeUndefined();
  expect(copy.getForm().getFields()).toHaveLength(7);
  expect(copy.getForm().getDropdown('Processing').getSelected()).toEqual(['Standard']);
  expect(copy.getPage(2).getRotation().angle).toBe(90);
  await writeFile(run.outputPath('fixed-source.pdf'), source);
  await writeFile(run.outputPath(output.name), output.bytes);
  await button(dialog, label('Close')).click();
  expect((await download(page, button(page, label('Download this PDF')))).bytes).toEqual(source);

  form.getTextField('Applicant').setText('Next receipt 000072');
  await choose(button(page, label('Open file')), 'Next form.pdf', Buffer.from(await fixture.save()));
  await expect(dialog.getByText('Next receipt 000072', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText('Archive receipt 000071', { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(new URL(path, origin).href);
  expect(outside).toEqual([]);
});

for (const { locale, width, surface } of [
  { locale: 'de', width: 1440, surface: 'reader' },
  { locale: 'ar', width: 1920, surface: 'editor' },
]) {
  test('restores indexed list selections from the localized desktop ' + surface, async ({ page }, run) => {
    test.setTimeout(55_000);
    await page.setViewportSize({ width, height: 960 });
    const copy = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const label = (key) => copy.messages[key] ?? key;
    const source = Buffer.from(await fixedListPdf(['Hydraulic isolation', 'Pressure release', 'Visual inspection', 'Verify lockout'],
      { selected: [1, 3], codes: ['A1', 'B2', 'C3', 'D4'], linked: true }));
    const origin = new URL(run.project.use.baseURL).origin;
    const otherRequests = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) otherRequests.push(url.href);
    });
    await open(page, source, 'Work order.pdf', locale);
    if (surface === 'editor') await button(page, label('Edit PDF')).click();
    const workspace = surface === 'reader' ? page : page.getByRole('region', { name: label('PDF editor'), exact: true });
    await button(workspace, label('Find PDF tools')).click();
    const finder = page.getByRole('dialog', { name: label('Find a PDF tool'), exact: true });
    const search = finder.getByRole('combobox');
    await search.fill(copy.searchTerms['flatten-pdf-form-fields'].at(-1));
    const result = finder.getByRole('option', { name: label('Create fixed form copy') });
    await expect(result).toHaveAttribute('aria-selected', 'true');
    await expect(result).toHaveAttribute('aria-disabled', 'false');
    await search.press('Enter');
    const dialog = page.getByRole('dialog', { name: label('Fixed form copy'), exact: true });
    await expect(dialog.getByText('Pressure release, Verify lockout', { exact: true })).toBeVisible();
    if (surface === 'reader') {
      await expect(dialog.getByText(label('Will rebuild the appearance from the current value.'), { exact: true })).toBeVisible();
    }
    const editable = dialog.getByRole('checkbox', { name: 'Editable ID', exact: true });
    await editable.uncheck();
    await expect(dialog.getByRole('checkbox', { name: 'Approved operations', exact: true })).toBeChecked();
    await button(dialog, label('Prepare fixed copy')).click();
    const comparison = dialog.getByRole('region', { name: label('Fixed form comparison'), exact: true });
    await expect(comparison).toBeFocused();
    const action = button(dialog, label('Download fixed copy'));
    await expect(action).toBeEnabled();
    await expect(action).toBeInViewport({ ratio: 1 });
    expect((await dialog.boundingBox()).width).toBeGreaterThan(1000);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const { bytes, name } = await download(page, action);
    expect(name).toMatch(/\.fields-fixed\.pdf$/u);
    const fixed = await openPdf(bytes);
    expect(fixed.getPageCount()).toBe(2);
    expect(fixed.getForm().getFieldMaybe('Approved operations')).toBeUndefined();
    expect(fixed.getForm().getTextField('Editable ID').getText()).toBe('00074');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await page.screenshot({ path: run.outputPath(locale + '-fixed-list.png') });
      await writeFile(run.outputPath(locale + '-fixed-list.pdf'), bytes);
      await writeFile(run.outputPath(locale + '-list-source.pdf'), source);
    }
    await button(dialog, label('Close')).click();
    if (surface === 'reader') expect((await download(page, button(page, label('Download this PDF')))).bytes).toEqual(source);
    expect(otherRequests).toEqual([]);
  });
}

test('fixes current Chinese and repeated form values, then reopens the copy to search and fill what remains', async ({ page }) => {
  const fixture = await openPdf(await fillableWorkOrderPdf());
  const { context } = fixture;
  fixture.getPage(1).node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [32, 440, 315, 474],
    A: { S: 'URI', URI: PDFString.of(linkUrl) } })));
  const external = [];
  const origin = new URL(test.info().project.use.baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (origin !== url.origin || request.method() !== 'GET')) external.push(url.href);
  });
  await open(page, await fixture.save({ updateFieldAppearances: false }), 'Workshop archive.pdf');
  await button(page, 'Fill form').click();
  const panel = page.getByRole('region', { name: 'Fill forms', exact: true });
  await controls(page).getByLabel('Applicant', { exact: true }).fill('Archive request 526');
  await button(page, 'Page 3').click();
  await controls(page).getByLabel('Visit notes', { exact: true }).fill('现场核对\n档案已更新');
  await button(panel, 'Fixed form copy').click();
  const dialog = dialogOf(page);
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: 'Applicant', exact: true }).check();
  await dialog.getByRole('checkbox', { name: 'Visit notes', exact: true }).check();
  await expect(dialog.getByText('Pages 1 and 3', { exact: true })).toBeVisible();
  await button(dialog, 'Prepare fixed copy').click();
  await expect(dialog.getByText('2 fields fixed · 6 fields remain in the form', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Fixed copy page 3', exact: true })).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Fixed form comparison', exact: true })).toBeFocused();
  if (evidence) await page.screenshot({ path: join(evidence, 'form-copy-dialog.png'), animations: 'disabled' });
  const output = await download(page, button(dialog, 'Download fixed copy'));
  expect(output.name).toMatch(/\.fields-fixed\.pdf$/i);
  const copy = await openPdf(output.bytes);
  expect(copy.getForm().getFields().map((field) => field.getName())).not.toContain('Applicant');
  expect(copy.getForm().getFieldMaybe('Visit notes')).toBeUndefined();
  expect(copy.getForm().getFields()).toHaveLength(6);
  expect(copy.getPage(2).getRotation().angle).toBe(90);
  expect(copy.getPage(2).getCropBox()).toEqual(fixture.getPage(2).getCropBox());

  await expect.poll(() => hasFixedFormWorker(page)).toBe(true);
  await button(dialog, 'Close').click();
  await expect.poll(() => hasFixedFormWorker(page)).toBe(false);
  await expect(controls(page).getByLabel('Visit notes', { exact: true })).toHaveValue('现场核对\n档案已更新');
  if (evidence) {
    await writeFile(join(evidence, 'selected-output.pdf'), output.bytes);
    await writeFile(join(evidence, 'selected-source.pdf'), (await download(page, button(page, 'Download PDF'))).bytes);
  }
  await open(page, output.bytes, output.name);
  await button(page, 'Next PDF page').click();
  await expect(page.locator('a.pdf-link-overlay')).toHaveAttribute('href', linkUrl);
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text').fill('档案已更新');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await button(page, 'Fill form').click();
  await button(page, 'Page 1').click();
  await controls(page).getByLabel('Needs follow-up', { exact: true }).check();
  const handedBack = await openPdf((await download(page, button(page, 'Download PDF'))).bytes);
  expect(handedBack.getForm().getCheckBox('Needs follow-up').isChecked()).toBe(true);
  expect(handedBack.getForm().getFieldMaybe('Applicant')).toBeUndefined();
  expect(external).toEqual([]);
});

test('finds fields in a narrow modal and makes a fixed copy of the complete form from Share', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await openPdf(await fillableWorkOrderPdf());
  const form = fixture.getForm();
  for (let index = 0; index < 7; index += 1) {
    const field = form.createTextField(`Additional field ${index + 1}`);
    field.addToPage(fixture.getPage(1), { x: 48, y: 395 - index * 37, width: 245, height: 21 });
  }
  const source = await fixture.save();
  await open(page, source, 'Narrow worksheet.pdf');
  await button(page, 'Share PDF').click();
  await button(page.getByRole('dialog', { name: 'Share this PDF' }), 'Fixed form copy').click();
  const dialog = dialogOf(page);
  const filter = dialog.getByRole('searchbox', { name: 'Find fields', exact: true });
  await dialog.getByRole('button', { name: 'Next form fields page' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'Additional field 7', exact: true })).toBeVisible();
  await filter.fill('Visit notes');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  await expect(dialog.getByRole('checkbox', { name: 'Visit notes', exact: true })).toBeVisible();
  await button(dialog, 'Select all fields').click();
  await expect(dialog.getByText('15 of 15 fields selected', { exact: true })).toBeVisible();
  await button(dialog, 'Prepare fixed copy').click();
  await expect(dialog.getByRole('img', { name: 'Fixed copy page 1', exact: true })).toBeVisible();
  await expect(dialog.getByText('15 fields fixed · 0 fields remain in the form', { exact: true })).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  if (evidence) await page.screenshot({ path: join(evidence, 'form-copy-narrow.png'), animations: 'disabled' });
  const output = await download(page, button(dialog, 'Download fixed copy'));
  const copy = await openPdf(output.bytes);
  expect(copy.catalog.has(PDFName.of('AcroForm'))).toBe(false);
  expect(copy.getPageCount()).toBe(3);
  if (evidence) {
    await writeFile(join(evidence, 'complete-output.pdf'), output.bytes);
    await writeFile(join(evidence, 'complete-source.pdf'), source);
  }
});

test('returns keyboard focus to the fill panel after closing a fixed form copy', async ({ page }) => {
  test.setTimeout(70_000);
  await open(page, await fillableWorkOrderPdf(), 'Workshop copy focus.pdf');
  await button(page, 'Fill form').click();
  const panel = page.getByRole('region', { name: 'Fill forms', exact: true });
  const applicant = controls(page).getByLabel('Applicant', { exact: true });
  const processing = controls(page).getByLabel('Processing', { exact: true });
  const value = 'Workshop request 0526';
  await applicant.fill(value);
  await processing.selectOption('Deferred');
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();

  const trigger = button(panel, 'Fixed form copy');
  const dialog = dialogOf(page);
  await trigger.press('Enter');
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: 'Applicant', exact: true }).check();
  await button(dialog, 'Prepare fixed copy').press('Enter');
  await expect(dialog.getByRole('region', { name: 'Fixed form comparison', exact: true })).toBeFocused();
  await expect(button(dialog, 'Download fixed copy')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(button(panel, 'Form data')).toBeFocused();
  await expect(applicant).toHaveValue(value);
  await expect(processing).toHaveValue('Deferred');
  await expect(page.getByText('Changes to download', { exact: true })).toBeVisible();

  await trigger.press('Enter');
  await button(dialog, 'Close').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const source = await openPdf((await download(page, button(page, 'Download PDF'))).bytes);
  expect(source.getForm().getFields()).toHaveLength(8);
  expect(source.getForm().getTextField('Applicant').getText()).toBe(value);
  expect(source.getForm().getDropdown('Processing').getSelected()).toEqual(['Deferred']);
});

for (const { id, width, direction } of [
  { id: 'fr', width: 1220, direction: 'ltr' },
  { id: 'ar', width: 390, direction: 'rtl' },
]) {
  test('previews and downloads the selected fixed form fields in ' + id, async ({ page }, run) => {
    test.setTimeout(70_000);
    const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const label = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu,
      (entry, name) => values[name] ?? entry);
    for (const key of ['Fixed form copy', 'Find fields', '{selected} of {total} fields selected', 'Prepare fixed copy', 'Download fixed copy']) {
      expect(label(key)).not.toBe(key);
    }
    await page.setViewportSize({ width, height: 844 });
    const fixture = await openPdf(await fillableWorkOrderPdf());
    const form = fixture.getForm();
    for (let index = 0; index < 7; index++) {
      const field = form.createTextField('Additional field ' + (index + 1));
      field.addToPage(fixture.getPage(1), { x: 48, y: 395 - index * 37, width: 245, height: 21 });
    }
    const processing = form.getDropdown('Processing').getSelected();
    await open(page, await fixture.save(), 'Localized work order.pdf', id);
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
    if (id === 'fr') {
      await button(page, label('Fill form')).click();
      const fields = page.getByRole('region', { name: label('Fill forms'), exact: true });
      await button(fields, label('Fixed form copy')).click();
    } else {
      await button(page, label('Share PDF')).click();
      const share = page.getByRole('dialog', { name: label('Share this PDF'), exact: true });
      await button(share, label('Fixed form copy')).click();
    }
    const dialog = page.getByRole('dialog', { name: label('Fixed form copy'), exact: true });
    await expect(dialog).toHaveAttribute('dir', direction);
    const filter = dialog.getByRole('searchbox', { name: label('Find fields'), exact: true });
    await button(dialog, label('Next {items} page', { items: label('form fields') })).click();
    await expect(dialog.getByRole('checkbox', { name: 'Additional field 7', exact: true })).toBeVisible();
    await filter.fill('Applicant');
    await button(dialog, label('Clear selection')).click();
    await dialog.getByRole('checkbox', { name: 'Applicant', exact: true }).check();
    const counts = await page.evaluate((locale) => {
      const number = new Intl.NumberFormat(locale).format;
      return { selected: number(1), total: number(15), remaining: number(14),
        locations: new Intl.ListFormat(locale).format([number(1), number(3)]) };
    }, id);
    await expect(dialog.getByText(label('{selected} of {total} fields selected', counts), { exact: true })).toBeVisible();
    await expect(dialog.getByText(label('Pages {pages}', { pages: counts.locations }), { exact: true })).toBeVisible();
    await button(dialog, label('Prepare fixed copy')).press('Enter');
    await expect(dialog.getByText(label('{fixed} fields fixed · {remaining} fields remain in the form',
      { fixed: counts.selected, remaining: counts.remaining }), { exact: true })).toBeVisible();
    const comparison = dialog.getByRole('region', { name: label('Fixed form comparison'), exact: true });
    await expect(comparison).toBeFocused();
    const divider = comparison.getByRole('slider', { name: label('Original and fixed copy divider'), exact: true });
    await expect(divider).toBeVisible();
    expect(await divider.evaluate((input) => getComputedStyle(input).direction)).toBe('ltr');
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: run.outputPath('fixed-form-' + id + '.png') });
    const output = await download(page, button(dialog, label('Download fixed copy')));
    expect(output.name).toBe('Localized work order.fields-fixed.pdf');
    await writeFile(run.outputPath(output.name), output.bytes);
    const received = await openPdf(output.bytes);
    const remaining = received.getForm();
    expect(remaining.getFields()).toHaveLength(14);
    expect(remaining.getFieldMaybe('Applicant')).toBeUndefined();
    expect(remaining.getDropdown('Processing').getSelected()).toEqual(processing);
    expect(received.getPage(2).getRotation().angle).toBe(90);
  });
}

test('reports a signed PDF from reading and releases the local field worker on close', async ({ page }) => {
  const fixture = await openPdf(await fillableWorkOrderPdf());
  const { context } = fixture;
  const signature = context.register(context.obj({ Type: 'Sig', ByteRange: [0, 8, 40, 20] }));
  fixture.catalog.set(PDFName.of('Perms'), context.obj({ DocMDP: signature }));
  await open(page, await fixture.save({ updateFieldAppearances: false }), 'Signed control.pdf');
  await (await readerPdfTool(page, 'Create fixed form copy')).click();
  const dialog = dialogOf(page);
  await expect(dialog.getByRole('status')).toContainText('Keep the original PDF to preserve its digital signature.');
  await expect(button(dialog, 'Prepare fixed copy')).toHaveCount(0);
  await expect.poll(() => hasFixedFormWorker(page)).toBe(true);
  await button(dialog, 'Close').click();
  await expect.poll(() => hasFixedFormWorker(page)).toBe(false);
});

test('rebuilds both lines of a rotated Chinese field with a missing appearance using the local font', async ({ page }) => {
  const fixture = await openPdf(await fillableWorkOrderPdf());
  const form = fixture.getForm();
  const notes = form.getTextField('Visit notes');
  notes.setText('现有外观缺失\n两行都已恢复');
  notes.acroField.getWidgets()[0].dict.delete(PDFName.of('AP'));
  notes.acroField.setDefaultAppearance('/Helvetica 38 Tf 0 g');
  form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
  const source = await fixture.save({ updateFieldAppearances: false });
  await open(page, source, 'Chinese appearance.pdf');
  await (await readerPdfTool(page, 'Create fixed form copy')).click();
  const dialog = dialogOf(page);
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: 'Visit notes', exact: true }).check();
  await expect(dialog.getByText('Will rebuild the appearance from the current value.').last()).toBeVisible();
  await button(dialog, 'Prepare fixed copy').click();
  await expect(dialog.getByRole('img', { name: 'Fixed copy page 3', exact: true })).toBeVisible({ timeout: 15_000 });
  const output = await download(page, button(dialog, 'Download fixed copy'));
  const result = await openPdf(output.bytes);
  expect(result.getForm().getFieldMaybe('Visit notes')).toBeUndefined();
  expect(result.getForm().getTextField('Applicant').getText()).toBe('Initial draft');
  if (evidence) await writeFile(join(evidence, 'rebuilt-output.pdf'), output.bytes);
  await open(page, output.bytes, output.name);
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text').fill('两行都已恢复');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
});

test('keeps pending rich text editable when fixing another desktop form field', async ({ page, baseURL }, run) => {
  const source = Buffer.from(await staleFormAppearancePdf());
  const origin = new URL(baseURL).origin;
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await page.setViewportSize({ width: 1920, height: 960 });
  await page.goto(toolHref('flatten-pdf-form-fields', 'en'));
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose PDF').click()]);
  await picker.setFiles({ name: 'Pending field appearances.pdf', mimeType: 'application/pdf', buffer: source });
  const dialog = dialogOf(page);
  const rich = dialog.getByRole('checkbox', { name: 'Inspection note', exact: true });
  await expect(rich).toBeDisabled();
  await expect(dialog.getByText('Valve released 042', { exact: true })).toBeVisible();
  await expect(dialog.getByText('The field’s page appearance could not be verified.', { exact: true })).toBeVisible();
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: 'Dispatch code', exact: true }).check();
  await button(dialog, 'Prepare fixed copy').click();
  const resultButton = button(dialog, 'Download fixed copy');
  await expect(resultButton).toBeEnabled({ timeout: 20_000 });
  await expect(resultButton).toBeInViewport({ ratio: 1 });
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await dialog.screenshot({ path: run.outputPath('pending-fixed-form.png'), animations: 'disabled' });
  }
  const saved = await download(page, resultButton);
  expect(saved.name).toBe('Pending field appearances.fields-fixed.pdf');
  const original = await openPdf(source);
  const copy = await openPdf(saved.bytes);
  expect(copy.getForm().getFieldMaybe('Dispatch code')).toBeUndefined();
  expect(copy.getForm().getTextField('Retained ID').getText()).toBe('00073');
  const oldRich = original.getForm().getTextField('Inspection note').acroField.dict;
  const keptRich = copy.getForm().getTextField('Inspection note').acroField.dict;
  for (const key of ['V', 'RV']) {
    expect(keptRich.lookup(PDFName.of(key)).decodeText()).toBe(oldRich.lookup(PDFName.of(key)).decodeText());
  }
  expect(keptRich.lookup(PDFName.of('V')).decodeText()).toBe('Valve released 042');
  const links = copy.getPage(0).node.Annots().asArray().map((ref) =>
    copy.context.lookup(ref).lookup(PDFName.of('A'))?.lookup(PDFName.of('URI'))?.decodeText()).filter(Boolean);
  expect(links).toEqual(['https://example.invalid/form-audit']);
  await writeFile(run.outputPath('form-pending-source.pdf'), source);
  await writeFile(run.outputPath('form-pending-fixed.pdf'), saved.bytes);
  await button(dialog, 'Close').click();
  expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(source);
  expect(outside).toEqual([]);
});

for (const id of ['en', 'ar']) {
  test('keeps print-only fields through bulk selection and download in ' + id, { tag: '@document-regression' }, async ({ page }, run) => {
    const messages = id === 'en' ? {} : JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8')).messages;
    const label = (key) => messages[key] ?? key;
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([300, 240]);
    const form = pdf.getForm();
    for (const [name, text, y, flags] of [['Reference', 'REF-417', 142, 36], ['Shipment', 'PORT-49', 54, 4]]) {
      const field = form.createTextField(name);
      field.setText(text);
      field.addToPage(sheet, { x: 34, y, width: 194, height: 30 });
      field.acroField.getWidgets()[0].setFlags(flags);
    }
    await page.setViewportSize({ width: id === 'en' ? 390 : 1100, height: 844 });
    await page.goto(toolHref('flatten-pdf-form-fields', id));
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, label('Choose PDF')).click()]);
    await picker.setFiles({ name: 'Dispatch.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
    const dialog = page.getByRole('dialog', { name: label('Fixed form copy'), exact: true });
    const reserved = dialog.getByRole('checkbox', { name: 'Reference', exact: true });
    const ordinary = dialog.getByRole('checkbox', { name: 'Shipment', exact: true });
    const reason = 'This field has a print-only control. It stays in the form to preserve the printed copy.';
    if (id === 'ar') expect(label(reason)).not.toBe(reason);
    await expect(dialog.getByText(label(reason), { exact: true })).toBeVisible();
    await expect(reserved).toBeDisabled();
    await expect(reserved).not.toBeChecked();
    await expect(ordinary).toBeChecked();
    for (const bulk of ['Select filled', 'Select all fields']) {
      await button(dialog, label('Clear selection')).click();
      await button(dialog, label(bulk)).click();
      await expect(reserved).not.toBeChecked();
      await expect(ordinary).toBeChecked();
    }
    await dialog.screenshot({ path: run.outputPath('print-only.png'), animations: 'disabled' });
    await button(dialog, label('Prepare fixed copy')).click();
    const result = await download(page, button(dialog, label('Download fixed copy')));
    const kept = (await openPdf(result.bytes)).getForm();
    expect(kept.getFieldMaybe('Shipment')).toBeUndefined();
    const reference = kept.getTextField('Reference');
    expect(reference.getText()).toBe('REF-417');
    expect(reference.acroField.getWidgets()[0].getFlags()).toBe(36);
  });
}
