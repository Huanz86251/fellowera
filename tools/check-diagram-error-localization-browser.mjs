// Exercise a translated Mermaid diagnostic using a malformed subgraph.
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
    page.setDefaultTimeout(20000);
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
      await page.getByRole('button', { name: label('Build from text'), exact: true }).click();
      const dialog = page.getByRole('dialog', { name: label('Build from text'), exact: true });
      await dialog.getByRole('textbox').fill('flowchart LR\nsubgraph example\n A[Item]');
      await dialog.getByRole('button', { name: label('Review and preview'), exact: true }).click();
      const diagnostic = label('This subgraph needs a matching end.');
      await dialog.getByText(diagnostic, { exact: false }).waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) failed = true;
      console.log(JSON.stringify({ locale: id, diagnostic, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
