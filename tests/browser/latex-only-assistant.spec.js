import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dock = '.evidence-dock, .evidence-context-menu';
const assistantAsset = /EvidenceEntry-|EvidenceWorkbench-|ConnectedReview-|strata-workspace-actions/i;
const question = /Ask about (?:this selection|selected drawing objects)|Ask a local assistant|Review PDF evidence/i;

function watchAssistantAssets(page) {
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (assistantAsset.test(url.pathname)) requests.push(url.pathname);
  });
  return requests;
}

async function noAssistant(page) {
  await expect(page.locator(dock)).toHaveCount(0);
  await expect(page.getByRole('button', { name: question })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: question })).toHaveCount(0);
}

for (const kind of ['json', 'jsonl']) test(kind + ' keeps selection, edit and download local without assistant entry', async ({ page }) => {
  const requested = watchAssistantAssets(page);
  const lines = kind === 'jsonl';
  await page.goto('./' + kind + '-viewer-en.html');
  await page.getByLabel(lines ? 'Choose JSONL/NDJSON file' : 'Choose JSON file', { exact: true }).setInputFiles({
    name: 'ordinary.' + kind, mimeType: lines ? 'application/x-ndjson' : 'application/json',
    buffer: Buffer.from('{"measurement":"Ordinary local value","other":42}' + (lines ? '\n' : '')),
  });
  await button(page, 'Tree diagram').click();
  const card = page.locator('[data-node-label="measurement"] .node-body');
  await card.click();
  const inspector = page.getByRole('complementary', { name: 'Selected content' });
  await expect(inspector.getByRole('heading', { name: 'measurement' })).toBeVisible();
  await card.click({ button: 'right' });
  await page.keyboard.press('Alt+Shift+Q');
  await noAssistant(page);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(download.suggestedFilename()).toBe('ordinary.' + kind);
  expect(requested).toEqual([]);
});

test('keeps native Excel cell edit and removes context and shortcut assistant entry', async ({ page }) => {
  const requested = watchAssistantAssets(page);
  await page.goto('./?lang=en');
  const { blob } = await makeExcel({ width: 1, rows: [[{ type: 's', raw: 'ID' }], [{ type: 's', raw: '0042' }]] });
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'ordinary.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await blob.arrayBuffer()),
  });
  const cell = page.locator('[data-cell="A2"]');
  await cell.click();
  await cell.click({ button: 'right' });
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Alt+Shift+Q');
  await noAssistant(page);
  await cell.dblclick();
  await page.getByLabel('Cell value').fill('0077');
  await button(page, 'Apply cell edit').click();
  await expect(cell).toHaveText('0077');
  expect(requested).toEqual([]);
});

test('keeps PDF reading and editing while removing assistant from selection and the tool finder', async ({ page }) => {
  const requested = watchAssistantAssets(page);
  await page.goto('./pdf-viewer-en.html');
  const pdf = await PDFDocument.create();
  const face = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([480, 360]).drawText('Local PDF selection', { x: 50, y: 240, font: face, size: 18 });
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'ordinary.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  const line = page.locator('.textLayer span').filter({ hasText: 'Local PDF selection' }).first();
  await expect(line).toBeVisible();
  await line.evaluate((target) => {
    const range = document.createRange();
    range.selectNodeContents(target);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await line.click({ button: 'right' });
  await page.keyboard.press('Alt+Shift+Q');
  await noAssistant(page);
  await button(page, 'Find PDF tools').click();
  const dialog = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await dialog.getByRole('combobox').fill('Review PDF evidence');
  await expect(dialog.getByRole('option', { name: question })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button(page, 'Edit PDF').click();
  await expect(page.locator('.edit-tools-bar')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.edit-sheet img').first()).toBeVisible({ timeout: 15_000 });
  await noAssistant(page);
  expect(requested).toEqual([]);
});

test('keeps Diagram selection and editable download local', async ({ page }) => {
  const requested = watchAssistantAssets(page);
  await page.goto('./?lang=en');
  const file = `<mxfile><diagram name="Diagram proof"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="shape" parent="1" vertex="1" value="Local diagram shape">
      <mxGeometry x="170" y="130" width="180" height="82" as="geometry"/>
    </mxCell>
  </root></mxGraphModel></diagram></mxfile>`;
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'ordinary.drawio', mimeType: 'application/xml', buffer: Buffer.from(file),
  });
  const intake = page.getByRole('dialog', { name: 'Open draw.io drawing', exact: true });
  await button(intake, 'Open as new drawing').click();
  const canvas = page.locator('.diagram-canvas');
  const label = canvas.getByText('Local diagram shape', { exact: true });
  await label.click();
  await expect(label.locator('..')).toHaveAttribute('data-selected', 'true');
  await label.click({ button: 'right' });
  await page.keyboard.press('Alt+Shift+Q');
  await noAssistant(page);
  await expect(button(page, 'Save editable file')).toBeVisible();
  expect(requested).toEqual([]);
});

test('opens a cold JSON document without requesting evidence, workbook, PDF or OCR assets', async ({ page }, testInfo) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'cold.json', mimeType: 'application/json', buffer: Buffer.from('{"subject":"evidence cold open","value":41}'),
  });
  await expect(page.getByText('evidence cold open', { exact: false }).first()).toBeVisible();
  expect(requests.filter((url) => /EvidenceWorkbench|EvidenceRevision|evidence-revisions|RecordedPdfSource|recorded-source|strata-workspace-actions|evidence-[\w-]+\.css|Spreadsheet-|book\.worker|PdfReader-|pdf\.worker|\/ocr\//i.test(url))).toEqual([]);
  await testInfo.attach('cold-json-requests', { body: JSON.stringify(requests, null, 2), contentType: 'application/json' });
});
