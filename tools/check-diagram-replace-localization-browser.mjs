// Verify localized singular/plural replacement summaries in a real drawing.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { replacementFixture } from '../tests/diagram-replace-fixture.mjs';
import { packDrawingFile } from '../src/diagram/project-file.js';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass locale IDs.');
const base = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const root = process.env.STRATA_LOCALE_ROOT || new URL('..', import.meta.url).pathname;
const file = await packDrawingFile('project', [replacementFixture()], new Map());
const fixture = Buffer.from(await file.arrayBuffer());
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
      await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: 'replacement.strata-diagram', mimeType: 'application/json', buffer: fixture });
      await page.locator('.diagram-canvas').getByText('复核旧 · 复核旧', { exact: true }).waitFor();
      await page.locator('summary[aria-label="Choose language"]').click();
      await page.getByRole('link', { name: locale.name, exact: true }).click();
      await page.waitForFunction(tag => document.documentElement.lang.toLowerCase() === tag.toLowerCase(), locale.tag);
      await page.locator('.diagram-canvas').focus(); await page.keyboard.press('Control+h');
      const dialog = page.getByRole('dialog', { name: label('Replace drawing text'), exact: true });
      await dialog.getByLabel(label('Find text'), { exact: true }).fill('复核旧');
      await dialog.getByLabel(label('Replace with'), { exact: true }).fill('终审');
      await dialog.getByLabel(label('Include notes'), { exact: true }).check();
      await dialog.getByRole('button', { name: label('Preview replacements'), exact: true }).click();
      const count = new Intl.NumberFormat(locale.tag).format(4);
      const summary = label('{count} replacements selected').replace('{count}', count);
      await dialog.getByRole('status').getByText(summary, { exact: true }).waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) failed = true;
      console.log(JSON.stringify({ locale: id, summary, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
