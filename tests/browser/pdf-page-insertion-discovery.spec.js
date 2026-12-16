import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFArray, PDFDocument, PDFName, rgb, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { bookmarkedPdf } from '../pdf-fixture.mjs';
import { insertionLinkFixture, insertionLinkUri } from '../pdf-page-insertion-links-fixture.mjs';
import { replacementTargetPdf } from '../pdf-page-replacement-fixture.mjs';
import { resetCopyNamedButton, resetCopyPdf, resetImportHostPdf } from '../pdf-page-copy-fixture.mjs';

const task = 'insert-pdf-pages';
const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function choose(page, control, payload) {
  const picker = page.waitForEvent('filechooser');
  await control.tap();
  await (await picker).setFiles(payload);
}

async function save(page, label, path) {
  const pending = page.waitForEvent('download');
  await button(page, label).tap();
  await (await pending).saveAs(path);
  return readFile(path);
}

async function orderedRangePdf(identity, pages) {
  const pdf = await PDFDocument.create();
  const time = new Date('2026-06-15T10:00:00.000Z');
  pdf.setCreationDate(time);
  pdf.setModificationDate(time);
  pdf.setTitle(identity + ' pump ledger');
  const font = await pdf.embedFont(StandardFonts.Courier);
  for (let number = 1; number <= pages; number++) {
    const page = pdf.addPage([450, 310]);
    const label = identity + '-' + String(number).padStart(2, '0');
    page.drawRectangle({ x: 35, y: 166, width: 335, height: 62, color: rgb(.83, .92, .84) });
    page.drawText(label + ' pump ledger', { x: 49, y: 204, size: 16, font });
    page.drawText(identity === 'DONOR' && number === 12 ? 'Western gate reference 5819' : 'Retain this physical leaf',
      { x: 48, y: 142, size: 12, font });
    if (identity === 'DONOR' && number === 2) {
      page.setCropBox(19, 27, 378, 250);
      page.setRotation(degrees(90));
    }
  }
  return pdf.save({ useObjectStreams: false });
}

test('inserts selected pages from the complete pasted donor range before the original page', async ({ page, baseURL }, proof) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const [receiver, donor] = await Promise.all([orderedRangePdf('RECEIVER', 3), orderedRangePdf('DONOR', 12)]);
  await Promise.all([writeFile(proof.outputPath('Receiver.pdf'), receiver), writeFile(proof.outputPath('Donor.pdf'), donor)]);
  await page.goto(toolHref(task, 'en'));
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose PDF').click()]);
  await picker.setFiles(file('Receiver.pdf', receiver));
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true });
  await importer.getByLabel('Add source PDFs', { exact: true }).setInputFiles(file('Donor.pdf', donor));
  const range = importer.getByRole('textbox', { name: 'Source page range', exact: true });
  await range.fill('2,1');
  await button(importer, 'Select by range').click();
  await importer.getByRole('textbox', { name: 'Insert before page', exact: true }).fill('2');
  await expect(button(importer, 'Insert 2 pages')).toBeEnabled();

  const requested = '2,1,'.repeat(39) + '1, 12';
  await range.focus();
  await range.press('ControlOrMeta+a');
  await page.evaluate((value) => navigator.clipboard.writeText(value), requested);
  await page.keyboard.press('ControlOrMeta+v');
  const received = await range.inputValue();
  await expect(button(importer, 'Insert 2 pages')).toBeDisabled();
  await button(importer, 'Select by range').click();
  const approved = await importer.locator('.page-import-order-note bdo').textContent();
  await importer.getByRole('button', { name: /^Insert [23] pages$/u }).click();
  await expect(importer).toHaveCount(0);
  await button(page.getByRole('dialog', { name: 'Page overview', exact: true }), 'Return to editing').click();

  async function download(name) {
    const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
    const path = proof.outputPath(name);
    await saved.saveAs(path);
    return readFile(path);
  }
  const saved = await download('inserted.pdf');
  const written = await PDFDocument.load(saved, { updateMetadata: false, throwOnInvalidObject: true });
  expect(written.getPage(1).getRotation().angle).toBe(90);
  expect(written.getPage(1).getCropBox()).toEqual({ x: 19, y: 27, width: 378, height: 250 });
  const reading = getDocument({ data: Uint8Array.from(saved), verbosity: 0 });
  let labels;
  try {
    const pdf = await reading.promise;
    labels = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const content = await (await pdf.getPage(index + 1)).getTextContent();
      return content.items.map(({ str }) => str).join(' ').match(/\b(?:RECEIVER|DONOR)-\d{2}\b/u)?.[0];
    }));
  } finally { await reading.destroy(); }
  await button(page, 'Undo PDF edit').click();
  expect(await download('undone.pdf')).toEqual(Buffer.from(receiver));
  await writeFile(proof.outputPath('range-trace.json'), JSON.stringify({ requestedLength: requested.length,
    receivedLength: received.length, suffix: received.slice(-5), approved, labels }, null, 2) + '\n');

  expect.soft(received).toBe(requested);
  expect.soft(approved).toBe('2, 1, 12');
  expect(labels).toEqual(['RECEIVER-01', 'DONOR-02', 'DONOR-01', 'DONOR-12', 'RECEIVER-02', 'RECEIVER-03']);
});

test('keeps donor links with their inserted pages when destination names overlap', async ({ page, baseURL }, proof) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const [host, donor] = await Promise.all([insertionLinkFixture(), insertionLinkFixture({ donor: true })]);
  const outside = [];
  const origin = new URL(baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await page.goto(toolHref(task, 'en'));
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose PDF').click()]);
  await picker.setFiles(file('Host.pdf', host));
  const dialog = page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true });
  await expect(dialog).toBeVisible({ timeout: 35_000 });
  await dialog.getByLabel('Add source PDFs', { exact: true }).setInputFiles(file('Donor.pdf', donor));
  await dialog.getByRole('textbox', { name: 'Source page range', exact: true }).fill('1,3');
  await button(dialog, 'Select by range').click();
  await dialog.getByRole('textbox', { name: 'Insert before page', exact: true }).fill('2');
  await dialog.getByLabel('Bookmarks in the result', { exact: true }).selectOption('group');
  await button(dialog, 'Insert 2 pages').click();
  await expect(dialog).toHaveCount(0, { timeout: 25_000 });
  await button(page.getByRole('dialog', { name: 'Page overview', exact: true }), 'Return to editing').click();
  async function download(name) {
    const [event] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
    const bytes = await readFile(await event.path());
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(name), bytes);
    return bytes;
  }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('insertion-nav-host.pdf'), host);
    await writeFile(proof.outputPath('insertion-nav-donor.pdf'), donor);
  }
  const saved = await download('insertion-nav-saved.pdf');
  const doc = await PDFDocument.load(saved, { updateMetadata: false, throwOnInvalidObject: true });
  expect(doc.getPageCount()).toBe(4);
  expect(doc.getForm().getTextField('Host ID').getText()).toBe('H-002');
  expect(doc.getForm().getTextField('Donor ID').getText()).toBe('D-003');
  const key = PDFName.of;
  const annotations = new Map(doc.getPage(1).node.Annots().asArray().map((ref) => {
    const item = doc.context.lookup(ref);
    return [item.lookup(key('Contents'))?.decodeText(), item];
  }));
  const dest = (item) => item?.lookup(key('Dest')) ?? item?.lookup(key('A'))?.lookup(key('D'));
  const labels = ['Named donor details', 'Named donor action', 'Direct donor details', 'Legacy donor details'];
  for (const label of labels) {
    const target = dest(annotations.get(label));
    expect.soft(target, label).toBeInstanceOf(PDFArray);
    if (target instanceof PDFArray) expect.soft(target.asArray().map(String), label)
      .toEqual([String(doc.getPage(2).ref), '/XYZ', '45', '470', '1.2']);
  }
  expect.soft(dest(annotations.get('Omitted donor draft'))).toBeUndefined();
  expect(annotations.get('Technical web guide').lookup(key('A')).lookup(key('URI')).decodeText()).toBe(insertionLinkUri);
  await button(page, 'Undo PDF edit').click();
  expect(await download('insertion-nav-undo.pdf')).toEqual(Buffer.from(host));

  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(file('Saved insertion.pdf', saved));
  const location = page.locator('.pdf-location-target');
  await expect(location).toContainText('Page 1 of 4');
  async function jumpTo(index) {
    await button(page, 'Open page jump').click();
    const jump = page.getByRole('dialog', { name: 'Jump to page' });
    await jump.getByLabel('Jump to page', { exact: true }).fill('#' + index);
    await button(jump, 'Go').click();
    await expect(location).toContainText('Page ' + index + ' of 4');
  }
  for (const label of labels) {
    await jumpTo(2);
    const link = page.locator('.pdf-link-overlay').and(button(page, label));
    await expect.soft(link, label).toBeVisible({ timeout: 4000 });
    if (await link.isVisible()) {
      await link.click();
      await expect.soft(location, label).toContainText('Page 3 of 4', { timeout: 3500 });
    }
  }
  await jumpTo(2);
  await expect(page.getByRole('link', { name: 'Open link Technical web guide', exact: true })).toHaveAttribute('href', insertionLinkUri);
  expect(outside).toEqual([]);
});

for (const workflow of ['Insert', 'Combine']) {
  test('keeps a named form reset inside the donor after ' + workflow, async ({ page }, proof) => {
    test.setTimeout(75_000);
    await page.setViewportSize({ width: 1920, height: 960 });
    const [host, donor] = await Promise.all([resetImportHostPdf(), resetCopyPdf({ plain: true })]);
    const hostFile = file('Host reset control.pdf', host);
    const donorFile = file('Donor reset control.pdf', donor);
    const choosePdf = async (payload) => {
      const picker = page.waitForEvent('filechooser');
      await button(page, 'Choose PDF').click();
      await (await picker).setFiles(payload);
    };
    async function download(root, label, name) {
      const [result] = await Promise.all([page.waitForEvent('download'), button(root, label).click()]);
      const bytes = await readFile(await result.path());
      if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(name), bytes);
      return bytes;
    }

    if (workflow === 'Insert') {
      await page.goto(toolHref(task, 'en'));
      await choosePdf(hostFile);
      const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true });
      await importer.getByLabel('Add source PDFs', { exact: true }).setInputFiles(donorFile);
      await button(importer, 'Select all pages').click();
      await importer.getByRole('textbox', { name: 'Insert before page', exact: true }).fill('2');
      await button(importer, 'Insert 4 pages').click();
      await expect(importer).toHaveCount(0, { timeout: 25000 });
      await button(page.getByRole('dialog', { name: 'Page overview', exact: true }), 'Return to editing').click();
    } else {
      await page.goto('./?lang=en');
      await page.getByLabel('Choose a local file').setInputFiles([hostFile, donorFile]);
      const combiner = page.getByRole('dialog', { name: 'Combine PDFs', exact: true });
      await button(combiner, 'Review combined PDF').click();
      const review = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
      const combined = await download(review, 'Download combined PDF', 'combined.pdf');
      await page.goto(toolHref('pdf-editor', 'en'));
      await choosePdf(file('Combined reset control.pdf', combined));
    }

    const donorPage = workflow === 'Insert' ? 2 : 3;
    await button(page, 'Forms').click();
    await button(page, 'Fill on page').click();
    await page.locator('.edit-page-list').getByRole('button', { name: new RegExp('^Page ' + donorPage + '(?: |$)', 'u') }).click();
    await button(page.locator('.edit-sheet'), resetCopyNamedButton).click();
    const reset = page.getByRole('dialog', { name: 'Restore form defaults', exact: true });
    await expect(reset.getByRole('checkbox', { name: 'Restore Case ID_3', exact: true })).toBeChecked();
    await expect(reset.getByRole('checkbox')).toHaveCount(1);
    await button(reset, 'Apply reset').click();
    await expect(reset).toBeHidden();
    async function values(name) {
      const bytes = await download(page, 'Download PDF', name);
      const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      return ['Case ID', 'Case ID_2', 'Case ID_3'].map((field) => document.getForm().getTextField(field).getText());
    }
    expect(await values('reset-output.pdf')).toEqual(['HOST-731', 'KEEP-731', 'CASE-000']);
    await button(page, 'Undo PDF edit').click();
    expect(await values('undo-reset.pdf')).toEqual(['HOST-731', 'KEEP-731', 'CASE-142']);
    if (workflow === 'Insert') {
      await button(page, 'Undo PDF edit').click();
      expect(await download(page, 'Download PDF', 'undo-insertion.pdf')).toEqual(Buffer.from(host));
    }
  });
}

for (const locale of ['ar', 'fr']) {
  test(`inserts selected pages from the ${locale} guide at 320 pixels`, async ({ browser, baseURL }, evidence) => {
    test.setTimeout(80_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    try {
      const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
      const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
      const number = new Intl.NumberFormat(locale).format;
      const count = (key, value) => t(key, { count: number(value) });
      const [original, donor, supplement] = await Promise.all([replacementTargetPdf(), bookmarkedPdf(), PDFDocument.create()]);
      supplement.addPage([420, 550]).drawText('SUPPLEMENT SOURCE');
      const supplemental = await supplement.save();
      await writeFile(evidence.outputPath(`${locale}-original.pdf`), original);
      const inside = new URL(baseURL).origin;
      const transfers = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (/^https?:$/u.test(url.protocol) && (url.origin !== inside || request.method() !== 'GET')) transfers.push(url.href);
      });
      await page.goto(toolHref(task, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
      const direction = locale === 'ar' ? 'rtl' : 'ltr';
      await choose(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), file('Service guide.pdf', original));
      const dialog = page.getByRole('dialog', { name: t('Insert selected PDF pages'), exact: true });
      await expect(dialog).toHaveAttribute('dir', direction);
      const intake = dialog.getByLabel(t('Add source PDFs'), { exact: true });
      await expect(intake).toBeFocused();
      const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
      await button(dialog, t('Cancel')).tap();
      await expect(overview).toHaveAttribute('dir', direction);
      const open = button(overview, t('Insert from PDFs'));
      await expect(open).toBeFocused();
      await open.tap();

      const filename = 'Revision.pdf';
      await intake.setInputFiles([file('Broken.pdf', Buffer.from('This is not a PDF.')), file(filename, donor), file(filename, supplemental)]);
      const bad = button(dialog, t('Review source {file}', { file: 'Broken.pdf' }));
      // Ordinals follow the original intake order, including the unreadable entry.
      const donorName = `${number(2)} · ${filename}`;
      const supplementName = `${number(3)} · ${filename}`;
      const source = (name) => button(dialog, t('Review source {file}', { file: name }));
      const range = dialog.getByRole('textbox', { name: t('Source page range'), exact: true });
      await expect(dialog.getByRole('alert')).toContainText(t('Could not open the source PDF.'));
      await source(donorName).tap();
      await expect(range).toHaveAttribute('dir', 'ltr');
      await expect(bad).toContainText(t('Needs attention'));
      await range.fill(locale === 'ar' ? '٥،٢' : '5,2');
      await button(dialog, t('Select by range')).tap();
      await expect(source(donorName).locator('bdo')).toHaveText([5, 2].map(number).join(', '));
      await source(supplementName).tap();
      await button(dialog, t('Source page {page}', { page: number(1) })).tap();
      await button(dialog, t('Move source up {file}', { file: supplementName })).tap();
      const sourceLabels = await dialog.locator('.page-import-source strong').allTextContents();
      expect(sourceLabels).toEqual(['Broken.pdf', supplementName, donorName]);
      const insert = button(dialog, count('Insert {count} pages', 3));
      const location = dialog.getByRole('textbox', { name: t('Insert before page'), exact: true });
      await expect(location).toHaveAttribute('dir', 'ltr');
      await location.fill(locale === 'ar' ? '٠' : '0');
      await expect(insert).toBeDisabled();
      await location.fill(locale === 'ar' ? '٢' : '2');
      await expect(dialog).toContainText(t('Before original page {page}', { page: number(2) }));
      await dialog.getByLabel(t('Bookmarks in the result'), { exact: true }).selectOption('group');
      await source(donorName).tap();
      await range.fill(locale === 'ar' ? '٩' : '9');
      await expect(insert).toBeDisabled();
      await expect(source(donorName).locator('bdo')).toHaveText([5, 2].map(number).join(', '));
      await source(supplementName).tap();
      await expect(insert).toBeDisabled();
      await source(donorName).tap();
      await range.clear();
      await expect(insert).toBeEnabled();
      const dimensions = await insert.boundingBox();
      expect(dimensions.height).toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: evidence.outputPath(`${locale}-insert-320.png`) });
      await insert.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(button(overview, t('Page {page}', { page: number(2) }))).toBeFocused();
      await button(overview, t('Return to editing')).tap();
      const download = t('Download PDF');
      const bytes = await save(page, download, evidence.outputPath(`${locale}-inserted.pdf`));
      const before = await PDFDocument.load(original, { updateMetadata: false, throwOnInvalidObject: true });
      const after = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      expect(after.getPageCount()).toBe(11);
      expect(after.getPage(4).ref.objectNumber).toBe(before.getPage(1).ref.objectNumber);
      expect(after.getPage(2).getRotation().angle).toBe(90);
      expect(after.getForm().getTextField('Customer number').getText()).toBe('REF-000034');
      const reopen = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
      try {
        const pdf = await reopen.promise;
        const outline = await pdf.getOutline();
        const group = outline.find(({ title }) => title === donorName.replace(/\.pdf$/u, ''));
        expect(await pdf.getPageIndex(group.dest[0])).toBe(2);
        const text = async (index) => (await (await pdf.getPage(index)).getTextContent()).items.map(({ str }) => str).join(' ');
        expect(await text(2)).toContain('SUPPLEMENT SOURCE');
        expect(await text(3)).toContain('BOOKMARK CONTROL 5');
        expect(await text(5)).toContain('Second page');
      } finally { await reopen.destroy(); }
      await button(page, t('Undo PDF edit')).tap();
      expect(await save(page, download, evidence.outputPath(`${locale}-undo.pdf`))).toEqual(Buffer.from(original));
      await choose(page, button(page, t('Open file')), file('New service guide.pdf', original));
      const discard = page.getByRole('dialog', { name: t('Discard unsaved changes?'), exact: true });
      await expect(discard.or(dialog)).toBeVisible();
      if (await discard.isVisible()) await button(discard, t('Discard changes')).tap();
      await expect(intake).toBeFocused();
      expect(transfers).toEqual([]);
    } finally { await page.close(); }
  });
}

test('keeps a certified original readable from insertion intake', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(file('Certified original.pdf', bytes));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true })).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await button(page, 'Download this PDF').click();
  expect(await readFile(await (await pending).path())).toEqual(bytes);
});

for (const [locale, width] of [['fr', 1440], ['ja', 1920]]) {
  test(`finds page insertion from both ${locale} desktop PDF finders`, async ({ page }, evidence) => {
    test.setTimeout(65_000);
    await page.setViewportSize({ width, height: 960 });
    const { messages, searchTerms } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
    const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
    const [original, donorPdf] = await Promise.all([replacementTargetPdf(), PDFDocument.create()]);
    for (let number = 1; number <= 5; number++) donorPdf.addPage([420, 550]).drawText('INSERTION DONOR ' + number);
    const donor = await donorPdf.save();
    const transfers = [];
    await page.goto(toolHref('pdf-viewer', locale));
    const origin = new URL(page.url()).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) transfers.push(url.href);
    });
    await page.locator('input[type=file]').first().setInputFiles(file('Service guide.pdf', original));
    const finder = button(page, t('Find PDF tools'));
    const query = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
    const results = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true });
    const importer = page.getByRole('dialog', { name: t('Insert selected PDF pages'), exact: true });
    const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
    const intake = importer.getByLabel(t('Add source PDFs'), { exact: true });
    for (const [index, term] of searchTerms[task].entries()) {
      await finder.click();
      await query.fill(term);
      const first = results.getByRole('option').first();
      await expect(first).toHaveAttribute('id', /-insert-pages$/u);
      await expect(first).toHaveAttribute('aria-disabled', 'false');
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await query.press('Enter');
      await expect(importer).toBeVisible({ timeout: 35_000 });
      await expect(intake).toBeFocused();
      if (index === 0) {
        await button(importer, t('Cancel')).click();
        await expect(button(overview, t('Insert from PDFs'))).toBeFocused();
        await button(overview, t('Return to editing')).click();
        await expect(page.getByRole('region', { name: t('PDF editor'), exact: true })).toBeVisible();
        await expect(finder).toBeFocused();
      }
    }
    await expect(intake).toBeInViewport();
    expect(await importer.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const picker = page.waitForEvent('filechooser');
    await intake.click();
    const chooser = await picker;
    expect(chooser.isMultiple()).toBe(true);
    await chooser.setFiles(file('Annex.pdf', donor));
    await importer.getByRole('textbox', { name: t('Source page range'), exact: true }).fill('5,2');
    await button(importer, t('Select by range')).click();
    await importer.getByRole('textbox', { name: t('Insert before page'), exact: true }).fill('2');
    await button(importer, t('Insert {count} pages', { count: 2 })).press('Enter');
    await expect(importer).toHaveCount(0);
    await expect(button(overview, t('Page {page}', { page: 2 }))).toBeFocused();
    await button(overview, t('Return to editing')).click();
    const pending = page.waitForEvent('download');
    await button(page, t('Download PDF')).click();
    const target = evidence.outputPath(locale + '-finder-inserted.pdf');
    await (await pending).saveAs(target);
    const bytes = await readFile(target);
    const reopen = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    try {
      const pdf = await reopen.promise;
      expect(pdf.numPages).toBe(10);
      const text = async (index) => (await (await pdf.getPage(index)).getTextContent()).items.map(({ str }) => str).join(' ');
      expect(await text(2)).toContain('INSERTION DONOR 5');
      expect(await text(3)).toContain('INSERTION DONOR 2');
      expect(await text(4)).toContain('Second page');
    } finally { await reopen.destroy(); }
    expect((await PDFDocument.load(bytes)).getForm().getTextField('Customer number').getText()).toBe('REF-000034');
    expect(transfers).toEqual([]);
  });
}
