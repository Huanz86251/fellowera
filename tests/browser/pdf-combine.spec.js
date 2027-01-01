import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFOperator, PDFString, endMarkedContent, rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { combineFixture } from '../pdf-combine-fixture.mjs';
import { calculatedFormPdf } from '../pdf-fixture.mjs';
import { layeredPdf } from '../pdf-layers-fixture.mjs';
import { inspectPdfProperties } from '../../src/pdf/document-properties.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const fixture = (name, bytes) => ({ name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const sourceStatus = (dialog, label) => button(dialog, 'Review source ' + label + '.pdf');

async function sourceRange(dialog, range) {
  await dialog.getByRole('textbox', { name: 'Source page range' }).fill(range);
  await button(dialog, 'Select by range').click();
}

async function download(page, review, path) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(review, 'Download combined PDF').click()]);
  if (path) await file.saveAs(path);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

async function labelsOf(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try { return await (await task.promise).getPageLabels(); }
  finally { await task.destroy(); }
}

async function expectCombinedOpening(page) {
  const stage = page.locator('.pdf-arranged-stage');
  await expect.poll(() => stage.evaluate(async (element) => {
    const read = () => {
      const paper = element.querySelector('[data-pdf-paper="2"]');
      const preceding = element.querySelector('[data-pdf-row="0"]');
      if (!paper?.querySelector('canvas') || !preceding?.querySelector('canvas')) return null;
      const location = document.querySelector('.pdf-location-target');
      return {
        page: location?.dataset.pageCount, label: location?.querySelector('.pdf-location-label')?.textContent,
        precedingHeight: preceding.style.minHeight,
        // The native XYZ target uses y=390 on a 480-point page magnified to 125%.
        anchorTop: Math.round(paper.getBoundingClientRect().top + (480 - 390) * 1.25 - element.getBoundingClientRect().top),
      };
    };
    const before = read();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const after = read();
    return JSON.stringify(before) === JSON.stringify(after) ? after : null;
  })).toEqual({ page: '2 / 4', label: '附件-1', precedingHeight: '412.5px', anchorTop: 12 });
  return stage;
}

test('combines a multi-file selection in reviewed order with native forms, tags, navigation and a local preview', async ({ page }, evidence) => {
  const [checklist, appendix] = await Promise.all([combineFixture('Checklist'), combineFixture('Appendix')]);
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, outside = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) outside.push(request.url());
  });
  await page.getByLabel('Choose a local file').setInputFiles([fixture('Checklist', checklist), fixture('Appendix', appendix)]);
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  const order = dialog.getByRole('complementary', { name: 'File order' });
  await expect(sourceStatus(dialog, 'Checklist')).toContainText('3 of 3 selected');
  await expect(sourceStatus(dialog, 'Appendix')).toContainText('3 of 3 selected');
  await order.locator('li').nth(1).locator('.page-import-grip').dragTo(order.locator('li').nth(0));
  await expect(order.locator('li').first()).toContainText('Appendix.pdf');
  await sourceStatus(dialog, 'Appendix').click();
  await sourceRange(dialog, '3, 1');
  await sourceStatus(dialog, 'Checklist').click();
  await sourceRange(dialog, '2, 1');
  await expect(dialog.getByRole('checkbox', { name: 'Keep the first file’s opening view' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Keep source reading structure' })).toBeChecked();
  await button(dialog, 'Review combined PDF').click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF' });
  await expect(review.getByText('4 pages from 2 files')).toBeVisible();
  await expect(review.getByText('Opens on page 2')).toBeVisible();
  await expect(review.getByText(/2 internal link targets/)).toBeVisible();
  await expect(review.getByRole('img', { name: 'Created PDF page 2' })).toBeVisible();
  await button(review, 'Previous created page').click();
  await expect(review.getByRole('img', { name: 'Created PDF page 1' })).toBeVisible();
  await review.getByRole('textbox', { name: 'File name' }).fill('Inspection packet.pdf');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('combine-checklist.pdf'), checklist);
    await writeFile(evidence.outputPath('combine-appendix.pdf'), appendix);
    await page.screenshot({ path: evidence.outputPath('combine-review.png') });
  }
  const result = await download(page, review, process.env.STRATA_SAVE_EVIDENCE ? evidence.outputPath('combine-delivered.pdf') : undefined);
  expect(result.name).toBe('Inspection packet.pdf');
  expect(await inspectPdfProperties(result.bytes)).toMatchObject({ pages: 4, openingTarget: { page: 2, type: 'XYZ', values: [52, 390, 1.25] } });
  const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
  expect(pdf.getPages().map((item) => item.getRotation().angle)).toEqual([90, 0, 0, 0]);
  expect(pdf.getForm().getFields().map((item) => item.getText()).sort()).toEqual(['00041', '00073']);
  expect(pdf.catalog.has(PDFName.of('StructTreeRoot'))).toBe(true);
  expect(pdf.catalog.has(PDFName.of('OCProperties'))).toBe(false);
  expect(await labelsOf(result.bytes)).toEqual(['附件-3', '附件-1', 'A-2', 'A-1']);
  await button(review, 'Open in workspace').click();
  await expect(page.getByRole('heading', { name: 'Inspection packet', level: 1 })).toBeVisible();
  const stage = await expectCombinedOpening(page);
  await expect(page.locator('.pdf-location-target')).toContainText('Page 2 of 4');
  await expect(page.locator('.pdf-location-label')).toHaveText('附件-1');
  await expect(button(page, 'Appendix')).toBeVisible();
  await expect(button(page, 'Checklist')).toBeVisible();
  await stage.hover();
  const nextOffset = await stage.evaluate((element) =>
    element.querySelector('[data-pdf-row="2"]').offsetTop - element.scrollTop + 10);
  await page.mouse.wheel(0, nextOffset);
  await expect(page.locator('.pdf-location-target')).toContainText('Page 3 of 4');
  await expect(page.locator('.pdf-location-label')).toHaveText('A-2');
  await expect(stage.locator('[data-pdf-paper="3"] canvas')).toBeVisible();
  await button(page, 'Open page jump').click();
  const jump = page.getByRole('dialog', { name: 'Jump to page' });
  await jump.getByLabel('Jump to page', { exact: true }).fill('附件-3');
  await button(jump, 'Go').click();
  await expect(page.locator('.pdf-location-target')).toContainText('Page 1 of 4');
  await expect(page.locator('.pdf-location-label')).toHaveText('附件-3');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  await page.getByLabel('Choose a local file').setInputFiles(fixture('Inspection packet', result.bytes));
  await expectCombinedOpening(page);
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

async function assemblyLayerFixture(label, baseOff) {
  const pdf = await PDFDocument.load(await combineFixture(label), { updateMetadata: false });
  const name = PDFName.of;
  const { context } = pdf;
  const colors = [
    { key: 'RedMark', label: 'Red revision', color: rgb(0.83, 0.14, 0.27), x: 36 },
    { key: 'GreenMark', label: 'Green revision', color: rgb(0.15, 0.62, 0.24), x: 164 },
  ];
  const groups = colors.map(({ label }) => context.register(context.obj({ Type: 'OCG', Name: PDFString.of(label) })));
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: groups, D: {
    BaseState: baseOff ? 'OFF' : 'ON', Order: groups, ...(baseOff ? { ON: [groups[0]] } : { OFF: [groups[0]] }),
  } }));
  for (const page of pdf.getPages()) {
    page.node.Resources().set(name('Properties'), context.obj(Object.fromEntries(colors.map(({ key }, index) => [key, groups[index]]))));
    for (const { key, color, x } of colors) {
      page.pushOperators(PDFOperator.of('BDC', [baseOff ? '/#4FC' : '/OC', name(key)]));
      page.drawRectangle({ x, y: 52, width: 70, height: 19, color });
      page.pushOperators(endMarkedContent());
    }
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

test('preserves independent default layer visibility with cropped pages, forms and no-layer sources', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const empty = await PDFDocument.create();
  empty.addPage([350, 480]).drawText('Source without layer groups');
  empty.catalog.set(PDFName.of('OCProperties'), empty.context.obj({ OCGs: [], D: {} }));
  const [drawing, appendix, emptyBytes] = await Promise.all([
    assemblyLayerFixture('Checklist', false), assemblyLayerFixture('Appendix', true), empty.save(),
  ]);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles([
    fixture('Drawing', drawing), fixture('Plain', emptyBytes), fixture('Appendix', appendix),
  ]);
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  const note = 'Default layer visibility will be checked before creating the combined PDF.';
  await expect(sourceStatus(dialog, 'Drawing')).toHaveAccessibleDescription(note);
  await expect(sourceStatus(dialog, 'Plain')).toContainText('1 of 1 selected');
  await expect(sourceStatus(dialog, 'Plain')).toHaveAccessibleDescription('');
  await expect(sourceStatus(dialog, 'Appendix')).toHaveAccessibleDescription(note);
  await expect(dialog.getByText(note, { exact: true })).toHaveCount(2);
  await expect(sourceStatus(dialog, 'Drawing')).toBeVisible();
  await sourceStatus(dialog, 'Drawing').click();
  await sourceRange(dialog, '3, 1');
  await sourceStatus(dialog, 'Appendix').click();
  await sourceRange(dialog, '1, 3');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await button(dialog, 'Review combined PDF').click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
  await expect(review.getByText('5 pages from 3 files')).toBeVisible({ timeout: 20_000 });
  const result = await download(page, review, evidence.outputPath('combined-layers.pdf'));
  const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const name = PDFName.of;
  const properties = pdf.catalog.lookup(name('OCProperties'));
  const groups = properties.lookup(name('OCGs')).asArray();
  const config = properties.lookup(name('D'));
  const refsOnPages = pdf.getPages().map((pdfPage) => {
    const layers = pdfPage.node.Resources()?.lookup(name('Properties'));
    return layers && ['RedMark', 'GreenMark'].map((key) => layers.get(name(key)));
  });
  const [first, , , fourth] = refsOnPages;
  expect(groups).toHaveLength(4);
  expect(new Set(groups).size).toBe(4);
  expect(refsOnPages).toEqual([first, first, undefined, fourth, fourth]);
  expect(groups.map((ref) => pdf.context.lookup(ref).lookup(name('Name')).decodeText()))
    .toEqual(['Red revision', 'Green revision', 'Red revision', 'Green revision']);
  expect(config.lookup(name('BaseState'))).toBe(name('ON'));
  expect(config.lookup(name('ON')).asArray()).toEqual([first[1], fourth[0]]);
  expect(config.lookup(name('OFF')).asArray()).toEqual([first[0], fourth[1]]);
  expect(pdf.getForm().getFields().map((value) => value.getText()).sort()).toEqual(['00041', '00073']);
  expect(pdf.getPages().map((pdfPage) => pdfPage.getRotation().angle)).toEqual([0, 0, 0, 0, 90]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('source-drawing.pdf'), drawing);
    await writeFile(evidence.outputPath('source-plain.pdf'), emptyBytes);
    await writeFile(evidence.outputPath('source-appendix.pdf'), appendix);
  }
});

test('keeps each combined calculation on its source and accepts the corrected page selection', async ({ page, context }, run) => {
  test.setTimeout(65_000);
  const form = await calculatedFormPdf();
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles([
    fixture('Dispatch north', form), fixture('Dispatch south', form),
  ]);
  const intake = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  const south = sourceStatus(intake, 'Dispatch south');
  await expect(south).toContainText('2 of 2 selected');
  await south.click();
  await sourceRange(intake, '2');
  await button(intake, 'Review combined PDF').click();
  const problem = intake.getByRole('alert');
  await expect(problem).toContainText('Dispatch south.pdf');
  await expect(problem).toContainText('Include the pages with the input fields');
  await expect(south).toContainText('1 of 2 selected');
  await expect(button(page, 'Download combined PDF')).toHaveCount(0);

  await sourceRange(intake, '1, 2');
  await button(intake, 'Review combined PDF').click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
  await expect(review.getByText('4 pages from 2 files')).toBeVisible();
  const assembled = await download(page, review, run.outputPath('combined-calculations.pdf'));
  await page.close();

  const reader = await context.newPage();
  await reader.goto('./?lang=en');
  await reader.getByLabel('Choose a local file').setInputFiles(fixture('Reopened dispatch', assembled.bytes));
  await button(reader, 'Fill form').click();
  await button(reader.locator('.edit-page-list'), 'Page 3').click();
  const fields = reader.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  const units = fields.getByLabel('Units_2', { exact: true });
  await expect(units).toHaveValue('10');
  await units.fill('4');
  const [filled] = await Promise.all([reader.waitForEvent('download'), button(reader, 'Download PDF').click()]);
  const path = run.outputPath('combined-calculations-filled.pdf');
  await filled.saveAs(path);
  const pdf = await PDFDocument.load(await readFile(path));
  const updated = pdf.getForm();
  expect(['Units', 'Units_2', 'Order total', 'Order total_2'].map((field) => updated.getTextField(field).getText()))
    .toEqual(['10', '4', '12347.75', '4940.75']);
  expect(updated.getTextField('Order total_2').acroField.getWidgets()).toHaveLength(2);
  expect(pdf.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90, 0, 90]);
});

test('holds back a PDF with unverified layer rules and allows removing it and retrying', async ({ page }) => {
  const [complex, regular] = await Promise.all([layeredPdf(), combineFixture('Checklist')]);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles([
    fixture('Complex', complex), fixture('Ordinary', regular), fixture('Another', regular),
  ]);
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  await button(dialog, 'Review combined PDF').click();
  const problem = dialog.getByRole('alert');
  await expect(problem).toContainText('Complex.pdf');
  await expect(problem).toContainText('Could not verify the default layer visibility in the combined copy.');
  await expect(page.getByRole('dialog', { name: 'Review combined PDF', exact: true })).toBeHidden();
  await button(dialog, 'Remove source Complex.pdf').click();
  await expect(sourceStatus(dialog, 'Ordinary')).toBeVisible();
  await button(dialog, 'Review combined PDF').click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
  await expect(review.getByText('6 pages from 2 files')).toBeVisible();
  const result = await download(page, review);
  expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(6);
});

test('retains the order and selected pages when late local assembly is stopped and retried', async ({ page }) => {
  const [checklist, appendix] = await Promise.all([combineFixture('Checklist'), combineFixture('Appendix')]);
  const plain = await PDFDocument.load(appendix, { updateMetadata: false });
  plain.catalog.delete(PDFName.of('PageLabels'));
  await page.addInitScript(() => {
    const Native = window.Worker;
    window.pausePdfAssembly = true;
    window.Worker = class extends Native {
      postMessage(message, ...args) {
        if (message?.action === 'assemble' && window.pausePdfAssembly) {
          window.pausedPdfAssembly = true;
          return;
        }
        super.postMessage(message, ...args);
      }
    };
  });
  await page.goto('./?lang=en');
  await button(page, 'Merge PDFs').click();
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), dialog.locator('.edit-file-button').click()]);
  await picker.setFiles([fixture('Checklist', checklist), fixture('Appendix', await plain.save())]);
  await expect(sourceStatus(dialog, 'Appendix')).toContainText('3 of 3 selected');
  await sourceRange(dialog, '3, 2');
  const build = button(dialog, 'Review combined PDF');
  await build.click();
  await expect.poll(() => page.evaluate(() => window.pausedPdfAssembly === true)).toBe(true);
  await button(dialog, 'Stop combining').click();
  await expect(dialog.getByText('Combination stopped.', { exact: false })).toBeVisible();
  await expect(sourceStatus(dialog, 'Checklist')).toContainText('2 of 3 selected');
  await expect.poll(() => page.workers().filter((worker) => /\/tagged-pages\.worker[-.]/u.test(new URL(worker.url()).pathname)).length).toBe(0);
  await page.evaluate(() => { window.pausePdfAssembly = false; });
  await build.click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF' });
  await expect(review.getByText('5 pages from 2 files')).toBeVisible();
  const { bytes } = await download(page, review);
  expect(await inspectPdfProperties(bytes)).toMatchObject({ pages: 5, openingAction: 'default' });
  expect(await labelsOf(bytes)).toEqual(['A-3', 'A-2', '3', '4', '5']);
});

test('reviews protected and valid file drops at 320 pixels and retains file order when returning from the preview', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 710 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const Native = window.Worker;
      window.Worker = class extends Native {
        postMessage(message, ...args) {
          if (message?.action === 'scan-assembly' && message.payload?.source?.name === '附件.pdf') {
            window.resumeAppendixScan = () => super.postMessage(message, ...args);
            return;
          }
          super.postMessage(message, ...args);
        }
      };
    });
    await page.goto('./zh.html');
    const [checklist, appendix, protectedFile] = await Promise.all([combineFixture('Checklist'), combineFixture('Appendix'),
      readFile(new URL('../pdf-password-fixture.pdf', import.meta.url))]);
    const data = await page.evaluateHandle((payload) => {
      const transfer = new DataTransfer();
      for (const { name, bytes } of payload) transfer.items.add(new File([Uint8Array.from(bytes)], name, { type: 'application/pdf' }));
      return transfer;
    }, [{ name: '受保护.pdf', bytes: [...protectedFile] }, { name: '清单.pdf', bytes: [...checklist] }, { name: '附件.pdf', bytes: [...appendix] }]);
    await page.locator('main').dispatchEvent('drop', { dataTransfer: data });
    const dialog = page.getByRole('dialog', { name: '合并 PDF', exact: true });
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expect(dialog.getByText('请选择这份 PDF 的已解锁副本。')).toBeVisible();
    await expect(button(dialog, '预览合并结果')).toBeDisabled();
    // Aim while the last scan is pending, then tap where the control was when the scan started.
    await page.waitForFunction(() => Boolean(window.resumeAppendixScan));
    const alternate = button(dialog, '交替取页');
    await expect(alternate).toBeDisabled();
    const remove = button(dialog, '移除来源 受保护.pdf');
    const { x, y, width, height } = await remove.boundingBox();
    await page.evaluate(() => window.resumeAppendixScan());
    await expect(alternate).toBeEnabled();
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    await expect(remove).toHaveCount(0);
    await button(dialog, '上移来源 附件.pdf').tap();
    const build = button(dialog, '预览合并结果');
    await expect(build).toBeEnabled();
    await build.scrollIntoViewIfNeeded();
    expect(await build.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await build.tap();
    const review = page.getByRole('dialog', { name: '核对合并后的 PDF', exact: true });
    await expect(review.getByText('来自 2 份文件，共 6 页')).toBeVisible();
    await button(review, '返回文件').tap();
    await expect(dialog.getByRole('complementary', { name: '文件顺序' }).locator('li').first()).toContainText('附件.pdf');
    await expect(build).toBeEnabled();
    await expect.poll(() => page.workers().filter((worker) => /\/tagged-pages\.worker[-.]/u.test(new URL(worker.url()).pathname)).length).toBe(0);
  } finally { await context.close(); }
});

test('keeps a staged pasted-file merge and an unsaved worksheet when opening the result is canceled', async ({ page }) => {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Draft inventory.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Quantity\nBolts,4') });
  const cell = page.locator('[data-cell="B2"]');
  await expect(cell).toHaveText('4');
  await cell.dblclick();
  await page.getByLabel('Cell value').fill('29');
  await button(page, 'Apply cell edit').click();
  await expect(cell).toHaveText('29');

  const [checklist, appendix] = await Promise.all([combineFixture('Checklist'), combineFixture('Appendix')]);
  const damaged = await PDFDocument.load(appendix, { updateMetadata: false });
  damaged.catalog.set(PDFName.of('PageLabels'), damaged.context.obj({ Nums: [1, { S: 'D' }] }));
  await page.getByRole('main').evaluate((element, payload) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    for (const { name, bytes } of payload) event.clipboardData.items.add(new File([Uint8Array.from(bytes)], name, { type: 'application/pdf' }));
    element.dispatchEvent(event);
  }, [{ name: 'Checklist.pdf', bytes: [...checklist] }, { name: 'Appendix.pdf', bytes: [...await damaged.save()] }]);
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  await button(dialog, 'Review combined PDF').click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF' });
  await expect(review.getByText('6 pages from 2 files')).toBeVisible();
  await expect(review.getByText(/combined positions because their page labels could not be read/u)).toBeVisible();
  await button(review, 'Open in workspace').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await button(discard, 'Keep editing').click();
  await expect(review).toBeVisible();
  const { bytes } = await download(page, review);
  expect((await inspectPdfProperties(bytes)).pages).toBe(6);
  expect(await labelsOf(bytes)).toEqual(['A-1', 'A-2', 'A-3', '4', '5', '6']);
  await button(review, 'Close dialog').click();
  await expect(cell).toHaveText('29');
});

test('explains a single-source combine and previews the same selection after the second file is added', async ({ page }) => {
  const [first, second] = await Promise.all([combineFixture('First'), combineFixture('Second')]);
  await page.goto('./merge-pdf-en.html');
  await page.locator('input[type=file]').first().setInputFiles(fixture('First', first));
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  const preview = button(dialog, 'Review combined PDF');
  await expect(preview).toBeDisabled();
  const reason = dialog.getByText('Add one more file to combine.', { exact: true });
  await expect(reason).toBeVisible();
  await expect(preview).toHaveAccessibleDescription('Add one more file to combine.');
  await dialog.locator('input[type=file]').setInputFiles(fixture('Second', second));
  await expect(reason).toHaveCount(0);
  await preview.click();
  const review = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
  await expect(review.getByText('6 pages from 2 files')).toBeVisible();
  const { bytes } = await download(page, review);
  const result = await PDFDocument.load(bytes);
  expect(result.getPageCount()).toBe(6);
});

for (const locale of [
  {
    id: 'en', digit: '2', start: 'Choose files to merge', intake: 'Merge PDFs', add: 'Add files',
    review: 'Review combined PDF', summary: '{pages} pages from {files} files', openPage: 'Opens on page {page}',
    fileName: 'File name', stem: 'Combined document', page: 'Created PDF page', secondPage: 'Created PDF page 2',
    zoom: 'Zoom created page', fit: 'Fit created page', back: 'Back to files', open: 'Open in workspace',
    next: 'Next created page', download: 'Download combined PDF',
  },
  {
    id: 'ja', digit: '２', start: '結合するファイルを選択', intake: 'PDF を結合', add: 'ファイルを追加',
    review: '結合した PDF を確認', summary: '{files} 件のファイルから {pages} ページ', openPage: '{page} ページ目から開きます',
    fileName: 'ファイル名', stem: '結合した文書', page: 'ページ番号', secondPage: 'PDF の 2 ページ',
    zoom: 'プレビューを拡大', fit: 'ページ全体を表示', back: 'ファイル一覧に戻る',
    open: 'ワークスペースで開く', next: '次のページをプレビュー', download: '結合した PDF をダウンロード',
  },
  {
    id: 'ar', digit: '٢', start: 'اختر الملفات المراد دمجها', intake: 'دمج ملفات PDF', add: 'إضافة ملفات',
    review: 'مراجعة PDF المدمج', summary: 'عدد الصفحات: {pages}، عدد الملفات: {files}', openPage: 'يعرض الصفحة {page} عند الفتح',
    fileName: 'اسم الملف', stem: 'المستند المدمج', page: 'رقم الصفحة', secondPage: 'صفحة PDF رقم 2',
    zoom: 'تكبير المعاينة', fit: 'ملاءمة الصفحة', back: 'العودة إلى قائمة الملفات',
    open: 'فتح في مساحة العمل', next: 'الصفحة التالية في المعاينة', download: 'تنزيل PDF المدمج',
  },
  {
    id: 'ta', digit: '௨', start: 'இணைக்க வேண்டிய கோப்புகளைத் தேர்ந்தெடுக்கவும்', intake: 'PDF கோப்புகளை இணைக்கவும்',
    add: 'கோப்புகளைச் சேர்', review: 'இணைத்த PDF-ஐச் சரிபார்க்கவும்', summary: '{files} கோப்புகளிலிருந்து {pages} பக்கங்கள்',
    openPage: 'பக்கம் {page}-இல் திறக்கும்', fileName: 'கோப்புப் பெயர்', stem: 'இணைத்த ஆவணம்', page: 'பக்க எண்',
    secondPage: 'PDF பக்கம் 2', zoom: 'முன்னோட்டத்தைப் பெரிதாக்கு', fit: 'முழுப் பக்கத்திற்குப் பொருத்து',
    back: 'கோப்புகளுக்குத் திரும்பு', open: 'பணியிடத்தில் திற', next: 'அடுத்த பக்கத்தின் முன்னோட்டம்',
    download: 'இணைத்த PDF-ஐப் பதிவிறக்கவும்',
  },
]) {
  test('localizes the merge review and accepts native page digits in ' + locale.id, async ({ page }, evidence) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('./merge-pdf-' + locale.id + '.html');
    await button(page, locale.start).click();
    const intake = page.getByRole('dialog', { name: locale.intake, exact: true });
    const [first, second] = await Promise.all([combineFixture('Checklist'), combineFixture('Appendix')]);
    await intake.getByLabel(locale.add, { exact: true }).setInputFiles([fixture('Checklist', first), fixture('Appendix', second)]);
    await button(intake, locale.review).click();
    const review = page.getByRole('dialog', { name: locale.review, exact: true });
    const numbers = await page.evaluate(() => {
      const format = new Intl.NumberFormat(document.documentElement.lang).format;
      return { pages: format(6), files: format(2), page: format(1) };
    });
    const localized = text => text.replace(/\{([a-z]+)\}/gu, (_, label) => numbers[label]);
    await expect(review.getByText(localized(locale.summary), { exact: true })).toBeAttached();
    await expect(review.locator('.pdf-combine-summary')).toContainText(localized(locale.openPage));
    await expect(button(review, locale.back)).toBeVisible();
    await expect(button(review, locale.open)).toBeVisible();
    const field = review.getByRole('textbox', { name: locale.fileName, exact: true });
    await expect(field).toHaveValue(locale.stem);
    await expect(field).toHaveAttribute('dir', 'auto');

    const position = review.getByRole('textbox', { name: locale.page, exact: true });
    await expect(position).toHaveAttribute('dir', 'ltr');
    await position.fill(locale.digit);
    await position.press('Enter');
    await expect(position).toHaveValue('2');
    await expect(review.getByRole('img', { name: locale.secondPage, exact: true })).toBeVisible();
    await button(review, locale.zoom).click();
    await expect(button(review, locale.fit)).toHaveAttribute('aria-pressed', 'true');
    await button(review, locale.fit).click();
    await expect.poll(() => review.evaluate(dialog => dialog.scrollWidth - dialog.clientWidth)).toBeLessThanOrEqual(1);

    if (locale.id === 'ar') {
      await expect(field).toHaveCSS('direction', 'rtl');
      await expect(button(review, locale.next).locator('svg')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
      await field.fill('Inspection record');
      await expect(field).toHaveCSS('direction', 'ltr');
      await field.clear();
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('merge-review-' + locale.id + '.png') });
    const [file] = await Promise.all([page.waitForEvent('download'), button(review, locale.download).click()]);
    expect(file.suggestedFilename()).toBe(locale.stem + '.pdf');
    const pdf = await PDFDocument.load(await readFile(await file.path()), { updateMetadata: false });
    expect(pdf.getPageCount()).toBe(6);
    expect(pdf.getForm().getFields().map(field => field.getText()).sort()).toEqual(['00041', '00073']);
  });
}
