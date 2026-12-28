import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { bookmarkCapturedTitle, bookmarkControlTitle, bookmarkUserUnitPdf } from '../pdf-bookmark-user-unit-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const bookmarks = (page) => page.getByRole('complementary', { name: 'Browse document', exact: true });
const editor = (page) => page.getByRole('complementary', { name: 'Edit options', exact: true });

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Field inspection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await expect(button(bookmarks(page), bookmarkControlTitle)).toBeVisible();
}

async function download(page, path) {
  const event = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const saved = await event;
  await saved.saveAs(path);
  return readFile(path);
}

test('restores the captured PDF bookmark zoom on a rotated page with a nondefault UserUnit', async ({ page, baseURL }, proof) => {
  test.setTimeout(60_000);
  const unit = 1.25;
  const source = await bookmarkUserUnitPdf(unit);
  const requests = unexpectedPdfRequests(page, baseURL);
  await writeFile(proof.outputPath('source.pdf'), source);
  await open(page, source);
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 2 of 4');
  await button(bookmarks(page), 'Edit bookmarks').click();
  const paper = page.locator('.edit-sheet img');
  await expect(paper).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Page zoom', { exact: true }).selectOption('2');
  const expectedEditWidth = (429 - 12) * 96 / 72 * 2;
  await expect.poll(async () => Math.abs((await paper.boundingBox()).width - expectedEditWidth)).toBeLessThan(4);
  const wanted = await page.locator('.edit-stage').evaluate((stage) => {
    // The editor scrolls through a continuous run of pages. Offset within the active sheet.
    const active = stage.querySelector('.edit-sheet').getBoundingClientRect();
    const frame = stage.getBoundingClientRect();
    stage.scrollBy(active.left - frame.left + 155, active.top - frame.top + 165);
    const clip = stage.getBoundingClientRect();
    const rect = stage.querySelector('.edit-sheet').getBoundingClientRect();
    return { x: clip.left - rect.left, y: clip.top - rect.top, width: rect.width };
  });
  expect(wanted.x).toBeGreaterThan(80);
  expect(wanted.y).toBeGreaterThan(80);
  await button(editor(page), 'Add bookmark').click();
  const dialog = page.getByRole('dialog', { name: 'Add bookmark', exact: true });
  await dialog.getByLabel('Bookmark title').fill(bookmarkCapturedTitle);
  await dialog.getByLabel('Destination').selectOption('view');
  await button(dialog, 'Add bookmark').click();
  await expect(button(editor(page), bookmarkCapturedTitle)).toBeVisible();
  await download(page, proof.outputPath('saved.pdf'));

  await button(page, 'Undo PDF edit').click();
  await expect(button(editor(page), bookmarkCapturedTitle)).toHaveCount(0);
  expect(await download(page, proof.outputPath('undo.pdf'))).toEqual(Buffer.from(source));
  await button(page, 'Redo PDF edit').click();
  await expect(button(editor(page), bookmarkCapturedTitle)).toBeVisible();
  const redone = await download(page, proof.outputPath('redo.pdf'));

  const task = getDocument({ data: Uint8Array.from(redone), verbosity: 0 });
  let destination, pageNumber, expectedZoom, point;
  try {
    const pdf = await task.promise;
    destination = (await pdf.getOutline()).find(({ title }) => title === bookmarkCapturedTitle).dest;
    pageNumber = await pdf.getPageIndex(destination[0]) + 1;
    const reference = await pdf.getPage(pageNumber);
    expect(reference.userUnit).toBe(unit);
    expect(reference.rotate).toBe(90);
    const base = reference.getViewport({ scale: 1 });
    expectedZoom = wanted.width / base.width;
    point = reference.getViewport({ scale: expectedZoom }).convertToPdfPoint(wanted.x, wanted.y);
  } finally { await task.destroy(); }
  await open(page, redone);
  await button(bookmarks(page), bookmarkControlTitle).click();
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 1 of 4');
  await button(bookmarks(page), bookmarkCapturedTitle).click();
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 2 of 4');
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  const reopened = page.locator('.pdf-sheet[data-pdf-paper="2"] canvas');
  await expect(reopened).toBeVisible();
  const reopenedWidth = (await reopened.boundingBox()).width;
  await writeFile(proof.outputPath('geometry.json'), JSON.stringify({
    wanted, pageNumber, unit, destination: destination.slice(1), expectedZoom, point, reopenedWidth,
  }, null, 2) + '\n');
  expect(pageNumber).toBe(2);
  expect(destination[1].name).toBe('XYZ');
  expect(destination[2]).toBeCloseTo(point[0], 0);
  expect(destination[3]).toBeCloseTo(point[1], 0);
  expect(destination[4]).toBeCloseTo(expectedZoom, 4);
  expect(Math.abs(reopenedWidth - wanted.width)).toBeLessThan(2);
  expect(requests).toEqual([]);
});
