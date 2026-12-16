import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { protectedPageReorderPdf, protectedReorderPassword as password } from '../pdf-protected-page-reorder-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function openEncrypted(page, path) {
  await page.locator('input[type=file]').first().setInputFiles(path);
  const prompt = page.getByRole('dialog', { name: 'Unlock PDF', exact: true });
  await prompt.getByLabel('PDF password').fill(password);
  await button(prompt, 'Unlock').click();
  await expect(prompt).toHaveCount(0);
}

async function layoutOf(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), password, verbosity: 0 });
  try {
    const doc = await task.promise;
    const result = [];
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      result.push({ object: page.ref.num, rotation: page.rotate, crop: page.view,
        text: (await page.getTextContent()).items.map(({ str }) => str).join(' ').trim() });
    }
    return { labels: await doc.getPageLabels(), pages: result };
  } finally { await task.destroy(); }
}

test('retains original page geometry when reordering a protected PDF with assembly permission', async ({ page, baseURL }, proof) => {
  test.setTimeout(50_000);
  const source = Buffer.from(await protectedPageReorderPdf());
  const original = proof.outputPath('source.pdf');
  await writeFile(original, source);
  await page.setViewportSize({ width: 1440, height: 900 });
  const outside = unexpectedPdfRequests(page, baseURL);
  await page.goto(toolHref('organize-pdf', 'en'));
  await openEncrypted(page, original);
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await expect(overview).toBeVisible({ timeout: 25_000 });
  await button(overview, 'Clear selection').click();
  await overview.locator('.page-overview-pick').nth(2).click();
  await button(overview, 'Move pages').click();
  const move = page.getByRole('dialog', { name: 'Move selected pages', exact: true });
  await move.getByLabel('Move to position', { exact: true }).fill('1');
  await button(move, 'Move selected').click();
  await expect(move).toHaveCount(0);
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();

  async function download(name) {
    const requested = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const path = proof.outputPath(name);
    await (await requested).saveAs(path);
    return path;
  }
  const saved = await download('browser-moved.pdf');
  await button(page, 'Undo PDF edit').click();
  const undo = await download('browser-undo.pdf');
  expect(await readFile(undo)).toEqual(source);

  await page.goto('./?lang=en');
  await openEncrypted(page, saved);
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 3 of 4');
  await button(page, 'Previous PDF page').click();
  await button(page, 'Previous PDF page').click();
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 1 of 4');
  const label = await page.locator('.pdf-location-label').textContent();
  const before = await layoutOf(source);
  const after = await layoutOf(await readFile(saved));
  await writeFile(proof.outputPath('browser-readback.json'), JSON.stringify({ label, before, after, outside }, null, 2) + '\n');
  expect(outside).toEqual([]);
  const order = [2, 0, 1, 3];
  expect(after.pages).toEqual(order.map((index) => before.pages[index]));
  expect(after.labels).toEqual(order.map((index) => before.labels[index]));
  expect(label).toBe('Sheet C');
});
