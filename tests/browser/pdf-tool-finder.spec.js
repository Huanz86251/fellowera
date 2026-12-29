import { expectCandidateKeys } from './composition-keys.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { bookmarkedPdf, editablePdf } from '../pdf-fixture.mjs';
import { signatureFixtures } from '../pdf-certificate-fixture.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const finder = (page, name = 'Find a PDF tool') => page.getByRole('dialog', { name, exact: true });
const search = (dialog) => dialog.getByRole('combobox');
const option = (dialog, name) => dialog.getByRole('option', { name });
const sample = () => readFile(new URL('reviewed.pdf', signatureFixtures));

async function openPdf(page, name, bytes) {
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.getByRole('heading', { name: name.replace(/\.pdf$/u, ''), exact: true, level: 1 })).toBeVisible();
}

for (const [locale, query] of [
  ['ja', 'しおりで分割'], ['es-ar', 'dividir PDF por marcadores'], ['ar', 'تقسيم PDF حسب الإشارات المرجعية'],
]) test(`finds the bookmark splitting workflow from a localized task phrase in ${locale}`, async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const mode = messages['By top-level bookmarks'];
  await page.goto('./pdf-viewer-' + locale + '.html');
  await openPdf(page, 'Chapter review.pdf', await bookmarkedPdf());
  await page.keyboard.press('Control+/');
  const tools = finder(page, messages['Find a PDF tool']);
  const input = search(tools);
  const splitAction = tools.locator('[role=option][id$="-split-pages"]');
  await expect(input).toBeFocused();
  await input.fill(mode);
  await expect(splitAction).toHaveAttribute('aria-selected', 'true');
  await input.fill(query);
  await expect(splitAction).toHaveAttribute('aria-selected', 'true');
  await expect(splitAction).toHaveAttribute('aria-disabled', 'false');
  await input.press('Enter');
  const dialog = page.getByRole('dialog', { name: messages['Split PDF'], exact: true });
  await expect(button(dialog, mode)).toHaveAttribute('aria-pressed', 'true');
  const preview = dialog.getByRole('region', { name: messages['Split preview'], exact: true });
  await expect(preview.getByRole('listitem')).toHaveCount(2);
  await expect(button(dialog, messages['Download ZIP'])).toBeEnabled();
});

test('opens the tool finder at first availability and on keyboards with a shifted slash', async ({ page }) => {
  // Send the real shortcut as soon as the reader or editor exposes an enabled button.
  await page.exposeFunction('openWhenReady', () => page.keyboard.press('Control+/'));
  await page.addInitScript(() => {
    const opened = new Set();
    new MutationObserver(() => {
      const trigger = document.querySelector('.pdf-find-tool:enabled');
      if (!trigger) return;
      const view = trigger.closest('.pdf-editor') ? 'editor' : 'reader';
      if (opened.has(view)) return;
      opened.add(view);
      void window.openWhenReady();
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
  });
  const session = await page.context().newCDPSession(page);
  async function shifted(key, code, windowsVirtualKeyCode) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await session.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers: 10 });
    }
  }
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Tools.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await editablePdf()),
  });
  const dialog = finder(page);
  const input = search(dialog);
  for (const editor of [false, true]) {
    if (editor) await button(page, 'Edit PDF').click();
    await expect(input).toBeFocused({ timeout: 15_000 });
    await page.keyboard.type('compress');
    await expect(input).toHaveValue('compress');
    await page.keyboard.press('Escape');
    await expect(button(page, 'Find PDF tools')).toBeFocused();
    await shifted('?', 'Slash', 191);
    await expect(dialog).toHaveCount(0);
    await shifted('/', 'Digit7', 55);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('compress');
    await page.keyboard.type('print');
    await expect(input).toHaveValue('print');
    await expect(input).toHaveAttribute('aria-activedescendant', /-print$/u);
    await page.keyboard.press('Meta+/');
    await expect(dialog).toHaveCount(0);
    await expect(button(page, 'Find PDF tools')).toBeFocused();
  }
  await session.detach();
});

test('uses keyboard tool search to verify signatures and retains the query for a second task', async ({ page }) => {
  const permissions = Promise.withResolvers();
  await page.route(/\/(?:assets\/Editor-[^/]+\.js|src\/pdf\/edit\/Editor\.jsx)(?:\?.*)?$/, async (route) => {
    await permissions.promise;
    await route.continue();
  });
  const dialog = finder(page);
  const input = search(dialog);
  try {
    await page.goto('./?lang=en');
    await openPdf(page, 'Dispatch review.pdf', await sample());
    await page.keyboard.press('Control+/');
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-activedescendant', /-word-export$/);
  } finally { permissions.resolve(); }
  await expect(dialog.locator('[role=option][id$="-edit"]')).toHaveAttribute('aria-disabled', 'false');
  await expect(input).toHaveAttribute('aria-activedescendant', /-word-export$/);
  await input.press('ArrowDown');
  await expect(input).toHaveAttribute('aria-activedescendant', /-table-extract$/);
  await input.fill('who signed this PDF');
  await expect(option(dialog, 'Verify PDF signatures')).toHaveAttribute('aria-selected', 'true');
  await input.press('Enter');
  const verify = page.getByRole('dialog', { name: 'Verify PDF signatures' });
  await expect(verify.getByText('Signed content verified')).toHaveCount(2);
  await button(verify, 'Close dialog').click();

  await button(page, 'Find PDF tools').click();
  await expect(input).toHaveValue('who signed this PDF');
  await button(dialog, 'Export & share').click();
  await expect(dialog.getByRole('status')).toHaveText('No matching tools');
  const widen = button(dialog, 'Search all tools');
  await expect(widen).toBeVisible();
  await widen.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('who signed this PDF');
  await expect(option(dialog, 'Verify PDF signatures')).toBeVisible();

  const exports = button(dialog, 'Export & share');
  await exports.click();
  await input.fill('this PDF is too big');
  await expect(exports).toHaveAttribute('aria-pressed', 'true');
  await expect(option(dialog, 'Compress PDF')).toBeVisible();
  await input.fill('turn this PDF into Word');
  await expect(option(dialog, 'PDF to Word')).toHaveAttribute('aria-selected', 'true');
  await input.press('Enter');
  const word = page.getByRole('dialog', { name: 'PDF to Word' });
  await expect(word.getByLabel('Pages to convert')).toBeVisible();
  await button(word, 'Close dialog').click();

  await page.keyboard.press('Control+/');
  await expect(exports).toHaveAttribute('aria-pressed', 'true');
  await expect(input).toHaveValue('turn this PDF into Word');
  await input.fill('find text');
  await expect(dialog.getByRole('status')).toHaveText('No matching tools');
  await widen.click();
  await input.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Find PDF text' })).toBeFocused();
});

test('moves a tool query into the active PDF text search by shortcut or button', async ({ page }) => {
  await page.goto('./?lang=en');
  await openPdf(page, 'Project.pdf', await editablePdf());
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(page.locator('.edit-sheet[aria-busy=false]')).toBeVisible({ timeout: 20000 });
    }
    const dialog = finder(page);
    const input = search(dialog);
    const bar = page.locator(editor ? '.edit-content-find' : '.search-form');
    const field = bar.getByRole('textbox', { name: 'Find PDF text' });
    const position = page.locator(editor ? '.edit-content-find [role=status]' : '.pdf-find-position');
    const hit = page.locator(editor ? '.edit-find-hit polygon' : '.pdf-find-hit').first();
    async function check(term) {
      await expect(dialog).toBeHidden();
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(term);
      await expect(position).toHaveText(editor ? '1 / 1' : 'Match 1 of 1');
      await expect(hit).toBeInViewport();
    }
    await page.keyboard.press('Control+/');
    await input.fill('Original project label');
    await expect(dialog.getByRole('status')).toHaveText('No matching tools');
    await input.press('Enter');
    await expect(input).toBeFocused();
    await expectCandidateKeys(input, { key: 'f', ctrlKey: true });
    await expect(input).toBeFocused();
    await input.press('Control+f');
    await check('Original project label');

    await button(bar, 'Match case').click();
    await page.keyboard.press('Control+/');
    await expect(input).toHaveValue('Original project label');
    await input.fill('page');
    await expect(dialog.getByRole('option').first()).toBeVisible();
    await button(dialog, 'Find text in PDF').click();
    await check('page');
    await expect(button(bar, 'Match case')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+/');
    await input.fill('');
    await input.press('Meta+f');
    await check('page');
  }
});

test('explains both text replacement scopes while keeping the search order', async ({ page }) => {
  await page.goto('./pdf-editor-en.html');
  await openPdf(page, 'Text replacements.pdf', await editablePdf());
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Find PDF tools').click();
  const dialog = finder(page);
  const input = search(dialog);
  await input.fill('replace text');
  await expect(dialog.getByRole('option')).toHaveCount(2);
  await expect(option(dialog, 'Edit text')).toHaveAccessibleDescription('Preview a change to selected original text');
  await expect(option(dialog, 'Find and replace across pages')).toHaveAccessibleDescription('Choose and preview matches across pages');
  await expect(option(dialog, 'Edit text')).toHaveAttribute('aria-selected', 'true');
  await input.press('ArrowDown');
  await expect(option(dialog, 'Find and replace across pages')).toHaveAttribute('aria-selected', 'true');
  await input.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Find and replace across pages', exact: true })).toBeVisible();
});

for (const [locale, query, action, title] of [
  ['fr', 'supprimer les pages en double d’un PDF', 'duplicate-pages', 'Find repeated PDF pages'],
  ['ja', 'スキャンしたPDFから白紙ページを削除', 'blank-pages', 'Find blank PDF pages'],
  ['pt-br', 'Converter tabelas de PDF em planilhas do Excel', 'table-extract', 'PDF to Excel'],
]) test(`opens ${action} from its localized guide phrase in both PDF workspaces`, async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  const bytes = await editablePdf();
  for (const workspace of ['viewer', 'editor']) {
    await page.goto(`./pdf-${workspace}-${locale}.html`);
    await openPdf(page, 'Page review.pdf', bytes);
    await button(page, messages['Find PDF tools']).click();
    const tools = finder(page, messages['Find a PDF tool']);
    const input = search(tools);
    const result = tools.locator(`[role=option][id$="-${action}"]`);
    await input.fill(query);
    await expect(result).toHaveAttribute('aria-selected', 'true');
    await expect(result).toHaveAttribute('aria-disabled', 'false');
    await input.press('Enter');
    await expect(page.getByRole('dialog', { name: messages[title], exact: true })).toBeVisible();
  }
});

test.describe('touch tool search', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('keeps both localized replacement details readable at 320 pixels', async ({ page }) => {
    const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('./pdf-editor-ar.html');
    await openPdf(page, 'Text replacements.pdf', await editablePdf());
    const editor = page.locator('.pdf-editor');
    await button(editor, messages['Find PDF tools']).tap();
    const dialog = finder(page, messages['Find a PDF tool']);
    await search(dialog).fill('استبدال');
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    for (const [name, detail] of [
      ['Edit text', 'Preview a change to selected original text'],
      ['Find and replace across pages', 'Choose and preview matches across pages'],
    ]) {
      const row = option(dialog, messages[name]);
      await expect(row).toHaveAccessibleDescription(messages[detail]);
      await expect(row.getByText(messages[detail], { exact: true })).toBeVisible();
      const fits = await row.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const text = element.querySelector('.tool-finder-name').getBoundingClientRect();
        return text.left >= bounds.left && text.right <= bounds.right && text.bottom <= bounds.bottom;
      });
      expect(fits).toBe(true);
    }
  });

  test('finds PDF extraction from its Arabic download action', async ({ page }) => {
    const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
    const downloadLabel = messages['Download selected pages'];
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto('./pdf-viewer-ar.html');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, messages['Choose PDF']).tap()]);
    await picker.setFiles({ name: 'Pages for review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await editablePdf()) });
    await button(page, messages['Find PDF tools']).tap();
    const dialog = finder(page, messages['Find a PDF tool']);
    const input = search(dialog);
    await input.fill(downloadLabel);
    await expect(option(dialog, messages['Extract pages'])).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');
    const extract = page.getByRole('dialog', { name: messages['Extract page range'], exact: true });
    await expect(button(extract, downloadLabel)).toBeVisible();
  });

  test('keeps wrapped task descriptions inside their own rows at 320 pixels', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('./?lang=en');
    await openPdf(page, 'Narrow tool list.pdf', await editablePdf());
    await button(page, 'Find PDF tools').tap();
    const dialog = finder(page);
    for (const name of ['Organize pages', 'Add text', 'Place a visible signature']) {
      const row = option(dialog, name);
      await expect(row).toBeVisible();
      const bounds = await row.evaluate((element) => ({
        row: element.getBoundingClientRect().bottom,
        text: element.querySelector('.tool-finder-name').getBoundingClientRect().bottom,
      }));
      expect(bounds.text).toBeLessThanOrEqual(bounds.row);
    }
  });

  test('fits PDF tool controls in a 320-pixel dialog and keeps them reachable by touch', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('./?lang=zh');
    await openPdf(page, '书签示例.pdf', await bookmarkedPdf());
    const tools = button(page, '查找 PDF 工具');
    await tools.tap();
    const dialog = finder(page, '查找 PDF 工具');
    const input = search(dialog);
    await input.fill('目录');
    await expect(option(dialog, '查看目录')).toBeVisible();
    const layout = await dialog.evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      const buttons = Array.from(panel.querySelectorAll('button'), (control) => {
        const { left, top, right, width, height } = control.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return { control: (control.getAttribute('aria-label') || control.innerText) + ' (' + width + ' × ' + height + ')',
          inside: left >= bounds.left && right <= bounds.right, touchSize: width >= 44 && height >= 44,
          reachable: control.contains(hit) };
      });
      return { overflow: panel.scrollWidth - panel.clientWidth, buttons };
    });
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.buttons).toHaveLength(9);
    for (const { control, ...target } of layout.buttons) expect(target, control).toEqual({ inside: true, touchSize: true, reachable: true });
    await button(dialog, '清除工具搜索').tap();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await button(dialog, '导出与分享').tap();
    await expect(button(dialog, '导出与分享')).toHaveAttribute('aria-pressed', 'true');
    await button(dialog, '关闭窗口').tap();
    await expect(dialog).toBeHidden();
    await expect(tools).toBeFocused();
  });

  test('finds the existing outline, document search and native print from short Chinese queries', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('./?lang=zh');
    await openPdf(page, '书签示例.pdf', await bookmarkedPdf());
    const tools = button(page, '查找 PDF 工具');
    await tools.tap();
    const dialog = finder(page, '查找 PDF 工具');
    const input = search(dialog);
    for (const [query, name] of new Map([
      ['打印', '打印 PDF'], ['生成目录', '生成目录页'], ['打印目录', '生成目录页'],
      ['书签', '查看目录'], ['目录', '查看目录'],
    ])) {
      await input.fill(query);
      await expect(dialog.getByRole('option').first()).toHaveAccessibleName(name);
      await expect(option(dialog, name)).toHaveAttribute('aria-selected', 'true');
    }
    await input.press('Enter');
    await expect(page.getByRole('searchbox', { name: '搜索书签' })).toBeVisible();
    await button(page.getByRole('group', { name: '工作区面板' }), '文档').tap();
    await tools.tap();
    await input.fill('搜索正文');
    await expect(option(dialog, '查找 PDF 内容')).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');
    await expect(page.getByRole('textbox', { name: '搜索 PDF 文字' })).toBeFocused();
  });

  test('rearranges PDF pages from a Chinese task and downloads the reordered file', async ({ page }, evidence) => {
    await page.goto('./?lang=zh');
    const source = await editablePdf();
    await openPdf(page, '工作单.pdf', source);
    await button(page, '查找 PDF 工具').tap();
    const dialog = finder(page, '查找 PDF 工具');
    const readingGroup = button(dialog, '阅读与整理');
    await readingGroup.tap();
    await search(dialog).fill('这页是倒着的');
    await expect(readingGroup).toHaveAttribute('aria-pressed', 'true');
    const organize = option(dialog, /^整理页面/);
    await expect(organize).toBeVisible();
    await expect(organize).toHaveAccessibleDescription(/移动、旋转、插入或删除页面/u);
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('tools-chinese-mobile.png') });
    await option(dialog, /^整理页面/).tap();
    const overview = page.getByRole('dialog', { name: '页面总览' });
    await expect(overview).toBeVisible();
    const first = button(overview, '第 1 页');
    const second = button(overview, '第 2 页');
    const multiple = button(overview, '多选页面');
    await second.tap();
    await expect(first).toHaveAttribute('aria-pressed', 'false');
    await multiple.tap();
    await expect(multiple).toHaveAttribute('aria-pressed', 'true');
    await first.tap();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(overview.locator('.page-organizer-selection-status small')).toHaveText('1-2');
    await multiple.tap();
    await expect(multiple).toHaveAttribute('aria-pressed', 'false');
    await button(overview, '更多页面操作').tap();
    await button(overview, '偶数页').tap();
    await button(overview, '移动页面').tap();
    const move = page.getByRole('dialog', { name: '移动所选页面', exact: true });
    await move.getByLabel('移到第几页').fill('1');
    await button(move, '移动所选').tap();
    await expect(button(overview, '第 1 页')).toHaveAttribute('aria-pressed', 'true');
    await button(overview, '返回编辑').tap();
    const tools = button(page.getByRole('region', { name: 'PDF 编辑器' }), '查找 PDF 工具');
    await expect(tools.getByText('工具', { exact: true })).toBeVisible();
    await tools.tap();
    await expect(search(dialog)).toBeFocused();
    await expect(search(dialog)).toHaveValue('这页是倒着的');
    await expect(readingGroup).toHaveAttribute('aria-pressed', 'true');
    await search(dialog).press('Escape');
    await expect(tools).toBeFocused();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, '下载 PDF').tap()]);
    const bytes = await readFile(await download.path());
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    try {
      const pdf = await task.promise;
      expect(pdf.numPages).toBe(2);
      const first = await (await pdf.getPage(1)).getTextContent();
      const second = await (await pdf.getPage(2)).getTextContent();
      expect(first.items.some(({ str }) => str === 'Second page')).toBe(true);
      expect(second.items.some(({ str }) => str === 'Keep this line')).toBe(true);
    } finally { await task.destroy(); }
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('original-order.pdf'), source);
      await writeFile(evidence.outputPath('ordered-from-finder.pdf'), bytes);
    }
  });
});

test('opens a requested editor tool and verifies the original without discarding a working edit', async ({ page }) => {
  await page.goto('./?lang=en');
  await openPdf(page, 'Local approval.pdf', await sample());
  await expect(page.getByText('Signed PDF · Add comments and save a new revision')).toBeVisible({ timeout: 20_000 });
  await button(page, 'Find PDF tools').click();
  const dialog = finder(page);
  await search(dialog).fill('add a comment');
  await search(dialog).press('Enter');
  const editor = page.getByRole('region', { name: 'PDF editor' });
  const review = editor.getByRole('region', { name: 'PDF review' });
  const note = 'A note held in the working copy';
  await button(review, 'Add sticky note').click();
  await editor.locator('.edit-sheet').click({ position: { x: 185, y: 90 } });
  await review.getByLabel('Note text').fill(note);
  await button(review, 'Save note').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();

  await button(editor, 'Find PDF tools').click();
  const input = search(dialog);
  await expect(input).toHaveValue('add a comment');
  await input.fill('verify signatures');
  await expect(option(dialog, 'Verify original PDF signatures')).toBeVisible();
  await input.press('Enter');
  const verify = page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true });
  await expect(verify.getByText('Signed content verified')).toHaveCount(2);
  await button(verify, 'Close dialog').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText(note);

  await page.keyboard.press('Control+/');
  await input.fill('compress');
  await expect(option(dialog, /^Compress PDF/)).toHaveAttribute('aria-disabled', 'true');
  await expect(dialog.getByText('This tool would rewrite the signed PDF')).toBeVisible();
  await input.press('Enter');
  await expect(dialog).toBeVisible();
  await input.press('Escape');
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
});

test('finds conversion of the current unsaved editing copy', async ({ page }) => {
  await page.goto('./?lang=en');
  await openPdf(page, 'Working notes.pdf', await editablePdf());
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Add text').click();
  const note = 'Keep this new text in the converted document';
  await editor.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill(note);
  await button(editor, 'Place in the middle').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await page.keyboard.press('Control+/');
  const input = search(finder(page));
  await input.fill('docx');
  await input.press('Enter');
  const word = page.getByRole('dialog', { name: 'PDF to Word', exact: true });
  await button(word, 'Convert and preview').click();
  await expect(word.getByText(note, { exact: true })).toBeVisible();
});

test('keeps the requested JPEG format from the French PDF finder and downloads a JPEG', async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/fr.json', import.meta.url), 'utf8'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./fr.html');
  const top = page.locator('.discovery-tool-menu').first();
  await top.locator('summary').press('Enter');
  await page.keyboard.press('Tab');
  await expect(top.getByRole('link', { name: messages['PDF Editor'], exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/pdf-editor-fr\.html$/u);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-landing'), messages['Choose PDF']).press('Enter')]);
  await picker.setFiles({ name: 'Package 017.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await editablePdf()) });
  const editor = page.locator('.pdf-editor');
  await expect(button(editor, messages['Find PDF tools'])).toBeEnabled();
  const images = finder(page, messages['PDF to images']);
  const format = images.getByRole('combobox', { name: messages['Image format'], exact: true });
  async function searchImages(query) {
    await page.keyboard.press('Control+/');
    const tools = finder(page, messages['Find a PDF tool']);
    await search(tools).fill(query);
    await expect(option(tools, messages['PDF to images'])).toHaveAttribute('aria-selected', 'true');
    await search(tools).press('Enter');
  }
  await searchImages('JPG');
  await expect(format).toHaveValue('jpg');
  const download = button(images, messages['Download previewed page']);
  await expect(download).toBeEnabled();
  const [image] = await Promise.all([page.waitForEvent('download'), download.press('Enter')]);
  expect(image.suggestedFilename()).toMatch(/\.jpg$/u);
  expect((await readFile(await image.path())).subarray(0, 3).toString('hex')).toBe('ffd8ff');
  await page.keyboard.press('Escape');
  await button(editor, messages['Back to reading']).press('Enter');
  await expect(editor).toBeHidden();
  await expect(button(page, messages['Find PDF tools'])).toBeEnabled();
  await searchImages('JPEG');
  await expect(format).toHaveValue('jpg');
  await page.keyboard.press('Escape');
  await searchImages(messages['PDF to images']);
  await expect(format).toHaveValue('png');
});

test('explains a locked conversion without running another tool on Enter', async ({ page }) => {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Restricted.pdf', mimeType: 'application/pdf',
    buffer: await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url)) });
  const unlock = page.getByRole('dialog', { name: 'Unlock PDF' });
  await unlock.getByLabel('PDF password').fill('synthetic-fixture-reader');
  await button(unlock, 'Unlock').click();
  await button(page, 'Find PDF tools').click();
  const dialog = finder(page);
  const input = search(dialog);
  await input.fill('convert to word');
  await expect(option(dialog, /^PDF to Word/)).toHaveAttribute('aria-disabled', 'true');
  await expect(dialog.getByText('Restricted by this PDF’s permissions')).toBeVisible();
  await input.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'PDF to Word' })).toHaveCount(0);
  await input.press('Escape');
  await expect(button(page, 'Find PDF tools')).toBeFocused();
});

test('retries the compiled editor and opens the original task on the current page', async ({ page }) => {
  const asset = /\/assets\/Editor-[\w-]+\.js(?:\?|$)/;
  let ready = false;
  const requests = [];
  await page.route(asset, (route) => {
    requests.push(new URL(route.request().url()));
    return ready ? route.continue() : route.abort('connectionrefused');
  });
  await page.goto('./?lang=en');
  await openPdf(page, 'Second page control.pdf', await editablePdf());
  await button(page, 'Next PDF page').click();
  await button(page, 'Find PDF tools').click();
  const input = search(finder(page));
  await input.fill('rearrange pages');
  await input.press('Enter');
  const retry = button(page, 'Retry opening editor');
  await expect(retry).toBeVisible();
  await expect(button(page, 'Open page jump')).toHaveAttribute('data-page-count', '2 / 2');
  ready = true;
  await retry.click();
  const overview = page.getByRole('dialog', { name: 'Page overview' });
  await expect(button(overview, 'Page 2')).toHaveAttribute('aria-pressed', 'true');
  expect(requests.some((request) => request.searchParams.has('strata-retry'))).toBe(true);
});

test('routes common requests from the reader and editor, with a visible compression command and distinct cleanup tools', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('./?lang=en');
  await openPdf(page, 'Draft.pdf', await editablePdf());
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(page.locator('.pdf-compress-action > span')).toBeVisible();
      await expect(page.locator('.pdf-compress-action > span')).toHaveText('Compress');
    }
    await button(page, 'Find PDF tools').click();
    const dialog = finder(page);
    const input = search(dialog);
    for (const [query, target] of [
      ['rotate', 'rotate-pages'], ['remove pages', 'delete-pages'], ['image to pdf', 'photo-pdf'],
      ['pdf合并', 'merge-pdf'], ['pdf对比', 'compare'], ['pdf压缩', 'compress'], ['encrypt PDF', 'protection'],
    ]) {
      await input.fill(query);
      await expect(dialog.getByRole('option').first()).toHaveAttribute('id', new RegExp('-' + target + '$'));
    }
    await input.fill('去密码');
    const unavailable = dialog.getByRole('option').first();
    await expect(unavailable).toContainText('This PDF has no password.');
    await expect(unavailable).toHaveAttribute('aria-disabled', 'true');
    await input.press('Enter');
    await expect(input).toBeFocused();
    await input.fill('unknown task name');
    await button(dialog, 'Search all tools').click();
    await expect(input).toHaveValue('');
    await expect(dialog.getByRole('option').first()).toBeVisible();
    await input.press('Escape');
  }
  const toolbar = page.locator('.edit-tools-bar');
  await button(toolbar, 'Editing tools').click();
  await expect(button(toolbar, 'Add or edit PDF watermarks')).toBeVisible();
  await expect(button(toolbar, 'Remove watermarks and clean up')).toBeVisible();
  await button(toolbar, 'Compress PDF').click();
  await expect(page.getByRole('dialog', { name: 'Compress PDF', exact: true })).toBeVisible();
});

test('keeps the first PDF open when the Japanese workspace finishes loading', async ({ page }) => {
  test.setTimeout(90_000);
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8'));
  await page.goto('./pdf-editor-ja.html');
  await page.getByLabel(messages['Choose PDF'], { exact: true }).setInputFiles({
    name: 'First document.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await editablePdf()),
  });
  const toolbar = page.locator('.edit-tools-bar');
  await expect(toolbar).toBeVisible({ timeout: 45_000 });
  await button(toolbar, messages['Editing tools']).click();
  await expect(button(toolbar, messages['Remove watermarks and clean up'])).toBeVisible();
  await button(toolbar, messages['Compress PDF']).click();
  await expect(page.getByRole('dialog', { name: messages['Compress PDF'], exact: true })).toBeVisible();
});
