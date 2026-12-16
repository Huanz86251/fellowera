// Open a local two-page PDF, switch language and activate its thumbnail rail.
// Usage: node tools/check-pdf-localization-browser.mjs de fr
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
const baseURL = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER || undefined });
const fixture = new URL('../tests/fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url).pathname;
const localeRoot = process.env.STRATA_LOCALE_ROOT || new URL('..', import.meta.url).pathname;
let failed = false;
try {
  for (const id of ids) {
    const locale = webLocales.find(item => item.id === id);
    if (!locale || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
    const messages = JSON.parse(await readFile(resolve(localeRoot, 'src/app/locales', `${id}.json`), 'utf8'));
    const copy = await webCopyWithMessages(id, messages);
    const label = copy.messages['Thumbnails'] ?? 'Thumbnails';
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(20000);
    try {
      await page.goto(`${baseURL}/?lang=en`, { waitUntil: 'domcontentloaded' });
      await page.locator('input[type=file]').first().setInputFiles(fixture);
      await page.getByRole('heading', { name: 'plain-classic', exact: true }).waitFor();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      const button = page.getByRole('button', { name: label, exact: true });
      await button.click();
      const pressed = await button.getAttribute('aria-pressed') === 'true';
      const retained = await page.getByRole('heading', { name: 'plain-classic', exact: true }).isVisible();
      const direction = await page.evaluate(() => document.documentElement.dir);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (!pressed || !retained || direction !== locale.dir || overflow) failed = true;
      console.log(JSON.stringify({ locale: id, label, pressed, retained, direction, overflow }));
    } catch (error) {
      failed = true;
      console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] }));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
