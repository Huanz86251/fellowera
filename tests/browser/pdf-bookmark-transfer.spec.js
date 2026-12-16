import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import {
  bookmarkTransferFixture, duplicateTitle, ledgerTitle, retainedTitle, rotatedTitle, startupTitle, unresolvedTitle,
} from '../pdf-bookmark-transfer-fixture.mjs';

const task = 'Transfer or export bookmarks';
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = (page, name = task) => page.getByRole('dialog', { name, exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const row = (scope, title) => scope.getByRole('listitem').filter({ hasText: title });
const file = (name, bytes, mimeType = 'application/pdf') => ({ name, mimeType, buffer: Buffer.from(bytes) });

async function open(page, bytes, language = 'en') {
  await page.goto('./?lang=' + language);
  await page.locator('input[type=file]').first().setInputFiles(file('Inspection guide.pdf', bytes));
}

async function find(page, chinese = false) {
  const title = chinese ? '迁移或导出书签' : task;
  await button(page, chinese ? '查找 PDF 工具' : 'Find PDF tools').click();
  const finder = dialog(page, chinese ? '查找 PDF 工具' : 'Find a PDF tool');
  await finder.getByRole('combobox').fill(chinese ? '迁移书签' : 'copy bookmarks to another PDF');
  await finder.getByRole('option', { name: new RegExp('^' + title) }).click();
  return dialog(page, title);
}

async function load(scope, attachment, label = 'Bookmark source file') {
  const input = scope.getByLabel(label);
  await expect(input).toBeEnabled({ timeout: 15000 });
  await input.setInputFiles(attachment);
}

async function download(page, scope, name, path) {
  const pending = page.waitForEvent('download');
  await button(scope, name).click();
  await (await pending).saveAs(path);
  return readFile(path);
}

async function readOutline(bytes, check) {
  const reading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await reading.promise;
    const outline = await pdf.getOutline();
    return await check(pdf, outline);
  } finally { await reading.destroy(); }
}

test('moves a nested outline to a revised PDF with native views and one-step undo', async ({ page, baseURL }, evidence) => {
  test.setTimeout(95000);
  const source = await bookmarkTransferFixture();
  const target = await bookmarkTransferFixture({ revised: true });
  await writeFile(evidence.outputPath('transfer-original.pdf'), source);
  await writeFile(evidence.outputPath('transfer-target.pdf'), target);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, target);
  const panel = await find(page);
  await load(panel, file('Old guide.pdf', source));
  await expect(panel.getByText('4 selected', { exact: true })).toBeVisible({ timeout: 18000 });
  await expect(row(panel, duplicateTitle).getByRole('checkbox')).toBeDisabled();
  await expect(row(panel, unresolvedTitle)).toContainText('Same page label');
  await expect(row(panel, 'Ignored document action').getByRole('checkbox')).toBeDisabled();
  await button(panel, rotatedTitle).click();
  const review = panel.getByRole('region', { name: 'Review destination' });
  await expect(review.getByRole('img', { name: 'Transferred destination page' })).toBeVisible();
  await expect(review.getByText('Destination zoom · 150%')).toBeVisible();
  await button(review, 'Original PDF').click();
  await expect(review.getByRole('img', { name: 'Original bookmark page' })).toBeVisible();
  await button(panel, duplicateTitle).click();
  await button(review, 'Physical page 7 · B-1').click();
  await expect(review.getByText('Destination confirmed')).toBeVisible();
  await panel.getByRole('checkbox', { name: 'Select bookmark branch Manual reference' }).check();
  await expect(panel.getByText('6 selected', { exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('transfer-review.png'), animations: 'disabled' });
  await button(panel, 'Add selected bookmarks').click();
  await expect(panel).toBeHidden();
  await expect(button(editor(page), retainedTitle)).toBeVisible();
  const applied = await download(page, editor(page), 'Download PDF', evidence.outputPath('transfer-merged.pdf'));
  expect((await PDFDocument.load(applied)).getForm().getTextField('Current registration').getText()).toBe('P-701');
  await readOutline(applied, async (pdf, entries) => {
    expect(entries.map(({ title }) => title)).toEqual([retainedTitle, 'Field operations', startupTitle, ledgerTitle, duplicateTitle, 'Manual reference']);
    const [, , start, ledger, duplicate, link] = entries;
    expect(start.bold).toBe(true);
    expect(await pdf.getPageIndex(start.dest[0])).toBe(3);
    expect(start.dest.slice(2)).toEqual([61, 668, 1.25]);
    expect(start.items.map(({ title }) => title)).toEqual([rotatedTitle]);
    const newView = start.items[0].dest;
    expect(await pdf.getPageIndex(newView[0])).toBe(1);
    expect(newView[1].name).toBe('XYZ');
    expect(newView[2]).toBeCloseTo(181.32, 1);
    expect(newView[3]).toBeCloseTo(127, 1);
    expect(newView[4]).toBe(1.5);
    expect(await pdf.getPageIndex(ledger.dest[0])).toBe(5);
    expect(ledger.dest[1].name).toBe('FitR');
    expect(ledger.dest.slice(2)).toEqual([58, 401, 527, 685]);
    expect(await pdf.getPageIndex(duplicate.dest[0])).toBe(6);
    expect(link.url).toBe('https://example.com/guide');
    expect(await pdf.getPageLabels()).toEqual(['Cover', '2', 'i', '1', 'B-1', 'R', 'B-1', 'Z']);
  });
  await button(editor(page), 'Undo PDF edit').click();
  const undone = await download(page, editor(page), 'Download PDF', evidence.outputPath('transfer-undo.pdf'));
  await readOutline(undone, (_pdf, entries) => expect(entries.map(({ title }) => title)).toEqual([retainedTitle]));
  await button(editor(page), 'Redo PDF edit').click();
  await expect(button(editor(page), duplicateTitle)).toBeVisible();

  await button(editor(page), task).click();
  await load(panel, file('Same guide.pdf', source));
  await expect(panel.getByText('4 selected', { exact: true })).toBeVisible();
  await button(panel, 'Add selected bookmarks').click();
  await expect(panel).toBeHidden();
  await expect(page.getByText('The selected bookmarks already exist.', { exact: true })).toBeVisible();
  await open(page, applied);
  await button(page, duplicateTitle).click();
  await expect(page.getByLabel('PDF page 7', { exact: true })).toBeVisible();
  expect(outside).toEqual([]);
});

test('exports selected branches, reopens the portable file, and requires confirmation before replacing the outline', async ({ page }, evidence) => {
  test.setTimeout(85000);
  await open(page, await bookmarkTransferFixture());
  let panel = await find(page);
  await button(panel, 'Export bookmarks').click();
  await expect(panel.getByRole('checkbox', { name: 'Select bookmark branch ' + startupTitle })).toBeEnabled();
  for (const title of ['Field operations', ledgerTitle, duplicateTitle, unresolvedTitle, 'Manual reference']) {
    await panel.getByRole('checkbox', { name: 'Select bookmark branch ' + title }).uncheck();
  }
  const json = await download(page, panel, 'Download bookmark JSON', evidence.outputPath('transfer-bookmarks.json'));
  const archive = JSON.parse(json);
  expect(archive.format).toBe('strata.pdf.bookmarks');
  expect(archive.bookmarks.map(({ title }) => title)).toEqual([startupTitle, rotatedTitle]);
  expect(archive.bookmarks[1].parentId).toBe(archive.bookmarks[0].id);
  expect(archive.pages.every(({ textKey }) => /^[a-f0-9]{64}$/u.test(textKey))).toBe(true);
  expect(archive.bookmarks[0].destination.zoom).toBe(1.25);
  expect(String(json)).not.toContain('installation checklist');

  const target = await bookmarkTransferFixture({ revised: true });
  await writeFile(evidence.outputPath('replacement-target.pdf'), target);
  await open(page, target);
  panel = await find(page);
  await load(panel, file('Portable bookmarks.json', json, 'application/json'));
  await expect(panel.getByText('2 selected', { exact: true })).toBeVisible({ timeout: 18000 });
  await load(panel, file('Broken bookmarks.json', '{}', 'application/json'));
  await expect(panel.getByRole('alert')).toContainText('invalid or unsupported outline');
  await expect(panel.getByText('2 selected', { exact: true })).toBeVisible();
  await panel.getByRole('combobox', { name: 'Existing target bookmarks' }).selectOption('replace');
  await expect(button(panel, 'Replace bookmarks')).toBeDisabled();
  await panel.getByRole('checkbox', { name: /Replace 1 existing bookmark/ }).check();
  await button(panel, 'Replace bookmarks').click();
  await expect(panel).toBeHidden();
  const saved = await download(page, editor(page), 'Download PDF', evidence.outputPath('transfer-replaced.pdf'));
  await readOutline(saved, async (pdf, entries) => {
    expect(entries.map(({ title }) => title)).toEqual([startupTitle]);
    expect(await pdf.getPageIndex(entries[0].dest[0])).toBe(3);
    expect(entries[0].items.map(({ title }) => title)).toEqual([rotatedTitle]);
  });
  await button(editor(page), 'Undo PDF edit').click();
  await expect(button(editor(page), retainedTitle)).toBeVisible();
  const undone = await download(page, editor(page), 'Download PDF', evidence.outputPath('transfer-replaced-undo.pdf'));
  await readOutline(undone, (_pdf, entries) => expect(entries.map(({ title }) => title)).toEqual([retainedTitle]));
});

test('reviews an older JSON outline at 320 pixels and keeps the search after choosing a bookmark destination', async ({ page }, evidence) => {
  test.setTimeout(65000);
  await page.setViewportSize({ width: 320, height: 690 });
  await open(page, await bookmarkTransferFixture({ revised: true }), 'zh');
  const panel = await find(page, true);
  const json = JSON.stringify([
    { title: startupTitle, dest: [2, 'XYZ', 61, 668, 1.25] },
    { title: duplicateTitle, dest: [5, 'Fit'] },
    { title: 'Action outside the PDF', dest: [3, 'GoToR', 'external.pdf'] },
  ]);
  await load(panel, file('PDF24 bookmarks.json', json, 'application/json'), '书签来源文件');
  const filter = panel.getByRole('searchbox', { name: '搜索书签' });
  await filter.fill('continued');
  const inspect = button(panel, duplicateTitle);
  await inspect.click();
  const preview = panel.getByRole('region', { name: '复核书签落点' });
  await expect(preview.getByRole('img', { name: '迁移后的目标页' })).toBeVisible();
  await button(preview, '实际第 7 页 · B-1').click();
  await button(preview, '放大匹配区域').click();
  await expect(preview.getByRole('region', { name: '放大的标记区域' })).toBeVisible();
  await button(preview, '查看整页').click();
  await expect(preview.getByRole('region', { name: '放大的标记区域' })).toHaveCount(0);
  const back = button(panel, '返回书签列表');
  await expect.poll(() => back.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return rect.height >= 44 && [.2, .5, .8].every((part) =>
      node.contains(document.elementFromPoint(rect.left + rect.width * .5, rect.top + rect.height * part)));
  })).toBe(true);
  await page.screenshot({ path: evidence.outputPath('transfer-touch-review.png'), animations: 'disabled' });
  await back.click();
  await expect(inspect).toBeFocused();
  await expect(filter).toHaveValue('continued');
  await expect(row(panel, duplicateTitle).getByRole('checkbox')).toBeChecked();
  await filter.clear();
  await expect(row(panel, 'Action outside the PDF').getByRole('checkbox')).toBeDisabled();
  await expect(row(panel, startupTitle)).toContainText('实际第 4 页');
});
