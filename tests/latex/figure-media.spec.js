import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { openWorkbenchMenu } from './start-project.mjs';

test('previews and converts unsupported TeX graphics locally while keeping the source files', async ({ page, baseURL }) => {
  await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  const webp = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 6;
    canvas.getContext('2d').fillRect(1, 1, 5, 4);
    return canvas.toDataURL('image/webp').split(',')[1];
  });
  const files = {
    'main.tex': '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nConversion study\n\\end{document}\n',
    'photo.webp': new Uint8Array(Buffer.from(webp, 'base64')),
    'still.gif': new Uint8Array(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')),
    'plot.eps': new TextEncoder().encode('%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 8 8\nshowpage'),
    'logo.svg': new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="red"/></svg>'),
  };
  const archive = await exportProject({ title: 'Figures', main: 'main.tex', engine: 'pdflatex', files });
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'Figures.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await expect(button('Open project list')).toContainText('Figures');
  await button('still.gif').click();
  await expect(page.locator('.latex-binary img')).toBeVisible();
  await button('Convert to PNG').click();
  await expect(button('still-render.png')).toBeVisible();
  await expect(button('still.gif')).toBeVisible();
  await button('main.tex').first().click();
  await openWorkbenchMenu(page, 'insert');
  await button('Insert image').click();
  const dialog = page.getByRole('dialog', { name: 'Insert image', exact: true });
  const choices = dialog.getByRole('combobox', { name: 'Project image', exact: true });
  await choices.selectOption('plot.eps');
  await expect(dialog).toContainText('epstopdf');
  await expect(button('Insert and compile')).toBeDisabled();
  for (const [name, width] of [['still.gif', 1], ['logo.svg', 20], ['photo.webp', 8]]) {
    await choices.selectOption(name);
    const preview = dialog.locator('.latex-figure-asset img');
    await expect(preview).toHaveAttribute('alt', name);
    await expect(preview).toHaveJSProperty('naturalWidth', width);
  }
  await button('Insert and compile').click();
  await expect(page.locator('.latex-source')).toContainText('photo-render.png');
  await expect(button('photo.webp')).toBeVisible();
  await expect(page.locator('.latex-paper[data-page="1"] .textLayer')).toContainText('Conversion study', { timeout: 45000 });
});
