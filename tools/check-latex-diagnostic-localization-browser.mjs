// Compile a synthetic undefined command and read the diagnostic on a local Vite server.
// Usage: node tools/check-latex-diagnostic-localization-browser.mjs de es-es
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
    page.setDefaultTimeout(20000);
    try {
      await page.goto(`${baseURL}/latex/?lang=${encodeURIComponent(id)}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('dialog').locator('button.primary').last().click();
      const skip = page.locator('.latex-editor-tour-skip');
      if (await skip.isVisible()) await skip.click();
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+A');
      await page.keyboard.insertText('\\documentclass{article}\n\\begin{document}\n\\undefinedcommand\n\\end{document}\n');
      await page.locator('[data-editor-tour-anchor=compile]').click();
      const card = page.locator('.latex-diagnostics');
      await card.waitFor({ timeout: 60000 });
      await card.getByText('\\undefinedcommand', { exact: false }).first().waitFor({ timeout: 20000 });
      const diagnostic = await card.innerText();
      const located = diagnostic.includes('main.tex:3') && diagnostic.includes('\\undefinedcommand');
      if (!located) failed = true;
      console.log(JSON.stringify({ locale: id, located, diagnostic }));
    } catch (error) {
      failed = true;
      console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] }));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
