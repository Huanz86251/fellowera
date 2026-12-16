import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { bookletLinkRevisionFixture, bookletSourcePdf } from '../pdf-booklet-fixture.mjs';
import { editorPdfTool, readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const action = 'Create a booklet PDF';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const form = (page, name = action) => page.getByRole('dialog', { name, exact: true });
const input = (bytes, name = 'Mixed sheets.pdf') => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function download(page, trigger) {
  const [event] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  return { name: event.suggestedFilename(), bytes: await readFile(await event.path()) };
}

async function assertFits(page, dialog) {
  const bounds = await dialog.boundingBox();
  const { width } = page.viewportSize();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
}

async function assertDesktopPreview(image, downloadButton) {
  await expect(image).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => image.evaluate((item) => {
    const { width, height } = item.getBoundingClientRect();
    return item.naturalHeight ? Math.min(width, height * item.naturalWidth / item.naturalHeight) : 0;
  })).toBeGreaterThan(530);
  await expect(downloadButton).toBeInViewport({ ratio: 1 });
}

async function printedText(bytes, inspect) {
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const sides = [];
    for (let page = 1; page <= pdf.numPages; page++) sides.push((await (await pdf.getPage(page)).getTextContent()).items);
    return inspect(sides);
  } finally { await task.destroy(); }
}

test('opens the booklet guide from a local query and downloads a PDF booklet after a saved borderless link', async ({ page }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { source, linked, href } = await bookletLinkRevisionFixture();
  await page.goto('./?lang=en');
  const search = page.locator('.home-tool-search input');
  await search.fill('rearrange PDF pages for booklet printing');
  await expect(page.locator('.home-tool-results a').first()).toHaveAttribute('href', './create-pdf-booklet-en.html');
  await search.press('Enter');
  await expect(page).toHaveURL(/\/create-pdf-booklet-en\.html$/u);
  const picker = button(page.locator('.tool-landing'), 'Choose PDF');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
  await chooser.setFiles(input(source));
  const dialog = form(page);
  await button(dialog, 'Prepare booklet').click();
  const preview = dialog.getByRole('region', { name: 'Preview booklet PDF' });
  const copy = button(dialog, 'Download PDF');
  await assertDesktopPreview(preview.getByRole('img'), copy);
  const first = await download(page, copy);
  expect((await PDFDocument.load(first.bytes)).getPageCount()).toBe(4);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: proof.outputPath('en-booklet-from-guide.png') });
    await writeFile(proof.outputPath('en-booklet-from-guide.pdf'), first.bytes);
  }
  await button(dialog, 'Close').click();
  await page.locator('input[type=file]').first().setInputFiles(input(linked, 'Second booklet source.pdf'));
  await expect(dialog.getByText('Second booklet source.pdf', { exact: true })).toBeVisible();
  await button(dialog, 'Prepare booklet').click();
  await assertDesktopPreview(preview.getByRole('img'), copy);
  const second = await download(page, copy);
  expect(second.name).toBe('Second booklet source.booklet.pdf');
  const textBySide = (sides) => sides.map((items) => items.map(({ str }) => str));
  const originalText = await printedText(first.bytes, textBySide);
  expect(originalText.flat()).toContain(href);
  expect(await printedText(second.bytes, textBySide)).toEqual(originalText);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('en-booklet-link-revision-source.pdf'), linked);
    await writeFile(proof.outputPath('en-booklet-link-revision.pdf'), second.bytes);
  }
});

test('previews and downloads a printed booklet from the desktop PDF reader', async ({ page, baseURL }, proof) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = await bookletSourcePdf();
  const requests = unexpectedPdfRequests(page, baseURL);
  await page.goto('./pdf-viewer-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input(source));
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('print booklet');
  const result = finder.getByRole('option', { name: action });
  await expect(result).toHaveAttribute('aria-selected', 'true');
  await result.click();
  const dialog = form(page);
  const settings = dialog.getByRole('group', { name: 'Booklet settings' });
  const order = dialog.getByRole('region', { name: 'Booklet layout' });
  await expect(order.getByText('Sheet 1 of 2 · Front side', { exact: true })).toBeVisible();
  await expect(order.locator('.booklet-sheet-cell')).toHaveText(['Blank page', 'Page 1']);
  expect((await settings.boundingBox()).x).toBeLessThan((await order.boundingBox()).x);
  await assertFits(page, dialog);
  await dialog.getByRole('textbox', { name: 'Page range' }).fill('99');
  await expect(button(dialog, 'Prepare booklet')).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Page range' }).fill('1-6');
  await dialog.getByRole('combobox', { name: 'Paper size', exact: true }).selectOption('letter');
  await button(order, 'Next side').click();
  await expect(order.locator('.booklet-sheet-cell')).toHaveText(['Page 2', 'Blank page']);
  await button(order, 'Next side').click();
  await expect(order.locator('.booklet-sheet-cell')).toHaveText(['Page 6', 'Page 3']);
  await button(dialog, 'Prepare booklet').click();
  const preview = dialog.getByRole('region', { name: 'Preview booklet PDF' });
  const downloadButton = button(dialog, 'Download PDF');
  await assertDesktopPreview(preview.getByRole('img', { name: 'Sheet 2 of 2 · Front side' }), downloadButton);
  await assertFits(page, dialog);
  const copied = await download(page, downloadButton);
  expect(copied.name).toBe('Mixed sheets.booklet.pdf');
  const document = await PDFDocument.load(copied.bytes, { throwOnInvalidObject: true });
  expect(document.getPages().map((item) => item.getSize())).toEqual(Array(4).fill({ width: 792, height: 612 }));
  await printedText(copied.bytes, (sides) => {
    expect(sides[0].some(({ str }) => str === '000362')).toBe(true);
    expect(sides.flat().map(({ str }) => str).join(' ')).toContain('Printed mark 645');
    expect(sides.flat().map(({ str }) => str).join(' ')).not.toContain('Screen mark 538');
    expect(sides[2].map(({ str }) => str).join(' ')).toContain('Booklet page 6');
    expect(sides[2].map(({ str }) => str).join(' ')).toContain('Rotated dispatch slip');
  });
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: proof.outputPath('en-booklet.png') });
    await writeFile(proof.outputPath('en-booklet.pdf'), copied.bytes);
    await writeFile(proof.outputPath('booklet-source.pdf'), source);
  }
  await button(dialog, 'Close').click();
  expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(source);
  expect(requests).toEqual([]);
});

test('keeps RTL labels in the intended physical slots and accepts Arabic page ranges', async ({ page }, proof) => {
  test.setTimeout(55_000);
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const source = await bookletSourcePdf();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./pdf-viewer-ar.html');
  await page.getByLabel(messages['Choose PDF'], { exact: true }).setInputFiles(input(source));
  await button(page, messages['Find PDF tools']).click();
  const finder = page.getByRole('dialog', { name: messages['Find a PDF tool'], exact: true });
  await finder.getByRole('combobox').fill(messages[action]);
  await finder.getByRole('option', { name: messages[action] }).click();
  const dialog = form(page, messages[action]);
  await expect(dialog).toHaveAttribute('dir', 'rtl');
  await dialog.getByRole('textbox', { name: messages['Page range'] }).fill('٦،٢-٤');
  await dialog.getByRole('combobox', { name: messages.Binding, exact: true }).selectOption('right');
  const cells = dialog.locator('.booklet-sheet-cell');
  const format = new Intl.NumberFormat('ar');
  await expect(cells).toHaveText([6, 4].map((number) => messages['Page {page}'].replace('{page}', format.format(number))));
  expect((await cells.first().boundingBox()).x).toBeLessThan((await cells.last().boundingBox()).x);
  await assertFits(page, dialog);
  await button(dialog, messages['Prepare booklet']).click();
  const downloadButton = button(dialog, messages['Download PDF']);
  await assertDesktopPreview(dialog.getByRole('region', { name: messages['Preview booklet PDF'] }).getByRole('img'), downloadButton);
  const copied = await download(page, downloadButton);
  await printedText(copied.bytes, (sides) => {
    expect(sides).toHaveLength(2);
    expect(sides[0].map(({ str }) => str).join(' ')).toMatch(/Booklet page 6.*Booklet page 4/u);
    expect(sides[1].map(({ str }) => str).join(' ')).toContain('Rotated dispatch slip');
  });
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: proof.outputPath('ar-booklet.png') });
    await writeFile(proof.outputPath('ar-booklet.pdf'), copied.bytes);
  }
});

test('uses the edited page from the visible page panel and keeps a fully blank booklet back', async ({ page }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = await bookletSourcePdf();
  await page.goto('./pdf-viewer-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input(source));
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  const pages = page.getByRole('region', { name: 'Organize pages', exact: true });
  await button(pages, 'Rotate right').click();
  await button(pages, action).click();
  const dialog = form(page);
  await dialog.getByRole('textbox', { name: 'Page range' }).fill('1');
  await button(dialog, 'Next side').click();
  await expect(dialog.locator('.booklet-sheet-cell')).toHaveText(['Blank page', 'Blank page']);
  await button(dialog, 'Prepare booklet').click();
  const preview = dialog.getByRole('region', { name: 'Preview booklet PDF' });
  await expect(preview.getByRole('img', { name: 'Sheet 1 of 1 · Back side' })).toBeVisible({ timeout: 20_000 });
  const copied = await download(page, button(dialog, 'Download PDF'));
  await printedText(copied.bytes, (sides) => {
    expect(sides).toHaveLength(2);
    expect(sides[1]).toHaveLength(0);
    const marker = sides[0].find(({ str }) => str.includes('Left column gate'));
    expect(Math.abs(marker.transform[1])).toBeGreaterThan(Math.abs(marker.transform[0]));
  });
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('editor-one-page-booklet.pdf'), copied.bytes);
});

test('does not create a booklet from a certified PDF', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto('./pdf-viewer-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input(source, 'Certified.pdf'));
  await expect(await readerPdfTool(page, action)).toHaveAttribute('aria-disabled', 'true');
  await expect(form(page)).toHaveCount(0);
});

test('keeps an unsupported printable item visible as a booklet preparation error', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const source = pdf.addPage([420, 595]);
  source.drawText('Printable text', { x: 40, y: 500 });
  source.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', F: 4,
    Contents: PDFString.of('Printable note'), Rect: [40, 30, 60, 50] })));
  await page.goto('./pdf-viewer-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input(await pdf.save()));
  await (await readerPdfTool(page, action)).click();
  const dialog = form(page);
  await button(dialog, 'Prepare booklet').click();
  await expect(dialog.getByRole('alert')).toHaveText('Page 1 contains printable content that cannot be included in this booklet.');
  await expect(button(dialog, 'Download PDF')).toHaveCount(0);
});
