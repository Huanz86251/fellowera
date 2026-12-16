import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { replacementArtworkPdf, replacementTargetPdf } from '../pdf-page-replacement-fixture.mjs';
import { taggedPagesPdf } from '../pdf-tagged-pages-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const replacementWorker = (worker) => /\/tagged-pages\.worker(?:-|\.)/.test(new URL(worker.url()).pathname);
const name = PDFName.of;

async function start(page, input) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(file('Service guide.pdf', input));
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('replace pdf page');
  await page.getByRole('option', { name: /^Replace pages/ }).click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await expect(overview).toBeVisible();
  return overview;
}

async function selectTargets(overview, pages) {
  await overview.getByLabel('Page range to select').fill(pages);
  await button(overview, 'Select range').click();
}

async function donors(page, overview, ...files) {
  await button(overview, 'Replace pages').click();
  const dialog = page.getByRole('dialog', { name: 'Replace page content', exact: true });
  await dialog.getByLabel('Add source PDFs').setInputFiles(files);
  return dialog;
}

async function savedPdf(page, path) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const result = await pending;
  await result.saveAs(path);
  return new Uint8Array(await readFile(path));
}

async function words(pdf, number) {
  return (await (await pdf.getPage(number)).getTextContent()).items.map(({ str }) => str).join(' ');
}

test('pairs cropped pages, retains original interactions and reopens swapped artwork after undo and redo', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  const network = [];
  page.on('request', (request) => network.push([request.method(), request.url()]));
  const [input, revision] = await Promise.all([replacementTargetPdf(), replacementArtworkPdf()]);
  await Promise.all([writeFile(testInfo.outputPath('source-guide.pdf'), input), writeFile(testInfo.outputPath('approved-artwork.pdf'), revision)]);
  const overview = await start(page, input);
  await expect(button(overview, 'Replace pages')).toBeFocused();
  await selectTargets(overview, '2, 5');
  const dialog = await donors(page, overview, file('Approved artwork.pdf', revision));
  await expect(button(dialog, 'Replace 2 pages')).toBeDisabled();
  await dialog.getByLabel('Source page range').fill('2, 1');
  await button(dialog, 'Select by range').click();
  const plan = dialog.getByRole('region', { name: 'Page pairing' });
  const pairs = plan.getByRole('listitem');
  await expect(pairs.nth(0)).toContainText('Current page 2');
  await expect(pairs.nth(0)).toContainText('Approved artwork.pdf · Page 2');
  await expect(pairs.nth(1)).toContainText('Current page 5');
  await expect(pairs.nth(1)).toContainText('Approved artwork.pdf · Page 1');
  await button(pairs.nth(1), 'Approved artwork.pdf · Page 1').click();
  const pairImages = dialog.locator('.page-replacement-compare img');
  await expect(pairImages).toHaveCount(2);
  await pairImages.evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
  expect(await pairImages.evaluateAll((images) => images.every((image) => {
    const frame = image.parentElement.getBoundingClientRect();
    const fitted = image.getBoundingClientRect();
    return fitted.width <= frame.width && fitted.height <= frame.height && getComputedStyle(image).objectFit === 'contain';
  }))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('replacement-pair.png') });
  await button(dialog, 'Back to thumbnails').click();
  await expect(button(pairs.nth(1), 'Approved artwork.pdf · Page 1')).toBeFocused();
  await button(dialog, 'Replace 2 pages').click();
  await expect(dialog).toHaveCount(0);
  await expect(overview.getByRole('status').filter({ hasText: 'Replaced the content on 2 pages.' })).toBeVisible();
  await expect(button(overview, 'Page 2')).toBeFocused();
  await button(overview, 'Undo page operation').click();
  await expect(button(overview, 'Redo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  const undone = await savedPdf(page, testInfo.outputPath('undone-guide.pdf'));
  await button(page, 'Redo PDF edit').click();
  const output = await savedPdf(page, testInfo.outputPath('replaced-guide.pdf'));
  const expected = await PDFDocument.load(input), restored = await PDFDocument.load(output);
  expect(restored.getPageCount()).toBe(expected.getPageCount());
  expect(restored.getPage(4).getRotation()).toEqual(expected.getPage(4).getRotation());
  expect(restored.getPage(4).getCropBox()).toEqual(expected.getPage(4).getCropBox());
  expect(restored.getForm().getTextField('Customer number').getText()).toBe('REF-000034');
  expect(restored.getForm().getFields().map((field) => field.getName())).not.toContain('Source-only field');
  const original = getDocument({ data: undone, verbosity: 0 }), changed = getDocument({ data: output, verbosity: 0 });
  try {
    const [before, after] = await Promise.all([original.promise, changed.promise]);
    expect(await words(before, 2)).toContain('Second page');
    expect(await words(after, 2)).toContain('Approved guide revision');
    expect(await words(after, 2)).not.toContain('Second page');
    expect(await words(after, 5)).toContain('Approved service notice');
    expect((await after.getOutline()).map(({ title }) => title)).toEqual((await before.getOutline()).map(({ title }) => title));
    const second = await after.getPage(2), fifth = await after.getPage(5);
    const inbound = (await (await after.getPage(1)).getAnnotations()).find(({ dest }) => Array.isArray(dest));
    expect(await after.getPageIndex(inbound.dest[0])).toBe(1);
    expect((await second.getAnnotations()).find(({ fieldName }) => fieldName === 'Customer number').fieldValue).toBe('REF-000034');
    expect((await fifth.getAnnotations()).some(({ url }) => url?.includes('/source-only'))).toBe(false);
  } finally { await Promise.all([original.destroy(), changed.destroy()]); }
  await expect.poll(() => page.workers().filter(replacementWorker).length).toBe(0);
  expect(network.filter(([method, url]) => /^https?:/u.test(url) && (method !== 'GET' || new URL(url).origin !== new URL(page.url()).origin))).toEqual([]);
});

test('stops a real replacement worker and retries using the same selection on a narrow screen', async ({ page }, testInfo) => {
  test.setTimeout(50_000);
  await page.setViewportSize({ width: 390, height: 860 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.holdReplacement = true;
    window.Worker = class extends NativeWorker {
      postMessage(message, ...rest) {
        if (message?.action === 'replace' && window.holdReplacement) return;
        super.postMessage(message, ...rest);
      }
    };
  });
  const overview = await start(page, await replacementTargetPdf());
  const source = await replacementArtworkPdf({ pages: 1 });
  const dialog = await donors(page, overview, file('Approved_Service_Guide_Replacement_Revision_C_2026.pdf', source));
  await expect(button(dialog, 'Replace 1 page')).toBeEnabled();
  await button(dialog, 'Replace 1 page').press('Enter');
  await expect.poll(() => page.workers().filter(replacementWorker).length).toBe(1);
  await expect(button(dialog, 'Stop replacement')).toBeFocused();
  await button(dialog, 'Stop replacement').press('Enter');
  await expect.poll(() => page.workers().filter(replacementWorker).length).toBe(0);
  await expect(dialog.getByText('Replacement canceled. Your page pairs are still selected.')).toBeVisible();
  await expect(button(dialog, 'Replace 1 page')).toBeFocused();
  await expect(button(dialog, 'Source page 1')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: testInfo.outputPath('narrow-retry.png') });
  const dimensions = await dialog.evaluate((element) => [element.clientWidth, element.scrollWidth]);
  expect(dimensions[1]).toBeLessThanOrEqual(dimensions[0] + 1);
  await page.evaluate(() => { window.holdReplacement = false; });
  await button(dialog, 'Replace 1 page').click();
  await expect(dialog).toHaveCount(0);
  await button(overview, 'Return to editing').click();
  const output = await PDFDocument.load(await savedPdf(page, testInfo.outputPath('narrow-guide.pdf')));
  expect(output.getPageCount()).toBe(8);
  await expect.poll(() => page.workers().filter(replacementWorker).length).toBe(0);
});

test('preserves headings on the replacement after retrying an incompatible source', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const input = await taggedPagesPdf('Original');
  const broken = await taggedPagesPdf('Malformed', { broken: true });
  const approved = await taggedPagesPdf('Approved');
  const overview = await start(page, input);
  await selectTargets(overview, '2');
  const dialog = await donors(page, overview, file('Malformed.pdf', broken));
  await dialog.getByLabel('Source page range').fill('1');
  await button(dialog, 'Select by range').click();
  await button(dialog, 'Replace 1 page').click();
  const failure = dialog.getByRole('alert');
  await expect(failure).toContainText('Could not replace pages.');
  await failure.getByText('Technical details', { exact: true }).click();
  await expect(failure.locator('p[lang=en]')).toContainText('replacement reading structure could not be matched');
  await expect(button(dialog, 'Source page 1')).toHaveAttribute('aria-pressed', 'true');
  await button(dialog, 'Remove source Malformed.pdf').click();
  await dialog.getByLabel('Add source PDFs').setInputFiles(file('Approved.pdf', approved));
  await dialog.getByLabel('Source page range').fill('2');
  await button(dialog, 'Select by range').click();
  await button(dialog, 'Replace 1 page').click();
  await expect(dialog).toHaveCount(0);
  await button(overview, 'Return to editing').click();
  const bytes = await savedPdf(page, testInfo.outputPath('tagged-replacement.pdf'));
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const pdf = await loading.promise, second = await pdf.getPage(2);
    const roles = (value) => [value?.role, ...(value?.children ?? []).flatMap(roles)];
    expect(await words(pdf, 1)).toContain('Original page 1');
    expect(await words(pdf, 2)).toContain('Approved page 2');
    expect(roles(await second.getStructTree())).toContain('H1');
    expect((await second.getAnnotations()).filter(({ url }) => url === 'https://example.com/handbook')).toHaveLength(1);
  } finally { await loading.destroy(); }
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.catalog.has(name('StructTreeRoot'))).toBe(true);
});
