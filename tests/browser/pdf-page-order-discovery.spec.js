import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { inheritedPageTreePdf } from '../pdf-page-reorder-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function choosePdf(page, control, file) {
  const picker = page.waitForEvent('filechooser');
  await control.click();
  await (await picker).setFiles(file);
}

test('adds a blank sheet matching the selected visible paper instead of the page behind the overview', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await PDFDocument.create();
  source.addPage([460, 660]).drawText('Cover');
  const target = source.addPage([500, 720]);
  target.setCropBox(24, 40, 408, 612);
  target.setRotation(degrees(90));
  target.drawText('Landscape', { x: 100, y: 180 });
  source.addPage([400, 520]).drawText('End');
  const original = Buffer.from(await source.save());
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(upload('Mixed.pdf', original));
  await button(page, 'Find PDF tools').click();
  const finder = dialog(page, 'Find a PDF tool');
  await finder.getByRole('combobox').fill('insert a blank page');
  await finder.getByRole('option', { name: /^Add blank page/u }).click();
  const overview = dialog(page, 'Page overview');
  const add = button(overview, 'Add blank page');
  await expect(add).toBeFocused({ timeout: 30_000 });
  await expect(overview.locator('.page-overview-pick')).toHaveCount(3);
  const range = overview.getByRole('textbox', { name: 'Page range to select' });
  await range.fill('1,2');
  await expect(add).toBeDisabled();
  await range.press('Enter');
  await expect(button(overview, 'Page 2')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(overview, 'Page 1')).toHaveAttribute('aria-current', 'page');
  await add.press('Enter');
  await expect(button(overview, 'Page 4')).toBeVisible();
  await button(overview, 'Return to editing').click();
  async function save() {
    const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    return readFile(await file.path());
  }
  const result = await PDFDocument.load(await save());
  expect(result.getPageCount()).toBe(4);
  expect(result.getPage(1).getRotation().angle).toBe(90);
  expect(result.getPage(2).getSize()).toEqual({ width: 612, height: 408 });
  expect(result.getPage(3).getSize()).toEqual({ width: 400, height: 520 });
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  expect(await save()).toEqual(original);
});

test('holds page operations until a typed range is confirmed or cleared', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await PDFDocument.create();
  for (let i = 1; i <= 5; i++) source.addPage([410, 520]).drawText('Record ' + i);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(upload('Records.pdf', await source.save()));
  await button(page, 'Find PDF tools').click();
  const task = dialog(page, 'Find a PDF tool').getByRole('combobox');
  await task.fill('rearrange pages');
  await task.press('Enter');
  const overview = dialog(page, 'Page overview');
  await expect(overview).toBeVisible({ timeout: 30_000 });
  const action = (name) => button(overview, name);
  const range = overview.getByRole('textbox', { name: 'Page range to select' });
  const deletion = dialog(page, 'Delete selected pages');
  const first = action('Page 1');
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await range.fill('2,4');
  await expect(range).toHaveAccessibleDescription('Select the page range for “Records.pdf” or clear it.');
  for (const name of ['Rotate right', 'Rotate left', 'Move pages', 'Duplicate selected', 'Replace pages',
    'Download selected', 'Pack as ZIP', 'Delete selected', 'Add blank page']) {
    await expect(action(name)).toBeDisabled();
  }
  await expect(overview.getByLabel('Insert another PDF')).toBeDisabled();
  await expect(first).toHaveAttribute('draggable', 'false');
  await first.press('Delete');
  await expect(deletion).toHaveCount(0);
  await range.fill('2,9');
  await expect(range).toHaveAttribute('aria-invalid', 'true');
  await expect(range).toHaveAccessibleDescription('Enter a valid page range.');
  await expect(action('Select range')).toBeDisabled();
  await expect(action('Rotate right')).toBeDisabled();
  await range.clear();
  await expect(action('Rotate right')).toBeEnabled();
  await expect(first).toHaveAttribute('draggable', 'true');
  await range.fill('2,4');
  await action('Page 3').click();
  await expect(range).toHaveValue('');
  await expect(action('Page 3')).toHaveAttribute('aria-pressed', 'true');
  await range.fill('٢،٤');
  await range.press('Enter');
  await expect(range).toHaveValue('');
  await expect(action('Page 2')).toBeFocused();
  await expect(action('Page 3')).toHaveAttribute('aria-pressed', 'false');
  await expect(action('Page 4')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Delete');
  await expect(deletion.getByText('2, 4', { exact: true })).toBeVisible();
  await button(deletion, 'Cancel').click();
  await action('Rotate right').click();
  await expect(action('Undo page operation')).toBeEnabled();
  await expect(action('Rotate right')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(action('Redo page operation')).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(action('Undo page operation')).toBeEnabled();
  await action('Return to editing').click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  const saved = await PDFDocument.load(await readFile(await file.path()));
  expect(saved.getPages().map((entry) => entry.getRotation().angle)).toEqual([0, 90, 0, 90, 0]);
});

for (const [locale, width] of [['de', 1440], ['ar', 1920]]) {
  test(`finds and moves pages from the ${locale} desktop home and PDF finders`, async ({ page }, evidence) => {
    test.setTimeout(70_000);
    await page.setViewportSize({ width, height: 960 });
    const { messages } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
    const t = (key) => messages[key] ?? key;
    const queries = locale === 'de' ? ['PDF-Seiten neu anordnen', 'ausgewählte PDF-Seiten verschieben'] :
      ['Move pages', 'Move selected pages'].map(t);
    const guide = toolHref('organize-pdf', locale);
    await page.goto(toolHref(null, locale));
    const home = page.locator('.home-tool-search').getByRole('searchbox', { name: t('Search tools'), exact: true });
    await home.fill(queries[1]);
    await expect(page.locator('.home-tool-results a').first()).toHaveAttribute('href', guide);
    await home.press('Enter');
    await expect(page).toHaveURL(new URL(guide, page.url()).href);
    await expect(button(page.locator('.tool-page-actions'), t('Choose PDF'))).toBeVisible();

    const source = await inheritedPageTreePdf({ useObjectStreams: false, rotatedParent: true });
    await writeFile(evidence.outputPath(locale + '-page-order-source.pdf'), source);
    await page.goto(toolHref('pdf-viewer', locale));
    const transfers = unexpectedPdfRequests(page, page.url());
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Move selected sheets.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
    });
    const finder = button(page, t('Find PDF tools'));
    const query = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
    const results = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true });
    const overview = dialog(page, t('Page overview'));
    for (const [index, term] of queries.entries()) {
      await finder.click();
      await query.fill(term);
      const first = results.getByRole('option').first();
      await expect(first).toHaveAttribute('id', /-organize-pages$/u);
      await expect(first).toHaveAttribute('aria-disabled', 'false');
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await query.press('Enter');
      await expect(overview).toBeVisible({ timeout: 35_000 });
      if (index === 0) {
        await button(overview, t('Return to editing')).click();
        await expect(page.getByRole('region', { name: t('PDF editor'), exact: true })).toBeVisible();
        await expect(finder).toBeFocused();
      }
    }

    const move = button(overview, t('Move pages'));
    await expect(move).toBeInViewport();
    await button(overview, t('Clear selection')).click();
    await expect(move).toBeDisabled();
    await button(overview, t('Select multiple pages')).click();
    for (const index of [1, 3]) await overview.locator('.page-overview-pick').nth(index).press('Enter');
    await expect(overview.locator('.page-overview-pick[aria-pressed=true]')).toHaveCount(2);
    await move.press('Enter');
    const position = dialog(page, t('Move selected pages'));
    const field = position.getByLabel(t('Move to position'), { exact: true });
    await expect(field).toBeFocused();
    const apply = button(position, t('Move selected'));
    await field.fill('4');
    await expect(apply).toBeDisabled();
    await field.fill('1');
    await apply.press('Enter');
    await expect(position).toHaveCount(0);
    await expect(overview.locator('.page-overview-pick').first()).toHaveAttribute('aria-pressed', 'true');
    await expect(button(overview, t('Undo page operation'))).toBeEnabled();
    await button(overview, t('Return to editing')).click();

    async function download(name) {
      const requested = page.waitForEvent('download');
      await button(page, t('Download PDF')).click();
      const path = evidence.outputPath(locale + '-' + name + '.pdf');
      await (await requested).saveAs(path);
      return readFile(path);
    }
    const result = await download('page-order-moved');
    const [before, after] = await Promise.all([PDFDocument.load(source), PDFDocument.load(result)]);
    const permutation = [1, 3, 0, 2];
    expect(after.getPages().map((entry) => entry.ref.objectNumber)).toEqual(permutation.map((index) => before.getPage(index).ref.objectNumber));
    expect(after.getPages().map((entry) => entry.getCropBox())).toEqual(permutation.map((index) => before.getPage(index).getCropBox()));
    expect(after.getPages().map((entry) => entry.getRotation().angle)).toEqual(permutation.map((index) => before.getPage(index).getRotation().angle));
    expect(after.getForm().getTextField('Account ID').getText()).toBe('00072');
    const reopen = getDocument({ data: Uint8Array.from(result), verbosity: 0 });
    try {
      const pdf = await reopen.promise;
      expect(await pdf.getPageLabels()).toEqual(['Sheet B', 'Sheet D', 'Sheet A', 'Sheet C']);
      const text = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        text.push((await (await pdf.getPage(number)).getTextContent()).items.map(({ str }) => str).join(' ').trim().split(/\s+/u).slice(0, 2).join(' '));
      }
      expect(text).toEqual(['Sheet B', 'Sheet D', 'Sheet A', 'Sheet C']);
    } finally { await reopen.destroy(); }
    await button(page, t('Undo PDF edit')).click();
    expect(await download('page-order-undo')).toEqual(Buffer.from(source));
    expect(transfers).toEqual([]);
  });
}

test('opens the organizer for qualified Japanese reordering searches on a desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 960 });
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8'));
  const t = (key) => messages[key] ?? key;
  const guide = toolHref('organize-pdf', 'ja');
  const terms = ['PDFのページを並べ替える', 'PDF内の選択したページを別の位置へ移動'];
  await page.goto(toolHref(null, 'ja'));
  const home = page.locator('.home-tool-search').getByRole('searchbox', { name: t('Search tools'), exact: true });
  for (const term of terms) {
    await home.fill(term);
    await expect(page.locator('.home-tool-results a').first()).toHaveAttribute('href', guide);
  }
  await home.press('Enter');
  await expect(page).toHaveURL(new URL(guide, page.url()).href);
  await expect(button(page.locator('.tool-page-actions'), t('Choose PDF'))).toBeVisible();
  await page.goto(toolHref('pdf-viewer', 'ja'));
  await page.locator('input[type=file]').first().setInputFiles(upload('Move selected sheets.pdf', await inheritedPageTreePdf()));
  const finder = button(page, t('Find PDF tools'));
  const query = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
  const results = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true });
  const overview = dialog(page, t('Page overview'));
  for (const [index, term] of terms.entries()) {
    await finder.click();
    await query.fill(term);
    await expect(results.getByRole('option').first()).toHaveAttribute('id', /-organize-pages$/u);
    await query.press('Enter');
    await expect(overview).toBeVisible({ timeout: 30_000 });
    await expect(button(overview, t('Move pages'))).toBeEnabled();
    if (index === 0) await button(overview, t('Return to editing')).click();
  }
});

test('reopens the organizer after replacing the guide PDF and protects the pending edits', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const original = await inheritedPageTreePdf();
  const next = await PDFDocument.create();
  for (const name of ['One', 'Two', 'Three']) next.addPage([420, 540]).drawText('Replacement ' + name);
  const replacement = await next.save();
  const file = upload('Replacement agenda.pdf', replacement);
  await page.goto(toolHref('organize-pdf', 'en'));
  await choosePdf(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Earlier agenda.pdf', original));
  const overview = dialog(page, 'Page overview');
  const discard = dialog(page, 'Discard unsaved changes?');
  const open = button(page, 'Open file');
  const undo = button(page, 'Undo PDF edit');
  const earlier = page.getByRole('heading', { name: 'Earlier agenda', exact: true });
  await expect(overview.locator('.page-overview-card')).toHaveCount(4, { timeout: 30_000 });
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();

  await choosePdf(page, open, []);
  await expect(earlier).toBeVisible();
  await expect(undo).toBeEnabled();
  await choosePdf(page, open, upload('Incomplete file.pdf', '%PDF-1.7\nunfinished'));
  await expect(page.getByText('The previous PDF is still open.', { exact: false })).toBeVisible();
  await expect(earlier).toBeVisible();
  await expect(undo).toBeEnabled();
  await choosePdf(page, open, file);
  await expect(discard).toBeVisible();
  await button(discard, 'Keep editing').click();
  await expect(earlier).toBeVisible();
  await expect(undo).toBeEnabled();
  await choosePdf(page, open, file);
  await button(discard, 'Discard changes').click();
  await expect(overview.locator('.page-overview-card')).toHaveCount(3, { timeout: 30_000 });
  await expect(page).toHaveURL(new URL(toolHref('organize-pdf', 'en'), page.url()).href);

  await overview.locator('.page-overview-pick').nth(2).click();
  await button(overview, 'Move pages').click();
  const move = dialog(page, 'Move selected pages');
  await move.getByLabel('Move to position', { exact: true }).fill('1');
  await button(move, 'Move selected').click();
  await expect(move).toHaveCount(0);
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const target = evidence.outputPath('reopened-organizer-moved.pdf');
  await (await pending).saveAs(target);
  await writeFile(evidence.outputPath('reopened-organizer-source.pdf'), replacement);
  const changed = await PDFDocument.load(await readFile(target));
  expect(changed.getPages().map((entry) => entry.ref.objectNumber)).toEqual([2, 0, 1].map((index) => next.getPage(index).ref.objectNumber));
});

test('keeps a certified replacement PDF read-only when reopening the organizer guide', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const signed = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref('organize-pdf', 'en'));
  await choosePdf(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Working draft.pdf', await inheritedPageTreePdf()));
  const overview = dialog(page, 'Page overview');
  await expect(overview).toBeVisible({ timeout: 30_000 });
  await button(overview, 'Return to editing').click();
  await choosePdf(page, button(page, 'Open file'), upload('Certified record.pdf', signed));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(overview).toHaveCount(0);
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  const pending = page.waitForEvent('download');
  await button(page, 'Download this PDF').click();
  expect(await readFile(await (await pending).path())).toEqual(signed);
});
