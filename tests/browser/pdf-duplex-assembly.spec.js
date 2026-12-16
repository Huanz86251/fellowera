import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { combineFixture } from '../pdf-combine-fixture.mjs';
import { tagEntries, tagValue } from '../../src/pdf/tagged-page-objects.js';
import { cameraPhoto } from './photo-fixture.js';

const name = PDFName.of;
const button = (root, label) => root.getByRole('button', { name: label, exact: true });
const queue = (page) => page.getByRole('dialog', { name: 'Combine PDFs', exact: true });
const result = (page) => page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
const source = (dialog, label) => button(dialog, 'Review source ' + label);
const scan = (filename, bytes, mimeType = 'application/pdf') => ({ name: filename, mimeType, buffer: Buffer.from(bytes) });
const orderRows = (dialog) => dialog.locator('.page-import-alternating-order > ol > li');
const direction = (dialog) => dialog.getByRole('combobox', { name: 'Page direction', exact: true });

async function download(page, evidence, filename) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(result(page), 'Download combined PDF').click()]);
  if (process.env.STRATA_SAVE_EVIDENCE && filename) await file.saveAs(evidence.outputPath(filename));
  return readFile(await file.path());
}

function markedOrder(pdf) {
  const indexed = new Map(pdf.getPages().map(({ ref }, index) => [ref, index + 1]));
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  const pages = [];
  function visit(ref) {
    const entry = pdf.context.lookup(ref);
    if (tagValue(entry, 'Type') === name('MCR')) pages.push(indexed.get(entry.get(name('Pg'))));
    else for (const child of tagEntries(entry, 'K')) visit(child);
  }
  if (root) visit(root);
  return pages;
}

test('alternates reversed backs with an extra front, reviews a source page and preserves native order and navigation', async ({ page }, evidence) => {
  const [fronts, backs] = await Promise.all([combineFixture('Checklist', { pageCount: 4 }), combineFixture('Appendix')]);
  await page.goto('./?lang=en');
  const origins = [], local = new URL(page.url()).origin;
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== local || request.method() !== 'GET')) origins.push(request.url());
  });
  await page.getByLabel('Choose a local file').setInputFiles([scan('Fronts.pdf', fronts), scan('Backs.pdf', backs)]);
  const dialog = queue(page);
  await button(dialog, 'Alternate pages').click();
  await expect(dialog.getByText('1 page from “Fronts.pdf” will follow after another file runs out.')).toBeVisible();
  await source(dialog, 'Backs.pdf').click();
  await direction(dialog).selectOption('reverse');
  await expect(dialog.locator('.page-import-grid')).toHaveCSS('display', 'grid');
  await expect(dialog.locator('.page-import-grid .edit-page-symbol').first()).toHaveCSS('pointer-events', 'none');
  const rows = orderRows(dialog);
  await expect(rows).toHaveText([
    'Page 1Fronts.pdfSource page 1', 'Page 2Backs.pdfSource page 3', 'Page 3Fronts.pdfSource page 2',
    'Page 4Backs.pdfSource page 2', 'Page 5Fronts.pdfSource page 3', 'Page 6Backs.pdfSource page 1', 'Page 7Fronts.pdfSource page 4',
  ]);
  const fromOtherStack = rows.nth(2).getByRole('button');
  await fromOtherStack.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Source page 2', { exact: true }).and(dialog.locator('.page-import-full strong'))).toBeFocused();
  await expect(dialog.locator('.page-import-full .edit-page-symbol img')).toBeVisible();
  await button(dialog, 'Back to result order').click();
  await expect(fromOtherStack).toBeFocused();
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('duplex-fronts.pdf'), fronts);
    await writeFile(evidence.outputPath('duplex-backs.pdf'), backs);
    await page.screenshot({ path: evidence.outputPath('duplex-order.png') });
  }
  await button(dialog, 'Review combined PDF').click();
  const review = result(page);
  await expect(review.getByText('7 pages from 2 files')).toBeVisible();
  await button(review, 'Next created page').click();
  await expect(review.getByText('Backs.pdf · Source page 3')).toBeVisible();
  const bytes = await download(page, evidence, 'duplex-delivered.pdf');
  const reading = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await reading.promise;
    expect(await pdf.getPageLabels()).toEqual(['A-1', '附件-3', 'A-2', '附件-2', 'A-3', '附件-1', 'A-4']);
    const pages = await Promise.all(Array.from({ length: 7 }, async (_, i) =>
      (await (await pdf.getPage(i + 1)).getTextContent()).items.map(({ str }) => str).join(' ')));
    expect(pages.map((page) => /(?:Checklist|Appendix) page \d/u.exec(page)?.[0])).toEqual([
      'Checklist page 1', 'Appendix page 3', 'Checklist page 2', 'Appendix page 2',
      'Checklist page 3', 'Appendix page 1', 'Checklist page 4',
    ]);
  } finally { await reading.destroy(); }
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(markedOrder(pdf)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(pdf.getForm().getFields().map((field) => field.getText()).sort()).toEqual(['00041', '00073']);
  const fromCover = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
    .find((annotation) => tagValue(annotation, 'Subtype') === name('Link'));
  expect(tagValue(fromCover, 'Dest').get(0)).toBe(pdf.getPage(6).ref);
  await button(review, 'Back to files').click();
  await source(dialog, 'Backs.pdf').click();
  await expect(direction(dialog)).toHaveValue('reverse');
  await expect(rows).toHaveCount(7);
  await button(dialog, 'Cancel').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(origins).toEqual([]);
});

test('reviews three grouped stacks and a photo on touch, then retries the same planned pages after stopping', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.pauseDuplex = true;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          this.assembly = /\/tagged-pages\.worker[-.]/u.test(new URL(url, location.href).pathname);
        }
        postMessage(message, ...args) {
          if (this.assembly && window.pauseDuplex && message?.action === 'assemble') { window.duplexPaused = true; return; }
          super.postMessage(message, ...args);
        }
      };
    });
    await page.goto('./?lang=en');
    const files = await Promise.all([combineFixture('Checklist', { pageCount: 6 }), combineFixture('Appendix', { pageCount: 5 }),
      combineFixture('Last set'), cameraPhoto(page)]);
    await page.getByLabel('Choose a local file').setInputFiles([
      scan('Fronts.pdf', files[0]), scan('Backs.pdf', files[1]), scan('Last set.pdf', files[2]), scan('Receipt.png', files[3], 'image/png'),
    ]);
    const dialog = queue(page);
    await expect(source(dialog, 'Last set.pdf')).toContainText('3 of 3 selected');
    await expect(source(dialog, 'Receipt.png')).toContainText('Photo · 1 page');
    await button(dialog, 'Alternate pages').tap();
    const group = dialog.getByRole('textbox', { name: 'Pages at a time' });
    const build = button(dialog, 'Review combined PDF');
    await group.fill('0');
    await expect(group).toHaveAttribute('aria-invalid', 'true');
    await expect(build).toBeDisabled();
    await group.fill('٢');
    await expect(group).toHaveAttribute('aria-invalid', 'false');
    await source(dialog, 'Backs.pdf').tap();
    await direction(dialog).selectOption('reverse');
    await group.fill('2');
    await source(dialog, 'Last set.pdf').tap();
    await dialog.getByLabel('Source page range').fill('1, 3');
    await button(dialog, 'Select by range').tap();
    await source(dialog, 'Receipt.png').tap();
    await dialog.getByRole('combobox', { name: 'Photo placement', exact: true }).selectOption({ label: 'Before a page of Backs.pdf' });
    await dialog.getByLabel('Before source page').fill('٢');
    await expect(orderRows(dialog)).toHaveCount(8);
    await button(dialog, 'Next result pages page').tap();
    await expect(orderRows(dialog)).toHaveText([
      'Page 9Receipt.pngPhoto page 1', 'Page 10Backs.pdfSource page 2', 'Page 11Last set.pdfSource page 3',
      'Page 12Fronts.pdfSource page 5', 'Page 13Fronts.pdfSource page 6', 'Page 14Backs.pdfSource page 1',
    ]);
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('duplex-mobile.png') });
    await build.tap();
    await expect.poll(() => page.evaluate(() => window.duplexPaused === true)).toBe(true);
    const worker = page.workers().find((item) => /\/tagged-pages\.worker[-.]/u.test(new URL(item.url()).pathname));
    expect(worker).toBeTruthy();
    const closed = worker.waitForEvent('close');
    await button(dialog, 'Stop combining').tap();
    await closed;
    await expect(dialog.getByText(/Combination stopped/u)).toBeVisible();
    await expect(orderRows(dialog).first()).toContainText('Page 9');
    await page.evaluate(() => { window.pauseDuplex = false; });
    await build.tap();
    await expect(result(page).getByText('14 pages from 4 files')).toBeVisible();
    const pdf = await PDFDocument.load(await download(page, evidence, 'duplex-grouped.pdf'));
    expect(markedOrder(pdf)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14]);
    await button(result(page), 'Back to files').tap();
    await expect(dialog.getByLabel('Before source page')).toHaveValue('٢');
    await source(dialog, 'Backs.pdf').tap();
    await expect(direction(dialog)).toHaveValue('reverse');
    await expect(group).toHaveValue('2');
    await button(dialog, 'Cancel').tap();
    await expect.poll(() => page.workers().length).toBe(0);
  } finally { await context.close(); }
});

test('offers a recoverable choice when alternating would divide connected reading structure', async ({ page }, evidence) => {
  const original = await PDFDocument.load(await combineFixture('Checklist'));
  const root = tagValue(original.catalog, 'StructTreeRoot');
  const document = tagValue(root, 'K');
  const sections = tagEntries(document, 'K');
  document.set(name('ActualText'), PDFString.of('One connected source reading group'));
  expect(sections).toHaveLength(3);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles([
    scan('Fronts.pdf', await original.save()), scan('Backs.pdf', await combineFixture('Appendix')),
  ]);
  const dialog = queue(page);
  await button(dialog, 'Alternate pages').click();
  const build = button(dialog, 'Review combined PDF');
  await build.click();
  await expect(dialog.getByRole('alert')).toContainText('A connected reading structure spans alternating sections.');
  await expect(orderRows(dialog)).toHaveCount(6);
  await dialog.getByRole('checkbox', { name: 'Keep source reading structure' }).uncheck();
  await build.click();
  await expect(result(page).getByText('6 pages from 2 files')).toBeVisible();
  const pdf = await PDFDocument.load(await download(page, evidence));
  expect(pdf.catalog.has(name('StructTreeRoot'))).toBe(false);
  expect(pdf.getForm().getFields().map((field) => field.getText()).sort()).toEqual(['00041', '00073']);
});
