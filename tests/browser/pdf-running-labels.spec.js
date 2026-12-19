import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { inspectRunningLabelFile, prepareRunningLabelFile } from '../../src/pdf/running-label-file.js';
import { defaultRunningLabels } from '../../src/pdf/running-labels.js';
import { splitChaptersPdf } from '../pdf-page-extract-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const tool = (page) => page.getByRole('dialog', { name: 'Headers, footers and page numbers', exact: true });
const packet = { ...defaultRunningLabels, slots: ['Service guide', '', '{date}', '', 'Packet {page} of {total}', ''],
  first: 20, padding: 4, total: 8, date: '2026-11-18' };
const workerAsset = (worker) => /\/running-labels\.worker(?:-|\.)/u.test(new URL(worker.url()).pathname);

async function load(page, bytes, lang = 'en') {
  await page.goto('./?lang=' + lang);
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Packet review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function start(page) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('start numbering after cover');
  await page.getByRole('option', { name: /^Headers, footers and page numbers/u }).click();
  await expect(tool(page).getByLabel('Pages to label')).toBeVisible();
  return tool(page);
}

async function savePdf(page, action, filename) {
  const pending = page.waitForEvent('download');
  await action.click();
  await (await pending).saveAs(filename);
  return new Uint8Array(await readFile(filename));
}

async function inspect(bytes) { return inspectRunningLabelFile(new File([bytes], 'Reopened.pdf')); }

async function textOn(bytes, pages) {
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    return await Promise.all(pages.map(async (index) => {
      const page = await pdf.getPage(index);
      return (await page.getTextContent()).items.map(({ str }) => str).join(' ');
    }));
  } finally { await loading.destroy(); }
}

test('keeps the desktop page-number dialog and its actions in place through the initial inspection', async ({ page }, proof) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await splitChaptersPdf();
  const inspectWorker = /\/running-labels\.worker(?:-[^/?]+)?\.js(?:\?.*)?$/u;
  const pending = Promise.withResolvers();
  await page.route(inspectWorker, async (route) => {
    await pending.promise;
    await route.continue().catch(() => {});
  }, { times: 1 });
  await page.goto('./add-page-numbers-to-pdf-en.html');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose PDF').click()]);
  await chooser.setFiles({ name: 'Series proof.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source) });
  const dialog = tool(page);
  const close = button(dialog, 'Close dialog');
  const preview = button(dialog, 'Preview changes');
  const layout = () => Promise.all([dialog.boundingBox(), close.boundingBox(), preview.boundingBox()]);
  try {
    await expect(dialog.getByText('Checking the current PDF…', { exact: true })).toBeVisible();
    await expect(preview).toBeDisabled();
    await expect(close).toBeFocused();
    const loading = await layout();
    pending.resolve();
    await expect(preview).toBeEnabled();
    expect(await layout()).toEqual(loading);
    await expect(close).toBeFocused();
    await dialog.getByLabel('Pages to label').fill('2-3');
    await dialog.getByLabel('Starting number').fill('39');
    await preview.click();
    const download = button(dialog, 'Download PDF copy');
    await expect(download).toBeEnabled();
    const numbered = await savePdf(page, download, proof.outputPath('numbered.pdf'));
    expect((await inspect(numbered)).labeled).toEqual([2, 3]);
    const [cover, first, second, next] = await textOn(numbered, [1, 2, 3, 4]);
    expect(cover).not.toContain('Page 39 of 8');
    expect(first).toContain('Page 39 of 8');
    expect(second).toContain('Page 40 of 8');
    expect(next).not.toContain('Page 40 of 8');
  } finally { pending.resolve(); }
});

test('prints localized default page numbers and can choose a neutral page total', async ({ page }, proof) => {
  await load(page, await splitChaptersPdf(), 'zh');
  const editor = page.getByRole('button', { name: '编辑 PDF', exact: true });
  await editor.click();
  await button(page.locator('.edit-tools-bar'), '整理页面').click();
  await button(page.locator('.edit-inspector'), '页码').click();
  const dialog = page.getByRole('dialog', { name: '页眉、页脚与页码', exact: true });
  const footer = dialog.locator('.running-slot-rows input').nth(4);
  await expect(footer).toHaveValue('第 {page} 页 / 共 {total} 页');
  await button(dialog, '1 / 8').click();
  await expect(footer).toHaveValue('{page} / {total}');
  await footer.fill('第 {page} 页 / 共 {total} 页');
  await button(dialog, '预览修改').click();
  const numbered = await savePdf(page, button(dialog, '下载 PDF 副本'), proof.outputPath('chinese-page-numbers.pdf'));
  expect((await inspect(numbered)).labeled).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  const labels = (await textOn(numbered, [1, 8])).map((text) => text.replace(/\s+/gu, ''));
  expect(labels[0]).toContain('第一页/共八页');
  expect(labels[1]).toContain('第八页/共八页');
});

test('numbers an interior range, previews a rotated crop and reopens native settings after apply and undo', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  const input = await splitChaptersPdf();
  await writeFile(testInfo.outputPath('original-packet.pdf'), input);
  await load(page, input);
  const dialog = await start(page);
  await dialog.getByLabel('Pages to label').fill('3-6');
  await dialog.getByLabel('Header left').fill(packet.slots[0]);
  await dialog.getByLabel('Header right').fill(packet.slots[2]);
  await dialog.getByLabel('Printed date').fill(packet.date);
  await dialog.getByLabel('Footer center').fill(packet.slots[4]);
  await dialog.getByLabel('Starting number').fill('20');
  await dialog.getByLabel('Minimum digits').fill('4');
  await dialog.getByLabel('Printed total').fill('8');
  const examples = dialog.getByRole('region', { name: 'First and last labels' });
  await expect(examples).toContainText('Packet 0020 of 0008');
  await expect(examples).toContainText('Packet 0023 of 0008');
  await button(dialog, 'Preview changes').click();
  const review = dialog.getByRole('region', { name: 'Header and footer preview' });
  const entry = review.getByLabel('Comparison page', { exact: true });
  await entry.fill('5');
  await entry.press('Enter');
  await expect(review.getByRole('img', { name: 'Updated page 5' })).toBeVisible();
  await expect(review.getByRole('slider')).toHaveValue('0');
  await page.screenshot({ path: testInfo.outputPath('rotated-preview.png') });
  await button(dialog, 'Apply to PDF').click();
  await expect(dialog).toHaveCount(0);
  const numbered = await savePdf(page, button(page, 'Download PDF'), testInfo.outputPath('numbered-packet.pdf'));
  expect((await inspect(numbered)).labeled).toEqual([3, 4, 5, 6]);
  const stamped = await textOn(numbered, [2, 3, 5, 6, 7]);
  expect(stamped[0]).not.toContain('Packet');
  expect(stamped[1]).toContain('Packet 0020 of 0008');
  expect(stamped[2]).toContain('Packet 0022 of 0008');
  expect(stamped[2]).toContain('BOOKMARK CONTROL 5');
  expect(stamped[3]).toContain('2026-11-18');
  expect(stamped[4]).not.toContain('Packet');

  await button(page, 'Page numbers').click();
  await expect(dialog.getByLabel('Starting number')).toHaveValue('20');
  await expect(dialog.getByLabel('Pages to label')).toHaveValue('3-6');
  await dialog.getByLabel('Pages to label').fill('5-6');
  await dialog.getByLabel('Starting number').fill('7');
  await dialog.getByLabel('Number format').selectOption('roman-upper');
  await dialog.getByRole('checkbox', { name: 'Clear FellowEra labels outside the selection' }).check();
  await button(dialog, 'Preview changes').click();
  await button(dialog, 'Apply to PDF').click();
  const updated = await savePdf(page, button(page, 'Download PDF'), testInfo.outputPath('updated-packet.pdf'));
  expect((await inspect(updated)).labeled).toEqual([5, 6]);
  const revised = await textOn(updated, [3, 5]);
  expect(revised[0]).not.toContain('Packet');
  expect(revised[1]).toContain('Packet VII of VIII');
  expect(revised[1]).not.toContain('0022');
  await button(page, 'Undo PDF edit').click();
  const restored = await savePdf(page, button(page, 'Download PDF'), testInfo.outputPath('restored-packet.pdf'));
  expect((await inspect(restored)).labeled).toEqual([3, 4, 5, 6]);
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(0);
});

test('removes selected running labels from a reopened PDF and downloads the exact reviewed copy', async ({ page }, testInfo) => {
  const input = new File([await splitChaptersPdf()], 'Packet.pdf');
  const numbered = await prepareRunningLabelFile({ file: input, selected: [3, 4, 5, 6], settings: packet,
    signal: new AbortController().signal });
  await load(page, numbered.bytes);
  const dialog = await start(page);
  await button(dialog, 'Remove FellowEra labels').click();
  await dialog.getByLabel('Pages to clear').fill('5');
  await button(dialog, 'Preview changes').click();
  const result = await savePdf(page, button(dialog, 'Download PDF copy'), testInfo.outputPath('removed-packet.pdf'));
  expect((await inspect(result)).labeled).toEqual([3, 4, 6]);
  const items = await textOn(result, [4, 5]);
  expect(items[0]).toContain('Packet 0021 of 0008');
  expect(items[1]).not.toContain('Packet 0022 of 0008');
  await button(dialog, 'Cancel').click();
  const original = await savePdf(page, button(page, 'Download PDF'), testInfo.outputPath('still-numbered-packet.pdf'));
  expect((await inspect(original)).labeled).toEqual([3, 4, 5, 6]);
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(0);
});

test('stops a real preview worker and retains a Chinese draft on a narrow screen', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 390, height: 860 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.holdLabelPreview = true;
    window.Worker = class extends NativeWorker {
      postMessage(message, ...rest) {
        if (message?.action === 'prepare' && window.holdLabelPreview &&
            new URL(this.labelAsset, location.href).pathname.includes('running-labels.worker')) return;
        super.postMessage(message, ...rest);
      }
      constructor(url, options) {
        super(url, options);
        this.labelAsset = url;
      }
    };
  });
  const audit = unexpectedPdfRequests(page, baseURL);
  await load(page, await splitChaptersPdf(), 'zh');
  await button(page, '查找 PDF 工具').click();
  await page.getByRole('combobox', { name: '搜索 PDF 工具' }).fill('跳过封面');
  await page.getByRole('option', { name: /^页眉、页脚与页码/u }).click();
  const dialog = page.getByRole('dialog', { name: '页眉、页脚与页码', exact: true });
  await dialog.getByLabel('应用页码范围').fill('5');
  await dialog.getByLabel('页眉左侧').fill('服务手册');
  await dialog.getByLabel('页脚居中').fill('第 {page} 页，共 {total} 页');
  await button(dialog, '预览修改').click();
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(1);
  await button(dialog, '停止预览').click();
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(0);
  await expect(dialog.getByText('已停止预览。可继续调整当前设置。', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('页眉左侧')).toHaveValue('服务手册');
  await page.evaluate(() => { window.holdLabelPreview = false; });
  await button(dialog, '预览修改').click();
  await expect(dialog.getByRole('img', { name: '修改后第 5 页' })).toBeInViewport({ ratio: 0.95 });
  const bounds = await dialog.evaluate((element) => [element.clientWidth, element.scrollWidth]);
  expect(bounds[1]).toBeLessThanOrEqual(bounds[0] + 1);
  await page.screenshot({ path: testInfo.outputPath('chinese-preview.png') });
  const bytes = await savePdf(page, button(dialog, '下载 PDF 副本'), testInfo.outputPath('chinese-numbered.pdf'));
  expect((await textOn(bytes, [5]))[0]).toContain('服务手册');
  expect((await textOn(bytes, [5]))[0]).toContain('第 一 页，共 八 页');
  expect(audit).toEqual([]);
  await expect.poll(() => page.workers().filter(workerAsset).length).toBe(0);
});
