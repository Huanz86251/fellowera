import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { replacementArtworkPdf, replacementTaggedLinkFixture, replacementTargetPdf } from '../pdf-page-replacement-fixture.mjs';

const task = 'replace-pdf-pages';
const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const refs = (pdf) => pdf.getPages().map(({ ref }) => ref.objectNumber);

async function choose(page, control, payload, { touch = true } = {}) {
  const picker = page.waitForEvent('filechooser');
  await control[touch ? 'tap' : 'click']();
  await (await picker).setFiles(payload);
}

async function save(page, label, path, { touch = true } = {}) {
  const pending = page.waitForEvent('download');
  await button(page, label)[touch ? 'tap' : 'click']();
  await (await pending).saveAs(path);
  return readFile(path);
}

test('replaces page artwork and keeps the original accessible link', async ({ page, baseURL }, evidence) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const { host, donor } = await replacementTaggedLinkFixture();
  const outside = [];
  const origin = new URL(baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await page.goto(toolHref(task, 'en'));
  await choose(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), file('Tagged host.pdf', host), { touch: false });
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await overview.getByLabel('Page range to select').fill('2');
  await button(overview, 'Select range').click();
  await button(overview, 'Replace pages').click();
  const pairing = page.getByRole('dialog', { name: 'Replace page content', exact: true });
  await pairing.getByLabel('Add source PDFs').setInputFiles(file('Approved artwork.pdf', donor));
  await pairing.getByLabel('Source page range', { exact: true }).fill('1');
  await button(pairing, 'Select by range').click();
  const pair = pairing.getByRole('region', { name: 'Page pairing' }).getByRole('listitem').first();
  await expect(pair).toContainText('Current page 2');
  await expect(pair).toContainText('Approved artwork.pdf · Page 1');
  await button(pairing, 'Replace 1 page').click();
  await expect(pairing).toHaveCount(0, { timeout: 25_000 });
  await button(overview, 'Return to editing').click();
  const downloaded = await save(page, 'Download PDF', evidence.outputPath('tagged-link-replacement.pdf'), { touch: false });
  const original = await PDFDocument.load(host, { updateMetadata: false });
  const revised = await PDFDocument.load(downloaded, { updateMetadata: false, throwOnInvalidObject: true });
  expect(refs(revised)).toEqual(refs(original));
  expect(revised.getForm().getTextField('Host reference ID').getText()).toBe('H-REPLACE-42');
  const name = PDFName.of;
  const annotations = revised.getPage(1).node.Annots().asArray();
  const links = annotations.filter(ref => revised.context.lookup(ref).lookup(name('Subtype')) === name('Link'));
  expect(links).toHaveLength(1);
  const [linkRef] = links;
  const parentKey = revised.context.lookup(linkRef).lookup(name('StructParent')).asNumber();
  const parents = revised.catalog.lookup(name('StructTreeRoot')).lookup(name('ParentTree')).lookup(name('Nums')).asArray();
  const slot = parents.findIndex((entry, position) => position % 2 === 0 && entry.asNumber() === parentKey);
  expect(slot).toBeGreaterThanOrEqual(0);
  const owner = revised.context.lookup(parents[slot + 1]);
  expect(owner.lookup(name('Alt')).decodeText()).toBe('Reference page');
  expect(owner.lookup(name('K')).size()).toBe(1);
  expect(String(owner.lookup(name('K')).lookup(0).get(name('Obj')))).toBe(String(linkRef));

  const reopen = getDocument({ data: Uint8Array.from(downloaded), verbosity: 0 });
  try {
    const pdf = await reopen.promise;
    const second = (await (await pdf.getPage(2)).getTextContent()).items.map(({ str }) => str).join(' ');
    expect(second).toContain('Donor index');
    expect(second).not.toContain('Original page 2');
    const location = await pdf.getDestination('details');
    expect(await pdf.getPageIndex(location[0])).toBe(1);
  } finally { await reopen.destroy(); }
  await button(page, 'Undo PDF edit').click();
  expect(await save(page, 'Download PDF', evidence.outputPath('tagged-link-undo.pdf'), { touch: false })).toEqual(Buffer.from(host));
  expect(outside).toEqual([]);
});

for (const locale of ['ar', 'fr']) {
  test(`replaces and reopens physical PDF pages from the ${locale} guide at 320 pixels`, async ({ browser, baseURL }, evidence) => {
    test.setTimeout(80_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    try {
      const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
      const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
      const number = new Intl.NumberFormat(locale).format;
      const count = (key, value) => t(key, { count: number(value) });
      const [original, artwork] = await Promise.all([replacementTargetPdf(), replacementArtworkPdf()]);
      await Promise.all([writeFile(evidence.outputPath(`${locale}-original.pdf`), original), writeFile(evidence.outputPath(`${locale}-donor.pdf`), artwork)]);
      const inside = new URL(baseURL).origin;
      const transfers = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (/^https?:$/u.test(url.protocol) && (url.origin !== inside || request.method() !== 'GET')) transfers.push(url.href);
      });
      await page.goto(toolHref(task, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
      await choose(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), file('Service guide.pdf', original));
      const direction = locale === 'ar' ? 'rtl' : 'ltr';
      const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
      await expect(overview).toHaveAttribute('dir', direction);
      const replace = button(overview, t('Replace pages'));
      await expect(replace).toBeFocused();
      const targets = overview.getByRole('textbox', { name: t('Page range to select'), exact: true });
      await expect(targets).toHaveAttribute('dir', 'ltr');
      await targets.fill(locale === 'ar' ? '٩' : '9');
      await expect(replace).toBeDisabled();
      await targets.fill(locale === 'ar' ? '٢،٥' : '2,5');
      await button(overview, t('Select range')).tap();
      await replace.tap();
      const dialog = page.getByRole('dialog', { name: t('Replace page content'), exact: true });
      await expect(dialog).toHaveAttribute('dir', direction);
      const filename = 'Approved service artwork.pdf';
      const intake = dialog.getByLabel(t('Add source PDFs'), { exact: true });
      const source = dialog.getByLabel(t('Source page range'), { exact: true });
      const apply = button(dialog, count('Replace {count} pages', 2));
      let sourceName = filename;
      if (locale === 'ar') {
        await intake.setInputFiles([file(filename, Buffer.from('This is not a PDF.')), file(filename, artwork)]);
        const first = button(dialog, t('Review source {file}', { file: `${number(1)} · ${filename}` }));
        sourceName = `${number(2)} · ${filename}`;
        const second = button(dialog, t('Review source {file}', { file: sourceName }));
        await expect(dialog.getByRole('alert')).toContainText(t('Could not open the source PDF.'));
        await expect(first).toContainText(t('Needs attention'));
        await dialog.getByText(t('Technical details'), { exact: true }).tap();
        await expect(dialog.locator('details p[lang=en]')).toBeVisible();
        await second.tap();
        await expect(source).toBeEnabled();
        await expect(first).toContainText(t('Needs attention'));
        await first.tap();
        await expect(button(dialog, t('Retry source'))).toBeVisible();
        await second.tap();
      } else {
        await intake.setInputFiles(file(filename, artwork));
      }
      await expect(apply).toBeDisabled();
      await expect(source).toHaveAttribute('dir', 'ltr');
      await source.fill(locale === 'ar' ? '٢،١' : '2,1');
      await button(dialog, t('Select by range')).tap();
      await expect(dialog.locator('.page-import-order-note bdo')).toHaveText([2, 1].map(number).join(', '));
      const plan = dialog.getByRole('region', { name: t('Page pairing'), exact: true });
      const pairs = plan.getByRole('listitem');
      await expect(pairs.first()).toContainText(t('Current page {page}', { page: number(2) }));
      await expect(pairs.nth(1)).toContainText(t('Current page {page}', { page: number(5) }));
      const pair = (index, page) => button(pairs.nth(index), `${sourceName} · ${t('Page {page}', { page: number(page) })}`);
      await expect(pair(0, 2)).toBeVisible();
      await source.fill(locale === 'ar' ? '٣' : '3');
      await expect(apply).toBeDisabled();
      await expect(plan).toContainText(t('Select the page range for “{file}” or clear it.', { file: sourceName }));
      await expect(pair(0, 2)).toBeVisible();
      await source.clear();
      await pair(1, 1).tap();
      const figures = dialog.locator('.page-replacement-compare figure');
      for (const index of [0, 1]) {
        await figures.nth(index).scrollIntoViewIfNeeded();
        await expect(figures.nth(index).locator('img')).toBeVisible();
      }
      await button(dialog, t('Back to thumbnails')).tap();
      await expect(pair(1, 1)).toBeFocused();
      await expect(apply).toBeEnabled();
      const size = await apply.boundingBox();
      expect(size.height).toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: evidence.outputPath(`${locale}-replacement-320.png`) });
      await apply.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(overview).toContainText(count('Replaced the content on {count} pages.', 2));
      await button(overview, t('Return to editing')).tap();
      const download = t('Download PDF');
      const result = await save(page, download, evidence.outputPath(`${locale}-replaced.pdf`));
      const before = await PDFDocument.load(original, { updateMetadata: false, throwOnInvalidObject: true });
      const after = await PDFDocument.load(result, { updateMetadata: false, throwOnInvalidObject: true });
      expect(refs(after)).toEqual(refs(before));
      expect(after.getPage(4).getCropBox()).toEqual(before.getPage(4).getCropBox());
      expect(after.getForm().getTextField('Customer number').getText()).toBe('REF-000034');
      await button(page, t('Undo PDF edit')).tap();
      expect(await save(page, download, evidence.outputPath(`${locale}-undo.pdf`))).toEqual(Buffer.from(original));
      await choose(page, button(page, t('Open file')), file('New service guide.pdf', original));
      const discard = page.getByRole('dialog', { name: t('Discard unsaved changes?'), exact: true });
      await expect(discard.or(overview)).toBeVisible();
      if (await discard.isVisible()) await button(discard, t('Discard changes')).tap();
      await expect(replace).toBeEnabled();
      expect(transfers).toEqual([]);
    } finally { await page.close(); }
  });
}

test('keeps a certified original readable and downloadable from replacement intake', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(file('Certified original.pdf', bytes));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Page overview', exact: true })).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await button(page, 'Download this PDF').click();
  expect(await readFile(await (await pending).path())).toEqual(bytes);
});

for (const [locale, width] of [['en', 1440], ['de', 1920]]) {
  test(`finds page replacement from both ${locale} desktop PDF finders`, async ({ page }, evidence) => {
    test.setTimeout(65_000);
    await page.setViewportSize({ width, height: 960 });
    const { messages, searchTerms } = locale === 'en' ? {
      messages: {}, searchTerms: { [task]: ['replace PDF pages', 'replace a PDF page and keep bookmarks'] },
    } : JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
    const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
    const [original, donor] = await Promise.all([replacementTargetPdf(), replacementArtworkPdf()]);
    await writeFile(evidence.outputPath(locale + '-finder-source.pdf'), original);
    await page.goto(toolHref('pdf-viewer', locale));
    const requests = [];
    const origin = new URL(page.url()).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) requests.push(url.href);
    });
    await page.locator('input[type=file]').first().setInputFiles(file('Service guide.pdf', original));
    const finder = button(page, t('Find PDF tools'));
    const query = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
    const results = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true });
    const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
    const replace = button(overview, t('Replace pages'));
    for (const [index, term] of [...searchTerms[task]].reverse().entries()) {
      await finder.click();
      await query.fill(term);
      const first = results.getByRole('option').first();
      await expect(first).toHaveAttribute('id', /-replace-pages$/u);
      await expect(first).toHaveAttribute('aria-disabled', 'false');
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await query.press('Enter');
      await expect(replace).toBeFocused({ timeout: 35_000 });
      if (index === 0) {
        await button(overview, t('Return to editing')).click();
        await expect(page.getByRole('region', { name: t('PDF editor'), exact: true })).toBeVisible();
        await expect(finder).toBeFocused();
      }
    }
    await overview.getByRole('textbox', { name: t('Page range to select'), exact: true }).fill('2,5');
    await button(overview, t('Select range')).click();
    await replace.click();
    const pairing = page.getByRole('dialog', { name: t('Replace page content'), exact: true });
    const intake = pairing.getByLabel(t('Add source PDFs'), { exact: true });
    await expect(intake).toBeFocused();
    await pairing.press('Escape');
    await expect(replace).toBeFocused();
    await replace.press('Enter');
    await expect(intake).toBeFocused();
    const picker = page.waitForEvent('filechooser');
    await intake.press('Enter');
    await (await picker).setFiles(file('Approved artwork.pdf', donor));
    await pairing.getByLabel(t('Source page range'), { exact: true }).fill('2,1');
    await button(pairing, t('Select by range')).click();
    const pairs = pairing.getByRole('region', { name: t('Page pairing'), exact: true }).getByRole('listitem');
    for (const [index, target, source] of [[0, 2, 2], [1, 5, 1]]) {
      await expect(pairs.nth(index)).toContainText(t('Current page {page}', { page: target }));
      await expect(button(pairs.nth(index), 'Approved artwork.pdf · ' + t('Page {page}', { page: source }))).toBeVisible();
    }
    const apply = button(pairing, t('Replace {count} pages', { count: 2 }));
    await expect(apply).toBeInViewport();
    expect(await pairing.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await apply.press('Enter');
    await expect(pairing).toHaveCount(0);
    await button(overview, t('Return to editing')).click();
    const pending = page.waitForEvent('download');
    await button(page, t('Download PDF')).click();
    const target = evidence.outputPath(locale + '-finder-replacement.pdf');
    await (await pending).saveAs(target);
    const bytes = await readFile(target);
    const [before, after] = await Promise.all([PDFDocument.load(original), PDFDocument.load(bytes)]);
    expect(refs(after)).toEqual(refs(before));
    expect(after.getForm().getTextField('Customer number').getText()).toBe('REF-000034');
    const reopen = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
    try {
      const pdf = await reopen.promise;
      const text = async (index) => (await (await pdf.getPage(index)).getTextContent()).items.map(({ str }) => str).join(' ');
      expect(await text(2)).toContain('Approved guide revision');
      expect(await text(5)).toContain('Approved service notice');
      expect(await text(2)).not.toContain('Second page');
    } finally { await reopen.destroy(); }
    expect(requests).toEqual([]);
  });
}
