import { expect, test } from '@playwright/test';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { contentsChineseTitle, pdfContentsFixture, pdfContentsFontFixture } from '../pdf-contents-fixture.mjs';

const name = PDFName.of;
const button = (page, label) => page.getByRole('button', { name: label, exact: true });
const dialog = (page) => page.getByRole('dialog', { name: 'Create contents pages', exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const choice = (scope, title) => scope.getByRole('checkbox', { name: title, exact: true });
const option = (scope, title) => scope.getByRole('combobox', { name: title, exact: true });
async function openPdf(page, bytes, filename = 'Inspection guide.pdf') {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}
async function openFinder(page) {
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('table of contents');
  return finder;
}
async function previewPdf(contents) {
  await button(contents, 'Preview contents').click();
  await expect(contents.getByRole('img', { name: 'Generated contents page 1' })).toBeVisible({ timeout: 20000 });
}
async function save(page, scope, filename) {
  const pending = page.waitForEvent('download');
  await button(scope, 'Download PDF').click();
  await (await pending).saveAs(filename);
  return PDFDocument.load(await readFile(filename));
}
function nativeLinks(pdf, page) {
  return (page.node.Annots()?.asArray() ?? []).map((ref) => pdf.context.lookup(ref, PDFDict))
    .filter((item) => item.get(name('Subtype')) === name('Link'));
}

const contentsTool = 'add-pdf-table-of-contents';
const utf8Bookmark = 'Café après révision';
const extendedContentsFont = '/engines/pdf-edit/NotoSans-Regular.ttf';
const cjkContentsFont = '/engines/pdf-edit/NotoSansCJKsc-Regular.otf';

async function contentsLanguage(locale) {
  const catalog = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => (catalog.messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
  return { catalog, t };
}

async function pdf20ContentsFixture() {
  const pdf = await PDFDocument.load(await pdfContentsFixture(), { updateMetadata: false });
  const first = pdf.catalog.lookup(name('Outlines'), PDFDict).lookup(name('First'), PDFDict);
  const child = first.lookup(name('Next'), PDFDict).lookup(name('First'), PDFDict);
  const titleBytes = Buffer.from('\uFEFF' + utf8Bookmark, 'utf8').toString('hex').match(/../gu).join(' ');
  child.set(name('Title'), PDFHexString.of(titleBytes));
  pdf.catalog.set(name('Version'), name('2.0'));
  return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
}

for (const [locale, direction, width] of [['de', 'ltr', 1920], ['ar', 'rtl', 1440]]) {
  test('opens the ' + locale + ' desktop guide and delivers a clickable PDF 2.0 bookmark title', async ({ page, baseURL }, evidence) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 920 });
    const { catalog, t } = await contentsLanguage(locale);
    const number = new Intl.NumberFormat(locale).format;
    const outside = [], optionalFontReads = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === extendedContentsFont) optionalFontReads.push(url.href);
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    const route = toolHref(contentsTool, locale);
    expect((await page.goto(route))?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalog.tools[contentsTool][0]);
    const original = await pdf20ContentsFixture();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), t('Choose PDF')).click()]);
    await picker.setFiles({ name: 'Inspection original.pdf', mimeType: 'application/pdf', buffer: original });
    const contents = page.getByRole('dialog', { name: t('Create contents pages'), exact: true });
    await expect(contents).toHaveAttribute('dir', direction);
    await expect(choice(contents, utf8Bookmark)).toBeChecked();
    await expect(contents.locator('.contents-list-heading [role=status]')).toHaveText(t('{count} links selected', { count: number(4) }));
    expect(t('Bookmark levels')).not.toBe('Bookmark levels');
    await expect(option(contents, t('Bookmark levels'))).toBeVisible();
    await expect(contents.getByLabel(t('Contents title'))).toHaveValue(direction === 'rtl' ? 'Table of contents' : t('Table of contents'));
    await option(contents, t('Insert at')).selectOption('cover');
    const paperChoice = option(contents, t('Paper size'));
    await expect(paperChoice).toHaveValue('match');
    expect(await paperChoice.evaluate((control) => {
      const context = document.createElement('canvas').getContext('2d');
      context.font = getComputedStyle(control).font;
      return control.clientWidth - context.measureText(control.selectedOptions[0].textContent).width;
    })).toBeGreaterThan(30);
    await expect(option(contents, t('Font size'))).toHaveAttribute('dir', 'ltr');
    const geometry = () => contents.evaluate((node) => ({
      width: node.getBoundingClientRect().width, overflow: node.scrollWidth - node.clientWidth,
    }));
    expect(await geometry()).toEqual({ width: 1120, overflow: 0 });
    const review = button(contents, t('Preview contents'));
    expect(t('Preview contents')).not.toBe('Preview contents');
    await review.click();
    const image = contents.getByRole('img', { name: t('Generated contents page {page}', { page: number(1) }), exact: true });
    await expect(image).toBeVisible({ timeout: 20000 });
    expect(await geometry()).toEqual({ width: 1120, overflow: 0 });
    if (process.env.STRATA_SAVE_EVIDENCE === '1') {
      await contents.screenshot({ path: evidence.outputPath(locale + '-contents-desktop-review.png') });
    }
    const download = button(contents, t('Download PDF'));
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    const bytes = await readFile(await file.path());
    const delivered = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(delivered.getForm().getTextField('Retained ID').getText()).toBe('G-007');
    const target = nativeLinks(delivered, delivered.getPage(1)).find((item) => item.lookup(name('Contents'))?.decodeText() === utf8Bookmark);
    expect(target?.lookup(name('Dest')).asArray().map(String)).toEqual([String(delivered.getPage(2).ref), '/XYZ', '186', '329', '1.5']);
    const originalDownload = button(page, t('Download this PDF'));
    await button(contents, t('Close dialog')).click();
    const [originalCopy] = await Promise.all([page.waitForEvent('download'), originalDownload.click()]);
    expect(await readFile(await originalCopy.path())).toEqual(original);
    if (locale === 'de') {
      await button(page, t('Find PDF tools')).click();
      const finder = page.getByRole('dialog', { name: t('Find a PDF tool'), exact: true });
      const input = finder.getByRole('combobox');
      await input.fill('PDF-Inhaltsverzeichnis aus Lesezeichen erstellen');
      await expect(finder.getByRole('option').first()).toHaveAttribute('id', /-contents-pages$/u);
      await input.press('Enter');
      await expect(choice(contents, utf8Bookmark)).toBeChecked();
    }
    if (process.env.STRATA_SAVE_EVIDENCE === '1') {
      await writeFile(evidence.outputPath(locale + '-contents-pdf20-source.pdf'), original);
      await writeFile(evidence.outputPath(locale + '-contents-pdf20-output.pdf'), bytes);
    }
    expect(optionalFontReads).toEqual([]);
    expect(outside).toEqual([]);
  });
}

for (const [locale, title, width] of [
  ['tr', 'İstanbul ışık ölçümü', 1920],
  ['pl', 'Zażółć gęślą jaźń', 1440],
  ['uk', 'Огляд і перевірка ґрунту', 1440],
]) {
  test('downloads selectable ' + locale + ' contents text and fetches its font on demand', async ({ page, baseURL }, evidence) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 920 });
    const { catalog, t } = await contentsLanguage(locale);
    const fonts = [], outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if ([extendedContentsFont, cjkContentsFont].includes(url.pathname)) fonts.push(url.pathname);
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await page.goto(toolHref(contentsTool, locale));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalog.tools[contentsTool][0]);
    const chinese = locale === 'pl';
    const targetPage = chinese ? 4 : 3;
    const expectedView = chinese ? ['/Fit'] : ['/XYZ', '186', '329', '1.5'];
    const original = Buffer.from(await pdfContentsFontFixture({ title, chinese }));
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), t('Choose PDF')).click()]);
    await picker.setFiles({ name: 'Language control.pdf', mimeType: 'application/pdf', buffer: original });
    const contents = page.getByRole('dialog', { name: t('Create contents pages'), exact: true });
    await expect(choice(contents, title)).toBeChecked();
    await expect(contents.getByLabel(t('Contents title'))).toHaveValue(t('Table of contents'));
    expect(t('Table of contents')).not.toBe('Table of contents');
    expect(fonts).toEqual([]);
    await option(contents, t('Insert at')).selectOption('cover');
    await button(contents, t('Preview contents')).click();
    await expect(contents.getByRole('img', { name: t('Generated contents page {page}', { page: 1 }), exact: true })).toBeVisible();
    expect(fonts.sort()).toEqual(chinese ? [extendedContentsFont, cjkContentsFont].sort() : [extendedContentsFont]);
    if (process.env.STRATA_SAVE_EVIDENCE === '1') {
      await contents.screenshot({ path: evidence.outputPath(locale + '-extended-contents-desktop.png') });
    }
    const [file] = await Promise.all([page.waitForEvent('download'), button(contents, t('Download PDF')).click()]);
    const bytes = await readFile(await file.path());
    const delivered = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const links = nativeLinks(delivered, delivered.getPage(1));
    const expectedTitles = chinese ? [title, contentsChineseTitle, t('Untitled bookmark')] : [title, t('Untitled bookmark')];
    expect(links.map((link) => link.lookup(name('Contents')).decodeText())).toEqual(expect.arrayContaining(expectedTitles));
    const target = links.find((link) => link.lookup(name('Contents')).decodeText() === title);
    expect(target.lookup(name('Dest')).asArray().map(String)).toEqual([String(delivered.getPage(targetPage - 1).ref), ...expectedView]);
    await button(contents, t('Open generated copy')).click();
    const link = button(page.locator('.pdf-sheet-wrap'), title);
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.getByLabel(t('PDF page {page}', { page: targetPage }), { exact: true })).toBeVisible();
    await expect(button(page, t('Open page jump'))).toContainText(t('Page {page} of {total}', { page: targetPage, total: 4 }));
    if (process.env.STRATA_SAVE_EVIDENCE === '1') {
      await writeFile(evidence.outputPath(locale + '-extended-contents-source.pdf'), original);
      await writeFile(evidence.outputPath(locale + '-extended-contents-output.pdf'), bytes);
    }
    expect(outside).toEqual([]);
  });
}

for (const [locale, phrase] of [
  ['pt-br', 'criar um sumário PDF a partir dos marcadores'],
  ['zh-hant', '在 PDF 插入可點擊的目錄頁'],
  ['ar', 'إنشاء صفحة جدول محتويات من الإشارات المرجعية في PDF'],
]) {
  test('opens the ' + locale + ' contents action from local search on all three surfaces', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { catalog, t } = await contentsLanguage(locale);
    await page.goto('./?lang=' + locale);
    const search = page.locator('.home-tool-search').getByRole('searchbox', { name: t('Search tools'), exact: true });
    await search.fill(phrase);
    await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', toolHref(contentsTool, locale));
    await search.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalog.tools[contentsTool][0]);
    const source = Buffer.from(await pdfContentsFixture());
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), t('Choose PDF')).click()]);
    await picker.setFiles({ name: 'Inspection original.pdf', mimeType: 'application/pdf', buffer: source });
    const contents = page.getByRole('dialog', { name: t('Create contents pages'), exact: true });
    await expect(option(contents, t('Bookmark levels'))).toBeVisible();
    await button(contents, t('Close dialog')).click();

    const findContents = async (scope) => {
      await button(scope, t('Find PDF tools')).click();
      const finder = page.getByRole('dialog', { name: t('Find a PDF tool'), exact: true });
      const input = finder.getByRole('combobox');
      await input.fill(phrase);
      const result = finder.getByRole('option').first();
      await expect(result).toHaveAttribute('id', /-contents-pages$/u);
      await expect(result).toHaveAttribute('aria-disabled', 'false');
      await input.press('Enter');
      await expect(option(contents, t('Bookmark levels'))).toBeVisible();
    };
    await findContents(page);
    await button(contents, t('Close dialog')).click();
    await button(page, t('Fill form')).click();
    await findContents(page.getByRole('region', { name: t('PDF editor'), exact: true }));
  });
}

test('recovers a typed Arabic contents title with localized guidance and keeps the selected settings', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { t } = await contentsLanguage('ar');
  await page.goto(toolHref(contentsTool, 'ar'));
  const input = Buffer.from(await pdfContentsFixture());
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), t('Choose PDF')).click()]);
  await picker.setFiles({ name: 'Title control.pdf', mimeType: 'application/pdf', buffer: input });
  const contents = page.getByRole('dialog', { name: t('Create contents pages'), exact: true });
  const title = contents.getByLabel(t('Contents title'));
  const placement = option(contents, t('Insert at'));
  const levels = option(contents, t('Bookmark levels'));
  const search = contents.getByRole('searchbox', { name: t('Search contents bookmarks'), exact: true });
  await placement.selectOption('cover');
  await levels.selectOption('1');
  await search.fill('Station');
  const unsupportedTitle = 'فهرس المراجعة 42 / 15';
  await title.fill(unsupportedTitle);
  const preview = button(contents, t('Preview contents'));
  await preview.click();
  const guidance = 'The local PDF font cannot draw this title. Edit it and preview again.';
  expect(t(guidance)).not.toBe(guidance);
  await expect(contents.getByRole('alert')).toHaveText(t(guidance));
  await expect(title).toBeFocused();
  await expect(title).toHaveValue(unsupportedTitle);
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(title).toHaveAccessibleDescription(t(guidance));
  await contents.getByText(t('Technical details'), { exact: true }).click();
  const diagnostic = contents.locator('.structured-diagnostic p');
  await expect(diagnostic).toHaveAttribute('lang', 'en');
  await expect(diagnostic).toHaveAttribute('dir', 'ltr');
  await expect(diagnostic).toContainText('The PDF font could not draw these contents characters:');
  if (process.env.STRATA_SAVE_EVIDENCE === '1') await contents.screenshot({ path: evidence.outputPath('arabic-title-recovery.png') });
  await button(contents, t('Use default title')).click();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Table of contents');
  await expect(title).not.toHaveAttribute('aria-invalid');
  await expect(placement).toHaveValue('cover');
  await expect(levels).toHaveValue('1');
  await expect(search).toHaveValue('Station');
  await expect(choice(contents, 'Station overview')).toBeChecked();
  expect(await contents.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await preview.click();
  await expect(contents.locator('.generated-pdf-preview img')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(contents, t('Download PDF')).click()]);
  const bytes = await readFile(await download.path());
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(pdf.getForm().getTextField('Retained ID').getText()).toBe('G-007');
  const links = nativeLinks(pdf, pdf.getPage(1));
  expect(links.map((link) => link.lookup(name('Contents')).decodeText())).toEqual(['Station overview', 'Archive appendix']);
  await button(contents, t('Close dialog')).click();
  const [original] = await Promise.all([page.waitForEvent('download'), button(page, t('Download this PDF')).click()]);
  expect(await readFile(await original.path())).toEqual(input);
  if (process.env.STRATA_SAVE_EVIDENCE === '1') {
    await writeFile(evidence.outputPath('arabic-title-recovery-source.pdf'), input);
    await writeFile(evidence.outputPath('arabic-title-recovery-output.pdf'), bytes);
  }
});

test('reviews a bilingual multi-page contents copy, preserves selection and activates the exact rotated target', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65000);
  const source = await pdfContentsFixture({ count: 62, chinese: true });
  await writeFile(evidence.outputPath('contents-source.pdf'), source);
  const outbound = unexpectedPdfRequests(page, baseURL), fonts = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if ([extendedContentsFont, cjkContentsFont].includes(url.pathname)) fonts.push(url.pathname);
  });
  await openPdf(page, source);
  await button(page, 'Create contents pages').click();
  const contents = dialog(page), search = contents.getByRole('searchbox', { name: 'Search contents bookmarks' });
  await expect(contents.getByText('2 entries have no usable destination in this PDF.')).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await search.fill('Vendor website');
  await expect(choice(contents, 'Vendor website')).toBeDisabled();
  await search.fill('checkpoint 04');
  await choice(contents, 'Inspection checkpoint 04').uncheck();
  await option(contents, 'Bookmark levels').selectOption('1');
  await expect(contents.getByText('2 links selected')).toBeVisible();
  await option(contents, 'Bookmark levels').selectOption('128');
  await expect(search).toHaveValue('checkpoint 04');
  await expect(choice(contents, 'Inspection checkpoint 04')).not.toBeChecked();
  await search.clear();
  await contents.getByLabel('Contents title').fill('巡检手册目录');
  await option(contents, 'Insert at').selectOption('cover');
  await page.screenshot({ path: evidence.outputPath('contents-settings.png'), animations: 'disabled' });
  await previewPdf(contents);
  await button(contents, 'Next created page').click();
  await expect(contents.getByRole('img', { name: 'Generated contents page 2' })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('contents-preview.png'), animations: 'disabled' });
  const filename = evidence.outputPath('contents-delivery.pdf');
  const delivered = await save(page, contents, filename);
  const originals = 3, added = delivered.getPageCount() - originals;
  expect(added).toBeGreaterThan(1);
  const pages = delivered.getPages();
  const generated = pages.slice(1, 1 + added).flatMap((pdfPage) => nativeLinks(delivered, pdfPage));
  expect(generated).toHaveLength(65);
  const target = generated.find((item) => item.lookup(name('Contents'))?.decodeText() === contentsChineseTitle);
  const values = target.lookup(name('Dest')).asArray();
  expect(values[0]).toEqual(pages[added + 1].ref);
  expect(values.slice(1).map(String)).toEqual(['/XYZ', '186', '329', '1.5']);
  expect(delivered.getForm().getTextField('Retained ID').getText()).toBe('G-007');
  await button(contents, 'Close dialog').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.locator('input[type=file]').first().setInputFiles(filename);
  await expect(button(page, 'Open page jump')).toContainText('Page 1 of ' + pages.length);
  await button(page, 'Next PDF page').click();
  await expect(page.getByLabel('PDF page 2', { exact: true })).toBeVisible();
  await button(page.locator('.pdf-sheet-wrap'), contentsChineseTitle).click();
  await expect(page.getByLabel('PDF page ' + (added + 2), { exact: true })).toBeVisible();
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  expect(fonts).toContain(cjkContentsFont);
  expect(fonts).not.toContain(extendedContentsFont);
  expect(outbound).toEqual([]);
});

test('inserts before a chosen logical page in the editor and restores the working copy with undo', async ({ page }, evidence) => {
  test.setTimeout(65000);
  const source = await pdfContentsFixture();
  await openPdf(page, source);
  await button(page, 'Fill form').click();
  const workbench = editor(page);
  await workbench.getByRole('textbox', { name: 'Retained ID', exact: true }).first().fill('G-082');
  const finder = await openFinder(workbench);
  await finder.getByRole('combobox').press('Enter');
  const contents = dialog(page);
  await option(contents, 'Insert at').selectOption('before');
  await contents.getByRole('textbox', { name: 'Page to insert before' }).fill('Plan A');
  await expect(button(contents, 'Preview contents')).toBeDisabled();
  await button(contents, 'Use page').click();
  await option(contents, 'Numbers printed in the contents').selectOption('physical');
  await previewPdf(contents);
  await button(contents, 'Insert into this PDF').click();
  await expect(contents).toBeHidden();
  await expect(workbench.getByRole('img', { name: 'Preview of page 2', exact: true })).toBeVisible();
  await button(workbench, 'Undo PDF edit').click();
  const reverted = await save(page, workbench, evidence.outputPath('contents-undo.pdf'));
  expect(reverted.getPageCount()).toBe(3);
  expect(reverted.getForm().getTextField('Retained ID').getText()).toBe('G-082');
  await button(workbench, 'Redo PDF edit').click();
  const applied = await save(page, workbench, evidence.outputPath('contents-applied.pdf'));
  expect(applied.getPageCount()).toBe(4);
  expect(applied.getForm().getTextField('Retained ID').getText()).toBe('G-082');
  expect(nativeLinks(applied, applied.getPage(1))).toHaveLength(4);
});

test('stops the local worker, retains choices and keeps narrow preview controls tappable', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(65000);
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.addInitScript(() => {
      const ActualWorker = Worker;
      window.contentsWorkers = { active: 0, held: 0, pause: true };
      Worker = class extends ActualWorker {
        constructor(url, options) {
          const file = new URL(url, location.href).pathname.split('/').at(-1);
          super(url, options);
          this.contents = file.startsWith('pdf-contents.worker');
          if (this.contents) window.contentsWorkers.active++;
        }
        postMessage(message, transfer) {
          if (this.contents && message?.action === 'prepare' && window.contentsWorkers.pause) {
            window.contentsWorkers.held++;
            return;
          }
          return super.postMessage(message, transfer);
        }
        terminate() {
          if (this.contents) {
            window.contentsWorkers.active--;
            this.contents = false;
          }
          super.terminate();
        }
      };
    });
    await openPdf(page, await pdfContentsFixture(), 'Mobile contents.pdf');
    const finder = await openFinder(page);
    await finder.getByRole('combobox').press('Enter');
    const contents = dialog(page), search = contents.getByRole('searchbox');
    await search.fill('Pressure valve');
    await contents.getByLabel('Contents title').fill('Mobile manual');
    await button(contents, 'Preview contents').click();
    await expect.poll(() => page.evaluate(() => window.contentsWorkers.held)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.contentsWorkers.active)).toBe(1);
    await button(contents, 'Stop preview').click();
    await expect.poll(() => page.evaluate(() => window.contentsWorkers.active)).toBe(0);
    await expect(contents.getByText('Preview stopped. Your choices are still available.')).toBeVisible();
    await expect(search).toHaveValue('Pressure valve');
    await page.evaluate(() => { window.contentsWorkers.pause = false; });
    await previewPdf(contents);
    await button(contents, 'Download PDF').scrollIntoViewIfNeeded();
    await expect(button(contents, 'Review bookmarks')).toBeEnabled();
    const controls = await contents.locator('.dialog-heading .icon-button, .contents-footer .button').evaluateAll((nodes) =>
      nodes.map((control) => {
        const { left, width, top, bottom, height } = control.getBoundingClientRect();
        const x = left + width / 2;
        return { height, upper: control.contains(document.elementFromPoint(x, top + 1)),
          lower: control.contains(document.elementFromPoint(x, bottom - 1)) };
      }));
    expect(controls).toHaveLength(4);
    for (const control of controls) {
      expect(control.height).toBeGreaterThanOrEqual(44);
      expect(control).toMatchObject({ upper: true, lower: true });
    }
    await page.screenshot({ path: evidence.outputPath('contents-mobile.png'), animations: 'disabled' });
    await button(contents, 'Review bookmarks').click();
    await expect(search).toHaveValue('Pressure valve');
    await button(contents, 'View generated pages').click();
    await expect(contents.getByRole('img', { name: 'Generated contents page 1' })).toBeVisible();
    await save(page, contents, evidence.outputPath('contents-mobile.pdf'));
    await button(contents, 'Close dialog').click();
    await expect.poll(() => page.evaluate(() => window.contentsWorkers.active)).toBe(0);
    await openPdf(page, await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url)), 'Signed contents.pdf');
    const protectedFinder = await openFinder(page);
    await expect(protectedFinder.getByRole('option', { name: /Create contents pages/ })).toHaveAttribute('aria-disabled', 'true');
  } finally { await page.close(); }
});
