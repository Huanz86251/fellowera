// Measure the shape-search placeholder in the desktop Diagram sidebar.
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
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      const input = page.getByRole('complementary', { name: label('Shape library') }).getByRole('searchbox', { name: label('Search shapes'), exact: true });
      const measurement = await input.evaluate(el => {
        const style = getComputedStyle(el), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
        ctx.font = style.font;
        return { placeholder: el.placeholder, available: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), textWidth: ctx.measureText(el.placeholder).width };
      });
      console.log(JSON.stringify({ locale: id, ...measurement, clipped: measurement.textWidth > measurement.available + 1 }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
