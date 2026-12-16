import { expect, test } from '@playwright/test';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref, webLocales } from '../../src/app/web-locales.js';
import { batchReplacementPdf, pdfCode, revisedCode } from '../pdf-batch-replacement-fixture.mjs';
import { fixtureReadingTags, taggedPagesPdf } from '../pdf-tagged-pages-fixture.mjs';

const title = 'Find and replace across pages';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const dialogFor = (page) => page.getByRole('dialog', { name: title, exact: true });

async function open(page, source) {
  source ??= await batchReplacementPdf();
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Shipping codes.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source) });
  return source;
}

async function find(dialog, { range = '1–2', original = pdfCode, replacement = revisedCode, t = (key) => key } = {}) {
  await dialog.getByRole('textbox', { name: t('Find original text'), exact: true }).fill(original);
  await dialog.getByRole('textbox', { name: t('Replace with'), exact: true }).fill(replacement);
  await dialog.getByRole('textbox', { name: t('Search pages'), exact: true }).fill(range);
  await dialog.getByRole('checkbox', { name: t('Match case'), exact: true }).check();
  await dialog.getByRole('checkbox', { name: t('Whole words'), exact: true }).check();
  await button(dialog, t('Find matches')).click();
}

async function download(page, label = 'Download PDF') {
  const pending = page.waitForEvent('download');
  await button(page, label).click();
  return new Uint8Array(await readFile(await (await pending).path()));
}

async function pageText(bytes) {
  const reader = getDocument({ data: bytes.slice(), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await reader.promise;
    return await Promise.all([1, 2, 3].map(async (number) =>
      (await (await pdf.getPage(number)).getTextContent()).items.map(({ str }) => str).join(' ')));
  } finally { await reader.destroy(); }
}

test('reviews selected matches across pages, keeps the original form and applies a single undo step', async ({ page, baseURL }, proof) => {
  const outside = unexpectedPdfRequests(page, baseURL);
  const source = await open(page);
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('find and replace');
  await finder.getByRole('option', { name: title }).click();
  const dialog = dialogFor(page);
  await expect(dialog.getByRole('textbox', { name: 'Find original text' })).toBeFocused();
  await find(dialog);
  await expect(dialog.getByText('4 matches', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Select eligible matches')).toBeDisabled();
  await expect(dialog.getByText('4 selected', { exact: true })).toBeVisible();
  await button(dialog, 'Clear selection').click();
  await expect(button(dialog, 'Preview selected replacements')).toBeDisabled();
  await button(dialog, 'Select eligible matches').click();
  await dialog.getByRole('checkbox', { name: 'Select match 3 · Page 2', exact: true }).uncheck();
  await expect(dialog.getByText('3 selected', { exact: true })).toBeVisible();
  await page.screenshot({ path: proof.outputPath('batch-matches.png'), animations: 'disabled' });
  await button(dialog, 'Preview selected replacements').click();
  const comparison = dialog.getByRole('region', { name: 'Compare text replacements' });
  await expect(comparison.getByRole('img', { name: 'Replaced page 1' })).toBeVisible({ timeout: 20_000 });
  await comparison.getByRole('combobox', { name: 'Changed pages' }).selectOption('2');
  await expect(comparison.getByRole('img', { name: 'Replaced page 2' })).toBeVisible();
  await page.screenshot({ path: proof.outputPath('batch-preview.png'), animations: 'disabled' });
  await button(dialog, 'Back to matches').click();
  await expect(dialog.getByRole('checkbox', { name: 'Select match 3 · Page 2' })).not.toBeChecked();
  await expect(dialog.getByRole('textbox', { name: 'Replace with' })).toHaveValue(revisedCode);
  await button(dialog, 'Preview selected replacements').click();
  await expect(button(dialog, 'Apply selected replacements')).toBeEnabled({ timeout: 20_000 });
  await button(dialog, 'Apply selected replacements').click();
  await expect(page.getByText('Updated 3 matches. Undo is available.', { exact: true })).toBeVisible();
  const bytes = await download(page);
  const [first, second, third] = await pageText(bytes);
  expect(first.match(/KIT-021/g)).toHaveLength(2);
  expect(first.replace(/\s+/gu, ' ')).toContain('Kit KIT-021 still pending; KIT-021 shipped today');
  expect(first).toContain('KIT-0140');
  expect(first).toContain('kit-014');
  expect(second.match(/KIT-021/g)).toHaveLength(1);
  expect(second.match(/KIT-014/g)).toHaveLength(1);
  expect(second.replace(/\s+/gu, ' ')).toContain('Warehouse KIT-014 inventory; KIT-021 is linked to row 5');
  expect(third).toContain(pdfCode);
  const result = await PDFDocument.load(bytes);
  expect(result.getForm().getTextField('Approval reference').getText()).toBe(pdfCode);
  expect(result.getPage(1).getCropBox()).toEqual({ x: 27, y: 35, width: 470, height: 564 });
  expect(result.getPage(1).getRotation().angle).toBe(90);
  expect(result.getPage(1).node.lookup(PDFName.of('UserUnit')).asNumber()).toBe(1.25);
  expect(result.getPage(1).node.Annots().size()).toBe(1);
  await writeFile(proof.outputPath('batch-source.pdf'), source);
  await writeFile(proof.outputPath('batch-replaced.pdf'), bytes);
  await button(page, 'Undo PDF edit').click();
  expect(await pageText(await download(page))).toEqual(await pageText(source));
  await button(page, 'Redo PDF edit').click();
  expect(await pageText(await download(page))).toEqual([first, second, third]);
  expect(outside).toEqual([]);
});

async function replaceLongClause(page, pdf, neighbour, original, replacement) {
  const source = await open(page, await pdf.save());
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('find and replace');
  await finder.getByRole('option', { name: title }).click();
  const dialog = dialogFor(page);
  await find(dialog, { original, replacement });
  await expect(dialog.getByRole('textbox', { name: 'Find original text', exact: true })).toHaveValue(original);
  await expect(dialog.getByRole('textbox', { name: 'Replace with', exact: true })).toHaveValue(replacement);
  await expect(dialog.getByRole('checkbox', { name: 'Select match 1 · Page 2', exact: true })).toBeChecked();
  await expect(dialog.locator('.batch-replace-list input')).toHaveCount(1);
  await button(dialog, 'Preview selected replacements').click();
  const apply = button(dialog, 'Apply selected replacements');
  await expect(apply).toBeEnabled({ timeout: 20_000 });
  await apply.click();
  await expect(dialog).toBeHidden();
  const text = await pageText(await download(page));
  expect(text.map((line) => line.trim().replace(/\s+/gu, ' '))).toEqual([neighbour, replacement, 'Unchanged harbour register']);
  await button(page, 'Undo PDF edit').click();
  expect(await download(page)).toEqual(source);
}

test('replaces the complete long clause without matching the neighbouring berth', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const clause = (berth, reference) => [
    'If either party wishes to renew this licence for a further year, it shall give the other party written notice before 30 September and provide copies of the annual inspection certificate, the insurance schedule and the risk',
    `assessment for berth number ${berth}. The harbour authority will acknowledge a complete application within ten working days. The holder shall inform the authority of any material change in the registered particulars before`,
    `the start of the following licence period. Correspondence must quote the full reference ${reference}`,
  ];
  const first = clause('BS-1541', 'MOOR-9097');
  const second = clause('BS-1542', 'MOOR-9098');
  const original = second.join(' ');
  const replacement = clause('BS-1543', 'MOOR-9099').join(' ');
  for (const lines of [first, second, ['Unchanged harbour register']]) {
    const page = pdf.addPage([1191, 842]);
    lines.forEach((text, index) => page.drawText(text, { x: 48, y: 680 - index * 17, size: 11 }));
  }
  await replaceLongClause(page, pdf, first.join(' '), original, replacement);
});

test('verifies every final glyph of an automatically wrapped renewal clause', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const prefix = 'The harbour office must receive the renewal form and inspection record before 30 September. '.repeat(3);
  const suffix = ' Keep this copy with the original licence and quote the full reference in all correspondence.'.repeat(3);
  const clause = (berth) => prefix + berth + suffix + ' Reference ' + berth;
  const original = clause('BS-1542');
  const replacement = clause('BS-1543');
  const neighbour = clause('BS-1541');
  for (const text of [neighbour, original, 'Unchanged harbour register']) {
    pdf.addPage([1191, 842]).drawText(text, { x: 48, y: 720, size: 11, lineHeight: 17, maxWidth: 1060 });
  }
  await replaceLongClause(page, pdf, neighbour, original, replacement);
});

test('keeps all selected pages when the replacement range exceeds 400 characters', async ({ page, baseURL }, proof) => {
  const outside = unexpectedPdfRequests(page, baseURL);
  const source = await open(page);
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('find and replace');
  await finder.getByRole('option', { name: title }).click();
  const dialog = dialogFor(page);
  await find(dialog, { range: ' '.repeat(399) + '1,3' });
  await expect(dialog.getByRole('checkbox', { name: 'Select match 3 · Page 3', exact: true })).toBeChecked();
  await button(dialog, 'Preview selected replacements').click();
  const comparison = dialog.getByRole('region', { name: 'Compare text replacements' });
  await comparison.getByRole('combobox', { name: 'Changed pages' }).selectOption('3');
  await expect(comparison.getByRole('img', { name: 'Replaced page 3', exact: true })).toBeVisible();
  await button(dialog, 'Apply selected replacements').click();
  const edited = await download(page);
  const [, originalSecond] = await pageText(source);
  const [editedFirst, editedSecond, editedThird] = await pageText(edited);
  expect(editedFirst.match(/KIT-021/gu)).toHaveLength(2);
  expect(editedSecond).toBe(originalSecond);
  expect(editedThird).toContain('Archive ' + revisedCode);
  await button(page, 'Undo PDF edit').click();
  expect(await download(page)).toEqual(source);
  await writeFile(proof.outputPath('long-range-replaced.pdf'), edited);
  expect(outside).toEqual([]);
});

test('keeps a failed batch editable and recovers by shortening it on a narrow screen', async ({ browser, baseURL }, proof) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await open(page);
    await button(page, 'Edit PDF').tap();
    if (!await button(page, 'Replace original text').isVisible()) await button(page, 'Editing tools').tap();
    await button(page, 'Replace original text').tap();
    await button(page, title).tap();
    const dialog = dialogFor(page);
    await find(dialog, { range: '1', replacement: 'New long shipment identifier for the inventory report' });
    await expect(button(dialog, 'Select eligible matches')).toBeDisabled();
    await button(dialog, 'Preview selected replacements').tap();
    await expect(dialog.getByRole('alert')).toContainText('The new text does not fit', { timeout: 20_000 });
    await expect(button(dialog, 'Apply selected replacements')).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'Replace with' }).fill(revisedCode);
    await expect(dialog.getByText('2 selected', { exact: true })).toBeVisible();
    await button(dialog, 'Preview selected replacements').tap();
    await expect(button(dialog, 'Apply selected replacements')).toBeEnabled({ timeout: 20_000 });
    await page.screenshot({ path: proof.outputPath('batch-touch.png'), animations: 'disabled' });
    await button(dialog, 'Back to matches').tap();
    await button(dialog, 'Close dialog').tap();
    await expect(dialog).toHaveCount(0);
  } finally { await page.close(); }
});

test('writes selectable Chinese and preserves unsubmitted form values through batch undo', async ({ page }, proof) => {
  const source = await open(page);
  await button(page, 'Edit PDF').click();
  await button(page, 'Forms').click();
  const field = page.locator('.edit-sheet').getByRole('textbox', { name: 'Approval reference', exact: true });
  await field.fill('Draft approval');
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('replace across PDF pages');
  await finder.getByRole('combobox').press('Enter');
  const dialog = dialogFor(page);
  await find(dialog, { range: '1', replacement: '已核准' });
  await expect(button(dialog, 'Select eligible matches')).toBeDisabled();
  await button(dialog, 'Preview selected replacements').click();
  await expect(button(dialog, 'Apply selected replacements')).toBeEnabled({ timeout: 20_000 });
  await button(dialog, 'Apply selected replacements').click();
  await expect(field).toHaveValue('Draft approval');
  await button(page, 'Undo PDF edit').click();
  await expect(field).toHaveValue('Draft approval');
  await button(page, 'Redo PDF edit').click();
  await expect(field).toHaveValue('Draft approval');
  const bytes = await download(page);
  const [first] = await pageText(bytes);
  expect(first.match(/已核准/g)).toHaveLength(2);
  expect(first.replace(/\s+/gu, ' ')).toContain('Kit 已核准 still pending; 已核准 shipped today');
  expect((await PDFDocument.load(bytes)).getForm().getTextField('Approval reference').getText()).toBe('Draft approval');
  await writeFile(proof.outputPath('batch-cjk-source.pdf'), source);
  await writeFile(proof.outputPath('batch-cjk-replaced.pdf'), bytes);
});

test('replaces tagged headings across pages and keeps their reading hierarchy and link', async ({ page }, proof) => {
  const original = 'Tagged permit', replacement = '许可';
  const source = await open(page, await taggedPagesPdf(original));
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('find and replace');
  await finder.getByRole('option', { name: title }).click();
  const dialog = dialogFor(page);
  await find(dialog, { original, replacement });
  await expect(dialog.getByText('2 matches', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Select eligible matches')).toBeDisabled();
  await button(dialog, 'Preview selected replacements').click();
  await expect(dialog.getByText('The original reading tags were preserved.', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(button(dialog, 'Apply selected replacements')).toBeEnabled({ timeout: 20_000 });
  await button(dialog, 'Apply selected replacements').click();
  const bytes = await download(page);
  for (const number of [1, 2]) {
    const expected = await fixtureReadingTags(source, number);
    const heading = expected[0].children[0].children[0];
    expect(heading.role).toBe('H1');
    heading.children[0].text = replacement + ' page ' + number;
    const actual = await fixtureReadingTags(bytes, number);
    const speech = actual[0].children[0].children[0].children[0];
    speech.text = speech.text.replace(/\s+/gu, ' ');
    expect(actual).toEqual(expected);
  }
  const output = await PDFDocument.load(bytes);
  const link = output.getPage(1).node.Annots().lookup(0);
  expect(link.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText()).toBe('https://example.com/handbook');
  await writeFile(proof.outputPath('tagged-batch-source.pdf'), source);
  await writeFile(proof.outputPath('tagged-batch-revised.pdf'), bytes);
  await button(page, 'Undo PDF edit').click();
  expect(await fixtureReadingTags(await download(page), 2)).toEqual(await fixtureReadingTags(source, 2));
});

const simplifiedChineseBatchLabels = {
  'Search tools': '搜索工具',
  'Choose PDF': '选择 PDF',
  'PDF editor': 'PDF 编辑器',
  'Back to reading': '返回阅读',
  'Find PDF tools': '查找 PDF 工具',
  'Find a PDF tool': '查找 PDF 工具',
  'Find and replace across pages': '跨页查找与替换',
  'Opens editor': '进入编辑器',
  'Close': '关闭',
  'Find original text': '查找原有文字',
  'Replace with': '替换为',
  'Search pages': '查找页码',
  'Match case': '区分大小写',
  'Whole words': '仅匹配完整词',
  'Find matches': '查找匹配',
  'Select match {number} · {page}': '选择第 {number} 处 · {page}',
  'Page {page}': '第 {page} 页',
  'Preview selected replacements': '预览所选替换',
  'Compare text replacements': '对照批量替换',
  'Changed pages': '查看修改过的页',
  'Replaced': '替换后',
  '{version} page {page}': '{version}第 {page} 页',
  'Apply selected replacements': '应用所选替换',
  'Download PDF': '下载 PDF',
  '{count} matches': '{count} 个匹配',
  '{count} selected': '已选 {count} 处',
};

for (const [locale, width, queries] of [
  ['en', 1440, ['find and replace text throughout a PDF', 'replace repeated text across PDF pages']],
  ['zh', 1920, ['批量替换 PDF 多页的重复文字', 'PDF 跨页查找替换文字']],
  ['de', 1440, ['Text in einer PDF suchen und ersetzen', 'Text auf mehreren PDF-Seiten suchen und ersetzen']],
  ['fr', 1920, ['Rechercher et remplacer du texte dans un PDF', 'rechercher et remplacer du texte sur plusieurs pages d’un PDF']],
  ['ja', 1440, ['PDF内のテキストを検索して置換', 'PDFの複数ページで文字を検索して置換']],
  ['pt-br', 1920, ['Localizar e substituir texto em PDF', 'localizar e substituir texto em várias páginas do PDF']],
  ['zh-hant', 1440, ['PDF 跨頁搜尋並取代文字', '搜尋並取代 PDF 多頁中的重複文字']],
  ['es-es', 1920, ['Buscar y reemplazar texto en un PDF', 'buscar y reemplazar texto en varias páginas de un PDF']],
  ['pt-pt', 1440, ['Localizar e substituir texto num PDF', 'procurar e substituir texto em várias páginas do mesmo ficheiro PDF']],
  ['ko', 1920, ['PDF에서 텍스트 찾기 및 바꾸기', 'PDF 여러 페이지에서 텍스트 찾기 및 바꾸기']],
  ['it', 1440, ['Trova e sostituisci testo in un PDF', 'cercare e sostituire testo su più pagine di un PDF']],
  ['ar', 1920, ['البحث عن نص واستبداله في PDF', 'البحث عن نص واستبداله في عدة صفحات من ملف PDF']],
  ['es-ar', 1440, ['buscar y reemplazar texto en todas las páginas de un PDF', 'reemplazar texto repetido en un PDF']],
  ['vi', 1920, ['Tìm và thay thế văn bản trong PDF', 'tìm và thay thế văn bản trên nhiều trang của một tệp PDF']],
  ['th', 1920, ['ค้นหาและแทนที่ข้อความใน PDF', 'แทนที่ข้อความซ้ำในหลายหน้าของไฟล์ PDF']],
  ['fil-ph', 1440, ['hanapin at palitan ang teksto sa PDF', 'hanapin at palitan ang teksto sa maraming pahina ng isang PDF']],
  ['ms-my', 1440, ['Cari dan gantikan teks dalam PDF', 'ganti teks berulang pada beberapa halaman dalam satu fail PDF']],
  ['id', 1920, ['Cari dan ganti teks di PDF', 'cari dan ganti teks di beberapa halaman dalam satu file PDF']],
  ['nl', 1440, ['Tekst zoeken en vervangen in een PDF', 'tekst zoeken en vervangen op meerdere pagina’s van één PDF']],
  ['pl', 1920, ['Znajdź i zamień tekst w PDF', 'znajdź i zamień tekst na kilku stronach jednego pliku PDF']],
  ['ru', 1440, ['Найти и заменить текст в PDF', 'найти и заменить текст на нескольких страницах одного PDF']],
  ['tr', 1920, ['PDF içinde metin bul ve değiştir', 'bir PDF dosyasının birden fazla sayfasında metin bul ve değiştir']],
  ['hi', 1440, ['PDF में टेक्स्ट खोजें और बदलें', 'एक ही PDF के कई पेजों में टेक्स्ट खोजें और बदलें']],
  ['uk', 1920, ['Знайти й замінити текст у PDF']],
  ['bn', 1440, ['PDF-এ লেখা খুঁজুন ও বদলান', 'একই PDF-এর একাধিক পৃষ্ঠায় লেখা খুঁজে বদলান']],
  ['fa', 1920, ['پیدا کردن و جایگزینی متن در PDF', 'جستجو و جایگزینی متن در چند صفحه از یک فایل PDF']],
  ['ur', 1440, ['PDF میں متن تلاش کریں اور بدلیں', 'ایک ہی PDF کے کئی صفحات میں متن تلاش کریں اور بدلیں']],
  ['he', 1920, ['חיפוש והחלפת טקסט ב־PDF', 'חיפוש והחלפת טקסט בכמה עמודים בקובץ PDF אחד']],
  ['ta', 1920, ['PDF-இல் உரையைத் தேடி மாற்ற', 'ஒரே PDF கோப்பின் பல பக்கங்களில் உரையைத் தேடி மாற்றவும்']],
]) test('opens localized cross-page PDF text replacement in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(85_000);
  await page.setViewportSize({ width, height: 960 });
  const { base, dir, tag } = webLocales.find(({ id }) => id === locale);
  const { messages, tools } = locale === base ? baseToolCopy(locale) :
    JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => (messages[key] ?? (locale === 'zh' ? simplifiedChineseBatchLabels[key] : key))
    .replace(/\{(\w+)\}/gu, (token, name) => values[name] ?? token);
  const number = new Intl.NumberFormat(tag);
  const outside = unexpectedPdfRequests(page, baseURL);

  await page.goto(toolHref(null, locale));
  const homeSearch = page.getByRole('searchbox', { name: t('Search tools'), exact: true });
  const guidePath = toolHref('batch-replace-pdf-text', locale);
  const firstLink = page.locator('.home-tool-results').getByRole('link').first();
  for (const query of queries) {
    await homeSearch.fill(query);
    await expect(firstLink).toHaveAttribute('href', guidePath);
  }
  await homeSearch.press('Enter');
  await expect(page).toHaveURL(new URL(guidePath, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', tag);
  await expect(page.locator('html')).toHaveAttribute('dir', dir);
  const guide = page.locator('.tool-landing');
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText(tools['batch-replace-pdf-text'][0]);
  expect(await guide.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

  const source = await batchReplacementPdf();
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({
    name: 'Shipping codes.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  const editor = page.getByRole('region', { name: t('PDF editor'), exact: true });
  const actionLabel = t('Find and replace across pages');
  const dialog = page.getByRole('dialog', { name: actionLabel, exact: true });
  const searchText = dialog.getByRole('textbox', { name: t('Find original text'), exact: true });
  await expect(searchText).toBeFocused({ timeout: 25_000 });
  await button(dialog, t('Close')).click();
  await expect(dialog).toHaveCount(0);
  await button(editor, t('Back to reading')).click();
  await expect(editor).toHaveCount(0);

  async function findAction(workspace, name) {
    await button(workspace, t('Find PDF tools')).click();
    const finder = page.getByRole('dialog', { name: t('Find a PDF tool'), exact: true });
    const input = finder.getByRole('combobox');
    const first = finder.getByRole('option').first();
    for (const query of queries) {
      await input.fill(query);
      await expect(first).toHaveAccessibleName(name);
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await expect(first).toBeEnabled();
    }
    await input.press('Enter');
    await expect(finder).toHaveCount(0);
    await expect(searchText).toBeFocused({ timeout: 25_000 });
  }

  await findAction(page, actionLabel + ' ' + t('Opens editor'));
  await button(dialog, t('Close')).click();
  await expect(dialog).toHaveCount(0);
  await findAction(editor, actionLabel);
  await expect(dialog).toHaveCSS('direction', dir);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

  await find(dialog, { t });
  await expect(dialog.getByText(t('{count} matches', { count: number.format(4) }), { exact: true })).toBeVisible();
  await dialog.getByRole('checkbox', { name: t('Select match {number} · {page}', {
    number: number.format(3), page: t('Page {page}', { page: number.format(2) }),
  }), exact: true }).uncheck();
  await expect(dialog.getByText(t('{count} selected', { count: number.format(3) }), { exact: true })).toBeVisible();
  await button(dialog, t('Preview selected replacements')).click();
  const comparison = dialog.getByRole('region', { name: t('Compare text replacements'), exact: true });
  await expect(comparison).toHaveCSS('direction', dir);
  const preview = (pageNumber) => comparison.getByRole('img', { name: t('{version} page {page}', {
    version: t('Replaced'), page: number.format(pageNumber),
  }), exact: true });
  await expect(preview(1)).toBeVisible({ timeout: 25_000 });
  await comparison.getByRole('combobox', { name: t('Changed pages'), exact: true }).selectOption('2');
  await expect(preview(2)).toBeVisible();
  const apply = button(dialog, t('Apply selected replacements'));
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(dialog).toHaveCount(0);

  const saved = await download(page, t('Download PDF'));
  const normalize = (value) => value.replace(/\s+/gu, ' ');
  const [first, second, third] = (await pageText(saved)).map(normalize);
  expect(first).toContain('Kit KIT-021 still pending; KIT-021 shipped today');
  expect(first).toContain('KIT-0140');
  expect(first).toContain('kit-014');
  expect(second).toContain('Warehouse KIT-014 inventory; KIT-021 is linked to row 5');
  expect(third).toBe(normalize((await pageText(source))[2]));
  const output = await PDFDocument.load(saved);
  expect(output.getForm().getTextField('Approval reference').getText()).toBe(pdfCode);
  expect(output.getPage(1).getRotation().angle).toBe(90);
  expect(output.getPage(1).node.Annots().size()).toBe(1);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await Promise.all([
      writeFile(proof.outputPath(locale + '-batch-source.pdf'), source),
      writeFile(proof.outputPath(locale + '-batch-replaced.pdf'), saved),
    ]);
  }
});

test('does not turn separate spreadsheet cells into a wider batch replacement', async ({ page, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const original = await open(page);
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('find and replace');
  await finder.getByRole('option', { name: title }).click();
  const dialog = dialogFor(page);
  await find(dialog, { range: '1-3' });
  await expect(dialog.getByText('5 matches', { exact: true })).toBeVisible();
  const field = dialog.getByRole('textbox', { name: 'Search pages', exact: true });
  const search = button(dialog, 'Find matches');
  await field.press('ControlOrMeta+a');
  await page.evaluate(() => navigator.clipboard.writeText('1\t-3'));
  await field.press('ControlOrMeta+v');
  await expect(field).toHaveValue('1,-3');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(search).toBeDisabled();
  await expect(dialog.getByText('Enter a valid range, such as 1, 3-5.', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Search results', exact: true })).toHaveCount(0);
  await expect(button(dialog, 'Preview selected replacements')).toBeDisabled();
  await field.press('ControlOrMeta+a');
  await page.evaluate(() => navigator.clipboard.writeText('1\t3'));
  await field.press('ControlOrMeta+v');
  await expect(field).toHaveValue('1,3');
  await search.click();
  await expect(dialog.getByText('3 selected', { exact: true })).toBeVisible();
  await button(dialog, 'Preview selected replacements').click();
  await button(dialog, 'Apply selected replacements').click();
  const [first, second, third] = await pageText(await download(page));
  expect(first.match(/KIT-021/gu)).toHaveLength(2);
  expect(second).toBe((await pageText(original))[1]);
  expect(third).toContain('Archive ' + revisedCode);
  await button(page, 'Undo PDF edit').click();
  expect(await download(page)).toEqual(original);
});
