import { documentStorage } from './document-storage.js';
import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { appendPdfRevision } from '../../src/pdf/edit/incremental-revision.js';
import { arrangeFormPdf, calculatedFormPdf, choiceFormPdf, cjkPdf, editablePdf, formTabOrderPdf, resetFormPdf, taggedMergedFormPdf,
  withClosingComments, withPdfHeaderCommentAtObjectOffset, withPdfHeaderPrefix } from '../pdf-fixture.mjs';
import { pageDeletionLinksPdf } from '../pdf-page-delete-links-fixture.mjs';
import { inheritedPageTreePdf } from '../pdf-page-reorder-fixture.mjs';
import { hybridLink, hybridPdf } from '../pdf-hybrid-fixture.mjs';
import { editorPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const chrome = (page, name) => page.getByRole('button', { name, exact: true });
const inspector = (page) => page.getByRole('complementary', { name: 'Edit options' });
const canvas = (page) => page.locator('.edit-sheet');
const input = (name, data, mimeType = 'application/pdf') => ({ name, mimeType, buffer: Buffer.from(data) });

async function open(page, data, lang = 'en') {
  await page.goto('./?lang=' + lang);
  await page.locator('input[type=file]').first().setInputFiles(input('local-project.pdf', data));
  await chrome(page, lang === 'en' ? 'Edit PDF' : '编辑 PDF').click();
  await expect(canvas(page).locator('img')).toBeVisible({ timeout: 15_000 });
  const stage = await page.locator('.edit-stage').boundingBox();
  const paper = await canvas(page).boundingBox();
  await expect(page.locator('.pdf-edit-zoom select')).toHaveValue('width');
  expect(paper.y).toBeGreaterThanOrEqual(stage.y);
  expect(paper.y).toBeLessThan(stage.y + stage.height / 2);
  expect(paper.width).toBeLessThanOrEqual(stage.width);
  if (page.viewportSize().width <= 720) {
    const availableWidth = await page.locator('.edit-stage').evaluate((element) => {
      const { paddingLeft, paddingRight } = getComputedStyle(element);
      return element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    });
    expect(paper.width).toBeGreaterThanOrEqual(availableWidth - 3);
    expect(paper.width).toBeLessThanOrEqual(availableWidth);
  }
}

async function download(page, name = 'Download PDF') {
  const [event] = await Promise.all([page.waitForEvent('download'), chrome(page, name).click()]);
  return { name: event.suggestedFilename(), bytes: await readFile(await event.path()) };
}

async function chooseCopyField(page, label) {
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  await chrome(designer, label).click();
  const launch = chrome(designer, 'Copy field');
  await launch.click();
  const dialog = page.getByRole('dialog', { name: 'Copy form field' });
  await expect(dialog.getByRole('combobox', { name: /Place copies/u })).toBeFocused();
  return { designer, launch, dialog };
}

test('styles one linked form placement and previews the native result without losing other answers', async ({ page }, proof) => {
  test.setTimeout(100_000);
  page.setDefaultTimeout(15_000);
  const source = await PDFDocument.load(await formTabOrderPdf());
  const name = PDFName.of;
  source.getForm().getTextField('Applicant').acroField.dict.set(name('DV'), PDFString.of('000117'));
  await open(page, await source.save({ updateFieldAppearances: false }));
  await chrome(page, 'Forms').click();
  const filling = page.getByRole('region', { name: 'Fill forms' });
  await filling.getByRole('textbox', { name: 'Applicant', exact: true }).fill('001沪27');
  const original = await download(page);
  await filling.getByRole('textbox', { name: 'Visit notes', exact: true }).fill('Keep this draft');
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  const launch = chrome(designer, 'Field appearance');
  const select = chrome(designer, 'Applicant');
  await select.click();
  await launch.click();
  const dialog = page.getByRole('dialog', { name: 'Field appearance' });
  await expect(dialog.getByLabel('Apply to')).toBeFocused();
  await expect(dialog.getByLabel('Apply to')).toHaveValue('one');
  await expect(dialog.getByAltText('Original field appearance')).toBeVisible();
  const apply = chrome(dialog, 'Apply appearance');
  const preview = chrome(dialog, 'Preview appearance');
  const size = dialog.getByLabel('Font size (pt)');
  await expect(apply).toBeDisabled();
  await dialog.getByLabel('Background color').fill('#f4ead8');
  await dialog.getByLabel('Border color').fill('#456b59');
  await dialog.getByLabel('Border style').selectOption('dashed');
  await dialog.getByLabel('Border width (pt)').fill('2');
  await dialog.getByRole('combobox', { name: 'Font', exact: true }).selectOption('times-roman');
  await size.fill('');
  await expect(apply).toBeDisabled();
  await size.pressSequentially('13');
  await dialog.getByLabel('Text alignment').selectOption('right');
  await dialog.getByLabel('Text color').fill('#763338');
  await preview.click();
  const comparison = dialog.getByRole('region', { name: 'Field appearance comparison' });
  await expect(comparison.getByAltText('Edited page 1')).toBeVisible();
  await expect(comparison).toBeFocused();
  await expect(comparison.getByText('Page 1', { exact: true })).toBeVisible();
  await expect(comparison.getByLabel('Comparison page')).toHaveCount(0);
  await size.fill('14');
  await expect(comparison).toHaveCount(0);
  await preview.click();
  await expect(comparison.getByAltText('Edited page 1')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('placement-appearance.png') });
  await apply.click();
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();
  await chrome(page, 'Undo PDF edit').click();
  await select.click();
  await launch.click();
  await expect(dialog.getByLabel('Border style')).toHaveValue('solid');
  await chrome(dialog, 'Cancel').click();
  await chrome(page, 'Redo PDF edit').click();
  await select.click();
  await launch.click();
  await expect(size).toHaveValue('14');
  await expect(dialog.getByLabel('Text alignment')).toHaveValue('right');
  await chrome(dialog, 'Cancel').click();
  await chrome(designer, 'Try filling').click();
  await expect(filling.getByRole('textbox', { name: 'Applicant', exact: true })).toHaveValue('001沪27');
  await expect(filling.getByRole('textbox', { name: 'Visit notes', exact: true })).toHaveValue('Keep this draft');
  await chrome(filling, 'Fill on page').click();
  const onPage = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Applicant', { exact: true });
  await expect(onPage).toHaveCSS('text-align', 'right');
  const edited = await download(page);
  const before = (await PDFDocument.load(original.bytes)).getForm().getTextField('Applicant');
  const output = await PDFDocument.load(edited.bytes);
  const field = output.getForm().getTextField('Applicant');
  const [first, linked] = field.acroField.getWidgets();
  expect(field.getText()).toBe('001沪27');
  expect(field.acroField.dict.get(name('DV')).decodeText()).toBe('000117');
  expect(first.dict.lookup(name('Q')).asNumber()).toBe(2);
  expect(first.dict.lookup(name('DA')).decodeText()).toMatch(/14 Tf/u);
  expect(String(first.dict.lookup(name('BS')).lookup(name('S')))).toBe('/D');
  expect(first.dict.lookup(name('BS')).lookup(name('W')).asNumber()).toBe(2);
  expect(String(linked.dict.get(name('Q')))).toBe(String(before.acroField.getWidgets()[1].dict.get(name('Q'))));
  expect(output.getForm().getTextField('Visit notes').getText()).toBe('Keep this draft');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('source.pdf'), original.bytes);
    await writeFile(proof.outputPath('styled-placement.pdf'), edited.bytes);
  }
});

test('styles every linked placement and a checkbox with Chinese touch controls', async ({ browser }, proof) => {
  test.setTimeout(100_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true,
    acceptDownloads: true, baseURL: proof.project.use.baseURL });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const source = await PDFDocument.load(await formTabOrderPdf());
    const name = PDFName.of;
    source.getForm().getTextField('Applicant').acroField.getWidgets()[1].dict.set(name('Q'), source.context.obj(1));
    source.getForm().getCheckBox('Needs follow-up').check();
    const original = await source.save();
    await open(page, original, 'zh');
    await chrome(page, '编辑工具').tap();
    await chrome(page, '制作表单').tap();
    const designer = page.getByRole('region', { name: '制作可填写表单' });
    await chrome(designer, 'Applicant').tap();
    const launch = chrome(designer, '字段外观');
    await launch.tap();
    const dialog = page.getByRole('dialog', { name: '字段外观' });
    await dialog.getByLabel('应用范围').selectOption('linked');
    await expect(dialog.getByLabel('边框粗细（磅）')).toHaveValue('0.8');
    await expect(dialog.getByLabel('文字对齐')).toHaveValue('');
    await dialog.getByLabel('自动字号').check();
    await chrome(dialog, '预览外观').tap();
    const comparison = dialog.getByRole('region', { name: '字段外观对照' });
    await expect(comparison.getByAltText('修改后第 1 页')).toBeVisible();
    await expect(comparison).toBeFocused();
    const changedPages = comparison.getByLabel('查看修改过的页');
    await changedPages.focus();
    await changedPages.selectOption('3');
    await expect(comparison.getByAltText('修改后第 3 页')).toBeVisible();
    await expect(changedPages).toBeFocused();
    const apply = chrome(dialog, '应用外观');
    await apply.scrollIntoViewIfNeeded();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await apply.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.right <= window.innerWidth &&
        button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('linked-appearance-touch.png') });
    await apply.tap();
    await expect(dialog).toBeHidden();
    await chrome(designer, 'Needs follow-up').tap();
    await launch.tap();
    await dialog.getByLabel('透明', { exact: true }).check();
    await dialog.getByLabel('无边框', { exact: true }).check();
    await dialog.getByLabel('标记形状').selectOption('diamond');
    await dialog.getByLabel('标记颜色').fill('#bc3e2e');
    await apply.tap();
    await expect(dialog).toBeHidden();
    await launch.tap();
    await dialog.getByLabel('标记形状').selectOption('default');
    await chrome(dialog, '预览外观').tap();
    await expect(comparison.getByAltText('修改后第 1 页')).toBeVisible();
    await chrome(dialog, '取消').tap();
    const edited = await download(page, '下载 PDF');
    const output = await PDFDocument.load(edited.bytes);
    const form = output.getForm();
    const applicant = form.getTextField('Applicant');
    expect(applicant.getText()).toBe('Initial draft');
    const [first, linked] = applicant.acroField.getWidgets();
    expect(first.dict.lookup(name('DA')).decodeText()).toMatch(/ 0 Tf/u);
    expect(linked.dict.lookup(name('DA')).decodeText()).toMatch(/ 0 Tf/u);
    expect(linked.dict.lookup(name('Q')).asNumber()).toBe(1);
    const checkbox = form.getCheckBox('Needs follow-up');
    expect(checkbox.isChecked()).toBe(true);
    const [widget] = checkbox.acroField.getWidgets();
    expect(widget.dict.lookup(name('BS')).lookup(name('W')).asNumber()).toBe(0);
    const marks = widget.dict.lookup(name('MK'));
    expect(marks.get(name('BC'))).toBeUndefined();
    expect(marks.get(name('BG'))).toBeUndefined();
    expect(marks.lookup(name('CA')).decodeText()).toBe('u');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(proof.outputPath('source.pdf'), original);
      await writeFile(proof.outputPath('styled-linked-and-mark.pdf'), edited.bytes);
    }
  } finally { await context.close(); }
});

test('respects a native date rule when filling linked fields and importing portable answers', async ({ page }, proof) => {
  test.setTimeout(80_000);
  const name = PDFName.of;
  const original = await PDFDocument.load(await formTabOrderPdf());
  const applicant = original.getForm().getTextField('Applicant');
  const format = 'AFDate_FormatEx("yyyy-mm-dd");';
  applicant.setText('2028-02-29');
  applicant.acroField.dict.set(name('AA'), original.context.obj({
    F: { S: name('JavaScript'), JS: PDFString.of(format) },
    K: { S: name('JavaScript'), JS: PDFString.of('AFDate_KeystrokeEx("yyyy-mm-dd");') },
  }));
  await open(page, await original.save());
  await chrome(page, 'Forms').click();
  const filling = page.getByRole('region', { name: 'Fill forms' });
  const date = filling.getByRole('textbox', { name: 'Applicant', exact: true });
  const notes = filling.getByRole('textbox', { name: 'Visit notes', exact: true });
  await expect(filling.getByText('Date format YYYY-MM-DD')).toBeVisible();
  await expect(date).toHaveAccessibleDescription('Date format YYYY-MM-DD');
  await date.fill('2028-02-30');
  await notes.fill('Keep this note');
  await chrome(filling, 'Apply all fields').click();
  await expect(filling.getByRole('alert')).toHaveText('Enter a valid date for “Applicant” in YYYY-MM-DD format.');
  await expect(notes).toHaveValue('Keep this note');
  await chrome(filling, 'Form data').click();
  const dialog = page.getByRole('dialog', { name: 'Form data' });
  await dialog.getByLabel('Choose form data file', { exact: true }).setInputFiles(input('dates.json',
    JSON.stringify({ Applicant: '2032-02-30', 'Visit notes': 'Proposed note' }), 'application/json'));
  await expect(dialog.getByText('Invalid calendar date · YYYY-MM-DD')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Select Applicant' })).toBeDisabled();
  await expect(dialog.getByRole('checkbox', { name: 'Select Visit notes' })).toBeEnabled();
  await chrome(dialog, 'Close dialog').click();
  await expect(date).toHaveValue('2028-02-30');
  await date.fill('2032-02-29');
  await chrome(filling, 'Apply all fields').click();
  await expect(filling.getByText(/fields edited/u)).toHaveCount(0);
  const edited = await download(page);
  const output = await PDFDocument.load(edited.bytes);
  const form = output.getForm();
  const saved = form.getTextField('Applicant');
  expect(saved.getText()).toBe('2032-02-29');
  expect(saved.acroField.getWidgets()).toHaveLength(2);
  expect(saved.acroField.dict.lookup(name('AA')).lookup(name('F')).lookup(name('JS')).decodeText()).toBe(format);
  expect(form.getTextField('Visit notes').getText()).toBe('Keep this note');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('validated-native-date.pdf'), edited.bytes);
});

test('authors character boxes for linked text fields and keeps unsaved answers through undo', async ({ page }, proof) => {
  test.setTimeout(100_000);
  page.setDefaultTimeout(15_000);
  const source = await PDFDocument.load(await formTabOrderPdf());
  const originalField = source.getForm().getTextField('Applicant');
  const fileField = source.getForm().getTextField('Case identifier');
  fileField.enableFileSelection();
  originalField.setText('001247');
  originalField.acroField.dict.set(PDFName.of('DV'), PDFString.of('000117'));
  const bytes = await source.save();
  await open(page, bytes);

  const filling = page.getByRole('region', { name: 'Fill forms' });
  await chrome(page, 'Forms').click();
  await filling.getByRole('textbox', { name: 'Applicant', exact: true }).fill('0000317');
  await filling.getByRole('textbox', { name: 'Visit notes', exact: true }).fill('Keep this neighboring draft');
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  const launch = chrome(designer, 'Text field settings');
  const dialog = page.getByRole('dialog', { name: 'Text field settings' });
  const style = dialog.getByLabel('Input style');
  await chrome(designer, 'Case identifier').click();
  await launch.click();
  await expect(dialog.getByLabel('Character limit')).toBeFocused();
  await expect(style).toHaveValue('file');
  await expect(style).toBeDisabled();
  await chrome(dialog, 'Cancel').click();
  await chrome(designer, 'Applicant').click();
  await launch.click();
  await expect(style).toBeFocused();
  await expect(dialog.getByText('2 linked placements · Pages 1, 3')).toBeVisible();
  await style.selectOption('boxes');
  await dialog.getByLabel('Number of boxes').fill('6');
  await expect(dialog.getByText(/unsubmitted answer has 7 characters/)).toBeVisible();
  await expect(chrome(dialog, 'Apply field settings')).toBeDisabled();
  await dialog.press('Escape');
  await expect(launch).toBeFocused();

  await chrome(designer, 'Try filling').click();
  await filling.getByRole('textbox', { name: 'Applicant', exact: true }).fill('001沪27');
  await (await editorPdfTool(page, 'Design form')).click();
  await chrome(designer, 'Applicant').click();
  await launch.click();
  await style.selectOption('boxes');
  await dialog.getByLabel('Number of boxes').fill('5');
  await expect(dialog.getByText(/saved answer has 6 characters/)).toBeVisible();
  await dialog.getByLabel('Number of boxes').fill('6');
  await dialog.getByLabel('Reset default (optional)').fill('000198');
  const sample = dialog.getByRole('textbox', { name: 'Sample answer' });
  await sample.pressSequentially('0099997');
  await expect(sample).toHaveValue('009999');
  await expect(dialog.locator('.form-character-cells > span')).toHaveText(['0', '0', '9', '9', '9', '9']);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('text-settings-desktop.png') });
  await chrome(dialog, 'Apply field settings').click();
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();

  await chrome(page, 'Undo PDF edit').click();
  await expect(chrome(page, 'Redo PDF edit')).toBeEnabled();
  await chrome(designer, 'Applicant').click();
  await launch.click();
  await expect(style).toHaveValue('single');
  await expect(dialog.getByText('001沪27', { exact: true })).toBeVisible();
  await chrome(dialog, 'Cancel').click();
  await chrome(page, 'Redo PDF edit').click();
  await expect(chrome(page, 'Undo PDF edit')).toBeEnabled();
  await chrome(designer, 'Applicant').click();
  await launch.click();
  await expect(style).toHaveValue('boxes');
  await expect(dialog.getByLabel('Reset default (optional)')).toHaveValue('000198');
  await chrome(dialog, 'Cancel').click();
  await chrome(designer, 'Try filling').click();
  await expect(filling.getByRole('textbox', { name: 'Applicant', exact: true })).toHaveValue('001沪27');
  await expect(filling.getByRole('textbox', { name: 'Visit notes', exact: true })).toHaveValue('Keep this neighboring draft');

  const edited = await download(page);
  const output = await PDFDocument.load(edited.bytes);
  const field = output.getForm().getTextField('Applicant');
  expect(field.getText()).toBe('001沪27');
  expect(field.isCombed()).toBe(true);
  expect(field.getMaxLength()).toBe(6);
  expect(field.acroField.dict.get(PDFName.of('DV')).decodeText()).toBe('000198');
  expect(field.acroField.Kids().asArray().map(String)).toEqual(originalField.acroField.Kids().asArray().map(String));
  expect(output.getPage(0).node.Annots().asArray().map(String)).toEqual(source.getPage(0).node.Annots().asArray().map(String));
  expect(output.getPage(2).getRotation().angle).toBe(90);
  expect(output.getForm().getTextField('Case identifier').acroField.dict.get(PDFName.of('Ff')).asNumber())
    .toBe(fileField.acroField.dict.get(PDFName.of('Ff')).asNumber());
  expect(output.getForm().getTextField('Visit notes').getText()).toBe('Keep this neighboring draft');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await mkdir(proof.outputDir, { recursive: true });
    await writeFile(proof.outputPath('source.pdf'), bytes);
    await writeFile(proof.outputPath('linked-character-boxes.pdf'), edited.bytes);
  }
});

test('places a text field and changes its input style with Chinese touch controls', async ({ browser }, proof) => {
  test.setTimeout(100_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true,
    acceptDownloads: true, baseURL: proof.project.use.baseURL });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await open(page, await editablePdf(), 'zh');
    await chrome(page, '编辑工具').tap();
    await chrome(page, '制作表单').tap();
    const designer = page.getByRole('region', { name: '制作可填写表单' });
    const place = chrome(designer, '到页面上放置');
    await designer.getByLabel('字段名称', { exact: true }).fill('房间编号');
    await designer.getByLabel('输入方式').selectOption('boxes');
    await expect(designer.getByText('请输入格数。每格填写一个字符。')).toBeVisible();
    await expect(place).toBeDisabled();
    await designer.getByLabel('格数', { exact: true }).fill('６');
    await designer.getByLabel('重置默认值（可选）').fill('000071');
    await place.tap();
    await canvas(page).tap({ position: { x: 38, y: 56 } });
    const launch = chrome(designer, '文字字段设置');
    await expect(launch).toBeEnabled();
    const first = await download(page, '下载 PDF');
    const comb = (await PDFDocument.load(first.bytes)).getForm().getTextField('房间编号');
    expect(comb.isCombed()).toBe(true);
    expect(comb.getMaxLength()).toBe(6);
    expect(comb.acroField.dict.get(PDFName.of('DV')).decodeText()).toBe('000071');
    await launch.tap();
    const dialog = page.getByRole('dialog', { name: '文字字段设置' });
    await dialog.getByLabel('输入方式').selectOption('multiline');
    await dialog.getByLabel('字符上限').fill('');
    await dialog.getByLabel('重置默认值（可选）').fill('第一行\n第二行');
    const apply = chrome(dialog, '应用字段设置');
    await apply.scrollIntoViewIfNeeded();
    expect(await apply.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.right <= window.innerWidth &&
        button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('text-settings-touch.png') });
    await apply.tap();
    await expect(dialog).toBeHidden();
    await chrome(designer, '试填').tap();
    const filling = page.getByRole('region', { name: '填写表单' });
    await filling.getByRole('textbox', { name: '房间编号', exact: true }).fill('备注一\n备注二');
    const final = await download(page, '下载 PDF');
    const field = (await PDFDocument.load(final.bytes)).getForm().getTextField('房间编号');
    expect(field.isCombed()).toBe(false);
    expect(field.isMultiline()).toBe(true);
    expect(field.getMaxLength() ?? 0).toBe(0);
    expect(field.getText()).toBe('备注一\n备注二');
    expect(field.acroField.dict.get(PDFName.of('DV')).decodeText()).toBe('第一行\n第二行');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await mkdir(proof.outputDir, { recursive: true });
      await writeFile(proof.outputPath('new-character-boxes.pdf'), first.bytes);
      await writeFile(proof.outputPath('multiline-field.pdf'), final.bytes);
    }
  } finally { await context.close(); }
});

test('aligns, matches and spaces fields on a rotated cropped page in one undoable change', async ({ page }, proof) => {
  test.setTimeout(90_000);
  const original = await arrangeFormPdf();
  await open(page, original);
  await chrome(page, 'Forms').click();
  const draft = inspector(page).getByRole('textbox', { name: 'request.ticket', exact: true });
  await draft.fill('00032');
  await chrome(page, 'Page 2').click();
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  const launch = chrome(designer, 'Arrange fields');
  await launch.click();
  const dialog = page.getByRole('dialog', { name: 'Arrange fields' });
  const search = dialog.getByRole('searchbox', { name: 'Find a field' });
  await expect(search).toBeFocused();
  await search.fill('Packing');
  await dialog.getByRole('checkbox', { name: 'Packing code', exact: true }).check();
  await search.fill('Dock');
  await dialog.getByRole('checkbox', { name: 'Dock reference', exact: true }).check();
  await search.clear();
  const dropdown = chrome(dialog, 'On page: dispatch.window');
  await dropdown.click();
  await expect(dropdown).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByText('3 selected', { exact: true })).toBeVisible();
  await chrome(dialog, 'Left edges').click();
  await dialog.getByRole('combobox', { name: 'Reference field' }).selectOption({ label: 'Packing code' });
  await chrome(dialog, 'Match width').click();
  await chrome(dialog, 'Space down').click();
  await chrome(dialog, 'Horizontally').click();
  await chrome(dialog, 'Undo preview step').click();
  const apply = chrome(dialog, 'Apply 3 changes');
  await expect(apply).toBeEnabled();
  await expect(dialog.locator('.form-layout-origin')).toHaveCount(3);
  await page.screenshot({ path: proof.outputPath('arrangement-preview.png') });
  await apply.click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(launch).toBeFocused();

  const widgetBounds = async () => {
    await launch.click();
    await expect(dropdown).toBeVisible();
    const bounds = await dropdown.getAttribute('style');
    await page.keyboard.press('Escape');
    await expect(launch).toBeFocused();
    return bounds;
  };
  const after = await widgetBounds();
  await chrome(page, 'Undo PDF edit').click();
  expect(await widgetBounds()).not.toBe(after);
  await chrome(page, 'Redo PDF edit').click();
  expect(await widgetBounds()).toBe(after);
  await chrome(designer, 'Try filling').click();
  await expect(draft).toHaveValue('00032');
  const output = (await download(page)).bytes;
  const pdf = await PDFDocument.load(output);
  const form = pdf.getForm();
  const placements = [form.getTextField('Packing code').acroField.getWidgets()[0],
    form.getTextField('Dock reference').acroField.getWidgets()[0], form.getDropdown('dispatch.window').acroField.getWidgets()[1]];
  const [first, middle, last] = placements.map((widget) => widget.getRectangle());
  for (const rect of [middle, last]) {
    expect(rect.y).toBeCloseTo(first.y, 2);
    expect(rect.height).toBeCloseTo(first.height, 2);
  }
  expect(last.x - middle.x - middle.width).toBeCloseTo(middle.x - first.x - first.width, 2);
  expect(form.getDropdown('dispatch.window').getSelected()).toEqual(['PM']);
  expect(form.getTextField('Packing code').getText()).toBe('PACK 018');
  expect(form.getTextField('request.ticket').getText()).toBe('00032');
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('arranged.pdf'), output);
});

test('reviews an overlapping form layout and cancels it on a narrow touch screen', async ({ browser }, proof) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true,
    baseURL: proof.project.use.baseURL });
  try {
    const page = await context.newPage();
    await open(page, await arrangeFormPdf(), 'zh');
    await chrome(page, '编辑工具').tap();
    await chrome(page, '制作表单').tap();
    const designer = page.getByRole('region', { name: '制作可填写表单' });
    const launch = chrome(designer, '排列字段');
    await launch.tap();
    const dialog = page.getByRole('dialog', { name: '排列字段' });
    const find = dialog.getByRole('searchbox', { name: '搜索字段' });
    for (const name of ['dispatch.instructions', 'request.ticket', 'dispatch.visitor']) {
      await find.fill(name);
      await dialog.getByRole('checkbox', { name, exact: true }).tap();
    }
    await chrome(dialog, '上边缘').tap();
    const overlap = dialog.getByRole('checkbox', { name: '保留预览中 3 个字段的重叠' });
    await expect(overlap).toBeVisible();
    await expect(chrome(dialog, '应用 2 处改动')).toBeDisabled();
    await overlap.tap();
    await expect(chrome(dialog, '应用 2 处改动')).toBeEnabled();
    await chrome(dialog, '上下等距').tap();
    await expect(dialog.getByText(/没有足够的空间/u)).toBeVisible();
    await chrome(dialog, '撤销预览中的一步').tap();
    await expect(overlap).toBeHidden();
    await expect(chrome(dialog, '应用布局')).toBeDisabled();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await chrome(dialog, '取消').tap();
    await expect(launch).toBeFocused();
    await chrome(page, '关闭文件').tap();
    await expect(page.getByRole('heading', { name: '全部工具', exact: true })).toBeVisible();
    await expect.poll(() => page.workers().map(worker => worker.url())).toEqual([]);
    expect(await documentStorage(page)).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
  } finally {
    await context.close();
  }
});

test('authors and rehearses tab order, then traverses the saved widget sequence', async ({ page }, proof) => {
  test.setTimeout(90_000);
  const original = await formTabOrderPdf();
  await open(page, original);
  await chrome(page, 'Forms').click();
  const filling = inspector(page).getByRole('region', { name: 'Fill forms' });
  await filling.getByRole('textbox', { name: 'Applicant', exact: true }).fill('Reviewed draft');
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  const launch = chrome(designer, 'Field tab order');
  const dialog = page.getByRole('dialog', { name: 'Field tab order' });
  const mode = dialog.getByRole('combobox', { name: 'Order rule' });
  const names = dialog.locator('.form-tab-name');
  await launch.click();
  await expect(mode).toBeFocused();
  await expect(mode).toHaveValue('rows');
  await expect(names).toHaveText(['Applicant', 'Processing', 'Needs follow-up']);
  await mode.selectOption('manual');
  await chrome(dialog, 'Sort down columns').click();
  await expect(names).toHaveText(['Needs follow-up', 'Applicant', 'Processing']);
  await chrome(dialog, 'Sort across rows').click();
  const rows = dialog.locator('.form-tab-stops li');
  await rows.filter({ hasText: 'Processing' }).dragTo(rows.filter({ hasText: 'Applicant' }), { targetPosition: { x: 52, y: 8 } });
  await expect(names).toHaveText(['Processing', 'Applicant', 'Needs follow-up']);
  await expect(chrome(dialog, 'Select step 1 on page Processing')).toBeVisible();
  const position = dialog.getByRole('spinbutton', { name: 'Move to position' });
  await chrome(dialog, 'Select step 3 on page Needs follow-up').click();
  await position.fill('1');
  await chrome(dialog, 'Move').click();
  await expect(names).toHaveText(['Needs follow-up', 'Processing', 'Applicant']);
  await position.fill('3');
  await position.press('Enter');
  await expect(names).toHaveText(['Processing', 'Applicant', 'Needs follow-up']);
  await chrome(dialog, 'Try the Tab key').click();
  const rehearsal = chrome(dialog, 'Finish rehearsal');
  const status = dialog.getByRole('status');
  await expect(status).toContainText('1 / 3 · Processing');
  await rehearsal.press('Tab');
  await expect(status).toContainText('2 / 3 · Applicant');
  await rehearsal.press('Shift+Tab');
  await expect(status).toContainText('1 / 3 · Processing');
  await rehearsal.press('Escape');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: proof.outputPath('tab-order-preview.png') });
  await chrome(dialog, 'Apply tab order').click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(launch).toBeFocused();

  await chrome(page, 'Undo PDF edit').click();
  await launch.click();
  await expect(mode).toHaveValue('rows');
  await expect(names).toHaveText(['Applicant', 'Processing', 'Needs follow-up']);
  await page.keyboard.press('Escape');
  await chrome(page, 'Redo PDF edit').click();
  await launch.click();
  await expect(mode).toHaveValue('manual');
  await expect(names).toHaveText(['Processing', 'Applicant', 'Needs follow-up']);
  await page.keyboard.press('Escape');
  await chrome(designer, 'Try filling').click();
  await chrome(filling, 'Fill on page').click();
  const onPage = page.getByRole('group', { name: 'Fillable fields on the page' });
  const applicant = onPage.getByLabel('Applicant', { exact: true });
  const processing = onPage.getByLabel('Processing', { exact: true });
  await expect(applicant).toHaveValue('Reviewed draft');
  await processing.press('Tab');
  await expect(applicant).toBeFocused();
  await applicant.press('Tab');
  await expect(onPage.getByLabel('Needs follow-up', { exact: true })).toBeFocused();
  await applicant.press('Shift+Tab');
  await expect(processing).toBeFocused();

  const output = (await download(page)).bytes;
  const pdf = await PDFDocument.load(output);
  const source = await PDFDocument.load(original);
  const [readOnly, dropdown, link, followup, contact] = source.getPage(0).node.Annots().asArray().map(String);
  expect(pdf.getPage(0).node.Annots().asArray().map(String)).toEqual([readOnly, dropdown, link, contact, followup]);
  expect(String(pdf.getPage(0).node.get(PDFName.of('Tabs')))).toBe('/W');
  expect(String(pdf.catalog.get(PDFName.of('Version')))).toBe('/2.0');
  expect(pdf.getForm().getTextField('Applicant').getText()).toBe('Reviewed draft');
  expect(pdf.getForm().getTextField('Case identifier').getText()).toBe('AUTO-017');
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('manual-tab-order.pdf'), output);
});

test('sets page tab rules and reviews linked document tags on a narrow touch screen', async ({ browser }, proof) => {
  test.setTimeout(85_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true,
    baseURL: proof.project.use.baseURL });
  try {
    const page = await context.newPage();
    const original = await formTabOrderPdf();
    await open(page, original);
    await (await editorPdfTool(page, 'Design form', { touch: true })).tap();
    const designer = page.getByRole('region', { name: 'Design fillable form' });
    const launch = chrome(designer, 'Field tab order');
    const dialog = page.getByRole('dialog', { name: 'Field tab order' });
    const mode = dialog.getByRole('combobox', { name: 'Order rule' });
    const pageRange = dialog.getByRole('checkbox', { name: 'Use a page range' });
    const range = dialog.getByRole('textbox', { name: 'Pages, for example 1, 3–5', exact: true });
    const apply = chrome(dialog, 'Apply tab order');
    await launch.tap();
    await mode.selectOption('columns');
    await pageRange.tap();
    await range.fill('4');
    await expect(apply).toBeDisabled();
    await expect(dialog.getByText('Enter a valid page range.')).toBeVisible();
    await range.fill('1, 3');
    await dialog.getByRole('combobox', { name: 'Preview page' }).selectOption('2');
    await expect(dialog.getByAltText('Fields on page 3')).toBeVisible();
    await expect(dialog.locator('.form-tab-name').filter({ hasText: 'Site access' })).toHaveCount(1);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await apply.tap();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await launch.tap();
    await mode.selectOption('structure');
    await pageRange.tap();
    await range.fill('1,3');
    await expect(dialog.getByText(/no tags linked to fields/u)).toBeVisible();
    await expect(apply).toBeDisabled();
    await range.fill('3');
    await expect(dialog.locator('.form-tab-name').first()).toHaveText('Visit notes');
    await expect(dialog.locator('.form-tab-name').nth(1)).toHaveText('Applicant');
    await page.screenshot({ path: proof.outputPath('tag-order-touch.png') });
    await apply.tap();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    const output = (await download(page)).bytes;
    const saved = await PDFDocument.load(output);
    const source = await PDFDocument.load(original);
    expect(saved.getPages().map((item) => item.node.get(PDFName.of('Tabs'))?.toString())).toEqual(['/C', undefined, '/S']);
    expect(saved.getPage(2).getRotation().angle).toBe(90);
    expect(saved.getPage(2).node.Annots().asArray().map(String)).toEqual(source.getPage(2).node.Annots().asArray().map(String));
    await writeFile(proof.outputPath('source.pdf'), original);
    await writeFile(proof.outputPath('rules-tab-order.pdf'), output);
  } finally {
    await context.close();
  }
});

test('copies a linked text field onto a rotated page and shares an existing answer draft', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await resetFormPdf();
  const remote = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(proof.project.use.baseURL).origin || request.method() !== 'GET')) remote.push(url.href);
  });
  await open(page, original);
  await chrome(page, 'Forms').click();
  const formPanel = inspector(page).getByRole('region', { name: 'Fill forms' });
  await formPanel.getByRole('textbox', { name: 'dispatch.instructions' }).fill('共享工作台');
  await formPanel.getByRole('textbox', { name: 'request.ticket' }).fill('00818');
  const { designer, launch, dialog } = await chooseCopyField(page, 'dispatch.instructions');
  await page.keyboard.press('Escape');
  await expect(launch).toBeFocused();
  await launch.click();
  await dialog.getByLabel('How answers work').selectOption('linked');
  await expect(dialog.getByAltText('Preview of page 2')).toBeVisible();
  await expect(dialog.locator('.form-copy-outline > span')).toHaveCount(1);
  await chrome(dialog, 'Place 1 copy').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(canvas(page).getByAltText('Preview of page 2')).toBeVisible();
  await expect(chrome(designer, 'dispatch.instructions')).toBeVisible();
  await chrome(page, 'Undo PDF edit').click();
  await expect(chrome(designer, 'dispatch.instructions')).toHaveCount(0);
  await chrome(page, 'Redo PDF edit').click();
  await expect(chrome(designer, 'dispatch.instructions')).toBeVisible();
  await chrome(designer, 'Try filling').click();
  const shared = formPanel.getByRole('textbox', { name: 'dispatch.instructions' });
  await expect(shared).toHaveValue('共享工作台');
  await expect(formPanel.getByRole('textbox', { name: 'request.ticket' })).toHaveValue('00818');
  await shared.fill('跨页填写结果');
  const output = (await download(page)).bytes;
  const pdf = await PDFDocument.load(output);
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(pdf.getPage(1).getCropBox()).toEqual({ x: 22, y: 34, width: 575, height: 470 });
  const form = pdf.getForm();
  const copied = form.getTextField('dispatch.instructions');
  expect(copied.getText()).toBe('跨页填写结果');
  expect(copied.acroField.getWidgets()).toHaveLength(2);
  expect(form.getTextField('request.ticket').getText()).toBe('00818');
  expect(remote).toEqual([]);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('linked.pdf'), output);
});

test('previews bounds then makes an independent dropdown with the original choice codes and default', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const fixture = await PDFDocument.load(await resetFormPdf());
  fixture.addPage([220, 300]);
  const original = await fixture.save({ updateFieldAppearances: false });
  await open(page, original);
  const { designer, dialog } = await chooseCopyField(page, 'dispatch.window');
  await expect(dialog.getByAltText('Preview of page 2')).toBeVisible();
  const move = dialog.getByRole('spinbutton', { name: 'Move down (pt)', exact: true });
  await move.fill('600');
  await expect(dialog.locator('.form-copy-blocked li')).toHaveCount(2);
  await expect(chrome(dialog, 'Place 0 copies')).toBeDisabled();
  await move.fill('0');
  await dialog.getByRole('checkbox', { name: 'Copy the current answer' }).uncheck();
  const skip = dialog.getByRole('checkbox', { name: 'Skip these placements' });
  await expect(chrome(dialog, 'Place 1 copy')).toBeDisabled();
  await skip.check();
  await move.fill('2');
  await expect(skip).not.toBeChecked();
  await move.fill('0');
  await skip.check();
  await expect(chrome(dialog, 'Place 1 copy')).toBeEnabled();
  await page.screenshot({ path: proof.outputPath('copy-dropdown-preview.png') });
  await chrome(dialog, 'Place 1 copy').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const blank = (await download(page)).bytes;
  const blankForm = (await PDFDocument.load(blank)).getForm();
  const duplicate = blankForm.getDropdown('dispatch.window_2');
  expect(duplicate.getSelected()).toEqual([]);
  expect(duplicate.acroField.dict.get(PDFName.of('DV')).toString()).toMatch(/AM|414D/i);
  expect(duplicate.getOptions()).toEqual(['Early shift', 'Late shift']);
  expect(blankForm.getDropdown('dispatch.window').getSelected()).toEqual(['PM']);
  expect((await PDFDocument.load(blank)).getPage(2).node.Annots()?.size() ?? 0).toBe(0);
  await chrome(designer, 'Try filling').click();
  const formPanel = inspector(page).getByRole('region', { name: 'Fill forms' });
  await formPanel.getByRole('combobox', { name: 'dispatch.window_2', exact: true }).selectOption('AM');
  const result = (await download(page)).bytes;
  const applied = (await PDFDocument.load(result)).getForm();
  expect(applied.getDropdown('dispatch.window_2').getSelected()).toEqual(['AM']);
  expect(applied.getDropdown('dispatch.window').getSelected()).toEqual(['PM']);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('blank-copy.pdf'), blank);
  await writeFile(proof.outputPath('independent.pdf'), result);
});

test('arranges a complete independent radio group on the same page in one undoable edit', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await resetFormPdf();
  await open(page, original);
  const { designer, dialog } = await chooseCopyField(page, 'dispatch.channel · Email');
  await dialog.getByLabel('Place copies').selectOption('grid');
  await expect(dialog.getByAltText('Preview of page 1')).toBeVisible();
  await expect(dialog.locator('.form-copy-outline > span')).toHaveCount(2);
  await dialog.getByRole('spinbutton', { name: 'Total rows' }).fill('1');
  await dialog.getByRole('spinbutton', { name: 'Total columns' }).fill('2');
  await expect(chrome(dialog, 'Place 1 copy')).toBeEnabled();
  await chrome(dialog, 'Place 1 copy').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(chrome(designer, 'dispatch.channel_2 · Email')).toBeVisible();
  const output = (await download(page)).bytes;
  const form = (await PDFDocument.load(output)).getForm();
  const radio = form.getRadioGroup('dispatch.channel_2');
  expect(radio.getOptions()).toEqual(['Email', 'Phone']);
  expect(radio.getSelected()).toBe('Phone');
  expect(radio.acroField.getWidgets()).toHaveLength(2);
  await chrome(page, 'Undo PDF edit').click();
  await expect(chrome(designer, 'dispatch.channel_2 · Email')).toHaveCount(0);
  await chrome(page, 'Redo PDF edit').click();
  await expect(chrome(designer, 'dispatch.channel_2 · Email')).toBeVisible();
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('radio-grid.pdf'), output);
});

test('links both options of a radio group and writes matching appearance states across pages', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await resetFormPdf();
  await open(page, original);
  const { designer, dialog } = await chooseCopyField(page, 'dispatch.channel · Email');
  await dialog.getByLabel('How answers work').selectOption('linked');
  await expect(dialog.getByAltText('Preview of page 2')).toBeVisible();
  await expect(dialog.locator('.form-copy-outline > span')).toHaveCount(2);
  await chrome(dialog, 'Place 1 copy').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(chrome(designer, 'Copy field')).toBeEnabled();
  const linked = (await download(page)).bytes;
  const originalValue = (await PDFDocument.load(linked)).getForm().getRadioGroup('dispatch.channel');
  expect(originalValue.getSelected()).toBe('Phone');
  expect(originalValue.getOptions()).toEqual(['Email', 'Phone', 'Email', 'Phone']);
  expect(originalValue.acroField.getWidgets().map((widget) => widget.getAppearanceState().asString())).toEqual(['/Off', '/1', '/Off', '/1']);
  await chrome(designer, 'Try filling').click();
  await inspector(page).getByRole('combobox', { name: 'dispatch.channel', exact: true }).selectOption('Email');
  const output = (await download(page)).bytes;
  const updated = (await PDFDocument.load(output)).getForm().getRadioGroup('dispatch.channel');
  expect(updated.getSelected()).toBe('Email');
  expect(updated.acroField.getWidgets().map((widget) => widget.getAppearanceState().asString())).toEqual(['/0', '/Off', '/0', '/Off']);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('linked-radio.pdf'), linked);
  await writeFile(proof.outputPath('filled-radio.pdf'), output);
});

test('keeps the original reading tag when linking a merged form widget', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await taggedMergedFormPdf();
  await open(page, original);
  const { dialog } = await chooseCopyField(page, 'Route code');
  await dialog.getByLabel('How answers work').selectOption('linked');
  await expect(dialog.getByAltText('Preview of page 2')).toBeVisible();
  await chrome(dialog, 'Place 1 copy').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const output = (await download(page)).bytes;
  const pdf = await PDFDocument.load(output);
  const originalRef = (await PDFDocument.load(original)).getForm().getTextField('Route code').ref;
  const field = pdf.getForm().getTextField('Route code');
  expect(String(field.ref)).toBe(String(originalRef));
  expect(field.getText()).toBe('Code 001');
  expect(field.acroField.dict.lookup(PDFName.of('DV')).decodeText()).toBe('Original code');
  const pageOne = pdf.getPage(0);
  const root = pdf.catalog.lookup(PDFName.of('StructTreeRoot'), PDFDict);
  const label = root.lookup(PDFName.of('K'), PDFArray).lookup(0, PDFDict);
  const object = label.lookup(PDFName.of('K'), PDFDict);
  expect(String(object.get(PDFName.of('Obj')))).toBe(String(pageOne.node.Annots().get(0)));
  expect(String(object.get(PDFName.of('Pg')))).toBe(String(pageOne.ref));
  const originalPlacement = pageOne.node.Annots().lookup(0, PDFDict);
  expect(originalPlacement.get(PDFName.of('StructParent')).toString()).toBe('0');
  expect(originalPlacement.lookup(PDFName.of('Subtype'), PDFName).asString()).toBe('/Widget');
  expect(pdf.getPage(1).node.Annots().lookup(0, PDFDict).get(PDFName.of('StructParent'))).toBeUndefined();
  const parentTree = root.lookup(PDFName.of('ParentTree'), PDFDict).lookup(PDFName.of('Nums'), PDFArray);
  expect(parentTree.lookup(1, PDFDict)).toBe(label);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('tagged-linked.pdf'), output);
});

test('places a scoped native reset button on a rotated page and reopens it for filling', async ({ page }, proof) => {
  test.setTimeout(85_000);
  const original = await resetFormPdf();
  const remote = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(proof.project.use.baseURL).origin || request.method() !== 'GET')) remote.push(url.href);
  });
  await open(page, original);
  await chrome(page, 'Page 2').click();
  await expect(canvas(page).getByAltText('Preview of page 2')).toBeVisible();
  await (await editorPdfTool(page, 'Design form')).click();
  // At fit width, the lower quarter of this rotated page falls below the editing viewport.
  await expect(canvas(page)).toHaveAttribute('aria-busy', 'false');
  await canvas(page).evaluate((sheet) => sheet.scrollIntoView({ block: 'end' }));
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  const launch = chrome(designer, 'Add reset button');
  const author = page.getByRole('dialog', { name: 'Add reset button' });
  const title = author.getByRole('textbox', { name: 'Button label' });
  await launch.click();
  await expect(title).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(launch).toBeFocused();
  await launch.click();
  await title.fill('恢复工作台');
  await author.getByLabel('Fields to restore').selectOption('choose');
  await expect(chrome(author, 'Place button on page')).toBeDisabled();
  const query = author.getByRole('searchbox', { name: 'Find a field' });
  await query.fill('instructions');
  await author.getByRole('checkbox', { name: 'dispatch.instructions', exact: true }).check();
  await query.fill('window');
  await chrome(author, 'Select matches').click();
  await query.clear();
  await expect(author.getByRole('checkbox', { name: 'dispatch.locked' })).toHaveCount(0);
  await expect(author.getByText('2 fillable fields will be restored.')).toBeVisible();
  await page.screenshot({ path: proof.outputPath('author-reset-scope.png') });
  await chrome(author, 'Place button on page').click();
  await drag(page, .09, .73, .51, .8);
  await expect(chrome(designer, 'Edit reset button')).toBeVisible();
  await chrome(page, 'Undo PDF edit').click();
  await expect(designer.getByRole('button', { name: '恢复工作台', exact: true })).toHaveCount(0);
  await chrome(page, 'Redo PDF edit').click();
  await expect(designer.getByRole('button', { name: '恢复工作台', exact: true })).toBeVisible();
  const created = (await download(page)).bytes;
  const pdf = await PDFDocument.load(created);
  const nativeForm = pdf.getForm();
  const widget = nativeForm.getButton('Reset form').acroField.getWidgets()[0].dict;
  const action = widget.lookup(PDFName.of('A'), PDFDict);
  expect(action.lookup(PDFName.of('S'), PDFName).asString()).toBe('/ResetForm');
  expect(action.lookup(PDFName.of('Fields'), PDFArray).asArray().map(String)).toEqual([
    String(nativeForm.getTextField('dispatch.instructions').ref),
    String(nativeForm.getDropdown('dispatch.window').ref),
  ]);
  expect(widget.lookup(PDFName.of('AP'), PDFDict).has(PDFName.of('N'))).toBe(true);
  expect(pdf.getPage(1).getCropBox()).toEqual({ x: 22, y: 34, width: 575, height: 470 });
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(nativeForm.getTextField('request.ticket').getText()).toBe('00981');
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(input('created-reset.pdf', created));
  await chrome(page, 'Fill form').click();
  await chrome(page, 'Page 2').click();
  await chrome(canvas(page), '恢复工作台').click();
  const review = page.getByRole('dialog', { name: 'Restore form defaults' });
  await expect(review.getByRole('checkbox', { name: 'Restore dispatch.instructions', exact: true })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'Restore dispatch.window', exact: true })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'Restore request.ticket', exact: true })).toHaveCount(0);
  await chrome(review, 'Apply reset').click();
  await expect(review).toBeHidden({ timeout: 20_000 });
  const reset = (await download(page)).bytes;
  const filled = (await PDFDocument.load(reset)).getForm();
  expect(filled.getTextField('dispatch.instructions').getText()).toBe('Pickup desk');
  expect(filled.getDropdown('dispatch.window').getSelected()).toEqual(['AM']);
  expect(filled.getTextField('request.ticket').getText()).toBe('00981');
  expect(remote).toEqual([]);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('authored.pdf'), created);
  await writeFile(proof.outputPath('applied.pdf'), reset);
});

test('edits an imported reset button while preserving its original mouse-up action until retargeted', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await resetFormPdf();
  await open(page, original);
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  await chrome(designer, 'Restore except ticket').click();
  const edit = chrome(designer, 'Edit reset button');
  const dialog = page.getByRole('dialog', { name: 'Edit reset button' });
  const save = chrome(dialog, 'Save button');
  await edit.click();
  await expect(dialog.getByText('5 fillable fields will be restored.')).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Button label' }).fill('恢复所选答案');
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  const renamed = (await download(page)).bytes;
  async function readButton(bytes) {
    const form = (await PDFDocument.load(bytes)).getForm();
    const widget = form.getButton('Restore except ticket').acroField.getWidgets()[0].dict;
    const action = widget.lookup(PDFName.of('AA'), PDFDict).lookup(PDFName.of('U'), PDFDict);
    expect(widget.has(PDFName.of('A'))).toBe(false);
    expect(action.lookup(PDFName.of('S'), PDFName).asString()).toBe('/ResetForm');
    return { action, form, widget };
  }
  const before = await readButton(renamed);
  expect(before.action.get(PDFName.of('Flags'))?.toString()).toBe('1');
  expect(before.action.lookup(PDFName.of('Fields'), PDFArray).asArray().map(String)).toEqual([
    '(request.ticket)', String(before.form.getTextField('dispatch.visitor').ref),
  ]);
  await edit.click();
  await expect(dialog.getByRole('textbox', { name: 'Button label' })).toHaveValue('恢复所选答案');
  await dialog.getByLabel('Fields to restore').selectOption('choose');
  await expect(dialog.getByRole('checkbox', { name: 'dispatch.instructions', exact: true })).toBeChecked();
  await chrome(dialog, 'Clear matches').click();
  await expect(save).toBeDisabled();
  await dialog.getByRole('searchbox', { name: 'Find a field' }).fill('visitor');
  await dialog.getByRole('checkbox', { name: 'dispatch.visitor', exact: true }).check();
  await save.click();
  await expect(dialog).toBeHidden();
  const retargeted = (await download(page)).bytes;
  const after = await readButton(retargeted);
  expect(Number(after.action.get(PDFName.of('Flags'))?.toString() ?? 0)).toBe(0);
  expect(after.action.lookup(PDFName.of('Fields'), PDFArray).asArray().map(String)).toEqual([
    String(after.form.getTextField('dispatch.visitor').ref),
  ]);
  await writeFile(proof.outputPath('source.pdf'), original);
  await writeFile(proof.outputPath('renamed.pdf'), renamed);
  await writeFile(proof.outputPath('retargeted.pdf'), retargeted);
});

test('reviews form defaults and undoes native and draft-only resets without losing other answers', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await resetFormPdf({ chinese: true });
  await open(page, original);
  await chrome(page, 'Forms').click();
  const panel = inspector(page).getByRole('region', { name: 'Fill forms' });
  const instructions = panel.getByRole('textbox', { name: 'dispatch.instructions' });
  const ticket = panel.getByRole('textbox', { name: 'request.ticket' });
  const reset = chrome(panel, 'Restore defaults');
  const review = page.getByRole('dialog', { name: 'Restore form defaults' });
  const include = (name) => review.getByRole('checkbox', { name: 'Restore ' + name, exact: true });
  await instructions.fill('Need a ramp');
  await ticket.fill('00982');
  await reset.click();
  await chrome(review, 'Current page (1)').click();
  await expect(include('dispatch.areas')).toHaveCount(0);
  await chrome(review, 'Entire document').click();
  await expect(include('dispatch.areas')).toBeChecked();
  await expect(include('dispatch.locked')).toBeDisabled();
  await include('request.ticket').uncheck();
  await review.getByRole('searchbox', { name: 'Find a field' }).fill('window');
  await expect(review.getByText('Early shift', { exact: true })).toBeVisible();
  await expect(review.getByText('6 fields selected', { exact: true })).toBeVisible();
  await chrome(review, 'Apply reset').click();
  await expect(review).toBeHidden({ timeout: 20_000 });
  await expect(reset).toBeFocused();
  await expect(instructions).toHaveValue('取件柜台');
  await expect(ticket).toHaveValue('00982');
  await expect(panel.getByRole('checkbox', { name: 'dispatch.copy' })).toBeChecked();
  await expect(panel.getByRole('combobox', { name: 'dispatch.channel' })).toHaveValue('Email');
  await expect(panel.getByRole('listbox', { name: 'dispatch.areas' })).toHaveValues(['North', 'West']);
  await chrome(page, 'Undo PDF edit').click();
  await expect(instructions).toHaveValue('Need a ramp');
  await expect(ticket).toHaveValue('00982');
  await chrome(page, 'Redo PDF edit').click();
  await expect(instructions).toHaveValue('取件柜台');
  await instructions.fill('Draft only');
  await reset.click();
  await include('request.ticket').uncheck();
  await expect(review.getByText('1 field selected', { exact: true })).toBeVisible();
  await chrome(review, 'Apply reset').click();
  await expect(instructions).toHaveValue('取件柜台');
  await chrome(page, 'Undo PDF edit').click();
  await expect(instructions).toHaveValue('Draft only');
  await expect(ticket).toHaveValue('00982');
  await chrome(page, 'Redo PDF edit').click();
  await expect(instructions).toHaveValue('取件柜台');
  const bytes = (await download(page)).bytes;
  const form = (await PDFDocument.load(bytes)).getForm();
  expect(form.getTextField('dispatch.visitor').getText()).toBeUndefined();
  expect(form.getTextField('request.ticket').getText()).toBe('00982');
  expect(form.getTextField('dispatch.locked').getText()).toBe('Read-only value');
  await writeFile(proof.outputPath('reset-source.pdf'), original);
  await writeFile(proof.outputPath('reset-reviewed.pdf'), bytes);
});

test('reviews an imported reset button scope and leaves excluded fields intact', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await resetFormPdf();
  const remote = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(proof.project.use.baseURL).origin || request.method() !== 'GET')) remote.push(url.href);
  });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(input('native-reset.pdf', original));
  await chrome(page, 'Fill form').click();
  const restore = chrome(canvas(page), 'Restore dispatch');
  const except = chrome(canvas(page), 'Restore except ticket');
  const review = page.getByRole('dialog', { name: 'Restore form defaults' });
  const include = (name) => review.getByRole('checkbox', { name: 'Restore ' + name, exact: true });
  await restore.click();
  await expect(include('dispatch.areas')).toBeChecked();
  await expect(include('request.ticket')).toHaveCount(0);
  await chrome(review, 'Apply reset').click();
  await expect(restore).toBeFocused();
  await expect(canvas(page).getByRole('textbox', { name: 'dispatch.instructions' })).toHaveValue('Pickup desk');
  await chrome(page, 'Undo PDF edit').click();
  await expect(canvas(page).getByRole('textbox', { name: 'dispatch.instructions' })).toHaveValue('Stand by');
  await except.click();
  await expect(include('dispatch.areas')).toBeChecked();
  await expect(include('request.ticket')).toHaveCount(0);
  await expect(include('dispatch.visitor')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const apply = chrome(review, 'Apply reset');
  await apply.scrollIntoViewIfNeeded();
  await expect.poll(() => apply.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.height >= 44 && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
  await page.screenshot({ path: proof.outputPath('reset-review-mobile.png') });
  await apply.click();
  await expect(review).toBeHidden({ timeout: 20_000 });
  const bytes = (await download(page)).bytes;
  const form = (await PDFDocument.load(bytes)).getForm();
  expect(form.getTextField('dispatch.visitor').getText()).toBe('Sample visitor');
  expect(form.getTextField('request.ticket').getText()).toBe('00981');
  expect(form.getTextField('dispatch.instructions').getText()).toBe('Pickup desk');
  expect(remote).toEqual([]);
  await writeFile(proof.outputPath('reset-source.pdf'), original);
  await writeFile(proof.outputPath('reset-from-button.pdf'), bytes);
});

function annotation(page, kind) {
  return page.node.Annots()?.asArray().map((ref) => page.doc.context.lookup(ref, PDFDict))
    .find((item) => item.get(PDFName.of('Subtype'))?.decodeText() === kind);
}

async function contents(bytes, index) {
  const loading = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 });
  try {
    const document = await loading.promise;
    const page = await document.getPage(index);
    const content = await page.getTextContent();
    return content.items.map((item) => item.str).join(' ');
  } finally { await loading.destroy(); }
}

async function drag(page, left, top, right, bottom) {
  const box = await canvas(page).boundingBox();
  await page.mouse.move(box.x + box.width * left, box.y + box.height * top);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * right, box.y + box.height * bottom, { steps: 12 });
  await page.mouse.up();
}

test('keeps primary PDF editing tools visible beside the page or above it in a compact workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, await editablePdf());
  const toolbar = page.getByRole('navigation', { name: 'PDF editing tools' });
  const rail = page.locator('.edit-pages');
  const stage = page.locator('.edit-stage');
  const toggle = chrome(toolbar, 'Editing tools');
  const select = chrome(toolbar, 'Select');
  const primaryTools = ['Edit text', 'Add text', 'Sign', 'Forms', 'Organize pages'];
  for (const tool of primaryTools) await expect(chrome(toolbar, tool)).toBeInViewport();
  const wideToolbar = await toolbar.boundingBox();
  const wideStage = await stage.boundingBox();
  expect(wideToolbar.x + wideToolbar.width).toBeLessThanOrEqual(wideStage.x + 1);
  expect((await rail.boundingBox()).y).toBeGreaterThan(wideToolbar.y);
  await expect(chrome(page, 'Download PDF')).toBeInViewport();

  await page.setViewportSize({ width: 800, height: 600 });
  await expect(canvas(page).locator('img')).toBeInViewport();
  for (const tool of primaryTools) await expect(chrome(toolbar, tool)).toBeInViewport();
  expect((await toolbar.boundingBox()).height).toBeLessThan(64);
  expect((await stage.boundingBox()).height).toBeGreaterThan(180);
  const paper = await canvas(page).boundingBox();
  await expect(select).toBeHidden();
  await toggle.press('Enter');
  await page.keyboard.press('Tab');
  await expect(select).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(select).toBeHidden();
  expect(await canvas(page).boundingBox()).toEqual(paper);
});

test('adds Unicode text, undoes, redoes and downloads while keeping the original intact', async ({ page }) => {
  const original = await editablePdf();
  await open(page, original);
  await chrome(page, 'Add text').click();
  await inspector(page).getByLabel('Text', { exact: true }).fill('本机已审阅');
  await chrome(page, 'Place in the middle').click();
  await expect(inspector(page).getByRole('button', { name: '本机已审阅' })).toBeVisible({ timeout: 20_000 });
  await chrome(page, 'Undo PDF edit').click();
  await expect(inspector(page).getByRole('button', { name: '本机已审阅' })).toHaveCount(0);
  await expect(chrome(page, 'Redo PDF edit')).toBeEnabled();
  await chrome(page, 'Redo PDF edit').click();
  await expect(inspector(page).getByRole('button', { name: '本机已审阅' })).toBeVisible();
  await inspector(page).getByRole('button', { name: '本机已审阅' }).click();
  await inspector(page).getByLabel('Annotation text').fill('已在本机审阅');
  await chrome(page, 'Update annotation').click();
  await expect(canvas(page).getByRole('button', { name: '已在本机审阅' })).toBeVisible();
  const saved = await download(page);
  expect(saved.name).toBe('local-project.edited.pdf');
  const modified = await PDFDocument.load(saved.bytes);
  const previous = await PDFDocument.load(original);
  expect(annotation(modified.getPage(0), 'FreeText')?.lookup(PDFName.of('Contents'))?.decodeText()).toBe('已在本机审阅');
  expect(annotation(previous.getPage(0), 'FreeText')).toBeUndefined();
  await chrome(page, 'Back to reading').click();
  await expect(chrome(page, 'Edit PDF')).toBeVisible();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
});

test('processes a local image, places it, drags it and preserves the new stamp position on download', async ({ page }) => {
  await open(page, await editablePdf());
  const data = await page.evaluate(() => {
    const sample = document.createElement('canvas');
    sample.width = 320; sample.height = 200;
    const context = sample.getContext('2d');
    context.fillStyle = '#f6ead3'; context.fillRect(0, 0, 320, 200);
    context.fillStyle = '#234c3e'; context.fillRect(60, 45, 200, 110);
    context.fillStyle = '#fdfbef'; context.font = 'bold 26px sans-serif'; context.fillText('LOCAL IMAGE', 75, 106);
    return sample.toDataURL('image/png').split(',')[1];
  });
  await chrome(page, 'Insert image').click();
  await page.getByLabel('Choose an image').setInputFiles(input('warm-scan.png', Buffer.from(data, 'base64'), 'image/png'));
  const preview = page.getByAltText('Adjusted image preview');
  await expect(preview).toBeVisible();
  const prior = await preview.getAttribute('src');
  await page.getByRole('slider', { name: 'White balance' }).press('End');
  await page.getByRole('slider', { name: 'Whiten paper' }).press('End');
  await page.getByRole('slider', { name: 'Sharpen' }).press('End');
  await page.getByRole('checkbox', { name: 'Trim blank borders' }).check();
  await expect(preview).not.toHaveAttribute('src', prior);
  await chrome(page, 'Place on the page').click();
  await chrome(page, 'Place in the middle').click();
  const overlay = canvas(page).getByRole('button', { name: 'Inserted image', exact: true });
  await expect(overlay).toBeVisible();
  const first = await overlay.boundingBox();
  // Aligning rewrites the page and replaces the annotation. Locate and measure
  // it in one browser task so a detached handle cannot outlive its sheet.
  const topOnPage = () => overlay.evaluateAll(([node]) => {
    const sheet = node?.closest('.edit-sheet');
    return sheet ? node.getBoundingClientRect().top - sheet.getBoundingClientRect().top : null;
  });
  const initialTop = await topOnPage();
  expect(initialTop).toBeGreaterThan(0);
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2 + 65, first.y + first.height / 2 + 52, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await overlay.boundingBox())?.x).toBeGreaterThan(first.x + 50);
  await chrome(page, 'Align to bottom margin').click();
  await expect.poll(topOnPage).toBeGreaterThan(initialTop + 90);
  const saved = await PDFDocument.load((await download(page)).bytes);
  const stamp = annotation(saved.getPage(0), 'Stamp');
  expect(stamp?.has(PDFName.of('AP'))).toBe(true);
  const rect = stamp.lookup(PDFName.of('Rect')).asRectangle();
  expect(rect.y).toBeCloseTo(12, 0);
  expect(rect.x).toBeGreaterThan(100);
});

const signatureChecks = { tag: ['@document-regression', '@input-compat'] };

test('reuses only opted-in visible signatures after placement and forgets them when leaving the editor', signatureChecks, async ({ page }) => {
  const pdf = await PDFDocument.load(await editablePdf());
  pdf.addPage([390, 510]);
  await open(page, await pdf.save());
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  const keep = dialog.getByRole('checkbox', { name: 'Keep this signature until I leave the editor' });
  const reuse = chrome(dialog, 'Reuse signature 1');
  const center = chrome(page, 'Place in the middle');
  const stamp = chrome(canvas(page), 'Typed signature');
  async function sign() {
    await (await editorPdfTool(page, 'Sign')).click();
    await expect(keep).toBeVisible();
    await expect(keep).not.toBeChecked();
  }
  async function type(value, remember) {
    await chrome(dialog, 'Type').click();
    await dialog.getByLabel('Name or initials').fill(value);
    if (remember) await keep.check();
    const place = chrome(dialog, 'Place signature');
    await expect(place).toBeEnabled({ timeout: 15_000 });
    await place.click();
    // Wait for the canvas encoder separately from the keyboard focus handoff.
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(center).toBeFocused();
  }
  await sign();
  await type('Cancelled', true);
  await page.keyboard.press('Escape');
  await expect(center).toHaveCount(0);
  await sign();
  await expect(reuse).toHaveCount(0);
  await type('Do not retain', false);
  await center.click();
  await expect(stamp).toHaveCount(1);

  await sign();
  await expect(reuse).toHaveCount(0);
  await type('Example QA', true);
  await center.click();
  await expect(stamp).toHaveCount(2);
  await chrome(page, 'Page 2').click();
  await expect(canvas(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await sign();
  await expect(reuse.locator('img')).toBeVisible();
  await reuse.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(center).toBeFocused();
  await center.click();
  await expect(stamp).toHaveCount(1);
  await sign();
  await expect(chrome(dialog, 'Reuse signature 2')).toHaveCount(0);
  await chrome(dialog, 'Cancel').click();
  const saved = await PDFDocument.load((await download(page)).bytes);
  const [initial, reused, untouched] = saved.getPages();
  for (const sheet of [initial, reused]) {
    expect(annotation(sheet, 'Stamp').lookup(PDFName.of('Subj')).decodeText()).toBe('Typed signature');
  }
  expect(annotation(untouched, 'Stamp')).toBeUndefined();
  await chrome(page, 'Back to reading').click();
  await chrome(page, 'Edit PDF').click();
  await sign();
  await expect(reuse).toHaveCount(0);
});

test('hands visible signature placement to the keyboard and restores focus when cancelled', signatureChecks, async ({ page }) => {
  await open(page, await editablePdf());
  const editingTools = chrome(page, 'Editing tools');
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  const center = chrome(page, 'Place in the middle');
  const signature = chrome(canvas(page), 'Typed signature');
  async function prepare() {
    await page.keyboard.press('Enter');
    await chrome(dialog, 'Type').press('Enter');
    await dialog.getByLabel('Name or initials').fill('Lin Test');
    const place = chrome(dialog, 'Place signature');
    await expect(place).toBeEnabled({ timeout: 15_000 });
    await place.press('Enter');
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(center).toBeFocused();
  }
  await (await editorPdfTool(page, 'Sign')).focus();
  await prepare();
  await page.keyboard.press('Escape');
  await expect(center).toHaveCount(0);
  await expect(editingTools).toBeFocused();
  await expect(signature).toHaveCount(0);

  await (await editorPdfTool(page, 'Sign')).focus();
  await prepare();
  await page.keyboard.press('Enter');
  await expect(signature).toBeVisible();
  const saved = await PDFDocument.load((await download(page)).bytes);
  expect(annotation(saved.getPage(0), 'Stamp').lookup(PDFName.of('Subj')).decodeText()).toBe('Typed signature');
});

test('respects a change of placement focus before the next paint', signatureChecks, async ({ page }) => {
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Sign')).click();
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  await chrome(dialog, 'Type').click();
  await dialog.getByLabel('Name or initials').fill('Focus');
  const place = chrome(dialog, 'Place signature');
  await expect(place).toBeEnabled({ timeout: 15_000 });
  // Reproduce an immediate move to Cancel before any deferred focus callback.
  await page.evaluate(() => {
    const watch = new MutationObserver(() => {
      if (!document.querySelector('.stage-placement button')) return;
      watch.disconnect();
      const cancel = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Cancel placement');
      cancel.focus();
    });
    watch.observe(document.body, { childList: true, subtree: true });
  });
  await place.press('Enter');
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(chrome(page, 'Cancel placement')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chrome(page, 'Place in the middle')).toHaveCount(0);
  await expect(chrome(canvas(page), 'Typed signature')).toHaveCount(0);
});

async function holdFirstSignature(page) {
  await page.addInitScript(() => {
    // Exercise the native encoder fallback when pixel readback is unavailable.
    const pixels = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      if (!this.canvas.closest('.signature-type-preview')) return pixels.apply(this, args);
      CanvasRenderingContext2D.prototype.getImageData = pixels;
      throw new DOMException('Pixel readback unavailable', 'SecurityError');
    };
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...args) {
      if (!this.closest('.signature-type-preview')) return encode.call(this, done, ...args);
      HTMLCanvasElement.prototype.toBlob = encode;
      return encode.call(this, blob => { window.finishSignature = (success) => done(success ? blob : null); }, ...args);
    };
  });
}

test('keeps keyboard focus for retry when signature encoding fails', signatureChecks, async ({ page }) => {
  await holdFirstSignature(page);
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Sign')).click();
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  await chrome(dialog, 'Type').click();
  await dialog.getByLabel('Name or initials').fill('Retry');
  const place = chrome(dialog, 'Place signature');
  await expect(place).toBeEnabled({ timeout: 15_000 });
  await place.press('Enter');
  await page.waitForFunction(() => typeof window.finishSignature === 'function');
  await expect(place).toBeDisabled();
  await expect(place).toBeFocused();
  await expect(dialog.getByRole('status')).toHaveText('Preparing…');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.finishSignature(false));
  await expect(dialog.getByRole('alert')).toContainText('The signature could not be prepared');
  await expect(place).toBeEnabled();
  await expect(place).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(chrome(page, 'Place in the middle')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chrome(canvas(page), 'Typed signature')).toHaveCount(1);
});

test('discards a cancelled signature even when its image arrives during the next signing', signatureChecks, async ({ page }) => {
  await holdFirstSignature(page);
  await open(page, await editablePdf());
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  const place = chrome(dialog, 'Place signature');
  const center = chrome(page, 'Place in the middle');
  const reuse = chrome(dialog, 'Reuse signature 1');
  async function prepare(value) {
    await (await editorPdfTool(page, 'Sign')).click();
    await chrome(dialog, 'Type').click();
    await dialog.getByLabel('Name or initials').fill(value);
    await expect(place).toBeEnabled({ timeout: 15_000 });
  }
  await prepare('Discard me');
  await dialog.getByRole('checkbox', { name: 'Keep this signature until I leave the editor' }).check();
  await place.click();
  await page.waitForFunction(() => typeof window.finishSignature === 'function');
  await expect(place).toBeDisabled();
  await chrome(dialog, 'Cancel').click();
  await expect(dialog).toBeHidden();
  await prepare('Only this one');
  await page.evaluate(() => window.finishSignature(true));
  await expect(dialog.getByLabel('Name or initials')).toHaveValue('Only this one');
  await expect(reuse).toHaveCount(0);
  await expect(center).toHaveCount(0);
  await place.click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(center).toBeFocused();
  await center.click();
  await expect(chrome(canvas(page), 'Typed signature')).toHaveCount(1);
  await (await editorPdfTool(page, 'Sign')).click();
  await expect(dialog).toBeVisible();
  await expect(reuse).toHaveCount(0);
});

test('compares original and polished strokes and saves a movable vector signature', async ({ page }, context) => {
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Sign')).click();
  const pad = page.locator('.signature-pad');
  await expect(chrome(page, 'Place signature')).toBeDisabled();
  const box = await pad.boundingBox();
  await page.mouse.move(box.x + box.width * .2, box.y + box.height * .66);
  await page.mouse.down();
  for (const [x, y] of [[.27, .24], [.31, .65], [.38, .43], [.45, .62], [.54, .48]]) {
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 5 });
  }
  await page.mouse.up();
  const image = () => pad.evaluate((sheet) => sheet.toDataURL());
  const polished = await image();
  await chrome(page, 'Original strokes').click();
  const original = await image();
  expect(original).not.toBe(polished);
  await chrome(page, 'Type').click();
  await chrome(page, 'Draw').click();
  expect(await image()).toBe(original);
  await chrome(page, 'Polished').click();
  expect(await image()).toBe(polished);
  // A short dot is a separate stroke, so undo keeps the rest of the signature.
  await page.mouse.click(box.x + box.width * .56, box.y + box.height * .30);
  expect(await image()).not.toBe(polished);
  await chrome(page, 'Undo stroke').click();
  expect(await image()).toBe(polished);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(context.outputPath('polished-strokes.png'), Buffer.from(polished.split(',')[1], 'base64'));
    await writeFile(context.outputPath('original-strokes.png'), Buffer.from(original.split(',')[1], 'base64'));
  }
  await chrome(page, 'Place signature').click();
  await chrome(page, 'Place in the middle').click();
  await expect(canvas(page).getByRole('button', { name: 'Handwritten signature' })).toBeVisible();
  await chrome(page, 'Center horizontally').click();
  await expect(chrome(page, 'Center horizontally')).toBeEnabled();
  const { bytes } = await download(page);
  const saved = await PDFDocument.load(bytes);
  const stamp = annotation(saved.getPage(0), 'Stamp');
  expect(stamp.lookup(PDFName.of('Subj')).decodeText()).toBe('Handwritten signature');
  expect(stamp.lookup(PDFName.of('F')).asNumber() & 4).toBe(4);
  const appearance = stamp.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFRawStream);
  const resources = appearance.dict.lookup(PDFName.of('Resources'), PDFDict);
  const objects = resources.lookup(PDFName.of('XObject'), PDFDict).entries().map(([, ref]) => saved.context.lookup(ref, PDFRawStream));
  expect(objects.length).toBeGreaterThan(0);
  expect(objects.every((item) => item.dict.lookup(PDFName.of('Subtype')).toString() === '/Form')).toBe(true);
  const operators = objects.map((item) => Buffer.from(decodePDFRawStream(item).decode()).toString('ascii')).join('\n');
  expect(operators).toMatch(/ c\s/);
  expect(operators).toMatch(/\nf\s/);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(context.outputPath('polished-signature.pdf'), bytes);
});

test('keeps a fast mouse stroke visible, tapers the endpoint and accepts touch in a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Sign')).click();
  const pad = page.locator('.signature-pad');
  const box = await pad.boundingBox();
  const y = box.y + box.height * .61;
  await page.mouse.move(box.x + box.width * .16, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .20, y);
  await page.mouse.move(box.x + box.width * .84, y);
  await page.mouse.up();
  const widths = await pad.evaluate((sheet) => {
    const { width, height } = sheet;
    const { data } = sheet.getContext('2d').getImageData(0, 0, width, height);
    const columns = Array.from({ length: width }, (_, x) => {
      let count = 0;
      for (let y = 0; y < height; y += 1) if (data[(y * width + x) * 4 + 3] > 96) count += 1;
      return count;
    });
    const tip = columns.findLastIndex((column) => column > 0);
    return { length: tip - columns.findIndex((column) => column > 0), body: columns[Math.floor(width * .5)], tip: columns[tip - 2] };
  });
  expect(widths.length).toBeGreaterThan(600);
  expect(widths.body).toBeGreaterThan(5);
  expect(widths.tip).toBeLessThan(widths.body / 2);
  await chrome(page, 'Clear signature').click();
  await expect(chrome(page, 'Place signature')).toBeDisabled();
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  for (const [type, x, atY] of [['touchStart', .17, .69], ['touchMove', .32, .29], ['touchMove', .45, .69], ['touchMove', .73, .54]]) {
    await touch.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: box.x + box.width * x, y: box.y + box.height * atY }] });
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await chrome(page, 'Type').click();
  await page.getByLabel('Name or initials').fill('欧阳书宁'.repeat(12));
  const preview = page.getByRole('img', { name: 'Signature preview' });
  await expect(preview).toBeVisible();
  const script = await preview.evaluate((el) => {
    const dialog = el.closest('dialog');
    return { width: el.width, overflow: dialog.scrollWidth - dialog.clientWidth, pixels: el.toDataURL() };
  });
  expect(script.width).toBeLessThanOrEqual(4096);
  expect(script.overflow).toBeLessThanOrEqual(1);
  await page.getByLabel('Signature style').selectOption('simple');
  await expect(preview).toBeVisible();
  expect(await preview.evaluate((el) => el.toDataURL())).not.toBe(script.pixels);
  await chrome(page, 'Draw').click();
  // Selecting original strokes also exercises the legacy transparent image placement path.
  await chrome(page, 'Original strokes').click();
  await chrome(page, 'Place signature').click();
  await chrome(page, 'Place in the middle').click();
  await expect(canvas(page).getByRole('button', { name: 'Handwritten signature' })).toBeVisible();
  const saved = await PDFDocument.load((await download(page)).bytes);
  expect(annotation(saved.getPage(0), 'Stamp')?.has(PDFName.of('AP'))).toBe(true);
});

const signedNames = [
  ['Chinese (Simplified)', '张书宁', 'LXGW-WenKai-Lite'], ['Chinese (Traditional)', '歐陽詠瑜', 'LXGW-WenKai-Lite'],
  ['English', 'Amelia Brooks', 'Dancing-Script'], ['French', 'E\u0301lodie Noe\u0308l', 'Dancing-Script'],
  ['Spanish', 'Íñigo Álvarez', 'Dancing-Script'], ['German', 'Jörg Weiß', 'Dancing-Script'],
  ['Italian', 'Niccolò D’Amico', 'Dancing-Script'], ['Portuguese', 'João Gonçalves', 'Dancing-Script'],
  ['Russian', 'Алёна Морозова', 'Caveat'], ['Ukrainian', 'Олексій Шевченко', 'Caveat'],
  ['Vietnamese', 'Nguyễn Thị Mỹ Linh', 'Dancing-Script'], ['Polish', 'Łukasz Żółć', 'Dancing-Script'],
  ['Japanese', '𠮷田 さくら', 'LXGW-WenKai-Lite'], ['Korean', '김서연', 'Nanum-Pen-Script'],
  ['Arabic', 'مُحَمَّد الخالدي', 'Aref-Ruqaa'], ['Hindi', 'श्रुति द्विवेदी', 'Kalam'],
];

test('previews and exports typed signatures in 15 languages with only local static assets', async ({ page }, context) => {
  test.setTimeout(60_000);
  const document = await PDFDocument.create();
  const width = 840;
  const height = 1000;
  const sheet = document.addPage([width, height]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Strata signature specimens', { x: 48, y: 947, size: 24, font });
  const loaded = new Set();
  const wholeFont = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/LXGW-WenKai-Lite.woff2')) wholeFont.push(request.url());
  });
  const outside = unexpectedPdfRequests(page, context.project.use.baseURL);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const match = url.pathname.match(/\/engines\/pdf-signature\/([^/]+)\.woff2?$/);
    if (match) loaded.add(match[1].replace(/^LXGW-WenKai-Lite-[a-f0-9]+$/, 'LXGW-WenKai-Lite'));
  });
  for (const [index, [language]] of signedNames.entries()) {
    const x = index % 2 ? 445 : 48;
    const y = 876 - Math.floor(index / 2) * 101;
    sheet.drawText(language, { x, y, size: 12, font, color: rgb(.26, .32, .29) });
    sheet.drawLine({ start: { x, y: y - 69 }, end: { x: x + 350, y: y - 69 }, thickness: 1, color: rgb(.85, .9, .86) });
  }
  await open(page, await document.save());
  // Keep the last rows of the 15 signatures above the bottom of the canvas viewport.
  await page.locator('.pdf-edit-zoom select').selectOption('page');
  expect(loaded.size).toBe(0);
  for (const [index, [language, name, face]] of signedNames.entries()) {
    await (await editorPdfTool(page, 'Sign')).click();
    await chrome(page, 'Type').click();
    const field = page.getByLabel('Name or initials');
    await field.fill(name);
    const preview = page.getByRole('img', { name: 'Signature preview' });
    await expect(preview, language).toBeVisible();
    expect(loaded.has(face), language).toBe(true);
    expect(wholeFont).toEqual([]);
    const pixels = await preview.evaluate((el) => {
      const { data } = el.getContext('2d').getImageData(0, 0, el.width, el.height);
      const opaque = data.filter((value, index) => index % 4 === 3 && value > 127).length;
      return { opaque, corner: data[3], width: el.width, height: el.height };
    });
    expect(pixels.opaque, language).toBeGreaterThan(400);
    expect(pixels.corner, language).toBe(0);
    expect(pixels.width, language).toBeGreaterThan(pixels.height);
    if (language === 'Arabic') expect(await field.evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
    if (language === 'French') {
      const cursive = await preview.evaluate((el) => el.toDataURL());
      const selector = page.getByLabel('Signature style');
      await selector.selectOption('simple');
      await expect(preview).toBeVisible();
      expect(await preview.evaluate((el) => el.toDataURL())).not.toBe(cursive);
      await selector.selectOption('script');
      await expect(preview).toBeVisible();
      expect(await preview.evaluate((el) => el.toDataURL())).toBe(cursive);
      if (process.env.STRATA_SAVE_EVIDENCE) await page.getByRole('dialog', { name: 'Sign the PDF' })
        .screenshot({ path: context.outputPath('signature-dialog-french.png') });
    }
    await chrome(page, 'Place signature').click();
    await expect(page.getByRole('dialog', { name: 'Sign the PDF' })).toBeHidden({ timeout: 15_000 });
    await expect(canvas(page)).toHaveClass(/\bmode-image\b/);
    const x = (index % 2 ? 445 : 48) / width;
    const y = .13 + Math.floor(index / 2) * .101;
    await drag(page, x, y, x + .415, y + .06);
    await expect(canvas(page).getByRole('button', { name: 'Typed signature', exact: true })).toHaveCount(index + 1);
  }
  expect([...loaded].sort()).toEqual([...new Set(signedNames.map(([, , face]) => face))].sort());
  const { bytes } = await download(page);
  const pdf = await PDFDocument.load(bytes);
  const stamps = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref, PDFDict));
  expect(stamps).toHaveLength(signedNames.length);
  for (const stamp of stamps) {
    expect(stamp.lookup(PDFName.of('Subj')).decodeText()).toBe('Typed signature');
    expect(stamp.lookup(PDFName.of('AP')).has(PDFName.of('N'))).toBe(true);
    expect(stamp.lookup(PDFName.of('F')).asNumber() & 4).toBe(4);
  }
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(context.outputPath('multilingual-signatures.pdf'), bytes);
});

test('saves printable freehand ink, a movable vector table and a typed signature', async ({ page }, context) => {
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Pen')).click();
  await page.getByLabel('Pen width').selectOption('4');
  await drag(page, .15, .25, .34, .32);
  await drag(page, .34, .32, .22, .39);
  await expect(canvas(page).locator('.edit-ink-preview polyline')).toHaveCount(2);
  await chrome(page, 'Save pen strokes').click();
  await expect(canvas(page).getByRole('button', { name: 'Freehand ink', exact: true })).toBeVisible();
  await (await editorPdfTool(page, 'Add table')).click();
  await page.getByRole('textbox', { name: 'Row 1 column 1' }).fill('Product');
  await page.getByRole('textbox', { name: 'Row 1 column 2' }).fill('数量');
  await page.getByRole('textbox', { name: 'Row 2 column 1' }).fill('Cedar');
  await page.getByRole('textbox', { name: 'Row 2 column 2' }).fill('12');
  await chrome(page, 'Place table').click();
  await expect(page.getByRole('heading', { name: 'Place the table' })).toBeVisible({ timeout: 25_000 });
  await drag(page, .1, .43, .92, .78);
  await expect(canvas(page).getByRole('button', { name: 'Table', exact: true })).toBeVisible();
  await (await editorPdfTool(page, 'Sign')).click();
  await chrome(page, 'Type').click();
  await page.getByLabel('Name or initials').fill('Lin 书');
  await chrome(page, 'Place signature').click();
  await expect(page.getByRole('dialog', { name: 'Sign the PDF' })).toBeHidden({ timeout: 15_000 });
  await expect(chrome(page, 'Place in the middle')).toBeFocused();
  await drag(page, .68, .18, .93, .26);
  await expect(canvas(page).getByRole('button', { name: 'Typed signature', exact: true })).toBeVisible();
  const saved = await download(page);
  const pdf = await PDFDocument.load(saved.bytes);
  const first = pdf.getPage(0);
  const ink = annotation(first, 'Ink');
  expect(ink?.lookup(PDFName.of('InkList'))?.size()).toBe(2);
  expect(ink.lookup(PDFName.of('F')).asNumber() & 4).toBe(4);
  const body = await contents(saved.bytes, 1);
  expect(body).toContain('Product');
  expect(body).toContain('数量');
  expect(body).toContain('Cedar');
  await chrome(page, 'Share PDF').click();
  await expect(page.getByRole('dialog', { name: 'Share this PDF' }).getByText(saved.name)).toBeVisible();
  const copy = await download(page, 'Download file');
  await expect(page.locator('.toast-message')).toHaveText('Download requested for ' + copy.name + '. Check your browser downloads.');
  expect(annotation((await PDFDocument.load(copy.bytes)).getPage(0), 'Ink')).toBeDefined();
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(context.outputPath('ink-table-signature.pdf'), saved.bytes);
  }
});

test('changes a form, removes both kinds of named watermark and replaces selectable original text', async ({ page }) => {
  await open(page, await editablePdf());
  await chrome(page, 'Forms').click();
  await inspector(page).getByLabel('Project name').fill('Updated form value');
  await chrome(page, 'Apply').click();
  await expect(chrome(page, 'Apply')).toBeDisabled();
  await (await editorPdfTool(page, 'Remove watermarks and clean up')).click();
  await chrome(page, 'Remove named watermarks').click();
  await chrome(page, 'All pages').click();
  await expect(page.getByText('Removed 2 named watermarks.')).toBeVisible();
  await chrome(page, 'Edit text').click();
  await page.getByLabel('Find original text').fill('Original project label');
  await inspector(page).getByRole('button', { name: 'Find', exact: true }).click();
  await chrome(page, 'Page 1 · Original project label').click();
  await expect(canvas(page).locator('.review-text-selection polygon')).toBeVisible();
  await page.getByLabel('Replacement text').fill('Updated project label');
  await chrome(page, 'Replace this match').click();
  await chrome(page, 'Confirm replacement').click();
  await expect(page.getByText('The page text has been replaced.')).toBeVisible();
  const saved = await download(page);
  const visibleText = await contents(saved.bytes, 1);
  expect(visibleText).toContain('Keep this line');
  expect(visibleText).toContain('Updated project label');
  expect(visibleText).not.toContain('Original project label');
  expect(visibleText).not.toContain('DRAFT WATERMARK');
  const modified = await PDFDocument.load(saved.bytes);
  expect(modified.getForm().getTextField('Project name').getText()).toBe('Updated form value');
  expect(annotation(modified.getPage(0), 'Watermark')).toBeUndefined();
});

for (const [variant, free, prefixed] of [['sparse table', false, false], ['free entry', true, false], ['header relative', true, true]])
test('keeps the compressed hyperlink through ordinary PDF editing (' + variant + ')', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const input = await hybridPdf({ free });
  const source = prefixed ? withPdfHeaderPrefix(input) : input;
  const organize = async () => {
    await (await editorPdfTool(page, 'Organize pages')).click();
    return page.getByRole('region', { name: 'Organize pages', exact: true });
  };
  const verify = async (bytes, rotation) => {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getPages().map((item) => item.getRotation().angle)).toEqual([rotation, 0]);
    const link = annotation(pdf.getPage(0), 'Link');
    expect(link.lookup(PDFName.of('A'), PDFDict).get(PDFName.of('URI')).decodeText()).toBe(hybridLink);
    expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
  };
  await open(page, source);
  const panel = await organize();
  await chrome(panel, 'Rotate right').click();
  const ordinary = await download(page);
  await verify(ordinary.bytes, 90);
  expect(ordinary.bytes.subarray(0, source.length)).not.toEqual(source);
  const history = await download(page, 'Download with previous revisions');
  expect(history.bytes.subarray(0, source.length)).toEqual(source);
  await verify(history.bytes, 90);
  await chrome(page, 'Undo PDF edit').click();
  const undone = await download(page);
  expect(undone.bytes).toEqual(source);
  await chrome(page, 'Redo PDF edit').click();
  const redone = await download(page);
  await verify(redone.bytes, 90);
  expect(redone.bytes.subarray(0, source.length)).not.toEqual(source);

  await open(page, history.bytes);
  await chrome(await organize(), 'Rotate right').click();
  const reopened = await download(page);
  await verify(reopened.bytes, 180);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [name, bytes] of [['source', source], ['ordinary', ordinary.bytes], ['undo', undone.bytes], ['redo', redone.bytes],
      ['history', history.bytes], ['reopened', reopened.bytes]]) await writeFile(proof.outputPath(name + '.pdf'), bytes);
  }
});

async function classicHistoryPdf(prepare) {
  const original = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  return prepare(await original.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

async function streamHistoryWithBlankFooterLines() {
  const seed = await readFile(new URL('../fixtures/pdf-document-properties/predictor12-pdfcraft.pdf', import.meta.url));
  const pdf = await PDFDocument.load(seed, { updateMetadata: false });
  const page = pdf.getPage(1);
  page.setRotation(degrees(270));
  return Buffer.concat([appendPdfRevision(seed, pdf.context, [[page.ref, page.node]]), Buffer.from('\r\n \t\r\n')]);
}

for (const [title, artifact, sourcePdf, expected] of [
  ['downloads a classic PDF revision after long closing comments and keeps exact Undo bytes', 'closing-comments', () => classicHistoryPdf(withClosingComments)],
  ['downloads a rotation revision with offsets counted from the PDF header', 'header-relative', () => classicHistoryPdf(withPdfHeaderPrefix)],
  ['downloads a rotation revision when the unadjusted offset points to an ordinary object', 'header-relative-comment', () => classicHistoryPdf(withPdfHeaderCommentAtObjectOffset)],
  ['downloads a PDF revision after verified blank footer lines', 'blank-footer-lines', streamHistoryWithBlankFooterLines, [90, 270]],
]) test(title, async ({ page }, proof) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = await sourcePdf();
  await open(page, source);
  await (await editorPdfTool(page, 'Organize pages')).click();
  const panel = page.getByRole('region', { name: 'Organize pages', exact: true });
  const revision = chrome(panel, 'Download with previous revisions');
  await chrome(panel, 'Rotate right').click();
  await expect(revision).toBeEnabled();
  const ordinary = await download(page);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath(artifact + '-original.pdf'), source);
    await writeFile(proof.outputPath(artifact + '-ordinary.pdf'), ordinary.bytes);
  }
  const history = await download(page, 'Download with previous revisions');
  expect(history.bytes.subarray(0, source.length)).toEqual(source);
  const read = async (bytes) => {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
    return pdf.getPages().map((item) => item.getRotation().angle);
  };
  expect(await read(ordinary.bytes)).toEqual(expected ?? [90, 0]);
  expect(await read(history.bytes)).toEqual(expected ?? [90, 0]);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath(artifact + '-history.png') });
  await chrome(page, 'Undo PDF edit').click();
  await expect(revision).toHaveCount(0);
  const undone = await download(page);
  expect(undone.bytes).toEqual(source);
  await chrome(page, 'Redo PDF edit').click();
  await expect(revision).toBeEnabled();
  const redone = await download(page, 'Download with previous revisions');
  expect(redone.bytes).toEqual(history.bytes);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath(artifact + '-history.pdf'), history.bytes);
    await writeFile(proof.outputPath(artifact + '-undo.pdf'), undone.bytes);
    await writeFile(proof.outputPath(artifact + '-redo.pdf'), redone.bytes);
  }
});

test('downloads rotation-only revisions and keeps earlier PDF bytes after reopening', async ({ page }, proof) => {
  test.setTimeout(100_000);
  page.setDefaultTimeout(15_000);
  const source = Buffer.from(await editablePdf());
  const title = 'Download with previous revisions';
  const organize = async (view) => {
    await (await editorPdfTool(view, 'Organize pages')).click();
    return view.getByRole('region', { name: 'Organize pages', exact: true });
  };
  await open(page, source);
  const panel = await organize(page);
  const revision = chrome(panel, title);
  await expect(revision).toHaveCount(0);
  await chrome(panel, 'Rotate right').click();
  await expect(revision).toBeEnabled();
  await expect(panel.getByText('This copy includes content from earlier PDF revisions.', { exact: true })).toBeVisible();
  await chrome(page, 'Undo PDF edit').click();
  await expect(revision).toHaveCount(0);
  await chrome(page, 'Redo PDF edit').click();
  await expect(revision).toBeEnabled();

  await chrome(panel, 'Move later').click();
  await expect(revision).toHaveCount(0);
  await chrome(page, 'Undo PDF edit').click();
  await expect(revision).toBeEnabled();
  const first = await download(page, title);
  expect(first.name).toBe('local-project.revisions.pdf');
  expect(first.bytes.subarray(0, source.length)).toEqual(source);
  const reopened = await PDFDocument.load(first.bytes, { updateMetadata: false });
  expect(reopened.getPages().map((item) => item.getRotation().angle)).toEqual([90, 0]);

  const next = await page.context().newPage();
  try {
    next.setDefaultTimeout(15_000);
    await open(next, first.bytes);
    const nextPanel = await organize(next);
    const nextRevision = chrome(nextPanel, title);
    await expect(nextRevision).toHaveCount(0);
    await chrome(nextPanel, 'Rotate right').click();
    await expect(nextRevision).toBeEnabled();
    const second = await download(next, title);
    expect(second.bytes.subarray(0, first.bytes.length)).toEqual(first.bytes);
    const edited = await PDFDocument.load(second.bytes, { updateMetadata: false });
    expect(edited.getPages().map((item) => item.getRotation().angle)).toEqual([180, 0]);
    expect(edited.getForm().getTextField('Project name').getText()).toBe('Old value');

    await (await editorPdfTool(next, 'Redact')).click();
    const redaction = next.getByRole('region', { name: 'Redaction workspace', exact: true });
    await redaction.getByLabel('Words or phrases to find').fill('Original project label');
    await chrome(redaction, 'Find matches').click();
    const mark = redaction.getByRole('checkbox', { name: 'Mark Original project label · Page 1', exact: true });
    await mark.check();
    await expect(next.getByText('Redaction marks pending', { exact: true })).toBeVisible();
    await organize(next);
    const review = next.getByRole('dialog', { name: 'Review redacted copy', exact: true });
    await expect(review).toBeVisible();
    await expect(nextRevision).toHaveCount(0);
    await chrome(review, 'Cancel').click();
    await mark.uncheck();
    await organize(next);
    await expect(nextRevision).toBeEnabled();

    await chrome(next, 'Forms').click();
    await next.getByRole('region', { name: 'Fill forms', exact: true }).getByLabel('Project name', { exact: true }).fill('Pending client change');
    await organize(next);
    await expect(next.getByText('Form entries pending', { exact: true })).toBeVisible();
    await expect(nextRevision).toHaveCount(0);
    const regular = await download(next);
    expect((await PDFDocument.load(regular.bytes)).getForm().getTextField('Project name').getText()).toBe('Pending client change');
    await expect(nextRevision).toHaveCount(0);

    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(proof.outputPath('original.pdf'), source);
      await writeFile(proof.outputPath('rotation-1.pdf'), first.bytes);
      await writeFile(proof.outputPath('rotation-2.pdf'), second.bytes);
    }
  } finally { await next.close(); }
});

test('erases selected text without altering nearby text and applies a real page crop', async ({ page }) => {
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Remove watermarks and clean up')).click();
  await chrome(page, 'Draw an area to erase').click();
  await drag(page, .055, .12, .60, .23);
  await chrome(page, 'Erase and fill white').click();
  await expect(page.getByText('The selected region has been cleared.')).toBeVisible();
  await (await editorPdfTool(page, 'Remove watermarks and clean up')).click();
  await chrome(page, 'Draw a page crop').click();
  await drag(page, .048, .062, .93, .93);
  await chrome(page, 'Apply crop').click();
  await expect(page.getByText('Cropped the page.')).toBeVisible();
  const saved = await download(page);
  const visibleText = await contents(saved.bytes, 1);
  expect(visibleText).toContain('Keep this line');
  expect(visibleText).not.toContain('Original project label');
  const modified = await PDFDocument.load(saved.bytes);
  expect(modified.getPage(0).getCropBox().width).toBeLessThan(300);
  expect(modified.getPage(0).getCropBox().height).toBeLessThan(420);
});

test('organizes pages, extracts one and appends another local PDF', async ({ page }) => {
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Organize pages')).click();
  await chrome(page, 'Rotate left').click();
  await expect(chrome(page, 'Rotate left')).toBeEnabled();
  await chrome(page, 'Move later').click();
  await expect(chrome(page, 'Move earlier')).toBeEnabled();
  const extracted = await download(page, 'Extract this page');
  const single = await PDFDocument.load(extracted.bytes);
  expect(single.getPageCount()).toBe(1);
  expect(single.getPage(0).getRotation().angle).toBe(270);
  expect(await contents(extracted.bytes, 1)).toContain('Keep this line');
  await chrome(page, 'Add blank page').click();
  await expect(chrome(page, 'Page 3')).toBeVisible();
  await chrome(page, 'Delete this page').click();
  await expect(chrome(page, 'Page 3')).toHaveCount(0);
  await inspector(page).getByLabel('Insert from PDFs').setInputFiles(input('second-copy.pdf', await editablePdf()));
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages' });
  await chrome(importer, 'Select all pages').click();
  await chrome(importer, 'Insert 2 pages').click();
  await chrome(page.getByRole('dialog', { name: 'Page overview' }), 'Return to editing').click();
  await expect(chrome(page, 'Page 4')).toBeVisible();
  const saved = await download(page);
  const final = await PDFDocument.load(saved.bytes);
  expect(final.getPageCount()).toBe(4);
  expect(final.getPage(1).getRotation().angle).toBe(270);
});

test('clears direct and named links to a deleted page through both editor deletion controls', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const source = await pageDeletionLinksPdf();
  const key = PDFName.of;
  const original = await PDFDocument.load(source, { updateMetadata: false });
  const refs = original.getPages().map(({ ref }) => String(ref));
  const actionFacts = (value) => value instanceof PDFDict ?
    Object.fromEntries(value.entries().map(([field, entry]) => [field.decodeText(), actionFacts(entry)])) : String(value ?? '');
  function linkFacts(pdf) {
    return pdf.getPage(0).node.Annots().asArray().map((ref) => {
      const item = pdf.context.lookup(ref);
      return [item.lookup(key('Contents')).decodeText(), String(ref), String(item.lookup(key('Rect'))),
        actionFacts(item.lookup(key('A'))), String(item.lookup(key('Dest')) ?? ''),
        String(item.lookup(key('Border')) ?? ''), actionFacts(item.lookup(key('AP')))];
    });
  }
  const expected = linkFacts(original).map((link) => ['Direct GoTo', 'Direct destination', 'Named destination', 'Named GoTo'].includes(link[0]) ?
    [...link.slice(0, 3), '', '', ...link.slice(5)] : link);
  await open(page, source);
  const rail = page.getByRole('complementary', { name: 'Edit page navigation', exact: true });
  const page4 = rail.getByRole('button', { name: /^Page 4\b/u });
  await (await editorPdfTool(page, 'Organize pages')).click();
  await rail.getByRole('button', { name: /^Page 3\b/u }).click();
  await chrome(page, 'Delete this page').click();
  await expect(page4).toHaveCount(0);
  async function verifyDownload(label) {
    const { bytes } = await download(page);
    const reopened = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(reopened.getPages().map(({ ref }) => String(ref))).toEqual([refs[0], refs[1], refs[3]]);
    expect(linkFacts(reopened)).toEqual(expected);
    expect(reopened.getForm().getTextField('Account ID').getText()).toBe('00072');
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(label), bytes);
  }
  await verifyDownload('current-page-cleared.pdf');
  await chrome(page, 'Undo PDF edit').click();
  await expect(page4).toBeVisible();
  expect((await download(page)).bytes).toEqual(Buffer.from(source));

  await chrome(page, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await chrome(overview, 'Page 3').click();
  await chrome(overview, 'Delete selected').click();
  await chrome(page.getByRole('dialog', { name: 'Delete selected pages', exact: true }), 'Confirm deletion').click();
  await expect(chrome(overview, 'Page 4')).toHaveCount(0);
  await chrome(overview, 'Return to editing').click();
  await verifyDownload('organizer-cleared.pdf');
  await chrome(page, 'Undo PDF edit').click();
  await expect(page4).toBeVisible();
  expect((await download(page)).bytes).toEqual(Buffer.from(source));
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('page-deletion-source.pdf'), source);
});

test('organizes selected PDF pages in bulk and reopens the reordered PDF', async ({ page }, testInfo) => {
  const original = await PDFDocument.load(await editablePdf());
  const font = await original.embedFont(StandardFonts.Helvetica);
  original.getPage(1).setRotation(degrees(90));
  for (const label of ['Third page', 'Fourth page']) original.addPage([360, 420]).drawText(label, { x: 26, y: 340, font });
  await open(page, await original.save());
  await (await editorPdfTool(page, 'Organize pages')).click();
  await chrome(page, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview' });
  const action = (name) => overview.getByRole('button', { name, exact: true });
  const selection = overview.getByRole('textbox', { name: 'Page range to select' });
  await action('Page 3').click({ modifiers: ['Shift'] });
  await expect(overview.getByText('3 of 4 pages selected')).toBeVisible();
  await selection.fill('2-3');
  await action('Select range').click();
  await action('Rotate right').click();
  await expect(action('Undo page operation')).toBeEnabled();
  const [part] = await Promise.all([page.waitForEvent('download'), action('Download selected').click()]);
  const rotated = await PDFDocument.load(await readFile(await part.path()));
  expect(rotated.getPages().map((entry) => entry.getRotation().angle)).toEqual([180, 90]);
  await action('Undo page operation').click();
  await expect(action('Redo page operation')).toBeEnabled();
  await selection.fill('2,4');
  await action('Select range').click();
  await action('Move pages').click();
  const move = page.getByRole('dialog', { name: 'Move selected pages', exact: true });
  await move.getByLabel('Move to position').fill('١');
  await expect(chrome(move, 'Move selected')).toBeEnabled();
  await chrome(move, 'Move selected').click();
  await expect(action('Page 1')).toHaveAttribute('aria-pressed', 'true');
  const source = action('Page 1');
  const target = action('Page 3');
  await expect(target.locator('.edit-page-symbol')).toHaveCSS('pointer-events', 'none');
  await target.scrollIntoViewIfNeeded();
  await source.hover();
  const [origin, destination] = await Promise.all([source.boundingBox(), target.boundingBox()]);
  const startX = origin.x + origin.width / 2;
  const startY = origin.y + origin.height / 2;
  const dropY = destination.y + destination.height / 2;
  await page.mouse.down();
  await page.mouse.move(startX + 12, startY, { steps: 4 });
  await page.mouse.move(destination.x + destination.width * .72, dropY, { steps: 12 });
  await page.mouse.move(destination.x + destination.width * .82, dropY, { steps: 4 });
  await expect(overview.locator('.page-overview-card.drop-after').getByRole('button', { name: 'Page 3', exact: true })).toBeVisible();
  await page.mouse.up();
  await expect(action('Page 3')).toHaveAttribute('aria-pressed', 'true');
  await action('Undo page operation').click();
  await expect(action('Page 1')).toHaveAttribute('aria-pressed', 'true');
  await action('Duplicate selected').click();
  await expect(overview.getByText('2 of 6 pages selected')).toBeVisible();
  await selection.fill('3-4');
  await action('Select range').click();
  await action('Delete selected').click();
  await chrome(page.getByRole('dialog', { name: 'Delete selected pages', exact: true }), 'Confirm deletion').click();
  await expect(overview.getByText('0 of 4 pages selected')).toBeVisible();
  await action('Undo page operation').click();
  await expect(overview.getByText('2 of 6 pages selected')).toBeVisible();
  await action('Return to editing').click();
  const file = await download(page);
  const edited = await PDFDocument.load(file.bytes);
  expect(edited.getPages().map((entry) => entry.getRotation().angle)).toEqual([90, 0, 90, 0, 0, 0]);
  expect(await contents(file.bytes, 1)).toContain('Second page');
  expect(await contents(file.bytes, 2)).toContain('Fourth page');
  expect(await contents(file.bytes, 5)).toContain('Keep this line');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('page-overview.pdf'), file.bytes);
});

test('moves a page between groups without changing its inherited appearance or previous edits', async ({ page }, proof) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const source = await inheritedPageTreePdf();
  const prior = (await PDFDocument.load(source, { updateMetadata: false })).getPages();
  const name = PDFName.of;
  await open(page, source);
  const showPages = async () => (await editorPdfTool(page, 'Organize pages')).click();
  const rail = page.getByRole('complementary', { name: 'Edit page navigation', exact: true });
  await rail.getByRole('button', { name: /^Page 1\b/u }).click();
  await showPages();
  await chrome(page, 'Rotate right').click();
  await expect(chrome(page, 'Undo PDF edit')).toBeEnabled();
  await rail.getByRole('button', { name: /^Page 3\b/u }).click();
  await chrome(page, 'Forms').click();
  await inspector(page).getByRole('textbox', { name: 'Account ID', exact: true }).fill('00976');
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await showPages();
  await chrome(page, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await overview.getByRole('textbox', { name: 'Page range to select', exact: true }).fill('3');
  await chrome(overview, 'Select range').click();
  await chrome(overview, 'Move pages').click();
  const moving = page.getByRole('dialog', { name: 'Move selected pages', exact: true });
  await moving.getByLabel('Move to position').fill('1');
  await chrome(moving, 'Move selected').click();
  await expect(moving).toBeHidden();
  await expect(overview.getByRole('button', { name: /^Page 1\b/u })).toHaveAttribute('aria-pressed', 'true');
  await chrome(overview, 'Return to editing').click();
  await expect(chrome(page, 'Download with previous revisions')).toHaveCount(0);

  async function readBack(bytes, order) {
    const edited = await PDFDocument.load(bytes, { updateMetadata: false });
    const pages = edited.getPages();
    const font = (paper) => String(paper.node.Resources().lookup(name('Font'), PDFDict).lookup(name('F1'), PDFDict).get(name('BaseFont')));
    expect(pages.map((paper) => String(paper.ref))).toEqual(order.map((index) => String(prior[index].ref)));
    expect(pages.map((paper) => paper.getMediaBox())).toEqual(order.map((index) => prior[index].getMediaBox()));
    expect(pages.map((paper) => paper.getCropBox())).toEqual(order.map((index) => prior[index].getCropBox()));
    expect(pages.map((paper) => paper.getRotation().angle)).toEqual(order.map((index) => index === 0 ? 90 : 0));
    expect(pages.map(font)).toEqual(order.map((index) => font(prior[index])));
    expect(edited.getForm().getTextField('Account ID').getText()).toBe('00976');
    const [link] = pages[order.indexOf(0)].node.Annots().asArray();
    expect(String(edited.context.lookup(link, PDFDict).lookup(name('A'), PDFDict).lookup(name('D'), PDFArray).get(0))).toBe(String(prior[2].ref));
  }

  const moved = await download(page);
  await readBack(moved.bytes, [2, 0, 1, 3]);
  await expect(rail.getByRole('button', { name: /^Page 1\b/u })).toHaveAttribute('aria-current', 'page');
  await chrome(page, 'Undo PDF edit').click();
  await expect(rail.getByRole('button', { name: /^Page 3\b/u })).toHaveAttribute('aria-current', 'page');
  const restored = await download(page);
  await readBack(restored.bytes, [0, 1, 2, 3]);
  await chrome(page, 'Redo PDF edit').click();
  await expect(rail.getByRole('button', { name: /^Page 1\b/u })).toHaveAttribute('aria-current', 'page');
  await readBack((await download(page)).bytes, [2, 0, 1, 3]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('form-and-rotation-reordered.pdf'), moved.bytes);
    await writeFile(proof.outputPath('form-and-rotation-after-undo.pdf'), restored.bytes);
  }
});

test('replaces a page selection on an ordinary click and preserves deliberate group actions', async ({ page }) => {
  const source = await insertionFixture('Page selection', ['First', 'Second', 'Third', 'Fourth']);
  await open(page, source);
  await (await editorPdfTool(page, 'Organize pages')).click();
  await chrome(page, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview' });
  const sheet = (number) => chrome(overview, 'Page ' + number);
  await expect(sheet(1)).toHaveAttribute('aria-pressed', 'true');
  await sheet(2).click();
  await expect(sheet(1)).toHaveAttribute('aria-pressed', 'false');
  await expect(overview.getByText('1 of 4 pages selected', { exact: true })).toBeVisible();
  await chrome(overview, 'Rotate right').click();
  await expect(chrome(overview, 'Undo page operation')).toBeEnabled();

  await sheet(4).click({ modifiers: ['Control'] });
  await expect(sheet(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet(4)).toHaveAttribute('aria-pressed', 'true');
  await sheet(1).click({ modifiers: ['Meta'] });
  await expect(overview.getByText('3 of 4 pages selected', { exact: true })).toBeVisible();
  await sheet(3).click({ modifiers: ['Shift'] });
  await expect(sheet(4)).toHaveAttribute('aria-pressed', 'false');
  await expect(overview.locator('.page-organizer-selection-status small')).toHaveText('1-3');
  await sheet(4).press('Enter');
  await expect(overview.locator('.page-organizer-selection-status small')).toHaveText('4');
  await chrome(overview, 'Delete selected').click();
  const deletion = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await expect(deletion).toContainText('Delete page 4?');
  await expect(chrome(deletion, 'Cancel')).toBeFocused();
  await chrome(deletion, 'Cancel').click();
  await chrome(overview, 'Return to editing').click();
  const { bytes } = await download(page);
  const saved = await PDFDocument.load(bytes);
  expect(saved.getPages().map((entry) => entry.getRotation().angle)).toEqual([0, 90, 0, 0]);
});

test('reveals the editing page in the side rail and returns keyboard focus after closing', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 640 }, hasTouch: true });
  try {
    const original = await insertionFixture('Notes', Array.from({ length: 31 }, (_, index) => 'Page content ' + (index + 1)));
    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file').setInputFiles(input('Late page.pdf', original));
    const readerJump = chrome(page, 'Open page jump');
    await readerJump.tap();
    const jumpDialog = page.getByRole('dialog', { name: 'Jump to page', exact: true });
    await jumpDialog.getByRole('textbox').fill('31');
    await jumpDialog.getByRole('textbox').press('Enter');
    await expect(readerJump).toContainText('Page 31 of 31');
    await chrome(page, 'Edit PDF').tap();
    await expect(canvas(page).locator('img')).toBeVisible();

    const toggle = chrome(page, 'Open page list');
    const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
    const field = rail.getByRole('textbox', { name: 'Jump to page', exact: true });
    await toggle.press('Enter');
    const current = chrome(rail, 'Page 31');
    await expect(current).toHaveAttribute('aria-current', 'page');
    await expect(current).toBeInViewport({ ratio: 0.99 });
    await expect(chrome(rail, 'Close')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(rail.getByRole('combobox', { name: 'PDF page layout' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();
    await expect(toggle).toBeFocused();

    await toggle.tap();
    await field.fill('#29');
    await field.press('Enter');
    await expect(rail).toBeHidden();
    await expect(toggle).toBeFocused();
    await toggle.press('Enter');
    await expect(chrome(rail, 'Page 29')).toHaveAttribute('aria-current', 'page');
    await expect(chrome(rail, 'Page 29')).toBeInViewport({ ratio: 0.99 });
    await chrome(rail, 'Previous pages page').tap();
    await expect(chrome(rail, 'Page 1')).toBeInViewport({ ratio: 0.99 });
    await chrome(rail, 'Close').tap();
    await expect(toggle).toBeFocused();
    await toggle.press('Enter');
    await expect(chrome(rail, 'Page 1')).toBeInViewport({ ratio: 0.99 });
    await expect(chrome(rail, 'Page 29')).toHaveCount(0);
    await chrome(rail, 'Next pages page').tap();
    await expect(chrome(rail, 'Page 17')).toBeInViewport({ ratio: 0.99 });
    await chrome(rail, 'Page 17').press('Enter');
    await expect(toggle).toBeFocused();
    await expect(rail).toBeHidden();
    await toggle.press('Enter');
    await expect(chrome(rail, 'Page 17')).toHaveAttribute('aria-current', 'page');
    for (const viewport of [{ width: 360, height: 480 }, { width: 667, height: 375 }]) {
      await page.setViewportSize(viewport);
      await expect(chrome(rail, 'Page 17')).toBeInViewport({ ratio: 0.99 });
      await expect(chrome(rail, 'Close')).toBeInViewport({ ratio: 0.99 });
      await expect(chrome(rail, 'Previous pages page')).toBeInViewport({ ratio: 0.99 });
    }
    await chrome(rail, 'Close').tap();
    await expect(toggle).toBeFocused();
    await page.setViewportSize({ width: 320, height: 640 });
    const { bytes } = await download(page);
    expect(bytes.equals(Buffer.from(original))).toBe(true);
  } finally {
    await page.close();
  }
});

test('keeps the current physical page when returning from the PDF editor', async ({ page }) => {
  const labels = ['Cover schedule', 'Receiving instructions', 'Release checklist'];
  const source = await insertionFixture('Warehouse instructions', labels);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles(input('Warehouse instructions.pdf', source));
  const reader = chrome(page, 'Open page jump');
  await expect(reader).toHaveAttribute('data-page-count', '1 / 3');
  await reader.press('Enter');
  const jump = page.getByRole('dialog', { name: 'Jump to page', exact: true }).getByRole('textbox');
  await jump.fill('2');
  await jump.press('Enter');
  await expect(reader).toHaveAttribute('data-page-count', '2 / 3');

  const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
  const undo = chrome(page, 'Undo PDF edit');
  const openAt = async (number) => {
    await chrome(page, 'Edit PDF').press('Enter');
    await expect(chrome(rail, 'Page ' + number)).toHaveAttribute('aria-current', 'page');
  };
  const backTo = async (number) => {
    // Undo is disabled as soon as the operation begins. Wait for the
    // document rewrite to finish before sending the next keyboard action.
    const back = chrome(page, 'Back to reading');
    await expect(back).toBeEnabled();
    await back.press('Enter');
    await expect(reader).toHaveAttribute('data-page-count', `${number} / 3`);
  };

  await openAt(2);
  await backTo(2);
  await openAt(2);
  await chrome(rail, 'Page 3').press('Enter');
  await expect(undo).toBeDisabled();
  await backTo(3);

  await openAt(3);
  await chrome(rail, 'Page 1').press('Enter');
  await (await editorPdfTool(page, 'Organize pages')).press('Enter');
  await chrome(page, 'Rotate right').press('Enter');
  await expect(undo).toBeEnabled();
  await undo.press('Enter');
  await expect(undo).toBeDisabled();
  await backTo(1);

  await openAt(1);
  await chrome(rail, 'Page 2').press('Enter');
  await (await editorPdfTool(page, 'Organize pages')).press('Enter');
  await chrome(page, 'Rotate right').press('Enter');
  await expect(undo).toBeEnabled();
  await backTo(2);
  await chrome(page, 'Reading').press('Enter');
  await expect(page.getByRole('article')).toContainText(labels[1]);
});

test('fits the complete PDF thumbnail in reading, editing and page overview', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  const document = await PDFDocument.create();
  const red = rgb(0.87, 0.05, 0.08);
  const portrait = document.addPage([595, 842]);
  portrait.drawRectangle({ x: 0, y: 0, width: 595, height: 22, color: red });
  const turned = document.addPage([500, 750]);
  turned.setCropBox(40, 53, 410, 650);
  turned.setRotation(degrees(90));
  turned.drawRectangle({ x: 40, y: 53, width: 27, height: 650, color: red });
  const source = Buffer.from(await document.save());
  const check = async (card, orientation) => {
    const bitmap = card.locator('.edit-page-symbol img');
    await expect(bitmap).toBeVisible();
    await expect.poll(() => bitmap.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
    const { overhang, aspect, fit } = await bitmap.evaluate((image) => {
      const parent = image.parentElement;
      const frame = parent.getBoundingClientRect();
      const style = getComputedStyle(parent);
      const drawn = image.getBoundingClientRect();
      return {
        overhang: Math.max(frame.left + parseFloat(style.borderLeftWidth) - drawn.left,
          frame.top + parseFloat(style.borderTopWidth) - drawn.top,
          drawn.right - frame.right + parseFloat(style.borderRightWidth),
          drawn.bottom - frame.bottom + parseFloat(style.borderBottomWidth)),
        aspect: Math.sign(image.naturalWidth - image.naturalHeight),
        fit: getComputedStyle(image).objectFit,
      };
    });
    expect(overhang, 'painted thumbnail fits inside its page frame').toBeLessThanOrEqual(0.5);
    expect(aspect).toBe(orientation);
    expect(fit).toBe('contain');
  };
  try {
    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file').setInputFiles(input('Page edge markers.pdf', source));
    await chrome(page, 'Edit PDF').tap();
    await chrome(page, 'Open page list').tap();
    const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
    await check(chrome(rail, 'Page 1'), -1);
    await check(chrome(rail, 'Page 2'), 1);
    await chrome(rail, 'Page 2').tap();
    await expect(rail).toBeHidden();
    await (await editorPdfTool(page, 'Organize pages', { touch: true })).tap();
    await chrome(page, 'Page overview').tap();
    const overview = page.getByRole('dialog', { name: 'Page overview' });
    for (const [number, aspect] of [[1, -1], [2, 1]]) {
      await check(chrome(overview, `Page ${number}`), aspect);
    }
    await expect(chrome(overview, 'Page 2')).toHaveAttribute('aria-current', 'page');
    await chrome(overview, 'Return to editing').tap();
    expect((await download(page)).bytes).toEqual(source);

    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file').setInputFiles(input('Page edge markers.pdf', source));
    const workspace = page.getByRole('group', { name: 'Workspace panels' });
    await chrome(workspace, 'Browse').tap();
    await chrome(page.getByRole('group', { name: 'PDF navigation' }), 'Thumbnails').tap();
    const thumbnails = page.getByLabel('Page thumbnails', { exact: true });
    for (const [number, aspect] of [[1, -1], [2, 1]]) {
      await check(chrome(thumbnails, `View page ${number}`), aspect);
    }
    await chrome(thumbnails, 'View page 2').tap();
    await expect(chrome(page, 'Open page jump')).toContainText('Page 2 of 2');
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('page-edge-markers.pdf'), source);
  } finally {
    await page.close();
  }
});

test('keeps page previews and move controls reachable across page groups at 320 pixels', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 640 }, hasTouch: true });
  try {
    const source = await insertionFixture('Notes', Array.from({ length: 31 }, (_, index) => `Source page ${index + 1}`));
    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file').setInputFiles(input('Page order.pdf', source));
    const pageJump = chrome(page, 'Open page jump');
    await pageJump.tap();
    const target = page.getByRole('dialog', { name: 'Jump to page', exact: true }).getByRole('textbox');
    await target.fill('31');
    await target.press('Enter');
    await expect(pageJump).toContainText('Page 31 of 31');
    await chrome(page, 'Find PDF tools').tap();
    const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
    await finder.getByRole('combobox').fill('organize pages');
    await finder.getByRole('option', { name: 'Organize pages Opens editor', exact: true }).tap();
    const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
    const current = chrome(overview, 'Page 31');
    await expect(current).toHaveAttribute('aria-pressed', 'true');
    await expect(current).toBeInViewport({ ratio: 0.99 });
    await expect(chrome(overview, 'View page 31')).toBeInViewport({ ratio: 0.99 });
    await expect(current).toHaveAttribute('aria-current', 'page');
    await expect(chrome(overview, 'Close dialog')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(overview).toBeHidden();
    const tools = chrome(page, 'Find PDF tools');
    await expect(tools).toBeFocused();
    await page.keyboard.press('Enter');
    const search = finder.getByRole('combobox');
    await expect(search).toHaveValue('organize pages');
    await search.press('Enter');
    await expect(chrome(overview, 'View page 31')).toBeInViewport({ ratio: 0.99 });
    await chrome(overview, 'More page actions').tap();
    await chrome(overview, 'Back to pages').tap();
    await expect(chrome(overview, 'View page 31')).toBeInViewport({ ratio: 0.99 });
    await chrome(overview, 'Previous pages page').tap();
    await expect(chrome(overview, 'Page 1')).toHaveAttribute('aria-pressed', 'false');
    await expect(overview.locator('.page-overview-card').first()).toBeInViewport({ ratio: 1 });
    const more = chrome(overview, 'More page actions');
    const launch = chrome(overview, 'Move pages');
    await more.tap();
    await overview.getByLabel('Page range to select').fill('27');
    await chrome(overview, 'Select range').tap();
    await expect(chrome(overview, 'Page 27')).toBeFocused();
    await expect(chrome(overview, 'Page 27')).toBeInViewport({ ratio: 0.99 });
    for (const control of [launch, chrome(overview, 'Undo page operation'), chrome(overview, 'Return to editing')]) {
      await expect(control).toBeInViewport({ ratio: 1 });
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await launch.tap();
    const move = page.getByRole('dialog', { name: 'Move selected pages', exact: true });
    const position = move.getByLabel('Move to position');
    await expect(position).toBeFocused();
    await expect(move).toContainText('page 27');
    await chrome(move, 'Cancel').tap();
    await expect(launch).toBeFocused();
    await launch.tap();
    await position.fill('4');
    await chrome(move, 'Move selected').tap();
    await expect(chrome(overview, 'Page 4')).toHaveAttribute('aria-pressed', 'true');
    await expect(chrome(overview, 'Page 4')).toBeFocused();
    await chrome(overview, 'Undo page operation').tap();
    await expect(chrome(overview, 'Page 27')).toHaveAttribute('aria-pressed', 'true');
    await expect(chrome(overview, 'Page 27')).toBeFocused();
    await expect(chrome(overview, 'Page 27')).toBeInViewport({ ratio: 0.99 });
    await chrome(overview, 'Redo page operation').press('Enter');
    await expect(chrome(overview, 'Page 4')).toHaveAttribute('aria-pressed', 'true');
    await expect(chrome(overview, 'Page 4')).toBeFocused();

    await chrome(overview, 'Page 1').tap();
    await chrome(overview, 'Undo page operation').tap();
    await expect(chrome(overview, 'Page 27')).toBeFocused();
    await expect(chrome(overview, 'Page 27')).toHaveAttribute('aria-pressed', 'false');
    await expect(overview.locator('.page-organizer-selection-status small')).toHaveText('1');
    await chrome(overview, 'Redo page operation').press('Enter');
    await expect(chrome(overview, 'Page 4')).toBeFocused();
    await expect(chrome(overview, 'Page 1')).toHaveAttribute('aria-pressed', 'true');
    await chrome(overview, 'Return to editing').tap();
    await expect(tools).toBeFocused();
    const { bytes } = await download(page);
    expect(await contents(bytes, 4)).toContain('Source page 27');
    expect(await contents(bytes, 5)).toContain('Source page 4');
    expect(await contents(bytes, 27)).toContain('Source page 26');
  } finally { await page.close(); }
});

async function insertionFixture(name, headings) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.setTitle(name);
  const pages = headings.map((text) => {
    const page = pdf.addPage([430, 572]);
    page.drawText(text, { x: 45, y: 478, size: 22, font });
    return page;
  });
  if (name === 'Invoice') {
    pages[1].setCropBox(23, 29, 344, 500);
    pages[1].setRotation(degrees(90));
    pages[1].node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [52, 165, 230, 185], Border: [0, 0, 0], Dest: [pages[2].ref, PDFName.of('Fit')] })));
    pages[1].node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [52, 125, 230, 145], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.com/invoice') } })));
  }
  if (name !== 'Notes') {
    const field = pdf.getForm().createTextField('Case number');
    field.setText(name === 'Invoice' ? 'DONOR-819205' : 'BASE-040');
    field.addToPage(name === 'Invoice' ? pages[2] : pages[0], { x: 65, y: 220, width: 195, height: 25 });
  }
  return pdf.save();
}

test('reviews, orders and inserts selected pages from multiple PDFs in one undoable change', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]); });
  const original = await insertionFixture('Report', ['REPORT START', 'REPORT END']);
  const donor = await insertionFixture('Invoice', ['INVOICE COVER', 'INVOICE DETAIL', 'INVOICE APPROVAL', 'INVOICE EXTRA']);
  const supplement = await insertionFixture('Notes', ['DELIVERY NOTES']);
  await open(page, original);
  await (await editorPdfTool(page, 'Organize pages')).click();
  await chrome(inspector(page), 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview' });
  await overview.getByLabel('Insert another PDF').setInputFiles([input('Invoice.pdf', donor), input('Notes.pdf', supplement)]);
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages' });
  await expect(chrome(importer, 'Insert selected pages')).toBeDisabled();
  await chrome(importer, 'Preview source page 2').click();
  await expect(importer.locator('.page-import-full img')).toBeVisible();
  await expect(importer.locator('.page-import-full strong')).toBeFocused();
  await chrome(importer, 'Back to thumbnails').click();
  await expect(chrome(importer, 'Preview source page 2')).toBeFocused();
  await importer.getByLabel('Source page range').fill('3,2');
  await chrome(importer, 'Select by range').click();
  await expect(importer.locator('.page-import-order-note')).toHaveText('Page order · 3, 2');
  await chrome(importer, 'Review source Notes.pdf').click();
  await chrome(importer, 'Source page 1').click();
  await chrome(importer, 'Move source up Notes.pdf').click();
  await expect(importer.getByLabel('Insert before page')).toHaveValue('2');
  await expect(importer.getByText('Before original page 2')).toBeVisible();
  await chrome(importer, 'Insert 3 pages').click();
  await expect(overview.getByText('3 of 5 pages selected')).toBeVisible();
  await expect(chrome(overview, 'Page 2')).toBeFocused();
  await chrome(overview, 'Page 4').click({ modifiers: ['Shift'] });
  await expect(chrome(overview, 'Page 1')).toHaveAttribute('aria-pressed', 'false');
  await expect(overview.getByText('3 of 5 pages selected')).toBeVisible();
  await chrome(overview, 'Undo page operation').click();
  await expect(overview.getByText('0 of 2 pages selected')).toBeVisible();
  await chrome(overview, 'Redo page operation').click();
  await expect(overview.getByText('3 of 5 pages selected')).toBeVisible();
  await chrome(overview, 'Return to editing').click();
  const result = await download(page);
  const pdf = await PDFDocument.load(result.bytes);
  expect(pdf.getPageCount()).toBe(5);
  expect(await Promise.all([1, 2, 3, 4, 5].map(async (index) => (await contents(result.bytes, index)).split(/ Case number|BASE-040|DONOR-819205/)[0].trim()))).toEqual([
    'REPORT START', 'DELIVERY NOTES', 'INVOICE APPROVAL', 'INVOICE DETAIL', 'REPORT END',
  ]);
  expect(pdf.getPage(3).getCropBox()).toEqual({ x: 23, y: 29, width: 344, height: 500 });
  expect(pdf.getPage(3).getRotation().angle).toBe(90);
  expect(pdf.getForm().getTextField('Case number').getText()).toBe('BASE-040');
  expect(pdf.getForm().getTextField('Case number_2').getText()).toBe('DONOR-819205');
  expect(annotation(pdf.getPage(3), 'Link').lookup(PDFName.of('Dest')).get(0).toString()).toBe(pdf.getPage(2).ref.toString());
  const evidence = process.env.STRATA_PAGE_IMPORT_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, 'page-import-result.pdf'), result.bytes);
  }
  expect(requests.every(([url, method]) => new URL(url).origin === new URL(page.url()).origin && method === 'GET')).toBeTruthy();
});

test('keeps the receiver and inserted form calculations independent after reopening', async ({ page }, proof) => {
  const receiving = await calculatedFormPdf();
  const donor = await readFile(new URL('../fixtures/pdf24-calculated-order.pdf', import.meta.url));
  const fields = ['Line subtotal', 'Order total', 'Line subtotal_2', 'Order total_2'];
  async function readSaved(bytes) {
    const pdf = await PDFDocument.load(bytes);
    const form = pdf.getForm();
    const order = form.acroForm.dict.lookup(PDFName.of('CO'), PDFArray).asArray().map((ref) =>
      pdf.context.lookup(ref, PDFDict).lookup(PDFName.of('T')).decodeText());
    expect(order).toEqual(fields);
    expect(form.getTextField('Order total_2').acroField.getWidgets()).toHaveLength(2);
    expect(pdf.getPages().map((item) => item.getRotation().angle)).toEqual([0, 90, 0, 90]);
    return fields.map((field) => form.getTextField(field).getText());
  }
  async function fill(field, value) {
    const panel = page.getByRole('region', { name: 'Fill forms', exact: true });
    if (!(await panel.isVisible())) await (await editorPdfTool(page, 'Forms')).click();
    await panel.getByRole('textbox', { name: field, exact: true }).fill(value);
    const apply = chrome(panel, 'Apply all fields');
    await apply.click();
    await expect(apply).toHaveCount(0);
  }

  await open(page, receiving);
  await (await editorPdfTool(page, 'Organize pages')).click();
  await chrome(inspector(page), 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await overview.getByLabel('Insert another PDF').setInputFiles(input('Calculated order.pdf', donor));
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true });
  await importer.getByLabel('Source page range').fill('2,1');
  await chrome(importer, 'Select by range').click();
  await chrome(importer, 'Insert 2 pages').click();
  await expect(overview.getByText('2 of 4 pages selected')).toBeVisible();
  await chrome(overview, 'Return to editing').click();
  await chrome(page, 'Undo PDF edit').click();
  await expect(chrome(page, 'Redo PDF edit')).toBeEnabled();
  expect((await download(page)).bytes).toEqual(Buffer.from(receiving));
  await chrome(page, 'Redo PDF edit').click();
  expect(await readSaved((await download(page)).bytes)).toEqual(['12345', '12347.75', '12345', '12347.75']);

  await fill('Units_2', '4');
  const donorEdited = (await download(page)).bytes;
  expect(await readSaved(donorEdited)).toEqual(['12345', '12347.75', '4938', '4940.75']);
  await open(page, donorEdited);
  await fill('Units', '11');
  const receiverEdited = (await download(page)).bytes;
  expect(await readSaved(receiverEdited)).toEqual(['13579.5', '13582.25', '4938', '4940.75']);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('independent-inserted-form-calculations.pdf'), receiverEdited);
});

test('keeps the page organizer intact when a source PDF fails and a narrow import is canceled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Organize pages')).click();
  await chrome(inspector(page), 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview' });
  await chrome(overview, 'More page actions').click();
  await overview.getByLabel('Insert another PDF').setInputFiles(input('Broken.pdf', Buffer.from('not a PDF')));
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages' });
  await expect(importer.getByRole('alert')).toBeVisible();
  await expect(chrome(importer, 'Insert selected pages')).toBeDisabled();
  await importer.getByLabel('Add source PDFs').setInputFiles(input('Another.pdf', await editablePdf()));
  await chrome(importer, 'Review source Another.pdf').click();
  await chrome(importer, 'Source page 2').click();
  await expect(chrome(importer, 'Insert 1 page')).toBeEnabled();
  expect(await importer.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBeTruthy();
  const previewWorker = (worker) => /\/pdf\.worker(?:\.min)?(?:[-.]|$)/u.test(new URL(worker.url()).pathname);
  const beforeClose = page.workers().filter(previewWorker).length;
  expect(beforeClose).toBeGreaterThan(0);
  await chrome(importer, 'Cancel').click();
  await expect(overview.getByText('1 of 2 pages selected')).toBeVisible();
  await expect.poll(() => page.workers().filter(previewWorker).length).toBeLessThan(beforeClose);
  await expect(chrome(overview, 'Undo page operation')).toBeDisabled();
});

for (const [kind, title, count] of [['combobox', 'dropdown', 50], ['listbox', 'list box', 72]]) {
  test('retains every pasted branch and the last default in a new ' + title, async ({ page, baseURL }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
    const source = await PDFDocument.create();
    source.addPage([596, 842]).drawText('Choose a collection branch', { x: 52, y: 680, size: 13 });
    await open(page, await source.save());
    await (await editorPdfTool(page, 'Design form')).click();
    const panel = page.getByRole('region', { name: 'Design fillable form' });
    await panel.getByLabel('Field type').selectOption(kind);
    await panel.getByLabel('Field name', { exact: true }).fill('Branch');
    const options = panel.getByLabel('Options (one per line)');
    const place = chrome(panel, 'Place field on page');
    const rows = Array.from({ length: count }, (_, i) =>
      'Bristol and South Gloucestershire, housing advice, tenancy support and local permit enquiries - collection point  ' + (i + 1));
    if (kind === 'listbox') rows[count - 1] += ', South Quay customer services';
    expect(rows.join('\n').length).toBeGreaterThan(5000);
    await options.fill(rows[0] + '\n' + rows[0]);
    await expect(options).toHaveAttribute('aria-invalid', 'true');
    await expect(panel.getByText('Use a different export value for each option.')).toBeVisible();
    await expect(place).toBeDisabled();
    await page.evaluate(text => navigator.clipboard.writeText(text), rows.join('\r\n'));
    await options.press('ControlOrMeta+a');
    await options.press('ControlOrMeta+v');
    await expect(options).toHaveValue(rows.join('\n'));
    const defaults = panel.getByLabel('Default option');
    await expect(defaults.locator('option')).toHaveCount(count + 1);
    expect(await defaults.locator('option').evaluateAll(items => items.map(item => item.value))).toEqual(['', ...rows]);
    await defaults.selectOption({ value: rows.at(-1) });
    await expect(panel.locator('small').filter({ hasText: rows.at(-1) })).toContainText('Options · ' + count);
    await place.click();
    await drag(page, .09, .24, .90, .35);
    await expect(chrome(canvas(page), 'Branch')).toBeVisible();
    const pdf = await PDFDocument.load((await download(page)).bytes, { updateMetadata: false });
    const form = pdf.getForm();
    const field = kind === 'combobox' ? form.getDropdown('Branch') : form.getOptionList('Branch');
    expect(field.getOptions()).toEqual(rows);
    const reset = field.acroField.dict.lookup(PDFName.of('DV'));
    expect((reset instanceof PDFArray ? reset.asArray() : [reset]).map(item => item.decodeText())).toEqual([rows.at(-1)]);
    await chrome(panel, 'Try filling').click();
    const fill = page.getByRole('region', { name: 'Fill forms' });
    await fill.getByLabel('Branch', { exact: true }).selectOption({ value: rows.at(-1) });
    const apply = chrome(fill, 'Apply');
    await apply.click();
    await expect(apply).toBeDisabled();
    const filled = (await PDFDocument.load((await download(page)).bytes)).getForm();
    expect((kind === 'combobox' ? filled.getDropdown('Branch') : filled.getOptionList('Branch')).getSelected()).toEqual([rows.at(-1)]);
  });
}

test('creates native form fields, resizes a widget and preserves a variety of filled values', async ({ page }, testInfo) => {
  test.setTimeout(55_000);
  await open(page, await editablePdf());
  await (await editorPdfTool(page, 'Design form')).click();
  const panel = page.getByRole('region', { name: 'Design fillable form' });
  const action = (name) => panel.getByRole('button', { name, exact: true });
  const fieldName = panel.getByLabel('Field name', { exact: true });
  async function place(kind, name, shape, fields) {
    if (await action('Add another field').count()) await action('Add another field').click();
    await panel.getByLabel('Field type').selectOption(kind);
    await fieldName.fill(name);
    await fields?.();
    await action('Place field on page').click();
    await drag(page, ...shape);
  }
  await place('text', 'review_notes', [.1, .29, .62, .4], async () => {
    await panel.getByLabel('Filling hint (optional)').fill('Review notes');
    await panel.getByLabel('Required', { exact: true }).check();
    await panel.getByLabel('Input style').selectOption('multiline');
  });
  const overlay = canvas(page).getByRole('button', { name: 'Review notes', exact: true });
  await expect(overlay).toBeVisible();
  const handle = canvas(page).getByRole('button', { name: 'Resize selected object', exact: true });
  await expect(handle).toBeVisible();
  const before = await overlay.boundingBox();
  const at = await handle.boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 32, at.y + at.height / 2 + 16, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await overlay.boundingBox())?.width).toBeGreaterThan(before.width + 22);
  await overlay.press('Shift+ArrowRight');
  await expect.poll(async () => (await overlay.boundingBox())?.x).toBeGreaterThan(before.x + 5);
  await place('checkbox', 'agreed', [.82, .29, .91, .36]);
  await expect(canvas(page).getByRole('button', { name: 'agreed', exact: true })).toBeVisible();
  await place('combobox', 'status', [.12, .48, .6, .55], () => panel.getByLabel('Options (one per line)').fill('Pending\nApproved'));
  await expect(canvas(page).getByRole('button', { name: 'status', exact: true })).toBeVisible();
  await place('radio', 'version', [.82, .42, .91, .49], () => panel.getByLabel('Options (one per line)').fill('Draft\nFinal'));
  await expect(panel.getByText(/Final.*radio button/)).toBeVisible();
  await drag(page, .82, .52, .91, .59);
  await expect(action('version · Final')).toBeVisible();
  await action('Try filling').click();
  const forms = page.getByRole('region', { name: 'Fill forms' });
  async function apply(label, update) {
    const box = forms.locator('form').filter({ hasText: label });
    await update(box);
    const save = box.getByRole('button', { name: 'Apply', exact: true });
    await save.click();
    await expect(save).toBeDisabled();
  }
  await apply('Review notes', (box) => box.getByLabel('Review notes').fill('已审阅\n同意归档'));
  await apply('agreed', (box) => box.getByRole('checkbox').check());
  await apply('status', (box) => box.getByRole('combobox', { name: 'status', exact: true }).selectOption('Approved'));
  await apply('version', (box) => box.getByRole('combobox', { name: 'version', exact: true }).selectOption('Final'));
  const file = await download(page);
  const exported = await PDFDocument.load(file.bytes);
  const form = exported.getForm();
  expect(form.getTextField('review_notes').getText().replace(/\r\n?/g, '\n')).toBe('已审阅\n同意归档');
  expect(form.getTextField('review_notes').isMultiline()).toBe(true);
  expect(form.getTextField('review_notes').isRequired()).toBe(true);
  expect(form.getCheckBox('agreed').isChecked()).toBe(true);
  expect(form.getDropdown('status').getSelected()).toEqual(['Approved']);
  expect(form.getRadioGroup('version').getSelected()).toBe('Final');
  expect(form.getTextField('Project name').getText()).toBe('Old value');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('authored-forms.pdf'), file.bytes);
});

test('finds imported comments and replies across PDF line breaks and repeated spaces', async ({ page }) => {
  const pdf = await PDFDocument.load(await editablePdf());
  const sheet = pdf.getPage(0).node;
  const note = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [30, 180, 50, 200],
    Contents: PDFString.of('Check the\r\n   delivery date'), T: PDFString.of('Casey   Blake'),
  }));
  sheet.addAnnot(note);
  sheet.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [30, 180, 50, 200], IRT: note, RT: 'R',
    Contents: PDFString.of('Shipping\rconfirmed'),
  })));
  await open(page, await pdf.save({ updateFieldAppearances: false }));
  await (await editorPdfTool(page, 'Review')).click();
  const panel = page.getByRole('region', { name: 'PDF review' });
  const search = panel.getByRole('searchbox', { name: 'Search comments' });
  const result = panel.getByRole('group', { name: 'Comment list' }).getByRole('button', { name: /Check the/ });
  await expect(result).toBeVisible();
  for (const term of ['the delivery', 'Delivery   Date', 'Casey Blake', 'shipping confirmed']) {
    await search.fill(term);
    await expect(result).toBeVisible({ timeout: 3000 });
  }
  await search.fill('shipping delivery');
  await expect(panel.getByText('No comments match.')).toBeVisible();
  await chrome(panel, 'Import or export comments').click();
  const exchange = page.getByRole('dialog', { name: 'Import or export comments' });
  await chrome(exchange, 'Export').click();
  const query = exchange.getByRole('searchbox', { name: 'Search comments' });
  await query.fill('shipping confirmed');
  await exchange.getByRole('button', { name: /Check the/ }).click();
  const preview = exchange.locator('.exchange-reviewed');
  await expect(preview).toContainText('Check the');
  await query.fill('shipping delivery');
  await expect(exchange.getByText('No comments match.')).toBeVisible();
  await expect(preview).not.toContainText('Check the');
});

test('reviews original PDF text with native marks, notes, replies and resolution across pages', async ({ page }, testInfo) => {
  test.setTimeout(55_000);
  const original = await PDFDocument.load(await editablePdf());
  original.getPage(1).setRotation(degrees(90));
  await open(page, await original.save());
  await (await editorPdfTool(page, 'Review')).click();
  const review = page.getByRole('region', { name: 'PDF review' });
  const comments = review.getByRole('group', { name: 'Comment list' });
  const thread = review.getByRole('region', { name: 'Selected comment' });
  const action = (name) => review.getByRole('button', { name, exact: true });
  await action('Mark text').click();
  await expect(review.getByText('Click a word or drag across the text.')).toBeVisible();
  await drag(page, 27 / 320, 33 / 440, 146 / 320, 79 / 440);
  await expect(canvas(page).locator('.review-text-selection polygon')).toHaveCount(2);
  await expect(review.locator('blockquote')).toContainText('Keep this line');
  await action('Apply text mark').click();
  await expect(thread.getByRole('heading', { name: 'Highlight text' })).toBeVisible();
  await action('Write a comment').click();
  await thread.getByLabel('Comment', { exact: true }).fill('Check the original label');
  await action('Save comment').click();
  await expect(comments.getByRole('button', { name: /Check the original label/ })).toBeVisible();
  await action('Reply').click();
  await thread.getByLabel('Reply text').fill('已核对原文，保留批注');
  await action('Post reply').click();
  await expect(thread.locator('summary').filter({ hasText: '已核对原文，保留批注' })).toBeVisible();
  await action('Resolve thread').click();
  await expect(action('Reopen thread')).toBeVisible();
  await action('Reopen thread').click();
  await expect(action('Resolve thread')).toBeVisible();
  await action('Resolve thread').click();
  await expect(action('Reopen thread')).toBeVisible();

  await chrome(page, 'Page 2').click();
  await expect(canvas(page).getByAltText('Preview of page 2')).toBeVisible();
  await action('Mark text').click();
  await action('Find text on this page').click();
  await review.getByLabel('Text to find').fill('Second page');
  await action('Find').click();
  await action('Page 2 · Second page').click();
  await review.getByRole('combobox', { name: 'Mark style' }).selectOption('underline');
  await action('Apply text mark').click();
  await expect(thread.getByRole('heading', { name: 'Underline' })).toBeVisible();
  await action('Add sticky note').click();
  await canvas(page).click({ position: { x: 185, y: 90 } });
  await review.getByLabel('Note text').fill('签字前核实这一页');
  await action('Save note').click();
  await expect(thread.getByText('签字前核实这一页')).toBeVisible();

  await review.getByRole('combobox', { name: 'Comment status' }).selectOption('completed');
  await review.getByRole('searchbox', { name: 'Search comments' }).fill('核对原文');
  const result = comments.getByRole('button', { name: /Page 1.*Check the original label/ });
  await result.click();
  await expect(canvas(page).getByAltText('Preview of page 1')).toBeVisible();
  await expect(action('Reopen thread')).toBeVisible();
  await action('Delete thread').click();
  await expect(result).toHaveCount(0);
  await chrome(page, 'Undo PDF edit').click();
  await expect(result).toBeVisible();
  const saved = await download(page);
  const edited = await PDFDocument.load(saved.bytes);
  const highlight = annotation(edited.getPage(0), 'Highlight');
  const underline = annotation(edited.getPage(1), 'Underline');
  const note = annotation(edited.getPage(1), 'Text');
  expect(highlight.lookup(PDFName.of('QuadPoints')).size()).toBe(16);
  expect(underline.lookup(PDFName.of('QuadPoints')).size()).toBe(8);
  expect(note.lookup(PDFName.of('Contents')).decodeText()).toBe('签字前核实这一页');
  expect(highlight.lookup(PDFName.of('Contents')).decodeText()).toBe('Check the original label');
  const notes = edited.getPage(0).node.Annots().asArray().map((ref) => edited.context.lookup(ref, PDFDict));
  const reply = notes.find((item) => item.lookup(PDFName.of('Contents'))?.decodeText?.() === '已核对原文，保留批注');
  expect(reply?.lookup(PDFName.of('IRT'))).toBe(highlight);
  expect(reply.lookup(PDFName.of('F')).asNumber() & (32 | 4)).toBe(32);
  expect(notes.some((item) => item.lookup(PDFName.of('State'))?.decodeText?.().toLowerCase() === 'completed')).toBe(true);
  expect(await contents(saved.bytes, 1)).toContain('Keep this line');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('reviewed.pdf'), saved.bytes);

  await open(page, saved.bytes);
  await (await editorPdfTool(page, 'Review')).click();
  await comments.getByRole('button', { name: /Page 1.*Check the original label/ }).click();
  await expect(thread.locator('summary').filter({ hasText: '已核对原文，保留批注' })).toBeVisible();
  await expect(action('Reopen thread')).toBeVisible();
});

test('keeps the PDF edit header reachable while composing a sticky note on a short phone', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const review = editor.getByRole('region', { name: 'PDF review', exact: true });
  const note = 'Dispatch · 已核对\nتمت المراجعة ١٢';

  async function tap(target, scrollWithin) {
    await expect(target).toBeVisible();
    if (scrollWithin) await target.evaluate((element, selector) => {
      const pane = element.closest(selector);
      const targetBox = element.getBoundingClientRect();
      const paneBox = pane.getBoundingClientRect();
      const bottom = Math.min(paneBox.bottom, element.closest('.pdf-editor').getBoundingClientRect().bottom);
      pane.scrollTop += targetBox.top + targetBox.height / 2 - (paneBox.top + bottom) / 2;
    }, scrollWithin);
    const point = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    });
    expect(point).not.toBeNull();
    await page.touchscreen.tap(point.x, point.y);
  }

  try {
    await page.goto('./pdf-editor-en.html');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), chrome(page, 'Choose PDF').tap()]);
    await chooser.setFiles(input('Dispatch review source.pdf', await editablePdf()));
    await expect(canvas(page).getByAltText('Preview of page 1')).toBeAttached();
    await expect(chrome(editor, 'Add text')).toBeInViewport();
    expect((await chrome(editor, 'Add text').boundingBox()).height).toBeGreaterThanOrEqual(44);
    await tap(chrome(editor, 'Editing tools'));
    await tap(chrome(editor, 'Review'), '.edit-tool-buttons');
    await tap(chrome(review, 'Add sticky note'), '.edit-inspector');
    const paper = await canvas(page).boundingBox();
    await page.touchscreen.tap(paper.x + paper.width / 2, paper.y + 25);
    const field = review.getByRole('textbox', { name: 'Note text', exact: true });
    await tap(field, '.edit-inspector');
    await expect(field).toBeFocused();
    await page.keyboard.insertText(note);
    await expect(field).toHaveValue(note);
    await expect(field).toBeFocused();
    expect(await editor.evaluate((element) => element.scrollTop)).toBe(0);
    await tap(chrome(review, 'Save note'), '.edit-inspector');

    const posted = review.locator('.review-index').getByText('Dispatch · 已核对');
    await expect(posted).toHaveCount(1);
    await tap(chrome(editor, 'Undo PDF edit'));
    await expect(posted).toHaveCount(0);
    await tap(chrome(editor, 'Redo PDF edit'));
    await expect(posted).toHaveCount(1);
    const [file] = await Promise.all([page.waitForEvent('download'), tap(chrome(editor, 'Download PDF'))]);
    const output = await PDFDocument.load(await readFile(await file.path()));
    const text = annotation(output.getPage(0), 'Text').lookup(PDFName.of('Contents')).decodeText();
    expect(text.replace(/\r\n?/g, '\n')).toBe(note);
    await tap(chrome(editor, 'Back to reading'));
    await expect(editor).toHaveCount(0);
  } finally { await page.close(); }
});

test('edits in a Chinese phone viewport and clears local state when the document closes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const origin = new URL(testInfo.project.use.baseURL).origin;
  const outside = [];
  const errors = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) outside.push(url.href);
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await open(page, await editablePdf(), 'zh');
  const hand = chrome(page, '手形工具 · 拖动页面');
  await hand.click();
  const paper = await canvas(page).boundingBox();
  await page.mouse.move(paper.x + paper.width * .5, paper.y + 155);
  await page.mouse.down();
  await page.mouse.move(paper.x + paper.width * .5, paper.y + 78, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.locator('.edit-stage').evaluate((stage) => stage.scrollTop)).toBeGreaterThan(30);
  await hand.click();
  await chrome(page, '展开页面列表').click();
  await chrome(page, '第 2 页').click();
  await expect(canvas(page).getByAltText('第 2 页预览')).toBeVisible();
  await chrome(page, '编辑工具').click();
  await expect(chrome(page, '移除水印与清理页面')).toBeVisible();
  await chrome(page, '加文字').click();
  await page.getByLabel('文字', { exact: true }).fill('Mobile review');
  await chrome(page, '放在页面中间').click();
  await expect(canvas(page).getByRole('button', { name: 'Mobile review' })).toBeVisible();
  await chrome(page, '关闭文件').click();
  await chrome(page, '丢弃改动').click();
  await expect(page.getByRole('heading', { name: '全部工具', exact: true })).toBeVisible();
  await expect.poll(() => page.workers().length).toBe(0);
  const state = await documentStorage(page);
  expect(state).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('previews an unembedded Chinese font and preserves Chinese replacement, annotations and multiline forms', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page, await cjkPdf());
  await expect.poll(() => canvas(page).locator('img').evaluate(async (image) => {
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 440;
    const pixels = canvas.getContext('2d');
    pixels.drawImage(image, 0, 0, 320, 440);
    const data = pixels.getImageData(24, 94, 155, 24).data;
    return data.filter((value, index) => index % 4 === 0 && value < 145).length;
  })).toBeGreaterThan(160);
  await chrome(page, 'Forms').click();
  const form = page.locator('.pdf-form-field');
  await inspector(page).getByLabel('Project name').fill('张三 验收');
  await form.filter({ has: page.getByLabel('Project name') }).getByRole('button', { name: 'Apply' }).click();
  await inspector(page).getByLabel('Notes').fill('第一行\n第二行');
  await form.filter({ has: page.getByLabel('Notes') }).getByRole('button', { name: 'Apply' }).click();
  await chrome(page, 'Editing tools').click();
  await chrome(page, 'Edit text').click();
  await page.getByLabel('Find original text').fill('红叶');
  await inspector(page).getByRole('button', { name: 'Find', exact: true }).click();
  await chrome(page, 'Page 1 · 红叶').click();
  await page.getByLabel('Replacement text').fill('绿树');
  await chrome(page, 'Replace this match').click();
  await chrome(page, 'Confirm replacement').click();
  await expect(page.getByText('The page text has been replaced.')).toBeVisible();
  await chrome(page, 'Add text').click();
  await inspector(page).getByLabel('Text', { exact: true }).fill('本地记录');
  await chrome(page, 'Place in the middle').click();
  await expect(canvas(page).getByRole('button', { name: '本地记录' })).toBeVisible();
  const saved = await download(page);
  expect(saved.bytes.length).toBeLessThan(1024 * 1024);
  const modified = await PDFDocument.load(saved.bytes);
  const fields = modified.getForm();
  expect(fields.getTextField('Project name').getText()).toBe('张三 验收');
  expect(fields.getTextField('Notes').getText().replace(/\r\n?/g, '\n')).toBe('第一行\n第二行');
  await chrome(page, 'Back to reading').click();
  await chrome(page, 'Reading').click();
  const text = page.getByRole('article');
  await expect(text).toContainText('搜索词：绿树、湖边');
  await expect(text).not.toContainText('红');
  await expect(text).toContainText('本地记录');
  await expect(text).toContainText('张三 验收');
  await chrome(page, 'Page details').click();
  const exportData = (await download(page, 'Export text')).bytes.toString('utf8');
  expect(exportData).toContain('本地记录');
  expect(exportData).toContain('第一行\n第二行');
  await chrome(page, 'Edit PDF').click();
  await expect(canvas(page).locator('img')).toBeVisible();
  await chrome(page, 'Forms').click();
  await inspector(page).getByLabel('Project name').fill('李四 再测');
  await form.filter({ has: page.getByLabel('Project name') }).getByRole('button', { name: 'Apply' }).click();
  const revised = await download(page);
  expect(revised.bytes.length).toBeLessThan(1024 * 1024);
  expect((await PDFDocument.load(revised.bytes)).getForm().getTextField('Project name').getText()).toBe('李四 再测');
});

test('edits a repeated dropdown, keeps a neighboring draft and exports the visible choice label', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const original = await choiceFormPdf();
  await open(page, original);
  await chrome(page, 'Forms').click();
  const id = inspector(page).getByLabel('Request ID', { exact: true });
  await id.fill('00987');
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  const choose = () => designer.getByRole('button', { name: 'Service window', exact: true }).click();
  const launch = designer.getByRole('button', { name: 'Edit choices', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Edit form choices', exact: true });
  const row = (number) => dialog.getByRole('group', { name: 'Option ' + number, exact: true });
  const value = (number) => row(number).getByRole('textbox', { name: 'Export value', exact: true });
  const label = (number) => row(number).getByRole('textbox', { name: 'Display text', exact: true });
  await choose();
  await launch.click();
  await expect(dialog.getByText('3 options · 2 placements', { exact: true })).toBeVisible();
  await value(3).fill('Morning');
  await expect(dialog.getByText('Use a different export value for each option.')).toBeVisible();
  await expect(chrome(dialog, 'Save choices')).toBeDisabled();
  await label(1).fill('Early shift');
  await expect(value(1)).toHaveValue('Morning');
  await label(3).fill('夜间时段');
  await value(3).fill('LATE-07');
  await row(3).getByRole('radio', { name: 'Selected now' }).check();
  await row(3).getByRole('radio', { name: 'Default on reset' }).check();
  await chrome(row(3), 'Move option up').click();
  await chrome(row(2), 'Move option up').click();
  await expect(label(1)).toBeFocused();
  await chrome(dialog, 'Save choices').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(launch).toBeFocused();
  await expect(page.getByText('Saved form choices. Undo is available.')).toBeVisible();

  await chrome(page, 'Undo PDF edit').click();
  await expect(chrome(page, 'Redo PDF edit')).toBeEnabled();
  await choose();
  await launch.click();
  await expect(label(1)).toHaveValue('Morning');
  await expect(label(3)).toHaveValue('Evening');
  await expect(row(2).getByRole('radio', { name: 'Selected now' })).toBeChecked();
  await chrome(dialog, 'Cancel').click();
  await chrome(page, 'Redo PDF edit').click();
  await expect(chrome(page, 'Undo PDF edit')).toBeEnabled();
  await chrome(page, 'Forms').click();
  await expect(id).toHaveValue('00987');
  const saved = await download(page);
  const pdf = await PDFDocument.load(saved.bytes, { updateMetadata: false });
  const model = pdf.getForm().getDropdown('Service window').acroField;
  expect(model.getWidgets().length).toBe(2);
  expect(model.getOptions().map(({ value, display }) => [value.decodeText(), display?.decodeText() ?? value.decodeText()]))
    .toEqual([['LATE-07', '夜间时段'], ['Morning', 'Early shift'], ['Afternoon', 'Afternoon']]);
  expect(model.getValues()[0].decodeText()).toBe('LATE-07');
  expect(model.dict.lookup(PDFName.of('DV')).decodeText()).toBe('LATE-07');
  expect(pdf.getForm().getTextField('Request ID').getText()).toBe('00987');
  const dropdown = inspector(page).getByLabel('Service window', { exact: true });
  await dropdown.selectOption('Morning');
  const filled = await download(page);
  const filledModel = (await PDFDocument.load(filled.bytes)).getForm().getDropdown('Service window').acroField;
  expect(filledModel.getValues()[0].decodeText()).toBe('Morning');
  expect(filledModel.dict.lookup(PDFName.of('DV')).decodeText()).toBe('LATE-07');
  await writeFile(proof.outputPath('choice-source.pdf'), original);
  await writeFile(proof.outputPath('choice-authored.pdf'), saved.bytes);
  await writeFile(proof.outputPath('choice-filled.pdf'), filled.bytes);
});

test('keeps a pending list selection when the designer separates shared export values', async ({ page }) => {
  test.setTimeout(75_000);
  const source = await PDFDocument.create();
  const list = source.getForm().createOptionList('Region');
  list.addOptions(['North', 'South']);
  list.enableMultiselect();
  list.addToPage(source.addPage(), { x: 50, y: 600, width: 160, height: 90 });
  list.acroField.dict.set(PDFName.of('Opt'), source.context.obj(['North', 'South'].map((label) =>
    [PDFString.of('A'), PDFString.of(label)])));
  await open(page, await source.save({ updateFieldAppearances: false }));
  await chrome(page, 'Forms').click();
  await inspector(page).getByRole('listbox', { name: 'Region' }).selectOption({ label: 'South' });
  await (await editorPdfTool(page, 'Design form')).click();
  const designer = page.getByRole('region', { name: 'Design fillable form' });
  await chrome(designer, 'Region').click();
  await chrome(designer, 'Edit choices').click();
  const dialog = page.getByRole('dialog', { name: 'Edit form choices' });
  const south = dialog.getByRole('group', { name: 'Option 2' });
  await expect(south.getByRole('checkbox', { name: 'Selected now' })).toBeChecked();
  await south.getByRole('textbox', { name: 'Export value' }).fill('S');
  await chrome(dialog, 'Save choices').click();
  await expect(dialog).toBeHidden();
  const saved = await PDFDocument.load((await download(page)).bytes);
  expect(saved.getForm().getOptionList('Region').getSelected()).toEqual(['S']);
});

test('adds and reorders multi-select list choices in a Chinese phone viewport', async ({ page }, proof) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const outside = [];
  page.on('request', (request) => {
    const address = new URL(request.url());
    if (['http:', 'https:'].includes(address.protocol) &&
        (address.origin !== new URL(proof.project.use.baseURL).origin || request.method() !== 'GET')) outside.push(address.href);
  });
  const original = await choiceFormPdf();
  await open(page, original, 'zh');
  await chrome(page, '展开页面列表').click();
  await chrome(page, '第 2 页').click();
  await expect(canvas(page).getByAltText('第 2 页预览')).toBeVisible();
  await chrome(page, '编辑工具').click();
  await chrome(page, '制作表单').click();
  await page.getByRole('region', { name: '制作可填写表单' }).getByRole('button', { name: 'Dispatch areas', exact: true }).click();
  await chrome(page, '编辑选项').click();
  const dialog = page.getByRole('dialog', { name: '编辑表单选项' });
  const row = (number) => dialog.getByRole('group', { name: '第 ' + number + ' 个选项', exact: true });
  await chrome(dialog, '添加选项').click();
  const added = row(4).getByRole('textbox', { name: '显示文字' });
  await expect(added).toBeFocused();
  await added.fill('西区');
  await row(4).getByRole('textbox', { name: '导出值' }).fill('0007');
  await row(4).getByRole('checkbox', { name: '当前选中' }).check();
  await row(4).getByRole('checkbox', { name: '重置后选中' }).check();
  await row(3).getByRole('checkbox', { name: '重置后选中' }).check();
  await chrome(row(4), '上移选项').click();
  await dialog.getByRole('checkbox', { name: '允许选择多项' }).uncheck();
  await expect(dialog.getByText('单选字段只能保留一个选项。')).toBeVisible();
  await expect(chrome(dialog, '保存选项')).toBeDisabled();
  await dialog.getByRole('checkbox', { name: '允许选择多项' }).check();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await chrome(dialog, '保存选项').scrollIntoViewIfNeeded();
    await page.screenshot({ path: proof.outputPath('choice-mobile.png') });
  }
  await chrome(dialog, '保存选项').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const saved = await download(page, '下载 PDF');
  const pdf = await PDFDocument.load(saved.bytes, { updateMetadata: false });
  const list = pdf.getForm().getOptionList('Dispatch areas').acroField;
  expect(list.getValues().map((value) => value.decodeText())).toEqual(['North', '0007']);
  const defaults = list.dict.lookup(PDFName.of('DV')).asArray();
  expect(defaults.map((item) => item.decodeText())).toEqual(['0007', 'West']);
  expect(pdf.getPage(1).getCropBox()).toEqual({ x: 22, y: 34, width: 575, height: 470 });
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(outside).toEqual([]);
  await writeFile(proof.outputPath('choice-list-source.pdf'), original);
  await writeFile(proof.outputPath('choice-list-authored.pdf'), saved.bytes);
});
