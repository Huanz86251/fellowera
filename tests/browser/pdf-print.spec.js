import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { editablePdf, fillableWorkOrderPdf } from '../pdf-fixture.mjs';

// The Chromium headless shell does not include the native PDF viewer.
test.use({ channel: 'chromium' });

const button = (root, name) => root.getByRole('button', { name, exact: true });
const printHelp = (page) => page.getByRole('complementary', { name: 'PDF printing', exact: true });
const printFrame = (page) => page.locator('iframe.native-print-frame');

async function trackPdfUrls(page, viewerEnabled = true) {
  await page.addInitScript((enabled) => {
    if (window !== window.top) return;
    Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', { configurable: true, get: () => enabled });
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    const files = new Map();
    URL.createObjectURL = (value) => {
      const url = create(value);
      if (value.type === 'application/pdf') files.set(url, value);
      return url;
    };
    URL.revokeObjectURL = (url) => { files.delete(url); revoke(url); };
    globalThis.testPdfUrls = files;
    globalThis.testPrintCalls = [];
    window.print = () => globalThis.testPrintCalls.push('workspace');
    document.addEventListener('load', (event) => {
      const frame = event.target;
      if (!frame.matches?.('iframe.native-print-frame')) return;
      try {
        const viewer = frame.contentWindow;
        if (viewer.document.contentType === 'application/pdf') viewer.print = () => globalThis.testPrintCalls.push(frame.src);
      } catch (issue) {
        if (issue.name !== 'SecurityError') throw issue;
      }
    }, true);
  }, viewerEnabled);
}

async function open(page, data, name) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(data) });
}

async function pdfAt(page, url) {
  return Uint8Array.from(await page.evaluate(async (key) =>
    [...new Uint8Array(await globalThis.testPdfUrls.get(key).arrayBuffer())], url));
}

test('hands the original PDF to the browser with one click and can print again without a modal', async ({ page }) => {
  await trackPdfUrls(page);
  const document = await PDFDocument.load(await editablePdf());
  const urlInPage = 'https://example.org/print-guide';
  const link = document.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [24, 343, 176, 366],
    A: { S: 'URI', URI: PDFString.of(urlInPage) } });
  document.getPage(0).node.addAnnot(document.context.register(link));
  const original = await document.save();
  const outside = [];
  const origin = new URL(test.info().project.use.baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, original, 'local-print.pdf');
  await expect(page.locator('a.pdf-link-overlay')).toHaveAttribute('href', urlInPage);
  await button(page, 'Print PDF').click();
  const frame = printFrame(page);
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const url = await frame.getAttribute('src');
  expect(await pdfAt(page, url)).toEqual(original);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button(printHelp(page), 'Download PDF')).toBeVisible();
  await expect.poll(() => page.evaluate(() => globalThis.testPrintCalls)).toEqual([url]);

  await page.keyboard.press('Control+p');
  await expect(frame).not.toHaveAttribute('src', url);
  const retryUrl = await frame.getAttribute('src');
  await expect.poll(() => page.evaluate(() => globalThis.testPrintCalls)).toEqual([url, retryUrl]);
  await expect.poll(() => page.evaluate((key) => globalThis.testPdfUrls.has(key), url)).toBe(false);
  await frame.evaluate((element) => element.contentWindow.dispatchEvent(new Event('afterprint')));
  await expect(frame).toHaveCount(0);
  await expect.poll(() => page.evaluate((key) => globalThis.testPdfUrls.has(key), retryUrl)).toBe(false);
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('dismisses requested print help before leaving expanded reading and restores keyboard focus', async ({ page }) => {
  await trackPdfUrls(page);
  await open(page, await editablePdf(), 'keyboard-print.pdf');
  const expand = button(page, 'Expand reading area');
  const exit = button(page, 'Exit expanded reading');
  const frame = printFrame(page);
  const help = printHelp(page);
  await expand.press('Enter');
  await expect(exit).toBeFocused();
  await page.keyboard.press('Control+p');
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const url = await frame.getAttribute('src');
  await expect.poll(() => page.evaluate(() => globalThis.testPrintCalls)).toEqual([url]);
  const dismiss = button(help, 'Dismiss print help');
  await expect(button(help, 'Download PDF')).toBeVisible();

  await dismiss.press('Escape');
  await expect(help).toHaveCount(0);
  await expect(frame).toHaveCount(0);
  await expect.poll(() => page.evaluate((key) => globalThis.testPdfUrls.has(key), url)).toBe(false);
  await expect(exit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(expand).toBeFocused();
});

test('prints the working copy with the current native PDF edits', async ({ page }) => {
  await trackPdfUrls(page);
  await open(page, await editablePdf(), 'edited-print.pdf');
  await button(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible({ timeout: 16_000 });
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Current printed edit');
  await button(page, 'Place in the middle').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: 'Current printed edit' })).toBeVisible();
  await page.keyboard.press('Control+p');
  const frame = printFrame(page);
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const url = await frame.getAttribute('src');
  const result = await PDFDocument.load(await pdfAt(page, url));
  const notes = result.getPage(0).node.Annots().asArray().map((ref) => result.context.lookup(ref));
  expect(notes.some((note) => note.lookup(PDFName.of('Contents'))?.decodeText?.() === 'Current printed edit')).toBe(true);
  expect(result.getForm().getTextField('Project name').getText()).toBe('Old value');
  await button(printHelp(page), 'Dismiss print help').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: 'Current printed edit' })).toBeVisible();
});

test('hands pending on-page form values to the native print preview', async ({ page }) => {
  await trackPdfUrls(page);
  await open(page, await fillableWorkOrderPdf(), 'filled-print.pdf');
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const applicant = fields.getByLabel('Applicant', { exact: true });
  await applicant.fill('Latest print value');
  await page.keyboard.press('Control+p');
  const frame = printFrame(page);
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const url = await frame.getAttribute('src');
  const result = await PDFDocument.load(await pdfAt(page, url));
  expect(result.getForm().getTextField('Applicant').getText()).toBe('Latest print value');
  expect(result.getForm().getTextField('Case identifier').getText()).toBe('AUTO-017');
  const dismiss = button(printHelp(page), 'Dismiss print help');
  await dismiss.press('Enter');
  await expect(applicant).toHaveValue('Latest print value');
  await expect(applicant).toBeFocused();

  await applicant.fill('Next value from the toolbar');
  const print = button(page, 'Print PDF');
  await print.press('Enter');
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const toolbar = await PDFDocument.load(await pdfAt(page, await frame.getAttribute('src')));
  expect(toolbar.getForm().getTextField('Applicant').getText()).toBe('Next value from the toolbar');
  await dismiss.press('Enter');
  await expect(print).toBeFocused();
});

test('provides a native viewer for protected PDFs and a download when inline PDF viewing is unavailable', async ({ page, context }) => {
  const locked = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await trackPdfUrls(page);
  await open(page, locked, 'locked-print.pdf');
  await page.getByLabel('PDF password', { exact: true }).fill('synthetic-fixture-reader');
  await button(page, 'Unlock').click();
  await button(page, 'Print PDF').click();
  const help = printHelp(page);
  await expect(help.getByText('Open and unlock the PDF in your browser, then choose Print.')).toBeVisible();
  await expect(printFrame(page)).toHaveCount(0);
  const original = await help.getByRole('link', { name: 'Open PDF in browser', exact: true }).getAttribute('href');
  expect(Buffer.from(await pdfAt(page, original))).toEqual(locked);

  const secondary = await context.newPage();
  await trackPdfUrls(secondary, false);
  const bytes = await editablePdf();
  await open(secondary, bytes, 'fallback-print.pdf');
  const print = button(secondary, 'Print PDF');
  await print.press('Enter');
  const fallback = printHelp(secondary);
  await expect(fallback.getByRole('status')).toHaveText('If print preview did not open, download the PDF and print it from Chrome or another PDF viewer.');
  await expect(printFrame(secondary)).toHaveCount(0);
  const [download] = await Promise.all([secondary.waitForEvent('download'), button(fallback, 'Download PDF').click()]);
  expect(download.suggestedFilename()).toBe('fallback-print.pdf');
  expect(await readFile(await download.path())).toEqual(Buffer.from(bytes));
  const dismiss = button(fallback, 'Dismiss print help');
  await dismiss.press('Enter');
  await expect(fallback).toHaveCount(0);
  await expect(print).toBeFocused();

  const details = button(secondary, 'Page details');
  await details.press('Control+p');
  await dismiss.press('Enter');
  await expect(fallback).toHaveCount(0);
  await expect(details).toBeFocused();

  await print.press('Enter');
  await expect(dismiss).toBeVisible();
  await details.focus();
  await dismiss.evaluate((control) => control.click());
  await expect(fallback).toHaveCount(0);
  await expect(details).toBeFocused();
  await secondary.close();
});

test('offers the unchanged PDF for download when the host blocks the inline print frame', async ({ page }) => {
  await page.route('**/?lang=en', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "frame-src 'none'" } });
  });
  await trackPdfUrls(page);
  const original = await editablePdf();
  await open(page, original, 'blocked-print.pdf');
  await button(page, 'Print PDF').click();
  const help = printHelp(page);
  await expect(help.getByRole('status')).toContainText('print it from Chrome', { timeout: 5_000 });
  await expect(help.getByRole('link')).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(help, 'Download PDF').click()]);
  expect(download.suggestedFilename()).toBe('blocked-print.pdf');
  expect(await readFile(await download.path())).toEqual(Buffer.from(original));
  await expect(printFrame(page)).toHaveCount(0);
  expect(await page.evaluate(() => globalThis.testPrintCalls)).toEqual([]);
});
