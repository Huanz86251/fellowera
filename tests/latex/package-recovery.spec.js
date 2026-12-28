import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { zipSync } from 'fflate';
import { pdfToolbarAction } from './start-project.mjs';
import { runtimeRelease, runtimeTexLiveYear } from '../../src/latex/runtime-config.js';
import { pinnedTexLiveArchives } from '../../src/latex/texlive-packages.js';

const mirror = 'https://packages.siglum.org/';
const toggleLabel = 'Fetch additional TeX packages from the public mirror';
const qrRequest = /\/api\/(?:texlive|ctan-pkg|fetch)\/qrcode(?:\?|$)/u;
const qrSource = [
  '\\documentclass{article}',
  '\\usepackage{qrcode}',
  '\\begin{document}',
  'Package delivery test.',
  '\\qrcode{FellowEra package check}',
  '\\end{document}',
];

async function firstPartyQrCode(request, baseURL) {
  const url = new URL('latex/runtime/releases/' + runtimeRelease + '/api/texlive/qrcode?tlYear=' + runtimeTexLiveYear, baseURL);
  const archive = await request.get(url.href);
  expect(archive.ok()).toBe(true);
  const bytes = await archive.body();
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(pinnedTexLiveArchives.qrcode);
  return bytes;
}

async function importSource(page, baseURL, name, lines) {
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from(lines.join('\n')),
  });
  await expect(page.locator('.cm-content')).toHaveAttribute('aria-label', name);
}

async function compilerSettings(page) {
  await (await pdfToolbarAction(page, 'Compiler settings')).click();
  return page.getByRole('dialog', { name: 'Compiler settings', exact: true });
}

async function compile(page) {
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
}

async function waitForOfflineDocument(page) {
  await expect.poll(() => page.evaluate(async () => {
    const scope = new URL('./', document.baseURI);
    const prepared = new URL('?strata-offline-document=2', scope);
    const cache = 'strata-latex-offline-v2:' + scope.href;
    return Boolean(navigator.serviceWorker.controller && await caches.match(prepared, { cacheName: cache }));
  }), { timeout: 30_000 }).toBe(true);
}

async function assertDownloadedPdf(page) {
  const button = page.locator('.latex-preview-actions').getByRole('button', { name: 'Download PDF', exact: true });
  await expect(button).toBeEnabled({ timeout: 85_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button.click(),
  ]);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
}

test('retries a cold package after changing the mirror and keeps the offline preference', async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const requests = [];
  page.on('request', (request) => {
    if (request.url().startsWith(mirror) || /\/api\/(?:texlive|ctan-pkg|fetch)\/lipsum/u.test(request.url())) {
      requests.push(request.url());
    }
  });
  await importSource(page, baseURL, 'package-retry.tex', [
    '\\documentclass{article}',
    '\\usepackage{lipsum}',
    '\\begin{document}',
    '\\lipsum[1][1-2]',
    '\\end{document}',
  ]);

  let settings = await compilerSettings(page);
  await expect(settings.getByRole('checkbox', { name: toggleLabel })).toBeChecked();
  await settings.getByRole('checkbox', { name: toggleLabel }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await compile(page);
  const diagnostics = page.getByRole('region', { name: 'Compile diagnostics' });
  await expect(diagnostics).toContainText('lipsum.sty', { timeout: 85_000 });
  await expect(diagnostics).toContainText('Retry with the public TeX package mirror enabled');
  expect(requests).toEqual([]);

  settings = await compilerSettings(page);
  await settings.getByRole('checkbox', { name: toggleLabel }).check();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  const mirrorUnavailable = (route) => route.abort('failed');
  await page.route(mirror + '**', mirrorUnavailable);
  const failedDownload = page.waitForEvent('requestfailed', {
    predicate: (request) => request.url().startsWith(mirror) && request.url().includes('/api/texlive/lipsum'),
  });
  await compile(page);
  await failedDownload;
  await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText('Compile failed', { timeout: 85_000 });
  await expect(diagnostics).toContainText('Check the filename and path in the source or add the missing file to the project.');
  await expect(diagnostics).not.toContainText('Retry with the public TeX package mirror enabled');
  await page.unroute(mirror + '**', mirrorUnavailable);

  const archive = page.waitForResponse((response) => response.url().startsWith(mirror) &&
    response.url().includes('/api/texlive/lipsum') && response.ok());
  await compile(page);
  await archive;
  await assertDownloadedPdf(page);
  expect(requests.every((url) => url.startsWith(mirror))).toBe(true);

  settings = await compilerSettings(page);
  await settings.getByRole('checkbox', { name: toggleLabel }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();

  settings = await compilerSettings(page);
  await expect(settings.getByRole('checkbox', { name: toggleLabel })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  const count = requests.length;
  await compile(page);
  await assertDownloadedPdf(page);
  expect(requests).toHaveLength(count);
});

test('compiles qrcode with the first-party archive and the external mirror off', async ({ page, context, baseURL }) => {
  const origins = [];
  page.on('request', request => { if (qrRequest.test(request.url())) origins.push(new URL(request.url()).origin); });
  await importSource(page, baseURL, 'qrcode-driver.tex', qrSource);
  const settings = await compilerSettings(page);
  await settings.getByRole('checkbox', { name: toggleLabel }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await compile(page);
  await assertDownloadedPdf(page);
  expect(origins).toEqual([new URL(baseURL).origin]);

  await waitForOfflineDocument(page);
  await context.setOffline(true);
  await page.reload();
  const changed = 'Verified offline TeX package.';
  const editor = page.locator('.cm-content');
  await expect(editor).toHaveAttribute('aria-label', 'qrcode-driver.tex');
  await editor.fill(qrSource.join('\n').replace('Package delivery test.', changed));
  await compile(page);
  await expect(page.locator('.textLayer').first()).toContainText(changed, { timeout: 85_000 });
  await assertDownloadedPdf(page);
  expect(origins).toEqual([new URL(baseURL).origin]);
});

test('compiles a methods table and chemistry with the public mirror off and reopens offline', async ({ page, context, baseURL }) => {
  test.setTimeout(180_000);
  const names = ['blindtext', 'chemgreek', 'makecell', 'mhchem', 'setspace', 'threeparttable'];
  const requests = [];
  const external = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.url().startsWith(mirror)) external.push(url.href);
    const name = url.pathname.split('/').at(-1);
    if (url.pathname.includes('/api/texlive/') && names.includes(name)) requests.push([url.origin, name]);
  });
  const lines = [
    '\\documentclass{article}',
    '\\usepackage{setspace,threeparttable,makecell,blindtext}',
    '\\usepackage[version=4]{mhchem}',
    '\\begin{document}',
    '\\onehalfspacing',
    'Laboratory sample',
    '\\begin{threeparttable}\\begin{tabular}{ll}',
    '\\makecell{Sample\\\\name} & \\ce{H2O} \\\\',
    '\\end{tabular}\\end{threeparttable}',
    '\\blindtext',
    '\\end{document}',
  ];
  await importSource(page, baseURL, 'laboratory.tex', lines);
  const settings = await compilerSettings(page);
  await settings.getByRole('checkbox', { name: toggleLabel }).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await compile(page);
  await assertDownloadedPdf(page);
  expect(external).toEqual([]);
  expect(requests.map(([, name]) => name).sort()).toEqual(names);
  expect(requests.every(([origin]) => origin === new URL(baseURL).origin)).toBe(true);
  await waitForOfflineDocument(page);
  await context.setOffline(true);
  await page.reload();
  const editor = page.locator('.cm-content');
  await expect(editor).toHaveAttribute('aria-label', 'laboratory.tex');
  await editor.fill(lines.join('\n').replace('Laboratory sample', 'Offline experiment'));
  await compile(page);
  await expect(page.locator('.textLayer').first()).toContainText('Offline experiment', { timeout: 85_000 });
  await assertDownloadedPdf(page);
  expect(requests).toHaveLength(names.length);
  expect(external).toEqual([]);
});

test.describe('pinned TeX package delivery', () => {
  test.use({ serviceWorkers: 'block' });

  test('rejects damaged first-party bytes, switches sources, and reuses the verified archive', async ({ page, request, baseURL }) => {
    const archive = await firstPartyQrCode(request, baseURL);
    const damaged = Buffer.from(archive);
    damaged[damaged.length - 1] ^= 1;
    const origins = [];
    const { promise: release, resolve: releaseValid } = Promise.withResolvers();
    await page.route(qrRequest, async route => {
      const url = route.request().url();
      origins.push(new URL(url).origin);
      if (url.startsWith(mirror)) await release;
      await route.fulfill({ body: url.startsWith(mirror) ? archive : damaged,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/x-xz' } });
    });
    await importSource(page, baseURL, 'recover-qrcode.tex', qrSource);
    await compile(page);
    try { await expect(page.getByText('Trying another TeX package source…', { exact: true }).first()).toBeVisible(); }
    finally { releaseValid(); }
    await assertDownloadedPdf(page);
    expect(origins).toEqual([new URL(baseURL).origin, new URL(mirror).origin]);

    await page.unroute(qrRequest);
    await page.route(qrRequest, route => {
      origins.push(new URL(route.request().url()).origin);
      return route.abort('failed');
    });
    await page.reload();
    const settings = await compilerSettings(page);
    await settings.getByRole('checkbox', { name: toggleLabel }).uncheck();
    await settings.getByRole('button', { name: 'Done', exact: true }).click();
    await compile(page);
    await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 85_000 });
    await assertDownloadedPdf(page);
    expect(origins).toHaveLength(2);
  });

  test('explains missing sources and recovers the same manuscript after a manual retry', async ({ page, baseURL }) => {
    const requests = [];
    const unavailable = route => { requests.push(route.request().url()); return route.abort('failed'); };
    await page.route(qrRequest, unavailable);
    await importSource(page, baseURL, 'retry-qrcode.tex', qrSource);
    await compile(page);
    const diagnostics = page.getByRole('region', { name: 'Compile diagnostics' });
    await expect(diagnostics).toContainText('TeX package servers are temporarily unavailable.', { timeout: 85_000 });
    expect(requests.map(url => new URL(url).origin)).toEqual([new URL(baseURL).origin, new URL(mirror).origin]);

    await page.unroute(qrRequest, unavailable);
    await page.route(mirror + '**', unavailable);
    await compile(page);
    await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 85_000 });
    await assertDownloadedPdf(page);
    expect(requests).toHaveLength(2);
  });
});

test.describe('first local compile without a service worker', () => {
  test.use({ serviceWorkers: 'block' });

  test('loads the core bundle once when preparing the first PDF', async ({ page, context, baseURL }) => {
    const core = /\/latex\/runtime\/releases\/[^/]+\/core\.data\.gz$/u;
    const responses = [];
    // Disable the HTTP cache so it cannot hide a duplicate host and worker request.
    await context.route(core, (route) => route.continue());
    context.on('response', (response) => {
      if (core.test(new URL(response.url()).pathname)) responses.push(response.status());
    });
    await importSource(page, baseURL, 'cold-bundles.tex', [
      '\\documentclass{article}',
      '\\begin{document}',
      'First local compile.',
      '\\end{document}',
    ]);
    await compile(page);
    await assertDownloadedPdf(page);
    expect(responses).toEqual([200]);
  });
});

test('rebuilds from scratch using the same source and retains the project', async ({ page, baseURL }) => {
  const name = 'clean-rebuild.tex';
  await importSource(page, baseURL, name, [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\section{Rebuild check}\\label{sec:rebuild}',
    'See section \\ref{sec:rebuild}.',
    '\\end{document}',
  ]);
  await compile(page);
  await assertDownloadedPdf(page);
  const settings = await compilerSettings(page);
  await settings.getByRole('button', { name: 'Recompile from scratch', exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled');
  await assertDownloadedPdf(page);
  await expect(page.locator('.cm-content')).toHaveAttribute('aria-label', name);
});

test('keeps prior auxiliary files out of the Biber continuation of a clean rebuild', async ({ page, baseURL }) => {
  test.setTimeout(150_000);
  const mainFile = 'clean-bibliography.tex';
  await page.addInitScript((mainFile) => {
    window.cleanBibliographyRequests = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.type === 'compile' && message.mainFile === mainFile && Object.hasOwn(message, 'cachedAuxFiles')) {
        window.cleanBibliographyRequests.push({
          auxiliary: Object.keys(message.cachedAuxFiles ?? {}),
          bibliography: Object.hasOwn(message.ctanFiles ?? {}, '/' + mainFile.replace(/\.tex$/u, '.bbl')),
        });
      }
      return post.call(this, message, ...args);
    };
  }, mainFile);
  const source = String.raw`\documentclass{article}
\usepackage[backend=biber]{biblatex}
\addbibresource{sources.bib}
\begin {document}
See \cite{example}.
\printbibliography
\end{document}`;
  const zip = zipSync({
    [mainFile]: Buffer.from(source),
    'sources.bib': Buffer.from('@book{example,author={R. Case},title={Biber test},date={2024},publisher={Fixture Press}}'),
  });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'clean-bibliography.zip', mimeType: 'application/zip', buffer: Buffer.from(zip),
  });
  await expect(page.locator('.cm-content')).toHaveAttribute('aria-label', mainFile);
  await compile(page);
  await assertDownloadedPdf(page);

  const requests = () => page.evaluate(() => window.cleanBibliographyRequests);
  const beforeWarm = (await requests()).length;
  // A warm build can reuse the validated bibliography, never another build's auxiliary files.
  const coldPass = { auxiliary: [], bibliography: false };
  const bibliographyPass = { auxiliary: [], bibliography: true };
  expect(await requests()).toEqual([coldPass, bibliographyPass]);
  // An unchanged draft reuses the entire PDF. Edit prose while keeping the citation unchanged.
  await page.locator('.cm-content').fill(source.replace('See ', 'Revised text. See '));
  await expect(page.locator('.cm-content')).toContainText('Revised text.');
  await compile(page);
  await expect.poll(async () => (await requests()).slice(beforeWarm), { timeout: 85_000 })
    .toEqual([bibliographyPass]);
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 85_000 });

  await expect(page.locator('.textLayer').first()).toContainText('Revised text.');
  const beforeFresh = (await requests()).length;
  const settings = await compilerSettings(page);
  await settings.getByRole('button', { name: 'Recompile from scratch', exact: true }).click();
  await expect.poll(async () => (await requests()).length - beforeFresh, { timeout: 85_000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 85_000 });
  expect((await requests()).slice(beforeFresh)).toEqual([coldPass, bibliographyPass]);
  await assertDownloadedPdf(page);
  await expect(page.locator('.cm-content')).toHaveAttribute('aria-label', mainFile);
});

test('resolves the pinned font chosen by a downloaded LuaLaTeX class', async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  await importSource(page, baseURL, 'implicit-font.tex', [
    '% !TeX program = lualatex',
    '\\documentclass[UTF8]{ctexart}',
    '\\begin{document}',
    '测试本地编译。',
    '\\end{document}',
  ]);
  const fonts = [];
  page.on('response', (response) => {
    if (response.url().includes('/api/texlive/fandol') && response.ok()) fonts.push(response.url());
  });
  await compile(page);
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 85_000 });
  await assertDownloadedPdf(page);
  expect(fonts).toHaveLength(1);
});
