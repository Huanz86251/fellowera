import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const withoutNewBuiltins = `delete Math.sumPrecise;
delete URL.parse;
delete Promise.withResolvers;
delete AbortSignal.any;
delete String.prototype.isWellFormed;
delete String.prototype.toWellFormed;
delete Map.groupBy;
delete Uint8Array.fromBase64;
delete Intl.Segmenter;
`;

test('opens an embedded-font PDF with the recent text and worker intrinsics unavailable', async ({ page }) => {
  test.setTimeout(75_000);
  await page.addInitScript(withoutNewBuiltins);
  const workerScripts = [];
  await page.route(/\/(?:pdf\.worker|pdf\.renderer)[^/]*\.(?:m?js)(?:\?|$)/u, async route => {
    const response = await route.fetch();
    if (response.ok()) workerScripts.push(new URL(route.request().url()).pathname);
    await route.fulfill({ response, body: withoutNewBuiltins + await response.text() });
  });
  const original = await readFile(new URL('../../public/latex/sample.pdf', import.meta.url));
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'FellowEra Quick Start.pdf', mimeType: 'application/pdf', buffer: original,
  });
  const rendered = page.locator('.pdf-sheet').first();
  await expect(rendered.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect(rendered.locator('.textLayer')).toContainText('FellowEra Quick Start');
  expect(workerScripts.some(script => /pdf\.worker/u.test(script))).toBe(true);
});
