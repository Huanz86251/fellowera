import { expect, test } from '@playwright/test';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref, webLocales } from '../../src/app/web-locales.js';
import { originalTextPdf } from '../pdf-replacement-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const original = 'North intake';
const replacement = 'West gate';
const simplifiedChineseLabels = {
  'Search tools': '搜索工具',
  'Choose PDF': '选择 PDF',
  'PDF editor': 'PDF 编辑器',
  'Replace text on the page': '替换页面上的文字',
  'Find original text': '查找原有文字',
  'Back to reading': '返回阅读',
  'Find PDF tools': '查找 PDF 工具',
  'Find a PDF tool': '查找 PDF 工具',
  'Edit text': '编辑文字',
  'Opens editor': '进入编辑器',
  'Find': '查找',
  'Page {page}': '第 {page} 页',
  'Replacement text': '替换后的文字',
  'Replace this match': '替换这一处',
  'Preview changes to original text': '预览原文修改',
  'Confirm replacement': '确认替换',
  'Download PDF': '下载 PDF',
};

for (const [locale, width, queries] of [
  ['de', 1440, ['vorhandenen Text in einer PDF ändern', 'ein Wort in einer PDF ersetzen']],
  ['fr', 1920, ['modifier le texte existant dans un PDF', 'remplacer un mot dans un PDF']],
  ['es-es', 1440, ['cambiar el texto existente de un PDF', 'sustituir una palabra en un PDF']],
  ['ja', 1920, ['PDFの既存のテキストを変更する', 'PDFの文字を置き換える']],
  ['it', 1440, ['modificare il testo esistente in un PDF', 'sostituire una parola in un PDF']],
  ['ko', 1920, ['PDF 기존 텍스트 수정', 'PDF 글자 바꾸기']],
  ['pt-br', 1440, ['alterar texto existente em um PDF', 'corrigir uma palavra no PDF']],
  ['pt-pt', 1920, ['alterar texto existente num PDF', 'substituir uma palavra num ficheiro PDF']],
  ['ar', 1920, ['تعديل النص الموجود في ملف PDF', 'استبدال كلمة في ملف PDF']],
  ['ru', 1440, ['изменить существующий текст в PDF', 'заменить слово в PDF']],
  ['nl', 1920, ['bestaande tekst in een pdf aanpassen', 'een woord in een pdf vervangen']],
  ['pl', 1440, ['zmienić istniejący tekst w PDF', 'zastąpić słowo w pliku PDF']],
  ['es-ar', 1920, ['editar el texto existente en un PDF', 'cambiar una palabra seleccionada en un PDF']],
  ['id', 1440, ['mengedit teks yang sudah ada di PDF', 'mengganti satu kata di PDF']],
  ['tr', 1920, ["PDF'deki mevcut metni düzenleme", "PDF'de bir kelime değiştirme"]],
  ['uk', 1440, ['редагувати наявний текст у PDF', 'замінити виділене слово в PDF']],
  ['vi', 1920, ['chỉnh sửa văn bản có sẵn trong PDF', 'thay một từ đã chọn trong PDF']],
  ['th', 1440, ['แก้ไขข้อความเดิมในไฟล์ PDF', 'เปลี่ยนคำที่เลือกใน PDF']],
  ['ms-my', 1920, ['edit teks sedia ada dalam PDF', 'tukar satu perkataan dalam PDF']],
  ['fil-ph', 1440, ['i-edit ang kasalukuyang text sa PDF', 'palitan ang napiling text sa PDF']],
  ['hi', 1440, ['PDF में पहले से मौजूद टेक्स्ट बदलें', 'PDF में चुना हुआ शब्द बदलें']],
  ['bn', 1920, ['PDF-এর মূল লেখা বদলান', 'PDF-এ নির্বাচিত শব্দ বদলান']],
  ['ta', 1440, ['PDF-இல் ஏற்கனவே உள்ள உரையை மாற்றவும்', 'PDF-இல் தேர்ந்தெடுத்த சொல்லை மாற்றவும்']],
  ['ur', 1920, ['PDF میں پہلے سے موجود متن بدلیں', 'PDF میں منتخب لفظ تبدیل کریں']],
  ['en', 1440, ['edit existing PDF text', 'replace selected text in a PDF']],
  ['zh', 1920, ['编辑 PDF 原有文字', '替换 PDF 中选中的文字']],
  ['zh-hant', 1440, ['編輯 PDF 現有文字', '修改 PDF 裡選取的文字']],
  ['fa', 1920, ['ویرایش متن موجود در PDF', 'تغییر کلمه انتخاب‌شده در PDF']],
  ['he', 1440, ['עריכת טקסט קיים בקובץ PDF', 'החלפת מילה מסומנת ב-PDF']],
  ['sw', 1920, ['Hariri maandishi yaliyopo kwenye PDF', 'badilisha neno ulilochagua kwenye PDF']],
]) test('opens original PDF text editing from local queries in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width, height: 960 });
  const { base, dir, tag } = webLocales.find(({ id }) => id === locale);
  const { messages, tools } = locale === base ? baseToolCopy(locale) :
    JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const t = (key) => messages[key] ?? (locale === 'zh' ? simplifiedChineseLabels[key] : key);
  const outside = unexpectedPdfRequests(page, baseURL);

  await page.goto(toolHref(null, locale));
  const search = page.getByRole('searchbox', { name: t('Search tools'), exact: true });
  const route = toolHref('edit-pdf-text', locale);
  for (const query of queries) {
    await search.fill(query);
    await expect(page.locator('.home-tool-results').getByRole('link').first()).toHaveAttribute('href', route, { timeout: 7000 });
  }
  await search.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', tag);
  await expect(page.locator('html')).toHaveAttribute('dir', dir);
  const guide = page.locator('.tool-landing');
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText(tools['edit-pdf-text'][0]);
  if (locale === 'sw') {
    const instruction = tools['edit-pdf-text'][3].replace('{text}', t('Replacement text'))
      .replace('{replace}', t('Replace this match')).replace('{confirm}', t('Confirm replacement'))
      .replace('{download}', t('Download PDF'));
    await expect(guide.locator('.tool-instructions li').last()).toHaveText(instruction);
  }
  expect(await guide.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const source = Buffer.from(await originalTextPdf());
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({
    name: 'Service notice.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const editor = page.getByRole('region', { name: t('PDF editor'), exact: true });
  const panel = page.getByRole('region', { name: t('Replace text on the page'), exact: true });
  const find = panel.getByRole('textbox', { name: t('Find original text'), exact: true });
  await expect(find).toBeVisible({ timeout: 25_000 });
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
    }
    await input.press('Enter');
    await expect(finder).toHaveCount(0);
    await expect(find).toBeVisible({ timeout: 25_000 });
  }

  const action = t('Edit text');
  await findAction(page, action + ' ' + t('Opens editor'));
  await findAction(editor, action);
  await find.fill(original);
  await button(panel, t('Find')).click();
  const pageNumber = new Intl.NumberFormat(locale).format(1);
  await button(panel, t('Page {page}').replace('{page}', pageNumber) + ' · ' + original).click();
  const wording = panel.getByRole('textbox', { name: t('Replacement text'), exact: true });
  await expect(wording).toHaveValue(original);
  await wording.fill(replacement);
  await button(panel, t('Replace this match')).click();
  const review = page.getByRole('dialog', { name: t('Preview changes to original text'), exact: true });
  await expect(review).toHaveCSS('direction', dir);
  const confirm = button(review, t('Confirm replacement'));
  await expect(confirm).toBeEnabled({ timeout: 25_000 });
  expect(await review.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await review.screenshot({ path: proof.outputPath(locale + '-original-text-preview.png') });
  await confirm.click();
  await expect(review).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent('download'), button(editor, t('Download PDF')).click()]);
  const bytes = await readFile(await download.path());
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const text = await (await pdf.getPage(1)).getTextContent();
    expect(text.items.map(({ str }) => str).join(' ')).toContain(replacement);
    expect(text.items.map(({ str }) => str).join(' ')).not.toContain(original);
  } finally { await task.destroy(); }
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await Promise.all([
      writeFile(proof.outputPath(locale + '-original-text-source.pdf'), source),
      writeFile(proof.outputPath(locale + '-original-text-saved.pdf'), bytes),
    ]);
  }
});
