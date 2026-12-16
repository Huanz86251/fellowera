import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { inheritedPageTreePdf } from '../pdf-page-reorder-fixture.mjs';

const task = 'rotate-pdf';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function chooseFile(page, control, file, multiple = false) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), control.click()]);
  expect(picker.isMultiple()).toBe(multiple);
  await picker.setFiles(file);
}

test('opens the localized rotation entry and downloads only the selected page changes', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(110_000);
  const source = await inheritedPageTreePdf({ useObjectStreams: false, rotatedParent: true });
  const original = await PDFDocument.load(source, { updateMetadata: false });
  const cases = [
    { locale: 'ar', width: 320, touch: true, direction: 'rtl', rotation: 'Rotate left', expected: [0, 90, 270, 0] },
    { locale: 'ja', width: 1280, touch: false, direction: 'ltr', rotation: 'Rotate right', expected: [180, 90, 90, 0] },
  ];
  for (const { locale, width, touch, direction, rotation, expected } of cases) {
    const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const text = (name) => messages[name];
    const context = await browser.newContext({ baseURL, viewport: { width, height: 820 }, isMobile: touch, hasTouch: touch });
    try {
      const page = await context.newPage();
      await page.goto(toolHref('organize-pdf', locale));
      const link = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
      await expect(link).toHaveAttribute('href', toolHref(task, locale));
      await link.click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
      await chooseFile(page, button(page.locator('.tool-page-actions'), text('Choose PDF')), upload('Inspection binder.pdf', source));
      const pages = dialog(page, text('Page overview'));
      await expect(pages).toBeVisible({ timeout: 45_000 });
      if (!touch) {
        await button(pages, text('Return to editing')).click();
        await chooseFile(page, button(page, text('Open file')), upload('Replacement binder.pdf', source), true);
        await expect(page).toHaveURL(new URL(toolHref(task, locale), baseURL).href);
        await expect(pages).toBeVisible({ timeout: 45_000 });
      }
      await expect(pages).toHaveAttribute('dir', direction);
      const firstActions = pages.locator('.page-organizer-quick .button');
      await expect(firstActions.nth(0)).toHaveAccessibleName(text('Rotate left'));
      await expect(firstActions.nth(1)).toHaveAccessibleName(text('Rotate right'));
      for (const control of [firstActions.nth(0), firstActions.nth(1)]) {
        await expect(control.locator('span')).toBeVisible();
        await expect(control).toBeInViewport();
        await expect(control).toBeEnabled();
      }
      const bounds = await pages.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await expect(pages.locator('.page-overview-pick[aria-pressed=true]')).toHaveCount(1);
      await button(pages, text('Clear selection')).click();
      await expect(firstActions.nth(0)).toBeDisabled();
      await expect(firstActions.nth(1)).toBeDisabled();

      await button(pages, text('Select multiple pages')).click();
      for (const number of [1, 3]) {
        const thumbnail = button(pages, text('Page {page}').replace('{page}', number));
        if (touch) await thumbnail.tap();
        else await thumbnail.press('Enter');
        await expect(thumbnail).toHaveAttribute('aria-pressed', 'true');
      }
      await expect(pages.locator('.page-overview-pick[aria-pressed=true]')).toHaveCount(2);
      await expect(pages.locator('.page-organizer-selection-status small')).toHaveText('1, 3');
      const turn = button(pages, text(rotation));
      if (touch) await turn.tap();
      else await turn.press('Enter');
      const undo = button(pages, text('Undo page operation'));
      const redo = button(pages, text('Redo page operation'));
      await expect(undo).toBeEnabled();
      await undo.click();
      await expect(redo).toBeEnabled();
      await redo.click();
      await expect(undo).toBeEnabled();

      await button(pages, text('Return to editing')).click();
      const [download] = await Promise.all([page.waitForEvent('download'), button(page, text('Download PDF')).click()]);
      if (!touch) expect(download.suggestedFilename()).toContain('Replacement binder');
      const target = evidence.outputPath(locale + '-rotated.pdf');
      await download.saveAs(target);
      const bytes = await readFile(target);
      const reopened = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(reopened.getPages().map((entry) => entry.getRotation().angle)).toEqual(expected);
      expect(reopened.getPages().map((entry) => entry.getCropBox())).toEqual(original.getPages().map((entry) => entry.getCropBox()));
      expect(reopened.getForm().getTextField('Account ID').getText()).toBe('00072');
      const parser = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
      try {
        const result = await parser.promise;
        const pagesInDownload = [];
        for (let number = 1; number <= result.numPages; number++) {
          const contents = await (await result.getPage(number)).getTextContent();
          pagesInDownload.push(contents.items.map((item) => item.str).join(' '));
        }
        expect(pagesInDownload).toEqual(['Sheet A', 'Sheet B', 'Sheet C', 'Sheet D']);
        expect(await result.getPageLabels()).toEqual(['Sheet A', 'Sheet B', 'Sheet C', 'Sheet D']);
      } finally { await parser.destroy(); }
    } finally { await context.close(); }
  }
});

test('keeps a certified original out of the direct page rotation entry', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await chooseFile(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Certified original.pdf', source));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(dialog(page, 'Page overview')).toHaveCount(0);
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
});

test('finds quarter-turn rotation from both Filipino desktop PDF finders', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const { messages, searchTerms } = JSON.parse(await readFile(new URL('../../src/app/locales/fil-ph.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, name) => values[name] ?? token);
  const name = PDFName.of;
  const original = await PDFDocument.load(await inheritedPageTreePdf({ useObjectStreams: false, rotatedParent: true }),
    { updateMetadata: false });
  const { context, catalog } = original;
  const root = context.nextRef();
  const item = context.register(context.obj({ Title: PDFString.of('Sheet C bookmark'), Parent: root,
    Dest: [original.getPage(2).ref, 'XYZ', 41, 333, 1] }));
  context.assign(root, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  catalog.set(name('Outlines'), root);
  const source = await original.save({ useObjectStreams: false, updateFieldAppearances: false });
  await writeFile(evidence.outputPath('filipino-desktop-rotate-source.pdf'), source);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(toolHref('pdf-viewer', 'fil-ph'));
  await chooseFile(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), upload('Inspection binder.pdf', source));

  const finder = button(page, t('Find PDF tools'));
  const query = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
  const results = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true });
  const overview = dialog(page, t('Page overview'));
  for (const [index, term] of searchTerms[task].entries()) {
    await finder.click();
    await query.fill(term);
    const first = results.getByRole('option').first();
    await expect(first).toHaveAttribute('id', /-rotate-pages$/u);
    await expect(first).toHaveAttribute('aria-disabled', 'false');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await query.press('Enter');
    await expect(overview).toHaveClass(/pdf-rotation-entry/u, { timeout: 30_000 });
    await expect(overview.locator('.page-organizer-quick .button').nth(0)).toHaveAccessibleName(t('Rotate left'));
    await expect(overview.locator('.page-organizer-quick .button').nth(1)).toHaveAccessibleName(t('Rotate right'));
    if (index === 0) {
      await button(overview, t('Return to editing')).click();
      await expect(page.getByRole('region', { name: t('PDF editor'), exact: true })).toBeVisible();
      await expect(finder).toBeFocused();
    }
  }
  await button(overview, t('Clear selection')).click();
  await button(overview, t('Select multiple pages')).click();
  for (const number of [1, 3]) await button(overview, t('Page {page}', { page: number })).press('Enter');
  await expect(overview.locator('.page-overview-pick[aria-pressed=true]')).toHaveCount(2);
  const turn = button(overview, t('Rotate right'));
  await expect(turn).toBeInViewport();
  expect(await overview.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: evidence.outputPath('filipino-desktop-rotate-controls.png') });
  await turn.press('Enter');
  await expect(button(overview, t('Undo page operation'))).toBeEnabled();
  await button(overview, t('Return to editing')).click();

  async function downloadCopy(kind) {
    const pending = page.waitForEvent('download');
    await button(page, t('Download PDF')).click();
    const path = evidence.outputPath('filipino-desktop-rotate-' + kind + '.pdf');
    await (await pending).saveAs(path);
    return readFile(path);
  }
  const bytes = await downloadCopy('result');
  const saved = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(saved.getPages().map((entry) => entry.getRotation().angle)).toEqual([180, 90, 90, 0]);
  expect(saved.getPages().map((entry) => entry.getCropBox())).toEqual(original.getPages().map((entry) => entry.getCropBox()));
  expect(saved.getForm().getTextField('Account ID').getText()).toBe('00072');
  const loading = getDocument({ data: Uint8Array.from(bytes), stopAtErrors: true });
  try {
    const pdf = await loading.promise;
    const [bookmark] = await pdf.getOutline();
    expect(bookmark.title).toBe('Sheet C bookmark');
    expect(await pdf.getPageIndex(bookmark.dest[0])).toBe(2);
    expect(bookmark.dest.slice(1)).toEqual([{ name: 'XYZ' }, 41, 333, 1]);
    expect(await pdf.getPageLabels()).toEqual(['Sheet A', 'Sheet B', 'Sheet C', 'Sheet D']);
  } finally { await loading.destroy(); }
  await button(page, t('Undo PDF edit')).click();
  expect(await downloadCopy('undo')).toEqual(Buffer.from(source));
});
