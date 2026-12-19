import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import { readFile } from 'node:fs/promises';
import { exportProject } from '../../src/latex/archive.js';
import { wordManuscriptFixture } from '../fixtures/latex-word-manuscript.mjs';

async function pick(page, tool, file) {
  await page.goto('/latex-' + tool + '-en.html');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('.tool-page-actions').getByRole('button', { name: /Choose a file/ }).click(),
  ]);
  await picker.setFiles(file);
  await page.waitForURL(url => url.pathname.startsWith('/latex/') && !url.hash);
  expect(page.url()).not.toContain(file.name);
}

async function drop(page, name, text) {
  await page.evaluate(({ name, text }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], name));
    for (const type of ['dragenter', 'dragover', 'drop']) {
      document.body.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  }, { name, text });
}

async function compiled(page) {
  await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText(/Compiled ·/, { timeout: 85_000 });
}

test('a dropped article and a picked ZIP compile in separate drafts', async ({ page }) => {
  test.setTimeout(185_000);
  const original = '\\documentclass{article}\n\\begin{document}\nFirst article.\n\\end{document}';
  await page.goto('/latex-zip-to-pdf-en.html');
  await expect(page.locator('.tool-page-actions button')).toBeVisible();
  await drop(page, 'First.tex', original);
  await compiled(page);
  const layer = page.locator('.latex-paper[data-page="1"] .textLayer');
  await expect(layer).toContainText('First article.');
  const drafts = () => page.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.projects.v1')).map(item => item.id));
  const [first] = await drafts();
  const zip = await exportProject({ files: { 'main.tex': original.replace('First', 'Second') } });
  await pick(page, 'zip-to-pdf', { name: 'Second.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()) });
  await compiled(page);
  await expect(layer).toContainText('Second article.');
  const current = await drafts();
  expect(current).toContain(first);
  expect(current).toHaveLength(2);
  await page.reload();
  await expect(page.locator('.latex-source .cm-content')).toContainText('Second article.');
  expect(await drafts()).toEqual(current);
});

test('a Word manuscript opens straight into editable section selection', async ({ page }) => {
  const { buffer } = await wordManuscriptFixture();
  await pick(page, 'word-import', { name: 'Sensors.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer });
  const dialog = page.getByRole('dialog', { name: 'Import Word manuscript' });
  await expect(dialog.getByRole('radio', { name: 'Use revised text' })).toBeVisible({ timeout: 55_000 });
  await dialog.getByRole('radio', { name: 'Use original text' }).check();
  await expect(dialog.getByRole('checkbox', { name: 'Results', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: 'Clear all' }).click();
  await expect(dialog.getByRole('button', { name: 'Preview PDF' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Select all' }).click();
  await expect(dialog.getByRole('button', { name: 'Preview PDF' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await drafts(page)).toEqual([]);
});

const drafts = page => page.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.projects.v1') || '[]'));

test('an unreadable Word file creates no draft and the replacement is saved only after a successful multilingual trial', async ({ page }) => {
  test.setTimeout(185_000);
  const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  await pick(page, 'word-import', { name: 'Invalid.docx', mimeType, buffer: Buffer.from('Invalid file') });
  const dialog = page.getByRole('dialog', { name: 'Import Word manuscript' });
  await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 55_000 });
  expect(await drafts(page)).toEqual([]);
  const heading = text => new Paragraph({ text, heading: HeadingLevel.HEADING_1 });
  const buffer = await Packer.toBuffer(new Document({ sections: [{ children: [
    heading('Introduction'), new Paragraph('Measurements ≥ α. 中文，50% & $10.'),
    heading('Results'), new Paragraph('日本語 한국어'),
  ] }] }));
  await dialog.locator('input[type=file]').setInputFiles({ name: 'Forest.docx', mimeType, buffer });
  await expect(dialog.getByRole('checkbox', { name: 'Results' })).toBeChecked({ timeout: 55_000 });
  await expect(dialog.getByRole('checkbox', { name: 'Introduction' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Preview PDF' }).click();
  const trial = page.getByRole('dialog', { name: 'Word import preview' });
  await expect(trial).toContainText('XeLaTeX');
  const apply = trial.getByRole('button', { name: 'Apply import' });
  await expect(apply).toBeEnabled({ timeout: 85_000 });
  await expect(trial.locator('.textLayer').first()).toContainText(/中\s*文[^]*日\s*本\s*語[^]*한\s*국\s*어/);
  expect(await drafts(page)).toEqual([]);
  await apply.click();
  await compiled(page);
  await expect(page.locator('.latex-source .cm-content')).not.toContainText('\\null');
  const saved = await drafts(page);
  expect(saved).toHaveLength(1);
  expect(saved[0].title).toBe('Forest');
});

test('the bibliography page rejects a wrong file and transfers RIS once', async ({ page }) => {
  await page.goto('/latex-citations-en.html');
  await expect(page.locator('.tool-page-actions button')).toBeVisible();
  await drop(page, 'wrong.tex', 'An article');
  await expect(page.locator('.toast')).toContainText('.ris');
  await drop(page, 'Swift.ris', 'TY  - JOUR\nTI  - Swift populations\nAU  - Garcia, Rita\nPY  - 2024\nER  - \n');
  const dialog = page.getByRole('dialog', { name: 'Insert reference' });
  await expect(dialog).toContainText('Swift populations');
  await dialog.getByRole('button', { name: 'Add to project' }).click();
  await expect(dialog).toContainText('Added 1');
  await dialog.getByRole('button', { name: 'Import bibliography…' }).click();
  await expect(dialog).not.toContainText('Swift.ris');
});

test('a PDF opens its page picker and compiles just the requested appendix pages', async ({ page }) => {
  const file = await PDFDocument.create();
  for (let i = 1; i <= 3; i++) file.addPage().drawText('Appendix ' + i);
  await pick(page, 'pdf-appendix', { name: 'Report #2.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await file.save()) });
  await page.locator('.latex-appendix-pages input').fill('2,1');
  await page.getByRole('button', { name: 'Insert as PDF appendix' }).click();
  await compiled(page);
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.locator('.latex-preview-download').click()]);
  expect((await PDFDocument.load(await readFile(await pdf.path()))).getPageCount()).toBe(2);
});
