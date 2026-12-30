import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { fourSampleTiff, numberedPdf, twoPageTiff } from '../pdf-copy-fixture.mjs';
import { srgbProfile } from '../../src/pdf/archive/srgb.js';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (page, name) => page.getByRole('button', { name, exact: true }).last();
const pageWidths = doc => doc.getPages().map(page => page.getWidth());

async function open(page, route, buffer, name = 'example.pdf', mimeType = 'application/pdf') {
  await page.goto('./' + route);
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType, buffer });
}
async function download(page, name = 'Download PDF copy') {
  const [item] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return PDFDocument.load(await readFile(await item.path()));
}

test('repair accepts a damaged PDF before opening and downloads a verified four-page copy', async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await open(page, 'pdf-editor-en.html#tool=repair', await numberedPdf({ damaged: true }));
  await expect(page.getByText(/Missing content may be lost/)).toBeVisible();
  await button(page, 'Create PDF').click();
  expect(pageWidths(await download(page))).toEqual([264, 268, 272, 276]);
  expect(unexpected).toEqual([]);
});

test('grayscale print copy keeps the paper sizes and uses one DeviceGray image per page', async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await open(page, 'compress-pdf-en.html', await numberedPdf());
  await button(page, 'Grayscale PDF').click();
  await expect(page.getByText(/Forms and links will no longer work/)).toBeVisible();
  await button(page, 'Create PDF').click();
  const doc = await download(page);
  expect(pageWidths(doc)).toEqual([264, 268, 272, 276]);
  const colors = doc.context.enumerateIndirectObjects().map(([, item]) => item.dict?.get(PDFName.of('ColorSpace'))?.toString());
  expect(colors.filter(Boolean)).toEqual(Array(4).fill('/DeviceGray'));
  expect(unexpected).toEqual([]);
});

test('one TIFF file adds every scan with the appropriate orientation', async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await open(page, 'jpg-to-pdf-en.html', twoPageTiff({ deflate: true }), 'scan.tif', 'image/tiff');
  await expect(page.locator('.photo-pdf-row')).toHaveCount(2);
  await button(page, 'Create PDF').click();
  const doc = await download(page, 'Download PDF');
  expect(doc.getPages().map(page => page.getWidth() > page.getHeight())).toEqual([true, false]);
  expect(unexpected).toEqual([]);
});

test('CMYK TIFF print scans convert to PDF in the local worker', async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await open(page, 'jpg-to-pdf-en.html', fourSampleTiff(), 'print.tif', 'image/tiff');
  await expect(page.locator('.photo-pdf-row')).toHaveCount(1);
  await button(page, 'Create PDF').click();
  expect((await download(page, 'Download PDF')).getPageCount()).toBe(1);
  expect(unexpected).toEqual([]);
});

test('tagged TIFF scans remain downloadable if the local color reader cannot load', async ({ page, baseURL }) => {
  const unexpected = unexpectedPdfRequests(page, baseURL);
  const requests = [];
  await page.route(/qcms_bg(?:-[\w-]+)?\.wasm(?:\?|$)/u, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('import')) return route.continue();
    requests.push(url.origin);
    return route.fulfill({ status: 503, body: '' });
  });
  const input = fourSampleTiff({ extra: 2, profiles: [{ bytes: srgbProfile() }] });
  await open(page, 'jpg-to-pdf-en.html', input, 'profiled.tif', 'image/tiff');
  await expect(page.locator('.photo-pdf-row')).toHaveCount(1);
  await button(page, 'Create PDF').click();
  expect((await download(page, 'Download PDF')).getPageCount()).toBe(1);
  expect(requests).toEqual([new URL(baseURL).origin]);
  expect(unexpected).toEqual([]);
});

test('reverse all pages is independent of selection, downloadable and undoable', async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await open(page, 'organize-pdf-en.html', await numberedPdf());
  const cards = page.locator('.page-overview-pick');
  await expect(cards.first()).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Reverse all pages').click();
  await expect(cards.last()).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Select all').click();
  expect(pageWidths(await download(page, 'Download selected'))).toEqual([276, 272, 268, 264]);
  await button(page, 'Undo page operation').click();
  await expect(button(page, 'Redo page operation')).toBeEnabled();
  if (await button(page, 'Select all').isEnabled()) await button(page, 'Select all').click();
  expect(pageWidths(await download(page, 'Download selected'))).toEqual([264, 268, 272, 276]);
  expect(unexpected).toEqual([]);
});
