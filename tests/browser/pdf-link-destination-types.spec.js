import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { typedLinkDestinationsPdf, typedLinkPassword } from '../pdf-link-destination-types-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

for (const protectedReader of [false, true]) {
  const variant = protectedReader ? 'protected' : 'plain';
  test(`follows type-specific native PDF page links in a ${variant} file`, async ({ page, baseURL }, proof) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const bytes = Buffer.from(await typedLinkDestinationsPdf({ protectedReader }));
    await writeFile(proof.outputPath(`${variant}-supplied.pdf`), bytes);
    const outside = unexpectedPdfRequests(page, baseURL);
    await page.goto('./?lang=en');
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Inspection references.pdf', mimeType: 'application/pdf', buffer: bytes,
    });
    if (protectedReader) {
      const unlock = page.getByRole('dialog', { name: 'Unlock PDF', exact: true });
      await unlock.getByLabel('PDF password').fill(typedLinkPassword);
      await button(unlock, 'Unlock').click();
      await expect(page.locator('.pdf-copy-restricted')).toBeVisible();
      await expect(button(page, 'Edit PDF')).toBeDisabled();
    }
    const position = page.locator('.pdf-location-count');
    await expect(position).toHaveText('Page 1 of 4');
    const face = page.locator('.pdf-stage');
    await expect(face.getByRole('link', { name: 'Open link External URI', exact: true })).toHaveAttribute('href', 'https://example.invalid/reference');
    for (const [link, target] of [['Legacy C same spelling', 3], ['Modern B', 2], ['Legacy action C', 3], ['Modern D', 4]]) {
      await button(face, link).click();
      await expect(position).toHaveText(`Page ${target} of 4`);
      await expect(page.locator(`[data-pdf-paper="${target}"] canvas`)).toBeVisible();
      await button(page, 'Previous PDF view').click();
      await expect(position).toHaveText('Page 1 of 4');
    }
    const request = page.waitForEvent('download');
    await button(page, 'Download this PDF').click();
    const delivered = await request;
    const path = proof.outputPath(`${variant}-delivered.pdf`);
    await delivered.saveAs(path);
    expect(await readFile(path)).toEqual(bytes);
    expect(outside).toEqual([]);
  });
}
