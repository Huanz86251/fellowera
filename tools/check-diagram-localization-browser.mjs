// Switch language in a drawing, insert a shape, and open the template gallery.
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
      const smart = (await page.getByRole('button', { name: label('Smart draw'), exact: true }).innerText()).includes(label('Smart'));
      const library = page.getByRole('complementary', { name: label('Shape library') });
      const myShapes = await library.getByRole('button', { name: label('My shapes'), exact: true }).isVisible();
      await library.getByRole('button', { name: label('All'), exact: true }).click();
      await library.getByRole('button', { name: label('Gear'), exact: true }).click();
      await page.keyboard.press('Enter');
      const objects = page.locator('.diagram-canvas g[data-figure-id][data-figure-kind="shape"]');
      await objects.first().waitFor();
      await page.getByRole('button', { name: label('Templates'), exact: true }).click();
      const dialog = page.getByRole('dialog', { name: label('Start from a template'), exact: true });
      await dialog.waitFor();
      const template = await dialog.getByRole('button', { name: label('Approval flow'), exact: true }).isVisible();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: label('Export'), exact: true }).click();
      const exportDialog = page.getByRole('dialog', { name: label('Export drawing'), exact: true });
      await exportDialog.getByRole('button', { name: 'draw.io', exact: true }).click();
      const pending = page.waitForEvent('download');
      await exportDialog.getByRole('button', { name: label('Download editable file'), exact: true }).click();
      const exported = (await pending).suggestedFilename().endsWith('.drawio');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (!smart || !myShapes || !template || !exported || overflow) failed = true;
      console.log(JSON.stringify({ locale: id, shape: label('Gear'), smart, myShapes, inserted: await objects.count(), template, exported, overflow }));
    } catch (error) { failed = true; console.log(JSON.stringify({ locale: id, error: error.message.split('\n')[0] })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
