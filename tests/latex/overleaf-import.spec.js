import { expect, test } from '@playwright/test';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { compatibilitySource, packageCompatibilityCases } from '../fixtures/latex/package-compatibility.mjs';

test.use({ serviceWorkers: 'block' });

test('shows the verified Fandol download on Overleaf ZIP import before starting XeLaTeX', async ({ page, baseURL }, testInfo) => {
  const home = new URL('latex/?lang=en', baseURL);
  const texRequests = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== home.origin) return route.abort();
    if (/\/(?:api\/(?:texlive|ctan-pkg|fetch)\/|runtime\/releases\/|engines\/latex\/)/u.test(url.pathname)) {
      texRequests.push(url.pathname);
    }
    return route.continue();
  });
  const sample = packageCompatibilityCases.find(({ engine, name }) => engine === 'xelatex' && name === 'ctex');
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add('Submission/paper.tex', new TextReader(compatibilitySource(sample)), { useCompressionStream: false });
  await zip.add('Submission/latexmkrc', new TextReader('$pdf_mode = 5;'), { useCompressionStream: false });
  await page.goto(home.href);
  await page.getByRole('button', { name: 'Import from Overleaf', exact: true }).click();
  await page.getByLabel('Choose Overleaf source ZIP', { exact: true }).setInputFiles({
    name: 'Submission.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await zip.close()).arrayBuffer()),
  });
  const report = page.getByRole('dialog', { name: 'Import compatibility report' });
  const compiler = report.getByRole('combobox', { name: 'Compiler', exact: true });
  await expect(compiler).toHaveValue('xelatex');
  const downloads = report.locator('.latex-folder-inventory').filter({ hasText: 'Fandol' });
  await downloads.locator('summary').click();
  const font = downloads.getByRole('listitem').filter({ hasText: 'Fandol' });
  await expect(font).toContainText('paper.tex:2');
  await expect(report.locator('.latex-overleaf-issues li')).toHaveCount(0);
  async function downloadJsonReport() {
    const downloadJson = report.getByRole('button', { name: 'Download JSON', exact: true });
    await expect(downloadJson).toBeVisible({ timeout: 4_000 });
    const [file] = await Promise.all([page.waitForEvent('download'), downloadJson.click()]);
    expect(file.suggestedFilename()).toMatch(/-compatibility\.json$/u);
    return JSON.parse(await readFile(await file.path(), 'utf8'));
  }

  await compiler.selectOption('lualatex');
  await expect(font).toContainText('paper.tex:2');
  const alternate = await downloadJsonReport();
  expect(alternate).toMatchObject({ schemaVersion: 1, main: 'paper.tex', engine: 'lualatex', engineBasis: 'selected' });
  expect(alternate.packages).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'font', name: 'Fandol', archive: 'fandol', bytes: 21_582_588, state: 'download' }),
    expect.objectContaining({ name: 'luatexja', archive: 'luatexja', bytes: 201_448, state: 'download' }),
  ]));
  await compiler.selectOption('xelatex');
  await expect(downloads.locator('summary')).toBeVisible();
  const [textReport] = await Promise.all([
    page.waitForEvent('download'), report.getByRole('button', { name: 'Download report' }).click(),
  ]);
  const results = await readFile(await textReport.path(), 'utf8');
  expect(results).toContain('Fandol · Downloads on first use · paper.tex:2');
  expect(results).toContain('ctexart · Downloads on first use · paper.tex:2');
  await testInfo.attach('fandol-preflight', { body: results, contentType: 'text/plain' });
  const structured = await downloadJsonReport();
  expect(structured).toMatchObject({ schemaVersion: 1, main: 'paper.tex', engine: 'xelatex',
    engineBasis: 'latexmkrc', engineEvidence: { path: 'latexmkrc', line: 1 }, partial: false });
  expect(structured.packages).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'ctexart', state: 'download', path: 'paper.tex', line: 2 }),
  ]));
  expect(structured.packages).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'font', name: 'Fandol', state: 'download', archive: 'fandol', bytes: 21_582_588, path: 'paper.tex', line: 2 }),
  ]));
  expect(structured.packages.some(({ name }) => name === 'luatexja')).toBe(false);
  expect(structured.issues).toEqual([]);
  expect(structured.estimatedDownloadBytes).toBeGreaterThan(21_582_588);
  expect(JSON.stringify(structured)).not.toContain('\\begin{document}');
  await testInfo.attach('compatibility-report-json', { body: JSON.stringify(structured, null, 2), contentType: 'application/json' });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.projects.v1') || '[]'))).toEqual([]);
  await report.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(texRequests).toEqual([]);
});

for (const className of ['ctexbook', 'ctexrep', 'ctexbeamer']) {
  test(`downloads ${className} on a cold Overleaf import and compiles with a project font`, async ({ page, baseURL }, testInfo) => {
    const home = new URL('latex/?lang=en', baseURL);
    const packName = '/east-asian-macros-v2.tar.gz';
    const packs = [];
    await page.route('**/*', async route => new URL(route.request().url()).origin === home.origin ? route.continue() : route.abort());
    page.on('response', response => {
      if (new URL(response.url()).pathname.endsWith(packName)) packs.push(response.status());
    });
    const line = 'Verified CTeX source 研究记录。';
    const body = className === 'ctexbeamer' ? String.raw`\begin{frame}${line}\end{frame}` : line;
    const manuscript = String.raw`\documentclass[UTF8,fontset=none]{${className}}
\setCJKmainfont[Path=fonts/]{NotoSansCJKsc-Regular.otf}
\setCJKsansfont[Path=fonts/]{NotoSansCJKsc-Regular.otf}
\begin{document}
${body}
\end{document}`;
    const font = await readFile(new URL('../../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
    const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await zip.add('Submission/paper.tex', new TextReader(manuscript), { useCompressionStream: false });
    await zip.add('Submission/latexmkrc', new TextReader('$pdf_mode = 5;'), { useCompressionStream: false });
    await zip.add('Submission/fonts/NotoSansCJKsc-Regular.otf', new Uint8ArrayReader(font), { level: 0, useCompressionStream: false });
    await page.goto(home.href);
    await page.getByRole('button', { name: 'Import from Overleaf', exact: true }).click();
    await page.getByLabel('Choose Overleaf source ZIP', { exact: true }).setInputFiles({
      name: 'Submission.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await zip.close()).arrayBuffer()),
    });
    const report = page.getByRole('dialog', { name: 'Import compatibility report' });
    await expect(report.getByRole('combobox', { name: 'Compiler', exact: true })).toHaveValue('xelatex');
    const [textReport] = await Promise.all([
      page.waitForEvent('download'), report.getByRole('button', { name: 'Download report' }).click(),
    ]);
    const reportText = await readFile(await textReport.path(), 'utf8');
    await testInfo.attach('compatibility-report', { body: reportText, contentType: 'text/plain' });
    expect(packs).toEqual([]);
    await report.getByRole('button', { name: 'Open and compile', exact: true }).click();
    await page.getByRole('dialog', { name: 'Welcome from Overleaf' }).getByRole('button', { name: 'Start', exact: true }).click();
    const status = page.locator('.latex-preview-footer [role=status]');
    await expect(status).toHaveText(/^(?:Compiled\b|Compile failed)/u, { timeout: 65_000 });
    if ((await status.textContent()).trim() === 'Compile failed') {
      const diagnostics = page.getByRole('region', { name: 'Compile diagnostics' });
      await testInfo.attach('compile-diagnostics', { body: await diagnostics.innerText(), contentType: 'text/plain' });
    }
    await expect(status).toContainText('Compiled');
    expect(reportText).toContain(`${className} · Downloads on first use · paper.tex:1`);
    expect(reportText).not.toContain('is missing');
    expect(packs).toEqual([200]);
    await expect(page.locator('.latex-paper .textLayer')).toContainText('研究记录。');
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.locator('.latex-preview-actions').getByRole('button', { name: 'Download PDF', exact: true }).click(),
    ]);
    const pdfPath = testInfo.outputPath(className + '.pdf');
    await download.saveAs(pdfPath);
    const pdf = await PDFDocument.load(await readFile(pdfPath));
    expect(pdf.getPageCount()).toBe(1);
    await testInfo.attach('compiled-manuscript', { path: pdfPath, contentType: 'application/pdf' });
  });
}

test('previews and cancels an Overleaf ZIP before explicitly compiling and retaining it on this device', async ({ page, baseURL }, testInfo) => {
  const home = new URL('latex/?lang=en', baseURL);
  const accountEnabled = process.env.STRATA_LATEX_ACCOUNT_PREVIEW === '1' || process.env.FELLOWERA_PUBLIC_ACCOUNT === '1';
  const accountOrigin = new URL(process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN || home.origin).origin;
  const unexpected = [];
  const runtimeRequests = [];
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    // Both account builds check signed-out status even for a local import.
    // Answer only the known profile and onboarding checks. No project data may leave the site.
    if (accountEnabled && request.method() === 'GET' &&
        url.origin === accountOrigin && url.pathname === '/api/latex/auth/session' &&
        ['?include=account-profile', '?include=latex-onboarding-v1'].includes(url.search) && request.postDataBuffer() === null) {
      return route.fulfill({ json: { signedIn: false },
        headers: { 'Access-Control-Allow-Origin': home.origin, 'Access-Control-Allow-Credentials': 'true' } });
    }
    if (url.origin !== home.origin || !['GET', 'HEAD'].includes(request.method())) {
      unexpected.push([request.method(), url.origin]);
      await route.abort();
    } else {
      if (url.pathname.includes('/runtime/releases/')) runtimeRequests.push(url.pathname);
      await route.continue();
    }
  });
  const title = 'Field study';
  const manuscript = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
Verified coastal manuscript
\end{document}`;
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add('Field study/field.tex', new TextReader(manuscript), { useCompressionStream: false });
  await zip.add('Field study/latexmkrc', new TextReader('@default_files = ("field.tex");\n$pdf_mode = 1;'), {
    useCompressionStream: false,
  });
  const input = { name: title + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await zip.close()).arrayBuffer()) };
  const catalog = () => page.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.projects.v1') || '[]'));
  await page.goto(home.href);
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project' });
  await gallery.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  async function seeReport() {
    await gallery.getByRole('button', { name: 'Import from Overleaf', exact: true }).click();
    const intro = page.getByRole('dialog', { name: 'Import from Overleaf' });
    await expect(intro.getByText('The source ZIP does not include Overleaf comments or version history.')).toBeVisible();
    await expect(intro.getByRole('button', { name: 'Choose Overleaf ZIP' })).toBeFocused();
    await page.getByLabel('Choose Overleaf source ZIP', { exact: true }).setInputFiles(input);
    const report = page.getByRole('dialog', { name: 'Import compatibility report' });
    await expect(report.getByLabel('Main document')).toHaveValue('field.tex');
    await expect(report.getByRole('combobox', { name: 'Compiler', exact: true })).toHaveValue('pdflatex');
    await expect(report.getByText('From latexmkrc, line 2.')).toBeVisible();
    await expect(report.getByText('Included packages and document classes · 2')).toBeVisible();
    return report;
  }
  const first = await seeReport();
  const [textReport] = await Promise.all([
    page.waitForEvent('download'),
    first.getByRole('button', { name: 'Download report' }).click(),
  ]);
  const results = await readFile(await textReport.path(), 'utf8');
  expect(results).toContain('Main document · field.tex');
  expect(results).toContain('amsmath · Included in the browser TeX distribution · field.tex:2');
  await testInfo.attach('compatibility-report', { body: results, contentType: 'text/plain' });
  await testInfo.attach('compatibility-dialog', { body: await first.screenshot(), contentType: 'image/png' });
  expect(await catalog()).toEqual([]);
  expect(runtimeRequests).toEqual([]);
  await first.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await catalog()).toEqual([]);

  const second = await seeReport();
  await second.getByRole('button', { name: 'Open and compile', exact: true }).click();
  const welcome = page.getByRole('dialog', { name: 'Welcome from Overleaf' });
  await expect(welcome).toBeVisible();
  await welcome.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('.latex-paper .textLayer').getByText('Verified coastal manuscript', { exact: true })).toBeVisible({ timeout: 65_000 });
  expect(runtimeRequests.length).toBeGreaterThan(0);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.latex-preview-actions').getByRole('button', { name: 'Download PDF', exact: true }).click(),
  ]);
  const pdfBytes = await readFile(await download.path());
  const pdf = await PDFDocument.load(pdfBytes);
  expect(pdf.getPageCount()).toBe(1);
  await testInfo.attach('compiled-manuscript', { body: pdfBytes, contentType: 'application/pdf' });
  await expect.poll(catalog).toEqual([expect.objectContaining({ title, importOrigin: 'overleaf' })]);
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText('Verified coastal manuscript');
  await expect(welcome).toHaveCount(0);
  await page.locator('.latex-project-title').click();
  const projects = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  await expect(projects.getByRole('heading', { name: 'Imported from Overleaf', exact: true })).toBeVisible();
  await expect(projects.getByRole('button', { name: /^Field study/ })).toBeVisible();
  expect(unexpected).toEqual([]);
});

test('previews, undoes and explicitly compiles the repair for an unused minted declaration', async ({ page, baseURL }) => {
  const home = new URL('latex/?lang=en', baseURL);
  const listingsResponses = [];
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('/api/texlive/listings')) listingsResponses.push([url.origin, response.status()]);
  });
  await page.route('**/*', route => new URL(route.request().url()).origin === home.origin ? route.continue() : route.abort());
  const manuscript = String.raw`\documentclass{article}
\usepackage{listings}
\usepackage{minted}
\begin{document}
\input{sections/intro}
\begin{lstlisting}[language=Python]
print("hello")
\end{lstlisting}
\end{document}
`;
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add('Paper/main.tex', new TextReader(manuscript), { useCompressionStream: false });
  await zip.add('Paper/sections/intro.tex', new TextReader('Checked the local import repair.'), { useCompressionStream: false });
  const archive = { name: 'Paper.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await zip.close()).arrayBuffer()) };
  await page.goto(home.href);
  await page.getByRole('button', { name: 'Import from Overleaf', exact: true }).click();
  await page.getByLabel('Choose Overleaf source ZIP', { exact: true }).setInputFiles(archive);
  const report = page.getByRole('dialog', { name: 'Import compatibility report' });
  const diff = report.locator('.latex-overleaf-repair');
  await expect(diff).toHaveAttribute('open', '');
  await expect(diff.locator('del')).toHaveText(String.raw`\usepackage{minted}`);
  await expect(diff.locator('ins')).toContainText(String.raw`% \usepackage{minted}`);
  await diff.getByRole('button', { name: 'Apply repair' }).click();
  await expect(diff.getByRole('status')).toBeVisible();
  await expect(report.getByRole('button', { name: 'Open and compile', exact: true })).toBeVisible();
  await diff.getByRole('button', { name: 'Undo repair' }).click();
  await expect(diff.getByRole('status')).toHaveCount(0);
  const primary = report.locator('.dialog-actions').getByRole('button', { name: 'Repair and compile', exact: true });
  await expect(primary).toBeVisible();
  await primary.click();
  const welcome = page.getByRole('dialog', { name: 'Welcome from Overleaf' });
  await welcome.getByRole('button', { name: 'Start', exact: true }).click();
  const source = page.locator('.cm-content').first();
  await expect(source).toContainText(String.raw`% \usepackage{minted}`);
  const lines = await source.locator('.cm-line').allTextContents();
  expect(lines.filter(line => line === String.raw`\usepackage{listings}`)).toHaveLength(1);
  await expect(page.locator('.latex-paper .textLayer').getByText('Checked the local import repair.')).toBeVisible({ timeout: 80_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.latex-preview-actions').getByRole('button', { name: 'Download PDF', exact: true }).click(),
  ]);
  expect((await PDFDocument.load(await readFile(await download.path()))).getPageCount()).toBe(1);
  expect(listingsResponses).toEqual([[home.origin, 200]]);
});
