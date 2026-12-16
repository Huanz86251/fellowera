import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { Workbook } from '../../src/spreadsheet/book.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';

const root = process.argv[2];
if (!root || !path.isAbsolute(root)) throw new Error('Supply an absolute scratch directory.');
await mkdir(root, { recursive: true });
const base = process.env.STRATA_TEST_URL ?? 'http://127.0.0.1:4174/';
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
const source = path.join(root, 'quarter-million.xlsx');
const sample = path.join(root, 'microsoft-financial-sample.xlsx');
const summary = { input: null, requests: [], errors: [] };
const string = (raw) => ({ type: 's', raw });

function* rows() {
  yield ['Plant', 'Quantity', 'Lot', 'Status'].map(string);
  for (let row = 1; row < 250_000; row++) {
    yield [string('扁柏 ' + row), { type: 'n', raw: String(row) }, string(String(row).padStart(7, '0')),
      string(row % 400 === 0 ? 'Review' : 'Ready')];
  }
}

try {
  const existing = await stat(source).catch(() => null);
  if (!existing) {
    const result = await makeExcel({ rows: rows(), sheetName: '库存', width: 4 });
    await writeFile(source, new Uint8Array(await result.blob.arrayBuffer()));
  }
  summary.input = { bytes: (await stat(source)).size, rows: 250_000, cells: 1_000_000 };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const liveWorkers = new Set();
  page.on('worker', (worker) => { liveWorkers.add(worker); worker.on('close', () => liveWorkers.delete(worker)); });
  page.on('pageerror', (error) => summary.errors.push(error.message));
  page.on('request', (request) => {
    if (!request.url().startsWith('blob:') && (new URL(request.url()).origin !== new URL(base).origin || request.method() !== 'GET')) {
      summary.requests.push([request.method(), request.url()]);
    }
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const cell = (address) => page.locator('[data-cell="' + address + '"]');
  const info = page.locator('.sheet-status');
  page.setDefaultTimeout(90_000);
  await page.goto(new URL('./?lang=en', base).href);
  let start = performance.now();
  await page.getByLabel('Choose a local file').setInputFiles(source);
  await cell('A1').waitFor();
  summary.openMs = Math.round(performance.now() - start);
  summary.gridCells = await page.locator('.sheet-cell').count();

  start = performance.now();
  await page.getByLabel('Go to cell address').fill('B249999');
  await button('Go').click();
  await cell('B249999').waitFor();
  summary.seekMs = Math.round(performance.now() - start);
  if ((await cell('B249999').textContent()).trim() !== '249998') throw new Error('Wrong tail row.');
  await page.screenshot({ path: path.join(root, 'workbook-large.png') });

  start = performance.now();
  await button('Sort column B').click();
  await page.getByRole('button', { name: 'B ↑ sort', exact: true }).waitFor();
  await button('Sort column B').click();
  await cell('B250000').waitFor();
  summary.sortMs = Math.round(performance.now() - start);
  if ((await cell('B250000').textContent()).trim() !== '249999') throw new Error('Sort failed.');
  await button('B ↓ sort').click();

  start = performance.now();
  await button('Filter').click();
  await page.getByLabel('Column (such as B)').fill('D');
  await page.getByLabel('Condition').selectOption('equals');
  await page.getByLabel('Match value').fill('Review');
  await page.getByLabel('Keep the first row as headers').check();
  await button('Apply filter').click();
  await info.getByText(/625 \/ 250,000 rows/).waitFor();
  summary.filterMs = Math.round(performance.now() - start);
  await button('D filter').click();
  await cell('B2').dblclick();
  await page.getByLabel('Cell value').fill('42');
  await button('Apply cell edit').click();
  await cell('B2').filter({ hasText: /^42$/ }).waitFor();
  start = performance.now();
  const [saved] = await Promise.all([page.waitForEvent('download'), button('Download copy').click()]);
  const output = path.join(root, 'quarter-million.edited.xlsx');
  await saved.saveAs(output);
  summary.saveMs = Math.round(performance.now() - start);
  start = performance.now();
  const { book } = await Workbook.open(new File([await readFile(output)], 'quarter-million.edited.xlsx'));
  summary.reopenMs = Math.round(performance.now() - start);
  if (book.value({ row: 1, col: 1 }).cell?.raw !== '42' || book.value({ row: 249_998, col: 2 }).text !== '0249998') {
    throw new Error('Exported workbook changed an unexpected value.');
  }

  await button('Close file').click();
  await page.getByRole('heading', { name: 'Work with files in your browser' }).waitFor();
  summary.workersAfterClose = liveWorkers.size;
  summary.storage = await page.evaluate(async () => ({
    local: localStorage.length, session: sessionStorage.length, databases: (await indexedDB.databases()).length,
  }));
  if (await stat(sample).catch(() => null)) {
    await page.getByLabel('Choose a local file').setInputFiles(sample);
    await cell('A1').waitFor();
    summary.publicSample = { heading: await cell('A1').textContent(), tabs: await page.locator('.sheet-tabs button').allTextContents(),
      bytes: (await stat(sample)).size };
    await page.screenshot({ path: path.join(root, 'workbook-microsoft.png') });
    await cell('A2').dblclick();
    await page.getByLabel('Cell value').fill('Verified sample');
    await button('Apply cell edit').click();
    await cell('A2').filter({ hasText: /^Verified sample$/ }).waitFor();
    const [download] = await Promise.all([page.waitForEvent('download'), button('Download copy').click()]);
    await download.saveAs(path.join(root, 'microsoft-financial-sample.edited.xlsx'));
  }
  if (summary.errors.length || summary.requests.length || summary.workersAfterClose || Object.values(summary.storage).some(Boolean)) {
    throw new Error('Workbook session or output invariants failed.');
  }
} finally {
  await writeFile(path.join(root, 'workbook-scale.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(JSON.stringify(summary) + '\n');
  await browser.close();
}
