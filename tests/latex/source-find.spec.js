import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { openWithExample, sourceToolbarAction } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const editor = (page) => page.locator('.latex-source .cm-content');
const find = (page) => page.locator('.latex-source .cm-panels-top > .cm-search.latex-source-find');
const query = (panel) => panel.locator('textarea[main-field]');
const count = (panel) => panel.locator('.latex-find-count');
const button = (panel, name) => panel.getByRole('button', { name, exact: true });

async function open(page, baseURL, language, manuscript) {
  await openWithExample(page, new URL('latex/?lang=' + language, baseURL).href);
  if (manuscript === undefined) return;
  const field = editor(page);
  await field.press('Control+a');
  await page.keyboard.insertText(manuscript);
  await field.press('Control+Home');
}

const state = (field) => field.evaluate((content) => ({
  selection: document.getSelection().toString(),
  line: document.querySelector('.latex-editor-footer').innerText.split('\n')[0],
  scrollTop: content.closest('.cm-scroller').scrollTop,
}));

function placement(panel) {
  return panel.evaluate((element) => {
    const editor = element.closest('.cm-editor').getBoundingClientRect();
    const area = element.getBoundingClientRect();
    return { direction: getComputedStyle(element).direction, width: area.width,
      top: area.top - editor.top, left: area.left - editor.left, right: editor.right - area.right };
  });
}

test('finds a literal LaTeX command with a wrapping count and restores the original source selection', async ({ page, baseURL }, info) => {
  const originalText = 'Keep this original source selection.';
  const manuscript = [
    '\\documentclass{article}', '\\newcommand{\\river}{River}', '\\begin{document}', originalText,
    ...Array.from({ length: 72 }, (_, row) => 'Unrelated source row ' + row + '.'),
    '\\newcommand{\\stone}{Stone}', '\\end{document}',
  ].join('\n');
  await open(page, baseURL, 'en', manuscript);
  const field = editor(page);
  for (let step = 0; step < 3; step++) await field.press('ArrowDown');
  await field.press('Home');
  await field.press('Shift+End');
  await expect.poll(async () => (await state(field)).selection).toBe(originalText);
  const before = await state(field);

  await field.press('Control+f');
  const panel = find(page);
  const search = query(panel);
  await expect(panel).toHaveRole('search');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue(originalText);
  const layout = await placement(panel);
  expect(layout.width).toBeLessThanOrEqual(424);
  expect(layout.top).toBeLessThan(35);
  expect(layout.right).toBeLessThan(layout.left);

  await search.fill('\\newcommand');
  await expect(count(panel)).toHaveText(/^(?:2 matches|Match [12] of 2)$/u);
  const matches = [];
  for (let step = 0; step < 3; step++) {
    await search.press('Enter');
    const previous = matches.at(-1);
    let expected = /^Match [12] of 2$/u;
    if (previous) expected = previous === 'Match 1 of 2' ? 'Match 2 of 2' : 'Match 1 of 2';
    await expect(count(panel)).toHaveText(expected);
    await expect(field.locator('.cm-searchMatch-selected')).toHaveText('\\newcommand');
    matches.push(await count(panel).innerText());
  }
  expect(matches[1]).not.toBe(matches[0]);
  expect(matches[2]).toBe(matches[0]);
  await search.press('Shift+Enter');
  await expect(count(panel)).toHaveText(matches[1]);
  if (matches[1] === 'Match 1 of 2') await search.press('Enter');
  await expect(count(panel)).toHaveText('Match 2 of 2');
  await expect.poll(async () => (await state(field)).scrollTop).toBeGreaterThan(400);
  const during = await state(field);
  expect(during.line).not.toBe(before.line);

  await search.press('Escape');
  await expect(panel).toBeHidden();
  await expect(field).toBeFocused();
  await expect.poll(() => state(field)).toEqual(before);
  const restored = await state(field);
  const outside = page.getByRole('button', { name: 'New project', exact: true });
  expect(await outside.evaluate((element) => {
    element.focus();
    return element.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true,
      bubbles: true, cancelable: true }));
  })).toBe(true);
  await expect(panel).toBeHidden();
  await writeFile(info.outputPath('source-find-navigation.json'), JSON.stringify({ before, layout, matches, during, restored }, null, 2) + '\n');
});

test('finds multiline text and regular expressions and undoes one whole replacement batch', async ({ page, baseURL }, info) => {
  const manuscript = [
    '\\documentclass{article}', '\\begin{document}', 'North Bank', 'Recorded water.',
    'RiverKey comes first. riverkey and RiverKeySuffix stay.', 'A second RiverKey appears.', '\\end{document}',
  ].join('\n');
  await open(page, baseURL, 'en', manuscript);
  const field = editor(page);
  await (await sourceToolbarAction(page, 'edit', 'Find or replace')).click();
  const panel = find(page);
  const search = query(panel);
  await expect(search).toBeFocused();
  await search.fill('North Bank\nRecorded water.');
  await search.press('Enter');
  await expect(count(panel)).toHaveText('Match 1 of 1');
  await expect(field.locator('.cm-line').filter({ hasText: /^North Bank$/u }).locator('.cm-searchMatch-selected')).toHaveText('North Bank');
  await expect(field.locator('.cm-line').filter({ hasText: /^Recorded water\.$/u }).locator('.cm-searchMatch-selected')).toHaveText('Recorded water.');

  const regexp = button(panel, 'Regular expression');
  await regexp.click();
  await expect(regexp).toHaveAttribute('aria-pressed', 'true');
  await search.fill('North (?:Bank|Ridge)\\nRecorded water[.]');
  await search.press('Enter');
  await expect(count(panel)).toHaveText('Match 1 of 1');
  await expect(field.locator('.cm-searchMatch-selected')).toHaveCount(2);
  await regexp.click();

  await button(panel, 'Match case').click();
  await button(panel, 'Whole word').click();
  await search.fill('RiverKey');
  await expect(count(panel)).toHaveText(/^(?:2 matches|Match [12] of 2)$/u);
  await button(panel, 'Toggle replacement').click();
  const replacement = panel.getByRole('textbox', { name: 'Replace', exact: true });
  await replacement.fill('\\newcommand');
  await button(panel, 'Replace all').click();
  await expect(field).toContainText('\\newcommand comes first. riverkey and RiverKeySuffix stay.');
  await expect(field).toContainText('A second \\newcommand appears.');
  const confirmation = page.locator('.latex-find-status');
  await expect(confirmation).toContainText('Replaced 2 matches');
  await button(confirmation, 'Undo replacement').click();
  await expect(field).toContainText('RiverKey comes first. riverkey and RiverKeySuffix stay.');
  await expect(field).toContainText('A second RiverKey appears.');
  await expect(field).not.toContainText('\\newcommand');
  await page.screenshot({ path: info.outputPath('source-find-and-replace.png') });
});

test('literal source replacements preserve accents, full-width forms and intact graphemes', async ({ page, baseURL }) => {
  const line = 'e é e\u0301 ｅ E ë か か\u3099 が 👩 👩‍💻';
  await open(page, baseURL, 'en', line);
  const field = editor(page);
  await field.press('Shift+ArrowRight');
  await field.press('Control+f');
  const panel = find(page);
  await expect(query(panel)).toHaveValue('e');
  await expect(count(panel)).toHaveText('Match 1 of 2');
  await expect(field.locator('.cm-searchMatch, .cm-searchMatch-selected')).toHaveCount(2);
  await button(panel, 'Toggle replacement').click();
  const replacement = panel.getByRole('textbox', { name: 'Replace', exact: true });
  await replacement.fill('X');
  await button(panel, 'Replace all').click();
  expect(await field.innerText()).toBe('X é e\u0301 ｅ X ë か か\u3099 が 👩 👩‍💻');
  await button(panel, 'Undo replacement').click();
  expect(await field.innerText()).toBe(line);

  for (const [term, expected] of [['é', 2], ['か', 1], ['👩', 1]]) {
    await query(panel).fill(term);
    await query(panel).press('Enter');
    await expect(count(panel)).toHaveText('Match 1 of ' + expected);
    await expect(field.locator('.cm-searchMatch-selected')).toHaveText(term);
  }
});

for (const { language, label, direction } of [
  { language: 'zh', label: /查找|搜索/u, direction: 'ltr' },
  { language: 'de', label: 'Suchen', direction: 'ltr' },
  { language: 'ja', label: /検索/u, direction: 'ltr' },
  { language: 'ar', label: /بحث/u, direction: 'rtl' },
]) {
  test('uses localized source find controls and logical alignment in ' + language, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width: 1680, height: 900 });
    await open(page, baseURL, language, 'First source needle.\nSecond source needle.');
    await editor(page).press('Control+f');
    const panel = find(page);
    await expect(query(panel)).toBeFocused();
    await expect(query(panel)).toHaveAccessibleName(label);
    await query(panel).fill('source needle');
    await query(panel).press('Enter');
    const digits = async () => (await count(panel).innerText()).match(/\p{Nd}+/gu) ?? [];
    await expect.poll(digits).toHaveLength(2);
    expect(new Set(await digits()).size).toBe(2);
    const toggle = panel.locator('button[aria-expanded]');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(panel.locator('.latex-find-replace')).toBeVisible();
    const labels = await panel.evaluate((element) => [
      element.innerText, ...[...element.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap((node) =>
        ['aria-label', 'title', 'placeholder'].map((attribute) => node.getAttribute(attribute)).filter(Boolean)),
    ]);
    expect(labels.join('\n')).not.toMatch(/\b(?:Find|Replace|Next|Previous|All|Toggle replacement|Match case|Whole word|Regular expression|Close|[0-9]+ matches?)\b/u);
    const layout = await placement(panel);
    expect(layout.direction).toBe(direction);
    expect(await editor(page).evaluate(element => getComputedStyle(element.closest('.cm-editor')).direction)).toBe('ltr');
    expect(layout.top).toBeLessThan(35);
    expect(direction === 'rtl' ? layout.left < layout.right : layout.right < layout.left).toBe(true);
    await panel.screenshot({ path: info.outputPath('source-find-' + language + '.png') });
    await writeFile(info.outputPath('locale.json'), JSON.stringify({ language, labels, layout }, null, 2) + '\n');
  });
}

test('project previews clip whole characters and replace only an intact flag', async ({ page, baseURL }) => {
  const prefix = 'p'.repeat(47);
  const suffix = 's'.repeat(71);
  const text = '🇦🇧' + prefix + 'Goal' + suffix + '👩‍🔬\n🇦🇧🇧🇧';
  await open(page, baseURL, 'en', text);
  const field = editor(page);
  await field.press('Control+Shift+h');
  const search = page.locator('.latex-rail').getByRole('region', { name: 'Find in project', exact: true });
  const term = search.getByRole('textbox', { name: 'Search text', exact: true });
  await term.fill('Goal');
  const hit = search.locator('.latex-search-excerpt:not(.replacement)');
  await expect(hit).toHaveText('…' + prefix + 'Goal' + suffix + '…');
  await term.fill('🇧🇧');
  await search.getByRole('textbox', { name: 'Replace with' }).fill('X');
  await expect(hit.locator('mark')).toHaveText('🇧🇧');
  await search.getByRole('checkbox', { name: 'Compile after replacing' }).uncheck();
  await search.getByRole('checkbox', { name: 'Select main.tex, line 2, column 5', exact: true }).check();
  await button(search, 'Replace selected').click();
  await expect(field).toContainText('🇦🇧X');
  await field.press('Control+z');
  expect(await field.innerText()).toBe(text);
});
