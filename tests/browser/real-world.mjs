import { existsSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';

const suite = process.argv[2];
if (!suite) throw new Error('Pass the absolute directory containing million-notes.jsonl and tmp/pdfs.');
const output = path.join(suite, 'evidence');
await mkdir(output, { recursive: true });
const base = new URL(process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174/');
const origin = new URL(base).origin;
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER || (existsSync(chrome) ? chrome : undefined) });
const timings = {};
const failures = [];
const unexpected = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (error) => failures.push(error.message));
page.on('request', (request) => {
  if (request.url().startsWith('http') && (request.method() !== 'GET' || new URL(request.url()).origin !== origin)) {
    unexpected.push({ method: request.method(), url: request.url() });
  }
});
async function capture(name) { await page.screenshot({ path: path.join(output, name + '.png') }); }
async function openFile(filename) {
  await page.getByLabel('Choose a local file').setInputFiles(filename);
  await expect(page.getByRole('heading', { name: path.parse(filename).name, exact: true })).toBeVisible({ timeout: 30_000 });
}
async function example(name) {
  await page.locator('.sample-options summary').click();
  await page.locator('.example-menu').getByRole('button', { name }).click();
}
async function goToRecord(number) {
  await page.getByRole('button', { name: 'Jump to a record', exact: true }).click();
  await page.getByLabel('Record number or field in the current record').fill(String(number));
  await page.getByRole('button', { name: 'Jump', exact: true }).click();
}
async function findPdf(term) {
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  await page.getByLabel('Find PDF text').fill(term);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('.result-button').first()).toBeVisible({ timeout: 30_000 });
  await page.locator('.result-button').first().click();
  await expect(page.getByRole('article')).toBeVisible();
}
try {
  await page.goto(base.toString());
  await expect(page.getByRole('heading', { name: '在浏览器中处理文件', exact: true })).toBeVisible();
  await capture('home');
  await example(/周末路线/);
  await expect(page.getByRole('heading', { name: '周末路线', exact: true })).toBeVisible();
  await expect(page.locator('.tree-connections path')).toHaveCount(6);
  await capture('desktop');
  await page.getByRole('button', { name: '并排看', exact: true }).click();
  await page.getByRole('checkbox', { name: /并排查看 Alderlock/ }).check();
  await expect(page.locator('.tree-lane')).toHaveCount(2);
  await expect(page.locator('.tree-lane').last().locator('.node-root')).toContainText('Alderlock');
  await capture('comparison');
  await example(/薄荷养护/);
  const observations = page.getByRole('button', { name: '预览表格 观察', exact: true });
  await observations.click();
  await expect(page.getByRole('region', { name: '分支表格预览' }).getByRole('table')).toContainText('长出了两片新叶');
  await capture('branch-table');
  await example(/对话记录/);
  await page.getByRole('button', { name: '按对话读', exact: true }).click();
  await expect(page.locator('.message-card')).toHaveCount(2);
  await capture('conversation');

  const localized = new URL(base);
  localized.searchParams.set('lang', 'en');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(localized.toString());
  await example(/Weekend plans/);
  await expect(page.locator('.node-root')).toContainText('Larkmere');
  await capture('mobile');
  await page.setViewportSize({ width: 1440, height: 900 });

  const pdfs = path.join(suite, 'tmp', 'pdfs');
  await openFile(path.join(pdfs, 'tracemonkey.pdf'));
  await expect(page.getByText('Page 1 of 14')).toBeVisible();
  await expect(page.locator('.pdf-sheet canvas')).toBeVisible({ timeout: 30_000 });
  await capture('pdf-original');
  await findPdf('type specialization');
  await expect(page.getByRole('article')).toContainText(/type specialization/i);
  await capture('pdf-reading');

  await openFile(path.join(pdfs, 'form1040.pdf'));
  await expect(page.getByText('Page 1 of 2', { exact: true })).toBeVisible();
  await expect(page.locator('.pdf-sheet canvas')).toBeVisible();
  await findPdf('Filing Status');
  await expect(page.getByRole('article')).toContainText(/filing status/i);

  await openFile(path.join(pdfs, 'tracemonkey-scan.pdf'));
  await page.getByRole('button', { name: 'Reading', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No selectable text on this page' })).toBeVisible();
  let start = performance.now();
  await page.locator('.center-pane').getByRole('button', { name: 'Recognize page' }).click();
  await expect(page.getByRole('article')).toContainText(/JavaScript|TraceMonkey/i, { timeout: 120_000 });
  timings.englishOcrMs = Math.round(performance.now() - start);
  await capture('pdf-ocr');
  await page.getByRole('button', { name: 'Close file', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Work with files in your browser', exact: true })).toBeVisible();

  const large = path.join(suite, process.argv[3] ?? 'million-notes.jsonl');
  const source = await stat(large);
  start = performance.now();
  await openFile(large);
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  await expect(rail.locator('.rail-pagination')).toContainText('1–25 / 1,000,000', { timeout: 30_000 });
  await expect(page.locator('.node-root')).toContainText('Note 1');
  await expect(rail.locator('.rail-item')).toHaveCount(25);
  timings.largeJsonl = { bytes: source.size, lines: 1_000_000, firstPageMs: Math.round(performance.now() - start) };
  start = performance.now();
  await goToRecord(999999);
  await expect(page.locator('.node-root')).toContainText('Note 999999');
  timings.largeJsonl.seekMs = Math.round(performance.now() - start);
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByLabel('Sort by field').fill('score');
  await page.getByLabel('Direction').selectOption('true');
  start = performance.now();
  await page.getByRole('button', { name: 'Apply order', exact: true }).click();
  await expect(rail.locator('.rail-item').first()).toContainText('Note 1000000', { timeout: 120_000 });
  timings.largeJsonl.fullSortMs = Math.round(performance.now() - start);
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByLabel('Sort by field').fill('');
  await page.getByRole('button', { name: 'Apply order', exact: true }).click();
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByLabel('Field', { exact: true }).fill('status');
  await page.getByLabel('Value', { exact: true }).fill('flag');
  start = performance.now();
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(rail.getByText('Found 1,000 records', { exact: true })).toBeVisible({ timeout: 120_000 });
  timings.largeJsonl.fullFilterMs = Math.round(performance.now() - start);
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByLabel('Sort by field').fill('score');
  await page.getByLabel('Direction').selectOption('true');
  start = performance.now();
  await page.getByRole('button', { name: 'Apply order', exact: true }).click();
  await expect(rail.locator('.rail-item').first()).toContainText('Note 1000000', { timeout: 120_000 });
  timings.largeJsonl.filteredSortMs = Math.round(performance.now() - start);
  await rail.locator('.rail-item').first().click();
  await expect(page.locator('.node-root')).toContainText('Note 1000000');
  await capture('million-records');
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByLabel('Sort by field').fill('');
  await page.getByRole('button', { name: 'Apply order', exact: true }).click();
  await rail.getByRole('button', { name: 'Reset', exact: true }).click();
  await goToRecord(318001);
  await rail.locator('.rail-item[aria-current="true"]').click();
  await expect(page.locator('.syntax')).toHaveText('malformed line for validation');
  await page.getByRole('button', { name: 'Close file', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Work with files in your browser', exact: true })).toBeVisible();
  const storage = await page.evaluate(async () => ({
    local: localStorage.length, session: sessionStorage.length, dbs: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
  }));
  expect(storage).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
  expect(failures).toEqual([]);
  expect(unexpected).toEqual([]);
  const evidence = { chromium: browser.version(), origin, path: base.pathname, timings, storage, pageErrors: failures, unexpectedRequests: unexpected };
  await writeFile(path.join(output, 'real-world.json'), JSON.stringify(evidence, null, 2) + '\n');
  process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
} catch (error) {
  await capture('real-world-failure');
  console.error({ failures, unexpected, timings });
  throw error;
} finally { await browser.close(); }
