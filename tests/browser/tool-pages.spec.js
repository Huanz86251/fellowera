import { savedView } from './saved-view.js';
import { pdfTaskLabel } from '../../src/app/navigation-tools.js';
import { officePages } from '../../src/app/office-pages.js';
import { learningPaths } from '../../src/latex/lesson-slugs.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { excelRangePdfSectionId, splitBookmarkSectionId, toolGroupHeadingId, toolPages } from '../../src/app/tool-pages.js';
import { baseToolCopy, jsonlColumnExportStep, pdfTextExportStep, validateToolCopy } from '../../src/app/tool-copy.js';
import { privacyPolicyPath, publicInfoPaths } from '../../src/app/privacy-policy.js';
import localizedGuides from '../../src/app/guides/localized.js';
import diagramStart from '../../src/app/guides/diagram-start.js';
import pdfStart from '../../src/app/guides/pdf-start.js';
import organizeGuides from '../../src/app/guides/pdf-organize.js';
import convertGuides from '../../src/app/guides/pdf-convert.js';
import moreGuides from '../../src/app/guides/more-tools.js';
import latexGuides from '../../src/app/guides/latex.js';
import pdfGuides from '../../src/app/guides/pdf.js';
import sheetGuides from '../../src/app/guides/sheets.js';
import jsonGuides from '../../src/app/guides/json.js';
import { canonicalToolHref, defaultWebLocale, latexWorkbenchHref, latexPackageReportFilename, latexPackageReportLocales, publicLatexPath, toolHref, webLocale, webLocales } from '../../src/app/web-locales.js';
import { publicLatexCopy } from '../../src/latex/public-entry.js';
import { readPath } from '../../src/data/json.js';
import { samples, weekendExportExample } from '../../src/shared/samples.js';
import { siteBrand } from '../../src/shared/site-name.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { ExcelBook, makeExcel } from '../../src/spreadsheet/ooxml.js';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { BlobReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { firstSourceLine, originalTextPdf } from '../pdf-replacement-fixture.mjs';
import { batchReplacementPdf, pdfCode, revisedCode } from '../pdf-batch-replacement-fixture.mjs';
import { replacementMessageKeys } from '../../src/pdf/edit/replacement-messages.js';
import { batchReplaceTitle, downloadSelectedPagesLabel, pageCropTitle, splitByBookmarksLabel } from '../../src/pdf/tool-catalog.js';
import { sizedPagesPdf, splitChaptersPdf } from '../pdf-page-extract-fixture.mjs';
import { layeredExtractionPdf } from '../pdf-page-extract-layer-fixture.mjs';
import { protectedLayeredExtractionPdf, protectedLayerExtractionPassword } from '../pdf-protected-extract-layer-fixture.mjs';
import { splitSizeBoundaryPdf } from '../pdf-split-size-fixture.mjs';
import { imageExportPdf } from '../pdf-page-image-fixture.mjs';
import { openingViewFixture } from '../pdf-opening-view-fixture.mjs';
import { navigationPacketPdf } from '../pdf-page-label-fixture.mjs';
import { inspectPdfProperties } from '../../src/pdf/document-properties.js';
import { legacyGraphml } from '../diagram-graphml-fixture.mjs';
import { localizationReport } from '../../tools/localization-report.mjs';
import { isIndexableTool } from '../../tools/search-index.js';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const toolUrl = (id, language = 'en') => toolHref(id, language);
const apexPublicRelease = process.env.STRATA_PUBLIC_RELEASE === '1' &&
  process.env.STRATA_SITE_URL?.trim().replace(/\/?$/u, '/') === 'https://fellowera.com/';
const indexable = (tool, language) => !apexPublicRelease || isIndexableTool(tool, language);
function expectedAlternates(tool, language, base) {
  if (!base || !indexable(tool, language)) return [];
  const peers = webLocales.filter(({ id }) => indexable(tool, id));
  return [...peers, { id: defaultWebLocale, searchTag: 'x-default' }].map(({ id, searchTag }) =>
    [searchTag, new URL(canonicalToolHref(tool, id), base).href]);
}
const latexEntryOptions = { accountEnabled: apexPublicRelease && process.env.FELLOWERA_PUBLIC_ACCOUNT === '1' };
const englishGuides = { ...latexGuides, ...pdfGuides, ...sheetGuides, ...jsonGuides, ...organizeGuides, ...convertGuides, ...moreGuides };
const walkthroughs = { 'pdf-editor': pdfStart, 'diagram-editor': diagramStart };
const publicGuide = (id, language) => apexPublicRelease && (language === 'en' ? englishGuides[id] : localizedGuides[language]?.[id]);
const siteName = 'fellowera.com';
const workbenchBase = apexPublicRelease ? 'https://fellowera.com/latex/' : './latex/';
const workbenchHref = (language, query = '') => latexWorkbenchHref(language, new URLSearchParams(query.slice(1)).get('view'), workbenchBase);
const copies = new Map(await Promise.all(webLocales.map(async (locale) => [locale.id, locale.id === locale.base ?
  baseToolCopy(locale.id) : validateToolCopy(locale.id, JSON.parse(await readFile(
    new URL('../../src/app/locales/' + locale.id + '.json', import.meta.url), 'utf8',
  )))])));
const htmlText = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
const languageMenu = (page) => page.locator('.language-picker');
const worksheetMenu = (page) => page.locator('.discovery-tool-menu').filter({ hasText: 'Excel / CSV' });
const pdfMenuToolIds = ['pdf-editor', 'merge-pdf', 'split-pdf', 'compress-pdf', 'pdf-to-word',
  'sign-pdf', 'fill-pdf', 'ocr-pdf', 'pdf-to-jpg', 'organize-pdf'];
const pageDeliveryCalls = new Map([
  ['src/pdf/edit/PageExtractDialog.jsx', 2],
  ['src/pdf/edit/PageSplitBreaks.jsx', 0],
  ['src/shared/ui.jsx', 0],
]);
const structuredDialogSources = ['src/reader/SchemaDialog.jsx', 'src/reader/DiffDialog.jsx', 'src/reader/StructuredDiagnostic.jsx'];
const structuredReadingSources = ['Source', 'Inspector', 'Browse', 'StructuredReader', 'ReaderFeedback', 'value', 'Graph', 'Tree']
  .map((file) => 'src/reader/' + file + '.jsx');
const structuredOperationSources = ['EditDialog', 'FileTools', 'Table', 'Transcript'].map((file) => 'src/reader/' + file + '.jsx');
const originalTextCalls = new Map([
  ['src/pdf/DeliveryComparison.jsx', 4],
  ['src/pdf/edit/ReplacePanel.jsx', 1],
  ['src/pdf/edit/BatchReplaceDialog.jsx', 3],
  ['src/pdf/edit/ReplacementDialog.jsx', 2],
  ['src/pdf/edit/ReplacementFailure.jsx', 0],
  ['src/pdf/edit/text-search.jsx', 0],
  ['src/pdf/edit/replacement-messages.js', 2],
]);
const worksheetSources = ['Spreadsheet', 'SheetGrid', 'WorkbookFeedback'].map((file) => 'src/spreadsheet/' + file + '.jsx');
const imageExportCalls = new Map([
  ['src/pdf/PageImageExportEntry.jsx', 1],
  ['src/pdf/PageImageExportDialog.jsx', 1],
]);
const compressionCalls = new Map([
  ['src/pdf/BatchCompressionEntry.jsx', 1],
  ['src/pdf/BatchCompressionDialog.jsx', 1],
  ['src/pdf/CompressionDialog.jsx', 0],
  ['src/pdf/CompressionSettings.jsx', 1],
]);
const compressionMessageKeys = [
  'Compress multiple PDFs', 'High quality', 'Balanced', 'Smaller', 'Preserve images',
  'Compression comparison', 'Compressed', 'Original and compressed divider',
];
const evidenceCalls = new Map([
  ['src/evidence/EvidenceEntry.jsx', 0],
  ['src/evidence/EvidenceWorkbench.jsx', 0],
  ['src/evidence/WorksheetEvidence.jsx', 1],
  ['src/evidence/WorkbookCalculation.jsx', 3],
  ['src/evidence/CalculationSteps.jsx', 0],
]);
const calculationMessageKeys = [
  'Percentage decline', 'Add', 'Subtract', 'Multiply', 'Divide', 'Sum', 'Mean', 'Minimum', 'Maximum',
  'A worksheet has no row for this key', 'Several rows have this key', 'Missing match key', 'Empty input cell',
  'Worksheet cell error', 'Confirm the stored formula result', 'Formula has no stored result', 'Zero denominator',
  'Conflicting units', 'Check the numeric value', 'Value exceeds the supported calculation range',
  'Percentage display requires a unitless ratio', 'Choose both workbooks.', 'Use a worksheet column such as A or AA.',
  'Choose the same number of distinct key columns in each matched source, with at least one matched source.',
  'Enter one unit name, such as kg or items.', 'Choose a header and up to 120 data rows and 128 columns.',
];
const worksheetMeasureKeys = ['Rows including blanks', 'Columns including blanks', 'Declared header rows',
  'Data rows including blanks', 'Data rows with a value or formula', 'Data columns with a value or formula'];

function textFor(localeId) {
  const locale = webLocales.find(({ id }) => id === localeId);
  const copy = copies.get(localeId);
  return (english, chinese, values = {}) => (copy.messages[english] ?? (locale.base === 'zh' ? chinese : english))
    .replace(/\{([a-z]+)\}/gu, (placeholder, key) => Object.hasOwn(values, key) ? values[key] : placeholder);
}

function expectedCompileErrorGuide(step, tr) {
  return step.replace('{log}', () => tr('Raw log', '查看原始日志'))
    .replace('{diagnostics}', () => tr('English diagnostics', '英文诊断'));
}

function expectedFirstStep(id, step, tr) {
  if (id.startsWith('latex-')) return expectedLatexStep(id, step, tr);
  const labels = {
    find: tr('Find original text', '查找原有文字'), with: tr('Replace with', '替换为'),
    matches: tr('Find matches', '查找匹配'), revised: tr('Revised', '修订版本'),
    swap: tr('Swap versions', '交换版本'), compare: tr('Compare versions', '开始对比'),
  };
  return step.replace(/\{([a-z]+)\}/gu, (token, key) => labels[key] ?? token);
}

function expectedLatexStep(tool, step, tr) {
  if (tool === 'latex-zip-to-pdf') return expectedCompileErrorGuide(step, tr);
  if (tool !== 'latex-citations' && tool !== 'latex-pdf-appendix') return step;
  const labels = tool === 'latex-citations' ? {
    add: tr('Add to project', '添加到项目'),
    link: tr('Link, insert and compile', '登记、插入并编译'),
  } : {
    settings: tr('Compiler settings', '编译设置'),
    add: tr('Add files', '添加文件'),
    pages: tr('Pages', '页码'),
    append: tr('Insert as PDF appendix', '作为 PDF 附录插入'),
    compile: tr('Compile', '编译'),
    pdf: tr('Download PDF', '下载 PDF'),
    source: tr('Download source ZIP', '下载源码 ZIP'),
  };
  // Keep literal LaTeX groups such as {pdfpages} in the appendix example.
  return step.replace(/\{([a-z]+)\}/gu, (group, key) => labels[key] ?? group);
}

function expectedPageMetadata(id, language) {
  const guide = publicGuide(id, language);
  if (guide) return guide;
  if (id === 'latex-editor') {
    const { heading, summary } = publicLatexCopy(language, latexEntryOptions);
    return { title: heading + ' | ' + siteBrand, description: summary };
  }
  const copy = copies.get(language);
  const [heading, description] = id ? copy.tools[id] : [copy.directory.title, copy.directory.description];
  return { title: heading + ' | ' + siteBrand, description };
}

async function expectPageMetadata(page, id, language) {
  const { title, description } = expectedPageMetadata(id, language);
  await expect(page).toHaveTitle(title);
  await expect(page.locator('head meta[name="description"]')).toHaveAttribute('content', description);
  if (apexPublicRelease && (id === 'latex-editor' || publicGuide(id, language))) {
    for (const [name, value] of [['title', title], ['description', description]]) {
      await expect(page.locator('meta[property="og:' + name + '"]')).toHaveAttribute('content', value);
      await expect(page.locator('meta[name="twitter:' + name + '"]')).toHaveAttribute('content', value);
    }
  }
}

async function expectGuideArticle(page, id, language = 'en') {
  const { sections, faq, labels } = publicGuide(id, language);
  const article = page.locator(id === 'latex-editor' ? '#latex-quick-guide' : '#tool-guide');
  await expect(article).toHaveAttribute('data-guide', id);
  await expect(article).toHaveAttribute('lang', webLocales.find(locale => locale.id === language).tag);
  await expect(article.locator('h2')).toHaveText([...sections.map(section => section.heading), labels?.faq ?? 'Frequently asked questions']);
  await expect(article.locator('details summary')).toHaveText(faq.map(([question]) => question));
  await expect(article.locator('details p')).toHaveText(faq.map(([, answer]) => answer));
}

function converterDirectoryLinkTitle(id, localeId) {
  if (id === 'jpg-to-pdf') return textFor(localeId)('Photos to PDF', '照片整理成 PDF');
  if (id === 'diagram-editor') {
    const tr = textFor(localeId);
    return tr('Diagram Studio', '绘图工作台') + ' · ' + tr('Export', '导出') + ' SVG / PNG / PDF / PPTX';
  }
  const title = copies.get(localeId).tools[id][0];
  const { exportFormats } = toolPages[id];
  return exportFormats
    ? title + ' · ' + textFor(localeId)('Export', '导出') + ' ' + exportFormats.join(' / ')
    : title;
}

const physicalWidths = [240, 241, 242, 243, 244, 245, 246, 247];
const splitFixture = async () => {
  const pdf = await PDFDocument.create();
  for (const width of physicalWidths) pdf.addPage([width, 400]);
  return Buffer.from(await pdf.save());
};

async function openLocalizedSplit(page, id, buffer, name = '合約–รายงาน.pdf') {
  const tr = textFor(id);
  await page.goto(toolUrl('split-pdf', id));
  await page.getByLabel(tr('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
    name, mimeType: 'application/pdf', buffer,
  });
  const split = dialog(page, tr('Split PDF', '拆分 PDF'));
  await expect(split).toBeVisible({ timeout: 20_000 });
  return split;
}

async function splitArchive(page, submit, evidencePath) {
  const pending = page.waitForEvent('download');
  await submit();
  const download = await pending;
  const archive = await readFile(await download.path());
  if (evidencePath) await writeFile(evidencePath, archive);
  const reader = new ZipReader(new BlobReader(new Blob([archive])), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    return await Promise.all(entries.map(async (entry) => {
      const bytes = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
      return { name: entry.filename, size: bytes.length, pdf: await PDFDocument.load(bytes) };
    }));
  } finally {
    await reader.close();
  }
}

async function chooseLanguage(page, name) {
  await languageMenu(page).locator('summary').click();
  await languageMenu(page).getByRole('link', { name, exact: true }).click();
}

async function readerAction(reader, tr, english, chinese) {
  const action = button(reader, tr(english, chinese));
  const toggle = reader.locator('.mobile-workflow-toggle');
  if (!await action.isVisible() && await toggle.isVisible()) await toggle.click();
  await action.click();
}

async function pdfSample() {
  return Buffer.from(await samples.find(({ id }) => id === 'pdf').create('en').arrayBuffer());
}

async function openPdfTool(page, id, buffer) {
  await page.goto(toolUrl(id));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'local-sample.pdf', mimeType: 'application/pdf', buffer: buffer ?? await pdfSample(),
  });
}

for (const id of ['en', 'zh', 'zh-hant', 'ar']) {
  test('exports the rows shown in the JSONL landing example in ' + id, async ({ page }, testInfo) => {
    const tr = textFor(id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(toolUrl('jsonl-viewer', id));
    const guide = page.locator('.tool-jsonl-example');
    const filter = await guide.locator('p code').innerText();
    const [field, value] = filter.split(' = ');
    const headings = await guide.locator('th').allTextContents();
    const rows = await guide.locator('tbody tr').evaluateAll((records) =>
      records.map((row) => Array.from(row.cells, (cell) => cell.textContent)));
    expect(rows).toEqual([['Alderlock', '180'], ['Stonebell Crossing', '150'], ['Maplewell', '170']]);
    expect(headings).toEqual(id.startsWith('zh') ? ['城市', '/预算/总额'] : ['city', '/budget/total']);
    await button(page, tr('Try an example', '试用样例')).click();
    const reader = page.locator('.visual-reader');
    const rail = reader.getByRole('complementary', { name: tr('File navigation', '文件导航'), exact: true });
    await button(rail, tr('Filter', '筛选')).click();
    const filters = dialog(page, tr('Filter what you see', '筛选内容'));
    await filters.getByLabel(tr('Field', '字段'), { exact: true }).fill(field);
    await filters.getByLabel(tr('Condition', '条件'), { exact: true }).selectOption('equals');
    await filters.getByRole('textbox', { name: tr('Value', '值'), exact: true }).fill(value);
    await button(filters, tr('Apply filters', '应用筛选')).click();
    for (const format of ['csv', 'xlsx']) {
      await readerAction(reader, tr, 'Download another format', '下载其他格式');
      const output = dialog(page, tr('Download another format', '下载其他格式'));
      await expect(output.getByLabel(tr('Scope', '处理范围'), { exact: true })).toHaveValue('results');
      await output.getByLabel(tr('File format', '文件格式'), { exact: true }).selectOption(format);
      await output.getByLabel(tr('Columns · One field per line, or leave empty', '列路径 · 每行一列，留空自动选择'),
        { exact: true }).fill(headings.join('\n'));
      const [download] = await Promise.all([
        page.waitForEvent('download'), button(output, tr('Create download', '生成并下载')).click(),
      ]);
      const path = testInfo.outputPath('example.' + format);
      await download.saveAs(path);
      const bytes = await readFile(path);
      if (format === 'csv') {
        expect(bytes.toString('utf8')).toBe('\uFEFF' + [headings, ...rows].map((row) => row.join(',') + '\r\n').join(''));
      } else {
        const workbook = await ExcelBook.open(new File([bytes], 'example.xlsx'));
        try {
          const sheet = await workbook.load(0);
          expect(sheet.height).toBe(rows.length + 1);
          const values = Array.from(sheet.rows.values(), (cells) => cells.map(({ raw }) => String(raw)));
          expect(values).toEqual([headings, ...rows]);
        } finally { await workbook.reader.close(); }
      }
    }
  });
}

test('opens the homepage PDF example in the editor and keeps ordinary PDF reading entries', async ({ page }) => {
  test.setTimeout(65_000);
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await page.goto(toolUrl(null));
  await page.locator('.sample-options summary').click();
  await page.locator('.example-menu').getByRole('button', { name: /^Field notes/u }).click();
  await expect(editor).toBeVisible({ timeout: 30_000 });

  await page.goto(toolUrl(null));
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'ordinary.pdf', mimeType: 'application/pdf', buffer: await pdfSample(),
  });
  await expect(button(page, 'Edit PDF')).toBeVisible();
  await expect(editor).toHaveCount(0);

  await page.goto(toolUrl('pdf-viewer'));
  await button(page, 'Try an example').click();
  await expect(button(page, 'Edit PDF')).toBeVisible();
  await expect(editor).toHaveCount(0);
});

test('continues PDF Editor when a second PDF is chosen from Open file', async ({ page }) => {
  test.setTimeout(65_000);
  const buffer = await pdfSample();
  await openPdfTool(page, 'pdf-editor', buffer);
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  await chooser.setFiles({ name: 'next-review.pdf', mimeType: 'application/pdf', buffer });
  await expect(page.getByRole('heading', { name: 'next-review', exact: true })).toBeVisible();
  await expect(editor).toBeVisible({ timeout: 30_000 });
});

for (const { tool, label, chinese, role } of [
  { tool: 'edit-pdf-text', label: 'Replace text on the page', chinese: '替换页面上的文字', role: 'region' },
  { tool: 'batch-replace-pdf-text', label: 'Find and replace across pages', chinese: '跨页查找与替换', role: 'dialog' },
]) {
  test('keeps the ' + tool + ' action when opening a PDF after its localized example', async ({ browser, baseURL }) => {
    test.setTimeout(65_000);
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 800 }, hasTouch: true });
    try {
      const page = await context.newPage();
      const tr = textFor('ar');
      const panel = page.getByRole(role, { name: tr(label, chinese), exact: true });
      await page.goto(toolUrl(tool, 'ar'));
      await button(page, tr('Try an example', '试用示例')).tap();
      await expect(panel).toBeVisible();
      if (role === 'dialog') await button(panel, tr('Close dialog', '关闭对话框')).tap();

      const [picker] = await Promise.all([
        page.waitForEvent('filechooser'), button(page, tr('Open file', '打开文件')).tap(),
      ]);
      await picker.setFiles({ name: 'Follow-up proof.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await originalTextPdf()) });
      await expect(page.getByRole('heading', { name: 'Follow-up proof', exact: true, includeHidden: true })).toBeVisible();
      await expect(panel).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    } finally { await context.close(); }
  });
}

test('shows localized recovery after an invalid first PDF and reopens the native picker', async ({ page }) => {
  await page.goto(toolUrl('pdf-viewer', 'zh'));
  const [first] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择 PDF').click()]);
  await first.setFiles({ name: '改名的文本.pdf', mimeType: 'text/plain', buffer: Buffer.from('This is a dispatch note.') });
  const recovery = page.getByRole('main').getByRole('complementary', { name: '文件打开失败', exact: true });
  await expect(recovery.getByRole('alert')).toContainText('该文件不是完整有效的 PDF。请选择其他 PDF。');
  await expect(recovery.locator('bdi')).toHaveText('改名的文本.pdf');
  const detail = recovery.locator('details p');
  await expect(detail).not.toBeVisible();
  await recovery.getByText('技术详情', { exact: true }).click();
  await expect(detail).toBeVisible();
  await expect(detail).toHaveText('Invalid PDF structure.');

  const replacement = await PDFDocument.create();
  replacement.addPage();
  const [next] = await Promise.all([page.waitForEvent('filechooser'), button(recovery, '选择 PDF').click()]);
  await next.setFiles({ name: 'Dispatch.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await replacement.save()) });
  await expect(page.getByRole('heading', { name: 'Dispatch', exact: true })).toBeVisible();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await expect(recovery).toHaveCount(0);
});

test('keeps the current PDF visible and opens a complete replacement from the recovery notice', async ({ page }) => {
  test.setTimeout(65_000);
  await openPdfTool(page, 'pdf-viewer');
  const heading = page.getByRole('heading', { name: 'local-sample', exact: true });
  await expect(heading).toBeVisible();
  const choose = async (trigger, buffer) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
    await picker.setFiles({ name: 'local-sample.pdf', mimeType: 'application/pdf', buffer });
  };
  await choose(button(page, 'Open file'), Buffer.from('%PDF-1.7\n1 0 obj\n<<'));
  const recovery = page.getByRole('complementary', { name: 'Could not open file', exact: true });
  await expect(recovery.getByRole('alert')).toContainText('The previous PDF is still open.');
  await expect(recovery.locator('bdi')).toHaveText('local-sample.pdf');
  await expect(heading).toBeVisible();
  await recovery.getByText('Technical details', { exact: true }).click();
  await expect(recovery.locator('details p')).toHaveText('Invalid PDF structure.');

  const replacement = await PDFDocument.create();
  replacement.addPage();
  await choose(button(recovery, 'Choose PDF'), Buffer.from(await replacement.save()));
  await expect(recovery).toHaveCount(0);
  await expect(heading).toBeVisible();
});

test('downloads a native two-sheet Excel example after editing both sheets', async ({ page }) => {
  test.setTimeout(65_000);
  await page.goto(toolUrl('excel-viewer'));
  await button(page, 'Try an example').click();
  const cell = page.locator('[data-cell="B2"]');
  for (const { sheet, original, edited } of [
    { sheet: 'Inventory', original: '12', edited: '29' },
    { sheet: 'Restocks', original: '4', edited: '7' },
  ]) {
    await button(page, sheet).click();
    await expect(cell).toHaveText(original);
    await cell.dblclick();
    await page.getByLabel('Cell value').fill(edited);
    await button(page, 'Apply cell edit').click();
    await expect(cell).toHaveText(edited);
  }
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(download.suggestedFilename()).toBe('inventory-demo.edited.xlsx');
  const { book } = await Workbook.open(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(book.sheets.map(({ name }) => name)).toEqual(['Inventory', 'Restocks']);
  expect(book.value({ row: 1, col: 1 }).cell).toMatchObject({ type: 'n', raw: '29' });
  expect(book.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 's', raw: '00017' });
  await book.select({ index: 1 });
  expect(book.value({ row: 1, col: 1 }).cell).toMatchObject({ type: 'n', raw: '7' });
});

test('extracts and downloads the PDF to Excel stock-table example', async ({ page }) => {
  test.setTimeout(65_000);
  await page.goto(toolUrl('pdf-to-excel'));
  await button(page, 'Try an example').click();
  const table = dialog(page, 'PDF to Excel');
  await expect(table.getByText('stock-table.pdf')).toBeVisible({ timeout: 30_000 });
  const recognition = table.getByRole('combobox', { name: 'Recognition language', exact: true });
  await expect(recognition).toHaveValue('eng');
  expect(await recognition.locator('option').allTextContents()).toEqual(expect.arrayContaining([
    'English', 'Simplified Chinese + English', 'French', 'Spanish', 'Arabic', 'Japanese', 'Hindi',
  ]));
  await button(table, 'Extract and review').click();
  await expect(table.getByText('3 rows · 3 columns')).toBeVisible({ timeout: 30_000 });
  await table.getByRole('textbox', { name: 'Cell C3', exact: true }).fill('10');
  await expect(table.getByLabel('Export column A as numbers')).not.toBeChecked();
  const quantityNumbers = table.getByLabel('Export column C as numbers');
  // The stock example suggests numbers for quantities but preserves zero-padded identifiers.
  await expect(quantityNumbers).toBeChecked();
  await quantityNumbers.uncheck();
  await expect(quantityNumbers).not.toBeChecked();
  await quantityNumbers.check();

  const [download] = await Promise.all([page.waitForEvent('download'), button(table, 'Download Excel').click()]);
  expect(download.suggestedFilename()).toBe('stock-table-tables.xlsx');
  const { book } = await Workbook.open(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(book.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '00017' });
  expect(book.value({ row: 2, col: 0 }).cell).toMatchObject({ type: 's', raw: '00029' });
  expect(book.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '12' });
  expect(book.value({ row: 2, col: 2 }).cell).toMatchObject({ type: 'n', raw: '10' });
});

test('scrolls a short Arabic workbook to its second worksheet', async ({ browser, baseURL }) => {
  const { blob } = await makeExcel({ sheets: [
    { sheetName: 'Inventory', width: 1, rows: Array.from({ length: 240 }, (_, index) => [{ type: 'n', raw: String(index) }]) },
    { sheetName: 'Restocks', width: 1, rows: [[{ type: 's', raw: 'Ready on sheet two' }]] },
  ] });
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto(toolUrl('excel-viewer', 'ar'));
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'restock-audit.xlsx', mimeType: blob.type, buffer: Buffer.from(await blob.arrayBuffer()),
    });
    const secondSheet = button(page, 'Restocks');
    await expect(secondSheet).toBeAttached();
    const grid = await page.locator('.sheet-scroll').evaluate((element) => ({
      available: element.clientHeight, contents: element.scrollHeight,
    }));
    expect(grid.contents).toBeGreaterThan(grid.available);
    await page.mouse.move(160, 48);
    await page.mouse.wheel(0, 660);
    await expect(secondSheet).toBeInViewport();
    await secondSheet.tap();
    await expect(page.locator('[data-cell="A1"]')).toHaveText('Ready on sheet two');
  } finally {
    await context.close();
  }
});

test('keeps CSV and XLSX example recommendations distinct on the home and opened worksheet', async ({ page }, evidence) => {
  await page.addInitScript(() => {
    const BrowserFile = window.File;
    window.File = class extends BrowserFile {
      constructor(...args) {
        super(...args);
        if (this.name === 'inventory-demo.xlsx') window.originalInventoryExample ??= this;
      }
    };
  });
  const menu = page.locator('.sample-options');
  const entry = (name) => menu.getByRole('button').filter({ has: page.getByText(name, { exact: true }) });
  const showSamples = () => menu.locator('summary').press('Enter');
  async function checkFormats(csv, xlsx) {
    await expect(entry(csv).locator('small')).toHaveText('CSV');
    await expect(entry(xlsx).locator('small')).toHaveText('XLSX');
  }

  await page.goto(toolUrl(null, 'en'));
  await showSamples();
  await checkFormats('Stock list', 'Inventory workbook');

  await page.goto(toolUrl(null, 'fr'));
  await showSamples();
  const csv = 'Liste des stocks';
  const xlsx = 'Classeur d’inventaire';
  await checkFormats(csv, xlsx);
  await entry(csv).press('Enter');
  await expect(page.getByRole('heading', { name: 'stock-list', exact: true })).toBeVisible();
  await expect(page.locator('[data-cell="C2"]')).toHaveText('0017');
  await showSamples();
  await expect(entry(csv)).toHaveAttribute('aria-current', 'true');
  await checkFormats(csv, xlsx);
  await page.keyboard.press('Escape');
  const pending = page.waitForEvent('download');
  await button(page, textFor('fr')('Download copy')).click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.csv$/u);
  const bytes = await readFile(await download.path());
  const fixture = await samples.find(({ id }) => id === 'workbook').create('en');
  expect(bytes).toEqual(Buffer.from(await fixture.arrayBuffer()));
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('stock-list.csv'), bytes);

  await showSamples();
  await entry(xlsx).press('Enter');
  await expect(page.getByRole('heading', { name: 'inventory-demo', exact: true })).toBeVisible();
  await expect(button(page, 'Inventory')).toBeVisible();
  await expect(button(page, 'Restocks')).toBeVisible();
  await showSamples();
  await expect(entry(xlsx)).toHaveAttribute('aria-current', 'true');
  await checkFormats(csv, xlsx);
  await page.keyboard.press('Escape');
  const workbookDownload = page.waitForEvent('download');
  await button(page, textFor('fr')('Download copy')).click();
  const saved = await workbookDownload;
  expect(saved.suggestedFilename()).toMatch(/\.xlsx$/u);
  const downloadedWorkbook = await readFile(await saved.path());
  const originalWorkbook = await page.evaluate(async () => [...new Uint8Array(await window.originalInventoryExample.arrayBuffer())]);
  expect(downloadedWorkbook).toEqual(Buffer.from(originalWorkbook));
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('inventory-demo.xlsx'), downloadedWorkbook);
});

test('retries the named workbook example after its initial load fails', async ({ page }) => {
  const codec = /\/ooxml(?:-[\w-]+)?\.js(?:\?.*)?$/u;
  await page.goto(toolUrl(null));
  const requests = [];
  page.on('request', (request) => { if (codec.test(request.url())) requests.push(request.url()); });
  await page.route(codec, (route) => route.abort('connectionreset'), { times: 1 });
  const menu = page.locator('.home-hero .sample-options');
  const summary = menu.locator('summary');
  await summary.press('Enter');
  await menu.getByRole('button', { name: /^Inventory workbook/u }).press('Enter');
  const failure = page.getByRole('complementary', { name: 'Could not open file', exact: true });
  await expect(failure.getByRole('alert')).toHaveText('Could not open the example Inventory workbook.');
  await expect(summary).toBeFocused();
  expect(requests).toHaveLength(1);

  await page.keyboard.press('Tab');
  await expect(button(failure, 'Retry')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'inventory-demo', exact: true })).toBeVisible();
  await expect(button(page, 'Inventory')).toBeVisible();
  await expect(failure).toHaveCount(0);
  expect(requests.length).toBeGreaterThan(1);
});

for (const { action, replacement, heading } of [
  { action: 'choosing another file', replacement: 'replacement', heading: 'replacement' },
  { action: 'closing the file', replacement: null, heading: copies.get('en').directory.heading },
]) {
  test('discards a pending workbook example after ' + action, async ({ page }) => {
    const codec = /\/ooxml(?:-[\w-]+)?\.js(?:\?.*)?$/u;
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.addInitScript(() => {
      const NativeFile = window.File;
      window.File = class extends NativeFile {
        constructor(parts, name, options) {
          super(parts, name, options);
          if (name === 'inventory-demo.xlsx') window.sampleFileGenerated = true;
        }
      };
    });
    await page.goto(toolUrl(null));
    const input = page.getByLabel('Choose a local file', { exact: true });
    const open = (name) => input.setInputFiles({ name: name + '.json', mimeType: 'application/json', buffer: Buffer.from('{"text":"kept"}') });
    const examples = page.locator('.home-hero .sample-options');
    await examples.locator('summary').click();
    await examples.getByRole('button', { name: /^Mint journal/u }).click();
    await expect(page.getByRole('heading', { name: 'mint-journal', exact: true })).toBeVisible();
    await page.route(codec, async (route) => {
      ready.resolve();
      await release.promise;
      await route.continue();
    });
    try {
      await page.locator('.sample-options summary').click();
      await page.locator('.example-menu').getByRole('button', { name: /^Inventory workbook/u }).click();
      await ready.promise;
      if (replacement) await open(replacement);
      else await button(page, 'Close file').click();
      const expected = page.getByRole('heading', { name: heading, exact: true });
      await expect(expected).toBeVisible();
      release.resolve();
      await page.waitForFunction(() => window.sampleFileGenerated);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(expected).toBeVisible();
      await expect(page.getByRole('heading', { name: 'inventory-demo', exact: true })).toHaveCount(0);
      await expect(page.getByText('inventory-demo.xlsx', { exact: true })).toHaveCount(0);
    } finally {
      release.resolve();
    }
  });
}

test('the MCP outline follows the current platform and copies setup text on desktop and mobile', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-write', 'clipboard-read'], { origin: new URL(baseURL).origin });
  await page.goto('./latex-mcp/');
  const outline = page.locator('.mcp-outline');
  expect((await outline.boundingBox()).x).toBeLessThan((await page.locator('.mcp-guide').boundingBox()).x);
  await page.getByRole('button', { name: 'Copy URL' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://api.fellowera.com/mcp');
  await outline.locator('a[href="#cursor"]').click();
  await expect(outline.locator('a[aria-current]')).toHaveAttribute('href', '#cursor');
  await page.locator('#cursor button').click();
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText())).mcpServers.fellowera.url)
    .toBe('https://api.fellowera.com/mcp');
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto('./latex-mcp/#connect');
  const toggle = outline.locator('button');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await outline.locator('a[href="#mistral"]').click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toContainText('Mistral');
  await expect(page.locator('#mistral h3')).toBeInViewport();
  await page.locator('#mistral a[href="#connect"]').click();
  await expect(page.locator('#connect')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await page.goto('./latex-mcp/#verify-client');
  await page.locator('.endpoint button').last().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Use FellowEra .+changes\.$/u);
  await expectHorizontalFit(page, '.mcp-guide, .copyable, .client, .mcp-outline');
});

test.describe('public tool discovery without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('publishes the same public site identity at the root and English alias', async ({ request, baseURL }) => {
    const site = process.env.STRATA_SITE_URL?.trim();
    test.skip(process.env.STRATA_PUBLIC_RELEASE !== '1' || !site || new URL(site).pathname !== '/',
      'Requires a root-hosted public build.');
    const source = async (path) => {
      const response = await request.get(new URL(path, baseURL).href);
      expect(response.ok()).toBe(true);
      return response.text();
    };
    const [root, alias, localized, task] = await Promise.all([
      source('./'), source('./en.html'), source(toolUrl(null, 'ar')), source(toolUrl('json-viewer')),
    ]);
    expect(root).toBe(alias);
    const website = [...root.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/gu)];
    expect(website).toHaveLength(1);
    const url = new URL(site).href;
    expect(JSON.parse(website[0][1])).toEqual({
      '@context': 'https://schema.org', '@type': 'WebSite', '@id': url + '#website', name: siteBrand,
      alternateName: siteName, url, inLanguage: webLocales.map(({ tag }) => tag),
      ...(apexPublicRelease && {
        publisher: {
          '@type': 'Organization', '@id': url + '#publisher', name: siteBrand, url,
          logo: new URL('favicon.svg', url).href, sameAs: ['https://github.com/Huanz86251/fellowera'],
        },
      }),
    });
    expect(localized).not.toContain('application/ld+json');
    if (new URL(site).href === 'https://fellowera.com/') {
      expect(task).toContain('application/ld+json');
      const latex = await source('./latex/');
      expect(latex).toContain(new URL('./latex/#application', site).href);
      const locale = webLocale('fr');
      const href = toolUrl('pdf-viewer', locale.id);
      const pdf = await source(href);
      const script = [...pdf.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/gu)];
      expect(script).toHaveLength(1);
      const [app, breadcrumb] = JSON.parse(script[0][1])['@graph'];
      expect(app).toMatchObject({ '@type': 'WebApplication', inLanguage: 'fr', url: new URL(href, site).href,
        name: copies.get(locale.id).tools['pdf-viewer'][0], offers: { price: 0 } });
      expect(breadcrumb.itemListElement[0]).toMatchObject({ position: 1, item: new URL(toolUrl(null, locale.id), site).href });
      expect(breadcrumb.itemListElement[1]).toMatchObject({ position: 2, item: app.url, name: app.name });
    }
  });

  test('shows LaTeX instructions and a return link when scripts are disabled', async ({ page, baseURL, request }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    if (apexPublicRelease) {
      const sources = await Promise.all([
        './latex/', './latex/index.html', './latex/?lang=en', './latex/?lang=zh',
      ].map(async (path) => {
        const response = await request.get(new URL(path, baseURL).href);
        expect(response.ok()).toBe(true);
        return response.text();
      }));
      for (const source of sources.slice(1)) expect(source).toBe(sources[0]);
      await page.goto('./latex/?lang=en');
      const english = publicLatexCopy('en', latexEntryOptions);
      const entry = page.getByRole('main', { name: english.heading });
      await expect(entry.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expectPageMetadata(page, 'latex-editor', 'en');
      await expectGuideArticle(page, 'latex-editor');
      await expect(entry.locator('p[lang^="zh"]')).toHaveCount(0);
      await expect(entry.getByText(english.access, { exact: true })).toBeVisible();
      const englishGuide = copies.get('en').tools['latex-zip-to-pdf'][0];
      await expect(entry.locator(':scope > nav').getByRole('link', { name: englishGuide, exact: true }))
        .toHaveAttribute('href', '../latex-zip-to-pdf-en.html');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://fellowera.com/latex/');
      const localized = entry.locator('div[data-nosnippet]');
      await expect(localized.getByText('Simplified Chinese resources', { exact: true })).toHaveCount(0);
      await localized.locator('summary').press('Enter');
      const chineseLocale = webLocale('zh');
      await localized.getByRole('link', { name: chineseLocale.name, exact: true }).press('Enter');
      await expect(page).toHaveURL(new URL(publicLatexPath('zh'), baseURL).href);
      await expect(page.locator('#latex-quick-guide')).toHaveAttribute('data-language', 'zh');
      await expect(page.locator('#latex-quick-guide code')).toContainText('The mean is');
      const chineseGuide = copies.get('zh').tools['latex-zip-to-pdf'][0];
      const chinese = page.getByRole('link', { name: chineseGuide, exact: true });
      await chinese.press('Enter');
      await expect(page).toHaveURL(new URL(toolUrl('latex-zip-to-pdf', 'zh'), baseURL).href);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(chineseGuide);
      await page.goto('./latex/?lang=ja&view=projects');
      const chooser = localized.locator('details').filter({ hasText: 'Choose language' });
      await expect(chooser).not.toHaveAttribute('open', '');
      await chooser.locator('summary').press('Enter');
      await expect(chooser).toHaveAttribute('open', '');
      await expect(chooser.getByRole('link')).toHaveCount(webLocales.length - 1);
      for (const locale of webLocales.filter(({ id }) => id !== 'en')) {
        const link = chooser.getByRole('link', { name: locale.name, exact: true });
        await expect(link).toHaveAttribute('href', '../' + publicLatexPath(locale.id));
        await expect(link).toHaveAttribute('lang', locale.tag);
        await expect(link).toHaveAttribute('hreflang', locale.searchTag);
        await expect(link).toHaveAttribute('dir', locale.dir);
      }
      const japanese = webLocales.find(({ id }) => id === 'ja');
      await chooser.getByRole('link', { name: japanese.name, exact: true }).press('Enter');
      await expect(page).toHaveURL(new URL(publicLatexPath(japanese.id), baseURL).href);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(publicLatexCopy(japanese.id).heading);
      return;
    }
    await page.goto(toolUrl(null, 'pt-br'));
    const compact = page.locator('.topbar .discovery-compact-nav');
    await compact.locator('summary').press('Enter');
    await expect(compact.locator('a[href="./latex/?lang=pt-br"]')).toBeVisible();
    await page.goto(toolUrl(null));
    await compact.locator('summary').press('Enter');
    const [latex] = await Promise.all([page.waitForEvent('popup'),
      page.getByRole('link', { name: 'LaTeX workbench', exact: true }).press('Enter')]);
    await expect(latex).toHaveURL(new URL('./latex/?lang=en', baseURL).href);
    await expect(latex).toHaveTitle('LaTeX Workbench | FellowEra');
    const site = process.env.STRATA_SITE_URL?.trim();
    if (site) {
      const canonical = new URL('./latex/', site.endsWith('/') ? site : site + '/').href;
      await expect(latex.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
      const sitemap = await request.get(new URL('./sitemap.xml', baseURL).href);
      expect(sitemap.ok()).toBe(true);
      const locations = (await sitemap.text()).match(/<loc>[^<]+<\/loc>/gu);
      expect(locations?.filter((location) => location === '<loc>' + canonical + '</loc>')).toHaveLength(1);
    }
    const entry = latex.getByRole('main', { name: 'FellowEra LaTeX Workbench' });
    await expect(entry.getByRole('heading', { level: 1 })).toHaveText('FellowEra LaTeX Workbench');
    await expect(entry.locator('p[lang="en"]').first()).toContainText('Open a self-contained .tex file or a ZIP with multiple project files');
    await expect(entry.locator('p[lang^="zh"]')).toHaveCount(0);
    await expect(latex.locator('meta[name="description"]')).toHaveAttribute('content', /Open a \.tex file or LaTeX project ZIP/u);
    await expect(entry.locator('p[lang="en"]')).toContainText(['in your browser.', 'pdfpages', 'JavaScript is required']);
    const instruction = entry.locator('noscript p');
    await expect(instruction).toHaveText('JavaScript is required to open the workbench.');
    await expect(instruction).toBeVisible();
    await expect(instruction).toHaveAttribute('lang', 'en');
    await entry.getByText('Simplified Chinese resources', { exact: true }).press('Enter');
    await expect(entry.getByRole('link', { name: 'LaTeX templates', exact: true })).toHaveAttribute('href', '../latex-templates-en.html');
    await expect(entry.getByRole('link', { name: 'LaTeX 模板', exact: true })).toHaveAttribute('href', '../latex-templates.html');
    await expect(entry.getByRole('link', { name: 'Import a Word manuscript into LaTeX', exact: true })).toHaveAttribute('href', '../latex-word-import-en.html');
    await expect(entry.getByRole('link', { name: '将 Word 稿件导入 LaTeX', exact: true })).toHaveAttribute('href', '../latex-word-import.html');
    await expect(entry.getByRole('link', { name: copies.get('en').tools['latex-zip-to-pdf'][0], exact: true }))
      .toHaveAttribute('href', '../latex-zip-to-pdf-en.html');
    await expect(entry.getByRole('link', { name: copies.get('zh').tools['latex-zip-to-pdf'][0], exact: true }))
      .toHaveAttribute('href', '../latex-zip-to-pdf.html');
    await expect(entry.getByRole('link', { name: 'LaTeX citations and bibliography', exact: true })).toHaveAttribute('href', '../latex-citations-en.html');
    await expect(entry.getByRole('link', { name: 'LaTeX 引用与参考文献', exact: true })).toHaveAttribute('href', '../latex-citations.html');
    await expect(entry.getByRole('link', { name: 'Add a PDF appendix', exact: true })).toHaveAttribute('href', '../latex-pdf-appendix-en.html');
    await expect(entry.getByRole('link', { name: '插入 PDF 附录', exact: true })).toHaveAttribute('href', '../latex-pdf-appendix.html');
    await expect(entry.getByRole('link', { name: '全部工具' })).toHaveAttribute('href', '../zh.html');
    const returnLink = entry.getByRole('link', { name: 'All tools in English' });
    await expect(returnLink).toHaveAttribute('href', '../');
    expect((await returnLink.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expectHorizontalFit(latex, '.latex-entry, .latex-entry a');
    await returnLink.press('Enter');
    await expect(latex).toHaveURL(new URL(toolUrl(null), baseURL).href);
    await expect(latex.getByRole('heading', { name: copies.get('en').directory.heading })).toBeVisible();
  });

  const guides = [
    { tool: 'latex-templates', name: 'template', query: '&view=templates',
      action: ['Browse LaTeX templates', '浏览 LaTeX 模板'], requiredRelated: ['latex-citations', 'latex-pdf-appendix', 'pdf-viewer', 'latex-word-import'] },
    { tool: 'latex-word-import', name: 'Word import', query: '',
      action: ['Open LaTeX workbench', '打开 LaTeX 工作台'], requiredRelated: ['latex-templates'] },
    { tool: 'latex-zip-to-pdf', name: 'ZIP to PDF', query: '&view=projects',
      action: ['Open LaTeX workbench', '打开 LaTeX 工作台'], requiredRelated: ['latex-templates', 'latex-citations'] },
    { tool: 'latex-citations', name: 'citation', query: '',
      action: ['Open LaTeX workbench', '打开 LaTeX 工作台'], requiredRelated: ['latex-templates'] },
    { tool: 'latex-pdf-appendix', name: 'PDF appendix', query: '',
      action: ['Open LaTeX workbench', '打开 LaTeX 工作台'], requiredRelated: ['latex-templates'],
      commands: ['\\usepackage{pdfpages}', '\\includepdf[pages={2,1}]{appendix.pdf}'] },
  ];
  for (const { tool, name, query, action, requiredRelated, commands = [] } of guides) {
    test(`links localized LaTeX ${name} guides to the workbench with scripts disabled`, async ({ page, request, baseURL }) => {
      const site = process.env.STRATA_SITE_URL?.trim();
      const siteBase = site && (site.endsWith('/') ? site : site + '/');
      await page.setViewportSize({ width: 320, height: 640 });
      for (const language of ['en', 'zh-hant', 'ar']) {
        const copy = copies.get(language);
        const locale = webLocales.find(({ id }) => id === language);
        const [title, , ...steps] = copy.tools[tool];
        const href = toolUrl(tool, language);
        const target = workbenchHref(language, query);
        await page.goto(toolUrl(null, language));
        const group = page.locator(`section[aria-labelledby="${toolGroupHeadingId('latex')}"]`);
        await expect(group.getByRole('heading')).toHaveText(copy.groups.latex);
        const guide = group.getByRole('link', { name: title, exact: true });
        await expect(guide).toHaveAttribute('href', href);
        await guide.press('Enter');
        await expect(page).toHaveURL(new URL(href, baseURL).href);
        await expect(page.locator('html')).toHaveAttribute('lang', locale.tag);
        await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
        await expectPageMetadata(page, tool, language);
        if (publicGuide(tool, language)) await expectGuideArticle(page, tool, language);
        else await expect(page.locator('#tool-guide')).toHaveCount(0);
        const tr = textFor(language);
        await expect(page.locator('.tool-instructions li')).toHaveText(steps.map(step => expectedLatexStep(tool, step, tr)));
        if (tool === 'latex-zip-to-pdf') await expect(page.locator('.tool-instructions li').nth(2)).toBeVisible();
        for (const command of commands) {
          const code = page.locator('.tool-instructions bdi[dir="ltr"] > code').filter({ hasText: command });
          await expect(code).toHaveText(command);
          await expect(code).toBeVisible();
        }
        await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');
        await expect(page.locator('.tool-back')).toHaveAttribute('href', toolUrl(null, language) + '#tool-directory-title');
        const cta = page.locator('.tool-page-actions').getByRole('link', { name: textFor(language)(...action), exact: true });
        await expect(cta).toBeVisible();
        await expect(cta).toHaveAttribute('href', target);
        for (const related of new Set([...requiredRelated, ...toolPages[tool].related])) {
          await expect(page.locator('.tool-related').getByRole('link', { name: copy.tools[related][0], exact: true }))
            .toHaveAttribute('href', toolUrl(related, language));
        }
        if (siteBase) {
          await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new URL(href, siteBase).href);
          const alternates = await page.locator('link[rel="alternate"][hreflang]').evaluateAll((links) =>
            links.map((link) => [link.getAttribute('hreflang'), link.href]));
          expect(alternates).toEqual(expectedAlternates(tool, language, siteBase));
        }
        if (!apexPublicRelease) {
          await cta.press('Enter');
          await expect(page).toHaveURL(new URL(target, baseURL).href);
          await expect(page.getByRole('main', { name: 'FellowEra LaTeX Workbench' })).toBeVisible();
        }
      }
      if (siteBase) {
        const response = await request.get(new URL('./sitemap.xml', baseURL).href);
        expect(response.ok()).toBe(true);
        const locations = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, url]) => url);
        const guideUrl = new RegExp('/' + tool + '(?:-[^/]+)?\\.html$', 'u');
        expect(locations.filter((url) => guideUrl.test(url)).sort()).toEqual(
          webLocales.filter(({ id }) => indexable(tool, id))
            .map(({ id }) => new URL(canonicalToolHref(tool, id), siteBase).href).sort());
        const workbench = new URL('./latex/', siteBase);
        expect(locations.filter((url) => new URL(url).pathname === workbench.pathname)).toEqual([workbench.href]);
      }
    });
  }

  test('finds client-specific MCP steps and checks access without scripts', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto('./latex-mcp/');
    const apps = page.getByRole('navigation', { name: 'Choose your app' });
    const clients = ['claude', 'chatgpt', 'grok', 'mistral', 'perplexity', 'claude-code', 'codex',
      'vscode', 'cursor', 'gemini', 'windsurf', 'antigravity', 'grok-build', 'other'];
    await expect(apps.getByRole('link')).toHaveCount(clients.length);
    for (const client of clients) {
      await apps.locator('a[href="#' + client + '"]').press('Enter');
      await expect(page).toHaveURL(new URL('latex-mcp/#' + client, baseURL).href);
      const section = page.locator('section#' + client);
      await expect(section.locator('h3')).toBeInViewport();
      await expect(section.locator('a[href="#verify-client"]:visible')).toBeVisible();
      await expectHorizontalFit(page, '.mcp-guide, .client-picker, .client, .mcp-guide pre');
      await section.locator('a[href="#connect"]').press('Enter');
      await expect(page.locator('#connect')).toBeInViewport();
    }
    await expect(page.locator('#claude')).toContainText('Search for FellowEra');
    await expect(page.locator('#chatgpt')).toContainText('Add custom MCP server');
    for (const [id, urlKey, variable] of [['cursor', 'url', 'env:FELLOWERA_MCP_TOKEN'], ['gemini', 'httpUrl', 'FELLOWERA_MCP_TOKEN'],
      ['windsurf', 'serverUrl', 'env:FELLOWERA_MCP_TOKEN']]) {
      const config = JSON.parse(await page.locator('#' + id + ' pre code').textContent());
      expect(config.mcpServers.fellowera[urlKey]).toBe('https://api.fellowera.com/mcp');
      expect(config.mcpServers.fellowera.headers.Authorization).toBe('Bearer ${' + variable + '}');
    }
    const broken = await page.locator('a[href^="#"]').evaluateAll(links =>
      links.map(a => a.hash).filter(hash => !document.getElementById(hash.slice(1))));
    expect(broken).toEqual([]);
  });

  test('the user guide shares its chapter index with MCP without scripts', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 760 });
    await page.goto('./support/');
    const chapters = page.getByRole('navigation', { name: 'User guide chapters' });
    await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
    await expectHorizontalFit(page, '.manual-layout, .manual-chapters, article');
    await chapters.getByRole('link', { name: 'Connect an AI app (MCP)' }).click();
    await expect(page.locator('#connect')).toBeInViewport();
    await page.locator('.all-chapters summary').click();
    await chapters.getByRole('link', { name: 'Excel and CSV' }).click();
    await expect(page.locator('#spreadsheets')).toBeInViewport();
  });

  test('the sample spreadsheet link opens a usable exercise without scripts', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 760 });
    await page.goto('./support/');
    await page.getByRole('link', { name: 'sample spreadsheet', exact: true }).click();
    const section = page.locator('#example');
    await expect(section).toBeInViewport();
    const download = page.waitForEvent('download');
    await section.getByRole('link', { name: 'Download the sample CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('leading-zeros.csv');
    const csv = await readFile(await file.path(), 'utf8');
    expect(csv.trimEnd()).toBe(await section.locator('pre code').textContent());
    expect(csv).toContain('0017,');
  });

  test('reads the LaTeX MCP walkthrough and sample without scripts', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto('./support/#connect');
    await page.getByRole('link', { name: 'FellowEra LaTeX MCP guide' }).press('Enter');
    await expect(page).toHaveURL(new URL('latex-mcp/', baseURL).href);
    await expect(page.locator('video[controls] source')).toHaveAttribute('src', '../media/fellowera-latex-mcp.mp4');
    await expect(page.locator('track[kind="captions"][srclang="en"]')).toHaveAttribute('src', '../media/fellowera-latex-mcp.en.vtt');
    const sample = page.locator('article details').filter({
      has: page.getByText('Show the sample source for main.tex', { exact: true }),
    });
    await sample.locator('summary').press('Enter');
    const code = sample.locator('pre code');
    await expect(code).toBeVisible();
    const source = (await code.textContent()).split('\n');
    expect(source[5]).toContain('18 days for group A and 15 days for group B');
    expect(source[6]).toBe('The change was large.');
    await expect(page.locator('article > blockquote')).toHaveCount(5);
    const secondOpinion = page.locator('article details').filter({
      has: page.getByText('Get a second opinion on the proposed sentence', { exact: true }),
    });
    await secondOpinion.locator('summary').press('Enter');
    await expect(secondOpinion.locator('blockquote')).toBeVisible();
    await expect(secondOpinion.locator('blockquote')).toContainText('get_task');
    await page.locator('.index a[href="#tools"]').press('Enter');
    await expect(page.locator('h2#tools')).toBeInViewport();
    await page.locator('#tools ~ details summary').first().press('Enter');
    await expect(page.locator('#tools ~ details[open]').first()).toBeVisible();
    expect(await page.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('reaches the bookmark split instructions from the same-language PDF viewer without scripts', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 360, height: 820 });
    for (const locale of ['en', 'zh-hant', 'es-ar']) {
      const tr = textFor(locale);
      const mode = tr('By top-level bookmarks', '按顶层书签');
      const splitTitle = copies.get(locale).tools['split-pdf'][0];
      const target = toolUrl('split-pdf', locale) + '#' + splitBookmarkSectionId;
      await page.goto(toolUrl('pdf-viewer', locale));
      const link = page.locator('.tool-related').getByRole('link', { name: splitTitle, exact: true });
      await expect(link).toHaveAttribute('href', target);
      await link.press('Enter');
      await expect(page).toHaveURL(new URL(target, baseURL).href);
      const guide = page.getByRole('region', { name: mode, exact: true });
      const heading = guide.getByRole('heading', { name: mode, level: 3 });
      await expect(heading).toHaveAttribute('id', splitBookmarkSectionId);
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(guide).toContainText(tr('Opening pages', '前置页'));
      await expect(guide).toContainText(tr('A top-level bookmark after the first page is needed to split here.',
        '需要一个指向首页之后的顶层书签才能拆分。'));
      await expectHorizontalFit(page, '.tool-instructions, .tool-bookmark-split');
    }
  });

  test('reaches the localized Excel and CSV PDF range guides without scripts', async ({ page, baseURL }) => {
    const fragment = '#' + excelRangePdfSectionId;
    for (const [id, language] of [['excel-viewer', 'en'], ['excel-viewer', 'ja'],
      ['excel-viewer', 'tr'], ['excel-viewer', 'ar'], ['csv-viewer', 'fr'], ['csv-viewer', 'ja'],
      ['csv-viewer', 'pl'], ['csv-viewer', 'ar']]) {
      await page.setViewportSize(id === 'excel-viewer' ? { width: 320, height: 760 } : { width: 1440, height: 900 });
      const tr = textFor(language);
      const copy = copies.get(language);
      const href = toolUrl(id, language);
      const title = tr('Export a cell range as PDF', '将单元格范围导出为 PDF');
      await page.goto(toolUrl(null, language));
      const worksheetTools = page.locator(`section[aria-labelledby="${toolGroupHeadingId('worksheet')}"]`);
      await worksheetTools.getByRole('link', { name: copy.tools[id][0], exact: true }).press('Enter');
      await expect(page).toHaveURL(new URL(href, baseURL).href);
      const link = page.locator('.tool-instructions ol').getByRole('link', { name: title, exact: true });
      await expect(link).toHaveText('PDF');
      await expect(link).toHaveAttribute('href', fragment);
      await link.press('Enter');
      await expect(page).toHaveURL(new URL(href + fragment, baseURL).href);
      const guide = page.getByRole('region', { name: title, exact: true });
      await expect(guide.getByRole('heading', { level: 3, name: title })).toBeInViewport({ ratio: 1 });
      await expect(guide.getByText(tr('Choose the worksheet.', '选择要导出的工作表。'), { exact: true }))
        .toHaveCount(id === 'excel-viewer' ? 1 : 0);
      for (const label of ['B2:C3', tr('Export table', '导出表格'), tr('Cell range', '指定单元格范围'),
        tr('Range address', '范围地址'), tr('Download export', '下载导出文件'), tr('Current view', '当前视图'),
        tr('Entire sheet', '完整工作表')]) {
        await expect(guide).toContainText(label);
      }
      await expectHorizontalFit(page, '.tool-instructions, .tool-excel-pdf-range');
    }
  });

  test('explains how to crop PDF pages and find permanent redaction without scripts', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    for (const [language, direction] of [['en', 'ltr'], ['fr', 'ltr'], ['ar', 'rtl']]) {
      const copy = copies.get(language);
      const [title, , ...steps] = copy.tools['pdf-editor'];
      const redactTitle = copy.tools['redact-pdf'][0];
      await page.goto(toolUrl('pdf-editor', language));
      await expect(page.locator('html')).toHaveAttribute('dir', direction);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      const instructions = page.locator('.tool-instructions > ol > li');
      await expect(instructions).toHaveText(steps);
      await expect(instructions.nth(3)).toBeVisible();
      await expect(page.locator('.tool-instructions .tool-walkthrough li')).toHaveText(pdfStart[language].steps);
      await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');
      const redact = page.locator('.tool-related').getByRole('link', { name: redactTitle, exact: true });
      const target = toolUrl('redact-pdf', language);
      await expect(redact).toHaveAttribute('href', target);
      await redact.press('Enter');
      await expect(page).toHaveURL(new URL(target, baseURL).href);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(redactTitle);
    }
  });

  test('serves the localized directory, task HTML and crawl files over HTTP', async ({ page, request, baseURL }) => {
    // Include every locale, even pages outside the sitemap. Allow time for
    // the directory checks, individual HTTP requests and trace recording per locale.
    test.setTimeout(webLocales.length * 30_000);
    const site = process.env.STRATA_SITE_URL;
    const documents = [null, ...Object.keys(toolPages)];
    const canonicals = new Set();
    const indexed = new Set();
    const homepage = await request.get(new URL('./', baseURL).href, { headers: { 'Accept-Language': 'zh-CN' } });
    expect(homepage.ok()).toBe(true);
    const homepageHtml = await homepage.text();
    expect(homepageHtml).toContain('<html lang="en" dir="ltr">');
    const legacyEnglish = await request.get(new URL('./en.html', baseURL).href);
    expect(legacyEnglish.ok()).toBe(true);
    expect(await legacyEnglish.text()).toBe(homepageHtml);
    const literalScopes = [...structuredDialogSources, ...structuredReadingSources, ...structuredOperationSources, ...worksheetSources];
    const originalTextKeys = [...replacementMessageKeys(), batchReplaceTitle[1], 'Show edited area', 'Compare text replacements',
      'Replaced', 'Original and replaced page divider', 'Updated {count} match. Undo is available.', 'Updated {count} matches. Undo is available.'];
    const coveredSources = ['app', 'src/pdf/PdfToolFinder.jsx', ...literalScopes, ...pageDeliveryCalls.keys(), ...originalTextCalls.keys(),
      ...evidenceCalls.keys(), ...imageExportCalls.keys(), ...compressionCalls.keys()];
    const coverage = await Promise.all(coveredSources.map(async (source) =>
      ({ source, locales: (await localizationReport(undefined, source)).locales })));
    for (const locale of webLocales) {
      const copy = copies.get(locale.id);
      for (const { source, locales } of coverage) {
        const { translated, literalKeys, unresolvedCalls } = locales[locale.id][source];
        expect(translated, locale.id + ' message coverage in ' + source).toBe(literalKeys);
        if (literalScopes.includes(source)) expect(unresolvedCalls, source).toBe(0);
        const reviewedCalls = pageDeliveryCalls.get(source) ?? originalTextCalls.get(source) ?? evidenceCalls.get(source) ??
          imageExportCalls.get(source) ?? compressionCalls.get(source);
        if (reviewedCalls !== undefined) expect(unresolvedCalls, source).toBe(reviewedCalls);
      }
      if (locale.id !== locale.base) {
        expect(Object.hasOwn(copy.messages, 'PDF to images'), locale.id + ' image export title').toBe(true);
        for (const [, english] of [downloadSelectedPagesLabel, splitByBookmarksLabel]) {
          expect(Object.hasOwn(copy.messages, english), locale.id + ' page delivery label ' + english).toBe(true);
        }
        for (const key of originalTextKeys) expect(Object.hasOwn(copy.messages, key), locale.id + ' original text message ' + key).toBe(true);
        for (const key of [...worksheetMeasureKeys, ...calculationMessageKeys, ...compressionMessageKeys]) {
          expect(Object.hasOwn(copy.messages, key), locale.id + ' message ' + key).toBe(true);
        }
      }
      const titles = new Set();
      const descriptions = new Set();
      await page.goto(toolUrl(null, locale.id));
      const directory = page.locator('.tool-directory');
      const shortcuts = page.locator('.home-conversion-shortcuts');
      for (const id of ['pdf-to-word', 'csv-to-excel']) {
        const shortcut = shortcuts.getByRole('link', { name: id === 'pdf-to-word' ? 'PDF → Word' : 'CSV → Excel', exact: true });
        await expect(shortcut).toHaveAttribute('href', toolUrl(id, locale.id));
        await expect(shortcut).toHaveAccessibleDescription(copy.tools[id][0]);
      }
      await expect(page.locator('.home-task-actions a[href="' + toolUrl('diagram-editor', locale.id) + '?tool=diagram&view=projects"]'))
        .toHaveAccessibleName(textFor(locale.id)('Draw a diagram', '绘制示意图'));
      await directory.locator('.home-more-pdf > summary').press('Enter');
      const toolLists = directory.locator('.tool-group ul:not(.converter-source-links)');
      const expectedLinks = Object.entries(copy.tools).flatMap(([id, [title]]) => {
        const { group, alsoIn } = toolPages[id];
        return (alsoIn ? [group, alsoIn] : [group]).map((section) => [
          section === 'converters' ? converterDirectoryLinkTitle(id, locale.id) :
            section === 'pdf' ? pdfTaskLabel(id, copy, (zh, en) => textFor(locale.id)(en, zh)) : title,
          toolUrl(id, locale.id), section,
        ]);
      });
      const linkTexts = await toolLists.getByRole('link').allTextContents();
      expect(linkTexts.map((text) => text.trim()).sort(), locale.id + ' directory link text').toEqual(
        expectedLinks.map(([title]) => title).sort());
      const paths = await Promise.all(expectedLinks.map(([title, , section]) =>
        directory.locator('section[aria-labelledby="' + toolGroupHeadingId(section) + '"] ul:not(.converter-source-links)')
          .getByRole('link', { name: title, exact: true }).evaluateAll((anchors) =>
            anchors.map((anchor) => anchor.getAttribute('href')))));
      expect(paths, locale.id + ' named directory link paths').toEqual(expectedLinks.map(([, route]) => [route]));
      const jumps = await directory.locator('.converter-source-links a').evaluateAll((links) =>
        links.map((link) => [link.textContent, link.getAttribute('href')]));
      expect(jumps, locale.id + ' source jumps').toEqual([
        ['JSON / JSONL → CSV, XLSX', '#tool-converters-structured'],
        ['Excel / CSV → JSON, PDF', '#tool-converters-worksheet'],
      ]);
      await languageMenu(page).locator('summary').click();
      const languageLinks = await languageMenu(page).locator('a').evaluateAll((anchors) =>
        anchors.map((anchor) => [anchor.getAttribute('lang'), anchor.getAttribute('href')]));
      expect(languageLinks, locale.id + ' native language links').toEqual(
        webLocales.map(({ id, tag }) => [tag, toolUrl(null, id)]));
      await expect(languageMenu(page).getByRole('link', { name: locale.name, exact: true })).toHaveAttribute('aria-current', 'page');
      for (const id of documents) {
        const route = canonicalToolHref(id, locale.id);
        const response = await request.get(new URL(route, baseURL).href, {
          headers: { 'User-Agent': 'Googlebot' },
        });
        expect(response.status(), route).toBe(200);
        expect(response.headers()['content-type'], route).toMatch(/^text\/html/);
        expect(response.headers()['x-robots-tag'] ?? '', route).not.toMatch(/noindex/i);
        const html = await response.text();
        expect(html).toContain('<html lang="' + locale.tag + '" dir="' + locale.dir + '">');
        const included = indexable(id, locale.id);
        const head = html.slice(0, html.indexOf('</head>'));
        expect(head.match(/<meta name="robots"[^>]*>/giu) ?? [], route + ' robots').toEqual(
          included ? [] : ['<meta name="robots" content="noindex, follow">']);
        const menu = /<nav class="language-menu"[^>]*>(.*?)<\/nav>/su.exec(html)?.[1];
        const routes = [...menu.matchAll(/<a href="([^"]+)" lang="([^"]+)"/gu)].map(([, url, tag]) => [tag, url]);
        expect(routes, route + ' language menu').toEqual(webLocales.map(option => [option.tag, toolUrl(id, option.id)]));
        expect(html.match(/<h1>/g)).toHaveLength(1);
        if (id) {
          expect(html).toContain('<h1>' + htmlText(copy.tools[id][0]) + '</h1>');
          const instructions = ['latex-pdf-appendix', 'extract-pdf-pages', 'json-diff'].includes(id)
            ? html.replaceAll(/<bdi dir="ltr"><code(?: style="white-space:nowrap")?>([^<]+)<\/code><\/bdi>/gu, '$1') : html;
          const firstStep = expectedFirstStep(id, copy.tools[id][2], textFor(locale.id));
          expect(instructions).toContain(htmlText(firstStep));
          const walkthrough = walkthroughs[id]?.[locale.id];
          if (walkthroughs[id]) {
            const article = /<section class="tool-walkthrough"[^>]*>.*?<\/section>/su.exec(html)?.[0];
            expect(article, route + ' walkthrough').toContain('<h3>' + htmlText(walkthrough.heading) + '</h3>');
            for (const step of walkthrough.steps) expect(article).toContain('<li>' + htmlText(step) + '</li>');
            expect(article).toContain('<p>' + htmlText(walkthrough.result) + '</p>');
            if (id === 'diagram-editor') expect(article).toContain('<code>' + htmlText(walkthrough.example) + '</code>');
          }
          expect(html).toContain('class="tool-back" href="' + toolUrl(null, locale.id) + '#tool-directory-title"');
          const converter = [toolPages[id].group, toolPages[id].alsoIn].includes('converters');
          const back = /class="tool-converters-back" href="([^"]+)"/u.exec(html)?.[1];
          expect(back, route + ' converter shortcut').toBe(converter ? toolUrl(null, locale.id) + '#tool-group-converters' : undefined);
          if (id === 'pdf-opening-view') {
            const [, , , settings] = copy.tools[id];
            expect(instructions).toContain('<li>' + htmlText(settings) + '</li>');
            for (const related of ['pdf-viewer', 'organize-pdf']) {
              expect(html).toContain('href="' + toolUrl(related, locale.id) + '"><span>' + htmlText(copy.tools[related][0]) + '</span>');
            }
          }
          if (id === 'add-page-numbers-to-pdf') {
            expect(instructions).toContain('<li>' + htmlText(copy.tools[id][3]) + '</li>');
            for (const related of ['pdf-editor', 'pdf-page-labels', 'pdf-bates-numbering']) {
              expect(html).toContain('href="' + toolUrl(related, locale.id) + '"><span>' + htmlText(copy.tools[related][0]) + '</span>');
            }
          }
          if (id === 'pdf-bates-numbering') {
            expect(instructions).toContain('<li>' + htmlText(copy.tools[id][3]) + '</li>');
            for (const related of ['add-page-numbers-to-pdf', 'pdf-page-labels']) {
              expect(html).toContain('href="' + toolUrl(related, locale.id) + '"><span>' + htmlText(copy.tools[related][0]) + '</span>');
            }
          }
          if (id === 'pdf-page-labels') {
            expect(instructions).toContain('<li>' + htmlText(copy.tools[id][3]) + '</li>');
            for (const related of ['pdf-viewer', 'pdf-opening-view', 'organize-pdf']) {
              expect(html).toContain('href="' + toolUrl(related, locale.id) + '"><span>' + htmlText(copy.tools[related][0]) + '</span>');
            }
          }
          if (id === 'pdf-document-title') {
            expect(instructions).toContain('<li>' + htmlText(copy.tools[id][3]) + '</li>');
            for (const related of ['pdf-viewer', 'pdf-opening-view']) {
              expect(html).toContain('href="' + toolUrl(related, locale.id) + '"><span>' + htmlText(copy.tools[related][0]) + '</span>');
            }
          }
          if (id === 'protect-pdf') {
            const [, , , opening, remove] = copy.tools[id];
            expect(instructions).toContain('<li>' + htmlText(opening) + '</li>');
            expect(instructions).toContain('<li>' + htmlText(remove) + '</li>');
          }
          if (id === 'json-diff') {
            const step = htmlText(copy.tools[id][3]);
            const examples = step.replace(/\[1,2\]|\[2,1\]/gu, (example) =>
              '<bdi dir="ltr"><code style="white-space:nowrap">' + example + '</code></bdi>');
            expect(examples.match(/<bdi dir="ltr">/gu)).toHaveLength(2);
            expect(html).toContain('<li>' + examples + '</li>');
          }
          if (id === 'pdf-editor') {
            const tr = textFor(locale.id);
            const crop = copy.tools[id][5];
            const redact = copy.tools['redact-pdf'][0];
            for (const label of [tr('Find PDF tools', '查找 PDF 工具'), tr(pageCropTitle[1], pageCropTitle[0]), redact, 'XFA']) {
              expect(crop).toContain(label);
            }
            expect(instructions).toContain('<li>' + htmlText(crop) + '</li>');
            expect(html).toContain('href="' + toolUrl('redact-pdf', locale.id) + '"><span>' + htmlText(redact) + '</span>');
          }
          if (id === 'organize-pdf') {
            const tr = textFor(locale.id);
            for (const [step, labels] of [[copy.tools[id][2], [['Page overview', '页面总览'], ['Rotate left', '左转'],
              ['Rotate right', '右转'], ['Move pages', '移动页面']]], [copy.tools[id][3], [['More actions', '更多操作'], ['Delete pages', '删除页面']]]]) {
              for (const [english, chinese] of labels) expect(step).toContain(tr(english, chinese));
              expect(instructions).toContain('<li>' + htmlText(step) + '</li>');
            }
          }
          if (id === 'crop-pdf') {
            const tr = textFor(locale.id);
            const [, intro, setup, guide] = copy.tools[id];
            const notice = locale.id === 'pt-br'
              ? 'O recorte muda a área visível, mas mantém o conteúdo original no arquivo.'
              : tr('Cropping changes the visible page area. Original content stays in the PDF.',
                '裁切只改变页面显示范围，原有内容仍保存在 PDF 中。');
            expect(intro).toContain(notice);
            expect(html).toContain(htmlText(notice));
            expect(setup).toContain(tr('Pages to crop', '应用范围'));
            for (const [english, chinese] of [['Suggest crops', '逐页建议裁切'], ['Preview cropped pages', '预览裁切结果'],
              ['Download cropped PDF', '下载裁切后的 PDF']]) expect(guide).toContain(tr(english, chinese));
            const related = /<nav class="tool-related"[\s\S]*?<\/nav>/u.exec(html)?.[0];
            expect(related).toContain('href="' + toolUrl('redact-pdf', locale.id) + '"><span>' + htmlText(copy.tools['redact-pdf'][0]) + '</span>');
          }
          if (id === 'extract-pdf-pages') {
            const tr = textFor(locale.id);
            const [, , range, delivery] = copy.tools[id];
            const example = locale.id === 'th' ? '๗, ๒, ๑' : '7, 2, 1';
            expect(range).toContain(example);
            expect(html).toContain('<bdi dir="ltr"><code style="white-space:nowrap">' + example + '</code></bdi>');
            expect(range).toContain(tr('Pages to extract', '提取的页码'));
            for (const [english, chinese] of [['One PDF', '一份 PDF'], ['Download selected pages', '下载所选页面']]) {
              expect(delivery).toContain(tr(english, chinese));
            }
            const related = /<nav class="tool-related"[\s\S]*?<\/nav>/u.exec(html)?.[0];
            expect(related).toContain('href="' + toolUrl('split-pdf', locale.id) + '"><span>' + htmlText(copy.tools['split-pdf'][0]) + '</span>');
          }
          if (id === 'pdf-viewer') {
            const tr = textFor(locale.id);
            const guide = copy.tools[id][3];
            expect(guide).toContain(tr('PDF attachments', 'PDF 附件'));
            expect(guide).toContain('CSV');
            expect(instructions).toContain('<li>' + htmlText(guide) + '</li>');
            const labels = {
              tools: tr('PDF tools', 'PDF 工具'), export: tr('Export PDF text', '导出全文'),
              ocr: copy.tools['ocr-pdf'][0], related: copy.site.related,
            };
            const txtGuide = tr(pdfTextExportStep[1], pdfTextExportStep[0])
              .replace(/\{(tools|export|ocr|related)\}/gu, (_, key) => labels[key]);
            for (const label of [...Object.values(labels), 'TXT', 'UTF-8']) expect(txtGuide).toContain(label);
            expect(instructions).toContain('<li>' + htmlText(txtGuide) + '</li>');
            expect(html).toContain('href="' + toolUrl('ocr-pdf', locale.id) + '"><span>' + htmlText(labels.ocr) + '</span>');
          }
          if (id === 'csv-viewer') {
            const tr = textFor(locale.id);
            const filteredExport = copy.tools[id][4];
            for (const [english, chinese] of [['Export table', '导出表格'], ['Current view', '当前视图'],
              ['Filter', '筛选'], ['Keep a header row', '保留表头行'],
              ['Cell range', '指定单元格范围'], ['Download copy', '下载副本']]) {
              expect(filteredExport).toContain(tr(english, chinese));
            }
            expect(instructions).toContain('<li>' + htmlText(filteredExport) + '</li>');
          }
          if (id === 'excel-to-csv') {
            const tr = textFor(locale.id);
            for (const [english, chinese] of [['Cell values', '单元格值'], ['Raw values', '原始值'], ['Displayed values', '显示值']]) {
              expect(html).toContain(htmlText(tr(english, chinese)));
            }
            for (const sample of ['00017', '46350', '24/11/2026']) expect(html).toContain(sample);
          }
          if (id === 'csv-viewer' || id === 'excel-viewer') {
            const tr = textFor(locale.id);
            const title = htmlText(tr('Export a cell range as PDF', '将单元格范围导出为 PDF'));
            expect(html).toContain('<h3 id="' + excelRangePdfSectionId + '">' + title + '</h3>');
            expect(html).toContain('href="#' + excelRangePdfSectionId + '" aria-label="' + title + '">PDF</a>');
            expect(html).toContain('B2:C3');
          }
          if (id === 'excel-viewer') {
            const tr = textFor(locale.id);
            const intake = copy.tools[id][2];
            for (const format of ['.xlsx', '.xlsm', '.ods', 'LibreOffice']) expect(intake).toContain(format);
            const cleanup = copy.tools[id][4];
            expect(cleanup).not.toMatch(/\b(?:CSV|XLSX)\b/u);
            const allSteps = copy.tools[id].slice(2).join(' ');
            for (const [english, chinese] of [['Export table', '导出表格'], ['Clean exported data', '清理导出数据'],
              ['Remove empty rows', '去除空白行'], ['Remove duplicate rows', '去除重复行'], ['Download copy', '下载副本']]) {
              expect(allSteps).toContain(tr(english, chinese));
            }
            expect(instructions).toContain('<li>' + htmlText(cleanup) + '</li>');
          }
          if (id === 'jsonl-viewer') {
            const tr = textFor(locale.id);
            const intake = copy.tools[id][2];
            expect(intake).toContain(tr('Paste JSONL/NDJSON', '粘贴 JSONL/NDJSON'));
            expect(instructions).toContain('<li>' + htmlText(intake) + '</li>');
            const exportScope = copy.tools[id][3];
            expect(exportScope).toContain(tr('Current results', '当前筛选结果'));
            expect(exportScope).toContain(tr('Entire file', '整个文件'));
            expect(instructions).toContain('<li>' + htmlText(exportScope) + '</li>');
            const columns = tr('Columns · One field per line, or leave empty', '列路径 · 每行一列，留空自动选择');
            const step = tr(jsonlColumnExportStep[1], jsonlColumnExportStep[0]).replace('{columns}', columns);
            const { field, location, pointer } = weekendExportExample(locale.base);
            const jsonlColumnExamples = { field, location, pointer };
            const fieldGuide = htmlText(step).replace(/\{(field|location|pointer)\}/gu,
              (_, key) => '<bdi dir="ltr"><code>' + htmlText(jsonlColumnExamples[key]) + '</code></bdi>');
            expect(step).toContain(columns);
            for (const value of Object.values(jsonlColumnExamples)) expect(fieldGuide).toContain('<code>' + value + '</code>');
            expect(instructions).toContain('<li>' + fieldGuide + '</li>');
          }
          if (id === 'latex-zip-to-pdf') {
            const [title, description, firstStep, , compileErrorTemplate] = copy.tools[id];
            const translate = textFor(locale.id);
            expect(title).toContain('.tex');
            expect(title).toContain('ZIP');
            expect(title).toContain('PDF');
            expect(description).toContain('.tex');
            expect(description).toMatch(/\bZIP\b/iu);
            expect(html).toContain('<p>' + htmlText(description) + '</p>');
            const filePicker = translate('Open ZIP / .tex', '打开 ZIP / .tex');
            expect(firstStep).toContain(filePicker);
            const inputChoices = firstStep.replace(filePicker, '');
            expect(inputChoices).toContain('.tex');
            expect(inputChoices).toContain('ZIP');
            expect(instructions).toContain('<li>' + htmlText(firstStep) + '</li>');
            expect(compileErrorTemplate.match(/\{[a-z]+\}/gu)?.sort()).toEqual(['{diagnostics}', '{log}']);
            const compileErrorStep = expectedCompileErrorGuide(compileErrorTemplate, translate);
            expect(instructions).toContain('<li>' + htmlText(compileErrorStep) + '</li>');
          }
          if (id === 'latex-citations') {
            const tr = textFor(locale.id);
            expect(instructions).toContain(htmlText(tr('Add to project', '添加到项目')));
            expect(instructions).toContain(htmlText(tr('Link, insert and compile', '登记、插入并编译')));
          }
          if (id === 'pdf-to-excel') {
            const [, guideDescription, , scanStep, typeGuide, reviewWorkbook] = copy.tools[id];
            if (locale.id === 'en') expect(scanStep).toContain('Add a second language for bilingual pages.');
            expect(html).toContain('<p>' + htmlText(guideDescription) + '</p>');
            const tr = textFor(locale.id);
            expect(typeGuide).toContain(tr('Number', '数字'));
            expect(typeGuide).toContain('00017');
            expect(typeGuide).toContain('XLSX');
            expect(reviewWorkbook).toContain(tr('Open in spreadsheet', '打开表格工作区'));
            for (const step of [scanStep, typeGuide, reviewWorkbook]) {
              expect(instructions).toContain('<li>' + htmlText(step) + '</li>');
            }
          }
          if (id === 'split-pdf') {
            const tr = textFor(locale.id);
            expect(html).toContain('<h3 id="' + splitBookmarkSectionId + '">' +
              htmlText(tr('By top-level bookmarks', '按顶层书签')) + '</h3>');
            expect(html).toContain(htmlText(tr('A top-level bookmark after the first page is needed to split here.',
              '需要一个指向首页之后的顶层书签才能拆分。')));
          }
          for (const related of toolPages[id].related) {
            const fragment = toolPages[id].relatedFragments?.[related];
            expect(html).toContain('href="' + toolUrl(related, locale.id) + (fragment ? '#' + fragment : '') + '"');
            if (id === 'json-viewer' || id === 'excel-viewer') {
              expect(html).toContain(htmlText(copy.tools[related][1]) + '</small>');
            }
          }
        } else {
          expect(html).toContain('<h2 id="tool-directory-title">' + htmlText(copy.directory.label) + '</h2>');
        }
        const title = /<title>([^<]+)<\/title>/.exec(html)?.[1];
        const description = /<meta name="description" content="([^"]+)">/.exec(html)?.[1];
        if (publicGuide(id, locale.id) || id === 'csv-to-excel' || id === 'excel-to-csv') {
          const expected = expectedPageMetadata(id, locale.id);
          expect(title?.replaceAll('&#39;', '&#x27;')).toBe(htmlText(expected.title));
          expect(description?.replaceAll('&#39;', '&#x27;')).toBe(htmlText(expected.description));
        }
        if (id === 'pdf-to-excel') {
          const guideDescription = htmlText(copy.tools[id][1]);
          expect(description?.replaceAll('&#39;', '&#x27;')).toBe(guideDescription);
          const shareDescription = /<meta property="og:description" content="([^"]+)">/.exec(html)?.[1];
          expect(shareDescription?.replaceAll('&#39;', '&#x27;')).toBe(guideDescription);
        }
        titles.add(title);
        descriptions.add(description);
        const canonical = /<link rel="canonical" href="([^"]+)">/u.exec(head)?.[1];
        if (site) expect(canonical, route).toBe(new URL(route, site.endsWith('/') ? site : site + '/').href);
        if (canonical) {
          canonicals.add(canonical);
          if (included) indexed.add(canonical);
          const alternates = [...head.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/gu)]
            .map(([, language, href]) => [language, href]);
          expect(alternates, route + ' language alternates').toEqual(expectedAlternates(id, locale.id, canonical));
        }
      }
      expect(titles.size, locale.id).toBe(documents.length);
      expect(descriptions.size, locale.id).toBe(documents.length);
    }
    const count = documents.length * webLocales.length;
    const robots = await request.get(new URL('./robots.txt', baseURL).href);
    expect(robots.ok()).toBe(true);
    expect(robots.headers()['content-type']).toMatch(/^text\/plain/);
    const rules = (await robots.text()).replaceAll('\r\n', '\n');
    const sitemap = await request.get(new URL('./sitemap.xml', baseURL).href, { headers: { Accept: 'application/xml' } });
    if (canonicals.size) {
      expect(canonicals.size).toBe(count);
      const base = [...canonicals][0];
      expect(rules).toBe('User-agent: *\nAllow: /\n\nSitemap: ' + new URL('sitemap.xml', base).href + '\n' +
        (apexPublicRelease ? 'Sitemap: ' + new URL('sitemap-index.xml', base).href + '\n' : ''));
      expect(sitemap.ok()).toBe(true);
      const locations = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
      const editors = (apexPublicRelease ? webLocales : [webLocale(defaultWebLocale)])
        .map(({ id }) => new URL(publicLatexPath(id), [...canonicals][0]).href);
      const privacyCanonical = new URL(privacyPolicyPath, [...canonicals][0]).href;
      const privacy = await request.get(new URL(privacyPolicyPath, baseURL).href);
      expect(privacy.status()).toBe(200);
      expect(privacy.headers()['x-robots-tag'] ?? '').not.toMatch(/noindex/i);
      expect(await privacy.text()).toContain('<link rel="canonical" href="' + privacyCanonical + '">');
      const reports = apexPublicRelease ? latexPackageReportLocales.map(({ id }) =>
        new URL(latexPackageReportFilename(id), [...canonicals][0]).href) : [];
      const information = [...publicInfoPaths, ...learningPaths].map(path => new URL(path, base).href);
      // These English guides share one converter and are outside the localized tool grid.
      const formats = [];
      for (const [edition, [title]] of Object.entries(officePages)) {
        const route = canonicalToolHref(edition, 'en');
        const url = new URL(route, base).href;
        const response = await request.get(new URL(route, baseURL).href);
        expect(response.status(), route).toBe(200);
        const html = await response.text();
        expect(html).toContain('data-office-edition="' + edition + '"');
        expect(html).toContain('<h1>' + htmlText(title) + '</h1>');
        expect(html).toContain('<link rel="canonical" href="' + url + '">');
        expect(html).not.toMatch(/<meta name="robots" content="noindex/iu);
        formats.push(url);
      }
      const expectedLocations = [...indexed, ...formats, ...editors, ...information, ...reports];
      expect(locations).toHaveLength(expectedLocations.length);
      expect(new Set(locations)).toEqual(new Set(expectedLocations));
      if (apexPublicRelease) {
        expect(locations).toHaveLength(363);
        const readLocations = async path => {
          const response = await request.get(new URL(path, baseURL).href);
          expect(response.status(), path).toBe(200);
          return [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, url]) => url);
        };
        const files = await readLocations('./sitemap-index.xml');
        const groups = ['priority', ...webLocales.map(({ id }) => id)].map(key => 'sitemap-' + key + '.xml');
        expect(files.sort()).toEqual(groups.map(file => new URL(file, base).href).sort());
        const parts = await Promise.all(groups.map(readLocations));
        expect(parts.flat().sort()).toEqual(locations.sort());
      }
    } else {
      expect(rules).toBe('User-agent: *\nAllow: /\n');
      expect(sitemap.status()).toBe(404);
    }
    expect((await request.get(new URL('./missing-public-tool.html', baseURL).href)).status()).toBe(404);
  });
});

test('retains English guide metadata and content after each public tool opens', async ({ page }) => {
  test.skip(!apexPublicRelease, 'Requires the public apex build.');
  test.setTimeout(90_000);
  for (const id of Object.keys(englishGuides)) {
    if (id === 'latex-editor') continue;
    await page.goto(toolUrl(id));
    await expect(page.locator('.static-tool-shell')).toHaveCount(0);
    await expectPageMetadata(page, id, 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get('en').tools[id][0]);
    await expectGuideArticle(page, id);
  }
});

test('keeps translated articles in their own language after startup', async ({ page }) => {
  test.skip(!apexPublicRelease, 'Requires the public apex build.');
  test.setTimeout(90_000);
  for (const [language, tools] of Object.entries(localizedGuides)) {
    for (const id of Object.keys(tools)) {
      await page.goto(toolUrl(id, language));
      await expect(page.locator('.static-tool-shell')).toHaveCount(0);
      await expectPageMetadata(page, id, language);
      await expectGuideArticle(page, id, language);
    }
  }
});

test('keeps one copy of the public editor guide when opening and closing the reader', async ({ page }) => {
  test.skip(!apexPublicRelease, 'Requires the public apex build.');
  await page.goto('./latex/');
  const gallery = page.locator('dialog.latex-template-dialog');
  await expect(gallery).toBeVisible();
  await expectGuideArticle(page, 'latex-editor');
  await gallery.getByRole('button', { name: 'LaTeX editor guide' }).click();
  await expect(page.locator('dialog.latex-editor-guide #latex-quick-guide')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(gallery).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(gallery).toHaveCount(0);
  await expect(page.locator('.latex-landing-guide #latex-quick-guide')).toBeVisible();
  await expectGuideArticle(page, 'latex-editor');
});

test('keeps the localized LaTeX starter available after the editor starts', async ({ page }) => {
  test.skip(!apexPublicRelease, 'Requires the public apex build.');
  await page.goto('./latex/editor-ja.html');
  const gallery = page.locator('dialog.latex-template-dialog');
  await gallery.getByRole('button', { name: 'LaTeX エディター入門' }).click();
  const guide = page.locator('dialog.latex-editor-guide #latex-quick-guide');
  await expect(guide).toHaveAttribute('data-language', 'ja');
  await expect(guide.locator('code')).toContainText('The mean is');
  await expect(guide).toContainText('(12 + 18)/2 = 15');
  await page.keyboard.press('Escape');
  await expect(gallery).toBeVisible();
});

test('keeps localized apex navigation on-site and opens the public editor on the apex', async ({ page, context, baseURL }) => {
  test.skip(!apexPublicRelease, 'Requires the public apex build.');
  const language = 'ja';
  const tool = 'latex-zip-to-pdf';
  const copy = copies.get(language);
  const guide = toolUrl(tool, language);
  await page.goto(toolUrl(null, language));
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await expect(page.getByRole('link', { name: textFor(language)('LaTeX workbench'), exact: true }))
    .toHaveAttribute('href', 'https://fellowera.com/latex/editor-ja.html');
  const section = page.locator(`section[aria-labelledby="${toolGroupHeadingId('latex')}"]`);
  const guideLink = section.getByRole('link', { name: copy.tools[tool][0], exact: true });
  await expect(guideLink).toHaveAttribute('href', guide);
  await guideLink.press('Enter');
  await expect(page).toHaveURL(new URL(guide, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new URL(guide, 'https://fellowera.com/').href);
  await expect(page).toHaveTitle(copy.tools[tool][0] + ' | ' + siteBrand);
  const expectedWorkbench = 'https://fellowera.com/latex/editor-ja.html?view=projects';
  await context.route('https://fellowera.com/**', async (route) => {
    const requested = new URL(route.request().url());
    const response = await route.fetch({ url: new URL(requested.pathname + requested.search, baseURL).href });
    await route.fulfill({ response });
  });
  const cta = page.locator('.tool-page-actions').getByRole('link', { name: textFor(language)('Open LaTeX workbench'), exact: true });
  await expect(cta).toHaveAttribute('href', expectedWorkbench);
  await cta.press('Enter');
  await expect(page).toHaveURL(expectedWorkbench);
  const projects = page.getByRole('dialog', { name: textFor(language)('LaTeX projects'), exact: true });
  await expect(projects.getByRole('button', { name: textFor(language)('Open ZIP / .tex'), exact: true })).toBeVisible();
  await expect(projects.locator('a[href^="https://tools.fellowera.com/"]')).toHaveCount(0);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://fellowera.com/latex/editor-ja.html');
  await context.unrouteAll({ behavior: 'wait' });
});

test('matches the public LaTeX editor metadata and rendered language on all 30 paths', async ({ page, baseURL }) => {
  test.skip(!apexPublicRelease, 'Requires the public apex build.');
  test.setTimeout(120_000);
  const site = 'https://fellowera.com/';
  const href = (id) => new URL(publicLatexPath(id), site).href;
  const alternates = [...webLocales.map(({ id, searchTag }) => [searchTag, href(id)]), ['x-default', href('en')]];
  for (const locale of webLocales) {
    const copy = publicLatexCopy(locale.id, latexEntryOptions);
    const response = await page.goto(new URL(publicLatexPath(locale.id), baseURL).href);
    expect(response?.status(), locale.id).toBe(200);
    await expect(page.locator('html')).toHaveAttribute('lang', locale.tag);
    await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.heading);
    await expectPageMetadata(page, 'latex-editor', locale.id);
    await expect(page.locator('.latex-landing-intro > p')).toHaveText([copy.summary, copy.access]);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', href(locale.id));
    expect(await page.locator('link[rel="alternate"][hreflang]').evaluateAll((links) =>
      links.map((link) => [link.hreflang, link.href]))).toEqual(alternates);
  }
  await page.goto('./latex/?lang=zh');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(publicLatexCopy('zh').heading);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', href('en'));
});

test('uses the public site name on the homepage, PDF editor and LaTeX workbench', async ({ page }) => {
  const meta = page.locator('meta[property="og:site_name"]');
  for (const [tool, route] of [[null, './en.html'], ['pdf-editor', './pdf-editor-en.html']]) {
    await page.goto(route);
    await expect(page.locator('.topbar .brand')).toHaveText('FellowEra');
    await expectPageMetadata(page, tool, 'en');
    await expect(meta).toHaveAttribute('content', siteName);
  }
  await page.goto('./latex/?lang=en');
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  if (apexPublicRelease) await expect(gallery.getByText(/Compile and download a PDF in your browser without signing in\./u)).toBeVisible();
  await gallery.getByRole('button', { name: 'Create project', exact: true }).click();
  const home = page.getByRole('link', { name: siteBrand, exact: true });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute('title', 'Back · ' + siteName);
  if (apexPublicRelease) await expectPageMetadata(page, 'latex-editor', 'en');
  else await expect(page).toHaveTitle('LaTeX Workbench | ' + siteBrand);
  await expect(meta).toHaveAttribute('content', siteName);
});

test('groups desktop tool entries by file type and puts PDF Editor first', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./en.html');
  const home = page.url();
  const convert = page.locator('.home-hero').getByRole('link', { name: 'Convert files', exact: true });
  await expect(convert).toBeInViewport({ ratio: 1 });
  await expect(convert).toHaveAttribute('href', '#' + toolGroupHeadingId('converters'));
  const quickActions = page.locator('.home-task-actions');
  await expect(quickActions.getByRole('link', { name: 'PDF Editor', exact: true }))
    .toHaveAttribute('href', './pdf-editor-en.html');
  await expect(quickActions.getByRole('link', { name: 'Open LaTeX workbench', exact: true }))
    .toHaveAttribute('href', workbenchHref('en'));
  const header = page.locator('.topbar');
  const menus = header.locator('.discovery-wide-nav > .discovery-tool-menu');
  await expect(menus.locator('summary')).toHaveText(['PDF', 'JSON / JSONL', 'Excel / CSV']);
  await expect(header.locator('nav > a[href="./pdf-to-word-en.html"], nav > a[href="./pdf-to-png-en.html"]')).toHaveCount(0);

  const pdf = menus.nth(0);
  const pdfSummary = pdf.locator('summary');
  await pdfSummary.press('Enter');
  await expect(pdf).toHaveAttribute('open', '');
  await expect(pdf.getByRole('link').first()).toHaveText('PDF Editor');
  await expect(pdf.getByRole('link').first()).toHaveAttribute('href', './pdf-editor-en.html');
  const fill = pdf.getByRole('link', { name: 'Fill form', exact: true });
  await expect(fill).toHaveAttribute('href', './fill-pdf-en.html');
  await expect(fill).toBeInViewport({ ratio: 1 });
  for (const id of pdfMenuToolIds.slice(1)) {
    await expect(pdf.locator(`a[href="./${id}-en.html"]`)).toBeInViewport({ ratio: 1 });
  }
  await expect(pdf.getByRole('link', { name: 'PDF tools', exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(pdf.getByRole('link').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(pdf.getByRole('link', { name: 'Merge PDFs', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pdf).not.toHaveAttribute('open');
  await expect(pdfSummary).toBeFocused();

  const structured = menus.nth(1);
  await structured.locator('summary').press('Enter');
  for (const id of ['json-viewer', 'jsonl-viewer', 'json-formatter', 'json-validator', 'json-diff', 'json-schema-generator']) {
    await expect(structured.locator(`a[href="./${id}-en.html"]`)).toBeVisible();
  }
  const worksheets = menus.nth(2);
  await worksheets.locator('summary').click();
  await expect(structured).not.toHaveAttribute('open');
  for (const id of ['excel-viewer', 'csv-viewer']) {
    await expect(worksheets.locator(`a[href="./${id}-en.html"]`)).toBeVisible();
  }
  await convert.press('Enter');
  await expect(page).toHaveURL(new URL('#tool-group-converters', home).href);
  await expect(page.getByRole('heading', { name: 'Converters', exact: true })).toBeInViewport();
  const directory = header.getByRole('link', { name: 'All tools', exact: true });
  await expect(directory).toHaveCount(1);
  await directory.click();
  await expect(page).toHaveURL(new URL('#tool-directory-title', home).href);
  await expect(page.getByRole('heading', { name: 'All tools', exact: true })).toBeInViewport();
});

async function checkWordExample(browser, baseURL, cases) {
  for (const { locale, width, javascriptEnabled } of cases) {
    const context = await browser.newContext({
      baseURL, javaScriptEnabled: javascriptEnabled, viewport: { width, height: 840 },
      locale: locale === 'en' ? 'en-GB' : webLocales.find(item => item.id === locale).tag,
      ...(locale === 'en' && { timezoneId: 'Europe/London' }),
    });
    try {
      const page = await context.newPage();
      const url = new URL(toolUrl('pdf-to-word', locale), baseURL);
      const sample = new URL('./home/pdf-sample.webp', url).href;
      const requests = [];
      page.on('request', request => { if (request.url() === sample) requests.push(request.url()); });
      await page.goto(url.href);
      const copy = copies.get(locale);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.tools['pdf-to-word'][0]);
      if (javascriptEnabled) await expect(page.locator('.workspace-guide-button')).toBeVisible();
      await page.waitForLoadState('networkidle');
      const preview = page.locator('.tool-intro-sample');
      if (width <= 650) await expect(preview).toBeHidden();
      else await expect(preview).toBeVisible();
      if (width === 390 && javascriptEnabled) {
        await page.setViewportSize({ width: 651, height: 840 });
        await expect(preview).toBeVisible();
      }
      await expect(preview.locator('img')).toHaveCount(0);
      await expect(preview.locator('.word-example-source span')).toHaveText(copy.messages['Pages to convert'] ?? 'Pages to convert');
      await expect(preview.locator('.word-example-output span')).toHaveText(copy.messages['Word content preview'] ?? 'Word content preview');
      await expect(preview).toContainText('DOCX');
      expect(requests).toEqual([]);
    } finally { await context.close(); }
  }
}

test('shows the localised PDF-to-Word example on desktop without a separate image', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  await checkWordExample(browser, baseURL, [
    { locale: 'en', width: 1280, javascriptEnabled: false },
    { locale: 'en', width: 1280, javascriptEnabled: true },
    { locale: 'ja', width: 1366, javascriptEnabled: true },
    { locale: 'ar', width: 1280, javascriptEnabled: false },
    { locale: 'es-ar', width: 1280, javascriptEnabled: true },
  ]);
});

test('keeps the PDF-to-Word example within its existing viewport condition', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  await checkWordExample(browser, baseURL, [
    { locale: 'en', width: 390, javascriptEnabled: true },
    { locale: 'en', width: 390, javascriptEnabled: false },
    { locale: 'ar', width: 320, javascriptEnabled: true },
    { locale: 'ja', width: 650, javascriptEnabled: true },
    { locale: 'ja', width: 651, javascriptEnabled: true },
  ]);
});

for (const [language, width] of [['pt-br', 390], ['ar', 1366]]) {
  test('keeps tool instructions and keyboard focus stable through delayed ' + language + ' startup', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const localeFile = new RegExp('/' + language + '(?:-[\\w-]+\\.js|\\.json)(?:\\?|$)', 'u');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route(localeFile, async (route) => { await gate; await route.continue(); });
    const requested = page.waitForRequest(localeFile);
    const landing = page.locator('.tool-landing');
    const back = landing.locator('.tool-back');
    const bounds = () => page.locator('.discovery-tool-tabs, .tool-intro h1, .tool-local-note, .tool-details').evaluateAll(
      (elements) => elements.map((el) => {
        const { x, y, width } = el.getBoundingClientRect();
        return [x, y, width];
      }));
    let before;
    try {
      await page.goto(toolUrl('jsonl-viewer', language), { waitUntil: 'commit' });
      await requested;
      await expect(landing.getByRole('status')).toHaveText(copies.get(language).messages['Loading…']);
      await expect(landing.getByRole('button', { disabled: false })).toHaveCount(0);
      await expect(landing.getByRole('button', { name: /places\.ndjson/u })).toBeDisabled();
      await back.focus();
      await page.evaluate(() => document.fonts.ready);
      before = await bounds();
      expect(before).toHaveLength(4);
    } finally { release(); }
    await expect(page.locator('.static-tool-shell')).toHaveCount(0);
    await expect(back).toBeFocused();
    expect(await bounds()).toEqual(before);
    await page.keyboard.press('Tab');
    const converters = landing.locator('.tool-converters-back');
    await expect(converters).toBeFocused();
    await expect(converters).toHaveAttribute('href', toolUrl(null, language) + '#tool-group-converters');
    await page.keyboard.press('Tab');
    const choose = button(landing, copies.get(language).messages['Choose JSONL/NDJSON file']);
    await expect(choose).toBeFocused();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), choose.press('Enter')]);
    await picker.setFiles({ name: 'river.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"river":"Thames"}\n') });
    await expect(page.locator('.document-heading h1')).toContainText('river');
  });
}

test('keeps the no-script file notice ahead of the Japanese JSONL instructions', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false });
  try {
    await page.goto(toolUrl('jsonl-viewer', 'ja'));
    const intro = page.locator('.tool-intro');
    const notice = intro.locator('noscript .tool-script-note');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(copies.get('ja').site.script);
    await expect(intro.getByRole('status')).toHaveCount(0);
    await expect(intro.getByRole('button', { disabled: false })).toHaveCount(0);
    await expect(intro.getByRole('button', { name: /places\.ndjson/u })).toBeDisabled();
    await expect(page.locator('.tool-related a').first()).toBeVisible();
  } finally { await page.close(); }
});

test('keeps the exact homepage directory link and position through delayed Portuguese startup', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const localeFile = /\/pt-br(?:-[\w-]+\.js|\.json)(?:\?|$)/u;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(localeFile, async (route) => { await gate; await route.continue(); });
  const requested = page.waitForRequest(localeFile);
  const link = page.locator('#tool-converters-structured');
  const positions = () => page.locator('.discovery-tool-tabs, .home-task-actions, #tool-converters-structured').evaluateAll(
    (items) => items.map((item) => {
      const { x, y, width } = item.getBoundingClientRect();
      return [x, y, width];
    }));
  let before;
  let destination;
  try {
    await page.goto(toolUrl(null, 'pt-br'), { waitUntil: 'commit' });
    await requested;
    await expect(page.locator('.home-hero').getByRole('status')).toHaveText(copies.get('pt-br').messages['Loading…']);
    await page.evaluate(() => document.fonts.ready);
    await link.focus();
    await expect(link).toBeInViewport();
    destination = await link.evaluate((target) => target.href);
    before = await positions();
    expect(before).toHaveLength(3);
  } finally { release(); }
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await expect(link).toBeFocused();
  expect(await positions()).toEqual(before);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(destination);
  await expect(page.locator('.tool-page-actions button').first()).toBeVisible();
});

test('retains a recognized section in the homepage language menu before and after startup', async ({ page, baseURL }) => {
  const language = /\/ar(?:-[\w-]+\.js|\.json)(?:\?|$)/u;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(language, async (route) => { await gate; await route.continue(); });
  const requested = page.waitForRequest(language);
  const picker = languageMenu(page);
  const english = picker.getByRole('link', { name: 'English', exact: true });
  try {
    await page.goto('./ar.html#tool-converters-structured', { waitUntil: 'commit' });
    await requested;
    await picker.locator('summary').press('Enter');
    await english.focus();
    await expect(english).toHaveJSProperty('href', new URL('./#tool-converters-structured', baseURL).href);
    await page.evaluate(() => { location.hash = 'unrecognized'; });
    await expect(english).toHaveJSProperty('href', new URL('./', baseURL).href);
    await page.evaluate(() => { location.hash = 'tool-directory-title'; });
    await expect(english).toHaveJSProperty('href', new URL('./#tool-directory-title', baseURL).href);
    await english.focus();
  } finally { release(); }
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await expect(english).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/#tool-directory-title$/u);
});

test('keeps public desktop menu labels on one line beside translated account controls', async ({ page }) => {
  for (const [language, width] of [['en', 1366], ['fil-ph', 1366], ['es-es', 1024], ['pt-pt', 1281], ['ar', 1440]]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(toolUrl(null, language));
    const header = page.locator('.public-home .shared-tool-header');
    await expect(header.locator('button.workspace-guide-button')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const links = header.locator('.discovery-wide-nav > *');
    await expect(links).toHaveCount(8);
    await expect(header.locator('.discovery-wide-nav .discover-search-trigger')).toBeVisible();
    const geometry = await links.evaluateAll((items) => items.map((item) => {
      const { top, bottom } = item.getBoundingClientRect();
      return { top, bottom, clipped: item.scrollWidth > item.clientWidth + 1 };
    }));
    const label = language + ' at ' + width;
    expect(Math.max(...geometry.map((g) => g.top)), label).toBeLessThan(Math.min(...geometry.map((g) => g.bottom)));
    expect(geometry.some((g) => g.clipped), label).toBe(false);
    const menu = header.locator('.discovery-wide-nav > details').first();
    await menu.locator('summary').press('Enter');
    await page.keyboard.press('Tab');
    const first = menu.getByRole('link').first();
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 0.95 });
  }
});

test('keeps the focused localized PDF menu link through cold homepage startup', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const french = /\/fr(?:-[\w-]+\.js|\.json)(?:\?|$)/u;
  let continueLocale;
  const held = new Promise((resolve) => { continueLocale = resolve; });
  await page.route(french, async (route) => { await held; await route.continue(); });
  const requested = page.waitForRequest(french);
  const topbar = page.locator('.topbar');
  const pdfMenu = topbar.locator('.discovery-tool-menu').first();
  const editor = pdfMenu.getByRole('link', { name: copies.get('fr').messages['PDF Editor'], exact: true });
  try {
    await page.goto(toolUrl(null, 'fr'), { waitUntil: 'commit' });
    await requested;
    await expect(page.locator('.static-tool-shell')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(topbar.getByRole('link', { name: 'FellowEra', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(pdfMenu.locator('summary')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(editor).toBeFocused();
  } finally {
    continueLocale();
  }
  await expect(topbar.locator('.workspace-guide-button')).toBeVisible();
  await expect(pdfMenu).toHaveAttribute('open', '');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/pdf-editor-fr\.html$/u);
  const choose = button(page.locator('.tool-landing'), copies.get('fr').messages['Choose PDF']);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), choose.press('Enter')]);
  await picker.setFiles({ name: 'Receiving checklist.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await originalTextPdf()) });
  await expect(page.locator('.pdf-editor')).toBeVisible();
  await expect(page.locator('.document-name h1')).toHaveText('Receiving checklist');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});

test('returns keyboard focus to the file chooser after closing a tool worksheet', async ({ page }) => {
  await page.goto(toolUrl('csv-viewer'));
  const landing = page.locator('.tool-landing');
  const choose = button(landing, 'Choose CSV or TSV file');
  await button(landing, 'Try an example').press('Enter');
  const heading = page.locator('.document-heading h1');
  await expect(heading).toBeVisible();
  await button(page.locator('.document-heading'), 'Close file').press('Enter');
  await expect(choose).toBeFocused();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
  await picker.setFiles({ name: 'Next local table.csv', mimeType: 'text/csv', buffer: Buffer.from('Code,Count\n0017,2\n') });
  await expect(heading).toHaveText('Next local table');
});

test('reaches existing JSON and JSONL conversions from the desktop file-type menu', async ({ page, browser, baseURL }) => {
  const menu = (current) => current.locator('.discovery-tool-menu').filter({ hasText: 'JSON / JSONL' });
  const anchor = '#tool-converters-structured';
  await page.goto('./en.html');
  const home = page.url();
  await menu(page).locator('summary').press('Enter');
  const conversions = menu(page).getByRole('link', { name: copies.get('en').groups.converters, exact: true });
  await expect(conversions).toHaveAttribute('href', anchor);
  await expect(page.getByRole('link', { name: 'Convert files', exact: true })).toHaveCount(1);
  await conversions.press('Enter');
  await expect(page).toHaveURL(new URL('#tool-converters-structured', home).href);
  await expect(menu(page)).not.toHaveAttribute('open');
  await expect(page.locator(anchor)).toBeInViewport();
  await expect(page.locator(anchor)).toHaveAccessibleDescription(/Download another format.*CSV.*XLSX/);

  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const staticPage = await context.newPage();
    for (const locale of ['de', 'ar']) {
      await staticPage.goto(toolUrl('json-formatter', locale));
      await menu(staticPage).locator('summary').press('Enter');
      const link = menu(staticPage).getByRole('link', { name: copies.get(locale).groups.converters, exact: true });
      await expect(link).toHaveAttribute('href', toolUrl(null, locale) + anchor);
      await link.press('Enter');
      await expect(staticPage).toHaveURL(new URL(toolUrl(null, locale) + anchor, baseURL).href);
      await expect(staticPage.locator(anchor)).toBeInViewport();
      await expect(staticPage.getByRole('link', { name: textFor(locale)('Convert files', '转换文件'), exact: true })).toHaveCount(1);
    }
  } finally {
    await context.close();
  }
});

test('reaches localized worksheet conversion links and the directory shortcut from the header', async ({ page, browser, baseURL }, evidence) => {
  await page.goto('./en.html');
  const home = page.url();
  const menus = worksheetMenu(page);
  await menus.locator('summary').press('Enter');
  await expect(page.getByRole('link', { name: 'Convert files', exact: true })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'All tools', exact: true })).toHaveCount(1);
  for (const id of ['excel-viewer', 'csv-viewer', 'csv-to-excel', 'excel-to-csv', 'office-to-pdf']) {
    const link = menus.getByRole('link', { name: copies.get('en').tools[id][0], exact: true });
    await expect(link).toHaveAttribute('href', toolUrl(id));
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
  }
  const exportLink = menus.getByRole('link', { name: 'Export table', exact: true });
  await expect(exportLink).toHaveAttribute('href', '#tool-converters-worksheet');
  await page.keyboard.press('Tab');
  await expect(exportLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new URL('#tool-converters-worksheet', home).href);
  await expect(menus).not.toHaveAttribute('open');
  await expect(page.locator('#tool-converters-worksheet')).toBeInViewport();
  await expect(page.locator('#tool-converters-worksheet')).toHaveAccessibleDescription(/Export table.*PDF/);

  const staticContext = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 1024, height: 720 } });
  try {
    const staticPage = await staticContext.newPage();
    const menu = worksheetMenu(staticPage);
    const summary = menu.locator('summary');
    for (const locale of ['en', 'pt-pt', 'ar']) {
      const copy = copies.get(locale);
      await staticPage.goto(toolUrl('csv-viewer', locale));
      await summary.press('Enter');
      for (const id of ['excel-viewer', 'csv-viewer', 'csv-to-excel', 'excel-to-csv']) {
        const link = menu.getByRole('link', { name: copy.tools[id][0], exact: true });
        await expect(link).toHaveAttribute('href', toolUrl(id, locale));
        await staticPage.keyboard.press('Tab');
        await expect(link).toBeFocused();
        await expect(link).toBeInViewport({ ratio: 1 });
      }
      await expectHorizontalFit(staticPage, '.discovery-tool-menu[open] .discovery-tool-options');
      if (locale === 'ar') await staticPage.screenshot({ path: evidence.outputPath('worksheet-menu-arabic-wide.png') });
      await staticPage.keyboard.press('Enter');
      await expect(staticPage).toHaveURL(new URL(toolUrl('excel-to-csv', locale), baseURL).href);
      await expect(staticPage.getByRole('heading', { level: 1 })).toHaveText(copy.tools['excel-to-csv'][0]);
      await summary.press('Enter');
      await expect(menu.getByRole('link', { name: copy.tools['excel-to-csv'][0], exact: true })).toHaveAttribute('aria-current', 'page');
      const reverse = menu.getByRole('link', { name: copy.tools['csv-to-excel'][0], exact: true });
      await reverse.press('Enter');
      await expect(staticPage).toHaveURL(new URL(toolUrl('csv-to-excel', locale), baseURL).href);
      await expect(staticPage.getByRole('heading', { level: 1 })).toHaveText(copy.tools['csv-to-excel'][0]);
    }
    await summary.press('Enter');
    const link = menu.getByRole('link', { name: 'تصدير الجدول', exact: true });
    await expect(link).toHaveAttribute('href', './ar.html#tool-converters-worksheet');
    await link.press('Enter');
    await expect(staticPage).toHaveURL(/\/ar\.html#tool-converters-worksheet$/);
    await expect(staticPage.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(staticPage.locator('#tool-converters-worksheet')).toBeInViewport();
    await expect(menu).not.toHaveAttribute('open');
  } finally {
    await staticContext.close();
  }
});

test('reaches both worksheet converters from the compact header without scripts', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 320, height: 568 } });
  try {
    const page = await context.newPage();
    for (const language of ['en', 'pt-pt', 'ar']) {
      const copy = copies.get(language);
      await page.goto(toolUrl('csv-viewer', language));
      const compact = page.locator('.discovery-compact-nav');
      // The unbundled development page has no media queries when scripts are off.
      const menu = await compact.isVisible() ? compact : worksheetMenu(page);
      await menu.locator('summary').press('Enter');
      const jump = menu.locator('a[href$="#tool-group-converters"], a[href$="#tool-converters-worksheet"]');
      await expect(jump).toBeInViewport();
      await jump.press('Enter');
      const group = page.locator('[aria-labelledby="tool-group-converters"]');
      for (const id of ['excel-to-csv', 'csv-to-excel']) {
        const link = group.getByRole('link', { name: copy.tools[id][0], exact: true });
        await expect(link).toHaveAttribute('href', toolUrl(id, language));
        await link.press('Enter');
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.tools[id][0]);
        await page.locator('.tool-converters-back').press('Enter');
        await expect(page.locator('#tool-group-converters')).toBeInViewport();
      }
    }
  } finally { await context.close(); }
});

test('reaches File Security and Link tools through the directory and separates PDF protection and removal', async ({ page }) => {
  await page.goto('./pdf-editor-en.html');
  const header = page.locator('.topbar');
  const allTools = header.getByRole('link', { name: 'All tools', exact: true });
  await expect(allTools).toHaveAttribute('href', './#tool-directory-title');
  await allTools.click();
  await expect(page).toHaveURL(/\/#tool-directory-title$/);
  const index = page.locator('.tool-directory-index');
  await index.getByRole('link', { name: 'File Security', exact: true }).click();
  await expect(page).toHaveURL(/\/#tool-group-file-security$/);
  await expect(page.getByRole('heading', { name: 'File Security', exact: true })).toBeInViewport();
  await page.locator('.home-more-pdf > summary').click();
  for (const group of ['pdf', 'file-security']) {
    const section = page.locator('section[aria-labelledby="' + toolGroupHeadingId(group) + '"]');
    await expect(section.getByRole('link', { name: 'Password Protect a PDF', exact: true })).toHaveAttribute('href', './protect-pdf-en.html');
    await expect(section.getByRole('link', { name: 'Remove a PDF Password (Unlock PDF)', exact: true })).toHaveAttribute('href', './unlock-pdf-en.html');
  }

  await index.getByRole('link', { name: 'Link tools', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Link tools', exact: true })).toBeInViewport();
  await expect(page.getByRole('link', { name: 'Magnet Link Parser', exact: true })).toHaveAttribute('href', './magnet-link-parser-en.html');
  await page.getByRole('region', { name: 'File Security', exact: true })
    .getByRole('link', { name: 'Password Protect a PDF', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Password Protect a PDF', exact: true })).toBeVisible();
  await expect(button(page, 'Choose PDF')).toBeVisible();
});

test('returns from a tool page to the directory in its current locale', async ({ browser, baseURL }) => {
  for (const { locale, route, opened, viewport, touch } of [
    {
      locale: 'pt-pt', route: './json-viewer-en.html?lang=pt-PT&source=guide#selection',
      opened: './json-viewer-pt-pt.html?source=guide#selection', viewport: { width: 1280, height: 800 }, touch: false,
    },
    { locale: 'ar', route: './protect-pdf-ar.html', opened: './protect-pdf-ar.html', viewport: { width: 320, height: 568 }, touch: true },
  ]) {
    const context = await browser.newContext({ baseURL, viewport, isMobile: touch, hasTouch: touch });
    try {
      const page = await context.newPage();
      const { tag, dir } = webLocales.find(({ id }) => id === locale);
      const label = copies.get(locale).directory.label;
      const expected = toolUrl(null, locale) + '#tool-directory-title';
      await page.goto(route);
      await expect(page.locator('.workspace-utilities')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', tag);
      await expect(page).toHaveURL(new URL(opened, baseURL).href);
      const allTools = page.locator('.tool-back');
      await expect(allTools).toHaveText(label);
      await expect(allTools).toHaveAttribute('href', expected);
      if (touch) await allTools.tap();
      else await allTools.press('Enter');
      await expect(page).toHaveURL(new URL(expected, baseURL).href);
      await expect(page.locator('.workspace-utilities')).toBeVisible();
      const heading = page.getByRole('heading', { name: label, exact: true });
      await expect(heading).toBeInViewport();
      await expect.poll(() => heading.evaluate((element) => {
        const surface = element.closest('.discovery-scroll');
        return surface.scrollTop > 0 && Math.abs(element.getBoundingClientRect().top - surface.getBoundingClientRect().top) <= 4;
      })).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('lang', tag);
      await expect(page.locator('html')).toHaveAttribute('dir', dir);
    } finally { await context.close(); }
  }
});

test('keeps localized walkthroughs available after switching languages', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  for (const [id, content] of Object.entries(walkthroughs)) {
    await page.goto(toolUrl(id));
    await expect(page.locator('.static-tool-shell')).toHaveCount(0);
    const guide = page.locator('.tool-instructions .tool-walkthrough');
    for (const language of ['en', 'ar', 'ja', 'en']) {
      if (await page.locator('html').getAttribute('lang') !== language) await chooseLanguage(page, webLocale(language).name);
      const { heading, steps, example, result } = content[language];
      await expect(guide.getByRole('heading')).toHaveText(heading);
      await expect(guide.getByRole('listitem')).toHaveText(steps);
      await expect(guide.locator('p')).toHaveText(result);
      if (example) {
        await expect(guide.locator('pre')).toHaveAttribute('dir', 'ltr');
        expect(await guide.locator('code').textContent()).toBe(example);
      }
      await expectHorizontalFit(page, '.tool-walkthrough');
    }
  }
});

test('keeps the selected public guide section when changing languages', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(toolUrl(null, 'fr'));
  await page.getByRole('searchbox', { name: textFor('fr')('Search tools'), exact: true }).fill(copies.get('fr').tools['csv-viewer'][0]);
  await page.locator('.home-tool-results').getByRole('link', { name: copies.get('fr').tools['csv-viewer'][0], exact: true }).click();
  await page.getByRole('link', { name: textFor('fr')('Export a cell range as PDF'), exact: true }).click();
  await expect(page).toHaveURL(new URL(toolUrl('csv-viewer', 'fr') + '#' + excelRangePdfSectionId, baseURL).href);
  await chooseLanguage(page, '日本語');
  await expect(page).toHaveURL(new URL(toolUrl('csv-viewer', 'ja') + '#' + excelRangePdfSectionId, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('#' + excelRangePdfSectionId)).toHaveText(textFor('ja')('Export a cell range as PDF'));
  await expect(page.locator('#' + excelRangePdfSectionId)).toBeInViewport({ ratio: 1 });

  await page.goto(toolUrl('pdf-viewer', 'ja'));
  await page.locator('.tool-related').getByRole('link', { name: copies.get('ja').tools['split-pdf'][0], exact: true }).click();
  await expect(page).toHaveURL(new URL(toolUrl('split-pdf', 'ja') + '#' + splitBookmarkSectionId, baseURL).href);
  await chooseLanguage(page, 'العربية');
  await expect(page).toHaveURL(new URL(toolUrl('split-pdf', 'ar') + '#' + splitBookmarkSectionId, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('#' + splitBookmarkSectionId)).toHaveText(textFor('ar')('By top-level bookmarks'));
  await expect(page.locator('#' + splitBookmarkSectionId)).toBeInViewport({ ratio: 1 });
});

test('reaches localized Converters and explains the existing tool workflows', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const toolIds = ['office-to-pdf', 'pdf-to-pdfa', 'yaml-json',
    'image-converter', 'pdf-to-png', 'pdf-to-jpg', 'jpg-to-pdf', 'pdf-to-word', 'pdf-to-excel', 'pdf-to-text',
    'json-viewer', 'jsonl-viewer', 'excel-viewer', 'csv-viewer', 'csv-to-excel', 'excel-to-csv'];
  for (const { locale, viewport, touch, destination } of [
    { locale: 'pt-pt', viewport: { width: 1280, height: 800 }, touch: false, destination: 'jsonl-viewer' },
    { locale: 'ar', viewport: { width: 320, height: 568 }, touch: true, destination: 'csv-viewer' },
  ]) {
    const context = await browser.newContext({ baseURL, viewport, isMobile: touch, hasTouch: touch });
    try {
      const page = await context.newPage();
      const copy = copies.get(locale);
      const href = toolUrl(null, locale) + '#tool-group-converters';
      await page.goto(toolUrl('pdf-editor', locale));
      await expect(page.locator('.workspace-utilities')).toBeVisible();
      const header = page.getByRole('navigation', { name: copy.site.workspaces });
      const allTools = header.getByRole('link', { name: copy.directory.label, exact: true });
      if (touch) {
        await header.locator('.discovery-compact-nav > summary').tap();
        await allTools.tap();
      } else await allTools.press('Enter');
      const entry = page.locator('.tool-directory-index').getByRole('link', { name: copy.groups.converters, exact: true });
      await expect(entry).toHaveAttribute('href', '#tool-group-converters');
      if (touch) await entry.tap();
      else await entry.press('Enter');
      await expect(page).toHaveURL(new URL(href, baseURL).href);
      await expect(page.locator('.workspace-utilities')).toBeVisible();

      const group = page.getByRole('region', { name: copy.groups.converters, exact: true });
      await expect(group.getByRole('heading', { level: 3 })).toBeInViewport();
      await expect(group.locator('.tool-converter > a')).toHaveCount(toolIds.length + 1);
      const firstConversions = await group.locator('.tool-converter > a').evaluateAll(links =>
        links.slice(0, 4).map(link => link.getAttribute('href')));
      expect(firstConversions).toEqual(['office-to-pdf', 'pdf-to-word', 'pdf-to-excel', 'pdf-to-pdfa']
        .map(id => toolUrl(id, locale)));
      const drawingTitle = copy.tools['diagram-editor'][0];
      const drawingHref = toolUrl('diagram-editor', locale);
      const drawing = group.getByRole('link', { name: converterDirectoryLinkTitle('diagram-editor', locale), exact: true });
      await expect(drawing).toHaveAttribute('href', drawingHref);
      await expect(drawing).toHaveAttribute('aria-describedby', 'tool-conversion-diagram-editor');
      await expect(drawing).toHaveAccessibleDescription(/SVG \(\.svg\)/u);
      await expect(drawing).toHaveAccessibleDescription(/Mermaid \(\.mmd, \.mermaid\)/u);
      await expect(drawing).toHaveAccessibleDescription(/GraphML \(\.graphml, \.graphmlz\)/u);
      await expect(drawing).toHaveAccessibleDescription(/DXF \(\.dxf, 2D\)/u);
      await expect(drawing).toHaveAccessibleDescription(/PowerPoint \(PPTX\)/u);
      const drawingNote = group.locator('#tool-conversion-diagram-editor');
      for (const label of [copy.messages.Export, 'SVG', 'PNG', 'PDF']) await expect(drawingNote).toContainText(label);
      for (const id of toolIds) {
        const link = group.getByRole('link', { name: converterDirectoryLinkTitle(id, locale), exact: true });
        await expect(link).toHaveAttribute('href', toolUrl(id, locale));
        await expect(link).toHaveAttribute('aria-describedby', 'tool-conversion-' + id);
        const note = group.locator('#tool-conversion-' + id);
        if (['json-viewer', 'jsonl-viewer'].includes(id)) {
          for (const label of [copy.messages['Download another format'], 'CSV', 'XLSX']) {
            await expect(note).toContainText(label);
          }
          await expect(note).toContainText(id === 'json-viewer' ? /\bJSONL\b/u : /\bJSON\b/u);
        } else if (['excel-viewer', 'csv-viewer'].includes(id)) {
          await expect(link.locator('bdi[dir="ltr"]')).toHaveText('XLSX / CSV / TSV / JSON / JSONL / PDF');
          for (const label of [copy.messages['Export table'], 'XLSX', 'CSV', 'TSV', 'JSON', 'JSONL', 'PDF']) {
            await expect(note).toContainText(label);
          }
        } else {
          await expect(note).toHaveText(copy.tools[id][1]);
        }
      }
      await expectHorizontalFit(page, '.tool-converter, .tool-conversion-note');
      const guide = await group.locator('#tool-conversion-' + destination).textContent();
      const link = group.getByRole('link', { name: converterDirectoryLinkTitle(destination, locale), exact: true });
      if (touch) {
        await group.getByRole('link', { name: 'JSON / JSONL → CSV, XLSX', exact: true }).press('Enter');
        const anchor = '#tool-converters-structured';
        await expect(page).toHaveURL(new URL(toolUrl(null, locale) + anchor, baseURL).href);
        const first = group.locator(anchor);
        await expect(first).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(group.getByRole('link', { name: converterDirectoryLinkTitle('jsonl-viewer', locale), exact: true })).toBeFocused();
        const languages = languageMenu(page);
        await languages.locator('summary').tap();
        const english = languages.getByRole('link', { name: 'English', exact: true });
        const translated = toolUrl(null) + anchor;
        await expect(english).toHaveAttribute('href', translated);
        await english.tap();
        await expect(page).toHaveURL(new URL(translated, baseURL).href);
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page.locator(anchor)).toBeInViewport();
        await page.goBack();
        await expect(page).toHaveURL(new URL(toolUrl(null, locale) + anchor, baseURL).href);
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await expect(first).toBeInViewport();
        await page.reload();
        await expect(first).toBeInViewport();
        await page.goBack();
        await expect(page).toHaveURL(new URL(href, baseURL).href);
        await drawing.tap();
        await expect(page).toHaveURL(new URL(drawingHref, baseURL).href);
        await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await expect(page.getByRole('heading', { name: drawingTitle, exact: true })).toBeVisible();
        const launch = page.locator('.tool-landing').getByRole('link', { name: copy.messages['Diagram Studio'], exact: true });
        await expect(launch).toHaveAttribute('href', drawingHref + '?tool=diagram&view=projects');
        await launch.tap();
        const open = button(page, copy.messages['Open drawing file']);
        await expect(open).toBeVisible();
        const [picker] = await Promise.all([page.waitForEvent('filechooser'), open.tap()]);
        const accept = await picker.element().getAttribute('accept');
        expect(accept.split(',')).toEqual(expect.arrayContaining(['.drawio', '.excalidraw', '.svg', '.mmd', '.mermaid', '.graphml', '.graphmlz']));
        await picker.setFiles([]);
        await page.goBack();
        await expect(page).toHaveURL(new URL(drawingHref, baseURL).href);
        await page.goBack();
        await expect(page).toHaveURL(new URL(href, baseURL).href);
      }
      if (touch) await link.tap();
      else await link.click();
      await expect(page).toHaveURL(new URL(toolUrl(destination, locale), baseURL).href);
      await expect(page.getByRole('region', { name: copy.site.instructions }).getByText(guide, { exact: true })).toBeVisible();
      const back = page.locator('.tool-converters-back');
      await expect(back).toHaveAccessibleName(copy.groups.converters);
      await expect(back).toHaveAttribute('href', href);
      if (touch) await back.tap();
      else await back.press('Enter');
      await expect(page).toHaveURL(new URL(href, baseURL).href);
      await expect(group.getByRole('heading', { level: 3 })).toBeInViewport();
    } finally { await context.close(); }
  }
});

test('reaches localized File Security through the RTL directory', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const copy = copies.get('ar');
    const title = copy.tools['protect-pdf'][0];
    await page.goto('./pdf-editor-ar.html');
    await expect(page.locator('.workspace-utilities')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.locator('.discovery-compact-nav > summary').tap();
    await page.locator('.topbar').getByRole('link', { name: copy.directory.label, exact: true }).tap();
    await page.locator('.tool-directory-index').getByRole('link', { name: copy.groups['file-security'], exact: true }).tap();
    await expect(page).toHaveURL(/\/ar\.html#tool-group-file-security$/);
    await expect(page.locator('.workspace-utilities')).toBeVisible();
    const heading = page.getByRole('heading', { name: copy.groups['file-security'], exact: true });
    await expect(heading).toBeInViewport();
    await page.locator('section[aria-labelledby="tool-group-file-security"]').getByRole('link', { name: title, exact: true }).tap();
    await expect(page).toHaveURL(/\/protect-pdf-ar\.html$/);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(button(page, copy.messages['Choose PDF'])).toBeVisible();
  } finally { await context.close(); }
});

test('keeps all PDF menu links keyboard accessible with enlarged text', async ({ browser, baseURL }, info) => {
  const type = browser.browserType();
  const options = info.project.use.launchOptions || {};
  const enlarged = type.name() === 'chromium' ? await type.launch({
    ...options, args: [...(options.args || []), '--blink-settings=minimumFontSize=22'],
  }) : null;
  const context = await (enlarged || browser).newContext({ baseURL, viewport: { width: 761, height: 568 } });
  try {
    const page = await context.newPage();
    const locale = 'pt-pt';
    await page.goto(toolUrl('pdf-editor', locale));
    await expect(page.locator('.workspace-utilities')).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const summary = page.locator('.discovery-tool-menu > summary').first();
    const panel = page.locator('.discovery-tool-options').first();
    const links = panel.getByRole('link');
    const focused = () => summary.evaluate((element) => document.activeElement === element);
    for (let step = 0; step < 18 && !await focused(); step++) await page.keyboard.press('Tab');
    await expect(summary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    expect(await links.evaluateAll((items) => items.map((item) => item.getAttribute('href')))).toEqual([
      ...pdfMenuToolIds.map((id) => toolUrl(id, locale)), toolUrl(null, locale) + '#' + toolGroupHeadingId('pdf'),
    ]);
    const panelBox = await panel.boundingBox();
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(568);

    for (const link of await links.all()) {
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
    }
    expect(await page.locator('.reader-shell').evaluate((element) => element.scrollTop)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(summary).toBeFocused();
    const triggerBox = await summary.boundingBox();
    await page.mouse.click(triggerBox.x + triggerBox.width / 2, triggerBox.y + triggerBox.height / 2);
    const shortcut = panel.locator('a[href="./merge-pdf-pt-pt.html"]');
    await shortcut.scrollIntoViewIfNeeded();
    const routeBox = await shortcut.boundingBox();
    await page.mouse.click(routeBox.x + routeBox.width / 2, routeBox.y + routeBox.height / 2);
    await expect(page).toHaveURL(/\/merge-pdf-pt-pt\.html$/);
  } finally {
    await context.close();
    await enlarged?.close();
  }
});

test('protects and unlocks a real PDF from the dedicated File Security page', async ({ page }, info) => {
  test.setTimeout(55_000);
  const original = await PDFDocument.load(await fillableWorkOrderPdf());
  original.getForm().getTextField('Applicant').setText('Dispatch review');
  await original.attach(new TextEncoder().encode('Synthetic local security receipt'), 'receipt.txt');
  const originalBytes = Buffer.from(await original.save());
  const opening = 'Synthetic opening for dispatch 26!';
  const permissions = 'Synthetic permissions for dispatch 26!';
  const panel = dialog(page, 'PDF password protection');
  const choose = async (name, buffer) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose PDF').click()]);
    await picker.setFiles({ name, buffer, mimeType: 'application/pdf' });
  };
  const download = async (name) => {
    const [event] = await Promise.all([page.waitForEvent('download'), button(panel, 'Download PDF copy').click()]);
    expect(event.suggestedFilename()).toBe(name);
    const bytes = await readFile(await event.path());
    if (process.env.STRATA_PROTECTION_EVIDENCE) await writeFile(info.outputPath(name), bytes);
    return bytes;
  };

  await page.goto(toolUrl('protect-pdf'));
  await choose('Dispatch.pdf', originalBytes);
  await panel.getByLabel('Opening password', { exact: true }).fill(opening);
  await panel.getByLabel('Confirm opening password', { exact: true }).fill(opening);
  await panel.getByText('View or set the permissions password', { exact: true }).click();
  await panel.getByLabel('Permissions password', { exact: true }).fill(permissions);
  await button(panel, 'Prepare protected copy').click();
  await expect(panel.getByRole('heading', { name: 'Protected copy is verified', exact: true })).toBeVisible();
  const protectedBytes = await download('Dispatch.protected.pdf');
  const protectedPdf = await PDFDocument.load(protectedBytes, { ignoreEncryption: true });
  expect(protectedPdf.isEncrypted).toBe(true);
  const encryption = protectedPdf.context.lookup(protectedPdf.context.trailerInfo.Encrypt, PDFDict);
  expect(encryption.lookup(PDFName.of('R'), PDFNumber).asNumber()).toBe(6);
  const filter = encryption.lookup(PDFName.of('CF'), PDFDict).lookup(PDFName.of('StdCF'), PDFDict);
  expect(filter.lookup(PDFName.of('CFM'), PDFName).decodeText()).toBe('AESV3');

  await page.goto(toolUrl('unlock-pdf'));
  await choose('Dispatch.protected.pdf', protectedBytes);
  const password = page.getByLabel('PDF password', { exact: true });
  await password.fill('Incorrect local fixture credential');
  await button(page, 'Unlock').click();
  await expect(page.getByRole('alert')).toContainText('Incorrect password');
  await password.fill(opening);
  await button(page, 'Unlock').click();
  const current = panel.getByLabel('Current permissions password', { exact: true });
  await current.fill(opening);
  await button(panel, 'Prepare unlocked copy').click();
  await expect(panel.getByRole('alert')).toContainText('This password opens the PDF.');
  await current.fill(permissions);
  await button(panel, 'Prepare unlocked copy').click();
  await expect(panel.getByRole('heading', { name: 'Unlocked copy is ready', exact: true })).toBeVisible();
  const unlocked = await PDFDocument.load(await download('Dispatch.unprotected.pdf'));
  expect(unlocked.isEncrypted).toBe(false);
  expect(unlocked.getPages().map((page) => page.getCropBox())).toEqual(original.getPages().map((page) => page.getCropBox()));
  expect(unlocked.getForm().getTextField('Applicant').getText()).toBe('Dispatch review');
});

test('finds Arabic PDF password removal and delivers protected and unencrypted copies at 320 pixels', async ({ page, baseURL }, info) => {
  test.setTimeout(65_000);
  const id = 'unlock-pdf';
  const lang = 'ar';
  const tr = textFor(lang);
  const original = await PDFDocument.load(await fillableWorkOrderPdf());
  original.getForm().getTextField('Applicant').setText('Field review');
  const originalBytes = Buffer.from(await original.save());
  const permissions = 'Synthetic permissions for two local copies';
  const panel = dialog(page, tr('PDF password protection'));
  const choose = async (name, buffer) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).click()]);
    await picker.setFiles({ name, buffer, mimeType: 'application/pdf' });
  };
  const download = async (name) => {
    const [event] = await Promise.all([page.waitForEvent('download'), button(panel, tr('Download PDF copy')).click()]);
    expect(event.suggestedFilename()).toBe(name);
    const bytes = await readFile(await event.path());
    if (process.env.STRATA_PROTECTION_EVIDENCE) await writeFile(info.outputPath(name), bytes);
    return bytes;
  };
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(toolUrl(null, lang));
  const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
  await search.fill('إزالة كلمة مرور PDF');
  const target = toolUrl(id, lang);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', target);
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(target, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.tool-instructions li')).toHaveText(copies.get(lang).tools[id].slice(2));
  await expectHorizontalFit(page, '.tool-landing, .tool-instructions');

  await choose('Field-review.pdf', originalBytes);
  await expect(page.getByText(tr('This PDF has no password. You can use it as it is.'))).toBeVisible();
  await page.goto(toolUrl('protect-pdf', lang));
  await choose('Field-review.pdf', originalBytes);
  await expect(panel).toHaveCSS('direction', 'rtl');
  await panel.getByRole('checkbox', { name: tr('Require a password to open the PDF'), exact: true }).uncheck();
  await expect(panel.getByText(tr('The copy stays encrypted and opens without a password. Choose at least one permission restriction.'),
    { exact: true })).toBeVisible();
  await panel.getByLabel(tr('Permissions password'), { exact: true }).fill(permissions);
  const prepareProtected = button(panel, tr('Prepare protected copy'));
  await prepareProtected.click();
  await expect(panel.getByRole('alert')).toHaveText(tr('Choose at least one restriction or require an opening password.'));
  await panel.getByRole('checkbox', { name: tr('Allow copying and extracting content'), exact: true }).uncheck();
  await prepareProtected.click();
  await expect(panel.getByRole('heading', { name: tr('Protected copy is verified'), exact: true })).toBeVisible();
  await expect(panel.getByText(tr('Opens without a password'), { exact: true })).toBeVisible();
  const protectedBytes = await download('Field-review.protected.pdf');
  const protectedDocument = await PDFDocument.load(protectedBytes, { ignoreEncryption: true });
  expect(protectedDocument.isEncrypted).toBe(true);
  const encrypt = protectedDocument.context.lookup(protectedDocument.context.trailerInfo.Encrypt, PDFDict);
  expect(encrypt.lookup(PDFName.of('P'), PDFNumber).asNumber() & 16).toBe(0);

  await page.goto(target);
  await choose('Field-review.protected.pdf', protectedBytes);
  await expect(button(panel, tr('Prepare unlocked copy'))).toBeVisible();
  await expect(page.getByLabel(tr('PDF password'), { exact: true })).toHaveCount(0);
  await expectHorizontalFit(page, '.pdf-protection-dialog, .protection-columns, .protection-actions');
  const prepareCopy = button(panel, tr('Prepare unlocked copy'));
  await prepareCopy.click();
  await expect(panel.getByRole('alert')).toHaveText(tr('Enter the current permissions password.'));
  if (process.env.STRATA_PROTECTION_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-permission.png') });
  await panel.getByLabel(tr('Current permissions password'), { exact: true }).fill(permissions);
  await prepareCopy.click();
  await expect(panel.getByRole('heading', { name: tr('Unlocked copy is ready'), exact: true })).toBeVisible();
  if (process.env.STRATA_PROTECTION_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-unprotected.png') });
  const unlocked = await PDFDocument.load(await download('Field-review.unprotected.pdf'));
  expect(unlocked.isEncrypted).toBe(false);
  expect(unlocked.getPages().map((page) => page.getCropBox())).toEqual(original.getPages().map((page) => page.getCropBox()));
  expect(unlocked.getForm().getTextField('Applicant').getText()).toBe('Field review');
});

for (const [locale, phrase, width, height] of [
  ['ar', 'تعيين صفحة فتح ملف PDF', 320, 720],
  ['de', 'PDF Startseite festlegen', 1440, 900],
]) {
  test('sets the native PDF opening page and zoom from the localized landing in ' + locale, async ({ page, baseURL }, info) => {
    test.setTimeout(65_000);
    const id = 'pdf-opening-view';
    const tr = textFor(locale);
    const copy = copies.get(locale).tools[id];
    const number = new Intl.NumberFormat(webLocale(locale).tag);
    const source = Buffer.from(await openingViewFixture({ startPage: 2 }));
    await page.setViewportSize({ width, height });
    await page.goto(toolUrl(null, locale));
    const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
    await search.fill(phrase);
    const path = toolUrl(id, locale);
    await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', path);
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(path, baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy[0]);
    await expect(page.locator('.tool-instructions li')).toHaveText(copy.slice(2));
    await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');

    if (locale === 'ar') {
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).click()]);
      await picker.setFiles({ name: 'Field route.pdf', buffer: source, mimeType: 'application/pdf' });
    } else {
      await page.evaluate((bytes) => {
        const files = new DataTransfer();
        files.items.add(new File([Uint8Array.from(bytes)], 'Field route.pdf', { type: 'application/pdf' }));
        window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }));
      }, [...source]);
    }
    const settings = dialog(page, tr('Edit document properties'));
    await expect(settings).toHaveCSS('direction', webLocale(locale).dir);
    await expect(button(settings, tr('Opening view'))).toHaveAttribute('aria-pressed', 'true');
    const start = settings.getByRole('textbox', { name: tr('Starting page'), exact: true });
    const choose = button(settings, tr('Use page'));
    await expect(start).toBeFocused();
    await start.fill('A-1');
    await choose.click();
    const physical = tr('Physical page {page}', '', { page: number.format(4) });
    const match = settings.getByRole('button', { name: 'A-1 ' + physical, exact: true });
    await expect(match).toBeVisible();
    await match.click();
    await start.fill('#5');
    await choose.click();
    await expect(start).toHaveValue('Valve-β');

    await settings.getByRole('combobox', { name: tr('Opening magnification'), exact: true }).selectOption('custom');
    await settings.getByRole('spinbutton', { name: tr('Zoom percentage'), exact: true }).fill('175');
    await settings.getByRole('combobox', { name: tr('Navigation on open'), exact: true }).selectOption('UseThumbs');
    await settings.getByRole('combobox', { name: tr('Page layout'), exact: true }).selectOption('TwoPageRight');
    const preview = settings.getByRole('region', { name: tr('Opening location preview'), exact: true });
    await expect(preview.locator('.opening-view-preview-stage')).toHaveCSS('direction', 'ltr');
    await button(settings, tr('Set a point on the page')).click();
    await button(preview, tr('Choose the starting point on the preview')).press('Enter');
    await expectHorizontalFit(page, '.document-properties-dialog, .opening-view-controls, .opening-view-preview');
    await button(settings, tr('Review corrected copy')).click();
    const changeReport = settings.getByRole('region', { name: tr('Verified changes'), exact: true });
    await expect(changeReport).toContainText(tr('Page {page}', '', { page: number.format(5) }) + ' · ' + number.format(175) + '%');
    const [download] = await Promise.all([page.waitForEvent('download'), button(settings, tr('Download corrected copy')).click()]);
    const bytes = await readFile(await download.path());
    expect(download.suggestedFilename()).toBe('Field route.properties.pdf');
    const properties = await inspectPdfProperties(bytes);
    expect(properties).toMatchObject({ openingTarget: { page: 5, type: 'XYZ' }, openingLayout: 'TwoPageRight', openingPanel: 'UseThumbs' });
    expect(properties.openingTarget.values.slice(0, 2).every(Number.isFinite)).toBe(true);
    expect(properties.openingTarget.values[2]).toBe(1.75);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(info.outputPath('source.pdf'), source);
      await writeFile(info.outputPath('opened.properties.pdf'), bytes);
      await page.screenshot({ path: info.outputPath('verified-opening-view.png') });
    }

    await page.goto(toolUrl('pdf-viewer', locale));
    await page.locator('input[type=file]').first().setInputFiles({ name: download.suggestedFilename(), buffer: bytes, mimeType: 'application/pdf' });
    await expect(page.locator('.pdf-location-target')).toContainText('Valve-β');
    await expect(settings).toHaveCount(0);
  });
}

test('changes the document title from a localized PDF title landing', async ({ page, baseURL }, info) => {
  test.setTimeout(50_000);
  const locale = 'ar';
  const id = 'pdf-document-title';
  const tr = textFor(locale);
  const copy = copies.get(locale).tools[id];
  const original = await PDFDocument.load(await openingViewFixture({ startPage: 2, layout: 'OneColumn', panel: 'UseOutlines' }),
    { updateMetadata: false });
  original.setAuthor('Records team');
  await original.attach('Source title acceptance', 'title-proof.txt', { mimeType: 'text/plain' });
  const source = Buffer.from(await original.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const before = await inspectPdfProperties(source);
  const newTitle = 'مراجعة الميدان · 样件 & <نسخة> 📄';
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(toolUrl(null, locale));
  const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
  await search.fill('تغيير عنوان مستند PDF');
  const target = toolUrl(id, locale);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', target);
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(target, baseURL).href);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy[0]);
  await expect(page.locator('.tool-instructions li')).toHaveText(copy.slice(2));
  await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');

  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).click()]);
  await picker.setFiles({ name: 'Field catalog.pdf', buffer: source, mimeType: 'application/pdf' });
  const settings = dialog(page, tr('Edit document properties'));
  await expect(settings).toHaveCSS('direction', 'rtl');
  await expect(button(settings, tr('Title and language'))).toHaveAttribute('aria-pressed', 'true');
  const title = settings.getByRole('textbox', { name: tr('Document title'), exact: true });
  await expect(title).toBeFocused();
  await title.fill(newTitle);
  await settings.getByRole('checkbox', { name: tr('Display the document title in PDF readers'), exact: true }).check();
  await expectHorizontalFit(page, '.document-properties-dialog, .document-properties-field');
  await button(settings, tr('Review corrected copy')).click();
  const changes = settings.getByRole('region', { name: tr('Verified changes'), exact: true });
  await expect(changes.getByText(newTitle, { exact: true }).first()).toBeVisible();
  await expect(changes.getByText(tr('Show title'), { exact: true })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(settings, tr('Download corrected copy')).click()]);
  expect(download.suggestedFilename()).toBe('Field catalog.properties.pdf');
  const output = await readFile(await download.path());
  expect(await inspectPdfProperties(output)).toMatchObject({
    status: 'ready', title: newTitle, legacyTitle: newTitle, displayTitle: true,
    effectiveVersion: before.effectiveVersion, pages: before.pages, openingTarget: before.openingTarget,
    openingAction: before.openingAction, openingLayout: before.openingLayout, openingPanel: before.openingPanel,
  });
  const reopened = await PDFDocument.load(output, { updateMetadata: false, throwOnInvalidObject: true });
  expect(reopened.getAuthor()).toBe('Records team');
  expect(reopened.getForm().getTextField('dispatch-id').getText()).toBe('00041');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(info.outputPath('title-source.pdf'), source);
    await writeFile(info.outputPath('title-copy.pdf'), output);
    await page.screenshot({ path: info.outputPath('ar-title-delivery.png') });
  }
});

test('changes native PDF reader page labels from the localized landing and preserves printed numbers', async ({ browser, baseURL }, info) => {
  test.setTimeout(55_000);
  const locale = 'ar';
  const id = 'pdf-page-labels';
  const tr = textFor(locale);
  const copy = copies.get(locale).tools[id];
  const number = new Intl.NumberFormat(webLocale(locale).tag).format;
  const original = await PDFDocument.load(await navigationPacketPdf(), { updateMetadata: false });
  const font = await original.embedFont(StandardFonts.Helvetica);
  for (const index of [6, 7]) original.getPage(index).drawText('Printed footer ' + (index + 1), { font, x: 50, y: 32 });
  const source = Buffer.from(await original.save({ updateFieldAppearances: false }));
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto(toolUrl(null, locale));
    const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
    await search.fill('تغيير تسميات صفحات PDF');
    const target = toolUrl(id, locale);
    await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', target);
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(target, baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy[0]);
    await expect(page.locator('.tool-instructions li')).toHaveText(copy.slice(2));
    await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');

    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).tap()]);
    await picker.setFiles({ name: 'Navigation packet.pdf', buffer: source, mimeType: 'application/pdf' });
    const labels = dialog(page, tr('Reader page labels'));
    await expect(labels).toBeVisible({ timeout: 20_000 });
    await expect(labels).toHaveCSS('direction', 'rtl');
    await expect(labels.getByRole('region', { name: tr('Label ranges') })).toContainText(tr('{count} pages', '', { count: number(8) }));
    await labels.getByRole('spinbutton', { name: tr('First physical page') }).fill('7');
    await labels.getByRole('spinbutton', { name: tr('Last physical page') }).fill('8');
    const style = labels.getByRole('combobox', { name: tr('Label style'), exact: true });
    await expect(style.getByRole('option', { name: tr('Lowercase Roman (i, ii, iii)'), exact: true })).toHaveCount(1);
    await style.selectOption('decimal');
    await labels.getByRole('textbox', { name: tr('Prefix (optional)') }).fill('A-');
    await labels.getByRole('spinbutton', { name: tr('Starting number') }).fill('4');
    await expect(labels.locator('.page-labels-examples')).toContainText('A-4');
    await expect(labels.locator('.page-labels-examples')).toContainText('A-5');
    await expectHorizontalFit(page, '.page-labels-dialog, .page-labels-layout, .page-labels-fields');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-label-preview.png') });
    const save = button(labels, tr('Download labelled PDF copy'));
    await expect(save).toBeDisabled();
    await button(labels, tr('Stage range')).tap();
    await expect(labels.getByRole('status')).toContainText(tr('Range staged. You can set another range.'));
    const [download] = await Promise.all([page.waitForEvent('download'), save.tap()]);
    expect(download.suggestedFilename()).toBe('Navigation packet-navigation-labels.pdf');
    const output = await readFile(await download.path());

    const native = getDocument({ data: Uint8Array.from(output), verbosity: 0 });
    try {
      const pdf = await native.promise;
      expect(await pdf.getPageLabels()).toEqual(['i', 'ii', '1', '2', 'Divider', 'Divider', 'A-4', 'A-5']);
      for (const position of [7, 8]) {
        const contents = await (await pdf.getPage(position)).getTextContent();
        expect(contents.items.map(({ str }) => str).join(' ')).toContain('Printed footer ' + position);
      }
    } finally { await native.destroy(); }
    await page.goto(toolUrl('pdf-viewer', locale));
    await page.locator('input[type=file]').first().setInputFiles({ name: download.suggestedFilename(), buffer: output, mimeType: 'application/pdf' });
    await button(page, tr('Open page jump')).tap();
    const jump = dialog(page, tr('Jump to page')).getByRole('textbox', { name: tr('Jump to page'), exact: true });
    await jump.fill('A-4');
    await jump.press('Enter');
    await expect(page.locator('.pdf-location-target')).toContainText('A-4');
    await expect(page.locator('.pdf-location-count')).toContainText(tr('Page {page} of {total}', '', { page: number(7), total: number(8) }));
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(info.outputPath('original-navigation-packet.pdf'), source);
      await writeFile(info.outputPath('updated-navigation-packet.pdf'), output);
      await page.screenshot({ path: info.outputPath('ar-label-navigation.png') });
    }
  } finally { await context.close(); }
});

test('prints PDF page numbers from the localized landing while keeping the cover and navigation labels', async ({ browser, baseURL }, info) => {
  test.setTimeout(65_000);
  const locale = 'ar';
  const id = 'add-page-numbers-to-pdf';
  const tr = textFor(locale);
  const number = new Intl.NumberFormat(webLocale(locale).tag).format;
  const source = Buffer.from(await navigationPacketPdf());
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto(toolUrl(null, locale));
    const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
    await search.fill('ترقيم PDF مع تخطي الغلاف');
    const target = toolUrl(id, locale);
    await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', target);
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(target, baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale).tools[id][0]);
    await expect(page.locator('.tool-instructions li')).toHaveText(copies.get(locale).tools[id].slice(2));
    await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');

    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).tap()]);
    await picker.setFiles({ name: 'Navigation packet.pdf', buffer: source, mimeType: 'application/pdf' });
    const labels = dialog(page, tr('Headers, footers and page numbers'));
    await expect(labels).toBeVisible({ timeout: 20_000 });
    await expect(labels).toHaveCSS('direction', 'rtl');
    const skip = button(labels, tr('Skip cover'));
    await skip.tap();
    await expect(labels.getByRole('textbox', { name: tr('Pages to label'), exact: true })).toHaveValue('2-');
    await expect(labels.getByText(tr('{count} pages selected', '', { count: number(7) }), { exact: true })).toBeVisible();
    const positions = await Promise.all(['Footer left', 'Footer center', 'Footer right']
      .map((label) => labels.getByRole('textbox', { name: tr(label), exact: true }).boundingBox()));
    expect(positions[0].x).toBeLessThan(positions[1].x);
    expect(positions[1].x).toBeLessThan(positions[2].x);
    const footer = labels.getByRole('textbox', { name: tr('Footer center'), exact: true });
    await footer.fill('PRINTED PAGE');
    await button(labels, tr('Page number')).tap();
    await expect(footer).toHaveValue('PRINTED PAGE {page}');
    await labels.getByRole('spinbutton', { name: tr('Starting number'), exact: true }).fill('9');
    const examples = labels.getByRole('region', { name: tr('First and last labels'), exact: true });
    const format = labels.getByRole('combobox', { name: tr('Number format'), exact: true });
    await expect(format).toHaveValue('arab');
    await expect(examples.getByText('PRINTED PAGE ٩', { exact: true })).toBeVisible();
    await expect(examples.getByText('PRINTED PAGE ١٥', { exact: true })).toBeVisible();
    await format.selectOption('decimal');
    await expect(examples.getByText('PRINTED PAGE 9', { exact: true })).toBeVisible();
    await expect(examples.getByText('PRINTED PAGE 15', { exact: true })).toBeVisible();
    await expectHorizontalFit(page, '.running-label-dialog, .running-slot-grid, .running-label-settings');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-printed-settings.png') });

    await button(labels, tr('Preview changes')).tap();
    const preview = labels.getByRole('region', { name: tr('Header and footer preview'), exact: true });
    await expect(preview).toBeVisible({ timeout: 20_000 });
    await expect(labels.getByText(tr('Changed pages in preview: {count}', '', { count: number(7) }), { exact: true })).toBeVisible();
    const download = button(labels, tr('Download PDF copy'));
    await expect(download).toBeEnabled();
    await expectHorizontalFit(page, '.running-label-dialog, .running-label-result');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('ar-printed-preview.png') });
    const [saved] = await Promise.all([page.waitForEvent('download'), download.tap()]);
    expect(saved.suggestedFilename()).toBe('Navigation packet-numbered.pdf');
    const bytes = await readFile(await saved.path());
    const native = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
    try {
      const pdf = await native.promise;
      expect(await pdf.getPageLabels()).toEqual(['i', 'ii', '1', '2', 'Divider', 'Divider', 'A-1', 'A-2']);
      for (const pageNumber of [1, 2, 8]) {
        const content = await (await pdf.getPage(pageNumber)).getTextContent();
        const text = content.items.map(({ str }) => str).join(' ');
        if (pageNumber === 1) expect(text).not.toContain('PRINTED PAGE');
        else expect(text).toContain('PRINTED PAGE ' + (pageNumber + 7));
      }
    } finally { await native.destroy(); }
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(info.outputPath('single-original.pdf'), source);
      await writeFile(info.outputPath('single-printed.pdf'), bytes);
    }
  } finally { await context.close(); }
});

test('keeps localized desktop tool labels and keyboard menus inside the header', async ({ page }) => {
  for (const locale of ['en', 'ar', 'pt-pt']) {
    await page.goto('./' + locale + '.html');
    const header = page.locator('.topbar');
    const menu = header.locator('.discovery-tool-menu').nth(1);
    const summary = menu.locator('summary');
    await expect(summary).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    for (const width of [1121, 1312, 1440, 1800]) {
      await page.setViewportSize({ width, height: 820 });
      const { top, bottom, headerBottom, left, right, lines } = await summary.evaluate((control) => {
        const { top, bottom, left, right } = control.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(control.firstChild);
        return { top, bottom, left, right, headerBottom: control.closest('header').getBoundingClientRect().bottom,
          lines: new Set(Array.from(range.getClientRects(), (box) => Math.round(box.top))).size };
      });
      expect(top, locale + ' at ' + width).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(headerBottom);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(width);
      expect(lines).toBe(1);
      for (const group of await header.locator('.discovery-wide-nav .discovery-tool-menu > summary').all()) {
        await expect(group).toBeInViewport();
      }
      await expect(header.locator('.discovery-directory-link')).toBeInViewport();
      await expect(header.locator('.discovery-wide-nav .discovery-converters-link')).toBeInViewport();
    }
    await page.setViewportSize({ width: 1312, height: 820 });
    await summary.press('Enter');
    await expect(menu).toHaveAttribute('open', '');
    await page.keyboard.press('Tab');
    await expect(menu.locator('a[href="' + toolUrl('json-viewer', locale) + '"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).not.toHaveAttribute('open');
    await expect(summary).toBeFocused();
  }
});

test('suggests the first supported legacy browser language on the English home page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.addInitScript(() => Object.defineProperty(navigator, 'languages', { get: () => ['iw-IL', 'de-DE'] }));
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const option = page.locator('.home-language-suggestion a');
  await expect(option).toHaveAttribute('href', './he.html');
  await expect(option).toHaveText('עברית');
  await option.click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'he');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
});

test('keeps the first file action in place for UK English and a suggested language', async ({ browser, baseURL }) => {
  const settings = { baseURL, viewport: { width: 320, height: 680 } };
  const english = await browser.newPage({ ...settings, locale: 'en-GB', timezoneId: 'Europe/London' });
  const malay = await browser.newPage({ ...settings, locale: 'ms-MY' });
  const firstAction = async (page) => {
    await page.goto('./?source=bookmark');
    await expect(page.locator('.home-tool-search input')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    return page.locator('.home-open').boundingBox();
  };
  try {
    const standard = await firstAction(english);
    await expect(english.locator('html')).toHaveAttribute('lang', 'en');
    await expect(english.locator('.home-language-suggestion')).toHaveCount(0);
    const search = english.locator('.home-tool-search input');
    await search.fill('convert latex zip to pdf');
    await search.press('Enter');
    await expect(english).toHaveURL(new URL('./latex-zip-to-pdf-en.html', baseURL).href);

    const translated = await firstAction(malay);
    expect(translated.y).toBeCloseTo(standard.y, 0);
    const region = malay.getByRole('region', { name: 'Language suggestion' });
    const option = region.getByRole('link', { name: 'Bahasa Melayu (Malaysia)' });
    await expectHorizontalFit(malay, '.home-tool-search input, .home-language-suggestion, .home-language-suggestion a');
    await malay.locator('.home-convert-link').click();
    const section = '#' + toolGroupHeadingId('converters');
    await expect(option).toHaveAttribute('href', './ms-my.html?source=bookmark' + section);
    await malay.evaluate(() => { location.hash = 'unknown'; });
    await expect(option).toHaveAttribute('href', './ms-my.html?source=bookmark');
    await button(region, 'Dismiss language suggestion').press('Enter');
    await expect(region).toHaveCount(0);
    await expect(languageMenu(malay).locator('summary')).toBeFocused();
  } finally {
    await Promise.all([english.close(), malay.close()]);
  }
});

test('keeps the canonical homepage before a visitor chooses a suggested language', async ({ browser, baseURL }) => {
  const chinese = await browser.newPage({ baseURL, locale: 'zh-CN', viewport: { width: 320, height: 568 } });
  const noScript = await browser.newPage({ baseURL, locale: 'zh-CN', javaScriptEnabled: false });
  const arabic = await browser.newPage({ baseURL, locale: 'ar-SA', viewport: { width: 320, height: 568 } });
  const fallback = await browser.newPage({ baseURL, locale: 'fi-FI' });
  const root = new URL('./?source=bookmark#tool-directory-title', baseURL).href;
  const canonical = (page) => page.locator('head link[rel="canonical"]');
  const suggestion = (page) => page.getByRole('region', { name: 'Language suggestion' });
  try {
    await noScript.goto(root);
    await expect(noScript).toHaveURL(root);
    await expect(noScript.locator('html')).toHaveAttribute('lang', 'en');
    const before = await canonical(noScript).evaluateAll((links) => links.map((link) => link.href));
    if (process.env.STRATA_SITE_URL) expect(before).toEqual([new URL(process.env.STRATA_SITE_URL.trim()).href]);

    await chinese.goto(root);
    await expect(suggestion(chinese).getByRole('link', { name: '简体中文' })).toHaveAttribute('href',
      './zh.html?source=bookmark#tool-directory-title');
    await expect(chinese).toHaveURL(root);
    await expect(chinese.locator('html')).toHaveAttribute('lang', 'en');
    expect(await canonical(chinese).evaluateAll((links) => links.map((link) => link.href))).toEqual(before);
    await expect(chinese.getByRole('heading', { level: 1 })).toHaveText(copies.get('en').directory.heading);
    const dismiss = button(suggestion(chinese), 'Dismiss language suggestion');
    await dismiss.press('Enter');
    await expect(suggestion(chinese)).toHaveCount(0);
    await expect(languageMenu(chinese).locator('summary')).toBeFocused();
    await chinese.reload();
    await expect(chinese.locator('.static-tool-shell')).toHaveCount(0);
    await expect(suggestion(chinese)).toHaveCount(0);
    await expect(chinese).toHaveURL(root);

    await arabic.addInitScript(() => Object.defineProperty(navigator, 'languages', { value: ['fi-FI', 'ar-SA'] }));
    await arabic.goto(root);
    const option = suggestion(arabic).getByRole('link', { name: 'العربية' });
    await expect(option).toHaveAttribute('lang', 'ar');
    await expectHorizontalFit(arabic, '.home-language-suggestion, .home-language-suggestion a, .home-language-suggestion button');
    await option.press('Enter');
    await expect(arabic).toHaveURL(new URL('./ar.html?source=bookmark#tool-directory-title', baseURL).href);
    await expect(arabic.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(arabic.locator('html')).toHaveAttribute('dir', 'rtl');
    await chooseLanguage(arabic, 'English');
    await expect(arabic).toHaveURL(new URL('./#tool-directory-title', baseURL).href);
    await arabic.reload();
    await expect(arabic.locator('.static-tool-shell')).toHaveCount(0);
    await expect(suggestion(arabic)).toHaveCount(0);
    await expect(arabic.getByRole('heading', { level: 1 })).toHaveText(copies.get('en').directory.heading);

    await fallback.goto('./');
    await expect(fallback).toHaveURL(new URL('./', baseURL).href);
    await expect(fallback.locator('.static-tool-shell')).toHaveCount(0);
    await expect(suggestion(fallback)).toHaveCount(0);
    await expect(fallback.getByRole('heading', { level: 1 })).toHaveText(copies.get('en').directory.heading);
    await fallback.goto('./?lang=ja&source=bookmarked-workbench');
    await expect(fallback).toHaveURL(new URL('./ja.html?source=bookmarked-workbench', baseURL).href);
    await expect(fallback.locator('html')).toHaveAttribute('lang', 'ja');
  } finally {
    await Promise.all([chinese.close(), noScript.close(), arabic.close(), fallback.close()]);
  }
});

test('preserves an open file when the visitor switches the homepage language', async ({ page, baseURL }) => {
  const source = '{"status":"still in this tab","count":9007199254740993}\n';
  const query = '?source=language-change#tool-directory-title';
  await page.goto('./' + query);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'local-only.json', mimeType: 'application/json', buffer: Buffer.from(source),
  });
  const file = page.getByRole('heading', { name: 'local-only', exact: true });
  await expect(file).toBeVisible();
  await chooseLanguage(page, '日本語');
  await expect(page).toHaveURL(new URL('./ja.html' + query, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(file).toBeVisible();
  await chooseLanguage(page, 'English');
  await expect(page).toHaveURL(new URL('./' + query, baseURL).href);
  await expect(file).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(await readFile(await download.path(), 'utf8')).toBe(source);
});

test('opens a dedicated JSON tool from the directory on a narrow screen and switches its language', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('./');
  await expect(page.getByRole('heading', { name: copies.get('en').directory.heading })).toBeVisible();
  await chooseLanguage(page, '简体中文');
  await expect(page).toHaveURL(/\/zh\.html$/);
  await page.locator('section[aria-labelledby="' + toolGroupHeadingId('structured') + '"]')
    .getByRole('link', { name: '在线 JSON 查看器 · 树形视图', exact: true }).click();
  await chooseLanguage(page, 'English');
  await expect(page).toHaveURL(/\/json-viewer-en\.html$/);
  await expect(page.getByRole('heading', { name: 'Online JSON Viewer and Tree Explorer' })).toBeVisible();
  const choose = button(page, 'Choose JSON file');
  expect((await choose.boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await button(page, 'Try an example').click();
  await expect(page.getByRole('heading', { name: 'mint-journal', exact: true })).toBeVisible();
  await button(page, 'Close file').click();
  await expect(choose).toBeVisible();
});

async function expectHorizontalFit(page, selector) {
  const result = await page.locator(selector).evaluateAll((nodes) => {
    const width = document.documentElement.clientWidth;
    return nodes.flatMap((node) => {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return [];
      return rect.left < -1 || rect.right > width + 1 || node.scrollWidth > node.clientWidth + 1 ?
        [{ text: node.innerText?.slice(0, 70), left: rect.left, right: rect.right, width,
          scroll: node.scrollWidth, client: node.clientWidth }] : [];
    });
  });
  expect(result).toEqual([]);
}

async function expectDocumentHeadingFit(page) {
  const controls = '.document-actions > button, .document-actions .button-cluster > button, .document-actions summary';
  await expectHorizontalFit(page, '.document-heading, .document-ident, .document-actions, ' + controls);
  const hidden = await page.locator('.document-heading').evaluate((heading, controls) => {
    const identity = heading.querySelector('.document-ident').getBoundingClientRect();
    return [...heading.querySelectorAll(controls)].filter((control) => {
      const { left, top, right, bottom, width, height } = control.getBoundingClientRect();
      if (!width || !height) return false;
      const overlapsIdentity = left < identity.right && right > identity.left && top < identity.bottom && bottom > identity.top;
      return overlapsIdentity || !control.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    }).map((control) => control.getAttribute('aria-label') ?? control.textContent.trim());
  }, controls);
  expect(hidden).toEqual([]);
}

async function expectWholeWords(page, selector) {
  const brokenWords = await page.locator(selector).evaluateAll((controls) => {
    const words = new Intl.Segmenter(document.documentElement.lang, { granularity: 'word' });
    return controls.flatMap((control) => {
      const broken = [];
      const text = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        for (const { segment, index, isWordLike } of words.segment(node.textContent)) {
          if (!isWordLike) continue;
          const word = document.createRange();
          word.setStart(node, index);
          word.setEnd(node, index + segment.length);
          const lines = new Set([...word.getClientRects()].map((box) => Math.round(box.top)));
          if (lines.size > 1) broken.push(segment);
        }
      }
      return broken;
    });
  });
  expect(brokenWords).toEqual([]);
}

for (const locale of webLocales) {
  test(`reflows the longest tool controls and downloads JSON in ${locale.tag}`, async ({ page }) => {
    const copy = copies.get(locale.id);
    const tr = (english, chinese) => copy.messages[english] ?? (locale.base === 'zh' ? chinese : english);
    await page.setViewportSize({ width: 320, height: 700 });
    const long = Object.entries(copy.tools).sort(([, a], [, b]) => b[0].length - a[0].length)[0][0];
    await page.goto(toolUrl(long, locale.id));
    await expect(page.locator('.tool-intro h1')).toHaveText(copy.tools[long][0]);
    await expect(page.locator('html')).toHaveAttribute('lang', locale.tag);
    await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
    const toolbar = '.topbar-inner, .workspace-tabs, .workspace-tabs :is(button,a), .workspace-utilities';
    await expectHorizontalFit(page, toolbar + ', .tool-intro h1, .tool-page-actions > button, .tool-related a');
    await expectWholeWords(page, '.workspace-tabs :is(button,a)');
    await languageMenu(page).locator('summary').click();
    await expect(languageMenu(page).getByRole('link', { name: locale.name, exact: true })).toHaveAttribute('aria-current', 'page');
    await expectHorizontalFit(page, '.language-menu, .language-menu a');
    await page.keyboard.press('Escape');
    await expect(languageMenu(page).locator('summary')).toBeFocused();
    await expect(languageMenu(page)).not.toHaveAttribute('open', '');

    await page.setViewportSize({ width: 640, height: 900 });
    await page.locator('html').evaluate((html) => { html.style.zoom = '2'; });
    await expectHorizontalFit(page, toolbar + ', .tool-intro h1, .tool-page-actions > button');
    await expectWholeWords(page, '.workspace-tabs :is(button,a)');
    await button(page, tr('Workspace guide', '使用指南')).click();
    const guide = dialog(page, tr('Workspace guide', '使用指南'));
    await expect(guide.getByText(tr('Save and export drawings', '保存与导出绘图'), { exact: true })).toBeVisible();
    await expectHorizontalFit(page, 'dialog[open], .workspace-guide dt, .workspace-guide dd');
    const guideBox = await guide.boundingBox();
    expect(guideBox.y).toBeGreaterThanOrEqual(0);
    expect(guideBox.y + guideBox.height).toBeLessThanOrEqual(900);
    await button(guide, tr('Done', '关闭')).click();

    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(toolUrl('json-formatter', locale.id));
    await button(page, tr('Paste JSON', '粘贴 JSON')).click();
    const paste = page.locator('.formatter-paste');
    const content = '{"id":9007199254740993,"label":"Résumé 核對 العربية"}';
    await paste.getByRole('textbox', { name: tr('Pasted content', '粘贴的内容'), exact: true }).fill(content);
    await button(paste, tr('Open pasted content', '打开这段内容')).click();
    const formatter = page.getByRole('region', { name: tr('Format JSON', '格式化 JSON'), exact: true });
    await expect(formatter).toBeVisible();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expectHorizontalFit(page, '.json-formatter, .formatter-tools button');
    await button(formatter, tr('JSON · Compact', 'JSON · 紧凑排版')).click();
    const [download] = await Promise.all([page.waitForEvent('download'), button(formatter, tr('Download JSON', '下载 JSON')).click()]);
    expect((await readFile(await download.path(), 'utf8')).trim()).toBe(content);
    const branches = new Intl.NumberFormat(locale.tag).format(2);
    await expect(page.locator('.file-meta')).toContainText(tr('{count} branches', '{count} 个主要分支').replace('{count}', () => branches));
    const requested = tr('Download requested for {name}. Check your browser downloads.', '已请求下载 {name}。请检查浏览器的下载记录。');
    await expect(page.getByText(requested.replace('{name}', () => download.suggestedFilename()), { exact: true })).toBeVisible();

    const pdf = await pdfSample();
    await page.goto(toolUrl('pdf-viewer', locale.id));
    await page.getByLabel(tr('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
      name: 'révision-原文.pdf', mimeType: 'application/pdf', buffer: pdf,
    });
    const savePdf = button(page, tr('Download this PDF', '下载这个 PDF'));
    const [original] = await Promise.all([page.waitForEvent('download'), savePdf.click()]);
    expect(await readFile(await original.path())).toEqual(pdf);
    await expect(page.getByText(requested.replace('{name}', () => original.suggestedFilename()), { exact: true })).toBeVisible();
  });
}

for (const locale of webLocales) {
  test(`localizes and downloads a verified split in ${locale.tag}`, async ({ page }) => {
    const tr = textFor(locale.id);
    const format = new Intl.NumberFormat(locale.tag).format;
    const digits = { ar: '٢', th: '๒', hi: '२', 'zh-hant': '２', bn: '২', fa: '۲', ur: '۲', ta: '௨' };
    await page.setViewportSize({ width: 320, height: 720 });
    const split = await openLocalizedSplit(page, locale.id, await splitFixture());
    const count = split.getByRole('textbox', { name: tr('Pages per PDF', '每份 PDF 的页数'), exact: true });
    const submit = button(split, tr('Download ZIP', '下载 ZIP'));
    const preview = split.getByRole('region', { name: tr('Split preview', '拆分预览'), exact: true });
    await expect(split).toHaveAttribute('dir', locale.dir);
    await expect(count).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('.reader-document-view')).toHaveAttribute('dir', locale.dir);
    await count.fill('0');
    await expect(submit).toBeDisabled();
    await expect(split.getByText(tr('Enter a whole number from 1 to {max}.', '输入 1 至 {max} 之间的整数。',
      { max: format(7) }), { exact: true })).toBeVisible();
    await count.fill('1');
    await expect(preview.getByRole('listitem')).toHaveCount(6);
    const items = tr('files', '文件');
    await expect(preview.getByText(tr('{first}–{last} of {count} {items}', '{first}–{last} / {count} {items}',
      { first: format(1), last: format(6), count: format(8), items }), { exact: true })).toBeVisible();
    await button(preview, tr('Next {items} page', '下一页', { items })).click();
    await expect(preview.getByRole('listitem')).toHaveCount(2);
    await expectHorizontalFit(page, '.pdf-page-delivery, .pdf-split-methods button, .pdf-split-preview, .pdf-page-delivery .dialog-actions button');

    await page.setViewportSize({ width: 640, height: 1040 });
    await page.locator('html').evaluate((html) => { html.style.zoom = '2'; });
    await expectHorizontalFit(page, '.pdf-page-delivery, .pdf-split-methods button, .pdf-split-preview, .pdf-page-delivery .dialog-actions button');
    await page.locator('html').evaluate((html) => { html.style.zoom = ''; });
    await page.setViewportSize({ width: 320, height: 720 });

    await count.fill(digits[locale.id] ?? '2');
    await expect(preview.getByRole('listitem')).toHaveCount(4);
    await expect(preview.getByText(tr('Pages {first}–{last}', '第 {first}–{last} 页',
      { first: format(1), last: format(2) }), { exact: true })).toBeVisible();
    const requested = tr('Download requested for {name}. Check your browser downloads.', '已请求下载 {name}。请检查浏览器的下载记录。',
      { name: '合約–รายงาน-split.zip' });
    const [files] = await Promise.all([
      splitArchive(page, () => count.press('Enter')),
      expect(split.getByRole('status')).toContainText(requested, { timeout: 15_000 }),
    ]);
    expect(files.map(({ pdf }) => pdf.getPageCount())).toEqual([2, 2, 2, 2]);
    expect(files.flatMap(({ pdf }) => pdf.getPages().map((page) => page.getWidth()))).toEqual(physicalWidths);
    await button(split, tr('Close', '关闭')).click();

    await button(page, tr('Find PDF tools', '查找 PDF 工具')).click();
    const finder = dialog(page, tr('Find a PDF tool', '查找 PDF 工具'));
    const search = finder.getByRole('combobox', { name: tr('Search PDF tools', '搜索 PDF 工具'), exact: true });
    await expect(finder).toHaveAttribute('dir', locale.dir);
    await expect(search).toBeFocused();
    const extractLabel = tr('Extract pages', '提取页面');
    await search.fill(extractLabel);
    const first = finder.getByRole('option').first();
    await expect(first).toContainText(extractLabel);
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await expectHorizontalFit(page, '.pdf-tool-finder, .tool-finder-groups button, .tool-finder-result');
    await search.press('Enter');
    await expect(dialog(page, tr('Extract page range', '提取指定页'))).toBeVisible();
  });
}

for (const [locale, query, width] of [
  ['de', 'einzelne PDF-Seiten speichern', 1920],
  ['ja', 'PDF の一部のページだけ保存', 1440],
  ['pt-br', 'extrair páginas específicas para um novo PDF', 1440],
]) test('opens the PDF extraction action from a localized phrase on desktop in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(65_000);
  const tr = textFor(locale);
  const source = await splitFixture();
  const fileName = 'selected-source.pdf';
  const route = toolUrl('extract-pdf-pages', locale);
  const find = async () => {
    await button(page, tr('Find PDF tools')).click();
    const tools = dialog(page, tr('Find a PDF tool'));
    const search = tools.getByRole('combobox', { name: tr('Search PDF tools'), exact: true });
    const action = tools.locator('[role=option][id$="-extract-pages"]');
    await search.fill(query);
    await expect(action).toHaveAttribute('aria-selected', 'true');
    await expect(action).toHaveAttribute('aria-disabled', 'false');
    await expectHorizontalFit(page, '.pdf-tool-finder, .tool-finder-result');
    await search.press('Enter');
    await expect(dialog(page, tr('Extract page range'))).toBeVisible();
  };

  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolUrl(null, locale));
  const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
  await search.fill(query);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route);
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  await expectHorizontalFit(page, '.tool-landing, .tool-instructions, .tool-related');
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: source });
  const extract = dialog(page, tr('Extract page range'));
  await expect(extract).toBeVisible();
  await extract.getByRole('textbox', { name: tr('Pages to extract'), exact: true }).fill('3, 1');
  const [event] = await Promise.all([page.waitForEvent('download'), button(extract, tr('Download selected pages')).click()]);
  expect(event.suggestedFilename()).toBe('selected-source-pages.pdf');
  const bytes = await readFile(await event.path());
  const exported = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  expect(exported.getPages().map((item) => item.getWidth())).toEqual([242, 240]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(locale + '-extracted.pdf'), bytes);
  await button(extract, tr('Close')).click();

  await find();
  await button(extract, tr('Cancel')).click();
  await button(page, tr('Back to reading')).click();
  await find();
});

test('downloads one PDF in the typed page order from the localized extraction entry', async ({ browser, baseURL }, proof) => {
  test.setTimeout(95_000);
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 7; number++) {
    source.addPage([240 + 10 * number, 380]).drawText('SOURCE PAGE ' + number, { x: 24, y: 310, font });
  }
  const input = Buffer.from(await source.save());
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('extract-source.pdf'), input);

  for (const [locale, width, touch, invalid, ordered] of [
    ['ar', 390, true, '٩، ١', '٧، ٢، ١'], ['th', 390, true, '๙, ๑', '๗, ๒, ๑'], ['pt-pt', 1440, false, '9, 1', '7, 2, 1'],
  ]) {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });
    try {
      const page = await context.newPage();
      const tr = textFor(locale);
      const outside = unexpectedPdfRequests(page, baseURL);
      await page.goto(toolUrl('split-pdf', locale));
      const title = copies.get(locale).tools['extract-pdf-pages'][0];
      const entry = page.locator('.tool-related').getByRole('link', { name: title, exact: true });
      await expect(entry).toHaveAttribute('href', toolUrl('extract-pdf-pages', locale));
      await entry.click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      const split = page.locator('.tool-related').getByRole('link', { name: copies.get(locale).tools['split-pdf'][0], exact: true });
      await expect(split).toHaveAttribute('href', toolUrl('split-pdf', locale));
      if (locale === 'ar') {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const example = page.locator('.tool-instructions bdi[dir="ltr"] code');
        await expect(example).toHaveText('7, 2, 1');
        await example.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        });
        await page.keyboard.press('Control+c');
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('7, 2, 1');
      }
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).click()]);
      await chooser.setFiles({ name: 'selection-source.pdf', mimeType: 'application/pdf', buffer: input });

      const extract = dialog(page, tr('Extract page range'));
      await expect(extract).toBeVisible({ timeout: 20_000 });
      const range = extract.getByRole('textbox', { name: tr('Pages to extract'), exact: true });
      const download = button(extract, tr('Download selected pages'));
      await expect(range).toBeFocused();
      await expect(range).toHaveValue('1');
      await expect(button(extract, tr('One PDF'))).toHaveAttribute('aria-pressed', 'true');
      if (locale === 'ar') {
        await range.press('Control+a');
        await range.press('Control+v');
        await expect(range).toHaveValue('7, 2, 1');
        await expect(download).toBeEnabled();
      }
      await range.fill(invalid);
      await expect(range).toHaveAttribute('aria-invalid', 'true');
      await expect(download).toBeDisabled();
      await range.fill(ordered);
      await expect(range).not.toHaveAttribute('aria-invalid', 'true');
      await expect(download).toBeEnabled();
      if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath(locale + '-extract.png') });
      const [event] = await Promise.all([page.waitForEvent('download'), download.press('Enter')]);
      expect(event.suggestedFilename()).toBe('selection-source-pages.pdf');
      const output = await readFile(await event.path());
      const exported = await PDFDocument.load(output, { throwOnInvalidObject: true });
      expect(exported.getPages().map((item) => item.getWidth())).toEqual([310, 260, 250]);
      const opened = getDocument({ data: Uint8Array.from(output), verbosity: 0 });
      try {
        const pdf = await opened.promise;
        const text = [];
        for (let index = 1; index <= pdf.numPages; index++) {
          text.push((await (await pdf.getPage(index)).getTextContent()).items.map((item) => item.str).join(' '));
        }
        expect(text).toEqual([7, 2, 1].map((number) => 'SOURCE PAGE ' + number));
      } finally { await opened.destroy(); }
      await button(extract, tr('Close')).click();
      const [original] = await Promise.all([page.waitForEvent('download'), button(page, tr('Download PDF')).click()]);
      const unchanged = await readFile(await original.path());
      expect(unchanged).toEqual(input);
      expect(outside).toEqual([]);
      if (process.env.STRATA_SAVE_EVIDENCE) {
        await writeFile(proof.outputPath(locale + '-extracted.pdf'), output);
        await writeFile(proof.outputPath(locale + '-source-copy.pdf'), unchanged);
      }
    } finally { await context.close(); }
  }
});

test('keeps the certified source unchanged when direct PDF page extraction is unavailable', async ({ page }) => {
  const original = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await openPdfTool(page, 'extract-pdf-pages', original);
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 20_000 });
  await expect(dialog(page, 'Extract page range')).toHaveCount(0);
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(original);
});

test('reuses the selected PDF to extract pages directly from the localized Split PDF dialog', async ({ page }) => {
  const locale = 'zh-hant';
  const tr = textFor(locale);
  await page.goto(toolUrl(null, locale));
  const menu = page.locator('.discovery-tool-menu').first();
  await menu.locator('summary').press('Enter');
  await menu.locator(`a[href="${toolUrl('split-pdf', locale)}"]`).press('Enter');
  const choose = button(page.locator('.tool-landing'), tr('Choose PDF'));
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), choose.press('Enter')]);
  await picker.setFiles({ name: '合同の控え.pdf', mimeType: 'application/pdf', buffer: await splitFixture() });
  const split = dialog(page, tr('Split PDF'));
  await expect(split).toBeVisible({ timeout: 20_000 });
  await expect(button(split, tr('Download ZIP'))).toBeEnabled();
  await button(split, tr('Choose cut points')).press('Enter');
  await split.getByRole('textbox', { name: tr('Cut after pages'), exact: true }).fill('3');
  await button(split, tr('Cancel')).focus();
  await page.keyboard.press('Tab');
  await expect(button(split, tr('Extract page range') + ' · ' + tr('One PDF'))).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(split).toBeHidden();

  const extract = dialog(page, tr('Extract page range'));
  const range = extract.getByRole('textbox', { name: tr('Pages to extract'), exact: true });
  await expect(range).toBeFocused();
  await expect(range).toHaveValue('1');
  await expect(button(extract, tr('One PDF'))).toHaveAttribute('aria-pressed', 'true');
  await range.fill('3,1');
  const [event] = await Promise.all([page.waitForEvent('download'), button(extract, tr('Download selected pages')).press('Enter')]);
  const extracted = await PDFDocument.load(await readFile(await event.path()));
  expect(extracted.getPages().map((page) => page.getWidth())).toEqual([242, 240]);
  await expect(page).toHaveURL(/\/split-pdf-zh-hant\.html$/u);
});

test('uses Arabic cut points with Arabic digits and the Arabic comma', async ({ page }, proof) => {
  const tr = textFor('ar');
  await page.setViewportSize({ width: 320, height: 720 });
  const split = await openLocalizedSplit(page, 'ar', await splitFixture());
  await button(split, tr('Choose cut points')).click();
  const cuts = split.getByRole('textbox', { name: tr('Cut after pages'), exact: true });
  await cuts.fill('٨');
  await expect(cuts).toHaveAttribute('aria-invalid', 'true');
  await expect(cuts).toHaveAccessibleDescription(tr('Enter page numbers from 1 to {max}.', '', { max: new Intl.NumberFormat('ar').format(7) }));
  await cuts.fill('١،٣،٧');
  const preview = split.getByRole('region', { name: tr('Split preview'), exact: true });
  await expect(preview.getByRole('listitem')).toHaveCount(4);
  const archive = process.env.STRATA_SAVE_EVIDENCE ? proof.outputPath('grouped-pages.zip') : undefined;
  const files = await splitArchive(page, () => button(split, tr('Download ZIP')).click(), archive);
  expect(files.map(({ pdf }) => pdf.getPageCount())).toEqual([1, 2, 4, 1]);
  expect(files.flatMap(({ pdf }) => pdf.getPages().map((page) => page.getWidth()))).toEqual(physicalWidths);
});

test('uses the Dutch decimal separator and repairs a measured size limit before downloading', async ({ page }) => {
  const tr = textFor('nl');
  await page.setViewportSize({ width: 320, height: 720 });
  const split = await openLocalizedSplit(page, 'nl', Buffer.from(await sizedPagesPdf()));
  await button(split, tr('By file size')).click();
  const limit = split.getByRole('textbox', { name: tr('Maximum size per PDF'), exact: true });
  const units = split.getByRole('combobox', { name: tr('Unit'), exact: true });
  await units.selectOption('KB');
  await limit.fill('19,5');
  const prepare = button(split, tr('Prepare ZIP'));
  await expect(prepare).toBeEnabled();
  await prepare.click();
  const notice = split.locator('.pdf-split-notice');
  const alert = notice.getByRole('alert');
  await expect(alert).toBeVisible();
  const warning = await alert.textContent();
  await notice.getByRole('button').click();
  await expect(limit).toBeFocused();
  await expect(units).toHaveValue('B');
  const cap = Number(await limit.inputValue());
  expect(cap).toBeGreaterThan(19.5 * 1000);
  expect(warning).toBe(tr('Page {page} alone needs {count} bytes. Raise the limit or compress the source first.', '',
    { page: '3', count: new Intl.NumberFormat('nl').format(cap) }));
  await prepare.click();
  const preview = split.getByRole('region', { name: tr('Split preview'), exact: true });
  await expect(preview).toBeVisible();
  const bytes = await preview.locator('small[title]').evaluateAll((items) => items.map((node) => Number(node.title.replace(/\D/g, ''))));
  const files = await splitArchive(page, () => button(split, tr('Download ZIP')).click());
  expect(files.map(({ size }) => size)).toEqual(bytes);
  expect(files.every(({ size }) => size <= cap)).toBe(true);
  expect(files.reduce((sum, { pdf }) => sum + pdf.getPageCount(), 0)).toBe(4);
});

test('prepares a fitting adjacent pair when a standalone PDF page exceeds the size limit', async ({ page, baseURL }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = Buffer.from(await splitSizeBoundaryPdf());
  const downloadNames = [];
  const outside = unexpectedPdfRequests(page, baseURL);
  page.on('download', (download) => downloadNames.push(download.suggestedFilename()));
  const split = await openLocalizedSplit(page, 'en', source, 'Inspection packet.pdf');
  await button(split, 'By file size').click();
  await expect(split.getByRole('checkbox', { name: 'Keep matching bookmarks', exact: true })).toBeChecked();
  await expect(split.getByRole('checkbox', { name: 'Keep reading structure', exact: true })).toBeChecked();
  await split.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('B');
  const limit = split.getByRole('textbox', { name: 'Maximum size per PDF', exact: true });
  const prepare = button(split, 'Prepare ZIP');
  const preview = split.getByRole('region', { name: 'Split preview', exact: true });
  const alert = split.getByRole('alert');

  await limit.fill('3200');
  await prepare.click();
  await expect(alert).toContainText('Page 1 alone needs 11,138 bytes.', { timeout: 20_000 });
  await expect(preview).toHaveCount(0);
  expect(downloadNames).toEqual([]);

  await limit.fill('3300');
  await prepare.click();
  await expect(preview.getByRole('listitem')).toHaveCount(2, { timeout: 20_000 });
  await expect(alert).toHaveCount(0);
  expect(downloadNames).toEqual([]);
  const sizes = await preview.locator('small[title]').evaluateAll((items) => items.map((node) => Number(node.title.replace(/\D/g, ''))));
  expect(sizes[0]).toBeGreaterThan(3200);
  expect(sizes.every((size) => size <= 3300)).toBe(true);
  const archivePath = process.env.STRATA_SAVE_EVIDENCE ? proof.outputPath('size-boundary.zip') : undefined;
  const files = await splitArchive(page, () => button(split, 'Download ZIP').click(), archivePath);
  expect(files.map(({ size }) => size)).toEqual(sizes);
  expect(files.map(({ pdf }) => pdf.getPages().map((sheet) => sheet.getRotation().angle))).toEqual([[0, 90], [0]]);
  expect(files[0].pdf.getPage(0).node.Annots().size()).toBe(48);
  expect(files[0].pdf.getForm().getTextField('Reviewed ID').getText()).toBe('X00093');
  expect(downloadNames).toEqual(['Inspection packet-split.zip']);
  expect(outside).toEqual([]);
  if (archivePath) await writeFile(proof.outputPath('size-boundary-source.pdf'), source);
});

function copiedLayerVisibility(pdf) {
  const key = PDFName.of;
  const properties = pdf.catalog.lookupMaybe(key('OCProperties'), PDFDict);
  if (!properties) return [];
  const config = properties.lookup(key('D'), PDFDict);
  const off = new Set(config.lookup(key('OFF'), PDFArray).asArray());
  return properties.lookup(key('OCGs'), PDFArray).asArray().map((ref) => [
    pdf.context.lookup(ref, PDFDict).lookup(key('Name')).decodeText(), !off.has(ref),
  ]).sort(([first], [second]) => first.localeCompare(second));
}

const sourceLayerVisibility = [['Alternate layout', false], ['Operating layer', true]];

test('preserves default PDF layers in the extracted page without keeping tags or bookmarks', async ({ page }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = Buffer.from(await layeredExtractionPdf());
  await page.goto(toolUrl('extract-pdf-pages'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Layered inspection.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const extract = dialog(page, 'Extract page range');
  const range = extract.getByRole('textbox', { name: 'Pages to extract', exact: true });
  await expect(range).toBeVisible({ timeout: 20_000 });
  await range.fill('2');
  await extract.getByRole('checkbox', { name: 'Keep matching bookmarks', exact: true }).uncheck();
  await extract.getByRole('checkbox', { name: 'Keep reading structure', exact: true }).uncheck();
  const [download] = await Promise.all([page.waitForEvent('download'), button(extract, 'Download selected pages').click()]);
  const bytes = await readFile(await download.path());
  const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  expect(copiedLayerVisibility(pdf)).toEqual(sourceLayerVisibility);
  expect(pdf.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([90]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('layered-extract-source.pdf'), source);
    await writeFile(proof.outputPath('layered-extract-output.pdf'), bytes);
  }
});

test('preserves default PDF layers independently in the split archive members', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = Buffer.from(await layeredExtractionPdf());
  const tr = textFor('ar');
  const split = await openLocalizedSplit(page, 'ar', source, 'Layered inspection.pdf');
  const archive = process.env.STRATA_SAVE_EVIDENCE ? proof.outputPath('layered-split.zip') : undefined;
  await button(split, tr('By page count')).click();
  await split.getByRole('textbox', { name: tr('Pages per PDF'), exact: true }).fill('١');
  await expect(split.getByRole('region', { name: tr('Split preview'), exact: true }).getByRole('listitem')).toHaveCount(3);
  const files = await splitArchive(page, () => button(split, tr('Download ZIP')).click(), archive);
  expect(files.map(({ pdf }) => copiedLayerVisibility(pdf))).toEqual([[], sourceLayerVisibility, sourceLayerVisibility]);
  expect(files.map(({ pdf }) => pdf.getPageCount())).toEqual([1, 1, 1]);
  if (archive) await writeFile(proof.outputPath('layered-split-source.pdf'), source);
});

test('withholds the copy and shows a localized error when PDF layers cannot be verified', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const tr = textFor('de');
  const downloads = [];
  page.on('download', (event) => downloads.push(event.suggestedFilename()));
  const source = Buffer.from(await layeredExtractionPdf({ unsupported: true }));
  await page.goto(toolUrl('extract-pdf-pages', 'de'));
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({
    name: 'Complex layers.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const extract = dialog(page, tr('Extract page range'));
  const range = extract.getByRole('textbox', { name: tr('Pages to extract'), exact: true });
  await expect(range).toBeVisible({ timeout: 20_000 });
  await range.fill('2');
  await extract.getByRole('checkbox', { name: tr('Keep matching bookmarks'), exact: true }).uncheck();
  await extract.getByRole('checkbox', { name: tr('Keep reading structure'), exact: true }).uncheck();
  await button(extract, tr('Download selected pages')).click();
  await expect(extract.getByRole('alert')).toHaveText(
    'Es konnte nicht geprüft werden, welche PDF-Ebenen in der Kopie sichtbar sein sollen.', { timeout: 20_000 });
  expect(downloads).toEqual([]);
  await expect(range).toHaveValue('2');
  await button(extract, tr('Cancel')).click();
  await expect(page.locator('.document-ident h1')).toHaveText('Complex layers');
});

async function openAuthorizedProtectedPdf(page, guide, locale, source, name) {
  const tr = textFor(locale);
  await page.goto(toolUrl(guide, locale));
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({
    name, mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  const password = page.getByLabel(tr('PDF password'), { exact: true });
  await expect(password).toBeVisible();
  await password.fill(protectedLayerExtractionPassword);
  await button(page, tr('Unlock')).click();
  await expect(password).toHaveCount(0);
}

const verifyLayerError = 'Could not verify which PDF layers should be visible in the copy.';

test('preserves verified layers in authorized protected PDF extraction and retains the encrypted original', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = await protectedLayeredExtractionPdf();
  const downloads = [];
  page.on('download', (event) => downloads.push(event.suggestedFilename()));
  await openAuthorizedProtectedPdf(page, 'extract-pdf-pages', 'en', source, 'Protected layers.pdf');
  const extract = dialog(page, 'Extract page range');
  const range = extract.getByRole('textbox', { name: 'Pages to extract', exact: true });
  await expect(range).toBeVisible({ timeout: 20_000 });
  await range.fill('2');
  const [prepared] = await Promise.all([page.waitForEvent('download'), button(extract, 'Download selected pages').click()]);
  const output = await readFile(await prepared.path());
  const pdf = await PDFDocument.load(output, { throwOnInvalidObject: true });
  expect(copiedLayerVisibility(pdf)).toEqual(sourceLayerVisibility);
  expect(pdf.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([90]);
  await button(extract, 'Close').click();
  await button(page, 'Back to reading').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  const original = await readFile(await download.path());
  expect(original).toEqual(Buffer.from(source));
  expect(downloads).toEqual(['Protected layers-page-2.pdf', 'Protected layers.pdf']);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('protected-layers-original.pdf'), original);
    await writeFile(proof.outputPath('protected-visible-extracted.pdf'), output);
  }
});

test('preserves verified layers in authorized protected PDF split archive members', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const tr = textFor('ar');
  const source = await protectedLayeredExtractionPdf();
  await openAuthorizedProtectedPdf(page, 'split-pdf', 'ar', source, 'Protected layers.pdf');
  const split = dialog(page, tr('Split PDF'));
  await expect(split).toBeVisible({ timeout: 20_000 });
  await expect(split).toHaveAttribute('dir', 'rtl');
  await button(split, tr('By page count')).click();
  await split.getByRole('textbox', { name: tr('Pages per PDF'), exact: true }).fill('١');
  await expect(split.getByRole('region', { name: tr('Split preview'), exact: true }).getByRole('listitem')).toHaveCount(3);
  const archive = process.env.STRATA_SAVE_EVIDENCE ? proof.outputPath('protected-visible-split.zip') : undefined;
  const files = await splitArchive(page, () => button(split, tr('Download ZIP')).click(), archive);
  expect(files.map(({ pdf }) => copiedLayerVisibility(pdf))).toEqual([[], sourceLayerVisibility, sourceLayerVisibility]);
  expect(files.map(({ pdf }) => pdf.getPageCount())).toEqual([1, 1, 1]);
  if (archive) await writeFile(proof.outputPath('protected-visible-split-source.pdf'), source);
});

test('preserves verified layers in authorized protected PDF when extracting pages in reverse order', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = await protectedLayeredExtractionPdf();
  await openAuthorizedProtectedPdf(page, 'extract-pdf-pages', 'en', source, 'Protected packet.pdf');
  const extract = dialog(page, 'Extract page range');
  const range = extract.getByRole('textbox', { name: 'Pages to extract', exact: true });
  await expect(range).toBeVisible({ timeout: 20_000 });
  await range.fill('3,2');
  const [download] = await Promise.all([page.waitForEvent('download'), button(extract, 'Download selected pages').click()]);
  const bytes = await readFile(await download.path());
  const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  expect(pdf.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90]);
  expect(copiedLayerVisibility(pdf)).toEqual(sourceLayerVisibility);
  const [first, second] = pdf.getPages().map((sheet) => sheet.node.Resources().lookup(PDFName.of('Properties'), PDFDict));
  for (const layer of ['Alternate', 'Operating']) expect(first.get(PDFName.of(layer)).toString()).toBe(second.get(PDFName.of(layer)).toString());
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('protected-reversed-source.pdf'), source);
    await writeFile(proof.outputPath('protected-reversed-output.pdf'), bytes);
  }
});

test('withholds a protected PDF with unsupported layer settings', async ({ page }) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const tr = textFor('de');
  const source = await protectedLayeredExtractionPdf({ unsupported: true });
  const downloads = [];
  page.on('download', (event) => downloads.push(event.suggestedFilename()));
  await openAuthorizedProtectedPdf(page, 'extract-pdf-pages', 'de', source, 'Complex protected.pdf');
  const extract = dialog(page, tr('Extract page range'));
  const range = extract.getByRole('textbox', { name: tr('Pages to extract'), exact: true });
  await expect(range).toBeVisible({ timeout: 20_000 });
  await range.fill('2');
  await button(extract, tr('Download selected pages')).click();
  await expect(extract.getByRole('alert')).toHaveText(tr(verifyLayerError), { timeout: 20_000 });
  await expect(range).toHaveValue('2');
  expect(downloads).toEqual([]);
});

test('delivers unlayered authorized protected PDF pages and honors denied copy permission', async ({ page }, proof) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = await protectedLayeredExtractionPdf({ layered: false });
  await openAuthorizedProtectedPdf(page, 'extract-pdf-pages', 'en', source, 'Protected notes.pdf');
  const extract = dialog(page, 'Extract page range');
  const range = extract.getByRole('textbox', { name: 'Pages to extract', exact: true });
  await expect(range).toBeVisible({ timeout: 20_000 });
  await range.fill('2');
  const [download] = await Promise.all([page.waitForEvent('download'), button(extract, 'Download selected pages').click()]);
  const bytes = await readFile(await download.path());
  expect(download.suggestedFilename()).toBe('Protected notes-page-2.pdf');
  const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.isEncrypted).toBe(false);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('protected-plain-source.pdf'), source);
    await writeFile(proof.outputPath('protected-plain-extracted.pdf'), bytes);
  }

  const downloads = [];
  page.on('download', (event) => downloads.push(event.suggestedFilename()));
  const restricted = await protectedLayeredExtractionPdf({ copy: false });
  await openAuthorizedProtectedPdf(page, 'extract-pdf-pages', 'en', restricted, 'Copy restricted.pdf');
  await expect(page.locator('.pdf-copy-restricted')).toBeVisible();
  await expect(extract).toHaveCount(0);
  await button(page, 'Find PDF tools').click();
  const tools = dialog(page, 'Find a PDF tool');
  await tools.getByRole('combobox', { name: 'Search PDF tools', exact: true }).fill('Extract pages');
  const action = tools.locator('[role=option][id$="-extract-pages"]');
  await expect(action).toHaveAttribute('aria-disabled', 'true');
  expect(downloads).toEqual([]);
});

test('withholds the full archive when a protected PDF draft gains a layered page', async ({ page }) => {
  test.setTimeout(85_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = await protectedLayeredExtractionPdf({ layered: false });
  await openAuthorizedProtectedPdf(page, 'insert-pdf-pages', 'en', source, 'Protected packet.pdf');
  const insertion = dialog(page, 'Insert selected PDF pages');
  await expect(insertion).toBeVisible({ timeout: 20_000 });
  await insertion.getByLabel('Add source PDFs', { exact: true }).setInputFiles({
    name: 'Local layer donor.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await layeredExtractionPdf()),
  });
  await insertion.getByRole('textbox', { name: 'Source page range', exact: true }).fill('2');
  await button(insertion, 'Select by range').click();
  await insertion.getByRole('textbox', { name: 'Insert before page', exact: true }).fill('3');
  await button(insertion, 'Insert 1 page').click();
  await expect(insertion).toHaveCount(0, { timeout: 20_000 });
  const overview = dialog(page, 'Page overview');
  await expect(button(overview, 'Page 3')).toBeFocused();
  await button(overview, 'Return to editing').click();
  await button(page, 'Find PDF tools').click();
  const tools = dialog(page, 'Find a PDF tool');
  const search = tools.getByRole('combobox', { name: 'Search PDF tools', exact: true });
  await search.fill('Split PDF');
  await search.press('Enter');
  const split = dialog(page, 'Split PDF');
  await button(split, 'By page count').click();
  await split.getByRole('textbox', { name: 'Pages per PDF', exact: true }).fill('1');
  await expect(split.getByRole('region', { name: 'Split preview', exact: true }).getByRole('listitem')).toHaveCount(3);
  const downloads = [];
  page.on('download', (event) => downloads.push(event.suggestedFilename()));
  await button(split, 'Download ZIP').click();
  await expect(split.getByRole('alert')).toHaveText(verifyLayerError, { timeout: 20_000 });
  expect(downloads).toEqual([]);
});

test('splits by Turkish bookmark controls and keeps the names and chapter ranges', async ({ page }) => {
  const tr = textFor('tr');
  await page.setViewportSize({ width: 320, height: 720 });
  const split = await openLocalizedSplit(page, 'tr', Buffer.from(await splitChaptersPdf()));
  await button(split, tr('By top-level bookmarks')).click();
  const preview = split.getByRole('region', { name: tr('Split preview'), exact: true });
  const opening = '01 ' + tr('Opening pages') + '.pdf';
  await expect(preview.getByText(opening, { exact: true })).toBeVisible();
  const files = await splitArchive(page, () => button(split, tr('Download ZIP')).click());
  expect(files.map(({ name }) => name)).toEqual([opening, '02 Review_ 北区.pdf', '03 Review_ 北区.pdf']);
  expect(files.map(({ pdf }) => pdf.getPageCount())).toEqual([1, 3, 4]);
});

for (const [locale, query, width, pagesPerFile = '3'] of [
  ['en', 'split a PDF into several files', 1440],
  ['de', 'eine PDF in mehrere Dateien aufteilen', 1920],
  ['ja', 'PDFを複数のファイルに分割', 1440],
  ['zh-hant', '將 PDF 分割為多個檔案', 1920],
  ['pt-br', 'dividir um arquivo PDF em vários PDFs', 1440],
  ['th', 'แยก PDF ตามจำนวนหน้า', 1920],
  ['fr', 'fractionner un PDF par nombre de pages', 1440],
  ['es-es', 'dividir PDF cada cierto número de páginas', 1920],
  ['es-ar', 'dividir PDF en varios archivos', 1440],
  ['pt-pt', 'dividir um PDF em vários ficheiros', 1920],
  ['it', 'separare un PDF in più file', 1440],
  ['ar', 'حفظ كل صفحة في ملف PDF مستقل', 1920, '١'],
  ['zh', 'PDF 按固定页数拆分', 1440],
  ['ko', 'PDF를 여러 파일로 분할', 1920],
  ['id', 'pisahkan PDF menjadi beberapa file', 1440],
  ['nl', "PDF splitsen op een vast aantal pagina's", 1920],
  ['pl', 'rozbij PDF na kilka plików', 1440],
  ['tr', "PDF'yi sayfa sayısına göre bölme", 1920],
  ['vi', 'tách PDF theo số trang cố định', 1440],
  ['hi', 'PDF को कई फ़ाइलों में बाँटें', 1920],
  ['ms-my', 'pisahkan fail PDF mengikut bilangan halaman', 1440],
  ['fil-ph', 'hatiin ang isang PDF sa magkakahiwalay na file', 1920],
  ['ru', 'разбить PDF на несколько файлов', 1440],
  ['uk', 'розділити PDF за кількістю сторінок', 1920],
  ['bn', 'একটি PDF-কে একাধিক ফাইলে ভাগ করুন', 1440],
  ['fa', 'تقسیم پی دی اف به چند قسمت', 1920],
  ['he', 'פיצול PDF לפי מספר העמודים', 1440],
  ['sw', 'gawanya PDF moja kuwa faili kadhaa', 1920],
  ['ta', 'PDF-ஐப் பல கோப்புகளாகப் பிரி', 1440],
  ['ur', 'PDF کو صفحات کی تعداد کے مطابق تقسیم کریں', 1920],
]) test('finds whole-document PDF splitting from a local query on desktop in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(75_000);
  const tr = textFor(locale);
  const expectedGroups = pagesPerFile === '١' ? physicalWidths.map(() => 1) : [3, 3, 2];
  const route = toolUrl('split-pdf', locale);
  const split = dialog(page, tr('Split PDF', '拆分 PDF'));
  const searchInPdf = async () => {
    await button(page, tr('Find PDF tools', '查找 PDF 工具')).click();
    const tools = dialog(page, tr('Find a PDF tool', '查找 PDF 工具'));
    const search = tools.getByRole('combobox', { name: tr('Search PDF tools', '搜索 PDF 工具'), exact: true });
    await search.fill(query);
    const action = tools.getByRole('option').first();
    await expect(action).toHaveAttribute('id', /-split-pages$/u);
    await expect(action).toHaveAttribute('aria-selected', 'true');
    await expect(action).toHaveAttribute('aria-disabled', 'false');
    await expectHorizontalFit(page, '.pdf-tool-finder, .tool-finder-result');
    await search.press('Enter');
    await expect(split).toBeVisible();
  };

  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolUrl(null, locale));
  const search = page.getByRole('searchbox', { name: tr('Search tools', '搜索工具'), exact: true });
  await search.fill(query);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route, { timeout: 7000 });
  if (locale === 'ar') await expect(page.locator('.home-tool-results a')).toHaveCount(1);
  await expectHorizontalFit(page, '.home-tool-results, .home-tool-results a');
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  await page.getByLabel(tr('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
    name: 'Whole packet.pdf', mimeType: 'application/pdf', buffer: await splitFixture(),
  });
  await expect(split).toBeVisible({ timeout: 20_000 });
  await button(split, tr('By page count', '按页数')).click();
  await split.getByRole('textbox', { name: tr('Pages per PDF', '每份 PDF 的页数'), exact: true }).fill(pagesPerFile);
  const preview = split.getByRole('region', { name: tr('Split preview', '拆分预览'), exact: true });
  await expect(preview.getByRole('listitem')).toHaveCount(Math.min(6, expectedGroups.length));
  await expectHorizontalFit(page, '.pdf-page-delivery, .pdf-split-preview');
  if (process.env.STRATA_SAVE_EVIDENCE && ['bn', 'he'].includes(locale)) {
    await split.screenshot({ path: proof.outputPath(locale + '-whole-split-preview.png'), animations: 'disabled' });
  }
  const path = process.env.STRATA_SAVE_EVIDENCE ? proof.outputPath(locale + '-whole-split.zip') : undefined;
  const files = await splitArchive(page, () => button(split, tr('Download ZIP', '下载 ZIP')).click(), path);
  expect(files.map(({ pdf }) => pdf.getPageCount())).toEqual(expectedGroups);
  expect(files.flatMap(({ pdf }) => pdf.getPages().map((sheet) => sheet.getWidth()))).toEqual(physicalWidths);
  await button(split, tr('Close', '关闭')).click();
  await searchInPdf();
  await button(split, tr('Cancel', '取消')).click();
  await button(page, tr('Back to reading', '返回阅读')).click();
  await searchInPdf();
  await expect(page).toHaveURL(new URL(route, baseURL).href);
});

test('finds the Tamil tasks suggested in the PDF finder', async ({ page }) => {
  const tr = textFor('ta');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(toolUrl('pdf-viewer', 'ta'));
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({
    name: 'ஆவணம்.pdf', mimeType: 'application/pdf', buffer: await splitFixture(),
  });
  await button(page, tr('Find PDF tools')).click();
  const finder = dialog(page, tr('Find a PDF tool'));
  const search = finder.getByRole('combobox', { name: tr('Search PDF tools'), exact: true });
  await search.fill('சுழற்ற');
  await expect(finder.getByRole('option').first()).toContainText(tr('Organize pages'));
  await search.fill('சுருக்க');
  await expect(finder.getByRole('option').first()).toContainText(tr('Compress PDF'));
  await expect(finder.getByRole('option').filter({ hasText: tr('Add text') })).toHaveCount(0);
  await expect(finder.getByRole('option').filter({ hasText: tr('Add table') })).toHaveCount(0);
});

test('extracts pages in a non-sequential order typed with Thai digits', async ({ page }) => {
  const tr = textFor('th');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(toolUrl('pdf-viewer', 'th'));
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({
    name: 'รายงาน.pdf', mimeType: 'application/pdf', buffer: await splitFixture(),
  });
  await button(page, tr('Find PDF tools')).click();
  const finder = dialog(page, tr('Find a PDF tool'));
  await finder.getByRole('combobox', { name: tr('Search PDF tools'), exact: true }).fill(tr('Extract pages'));
  await finder.getByRole('option').filter({ hasText: tr('Extract pages') }).first().click();
  const extract = dialog(page, tr('Extract page range'));
  const range = extract.getByRole('textbox', { name: tr('Pages to extract'), exact: true });
  await range.fill('๙');
  await expect(range).toHaveAttribute('aria-invalid', 'true');
  await expect(range).toHaveAccessibleDescription(tr('Enter page numbers from 1 to {max}.', '', { max: '8' }));
  await range.fill('๗,๒,๑');
  await expect(extract.getByText(tr('Page order · {order}', '', { order: '7 → 2 → 1' }), { exact: true })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(extract, tr('Download selected pages')).click()]);
  const pdf = await PDFDocument.load(await readFile(await download.path()));
  expect(pdf.getPages().map((page) => page.getWidth())).toEqual([246, 241, 240]);
});

for (const [tool, from, to] of [[null, 'en', 'fil-ph'], ['json-viewer', 'fr', 'ar'], ['jsonl-viewer', 'ar', 'de']]) {
  test('synchronizes localized page metadata with an open file from ' + (tool ?? 'the directory'), async ({ page, baseURL }) => {
    const original = webLocales.find(({ id }) => id === from);
    const translated = webLocales.find(({ id }) => id === to);
    const site = process.env.STRATA_SITE_URL?.trim();
    const alternateLinks = () => page.locator('head link[rel="alternate"]').evaluateAll((links) =>
      links.map((link) => [link.hreflang, link.href]));
    const location = (locale, query = '') => new URL(toolUrl(tool, locale.id) + '?' + query + 'source=guide#selection', baseURL).href;
    await page.goto(location(original, 'lang=' + from + '&'));
    const canonical = page.locator('head link[rel="canonical"]');
    const base = site ? (site.endsWith('/') ? site : site + '/') :
      await canonical.evaluateAll(links => links[0]?.href);
    const verifyLocale = async (locale) => {
      await expect(page.locator('html')).toHaveAttribute('lang', locale.tag);
      await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
      await expectPageMetadata(page, tool, locale.id);
      if (base) {
        const href = new URL(canonicalToolHref(tool, locale.id), base).href;
        await expect(canonical).toHaveAttribute('href', href);
        if (apexPublicRelease) await expect(page.locator('head meta[property="og:url"]')).toHaveAttribute('content', href);
      } else await expect(canonical).toHaveCount(0);
      const robots = page.locator('head meta[name="robots"]');
      if (indexable(tool, locale.id)) await expect(robots).toHaveCount(0);
      else await expect(robots).toHaveAttribute('content', 'noindex, follow');
      expect(await alternateLinks()).toEqual(expectedAlternates(tool, locale.id, base));
    };
    const copy = copies.get(from);
    await expect(page.getByRole('heading', { name: tool ? copy.tools[tool][0] : copy.directory.heading })).toBeVisible();
    await verifyLocale(original);

    const tr = textFor(from);
    const jsonl = tool === 'jsonl-viewer';
    const picker = jsonl ? tr('Choose JSONL/NDJSON file') : tool ? tr('Choose JSON file') : tr('Choose a local file');
    await page.getByLabel(picker, { exact: true }).setInputFiles({
      name: jsonl ? 'révision-原文.jsonl' : 'révision-原文.json',
      mimeType: jsonl ? 'application/x-ndjson' : 'application/json', buffer: Buffer.from('{"evidence":"ready–準備"}'),
    });
    const opened = page.getByRole('heading', { name: 'révision-原文', exact: true });
    await button(page, tr('Tree diagram', '树状图')).click();
    const selected = page.locator('.node-body[title="evidence"]');
    const selectedValue = page.locator('.detail-sheet .scalar-card');
    await selected.click();
    for (const locale of [translated, original]) {
      await chooseLanguage(page, locale.name);
      await expect(page).toHaveURL(location(locale));
      await verifyLocale(locale);
      await expect(opened).toBeVisible();
      await expect(selected).toHaveAttribute('aria-current', 'true');
      await expect(selectedValue).toContainText('ready–準備');
      await expect(button(page, textFor(locale.id)('Download copy'))).toBeVisible();
      if (locale.dir === 'rtl') await expect(page.locator('.reader-document-view .tree-world')).toHaveCSS('direction', 'ltr');
    }
    // The landing screen is transient on reload. Wait for the recovery record
    // and check the restored document as well as the page metadata.
    await expect.poll(() => savedView(page)).toMatchObject({ nav: { target: { path: ['evidence'] } } });
    await page.reload();
    await expect(opened).toBeVisible();
    await expect(selected).toHaveAttribute('aria-current', 'true');
    await expect(selectedValue).toContainText('ready–準備');
    await verifyLocale(original);
  });
}

test('shows a cold language load failure above the scrolling directory', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const copy = copies.get('pt-pt');
  const href = toolUrl(null, 'pt-pt') + '#tool-group-converters';
  let available = false;
  await page.route(/\/pt-pt(?:-[\w-]+\.js|\.json)(?:\?|$)/u, (route) => available
    ? route.continue()
    : route.fulfill({ status: 503, body: 'Temporarily unavailable' }));

  await page.goto(href);
  const failure = page.locator('[data-translation-error]');
  await expect(failure).toContainText(copy.site.loadError);
  await expect(failure).toBeInViewport();
  const retry = button(failure, copy.site.retry);
  await expect(retry).toBeInViewport();
  await expect(page.getByRole('region', { name: copy.groups.converters, exact: true }).getByRole('heading')).toBeVisible();

  available = true;
  await Promise.all([page.waitForEvent('load'), retry.click()]);
  await expect(page.locator('.workspace-utilities')).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(page).toHaveURL(new URL(href, baseURL).href);
  await expect(page.getByRole('region', { name: copy.groups.converters, exact: true }).getByRole('heading')).toBeInViewport();
});

test('retries a failed language switch with an edited file and selected field', async ({ page, baseURL }) => {
  const original = new URL(toolUrl('json-viewer') + '?source=reading#selection', baseURL).href;
  const arabic = new URL(toolUrl('json-viewer', 'ar') + '?source=reading#selection', baseURL).href;
  const draft = 'This edit stays on the selected note.';
  await page.goto(original);
  await page.getByLabel('Choose JSON file').setInputFiles({ name: 'local-draft.json', mimeType: 'application/json',
    buffer: Buffer.from('{"note":"original","other":1}') });
  await button(page, 'Tree diagram').click();
  await page.locator('.node-body[title="note"]').click();
  const inspector = page.getByRole('complementary', { name: 'Selected content', exact: true });
  await button(inspector, 'Edit').click();
  const edit = dialog(page, 'Edit value');
  await edit.getByRole('textbox', { name: 'Text value' }).fill(draft);
  await button(edit, 'Apply edit').click();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await expect(inspector).toContainText(draft);
  await expect(button(inspector, 'Ask about this selection')).toHaveCount(0);

  let attempts = 0;
  const target = /\/ar(?:-[\w-]+\.(?:js|json)|\.json)(?:\?|$)/u;
  await page.route(target, (route) => attempts++ === 0 ? route.abort('failed') : route.continue());
  const languages = languageMenu(page);
  await languages.locator('summary').press('Enter');
  await languages.getByRole('link', { name: 'العربية', exact: true }).press('Enter');
  const error = page.getByRole('alert').filter({ hasText: 'The translation could not load.' });
  await expect(error).toBeVisible();
  await expect(page).toHaveURL(original);
  await expect(page.locator('.detail-sheet .path-chip code')).toHaveText('$.note');
  await expect(page.locator('.detail-sheet .scalar-card')).toHaveText(draft);
  await button(page, 'Retry').click();
  await expect(page).toHaveURL(arabic);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(error).toHaveCount(0);
  await expect(page.locator('.detail-sheet .path-chip code')).toHaveText('$.note');
  await expect(page.locator('.detail-sheet .scalar-card')).toHaveText(draft);
  await expect(page.getByText(textFor('ar')('Unsaved changes'), { exact: true })).toBeVisible();
  await expect(button(page, textFor('ar')('Undo edit'))).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, textFor('ar')('Download copy')).click()]);
  expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toEqual({ note: draft, other: 1 });
  expect(attempts).toBe(2);
});

test('repairs one NDJSON line from the JSONL guide and downloads the other records intact', async ({ page }) => {
  await page.goto(toolUrl('jsonl-viewer'));
  const example = page.locator('.tool-jsonl-repair');
  await expect(example.locator('mark')).toHaveText(',');
  await expect(page.locator('.tool-related a[href*="json-validator"]')).toBeVisible();
  await example.getByRole('button', { name: /places\.ndjson/u }).click();
  const reader = page.locator('.visual-reader');
  await button(reader, 'Check record format').click();
  await expect(reader.locator('.rail-format')).toContainText('Invalid (1)');
  const problem = reader.locator('.rail-row.unreadable .rail-item');
  await expect(problem).toContainText('Record 2');
  await problem.click();
  await button(reader.locator('.source-toolbar'), 'Edit').click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByLabel('JSON value', { exact: true })).toHaveValue('{"id":2,"city":"Bath",}');
  await button(editor, 'Suggest a repair').click();
  await button(editor, 'Apply edit').click();
  await expect(button(page, 'Undo edit')).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  const lines = (await readFile(await file.path(), 'utf8')).trimEnd().split(/\r?\n/u);
  expect(lines.map(line => JSON.parse(line))).toEqual([
    { id: 1, city: 'York' }, { id: 2, city: 'Bath' }, { id: 3, city: 'Cardiff' },
  ]);
});

test('starts JSONL record reading from its separate picker', async ({ page }) => {
  await page.goto(toolUrl('jsonl-viewer'));
  const input = page.getByLabel('Choose JSONL/NDJSON file');
  await expect(input).toHaveAttribute('accept', /\.ndjson/);
  await input.setInputFiles({ name: 'logs.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"item":1}\n{"item":2}\n') });
  await expect(page.locator('.file-meta')).toContainText('2 records');
});

test('formats pasted JSON with its exact large-integer token and no network upload', async ({ page, baseURL, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const uploads = unexpectedPdfRequests(page, baseURL);
  await page.goto(toolUrl('json-formatter'));
  await button(page, 'Paste JSON').click();
  const text = '{"id":9007199254740993, "values":[1,2]}';
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press('ControlOrMeta+v');
  const formatter = page.getByRole('region', { name: 'Format JSON', exact: true });
  await expect(formatter).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const input = formatter.getByRole('region', { name: 'Original text', exact: true });
  const output = formatter.getByRole('region', { name: 'Formatted result', exact: true });
  await expect(input.locator('.cm-content')).toHaveText(text);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const copy = button(formatter, 'Copy');
  await expect(output.locator('.cm-lineNumbers')).toBeVisible();
  await output.locator('.cm-foldGutter [title="Fold line"]').first().click();
  await expect(output.locator('.cm-foldPlaceholder')).toHaveCount(1);
  await copy.click();
  await expect.poll(clipboard).toBe('{\n  "id": 9007199254740993,\n  "values": [\n    1,\n    2\n  ]\n}\n');
  await formatter.getByLabel('Indentation').selectOption('4');
  await copy.click();
  await expect.poll(clipboard).toContain('\n    "id": 9007199254740993');
  await formatter.getByLabel('Indentation').selectOption('tab');
  await copy.click();
  await expect.poll(clipboard).toContain('\n\t"id": 9007199254740993');
  await button(formatter, 'JSON · Compact').click();
  await copy.click();
  const expected = '{"id":9007199254740993,"values":[1,2]}\n';
  await expect.poll(clipboard).toBe(expected);
  const [download] = await Promise.all([page.waitForEvent('download'), button(formatter, 'Download JSON').click()]);
  expect(await readFile(await download.path(), 'utf8')).toBe(expected);
  expect(uploads).toEqual([]);
});

test('finds the Russian single-line JSON guide and downloads compact JSON', async ({ page, baseURL }, proof) => {
  const locale = 'ru';
  const tr = textFor(locale);
  const guide = 'json-formatter';
  const target = toolUrl(guide, locale);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await page.goto(toolUrl(null, locale));
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
  const results = page.locator('.home-tool-results').getByRole('link');
  await search.fill('проверить JSON');
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAttribute('href', toolUrl('json-validator', locale));
  await search.fill('сжать JSONL в одну строку');
  await expect(page.locator('.home-tool-results').getByRole('status')).toHaveText(tr('No matching tools'));
  await expect(page.locator('.home-tool-results > li')).toHaveCount(0);
  await expect(page.locator('.search-suggestions').getByRole('link').first()).toBeVisible();
  for (const query of ['СЖАТЬ JSON В ОДНУ СТРОКУ', 'сжать JSON в одну строку']) {
    await search.fill(query);
    await expect(results).toHaveCount(1);
    await expect(results.first()).toHaveAttribute('href', target);
  }
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(target, baseURL).href);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale).tools[guide][0]);

  const source = [
    '{',
    '  "город" : "Казань",',
    '  "код" : "0017",',
    '  "доставка" : {',
    '    "идентификатор" : 900719925474099312345,',
    '    "ноль" : -0,',
    '    "ставка" : 1.2500e+03,',
    '    "заметка" : "две  позиции, \\"бирка\\"\\nчерновик"',
    '  },',
    '  "флаги" : [ true, null, false ]',
    '}',
    '',
  ].join('\n');
  const expected = [
    '{"город":"Казань","код":"0017","доставка":{',
    '"идентификатор":900719925474099312345,"ноль":-0,"ставка":1.2500e+03,',
    '"заметка":"две  позиции, \\"бирка\\"\\nчерновик"},"флаги":[true,null,false]}\n',
  ].join('');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page.locator('.tool-page-actions'), tr('Choose JSON file')).click(),
  ]);
  await picker.setFiles({ name: 'delivery.json', mimeType: 'application/json', buffer: Buffer.from(source) });
  const formatter = page.getByRole('region', { name: tr('Format JSON'), exact: true });
  const compact = button(formatter, tr('JSON · Compact'));
  await expect(compact).toHaveAttribute('aria-pressed', 'false');
  await compact.click();
  await expect(compact).toHaveAttribute('aria-pressed', 'true');
  const result = formatter.getByRole('region', { name: tr('Formatted result'), exact: true });
  await expect(result.locator('.cm-content')).toHaveText(expected.trimEnd());
  await expectHorizontalFit(page, '.json-formatter, .formatter-tools button');
  const [download] = await Promise.all([page.waitForEvent('download'), button(formatter, tr('Download JSON')).click()]);
  expect(download.suggestedFilename()).toBe('delivery.json');
  const bytes = await readFile(await download.path());
  expect(bytes).toEqual(Buffer.from(expected));
  const [original] = await Promise.all([
    page.waitForEvent('download'),
    button(page, tr('Download copy') + ' · ' + tr('Original')).click(),
  ]);
  const originalBytes = await readFile(await original.path());
  expect(originalBytes).toEqual(Buffer.from(source));
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('delivery.compact.json'), bytes);
    await writeFile(proof.outputPath('delivery.original.json'), originalBytes);
  }
  expect(unexpected).toEqual([]);
});

test('continues the JSON formatter with a replacement file and example after switching language', async ({ page }) => {
  const tr = textFor('ar');
  const formatter = page.getByRole('region', { name: tr('Format JSON'), exact: true });
  await page.goto(toolUrl('json-formatter'));
  await button(page, 'Try an example').click();
  await expect(page.getByRole('region', { name: 'Format JSON', exact: true })).toBeVisible();
  await chooseLanguage(page, 'العربية');
  await expect(page).toHaveURL(/\/json-formatter-ar\.html$/);
  await expect(formatter).toBeVisible();

  const source = '{"id":9007199254740993,"name":"原文–مراجعة"}';
  const replace = async (name, text) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Open file')).click()]);
    await picker.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
  };
  await replace('review.json', source);
  await expect(formatter).toBeVisible();
  await expect(formatter).toHaveAttribute('dir', 'rtl');
  await button(formatter, tr('JSON · Compact')).click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(formatter, tr('Download JSON')).click()]);
  expect(await readFile(await download.path(), 'utf8')).toBe(source + '\n');

  await replace('repair.json', source.slice(0, -1) + ',}');
  const repair = dialog(page, tr('This JSON needs a repair'));
  await button(repair, tr('Suggest a repair')).click();
  await expect(repair.getByRole('textbox', { name: tr('Suggested draft · You can edit it') })).toHaveValue(source);
  await button(repair, tr('Open revised copy')).click();
  await expect(formatter).toBeVisible();

  await button(page, tr('Close file')).click();
  await button(page, tr('Try an example')).click();
  await expect(formatter).toBeVisible();
  const samplePicker = page.locator('.sample-options');
  await samplePicker.locator('summary').click();
  await samplePicker.getByRole('button').filter({ hasText: tr('Weekend plans') }).click();
  await expect(page.getByRole('heading', { name: 'weekend-plans', exact: true })).toBeVisible();
  await expect(button(formatter, tr('Download JSONL'))).toBeEnabled();
  await replace('return-to-json.json', source);
  await expect(formatter).toBeVisible();
});

for (const { id, tag, dir } of webLocales) {
  const tr = textFor(id);
  const checkLocale = async (page, tool) => {
    await expect(page.locator('html')).toHaveAttribute('lang', tag);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    expect(new URL(page.url()).pathname.endsWith(toolUrl(tool, id).slice(1))).toBe(true);
  };

  for (const mode of ['valid', 'repaired']) {
    test(`JSON locale ${id} checks JSON syntax before optional schema validation on a ${mode} document`, async ({ page }) => {
      await page.goto(toolUrl('json-validator', id));
      await button(page, tr('Paste JSON', '粘贴 JSON')).click();
      const paste = dialog(page, tr('Paste new content', '粘贴新内容'));
      await paste.getByLabel(tr('Pasted content', '粘贴的内容')).fill(mode === 'valid' ? '{"x":1}' : '{"x":1,}');
      await button(paste, tr('Open pasted content', '打开这段内容')).click();
      const task = dialog(page, tr('Check against a schema', '按规则检查结构'));
      if (mode === 'repaired') {
        const repair = dialog(page, tr('This JSON needs a repair', '这份 JSON 需要修复'));
        await expect(repair).toBeVisible();
        await expect(task).toHaveCount(0);
        const original = repair.getByLabel(tr('Editable original text', '可编辑的原文'));
        await expect(original).toHaveValue('{"x":1,}');
        await original.fill('{"x":1}');
        await button(repair, tr('Open revised copy', '打开这份修订版')).click();
      }
      const status = task.getByText(tr('JSON syntax is valid. Checking against a schema is optional.',
        'JSON 语法正确。可按需使用 JSON Schema 检查结构。'), { exact: true });
      await expect(status).toBeVisible();
      const schema = task.getByRole('textbox', { name: 'JSON Schema', exact: true });
      const validate = button(task, tr('Validate selection', '检查结构'));
      await expect(schema).toHaveValue('');
      await expect(validate).toBeDisabled();
      await schema.fill('{"properties":{"x":{"type":"string"}}}');
      await validate.click();
      const issues = tr('Schema issues ({count})', '规则问题（{count}）', { count: new Intl.NumberFormat(tag).format(1) });
      await expect(task.getByText(issues, { exact: true })).toBeVisible();
      await expect(task.locator('.schema-errors')).toContainText(tr('The value has a different type than the schema expects.', '该值的类型与规则不符。'));
      await expect(status).toBeVisible();
      await schema.fill('{"properties":{"x":{"type":"integer"}}}');
      await validate.click();
      await expect(task.getByText(tr('The content matches this schema.', '内容符合当前规则。'), { exact: true })).toBeVisible();
      await expect(task.locator('.schema-errors')).toHaveCount(0);
      await checkLocale(page, 'json-validator');
    });
  }

  test(`JSON locale ${id} downloads the compact document and unchanged original`, async ({ page }) => {
    const name = 'résumé-測定.json';
    const source = '{\r\n  "東京" : "مساء الخير", "code" : "00410",\r\n  "id":900719925474099312345, "rate" : 1.2500e+03, "zero": -0\r\n}\r\n';
    const compact = '{"東京":"مساء الخير","code":"00410","id":900719925474099312345,"rate":1.2500e+03,"zero":-0}\n';
    await page.goto(toolUrl('json-formatter', id));
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      button(page.locator('.tool-page-actions'), tr('Choose JSON file', '选择 JSON 文件')).click(),
    ]);
    await picker.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(source) });
    const formatter = page.getByRole('region', { name: tr('Format JSON', '格式化 JSON'), exact: true });
    await button(formatter, tr('JSON · Compact', 'JSON · 紧凑排版')).click();
    const original = tr('Download copy', '下载副本') + ' · ' + tr('Original', '原始文件');
    for (const [action, text] of [[button(formatter, tr('Download JSON', '下载 JSON')), compact], [button(page, original), source]]) {
      const [download] = await Promise.all([page.waitForEvent('download'), action.click()]);
      expect(download.suggestedFilename()).toBe(name);
      expect(await readFile(await download.path())).toEqual(Buffer.from(text));
    }
    await checkLocale(page, 'json-formatter');
  });
}

for (const [id, name] of [['json-validator', 'Check against a schema'], ['json-diff', 'Compare differences']]) {
  test(`opens and repeats the existing structured tool from ${id}`, async ({ page, context, browserName, baseURL }) => {
    const uploads = unexpectedPdfRequests(page, baseURL);
    await page.goto(toolUrl(id));
    const source = id === 'json-diff' ? '{"x":9007199254740993}' : '{"x":1}';
    await page.getByLabel('Choose JSON file').setInputFiles({
      name: 'value.json', mimeType: 'application/json', buffer: Buffer.from(source),
    });
    const task = dialog(page, name);
    await expect(task).toBeVisible();
    if (id === 'json-diff') {
      const paste = task.getByRole('textbox', { name: 'Paste JSON', exact: true });
      const compare = button(task, 'Compare');
      await expect(compare).toBeDisabled();
      await paste.fill('{"x":');
      await compare.press('Enter');
      await expect(task.getByRole('alert')).toContainText('The draft is not valid JSON.');
      await expect(paste).toHaveValue('{"x":');
      const revised = '{"x":9007199254740995}';
      if (browserName === 'chromium') {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.evaluate((value) => navigator.clipboard.writeText(value), revised);
        await paste.press('ControlOrMeta+a');
        await paste.press('ControlOrMeta+v');
      } else {
        await paste.fill(revised);
      }
      await expect(paste).toHaveValue(revised);
      await compare.click();
      await expect(task.getByRole('alert')).toHaveCount(0);
      await expect(task.getByRole('columnheader', { name: /^Pasted content · JSON · /u })).toBeVisible();
      await expect(task.locator('tbody td')).toHaveText(['9007199254740993', '9007199254740995']);

      const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(task, 'Choose a JSON file to compare').click()]);
      await picker.setFiles({ name: 'revision.json', mimeType: 'application/json', buffer: Buffer.from('{"x":2}') });
      await expect(task.getByRole('columnheader', { name: 'value.json', exact: true })).toBeVisible();
      await expect(task.getByRole('columnheader', { name: 'revision.json', exact: true })).toBeVisible();
      await expect(task.locator('tbody td')).toHaveText(['9007199254740993', '2']);
    }
    await page.keyboard.press('Escape');
    await page.getByLabel('Choose a local file').setInputFiles({
      name: 'next.json', mimeType: 'application/json', buffer: Buffer.from('{"x":3}'),
    });
    await expect(task).toBeVisible();
    if (id === 'json-diff') {
      await expect(task.getByText('Compare from · next.json')).toBeVisible();
      await expect(task.getByRole('table')).toHaveCount(0);
    }
    expect(uploads).toEqual([]);
  });
}

test('shows JSON Diff key order and array position examples and compares them on the dedicated route', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const id of ['en', 'ar']) {
    const tr = textFor(id);
    const copy = copies.get(id).tools['json-diff'];
    await page.goto(toolUrl('json-diff', id));
    await expect(page.locator('html')).toHaveAttribute('dir', id === 'ar' ? 'rtl' : 'ltr');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy[0]);
    const explanation = page.locator('.tool-instructions li').nth(1);
    await expect(explanation).toHaveText(copy[3]);
    await expect(explanation.locator('bdi[dir="ltr"] code')).toHaveText(['[1,2]', '[2,1]']);
    await expectHorizontalFit(page, '.tool-landing, .tool-instructions');

    await page.getByLabel(tr('Choose JSON file', '选择 JSON 文件'), { exact: true }).setInputFiles({
      name: 'example.json', mimeType: 'application/json', buffer: Buffer.from('{"label":"a b","items":[1,2]}'),
    });
    const diff = dialog(page, tr('Compare differences', '比较内容差异'));
    const paste = diff.getByRole('textbox', { name: tr('Paste JSON', '粘贴 JSON'), exact: true });
    const compare = button(diff, tr('Compare', '开始比较'));
    await paste.fill('{\n  "items": [1, 2],\n  "label": "a b"\n}');
    await compare.click();
    await expect(diff.getByText(tr('The values match', '内容相同'), { exact: true })).toBeVisible();

    await paste.fill('{\n  "items": [2, 1],\n  "label": "a b"\n}');
    await compare.click();
    const rows = diff.locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('.diff-reordered')).toBeVisible();
    await expect(rows.getByRole('rowheader').locator('bdi[dir="ltr"]')).toHaveText(['$.items[0]', '$.items[1]']);
    await diff.getByRole('combobox').selectOption('position');
    await expect(rows.getByRole('rowheader').locator('bdi[dir="ltr"]')).toHaveText(['$.items[0]', '$.items[1]']);
    await expect(rows.nth(0).getByRole('cell')).toHaveText(['1', '2']);
    await expect(rows.nth(1).getByRole('cell')).toHaveText(['2', '1']);
  }
});

for (const id of ['en', 'zh', 'ar']) {
  test('generates a starter schema from the public JSON Schema Generator in ' + id, async ({ page, context, baseURL, browserName }) => {
    const tr = textFor(id);
    const title = copies.get(id).tools['json-schema-generator'][0];
    const uploads = unexpectedPdfRequests(page, baseURL);
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto(toolUrl(null, id));
    await page.locator('.tool-directory').getByRole('link', { name: title, exact: true }).click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await button(page, tr('Paste JSON', '粘贴 JSON')).click();
    await page.getByRole('textbox', { name: tr('Pasted content', '粘贴的内容'), exact: true }).fill('{"sample":["x",5],"accepted":true}');
    await button(page, tr('Open pasted content', '打开这段内容')).click();
    const panel = dialog(page, tr('Generate JSON Schema', '生成 JSON Schema'));
    const output = panel.getByRole('textbox', { name: 'JSON Schema', exact: true });
    const generate = button(panel, tr('Generate from this example', '从例子生成规则'));
    const copy = button(panel, tr('Copy schema', '复制规则'));
    await expect(panel).toHaveAttribute('dir', webLocales.find((locale) => locale.id === id).dir);
    await expect(output).toHaveAttribute('dir', 'ltr');
    await expect(output).toHaveValue('');
    await expect(copy).toBeDisabled();
    await expect(button(panel, tr('Validate selection', '检查结构'))).toHaveCount(0);
    await expect(generate).toBeInViewport({ ratio: 1 });
    await generate.click();
    await expect(output).toHaveValue(/draft\/2020-12/);
    const draft = await output.inputValue();
    expect(JSON.parse(draft)).toMatchObject({ type: 'object', required: ['sample', 'accepted'],
      properties: { sample: { type: 'array', items: { type: ['integer', 'string'] } } } });
    if (browserName === 'chromium') {
      await copy.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(draft);
      if (id === 'ar') await expect(panel.getByRole('status')).toHaveText(tr('Schema copied.', '已复制规则。'));
    }
    await page.keyboard.press('Escape');
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Open file', '打开文件')).click()]);
    await picker.setFiles({ name: 'replacement.json', mimeType: 'application/json', buffer: Buffer.from('{"replacement":3}') });
    await expect(output).toHaveValue('');
    await generate.click();
    await expect(output).toHaveValue(/"replacement"/);
    expect(JSON.parse(await output.inputValue()).required).toEqual(['replacement']);
    await expect(page).toHaveURL(new URL(toolUrl('json-schema-generator', id), baseURL).href);
    expect(uploads).toEqual([]);
  });
}

test('recovers a malformed JSON file in the localized formatter and downloads its exact values', async ({ page }) => {
  const tr = textFor('fr');
  const content = '{"a/b~欄":9007199254740993123,"code":"000121"}';
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(toolUrl('json-formatter', 'fr'));
  await page.getByLabel(tr('Choose JSON file', '选择 JSON 文件'), { exact: true }).setInputFiles({
    name: 'à réparer–原本.json', mimeType: 'application/json', buffer: Buffer.from(content.slice(0, -1) + ',}'),
  });
  const repair = dialog(page, tr('This JSON needs a repair', '这份 JSON 需要修复'));
  await expect(repair.locator('.structured-diagnostic')).not.toHaveAttribute('open', '');
  await repair.getByText(tr('Technical details', '技术详情'), { exact: true }).click();
  await expect(repair.locator('.structured-diagnostic p')).toContainText('position');
  await button(repair, tr('Suggest a repair', '建议修复')).click();
  await expect(repair.getByRole('textbox', { name: tr('Suggested draft · You can edit it', '建议稿，可继续修改') })).toHaveValue(content);
  await button(repair, tr('Open revised copy', '打开这份修订版')).click();
  const formatter = page.getByRole('region', { name: tr('Format JSON', '格式化 JSON'), exact: true });
  await button(formatter, tr('JSON · Compact', 'JSON · 紧凑排版')).click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(formatter, tr('Download JSON', '下载 JSON')).click()]);
  expect(await readFile(await download.path(), 'utf8')).toBe(content + '\n');
});

test('identifies pasted JSONL and opens an edited copy of a misnamed JSON file', async ({ page }) => {
  const tr = textFor('fr');
  const original = '{"id":"A00","qty":9007199254740993}\n{"id":"B10","qty":3}\n';
  const revised = '{"id":"A00","qty":9007199254740993}\n{"id":"B11","qty":43}\n';
  const found = tr('Detected multiple JSONL records');
  const detected = dialog(page, found);
  const repair = dialog(page, tr('This JSON needs a repair'));
  const text = detected.getByLabel(tr('Editable original text'), { exact: true });
  const openLines = button(detected, tr('Open as JSONL'));
  async function openMisnamed(name) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Open file')).press('Enter')]);
    await picker.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(original) });
    await expect(text).toHaveValue(original);
    await expect(repair).toHaveCount(0);
    await expect(detected.locator('.structured-diagnostic')).toHaveCount(0);
    await expect(button(detected, tr('Suggest a repair'))).toHaveCount(0);
  }
  async function copy(name, expected) {
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, tr('Download copy') + ' · ' + tr('Original')).press('Enter')]);
    if (typeof name === 'string') expect(download.suggestedFilename()).toBe(name);
    else expect(download.suggestedFilename()).toMatch(name);
    expect(await readFile(await download.path(), 'utf8')).toBe(expected);
  }

  await page.goto(toolUrl('json-formatter', 'fr'));
  await button(page, tr('Paste JSON')).press('Enter');
  const paste = page.locator('.formatter-paste');
  await paste.getByLabel(tr('Pasted content'), { exact: true }).fill(original);
  await button(paste, tr('Open pasted content')).press('Enter');
  await expect(page.getByText(found, { exact: true })).toBeVisible();
  await expect(repair).toHaveCount(0);
  await expect(page.locator('.file-format')).toHaveText('JSONL');
  await copy(/ JSONL \d{4}-\d{2}-\d{2}.*\.jsonl$/u, original);

  await openMisnamed('records.json');
  await text.fill(revised);
  await openLines.press('Enter');
  await expect(page.locator('.document-ident h1')).toHaveText('records');
  await copy('records.jsonl', revised);

  await openMisnamed('empty-after-repair.json');
  await text.fill('');
  await expect(button(detected, tr('Open revised copy'))).toBeDisabled();
  await openLines.press('Enter');
  await expect(page.locator('.document-ident h1')).toHaveText('empty-after-repair');
  await copy('empty-after-repair.jsonl', '');
});

test('keeps the repair draft when canceling a switch from an edited JSONL file', async ({ page }) => {
  await page.goto(toolUrl('jsonl-viewer'));
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'Active routes.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"dock":"Original dock"}'),
  });
  await button(page, 'Tree diagram').click();
  const dock = page.locator('[data-node-label="dock"] .node-body');
  await dock.dblclick();
  await page.getByRole('textbox', { name: 'Text value', exact: true }).fill('Current dock edit');
  await button(page, 'Apply edit').click();
  await expect(dock).toContainText('Current dock edit');

  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  await picker.setFiles({
    name: 'Incoming routes.json', mimeType: 'application/json', buffer: Buffer.from('{"dock":"North"}\n{"dock":}'),
  });
  const repair = dialog(page, 'This JSON needs a repair');
  const draft = repair.getByLabel('Editable original text', { exact: true });
  const revised = '{"dock":"North"}\n{"dock":"Repaired South"}';
  await draft.fill(revised);
  await button(repair, 'Open as JSONL').click();
  await button(dialog(page, 'Discard unsaved changes?'), 'Keep editing').click();

  await expect(draft).toHaveValue(revised);
  await expect(page.locator('.document-ident h1')).toHaveText('Active routes');
  await expect(dock).toContainText('Current dock edit');
});

test('explains unsupported dynamic references in Arabic and still checks ordinary local references', async ({ page }) => {
  const tr = textFor('ar');
  await page.goto(toolUrl('json-validator', 'ar'));
  await page.getByLabel(tr('Choose JSON file'), { exact: true }).setInputFiles({
    name: 'record.json', mimeType: 'application/json', buffer: Buffer.from('{"label":"Bay 17"}'),
  });
  const panel = dialog(page, tr('Check against a schema'));
  await expect(panel.getByText(tr('JSON syntax is valid. Checking against a schema is optional.'), { exact: true })).toBeVisible();
  const input = panel.getByRole('textbox', { name: 'JSON Schema', exact: true });
  const validate = button(panel, tr('Validate selection'));
  const error = panel.getByRole('alert');
  const keyword = 'Draft 2020-12 $dynamicRef';
  const root = { $schema: 'https://json-schema.org/draft/2020-12/schema',
    $defs: { record: { $dynamicAnchor: 'record', properties: { label: { type: 'string' } } } } };
  await expect(panel).toHaveAttribute('dir', 'rtl');
  await input.fill(JSON.stringify({ ...root, contentSchema: { $anchor: 'packet', $dynamicRef: '#record' }, $ref: '#packet' }));
  await validate.click();
  await expect(error).toHaveText(tr('{keyword} requires a validator with dynamic reference support.').replace('{keyword}', keyword));
  await expect(error.locator('bdi[dir="ltr"]')).toHaveText(keyword);
  await expect(input).toHaveAttribute('aria-invalid', 'true');

  await input.fill(JSON.stringify({ ...root, properties: { label: { pattern: '[' } } }));
  await validate.click();
  await expect(error).toContainText(tr('The schema could not be applied. Check its rule values and local references.'));
  await expect(error.getByText(tr('Technical details'), { exact: true })).toBeVisible();

  await input.fill(JSON.stringify({ ...root, $ref: '#/$defs/record' }));
  await validate.click();
  await expect(panel.getByRole('region', { name: tr('Schema check results') })).toHaveText(tr('The content matches this schema.'));
  await expect(input).not.toHaveAttribute('aria-invalid');
});

test('shows a readable Arabic schema error path and copies its exact fragment', async ({ page, context, browserName }) => {
  const tr = textFor('ar');
  const bin = 'مخزن%2F';
  const field = 'كمية/صباح~أزرق#09';
  const source = { [bin]: { قراءات: [{ [field]: 'first' }, { [field]: 9 }] } };
  const schema = { properties: { [bin]: { properties: { قراءات: { items: { properties: { [field]: { type: 'string' } } } } } } } };
  const label = '#/مخزن%2F/قراءات/1/كمية~1صباح~0أزرق#09';
  const fragment = '#' + encodeURI(label.slice(1)).replaceAll('#', '%23');
  const keyword = '#/properties/' + encodeURI(bin) + '/properties/' + encodeURI('قراءات') + '/items/properties/' +
    encodeURI('كمية~1صباح~0أزرق#09').replaceAll('#', '%23') + '/type';
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(toolUrl('json-validator', 'ar'));
  await page.getByLabel(tr('Choose JSON file'), { exact: true }).setInputFiles({
    name: 'warehouse.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)),
  });
  const panel = dialog(page, tr('Check against a schema'));
  await expect(panel).toHaveAttribute('dir', 'rtl');
  await panel.getByRole('textbox', { name: 'JSON Schema', exact: true }).fill(JSON.stringify(schema));
  await button(panel, tr('Validate selection')).click();
  const result = panel.getByRole('region', { name: tr('Schema check results'), exact: true });
  const row = result.locator('.schema-errors > li').filter({ hasText: tr('The value has a different type than the schema expects.') });
  await expect(row).toHaveCount(1);
  await expect(row.locator(':scope > bdi > code')).toHaveText('$["مخزن%2F"]["قراءات"][1]["كمية/صباح~أزرق#09"]');
  await row.getByText(tr('Technical details'), { exact: true }).click();
  await expect(row.locator('details > bdi > code')).toHaveText(keyword);
  await expect(row.getByText(fragment, { exact: true })).toBeVisible();
  if (browserName === 'chromium') {
    await button(row, tr('Copy selected path')).click();
    await expect(row.getByRole('status')).toHaveText(tr('Copied path.'));
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(fragment);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    const value = readPath(decodeURIComponent(copied.slice(1))).reduce((target, key) => target[key], source);
    expect(value).toBe(9);
  }
  await expectHorizontalFit(page, '.structured-dialog, .schema-errors, .schema-errors li');
});

for (const locale of webLocales) {
  const tag = ['en', 'ar'].includes(locale.id) ? '@document-regression' : '@document-localized';
  test('checks JSON schema and differences in ' + locale.tag, { tag }, async ({ page }) => {
    const tr = textFor(locale.id);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(text) { window.lastCopiedPath = text; },
      } });
    });
    const format = new Intl.NumberFormat(locale.tag).format;
    const schemaFit = '.structured-dialog, .dialog-heading, .edit-toolbar button, .dialog-actions button, .structured-error p, .schema-errors';
    const diffFit = '.structured-dialog, .dialog-heading, .dialog-actions button, .diff-choose-file button, .diff-input .file-tool-fields :is(button, textarea), .diff-filter button, .diff-grid, .structured-error p';
    await page.setViewportSize({ width: 320, height: 720 });
    const original = { name: 'Résumé–原文–مراجعة.json', mimeType: 'application/json',
      buffer: Buffer.from('{"x":1,"retired":"قديم","items":[1,2],"reviewed":{"flag":true}}') };
    await page.goto(toolUrl('json-validator', locale.id));
    await page.getByLabel(tr('Choose JSON file', '选择 JSON 文件'), { exact: true }).setInputFiles(original);
    const validator = dialog(page, tr('Check against a schema', '按规则检查结构'));
    const input = validator.getByRole('textbox', { name: 'JSON Schema', exact: true });
    const validate = button(validator, tr('Validate selection', '检查结构'));
    await expect(validator).toHaveAttribute('dir', locale.dir);
    await expect(input).toHaveAttribute('dir', 'ltr');
    await input.fill('{');
    await validate.click();
    const schemaError = validator.getByRole('alert');
    await expect(schemaError.getByText(tr('The schema is not valid JSON. Correct its syntax and try again.',
      '规则不是有效的 JSON。请修正语法后重试。'), { exact: true })).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await schemaError.getByText(tr('Technical details', '技术详情'), { exact: true }).click();
    await expect(schemaError.locator('details p')).toContainText('position 1');
    await expectHorizontalFit(page, schemaFit);

    await input.fill('{"required":["missing"],"properties":{"x":{"minimum":2}}}');
    await expect(schemaError).toHaveCount(0);
    await validate.click();
    const result = validator.getByRole('region', { name: tr('Schema check results', '结构检查结果'), exact: true });
    await expect(result.getByText(tr('Schema issues ({count})', '规则问题（{count}）', { count: format(2) }), { exact: true })).toBeVisible();
    await expect(result.getByText(tr('A required field is missing.', '缺少必填字段。'), { exact: false })).toBeVisible();
    const minimum = result.locator('li').filter({ hasText: tr('The value is below the allowed minimum.', '该值低于允许的最小值。') });
    await expect(minimum.locator('bdi[dir="ltr"] code').first()).toHaveText('$.x');
    await minimum.getByText(tr('Technical details', '技术详情'), { exact: true }).click();
    await expect(minimum.locator('details > bdi > code')).toHaveText('#/properties/x/minimum');
    const diagnostic = minimum.locator('details > p[lang="en"][dir="ltr"]');
    await expect(diagnostic).toBeVisible();
    await expect(diagnostic).toHaveText('1 is less than 2.');
    const feedback = minimum.getByRole('status');
    await expect(feedback).toBeEmpty();
    await button(minimum, tr('Copy selected path', '复制这个位置')).click();
    await expect(feedback).toHaveText(tr('Copied path.', '已复制位置。'));
    expect(await page.evaluate(() => window.lastCopiedPath)).toBe('#/x');
    await expect(diagnostic).toHaveText('1 is less than 2.');
    await page.setViewportSize({ width: 640, height: 900 });
    await page.locator('html').evaluate((html) => { html.style.zoom = '2'; });
    await expectHorizontalFit(page, schemaFit);
    await input.fill('{"type":"object","required":["x"]}');
    await validate.click();
    await expect(result.getByText(tr('The content matches this schema.', '内容符合当前规则。'), { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(toolUrl('json-diff', locale.id));
    await page.getByLabel(tr('Choose JSON file', '选择 JSON 文件'), { exact: true }).setInputFiles(original);
    const diff = dialog(page, tr('Compare differences', '比较内容差异'));
    const pasted = diff.getByRole('textbox', { name: tr('Paste JSON', '粘贴 JSON'), exact: true });
    await expect(pasted).toHaveAttribute('dir', 'ltr');
    await expect(button(diff, tr('Compare', '开始比较'))).toBeDisabled();
    const choose = tr('Choose a JSON file to compare', '选择要比较的 JSON 文件');
    const pick = diff.getByLabel(choose, { exact: true });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(diff, choose).click()]);
    await chooser.setFiles({ name: 'ébauche–無効.json', mimeType: 'application/json', buffer: Buffer.from('{') });
    const diffError = diff.getByRole('alert');
    await expect(diffError.getByText(tr('The comparison file is not valid JSON. Correct it or choose another file.',
      '对照文件不是有效的 JSON。请修正文件或选择另一份文件。'), { exact: true })).toBeVisible();
    await expect(diff).toHaveAttribute('dir', locale.dir);
    await expect(diff.locator('.diff-choose-file bdi')).toHaveText('ébauche–無効.json');
    await expectHorizontalFit(page, diffFit);
    await pick.setInputFiles({ name: 'encoding.json', mimeType: 'application/json', buffer: Buffer.from([0xff, 0xfe]) });
    await expect(diffError.getByText(tr('The comparison file must use valid UTF-8 text.',
      '对照文件须使用有效的 UTF-8 编码。'), { exact: true })).toBeVisible();
    await pick.setInputFiles({
      name: 'révision–核對–جديد.json', mimeType: 'application/json',
      buffer: Buffer.from('{"x":9007199254740993,"items":0,"reviewed":null,"notes":"新增"}'),
    });
    const changes = diff.getByRole('group', { name: tr('Filter by difference', '按差异类型筛选'), exact: true });
    await expect(button(changes, tr('All', '全部') + ' ' + format(5))).toBeVisible();
    await button(changes, tr('Added', '新增') + ' ' + format(1)).click();
    const rows = diff.locator('tbody tr');
    await expect(rows.locator('td')).toHaveText([tr('Absent', '无'), '新增']);
    await button(changes, tr('Removed', '移除') + ' ' + format(1)).click();
    await expect(rows.locator('td')).toHaveText(['قديم', tr('Absent', '无')]);
    await button(changes, tr('Changed', '修改') + ' ' + format(3)).click();
    await expect(diff.getByRole('columnheader', { name: tr('Location', '位置'), exact: true })).toBeVisible();
    await expect(rows).toHaveCount(3);
    const exactChange = rows.filter({ hasText: '$.x' });
    await expect(exactChange.locator('td')).toHaveText(['1', '9007199254740993']);
    await expect(rows.filter({ hasText: '$.items' }).locator('td')).toHaveText([tr('Items ({count})', '项目（{count}）', { count: format(2) }), '0']);
    await expect(rows.filter({ hasText: '$.reviewed' }).locator('td')).toHaveText([tr('Fields ({count})', '字段（{count}）', { count: format(1) }), 'null']);
    await expectHorizontalFit(page, diffFit);
    await expectWholeWords(page, '.diff-grid .diff-type');
    const positions = await exactChange.evaluate((row) => Array.from(row.cells, (cell) => cell.getBoundingClientRect().toJSON()));
    const [location, before, after] = positions;
    expect(Math.abs(location.width - before.width - after.width)).toBeLessThanOrEqual(1);
    expect(before.top).toBeGreaterThanOrEqual(location.bottom - 1);
    expect(before.x < after.x).toBe(locale.dir === 'ltr');
    await page.setViewportSize({ width: 640, height: 900 });
    await page.locator('html').evaluate((html) => { html.style.zoom = '2'; });
    await expectHorizontalFit(page, diffFit);
    await expectWholeWords(page, '.diff-grid .diff-type');
    await button(diff, '$.x').click();
    await expect(diff).toHaveCount(0);
    await expect(page.locator('.node-selected')).toContainText('x');
  });
}

test('compares two pinned JSONL records with localized record labels', async ({ page }) => {
  const id = 'ar';
  const tr = textFor(id);
  const format = new Intl.NumberFormat(id).format;
  await page.goto(toolUrl('jsonl-viewer', id));
  await page.getByLabel(tr('Choose JSONL/NDJSON file', '选择 JSONL/NDJSON 文件'), { exact: true }).setInputFiles({
    name: 'record-history.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"item":"قديم"}\n{"item":"جديد"}\n'),
  });
  await button(page, tr('Tree diagram', '树状图')).click();
  await button(page, tr('Compare', '并排看')).click();
  await page.locator('.rail-row input[type="checkbox"]').nth(1).check();
  await button(page, tr('Show differences', '查看差异')).click();
  const diff = dialog(page, tr('Compare differences', '比较内容差异'));
  await expect(diff).toHaveAttribute('dir', 'rtl');
  for (const record of [1, 2]) {
    const name = tr('Record {count}', '第 {count} 条记录', { count: format(record) });
    await expect(diff.getByRole('columnheader', { name, exact: true })).toBeVisible();
  }
  await expect(diff.locator('tbody td')).toHaveText(['قديم', 'جديد']);
  await expect(diff.locator('input[type="file"]')).toHaveCount(0);
});

const recordDigits = { ar: '٣٢', fa: '۳۲', ur: '۳۲', hi: '३२', bn: '৩২', ta: '௩௨', th: '๓๒', 'zh-hant': '３２', ja: '３２' };
const lateRecord = '{"rank":100,"title":"Dernier–終章–الختام","a/b~欄":9007199254740993123,"２":"literal-key"}';
const recordsFile = Buffer.concat([
  Buffer.from('\uFEFF{"rank":0,"title":"Première"}\r\n\r\n{"bad":\r\n'), Buffer.from([0xff, 13, 10]),
  Buffer.from(Array.from({ length: 27 }, (_, rank) => JSON.stringify({ rank: rank + 1 })).concat(lateRecord).join('\r\n') + '\r\n'),
]);

const editedOriginalNumber = '9007199254740993123';
const editedNumber = '9007199254740993123.50';
const editDigitSets = { hi: '०१२३४५६७८९', th: '๐๑๒๓๔๕๖๗๘๙', ta: '௦௧௨௩௪௫௬௭௮௯' };
const editFileName = 'Révision–原文–مراجعة';
const originalEditText = '\uFEFF{"title":"Review–原件–مراجعة","a/b~欄":' + editedOriginalNumber +
  ',"status":"pending","code":"000121","note":"=2+3","messages":' + JSON.stringify([
    { role: 'user', content: 'مرحبا original' },
    { role: 'assistant', content: 'Reply–返信–إجابة' },
    { role: 'constructor', content: 'Native role–原生' },
    { role: 'tool', content: [] },
  ]) + '}\r\nbad\r\n{"title":"Untouched","status":"other","code":"000700","note":"Plain"}\r\n';

for (const locale of webLocales) {
  test('edits and exports structured data in ' + locale.tag, async ({ page }, testInfo) => {
    test.setTimeout(75_000);
    page.setDefaultTimeout(12_000);
    const tr = textFor(locale.id);
    const format = new Intl.NumberFormat(locale.tag).format;
    const ungrouped = new Intl.NumberFormat(locale.tag, { useGrouping: false });
    const decimal = ungrouped.formatToParts(1.1).find(({ type }) => type === 'decimal').value;
    const typedNumber = editedNumber.replace(/[0-9]/g, (digit) => editDigitSets[locale.id]?.[digit] ?? ungrouped.format(Number(digit))).replace('.', decimal);
    const counted = (en, zh, count) => tr(en, zh, { count: format(count) });
    async function takeDownload(action) {
      const [file] = await Promise.all([page.waitForEvent('download'), action()]);
      return file;
    }
    async function setZoom(zoom) {
      await page.setViewportSize({ width: zoom ? 640 : 320, height: zoom ? 1120 : 820 });
      await page.locator('html').evaluate((html, value) => { html.style.zoom = value; }, zoom);
    }
    await page.setViewportSize({ width: 320, height: 820 });
    await page.goto(toolUrl('jsonl-viewer', locale.id));
    await page.getByLabel(tr('Choose JSONL/NDJSON file', '选择 JSONL/NDJSON 文件'), { exact: true }).setInputFiles({
      name: editFileName + '.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(originalEditText),
    });
    const reader = page.locator('.visual-reader');
    await expect(button(reader, tr('Read as chat', '按对话读'))).toBeVisible();
    await readerAction(reader, tr, 'Read as a table', '按表格阅读');
    const table = reader.locator('.records');
    await expect(table.getByText(tr('This line is not valid JSON.', '这行不是有效的 JSON。'), { exact: true })).toBeVisible();
    await expect(reader.getByLabel(tr('Rows per page', '每页条数'), { exact: true }).locator('option:checked')).toHaveText(format(100));
    await button(reader, tr('Columns', '选择显示的列')).click();
    const columns = dialog(page, tr('Choose columns', '选择显示的列'));
    await expect(columns.getByLabel(tr('Find a column', '查找列'), { exact: true })).toBeFocused();
    const custom = columns.getByLabel(tr('Custom column path', '自定义列路径'), { exact: true });
    await custom.fill('/a~2b');
    await button(columns, tr('Add column', '添加列')).click();
    await expect(columns.getByRole('alert')).toHaveText(tr('Use ~0 for ~ and ~1 for / in a JSON Pointer.', '在 JSON Pointer 中，用 ~0 表示 ~，用 ~1 表示 /。'));
    await custom.fill('/a~1b~0欄');
    await button(columns, tr('Add column', '添加列')).click();
    await expect(custom).toHaveValue('');
    await setZoom('2');
    await expectHorizontalFit(page, '.structured-dialog, .column-list > label, .column-list > label > span, .custom-column, .custom-column button');
    await button(columns, tr('Apply columns', '应用显示列')).click();
    await setZoom('');
    await expect(table.getByRole('cell', { name: editedOriginalNumber, exact: true })).toBeVisible();
    await button(table, counted('Record {count}', '第 {count} 条记录', 1)).click();
    const inspector = reader.getByRole('complementary', { name: tr('Selected content', '选中内容'), exact: true });
    await button(inspector, 'a/b~欄').click();
    await button(inspector, tr('Edit', '修改内容')).click();
    const edit = dialog(page, tr('Edit value', '修改内容'));
    const number = edit.getByRole('textbox', { name: tr('Number', '数字'), exact: true });
    await expect(number).toBeFocused();
    await expect(number).toHaveValue(editedOriginalNumber);
    await number.fill('invalid');
    await button(edit, tr('Apply edit', '应用修改')).click();
    await expect(edit.getByRole('alert')).toHaveText(tr('Enter a valid number.', '请输入有效的数字。'));
    await expect(number).toHaveAttribute('aria-invalid', 'true');
    const raw = edit.getByRole('textbox', { name: tr('JSON value', 'JSON 内容'), exact: true });
    const negative = await page.evaluate(tag => new Intl.NumberFormat(tag, { useGrouping: false }).format(-12.5), locale.tag);
    await number.fill(negative);
    await button(edit, tr('Edit as JSON', '直接编辑 JSON')).click();
    await expect(raw).toHaveValue('-12.5');
    await button(edit, tr('Simple input', '简易输入')).click();
    await number.fill(typedNumber);
    await button(edit, tr('Edit as JSON', '直接编辑 JSON')).click();
    await expect(raw).toBeFocused();
    await expect(raw).toHaveValue(editedNumber);
    await raw.fill('{"unterminated":');
    await button(edit, tr('Apply edit', '应用修改')).click();
    await expect(edit.getByRole('alert').locator('p').first()).toHaveText(tr('The draft is not valid JSON. Correct its syntax and try again.', '草稿不是有效的 JSON。请修正语法后重试。'));
    await expect(raw).toHaveAttribute('dir', 'ltr');
    await raw.fill(editedNumber);
    await button(edit, tr('Apply edit', '应用修改')).click();
    await expect(table.getByRole('cell', { name: editedNumber, exact: true })).toBeVisible();

    const undo = button(page, tr('Undo edit', '撤销改动'));
    await expectDocumentHeadingFit(page);
    await setZoom('2');
    await expectDocumentHeadingFit(page);
    await undo.click();
    await expect(table.getByRole('cell', { name: editedOriginalNumber, exact: true })).toBeVisible();
    const original = await takeDownload(() => button(page, tr('Download copy', '下载副本')).click());
    expect(await readFile(await original.path())).toEqual(Buffer.from(originalEditText));
    await button(page, tr('Redo edit', '重做改动')).click();
    await setZoom('');
    await expect(table.getByRole('cell', { name: editedNumber, exact: true })).toBeVisible();

    await readerAction(reader, tr, 'Edit multiple values', '批量修改');
    const batch = dialog(page, tr('Edit multiple values', '批量修改'));
    await batch.getByLabel(tr('Find text', '查找文字'), { exact: true }).fill('pending');
    await batch.getByLabel(tr('Replace with', '替换为'), { exact: true }).fill('reviewed–確認');
    await button(batch, tr('Preview changes', '预览修改')).click();
    const changes = batch.getByRole('region', { name: tr('Edit preview', '修改预览'), exact: true });
    await expect(changes).toContainText(counted('Values to update ({count})', '待更新内容（{count} 处）', 1));
    await expect(changes).toContainText(counted('Affected records ({count})', '涉及记录（{count} 条）', 1));
    await expect(changes).toContainText('reviewed–確認');
    await setZoom('2');
    await expectHorizontalFit(page, '.structured-dialog, .file-tool-fields .field, .batch-preview, .batch-preview bdi, .dialog-actions button');
    await button(batch, tr('Apply changes', '应用更改')).click();
    await setZoom('');
    await expect(page.getByText(counted('Values updated ({count}). You can undo this change.', '已更新内容（{count} 处），可以撤销。', 1), { exact: true })).toBeVisible();

    async function convert(format) {
      await readerAction(reader, tr, 'Download another format', '下载其他格式');
      const convert = dialog(page, tr('Download another format', '下载其他格式'));
      await convert.getByLabel(tr('File format', '文件格式'), { exact: true }).selectOption(format);
      const fields = convert.getByLabel(tr('Columns · One field per line, or leave empty', '列路径 · 每行一列，留空自动选择'), { exact: true });
      await expect(fields).toHaveAttribute('dir', 'ltr');
      await fields.fill('/code\n/a~1b~0欄\n/note');
      await expectHorizontalFit(page, '.structured-dialog, .file-tool-fields .field, .dialog-actions button');
      const file = await takeDownload(() => button(convert, tr('Create download', '生成并下载')).click());
      const name = editFileName + '.' + format;
      const notice = page.locator('.toast-message');
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(tr('Download requested for {name}. Check your browser downloads.',
        '已请求下载 {name}。请检查浏览器的下载记录。', { name }));
      await expect(notice).toContainText(counted('Skipped records ({count}).', '跳过的记录（{count}）。', 1));
      await expect(notice.locator('bdi')).toHaveText(name);
      const path = testInfo.outputPath('converted.' + format);
      await file.saveAs(path);
      return readFile(path);
    }

    const csv = await convert('csv');
    expect(csv.toString('utf8')).toBe('\uFEFF/code,/a~1b~0欄,/note\r\n000121,' + editedNumber + ",'=2+3\r\n000700,,Plain\r\n");
    const xlsx = await convert('xlsx');
    const workbook = await ExcelBook.open(new File([xlsx], 'converted.xlsx'));
    try {
      const { rows, height } = await workbook.load(0);
      expect(height).toBe(3);
      expect(rows.get(0).map(({ raw }) => raw)).toEqual(['/code', '/a~1b~0欄', '/note']);
      expect(rows.get(1).map(({ raw, type, formula }) => [raw, type, formula])).toEqual([
        ['000121', 's', undefined], [editedNumber, 's', undefined], ['=2+3', 's', undefined],
      ]);
    } finally { await workbook.reader.close(); }

    await button(reader, tr('Tree diagram', '树状图')).click();
    await button(reader, tr('Read as chat', '按对话读')).click();
    const feed = reader.locator('.conversation-view');
    const role = feed.getByLabel(tr('Filter messages by role', '按角色查看消息'), { exact: true });
    await expect(feed.locator('.message-card').first()).toContainText(tr('User', '用户'));
    await expect(feed.getByText('مرحبا original', { exact: true })).toHaveAttribute('dir', 'auto');
    await expect(feed.getByText(tr('This message contains non-text content. Open the original text to inspect it.',
      '该消息包含非文本内容，可在原文件中查看。'), { exact: true })).toBeVisible();
    await role.selectOption('constructor');
    await expect(feed.locator('.message-card')).toHaveCount(1);
    await expect(feed.locator('.message-card strong')).toHaveText('constructor');
    await role.selectOption('assistant');
    await expect(feed.locator('.message-card strong')).toHaveText(tr('Assistant', '助手'));
    await expectHorizontalFit(page, '.conversation-tools, .conversation-tools > span, .conversation-tools select, .message-card');
    const next = webLocales.find(({ id }) => id === (locale.id === 'en' ? 'ar' : 'en'));
    await chooseLanguage(page, next.name);
    const nextTr = textFor(next.id);
    await expect(reader).toHaveAttribute('dir', next.dir);
    await expect(feed.getByLabel(nextTr('Filter messages by role', '按角色查看消息'), { exact: true })).toHaveValue('assistant');
    await expect(feed.locator('.message-card')).toContainText('Reply–返信–إجابة');
    await expect(button(page, nextTr('Undo edit', '撤销改动'))).toBeEnabled();
    const finished = await takeDownload(() => button(page, nextTr('Download copy', '下载副本')).click());
    expect(await readFile(await finished.path(), 'utf8')).toBe(originalEditText.replace(editedOriginalNumber, editedNumber).replace('pending', 'reviewed–確認'));
  });
}

for (const locale of webLocales) {
  test('localizes JSONL record navigation and source in ' + locale.tag, async ({ page, context, browserName, baseURL }) => {
    test.setTimeout(55_000);
    const tr = textFor(locale.id);
    const format = new Intl.NumberFormat(locale.tag).format;
    const countText = (english, chinese, count) => tr(english, chinese, { count: format(count) });
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(toolUrl('jsonl-viewer', locale.id));
    await page.getByLabel(tr('Choose JSONL/NDJSON file', '选择 JSONL/NDJSON 文件'), { exact: true }).setInputFiles({
      name: 'révision–原文–مراجعة.jsonl', mimeType: 'application/x-ndjson', buffer: recordsFile,
    });
    const reader = page.locator('.visual-reader');
    const rail = reader.getByRole('complementary', { name: tr('File navigation', '文件导航'), exact: true });
    const location = reader.locator('.reader-location');
    const openRail = async () => {
      if (!(await rail.isVisible())) await button(reader, tr('Open file navigation', '打开文件导航')).click();
      await expect(rail).toBeVisible();
    };
    const openJump = async () => {
      await openRail();
      await button(rail, tr('Jump to a record', '跳到指定记录')).click();
      return dialog(page, tr('Jump to a record or field', '跳转到记录或字段'));
    };
    const jumpInput = (modal) => modal.getByRole('textbox', { name: tr('Record number or field in the current record', '记录编号或当前记录的字段'), exact: true });
    async function jump(value) {
      const modal = await openJump();
      await jumpInput(modal).fill(value);
      await button(modal, tr('Jump', '前往')).click();
      await expect(modal).toHaveCount(0);
    }
    await expect(reader).toHaveAttribute('dir', locale.dir);
    const late = await openJump();
    const input = jumpInput(late);
    await expect(input).toBeFocused();
    await input.fill('999999');
    await button(late, tr('Jump', '前往')).click();
    await expect(late.getByRole('alert')).toHaveText(tr('That line is outside the file or has been removed.', '该行不在文件中，或已被移除。'));
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.fill(recordDigits[locale.id] ?? '32');
    await button(late, tr('Jump', '前往')).click();
    await expect(late).toHaveCount(0);
    await expect(location).toContainText(countText('Record {count}', '第 {count} 条记录', 32));

    await jump('/a~1b~0欄');
    await expect(location).toContainText('a/b~欄');
    await button(reader, tr('Tree diagram', '树状图')).click();
    await reader.locator('.node-selected .node-body').click();
    const inspector = reader.getByRole('complementary', { name: tr('Selected content', '选中内容'), exact: true });
    await expect(inspector.locator('.inspect-type .type-mark')).toHaveText(tr('number', '数字'));
    await expect(inspector.locator('.scalar-card')).toHaveText('9007199254740993123');
    await expect(inspector.locator('.path-chip bdi')).toHaveAttribute('dir', 'ltr');
    await button(inspector, tr('Copy selected path', '复制这个位置')).click();
    await expect(page.getByText(tr('Copied path.', '已复制位置。'), { exact: true })).toBeVisible();
    if (browserName === 'chromium') await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('#32/a~1b~0欄');
    await page.setViewportSize({ width: 640, height: 1050 });
    await page.locator('html').evaluate((html) => { html.style.zoom = '2'; });
    await expectHorizontalFit(page, '.reader-navigation, .reader-actions .button, .detail-sheet, .path-chip, .inspect-actions .button, .inspect-extra .button');
    await button(inspector, tr('Close details', '关闭内容面板')).click();
    await page.locator('html').evaluate((html) => { html.style.zoom = ''; });
    await page.setViewportSize({ width: 1440, height: 900 });

    await readerAction(reader, tr, 'Check record format', '检查记录格式');
    await openRail();
    const summary = rail.getByLabel(tr('File format summary', '文件检查结果'), { exact: true });
    await expect(summary).toContainText(countText('Readable ({count})', '可读取（{count}）', 29));
    await expect(summary).toContainText(countText('Invalid ({count})', '格式有误（{count}）', 2));
    await expect(summary).toContainText(countText('Blank ({count})', '空白（{count}）', 1));
    const src = reader.locator('.source-scroll');
    await jump('3');
    await expect(src.getByRole('status')).toHaveText(tr('This line is not valid JSON.', '这行不是有效的 JSON。'));
    await expect(src.locator('pre')).toHaveText('{"bad":');
    await src.getByText(tr('Technical details', '技术详情'), { exact: true }).click();
    await expect(src.locator('.structured-diagnostic p')).toContainText('position 7');
    await jump('4');
    await expect(src.getByRole('status')).toHaveText(tr('This line contains invalid UTF-8 bytes.', '这行含有无效的 UTF-8 字节。'));
    await jump('2');
    await expect(src.getByRole('status')).toHaveText(tr('This line is empty or contains only whitespace.', '这行为空，或只包含空白字符。'));

    await openRail();
    await button(rail, tr('Reset', '重置')).click();
    await button(rail, tr('Filter', '筛选')).click();
    const filters = dialog(page, tr('Filter what you see', '筛选内容'));
    const field = filters.getByLabel(tr('Field', '字段'), { exact: true });
    const condition = filters.getByLabel(tr('Condition', '条件'), { exact: true });
    await field.fill('rank');
    await condition.selectOption('gt');
    await filters.getByRole('textbox', { name: tr('Value', '值'), exact: true }).fill('no-number');
    const [fieldBox, conditionBox] = await Promise.all([field.boundingBox(), condition.boundingBox()]);
    expect(Math.abs(conditionBox.y - fieldBox.y)).toBeLessThan(2);
    await expectHorizontalFit(page, '.structured-dialog, .filter-rule, .filter-rule .field, .rule-buttons .button, .dialog-actions .button');
    await button(filters, tr('Apply filters', '应用筛选')).click();
    await expect(filters.getByRole('alert')).toHaveText(tr('Enter a valid JSON number for this comparison.', '这个比较条件需要有效的 JSON 数字。'));
    const filterValue = filters.getByRole('textbox', { name: tr('Value', '值'), exact: true });
    await expect(filterValue).toBeFocused();
    await expect(filterValue).toHaveValue('no-number');
    await filterValue.fill('25');
    await button(filters, tr('Apply filters', '应用筛选')).click();
    await expect(rail.getByText(countText('Matching records ({count})', '匹配记录（{count}）', 3), { exact: true })).toBeVisible();
    await button(rail, tr('Sort', '排序')).click();
    const order = dialog(page, tr('Choose a record order', '记录怎么排'));
    await order.getByLabel(tr('Sort by field', '按哪个字段'), { exact: true }).fill('rank');
    await order.getByLabel(tr('Direction', '方向'), { exact: true }).selectOption('true');
    await button(order, tr('Apply order', '应用顺序')).click();
    await expect(rail.locator('.rail-item').first()).toContainText('Dernier–終章–الختام');
    await rail.locator('.rail-item').first().click();
    await jump('/２');
    await expect(src.locator('.syntax[dir="ltr"]')).toContainText('"literal-key"');
    await button(reader, tr('Copy generated JSON', '复制生成的 JSON')).click();
    await expect(page.getByText(tr('Copied generated JSON.', '已复制生成的 JSON。'), { exact: true })).toBeVisible();
    if (browserName === 'chromium') await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('"literal-key"');
    const wrap = button(reader, tr('Wrap text', '自动换行'));
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed', 'false');
    await expectHorizontalFit(page, '.reader-actions .button, .source-toolbar, .source-toolbar .button');

    const next = webLocales.find(({ id }) => id === (locale.id === 'en' ? 'ar' : 'en'));
    await chooseLanguage(page, next.name);
    await expect(reader).toHaveAttribute('dir', next.dir);
    await expect(src.locator('.syntax[dir="ltr"]')).toContainText('"literal-key"');
    const nextTr = textFor(next.id);
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, nextTr('Download copy', '下载副本')).click()]);
    expect(await readFile(await download.path())).toEqual(recordsFile);
  });
}

test('keeps literal XML available in the localized original text view', async ({ page }) => {
  const id = 'es-ar';
  const tr = textFor(id);
  const xml = {
    valid: '<note><word>Revisión</word></note>',
    article: '<article xmlns="http://www.w3.org/1999/xhtml"><p>Revisión&#13;2</p></article>',
    malformed: '<note><word></note>',
    declaration: '<?xml version="1.0"?><!DOCTYPE note><note>Origen</note>',
  };
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(toolUrl('json-viewer', id));
  await page.getByLabel(tr('Choose JSON file', '选择 JSON 文件'), { exact: true }).setInputFiles({
    name: 'contenido.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(xml)),
  });
  const reader = page.locator('.visual-reader');
  const open = async (key) => {
    await button(reader, tr('Open file navigation', '打开文件导航')).click();
    await button(reader.locator('.record-rail'), tr('Jump to a field', '查找指定分支')).click();
    const jump = dialog(page, tr('Jump to a field', '跳转到字段'));
    await jump.getByRole('textbox', { name: tr('Field name or path', '字段名称或路径'), exact: true }).fill('/' + key);
    await button(jump, tr('Jump', '前往')).click();
    await button(reader, tr('Tree diagram', '树状图')).click();
    await reader.locator('.node-selected[data-node-label=' + JSON.stringify(key) + '] .node-body').click();
    await button(reader.locator('.detail-sheet'), tr('View XML', '阅读 XML')).click();
    return reader.locator('.source-scroll');
  };
  const source = await open('valid');
  await expect(source.locator('pre[dir="ltr"]')).toHaveText('<note>\n  <word>Revisión</word>\n</note>');
  const formats = reader.getByRole('group', { name: tr('Text format', '文本格式'), exact: true });
  await button(formats, 'JSON').click();
  await expect(source.locator('pre')).toHaveText(JSON.stringify(xml.valid));
  await button(reader, tr('Tree diagram', '树状图')).click();

  await open('article');
  await button(reader, tr('Edit XML', '编辑 XML')).click();
  const edit = dialog(page, tr('Edit XML', '编辑 XML'));
  const expected = '<article xmlns="http://www.w3.org/1999/xhtml">\n  <p>Revisión&#13;2</p>\n</article>';
  await button(edit, tr('Format', '排版')).click();
  await expect(edit.getByRole('textbox')).toHaveValue(expected);
  await button(edit, tr('Apply edit', '应用修改')).click();
  await expect(edit).toBeHidden();
  await expect(source.locator('pre')).toHaveText(expected);
  await button(formats, 'JSON').click();
  await expect(source.locator('pre')).toHaveText(JSON.stringify(expected));
  await button(reader, tr('Tree diagram', '树状图')).click();

  await open('malformed');
  await expect(source.getByRole('status')).toHaveText(tr('This XML is not well-formed. Check its tags and attributes.'));
  await expect(source.locator('pre')).toHaveText(xml.malformed);
  await button(reader, tr('Tree diagram', '树状图')).click();

  await open('declaration');
  await expect(source.getByRole('status')).toHaveText(tr('This XML uses a document type declaration. Read it in the JSON text view.'));
  await button(formats, 'JSON').click();
  await expect(source.locator('pre')).toHaveText(JSON.stringify(xml.declaration));
});

for (const locale of webLocales) {
  test('localizes original PDF text editing in ' + locale.tag, async ({ page }, testInfo) => {
    const tr = textFor(locale.id);
    const revised = 'North intake closes Monday.';
    const next = webLocales.find(({ id }) => id === (locale.id === 'en' ? 'ar' : 'en'));
    const nextText = textFor(next.id);
    const panelOf = (labels) => page.getByRole('region', { name: labels('Replace text on the page', '替换页面上的文字'), exact: true });
    const fieldOf = (panel, labels) => panel.getByRole('textbox', { name: labels('Replacement text', '替换后的文字'), exact: true });
    const findOf = (panel, labels) => panel.getByRole('textbox', { name: labels('Find original text', '查找原有文字'), exact: true });
    const fit = '.replacement-dialog, .replacement-dialog .dialog-heading h2, .replacement-dialog .dialog-actions .button, ' +
      '.replacement-dialog .delivery-compare-tools .button, .replacement-dialog .delivery-split-control';

    await page.setViewportSize({ width: 320, height: 820 });
    await page.goto(toolUrl('edit-pdf-text', locale.id));
    const original = await originalTextPdf();
    await page.getByLabel(tr('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
      name: 'Service–原文–مراجعة.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original),
    });
    const panel = panelOf(tr);
    const find = findOf(panel, tr);
    // A cold load downloads the PDF engine before opening the editor.
    await expect(panel).toHaveAttribute('dir', locale.dir, { timeout: 25_000 });
    await find.fill('No result 412963');
    await button(panel, tr('Find', '查找')).click();
    await expect(panel.getByText(tr('This group of pages had no matches.', '这一批页面没有匹配。'), { exact: true })).toBeVisible();
    await find.fill(firstSourceLine);
    await button(panel, tr('Find', '查找')).click();
    const number = new Intl.NumberFormat(locale.tag).format(1);
    const resultName = tr('Page {page}', '第 {page} 页', { page: number }) + ' · ' + firstSourceLine;
    await button(panel, resultName).click();
    const entry = fieldOf(panel, tr);
    await expect(entry).toHaveValue(firstSourceLine);
    const oversized = 'Expanded wording '.repeat(31).trim();
    await entry.fill(oversized);
    const previewTitle = tr('Preview changes to original text', '预览原文修改');
    await button(panel, tr('Replace this match', '替换这一处')).click();
    const failed = dialog(page, previewTitle);
    await expect(failed.getByRole('alert')).toHaveText(tr(
      'The new text does not fit these lines. Shorten it or select more of this paragraph.',
      '新文字在这些行里放不下。请缩短内容，或多选几行同一段的文字。',
    ));
    await expect(button(failed, tr('Confirm replacement', '确认替换'))).toHaveCount(0);
    await button(failed, tr('Back to editing', '返回修改')).click();
    await expect(entry).toHaveValue(oversized);
    await entry.fill(revised);

    await chooseLanguage(page, next.name);
    const changed = panelOf(nextText);
    await expect(changed).toHaveAttribute('dir', next.dir);
    await expect(findOf(changed, nextText)).toHaveValue(firstSourceLine);
    await expect(fieldOf(changed, nextText)).toHaveValue(revised);
    await chooseLanguage(page, locale.name);
    await expect(entry).toHaveValue(revised);

    await button(panel, tr('Replace this match', '替换这一处')).click();
    const preview = dialog(page, previewTitle);
    await expect(preview).toHaveAttribute('dir', locale.dir);
    await expect(preview.getByText(firstSourceLine, { exact: true })).toBeVisible();
    const divider = preview.getByRole('slider', {
      name: tr('Original and edited page divider', '原页与修改后页面的分界'), exact: true,
    });
    await expect(divider).toHaveCSS('direction', 'ltr');
    await divider.press('ArrowRight');
    await expect(divider).toHaveValue('1');
    await button(preview, tr('Show full page', '查看整页')).click();
    await button(preview, tr('Show edited area', '查看修改区域')).click();
    await expectHorizontalFit(page, fit);
    await page.setViewportSize({ width: 640, height: 1120 });
    await page.locator('html').evaluate((root) => { root.style.zoom = '2'; });
    const apply = button(preview, tr('Confirm replacement', '确认替换'));
    await expect(apply).toBeEnabled({ timeout: 15_000 });
    await apply.scrollIntoViewIfNeeded();
    await expectHorizontalFit(page, fit);
    await expectWholeWords(page, '.replacement-dialog .dialog-actions button, .replacement-dialog .delivery-compare-tools .button');
    await apply.click();
    await expect(page.getByText(tr('The page text has been replaced.', '已替换页面文字。'), { exact: true })).toBeVisible();
    await button(page, tr('Undo PDF edit', '撤销 PDF 修改')).click();
    await expect(button(page, tr('Redo PDF edit', '重做 PDF 修改'))).toBeEnabled();
    await button(page, tr('Redo PDF edit', '重做 PDF 修改')).click();
    await expect(button(page, tr('Undo PDF edit', '撤销 PDF 修改'))).toBeEnabled();

    const [download] = await Promise.all([
      page.waitForEvent('download'), button(page, tr('Download PDF', '下载 PDF')).click(),
    ]);
    const path = testInfo.outputPath('revised.pdf');
    await download.saveAs(path);
    const [before, after] = await Promise.all([PDFDocument.load(original), readFile(path).then(bytes => PDFDocument.load(bytes))]);
    expect(after.getPageCount()).toBe(before.getPageCount());
    expect(after.getPage(1).getCropBox()).toEqual(before.getPage(1).getCropBox());
    expect(after.getPage(1).getRotation()).toEqual(before.getPage(1).getRotation());
    expect(after.getForm().getTextField('Filed by').getText()).toBe('Desk A');
    const link = after.getPage(0).node.Annots().asArray().map((ref) => after.context.lookup(ref))
      .find((annotation) => annotation.lookup(PDFName.of('Subtype')) === PDFName.of('Link'));
    expect(link.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText()).toBe('https://example.org/permit-info');
  });
}


for (const locale of webLocales) {
  test('localizes cross-page PDF text replacement in ' + locale.tag, async ({ page }, testInfo) => {
    test.setTimeout(55_000);
    const tr = textFor(locale.id);
    const number = new Intl.NumberFormat(locale.tag).format;
    const title = tr('Find and replace across pages', '跨页查找与替换');
    const fit = '.batch-replace-dialog, .batch-replace-dialog .dialog-heading h2, .batch-replace-dialog .field, ' +
      '.batch-replace-dialog .batch-replace-field small, .batch-replace-dialog .batch-replace-actions button, ' +
      '.batch-replace-dialog .dialog-actions button, .batch-replace-dialog .delivery-split-control';
    const source = await batchReplacementPdf();

    await page.setViewportSize({ width: 320, height: 850 });
    await page.goto(toolUrl('batch-replace-pdf-text', locale.id));
    await page.getByLabel(tr('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
      name: 'Shipment–原件–تقرير.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
    });
    const work = dialog(page, title);
    await expect(work).toBeVisible({ timeout: 15_000 });
    // A cold load downloads the PDF engine before opening the editor.
    await expect(work).toHaveAttribute('dir', locale.dir, { timeout: 25_000 });
    await work.getByRole('textbox', { name: tr('Find original text', '查找原有文字'), exact: true }).fill(pdfCode);
    const replacement = work.getByRole('textbox', { name: tr('Replace with', '替换为'), exact: true });
    await replacement.fill(revisedCode);
    const range = work.getByRole('textbox', { name: tr('Search pages', '查找页码'), exact: true });
    await range.fill('5');
    const find = button(work, tr('Find matches', '查找匹配'));
    await expect(find).toBeDisabled();
    await expect(work.getByText(tr('Enter a valid range, such as 1, 3-5.', '请输入有效页码，例如 1、3–5。'), { exact: true })).toBeVisible();
    await range.fill(number(1) + '–' + number(2));
    await work.getByRole('checkbox', { name: tr('Match case', '区分大小写'), exact: true }).check();
    await work.getByRole('checkbox', { name: tr('Whole words', '仅匹配完整词'), exact: true }).check();
    await find.click();
    await expect(work.getByRole('status')).toHaveText(tr('{count} matches', '{count} 个匹配', { count: number(4) }));
    await expectHorizontalFit(page, fit);
    await expect(button(work, tr('Select eligible matches', '勾选可替换的匹配'))).toBeDisabled();
    const skipped = work.getByRole('checkbox', { name: tr('Select match {number} · {page}', '选择第 {number} 处 · {page}', {
      number: number(3), page: tr('Page {page}', '第 {page} 页', { page: number(2) }),
    }), exact: true });
    await skipped.uncheck();
    await expect(work.getByText(tr('{count} selected', '已选 {count} 处', { count: number(3) }), { exact: true })).toBeVisible();
    const prepare = button(work, tr('Preview selected replacements', '预览所选替换'));
    await prepare.click();
    const comparison = work.getByRole('region', { name: tr('Compare text replacements', '对照批量替换') });
    await comparison.getByRole('combobox', { name: tr('Changed pages', '查看修改过的页'), exact: true }).selectOption('2');
    const divider = comparison.getByRole('slider', {
      name: tr('Original and replaced page divider', '原页与替换后页面的分界'), exact: true,
    });
    await expect(divider).toHaveCSS('direction', 'ltr');
    await button(work, tr('Back to matches', '返回修改选择')).click();
    await expect(skipped).not.toBeChecked();
    await expect(range).toHaveValue(number(1) + '–' + number(2));
    await expect(replacement).toHaveValue(revisedCode);

    await prepare.click();
    await page.setViewportSize({ width: 640, height: 1120 });
    await page.locator('html').evaluate((root) => { root.style.zoom = '2'; });
    const apply = button(work, tr('Apply selected replacements', '应用所选替换'));
    await expect(apply).toBeEnabled({ timeout: 15_000 });
    await apply.scrollIntoViewIfNeeded();
    await expectHorizontalFit(page, fit);
    const counts = work.locator('.batch-replace-change-counts');
    await expect(counts.getByText(tr('Matches to update {count}', '待修改 {count} 处', { count: number(3) }), { exact: true })).toBeVisible();
    await expect(counts.getByText(tr('Pages affected {pages}', '涉及 {pages} 页', { pages: number(2) }), { exact: true })).toBeVisible();
    await expectWholeWords(page, '.batch-replace-change-counts span, .batch-replace-dialog .dialog-actions button');
    await apply.click();
    await expect(page.getByText(tr('Updated {count} matches. Undo is available.', '已更新 {count} 处原文。可一次撤销。', {
      count: number(3),
    }), { exact: true })).toBeVisible();
    await button(page, tr('Undo PDF edit', '撤销 PDF 修改')).click();
    await expect(button(page, tr('Undo PDF edit', '撤销 PDF 修改'))).toBeDisabled();
    await button(page, tr('Redo PDF edit', '重做 PDF 修改')).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'), button(page, tr('Download PDF', '下载 PDF')).click(),
    ]);
    const path = testInfo.outputPath('localized-batch.pdf');
    await download.saveAs(path);
    const [before, after] = await Promise.all([PDFDocument.load(source), readFile(path).then(bytes => PDFDocument.load(bytes))]);
    expect(after.getPageCount()).toBe(before.getPageCount());
    expect(after.getPage(1).getCropBox()).toEqual(before.getPage(1).getCropBox());
    expect(after.getPage(1).getRotation()).toEqual(before.getPage(1).getRotation());
    expect(after.getForm().getTextField('Approval reference').getText()).toBe(pdfCode);
    const link = after.getPage(1).node.Annots().asArray().map((ref) => after.context.lookup(ref))
      .find((annotation) => annotation.lookup(PDFName.of('Subtype')) === PDFName.of('Link'));
    expect(link.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText()).toBe('https://example.org/shipping');
  });
}

const worksheetTestName = 'Rapport–原件–مراجعة';
const worksheetTestBytes = async () => {
  const strings = (values) => values.map((raw) => ({ type: 's', raw }));
  const row = (code, raw, note) => [{ type: 's', raw: code }, { type: 'n', raw }, { type: 's', raw: note }];
  const { blob } = await makeExcel({ sheetName: 'Audit–核對–בדיקה', width: 3, rows: [
    strings(['Code', 'Quantity', 'Note']), row('000121', '12.5', 'Draft–原件–مراجعة'),
    row('000220', '8.5', 'Draft–保存–مسودة'), row('000531', '16.25', '=2+3'),
  ] });
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  try {
    for (const entry of await reader.getEntries()) {
      let data = await entry.getData(new Uint8ArrayWriter());
      if (entry.filename === 'xl/workbook.xml') {
        const source = new TextDecoder().decode(data);
        data = new TextEncoder().encode(source.replace('<sheets>', '<workbookProtection/><sheets>'));
      }
      await writer.add(entry.filename, new Uint8ArrayReader(data));
    }
    return Buffer.from(await writer.close());
  } finally { await reader.close(); }
};

for (const locale of webLocales) {
  test('localizes worksheet views and native edits in ' + locale.tag, async ({ page }, testInfo) => {
    const tr = textFor(locale.id);
    const format = new Intl.NumberFormat(locale.tag, { useGrouping: false });
    const decimal = format.formatToParts(1.1).find(({ type }) => type === 'decimal').value;
    const digit = (value) => editDigitSets[locale.id]?.[value] ?? format.format(Number(value));
    const localized = (value) => value.replace(/[0-9]/g, digit).replace('.', decimal);
    const cell = (address) => sheet.locator(`[data-cell="${address}"]`);
    const sheetFit = '.sheet-tools, .sheet-actions, .sheet-tools .button, .sheet-tools input, .sheet-search label span, .formula-bar, .formula-bar .button';
    const sheetWords = '.sheet-tools .button, .sheet-search label span, .formula-bar form .button';

    await page.setViewportSize({ width: 320, height: 820 });
    await page.goto(toolUrl('excel-viewer', locale.id));
    const pick = page.getByLabel(tr('Choose Excel file', '选择 Excel 文件'), { exact: true });
    await expect(pick).toHaveAttribute('accept', '.xlsx,.xlsm');
    const fixture = await worksheetTestBytes();
    await pick.setInputFiles({ name: worksheetTestName + '.xls', mimeType: 'application/vnd.ms-excel', buffer: fixture });
    await expect(page.locator('.toast-message')).toHaveText(tr('For .xls or .ods, save an .xlsx copy with a free app such as LibreOffice.', '对于 .xls 或 .ods，请用 LibreOffice 等免费软件另存为 .xlsx 副本。'));
    await pick.setInputFiles({ name: worksheetTestName + '.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: fixture });
    const sheet = page.locator('.spreadsheet');
    const grid = sheet.getByRole('grid', { name: tr('Worksheet cells', '工作表单元格'), exact: true });
    await expect(sheet).toHaveAttribute('dir', locale.dir);
    await expect(grid).toHaveAttribute('dir', 'ltr');
    await expect(cell('A2')).toHaveText('000121');
    await expect(sheet.locator('.sheet-search label')).toHaveText(tr('Find in this sheet', '查找工作表内容'));
    await expectHorizontalFit(page, sheetFit);
    await expectWholeWords(page, sheetWords + ', .cell-formula-hint');
    await page.setViewportSize({ width: 640, height: 1120 });
    await page.locator('html').evaluate((root) => { root.style.zoom = '2'; });
    await expectHorizontalFit(page, sheetFit + ', .cell-formula-hint');
    await expectWholeWords(page, sheetWords + ', .cell-formula-hint');
    await page.locator('html').evaluate((root) => { root.style.zoom = ''; });
    await page.setViewportSize({ width: 320, height: 820 });

    const rowPosition = () => sheet.evaluate((workspace) => {
      const current = workspace.querySelector('[data-cell="A2"]');
      return current ? current.getBoundingClientRect().top - workspace.getBoundingClientRect().top : null;
    });
    let beforeSelection;
    await expect.poll(async () => {
      beforeSelection = await rowPosition();
      return beforeSelection;
    }).not.toBeNull();
    await cell('A2').dblclick();
    const firstEdit = dialog(page, tr('Cell {address}', '单元格 {address}', { address: 'A2' }));
    await expect(firstEdit.getByRole('textbox', { name: tr('Cell value', '单元格内容'), exact: true })).toHaveValue('000121');
    await button(firstEdit, tr('Close dialog', '关闭窗口')).click();
    await expect.poll(rowPosition).toBeCloseTo(beforeSelection, 0);

    await sheet.getByLabel(tr('Go to cell address', '转到单元格地址'), { exact: true }).fill('B' + digit('4'));
    await button(sheet, tr('Go', '转到')).click();
    await expect(cell('B4')).toHaveAttribute('aria-selected', 'true');
    await sheet.getByLabel(tr('Find in this sheet', '查找工作表内容'), { exact: true }).fill('000121');
    await button(sheet, tr('Find', '查找')).click();
    await expect(cell('A2')).toHaveAttribute('aria-selected', 'true');

    await button(sheet, tr('Filter', '筛选')).click();
    const filter = dialog(page, tr('Filter worksheet', '筛选工作表'));
    await filter.getByLabel(tr('Column (such as B)', '列（例如 B）'), { exact: true }).fill('B');
    await filter.getByRole('combobox', { name: tr('Condition', '条件'), exact: true }).selectOption('above');
    const match = filter.getByRole('textbox', { name: tr('Match value', '匹配值'), exact: true });
    await match.fill('invalid');
    await filter.getByRole('checkbox', { name: tr('Keep a header row', '保留表头行'), exact: true }).check();
    const applyFilter = button(filter, tr('Apply filter', '应用筛选'));
    await applyFilter.click();
    await expect(filter.getByRole('alert')).toHaveText(tr('Choose a valid column and number for this filter.', '请为这个筛选条件选择有效的列和数字。'));
    await match.fill(localized('10.125'));
    await applyFilter.click();
    await expect(filter).toHaveCount(0);
    await expect(cell('B3')).toHaveCount(0);
    const sort = button(grid, tr('Sort column {name}', '按 {name} 列排序', { name: 'B' }));
    await sort.click();
    await expect(grid.locator('[aria-sort="ascending"]')).toHaveCount(1);
    await sort.click();
    await expect(grid.locator('[aria-sort="descending"]')).toHaveCount(1);
    await expect(button(sheet, tr('Clear sort', '清除排序'))).toBeVisible();

    await button(sheet, tr('Replace', '替换')).click();
    const replace = dialog(page, tr('Replace text', '批量替换文字'));
    await replace.getByLabel(tr('Column (such as B)', '列（例如 B）'), { exact: true }).fill('C');
    await replace.getByLabel(tr('Find text', '查找文字'), { exact: true }).fill('Draft');
    await replace.getByLabel(tr('Replace with', '替换成'), { exact: true }).fill('Reviewed');
    await button(replace, tr('Replace in current view', '替换当前视图')).click();
    await expect(cell('C2')).toHaveText('Reviewed–原件–مراجعة');

    await cell('B2').dblclick();
    const edit = dialog(page, tr('Cell {address}', '单元格 {address}', { address: 'B2' }));
    const value = edit.getByRole('textbox', { name: tr('Cell value', '单元格内容'), exact: true });
    const apply = button(edit, tr('Apply cell edit', '应用修改'));
    await value.fill('invalid');
    await apply.click();
    await expect(edit.getByRole('alert')).toHaveText(tr('Enter a finite number.', '请输入有限的数字。'));
    await value.fill(localized('29.75'));
    await page.setViewportSize({ width: 640, height: 1120 });
    await page.locator('html').evaluate((root) => { root.style.zoom = '2'; });
    await expectHorizontalFit(page, 'dialog[open], dialog[open] .field, dialog[open] .dialog-actions button');
    await apply.click();
    await expect(cell('B2')).toHaveText('29.75');
    await expectDocumentHeadingFit(page);
    await expectHorizontalFit(page, sheetFit);
    await expectWholeWords(page, sheetWords);
    await button(page, tr('Undo edit', '撤销改动')).click();
    await expect(cell('B2')).toHaveText('12.5');
    await button(page, tr('Redo edit', '重做改动')).click();
    await expect(cell('B2')).toHaveText('29.75');

    const exportLabel = tr('Export table', '导出表格');
    await button(sheet, exportLabel).click();
    const exporter = dialog(page, exportLabel);
    await exporter.getByRole('combobox', { name: tr('Output format', '文件格式'), exact: true }).selectOption('csv');
    await expectHorizontalFit(page, 'dialog[open], dialog[open] .field, dialog[open] .dialog-actions button');
    const [csv] = await Promise.all([page.waitForEvent('download'), button(exporter, tr('Download export', '下载导出文件')).click()]);
    const csvPath = testInfo.outputPath('filtered.csv');
    await csv.saveAs(csvPath);
    expect(await readFile(csvPath, 'utf8')).toBe(`\uFEFFCode,Quantity,Note\r\n000121,29.75,Reviewed–原件–مراجعة\r\n000531,16.25,'=2+3\r\n`);

    const next = webLocales.find(({ id }) => id === (locale.id === 'en' ? 'ar' : 'en'));
    await chooseLanguage(page, next.name);
    await expect(sheet).toHaveAttribute('dir', next.dir);
    await expect(cell('B2')).toHaveText('29.75');
    await expect(cell('B3')).toHaveCount(0);
    const nextText = textFor(next.id);
    const [xlsx] = await Promise.all([page.waitForEvent('download'), button(page, nextText('Download copy', '下载副本')).click()]);
    expect(xlsx.suggestedFilename()).toBe(worksheetTestName + '.edited.xlsx');
    const xlsxPath = testInfo.outputPath('edited.xlsx');
    await xlsx.saveAs(xlsxPath);
    const workbook = await ExcelBook.open(new File([await readFile(xlsxPath)], xlsx.suggestedFilename()));
    try {
      const { rows } = await workbook.load(0);
      expect(workbook.sheets[0].name).toBe('Audit–核對–בדיקה');
      expect(rows.get(1)[0]).toMatchObject({ raw: '000121', type: 's' });
      expect(rows.get(1)[1]).toMatchObject({ raw: '29.75', type: 'n' });
      expect(rows.get(1)[2]).toMatchObject({ raw: 'Reviewed–原件–مراجعة', type: 's' });
      expect(rows.get(2)[1]).toMatchObject({ raw: '8.5', type: 'n' });
      expect(rows.get(2)[2]).toMatchObject({ raw: 'Draft–保存–مسودة', type: 's' });
      expect(rows.get(3)[2]).toMatchObject({ raw: '=2+3', type: 's' });
      expect(rows.get(3)[2].formula).toBeUndefined();
    } finally { await workbook.reader.close(); }
  });
}

test('opens an XLSX workbook and a CSV through their own public pages', async ({ page }) => {
  const { blob } = await makeExcel({ sheetName: 'Source', width: 1, rows: [[{ type: 's', raw: 'Workbook value' }]] });
  await page.goto(toolUrl('excel-viewer'));
  await page.getByLabel('Choose Excel file').setInputFiles({
    name: 'values.xlsx', mimeType: blob.type, buffer: Buffer.from(await blob.arrayBuffer()),
  });
  await expect(page.locator('[data-cell="A1"]')).toHaveText('Workbook value');
  await expect(dialog(page, 'Export table')).toHaveCount(0);
  await page.goto(toolUrl('csv-viewer'));
  await page.getByLabel('Choose CSV or TSV file').setInputFiles({
    name: 'values.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Quantity\r\nMap,2\r\n'),
  });
  await expect(page.locator('[data-cell="B2"]')).toHaveText('2');
  await expect(dialog(page, 'Export table')).toHaveCount(0);
});

test('opens the localised LaTeX workbench from home search using Enter', async ({ page, baseURL }) => {
  for (const [id, request] of [['en', 'online latex compiler without login'], ['nl', 'online latex editor'], ['es-es', 'editor latex online']]) {
    await page.goto(toolUrl(null, id));
    const input = page.locator('.home-tool-search input[type=search]');
    await input.fill(request);
    const top = page.locator('.home-tool-results a').first();
    const workbench = workbenchHref(id);
    await expect(top).toHaveAttribute('href', workbench);
    await expect(top).toHaveText(copies.get(id).messages['Open LaTeX workbench'] ?? 'Open LaTeX workbench');
    const destination = new URL(workbench, baseURL).href;
    // Capture the requested navigation locally, including the public-build URL.
    await page.route(destination, route => route.fulfill({ status: 204 }), { times: 1 });
    const [navigation] = await Promise.all([page.waitForRequest(destination), input.press('Enter')]);
    expect(navigation.isNavigationRequest()).toBe(true);
  }
});

test('navigates search results with arrow keys and leaves IME candidates alone', async ({ page, baseURL }) => {
  await page.goto(toolUrl(null));
  const field = page.locator('.home-tool-search input[type=search]');
  const choices = page.locator('.home-tool-results a');
  await field.fill('XLSX ↔ CSV');
  await expect(choices).toHaveCount(2);
  await field.press('ArrowDown');
  await expect(choices.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('XLSX ↔ CSV');
  await field.press('ArrowUp');
  await expect(choices.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(field).toBeFocused();
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(field).toHaveValue('XLSX ↔ CSV');
  await field.dispatchEvent('keydown', { key: 'ArrowDown', keyCode: 229 });
  await expect(field).toBeFocused();
  await field.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(choices.last()).toBeFocused();
  // The example menu underneath must never intercept a result click.
  await choices.last().click({ position: { x: 18, y: 28 }, trial: true });
  await page.keyboard.press('Tab');
  await expect(choices.first()).toBeHidden();
  await field.focus();
  await expect(choices.first()).toBeVisible();
  await expect(field).toHaveValue('XLSX ↔ CSV');
  await field.press('ArrowUp');
  await expect(choices.last()).toBeFocused();
  const destination = new URL(await choices.last().getAttribute('href'), baseURL);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(destination.href);
});

test('lets the visitor choose a worksheet direction and follows left arrows', async ({ page, baseURL }) => {
  await page.goto(toolUrl(null));
  const field = page.locator('.home-tool-search input[type=search]');
  const choices = page.locator('.home-tool-results a');
  await field.fill('XLSX ↔ CSV');
  await expect(choices).toHaveCount(2);
  await field.press('Enter');
  await expect(choices.first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(choices.last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await field.fill('CSV ← Excel');
  await field.press('Enter');
  await expect(page).toHaveURL(new URL(toolUrl('excel-to-csv'), baseURL).href);
  await expect(page.getByLabel('Choose Excel file', { exact: true })).toHaveCount(1);
});

test('converts CSV and TSV to Excel from the localized header', async ({ page, baseURL }, evidence) => {
  const locale = 'de';
  const copy = copies.get(locale);
  const tr = textFor(locale);
  const id = 'csv-to-excel';
  await page.goto(toolUrl(null, locale));
  const menu = worksheetMenu(page);
  await menu.locator('summary').press('Enter');
  const link = menu.getByRole('link', { name: copy.tools[id][0], exact: true });
  await expect(link).toHaveAttribute('href', toolUrl(id, locale));
  await link.click();
  await expect(page).toHaveURL(new URL(toolUrl(id, locale), baseURL).href);
  await expect(page.getByRole('heading', { name: copy.tools[id][0], level: 1 })).toBeVisible();
  await expect(page.locator('.tool-back')).toHaveAttribute('href', toolUrl(null, locale) + '#tool-directory-title');
  for (const related of ['excel-to-csv', 'csv-viewer']) {
    await expect(page.locator('.tool-related').getByRole('link', { name: copy.tools[related][0], exact: true }))
      .toHaveAttribute('href', toolUrl(related, locale));
  }

  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const picker = page.getByLabel(tr('Choose CSV or TSV file', '选择 CSV 或 TSV 文件'), { exact: true });
  const exporter = dialog(page, tr('Export table', '导出表格'));
  await expect(exporter).toHaveCount(0);
  await picker.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Not a table') });
  await expect(page.getByRole('alert')).toHaveText(tr('Choose a CSV or TSV file.', '请选择 CSV 或 TSV。'));
  await expect(exporter).toHaveCount(0);

  const { read } = await import('xlsx');
  const inputs = [
    { name: 'receiving.csv', mimeType: 'text/csv', separator: ',', note: 'München, 检证\n"Nord"' },
    { name: 'dispatch.tsv', mimeType: 'text/tab-separated-values', separator: '\t', note: 'München\t检证\n"Nord"' },
  ];
  for (const [index, { name, mimeType, separator, note }] of inputs.entries()) {
    const buffer = Buffer.from(`Code${separator}Note\r\n00042${separator}"${note.replaceAll('"', '""')}"\r\n`);
    const file = { name, mimeType, buffer };
    if (index === 0) await picker.setInputFiles(file);
    else {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Open file', '打开文件')).click()]);
      await chooser.setFiles(file);
    }
    await expect(exporter).toBeVisible();
    await expect(exporter.getByLabel(tr('Output format', '文件格式'))).toHaveValue('xlsx');
    await expect(exporter.getByLabel(tr('Export scope', '范围'))).toHaveValue('sheet');
    expect(downloads).toHaveLength(index);
    const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, tr('Download export', '下载导出文件')).click()]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/u);
    const workbook = read(await readFile(await download.path()));
    expect(workbook.SheetNames).toHaveLength(1);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    expect(sheet['!ref']).toBe('A1:B2');
    expect(sheet.A2).toMatchObject({ t: 's', v: '00042' });
    expect(sheet.B2).toMatchObject({ t: 's', v: note });
    await download.saveAs(evidence.outputPath(download.suggestedFilename()));
    await expect(exporter).toHaveCount(0);
    await expect(button(page, tr('Export table', '导出表格'))).toBeFocused();
  }
  expect(downloads).toHaveLength(inputs.length);
});

test('previews selected CSV numeric columns and downloads safe Excel values on a narrow screen', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto(toolUrl('csv-to-excel'));
  await page.getByLabel('Choose CSV or TSV file').setInputFiles({ name: 'prices.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Code,Amount,Date,Formula,Note\r\n0017,"1.234,50",2026-11-27,=1+1,"Two\nlines"\r\n0018,-5,2026-11-28,+SUM(),456\r\n') });
  const exporter = dialog(page, 'Export table');
  await exporter.getByLabel('Suggest number and date types', { exact: true }).uncheck();
  await exporter.getByText('Convert selected columns to numbers', { exact: true }).click();
  await exporter.getByLabel('First row is a header').check();
  await exporter.getByLabel('Decimal separator').selectOption(',');
  const columns = exporter.getByLabel('Columns', { exact: true });
  await columns.fill('2');
  await expect(columns).toHaveAttribute('aria-invalid', 'true');
  await expect(button(exporter, 'Download export')).toBeDisabled();
  await columns.fill('A, B, C, D');
  const preview = exporter.getByRole('list', { name: 'Preview' });
  await expect(preview.getByText('1234.5', { exact: true })).toBeVisible();
  await expect(preview.getByRole('listitem').filter({ hasText: '0017' })).toContainText('Keep text');
  await expect(preview.getByRole('listitem').filter({ hasText: '2026-11-27' })).toContainText('Keep text');
  const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Download export').click()]);
  expect(download.suggestedFilename()).toBe('prices.xlsx');
  const { read } = await import('xlsx');
  const workbook = read(await readFile(await download.path()));
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  expect(sheet.B2).toMatchObject({ t: 'n', v: 1234.5 });
  expect(sheet.B3).toMatchObject({ t: 'n', v: -5 });
  for (const [cell, value] of [['A2', '0017'], ['C2', '2026-11-27'], ['D2', '=1+1'], ['E2', 'Two\nlines'], ['E3', '456']]) {
    expect(sheet[cell]).toMatchObject({ t: 's', v: value });
    expect(sheet[cell].f).toBeUndefined();
  }
  await download.saveAs(evidence.outputPath(download.suggestedFilename()));
  await expect(exporter).toHaveCount(0);
  await expect(button(page, 'Export table')).toBeFocused();
});

test('the CSV exercise preserves both reference codes in the Excel download', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('./support/');
  await page.getByRole('link', { name: 'sample spreadsheet', exact: true }).click();
  const open = button(page.locator('#example'), 'Open this example');
  await expect(open).toBeVisible();
  await open.click();
  const exporter = dialog(page, 'Export table');
  const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Download export').click()]);
  expect(download.suggestedFilename()).toBe('leading-zeros.xlsx');
  const { read } = await import('xlsx');
  const workbook = read(await readFile(await download.path()));
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  expect(sheet.A2).toMatchObject({ t: 's', v: '0017' });
  expect(sheet.A3).toMatchObject({ t: 's', v: '17' });
  expect(sheet.B2).toMatchObject({ t: 's', v: 'Flat 2, Mill Lane' });
});

test('converts the built-in Excel example to the two CSV values shown in the guide', async ({ page }) => {
  await page.goto(toolUrl('excel-to-csv'));
  const preview = await page.locator('.tool-value-example td').allTextContents();
  expect(preview).toEqual(['17', '00017', '46350', '24/11/2026']);
  await button(page, 'Try an example').click();
  const exporter = dialog(page, 'Export table');
  for (let i = 0; i < 2; i++) {
    if (i) {
      await button(page, 'Export table').click();
      await exporter.getByLabel('Cell values').selectOption('display');
    }
    await expect(exporter.getByLabel('Output format')).toHaveValue('csv');
    const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Download export').click()]);
    expect(await readFile(await download.path())).toEqual(Buffer.from('\uFEFFReference,Delivery\r\n' + preview[i] + ',' + preview[i + 2] + '\r\n'));
    await expect(exporter).toHaveCount(0);
  }
});

test('exports the advertised raw and displayed CSV values from a read-only XLSM workbook', async ({ page }) => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  const sheet = utils.aoa_to_sheet([['Reference', 'Delivery'], [17, 46350]]);
  sheet.A2.z = '00000';
  sheet.B2.z = 'dd/mm/yyyy';
  utils.book_append_sheet(workbook, sheet, 'Orders');
  await page.goto(toolUrl('excel-to-csv'));
  const example = page.locator('.tool-value-example');
  await expect(example.locator('th')).toHaveText(['Raw values', 'Displayed values']);
  await expect(example.locator('td')).toHaveText(['17', '00017', '46350', '24/11/2026']);
  const picker = page.getByLabel('Choose Excel file', { exact: true });
  await expect(picker).toHaveAttribute('accept', '.xlsx,.xlsm');
  await picker.setInputFiles({ name: 'wrong.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Cost') });
  await expect(page.getByRole('alert')).toHaveText('Choose Excel file (.xlsx, .xlsm)');
  await picker.setInputFiles({
    name: 'dispatch.xlsm', mimeType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    buffer: write(workbook, { type: 'buffer', bookType: 'xlsm' }),
  });
  const exporter = dialog(page, 'Export table');
  for (const [choice, line] of [['raw', '17,46350'], ['display', '00017,24/11/2026']]) {
    if (choice === 'display') await button(page, 'Export table').click();
    await expect(exporter.getByLabel('Output format')).toHaveValue('csv');
    const values = exporter.getByLabel('Cell values');
    if (choice === 'display') await values.selectOption('display');
    await expect(values).toHaveValue(choice);
    const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Download export').click()]);
    expect(download.suggestedFilename()).toBe('dispatch-Orders.csv');
    expect(await readFile(await download.path())).toEqual(Buffer.from('\uFEFFReference,Delivery\r\n' + line + '\r\n'));
    await expect(exporter).toHaveCount(0);
    await expect(page.getByText('Read only', { exact: true })).toBeVisible();
  }
});

test('converts the active worksheet to CSV and leaves outdated formula values blank', async ({ page, baseURL }, evidence) => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Item', 'Pieces'], ['Cedar box', 8]]), 'Orders');
  const dispatch = utils.aoa_to_sheet([
    ['Code', 'Total', 'Note'],
    ['00007', 16, '组装, "return"\nMünchen'],
    ['00029', 8, 'Hold for review'],
  ]);
  dispatch.B2.f = 'Orders!B2*2';
  utils.book_append_sheet(workbook, dispatch, 'Dispatch');
  await page.goto(toolUrl(null));
  const menu = worksheetMenu(page);
  await menu.locator('summary').press('Enter');
  await menu.getByRole('link', { name: copies.get('en').tools['excel-to-csv'][0], exact: true }).press('Enter');
  await expect(page).toHaveURL(new URL(toolUrl('excel-to-csv'), baseURL).href);
  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const exporter = dialog(page, 'Export table');
  const exportButton = button(page, 'Export table');
  await expect(exporter).toHaveCount(0);
  const picker = page.getByLabel('Choose Excel file', { exact: true });
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await picker.setInputFiles({ name: 'damaged.xlsx', mimeType, buffer: Buffer.from('This is not a workbook.') });
  await expect(page.getByRole('alert')).toContainText('The workbook could not be opened.');
  await expect(exporter).toHaveCount(0);
  await picker.setInputFiles({
    name: 'inventory.xlsx', mimeType,
    buffer: write(workbook, { type: 'buffer', bookType: 'xlsx' }),
  });

  async function exportActiveSheet(sheet, expected, { scope = 'sheet', artifact = sheet } = {}) {
    await expect(exporter).toBeVisible();
    await expect(exporter.getByLabel('Output format')).toHaveValue('csv');
    await expect(exporter.getByLabel('Export scope')).toHaveValue(scope);
    await expect(exporter).toContainText(sheet === 'Dispatch' ?
      'Formula results are out of date. Their exported values will be blank.' :
      'Exports use the formula results saved in the workbook.');
    const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Download export').click()]);
    expect(download.suggestedFilename()).toBe(`inventory-${sheet}.csv`);
    expect(await readFile(await download.path())).toEqual(Buffer.from(expected));
    await download.saveAs(evidence.outputPath('inventory-' + artifact + '.csv'));
    await expect(exporter).toHaveCount(0);
    await expect(exportButton).toBeFocused();
  }

  await expect(exporter).toBeVisible();
  await expect(exporter.getByLabel('Export scope')).toHaveValue('sheet');
  await page.keyboard.press('Escape');
  await expect(exporter).toHaveCount(0);
  await expect(exportButton).toBeFocused();
  await exportButton.press('Enter');
  expect(downloads).toHaveLength(0);
  await exportActiveSheet('Orders', '\uFEFFItem,Pieces\r\nCedar box,8\r\n');
  const cell = page.locator('[data-cell="B2"]');
  await cell.dblclick();
  await page.getByLabel('Cell value').fill('9');
  await button(page, 'Apply cell edit').click();
  await expect(cell).toHaveText('9');
  await button(page, 'Dispatch').click();
  await expect(button(page, 'Dispatch')).toHaveAttribute('aria-current', 'true');
  await expect(cell).toHaveText('Result needs recalculation');
  await expect(exporter).toHaveCount(0);
  expect(downloads).toEqual(['inventory-Orders.csv']);
  const header = '\uFEFFCode,Total,Note\r\n';
  const checked = '00007,,"组装, ""return""\nMünchen"\r\n';
  const held = '00029,8,Hold for review\r\n';
  await button(page, 'Export table').click();
  await exportActiveSheet('Dispatch', header + checked + held);

  async function filterByCode(code) {
    await button(page, 'Filter').click();
    const filter = dialog(page, 'Filter worksheet');
    await filter.getByLabel('Column (such as B)').fill('A');
    await filter.getByLabel('Match value').fill(code);
    await filter.getByLabel('Keep a header row').check();
    await button(filter, 'Apply filter').click();
    await expect(filter).toHaveCount(0);
    await expect(button(page, 'Clear filter')).toBeVisible();
  }

  await filterByCode('00007');
  await expect(page.locator('[data-cell="A3"]')).toHaveCount(0);
  await button(page, 'Export table').click();
  await exportActiveSheet('Dispatch', header + checked, { scope: 'view', artifact: 'Dispatch-matches' });

  await filterByCode('00029');
  await expect(page.locator('[data-cell="A2"]')).toHaveCount(0);
  await page.locator('[data-cell="A1"]').click();
  await page.locator('[data-cell="A3"]').click({ modifiers: ['Shift'] });
  await button(page, 'Export table').click();
  await expect(exporter.getByLabel('Range address')).toHaveValue('A1:A3');
  await exportActiveSheet('Dispatch', '\uFEFFCode\r\n00007\r\n00029\r\n', { scope: 'range', artifact: 'Dispatch-range' });
  expect(downloads).toEqual(['inventory-Orders.csv', 'inventory-Dispatch.csv', 'inventory-Dispatch.csv', 'inventory-Dispatch.csv']);

  await button(page, 'Orders').click();
  await expect(button(page, 'Orders')).toHaveAttribute('aria-current', 'true');
  await expect(button(page, 'Clear filter')).toHaveCount(0);
  await button(page, 'Export table').click();
  await expect(exporter.getByLabel('Output format')).toHaveValue('csv');
  await expect(exporter.getByLabel('Export scope')).toHaveValue('sheet');
  await button(exporter, 'Cancel').click();
});

const pdfDialogs = [
  ['split-pdf', 'Split PDF'], ['compress-pdf', 'Compress PDF'], ['ocr-pdf', 'Make PDF searchable'],
  ['pdf-to-word', 'PDF to Word'], ['pdf-to-excel', 'PDF to Excel'], ['sign-pdf', 'Sign the PDF'],
  ['compare-pdf', 'Compare PDF versions'],
];
for (const [id, name] of pdfDialogs) {
  test(`starts the existing PDF action from ${id}`, async ({ page }) => {
    await openPdfTool(page, id);
    await expect(dialog(page, name)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page, name)).toHaveCount(0);
  });
}

test.describe('localized batch PDF compression intake', () => {
  test.use({ hasTouch: true });

  for (const locale of ['zh-hant', 'ar', 'ta'].map((id) => webLocales.find((entry) => entry.id === id))) {
    test('keeps the picker and validation usable in ' + locale.tag, async ({ page }) => {
      const tr = textFor(locale.id);
      const format = new Intl.NumberFormat(locale.tag).format;
      const name = 'تقرير–年度報告–சுருக்கம்.pdf';
      const pdf = { name, mimeType: 'application/pdf', buffer: await pdfSample() };
      await page.setViewportSize({ width: 320, height: 820 });
      await page.goto(toolUrl('batch-compress-pdf', locale.id));
      const pick = button(page, tr('Choose PDFs', '选择多份 PDF'));
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), pick.tap()]);
      expect(chooser.isMultiple()).toBe(true);
      await chooser.setFiles([pdf, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Not a PDF') }]);

      const batch = dialog(page, tr('Compress multiple PDFs', '压缩多份 PDF'));
      await expect(batch).toHaveAttribute('dir', locale.dir);
      await expect(batch.getByRole('alert').getByText(tr('Skipped non-PDF or unreadable files ({count}).',
        '已跳过非 PDF 或无法读取的文件（{count} 份）。', { count: format(1) }))).toBeVisible();
      const results = batch.getByRole('list', { name: tr('PDF files and results', '待压缩的文件和结果') });
      await expect(results.getByRole('listitem')).toHaveCount(1);
      await expect(results.getByText(name, { exact: true })).toHaveAttribute('dir', 'auto');
      await expect(results.getByText(tr('Ready', '待处理'))).toBeVisible();

      const fit = '.batch-compression-dialog, .batch-intake button, .batch-file, .batch-file-status, .batch-footer button';
      await expectHorizontalFit(page, fit);
      await page.setViewportSize({ width: 640, height: 1120 });
      await page.locator('html').evaluate((root) => { root.style.zoom = '2'; });
      await batch.getByText(tr('Image settings', '调整图像设置'), { exact: true }).tap();
      const edge = batch.getByRole('textbox', { name: tr('Maximum image edge in pixels', '图像最长边像素上限') });
      const run = button(batch, tr('Compress {count} PDF', '压缩 {count} 份 PDF', { count: format(1) }));
      await edge.fill(format(599));
      await expect(edge).toHaveAttribute('aria-invalid', 'true');
      await expect(run).toBeDisabled();
      await edge.fill(format(1200).replace(/[^\p{Number}]/gu, ''));
      await expect(run).toBeEnabled();
      await expectHorizontalFit(page, fit + ', .compress-settings .field');
      const add = button(batch, tr('Add PDFs', '添加 PDF'));
      const [more] = await Promise.all([page.waitForEvent('filechooser'), add.tap()]);
      await more.setFiles({ ...pdf, name: 'second.pdf' });
      await expect(results.getByRole('listitem')).toHaveCount(2);
    });
  }
});

test.describe('localized PDF to PNG and JPG', () => {
  test.use({ hasTouch: true });

  for (const locale of webLocales) {
    test('downloads images from the separate PNG and JPG pages in ' + locale.tag, async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      const tr = textFor(locale.id);
      const digits = new Intl.NumberFormat(locale.tag, { useGrouping: false });
      const number = new Intl.NumberFormat(locale.tag);
      const localNumber = (value) => value.replace(/[0-9]/gu,
        (digit) => editDigitSets[locale.id]?.[digit] ?? digits.format(Number(digit)));
      const source = Buffer.from(await imageExportPdf());
      const panel = dialog(page, tr('PDF to images', 'PDF 转图片'));
      const list = (english, chinese) => panel.getByRole('combobox', { name: tr(english, chinese), exact: true });
      const field = (english, chinese) => panel.getByRole('textbox', { name: tr(english, chinese), exact: true });
      const format = list('Image format', '格式');
      const quality = panel.getByRole('slider', { name: tr('JPEG quality', 'JPEG 质量'), exact: true });
      const range = field('Page numbers', '页码范围');
      const resolution = field('Resolution (DPI)', '分辨率 (DPI)');
      const separator = ['ar', 'fa', 'ur'].includes(locale.id) ? '،' : ',';

      const open = async (extension) => {
        await page.setViewportSize({ width: 320, height: 795 });
        await page.goto(toolUrl('pdf-to-' + extension, locale.id));
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale.id).tools['pdf-to-' + extension][0]);
        await page.getByLabel(tr('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
          name: 'Plates–原稿–المصدر.pdf', mimeType: 'application/pdf', buffer: source,
        });
        await expect(format).toHaveValue(extension);
        await expect(panel).toHaveAttribute('dir', locale.dir);
        await list('Pages to export', '导出哪些页面').selectOption('range');
      };
      const selectPages = async () => {
        await range.fill(localNumber(['3', '1', '3'].join(separator)));
        await expect(range).toHaveAttribute('aria-invalid', 'false');
        await list('Preview page', '预览哪一页').selectOption('3');
        await expect(panel.getByText(tr('{count} pages selected', '选中 {count} 页', { count: number.format(2) }), { exact: true })).toBeVisible();
      };
      const imageSize = (width, height, dpi) =>
        panel.getByText(number.format(width) + ' × ' + number.format(height) + ' px · ' + number.format(dpi) + ' DPI', { exact: true });
      const enlarge = async () => {
        await page.setViewportSize({ width: 640, height: 1110 });
        await page.locator('html').evaluate((root) => { root.style.zoom = '2'; });
      };
      const download = async (english, chinese, filename) => {
        const save = button(panel, tr(english, chinese));
        await save.scrollIntoViewIfNeeded();
        await expectHorizontalFit(page, '.page-image-dialog, .page-image-dialog .dialog-heading h2, .page-image-actions button');
        const [file] = await Promise.all([page.waitForEvent('download'), save.tap()]);
        const path = testInfo.outputPath(filename);
        await file.saveAs(path);
        return { name: file.suggestedFilename(), bytes: await readFile(path) };
      };

      await open('png');
      await expect(quality).toHaveCount(0);
      await range.fill(localNumber('0' + separator + '3'));
      await expect(range).toHaveAttribute('aria-invalid', 'true');
      await selectPages();
      await resolution.fill(localNumber('35'));
      await expect(resolution).toHaveAttribute('aria-invalid', 'true');
      await expect(panel.getByText(tr('Enter a whole number from 36 to 600 DPI.', '请输入 36 至 600 之间的整数。'), { exact: true })).toBeVisible();
      await resolution.fill(localNumber('150'));
      await expect(imageSize(645, 1041, 150)).toBeVisible();
      const preview = panel.getByRole('img', { name: tr('Image preview of page {page}', '第 {page} 页图片预览', { page: number.format(3) }), exact: true });
      await enlarge();
      // Changing DPI can replace the preview between locating and scrolling it.
      // Scroll and hit-test the same decoded image on each attempt.
      await expect.poll(() => preview.evaluate((image) => {
        image.scrollIntoView({ block: 'center', behavior: 'instant' });
        const { left, top, width, height } = image.getBoundingClientRect();
        return image.complete && image.naturalWidth > 0 && document.elementFromPoint(left + width / 2, top + height / 2) === image;
      })).toBe(true);
      const png = await download('Download previewed page', '仅下载预览页', 'localized-raster.png');
      expect(png.name).toMatch(/page 3\.png$/u);
      expect(png.bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect([png.bytes.readUInt32BE(16), png.bytes.readUInt32BE(20)]).toEqual([645, 1041]);

      await open('jpg');
      await quality.fill('65');
      await expect(quality).toHaveValue('65');
      await selectPages();
      await list('Color', '色彩').selectOption('gray');
      await resolution.fill(localNumber('72'));
      await expect(imageSize(310, 500, 72)).toBeVisible();
      await enlarge();
      const jpg = await download('Download image ZIP', '下载图片 ZIP', 'localized-raster.zip');
      const archive = new ZipReader(new Uint8ArrayReader(jpg.bytes), { useWebWorkers: false });
      try {
        const entries = await archive.getEntries();
        expect(entries.map(({ filename }) => filename.match(/page \d+\.jpg$/u)?.[0])).toEqual(['page 3.jpg', 'page 1.jpg']);
      } finally {
        await archive.close();
      }
    });
  }
});

for (const extension of ['png', 'jpg']) {
  test('continues PDF to ' + extension.toUpperCase() + ' when a second PDF replaces the first', async ({ page }) => {
    const route = toolUrl('pdf-to-' + extension);
    const panel = dialog(page, 'PDF to images');
    const format = panel.getByRole('combobox', { name: 'Image format', exact: true });
    async function input(name, size) {
      const source = await PDFDocument.create();
      source.addPage(size);
      return { name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await source.save()) };
    }
    async function checkDownload(name, dimensions) {
      await expect(format).toHaveValue(extension);
      await button(panel, '72 DPI').click();
      const [download] = await Promise.all([page.waitForEvent('download'), button(panel, 'Download image').click()]);
      expect(download.suggestedFilename().replaceAll('_', ' ')).toBe(name + ' - page 1.' + extension);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 3).toString('hex')).toBe(extension === 'jpg' ? 'ffd8ff' : '89504e');
      const size = await page.evaluate(async (content) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(content)]));
        const size = [image.width, image.height];
        image.close();
        return size;
      }, [...bytes]);
      expect(size).toEqual(dimensions);
    }

    await page.goto(route);
    await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(await input('First sheet', [144, 72]));
    await checkDownload('First sheet', [144, 72]);
    await button(panel, 'Close dialog').click();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
    await picker.setFiles(await input('Second sheet', [72, 144]));
    await checkDownload('Second sheet', [72, 144]);
    await expect(page).toHaveURL(new URL(route, page.url()).href);
  });
}

test('keeps reading, text search and original-text editing on their intended paths', async ({ page }) => {
  await openPdfTool(page, 'pdf-viewer');
  await expect(button(page, 'Open page jump')).toBeVisible();
  await expect(page.getByRole('region', { name: 'PDF editor', exact: true })).toHaveCount(0);
  await openPdfTool(page, 'search-pdf');
  await expect(page.getByLabel('Find PDF text')).toBeFocused();
  await openPdfTool(page, 'pdf-editor');
  await expect(page.getByRole('region', { name: 'PDF editor', exact: true })).toBeVisible();
  await openPdfTool(page, 'edit-pdf-text');
  await expect(page.getByRole('region', { name: 'Replace text on the page' })).toBeVisible();
  await openPdfTool(page, 'redact-pdf');
  await expect(page.getByRole('region', { name: 'Redaction workspace' })).toBeVisible();
});

test('continues the localized PDF search task when opening a file after its example', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const copy = copies.get('ar');
    await page.goto(toolUrl(null, 'ar'));
    await page.locator('.home-more-pdf > summary').tap();
    await page.getByRole('link', { name: copy.tools['search-pdf'][0], exact: true }).tap();
    await button(page, copy.messages['Try an example']).tap();
    const search = page.getByRole('textbox', { name: copy.messages['Find PDF text'], exact: true });
    await expect(search).toBeFocused();

    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, copy.messages['Open file']).tap()]);
    await picker.setFiles({ name: 'local-search.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await originalTextPdf()) });
    await expect(page.locator('.document-name h1')).toHaveText('local-search');
    await expect(search).toBeFocused();
    await expect(page).toHaveURL(new URL(toolUrl('search-pdf', 'ar'), baseURL).href);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await search.fill('Service continuity notice');
    await search.press('Enter');
    await expect(page.locator('.pdf-find-position')).toBeVisible();
  } finally { await context.close(); }
});

test('honors the PDF form and split prerequisites on direct entry', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const plain = Buffer.from(await pdf.save());
  await openPdfTool(page, 'fill-pdf', plain);
  await expect(page.getByText('This PDF has no fillable fields', { exact: true })).toBeVisible();
  const editor = page.locator('.pdf-editor[data-form-workspace]');
  await expect(editor).toHaveCount(0);

  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  await picker.setFiles({ name: 'replacement-form.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await fillableWorkOrderPdf()) });
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel('Applicant', { exact: true })).toHaveValue('Initial draft');
  await expect(page).toHaveURL(new URL(toolUrl('fill-pdf'), page.url()).href);

  await openPdfTool(page, 'split-pdf', plain);
  await expect(page.getByText('Choose a PDF with at least two pages to split.')).toBeVisible();
  await expect(dialog(page, 'Split PDF')).toHaveCount(0);
});

test('opens the native combine picker directly and accepts a dropped PDF', async ({ page }) => {
  await page.goto(toolUrl('merge-pdf'));
  await button(page, 'Choose files to merge').click();
  await expect(dialog(page, 'Merge PDFs')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page, 'Merge PDFs')).toHaveCount(0);
  const bytes = [...await pdfSample()];
  const data = await page.evaluateHandle((buffer) => {
    const files = new DataTransfer();
    files.items.add(new File([new Uint8Array(buffer)], 'dropped.pdf', { type: 'application/pdf' }));
    return files;
  }, bytes);
  await page.locator('body').dispatchEvent('drop', { dataTransfer: data });
  await expect(dialog(page, 'Merge PDFs').getByText('dropped.pdf', { exact: true })).toBeVisible();
});

test('downloads selectable text from every page on the localized PDF to TXT entry', async ({ page }, proof) => {
  await page.setViewportSize({ width: 390, height: 740 });
  const locale = 'ja';
  const tr = textFor(locale);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('Résumé café 17', { font, x: 50, y: 700 });
  pdf.addPage().drawText('Second page 023', { font, x: 50, y: 700 });
  pdf.addPage();
  const route = toolUrl('pdf-to-text', locale);
  await page.goto(route);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale).tools['pdf-to-text'][0]);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Export PDF text', '导出全文')).press('Enter')]);
  const buffer = Buffer.from(await pdf.save());
  const [download] = await Promise.all([page.waitForEvent('download'), chooser.setFiles({
    name: 'source-text.pdf', mimeType: 'application/pdf', buffer,
  })]);
  expect(download.suggestedFilename()).toBe('source-text.txt');
  const bytes = await readFile(await download.path());
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  expect(text).toBe('Page 1\nRésumé café 17\n\nPage 2\nSecond page 023\n\nPage 3\n[No selectable text]\n\n');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('source-text.txt'), bytes);
});

for (const [locale, query, width] of [
  ['de', 'weiße Ränder im PDF entfernen', 1440],
  ['ja', 'PDFトリミング', 1920],
  ['pt-pt', 'Recortar as margens de um PDF', 1440],
  ['ko', 'PDF 여백 자르기', 1920],
  ['id', 'Pangkas margin putih dari PDF', 1440],
  ['tr', "PDF'den beyaz kenar boşluklarını kırpma", 1920],
  ['zh-hant', '裁切 PDF 頁邊距', 1440],
  ['vi', 'Cắt xén PDF', 1920],
  ['hi', 'PDF पेज क्रॉप', 1440],
  ['th', 'ครอบตัดขอบขาวใน PDF', 1920],
  ['pl', 'przyciąć białe marginesy w PDF', 1440],
  ['ms-my', 'pangkas jidar putih dalam fail PDF', 1920],
  ['bn', 'PDF ক্রপ করুন', 1440],
  ['fil-ph', 'Mag-crop ng mga puting margin sa isang PDF', 1920],
  ['fa', 'برش حاشیه‌های سفید PDF', 1440],
  ['ur', 'پی ڈی ایف سے سفید حاشیے ہٹائیں', 1920],
  ['he', 'חתכו שוליים לבנים מקובץ PDF', 1440],
  ['sw', 'ondoa pambizo nyeupe kwenye PDF', 1920],
]) test('finds PDF margin cropping from a local query on desktop in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(60_000);
  const tr = textFor(locale);
  const route = toolUrl('crop-pdf', locale);
  const crop = dialog(page, tr(pageCropTitle[1], pageCropTitle[0]));
  const find = async () => {
    await button(page, tr('Find PDF tools')).click();
    const tools = dialog(page, tr('Find a PDF tool'));
    const search = tools.getByRole('combobox', { name: tr('Search PDF tools'), exact: true });
    await search.fill(query);
    const action = tools.getByRole('option').first();
    await expect(action).toHaveAttribute('id', /-page-crop$/u);
    await expect(action).toHaveAttribute('aria-selected', 'true');
    await expect(action).toHaveAttribute('aria-disabled', 'false');
    await expectHorizontalFit(page, '.pdf-tool-finder, .tool-finder-result');
    await search.press('Enter');
    await expect(crop.getByRole('region', { name: tr('Crop area preview'), exact: true })).toBeVisible({ timeout: 20_000 });
    await button(crop, tr('Close')).click();
    await expect(crop).toHaveCount(0);
  };

  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolUrl(null, locale));
  const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
  await search.fill(query);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route, { timeout: 7000 });
  await expectHorizontalFit(page, '.home-tool-results, .home-tool-results a');
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({
    name: 'Visible margins.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await originalTextPdf()),
  });
  await expect(crop.getByRole('region', { name: tr('Crop area preview'), exact: true })).toBeVisible({ timeout: 20_000 });
  await button(crop, tr('Close')).click();
  await find();

  await button(page, tr('Edit PDF')).click();
  await expect(button(page, tr('Back to reading'))).toBeVisible();
  await find();
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath(locale + '-crop-workspace.png') });
});

test('crops a selected PDF page from the localized entry with the original content intact', async ({ browser, baseURL }, proof) => {
  test.setTimeout(95_000);
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  const first = source.addPage([320, 420]);
  first.drawText('MARGIN-CROP-001', { font, x: 12, y: 330, size: 9 });
  first.drawText('CENTRAL-BODY-002', { font, x: 132, y: 260, size: 12 });
  source.addPage([320, 420]).drawText('PAGE KEEP 003', { font, x: 12, y: 330, size: 9 });
  const bytes = Buffer.from(await source.save());
  const crop = { x: 108, y: 0, width: 176, height: 384 };
  const contents = (pdf, index) => pdf.getPage(index).node.lookup(PDFName.of('Contents'), PDFArray).asArray()
    .map((stream) => Buffer.from(decodePDFRawStream(pdf.context.lookup(stream, PDFRawStream)).decode()));
  const baseline = await PDFDocument.load(bytes);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('crop-original.pdf'), bytes);

  const measurements = [];
  for (const [locale, width, touch, left, side] of [
    ['ja', 390, true, '38.1', '12.7'], ['de', 1440, false, '38,1', '12,7'], ['ar', 390, true, '٣٨٫١', '١٢٫٧'],
  ]) {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 820 }, hasTouch: touch, isMobile: touch });
    try {
      const page = await context.newPage();
      const tr = textFor(locale);
      const outside = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
      });
      await page.goto(toolUrl('pdf-editor', locale));
      const title = copies.get(locale).tools['crop-pdf'][0];
      const entry = page.locator('.tool-related').getByRole('link', { name: title, exact: true });
      await expect(entry).toHaveAttribute('href', toolUrl('crop-pdf', locale));
      await entry.click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      const redact = page.locator('.tool-related').getByRole('link', { name: copies.get(locale).tools['redact-pdf'][0], exact: true });
      await expect(redact).toHaveAttribute('href', toolUrl('redact-pdf', locale));
      const warning = tr('Cropping changes the visible page area. Original content stays in the PDF.');
      await expect(page.locator('.tool-landing').getByText(warning, { exact: false })).toBeVisible();
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).click()]);
      await picker.setFiles({ name: 'page-margins.pdf', mimeType: 'application/pdf', buffer: bytes });

      const planner = dialog(page, tr(pageCropTitle[1], pageCropTitle[0]));
      await expect(planner.getByRole('region', { name: tr('Crop area preview'), exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(planner.getByText(warning, { exact: false })).toBeVisible();
      await planner.getByRole('combobox', { name: tr('Pages to crop'), exact: true }).selectOption('current');
      for (const [label, value] of [['Left', left], ['Right', side], ['Top', side]]) {
        const margin = planner.getByRole('spinbutton', { name: tr(label), exact: true });
        await margin.fill(value);
        await expect(margin).not.toHaveAttribute('aria-invalid', 'true');
      }
      await button(planner, tr('Preview cropped pages')).click();
      const comparison = planner.getByRole('region', { name: tr('Review cropped pages'), exact: true });
      const images = comparison.locator('.paper-comparison-pair img');
      const dimensions = () => images.evaluateAll((items) => items.map(({ naturalWidth, naturalHeight }) => [naturalWidth, naturalHeight]));
      const measure = async () => {
        await expect.poll(async () => (await dimensions()).filter(([w, h]) => w > 0 && h > 0).length).toBe(2);
        const [[originalWidth, originalHeight], [croppedWidth, croppedHeight]] = await dimensions();
        expect(croppedWidth / originalWidth).toBeCloseTo(crop.width / 320, 2);
        expect(croppedHeight / originalHeight).toBeCloseTo(crop.height / 420, 2);
        return [originalWidth, originalHeight, croppedWidth, croppedHeight];
      };
      const fit = await measure();
      if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath(locale + '-crop-preview.png') });
      const zoom = button(comparison, tr('Zoom detail'));
      await zoom.click();
      await expect(zoom).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await dimensions())[0]?.[0]).toBeGreaterThan(fit[0]);
      const detail = await measure();
      measurements.push({ locale, width, fit, detail });
      const [download] = await Promise.all([page.waitForEvent('download'), button(planner, tr('Download cropped PDF')).click()]);
      const output = await readFile(await download.path());
      const reopened = await PDFDocument.load(output, { throwOnInvalidObject: true });
      expect(reopened.getPageCount()).toBe(2);
      for (const [key, value] of Object.entries(crop)) expect(reopened.getPage(0).getCropBox()[key]).toBeCloseTo(value, 8);
      expect(reopened.getPage(0).getMediaBox()).toEqual(baseline.getPage(0).getMediaBox());
      expect(reopened.getPage(1).getCropBox()).toEqual(baseline.getPage(1).getCropBox());
      for (const index of [0, 1]) expect(contents(reopened, index)).toEqual(contents(baseline, index));
      expect(outside).toEqual([]);
      if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(locale + '-cropped.pdf'), output);
    } finally { await context.close(); }
  }
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('crop-comparison-geometry.json'), JSON.stringify(measurements, null, 2));
});

test('organizes and downloads PDF pages from the localized task entry', async ({ browser, baseURL }, proof) => {
  test.setTimeout(95_000);
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  const labels = ['ARCHIVE FIRST', 'REMOVE THIS PAGE', 'ROTATE AND MOVE'];
  const widths = [320, 330, 340];
  for (const [index, label] of labels.entries()) source.addPage([widths[index], 420]).drawText(label, { font, x: 42, y: 330 });
  const bytes = Buffer.from(await source.save());
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('original.pdf'), bytes);

  for (const [locale, width, touch] of [['ja', 390, true], ['de', 1440, false]]) {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 820 }, hasTouch: touch, isMobile: touch });
    try {
      const page = await context.newPage();
      const tr = textFor(locale);
      const outside = [];
      page.on('request', (request) => {
        const address = new URL(request.url());
        if (['http:', 'https:'].includes(address.protocol) && (address.origin !== new URL(baseURL).origin || request.method() !== 'GET')) {
          outside.push(request.url());
        }
      });
      await page.goto(toolUrl('pdf-editor', locale));
      const title = copies.get(locale).tools['organize-pdf'][0];
      const route = toolUrl('organize-pdf', locale);
      const link = page.locator('.tool-related').getByRole('link', { name: title, exact: true });
      await expect(link).toHaveAttribute('href', route);
      await link.click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await expect(page).toHaveURL(new URL(route, baseURL).href);
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Choose PDF')).click()]);
      await picker.setFiles({ name: 'page-order.pdf', mimeType: 'application/pdf', buffer: bytes });

      const overview = dialog(page, tr('Page overview'));
      const pageButton = (index) => button(overview, tr('Page {page}').replace('{page}', index));
      await expect(overview).toBeVisible({ timeout: 20_000 });
      await expect(overview.locator('.page-overview-card')).toHaveCount(3);
      await expect(button(overview, tr('View page {page}').replace('{page}', '3'))).toHaveText(tr('View'));
      if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath(locale + '-overview.png') });
      await pageButton(3).click();
      await button(overview, tr('Rotate right')).click();
      await button(overview, tr('Move pages')).click();
      const move = dialog(page, tr('Move selected pages'));
      await expect(move.getByText(tr('Choose the new page number for page {page}.').replace('{page}', '3'))).toBeVisible();
      await move.getByLabel(tr('Move to position'), { exact: true }).fill('1');
      await button(move, tr('Move selected')).click();
      await expect(pageButton(1)).toHaveAttribute('aria-pressed', 'true');
      await pageButton(3).click();
      if (touch) await button(overview, tr('More page actions')).tap();
      await button(overview, tr('Delete selected')).click();
      const remove = dialog(page, tr('Delete selected pages'));
      await expect(remove.getByText(tr('Delete page {page}? This can be undone.').replace('{page}', '3'))).toBeVisible();
      if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath(locale + '-delete-confirmation.png') });
      await button(remove, tr('Confirm deletion')).click();
      await expect(overview.locator('.page-overview-card')).toHaveCount(2);
      await button(overview, tr('Return to editing')).click();

      const [download] = await Promise.all([page.waitForEvent('download'), button(page, tr('Download PDF')).click()]);
      const output = await readFile(await download.path());
      const reopened = await PDFDocument.load(output);
      expect(reopened.getPages().map((page) => [page.getWidth(), page.getRotation().angle])).toEqual([[340, 90], [320, 0]]);
      const extracted = getDocument({ data: Uint8Array.from(output), verbosity: 0 });
      try {
        const pdf = await extracted.promise;
        const text = [];
        for (let number = 1; number <= pdf.numPages; number++) {
          text.push((await (await pdf.getPage(number)).getTextContent()).items.map((item) => item.str).join(' '));
        }
        expect(text).toEqual([labels[2], labels[0]]);
      } finally { await extracted.destroy(); }
      expect(outside).toEqual([]);
      if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(locale + '-organized.pdf'), output);
    } finally { await context.close(); }
  }
});

test('keeps a certified original out of the page organizer', async ({ page }) => {
  const original = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await openPdfTool(page, 'organize-pdf', original);
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 20_000 });
  await expect(dialog(page, 'Page overview')).toHaveCount(0);
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(original);
});

test('opens the Diagram Studio project gallery from its canonical entry and downloads an imported drawing', async ({ page, baseURL }, proof) => {
  await page.goto(toolUrl(null));
  const route = toolUrl('diagram-editor');
  const entry = page.locator('.tool-directory').getByRole('link', { name: converterDirectoryLinkTitle('diagram-editor', 'en'), exact: true });
  await expect(entry).toHaveAttribute('href', route);
  await entry.click();
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  const launch = page.locator('.tool-landing').getByRole('link', { name: 'Diagram Studio', exact: true });
  await expect(launch).toHaveAttribute('href', route + '?tool=diagram&view=projects');
  await launch.press('Enter');
  await expect(page.getByRole('heading', { name: 'Local projects', exact: true })).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').press('Enter')]);
  await chooser.setFiles({ name: 'Approval.graphml', mimeType: 'application/xml', buffer: Buffer.from(legacyGraphml) });
  await button(dialog(page, 'Import GraphML'), 'Insert drawing').press('Enter');
  await expect(page.locator('.diagram-canvas').getByText('Approved?', { exact: true })).toBeVisible();
  await button(page, 'Export').click();
  const delivery = dialog(page, 'Export drawing');
  await button(delivery, 'SVG').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(delivery, 'Download figure').click()]);
  const bytes = await readFile(await download.path());
  expect(download.suggestedFilename()).toMatch(/\.svg$/u);
  expect(bytes.toString('utf8')).toContain('Approved?');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('approval.svg'), bytes);
});

test('finds localized Mermaid SVG searches and downloads the drawing from the result', async ({ page, baseURL }, proof) => {
  const route = 'diagram-editor';
  for (const [locale, phrase] of [
    ['pt-pt', 'converter Mermaid para SVG'],
    ['ja', 'MermaidをSVGに変換'],
    ['ar', 'تحويل Mermaid إلى SVG'],
    ['pt-br', 'converter Mermaid em SVG'],
  ]) {
    await page.goto(toolUrl(null, locale));
    const search = page.getByRole('searchbox', { name: textFor(locale)('Search tools'), exact: true });
    await search.fill(phrase);
    const first = page.locator('.home-tool-results').getByRole('link').first();
    await expect(first).toHaveAttribute('href', toolUrl(route, locale));
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(toolUrl(route, locale), baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale).tools[route][0]);
  }

  const tr = textFor('pt-br');
  await page.locator('.tool-landing .tool-page-actions').getByRole('link', { name: tr('Diagram Studio'), exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Open drawing file')).click()]);
  await chooser.setFiles({ name: 'Recepção.mmd', mimeType: 'text/plain',
    buffer: Buffer.from('flowchart LR\nA["Chegada"] --> B["Revisão"]') });
  const intake = dialog(page, tr('Build from text'));
  await button(intake, tr('Review and preview')).click();
  await button(intake, tr('Insert flowchart')).click();
  await expect(page.locator('.diagram-canvas').getByText('Revisão', { exact: true })).toBeVisible();
  await button(page, tr('Export')).click();
  const delivery = dialog(page, tr('Export drawing'));
  await button(delivery, 'SVG').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(delivery, tr('Download figure')).click()]);
  const svg = await readFile(await download.path(), 'utf8');
  expect(download.suggestedFilename()).toMatch(/\.svg$/u);
  expect(svg).toContain('<svg');
  expect(svg).toContain('Chegada');
  expect(svg).toContain('Revisão');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('recepcao.svg'), svg);
});

test('finds localized Visio, JSON array and single-PDF workflows', async ({ page, baseURL }) => {
  for (const { locale, id, queries } of [
    { locale: 'tr', id: 'diagram-editor', queries: [
      "VSDX dosyasını SVG'ye dönüştür", "VSDX dosyasini SVG'ye donustur", 'Visio çizimini SVG olarak kaydet',
    ] },
    { locale: 'vi', id: 'json-viewer', queries: [
      'chuyển mảng JSON sang CSV', 'chuyen mang JSON sang CSV',
    ] },
    { locale: 'ko', id: 'compress-pdf', queries: [
      'PDF 파일 크기 줄이기', 'pdf 파일 크기 줄이기', 'PDF 파일 용량 줄이기',
    ] },
    { locale: 'pl', id: 'resize-pdf-pages', queries: [
      'Dopasuj PDF do formatu A4', 'DOPASUJ PDF DO FORMATU A4', 'zmień rozmiar stron PDF na A4',
    ] },
  ]) {
    await page.goto(toolUrl(null, locale));
    const search = page.getByRole('searchbox', { name: textFor(locale)('Search tools'), exact: true });
    const results = page.locator('.home-tool-results').getByRole('link');
    const target = toolUrl(id, locale);
    for (const query of queries) {
      await search.fill(query);
      await expect(results).toHaveCount(1);
      await expect(results.first()).toHaveAttribute('href', target);
    }
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(target, baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale).tools[id][0]);
  }
});

test('finds selected-page phrases from the homepage without changing normal PDF search', async ({ page, baseURL }) => {
  const extraction = 'extract-pdf-pages';
  for (const [locale, phrase] of [['en', 'save selected pages'], ['th', 'ดึงหน้า PDF'], ['sw', 'hifadhi kurasa kutoka PDF']]) {
    await page.goto(toolUrl(null, locale));
    const search = page.getByRole('searchbox', { name: textFor(locale)('Search tools'), exact: true });
    const first = page.locator('.home-tool-results').getByRole('link').first();
    if (locale === 'en') {
      await search.pressSequentially('extrac');
      await expect(first).toHaveAttribute('href', toolUrl(extraction, locale));
      await search.press('Escape');
      await expect(search).toHaveValue('');
      await search.pressSequentially('split pd');
    } else {
      await search.fill(copies.get(locale).tools['split-pdf'][0]);
    }
    await expect(first).toHaveAttribute('href', toolUrl('split-pdf', locale));
    await search.press('Escape');
    await search.focus();
    await page.keyboard.insertText(phrase);
    await expect(first).toHaveAttribute('href', toolUrl(extraction, locale));
    await search.press('Enter');
    await expect(page).toHaveURL(new URL(toolUrl(extraction, locale), baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(copies.get(locale).tools[extraction][0]);
  }
});

test('finds a localized homepage tool and returns from an open file to its directory anchor', async ({ page }) => {
  const tr = textFor('ar');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(toolUrl(null, 'ar'));
  const search = page.getByRole('searchbox', { name: tr('Search tools'), exact: true });
  await search.fill('JSONL');
  const hit = page.locator('.home-tool-results').getByRole('link', { name: copies.get('ar').tools['jsonl-viewer'][0], exact: true });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(/\/jsonl-viewer-ar\.html$/u);

  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'directory-return.json', mimeType: 'application/json', buffer: Buffer.from('{"ready":true}'),
  });
  await expect(page.getByRole('heading', { name: 'directory-return', exact: true })).toBeVisible();
  const tools = page.locator('.discovery-compact-nav');
  await tools.locator('summary').click();
  await tools.getByRole('link', { name: 'All tools', exact: true }).click();
  await expect(page).toHaveURL(/#tool-directory-title$/u);
  await expect(page.getByRole('heading', { name: 'All tools', exact: true })).toBeInViewport();
});

test('keeps home examples inside the desktop viewport and opens PDF first for a bare format', async ({ page }) => {
  test.setTimeout(75000);
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const language of ['en', 'ja', 'de', 'ta', 'ar']) {
    await page.goto(toolUrl(null, language));
    await page.locator('button.home-open').waitFor();
    const search = page.locator('.home-tool-search input');
    await search.fill('PDF');
    await search.press('ArrowDown');
    const first = page.locator('.home-tool-results a').first();
    await expect(first).toHaveAttribute('href', toolUrl('pdf-viewer', language));
    await expect(first).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');

    const examples = page.locator('.home-hero .sample-options');
    const trigger = examples.locator('summary');
    await expect(trigger).toBeInViewport();
    await trigger.click();
    await expect.poll(() => examples.locator('.example-menu').evaluate(list => {
      const box = list.getBoundingClientRect();
      const panel = list.closest('.discovery-scroll').getBoundingClientRect();
      return box.height > 0 && box.top >= panel.top - 1 && box.bottom <= panel.bottom + 1 &&
        box.left >= panel.left - 1 && box.right <= panel.right + 1;
    }), { message: language }).toBe(true);
    const buttons = examples.getByRole('button');
    await expect(buttons.first()).toBeInViewport();
    await buttons.last().focus();
    await expect(buttons.last()).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(examples.locator('.example-menu')).toBeHidden();
  }
});
