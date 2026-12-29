import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ocrLanguages } from '../../src/pdf/ocr-languages.js';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref, webLocales } from '../../src/app/web-locales.js';
import { rasterTextPages } from './scan-fixture.js';
import { editorPdfTool, readerPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const dialog = (page) => page.getByRole('dialog', { name: 'Make PDF searchable', exact: true });
const evidence = process.env.STRATA_OCR_EVIDENCE;
// A cold OCR worker loads its language models before processing each scan.
// Only the first result needs a longer wait than an ordinary UI change.
const recognitionWait = { timeout: 35_000 };

async function capture(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, name), animations: 'disabled' });
}

async function scannedDocument(page) {
  const pngs = await rasterTextPages(page, [
    ['Harbor clearance report', 'Field inspection register', 'Emergency access confirmed', 'Equipment check complete'],
    ['现场验收记录', '设备运行正常', '已核对登记编号', 'Harbor route approved'],
  ]);
  const pdf = await PDFDocument.create();
  pdf.setTitle('Synthetic mixed inspection');
  const cover = pdf.addPage([450, 610]);
  cover.drawText('Original typed cover', { x: 41, y: 545, size: 22 });
  const tracking = pdf.getForm().createTextField('Tracking ID');
  tracking.setText('KEEP-045');
  tracking.addToPage(cover, { x: 42, y: 447, width: 170, height: 28 });
  const raster = await pdf.embedPng(pngs[0]);
  pdf.addPage([450, 610]).drawImage(raster, { x: 0, y: 0, width: 450, height: 610 });
  pdf.addPage([450, 610]);
  const turned = pdf.addPage([676, 508]);
  turned.setCropBox(17, 23, 610, 450);
  turned.setRotation(degrees(90));
  turned.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.2));
  const bilingual = await pdf.embedPng(pngs[1]);
  turned.drawImage(bilingual, { x: 627, y: 23, width: 450, height: 610, rotate: degrees(90) });
  await pdf.attach(new TextEncoder().encode('synthetic cover note'), 'control.txt');
  return Buffer.from(await pdf.save());
}

async function load(page, data) {
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Field inspection.pdf', mimeType: 'application/pdf', buffer: data,
  });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
}

async function save(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog(page), 'Download searchable PDF').click()]);
  expect(download.suggestedFilename()).toMatch(/\.searchable\.pdf$/);
  return readFile(await download.path());
}

async function readText(bytes, pageNumber) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const text = await (await pdf.getPage(pageNumber)).getTextContent();
    return text.items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ').trim();
  } finally { await task.destroy(); }
}

async function mixedDocument(page) {
  const pdf = await PDFDocument.load(await scannedDocument(page), { updateMetadata: false });
  pdf.getPage(1).drawText('Electronic reference N-002', { x: 42, y: 575, size: 12 });
  pdf.getPage(3).drawText('Electronic reference N-004', { x: 603, y: 60, size: 12, rotate: degrees(90) });
  return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
}

for (const [locale, query, width] of [
  ['en', 'add a searchable text layer to a scanned PDF', 1440],
  ['zh', '扫描版 PDF 转成可搜索 PDF', 1920],
  ['fr', 'ajouter une couche de texte OCR à un PDF numérisé', 1440],
  ['es-es', 'añadir una capa de texto OCR a un PDF escaneado', 1920],
  ['es-ar', 'agregar una capa de texto OCR a un PDF escaneado', 1440],
  ['pt-br', 'tornar um PDF digitalizado pesquisável', 1920],
  ['pt-pt', 'tornar um ficheiro PDF digitalizado pesquisável', 1440],
  ['de', 'gescanntes PDF durchsuchbar machen', 1440],
  ['ja', 'スキャンした PDF を検索可能にする', 1920],
  ['zh-hant', '讓掃描的 PDF 可以搜尋文字', 1440],
  ['it', 'aggiungere un livello di testo ricercabile a un PDF scansionato', 1920],
  ['ko', '스캔한 PDF를 검색 가능하게 만들기', 1440],
  ['ar', 'جعل ملف PDF ممسوح ضوئيًا قابلاً للبحث', 1920],
  ['nl', 'een gescande pdf doorzoekbaar maken', 1440],
  ['pl', 'jak zrobić przeszukiwalny PDF ze skanu', 1920],
  ['vi', 'chuyển PDF đã quét thành PDF có thể tìm kiếm', 1440],
  ['tr', 'taranmış PDF dosyasını aranabilir hale getirme', 1440],
  ['ru', 'сделать отсканированный PDF доступным для поиска', 1920],
  ['id', 'buat PDF hasil pindai bisa dicari', 1440],
  ['fil-ph', 'magdagdag ng mahahanap na text layer sa na-scan na PDF', 1440],
  ['ms-my', 'jadikan PDF imbasan boleh dicari', 1920],
  ['uk', 'зробити сканований PDF доступним для пошуку', 1440],
  ['hi', 'स्कैन की गई PDF को खोजने योग्य बनाएँ', 1440],
  ['th', 'ทำให้ PDF ที่สแกนค้นหาข้อความได้', 1920],
  ['bn', 'স্ক্যান করা PDF সার্চযোগ্য করুন', 1440],
  ['fa', 'جست‌وجوپذیر کردن PDF اسکن‌شده', 1440],
  ['ur', 'اسکین شدہ PDF کو قابلِ تلاش بنائیں', 1920],
  ['he', 'הפיכת PDF סרוק לקובץ שניתן לחפש בו', 1440],
  ['sw', 'fanya PDF iliyochanganuliwa iweze kutafutwa', 1920],
  ['ta', 'ஸ்கேன் செய்த PDF-ஐ தேடக்கூடியதாக்கு', 1440],
]) test('finds searchable PDF from a local desktop query in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(75_000);
  const copy = locale === 'en' || locale === 'zh' ? baseToolCopy(locale) :
    JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const { dir, tag } = webLocales.find(({ id }) => id === locale);
  const number = new Intl.NumberFormat(tag).format;
  const t = (key, chinese) => copy.messages[key] ?? (locale === 'zh' ? chinese : key);
  const origin = new URL(baseURL).origin;
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolHref(null, locale));
  const search = page.getByRole('searchbox', { name: t('Search tools', '搜索工具'), exact: true });
  await search.fill(query);
  const route = toolHref('ocr-pdf', locale);
  await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route, { timeout: 7000 });
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  const guide = page.locator('.tool-landing');
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText(copy.tools['ocr-pdf'][0]);
  expect(await guide.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

  const [raster] = await rasterTextPages(page, [['ARCHIVE CATALOGUE', 'Evidence code 5274', 'Inspection report complete']]);
  const source = await PDFDocument.create();
  const image = await source.embedPng(raster);
  source.addPage([450, 610]).drawImage(image, { x: 0, y: 0, width: 450, height: 610 });
  const bytes = Buffer.from(await source.save());
  await page.getByLabel(t('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles({
    name: 'Archive scan.pdf', mimeType: 'application/pdf', buffer: bytes,
  });
  const panel = page.getByRole('dialog', { name: t('Make PDF searchable', '让 PDF 可搜索'), exact: true });
  const language = panel.getByLabel(t('Recognition language', '识别语言'), { exact: true });
  const scope = panel.getByLabel(t('Pages to recognize', '识别哪些页'), { exact: true });
  const close = button(panel, t('Close', '关闭'));
  await expect(language).toBeVisible();
  await expect(panel).toHaveCSS('direction', dir);
  expect((await language.locator('option').evaluateAll((nodes) => nodes.map((node) => node.value))).sort())
    .toEqual([...ocrLanguages].sort());
  await close.click();

  async function openFromFinder(workspace) {
    await button(workspace, t('Find PDF tools', '查找 PDF 工具')).click();
    const finder = page.getByRole('dialog', { name: t('Find a PDF tool', '查找 PDF 工具'), exact: true });
    const input = finder.getByRole('combobox');
    await input.fill(query);
    const first = finder.getByRole('option').first();
    await expect(first).toHaveAccessibleName(t('Make PDF searchable', '创建可搜索 PDF'));
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');
    await expect(language).toBeVisible();
  }

  await openFromFinder(page);
  await close.click();
  await button(page, t('Edit PDF', '编辑 PDF')).click();
  const editor = page.getByRole('region', { name: t('PDF editor', 'PDF 编辑器'), exact: true });
  await openFromFinder(editor);
  await expect(panel).toHaveCSS('direction', dir);
  if (locale !== 'en' && locale !== 'zh') {
    for (const key of ['Pages to recognize', 'Recognize scanned text', 'Download searchable PDF', 'Find recognized text',
      'Text added to {count} page', 'Word {current} of {total}', '{count} word corrected']) {
      expect(copy.messages[key], locale + ' ' + key).toBeTruthy();
      expect(copy.messages[key]).not.toBe(key);
    }
  }
  const recognize = button(panel, t('Recognize scanned text', '识别扫描文字'));
  await scope.selectOption('range');
  await panel.getByRole('textbox', { name: t('Page range', '页码范围'), exact: true }).fill('9');
  await recognize.click();
  const rangeError = t('Enter page numbers or ranges between 1 and {total}.', '页码请输入 1 到 {total} 之间的数字或范围。');
  await expect(panel.getByRole('alert')).toHaveText(rangeError.replace('{total}', number(1)));
  await scope.selectOption('all');
  await language.selectOption('eng');
  await recognize.click();
  await expect(panel.locator('pre')).toContainText('Evidence code 5274', recognitionWait);
  const summary = t('Text added to {count} page', '已给 {count} 页添加文字').replace('{count}', number(1));
  await expect(panel.locator('.searchable-counts').getByText(summary, { exact: true })).toBeVisible();
  const wordPosition = t('Word {current} of {total}', '第 {current} / {total} 个词')
    .replace('{current}', number(1)).replace('{total}', number(8));
  await expect(panel.getByText(wordPosition, { exact: true })).toBeVisible();
  const word = panel.getByRole('textbox', { name: t('Correct recognized word', '修正识别文字'), exact: true });
  if (locale === 'en' || dir === 'rtl') {
    const previous = button(panel, t('Previous recognized word', '上一个识别词'));
    const next = button(panel, t('Next recognized word', '下一个识别词'));
    const transform = dir === 'rtl' ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none';
    await expect(previous.locator('svg')).toHaveCSS('transform', transform);
    await expect(next.locator('svg')).toHaveCSS('transform', transform);
    await expect(previous).toBeDisabled();
    await next.click();
    await expect(word).toHaveValue('CATALOGUE');
    await previous.click();
    await expect(word).toHaveValue('ARCHIVE');
  }
  await word.fill('ARCHIVED');
  const corrected = t('{count} word corrected', '{count} 个词已修改').replace('{count}', number(1));
  await expect(panel.getByText(corrected, { exact: true })).toBeVisible();
  await button(panel, t('Restore recognized word', '恢复识别值')).click();
  await expect(word).toHaveValue('ARCHIVE');
  const saveCopy = button(panel, t('Download searchable PDF', '下载可搜索 PDF'));
  await expect(saveCopy).toBeInViewport({ ratio: 1 });
  expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await panel.screenshot({ path: proof.outputPath(locale + '-ocr-discovery.png'), animations: 'disabled' });
  }
  const [file] = await Promise.all([page.waitForEvent('download'), saveCopy.click()]);
  expect(await file.failure()).toBeNull();
  expect(file.suggestedFilename()).toBe('Archive scan.searchable.pdf');
  const result = await readFile(await file.path());
  expect(await readText(bytes, 1)).toBe('');
  expect(await readText(result, 1)).toContain('Evidence code 5274');
  await writeFile(proof.outputPath(locale + '-ocr-source.pdf'), bytes);
  await writeFile(proof.outputPath(locale + '-ocr-searchable.pdf'), result);
  expect(outside).toEqual([]);
});

test('keeps the downloaded English scan punctuation searchable in a bilingual recognition run', async ({ page }) => {
  test.setTimeout(55_000);
  await page.goto('./?lang=en');
  const [scan] = await rasterTextPages(page, [['SCANNED LETTER', 'Dear customer，', 'Order 0042-7781', 'Amount 1,234.50']]);
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(scan);
  pdf.addPage([450, 610]).drawImage(image, { x: 0, y: 0, width: 450, height: 610 });
  const input = Buffer.from(await pdf.save());
  await load(page, input);
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await panel.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.locator('pre')).toContainText('Dear customer,', recognitionWait);
  const bytes = await save(page);
  const text = await readText(bytes, 1);
  expect(text).toContain('Dear customer,');
  expect(text).toContain('0042-7781');
  expect(text).toContain('1,234.50');
  if (evidence) {
    await writeFile(join(evidence, 'western-comma-source.pdf'), input);
    await writeFile(join(evidence, 'western-comma-result.pdf'), bytes);
  }
});

test('makes mixed scans searchable and preserves the rotations, form value and other pages', async ({ page }) => {
  test.setTimeout(70_000);
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]); });
  await page.goto('./?lang=en');
  const original = await scannedDocument(page);
  await load(page, original);
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await panel.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByText('Text added to 2 pages', { exact: true })).toBeVisible(recognitionWait);
  await expect(panel.getByRole('button', { name: 'Page 1 Already searchable' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Page 3 No text found' })).toBeVisible();
  await expect(panel.locator('pre')).toContainText('Harbor clearance report');
  await panel.getByRole('button', { name: 'Page 4 Text added' }).click();
  await expect(panel.locator('pre')).toContainText('Harbor route approved');
  await capture(page, 'searchable-review.png');

  const bytes = await save(page);
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(4);
  expect(pdf.getTitle()).toBe('Synthetic mixed inspection');
  expect(pdf.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-045');
  expect(pdf.getPage(3).getRotation().angle).toBe(90);
  expect(pdf.getPage(3).getCropBox()).toEqual({ x: 17, y: 23, width: 610, height: 450 });
  if (evidence) {
    await writeFile(join(evidence, 'searchable-source.pdf'), original);
    await writeFile(join(evidence, 'searchable-result.pdf'), bytes);
  }
  await button(panel, 'Close').click();
  await button(page, 'Close file').click();
  await load(page, bytes);
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text').fill('现场验收记录');
  await button(page, 'Search').click();
  await expect(page.getByRole('button', { name: /Page 4.*现场验收记录/ })).toBeVisible();
  await page.getByLabel('Find PDF text').fill('Harbor clearance report');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Page 2.*Harbor clearance report/ }).click();
  await expect(page.getByLabel('PDF page 2', { exact: true })).toBeVisible();
  await expect(button(page, 'Open page jump')).toHaveText('Page 2 of 4');
  await expect(page.locator('.pdf-find-hit').first()).toBeVisible();
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('Harbor clearance report');
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  await panel.getByLabel('Pages to recognize').selectOption('current');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByRole('button', { name: 'Page 2 Already searchable' })).toBeVisible(recognitionWait);
  await expect(button(panel, 'Download searchable PDF')).toHaveCount(0);
  await button(panel, 'Close').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  const origin = new URL(page.url()).origin;
  expect(requests.every(([url, method]) => new URL(url).origin === origin && method === 'GET')).toBe(true);
});

test('cancel releases OCR and retry exports only the chosen scan with the current PDF edits', async ({ page }) => {
  test.setTimeout(70_000);
  await page.goto('./?lang=en');
  await load(page, await scannedDocument(page));
  await button(page, 'Edit PDF').click();
  await button(page, 'Page 2').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible();
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Latest native comment');
  await button(page, 'Place in the middle').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: 'Latest native comment' })).toBeVisible();
  await (await editorPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await panel.getByLabel('Pages to recognize').selectOption('range');
  await panel.getByLabel('Page range', { exact: true }).fill('8');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByRole('alert')).toContainText('between 1 and 4');
  await panel.getByLabel('Page range', { exact: true }).fill('２');
  const baseline = page.workers().length;
  const pattern = '**/engines/ocr/eng.traineddata.gz';
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(pattern, async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  try {
    const loading = page.waitForRequest(pattern);
    await button(panel, 'Recognize scanned text').click();
    await loading;
    await expect(panel.locator('.searchable-progress')).toContainText('0 of 1 page complete');
    await expect(panel.locator('.download-file')).toContainText('eng.traineddata.gz');
    await button(panel, 'Cancel recognition').click();
    await expect(button(panel, 'Recognize scanned text')).toBeEnabled();
    await expect.poll(() => page.workers().length).toBeLessThanOrEqual(baseline);
  } finally {
    release();
    await page.unroute(pattern);
  }
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByRole('button', { name: 'Page 2 Text added' })).toBeVisible(recognitionWait);
  await expect(panel.getByRole('button', { name: /Page 4/ })).toHaveCount(0);
  const bytes = await save(page);
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(4);
  const annotations = pdf.getPage(1).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
  expect(annotations.some((annotation) => annotation.lookup(PDFName.of('Contents'))?.decodeText?.() === 'Latest native comment')).toBe(true);
  if (evidence) await writeFile(join(evidence, 'selected-edit-result.pdf'), bytes);
});

test('adds missing scan wording beside selectable headers on normal and rotated bilingual pages', async ({ page }) => {
  test.setTimeout(70_000);
  await page.goto('./?lang=en');
  const original = await mixedDocument(page);
  await load(page, original);
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  const include = panel.getByRole('checkbox', { name: 'Include scan areas on pages with selectable text' });
  await expect(include).toBeChecked();
  await include.uncheck();
  await panel.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByText('Text added to 0 pages', { exact: true })).toBeVisible(recognitionWait);
  await expect(button(panel, 'Download searchable PDF')).toHaveCount(0);
  await include.check();
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByText('Text added to 2 pages', { exact: true })).toBeVisible(recognitionWait);
  await expect(panel.getByRole('button', { name: 'Page 2 Scan text added' })).toBeVisible();
  await expect(panel.locator('pre')).toContainText('Harbor clearance report');
  await expect(panel.locator('pre')).not.toContainText('Electronic reference');
  await panel.getByRole('button', { name: 'Page 4 Scan text added' }).click();
  await expect(panel.locator('pre')).toContainText('Harbor route approved');
  const output = await save(page);
  const normal = await readText(output, 2);
  const turned = await readText(output, 4);
  expect(normal.match(/Electronic reference N-002/g)).toHaveLength(1);
  expect(normal.match(/Harbor clearance report/g)).toHaveLength(1);
  expect(turned.replaceAll(' ', '')).toContain('现场验收记录');
  expect(turned.match(/Electronic reference N-004/g)).toHaveLength(1);
  const copy = await PDFDocument.load(output, { updateMetadata: false });
  expect(copy.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-045');
  expect(copy.getPage(3).getCropBox()).toEqual({ x: 17, y: 23, width: 610, height: 450 });
  expect(copy.getPage(3).getRotation().angle).toBe(90);
  if (evidence) {
    await writeFile(join(evidence, 'mixed-ocr-source.pdf'), original);
    await writeFile(join(evidence, 'mixed-ocr-result.pdf'), output);
  }
  await button(panel, 'Close').click();
  await button(page, 'Close file').click();
  await load(page, output);
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  await panel.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByText('Text added to 0 pages', { exact: true })).toBeVisible(recognitionWait);
  await expect(panel.getByRole('button', { name: 'Page 2 Already searchable' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Page 4 Already searchable' })).toBeVisible();
  await expect(button(panel, 'Download searchable PDF')).toHaveCount(0);
  await button(panel, 'Close').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('recognizes two separate scan areas and masks the selectable stamp inside a scan', async ({ page }) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const pictures = await rasterTextPages(page, [
    ['Dock inspection note', 'Gross weight 1480 kg', 'Pallet count 17'],
    ['Port supply register', 'Bay number 27', 'Seal code 006418'],
  ]);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.drawText('Electronic warehouse manifest', { x: 38, y: 735, size: 21 });
  for (const [index, image] of pictures.entries()) sheet.drawImage(await pdf.embedPng(image),
    { x: 25 + index * 292, y: 280, width: 270, height: 366 });
  sheet.drawText('Native docket ID-053', { x: 44, y: 334, size: 12 });
  await load(page, Buffer.from(await pdf.save()));
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.getByText('Recognized 2 scan areas.', { exact: true })).toBeVisible(recognitionWait);
  await expect(panel.locator('pre')).toContainText('Dock inspection note');
  await expect(panel.locator('pre')).toContainText('Port supply register');
  await expect(panel.locator('pre')).not.toContainText('Native docket');
  const output = await save(page);
  const actual = await readText(output, 1);
  if (evidence) await writeFile(join(evidence, 'two-areas-result.pdf'), output);
  expect(actual.match(/Native docket ID-053/g)).toHaveLength(1);
  expect(actual.match(/Dock inspection note/g)).toHaveLength(1);
  expect(actual.match(/Port supply register/g)).toHaveLength(1);
  await button(panel, 'Close').click();
  await button(page, 'Close file').click();
  await load(page, output);
  await page.keyboard.press('Control+k');
  await page.getByLabel('Find PDF text').fill('Dock inspection note');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('corrects scan words across pages and retains the query, selection and latest PDF values', async ({ page }) => {
  test.setTimeout(65_000);
  await page.goto('./?lang=en');
  const original = await scannedDocument(page);
  await load(page, original);
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await panel.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(panel, 'Recognize scanned text').click();
  await button(panel, 'Review word Harbor').click();
  const word = panel.getByLabel('Correct recognized word', { exact: true });
  await word.fill('Harbor-approved');
  await expect(panel.getByText('1 word corrected', { exact: true })).toBeVisible();
  const query = panel.getByLabel('Find recognized text');
  await query.fill('approved');
  await button(panel, 'Review word Harbor').click();
  await word.press('Control+a');
  await page.keyboard.type('H');
  await expect(word).toBeFocused();
  await expect(word).toHaveValue('H');
  await page.keyboard.type('arbor-approved');
  await expect(word).toHaveValue('Harbor-approved');
  await query.fill('');
  await button(panel, 'Show scan area').click();
  await button(panel, 'Review word clearance').click();
  await expect(panel.getByRole('img', { name: 'Original scan area on PDF page 2' })).toBeVisible();
  const target = await panel.locator('.ocr-word-highlight').boundingBox();
  await button(panel, 'Review word Harbor').click();
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  await expect(word).toHaveValue('clearance');
  await button(panel, 'Review word Emergency').click();
  await word.fill('');
  await button(panel, 'Review word Harbor').click();
  await panel.getByLabel('Find recognized text').fill('Harbor');
  await panel.getByRole('button', { name: 'Page 4 Text added' }).click();
  await expect(panel.getByLabel('Find recognized text')).toHaveValue('Harbor');
  await panel.getByLabel('Find recognized text').fill('');
  await panel.locator('.ocr-word-list > button').first().click();
  await word.fill('现场复核');
  await panel.getByRole('button', { name: 'Page 2 Text added' }).click();
  await expect(word).toHaveValue('Harbor-approved');
  await expect(panel.getByRole('img', { name: 'Original scan area on PDF page 2' })).toBeVisible();
  const bytes = await save(page);
  const normal = await readText(bytes, 2);
  const turned = (await readText(bytes, 4)).replaceAll(' ', '');
  expect(normal.match(/Harbor-approved/g)).toHaveLength(1);
  expect(normal).not.toMatch(/Harbor clearance/);
  expect(normal).not.toContain('Emergency');
  expect(turned).toContain('现场复核');
  const output = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(output.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-045');
  expect(output.getPage(3).getCropBox()).toEqual({ x: 17, y: 23, width: 610, height: 450 });
  if (evidence) {
    await writeFile(join(evidence, 'corrected-words-source.pdf'), original);
    await writeFile(join(evidence, 'corrected-words-result.pdf'), bytes);
    await page.screenshot({ path: join(evidence, 'word-correction-desktop.png') });
  }
  await button(panel, 'Close').click();
  const [sourceDownload] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await sourceDownload.path())).toEqual(original);
  await button(page, 'Close file').click();
  await load(page, bytes);
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text').fill('Harbor-approved');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await page.getByLabel('Find PDF text').fill('现场复核');
  await button(page, 'Search').click();
  await page.getByRole('button', { name: /^Page 4.*现场复核/ }).click();
  await button(page, 'Pages').click();
  const corrected = page.locator('.pdf-sheet .textLayer span').filter({ hasText: '现场复核' }).first();
  await expect(corrected).toBeVisible();
  const selection = await corrected.evaluate((node) => {
    const range = document.createRange();
    range.setStart(node.firstChild, 0);
    range.setEnd(node.firstChild, 4);
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
    return { text: selected.toString(), box: range.getBoundingClientRect().toJSON() };
  });
  const canvas = await page.locator('.pdf-sheet').filter({ hasText: '现场复核' }).locator('canvas').boundingBox();
  expect(selection.text).toBe('现场复核');
  expect(selection.box.width).toBeGreaterThan(selection.box.height * 2);
  expect(selection.box.x).toBeGreaterThan(canvas.x);
  expect(selection.box.right).toBeLessThan(canvas.x + canvas.width);
  expect(selection.box.y).toBeGreaterThan(canvas.y);
  expect(selection.box.bottom).toBeLessThan(canvas.y + canvas.height);
  if (evidence) await capture(page, 'corrected-cjk-selection.png');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('restores ignored OCR words and retries a failed corrected download on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    let failed = false;
    window.Worker = class extends BrowserWorker {
      postMessage(message, transfer) {
        if (message.action === 'review-font' && !failed) { failed = true; throw new Error('Synthetic word export failure'); }
        return super.postMessage(message, transfer);
      }
    };
  });
  await page.goto('./?lang=en');
  await load(page, await scannedDocument(page));
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await panel.getByLabel('Pages to recognize').selectOption('range');
  await panel.getByLabel('Page range', { exact: true }).fill('2');
  await button(panel, 'Recognize scanned text').click();
  await button(panel, 'Review word Harbor').click();
  const word = panel.getByLabel('Correct recognized word', { exact: true });
  await word.fill('');
  await expect(panel.getByRole('button', { name: 'Review word Harbor' })).toContainText('Ignored');
  await button(panel, 'Restore recognized word').click();
  await expect(word).toHaveValue('Harbor');
  const uncertain = panel.getByRole('checkbox', { name: /Only uncertain words/ });
  await uncertain.check();
  await expect(panel.locator('.ocr-word-list > button:not(.uncertain)')).toHaveCount(0);
  await uncertain.uncheck();
  await expect(word).toHaveValue('Harbor');
  await word.fill('Harbor-verified');
  await button(panel, 'Download searchable PDF').click();
  await expect(panel.getByRole('alert')).toContainText('Synthetic word export failure');
  await expect(word).toHaveValue('Harbor-verified');
  const bytes = await save(page);
  expect(await readText(bytes, 2)).toContain('Harbor-verified');
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  if (evidence) await page.screenshot({ path: join(evidence, 'word-correction-mobile.png') });
  await button(panel, 'Close').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('keeps selectable text aligned with cropped pages at every quarter turn and zoom', async ({ page }) => {
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.create();
  const rotations = [0, 90, 180, 270];
  const crop = { x: 17, y: 23, width: 610, height: 450 };
  for (const angle of rotations) {
    const sheet = pdf.addPage([676, 508]);
    sheet.setCropBox(crop.x, crop.y, crop.width, crop.height);
    sheet.setRotation(degrees(angle));
    sheet.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.2));
    const point = angle === 0 ? [crop.x + 60, crop.y + crop.height - 75] :
      angle === 90 ? [crop.x + 75, crop.y + 60] :
      angle === 180 ? [crop.x + crop.width - 60, crop.y + 75] :
        [crop.x + crop.width - 75, crop.y + crop.height - 60];
    sheet.drawText('Selection ' + angle, { x: point[0], y: point[1], size: 18, rotate: degrees(angle) });
  }
  await load(page, Buffer.from(await pdf.save()));
  for (const [index, angle] of rotations.entries()) {
    if (index) await button(page, 'Next PDF page').click();
    const sheet = page.getByLabel('PDF page ' + (index + 1), { exact: true });
    const text = sheet.locator('.textLayer span').filter({ hasText: 'Selection ' + angle }).first();
    for (const zoom of ['fit', '125']) {
      await page.getByLabel('PDF zoom').selectOption(zoom);
      await expect(text).toBeVisible();
      await expect.poll(async () => {
        const canvas = await sheet.locator('canvas').boundingBox();
        const box = await text.boundingBox();
        const layer = await sheet.locator('.textLayer').boundingBox();
        if (!canvas || !box || !layer) return false;
        // PDF.js positions the selectable line using the browser's fallback font.
        // Helvetica's PDF cap height is not the ascent of that line box.
        const ascent = await text.evaluate((span) => {
          const style = getComputedStyle(span);
          const probe = document.createElement('canvas');
          probe.lang = span.closest('[lang]').lang;
          const ctx = probe.getContext('2d');
          ctx.font = style.fontSize + ' ' + style.fontFamily;
          const metrics = ctx.measureText(span.textContent);
          return metrics.fontBoundingBoxAscent / (metrics.fontBoundingBoxAscent + Math.abs(metrics.fontBoundingBoxDescent));
        });
        const scale = canvas.width / (angle % 180 ? crop.height : crop.width);
        return box.width > box.height * 2 &&
          Math.abs(box.height - 18 * scale) < 1 &&
          Math.abs(box.x - canvas.x - 60 * scale) < 2 &&
          Math.abs(box.y - canvas.y - (75 - 18 * ascent) * scale) < 3 &&
          Math.abs(layer.x - canvas.x) < 1.5 && Math.abs(layer.y - canvas.y) < 1.5 &&
          Math.abs(layer.width - canvas.width) < 1.5 && Math.abs(layer.height - canvas.height) < 1.5;
      }).toBe(true);
    }
    await text.scrollIntoViewIfNeeded();
    const box = await text.boundingBox();
    await page.mouse.dblclick(box.x + 6, box.y + box.height / 2);
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toContain('Selection');
  }
  if (evidence) await capture(page, 'rotated-selection.png');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test.describe('narrow reading and protected inputs', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('keeps signed PDFs intact and keeps the download visible on a phone', async ({ page }) => {
    test.setTimeout(70_000);
    await page.goto('./?lang=en');
    const source = await PDFDocument.create();
    source.addPage([340, 530]);
    const signature = source.context.register(source.context.obj({ Type: 'Sig', ByteRange: [0, 45, 90, 10] }));
    source.catalog.set(PDFName.of('Perms'), source.context.obj({ DocMDP: signature }));
    await load(page, Buffer.from(await source.save()));
    await (await readerPdfTool(page, 'Make PDF searchable', { touch: true })).tap();
    const panel = dialog(page);
    await expect(panel).toBeVisible();
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await capture(page, 'searchable-mobile.png');
    await button(panel, 'Recognize scanned text').tap();
    await expect(panel.getByText(/contains a digital signature/)).toBeVisible();
    await expect(button(panel, 'Download searchable PDF')).toHaveCount(0);
    await button(panel, 'Close').tap();
    await button(page, 'Close file').tap();
    await load(page, await scannedDocument(page));
    await (await readerPdfTool(page, 'Make PDF searchable', { touch: true })).tap();
    await panel.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
    await button(panel, 'Recognize scanned text').tap();
    await expect(panel.getByText('Text added to 2 pages', { exact: true })).toBeVisible(recognitionWait);
    await panel.getByRole('button', { name: 'Page 4 Text added' }).tap();
    const download = button(panel, 'Download searchable PDF');
    expect(await download.evaluate((element) => element.getBoundingClientRect().bottom <=
      element.closest('dialog').getBoundingClientRect().bottom - 4)).toBe(true);
    await capture(page, 'searchable-mobile-result.png');
    expect((await PDFDocument.load(await save(page))).getPageCount()).toBe(4);
  });
});

test('loads only chosen OCR models and reuses Japanese for a bilingual scan', async ({ page }) => {
  test.setTimeout(90_000);
  const models = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('.traineddata.gz')) models.push(path.split('/').at(-1));
  });
  await page.goto('./?lang=en');
  const [png] = await rasterTextPages(page, [['日本語の文書', '会社の売上と年間の収入', '東京都の学校と図書館', 'Office report']]);
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(png);
  pdf.addPage([450, 610]).drawImage(image, { x: 0, y: 0, width: 450, height: 610 });
  await load(page, Buffer.from(await pdf.save()));
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const panel = dialog(page);
  await panel.getByLabel('Recognition language', { exact: true }).selectOption('jpn');
  expect(models).toEqual([]);
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.locator('pre')).toContainText('日本語', recognitionWait);
  expect(models).toEqual(['jpn.traineddata.gz']);
  await panel.getByLabel('Additional language', { exact: true }).selectOption('eng');
  await button(panel, 'Recognize scanned text').click();
  await expect(panel.locator('pre')).toContainText('Office report', recognitionWait);
  expect(models).toEqual(['jpn.traineddata.gz', 'eng.traineddata.gz']);
  const downloaded = await readText(await save(page), 1);
  expect(downloaded.replace(/\s+/gu, '')).toContain('日本語');
  expect(downloaded).toContain('Office report');
});
