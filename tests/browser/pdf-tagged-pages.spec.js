import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { taggedPagesPdf } from '../pdf-tagged-pages-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const asFile = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function openImporter(page, { broken = false, orphaned = false } = {}) {
  await page.goto('./?lang=en');
  const destination = await taggedPagesPdf('Destination', { interactive: false });
  let annex = await taggedPagesPdf('Annex', { broken });
  if (orphaned) {
    const legacy = await PDFDocument.load(annex);
    legacy.catalog.delete(PDFName.of('StructTreeRoot'));
    legacy.catalog.delete(PDFName.of('MarkInfo'));
    annex = await legacy.save();
  }
  await page.locator('input[type=file]').first().setInputFiles(asFile('Report.pdf', destination));
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  await button(inspector, 'Rotate right').click();
  await button(inspector, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await overview.getByLabel('Insert another PDF', { exact: true }).setInputFiles(asFile('Annex.pdf', annex));
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true });
  await importer.getByLabel('Source page range').fill('2, 1');
  await button(importer, 'Select by range').click();
  const choice = importer.getByRole('checkbox', { name: 'Keep source reading structure' });
  if (orphaned) await expect(choice).toHaveCount(0);
  else await expect(choice).toBeChecked();
  return { overview, importer };
}

async function download(page) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  return new Uint8Array(await readFile(await (await pending).path()));
}

test('preserves reading tags on reordered PDF pages and restores native edits through undo', async ({ page }) => {
  const { overview, importer } = await openImporter(page);
  await button(importer, 'Insert 2 pages').click();
  await expect(importer).toHaveCount(0);
  await expect(button(overview, 'Page 2')).toBeFocused();
  await button(overview, 'Return to editing').click();
  await button(page, 'Undo PDF edit').click();
  await expect(page.getByRole('complementary', { name: 'Edit page navigation' }).locator('.edit-page-list button')).toHaveCount(2);
  const previous = await PDFDocument.load(await download(page));
  expect(previous.getPage(0).getRotation().angle).toBe(90);
  await button(page, 'Undo PDF edit').click();
  expect((await PDFDocument.load(await download(page))).getPage(0).getRotation().angle).toBe(0);
  await button(page, 'Redo PDF edit').click();
  await button(page, 'Redo PDF edit').click();
  await expect(page.locator('.edit-page-list button')).toHaveCount(4);
  const bytes = await download(page);
  const loading = getDocument({ data: bytes, verbosity: 0 });
  const roles = (tree) => [tree?.role, ...(tree?.children ?? []).flatMap(roles)];
  try {
    const pdf = await loading.promise;
    const restored = await pdf.getPage(2);
    expect(roles(await restored.getStructTree())).toContain('Link');
    expect((await restored.getAnnotations()).some((link) => link.url === 'https://example.com/handbook')).toBeTruthy();
    expect((await restored.getTextContent()).items.some(({ str }) => str === 'Annex page 2')).toBeTruthy();
    expect(roles(await (await pdf.getPage(3)).getStructTree())).toContain('H1');
  } finally { await loading.destroy(); }
});

test('keeps selected pages available after a tag conflict and clears stale keys on retry', async ({ page }) => {
  const { overview, importer } = await openImporter(page, { broken: true });
  await button(importer, 'Insert 2 pages').click();
  await expect(importer.getByRole('alert')).toContainText('The reading structure could not be preserved for this insertion');
  await expect(importer.getByLabel('Source page range')).toHaveValue('2, 1');
  await expect(button(importer, 'Source page 2')).toHaveAttribute('aria-pressed', 'true');
  await importer.getByRole('checkbox', { name: 'Keep source reading structure' }).uncheck();
  await button(importer, 'Insert 2 pages').click();
  await expect(importer).toHaveCount(0);
  await button(overview, 'Return to editing').click();
  await expect(page.locator('.edit-page-list button')).toHaveCount(4);
  const pdf = await PDFDocument.load(await download(page));
  const keys = pdf.getPages().map((page) => page.node.lookup(PDFName.of('StructParents'))?.asNumber());
  expect(keys).toEqual([0, undefined, undefined, 1]);
});

test('ignores orphaned tag keys from older PDF copies when inserting into a tagged document', async ({ page }) => {
  const { overview, importer } = await openImporter(page, { orphaned: true });
  await button(importer, 'Insert 2 pages').click();
  await expect(importer).toHaveCount(0);
  await button(overview, 'Return to editing').click();
  const pdf = await PDFDocument.load(await download(page));
  const pages = pdf.getPages();
  expect(pages.map((page) => page.node.lookup(PDFName.of('StructParents'))?.asNumber())).toEqual([0, undefined, undefined, 1]);
  expect(pages[1].node.Annots()?.lookup(0)?.has(PDFName.of('StructParent'))).toBe(false);
});
