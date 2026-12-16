import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { replacementTextSpreadPdf, sharedSpreadResourcesPdf, spreadBookPdf, stackedSpreadPdf } from '../pdf-spread-fixture.mjs';

const task = 'split-pdf-spreads';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function spreadCopy(locale) {
  const { messages = {}, tools } = locale === 'en' ? {} :
    JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
  return { t, tools };
}

async function translatedEntry(page, locale, bytes) {
  const { t, tools } = await spreadCopy(locale);
  await page.goto(toolHref('split-pdf', locale));
  const link = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
  await expect(link).toHaveAttribute('href', toolHref(task, locale));
  await link.tap();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), t('Choose PDF')).tap()]);
  expect(picker.isMultiple()).toBe(false);
  await picker.setFiles(file('Reading original.pdf', bytes));
  const dialog = page.getByRole('dialog', { name: t('Split two-page scans'), exact: true });
  await expect(dialog.getByRole('navigation', { name: t('Source pages'), exact: true })).toBeVisible();
  return { dialog, t };
}

async function previewDownload(page, dialog, t, evidence, desktop = false) {
  const review = button(dialog, t('Review split PDF'));
  if (desktop) await review.click();
  else await review.press('Enter');
  const preview = dialog.getByRole('region', { name: t('Split PDF preview'), exact: true });
  await expect(preview).toBeFocused({ timeout: 20_000 });
  const save = button(dialog, t('Download split PDF'));
  await expect(save).toBeEnabled();
  const [output] = await Promise.all([page.waitForEvent('download'), desktop ? save.click() : save.tap()]);
  await output.saveAs(evidence);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  return readFile(evidence);
}

async function textOrder(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    return await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      return (await page.getTextContent()).items.map(({ str }) => str).join(' ').trim();
    }));
  } finally { await task.destroy(); }
}

for (const [locale, query, width] of [
  ['fr', 'séparer les doubles pages d’un PDF scanné', 1440],
  ['ja', '見開きPDFを左右に分割', 1920],
]) test('finds a scanned PDF spread from its local guide query on desktop in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(75_000);
  const { t, tools } = await spreadCopy(locale);
  const route = toolHref(task, locale);
  const original = await spreadBookPdf();
  const split = page.getByRole('dialog', { name: t('Split two-page scans'), exact: true });
  const sourcePages = split.getByRole('navigation', { name: t('Source pages'), exact: true });
  const find = async () => {
    await button(page, t('Find PDF tools')).click();
    const finder = page.getByRole('dialog', { name: t('Find a PDF tool'), exact: true });
    const search = finder.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
    await search.fill(query);
    const action = finder.getByRole('option').first();
    await expect(action).toHaveAttribute('id', /-spread-split$/u, { timeout: 7000 });
    await expect(action).toHaveAttribute('aria-selected', 'true');
    await expect(action).toHaveAttribute('aria-disabled', 'false');
    expect(await finder.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await search.press('Enter');
    await expect(sourcePages).toBeVisible({ timeout: 15_000 });
  };

  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolHref(null, locale));
  const search = page.getByRole('searchbox', { name: t('Search tools'), exact: true });
  await search.fill(query);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route);
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  await expect(page.getByRole('heading', { name: tools[task][0], exact: true })).toBeVisible();
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(file('Reading original.pdf', original));
  await expect(sourcePages).toBeVisible({ timeout: 20_000 });
  await button(split, t('Close')).click();

  await find();
  if (locale === 'ja') {
    await button(split, t('Close')).click();
    await button(page, t('Edit PDF')).click();
    await expect(button(page, t('Back to reading'))).toBeVisible();
    await find();
  }
  await split.getByRole('combobox', { name: t('Pages to split'), exact: true }).selectOption('range');
  await split.getByLabel(t('Source page numbers'), { exact: true }).fill('2');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(locale + '-spread-source.pdf'), original);
  const result = await previewDownload(page, split, t, proof.outputPath(locale + '-spread-reading.pdf'), true);
  const values = await textOrder(result);
  expect(values).toHaveLength(4);
  expect(values[0]).toMatch(/^KEEP THIS COVER/u);
  expect(values.slice(1, 3)).toEqual(['LEFT REED', 'RIGHT FIR']);
  expect(values[3]).toContain('ROTATED OAK');
  expect(values[3]).toContain('ROTATED PINE');
  const output = await PDFDocument.load(result, { updateMetadata: false, throwOnInvalidObject: true });
  expect(output.getPage(3).getRotation().angle).toBe(90);
  expect(output.getPage(3).getCropBox()).toEqual({ x: 17, y: 12, width: 466, height: 708 });
  await button(split, t('Back to settings')).click();
  await button(split, t('Close')).click();
  if (locale === 'fr') {
    await button(page, t('Edit PDF')).click();
    await expect(button(page, t('Back to reading'))).toBeVisible();
    await find();
  }
  await expect(page).toHaveURL(new URL(route, baseURL).href);
});

test('keeps both OCR halves and the unselected page with shared spread resources', async ({ page }, proof) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = await sharedSpreadResourcesPdf();
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(file('Shared OCR resources.pdf', source));
  const dialog = page.getByRole('dialog', { name: 'Split two-page scans', exact: true });
  const range = dialog.getByLabel('Source page numbers', { exact: true });
  await expect(dialog.getByRole('navigation', { name: 'Source pages', exact: true })).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('combobox', { name: 'Pages to split', exact: true }).selectOption('range');
  await range.fill('3');
  await dialog.getByRole('combobox', { name: 'Reading order', exact: true }).selectOption('reverse');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('shared-spread-source.pdf'), source);
  const bytes = await previewDownload(page, dialog, (key) => key, proof.outputPath('shared-spread-reading.pdf'), true);
  const pages = await textOrder(bytes);
  expect(pages).toHaveLength(5);
  expect(pages.slice(2).map((text) => text.replace(/\s+/gu, ' '))).toEqual([
    'ROTATED PINE', 'ROTATED OAK', 'ROTATED OAK ROTATED PINE',
  ]);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(pdf.getPages().slice(2).map((entry) => entry.getRotation().angle)).toEqual([90, 90, 90]);
  expect(pdf.getPage(4).getCropBox()).toEqual({ x: 17, y: 12, width: 466, height: 708 });
});

for (const [locale, width, rangeValue] of [
  ['en', 1920, '1–2'],
  ['ar', 1440, '١–٢'],
]) test('keeps the source page with replacement text when the user chooses to recover in ' + locale, async ({ page }, proof) => {
  test.setTimeout(75_000);
  const { t } = await spreadCopy(locale);
  const original = await replacementTextSpreadPdf({ includeControl: true });
  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolHref(task, locale));
  const [firstPage, secondPage] = await page.evaluate((language) =>
    [1, 2].map(new Intl.NumberFormat(language, { useGrouping: false }).format), locale);
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(file('Replacement text spread.pdf', original));
  const split = page.getByRole('dialog', { name: t('Split two-page scans'), exact: true });
  const sourcePages = split.getByRole('navigation', { name: t('Source pages'), exact: true });
  await expect(sourcePages).toBeVisible({ timeout: 20_000 });
  await split.getByRole('combobox', { name: t('Pages to split'), exact: true }).selectOption('range');
  const range = split.getByLabel(t('Source page numbers'), { exact: true });
  await range.fill(rangeValue);
  const first = sourcePages.getByRole('checkbox', { name: t('Split source page {page}', { page: firstPage }), exact: true });
  const second = sourcePages.getByRole('checkbox', { name: t('Split source page {page}', { page: secondPage }), exact: true });
  await expect(first).toBeChecked();
  await expect(second).toBeChecked();

  const preview = split.getByRole('region', { name: t('Split PDF preview'), exact: true });
  const review = button(split, t('Review split PDF'));
  await review.click();
  const keep = button(split, t('Keep original page'));
  await expect(keep).toBeFocused({ timeout: 15_000 });
  await expect(keep).toBeInViewport({ ratio: 1 });
  const warning = t('Source page {page} contains replacement text that cannot be split safely. Keep this page together.', { page: firstPage });
  await expect(split.getByRole('alert')).toHaveText(warning);
  await expect(preview).toHaveCount(0);
  await expect(button(split, t('Download split PDF'))).toHaveCount(0);
  await expect(review).toHaveCount(0);
  expect(await split.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: proof.outputPath(locale + '-replacement-text-warning.png') });
    await writeFile(proof.outputPath(locale + '-replacement-text-source.pdf'), original);
  }

  if (locale === 'ar') {
    const cover = split.getByRole('checkbox', { name: t('Keep first page'), exact: true });
    await cover.check();
    await expect(first).not.toBeChecked();
    await expect(second).toBeChecked();
    await expect(split.getByRole('alert')).toHaveCount(0);
    await expect(review).toBeEnabled();
    await cover.uncheck();
    await expect(keep).toBeVisible();
  }
  await keep.press('Enter');
  await expect(first).not.toBeChecked();
  await expect(first).toBeFocused();
  await expect(second).toBeChecked();
  await expect(range).toHaveValue(rangeValue);
  await expect(keep).toHaveCount(0);
  const output = await previewDownload(page, split, t, proof.outputPath(locale + '-replacement-text-reading.pdf'), true);
  const extracted = await textOrder(output);
  expect(extracted).toHaveLength(3);
  expect(extracted.slice(1)).toEqual(['UNMARKED LEFT SELECTABLE', 'UNMARKED RIGHT SELECTABLE']);
});

test('splits right-first from the Arabic tool guide on a 320-pixel touch viewport', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const original = await spreadBookPdf();
    const { dialog, t } = await translatedEntry(page, 'ar', original);
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    await dialog.getByRole('combobox', { name: t('Pages to split'), exact: true }).selectOption('range');
    const range = dialog.getByLabel(t('Source page numbers'), { exact: true });
    await expect(range).toHaveAttribute('dir', 'ltr');
    await range.fill('١–٣');
    await dialog.getByRole('checkbox', { name: t('Keep first page'), exact: true }).check();
    await dialog.getByRole('combobox', { name: t('Reading order'), exact: true }).selectOption('reverse');
    const cut = dialog.getByRole('slider');
    await expect(cut).toHaveAttribute('dir', 'ltr');
    const paper = dialog.locator('.spread-paper.vertical');
    const handle = paper.locator('.spread-cut-handle');
    await handle.scrollIntoViewIfNeeded();
    const box = await handle.boundingBox();
    const touch = { x: Math.floor(box.x + box.width / 2 + 8), y: Math.floor(box.y + box.height / 2), id: 1 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
    await expect(cut).toHaveValue('50');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...touch, y: touch.y + 10 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(cut).toHaveValue('50');
    await expect(dialog.locator('.spread-page-list button[aria-current="page"]')).not.toHaveAccessibleDescription(t('Adjusted'));
    await cut.press('ArrowRight');
    await expect(cut).toHaveValue('50.5');
    await expect(cut).toHaveAttribute('aria-valuetext', new Intl.NumberFormat('ar', { style: 'percent', maximumFractionDigits: 1 }).format(.505));
    const markers = await paper.locator('.spread-output-number').evaluateAll((nodes) =>
      nodes.map((node) => ({ text: node.textContent, x: node.getBoundingClientRect().x })));
    expect(markers.map(({ text }) => text)).toEqual([3, 2].map((number) => new Intl.NumberFormat('ar').format(number)));
    expect(markers[0].x).toBeLessThan(markers[1].x);
    await expect(dialog.locator('.spread-page-list button[aria-current="page"] bdo')).toHaveAttribute('dir', 'ltr');
    await expect(dialog.getByText(t('{source} source pages → {reading} reading pages', {
      source: new Intl.NumberFormat('ar').format(3), reading: new Intl.NumberFormat('ar').format(5),
    }), { exact: true })).toBeVisible();
    const path = evidence.outputPath('ar-right-first.pdf');
    const bytes = await previewDownload(page, dialog, t, path);
    const texts = await textOrder(bytes);
    expect(texts[0]).toMatch(/^KEEP THIS COVER/u);
    expect(texts.slice(1)).toEqual(['RIGHT FIR', 'LEFT REED', 'ROTATED PINE', 'ROTATED OAK']);
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(doc.getPage(3).getRotation().angle).toBe(90);
    expect(doc.getPage(0).getCropBox()).toEqual({ x: 0, y: 0, width: 352, height: 480 });
    await page.screenshot({ path: evidence.outputPath('ar-spread-preview-320.png') });
    await button(dialog, t('Back to settings')).press('Enter');
    await expect(button(dialog, t('Review split PDF'))).toBeFocused();
    await expect(cut).toHaveValue('50.5');
    await button(dialog, t('Close')).tap();
    const [replacement] = await Promise.all([page.waitForEvent('filechooser'), button(page, t('Open file')).tap()]);
    await replacement.setFiles(file('Replacement scan.pdf', original));
    await expect(dialog.locator('.delivery-filename')).toHaveText('Replacement scan.pdf');
    await expect(cut).toHaveValue('50');
  } finally { await page.close(); }
});

test('splits a stacked French scan bottom-first and saves two actual PDF pages', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const { dialog, t } = await translatedEntry(page, 'fr', await stackedSpreadPdf());
    await expect(dialog).toHaveAttribute('dir', 'ltr');
    await button(dialog, t('Top and bottom')).tap();
    const order = dialog.getByRole('combobox', { name: t('Reading order'), exact: true });
    await expect(order.locator('option[value=reverse]')).toHaveText(t('Bottom first'));
    await order.selectOption('reverse');
    const result = await previewDownload(page, dialog, t, evidence.outputPath('fr-bottom-first.pdf'));
    expect(await textOrder(result)).toEqual(['LOWER SUN', 'UPPER VAN']);
  } finally { await page.close(); }
});

test('keeps a certified original available from the scan spread guide', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(file('Certified original.pdf', bytes));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Split two-page scans', exact: true })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(bytes);
});
