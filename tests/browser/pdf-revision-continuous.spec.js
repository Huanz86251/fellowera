import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { rasterTextPages } from './scan-fixture.js';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (where, name) => where.getByRole('button', { name, exact: true });
const file = (name, data) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(data) });
const filter = (dialog) => dialog.getByLabel('Filter by change type');

async function report(sections) {
  const pdf = await PDFDocument.create();
  for (const content of sections) {
    const page = pdf.addPage([510, 680]);
    if (Array.isArray(content)) {
      content.forEach((line, index) => page.drawText(line, { x: 44, y: 602 - index * 27, size: 13 }));
    } else {
      page.drawImage(await pdf.embedPng(content), { x: 0, y: 0, width: 510, height: 680 });
    }
  }
  return pdf.save();
}

async function setup(page, earlier, revised, { compact = false } = {}) {
  await page.getByLabel('Choose a local file').setInputFiles(file('Earlier report.pdf', earlier));
  const launch = await readerPdfTool(page, 'Compare PDF versions');
  await launch.click();
  const dialog = page.getByRole('dialog', { name: 'Compare PDF versions', exact: true });
  await dialog.getByRole('region', { name: 'Revised', exact: true }).locator('input[type=file]').setInputFiles(file('Revised report.pdf', revised));
  await dialog.getByLabel('Compare wording').selectOption('continuous');
  return dialog;
}

test('ignores pure pagination and locates the single changed threshold in both versions', async ({ page }) => {
  await page.goto('./?lang=en');
  const cover = 'Maintenance handover for the North Pump Station.';
  const scope = 'Attach the leak check sheet when the isolation permit closes.';
  const threshold = 'Acceptance threshold: 18 psi at the bypass connection.';
  const earlier = await report([[cover, scope], [threshold]]);
  const revised = await report([[cover], [scope], [threshold]]);
  const dialog = await setup(page, earlier, revised);
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByRole('status').filter({ hasText: /^No wording changes$/ })).toBeVisible();
  await filter(dialog).selectOption('text');
  await expect(dialog.getByText('No wording matches this filter.', { exact: true })).toBeVisible();
  await filter(dialog).selectOption('order');
  await expect(dialog.getByText('Added page', { exact: true })).toBeVisible();

  await button(dialog, 'Change files or page ranges').click();
  await dialog.getByRole('region', { name: 'Revised', exact: true }).locator('input[type=file]').setInputFiles(file('Amended report.pdf', await report([[cover], [scope], [threshold.replace('18', '21')]])));
  await dialog.getByLabel('Include images and layout').uncheck();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByRole('status').filter({ hasText: /^1 wording change$/ })).toBeVisible();
  await expect(dialog.locator('del')).toHaveText('18');
  await expect(dialog.locator('ins')).toHaveText('21');
  await expect(dialog.getByText('Earlier · page 2', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Revised · page 3', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Next change')).toBeDisabled();
});

test('previews both source pages of one spanning edit and exports the filtered findings and image evidence', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  const dialog = await setup(page, await report([['Use the approved evacuation'], ['route. Report to the lead.']]),
    await report([['Use the approved emergency exit. Report to the lead.']]), { compact: true });
  await dialog.getByLabel('Include images and layout').uncheck();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.locator('del')).toHaveText('evacuation route');
  await expect(dialog.locator('ins')).toHaveText('emergency exit');
  await expect(dialog.getByText('Earlier · pages 1-2', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Revised · page 1', { exact: true })).toBeVisible();
  await dialog.getByLabel('Find page or changed text').fill('2');
  await expect(dialog.locator('del')).toHaveText('evacuation route');
  const view = dialog.getByRole('group', { name: 'Comparison view' });
  await button(view, 'Pages').click();
  await dialog.getByLabel('Earlier source page').selectOption('2');
  const versions = dialog.getByRole('group', { name: 'Visible version' });
  await button(versions, 'Earlier · page 2').click();
  await expect(dialog.getByRole('img', { name: 'Earlier · page 2', exact: true })).toBeVisible();
  await button(versions, 'Revised · page 1').click();
  await expect(dialog.getByRole('img', { name: 'Revised · page 1', exact: true })).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);

  await button(dialog, 'Export report').click();
  await dialog.getByLabel('Report scope').selectOption('filtered');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 23_000 }), button(dialog, 'Download report PDF').click()]);
  const data = await readFile(await download.path());
  expect((await PDFDocument.load(data)).getPageCount()).toBeGreaterThanOrEqual(2);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('continuous-wording.pdf'), data);
    await page.screenshot({ path: evidence.outputPath('continuous-wording.png') });
  }
  expect(unexpected).toEqual([]);
});

test('shows limited wording coverage for a scan and reuses OCR when requested', async ({ page }) => {
  await page.goto('./?lang=en');
  const front = ['Maintenance handover for the North Pump Station.'];
  const end = ['Check the approved installation before releasing the permit.'];
  const [scan] = await rasterTextPages(page, [['Inspection record', 'Delivery date: 3 December']]);
  const dialog = await setup(page, await report([front, ['Inspection record', 'Delivery date: 22 November'], end]), await report([front, scan, end]));
  await dialog.getByLabel('Include images and layout').uncheck();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByRole('status').filter({ hasText: /^Some wording needs checking$/ })).toBeVisible();
  await expect(dialog.getByText('Some wording near these pages could not be checked. Revised · Page 2', { exact: true })).toBeVisible();
  await expect(dialog.locator('del,ins')).toHaveCount(0);
  await button(dialog, 'Change files or page ranges').click();
  await dialog.getByLabel('Scan recognition').selectOption('missing');
  await button(dialog, 'Compare versions').click();
  await expect(dialog.locator('del')).toHaveText('22 November');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  await expect(dialog.getByText('Revised page 2 · Wording comes from OCR.', { exact: true })).toBeVisible();
});
