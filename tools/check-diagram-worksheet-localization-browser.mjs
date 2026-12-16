// Import CSV into Diagram Studio, switch language, preview and insert a chart.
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
  for (const id of ids) {
    const locale = webLocales.find(item => item.id === id);
    if (!locale || id === 'en' || id === 'zh') throw new Error(`Invalid locale: ${id}`);
    const messages = JSON.parse(await readFile(resolve(root, 'src/app/locales', `${id}.json`), 'utf8'));
    const copy = await webCopyWithMessages(id, messages);
    const label = key => copy.messages[key] ?? key;
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(25000);
    try {
      await page.goto(`${base}/?lang=en`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Diagram Studio', exact: true }).click();
      await page.getByRole('button', { name: 'New drawing', exact: true }).click();
      await page.locator('.diagram-canvas').waitFor();
      const hint = page.getByRole('button', { name: 'Dismiss gesture hint', exact: true });
      if (await hint.isVisible()) await hint.click();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      await page.getByLabel(label('Choose files to import'), { exact: true }).setInputFiles({ name: 'measurements.csv', mimeType: 'text/csv', buffer: Buffer.from('Time,Signal\n1,2\n2,4\n3,6\n') });
      const worksheet = page.getByRole('dialog', { name: label('Import worksheets'), exact: true });
      await worksheet.getByRole('button', { name: label('Plot data'), exact: true }).click();
      const plot = page.getByRole('dialog', { name: label('Plot worksheet data'), exact: true });
      await plot.getByRole('button', { name: label('Preview chart'), exact: true }).click();
      await plot.getByRole('img', { name: label('Chart preview'), exact: true }).waitFor();
      await plot.getByRole('button', { name: label('Insert chart'), exact: true }).click();
      await page.locator('.diagram-canvas').getByText('Signal', { exact: true }).waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) failed = true;
      console.log(JSON.stringify({ locale: id, plot: label('Plot worksheet data'), inserted: true, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
