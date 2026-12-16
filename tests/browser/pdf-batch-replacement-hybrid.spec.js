import { expect, test } from '@playwright/test';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { hybridLink, hybridPdf } from '../pdf-hybrid-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const title = 'Find and replace across pages';
const key = PDFName.of;

async function download(page) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  return readFile(await file.path());
}

async function secondPage(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), disableFontFace: true, verbosity: 0 });
  try {
    const content = await (await (await task.promise).getPage(2)).getTextContent();
    return content.items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ');
  } finally { await task.destroy(); }
}

async function batchDownloads(page, baseURL, proof, source) {
  const outside = unexpectedPdfRequests(page, baseURL);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Hybrid register.pdf', mimeType: 'application/pdf', buffer: source,
  });
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('find and replace');
  await finder.getByRole('option', { name: title }).click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await dialog.getByRole('textbox', { name: 'Find original text', exact: true }).fill('page');
  await dialog.getByRole('textbox', { name: 'Replace with', exact: true }).fill('leaf');
  await dialog.getByRole('textbox', { name: 'Search pages', exact: true }).fill('1–2');
  await dialog.getByRole('checkbox', { name: 'Whole words', exact: true }).check();
  await button(dialog, 'Find matches').click();
  await expect(dialog.getByText('1 match', { exact: true })).toBeVisible();
  await expect(dialog.getByText('1 selected', { exact: true })).toBeVisible();
  await button(dialog, 'Preview selected replacements').click();
  await expect(button(dialog, 'Apply selected replacements')).toBeEnabled({ timeout: 20_000 });
  await button(dialog, 'Apply selected replacements').click();
  await expect(page.getByText('Updated 1 match. Undo is available.', { exact: true })).toBeVisible();
  const edited = await download(page);
  await button(page, 'Undo PDF edit').click();
  const undone = await download(page);
  await button(page, 'Redo PDF edit').click();
  const redone = await download(page);
  await Promise.all(Object.entries({ source, edited, undone, redone }).map(([name, bytes]) =>
    writeFile(proof.outputPath(name + '.pdf'), bytes)));
  expect(undone).toEqual(source);
  expect(outside).toEqual([]);
  return [edited, redone];
}

test('keeps the unselected hybrid page link through batch replacement, download and undo', async ({ page, baseURL }, proof) => {
  const [edited, redone] = await batchDownloads(page, baseURL, proof, await hybridPdf({ free: true }));
  for (const file of [edited, redone]) {
    expect(await secondPage(file)).toContain('Second leaf');
    const pdf = await PDFDocument.load(file, { updateMetadata: false });
    const annotations = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
    const link = annotations.find((item) => item?.get(key('Subtype')) === key('Link'));
    expect(link?.lookup(key('A'))?.lookup(key('URI'))?.decodeText()).toBe(hybridLink);
    expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
  }
});

test('keeps the hybrid named target after batch replacement with a one-entry Flate filter', async ({ page, baseURL }, proof) => {
  const source = await hybridPdf({ free: true, filter: 'array', destination: 'tree' });
  for (const file of await batchDownloads(page, baseURL, proof, source)) {
    expect(await secondPage(file)).toContain('Second leaf');
    const pdf = await PDFDocument.load(file, { updateMetadata: false });
    const annotations = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
    const link = annotations.find((item) => item?.get(key('Subtype')) === key('Link'));
    const targetName = link?.lookup(key('A'))?.lookup(key('D'));
    expect(targetName).toBeInstanceOf(PDFString);
    expect(targetName.decodeText()).toBe('Detail');
    const legacy = pdf.catalog.lookup(key('Dests')).lookup(key('Detail'));
    expect(legacy.toString()).toBe(`[ ${pdf.getPage(0).ref} /Fit ]`);
    const modern = pdf.catalog.lookup(key('Names')).lookup(key('Dests')).lookup(key('Names'));
    expect(modern.lookup(0).decodeText()).toBe('Detail');
    const destination = modern.lookup(1)?.lookup(key('D'));
    expect(destination?.toString()).toBe(`[ ${pdf.getPage(1).ref} /XYZ 44 215 null ]`);
    expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
  }
});
