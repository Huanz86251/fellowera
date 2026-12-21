import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { navigationPacketPdf } from '../pdf-page-label-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const labelsDialog = (page) => page.getByRole('dialog', { name: 'Reader page labels', exact: true });
const labelWorker = (worker) => /\/page-labels\.worker(?:-|\.)/u.test(new URL(worker.url()).pathname);
const initialLabels = ['i', 'ii', '1', '2', 'Divider', 'Divider', 'A-1', 'A-2'];
const updatedLabels = initialLabels.slice(0, 6).concat('A-4', 'A-5');

async function open(page, bytes, language = 'en') {
  await page.goto('./?lang=' + language);
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Navigation packet.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function findLabels(page, query, name) {
  const language = name === '阅读器页码标签';
  await button(page, language ? '查找 PDF 工具' : 'Find PDF tools').click();
  await page.getByRole('combobox', { name: language ? '搜索 PDF 工具' : 'Search PDF tools', exact: true }).fill(query);
  await page.getByRole('option', { name: new RegExp('^' + name, 'u') }).click();
  return page.getByRole('dialog', { name, exact: true });
}

async function submit(scope, input, value) {
  const field = scope.getByRole('textbox', { name: input, exact: true });
  await field.fill(value);
  await expect(field).toHaveValue(value);
  await field.press('Enter');
}

async function download(page, control, filename) {
  const pending = page.waitForEvent('download');
  await control.click();
  await (await pending).saveAs(filename);
  return new Uint8Array(await readFile(filename));
}

async function labelsOf(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  try { return await (await task.promise).getPageLabels(); }
  finally { await task.destroy(); }
}

for (const [locale, direction, arrow, startingNumber] of [
  ['en', 'ltr', '→', 'Starting number'],
  ['ar', 'rtl', '←', 'رقم البداية'],
]) {
  test(`points from physical pages to their labels in ${direction} reading order`, async ({ page }, evidence) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto(toolHref('pdf-page-labels', locale));
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Navigation packet.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await navigationPacketPdf()),
    });
    const dialog = page.locator('.page-labels-dialog');
    await expect(dialog).toHaveAttribute('dir', direction, { timeout: 20_000 });
    const appendix = dialog.locator('.page-labels-list button').filter({ hasText: /A-1.*A-2/u });
    await appendix.click();
    await dialog.getByLabel(startingNumber, { exact: true }).fill('4');
    const example = dialog.locator('.page-labels-examples > span').filter({ hasText: 'A-4' });
    await expect(example).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath(`label-preview-${locale}.png`) });
    await expect(example.locator('[aria-hidden=true]')).toHaveText(arrow);
    await expect(appendix.locator('span[aria-hidden=true]')).toHaveText(arrow);
    const marker = await example.locator('[aria-hidden=true]').boundingBox();
    const label = await example.getByText('A-4', { exact: true }).boundingBox();
    expect(direction === 'rtl' ? label.x + label.width <= marker.x : marker.x + marker.width <= label.x).toBe(true);
  });
}

test('jumps by native label or physical page and disambiguates repeated divider labels by keyboard', async ({ page }) => {
  await open(page, await navigationPacketPdf());
  const location = page.locator('.pdf-location');
  const quick = button(page, 'Open page jump');
  const dialog = page.getByRole('dialog', { name: 'Jump to page' });
  await expect(location).toContainText('i');
  await quick.click();
  await expect(dialog.getByLabel('Jump to page', { exact: true })).toBeFocused();
  await submit(dialog, 'Jump to page', '1');
  await expect(location).toContainText('Page 3 of 8');
  await quick.click();
  await submit(dialog, 'Jump to page', 'Divider');
  await expect(dialog.getByRole('status')).toContainText('2 pages match');
  await expect(dialog.getByRole('button', { name: /^Divider\s*Physical page 5$/u })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(location).toContainText('Page 6 of 8');
  await expect(quick).toBeFocused();
  await quick.click();
  await submit(dialog, 'Jump to page', '#9');
  await expect(dialog.getByRole('status')).toContainText('No page matches');
  await submit(dialog, 'Jump to page', '#1');
  await expect(location).toContainText('Page 1 of 8');
  await submit(page.locator('.pdf-outline'), 'Jump to page', 'a-2');
  await expect(location).toContainText('Page 8 of 8');
});

test('stages a range, keeps pending form values and saves undo and redo as native labels', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  const input = await navigationPacketPdf();
  await writeFile(testInfo.outputPath('original-packet.pdf'), input);
  await open(page, input);
  await submit(page.locator('.pdf-outline'), 'Jump to page', 'ii');
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Customer number', { exact: true }).fill('REF-000071');
  const dialog = await findLabels(page, 'renumber pages', 'Reader page labels');
  await expect(dialog.getByRole('region', { name: 'Label ranges' })).toContainText('Divider');
  await dialog.getByRole('button', { name: /A-1.*A-2/u }).click();
  await dialog.getByLabel('Starting number').fill('4');
  await expect(dialog.locator('.page-labels-examples')).toHaveText(/#7.*A-4.*#8.*A-5/u);
  await expect(button(dialog, 'Apply to PDF')).toBeDisabled();
  await button(dialog, 'Stage range').click();
  await page.screenshot({ path: testInfo.outputPath('review-staged.png') });
  const copy = await download(page, button(dialog, 'Download labelled PDF copy'), testInfo.outputPath('navigation-copy.pdf'));
  expect(await labelsOf(copy)).toEqual(updatedLabels);
  expect((await PDFDocument.load(copy)).getForm().getTextField('Customer number').getText()).toBe('REF-000071');
  await button(dialog, 'Apply to PDF').click();
  await expect(dialog).toHaveCount(0);
  const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
  await submit(rail, 'Jump to page', 'A-5');
  await expect(rail.locator('[aria-current=page]')).toContainText('Page 8');
  const applied = await download(page, button(page, 'Download PDF'), testInfo.outputPath('navigation-applied.pdf'));
  expect(await labelsOf(applied)).toEqual(updatedLabels);
  await button(page, 'Undo PDF edit').click();
  const undone = await download(page, button(page, 'Download PDF'), testInfo.outputPath('navigation-undone.pdf'));
  expect(await labelsOf(undone)).toEqual(initialLabels);
  expect((await PDFDocument.load(undone)).getForm().getTextField('Customer number').getText()).toBe('REF-000071');
  await button(page, 'Redo PDF edit').click();
  const redone = await download(page, button(page, 'Download PDF'), testInfo.outputPath('navigation-redone.pdf'));
  expect(await labelsOf(redone)).toEqual(updatedLabels);
  await expect.poll(() => page.workers().filter(labelWorker).length).toBe(0);
  await open(page, redone);
  await submit(page.locator('.pdf-outline'), 'Jump to page', 'A-4');
  await expect(page.locator('.pdf-location')).toContainText('Page 7 of 8');
  await expect(labelsDialog(page)).toHaveCount(0);
});

test('stops preparation on a narrow display, retains a staged Unicode range and downloads after retry', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 390, height: 860 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.holdPageLabels = true;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.asset = new URL(url, location.href).pathname;
      }
      postMessage(message, ...rest) {
        if (message?.action === 'prepare' && window.holdPageLabels && this.asset.includes('page-labels.worker')) return;
        super.postMessage(message, ...rest);
      }
    };
  });
  const outbound = [];
  const localOrigin = new URL(baseURL).origin;
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) &&
        (new URL(request.url()).origin !== localOrigin || request.method() !== 'GET')) outbound.push(request.url());
  });
  await open(page, await navigationPacketPdf(), 'zh');
  const modal = await findLabels(page, '罗马数字', '阅读器页码标签');
  await expect(modal.getByLabel('页标样式')).toBeVisible();
  await modal.getByLabel('实际起始页').fill('7');
  await modal.getByLabel('实际结束页').fill('8');
  await modal.getByLabel('页标样式').selectOption('prefix');
  await modal.getByLabel('文字', { exact: true }).fill('附录章');
  await button(modal, '暂存此范围').click();
  await button(modal, '应用到 PDF').click();
  await expect.poll(() => page.workers().filter(labelWorker).length).toBe(1);
  await button(modal, '停止准备').click();
  await expect.poll(() => page.workers().filter(labelWorker).length).toBe(0);
  await expect(modal.getByRole('status')).toContainText('分段设置已保留');
  await expect(modal.getByLabel('文字', { exact: true })).toHaveValue('附录章');
  expect(await modal.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('mobile-staged.png') });
  await page.evaluate(() => { window.holdPageLabels = false; });
  const bytes = await download(page, button(modal, '下载 PDF 副本'), testInfo.outputPath('mobile-labels.pdf'));
  expect(await labelsOf(bytes)).toEqual(initialLabels.slice(0, 6).concat('附录章', '附录章'));
  await button(modal, '关闭窗口').click();
  await button(page, '关闭文件').click();
  await expect(page.getByRole('heading', { name: '全部工具', exact: true })).toBeVisible();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outbound).toEqual([]);
  // Only the two document-independent feedback flags may survive closing.
  const storage = await page.evaluate(async () => [
    localStorage.length, Object.entries(sessionStorage), (await indexedDB.databases()).length, (await caches.keys()).length,
  ]);
  const [local, flags, databases, caches] = storage;
  expect([local, databases, caches]).toEqual([0, 0, 0]);
  for (const [key, value] of flags) {
    if (key === 'fellowera.feedback.completed') expect(value).toBe('1');
    else {
      expect(key).toBe('fellowera.feedback.prompt');
      if (value !== 'seen') {
        expect(value).toMatch(/^\d{1,5}$/u);
        expect(Number(value)).toBeLessThanOrEqual(20_000);
      }
    }
  }
});

test('accepting the prefilled jump never redirects a literal # label to a different physical page', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.addPage();
  pdf.catalog.set(PDFName.of('PageLabels'), pdf.context.obj({ Nums: [
    0, { P: PDFString.of('#2') }, 1, { S: 'D' },
  ] }));
  await open(page, await pdf.save());
  const location = page.locator('.pdf-location');
  await expect(location).toContainText('#2');
  await button(page, 'Open page jump').click();
  const dialog = page.getByRole('dialog', { name: 'Jump to page' });
  await dialog.getByRole('textbox').press('Enter');
  await expect(dialog).toBeHidden();
  await expect(location).toContainText('Page 1 of 2', { timeout: 3000 });
  await button(page, 'Open page jump').click();
  await submit(dialog, 'Jump to page', '#2');
  await expect(location).toContainText('Page 2 of 2');
});
