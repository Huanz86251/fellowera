import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { absoluteWebAddress, relativeWebBase, relativeWebLinksPdf, relativeWebPath } from '../pdf-relative-web-links-fixture.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const destination = (host) => new URL(relativeWebPath, relativeWebBase(host)).href;

function outsideRequests(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const addresses = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) addresses.push(request.url());
  });
  return addresses;
}

async function download(page, control, path) {
  const pending = page.waitForEvent('download');
  await control.click();
  const delivered = await pending;
  const bytes = await readFile(await delivered.path());
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(path, bytes);
  return bytes;
}

async function readLinks(bytes, numbers) {
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const links = await Promise.all(numbers.map(async (number) => {
      const page = await pdf.getPage(number);
      const annotations = await page.getAnnotations();
      return annotations.filter(({ unsafeUrl }) => unsafeUrl).map(({ unsafeUrl, url }) => [unsafeUrl, url]);
    }));
    return { pages: pdf.numPages, links };
  } finally { await task.destroy(); }
}

test('keeps source web addresses in the combined download and withholds a copy with an unverified chained action', async ({ page, baseURL }, proof) => {
  const [first, second, compound] = await Promise.all([
    relativeWebLinksPdf(),
    relativeWebLinksPdf({ label: 'Appendix', host: 'delivery', wrapped: ['Base'] }),
    relativeWebLinksPdf({ label: 'Correction', host: 'handoff', compound: 'next' }),
  ]);
  const outside = outsideRequests(page, baseURL);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles([
    file('Incoming', first), file('Delivery', second), file('Compound', compound),
  ]);
  const dialog = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  const review = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
  await button(dialog, 'Review combined PDF').click();
  await expect(dialog.getByRole('alert')).toContainText('Compound.pdf');
  await expect(dialog.getByRole('alert')).toContainText('A web link could not be kept with its original address.');
  await expect(review).toHaveCount(0);
  await button(dialog, 'Remove source Compound.pdf').click();
  await button(dialog, 'Review combined PDF').click();
  await expect(review.getByText('6 pages from 2 files')).toBeVisible();
  const bytes = await download(page, button(review, 'Download combined PDF'), proof.outputPath('relative-links-combined.pdf'));
  const doc = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
  expect(doc.catalog.has(PDFName.of('StructTreeRoot'))).toBe(true);
  expect(doc.getForm().getFields().map((field) => field.getText()).sort()).toEqual(['00041', '00073']);
  expect(await readLinks(bytes, [1, 4])).toEqual({
    pages: 6, links: ['incoming', 'delivery'].map((host) => [
      [destination(host), destination(host)], [absoluteWebAddress, absoluteWebAddress],
    ]),
  });
  expect(outside).toEqual([]);
});

test('keeps separate donor web addresses on insertion and restores the exact host on undo', async ({ page, baseURL }, proof) => {
  test.setTimeout(60_000);
  const [host, first, second] = await Promise.all(['incoming', 'delivery', 'handoff'].map((host) =>
    relativeWebLinksPdf({ host, relativeOnly: true, wrapped: host === 'handoff' ? ['URI'] : [] })));
  const outside = outsideRequests(page, baseURL);
  await page.goto(toolHref('insert-pdf-pages', 'en'));
  const picker = page.waitForEvent('filechooser');
  await button(page, 'Choose PDF').click();
  await (await picker).setFiles(file('Host', host));
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages', exact: true });
  await importer.getByLabel('Add source PDFs', { exact: true }).setInputFiles([file('Delivery', first), file('Handoff', second)]);
  for (const name of ['Delivery', 'Handoff']) {
    const source = button(importer, 'Review source ' + name + '.pdf');
    await source.click();
    await expect(source).toContainText('0 of 2 selected');
    await button(importer, 'Select all pages').click();
    await expect(source).toContainText('2 of 2 selected');
  }
  await importer.getByRole('textbox', { name: 'Insert before page', exact: true }).fill('3');
  await button(importer, 'Insert 4 pages').click();
  await expect(importer).toHaveCount(0);
  await button(page.getByRole('dialog', { name: 'Page overview', exact: true }), 'Return to editing').click();
  const save = button(page, 'Download PDF');
  const bytes = await download(page, save, proof.outputPath('relative-links-inserted.pdf'));
  expect(await readLinks(bytes, [1, 3, 5])).toEqual({
    pages: 6,
    links: [[[relativeWebPath, destination('incoming')]], ...['delivery', 'handoff'].map((host) => [
      [destination(host), destination(host)],
    ])],
  });
  await button(page, 'Undo PDF edit').click();
  expect(await download(page, save, proof.outputPath('relative-links-undo.pdf'))).toEqual(Buffer.from(host));
  expect(outside).toEqual([]);
});
