import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import { headingChapterTitles, headingFixture, headingSubtitles, rotatedHeadingAnchor } from '../pdf-heading-fixture.mjs';
import { taggedPagesPdf } from '../pdf-tagged-pages-fixture.mjs';

const task = 'Create bookmarks from headings';
const click = (root, name) => root.getByRole('button', { name, exact: true });
const dialog = (page, name = task) => page.getByRole('dialog', { name, exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const row = (scope, title) => scope.getByRole('listitem').filter({ hasText: title });
const find = async (page, query, label = task) => {
  await click(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill(query);
  await finder.getByRole('option', { name: new RegExp('^' + label) }).click();
};

async function open(page, bytes, language = 'en') {
  await page.goto('./?lang=' + language);
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Heading recovery.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function download(page, path) {
  const pending = page.waitForEvent('download');
  await click(editor(page), 'Download PDF').click();
  await (await pending).saveAs(path);
  return readFile(path);
}

async function inspect(bytes, read) {
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    return await read(pdf, await pdf.getOutline());
  } finally { await loading.destroy(); }
}

test('reviews headings, retains the existing parent, and downloads native caption targets after one undo and redo', async ({ page, baseURL }, evidence) => {
  test.setTimeout(80000);
  const source = await headingFixture();
  await writeFile(evidence.outputPath('headings-source.pdf'), source);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, source);
  await find(page, 'detect headings');
  const picker = dialog(page);
  const top = row(picker, headingChapterTitles[0]);
  await expect(top.getByRole('checkbox')).toBeDisabled({ timeout: 18000 });
  await expect(picker.getByRole('listitem')).toHaveCount(6);
  await expect(picker.getByText('PRESSURE (kPa)', { exact: true })).toHaveCount(0);
  await expect(picker.getByText('North station operating guide', { exact: true })).toHaveCount(0);
  const filter = picker.getByRole('searchbox', { name: 'Search titles or pages' });
  await filter.fill('Plan A');
  await expect(picker.getByRole('listitem')).toHaveCount(2);
  await click(picker, 'Preview “' + headingChapterTitles[1] + '”').click();
  await expect(picker.getByRole('img', { name: 'Page containing the heading' })).toBeVisible();
  await expect(picker.locator('.heading-preview-outline')).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('heading-review.png'), animations: 'disabled' });
  await picker.getByRole('textbox', { name: 'Bookmark title' }).fill('维护检查 / Pressure checks');
  await picker.getByRole('combobox', { name: 'Show levels' }).selectOption('1');
  await expect(picker.getByRole('listitem')).toHaveCount(1);
  await expect(filter).toHaveValue('Plan A');
  await picker.getByRole('combobox', { name: 'Show levels' }).selectOption('6');
  await row(picker, headingSubtitles[1]).getByRole('checkbox').uncheck();
  await click(picker, 'Add 4 bookmarks').click();
  await expect(picker).toBeHidden();
  const preview = editor(page);
  await expect(click(preview, '维护检查 / Pressure checks')).toBeVisible();
  await click(preview, 'Undo PDF edit').click();
  await expect(click(preview, '维护检查 / Pressure checks')).toHaveCount(0);
  await expect(click(preview, headingChapterTitles[0])).toBeVisible();
  const undone = await download(page, evidence.outputPath('headings-undo.pdf'));
  await inspect(undone, (_pdf, all) => expect(all.map(({ title }) => title)).toEqual([headingChapterTitles[0]]));
  await click(preview, 'Redo PDF edit').click();
  await expect(click(preview, '维护检查 / Pressure checks')).toBeVisible();
  const path = evidence.outputPath('headings-applied.pdf');
  const applied = await download(page, path);
  const native = await PDFDocument.load(applied);
  expect(native.getForm().getTextField('Retained ID').getText()).toBe('H-008');
  await inspect(applied, async (pdf, all) => {
    expect(await pdf.getPageLabels()).toEqual(['Cover', 'Plan A', 'Archive']);
    expect(all.map(({ title }) => title)).toEqual([headingChapterTitles[0], '维护检查 / Pressure checks', headingChapterTitles[2]]);
    expect(all[0].items.map(({ title }) => title)).toEqual([headingSubtitles[0]]);
    expect(all[1].items).toHaveLength(0);
    expect(all[2].items.map(({ title }) => title)).toEqual([headingSubtitles[2]]);
    const [ref, kind, x, y, zoom] = all[1].dest;
    expect(await pdf.getPageIndex(ref)).toBe(1);
    expect(kind.name).toBe('XYZ');
    expect(x).toBeCloseTo(rotatedHeadingAnchor[0], 1);
    expect(y).toBeCloseTo(rotatedHeadingAnchor[1], 1);
    expect(zoom ?? 0).toBe(0);
  });
  expect(outside).toEqual([]);
});

test('resolves a reused marked-content number and starts from the empty contents workflow', async ({ page }, evidence) => {
  test.setTimeout(65000);
  const source = await taggedPagesPdf('Native chapter', { pageCount: 3 });
  await open(page, source);
  await find(page, 'table of contents', 'Create contents pages');
  const empty = dialog(page, 'Create contents pages');
  await click(empty, task).click();
  const picker = dialog(page);
  await picker.getByRole('combobox', { name: 'Source' }).selectOption('tag', { timeout: 18000 });
  await expect(picker.getByRole('listitem')).toHaveCount(3);
  await expect(row(picker, 'Native chapter page 3')).toBeVisible();
  await expect(picker.getByText(/Nested chart label/)).toHaveCount(0);
  await click(picker, 'Add 3 bookmarks').click();
  await expect(picker).toBeHidden();
  const path = evidence.outputPath('tagged-headings-applied.pdf');
  await writeFile(evidence.outputPath('tagged-headings-source.pdf'), source);
  const applied = await download(page, path);
  await inspect(applied, async (pdf, all) => {
    expect(all.map(({ title }) => title)).toEqual(['Native chapter page 1', 'Native chapter page 2', 'Native chapter page 3']);
    expect((await (await pdf.getPage(3)).getStructTree()).children).not.toHaveLength(0);
  });
  await click(editor(page), 'Create contents pages').click();
  await expect(dialog(page, 'Create contents pages').getByText('Native chapter page 3', { exact: true })).toBeVisible();
});

test('keeps a Chinese touch search on returning from a heading preview', async ({ page }, evidence) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 320, height: 690 });
  await open(page, await headingFixture({ outline: false }), 'zh');
  await click(page, '查找 PDF 工具').click();
  const finder = page.getByRole('dialog', { name: '查找 PDF 工具' });
  await finder.getByRole('combobox').fill('自动书签');
  await finder.getByRole('option', { name: /^从标题生成书签/ }).click();
  const picker = dialog(page, '从标题生成书签');
  const filter = picker.getByRole('searchbox', { name: '搜索标题或页码' });
  await filter.fill('Pressure');
  const inspectButton = click(picker, '预览「2. Pressure checks」');
  await inspectButton.click();
  await expect(picker.getByRole('img', { name: '标题所在的页面' })).toBeVisible();
  const back = click(picker, '返回标题列表');
  await expect(back).toBeVisible();
  await expect.poll(() => back.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    return bounds.height >= 44 && [.2, .5, .8].every((fraction) =>
      node.contains(document.elementFromPoint(bounds.x + bounds.width * .5, bounds.y + bounds.height * fraction)));
  })).toBe(true);
  await page.screenshot({ path: evidence.outputPath('heading-touch-preview.png'), animations: 'disabled' });
  await back.click();
  await expect(filter).toHaveValue('Pressure');
  await expect(inspectButton).toBeFocused();
  await expect(picker.getByRole('listitem')).toHaveCount(1);
  await inspectButton.click();
  await click(picker, '调整跳转点').click();
  await click(picker, '在页面上选择跳转位置').press('Enter');
  await expect(picker.locator('.heading-position-pin')).toBeVisible();
  await back.click();
  await inspectButton.click();
  await expect(picker.locator('.heading-position-pin')).toBeVisible();
  await click(picker, '使用标题位置').click();
  await expect(picker.locator('.heading-preview-outline')).toBeVisible();
});
