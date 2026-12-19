import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfVersion } from '../../src/pdf/rewritable-pdf.js';
import { annotationEntries, tagValue, taggedPageObjects } from '../../src/pdf/tagged-page-objects.js';
import { linkedChaptersPdf, sizedPagesPdf, splitChaptersPdf } from '../pdf-page-extract-fixture.mjs';
import { taggedPagesPdf } from '../pdf-tagged-pages-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const extraction = (page) => page.getByRole('dialog', { name: 'Extract page range', exact: true });
const pageTagWorker = (url) => /tagged-pages\.worker(?:-|\.)/.test(url.pathname);
const requested = (name) => `Download requested for ${name}. Check your browser downloads.`;

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Chapter review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function openRange(page) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('extract pages');
  await page.getByRole('option', { name: /^Extract pages/ }).click();
  const dialog = extraction(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function download(page, action) {
  const pending = page.waitForEvent('download');
  await action.click();
  return readFile(await (await pending).path());
}

async function closeRequested(dialog, filename) {
  await expect(dialog.getByRole('status')).toContainText(requested(filename));
  await button(dialog, 'Close').click();
  await expect(dialog).not.toBeVisible();
}

async function zipMembers(page, dialog, { filename = 'Chapter review-pages.zip', submit = () => button(dialog, 'Download ZIP').click(), inspect } = {}) {
  const pending = page.waitForEvent('download');
  await submit();
  const file = await pending;
  expect(file.suggestedFilename()).toBe(filename);
  const reader = new ZipReader(new BlobReader(new Blob([await readFile(await file.path())])), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    const files = new Map();
    for (const entry of entries) {
      const bytes = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
      inspect?.(entry.filename, bytes.byteLength);
      files.set(entry.filename, await PDFDocument.load(bytes));
    }
    return files;
  } finally { await reader.close(); }
}

test('extracts reversed tagged pages through the reader tool and leaves the original open', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const original = await taggedPagesPdf('Reading', { pageCount: 3, language: 'zh-TW' });
  original.set(new TextEncoder().encode('%PDF-2.0'));
  await open(page, original);
  const dialog = await openRange(page);
  const range = dialog.getByLabel('Pages to extract', { exact: true });
  await expect(range).toBeFocused();
  await range.fill('３，１');
  await expect(dialog).toContainText('Page order · 3 → 1');
  await expect(dialog.getByRole('checkbox', { name: 'Keep reading structure' })).toBeChecked();
  const bytes = await download(page, button(dialog, 'Download selected pages'));
  await closeRequested(dialog, 'Chapter review-pages.pdf');
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(2);
  expect(pdfVersion(pdf)).toBe(2);
  expect(tagValue(pdf.catalog, 'Lang').decodeText()).toBe('zh-TW');
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  const part = tagValue(tagValue(root, 'K'), 'K').lookup(0);
  for (const [index, section] of tagValue(part, 'K').asArray().entries()) {
    const heading = tagValue(pdf.context.lookup(section), 'K').lookup(0);
    expect(tagValue(heading, 'K').lookup(0).get(PDFName.of('Pg'))).toBe(pdf.getPage(index).ref);
  }
  await button(page, 'Back to reading').click();
  await expect(page.getByText('Page 1 of 3', { exact: true })).toBeVisible();
});

test('extracts selected pages in the complete pasted range', async ({ page, baseURL }, proof) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const source = await PDFDocument.create();
  const date = new Date('2026-07-08T12:00:00.000Z');
  source.setCreationDate(date);
  source.setModificationDate(date);
  source.setTitle('Survey log');
  for (let number = 1; number <= 12; number++) {
    const leaf = source.addPage([430, 320]);
    leaf.drawText('SURVEY-' + String(number).padStart(2, '0'), { x: 47, y: 214, size: 24 });
    leaf.drawText(number === 12 ? 'East gauge reference 4078' : 'Inspection record', { x: 47, y: 160, size: 14 });
    if (number === 2) {
      leaf.setCropBox(21, 29, 385, 268);
      leaf.setRotation(degrees(90));
    }
  }
  const original = await source.save({ useObjectStreams: false });
  await writeFile(proof.outputPath('source.pdf'), original);
  await open(page, original);
  const dialog = await openRange(page);
  const range = dialog.getByLabel('Pages to extract', { exact: true });
  const submit = button(dialog, 'Download selected pages');
  await expect(range).toBeFocused();
  await range.fill('2,1,13');
  await expect(submit).toBeDisabled();
  await expect(dialog.getByText('Enter page numbers from 1 to 12.', { exact: true })).toBeVisible();

  const requestedRange = '2,1,'.repeat(49) + '1, 12';
  await range.press('ControlOrMeta+a');
  await page.evaluate((value) => navigator.clipboard.writeText(value), requestedRange);
  await page.keyboard.press('ControlOrMeta+v');
  const enteredRange = await range.inputValue();
  const order = await dialog.getByText(/^Page order · /u).textContent();
  const bytes = await download(page, submit);
  await writeFile(proof.outputPath('extracted.pdf'), bytes);
  await closeRequested(dialog, 'Chapter review-pages.pdf');
  await button(page, 'Back to reading').click();
  await expect(button(page, 'Open page jump')).toHaveAttribute('data-page-count', '1 / 12');
  const unchanged = await download(page, button(page, 'Download this PDF'));
  await writeFile(proof.outputPath('downloaded-source.pdf'), unchanged);
  expect(unchanged).toEqual(Buffer.from(original));

  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(pdf.getPage(0).getRotation().angle).toBe(90);
  expect(pdf.getPage(0).getCropBox()).toEqual({ x: 21, y: 29, width: 385, height: 268 });
  const reading = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  let labels;
  try {
    const viewer = await reading.promise;
    labels = await Promise.all(Array.from({ length: viewer.numPages }, async (_, index) => {
      const content = await (await viewer.getPage(index + 1)).getTextContent();
      return content.items.map(({ str }) => str).join(' ').match(/\bSURVEY-\d{2}\b/u)?.[0];
    }));
  } finally { await reading.destroy(); }
  await writeFile(proof.outputPath('range-trace.json'), JSON.stringify({ requestedLength: requestedRange.length,
    enteredLength: enteredRange.length, enteredSuffix: enteredRange.slice(-5), order, labels }, null, 2) + '\n');

  expect.soft(enteredRange).toBe(requestedRange);
  expect.soft(order).toBe('Page order · 2 → 1 → 12');
  expect(labels).toEqual(['SURVEY-02', 'SURVEY-01', 'SURVEY-12']);
});

test('extracts matching bookmarks, internal links and the latest fillable field values', async ({ page }) => {
  await open(page, await linkedChaptersPdf());
  await button(page, 'Edit PDF').click();
  await button(page, 'Forms').click();
  await page.getByLabel('Customer number', { exact: true }).fill('REF-000091');
  const dialog = await openRange(page);
  await dialog.getByLabel('Pages to extract', { exact: true }).fill('5,2,1');
  const bytes = await download(page, button(dialog, 'Download selected pages'));
  await expect(dialog.getByRole('status')).toContainText('1 page link is inactive in the copy.');
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(3);
  expect(pdf.getForm().getTextField('Customer number').getText()).toBe('REF-000091');
  expect(pdf.getForm().getFields().map((field) => field.getName()).sort()).toEqual(['Customer number', 'Project name']);
  const copiedPages = pdf.context.enumerateIndirectObjects().filter(([, object]) => tagValue(object, 'Type') === PDFName.of('Page'));
  expect(copiedPages).toHaveLength(3);
  const links = new Map(annotationEntries(pdf.getPage(0)).map(({ dict }) => [tagValue(dict, 'Contents')?.decodeText(), dict]));
  expect(tagValue(links.get('Retained direct link'), 'Dest').get(0)).toBe(pdf.getPage(2).ref);
  expect(tagValue(links.get('Retained named action'), 'Dest').get(0)).toBe(pdf.getPage(1).ref);
  expect(tagValue(links.get('Retained legacy named link'), 'Dest').get(0)).toBe(pdf.getPage(2).ref);
  expect(tagValue(links.get('Omitted direct page'), 'Dest')).toBeUndefined();
  const task = getDocument({ data: new Uint8Array(bytes) });
  const viewer = await task.promise;
  try {
    const outline = await viewer.getOutline();
    expect(outline.map(({ title }) => title)).toEqual(['Field guide', 'Source documentation', 'Legacy checks']);
    expect(outline[0].items.map(({ title }) => title)).toEqual(['Quick checks', '交付记录']);
    expect(await viewer.getPageIndex(outline[0].dest[0])).toBe(2);
    expect(await viewer.getPageIndex(outline[0].items[0].dest[0])).toBe(1);
    expect(outline[0].items[0].dest.slice(1)).toEqual([{ name: 'XYZ' }, 40, 200, 2]);
    expect(await viewer.getPageIndex(outline[0].items[1].dest[0])).toBe(0);
    expect(await viewer.getPageIndex(outline[2].dest[0])).toBe(2);
    expect(outline[2].dest[1]).toEqual({ name: 'Fit' });
  } finally { await task.destroy(); }
});

test('keeps the organizer selection and focus after a pages-only extraction retry', async ({ page }) => {
  await open(page, await taggedPagesPdf('Broken', { broken: true }));
  await button(page, 'Edit PDF').click();
  await button(page, 'Organize pages').click();
  await button(page.getByRole('region', { name: 'Organize pages', exact: true }), 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Download selected').click();
  const dialog = extraction(page);
  await expect(dialog.getByRole('alert')).toContainText('The reading structure could not be verified');
  await expect(dialog).toContainText('Page order · 1');
  await dialog.getByRole('checkbox', { name: 'Keep reading structure' }).uncheck();
  const bytes = await download(page, button(dialog, 'Download selected pages'));
  await closeRequested(dialog, 'Chapter review-page-1.pdf');
  await expect(overview.getByText('1 of 2 pages selected')).toBeVisible();
  await expect(button(overview, 'Download selected')).toBeFocused();
  await expect(overview.getByRole('status')).toContainText(requested('Chapter review-page-1.pdf'));
  const pdf = await PDFDocument.load(bytes);
  expect(tagValue(pdf.catalog, 'StructTreeRoot')).toBeUndefined();
  for (const dict of taggedPageObjects(pdf.getPage(0))) expect(dict.has(PDFName.of('StructParents'))).toBe(false);
});

test('cancels extraction preparation and starts again without closing the source', async ({ page }) => {
  await open(page, await taggedPagesPdf('Reading'));
  let paused;
  const waiting = new Promise((resolve) => { paused = resolve; });
  await page.route(pageTagWorker, (route) => { paused(route); }, { times: 1 });
  let dialog = await openRange(page);
  const downloads = [];
  page.on('download', (event) => downloads.push(event));
  await button(dialog, 'Download selected pages').click();
  const pending = await waiting;
  await button(dialog, 'Cancel').click();
  await pending.abort().catch(() => {});
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => page.workers().filter((entry) => pageTagWorker(new URL(entry.url()))).length).toBe(0);
  expect(downloads).toHaveLength(0);
  dialog = await openRange(page);
  expect((await PDFDocument.load(await download(page, button(dialog, 'Download selected pages')))).getPageCount()).toBe(1);
});

test('stops a partial archive, keeps the ordered selection and retries with accessible single-page PDFs', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    let copies = 0;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.action === 'extract-open' && ++copies === 2) return;
      return post.call(this, message, ...args);
    };
  });
  await open(page, await taggedPagesPdf('Reading', { pageCount: 3, language: 'zh-TW' }));
  const dialog = await openRange(page);
  const range = dialog.getByLabel('Pages to extract', { exact: true });
  await range.fill('3,1');
  await button(dialog, 'Separate PDFs (ZIP)').click();
  const downloads = [];
  page.on('download', (event) => downloads.push(event));
  await button(dialog, 'Download ZIP').click();
  await expect(dialog.getByRole('status')).toContainText('Packed 1 of 2 pages');
  const workers = () => page.workers().filter((entry) => pageTagWorker(new URL(entry.url())));
  expect(workers()).toHaveLength(1);
  await button(dialog, 'Stop and keep selection').click();
  await expect(button(dialog, 'Download ZIP')).toBeEnabled();
  await expect(button(dialog, 'Download ZIP')).toBeFocused();
  await expect(range).toHaveValue('3,1');
  await expect(button(dialog, 'Separate PDFs (ZIP)')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => workers().length).toBe(0);
  expect(downloads).toHaveLength(0);
  const files = await zipMembers(page, dialog);
  expect([...files.keys()]).toEqual(['Chapter review-page-3.pdf', 'Chapter review-page-1.pdf']);
  for (const [index, pdf] of [...files.values()].entries()) {
    expect(pdf.getPageCount()).toBe(1);
    expect(tagValue(pdf.catalog, 'Lang').decodeText()).toBe('zh-TW');
    const root = tagValue(pdf.catalog, 'StructTreeRoot');
    const part = tagValue(tagValue(root, 'K'), 'K').lookup(0);
    const heading = tagValue(tagValue(part, 'K').lookup(0), 'K').lookup(0);
    expect(tagValue(heading, 'ID').decodeText()).toBe(`heading-${[3, 1][index]}`);
    expect(tagValue(heading, 'K').lookup(0).get(PDFName.of('Pg'))).toBe(pdf.getPage(0).ref);
  }
  expect(downloads).toHaveLength(1);
  await expect.poll(() => workers().length).toBe(0);
  await closeRequested(dialog, 'Chapter review-pages.zip');
  await button(page, 'Back to reading').click();
  await expect(page.getByText('Page 1 of 3', { exact: true })).toBeVisible();
});

test('packs the organizer selection and keeps only the fields, links and bookmarks available in each file', async ({ page }) => {
  await open(page, await linkedChaptersPdf());
  await button(page, 'Edit PDF').click();
  await button(page, 'Forms').click();
  await page.getByLabel('Customer number', { exact: true }).fill('REF-000091');
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('organize pages');
  await page.getByRole('option', { name: /^Organize pages/ }).click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await overview.getByLabel('Page range to select', { exact: true }).fill('2,5');
  await button(overview, 'Select range').click();
  const pack = button(overview, 'Pack as ZIP');
  await pack.click();
  const dialog = extraction(page);
  await expect(dialog).toContainText('Page order · 2 → 5');
  const files = await zipMembers(page, dialog);
  expect([...files.keys()]).toEqual(['Chapter review-page-2.pdf', 'Chapter review-page-5.pdf']);
  await closeRequested(dialog, 'Chapter review-pages.zip');
  await expect(overview.getByText('2 of 8 pages selected')).toBeVisible();
  await expect(pack).toBeFocused();
  await expect(overview.getByText(/5 page links are inactive in the separate PDFs/)).toBeVisible();
  const [fieldPage, linkPage] = [...files.values()];
  expect(fieldPage.getForm().getTextField('Customer number').getText()).toBe('REF-000091');
  expect(fieldPage.getForm().getFields().map((field) => field.getName())).toEqual(['Customer number']);
  expect(linkPage.getForm().getFields()).toHaveLength(0);
  const dictName = PDFName.of;
  for (const pdf of files.values()) {
    const pages = pdf.context.enumerateIndirectObjects().filter(([, object]) => tagValue(object, 'Type') === dictName('Page'));
    expect(pages).toHaveLength(1);
    const leaf = tagValue(tagValue(tagValue(pdf.catalog, 'Outlines'), 'First'), 'First');
    expect(tagValue(leaf, 'Dest').get(0)).toBe(pdf.getPage(0).ref);
  }
  const links = new Map(annotationEntries(linkPage.getPage(0)).map(({ dict }) => [tagValue(dict, 'Contents')?.decodeText(), dict]));
  const self = tagValue(links.get('Same-page details'), 'Dest');
  expect(self.get(0)).toBe(linkPage.getPage(0).ref);
  expect(self.get(1)).toBe(dictName('FitV'));
  expect(tagValue(links.get('Retained direct link'), 'Dest')).toBeUndefined();
  expect(tagValue(links.get('Retained named action'), 'A')).toBeUndefined();
  expect(tagValue(tagValue(links.get('Safe external link'), 'A'), 'URI').decodeText()).toBe('https://example.com/guide');
});

test('previews a paged split plan and downloads all fixed page groups from the reader', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await taggedPagesPdf('Reading', { pageCount: 8 }));
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('pages per file');
  await page.getByRole('option', { name: /^Split PDF/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Split PDF', exact: true });
  const count = dialog.getByLabel('Pages per PDF', { exact: true });
  await expect(count).toBeFocused();
  await count.fill('0');
  await expect(button(dialog, 'Download ZIP')).toBeDisabled();
  await count.fill('1');
  const preview = dialog.getByRole('region', { name: 'Split preview' });
  await expect(preview.getByRole('listitem')).toHaveCount(6);
  await button(preview, 'Next files page').click();
  await expect(preview.getByRole('listitem')).toHaveCount(2);
  await expect(preview).toContainText('Chapter review-page-7.pdf');
  await count.fill('３');
  await expect(preview).toContainText('Pages 1–3');
  await expect(preview).toContainText('Pages 7–8');
  const files = await zipMembers(page, dialog, { filename: 'Chapter review-split.zip', submit: () => count.press('Enter') });
  expect([...files.keys()]).toEqual(['Chapter review-pages-1-3.pdf', 'Chapter review-pages-4-6.pdf', 'Chapter review-pages-7-8.pdf']);
  expect([...files.values()].map((pdf) => pdf.getPageCount())).toEqual([3, 3, 2]);
  for (const pdf of files.values()) expect(tagValue(pdf.catalog, 'StructTreeRoot')).toBeDefined();
  await closeRequested(dialog, 'Chapter review-split.zip');
  await button(page, 'Back to reading').click();
  await expect(page.getByText('Page 1 of 8', { exact: true })).toBeVisible();
});

test('splits the whole document by local chapter destinations and keeps the organizer selection', async ({ page }) => {
  await open(page, await splitChaptersPdf());
  await button(page, 'Edit PDF').click();
  await button(page, 'Forms').click();
  await page.getByLabel('Customer number', { exact: true }).fill('REF-006214');
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('organize pages');
  await page.getByRole('option', { name: /^Organize pages/ }).click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  const split = button(overview, 'Split document');
  await split.click();
  const dialog = page.getByRole('dialog', { name: 'Split PDF', exact: true });
  await expect(button(dialog, 'By top-level bookmarks')).toHaveAttribute('aria-pressed', 'true');
  const preview = dialog.getByRole('region', { name: 'Split preview' });
  await expect(preview).toContainText('Pages 5–8');
  await expect(preview).toContainText('01 Opening pages.pdf');
  const files = await zipMembers(page, dialog, { filename: 'Chapter review-split.zip' });
  expect([...files.keys()]).toEqual(['01 Opening pages.pdf', '02 Review_ 北区.pdf', '03 Review_ 北区.pdf']);
  await closeRequested(dialog, 'Chapter review-split.zip');
  await expect(overview.getByText('1 of 8 pages selected')).toBeVisible();
  await expect(split).toBeFocused();
  const [opening, chapter, last] = [...files.values()];
  expect([opening.getPageCount(), chapter.getPageCount(), last.getPageCount()]).toEqual([1, 3, 4]);
  expect(chapter.getForm().getTextField('Customer number').getText()).toBe('REF-006214');
  expect(last.getForm().getFields().map((field) => field.getName())).toEqual(['Omitted record']);
  const annotation = new Map(annotationEntries(last.getPage(0)).map(({ dict }) => [tagValue(dict, 'Contents')?.decodeText(), dict]));
  expect(tagValue(annotation.get('Omitted direct page'), 'Dest').get(0)).toBe(last.getPage(3).ref);
  expect(tagValue(annotation.get('Retained legacy named link'), 'Dest').get(0)).toBe(last.getPage(0).ref);
  expect(tagValue(annotation.get('Retained named link'), 'Dest')).toBeUndefined();
  expect(tagValue(annotation.get('Retained direct link'), 'Dest')).toBeUndefined();
});

async function openSplit(page, query) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill(query);
  await page.getByRole('option', { name: /^Split PDF/ }).click();
  return page.getByRole('dialog', { name: 'Split PDF', exact: true });
}

test('sets and edits cut points from real paged thumbnails and a typed range on a narrow display', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await open(page, await taggedPagesPdf('Reading', { pageCount: 8 }));
  const dialog = await openSplit(page, 'cut points');
  await button(dialog, 'Choose cut points').click();
  const cuts = dialog.getByRole('region', { name: 'Cut points' });
  await expect(button(cuts, 'Cut after page 1').locator('img')).toBeVisible();
  await button(cuts, 'Cut after page 1').click();
  await cuts.getByRole('button', { name: /^Next / }).click();
  await button(cuts, 'Cut after page 7').click();
  const input = cuts.getByRole('textbox', { name: 'Cut after pages' });
  await expect(input).toHaveValue('1, 7');
  await input.fill('8');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(button(dialog, 'Download ZIP')).toBeDisabled();
  await input.fill('７，１，３，３');
  const preview = dialog.getByRole('region', { name: 'Split preview' });
  await expect(preview).toContainText('Pages 4–7');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  const filename = 'Chapter review-split.zip';
  await page.evaluate((name) => {
    document.addEventListener('click', function blockOnce(event) {
      if (event.target instanceof HTMLAnchorElement && event.target.download === name) {
        event.preventDefault();
        document.removeEventListener('click', blockOnce, true);
      }
    }, true);
  }, filename);
  const downloads = [];
  page.on('download', (event) => downloads.push(event));
  const submit = button(dialog, 'Download ZIP');
  await submit.click();
  await expect(dialog.getByRole('status')).toContainText(requested(filename));
  await expect(input).toHaveValue('７，１，３，３');
  await expect(preview).toContainText('Pages 4–7');
  await expect(submit).toBeEnabled();
  expect(downloads).toHaveLength(0);
  const files = await zipMembers(page, dialog, { filename });
  expect([...files.keys()]).toEqual(['Chapter review-page-1.pdf', 'Chapter review-pages-2-3.pdf', 'Chapter review-pages-4-7.pdf', 'Chapter review-page-8.pdf']);
  expect([...files.values()].map((pdf) => pdf.getPageCount())).toEqual([1, 2, 4, 1]);
  await closeRequested(dialog, filename);
});

test('reports a later oversized page, prepares an exact fitting archive, and reuses it for download', async ({ page }) => {
  await open(page, await sizedPagesPdf());
  const dialog = await openSplit(page, 'split by file size');
  await button(dialog, 'By file size').click();
  const limit = dialog.getByRole('textbox', { name: 'Maximum size per PDF' });
  const units = dialog.getByRole('combobox', { name: 'Unit' });
  await expect(units).toHaveValue('MB');
  await units.selectOption('B');
  await limit.fill('20000');
  const downloads = [], extractionWorkers = [];
  page.on('download', (event) => downloads.push(event));
  page.on('worker', (worker) => { if (pageTagWorker(new URL(worker.url()))) extractionWorkers.push(worker); });
  await button(dialog, 'Prepare ZIP').click();
  await expect(dialog.getByRole('alert')).toContainText('Page 3 alone needs');
  expect(downloads).toHaveLength(0);
  await dialog.getByRole('button', { name: /^Use [\d,]+ bytes$/ }).click();
  const cap = Number(await limit.inputValue());
  expect(cap).toBeGreaterThan(20000);
  await expect(limit).toBeFocused();
  await button(dialog, 'Prepare ZIP').click();
  const preview = dialog.getByRole('region', { name: 'Split preview' });
  await expect(preview).toBeVisible();
  expect(downloads).toHaveLength(0);
  await dialog.getByRole('checkbox', { name: 'Keep matching bookmarks' }).uncheck();
  await expect(preview).not.toBeVisible();
  await button(dialog, 'Prepare ZIP').click();
  await expect(preview).toBeVisible();
  const measured = await preview.locator('li').evaluateAll((rows) => rows.map((row) => [
    row.firstElementChild.title, Number(row.querySelector('small[title]').title.replace(/\D/g, '')),
  ]));
  const active = extractionWorkers.length, actual = [];
  const files = await zipMembers(page, dialog, { filename: 'Chapter review-split.zip', inspect: (name, size) => actual.push([name, size]) });
  expect(actual).toEqual(measured);
  expect(actual.every(([, size]) => size <= cap)).toBe(true);
  expect([...files.values()].reduce((count, pdf) => count + pdf.getPageCount(), 0)).toBe(4);
  await expect(dialog.getByRole('status')).toContainText(requested('Chapter review-split.zip'));
  const first = await readFile(await downloads[0].path());
  expect(await download(page, button(dialog, 'Download ZIP'))).toEqual(first);
  expect(extractionWorkers).toHaveLength(active);
  expect(downloads).toHaveLength(2);
});

test('extracts pasted page cells in their original order without expanding a negative row', async ({ page, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const source = await PDFDocument.create();
  for (let i = 1; i <= 6; i++) {
    const sheet = source.addPage([320 + 10 * i, 500]);
    sheet.drawText('Quay ' + i, { x: 45, y: 360, size: 18 });
  }
  await open(page, await source.save());
  const dialog = await openRange(page);
  const field = dialog.getByLabel('Pages to extract', { exact: true });
  const submit = button(dialog, 'Download selected pages');
  await field.press('ControlOrMeta+a');
  await page.evaluate(() => navigator.clipboard.writeText('2\n-5'));
  await field.press('ControlOrMeta+v');
  await expect(field).toHaveValue('2,-5');
  await expect(submit).toBeDisabled();
  await expect(dialog.getByText('Enter page numbers from 1 to 6.', { exact: true })).toBeVisible();
  await field.press('ControlOrMeta+a');
  await page.evaluate(() => navigator.clipboard.writeText('6\r\n2\t4'));
  await field.press('ControlOrMeta+v');
  await expect(field).toHaveValue('6,2,4');
  await expect(dialog.getByText('Page order · 6 → 2 → 4')).toBeVisible();
  const copy = await PDFDocument.load(await download(page, submit));
  expect(copy.getPages().map(leaf => leaf.getWidth())).toEqual([380, 340, 360]);
});
