import { expect, test } from '@playwright/test';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block', viewport: { width: 1024, height: 768 } });

const stage = page => page.locator('.latex-stage');
const zoom = page => page.locator('.latex-preview-zoom select');
const field = page => page.locator('.latex-inline-edit textarea');
const printed = (page, text) => stage(page).locator('.latex-paper .textLayer span:not(.markedContent)').filter({ hasText: text }).first();

async function clickPrintedWord(page, word) {
  const run = printed(page, word);
  await run.scrollIntoViewIfNeeded();
  const { x, y } = await run.evaluate((span, word) => {
    const start = span.textContent.indexOf(word);
    const range = document.createRange();
    range.setStart(span.firstChild, start);
    range.setEnd(span.firstChild, start + word.length);
    const box = range.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, word);
  await page.mouse.click(x, y);
}

test('edits both sides of inline math without changing the formula', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const source = page.locator('.cm-content');
  const sentence = 'Counts peaked on warm evenings, with a mean of $\\bar{x}=42.5$ birds.';
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\begin{document}', '\\section{Results}', sentence, '',
    'Rain lowered the counts on two evenings.', '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  await expect(printed(page, 'warm')).toBeVisible({ timeout: 85_000 });
  await expect(page.locator('.latex-edit-discovery')).toBeVisible();
  const edit = page.locator('.latex-preview-actions > .latex-preview-edit');
  await expect(edit).toHaveAccessibleName('Edit PDF text');
  await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  await clickPrintedWord(page, 'warm');
  await expect(field(page)).toHaveValue('Counts peaked on warm evenings, with a mean of');
  await field(page).fill('Counts peaked on cool evenings, with a mean of');
  await field(page).press('ControlOrMeta+Enter');
  await expect(source).toContainText(sentence.replace('warm', 'cool'));
  await expect(printed(page, 'cool')).toBeVisible({ timeout: 85_000 });
  await expect(page.locator('.latex-edit-discovery')).toBeHidden();
  await clickPrintedWord(page, 'birds');
  await expect(field(page)).toHaveValue('birds.');
  await field(page).press('Escape');
});

test('returns to the same horizontal position after dismissing a floating edit', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await zoom(page).selectOption('150');
  const title = printed(page, 'Quick Start');
  await expect(title).toBeVisible();
  const position = () => stage(page).evaluate(element => element.scrollLeft);
  await stage(page).evaluate(element => { element.scrollLeft = 160; });
  await expect.poll(position).toBe(160);
  await title.click();
  await expect(field(page)).toBeVisible();
  await stage(page).evaluate(element => { element.scrollLeft = 315; });
  await field(page).press('Escape');
  await expect.poll(position).toBe(160);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('[data-editor-tour-tab=pdf]').click();
  await expect(zoom(page)).toHaveValue('width');
  await expect.poll(position).toBe(0);
});

test.describe('phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });
  test('keeps source and actions in view and starts with the full PDF width', async ({ page, baseURL }) => {
    await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
    const editor = page.locator('.cm-editor');
    await expect(editor).toBeVisible();
    const { y, height } = await editor.boundingBox();
    expect(y).toBeLessThan(220);
    expect(height).toBeGreaterThan(450);
    await page.locator('[data-editor-tour-tab=pdf]').click();
    await expect(page.locator('.latex-preview-actions > .latex-preview-edit')).toBeVisible();
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 812 });
      await expect(zoom(page)).toHaveValue('width');
      await expect(stage(page).locator('.latex-paper[data-rendered=true]').first()).toBeVisible();
      await expect.poll(() => stage(page).evaluate(element => {
        const sheet = element.querySelector('.latex-paper').getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return element.scrollLeft === 0 && sheet.left >= bounds.left && sheet.right <= bounds.right;
      })).toBe(true);
      await expect.poll(() => page.locator('.latex-topbar, .latex-preview-tools').evaluateAll(items =>
        items.every(item => item.scrollWidth <= item.clientWidth + 1))).toBe(true);
      await expect.poll(() => page.locator('.latex-preview-actions > button').evaluateAll(buttons => {
        const middle = buttons.map(button => button.offsetTop + button.offsetHeight / 2);
        return Math.max(...middle) - Math.min(...middle);
      })).toBeLessThanOrEqual(1);
    }
    await zoom(page).selectOption('100');
    await expect(zoom(page)).toHaveValue('100');
  });
});
