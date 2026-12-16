import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { mixedPaperPdf } from '../pdf-page-size-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const task = 'resize-pdf-pages';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

test('opens Japanese A4 sizing from Home and both PDF Finders and downloads a resized copy', async ({ page, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const { messages, tools, searchTerms } = JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8'));
  const text = (key) => messages[key];
  const query = 'PDFのページサイズをA4に揃える';
  const bytes = await mixedPaperPdf();
  await writeFile(evidence.outputPath('mixed-japanese-source.pdf'), bytes);
  const external = unexpectedPdfRequests(page, baseURL);
  const dialog = page.getByRole('dialog', { name: text('Resize PDF pages'), exact: true });
  const plan = dialog.getByRole('region', { name: text('Page size plan'), exact: true });
  const paper = dialog.getByRole('combobox', { name: text('Paper size'), exact: true });
  const fit = dialog.getByRole('combobox', { name: text('Content scale'), exact: true });
  const show = async (scope) => {
    await button(scope, text('Find PDF tools')).click();
    const finder = page.getByRole('dialog', { name: text('Find a PDF tool'), exact: true });
    const input = finder.getByRole('combobox', { name: text('Search PDF tools'), exact: true });
    await input.fill(query);
    await expect(finder.getByRole('option')).toHaveCount(1);
    const selected = finder.getByRole('option', { name: text('Resize PDF pages'), exact: true });
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');
    await expect(plan).toBeVisible({ timeout: 20_000 });
  };

  await page.goto(toolHref(null, 'ja'));
  const search = page.getByRole('searchbox', { name: text('Search tools'), exact: true });
  const links = page.locator('.home-tool-results').getByRole('link');
  for (const [input, guide] of [
    ['PDFの余白を切り抜く', 'crop-pdf'], ['画質を落とさずにPDFを圧縮', 'compress-pdf'],
    [searchTerms['rotate-pdf'][0], 'rotate-pdf'], [query, task],
  ]) {
    await search.fill(input);
    await expect(links.first()).toHaveAttribute('href', toolHref(guide, 'ja'));
  }
  await expect(links).toHaveCount(1);
  await links.first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),
    button(page.locator('.tool-page-actions'), text('Choose PDF')).click()]);
  await picker.setFiles(file('Mixed packet.pdf', bytes));
  await expect(plan).toBeVisible({ timeout: 20_000 });
  await expect(paper).toHaveValue('a4');
  await button(dialog, text('Close')).click();
  await expect(dialog).toHaveCount(0);

  await show(page);
  await expect(dialog.getByRole('combobox', { name: text('Pages to resize'), exact: true })).toHaveValue('all');
  await expect(paper).toHaveValue('a4');
  await expect(fit).toHaveValue('fit');
  await dialog.getByRole('spinbutton', { name: text('Margin on each side'), exact: true }).fill('8');
  await expect(plan.locator('.page-size-row')).toHaveCount(3);
  for (const row of await plan.locator('.page-size-row').allTextContents()) expect(row).toMatch(/210\s*×\s*297\s*mm/u);
  await button(dialog, text('Preview resized pages')).click();
  const save = button(dialog, text('Download resized PDF'));
  await expect(save).toBeEnabled({ timeout: 20_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  const output = evidence.outputPath('mixed-japanese-a4.pdf');
  await download.saveAs(output);
  const document = await PDFDocument.load(await readFile(output), { updateMetadata: false, throwOnInvalidObject: true });
  expect(document.getPageCount()).toBe(3);
  for (const leaf of document.getPages()) {
    const { width, height } = leaf.getSize();
    const sideways = leaf.getRotation().angle % 180 !== 0;
    expect(sideways ? height : width).toBeCloseTo(210 * 72 / 25.4, 4);
    expect(sideways ? width : height).toBeCloseTo(297 * 72 / 25.4, 4);
  }
  expect(document.getForm().getTextField('Shipment reference').getText()).toBe('007419');
  await button(dialog, text('Close')).click();
  await expect(dialog).toHaveCount(0);

  await button(page, text('Edit PDF')).click();
  const editor = page.getByRole('region', { name: text('PDF editor'), exact: true });
  await show(editor);
  await expect(paper).toHaveValue('a4');
  await expect(button(dialog, text('Preview resized pages'))).toBeEnabled();
  await button(dialog, text('Close')).click();
  expect(external).toEqual([]);
});

test('opens the Arabic paper-size guide on a narrow screen and saves native Letter pages', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const text = (key) => messages[key];
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
  const external = [];
  try {
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) external.push(url.href);
    });
    await page.goto(toolHref('organize-pdf', 'ar'));
    const entry = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
    await expect(entry).toHaveAttribute('href', toolHref(task, 'ar'));
    await entry.tap();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), text('Choose PDF')).tap()]);
    expect(picker.isMultiple()).toBe(false);
    await picker.setFiles(file('Mixed paper.pdf', await mixedPaperPdf()));
    const dialog = page.getByRole('dialog', { name: text('Resize PDF pages'), exact: true });
    const plan = dialog.getByRole('region', { name: text('Page size plan'), exact: true });
    await expect(plan).toBeVisible();
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    const select = dialog.getByRole('combobox', { name: text('Paper size'), exact: true });
    await expect(select).toHaveValue('a4');
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    await dialog.getByRole('combobox', { name: text('Pages to resize'), exact: true }).selectOption('range');
    await dialog.getByLabel(text('Page range'), { exact: true }).fill('١–٢');
    await select.selectOption('letter');
    await dialog.getByRole('combobox', { name: text('Content scale'), exact: true }).selectOption('shrink');
    const margin = dialog.getByRole('spinbutton', { name: text('Margin on each side'), exact: true });
    await margin.fill('١٢');
    await expect(margin).toHaveAttribute('aria-valuenow', '12');
    const digits = await page.evaluate(() => [1, 2].map((value) => new Intl.NumberFormat('ar').format(value)));
    await expect(plan.getByRole('status')).toHaveText(text('{count} pages to resize').replace('{count}', digits[1]));
    await expect(plan.getByRole('button').first()).toContainText(text('Page {page}').replace('{page}', digits[0]));
    await page.screenshot({ path: evidence.outputPath('arabic-paper-settings.png') });

    const prepare = button(dialog, text('Preview resized pages'));
    const compare = dialog.getByRole('region', { name: text('Review resized pages'), exact: true });
    await prepare.tap();
    await expect(compare).toBeFocused();
    await button(dialog, text('Change settings')).press('Enter');
    await expect(select).toBeFocused();
    await expect(select).toHaveValue('letter');
    await expect(dialog.getByLabel(text('Page range'), { exact: true })).toHaveValue('١–٢');
    await prepare.tap();
    const save = button(dialog, text('Download resized PDF'));
    await expect(save).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), save.tap()]);
    const output = evidence.outputPath('arabic-letter.pdf');
    await download.saveAs(output);
    const result = await PDFDocument.load(await readFile(output), { updateMetadata: false, throwOnInvalidObject: true });
    expect(result.getPages().map((entry) => [entry.getWidth(), entry.getHeight(), entry.getRotation().angle]))
      .toEqual([[612, 792, 0], [792, 612, 90], [720, 480, 0]]);
    expect(result.getForm().getTextField('Shipment reference').getText()).toBe('007419');
    await button(dialog, text('Close')).tap();
    const [replacement] = await Promise.all([page.waitForEvent('filechooser'), button(page, text('Open file')).tap()]);
    await replacement.setFiles(file('Replacement paper.pdf', await mixedPaperPdf()));
    await expect(dialog.locator('.delivery-filename')).toHaveText('Replacement paper.pdf');
    await expect(select).toHaveValue('a4');
    await expect(dialog.getByRole('combobox', { name: text('Pages to resize'), exact: true })).toHaveValue('all');
    expect(external).toEqual([]);
  } finally { await page.close(); }
});

test('keeps a digitally certified PDF out of the direct paper-size tool', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(file('Certified original.pdf', source));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Resize PDF pages', exact: true })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
});

test('preserves the scaled font when resizing and editing a downloaded PDF annotation', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const pdf = await PDFDocument.create();
  pdf.addPage([576, 432]).drawText('Reference drawing', { x: 48, y: 378, size: 20 });
  pdf.addPage([576, 432]).drawText('Retain the appendix', { x: 48, y: 378, size: 20 });
  const original = await pdf.save();
  const input = (tab) => tab.getByLabel('Choose a local file', { exact: true });
  const options = (tab) => tab.getByRole('complementary', { name: 'Edit options', exact: true });
  const font = (tab) => options(tab).getByRole('spinbutton', { name: 'Font size', exact: true });
  const note = (tab, contents) => tab.locator('.edit-sheet').getByRole('button', { name: contents, exact: true });
  async function openEditor(tab, name, bytes) {
    await tab.goto('./?lang=en');
    await input(tab).setInputFiles(file(name, bytes));
    await button(tab, 'Edit PDF').click();
    await expect(tab.locator('.edit-sheet img')).toBeVisible();
  }
  async function save(tab, label, filename, scope = tab) {
    const [download] = await Promise.all([tab.waitForEvent('download'), button(scope, label).click()]);
    const output = evidence.outputPath(filename);
    await download.saveAs(output);
    return readFile(output);
  }
  async function readNote(bytes) {
    const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const annotation = document.getPage(0).node.Annots().asArray().map((reference) => document.context.lookup(reference))
      .find((value) => value.lookup(PDFName.of('Subtype')).toString() === '/FreeText');
    return { contents: annotation.lookup(PDFName.of('Contents')).decodeText(),
      richText: annotation.lookup(PDFName.of('RC')).decodeText(),
      sizes: document.getPages().map((page) => [page.getWidth(), page.getHeight()]) };
  }

  const oldText = 'Review this drawing';
  await openEditor(page, 'Original drawing.pdf', original);
  await button(page, 'Add text').click();
  await options(page).getByRole('textbox', { name: 'Text', exact: true }).fill(oldText);
  await font(page).fill('24');
  await font(page).press('Tab');
  await button(page, 'Place in the middle').click();
  await expect(note(page, oldText)).toBeVisible();
  const authored = await save(page, 'Download PDF', 'authored-annotation.pdf');
  expect((await readNote(authored)).richText).toContain('font-size:24.0pt');

  const resize = await page.context().newPage();
  const editor = await page.context().newPage();
  try {
    await resize.goto(toolHref(task, 'en'));
    const choose = button(resize.locator('.tool-page-actions'), 'Choose PDF');
    await expect(choose).toBeVisible();
    const [picker] = await Promise.all([resize.waitForEvent('filechooser'), choose.click()]);
    await picker.setFiles(file('Review drawing.pdf', authored));
    const dialog = resize.getByRole('dialog', { name: 'Resize PDF pages', exact: true });
    const scope = dialog.getByRole('combobox', { name: 'Pages to resize', exact: true });
    await expect(scope).toBeVisible({ timeout: 15_000 });
    await scope.selectOption('range');
    await dialog.getByLabel('Page range', { exact: true }).fill('1');
    await dialog.getByRole('combobox', { name: 'Paper size', exact: true }).selectOption('custom');
    await dialog.getByRole('combobox', { name: 'Orientation', exact: true }).selectOption('landscape');
    await dialog.getByRole('combobox', { name: 'Units', exact: true }).selectOption('in');
    await dialog.getByRole('spinbutton', { name: 'Paper width', exact: true }).fill('4');
    await dialog.getByRole('spinbutton', { name: 'Paper height', exact: true }).fill('3');
    await button(dialog, 'Preview resized pages').click();
    const resized = await save(resize, 'Download resized PDF', 'resized-annotation.pdf', dialog);
    const beforeEdit = await readNote(resized);
    expect(beforeEdit.sizes).toEqual([[288, 216], [576, 432]]);
    expect(beforeEdit.contents).toBe(oldText);

    await openEditor(editor, 'Delivered drawing.pdf', resized);
    await note(editor, oldText).click();
    await expect(font(editor)).toHaveAttribute('aria-valuenow', '12');
    const newText = 'Drawing reviewed';
    await options(editor).getByRole('textbox', { name: 'Annotation text', exact: true }).fill(newText);
    await button(editor, 'Update annotation').click();
    await expect(note(editor, newText)).toBeVisible();
    const edited = await readNote(await save(editor, 'Download PDF', 'resized-annotation-edited.pdf'));
    expect(edited).toMatchObject({ contents: newText, sizes: beforeEdit.sizes });
    expect(edited.richText).toContain('font-size:12.0pt');

    await button(editor, 'Undo PDF edit').click();
    await expect(note(editor, oldText)).toBeVisible();
    const undone = await readNote(await save(editor, 'Download PDF', 'resized-annotation-undone.pdf'));
    expect(undone).toMatchObject({ contents: oldText, sizes: beforeEdit.sizes });
    expect(undone.richText).toMatch(/font-size:12(?:\.0+)?pt/u);
  } finally {
    await editor.close();
    await resize.close();
  }
});
