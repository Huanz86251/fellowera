// Open CSV and Excel files, switch language, then open the export dialog.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { utils, write } from 'xlsx';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass locale IDs.');
const base = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const root = process.env.STRATA_LOCALE_ROOT || new URL('..', import.meta.url).pathname;
const workbook = utils.book_new();
utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Name', 'Score'], ['Ada', 7], ['Lin', 9]]), 'Records');
const excel = write(workbook, { type: 'buffer', bookType: 'xlsx' });
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER || undefined });
let failed = false;
try {
  for (const id of ids) for (const format of ['csv', 'xlsx']) {
    const locale = webLocales.find(item => item.id === id);
    if (!locale || id === 'en' || id === 'zh') throw new Error(`Invalid locale: ${id}`);
    const messages = JSON.parse(await readFile(resolve(root, 'src/app/locales', `${id}.json`), 'utf8'));
    const copy = await webCopyWithMessages(id, messages);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(20000);
    try {
      await page.goto(`${base}/${format === 'xlsx' ? 'excel' : 'csv'}-viewer-en.html`, { waitUntil: 'domcontentloaded' });
      await page.getByLabel(format === 'xlsx' ? 'Choose Excel file' : 'Choose CSV or TSV file', { exact: true }).setInputFiles({ name: `records.${format}`, mimeType: format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv', buffer: format === 'xlsx' ? excel : Buffer.from('Name,Score\nAda,7\nLin,9\n') });
      await page.locator('[data-cell="A2"]').waitFor();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      const retained = (await page.locator('[data-cell="A2"]').innerText()).includes('Ada');
      const label = copy.messages['Export table'];
      await page.getByRole('button', { name: label, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: label, exact: true });
      await dialog.waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (!retained || overflow) failed = true;
      console.log(JSON.stringify({ locale: id, format, label, retained, dialog: true, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, format, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
