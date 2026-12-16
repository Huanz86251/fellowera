// Open JSON and JSONL, switch language, and display the records as a table.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass locale IDs.');
const base = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const root = process.env.STRATA_LOCALE_ROOT || new URL('..', import.meta.url).pathname;
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER || undefined });
let failed = false;
try {
  for (const id of ids) for (const format of ['json', 'jsonl']) {
    const locale = webLocales.find(item => item.id === id);
    if (!locale || id === 'en' || id === 'zh') throw new Error(`Invalid locale: ${id}`);
    const messages = JSON.parse(await readFile(resolve(root, 'src/app/locales', `${id}.json`), 'utf8'));
    const copy = await webCopyWithMessages(id, messages);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(20000);
    try {
      await page.goto(`${base}/${format}-viewer-en.html`, { waitUntil: 'domcontentloaded' });
      const name = `locale-records.${format}`;
      const contents = format === 'json' ? '[{"name":"Ada","score":7},{"name":"Lin","score":9}]' : '{"name":"Ada","score":7}\n{"name":"Lin","score":9}\n';
      await page.getByLabel(format === 'json' ? 'Choose JSON file' : 'Choose JSONL/NDJSON file', { exact: true }).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(contents) });
      await page.getByRole('heading', { name: 'locale-records', exact: true }).waitFor();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      const label = copy.messages['Read as a table'];
      await page.getByRole('button', { name: label, exact: true }).click();
      const table = page.getByRole('table');
      await table.waitFor();
      const retained = await page.getByRole('heading', { name: 'locale-records', exact: true }).isVisible();
      const values = await table.innerText();
      const rows = values.includes('Ada') && values.includes('Lin');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (!retained || !rows || overflow) failed = true;
      console.log(JSON.stringify({ locale: id, format, label, retained, rows, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, format, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
