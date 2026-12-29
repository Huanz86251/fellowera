// Read the actual code in two browser downloads. A text-layer match alone cannot detect stale graphics.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { pdfToolbarAction } from '../../tests/latex/start-project.mjs';

const folder = await mkdtemp(join(tmpdir(), 'latex-qr-'));
const first = { caption: 'Package delivery test.', code: 'FellowEra package check' };
const second = { caption: 'Updated reference.', code: 'FellowEra revised 417' };
const tex = ({ caption, code }) => [
  '\\documentclass{article}',
  '\\usepackage{qrcode}',
  '\\begin{document}',
  caption,
  '\\qrcode{' + code + '}',
  '\\end{document}',
].join('\n');

async function checkDownload(page, version, file) {
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  await expect(page.locator('.textLayer').first()).toContainText(version.caption, { timeout: 90000 });
  const save = page.locator('.latex-preview-actions').getByRole('button', { name: 'Download PDF', exact: true });
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  const path = join(folder, file);
  await download.saveAs(path);
  for (const dpi of [96, 144, 240]) {
    const image = path + '-' + dpi;
    execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', String(dpi), '-singlefile', '-gray', path, image],
      { timeout: 15000 });
    const text = execFileSync('zbarimg', ['--nodbus', '-q', '--raw', '-Sdisable', '-Sqrcode.enable', image + '.pgm'],
      { timeout: 15000, encoding: 'utf8' });
    assert.equal(text, version.code + '\n', file + ' at ' + dpi + ' dpi');
  }
}

let server;
let browser;
try {
  server = await createServer({ cacheDir: join(folder, 'cache'), server: { host: '127.0.0.1', port: 0, hmr: false } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const external = [];
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'data:') return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.goto(origin + '/latex/?lang=en', { waitUntil: 'domcontentloaded' });
  const editor = page.locator('.cm-content');
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'dispatch.tex', mimeType: 'text/plain', buffer: Buffer.from(tex(first)),
  });
  await expect(editor).toHaveAttribute('aria-label', 'dispatch.tex', { timeout: 20000 });
  await (await pdfToolbarAction(page, 'Compiler settings')).click();
  const settings = page.getByRole('dialog', { name: 'Compiler settings', exact: true });
  await settings.getByRole('checkbox', { name: 'Fetch additional TeX packages from the public mirror' }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await checkDownload(page, first, 'original.pdf');
  await editor.fill(tex(second));
  await checkDownload(page, second, 'revised.pdf');
  assert.deepEqual(external, []);
  console.log('ZBar decoded six QR images from two browser PDF downloads at 96, 144 and 240 dpi.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(folder, { recursive: true, force: true });
}
