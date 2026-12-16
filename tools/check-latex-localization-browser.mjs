// Exercise the language selector and section dialog against a running development server.
// Usage: node tools/check-latex-localization-browser.mjs de fr
import { chromium } from '@playwright/test';
import { webLocales } from '../src/app/web-locales.js';

const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
const baseURL = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const executablePath = process.env.STRATA_BROWSER || undefined;
const browser = await chromium.launch({ executablePath });
let failed = false;
try {
  for (const id of ids) {
    const locale = webLocales.find(item => item.id === id);
    if (!locale) throw new Error(`Unknown locale: ${id}`);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(12000);
    try {
      await page.goto(`${baseURL}/latex/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Create project', exact: true }).click();
      await page.getByRole('button', { name: 'Help', exact: true }).click();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('button', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      await page.locator('[data-workbench-menu="insert"] summary').click();
      await page.locator('[data-workbench-menu="insert"] button').first().click();
      const dialog = page.getByRole('dialog');
      const text = await dialog.innerText();
      const overflow = await dialog.evaluate(element => element.scrollWidth > element.clientWidth + 1);
      const direction = await page.evaluate(() => document.documentElement.dir);
      const expectedDirection = locale.dir;
      if (direction !== expectedDirection) failed = true;
      await dialog.locator('input:not([type=checkbox])').first().fill('Localization Test');
      await dialog.locator('button[type=submit]').click();
      await dialog.waitFor({ state: 'hidden' });
      const inserted = (await page.locator('.cm-content').innerText()).includes('Localization Test');
      if (overflow || !inserted) failed = true;
      console.log(JSON.stringify({ locale: id, direction, expectedDirection, overflow, inserted, dialog: text }));
    } catch (error) {
      failed = true;
      console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] }));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
