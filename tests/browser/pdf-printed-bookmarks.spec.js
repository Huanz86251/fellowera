import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import { printedBookmarksFixture } from '../pdf-printed-bookmarks-fixture.mjs';

const task = 'Create bookmarks from a contents page';
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = (page, name = task) => page.getByRole('dialog', { name, exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const row = (scope, title) => scope.getByRole('listitem').filter({ hasText: title });
const inspect = (scope, title) => button(scope, 'Preview “' + title + '”');

async function open(page, bytes, language = 'en') {
  await page.goto('./?lang=' + language);
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Station guide.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function find(page, query, title = task, chinese = false) {
  const name = chinese ? '查找 PDF 工具' : 'Find a PDF tool';
  await button(page, chinese ? name : 'Find PDF tools').click();
  const finder = dialog(page, name);
  await finder.getByRole('combobox').fill(query);
  await finder.getByRole('option', { name: new RegExp('^' + title) }).click();
}

async function download(page, path) {
  const pending = page.waitForEvent('download');
  await button(editor(page), 'Download PDF').click();
  await (await pending).saveAs(path);
  return readFile(path);
}

async function readOutline(bytes, check) {
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    return await check(await pdf.getOutline(), pdf);
  } finally { await loading.destroy(); }
}

test('checks the printed row, chooses the second repeated label, and downloads native bookmark locations', async ({ page, baseURL }, evidence) => {
  test.setTimeout(85000);
  const source = await printedBookmarksFixture();
  await writeFile(evidence.outputPath('printed-source.pdf'), source);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, source);
  await find(page, 'printed contents');
  const review = dialog(page);
  await expect(review.getByText('8 matches', { exact: true })).toBeVisible({ timeout: 18000 });
  await expect(row(review, 'General notes')).toContainText('Page 4 · iv');
  await expect(row(review, '1 Station startup')).toContainText('Existing contents link');
  await expect(row(review, 'Supplemental packets').getByRole('checkbox')).toBeDisabled();
  await expect(row(review, '2 Archive logs').getByRole('checkbox')).toBeDisabled();
  await inspect(review, '2 Archive logs').click();
  await expect(review.getByRole('img', { name: 'Page containing the printed entry' })).toBeVisible();
  await expect(review.locator('.heading-preview-outline')).toBeVisible();
  await button(review, 'Use this page').click();
  await expect(button(review, /Physical page 5/u)).toBeVisible();
  await button(review, /Physical page 7/u).click();
  await expect(review.getByRole('img', { name: 'Page the bookmark will open' })).toBeVisible();
  await expect(row(review, '2 Archive logs')).toContainText('Page 7 · 1');
  await expect(row(review, '2 Archive logs').getByRole('checkbox')).toBeChecked();
  await inspect(review, '1.1 Valves and pressure checks').click();
  await expect(review.locator('.heading-preview-outline')).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('printed-review.png'), animations: 'disabled' });
  await button(review, 'Add 7 bookmarks').click();
  await expect(review).toBeHidden();
  await expect(button(editor(page), '2 Archive logs')).toBeVisible();
  const applied = await download(page, evidence.outputPath('printed-applied.pdf'));
  const native = await PDFDocument.load(applied);
  expect(native.getForm().getTextField('Station ID').getText()).toBe('P-031');
  await readOutline(applied, async ([original, notes, station, archive, appendixA, appendixB], pdf) => {
    expect([original, notes, station, archive, appendixA, appendixB].map(({ title }) => title)).toEqual([
      'Introductory reference', 'General notes', '1 Station startup', '2 Archive logs',
      'Appendix A Inspection forms', 'Appendix B Storage charts',
    ]);
    expect(await pdf.getPageLabels()).toEqual(['i', 'ii', 'iii', 'iv', '1', '2', '1', '3', 'A-1', 'A-2']);
    expect(await Promise.all([notes, station, archive, appendixA, appendixB]
      .map(async ({ dest }) => 1 + await pdf.getPageIndex(dest[0])))).toEqual([4, 5, 7, 9, 10]);
    expect(station.dest[1].name).toBe('XYZ');
    expect(station.dest.slice(2)).toEqual([61, 668, 1.25]);
    expect(station.items.map(({ title }) => title)).toEqual(['1.1 Valves and pressure checks']);
    const [ref, kind, x, y] = station.items[0].dest;
    expect(await pdf.getPageIndex(ref)).toBe(5);
    expect(kind.name).toBe('XYZ');
    expect(x).toBeCloseTo(143.32, 1);
    expect(y).toBeCloseTo(98, 1);
    expect(archive.items.map(({ title }) => title)).toEqual(['2.1 Closeout']);
    expect(await pdf.getPageIndex(archive.items[0].dest[0])).toBe(7);
    expect((await pdf.getDestination('station-section')).slice(2)).toEqual([61, 668, 1.25]);
  });
  await button(editor(page), 'Undo PDF edit').click();
  const undone = await download(page, evidence.outputPath('printed-undo.pdf'));
  await readOutline(undone, (outline) => expect(outline.map(({ title }) => title)).toEqual(['Introductory reference']));
  await button(editor(page), 'Redo PDF edit').click();
  await expect(button(editor(page), '2 Archive logs')).toBeVisible();
  await open(page, applied);
  await button(page, '2 Archive logs').click();
  await expect(page.getByLabel('PDF page 7', { exact: true })).toBeVisible();
  expect(outside).toEqual([]);
});

test('calibrates a contents list without page labels and saves the corresponding physical pages', async ({ page }, evidence) => {
  test.setTimeout(75000);
  const source = await printedBookmarksFixture({ labels: false });
  await writeFile(evidence.outputPath('printed-offset-source.pdf'), source);
  await open(page, source);
  await find(page, 'bookmarks from printed page numbers');
  const review = dialog(page);
  await expect(review.getByText('8 matches', { exact: true })).toBeVisible({ timeout: 18000 });
  await expect(button(review, 'Add 0 bookmarks')).toBeDisabled();
  const filter = review.getByRole('searchbox', { name: 'Search titles or pages' });
  await filter.fill('station');
  await inspect(review, '1 Station startup').click();
  const jump = review.getByRole('textbox', { name: 'Set destination page' });
  await expect(jump).toHaveValue('1');
  await jump.fill('#5');
  await button(review, 'Use this page').click();
  await button(review, 'Use this page to set the offset').click();
  const value = review.getByRole('textbox', { name: 'Page offset' });
  await expect(value).toHaveValue('4');
  await expect(filter).toHaveValue('station');
  await value.fill('99');
  await expect(value).toHaveAttribute('aria-invalid', 'true');
  await expect(button(review, 'Add 1 bookmark')).toBeDisabled();
  await value.fill('4');
  await filter.clear();
  await review.getByRole('combobox', { name: 'Destination status' }).selectOption('review');
  await expect(row(review, 'General notes')).toBeVisible();
  await expect(row(review, 'Supplemental packets')).toBeVisible();
  await expect(review.getByLabel('Suggested bookmarks').getByRole('listitem')).toHaveCount(2);
  await button(review, 'Add 6 bookmarks').click();
  await expect(review).toBeHidden();
  const applied = await download(page, evidence.outputPath('printed-offset-applied.pdf'));
  await readOutline(applied, async (outline, pdf) => {
    const flat = outline.flatMap((entry) => [entry, ...entry.items]);
    expect(flat.map(({ title }) => title)).toEqual(['Introductory reference', '1 Station startup', '1.1 Valves and pressure checks',
      '2 Archive logs', '2.1 Closeout', 'Appendix A Inspection forms', 'Appendix B Storage charts']);
    expect(await Promise.all(flat.map(async ({ dest }) => 1 + await pdf.getPageIndex(dest[0])))).toEqual([1, 5, 6, 7, 8, 9, 10]);
    expect(await pdf.getPageLabels()).toBeNull();
  });
});

test('keeps the filtered printed entries and manual page choice when returning from a touch preview', async ({ page }, evidence) => {
  test.setTimeout(65000);
  await page.setViewportSize({ width: 320, height: 690 });
  await open(page, await printedBookmarksFixture(), 'zh');
  await find(page, '纸面目录转书签', '从纸面目录生成书签', true);
  const review = dialog(page, '从纸面目录生成书签');
  const filter = review.getByRole('searchbox', { name: '搜索标题或页码' });
  await filter.fill('archive');
  const preview = button(review, '预览「2 Archive logs」');
  await preview.click();
  await expect(review.getByRole('img', { name: '纸面目录所在页' })).toBeVisible();
  await button(review, '选用此页').click();
  await button(review, /实际第 7 页/u).click();
  await expect(review.getByRole('img', { name: '书签要跳转到的页面' })).toBeVisible();
  const back = button(review, '返回目录条目');
  await expect.poll(() => back.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return box.height >= 44 && [.2, .5, .8].every((part) =>
      node.contains(document.elementFromPoint(box.x + box.width * .5, box.y + box.height * part)));
  })).toBe(true);
  await page.screenshot({ path: evidence.outputPath('printed-touch-preview.png'), animations: 'disabled' });
  await back.click();
  await expect(filter).toHaveValue('archive');
  await expect(preview).toBeFocused();
  await expect(row(review, '2 Archive logs').getByRole('checkbox')).toBeChecked();
  await preview.click();
  await expect(review.getByRole('img', { name: '书签要跳转到的页面' })).toBeVisible();
  await button(review, '原目录行').click();
  await expect(review.getByRole('img', { name: '纸面目录所在页' })).toBeVisible();
  const enlargement = review.getByRole('region', { name: '放大的标记区域' });
  await expect(enlargement).toBeVisible();
  await expect.poll(() => enlargement.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  await button(review, '查看整页目录').click();
  await expect(enlargement).toHaveCount(0);
  await expect(review.getByRole('img', { name: '纸面目录所在页' })).toBeVisible();
});
