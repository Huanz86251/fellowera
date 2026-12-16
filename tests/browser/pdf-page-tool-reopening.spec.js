import { expect, test } from '@playwright/test';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { downloadSelectedPagesLabel, pageCropTitle } from '../../src/pdf/tool-catalog.js';
import { editablePdf } from '../pdf-fixture.mjs';
import { variedMarginPdf } from '../pdf-page-crop-fixture.mjs';
import { originalTextPdf } from '../pdf-replacement-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const loadPdf = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

async function translation(locale) {
  const messages = locale === 'en' ? {} : JSON.parse(await readFile(
    new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8',
  )).messages;
  return (key) => messages[key] ?? key;
}

async function choose(page, control, files) {
  const selected = page.waitForEvent('filechooser');
  await control.click();
  await (await selected).setFiles(files);
}

async function start(page, guide, locale, t, file) {
  await page.goto(toolHref(guide, locale));
  const url = page.url();
  await choose(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), file);
  return url;
}

function trackDelivery(page, baseURL) {
  const outside = unexpectedPdfRequests(page, baseURL);
  const downloads = [];
  page.on('download', (event) => downloads.push(event.suggestedFilename()));
  return (count) => {
    expect(outside).toEqual([]);
    expect(downloads).toHaveLength(count);
  };
}

async function deliver(page, control, path) {
  const pending = page.waitForEvent('download');
  await control.click();
  const download = await pending;
  await download.saveAs(path);
  return readFile(path);
}

test('reopens the German Crop guide for the chosen replacement PDF', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const t = await translation('de');
  const verifyDelivery = trackDelivery(page, baseURL);
  const guide = await start(page, 'crop-pdf', 'de', t, upload('Earlier margins.pdf', await originalTextPdf()));
  const crop = dialog(page, t(pageCropTitle[1]));
  const scope = crop.getByRole('combobox', { name: t('Pages to crop'), exact: true });
  await expect(scope).toBeVisible({ timeout: 30_000 });
  await expect(crop.locator('.delivery-filename')).toHaveText('Earlier margins.pdf');
  await scope.selectOption('current');
  await button(crop, t('Close')).click();
  await expect(crop).toHaveCount(0);

  const source = await variedMarginPdf();
  await choose(page, button(page, t('Open file')), upload('Replacement margins.pdf', source));
  await expect(crop.locator('.delivery-filename')).toHaveText('Replacement margins.pdf', { timeout: 30_000 });
  await expect(scope).toHaveValue('all');
  await expect(page).toHaveURL(guide);
  await scope.selectOption('range');
  await crop.getByRole('textbox', { name: t('Crop page range'), exact: true }).fill('1');
  const left = crop.getByRole('spinbutton', { name: t('Left'), exact: true });
  await left.fill('12');
  await expect(left).toHaveAttribute('aria-valuenow', '12');
  await button(crop, t('Preview cropped pages')).click();
  await expect(crop.getByRole('region', { name: t('Review cropped pages'), exact: true })).toBeVisible();

  const saved = await deliver(page, button(crop, t('Download cropped PDF')), evidence.outputPath('crop-replacement-cropped.pdf'));
  await writeFile(evidence.outputPath('crop-replacement-source.pdf'), source);
  const [before, after] = await Promise.all([loadPdf(source), loadPdf(saved)]);
  expect(after.getPageCount()).toBe(5);
  const cropped = after.getPage(0).getCropBox();
  expect(cropped.x).toBeCloseTo(12 * 72 / 25.4, 6);
  expect(cropped.x + cropped.width).toBeCloseTo(before.getPage(0).getCropBox().width, 6);
  expect(after.getPages().slice(1).map((item) => item.getCropBox()))
    .toEqual(before.getPages().slice(1).map((item) => item.getCropBox()));
  expect(after.getForm().getTextField('Dispatch reference').getText()).toBe('000362');
  verifyDelivery(1);
});

test('reopens the Arabic Extract guide and delivers pages from the replacement in typed order', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const t = await translation('ar');
  const verifyDelivery = trackDelivery(page, baseURL);
  const guide = await start(page, 'extract-pdf-pages', 'ar', t, upload('Earlier selection.pdf', await editablePdf()));
  const extract = dialog(page, t('Extract page range'));
  const range = extract.getByRole('textbox', { name: t('Pages to extract'), exact: true });
  await expect(range).toBeVisible({ timeout: 30_000 });
  await range.fill('2');
  await button(extract, t('Cancel')).click();
  await expect(extract).toHaveCount(0);

  const source = await originalTextPdf();
  await choose(page, button(page, t('Open file')), upload('Replacement selection.pdf', source));
  await expect(page.locator('.document-ident h1')).toHaveText('Replacement selection');
  await expect(extract).toBeVisible({ timeout: 30_000 });
  await expect(extract).toHaveAttribute('dir', 'rtl');
  await expect(range).toBeFocused();
  await expect(range).toHaveValue('1');
  await expect(button(extract, t('One PDF'))).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(guide);
  await range.fill('٢،١');

  const saved = await deliver(page, button(extract, t(downloadSelectedPagesLabel[1])), evidence.outputPath('extract-replacement-pages.pdf'));
  await writeFile(evidence.outputPath('extract-replacement-source.pdf'), source);
  const after = await loadPdf(saved);
  expect(after.getPages().map((item) => [item.getWidth(), item.getRotation().angle])).toEqual([[500, 90], [600, 0]]);
  expect(after.getForm().getTextField('Filed by').getText()).toBe('Desk A');
  verifyDelivery(1);
});

test('reopens the Split guide for a multipage replacement and preserves its input rules', async ({ page, baseURL }, evidence) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const verifyDelivery = trackDelivery(page, baseURL);
  const initial = await editablePdf();
  const source = await originalTextPdf();
  const guide = await start(page, 'split-pdf', 'en', (key) => key, upload('Earlier split.pdf', initial));
  const split = dialog(page, 'Split PDF');
  const open = button(page, 'Open file');
  await expect(split).toBeVisible({ timeout: 30_000 });
  await button(split, 'Cancel').click();
  await expect(split).toHaveCount(0);

  await choose(page, open, [upload('Combine A.pdf', initial), upload('Combine B.pdf', source)]);
  const combine = dialog(page, 'Combine PDFs');
  await expect(combine).toBeVisible({ timeout: 30_000 });
  await expect(split).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(combine).toHaveCount(0);
  await expect(page.locator('.document-ident h1')).toHaveText('Earlier split');

  const onePage = await PDFDocument.create();
  onePage.addPage([320, 440]).drawText('One local sheet');
  await choose(page, open, upload('One local sheet.pdf', await onePage.save()));
  await expect(page.locator('.document-ident h1')).toHaveText('One local sheet');
  await expect(page.getByText('Choose a PDF with at least two pages to split.', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(split).toHaveCount(0);
  verifyDelivery(0);

  await choose(page, open, upload('Replacement split.pdf', source));
  await expect(page.locator('.document-ident h1')).toHaveText('Replacement split');
  await expect(split).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(guide);
  await button(split, 'By page count').click();
  await split.getByLabel('Pages per PDF', { exact: true }).fill('1');
  await expect(split.getByRole('region', { name: 'Split preview', exact: true }).getByRole('listitem')).toHaveCount(2);
  const data = await deliver(page, button(split, 'Download ZIP'), evidence.outputPath('split-replacement.zip'));
  await writeFile(evidence.outputPath('split-replacement-source.pdf'), source);
  const archive = new ZipReader(new Uint8ArrayReader(data), { useWebWorkers: false });
  try {
    const entries = await archive.getEntries();
    expect(entries).toHaveLength(2);
    const expected = [[600, 0], [500, 90]];
    for (const [index, entry] of entries.entries()) {
      expect(entry.filename).toMatch(/\.pdf$/u);
      const member = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
      await writeFile(evidence.outputPath('split-replacement-part-' + (index + 1) + '.pdf'), member);
      const part = await loadPdf(member);
      expect(part.getPages().map((item) => [item.getWidth(), item.getRotation().angle])).toEqual([expected[index]]);
    }
  } finally {
    await archive.close();
  }
  verifyDelivery(1);
});

test('keeps a certified replacement on the Extract guide read-only', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const verifyDelivery = trackDelivery(page, baseURL);
  const guide = await start(page, 'extract-pdf-pages', 'en', (key) => key, upload('Earlier permitted source.pdf', await editablePdf()));
  const extract = dialog(page, 'Extract page range');
  await expect(extract).toBeVisible({ timeout: 30_000 });
  await button(extract, 'Cancel').click();
  await expect(extract).toHaveCount(0);

  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await choose(page, button(page, 'Open file'), upload('Certified replacement.pdf', source));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(extract).toHaveCount(0);
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  await expect(page).toHaveURL(guide);
  expect(await deliver(page, button(page, 'Download this PDF'), evidence.outputPath('certified-replacement-original.pdf'))).toEqual(source);
  verifyDelivery(1);
});
