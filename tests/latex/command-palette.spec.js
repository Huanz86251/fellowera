import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { chooseWorkbenchLayout, openWithExample, localVersionsAction } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const main = [
  '\\documentclass{article}', '\\begin{document}', '\\section{Reservoir control}', '\\label{fig:lake}',
  '\\input{chapters/field}', '% \\section{Commented reservoir decoy}',
  ...Array.from({ length: 33 }, (_, row) => 'Field reading ' + (row + 7) + '.'),
  'Fortieth source line.', ...Array.from({ length: 22 }, (_, row) => 'Field reading ' + (row + 41) + '.'),
  '\\end{document}',
].join('\n');
const chapterPath = 'chapters/field.tex';
const chapter = [
  '\\section{Reservoir control}', '\\label{fig:lake}', '\\section{Reservoir review}', '\\label{fig-lake}',
  '\\begin{verbatim}', '\\label{fig:lake-decoy}', '\\end{verbatim}', 'A field note.',
].join('\n');
const editor = page => page.locator('.latex-source .cm-content');
const launcher = page => page.getByRole('button', { name: 'Find LaTeX tools', exact: true });
const palette = page => page.getByRole('dialog', { name: 'Find LaTeX tools', exact: true });
const query = dialog => dialog.getByRole('combobox', { name: 'Search tools', exact: true });
const group = (dialog, name) => dialog.getByRole('group', { name, exact: true });
const caret = page => page.locator('.latex-editor-footer').innerText().then(value => value.split('\n')[0]);
const symbolWorker = ({ pathname, searchParams }) => /\/palette-symbols\.worker(?:-[\w-]+)?\.js$/u.test(pathname)
  && !searchParams.has('worker') && !searchParams.has('url');

async function importProject(page, { files = {
  'main.tex': main, [chapterPath]: chapter, 'refs.bib': '@article{fig:lake-bib,title={Bibliography decoy}}\n',
}, name = 'reservoir.zip' } = {}) {
  const archive = await exportProject({ files, main: 'main.tex', engine: 'pdflatex' });
  const picker = page.locator('.latex-project-picker[accept=".zip,.tex"]');
  await picker.setInputFiles({
    name, mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
}

async function open(page, baseURL, language = 'en') {
  await openWithExample(page, new URL('latex/?lang=' + language, baseURL).href);
  await importProject(page);
  await expect(editor(page)).toContainText('Reservoir control');
}

async function expectLine(page, path, line) {
  await expect(editor(page)).toHaveAttribute('aria-label', path);
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => caret(page)).toContain('Ln ' + line + ', Col 1');
}

async function jump(page, line, chord = 'Control+k') {
  await editor(page).press(chord);
  const field = query(palette(page));
  await expect(field).toBeFocused();
  await field.fill(':' + line);
  await expect(palette(page).getByRole('option', { name: 'Jump to line ' + line, exact: true })).toBeVisible();
  await field.press('Enter');
  await expect(palette(page)).toBeHidden();
  await expectLine(page, 'main.tex', line);
}

async function expectCommandsAndFiles(dialog, field) {
  await field.fill('>compile project');
  await expect(group(dialog, 'Commands').getByRole('option', { name: 'Compile project', exact: true })).toBeVisible();
  await field.fill('chapters/field');
  await expect(group(dialog, 'Files').getByRole('option', { name: chapterPath, exact: true })).toBeVisible();
}

test('jumps directly to a chapter and column, checks bounds and recalls the full position', async ({ page, baseURL }, info) => {
  await open(page, baseURL);
  const source = editor(page);
  const dialog = palette(page);
  const field = query(dialog);
  await source.press('Control+k');
  await field.fill('field.tex:8,22');
  await expect(dialog.getByText('Enter a column from 1 to 14.', { exact: true })).toBeVisible();
  await field.press('Enter');
  await expect(field).toBeFocused();
  await field.fill('field.tex:8,5');
  const label = 'Open chapters/field.tex, line 8, column 5';
  const match = dialog.getByRole('option', { name: label, exact: true });
  await expect(match).toContainText('A field note.');
  await dialog.screenshot({ path: info.outputPath('chapter-position.png') });
  await field.press('Enter');
  await expect(source).toHaveAttribute('aria-label', chapterPath);
  await expect(source).toBeFocused();
  await expect.poll(() => caret(page)).toContain('Ln 8, Col 5');
  await source.press('Control+k');
  await field.fill('：２，３');
  await field.press('Enter');
  await expect.poll(() => caret(page)).toContain('Ln 2, Col 3');
  await source.press('Control+k');
  await group(dialog, 'Recently used').getByRole('option', { name: label, exact: true }).click();
  await expect.poll(() => caret(page)).toContain('Ln 8, Col 5');
  await source.press('Control+k');
  await field.fill('main.tex:40:7');
  await field.press('Enter');
  await expect(source).toHaveAttribute('aria-label', 'main.tex');
  await expect.poll(() => caret(page)).toContain('Ln 40, Col 7');
  await expect(source).toContainText('Fortieth source line.');
});

test('opens the command palette from both chords and jumps to an exact source line', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  const source = editor(page);
  await source.press('Control+Home');
  await source.press('ArrowRight');
  const before = await caret(page);
  expect(before).toContain('Ln 1, Col 2');

  await source.press('Control+k');
  const dialog = palette(page);
  const field = query(dialog);
  await expect(field).toBeFocused();
  await field.fill(':40');
  await expect(dialog.getByRole('option', { name: 'Jump to line 40', exact: true })).toBeVisible();
  await field.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, key: 'Enter', isComposing: true,
  })));
  await expect(dialog).toBeVisible();
  expect(await caret(page)).toBe(before);
  await field.press('Enter');
  await expect(dialog).toBeHidden();
  await expectLine(page, 'main.tex', 40);
  const jumped = await caret(page);

  await source.press('Alt+/');
  await expect(field).toBeFocused();
  await field.fill(':900');
  await expect(dialog.getByText('Enter a line from 1 to 63.', { exact: true })).toBeVisible();
  await field.press('Enter');
  await expect(dialog).toBeVisible();
  await field.press('Escape');
  await expectLine(page, 'main.tex', 40);

  await chooseWorkbenchLayout(page, 'Preview only');
  await expect(source).toBeHidden();
  await launcher(page).click();
  await expect(field).toBeFocused();
  await field.fill(':23');
  await dialog.getByRole('option', { name: 'Jump to line 23', exact: true }).click();
  await expectLine(page, 'main.tex', 23);
  await writeFile(evidence.outputPath('line-navigation.json'), JSON.stringify({
    before, jumped, fromCollapsedSource: await caret(page),
  }, null, 2) + '\n');
});

test('routes Command+K through the macOS keymap without replacing Alt+slash', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' } });
  });
  await open(page, baseURL);
  await expect(launcher(page)).toHaveAttribute('aria-keyshortcuts', /Meta\+K/u);
  await expect(launcher(page)).toHaveAttribute('aria-keyshortcuts', /Alt\+\//u);
  await jump(page, 40, 'Meta+k');
});

test('groups commands, files, sections and labels and sends a duplicate label to its exact main source', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  await launcher(page).click();
  const dialog = palette(page);
  const field = query(dialog);
  const groupNames = ['Commands', 'Files', 'Sections', 'Labels'];
  for (const name of groupNames) await expect(group(dialog, name)).toBeVisible();

  await field.fill('@Reservoir control');
  const sectionRows = group(dialog, 'Sections').getByRole('option', { name: 'Reservoir control', exact: true });
  await expect(sectionRows).toHaveCount(2);
  for (const name of ['Commands', 'Files', 'Labels']) await expect(group(dialog, name)).toBeHidden();
  const firstId = await sectionRows.first().getAttribute('id');
  const secondId = await sectionRows.last().getAttribute('id');
  expect(firstId).toBeTruthy();
  expect(secondId).toBeTruthy();
  await expect(field).toHaveAttribute('aria-activedescendant', firstId);
  await field.press('ArrowDown');
  await expect(field).toHaveAttribute('aria-activedescendant', secondId);
  await expect(sectionRows.last()).toHaveAttribute('aria-selected', 'true');
  await field.press('ArrowUp');
  await expect(field).toHaveAttribute('aria-activedescendant', firstId);
  await field.fill('@Commented reservoir decoy');
  await expect(dialog.getByRole('option')).toHaveCount(0);

  await field.fill('#fig:lake');
  for (const name of ['Commands', 'Files', 'Sections']) await expect(group(dialog, name)).toBeHidden();
  const labels = group(dialog, 'Labels').getByRole('option');
  await expect(labels.first()).toHaveAccessibleName('fig:lake');
  const exact = group(dialog, 'Labels').getByRole('option', { name: 'fig:lake', exact: true });
  await expect(exact).toHaveCount(2);
  await expect(dialog.getByRole('option', { name: /fig:lake-(?:decoy|bib)/u })).toHaveCount(0);
  const mainLabel = exact.filter({ hasText: 'main.tex' });
  await expect(mainLabel).toHaveAccessibleDescription(/main\.tex.*4/u);
  await mainLabel.click();
  await expectLine(page, 'main.tex', 4);

  await launcher(page).click();
  await field.fill('chapters/field');
  const file = group(dialog, 'Files').getByRole('option', { name: chapterPath, exact: true });
  await expect(file).toBeVisible();
  await file.click();
  await expect(editor(page)).toHaveAttribute('aria-label', chapterPath);

  await launcher(page).click();
  await field.fill('>compile project');
  for (const name of ['Files', 'Sections', 'Labels']) await expect(group(dialog, name)).toBeHidden();
  const compile = group(dialog, 'Commands').getByRole('option', { name: 'Compile project', exact: true });
  await expect(compile).toHaveAttribute('aria-keyshortcuts', 'Control+Enter Control+S');
  await dialog.screenshot({ path: evidence.outputPath('command-shortcut.png') });
  await field.fill('>edit pdf text');
  await expect(group(dialog, 'Commands').getByRole('option', { name: 'Edit PDF text', exact: true })).toHaveAttribute('aria-disabled', 'true');
  expect(await field.getAttribute('aria-activedescendant')).toBeNull();
  await field.press('Enter');
  await expect(dialog).toBeVisible();
});

test('restores focus and field values on Escape and opens project search from an explicit action', async ({ page, baseURL }) => {
  await open(page, baseURL);
  const source = editor(page);
  const dialog = palette(page);
  const input = query(dialog);
  await source.press('Control+Shift+f');
  const project = page.locator('.latex-rail').getByRole('region', { name: 'Find in project', exact: true });
  const projectInput = project.getByRole('textbox', { name: 'Search text', exact: true });
  await projectInput.fill('Reservoir control');
  await projectInput.press('Control+k');
  await expect(input).toBeFocused();
  await input.fill('temporary palette query');
  await input.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(projectInput).toBeFocused();
  await expect(projectInput).toHaveValue('Reservoir control');

  await source.press('Control+f');
  const editorInput = page.locator('.latex-source .cm-search [main-field]');
  await editorInput.fill('Field reading');
  await editorInput.press('Control+k');
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(editorInput).toBeFocused();
  await expect(editorInput).toHaveValue('Field reading');
  await editorInput.press('Escape');

  await launcher(page).click();
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(launcher(page)).toBeFocused();
  await launcher(page).click();
  await input.fill('>search project files');
  await group(dialog, 'Commands').getByRole('option', { name: 'Search project files', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(projectInput).toBeFocused();
  await expect(projectInput).toHaveValue('Reservoir control');

  await (await localVersionsAction(page)).click();
  const versions = page.getByRole('dialog', { name: 'Local versions', exact: true });
  const unrelated = versions.getByLabel('Version name');
  await unrelated.fill('Keep this version title');
  await unrelated.press('Control+k');
  await expect(versions).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(unrelated).toHaveValue('Keep this version title');
});

test('persists the five distinct latest actions only for the current project', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  for (const line of [2, 3, 4, 5, 6, 7, 4]) await jump(page, line);
  const dialog = palette(page);
  const field = query(dialog);
  const recent = group(dialog, 'Recently used');
  const latest = [4, 7, 6, 5, 3].map(line => 'Jump to line ' + line);
  await launcher(page).click();
  const recentRows = recent.getByRole('option');
  await expect(recentRows).toHaveCount(5);
  await expect.poll(() => recentRows.evaluateAll(elements => elements.map(node => node.getAttribute('aria-label')))).toEqual(latest);
  await field.fill('#fig:lake');
  await expect(recent).toBeHidden();
  await expect(group(dialog, 'Labels').getByRole('option', { name: 'fig:lake', exact: true })).toHaveCount(2);
  await field.press('Escape');

  await page.reload();
  await expect(editor(page)).toContainText('Reservoir control');
  await launcher(page).click();
  await expect.poll(() => recentRows.evaluateAll(elements => elements.map(node => node.getAttribute('aria-label')))).toEqual(latest);
  await dialog.screenshot({ path: evidence.outputPath('five-recent-actions.png') });
  await field.press('Escape');
  await importProject(page, {
    files: { 'main.tex': '\\documentclass{article}\n\\begin{document}\nAnother independent project.\n\\end{document}\n' },
    name: 'another-project.zip',
  });
  await expect(editor(page)).toContainText('Another independent project.');
  await launcher(page).click();
  await expect(recent).toBeHidden();
});

test('keeps commands and files responsive while the local palette symbol worker is held', async ({ page, baseURL }, evidence) => {
  const release = Promise.withResolvers();
  const requested = [];
  await page.context().route(symbolWorker, async (route) => {
    requested.push(route.request().url());
    await release.promise;
    await route.continue();
  });
  try {
    await open(page, baseURL);
    expect(requested).toHaveLength(0);
    const before = await caret(page);
    await launcher(page).click();
    const dialog = palette(page);
    const field = query(dialog);
    await field.fill('#fig:lake');
    await expect.poll(() => requested.length).toBeGreaterThan(0);
    await expectCommandsAndFiles(dialog, field);

    await field.fill('#fig:lake');
    await expect(dialog.getByRole('status')).toHaveText('Searching locally…');
    await expect(dialog.getByRole('option')).toHaveCount(0);
    await field.press('Enter');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('#fig:lake');
    expect(await caret(page)).toBe(before);
    await dialog.screenshot({ path: evidence.outputPath('pending-symbols.png') });
    release.resolve();

    const matches = group(dialog, 'Labels').getByRole('option', { name: 'fig:lake', exact: true });
    await expect(matches).toHaveCount(2);
    await expect(matches.filter({ hasText: 'main.tex' })).toHaveAccessibleDescription('main.tex:4');
    await expect(matches.filter({ hasText: chapterPath })).toHaveAccessibleDescription(chapterPath + ':2');
    await expect(field).toHaveValue('#fig:lake');
    const firstRequests = requested.length;
    await matches.filter({ hasText: 'main.tex' }).click();
    await expectLine(page, 'main.tex', 4);
    await launcher(page).click();
    await field.fill('#fig:lake');
    await expect(matches).toHaveCount(2);
    await expect(dialog.getByText('Searching locally…')).toBeHidden();
    expect(requested.length).toBe(firstRequests);
    await writeFile(evidence.outputPath('held-symbols.json'), JSON.stringify({
      requested, query: await field.inputValue(), choices: await matches.allTextContents(), sourceBefore: before,
      reusedWhenReopened: true,
    }, null, 2) + '\n');
  } finally {
    release.resolve();
  }
});

test('retries a failed local palette symbol worker without losing commands, files or the query', async ({ page, baseURL }, evidence) => {
  let attempts = 0;
  await page.context().route(symbolWorker, (route) => ++attempts === 1 ? route.abort('failed') : route.continue());
  await open(page, baseURL);
  expect(attempts).toBe(0);
  await launcher(page).click();
  const dialog = palette(page);
  const field = query(dialog);
  await field.fill('#fig:lake');
  const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
  await expect(dialog.getByRole('alert')).toHaveText('Local search could not finish. Try again.');
  await expect(retry).toBeVisible();
  await expect(field).toHaveValue('#fig:lake');
  await expect(dialog.getByRole('option')).toHaveCount(0);
  await expectCommandsAndFiles(dialog, field);
  await field.fill('#fig:lake');
  await expect(retry).toBeVisible();
  expect(attempts).toBe(1);
  await retry.click();
  const matches = group(dialog, 'Labels').getByRole('option', { name: 'fig:lake', exact: true });
  await expect(matches).toHaveCount(2);
  await expect(retry).toBeHidden();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('#fig:lake');
  expect(attempts).toBe(2);
  await writeFile(evidence.outputPath('retried-symbols.json'), JSON.stringify({
    attempts, query: await field.inputValue(), matchingLabels: await matches.count(),
  }, null, 2) + '\n');
});

test('accepts Arabic-Indic line numbers from the narrow PDF panel', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await open(page, baseURL, 'ar');
    const panels = page.locator('.latex-mobile-tabs');
    const preview = panels.getByRole('button').last();
    await preview.tap();
    await expect(editor(page)).toBeHidden();
    await page.locator('.latex-tool-trigger').tap();
    const dialog = page.locator('dialog.latex-tool-finder');
    const field = dialog.getByRole('combobox');
    await expect(field).toBeFocused();
    expect(await dialog.evaluate(element => getComputedStyle(element).direction)).toBe('rtl');
    await expect(field).not.toHaveAccessibleName('Search tools');
    await field.fill(':٤٠');
    const result = dialog.getByRole('option');
    await expect(result).toHaveCount(1);
    expect(await result.getAttribute('aria-label')).toMatch(/(?:٤٠|40)/u);
    await dialog.screenshot({ path: evidence.outputPath('arabic-line.png') });
    await result.tap();
    await expect(editor(page)).toBeVisible();
    await expect(editor(page)).toBeFocused();
    await expect(editor(page).locator('.cm-activeLine')).toHaveText('Fortieth source line.');
    const position = await page.evaluate(() => {
      const selection = document.getSelection();
      return { offset: selection.anchorOffset, collapsed: selection.isCollapsed };
    });
    expect(position).toEqual({ offset: 0, collapsed: true });
  } finally {
    await context.close();
  }
});
