// Verify singular and plural PDF matching-page labels with a real two-page search.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass locale IDs.');
const base = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const root = process.env.STRATA_LOCALE_ROOT || new URL('..', import.meta.url).pathname;
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
pdf.addPage().drawText('alpha beta', { x: 50, y: 700, font });
pdf.addPage().drawText('beta', { x: 50, y: 700, font });
const bytes = Buffer.from(await pdf.save());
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
      await page.locator('input[type=file]').first().setInputFiles({ name: 'search-localization.pdf', mimeType: 'application/pdf', buffer: bytes });
      await page.locator('.pdf-sheet canvas').first().waitFor();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      await page.getByRole('button', { name: label('Find'), exact: true }).click();
      const input = page.getByRole('textbox', { name: label('Find PDF text'), exact: true });
      await input.fill('alpha'); await page.locator('.search-form').getByRole('button', { name: label('Search'), exact: true }).click();
      await page.getByText(`1 ${label('matching page')}`, { exact: true }).waitFor();
      await input.fill('beta'); await page.locator('.search-form').getByRole('button', { name: label('Search'), exact: true }).click();
      await page.getByText(`2 ${label('matching pages')}`, { exact: true }).waitFor();
      console.log(JSON.stringify({ locale: id, singular: label('matching page'), plural: label('matching pages') }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
