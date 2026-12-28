import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openingRectangleCases, openingRectanglePdf } from '../pdf-opening-rectangle-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

async function projectedRectangle(bytes) {
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const [ref, mode, x0, y0, x1, y1] = (await pdf.getOpenAction()).get('dest');
    expect(mode.name).toBe('FitR');
    const page = await pdf.getPage((await pdf.getPageIndex(ref)) + 1);
    const base = page.getViewport({ scale: 1 });
    const [ax, ay] = base.convertToViewportPoint(x0, y0);
    const [bx, by] = base.convertToViewportPoint(x1, y1);
    return { origin: [Math.min(ax, bx) / base.width, Math.min(ay, by) / base.height],
      size: [Math.abs(ax - bx) / base.width, Math.abs(ay - by) / base.height] };
  } finally { await loading.destroy(); }
}

for (const spec of openingRectangleCases) test(`centers a FitR opening view for a ${spec.label}`, async ({ page, baseURL }, proof) => {
  await page.setViewportSize(spec.workspace);
  const requests = unexpectedPdfRequests(page, baseURL);
  const bytes = await openingRectanglePdf(spec);
  const projection = await projectedRectangle(bytes);
  await writeFile(proof.outputPath(`page-${spec.page}-source.pdf`), bytes);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Inspection details.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await expect(page.locator('.pdf-location-count')).toHaveText(`Page ${spec.page} of 4`);
  const stage = page.locator('.pdf-stage');
  await expect(stage.locator(`[data-pdf-paper="${spec.page}"] canvas`)).toBeVisible({ timeout: 15_000 });
  const measure = () => stage.evaluate((frame, { number, origin, size }) => {
    const paper = frame.querySelector(`[data-pdf-paper="${number}"]`).getBoundingClientRect();
    const bounds = frame.getBoundingClientRect();
    const viewport = [frame.clientWidth, frame.clientHeight];
    const left = paper.left - bounds.left - frame.clientLeft + origin[0] * paper.width;
    const top = paper.top - bounds.top - frame.clientTop + origin[1] * paper.height;
    const extent = [size[0] * paper.width, size[1] * paper.height];
    const center = [left + extent[0] / 2, top + extent[1] / 2];
    return { viewport, center, extent, scroll: [frame.scrollLeft, frame.scrollTop] };
  }, { number: spec.page, ...projection });
  // The toolbar can resize the stage while the old canvas is still visible.
  // Require the same centered geometry on two successive measurements.
  let geometry;
  await expect(async () => {
    const previous = geometry;
    geometry = await measure();
    expect(geometry.viewport[spec.spare] - geometry.extent[spec.spare]).toBeGreaterThan(120);
    expect(Math.abs(geometry.center[0] - geometry.viewport[0] / 2)).toBeLessThan(2);
    expect(Math.abs(geometry.center[1] - geometry.viewport[1] / 2)).toBeLessThan(2);
    expect(geometry).toEqual(previous);
  }).toPass({ timeout: 5000 });
  await writeFile(proof.outputPath(`page-${spec.page}-geometry.json`), JSON.stringify(geometry, null, 2) + '\n');
  expect(requests).toEqual([]);
});
