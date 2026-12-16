// Detect fields in a real PDF and inspect the localized multiline field label.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { detectableFormPdf } from '../tests/pdf-fixture.mjs';
import { editorPdfTool } from '../tests/browser/pdf-reader-tool.js';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass locale IDs.');
const base = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const root = process.env.STRATA_LOCALE_ROOT || new URL('..', import.meta.url).pathname;
const fixture = Buffer.from(await detectableFormPdf({ existing: true }));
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
    page.setDefaultTimeout(30000);
    try {
      await page.goto(`${base}/?lang=en`, { waitUntil: 'domcontentloaded' });
      await page.locator('input[type=file]').first().setInputFiles({ name: 'work-order.pdf', mimeType: 'application/pdf', buffer: fixture });
      await page.getByRole('button', { name: 'Edit PDF', exact: true }).click();
      await (await editorPdfTool(page, 'Design form')).click();
      await page.getByRole('button', { name: 'Detect form fields', exact: true }).click();
      const panel = page.getByRole('region', { name: 'Form field detection', exact: true });
      await panel.getByRole('button', { name: 'Find fields', exact: true }).click();
      await panel.getByText(/fields selected/).waitFor();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      const localized = page.getByRole('region', { name: label('Form field detection'), exact: true });
      const matches = await localized.getByText(label('Multiline text'), { exact: true }).count();
      if (!matches) throw new Error('No localized multiline label was visible.');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) failed = true;
      console.log(JSON.stringify({ locale: id, label: label('Multiline text'), matches, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
