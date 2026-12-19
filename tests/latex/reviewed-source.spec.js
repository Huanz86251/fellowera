import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';

test.use({ serviceWorkers: 'block' });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const source = page => page.locator('.latex-source .cm-content');

async function compile(page, body) {
  const main = 'main.tex';
  const files = { [main]: ['\\documentclass{article}', '\\begin{document}', body, '\\end{document}'].join('\n') };
  const archive = await exportProject({ files, main, engine: 'pdflatex' });
  await page.goto('latex/?lang=en');
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'measurement.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toHaveAttribute('aria-label', main);
  const skip = page.locator('.latex-editor-tour-skip');
  if (await skip.isVisible()) await skip.click();
  await button(page, 'Compile').click();
}

test('points to the missing section brace and previews a one-character repair', async ({ page }) => {
  await compile(page, '\\section{Results\nCounts rose.');
  const row = page.locator('.latex-issue.error').first();
  await expect(row).toBeVisible({ timeout: 65_000 });
  await expect(row).toContainText('File ended while scanning');
  const jump = button(row, 'Line 3, column 9. This opening brace is missing a matching closing brace.');
  await expect(jump).toBeVisible();
  await jump.click();
  await expect.poll(() => source(page).evaluate(el => el.ownerDocument.getSelection().toString())).toBe('{');
  await expect(button(row, 'Preview changes }')).toBeVisible();
  await button(row, 'Preview changes }').click();
  const dialog = page.getByRole('dialog', { name: 'Preview changes' });
  await expect(dialog).toContainText('Results');
  await button(dialog, 'Apply repair').click();
  await expect(source(page)).toContainText('\\section{Results}');
  await expect(row.locator('.latex-diagnostic-repair-button')).toHaveCount(0);
  await button(page, 'Compile').click();
  await expect(page.locator('.latex-paper .textLayer')).toContainText('Counts rose.', { timeout: 65_000 });
});

test('changes only the second of two identical printed paragraphs', async ({ page }) => {
  await compile(page, 'Counts rose.\n\nCounts rose.');
  const items = page.locator('.latex-paper .textLayer span:not(.markedContent)').filter({ hasText: 'Counts rose.' });
  await expect(items).toHaveCount(2, { timeout: 65_000 });
  const field = page.locator('.latex-inline-edit textarea');
  await items.first().click();
  await expect(field).toHaveValue('Counts rose.');
  await field.press('Escape');
  await items.last().click();
  await expect(field).toHaveValue('Counts rose.');
  await field.fill('Counts fell.');
  await button(page.locator('.latex-inline-edit'), 'Apply and recompile').click();
  await expect(source(page).locator('.cm-line').nth(2)).toHaveText('Counts rose.');
  await expect(source(page).locator('.cm-line').nth(4)).toHaveText('Counts fell.');
});
