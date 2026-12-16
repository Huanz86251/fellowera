import { expect, test } from '@playwright/test';
import { editPdfTextAction, sourceToolbarAction } from './start-project.mjs';

const stage = (page) => page.locator('.latex-stage');
const source = (page) => page.locator('.cm-content');
const paper = (page) => stage(page).locator('.latex-paper[data-page="1"]');
const textItems = (page) => paper(page).locator('.textLayer span:not(.markedContent)');

function bounds(locator) {
  return locator.evaluate((element) => {
    const { top, left, width, height } = element.getBoundingClientRect();
    return { top, left, width, height, scroll: element.scrollTop };
  });
}

function pointerReaches(locator) {
  return locator.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
}

async function clickWord(page, item, word) {
  await item.scrollIntoViewIfNeeded();
  const hit = await item.evaluate((element, word) => {
    const doc = element.ownerDocument;
    const offset = element.textContent.indexOf(word) + 2;
    const range = doc.createRange();
    range.setStart(element.firstChild, offset);
    range.collapse(true);
    const { left, top, height } = range.getBoundingClientRect();
    const x = left + 0.25, y = top + height / 2;
    const chosen = doc.caretPositionFromPoint?.(x, y);
    return { x, y, valid: chosen?.offsetNode === element.firstChild && chosen.offset === offset };
  }, word);
  expect(hit.valid).toBe(true);
  await page.mouse.click(hit.x, hit.y);
}

test.use({ serviceWorkers: 'block' });

for (const locale of ['en', 'zh']) {
  test(`edits verified citation-adjacent prose and keeps compile controls in place in ${locale}`, async ({ page, baseURL }) => {
    const label = (english, chinese) => locale === 'zh' ? chinese : english;
    const button = (english, chinese) => page.getByRole('button', { name: label(english, chinese), exact: true });
    const status = page.locator('.latex-preview-footer [role=status]');
    const buildDone = locale === 'zh' ? /编译完成|编译成功/u : /Compiled ·/u;
    const edited = 'Describe the revised premise and see';
    await page.goto(new URL('latex/?lang=' + locale, baseURL).href);
    const gallery = page.locator('dialog.latex-template-dialog');
    await gallery.locator('.latex-template-card').filter({ has: page.locator('input[value="paper"]') }).click();
    await gallery.locator('button[type="submit"]').click();
    await expect(gallery).toBeHidden();
    await expect(source(page)).toContainText('Research manuscript');
    await page.evaluate(() => document.fonts.ready);

    let finishRuntime;
    const release = new Promise((resolve) => { finishRuntime = resolve; });
    await page.route('**/wasm/busytex.wasm', async (route) => {
      await release;
      await route.continue();
    });
    const initial = await bounds(stage(page));
    try {
      await button('Compile', '编译').click();
      const progress = page.locator('.latex-compile-progress');
      await expect(progress.getByRole('progressbar')).toBeVisible();
      await expect(progress.getByRole('status')).toContainText(locale === 'zh' ? /本机|运行时|TeX/u : /local compiler|runtime|TeX/u);
      expect(await bounds(stage(page))).toEqual(initial);
      expect(await pointerReaches(button('Stop', '停止'))).toBe(true);
      expect(await pointerReaches(button('Zoom in PDF', '放大 PDF'))).toBe(true);
    } finally { finishRuntime(); }

    await expect(status).toHaveText(buildDone, { timeout: 85_000 });
    await expect(paper(page)).toHaveAttribute('data-rendered', 'true');
    await button('Select PDF text to locate source', '点选 PDF 定位源码').click();
    const paperBounds = await bounds(paper(page));
    const beforeHelp = await bounds(stage(page));
    await page.mouse.click(paperBounds.left + 18, paperBounds.top + 18);
    const guidance = page.getByRole('group', { name: label('PDF source location', 'PDF 源码位置'), exact: true });
    await expect(guidance).toBeVisible();
    expect(await bounds(stage(page))).toEqual(beforeHelp);
    await expect(button('Dismiss source guidance', '关闭源码提示')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(guidance).toHaveCount(0);
    await expect(stage(page)).toBeFocused();
    expect(await bounds(stage(page))).toEqual(beforeHelp);

    await (await editPdfTextAction(page)).click();
    await clickWord(page, textItems(page).filter({ hasText: 'Describe the problem' }).first(), 'problem');
    const editor = paper(page).locator('.latex-inline-edit textarea');
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('Describe the problem and the gap addressed by this study. For an example citation, see');
    await editor.fill(edited);
    const apply = button('Apply and recompile', '写回并重新编译');
    await apply.hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip.locator('kbd')).toHaveText('Ctrl+Enter');
    await expect(tooltip).toContainText(label('When editing in the PDF preview', '在 PDF 预览中编辑时'));
    await editor.press('Control+Enter');
    await expect(tooltip).toHaveCount(0);
    await expect(source(page)).toContainText(edited + ' \\cite{example}.');
    await expect(textItems(page).filter({ hasText: edited }).first()).toBeAttached({ timeout: 85_000 });
    await expect(textItems(page).filter({ hasText: /\[1\]/u }).first()).toBeAttached();

    await source(page).press('Control+Home');
    await source(page).press('ArrowDown');
    await (await sourceToolbarAction(page, 'view', label('Jump to PDF', '定位到 PDF'))).click();
    await expect(paper(page).locator('.latex-pdf-highlight').first()).toBeVisible();
    await source(page).press('End');
    await page.keyboard.insertText(' % preserve new compilation');
    await button('Compile', '编译').click();
    await expect(status).toHaveText(buildDone, { timeout: 85_000 });
    await expect(paper(page).locator('.latex-pdf-highlight')).toHaveCount(0);
  });
}
