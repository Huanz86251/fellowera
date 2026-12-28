import { expect, test } from '@playwright/test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { latexThemeKey } from '../../src/latex/themePreference.js';
import { openWithExample, sourceToolbarAction, quickStartTitle } from './start-project.mjs';

const palettes = {
  light: { canvas: 'rgb(244, 242, 236)', toolbar: 'rgb(250, 248, 242)', ink: 'rgb(31, 42, 46)' },
  dark: { canvas: 'rgb(17, 20, 23)', toolbar: 'rgb(33, 39, 46)', ink: 'rgb(232, 236, 239)' },
};

function palette(page) {
  return page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const topbar = getComputedStyle(document.querySelector('.latex-topbar'));
    return { canvas: root.backgroundColor, toolbar: topbar.backgroundColor, ink: root.color };
  });
}

const launcher = page => page.locator('.latex-view-menu > summary');

test('follows system color, applies a manual theme and keeps the draft across reload', async ({ page, baseURL }, info) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const url = new URL('latex/?lang=en', baseURL).href;
  await openWithExample(page, url);
  await expect.poll(() => palette(page)).toEqual(palettes.light);
  const paper = page.locator('.latex-paper[data-active=true]').first();
  await expect(paper).toBeVisible();
  const newProject = page.getByRole('button', { name: 'New project', exact: true });
  async function checkNewProjectColor() {
    const expected = await newProject.evaluate(button => {
      const swatch = document.createElement('span');
      swatch.style.backgroundColor = 'color-mix(in srgb, var(--accent) 8%, var(--panel))';
      button.append(swatch);
      const color = getComputedStyle(swatch).backgroundColor;
      swatch.remove();
      return color;
    });
    await expect(newProject).toHaveCSS('background-color', expected);
    return expected;
  }
  const lightColor = await checkNewProjectColor();
  await page.screenshot({ path: info.outputPath('workbench-light.png') });
  const source = page.locator('.cm-content').first();
  await source.press('ControlOrMeta+Home');
  await page.keyboard.insertText('% Local theme check');
  const marker = 'Local theme check';
  await expect(source).toContainText(marker);
  await page.keyboard.press('Shift+Home');
  const previousSelection = await page.evaluate(() => getSelection().toString());
  expect(previousSelection).toContain(marker);
  const editor = await source.elementHandle();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => palette(page)).toEqual(palettes.dark);
  expect(await editor.evaluate(element => element.isConnected && document.activeElement === element)).toBe(true);
  expect(await page.evaluate(() => getSelection().toString())).toBe(previousSelection);
  const selectedInk = () => page.evaluate(() => {
    const selection = getSelection();
    return getComputedStyle(selection.focusNode.parentElement, '::selection').color;
  });
  await expect.poll(selectedInk).toBe(palettes.dark.ink);
  await expect(paper).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await checkNewProjectColor()).not.toBe(lightColor);
  await page.screenshot({ path: info.outputPath('workbench-dark.png') });
  await source.press('ControlOrMeta+z');
  await expect(source).not.toContainText(marker);
  await expect(source).toContainText(quickStartTitle);

  await launcher(page).click();
  const menu = page.locator('.latex-view-menu');
  await menu.getByText('Theme', { exact: true }).click();
  await expect(menu.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await menu.getByRole('button', { name: 'Light', exact: true }).click();
  await expect(launcher(page)).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-latex-theme', 'light');
  await expect.poll(() => palette(page)).toEqual(palettes.light);

  const edit = '% Retained after changing the theme';
  await source.press('ControlOrMeta+Home');
  await page.keyboard.insertText(edit + '\n');
  await expect(source).toContainText(edit);
  await expect(page.locator('[data-save-state=saved]').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-latex-theme', 'light');
  await expect(source).toContainText(edit);
  await expect.poll(() => palette(page)).toEqual(palettes.light);
  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const settings = page.getByRole('dialog', { name: 'Editor settings' });
  const theme = settings.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(theme).toHaveValue('light');
  await theme.selectOption('system');
  await expect.poll(() => palette(page)).toEqual(palettes.dark);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => palette(page)).toEqual(palettes.light);
  await expect(theme).toHaveValue('system');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(source).toContainText(edit);
  expect(await page.evaluate(key => localStorage.getItem(key), latexThemeKey)).toBe('system');
});

test('applies the stored palette to the Overleaf report before opening an editor', async ({ page, baseURL }, info) => {
  await page.addInitScript(key => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, 'light');
  }, latexThemeKey);
  await page.emulateMedia({ colorScheme: 'dark' });
  const zip = new ZipWriter(new BlobWriter());
  await zip.add('main.tex', new TextReader('\\documentclass{article}\n\\begin{document}Import theme check\\end{document}\n'));
  const bytes = Buffer.from(await (await zip.close()).arrayBuffer());
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByRole('button', { name: 'Import from Overleaf', exact: true }).click();
  await page.getByLabel('Choose Overleaf source ZIP', { exact: true })
    .setInputFiles({ name: 'theme.zip', mimeType: 'application/zip', buffer: bytes });
  const report = page.getByRole('dialog', { name: 'Import compatibility report' });
  await expect(report).toBeVisible();
  await expect(page.locator('.latex-workbench')).toHaveCount(0);
  await expect(report).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await report.screenshot({ path: info.outputPath('import-light.png') });
  await page.evaluate(key => localStorage.setItem(key, 'dark'), latexThemeKey);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-latex-theme', 'dark');
  await page.getByRole('button', { name: 'Import from Overleaf', exact: true }).click();
  await page.getByLabel('Choose Overleaf source ZIP', { exact: true })
    .setInputFiles({ name: 'theme.zip', mimeType: 'application/zip', buffer: bytes });
  await expect(report).toHaveCSS('background-color', 'rgb(26, 30, 35)');
  await report.screenshot({ path: info.outputPath('import-dark.png') });
});

test('starts in System or the stored theme while the application module is unavailable', async ({ page, baseURL }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.route('**/*', route => route.request().resourceType() === 'script' ? route.abort() : route.continue());
  const url = new URL('latex/?lang=en', baseURL).href;
  const root = page.locator('html');
  await page.goto(url);
  await expect(page.locator('.latex-entry h1')).toBeVisible();
  await expect(root).not.toHaveAttribute('data-latex-theme');
  await expect(root).toHaveCSS('color-scheme', 'light dark');
  await expect(root).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const recovery = page.getByRole('link', { name: 'Open site recovery', exact: true });
  await expect(recovery).toHaveCSS('color', 'rgb(0, 0, 238)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');

  await page.evaluate(key => localStorage.setItem(key, 'light'), latexThemeKey);
  await page.reload();
  await expect(root).toHaveAttribute('data-latex-theme', 'light');
  await expect(root).toHaveCSS('color-scheme', 'light');
  await expect(root).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});
