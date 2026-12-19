import { expect, test } from '@playwright/test';
import { editPdfTextAction, openWithExample, quickStartTitle, sourceToolbarAction } from './start-project.mjs';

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

test('edits the guide title and practice sentence with a single click, then inserts at the passage', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const inline = paper(page).locator('.latex-inline-edit');
  const field = inline.locator('textarea');
  const title = textItems(page).filter({ hasText: quickStartTitle });
  const sentence = textItems(page).filter({ hasText: 'Change this sentence' });
  const action = name => inline.getByRole('button', { name, exact: true });
  await expect(title).toBeVisible();
  await textItems(page).filter({ hasText: 'Write your first sentence' }).click();
  await expect(field).toHaveValue('Write your first sentence');
  await sentence.click();
  await expect(field).toHaveValue('Change this sentence to describe your project.');
  await field.press('Escape');
  await title.dblclick();
  await expect(source(page)).toBeFocused();
  await expect(inline).toHaveCount(0);
  await clickWord(page, title, 'ra Quick');
  await page.keyboard.type(' PDF');
  await expect(field).toHaveValue('FellowEra PDF Quick Start');
  await expect(action('Bold')).toHaveAttribute('aria-pressed', 'true');
  await action('Bold').click();
  await action('Italic').click();
  await inline.getByRole('combobox').selectOption('20');
  await expect(field).toBeFocused();
  await action('Apply and recompile').click();
  await expect(source(page)).toContainText('FellowEra PDF Quick Start');
  await expect(textItems(page).filter({ hasText: 'PDF Quick' })).toBeVisible({ timeout: 85_000 });
  await textItems(page).filter({ hasText: 'PDF Quick' }).click();
  await expect(field).toHaveValue('FellowEra PDF Quick Start');
  await expect(action('Bold')).toHaveAttribute('aria-pressed', 'false');
  await expect(action('Italic')).toHaveAttribute('aria-pressed', 'true');
  await expect(inline.getByRole('combobox')).toHaveValue('20');
  await field.press('Escape');

  await clickWord(page, sentence, 'sentence');
  await expect(field).toBeFocused();
  await field.press('End');
  await page.keyboard.type(' Try this.');
  await field.evaluate(input => input.setSelectionRange(0, 6));
  await field.press('Control+b');
  await action('Apply and recompile').click();
  await expect(source(page)).toContainText('\\bfseries Change}');
  await expect(textItems(page).filter({ hasText: 'Try this.' })).toBeVisible({ timeout: 85_000 });
  await textItems(page).filter({ hasText: 'Try this.' }).click();
  await action('Insert content').click();
  await action('Insert 2 × 2 table').click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await expect(inline).toHaveCount(0);
});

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

test('edits literal runs beside printed math, references and footnotes without consuming their source', async ({ page, baseURL }) => {
  test.slow(); // Compile the starter, the manuscript and the edited manuscript.
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await expect(textItems(page).filter({ hasText: quickStartTitle })).toBeVisible({ timeout: 85_000 });
  const article = [
    '\\documentclass{article}', '\\begin{document}', '\\section{Results and limits}\\label{obs}',
    'Counts rose in early May with a mean of $\\bar{x}=42.5$ birds.',
    'The survey continued for six nights after heavy rain.', '',
    'See Section~\\ref{obs} for details.\\footnote{Late arrivals are counted separately.} Adults returned on days 1--10.',
    '\\end{document}',
  ].join('\n');
  await source(page).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(article);
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const printed = word => textItems(page).filter({ hasText: word }).first();
  await expect(printed('survey')).toBeVisible({ timeout: 85_000 });
  const field = paper(page).locator('.latex-inline-edit textarea');
  for (const [word, expected] of [
    ['early', 'Counts rose in early May with a mean of'],
    ['survey', 'The survey continued for six nights after heavy rain.'],
    ['details', 'for details.'],
    ['returned', 'Adults returned on days 1'],
  ]) {
    await clickWord(page, printed(word), word);
    await expect(field).toHaveValue(expected);
    expect(await field.evaluate(node => node.selectionStart)).toEqual(expected.indexOf(word) + 2);
    if (word !== 'returned') await field.press('Escape');
  }
  await field.fill('Adults arrived on days 1');
  await field.evaluate(node => node.setSelectionRange(7, 14));
  await field.press('Control+b');
  await field.press('Control+Enter');
  await expect(printed('arrived')).toBeVisible({ timeout: 85_000 });
  await expect(source(page)).toContainText('Section~\\ref{obs} for details.\\footnote{Late arrivals are counted separately.} Adults {\\bfseries arrived} on days 1--10.');
  await clickWord(page, printed('arrived'), 'arrived');
  await expect(field).toHaveValue('arrived');
  await expect(paper(page).getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(source(page)).toContainText('$\\bar{x}=42.5$');
});
