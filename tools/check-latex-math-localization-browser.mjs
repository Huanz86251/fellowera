// Open the equation library and edit fraction parameters on a running Vite server.
// Usage: node tools/check-latex-math-localization-browser.mjs de fr
import { chromium } from '@playwright/test';
import { webLocales } from '../src/app/web-locales.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
const baseURL = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER || undefined });
let failed = false;
try {
  for (const id of ids) {
    if (!webLocales.some(locale => locale.id === id)) throw new Error(`Unknown locale: ${id}`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(15000);
    try {
      await page.goto(`${baseURL}/latex/?lang=${encodeURIComponent(id)}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('dialog').locator('button.primary').last().click();
      await page.locator('[data-workbench-menu="insert"] summary').click();
      await page.locator('[data-workbench-menu="insert"] button').nth(3).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type=search]').fill('fraction');
      const result = dialog.locator('.latex-math-result').first();
      const nameAndFields = await result.innerText();
      const guideLabel = await result.locator('.latex-math-guide').getAttribute('aria-label');
      await result.locator('.latex-math-guide').click();
      const guide = await dialog.innerText();
      const field = dialog.locator('input').first();
      await field.fill('x');
      const edited = await field.inputValue() === 'x';
      if (!edited) failed = true;
      console.log(JSON.stringify({ locale: id, nameAndFields, guideLabel, guide, edited }));
    } catch (error) {
      failed = true;
      console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] }));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
