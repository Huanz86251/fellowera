import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { inspectPrivacy } from '../../src/pdf/privacy.js';
import { protectionArgs } from '../../src/pdf/protection.js';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const choose = (page, name, bytes) => page.getByLabel('Choose a local file').setInputFiles({
  name, mimeType: 'application/pdf', buffer: Buffer.from(bytes),
});

async function sample() {
  const pdf = await PDFDocument.create();
  pdf.addPage([380, 460]).drawText('Invoice for February', { x: 40, y: 375, size: 15 });
  return pdf;
}

async function download(page, label, name) {
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, label).click()]);
  expect(copy.suggestedFilename()).toBe(name);
  return readFile(await copy.path());
}

test.beforeEach(async ({ page }) => { await page.goto('./?lang=en'); });

test('identifies empty, HTML and PNG inputs and preserves a previously readable file', async ({ page }) => {
  for (const [bytes, reason] of [
    ['', 'This file is empty.'], ['<!DOCTYPE html><html>Page</html>', 'This file is an HTML page.'],
    [[137, 80, 78, 71, 13, 10, 26, 10, 0, 0], 'This file is a PNG image.'],
  ]) {
    await choose(page, 'bad.pdf', bytes);
    await expect(page.getByRole('alert')).toContainText(reason);
    await button(page, 'Dismiss file message').click();
  }
  await choose(page, 'April.pdf', await (await sample()).save());
  await expect(button(page, 'Edit PDF')).toBeEnabled();
  await choose(page, 'bad.pdf', '<html>Not a PDF</html>');
  await expect(page.getByRole('alert')).toContainText('This file is an HTML page.');
  await expect(page.getByRole('heading', { name: 'April' })).toBeVisible();
});

test('explains disabled PDF editing and printing in the header and on the toolbar', async ({ page }) => {
  const qpdf = await openQpdf(fileURLToPath(new URL('../../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  qpdf.FS.writeFile('/input.pdf', await (await sample()).save());
  const options = protectionArgs({ openPassword: '', ownerPassword: 'fixture', print: 'none', edit: 'none', copy: true });
  expect(qpdf.withDiagnostics([...options, '/input.pdf', '/output.pdf']).status).toBe(0);
  await choose(page, 'Read only.pdf', qpdf.FS.readFile('/output.pdf'));
  for (const [name, reason] of [['Edit PDF', 'This PDF restricts editing.'], ['Print PDF', 'This PDF restricts printing.']]) {
    await expect(button(page, name)).toBeDisabled();
    await expect(button(page, name)).toHaveAttribute('title', reason);
    await expect(button(page, name)).toHaveAccessibleDescription(/restricts editing.*restricts printing/);
    await expect(page.locator('.pdf-file-notices')).toContainText(reason);
  }
});

test('lists two attachments, counts each action once and verifies a reviewed download', async ({ page }) => {
  const pdf = await sample();
  await pdf.attach(new Uint8Array([51]), 'notes.txt');
  await pdf.attach(new Uint8Array([52]), 'data.csv');
  const { context } = pdf;
  pdf.catalog.set(PDFName.of('OpenAction'), context.obj({ S: 'JavaScript', JS: PDFString.of('void 0') }));
  pdf.getPage(0).node.set(PDFName.of('Annots'), context.obj([
    { S: 'Launch', F: PDFString.of('unused.txt') }, { S: 'JavaScript', JS: PDFString.of('void 0') },
  ].map((A, i) => context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 20 + 30 * i, 80, 40 + 30 * i], A })))));
  await choose(page, 'Study.pdf', await pdf.save());
  const notices = page.locator('.pdf-file-notices');
  for (const editing of [false, true]) {
    if (editing) await button(page, 'Edit PDF').click();
    await expect(notices).toContainText('This PDF contains active content.');
    await button(notices, 'File attachments (2)').click();
    const dialog = page.getByRole('dialog', { name: 'PDF attachments' });
    for (const name of ['notes.txt', 'data.csv']) await expect(dialog.getByText(name, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  await button(notices, 'Check PDF privacy').click();
  const actions = page.locator('.privacy-finding').filter({ hasText: 'Scripts and automatic actions' });
  await expect(actions.locator('.privacy-count')).toHaveText('3');
  await actions.getByRole('checkbox').check();
  await button(page, 'Prepare reviewed copy').click();
  await expect(actions.locator('.privacy-count')).toHaveText('3 → 0');
  const output = await download(page, 'Download reviewed PDF', 'Study.reviewed.pdf');
  const inventory = inspectPrivacy(await PDFDocument.load(output, { updateMetadata: false }));
  expect(inventory.actions.count).toBe(0);
  expect(inventory.attachments.count).toBe(2);
});

test('uses the same safe name in both views and for pristine PDF and Word downloads', async ({ page }) => {
  const source = Buffer.from(await (await sample()).save());
  await choose(page, 'invoice\u202egpj\u2066.pdf', source);
  const heading = page.locator('.document-heading h1');
  await expect(heading).toHaveText('invoicegpj');
  await expect(heading).toHaveAttribute('title', 'invoicegpj.pdf');
  expect(await download(page, 'Download this PDF', 'invoicegpj.pdf')).toEqual(source);
  await button(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible();
  expect(await download(page, 'Download PDF', 'invoicegpj.pdf')).toEqual(source);
  await (await editorPdfTool(page, 'PDF to Word')).click();
  await button(page, 'Convert and preview').click();
  await download(page, 'Download Word', 'invoicegpj.docx');
});

test('ellipsizes long headings and keeps mobile reading size controls at least 44px wide and high', async ({ page }) => {
  const name = 'W'.repeat(180) + '.pdf';
  await choose(page, name, await (await sample()).save());
  for (const editing of [false, true]) {
    if (editing) {
      await button(page, 'Edit PDF').click();
      await expect(page.locator('.edit-sheet img')).toBeVisible();
    }
    for (const width of [390, 820]) {
      await page.setViewportSize({ width, height: 844 });
      const label = page.locator('.document-heading h1');
      await expect(label).toHaveAttribute('title', name);
      await expect(label).toHaveCSS('text-overflow', 'ellipsis');
      expect(await label.evaluate((h) => h.scrollWidth > h.clientWidth && h.clientWidth > 0)).toBe(true);
      if (editing) {
        await expect(page.locator('.font-control')).toBeHidden();
        await expect(page.locator('.pdf-edit-zoom')).toBeVisible();
        continue;
      }
      for (const command of ['Increase', 'Decrease']) {
        const target = button(page, command + ' reading font size');
        await expect(target).toBeInViewport({ ratio: 1 });
        const { width, height } = await target.boundingBox();
        expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
      }
    }
  }
});

test('keeps guards until a browser download is confirmed and tracks exactly that revision', async ({ page }) => {
  const pdf = await sample();
  pdf.getForm().createTextField('Reference').addToPage(pdf.getPage(0), { x: 40, y: 280, width: 180, height: 26 });
  await choose(page, 'Invoice.pdf', await pdf.save());
  await button(page, 'Fill form').click();
  const field = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Reference', { exact: true });
  const unsaved = page.getByText('Unsaved changes', { exact: true });
  const confirm = button(page, 'I saved the PDF');
  await field.fill('February');
  const first = await download(page, 'Download PDF', 'Invoice.edited.pdf');
  expect((await PDFDocument.load(first)).getForm().getTextField('Reference').getText()).toBe('February');
  await expect(unsaved).toBeVisible();
  await expect(confirm).toBeVisible();
  await field.fill('March');
  await expect(confirm).toBeHidden();
  await expect(unsaved).toBeVisible();
  await download(page, 'Download PDF', 'Invoice.edited.pdf');
  await confirm.click();
  await expect(unsaved).toBeHidden();
  await button(page, 'Undo PDF edit').click();
  await expect(unsaved).toBeVisible();
  await expect(confirm).toBeHidden();
  await button(page, 'Redo PDF edit').click();
  await expect(unsaved).toBeHidden();
  await field.fill('April');
  await button(page, 'Back to reading').click();
  await expect(unsaved).toBeVisible();
  const next = await download(page, 'Download this PDF', 'Invoice.edited.pdf');
  expect((await PDFDocument.load(next)).getForm().getTextField('Reference').getText()).toBe('April');
  await confirm.click();
  await expect(unsaved).toBeHidden();
  await button(page, 'Close file').click();
  await expect(page.locator('.document-heading')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toHaveCount(0);
});

for (const locale of ['ar', 'fa', 'he', 'ur', 'en']) {
  test('keeps PDF paper coordinates independent of ' + locale + ' controls', async ({ page }) => {
    const direction = locale === 'en' ? 'ltr' : 'rtl';
    await page.goto('./?lang=' + locale);
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await (await sample()).save()),
    });
    await expect(page.locator('.pdf-reading-workbench')).toHaveCSS('direction', direction);
    await expect(page.locator('.pdf-stage').first()).toHaveCSS('direction', 'ltr');
    await page.locator('.pdf-reader-edit').click();
    await expect(page.locator('.pdf-editor')).toHaveCSS('direction', direction);
    await expect(page.locator('.edit-stage')).toHaveCSS('direction', 'ltr');
    await expect(page.locator('.edit-sheet img').first()).toBeVisible();
    const back = await page.locator('.pdf-back-to-reader').boundingBox();
    expect(back.x > page.viewportSize().width / 2).toBe(direction === 'rtl');
  });
}
