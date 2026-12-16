import { expect, test } from '@playwright/test';
import { openWithExample, sourceToolbarAction } from './start-project.mjs';

test('uses Tab for prose, environments, packages and project label completions', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const options = page.getByRole('listbox').getByRole('option');
  const preamble = String.raw`\documentclass{article}
\usepackage{cleveref}
\newcommand{\myvectors}[2]{#1 + #2}
\begin{document}
\section{Start}\label{sec:intro}
\section{Methods}\label{sec:methods}
`;

  async function setAt(before, after = '') {
    await editor.press('Control+a');
    await page.keyboard.insertText(preamble + before + after);
    await editor.press('Control+End');
    for (let count = 0; count < after.length; count++) await editor.press('ArrowLeft');
    await editor.press('Control+Space');
  }
  async function choose(prefix, result) {
    await expect(options.first().locator('.cm-completionLabel')).toHaveText(prefix);
    await editor.press('Tab');
    await expect(editor.locator('.cm-line').last()).toHaveText(result);
  }

  await setAt(String.raw`\ci`);
  await expect(options.first().locator('.cm-completionDetail')).toHaveText('Insert reference');
  await choose('\\cite', String.raw`\cite{key}`);

  await setAt(String.raw`\myv`);
  await choose('\\myvectors', String.raw`\myvectors{arg 1}{arg 2}`);
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe('arg 1');
  await page.keyboard.insertText('x');
  await editor.press('Tab');
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe('arg 2');

  await setAt(String.raw`\begin{it`, '}');
  await choose('itemize', String.raw`\begin{itemize}`);

  await setAt(String.raw`\usepackage{geometry, ams`, ',hyperref}');
  await choose('amsmath', String.raw`\usepackage{geometry, amsmath,hyperref}`);

  await setAt(String.raw`\cref{sec:intro, sec:m`, '}');
  await choose('sec:methods', String.raw`\cref{sec:intro, sec:methods}`);
});

test('closes inline math in prose without changing existing formulas or literal text', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const preamble = String.raw`\documentclass{article}
\begin{document}
`;
  const finalLine = editor.locator('.cm-line').last();

  async function setAt(before, after = '') {
    await editor.press('Control+a');
    await page.keyboard.insertText(preamble + before + after);
    await editor.press('Control+End');
    for (let count = 0; count < after.length; count++) await editor.press('ArrowLeft');
  }

  async function typeDollar() {
    await page.keyboard.type('$');
  }

  await setAt('Compute ');
  await typeDollar();
  await expect(finalLine).toHaveText('Compute $$');
  await page.keyboard.type('x+1');
  await typeDollar();
  await page.keyboard.type('.');
  await expect(finalLine).toHaveText('Compute $x+1$.');

  await setAt('Compute ');
  await typeDollar();
  await editor.press('Backspace');
  await expect(finalLine).toHaveText(/^Compute\s*$/);

  await setAt('Compute ', 'next');
  await typeDollar();
  await expect(finalLine).toHaveText('Compute $next');

  await setAt('Price \\');
  await typeDollar();
  await expect(finalLine).toHaveText('Price \\$');

  await setAt('% comment ');
  await typeDollar();
  await expect(finalLine).toHaveText('% comment $');

  await setAt(String.raw`\begin{verbatim}` + '\ncode ');
  await typeDollar();
  await expect(finalLine).toHaveText('code $');

  await setAt('Compute $x', '$ today.');
  await typeDollar();
  await expect(finalLine).toHaveText('Compute $x$$ today.');

  await setAt(String.raw`\begin{align}` + '\nx ');
  await typeDollar();
  await expect(finalLine).toHaveText('x $');

  await setAt('Display ');
  await typeDollar();
  await typeDollar();
  await page.keyboard.type('q');
  await typeDollar();
  await typeDollar();
  await expect(finalLine).toHaveText('Display $$q$$');

  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const settings = page.getByRole('dialog', { name: 'Editor settings', exact: true });
  await settings.getByRole('checkbox', { name: 'Automatic bracket pairing', exact: true }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await setAt('Compute ');
  await typeDollar();
  await expect(finalLine).toHaveText('Compute $');
});

test('offers keyboard-selectable math starters without taking ordinary input or Enter', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const lines = editor.locator('.cm-line');
  const options = page.getByRole('listbox').getByRole('option');
  const labels = options.locator('.cm-completionLabel');
  const commands = ['\\frac', '\\sqrt', '\\sum', '\\int'];

  async function newFormula() {
    await editor.press('Control+a');
    await page.keyboard.insertText(String.raw`\begin{document}` + '\nWrite ');
    await editor.press('Control+End');
    await page.keyboard.type('$');
  }

  await newFormula();
  await expect(labels).toHaveText(commands);
  await expect(editor.locator('.cm-line').last()).toBeVisible();
  await expect(options.first()).toHaveClass(/latex-equation-option/);
  expect(await options.evaluateAll(rows => rows.every(row =>
    row.clientHeight >= 28 && row.scrollWidth <= row.clientWidth &&
    row.parentElement.scrollHeight <= row.parentElement.clientHeight + 1))).toBe(true);
  await expect(editor).not.toHaveAttribute('aria-activedescendant', /.+/);
  await editor.press('Enter');
  await expect(lines).toHaveText([String.raw`\begin{document}`, 'Write $', '$']);

  await newFormula();
  await expect(labels).toHaveText(commands);
  await editor.press('Escape');
  await expect(options).toHaveCount(0);
  await editor.press('Control+Space');
  await expect(labels).toHaveText(commands);
  await editor.press('ArrowDown');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await editor.press('Tab');
  await expect(lines.last()).toHaveText(String.raw`Write $\frac{a}{b}$`);
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe('a');
  await editor.press('Tab');
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe('b');
  await editor.press('Control+z');
  await expect(lines.last()).toHaveText('Write $$');

  await newFormula();
  await expect(labels).toHaveText(commands);
  await page.keyboard.type('5');
  await expect(lines.last()).toHaveText('Write $5$');
  await expect(options).toHaveCount(0);

  await newFormula();
  await expect(labels).toHaveText(commands);
  const ime = await page.context().newCDPSession(page);
  try {
    await ime.send('Input.imeSetComposition', { text: '平', selectionStart: 1, selectionEnd: 1 });
    await ime.send('Input.insertText', { text: '平方' });
  } finally {
    await ime.detach();
  }
  await expect(lines.last()).toHaveText('Write $平方$');
  await expect(options).toHaveCount(0);

  await newFormula();
  await expect(labels).toHaveText(commands);
  await page.keyboard.type('\\sqr');
  await expect(labels.first()).toHaveText('\\sqrt');
  await editor.press('Tab');
  await expect(lines.last()).toHaveText(String.raw`Write $\sqrt{x}$`);

  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const settings = page.getByRole('dialog', { name: 'Editor settings', exact: true });
  await settings.getByRole('checkbox', { name: 'Automatic completion', exact: true }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await newFormula();
  await expect(lines.last()).toHaveText('Write $$');
  await editor.press('Control+Space');
  await expect(labels).toHaveText(commands);
  await editor.press('ArrowUp');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await editor.press('Enter');
  await expect(lines.last()).toHaveText(String.raw`Write $\int_{a}^{b} f(x)\,dx$`);
});
