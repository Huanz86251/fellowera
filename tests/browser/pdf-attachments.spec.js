import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { attachmentFixture, attachmentText } from '../pdf-attachments-fixture.mjs';
import { cjkPdf } from '../pdf-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';
import { toolGroupHeadingId } from '../../src/app/tool-pages.js';
import { toolHref } from '../../src/app/web-locales.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const sheet = (page) => page.getByRole('dialog', { name: 'PDF attachments', exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const file = (dialog, name) => dialog.locator('.attachment-name').filter({ has: dialog.page().getByText(name, { exact: true }) });
const payload = (name, content, mimeType = 'text/plain') => ({ name, mimeType, buffer: Buffer.from(content) });
const search = (dialog) => dialog.getByRole('searchbox', { name: 'Search attachments' });
const name = PDFName.of;

async function open(page, bytes, filename) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(payload(filename, bytes, 'application/pdf'));
}
async function save(page, action, path) {
  const pending = page.waitForEvent('download');
  await action.click();
  const download = await pending;
  await download.saveAs(path);
  return { name: download.suggestedFilename(), bytes: await readFile(path) };
}
async function findAttachments(page, scope) {
  await button(scope, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('embedded files');
  await finder.getByRole('combobox').press('Enter');
  await expect(search(sheet(page))).toBeVisible();
  return sheet(page);
}

test('opens localized attachment authoring and embeds files from the direct and replacement PDFs', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(120_000);
  const task = 'attach-files-to-pdf';
  const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url)));
  const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar');
  const source = await attachmentFixture();
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await page.goto(toolHref('extract-pdf-attachments', 'ar'));
    const related = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
    await expect(related).toHaveAttribute('href', toolHref(task, 'ar'));
    await related.tap();
    const chooser = page.waitForEvent('filechooser');
    await button(page.locator('.tool-page-actions'), t('Choose PDF')).tap();
    await (await chooser).setFiles(payload('Original station log.pdf', source, 'application/pdf'));
    const dialog = page.getByRole('dialog', { name: t('PDF attachments'), exact: true });
    const form = dialog.getByRole('region', { name: t('Add attachments'), exact: true });
    const chooseFiles = button(form, t('Choose files'));
    const input = form.getByLabel(t('Choose files to attach'), { exact: true });
    await expect(chooseFiles).toBeEnabled({ timeout: 30_000 });
    await expect(chooseFiles).toBeFocused();
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await expect(input).toHaveAttribute('multiple', '');
    const documentText = 'Synthetic local document attachment\n';
    await input.setInputFiles(payload('仪表读数.txt', documentText));
    const renamed = '仪表读数 (2).txt';
    await expect(form.getByText(renamed, { exact: true })).toBeVisible();
    await expect(button(form, t('Unstage {file}', { file: renamed }))).toBeVisible();
    await form.getByLabel(t('Description (optional)')).fill('New pressure records');
    await button(form, t('Attach files')).tap();
    await expect(file(dialog, renamed)).toBeVisible({ timeout: 25_000 });
    await file(dialog, renamed).tap();
    const embedded = await save(page, button(dialog, t('Download file')), evidence.outputPath('document-attachment.txt'));
    expect(embedded).toEqual({ name: renamed, bytes: Buffer.from(documentText) });
    await button(dialog, t('Close dialog')).tap();
    const editor = page.getByRole('region', { name: t('PDF editor'), exact: true });
    const first = await save(page, button(editor, t('Download PDF')), evidence.outputPath('attachment-document.pdf'));

    const replacement = page.waitForEvent('filechooser');
    await button(page, t('Open file')).tap();
    await (await replacement).setFiles(payload('Replacement station log.pdf', first.bytes, 'application/pdf'));
    await button(page.getByRole('dialog'), t('Discard changes')).tap();
    await expect(page).toHaveURL(new URL(toolHref(task, 'ar'), baseURL).href);
    await expect(chooseFiles).toBeEnabled({ timeout: 30_000 });
    await button(form, t('Pin to a page')).tap();
    await expect(input).not.toHaveAttribute('multiple');
    const pinText = 'Synthetic local pin for page two\n';
    await input.setInputFiles(payload('附件定位.txt', pinText));
    const physicalPage = form.getByLabel(t('Physical page number'), { exact: true });
    await physicalPage.fill('٣');
    await expect(physicalPage).toHaveAttribute('aria-invalid', 'true');
    await expect(button(form, t('Place attachment'))).toBeDisabled();
    await physicalPage.fill('٢');
    await expect(physicalPage).not.toHaveAttribute('aria-invalid');
    const preview = button(form, t('Place attachment on preview'));
    await expect(preview.locator('img')).toBeVisible({ timeout: 30_000 });
    await preview.press('Enter');
    await expect(form.getByText(t('Position selected. Select the preview again to move it.'))).toBeVisible();
    await page.screenshot({ path: evidence.outputPath('ar-attachment-authoring-320.png') });
    await button(form, t('Place attachment')).tap();
    const pinned = file(dialog, '附件定位.txt');
    await expect(pinned).toContainText(t('Pinned on page {page}', { page: number.format(2) }), { timeout: 25_000 });
    await pinned.tap();
    const pin = await save(page, button(dialog, t('Download file')), evidence.outputPath('page-attachment.txt'));
    expect(pin).toEqual({ name: '附件定位.txt', bytes: Buffer.from(pinText) });
    await button(dialog, t('Close dialog')).tap();
    const final = await save(page, button(editor, t('Download PDF')), evidence.outputPath('attachment-pin.pdf'));
    const pdf = await PDFDocument.load(final.bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(pdf.getForm().getTextField('Retained ID').getText()).toBe('G-007');
    expect(pdf.getPage(1).getRotation().angle).toBe(90);
    const annotations = pdf.getPage(1).node.Annots().asArray().map((item) => pdf.context.lookup(item, PDFDict));
    expect(annotations.filter((item) => item.lookup(name('Subtype')).toString() === '/FileAttachment')).toHaveLength(2);
    expect(annotations.filter((item) => item.lookup(name('Subtype')).toString() === '/Link')).toHaveLength(1);
    expect(outside).toEqual([]);
  } finally { await context.close(); }
});

test('keeps a mobile tap on the intended PDF attachment while associated files arrive', { tag: '@mobile-regression' }, async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  const scan = Promise.withResolvers();
  try {
    const page = await context.newPage();
    const touch = await context.newCDPSession(page);
    await page.route('**/pdf-attachments.worker*', async (route) => {
      const response = await route.fetch();
      await scan.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.goto(toolHref('extract-pdf-attachments', 'en'));
    await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(payload('Station.pdf', await attachmentFixture(), 'application/pdf'));
    const dialog = sheet(page);
    const pin = file(dialog, '现场备注.txt');
    await expect(pin).toBeEnabled({ timeout: 25_000 });
    await expect(file(dialog, '核对说明.txt')).toHaveCount(0);
    await pin.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await pin.boundingBox();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
    scan.resolve();
    await expect(file(dialog, '核对说明.txt')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    const copy = await save(page, button(dialog, 'Download file'), evidence.outputPath('pin.txt'));
    expect(copy).toEqual({ name: '现场备注.txt', bytes: Buffer.from(attachmentText.pin) });
  } finally {
    scan.resolve();
    await context.close();
  }
});

test('keeps signed and fill-only PDFs out of the direct attachment authoring route', async ({ page }, evidence) => {
  const route = toolHref('attach-files-to-pdf', 'en');
  await page.goto(route);
  const signed = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(payload('Certified review.pdf', signed, 'application/pdf'));
  await expect(page.getByRole('alert')).toContainText(/signature|signed PDF|signer/i, { timeout: 30_000 });
  await expect(sheet(page)).toHaveCount(0);
  const original = await save(page, button(page, 'Download this PDF'), evidence.outputPath('attachment-authoring-certified.pdf'));
  expect(original.bytes).toEqual(signed);
  await page.goto(route);
  const restricted = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(payload('Fill only.pdf', restricted, 'application/pdf'));
  await page.getByLabel('PDF password', { exact: true }).fill('form-fixture-fill');
  await button(page, 'Unlock').click();
  await expect(page.getByRole('alert')).toContainText('Restricted by this PDF’s permissions', { timeout: 30_000 });
  await expect(sheet(page)).toHaveCount(0);
});

test('previews an attached Japanese TSV without a byte-order mark', { tag: '@file-compat' }, async ({ page }) => {
  const source = '名称\t数量\n東京\t一\n大阪\t二';
  const pdf = await PDFDocument.create();
  pdf.addPage();
  await pdf.attach(Buffer.from(source, 'utf16le').swap16(), 'cities.tsv');
  await open(page, await pdf.save(), 'Cities.pdf');
  const dialog = await findAttachments(page, page);
  await file(dialog, 'cities.tsv').click();
  await button(dialog, 'Preview file').click();
  const text = dialog.getByRole('region', { name: 'Attachment preview' }).locator('pre');
  await expect(text).toHaveJSProperty('textContent', source);
});

test('retries a failed compatible attachment preview and keeps the staged file', async ({ page }) => {
  const route = toolHref('attach-files-to-pdf', 'en');
  await page.goto(route);
  const source = await cjkPdf();
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(payload('Original station log.pdf', source, 'application/pdf'));
  const dialog = sheet(page);
  const form = dialog.getByRole('region', { name: 'Add attachments', exact: true });
  const input = form.getByLabel('Choose files to attach', { exact: true });
  await expect(button(form, 'Choose files')).toBeEnabled({ timeout: 30_000 });
  await input.setInputFiles(payload('revision-notes.txt', 'Synthetic document attachment'));
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    // Just the compatible preview of the new revision uses a plain local PDF Blob.
    Blob.prototype.arrayBuffer = function () {
      if (this.constructor === Blob && this.type === 'application/pdf') {
        Blob.prototype.arrayBuffer = read;
        return Promise.reject(new Error('Synthetic compatible preview failure'));
      }
      return read.call(this);
    };
  });
  await button(form, 'Attach files').click();
  await expect(file(dialog, 'revision-notes.txt')).toBeVisible({ timeout: 25_000 });
  await button(dialog, 'Add files').click();
  await button(form, 'Pin to a page').click();
  await input.setInputFiles(payload('retry-pin.txt', 'Synthetic page pin'));
  const description = form.getByLabel('Description (optional)');
  await description.fill('Recover this attachment');
  await expect(form.getByRole('alert')).toContainText('Page preview unavailable');
  await form.getByText('Technical details', { exact: true }).click();
  await expect(form.getByText('Synthetic compatible preview failure', { exact: true })).toBeVisible();
  await expect(button(form, 'Place attachment')).toBeDisabled();
  await button(form, 'Retry preview').click();
  const paper = button(form, 'Place attachment on preview');
  await expect(paper.locator('img')).toBeVisible({ timeout: 20_000 });
  await expect(form.getByText('retry-pin.txt', { exact: true })).toBeVisible();
  await expect(description).toHaveValue('Recover this attachment');
  await paper.press('Enter');
  await button(form, 'Place attachment').click();
  await expect(file(dialog, 'retry-pin.txt')).toBeVisible({ timeout: 20_000 });
});

test('keeps translated attachment placement controls inside a 320 pixel dialog', async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ms-my.json', import.meta.url)));
  const pdf = await attachmentFixture();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(toolHref('attach-files-to-pdf', 'ms-my'));
  await page.getByLabel(messages['Choose PDF'], { exact: true }).setInputFiles(payload('Local station log.pdf', pdf, 'application/pdf'));
  const dialog = page.getByRole('dialog', { name: messages['PDF attachments'], exact: true });
  const pin = button(dialog, messages['Pin to a page']);
  await expect(pin).toBeEnabled({ timeout: 30_000 });
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  expect(await pin.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  expect((await pin.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
});

test('finds PDF attachments from localized viewers and downloads the original files', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(120_000);
  const source = await attachmentFixture();
  const routes = [
    { locale: 'ja', query: '添付ファイル', width: 1280 },
    { locale: 'es-ar', query: 'archivos adjuntos', width: 1024 },
    { locale: 'ar', query: 'مرفقات', width: 390 },
  ];
  for (const { locale, query, width } of routes) {
    const copy = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const t = (key) => copy.messages[key];
    const context = await browser.newContext({ baseURL, viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const page = await context.newPage();
      await page.goto(toolHref(null, locale));
      const group = page.locator(`section[aria-labelledby="${toolGroupHeadingId('pdf')}"]`);
      await group.locator('.home-more-pdf > summary').press('Enter');
      await group.getByRole('link', { name: copy.tools['pdf-viewer'][0], exact: true }).press('Enter');
      await expect(page).toHaveURL(new URL(toolHref('pdf-viewer', locale), baseURL).href);
      const label = t('PDF attachments');
      await expect(page.locator('.tool-instructions')).toContainText(label);
      await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(payload('Daily station log.pdf', source, 'application/pdf'));
      const finder = button(page, t('Find PDF tools'));
      await finder.click();
      const tools = page.getByRole('dialog', { name: t('Find a PDF tool'), exact: true });
      const input = tools.getByRole('combobox');
      await input.fill(query);
      await expect(tools.getByRole('option', { name: label, exact: true })).toBeVisible();
      await input.press('Enter');
      const dialog = page.getByRole('dialog', { name: label, exact: true });
      await expect(dialog.getByRole('searchbox', { name: t('Search attachments') })).toBeVisible();
      const bounds = await dialog.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      for (const [filename, expected] of [['仪表读数.txt', attachmentText.gauge], ['台账.csv', attachmentText.workbook]]) {
        await file(dialog, filename).click();
        const saved = await save(page, button(dialog, t('Download file')), evidence.outputPath(locale + '-' + filename));
        expect(saved).toEqual({ name: filename, bytes: Buffer.from(expected) });
      }
      await button(dialog, t('Open spreadsheet')).click();
      await expect(page.getByRole('gridcell', { name: 'Reading', exact: true })
    .or(page.getByRole('columnheader', { name: 'Reading', exact: true }))).toBeVisible();
      await expect(page.getByRole('gridcell', { name: '18.5', exact: true })).toBeVisible();
      await button(page, t('Close workbook')).click();
      await expect(finder).toBeVisible();
    } finally { await context.close(); }
  }
});

test('opens localized PDF attachment extraction for the initial and replacement PDFs', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(90_000);
  const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => messages[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar');
  const source = await attachmentFixture();
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const route = toolHref('extract-pdf-attachments', 'ar');
    await page.goto(route);
    await expect(page.getByRole('heading', { name: tools['extract-pdf-attachments'][0], exact: true })).toBeVisible();
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(payload('Daily station log.pdf', source, 'application/pdf'));
    const dialog = page.getByRole('dialog', { name: t('PDF attachments'), exact: true });
    await expect(dialog.getByText(t('{count} files', { count: number.format(4) }), { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    await expect(dialog).toHaveCSS('direction', 'rtl');
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await expect(file(dialog, '现场备注.txt')).toContainText(t('Pinned on page {page}', { page: number.format(2) }));
    const gauge = '仪表读数.txt';
    const workbook = '台账.csv';
    await file(dialog, gauge).click();
    const details = dialog.getByRole('region', { name: t('File details'), exact: true });
    await expect(details.getByText(number.format(44) + ' B', { exact: true })).toHaveAttribute('dir', 'ltr');
    await button(dialog, t('Preview file')).click();
    await expect(dialog.getByRole('region', { name: t('Attachment preview') }).locator('pre')).toHaveText(attachmentText.gauge.trim());
    await page.screenshot({ path: evidence.outputPath('ar-extract-attachments-390.png'), animations: 'disabled' });
    const standalone = await save(page, button(dialog, t('Download file')), evidence.outputPath(gauge));
    expect(standalone).toEqual({ name: gauge, bytes: Buffer.from(attachmentText.gauge) });
    for (const name of [gauge, workbook]) await dialog.getByRole('checkbox', { name: t('Select {name}', { name }), exact: true }).check();
    await expect(dialog.getByText(t('{count} selected', { count: number.format(2) }), { exact: true })).toBeVisible();
    const expectedStatus = t('Packing {current} of {total}', { current: number.format(0), total: number.format(2) });
    await dialog.evaluate((element, expectedStatus) => {
      element.dataset.archiveProgress = 'pending';
      new MutationObserver((_, observer) => {
        const initial = [...element.querySelectorAll('progress[value]')]
          .find((meter) => meter.getAttribute('aria-label') === expectedStatus);
        if (initial) {
          element.dataset.archiveProgress = initial.getAttribute('value');
          observer.disconnect();
        }
      }).observe(element, { subtree: true, attributes: true, childList: true, characterData: true });
    }, expectedStatus);
    const zipped = await save(page, button(dialog, t('Download ZIP')), evidence.outputPath('selected-attachments.zip'));
    expect(zipped.name).toBe('Daily station log - attachments.zip');
    await expect(dialog).toHaveAttribute('data-archive-progress', '0');
    const reader = new ZipReader(new Uint8ArrayReader(zipped.bytes), { useWebWorkers: false });
    try {
      const entries = await reader.getEntries();
      expect(entries.map(({ filename }) => filename).sort()).toEqual([gauge, workbook].sort());
      const originals = { [gauge]: attachmentText.gauge, [workbook]: attachmentText.workbook };
      for (const entry of entries) {
        expect(Buffer.from(await entry.getData(new Uint8ArrayWriter()))).toEqual(Buffer.from(originals[entry.filename]));
      }
    } finally { await reader.close(); }
    await file(dialog, '现场备注.txt').click();
    await button(dialog, t('Go to page {page}', { page: number.format(2) })).click();
    await expect(dialog).toBeHidden();
    const zoom = page.getByRole('combobox', { name: t('PDF zoom'), exact: true });
    await expect(zoom).toHaveValue('destination');
    await expect(zoom.locator('option[value=destination]')).toHaveText(t('Link view'));
    const pin = page.locator('.pdf-sheet-wrap:has(> [data-pdf-paper="2"]) > .pdf-signature-location');
    await expect(pin).toBeInViewport({ ratio: .9 });
    const history = page.getByRole('group', { name: t('PDF reading history'), exact: true });
    const back = button(history, t('Previous PDF view'));
    const forward = button(history, t('Next PDF view'));
    await expect(back).toHaveAttribute('title', t('Back to {page}', { page: number.format(1) }));
    await expect(forward).toBeDisabled();
    await expect(forward.locator('span')).toHaveText(t('Forward'));
    await back.click();
    const location = button(page, t('Open page jump'));
    await expect(location).toHaveAttribute('data-page-count', number.format(1) + ' / ' + number.format(2));
    await expect(forward).toHaveAttribute('title', t('Forward to {page}', { page: number.format(2) }));
    await forward.click();
    await expect(pin).toBeInViewport({ ratio: .9 });
    await page.evaluate(async () => {
      for (let frame = 0; frame < 32; frame++) await new Promise(requestAnimationFrame);
    });
    await expect(location).toHaveAttribute('data-page-count', number.format(2) + ' / ' + number.format(2));
    await expect(zoom).toHaveValue('destination');
    await expect(pin).toBeInViewport({ ratio: .9 });
    await expect(back).toBeFocused();

    const signed = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url));
    const choosing = page.waitForEvent('filechooser');
    await button(page, t('Open file')).click();
    await (await choosing).setFiles(payload('Certified copy.pdf', signed, 'application/pdf'));
    await expect(page).toHaveURL(new URL(route, baseURL).href);
    await expect(dialog.getByRole('heading', { name: t('No attachments'), exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(button(dialog, t('Edit attachments'))).toHaveCount(0);
    await expect(button(dialog, t('Add files'))).toHaveCount(0);
    await button(dialog, t('Close dialog')).click();
    await expect(button(page, t('Find PDF tools'))).toBeFocused();
    const unchanged = await save(page, button(page, t('Download this PDF')), evidence.outputPath('unchanged-certified.pdf'));
    expect(unchanged.bytes).toEqual(signed);
  } finally { await context.close(); }
});

test('distinguishes same-name attachment controls with localized locations and numbers', async ({ page }, evidence) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => messages[key].replace(/\{([a-z]+)\}/gu, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar');
  const filename = 'inspection.txt';
  const documentOrigin = t('Document attachment');
  const literalName = `${filename} (${documentOrigin})`;
  const source = await attachmentFixture({ duplicateName: filename, literalName });
  await page.goto(toolHref('extract-pdf-attachments', 'ar'));
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(payload('Station log.pdf', source, 'application/pdf'));
  const dialog = page.getByRole('dialog', { name: t('PDF attachments'), exact: true });
  await expect(dialog.getByText(t('{count} files', { count: number.format(7) }), { exact: true })).toBeVisible({ timeout: 30_000 });
  const list = dialog.getByRole('list', { name: t('Files'), exact: true });
  const select = (name) => list.getByRole('checkbox', { name: t('Select {name}', { name }), exact: true });
  const download = (name) => button(list, t('Download {name}', { name }));
  const pin = (page) => t('Pinned on page {page}', { page: number.format(page) });
  const item = (count) => t('Item {count}', { count: number.format(count) });
  const documentName = `${filename} (${documentOrigin} · ${item(1)})`;
  const firstPin = `${filename} (${pin(2)} · ${item(1)})`;
  const secondPin = `${filename} (${pin(2)} · ${item(2)})`;
  for (const name of [documentName, literalName, `${filename} (${pin(1)})`, firstPin, secondPin,
    `${filename} (${t('Supporting file')})`, '台账.csv']) {
    await expect(select(name)).toBeVisible();
    await expect(download(name)).toBeEnabled();
  }

  const document = await save(page, download(documentName), evidence.outputPath('original-document-attachment.txt'));
  expect(document).toEqual({ name: filename, bytes: Buffer.from(attachmentText.gauge) });
  const literal = await save(page, download(literalName), evidence.outputPath('literal-filename-attachment.txt'));
  expect(literal).toEqual({ name: literalName, bytes: Buffer.from(attachmentText.literal) });
  await select(secondPin).check();
  await expect(select(firstPin)).not.toBeChecked();
  const first = await save(page, download(firstPin), evidence.outputPath('first-page-two-pin.txt'));
  expect(first).toEqual({ name: filename, bytes: Buffer.from(attachmentText.pin) });
  await dialog.getByRole('searchbox', { name: t('Search attachments'), exact: true }).fill('Shift closeout');
  await expect(list.getByRole('checkbox')).toHaveCount(1);
  await expect(select(secondPin)).toBeChecked();
  const second = await save(page, download(secondPin), evidence.outputPath('second-page-two-pin.txt'));
  expect(second).toEqual({ name: filename, bytes: Buffer.from(attachmentText.otherPin) });
});

test('reads three attachment locations, verifies raw download and ZIP, locates a rotated pin and opens a CSV', async ({ page, baseURL }, evidence) => {
  const source = await attachmentFixture();
  const outside = [];
  const origin = new URL(baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, source, 'Daily station log.pdf');
  const launcher = button(page, 'Find PDF tools');
  await findAttachments(page, page);
  const dialog = sheet(page);
  await expect(dialog.getByText('4 files', { exact: true })).toBeVisible();
  await search(dialog).fill('instrument report');
  await expect(file(dialog, '仪表读数.txt')).toBeVisible();
  await expect(file(dialog, '台账.csv')).toHaveCount(0);
  await file(dialog, '仪表读数.txt').click();
  await expect(dialog.getByRole('heading', { name: '仪表读数.txt' })).toBeFocused();
  await button(dialog, 'Preview file').click();
  await expect(dialog.getByRole('region', { name: 'Attachment preview' }).locator('pre')).toHaveText(attachmentText.gauge.trim());
  await dialog.getByRole('checkbox', { name: 'Select 仪表读数.txt' }).check();
  await search(dialog).clear();
  await dialog.getByLabel('Attachment location', { exact: true }).selectOption('associated');
  await file(dialog, '核对说明.txt').click();
  await expect(dialog.getByText('Associated pages 2', { exact: true })).toBeVisible();
  const associated = await save(page, button(dialog, 'Download file'), evidence.outputPath('associated.txt'));
  expect(associated).toEqual({ name: '核对说明.txt', bytes: Buffer.from(attachmentText.associated) });
  await expect(dialog.getByRole('status')).toHaveText('Download requested for 核对说明.txt. Check your browser downloads.');
  await dialog.getByRole('checkbox', { name: 'Select 核对说明.txt' }).check();
  const zipped = await save(page, button(dialog, 'Download ZIP'), evidence.outputPath('station-attachments.zip'));
  expect(zipped.name).toBe('Daily station log - attachments.zip');
  await expect(dialog.getByRole('status')).toHaveText('Download requested for Daily station log - attachments.zip. Check your browser downloads.');
  await expect(dialog.getByRole('status').locator('bdi')).toHaveCSS('display', 'inline');
  const zipReader = new ZipReader(new Uint8ArrayReader(zipped.bytes), { useWebWorkers: false });
  try {
    const entries = await zipReader.getEntries();
    expect(entries.map(({ filename }) => filename)).toEqual(['仪表读数.txt', '核对说明.txt']);
    expect(Buffer.from(await entries[0].getData(new Uint8ArrayWriter()))).toEqual(Buffer.from(attachmentText.gauge));
    expect(Buffer.from(await entries[1].getData(new Uint8ArrayWriter()))).toEqual(Buffer.from(attachmentText.associated));
  } finally { await zipReader.close(); }
  await dialog.getByLabel('Attachment location', { exact: true }).selectOption('pin');
  await file(dialog, '现场备注.txt').click();
  await button(dialog, 'Preview file').click();
  await expect(dialog.getByRole('region', { name: 'Attachment preview' })).toContainText(attachmentText.pin.trim());
  await page.screenshot({ path: evidence.outputPath('attachments-reader.png'), animations: 'disabled' });
  await button(dialog, 'Go to page 2').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.pdf-signature-location')).toBeVisible();
  await findAttachments(page, page);
  await file(dialog, '台账.csv').click();
  await button(dialog, 'Open spreadsheet').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('gridcell', { name: 'Reading', exact: true })
    .or(page.getByRole('columnheader', { name: 'Reading', exact: true }))).toBeVisible();
  await button(page, 'Close workbook').click();
  await expect(launcher).toBeVisible();
  await findAttachments(page, page);
  await expect(file(dialog, '台账.csv')).toBeVisible();
  await button(dialog, 'Close dialog').click();
  await expect(launcher).toBeFocused();
  await findAttachments(page, page);
  await button(dialog, 'Edit attachments').click();
  await expect(button(dialog, 'Add files')).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Select 仪表读数.txt' }).check();
  await button(dialog, 'Remove selected').click();
  await expect(dialog.getByText('Files linked elsewhere in this PDF stay available at those locations.')).toBeVisible();
  await button(dialog, 'Remove entries').click();
  await expect(file(dialog, '仪表读数.txt')).toContainText('Related data');
  await button(dialog, 'Close dialog').click();
  const workbench = editor(page);
  await button(workbench, 'Undo PDF edit').click();
  await button(workbench, 'Back to reading').click();
  await expect(launcher).toBeVisible();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('adds and pins files, changes details, removes with undo and reopens the downloaded PDF', async ({ page }, evidence) => {
  const source = await attachmentFixture();
  await open(page, source, 'Daily station log.pdf');
  await button(page, 'Fill form').click();
  const workbench = editor(page);
  await workbench.getByLabel('Retained ID', { exact: true }).fill('G-019');
  const dialog = await findAttachments(page, workbench);
  await expect(dialog.getByText('4 files', { exact: true })).toBeVisible();
  await button(dialog, 'Add files').click();
  await dialog.locator('input[type=file]').setInputFiles([payload('仪表读数.txt', 'Replacement readings\n'),
    payload('维修计划.txt', 'Maintenance plan\n')]);
  await expect(dialog.getByText('仪表读数 (2).txt', { exact: true })).toBeVisible();
  await dialog.getByLabel('Description (optional)').first().fill('New gauge log');
  await button(dialog, 'Attach files').click();
  await expect(file(dialog, '维修计划.txt')).toBeVisible({ timeout: 20_000 });
  await button(dialog, 'Add files').click();
  await button(dialog, 'Pin to a page').click();
  await dialog.locator('input[type=file]').setInputFiles(payload('阀门位置.txt', 'Close valve Z3\n'));
  await dialog.getByLabel('Description (optional)').fill('Check the valve');
  await dialog.getByLabel('Physical page number').fill('2');
  const paper = button(dialog, 'Place attachment on preview');
  await expect(paper.locator('img')).toBeVisible();
  await paper.click({ position: { x: 123, y: 97 } });
  await expect(dialog.getByText('Position selected. Select the preview again to move it.')).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('pin-placement.png'), animations: 'disabled' });
  await button(dialog, 'Place attachment').click();
  await expect(file(dialog, '阀门位置.txt')).toBeVisible();
  await file(dialog, '仪表读数.txt').click();
  await button(dialog, 'Edit file details').click();
  await dialog.getByLabel('Filename').fill('仪表数据.txt');
  await dialog.getByRole('textbox', { name: 'Description', exact: true }).fill('Reviewed original readings');
  await button(dialog, 'Save details').click();
  await expect(file(dialog, '仪表数据.txt')).toBeVisible();
  await file(dialog, '现场备注.txt').click();
  await button(dialog, 'Edit file details').click();
  await dialog.getByRole('textbox', { name: 'Description', exact: true }).fill('Reviewed page pin');
  await button(dialog, 'Save details').click();
  await expect(dialog.getByText('Reviewed page pin', { exact: true })).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Select 维修计划.txt' }).check();
  await dialog.getByRole('checkbox', { name: 'Select 台账.csv' }).check();
  await button(dialog, 'Remove selected').click();
  await expect(dialog.getByRole('heading', { name: 'Remove 2 attachment entries?' })).toBeVisible();
  await button(dialog, 'Remove entries').click();
  await expect(dialog.getByText('5 files', { exact: true })).toBeVisible();
  await button(dialog, 'Close dialog').click();
  await expect(workbench.getByLabel('Retained ID', { exact: true })).toHaveValue('G-019');
  await button(workbench, 'Undo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeEnabled();
  await findAttachments(page, workbench);
  await expect(file(dialog, '维修计划.txt')).toBeVisible();
  await expect(file(dialog, '台账.csv')).toBeVisible();
  await button(dialog, 'Close dialog').click();
  await button(workbench, 'Redo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeDisabled();
  const downloaded = await save(page, button(workbench, 'Download PDF'), evidence.outputPath('station-delivery.pdf'));
  await writeFile(evidence.outputPath('station-source.pdf'), source);
  const pdf = await PDFDocument.load(downloaded.bytes, { updateMetadata: false });
  const af = pdf.catalog.lookup(name('AF'), PDFArray);
  expect(af.lookup(0, PDFDict).lookup(name('UF')).decodeText()).toBe('仪表数据.txt');
  expect(af.lookup(1, PDFDict).lookup(name('UF')).decodeText()).toBe('核对说明.txt');
  expect(pdf.getForm().getTextField('Retained ID').getText()).toBe('G-019');
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  await open(page, downloaded.bytes, 'Reopened station delivery.pdf');
  await findAttachments(page, page);
  await expect(dialog.getByText('5 files', { exact: true })).toBeVisible();
  await expect(file(dialog, '维修计划.txt')).toHaveCount(0);
  await expect(file(dialog, '台账.csv')).toHaveCount(0);
  await file(dialog, '阀门位置.txt').click();
  await button(dialog, 'Preview file').click();
  await expect(dialog.getByRole('region', { name: 'Attachment preview' })).toContainText('Close valve Z3');
});

test('removes the last nested attachment entries with exact undo and lets the downloaded PDF take new files', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = Buffer.from(await attachmentFixture({ nested: true }));
  await open(page, source, 'Station ledger with nested attachments.pdf');
  const dialog = await findAttachments(page, page);
  await button(dialog, 'Edit attachments').click();
  await expect(button(dialog, 'Add files')).toBeVisible();
  for (const filename of ['仪表读数.txt', '台账.csv', '现场备注.txt']) {
    await dialog.getByRole('checkbox', { name: 'Select ' + filename, exact: true }).check();
  }
  await button(dialog, 'Remove selected').click();
  await expect(dialog.getByRole('heading', { name: 'Remove 3 attachment entries?', exact: true })).toBeVisible();
  await button(dialog, 'Remove entries').click();
  await expect(file(dialog, '台账.csv')).toHaveCount(0);
  await expect(file(dialog, '仪表读数.txt')).toContainText('Related data');
  await expect(file(dialog, '现场备注.txt')).toContainText('Supporting file');
  await button(dialog, 'Close dialog').click();

  const workbench = editor(page);
  const download = (filename) => save(page, button(workbench, 'Download PDF'), evidence.outputPath(filename));
  const removed = await download('nested-attachments-removed.pdf');
  const ordinary = await PDFDocument.load(removed.bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const retainedNames = ordinary.catalog.lookup(name('Names'), PDFDict);
  expect(retainedNames.has(name('EmbeddedFiles'))).toBe(false);
  expect(retainedNames.has(name('Dests'))).toBe(true);
  expect(ordinary.getForm().getTextField('Retained ID').getText()).toBe('G-007');
  expect(ordinary.getPage(1).getRotation().angle).toBe(90);
  expect(ordinary.getPage(1).node.Annots().asArray().map((ref) =>
    ordinary.context.lookup(ref, PDFDict).lookup(name('Subtype')).toString())).toEqual(['/Link']);

  await button(workbench, 'Undo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeEnabled();
  expect((await download('nested-attachments-restored.pdf')).bytes).toEqual(source);
  await button(workbench, 'Redo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeDisabled();
  const redone = await download('nested-attachments-redone.pdf');
  // PDFium issues a new revision ID when saving the same edited state again.
  const content = (bytes) => bytes.toString('latin1').replace(
    /(\/ID\s*\[\s*<[\dA-F]{32}>\s*<)[\dA-F]{32}(>\s*\])(?=[\s\S]{0,128}%%EOF)/iu, '$1revision$2');
  expect(content(redone.bytes)).toBe(content(removed.bytes));

  await open(page, redone.bytes, 'Reopened station ledger.pdf');
  await findAttachments(page, page);
  await button(dialog, 'Edit attachments').click();
  await button(dialog, 'Add files').click();
  const replacement = 'New ledger attachment\n';
  await dialog.getByLabel('Choose files to attach', { exact: true }).setInputFiles(payload('ledger-update.txt', replacement));
  await button(dialog, 'Attach files').click();
  await expect(file(dialog, 'ledger-update.txt')).toBeVisible();
  await file(dialog, 'ledger-update.txt').click();
  const reopened = await save(page, button(dialog, 'Download file'), evidence.outputPath('ledger-update.txt'));
  expect(reopened.bytes.toString()).toBe(replacement);
  await button(dialog, 'Close dialog').click();
  await download('nested-attachments-added.pdf');
});

test('recovers an old empty nested attachment index when adding new document files', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const pdf = await PDFDocument.load(await attachmentFixture({ nested: true }), { updateMetadata: false });
  const names = pdf.catalog.lookup(name('Names'), PDFDict);
  names.lookup(name('EmbeddedFiles'), PDFDict).set(name('Kids'), pdf.context.obj([]));
  const original = Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
  await open(page, original, 'Legacy station ledger.pdf');
  const dialog = await findAttachments(page, page);
  await button(dialog, 'Edit attachments').click();
  await button(dialog, 'Add files').click();
  const updates = { 'inspection-note.txt': 'Cleared for inspection.\n', '巡檢紀錄.csv': 'Index,Station\n0041,North\n' };
  await dialog.getByLabel('Choose files to attach', { exact: true }).setInputFiles(Object.entries(updates)
    .map(([filename, content]) => payload(filename, content)));
  await button(dialog, 'Attach files').click();
  const first = file(dialog, 'inspection-note.txt');
  await expect(first.or(dialog.getByRole('alert').filter({ hasText: 'FPDFDoc_AddAttachment returned NULL' }))).toBeVisible();
  await expect(first).toBeVisible({ timeout: 1000 });
  await expect(file(dialog, '巡檢紀錄.csv')).toBeVisible();
  await button(dialog, 'Close dialog').click();

  const workbench = editor(page);
  const download = (filename) => save(page, button(workbench, 'Download PDF'), evidence.outputPath(filename));
  const saved = await download('legacy-attachments-added.pdf');
  await button(workbench, 'Undo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeEnabled();
  expect((await download('legacy-attachments-original.pdf')).bytes).toEqual(original);
  await button(workbench, 'Redo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeDisabled();
  const redone = await download('legacy-attachments-redone.pdf');
  const copy = await PDFDocument.load(redone.bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(copy.getForm().getTextField('Retained ID').getText()).toBe('G-007');
  expect(copy.getPage(1).getRotation().angle).toBe(90);
  expect(copy.catalog.lookup(name('AF'), PDFArray).size()).toBe(2);
  expect(copy.catalog.lookup(name('Names'), PDFDict).has(name('Dests'))).toBe(true);

  for (const output of [saved, redone]) {
    await open(page, output.bytes, 'Reopened station ledger.pdf');
    await findAttachments(page, page);
    for (const [filename, content] of Object.entries(updates)) {
      await file(dialog, filename).click();
      const actual = await save(page, button(dialog, 'Download file'), evidence.outputPath(filename));
      expect(actual.bytes).toEqual(Buffer.from(content));
    }
  }
});

test('fits the narrow reader, restores tool focus and keeps signed or protected files out of attachment editing', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const source = await attachmentFixture();
    await open(page, source, 'Daily station log.pdf');
    const dialog = await findAttachments(page, page);
    await expect(dialog.getByText('4 files', { exact: true })).toBeVisible();
    await file(dialog, '仪表读数.txt').click();
    await button(dialog, 'Preview file').click();
    await expect(dialog.getByRole('region', { name: 'Attachment preview' })).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: evidence.outputPath('attachments-mobile.png'), animations: 'disabled' });
    await button(dialog, 'Close dialog').click();
    await expect(button(page, 'Find PDF tools')).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await findAttachments(page, page);
    await expect(search(dialog)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await button(dialog, 'Close dialog').click();
    await expect(button(page, 'Find PDF tools')).toBeFocused();
    const signed = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url));
    await open(page, signed, 'Certified station log.pdf');
    await findAttachments(page, page);
    await expect(dialog.getByRole('heading', { name: 'No attachments' })).toBeVisible();
    await expect(button(dialog, 'Edit attachments')).toHaveCount(0);
    await expect(button(dialog, 'Add files')).toHaveCount(0);
    const output = await saveSignedOriginal(page, evidence.outputPath('unchanged-certified.pdf'));
    expect(output.bytes).toEqual(signed);
    const restricted = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
    await open(page, restricted, 'Fill only.pdf');
    await page.getByLabel('PDF password', { exact: true }).fill('form-fixture-fill');
    await button(page, 'Unlock').click();
    await expect(await readerPdfTool(page, 'PDF attachments')).toHaveAttribute('aria-disabled', 'true');
  } finally { await page.close(); }
});

async function saveSignedOriginal(page, path) {
  await button(sheet(page), 'Close dialog').click();
  return save(page, button(page, 'Download this PDF'), path);
}
