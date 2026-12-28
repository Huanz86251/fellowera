import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { PDFDocument, PDFName, PDFNumber, PDFString, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref, webLocale } from '../../src/app/web-locales.js';
import { prepareRunningLabelFile } from '../../src/pdf/running-label-file.js';
import { defaultRunningLabels } from '../../src/pdf/running-labels.js';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name = 'Number multiple PDFs') => page.getByRole('dialog', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const labelWorker = (worker) => /\/running-labels\.worker(?:-|\.)/u.test(new URL(worker.url()).pathname);

async function expectBatchClosed(page) {
  await expect.poll(() => page.workers().some(labelWorker)).toBe(false);
  // The shared PDF.js parser stays warm for 15 seconds between previews.
  await expect.poll(() => page.workers().map(worker => worker.url()), { timeout: 20_000 }).toEqual([]);
}

async function volume(label, pages, rotated = false) {
  const pdf = await PDFDocument.create();
  for (let number = 1; number <= pages; number++) {
    const page = pdf.addPage([460, 630]);
    page.drawText(label + ' body ' + number, { x: 70, y: 380, size: 19 });
    if (rotated && number === 2) {
      page.setRotation(degrees(90));
      page.setCropBox(12, 15, 420, 600);
    }
  }
  const first = pdf.getPage(0);
  const field = pdf.getForm().createTextField('Case identifier');
  field.setText('COURT-031');
  field.addToPage(first, { x: 82, y: 270, width: 140, height: 22 });
  const named = pdf.context.obj({ Names: [PDFString.of('local-reference'), [first.ref, 'Fit']] });
  pdf.catalog.set(PDFName.of('Names'), pdf.context.obj({ Dests: named }));
  first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [68, 372, 200, 406],
    Dest: PDFString.of('local-reference') })));
  return pdf.save();
}

async function download(page, trigger, path) {
  const [event] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  if (path) await event.saveAs(path);
  return new Uint8Array(await readFile(await event.path()));
}

async function members(archive) {
  const reader = new ZipReader(new BlobReader(new Blob([archive])));
  try {
    return await Promise.all((await reader.getEntries()).map(async (entry) => [entry.filename, await entry.getData(new Uint8ArrayWriter())]));
  } finally { await reader.close(); }
}

async function texts(bytes) {
  const reading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const pdf = await reading.promise;
    return await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) =>
      (await (await pdf.getPage(index + 1)).getTextContent()).items.map(({ str }) => str).join(' ')));
  } finally { await reading.destroy(); }
}

async function findTool(page, query, name) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill(query);
  await page.getByRole('option', { name: new RegExp('^' + name, 'u') }).click();
}

test('opens the localized Bates batch from the chooser or a drop and exports the selected ranges', async ({ browser, baseURL }, info) => {
  test.setTimeout(65_000);
  const locale = 'ar';
  const number = new Intl.NumberFormat(webLocale(locale).tag).format;
  const { messages, tools, searchTerms } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const tr = (key, values) => messages[key].replace(/\{([a-z]+)\}/gu, (placeholder, name) => values?.[name] ?? placeholder);
  const task = 'pdf-bates-numbering';
  const [one, two] = await Promise.all([volume('First intake', 2), volume('Second intake', 3, true)]);
  const names = ['Volume One.pdf', 'Volume Two.pdf'];
  const files = [file(names[0], one), file(names[1], two)];
  await Promise.all(files.map(({ name, buffer }) => writeFile(info.outputPath(name), buffer)));
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const requests = unexpectedPdfRequests(page, baseURL);
  try {
    await page.goto(toolHref(null, locale));
    const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
    await search.fill(searchTerms[task][0]);
    const route = toolHref(task, locale);
    await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route);
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(route, baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
    const choose = button(page, tr('Choose PDFs'));
    const batch = dialog(page, tr('Number multiple PDFs'));
    const native = () => Promise.all([page.waitForEvent('filechooser'), choose.tap()]).then(([picker]) => picker);
    const cancelled = await native();
    expect(cancelled.isMultiple()).toBe(true);
    await cancelled.setFiles([]);
    await expect(batch).toHaveCount(0);
    await (await native()).setFiles([...files, file('Empty.pdf', new Uint8Array())]);
    await expect(batch).toHaveAttribute('dir', 'rtl', { timeout: 20_000 });
    const rows = batch.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    const prepare = button(batch, tr('Prepare and preview'));
    await expect(prepare).toBeEnabled({ timeout: 20_000 });
    await expect(batch.getByText(tr('{count} empty or oversized files were left out.', { count: number(1) }))).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(batch).toHaveCount(0);
    await expect(choose).toBeFocused();

    const dataTransfer = await page.evaluateHandle((dropped) => {
      const transfer = new DataTransfer();
      for (const { name, bytes } of dropped) transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
      return transfer;
    }, files.map(({ name, buffer }) => ({ name, bytes: Array.from(buffer) })));
    const surface = page.locator('.tool-landing');
    await surface.dispatchEvent('dragenter', { dataTransfer });
    await surface.dispatchEvent('dragover', { dataTransfer });
    await expect(page.locator('.drop-overlay span')).toHaveText('PDF');
    await surface.dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
    await expect(prepare).toBeEnabled({ timeout: 20_000 });
    await expect(rows).toHaveCount(2);
    await expect(page.locator('.pdf-location')).toHaveCount(0);
    const range = batch.getByLabel(tr('Pages to number in {name}', { name: names[1] }), { exact: true });
    await range.fill('4');
    await expect(range).toHaveAttribute('aria-invalid', 'true');
    await expect(prepare).toBeDisabled();
    await range.fill('٢-');
    await button(rows.nth(1), tr('Move up {name}', { name: names[1] })).tap();
    await expect(rows.first()).toBeFocused();
    await expect(rows.first()).toContainText(names[1]);
    await batch.getByLabel(tr('Prefix'), { exact: true }).fill('CASE-');
    await batch.getByLabel(tr('Starting number'), { exact: true }).fill('50');
    await expect(rows.first()).toContainText('CASE-000050 – CASE-000051');
    await expect(rows.last()).toContainText('CASE-000052 – CASE-000053');
    const fits = () => batch.evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
    expect(await fits()).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-bates-settings.png') });
    await prepare.tap();
    const preview = batch.getByRole('region', { name: tr('Numbered PDF preview'), exact: true });
    await expect(preview).toBeVisible({ timeout: 20_000 });
    await expect(preview.getByRole('img', { name: tr('{version} page {page}', { version: tr('Numbered'), page: number(2) }), exact: true })).toBeVisible();
    const zip = button(batch, tr('Download ZIP'));
    await expect(zip).toBeEnabled();
    expect(await fits()).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-bates-preview.png') });
    const index = await download(page, button(batch, tr('Download index')), info.outputPath('numbering-index.csv'));
    const downloaded = await members(await download(page, zip, info.outputPath('numbered-pdfs.zip')));
    expect(downloaded.map(([name]) => name)).toEqual(['Volume Two - 000050-000051.pdf', 'Volume One - 000052-000053.pdf', 'numbering-index.csv']);
    expect(downloaded[2][1]).toEqual(index);
    const csv = new TextDecoder().decode(index);
    expect(csv).toContain('Volume Two - 000050-000051.pdf,Volume Two.pdf,3,2-3,CASE-000050,CASE-000051,');
    for (const [name, bytes] of downloaded.slice(0, 2)) {
      expect(csv).toContain(createHash('sha256').update(bytes).digest('hex'));
      await writeFile(info.outputPath(name), bytes);
      expect((await PDFDocument.load(bytes)).getForm().getTextField('Case identifier').getText()).toBe('COURT-031');
    }
    const references = async (bytes) => (await texts(bytes)).map((pageText) => /CASE-\d{6}/u.exec(pageText)?.[0] ?? null);
    expect(await references(downloaded[0][1])).toEqual([null, 'CASE-000050', 'CASE-000051']);
    expect(await references(downloaded[1][1])).toEqual(['CASE-000052', 'CASE-000053']);
    await button(batch, tr('Close dialog')).tap();
    await expect(choose).toBeFocused();
    expect(requests).toEqual([]);
  } finally { await context.close(); }
});

test('numbers two separate volumes in reviewed order and downloads the exact preview files and index', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(65_000);
  const requests = [], errors = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== new URL(baseURL).origin || request.method() !== 'GET')) requests.push(request.url());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  const [one, two] = await Promise.all([volume('Volume One', 2), volume('Volume Two', 3, true)]);
  await writeFile(testInfo.outputPath('volume-one.pdf'), one);
  await writeFile(testInfo.outputPath('volume-two.pdf'), two);
  await page.goto('./?lang=en');
  await button(page, 'Number multiple PDFs').click();
  const batch = dialog(page);
  await batch.getByLabel('Choose PDFs to number').setInputFiles([file('Volume One.pdf', one), file('Volume Two.pdf', two)]);
  await batch.getByLabel('Prefix', { exact: true }).fill('CASE-');
  await batch.getByLabel('Suffix', { exact: true }).fill('-A');
  await batch.getByLabel('Starting number').fill('50');
  const rows = batch.getByRole('listitem');
  await expect(rows.nth(0)).toContainText('CASE-000050-A – CASE-000051-A');
  await expect(rows.nth(1)).toContainText('CASE-000052-A – CASE-000054-A');
  await button(rows.nth(1), 'Move up Volume Two.pdf').focus();
  await page.keyboard.press('Enter');
  await expect(rows.nth(0)).toContainText('Volume Two.pdf');
  await expect(rows.nth(0)).toHaveText(/CASE-000050-A – CASE-000052-A/u);
  await expect(rows.nth(1)).toHaveText(/CASE-000053-A – CASE-000054-A/u);
  await expect(rows.nth(0)).toBeFocused();
  await button(batch, 'Prepare and preview').click();
  await expect(batch.getByRole('img', { name: 'Numbered page 1' })).toBeVisible();
  const comparisonPage = batch.getByRole('textbox', { name: 'Comparison page', exact: true });
  await comparisonPage.fill('2');
  await comparisonPage.press('Enter');
  const rotated = batch.getByRole('img', { name: 'Numbered page 2' });
  await expect(rotated).toBeVisible();
  await button(batch, 'Show number area').click();
  await expect.poll(() => rotated.evaluate((image) => image.naturalWidth / image.naturalHeight)).toBeGreaterThan(6);
  await expect(comparisonPage).toHaveValue('2');
  await expect(batch.getByText('CASE-000055-A', { exact: true })).toBeVisible();
  const single = await download(page, button(batch, 'Download this PDF'), testInfo.outputPath('previewed-volume-two.pdf'));
  const index = await download(page, button(batch, 'Download index'), testInfo.outputPath('numbering-index.csv'));
  const zip = await download(page, button(batch, 'Download ZIP'), testInfo.outputPath('numbered-volumes.zip'));
  const zipMembers = await members(zip);
  expect(zipMembers.map(([name]) => name)).toEqual(['Volume Two - 000050-000052.pdf', 'Volume One - 000053-000054.pdf', 'numbering-index.csv']);
  expect(zipMembers[0][1]).toEqual(single);
  expect(zipMembers[2][1]).toEqual(index);
  const csv = new TextDecoder().decode(index);
  for (const [name, data] of zipMembers.slice(0, 2)) {
    expect(csv).toContain(name);
    expect(csv).toContain(createHash('sha256').update(data).digest('hex'));
    const native = await PDFDocument.load(data);
    expect(native.getForm().getTextField('Case identifier').getText()).toBe('COURT-031');
  }
  expect((await texts(single)).map((pageText) => /CASE-\d{6}-A/u.exec(pageText)?.[0])).toEqual(['CASE-000050-A', 'CASE-000051-A', 'CASE-000052-A']);
  expect((await PDFDocument.load(single)).getPage(1).getRotation().angle).toBe(90);
  await button(batch, 'Close dialog').click();
  await expectBatchClosed(page);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test('keeps batch settings and retries when the saved footer overlaps a rotated page number', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  const source = await PDFDocument.create();
  source.addPage([650, 770]);
  const cropped = source.addPage([420, 260]);
  cropped.setCropBox(30, 25, 380, 220);
  cropped.setRotation(degrees(270));
  cropped.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
  const existing = await prepareRunningLabelFile({
    file: new File([await source.save()], 'Plans.pdf', { type: 'application/pdf' }),
    selected: [1, 2],
    settings: { ...defaultRunningLabels, slots: ['', '', '', 'PROJECT ARCHIVE / APPROVED', '', ''], font: 'mono', size: 14 },
    signal: new AbortController().signal,
  });
  expect(existing.status).toBe('ready');
  const first = await PDFDocument.create();
  first.addPage([600, 730]);
  await page.goto('./?lang=en');
  await button(page, 'Number multiple PDFs').click();
  const batch = dialog(page);
  await batch.getByLabel('Choose PDFs to number').setInputFiles([
    file('First volume.pdf', await first.save()), file('Plans with footer.pdf', existing.bytes),
  ]);
  const prefix = batch.getByLabel('Prefix', { exact: true });
  await prefix.fill('CASE-');
  const position = batch.getByRole('combobox', { name: /Page position/u });
  await position.selectOption({ label: 'Footer center' });
  await batch.getByText('Font, color and margins', { exact: true }).click();
  await batch.getByRole('combobox', { name: /^Font/u }).selectOption('mono');
  await batch.getByLabel('Text size (pt)').fill('16');
  const prepare = button(batch, 'Prepare and preview');
  await prepare.click();
  await expect(batch.getByRole('alert')).toContainText('Plans with footer.pdf · This position on page 2 already has a FellowEra label.');
  await expect(button(batch, 'Download ZIP')).toHaveCount(0);
  await expect(batch.getByRole('listitem')).toHaveCount(2);
  await expect(prefix).toHaveValue('CASE-');
  await expect(position).toHaveValue('4');

  await position.selectOption({ label: 'Footer right' });
  await prepare.click();
  const compressed = await download(page, button(batch, 'Download ZIP'), testInfo.outputPath('numbered-after-retry.zip'));
  const files = await members(compressed);
  expect(files.map(([name]) => name)).toEqual([
    'First volume - 000001.pdf', 'Plans with footer - 000002-000003.pdf', 'numbering-index.csv',
  ]);
  const printed = await texts(files[1][1]);
  expect(printed[0]).toMatch(/PROJECT\s+ARCHIVE\s+\/\s+APPROVED/u);
  expect(printed[0]).toContain('CASE-000002');
  expect(printed[1]).toMatch(/PROJECT\s+ARCHIVE\s+\/\s+APPROVED/u);
  expect(printed[1]).toContain('CASE-000003');
});

test('numbers the current editing copy, keeps its original running text and removes only the batch marks', async ({ page }, testInfo) => {
  test.setTimeout(70_000);
  const signal = new AbortController().signal;
  const source = new File([await fillableWorkOrderPdf()], 'Work order.pdf', { type: 'application/pdf' });
  const header = await prepareRunningLabelFile({ file: source, selected: [1], settings: {
    ...defaultRunningLabels, slots: ['Work order header', '', '', '', '', ''],
  }, signal });
  expect(header.status).toBe('ready');
  await writeFile(testInfo.outputPath('work-order-header.pdf'), header.bytes);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles(file('Work order.pdf', header.bytes));
  await findTool(page, 'Bates numbering', 'Number multiple PDFs');
  await expect(dialog(page).getByRole('listitem')).toContainText('Work order.pdf');
  await expect(button(dialog(page), 'Prepare and preview')).toBeEnabled();
  await button(dialog(page), 'Close dialog').click();
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Applicant', { exact: true }).fill('Current application');
  await findTool(page, 'Bates numbering', 'Number multiple PDFs');
  const batch = dialog(page);
  await batch.getByLabel('Prefix', { exact: true }).fill('EX-');
  await batch.getByLabel('Page position').selectOption('0');
  await button(batch, 'Prepare and preview').click();
  await expect(batch.getByRole('alert')).toContainText('already has a FellowEra label');
  await batch.getByLabel('Page position').selectOption('5');
  await button(batch, 'Prepare and preview').click();
  await expect(batch.getByRole('img', { name: 'Numbered page 1' })).toBeVisible();
  const bytes = await download(page, button(batch, 'Download this PDF'), testInfo.outputPath('work-order-numbered.pdf'));
  expect((await PDFDocument.load(bytes)).getForm().getTextField('Applicant').getText()).toBe('Current application');
  expect((await texts(bytes))[0]).toContain('Work order header');
  expect((await texts(bytes))[0]).toContain('EX-000001');
  await button(batch, 'Close dialog').click();
  await page.reload();
  await page.getByLabel('Choose a local file').setInputFiles(file('Work order numbered.pdf', bytes));
  await findTool(page, 'header and footer', 'Headers, footers and page numbers');
  const labels = dialog(page, 'Headers, footers and page numbers');
  await button(labels, 'Remove batch numbers').click();
  await button(labels, 'Preview changes').click();
  await expect(labels.getByRole('img', { name: 'Updated page 1' })).toBeVisible();
  const stripped = await download(page, button(labels, 'Download PDF copy'), testInfo.outputPath('batch-mark-removed.pdf'));
  expect((await texts(stripped))[0]).toContain('Work order header');
  expect((await texts(stripped))[0]).not.toContain('EX-000001');
  expect((await PDFDocument.load(stripped)).getForm().getTextField('Applicant').getText()).toBe('Current application');
});

test('stops a batch worker, keeps a Chinese draft at 390 pixels and retries after removing a protected input', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(url, options) {
        const asset = new URL(url, location.href).pathname;
        super(url, options);
        this.isNumbering = /\/running-labels\.worker(?:-|\.)/u.test(asset);
      }
      postMessage(message, transfer) {
        if (this.isNumbering && !window.heldNumbering && message.action === 'prepare') {
          window.heldNumbering = true;
          return;
        }
        super.postMessage(message, transfer);
      }
    };
  });
  await page.goto('./?lang=zh');
  await button(page, '多份 PDF 连续编号').click();
  const batch = dialog(page, '多份 PDF 连续编号');
  const locked = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await batch.getByLabel('选择编号文件').setInputFiles([file('实测卷册.pdf', await volume('Case packet', 3, true)), file('加密对照.pdf', locked)]);
  await expect(batch.getByText('请打开一份未加密的 PDF 副本。', { exact: true })).toBeVisible();
  await expect(button(batch, '生成并预览')).toBeDisabled();
  await button(batch, '移除 加密对照.pdf').click();
  await batch.getByLabel('前缀', { exact: true }).fill('展件 ');
  await batch.getByLabel('起始数字').fill('89');
  await batch.getByLabel('编号页码 实测卷册.pdf').fill('2-');
  await button(batch, '生成并预览').click();
  await expect.poll(() => page.evaluate(() => window.heldNumbering)).toBe(true);
  await expect.poll(() => page.workers().some(labelWorker)).toBe(true);
  await button(batch, '停止生成').click();
  await expect(batch.getByLabel('前缀', { exact: true })).toHaveValue('展件 ');
  await expect(batch.getByLabel('编号页码 实测卷册.pdf')).toHaveValue('2-');
  await expect.poll(() => page.workers().some(labelWorker)).toBe(false);
  await button(batch, '生成并预览').click();
  await expect(batch.getByRole('img', { name: '编号后第 2 页' })).toBeInViewport({ timeout: 16_000 });
  await expect(batch.getByText('展件 000091', { exact: true })).toBeVisible();
  const bytes = await download(page, button(batch, '下载当前 PDF'), testInfo.outputPath('chinese-batch.pdf'));
  expect((await texts(bytes))[1].replace(/\s+/gu, '')).toContain('展件000089');
  await button(batch, '关闭窗口').click();
  await expectBatchClosed(page);
});

test('keeps a pasted long range and the next file starting reference in Bates numbering', async ({ page, baseURL }, proof) => {
  const outside = unexpectedPdfRequests(page, baseURL);
  const names = ['North gauge register.pdf', 'South gate log.pdf'];
  const source = await Promise.all([volume('North register', 12, true), volume('South gate', 2)]);
  const paths = names.map((name) => proof.outputPath(name));
  await Promise.all(paths.map((path, index) => writeFile(path, source[index])));
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await page.goto('./?lang=en');
  await button(page, 'Number multiple PDFs').click();
  const batch = dialog(page);
  await batch.getByLabel('Choose PDFs to number').setInputFiles(paths);
  await batch.getByLabel('Prefix', { exact: true }).fill('BAY-');
  await batch.getByLabel('Starting number').fill('41');
  await batch.getByLabel('Pages to number in South gate log.pdf', { exact: true }).fill('1');
  const northRange = batch.getByLabel('Pages to number in North gauge register.pdf', { exact: true });
  await northRange.focus();
  const requested = '1,'.repeat(89) + ' 12';
  await page.evaluate((range) => navigator.clipboard.writeText(range), requested);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(northRange).toHaveValue(requested);

  await button(batch, 'Prepare and preview').click();
  const preview = batch.getByRole('region', { name: 'Numbered PDF preview', exact: true });
  await expect(preview.getByRole('img', { name: 'Numbered page 1', exact: true })).toBeVisible();
  await button(batch, 'Last numbered page').click();
  await expect(preview.getByRole('img', { name: 'Numbered page 12', exact: true })).toBeVisible();
  await batch.getByRole('combobox', { name: 'Preview file', exact: true }).selectOption({ label: '2. South gate log.pdf' });
  await expect(preview.getByRole('img', { name: 'Numbered page 1', exact: true })).toBeVisible();
  await expect(batch.getByText('BAY-000043', { exact: true })).toBeVisible();

  const index = await download(page, button(batch, 'Download index'), proof.outputPath('numbering-index.csv'));
  const archive = await download(page, button(batch, 'Download ZIP'), proof.outputPath('numbered-pdfs.zip'));
  const [north, south, packedIndex] = await members(archive);
  expect([north[0], south[0], packedIndex[0]]).toEqual([
    'North gauge register - 000041-000042.pdf', 'South gate log - 000043.pdf', 'numbering-index.csv',
  ]);
  expect(packedIndex[1]).toEqual(index);
  const csv = new TextDecoder().decode(index);
  expect(csv).toContain(north[0] + ',' + names[0] + ',12,"1, 12",BAY-000041,BAY-000042,' + createHash('sha256').update(north[1]).digest('hex'));
  expect(csv).toContain(south[0] + ',' + names[1] + ',2,1,BAY-000043,BAY-000043,' + createHash('sha256').update(south[1]).digest('hex'));
  const reference = /\bBAY-\d{6}\b/u;
  const [northText, southText] = await Promise.all([texts(north[1]), texts(south[1])]);
  expect(northText.map((line) => line.match(reference)?.[0] ?? null)).toEqual([
    'BAY-000041', ...Array(10).fill(null), 'BAY-000042',
  ]);
  expect(southText.map((line) => line.match(reference)?.[0] ?? null)).toEqual(['BAY-000043', null]);
  for (const [i, saved] of [north[1], south[1]].entries()) {
    const pdf = await PDFDocument.load(saved, { updateMetadata: false });
    expect(pdf.getForm().getTextField('Case identifier').getText()).toBe('COURT-031');
    expect(Buffer.from(await readFile(paths[i]))).toEqual(Buffer.from(source[i]));
    expect((await texts(source[i])).every((line) => !reference.test(line))).toBe(true);
  }
  expect(outside).toEqual([]);
});
