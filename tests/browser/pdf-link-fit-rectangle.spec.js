import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { linkRectanglePdf, linkTitle, pointDestination, pointLinkTitle, rectangle } from '../pdf-link-fit-rectangle-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

async function projectTarget(bytes, label) {
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const annotations = await (await pdf.getPage(1)).getAnnotations();
    const link = annotations.find(({ contentsObj }) => contentsObj?.str === label);
    const [ref, mode, ...values] = link.dest;
    const number = (await pdf.getPageIndex(ref)) + 1;
    const target = await pdf.getPage(number);
    const base = target.getViewport({ scale: 1 });
    const [left, top] = base.convertToViewportPoint(values[0], values[1]);
    const end = mode.name === 'FitR' ? base.convertToViewportPoint(values[2], values[3]) : [left, top];
    return {
      x: Math.min(left, end[0]) / base.width, y: Math.min(top, end[1]) / base.height,
      width: Math.abs(left - end[0]) / base.width, height: Math.abs(top - end[1]) / base.height,
      baseWidth: base.width, crop: target.view, page: number, rotate: target.rotate, unit: target.userUnit,
      mode: mode.name, values,
    };
  } finally { await loading.destroy(); }
}

async function openFacing(page, bytes) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Linked inspection report.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  const layout = page.getByLabel('PDF page layout', { exact: true });
  await expect(layout).toHaveValue('TwoPageRight');
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 1 of 4');
  return layout;
}

async function followLink(page, label, number) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await expect(page.locator('.pdf-location-count')).toHaveText(`Page ${number} of 4`);
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
}

async function measure(stage, projection, siblingPage) {
  await expect(stage.locator(`[data-pdf-paper="${projection.page}"] canvas`)).toBeVisible();
  if (siblingPage) await expect(stage.locator(`[data-pdf-paper="${siblingPage}"] canvas`)).toBeVisible();
  await stage.page().evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return await stage.evaluate((element, { projection, siblingPage }) => {
    const paper = element.querySelector(`[data-pdf-paper="${projection.page}"]`).getBoundingClientRect();
    const siblingPaper = siblingPage && element.querySelector(`[data-pdf-paper="${siblingPage}"]`);
    const sibling = siblingPaper && siblingPaper.getBoundingClientRect();
    const view = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const width = paper.width * projection.width, height = paper.height * projection.height;
    const horizontalInsets = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const verticalInsets = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    return {
      frame: [element.clientWidth, element.clientHeight],
      interior: [element.clientWidth - horizontalInsets, element.clientHeight - verticalInsets],
      paper: [paper.width, paper.height], rectangle: [width, height],
      center: [paper.left - view.left + projection.x * paper.width + width / 2,
        paper.top - view.top + projection.y * paper.height + height / 2],
      scroll: [element.scrollLeft, element.scrollTop],
      siblingWidth: sibling?.width ?? null,
      siblingSlotWidth: siblingPaper?.closest('.pdf-arranged-slot').getBoundingClientRect().width ?? null,
      siblingOffset: sibling ? sibling.left - paper.right : null,
      sameRow: sibling ? sibling.top === paper.top : null,
    };
  }, { projection, siblingPage });
}

test('keeps a point destination and both physical pages in facing layout', async ({ page, baseURL }, proof) => {
  const bytes = await linkRectanglePdf({ includePoint: true });
  const point = await projectTarget(bytes, pointLinkTitle);
  expect(point).toMatchObject({ page: 3, mode: 'XYZ', values: pointDestination });
  const outside = unexpectedPdfRequests(page, baseURL);
  const layout = await openFacing(page, bytes);
  await followLink(page, pointLinkTitle, point.page);
  await expect(layout).toHaveValue('TwoPageRight');
  const view = await measure(page.locator('.pdf-stage'), point, 2);
  await writeFile(proof.outputPath('point.json'), JSON.stringify({ point, view, outside }, null, 2) + '\n');
  expect(Math.abs(view.paper[0] - point.baseWidth * pointDestination[2])).toBeLessThan(1);
  for (const coordinate of view.center) expect(Math.abs(coordinate - 12)).toBeLessThan(2);
  expect(view.siblingWidth).toBe(Math.floor((view.interior[0] - 12) / 2));
  expect(view.sameRow).toBe(true);
  expect(view.siblingOffset).toBeLessThan(0);
  expect(outside).toEqual([]);
});

test('fits a native rectangle link to the whole facing reader window', async ({ page, baseURL }, proof) => {
  const bytes = await linkRectanglePdf();
  const projection = await projectTarget(bytes, linkTitle);
  expect(projection).toMatchObject({ page: 2, mode: 'FitR', values: rectangle, rotate: 90, unit: 1.25 });
  const outside = unexpectedPdfRequests(page, baseURL);
  await writeFile(proof.outputPath('source.pdf'), bytes);
  const layout = await openFacing(page, bytes);
  await followLink(page, linkTitle, projection.page);
  await expect(layout).toHaveValue('TwoPageRight');
  const stage = page.locator('.pdf-stage');
  const facing = await measure(stage, projection, 3);

  const panned = await stage.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    const { left } = element.getBoundingClientRect();
    const sibling = element.querySelector('[data-pdf-paper="3"]').getBoundingClientRect();
    return [sibling.left - left, sibling.right - left];
  });
  await expect(page.locator('.pdf-location-count')).toHaveText('Page 2 of 4');
  await layout.selectOption('SinglePage');
  await expect(stage.locator('[data-pdf-paper="3"]')).toHaveCount(0);
  const single = await measure(stage, projection);

  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download this PDF', exact: true }).click();
  const download = await pending;
  const path = proof.outputPath('downloaded.pdf');
  await download.saveAs(path);
  expect(await readFile(path)).toEqual(Buffer.from(bytes));
  await writeFile(proof.outputPath('geometry.json'), JSON.stringify({ projection, facing, panned, single, outside }, null, 2) + '\n');

  expect(facing.sameRow).toBe(true);
  expect(facing.siblingSlotWidth).toBe(Math.floor((facing.interior[0] - 12) / 2));
  expect(facing.siblingWidth).toBeGreaterThan(0);
  expect(facing.siblingWidth).toBeLessThanOrEqual(facing.siblingSlotWidth);
  expect(Math.abs(facing.siblingOffset - 12 - (facing.siblingSlotWidth - facing.siblingWidth) / 2)).toBeLessThan(1);
  expect(panned[0]).toBeGreaterThanOrEqual(0);
  expect(panned[1]).toBeLessThanOrEqual(facing.frame[0] + 1);
  expect(outside).toEqual([]);
  expect(Math.abs(single.rectangle[0] - single.interior[0])).toBeLessThan(2);
  expect(Math.abs(facing.rectangle[0] - single.rectangle[0])).toBeLessThan(2);
  for (const [index, coordinate] of facing.center.entries()) expect(Math.abs(coordinate - facing.frame[index] / 2)).toBeLessThan(2);
});
