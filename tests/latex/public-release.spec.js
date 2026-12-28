import { createHash } from 'node:crypto';
import { sourceToolbarAction, quickStartTitle } from './start-project.mjs';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openProjectArchive } from '../../src/latex/archive.js';
import { wordManuscriptFixture } from '../fixtures/latex-word-manuscript.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

const apexBuild = process.env.STRATA_PUBLIC_RELEASE === '1' &&
  process.env.STRATA_SITE_URL?.trim().replace(/\/?$/u, '/') === 'https://fellowera.com/';

function guideEditor(baseURL, params = {}) {
  const editor = new URL('./latex/', baseURL);
  if (!apexBuild) editor.searchParams.set('lang', 'en');
  for (const [key, value] of Object.entries(params)) editor.searchParams.set(key, value);
  return editor;
}

async function openGuideEditor(cta, target) {
  // Check the published link first. Only the origin changes for the local preview,
  // so a click never opens production or switches away from the test draft store.
  const path = target.pathname + target.search;
  if (apexBuild) {
    await expect(cta).toHaveAttribute('href', 'https://fellowera.com' + path);
    await cta.evaluate(link => { link.href = link.pathname + link.search; });
  } else {
    await expect(cta).toHaveJSProperty('href', target.href);
  }
  await cta.click();
}

async function download(page, action) {
  const [file] = await Promise.all([page.waitForEvent('download'), action.click()]);
  return readFile(await file.path());
}

test('ignores the account view in a local-only release', async ({ page, baseURL }) => {
  const requests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/latex/')) requests.push(request.url());
  });
  await page.goto(new URL('latex/?lang=fr&view=account', baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  const gallery = page.locator('dialog.latex-template-dialog');
  await expect(gallery).toBeVisible();
  const onlineProjects = gallery.locator('a[href^="../latex-pilot/"]');
  const privacy = gallery.getByRole('link', { name: 'Politique de confidentialité', exact: true });
  await expect(onlineProjects).toHaveJSProperty('href', new URL('latex-pilot/?view=account&lang=fr', baseURL).href);
  await expect(privacy).toHaveJSProperty('href', new URL('privacy/', baseURL).href);
  await onlineProjects.click({ trial: true });
  await privacy.click({ trial: true });
  await expect(page.locator('dialog.latex-account-project-dialog')).toHaveCount(0);
  await expect(page.locator('a[href^="/api/latex/auth/"]')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBeNull();
  expect(await page.evaluate(async () => (await indexedDB.databases()).some(({ name }) => name?.startsWith('strata-latex/')))).toBe(false);
  expect(requests).toEqual([]);
});

test('opens Online projects from a saved public draft and keeps failed writes in the editor', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = Reflect.apply(add, this, args);
      if (this.name === 'updates' && this.transaction.db.name.startsWith('strata-latex/') && window.rejectNextDraftWrite) {
        window.rejectNextDraftWrite = false;
        this.transaction.abort();
      }
      return request;
    };
  });
  const editorUrl = new URL('latex/?lang=en', baseURL).href;
  const accountUrl = new URL('latex-pilot/?view=account&lang=en', baseURL).href;
  const saved = page.locator('.latex-local');
  let accountVisits = 0;
  await page.route(accountUrl, (route) => {
    accountVisits++;
    return route.fulfill({ contentType: 'text/html', body: '<h1>Account workbench test boundary</h1>' });
  });
  await page.goto(editorUrl);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Local draft.tex', mimeType: 'text/plain', buffer: Buffer.from('% Current local draft\n'),
  });
  const source = page.locator('.cm-content');
  await expect(source).toContainText('Current local draft');
  await expect(saved).toHaveAttribute('data-save-state', 'saved');
  const projectId = await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  expect(projectId).toMatch(/^[0-9a-f]{48}$/u);
  await page.evaluate(() => { window.rejectNextDraftWrite = true; });
  await source.press('Control+End');
  await page.keyboard.insertText('% Keep this latest edit\n');
  await expect(saved).toHaveAttribute('data-save-state', 'failed');

  const list = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  const link = list.getByRole('link', { name: 'Online projects', exact: true });
  await button(page, 'Open project list').click();
  await expect(link).toHaveJSProperty('href', accountUrl);
  await link.click();
  await expect(page).toHaveURL(editorUrl);
  await expect(list).toBeHidden();
  await expect(page.getByText('Retry local save before switching projects.', { exact: true })).toBeVisible();
  await expect(source).toContainText('Keep this latest edit');
  expect(accountVisits).toBe(0);

  await button(page, 'Retry local save').click();
  await expect(saved).toHaveAttribute('data-save-state', 'saved');
  await button(page, 'Open project list').click();
  await link.click();
  await expect(page).toHaveURL(accountUrl);
  await expect(page.getByRole('heading', { name: 'Account workbench test boundary' })).toBeVisible();
  expect(accountVisits).toBe(1);
  await page.goBack();
  await expect(page).toHaveURL(editorUrl);
  await expect(source).toContainText('Keep this latest edit');
  expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBe(projectId);
});

for (const profile of [
  { label: 'with a pointer', viewport: { width: 1280, height: 880 }, hasTouch: false },
  { label: 'on a 390px touch viewport', viewport: { width: 390, height: 844 }, hasTouch: true },
]) {
  test('keeps initial template language recovery actionable ' + profile.label, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ viewport: profile.viewport, hasTouch: profile.hasTouch,
      isMobile: profile.hasTouch, serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      let attempts = 0;
      await page.route(/\/ko(?:\.json|-[\w-]+\.js)(?:\?|$)/u, (route) =>
        ++attempts === 1 ? route.fulfill({ status: 503, body: 'Temporarily unavailable' }) : route.continue());
      const target = new URL('./latex/?lang=ko&from=language-retry', baseURL);
      await page.goto(target.href);
      const gallery = page.locator('dialog.latex-template-dialog');
      const notice = gallery.getByRole('alert').filter({ hasText: 'The translation could not load.' });
      await expect(notice).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      const retry = button(gallery, 'Retry');
      if (profile.hasTouch) await retry.tap({ timeout: 4000 });
      else await retry.click({ timeout: 4000 });
      await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
      await expect(page).toHaveURL(target.href);
      await expect(notice).toHaveCount(0);
      await expect(gallery.locator('.latex-language-menu > summary')).toBeFocused();
      await expect(gallery.getByRole('radio', { name: '빈 문서', exact: true })).toBeChecked();
      await expect(button(gallery, 'ZIP 또는 .tex 열기')).toBeVisible();
      expect(attempts).toBe(2);
    } finally { await context.close(); }
  });
}

test('keeps the first TeX engine preparation alive past the compilation deadline', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const release = Promise.withResolvers();
  try {
    const page = await context.newPage();
    await page.route('**/runtime/releases/**/wasm/busytex.wasm', async (route) => {
      await release.promise;
      await route.continue();
    });
    await page.clock.install();
    await page.goto(new URL('latex/?lang=en', baseURL).href);
    await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'slow.tex', mimeType: 'text/plain',
      buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\nA first build on a slow connection.\n\\end{document}\n') });
    const compile = button(page, 'Compile');
    const engine = page.waitForRequest((request) => request.url().endsWith('/wasm/busytex.wasm'));
    await compile.click();
    await engine;
    const preview = page.getByRole('region', { name: 'PDF preview' });
    const activity = page.locator('.latex-compile-progress');
    await expect(activity.getByRole('status')).toHaveText('Downloading compiler runtime…');
    await expect(activity.locator('.latex-transfer-details')).toHaveText('busytex.wasm');
    const progress = activity.getByRole('progressbar', { name: 'Downloading compiler runtime…' });
    await expect(progress).toBeVisible();
    expect(await progress.getAttribute('value')).toBeNull();
    await expect(activity).not.toContainText(/Estimating remaining time|Time remaining unavailable|Elapsed/);
    await page.clock.fastForward(5000);
    await expect(activity).not.toContainText(/Estimating remaining time|Time remaining unavailable|Elapsed/);
    await expect(progress).not.toHaveAttribute('aria-valuetext');
    await page.clock.fastForward(6000);
    await expect(button(page, 'Stop')).toBeVisible();
    await expect(activity).not.toContainText(/Estimating remaining time|Time remaining unavailable/);
    await expect(progress).toHaveAttribute('aria-valuetext', /^Elapsed /);
    await expect(activity).toContainText('Elapsed');

    // A silent transfer is interrupted after 20 s. Hold preparation only after the runtime bytes arrive.
    await page.evaluate(() => {
      const stream = WebAssembly.compileStreaming.bind(WebAssembly);
      WebAssembly.compileStreaming = async (response) => {
        WebAssembly.compileStreaming = stream;
        const module = await stream(response);
        await new Promise(resolve => { window.finishEnginePreparation = resolve; });
        return module;
      };
    });
    release.resolve();
    await page.waitForFunction(() => Boolean(window.finishEnginePreparation));
    await expect(activity.getByRole('status')).toHaveText('Loading local compiler…');
    await page.clock.fastForward(91_000);
    await expect(button(page, 'Stop')).toBeVisible();
    await expect(activity.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /^Elapsed /);
    await page.evaluate(() => window.finishEnginePreparation());
    await expect(compile).toBeEnabled({ timeout: 30_000 });
    await expect(activity.getByRole('progressbar')).toHaveCount(0);
    const pdf = await download(page, button(preview, 'Download PDF'));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  } finally { release.resolve(); await context.close(); }
});

test('opens a LaTeX ZIP guide, keeps the prior project and downloads the compiled PDF', async ({ page, baseURL }) => {
  const guide = new URL('./latex-zip-to-pdf-en.html', baseURL);
  const target = guideEditor(baseURL, { view: 'projects' });
  const projects = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const source = page.locator('.cm-content');
  const cta = page.getByRole('link', { name: 'Open LaTeX workbench', exact: true });
  const external = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== target.origin || url.pathname.startsWith('/api/latex/'))) {
      external.push(url.origin + url.pathname);
    }
  });

  await page.goto(guide.href);
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await openGuideEditor(cta, target);
  await expect(projects).toBeVisible();
  await expect(page).toHaveURL(guideEditor(baseURL).href);
  await expect(button(projects, 'Open ZIP / .tex')).toBeVisible();
  await button(projects, 'New project').click();
  await gallery.getByRole('textbox', { name: 'Project name (optional)' }).fill('Prior local draft');
  await button(gallery, 'Create project').click();
  await source.press('Control+End');
  await page.keyboard.insertText('\n% Retained prior draft');
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');

  target.searchParams.set('from', 'zip-guide-test');
  await page.goto(target.href);
  await expect(projects).toBeVisible();
  await expect(source).toContainText('% Retained prior draft');
  await expect(page).toHaveURL(guideEditor(baseURL, { from: 'zip-guide-test' }).href);

  const body = '\\documentclass{article}\n\\begin{document}\nThis project came from a ZIP.\n' +
    '\\input{sections/findings}\n\\end{document}\n';
  const included = 'Findings from the included file.\n';
  const filename = 'paper/main.tex';
  const archive = zipSync({
    [filename]: strToU8(body),
    'paper/sections/findings.tex': strToU8(included),
  });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(projects, 'Open ZIP / .tex').click()]);
  await picker.setFiles({ name: 'existing-paper.zip', mimeType: 'application/zip', buffer: Buffer.from(archive) });
  await expect(projects).toBeHidden();
  await expect(source).toContainText('This project came from a ZIP.');
  await button(page, 'Compile').click();
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 65_000 });
  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const pdf = await download(page, button(exports, 'Download PDF'));
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const document = await task.promise;
    const { items } = await (await document.getPage(1)).getTextContent();
    const rendered = items.map(({ str }) => str).join(' ');
    expect(rendered).toContain('This project came from a ZIP.');
    expect(rendered).toContain('Findings from the included file.');
  } finally { await task.destroy(); }

  await button(page, 'Open project list').click();
  await projects.getByRole('button', { name: 'Prior local draft', exact: true }).click();
  await expect(source).toContainText('% Retained prior draft');
  expect(external).toEqual([]);
});

test('reopens and compiles a local draft through a localized editor path', async ({ page, context, baseURL }) => {
  test.skip(!apexBuild, 'Requires the localized apex build.');
  const sentence = 'The same draft follows both editor paths.';
  const source = page.locator('.cm-content');
  const projectId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  await page.goto(new URL('./latex/', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'locale-switch.tex', mimeType: 'text/plain',
    buffer: Buffer.from(['\\documentclass{article}', '\\begin{document}', sentence, '\\end{document}'].join('\n')),
  });
  await expect(source).toContainText(sentence);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const draft = await projectId();
  expect(draft).toBeTruthy();

  const french = new URL('./latex/editor-fr.html', baseURL);
  await page.goto(french.href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(source).toContainText(sentence);
  expect(await projectId()).toBe(draft);
  await button(page, 'Aide').click();
  const recovery = page.getByRole('link', { name: 'Ouvrir l’outil de récupération du site' });
  await expect(recovery).toHaveJSProperty('href', new URL('./site-recovery.html?lang=fr&from=latex', baseURL).href);
  await page.keyboard.press('Escape');
  await button(page, 'Compiler').click();
  const preview = page.locator('.latex-paper .textLayer');
  await expect(preview).toContainText(sentence, { timeout: 65_000 });
  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const pdf = await download(page, button(exports, 'Télécharger le PDF'));
  const result = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const { items } = await (await (await result.promise).getPage(1)).getTextContent();
    expect(items.map(({ str }) => str).join(' ')).toContain(sentence);
  } finally { await result.destroy(); }

  await page.locator('.latex-workbench-help').click();
  const language = page.locator('.latex-help-drawer .latex-help-language');
  await language.locator('summary').click();
  await button(language, '日本語').click();
  french.searchParams.set('lang', 'ja');
  await expect(page).toHaveURL(french.href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(source).toContainText(sentence);

  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await expect.poll(() => page.evaluate(async () => {
    const scope = navigator.serviceWorker.controller?.scriptURL;
    const home = new URL('./', scope);
    const cache = await caches.open('strata-latex-offline-v2:' + home.href);
    return Boolean(await cache.match(new URL('?strata-offline-document=2', home)));
  })).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(source).toContainText(sentence);
  expect(await projectId()).toBe(draft);
});

test('recompiles a changed Chinese title after an offline reload without downloading both full fonts', async ({ page, context, baseURL }) => {
  const fullFonts = [];
  context.on('request', request => {
    if (request.url().includes('/fonts/noto-cjk-sc-v2/')) fullFonts.push(request.url());
  });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  await gallery.locator('.latex-template-card').filter({ has: page.getByRole('radio', { name: 'Chinese article', exact: true }) }).click();
  await gallery.getByRole('textbox', { name: 'Project name (optional)' }).fill('初次编译');
  await button(gallery, 'Create project').click();
  const title = page.locator('.latex-source .cm-line').filter({ hasText: '初次编译' });
  const preview = page.locator('.latex-paper .textLayer');
  await expect(title).toBeVisible();
  await button(page, 'Compile').click();
  await expect(preview.first()).toContainText('初次编译', { timeout: 45_000 });
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  await expect.poll(() => page.evaluate(async () => {
    if (!navigator.serviceWorker.controller) return false;
    const home = new URL('./', navigator.serviceWorker.controller.scriptURL);
    const cache = await caches.open('strata-latex-offline-v2:' + home.href);
    return Boolean(await cache.match(new URL('?strata-offline-document=2', home)));
  })).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.insertText('春');
  await expect(title).toContainText('初次编译春');
  await button(page, 'Compile').click();
  await expect(preview.first()).toContainText('初次编译春', { timeout: 35_000 });
  expect(fullFonts).toEqual([]);
});

test('opens the template guide CTA for clean and saved drafts and compiles the chosen template', async ({ page, baseURL }) => {
  const guide = new URL('./latex-templates-en.html', baseURL);
  const workbench = guideEditor(baseURL);
  const intent = guideEditor(baseURL, { view: 'templates' });
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const cta = page.locator('.tool-page-actions').getByRole('link', { name: 'Browse LaTeX templates', exact: true });
  const source = page.locator('.cm-content');
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== workbench.origin || url.pathname.startsWith('/api/latex/'))) {
      requests.push(url.origin + url.pathname);
    }
  });
  const draftId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));

  await page.goto(guide.href);
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await expect(page.locator('.tool-landing')).toBeVisible();
  await openGuideEditor(cta, intent);
  await expect(gallery.getByRole('radio', { name: 'Blank document', exact: true })).toBeChecked();
  await expect(page).toHaveURL(workbench.href);
  expect(await draftId()).toBeNull();
  await gallery.getByRole('textbox', { name: 'Project name (optional)' }).fill('Retained draft');
  await button(gallery, 'Create project').click();
  await expect(source).toBeVisible();
  await source.press('Control+End');
  const retained = '% Preserve this existing draft.';
  await page.keyboard.insertText('\n' + retained);
  await expect(source).toContainText(retained);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const retainedId = await draftId();
  expect(retainedId).toMatch(/^[0-9a-f]{48}$/u);

  const warm = new URL(intent);
  warm.searchParams.set('from', 'templates-guide');
  await page.goto(warm.href);
  await expect(gallery).toBeVisible();
  await expect(source).toContainText(retained);
  expect(await draftId()).toBe(retainedId);
  await expect(page).toHaveURL(guideEditor(baseURL, { from: 'templates-guide' }).href);
  await button(gallery, 'Close dialog').click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(source).toContainText(retained);
  await expect(gallery).toBeHidden();
  expect(await draftId()).toBe(retainedId);

  await page.goto(guide.href);
  await openGuideEditor(cta, intent);
  await expect(gallery).toBeVisible();
  const ieee = page.getByRole('radio', { name: 'IEEE two-column', exact: true });
  await gallery.locator('.latex-template-card').filter({ has: ieee }).click();
  await expect(ieee).toBeChecked();
  await button(gallery, 'Create project').click();
  await expect(gallery).toBeHidden();
  await expect(source).toContainText('IEEEtran');
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const ieeeId = await draftId();
  expect(ieeeId).toMatch(/^[0-9a-f]{48}$/u);
  expect(ieeeId).not.toBe(retainedId);
  await button(page, 'Compile').click();
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 65_000 });

  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const archive = await download(page, button(exports, 'Download source ZIP'));
  const project = await openProjectArchive(new File([archive], 'ieee-source.zip'));
  expect(project.files[project.main]).toContain('IEEEtran');
  expect(project.files['references.bib']).toContain('Practical Calibration Notes');
  expect(project.files['sections/results.tex']).toBeTruthy();
  await exports.locator('.latex-export-menu > summary').click();
  const pdf = await download(page, button(exports, 'Download PDF'));
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const document = await task.promise;
    expect(document.numPages).toBe(2);
    const [paper, references] = await Promise.all([1, 2].map(async (pageNumber) => {
      const content = await (await document.getPage(pageNumber)).getTextContent();
      return content.items.map((item) => item.str).join(' ');
    }));
    expect(paper).toContain('Field Sensor Calibration');
    expect(paper).toMatch(/\[\s*1\s*\]/u);
    expect(references).toContain('Practical Calibration Notes');
  } finally { await task.destroy(); }
  expect(requests).toEqual([]);
});

test('imports selected Word sections from the LaTeX guide and downloads the compiled project', async ({ page, context, baseURL }, evidence) => {
  const guide = new URL('./latex-word-import-en.html', baseURL);
  const workbench = guideEditor(baseURL);
  const title = 'Import a Word Manuscript into a LaTeX Template';
  const cta = page.locator('.tool-page-actions').getByRole('link', { name: 'Open LaTeX workbench', exact: true });
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const source = page.locator('.cm-content');
  const localSave = page.locator('.latex-local');
  const draftId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const { buffer, chapter, files, newImage } = await wordManuscriptFixture();
  const starter = zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) =>
    [name, typeof content === 'string' ? strToU8(content) : content])));
  const outside = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== workbench.origin || url.pathname.startsWith('/api/latex/') ||
      !['GET', 'HEAD'].includes(request.method()))) outside.push([request.method(), url.href]);
  });

  await page.goto('./latex-templates-en.html');
  await page.locator('.tool-related').getByRole('link', { name: title, exact: true }).click();
  await expect(page).toHaveURL(guide.href);
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  await openGuideEditor(cta, workbench);
  await expect(page).toHaveURL(workbench.href);
  await expect(gallery).toBeVisible();
  const [starterFile] = await Promise.all([page.waitForEvent('filechooser'), button(gallery, 'Open ZIP / .tex').click()]);
  await starterFile.setFiles({ name: 'two-column-template.zip', mimeType: 'application/zip', buffer: Buffer.from(starter) });
  await expect(gallery).toBeHidden();
  await expect(source).toContainText('\\documentclass[twocolumn]{article}');
  await expect(localSave).toHaveAttribute('data-save-state', 'saved');
  const saved = await draftId();
  expect(saved).toMatch(/^[a-f0-9]{48}$/u);

  await page.goto(guide.href);
  await openGuideEditor(cta, workbench);
  await expect(source).toContainText('Template baseline');
  await expect(gallery).toBeHidden();
  expect(await draftId()).toBe(saved);
  await button(page, 'results.tex').click();
  await expect(source).toHaveAttribute('aria-label', chapter);
  await (await sourceToolbarAction(page, 'insert', 'Import Word manuscript')).click();
  const intake = page.getByRole('dialog', { name: 'Import Word manuscript', exact: true });
  const [manuscript] = await Promise.all([page.waitForEvent('filechooser'), button(intake, 'Choose .docx').click()]);
  await manuscript.setFiles({ name: 'sensor-study.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer });
  await intake.getByRole('radio', { name: 'Use revised text', exact: true }).check({ timeout: 55_000 });
  await expect(intake.getByRole('checkbox', { name: 'Results', exact: true })).toBeChecked();
  await expect(intake.getByRole('checkbox', { name: 'Discussion', exact: true })).not.toBeChecked();
  const choices = await intake.locator('.latex-word-choices > label').evaluateAll((labels) => labels.map((label) => {
    const control = label.querySelector('input').getBoundingClientRect();
    const title = label.querySelector('span').getBoundingClientRect();
    const bounds = label.getBoundingClientRect();
    return control.width > 0 && control.width < 40 && title.width > 24 && title.x >= control.right &&
      title.right <= bounds.right + 1 && label.scrollWidth <= label.clientWidth;
  }));
  expect(choices).toHaveLength(5);
  expect(choices.every(Boolean)).toBe(true);
  await expect(intake.getByRole('combobox', { name: 'Append to LaTeX file', exact: true })).toHaveValue(chapter);
  await button(intake, 'Preview PDF').click();
  const trial = page.getByRole('dialog', { name: 'Word import preview', exact: true });
  const apply = button(trial, 'Apply import');
  const revised = /retained result was\s*31%/u;
  await expect(apply).toBeEnabled({ timeout: 65_000 });
  await expect(trial.getByRole('region', { name: 'Trial PDF', exact: true }).locator('.textLayer')).toContainText(revised);
  await expect(source).not.toContainText('The retained result');
  await page.screenshot({ path: evidence.outputPath('word-import-compiled-preview.png') });
  await apply.click();
  await expect(trial).toBeHidden();
  await expect(source).toContainText('The retained result was 31\\%');
  await expect(localSave).toHaveAttribute('data-save-state', 'saved');
  expect(await draftId()).toBe(saved);

  const exports = page.locator('.latex-top-actions');
  const exportMenu = exports.locator('.latex-export-menu > summary');
  await exportMenu.click();
  const archive = await download(page, button(exports, 'Download source ZIP'));
  const project = await openProjectArchive(new File([archive], 'word-import-source.zip'));
  expect(project.files[project.main]).toContain('\\section{Template baseline}');
  expect(project.files[chapter].match(/\\section\{Results\}/gu)).toHaveLength(1);
  expect(project.files[chapter]).toContain('\\(\\frac{1}{2}\\)');
  expect(project.files[chapter]).toContain('0007 & 2 \\textless{} 3');
  expect(project.files[chapter]).not.toMatch(/Private introduction|Unchosen discussion/u);
  expect(project.files['figures/image1.png']).toEqual(files['figures/image1.png']);
  expect(project.files['figures/image1-2.png']).toEqual(new Uint8Array(newImage));
  await exportMenu.click();
  const pdf = await download(page, button(exports, 'Download PDF'));
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const document = await task.promise;
    const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
      const content = await (await document.getPage(index + 1)).getTextContent();
      return content.items.map(({ str }) => str).join(' ');
    }));
    const text = pages.join(' ');
    expect(text).toMatch(revised);
    expect(text).toContain('Template baseline');
    expect(text).toContain('The final template wording is stable.');
    expect(text).not.toMatch(/Private introduction|Unchosen discussion/u);
  } finally { await task.destroy(); }
  await writeFile(evidence.outputPath('word-import-source.zip'), archive);
  await writeFile(evidence.outputPath('word-import-compiled.pdf'), pdf);
  expect(outside).toEqual([]);
});

test('reviews a local bibliography from the citation guide and downloads its compiled citation', async ({ page, context, baseURL }, evidence) => {
  const guide = new URL('./latex-citations-en.html', baseURL);
  const workbench = guideEditor(baseURL);
  const title = 'Insert Citations and Build a LaTeX Bibliography Online';
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const cta = page.locator('.tool-page-actions').getByRole('link', { name: 'Open LaTeX workbench', exact: true });
  const source = page.locator('.cm-content');
  const requests = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== workbench.origin || url.pathname.startsWith('/api/latex/') ||
      !['GET', 'HEAD'].includes(request.method()))) requests.push([request.method(), url.href]);
  });

  await page.goto('./latex-templates-en.html');
  const related = page.locator('.tool-related').getByRole('link', { name: title, exact: true });
  await expect(related).toHaveAttribute('href', './latex-citations-en.html');
  await related.click();
  await expect(page).toHaveURL(guide.href);
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await openGuideEditor(cta, workbench);
  await expect(page).toHaveURL(workbench.href);
  await expect(gallery.getByRole('radio', { name: 'Blank document', exact: true })).toBeChecked();
  await button(gallery, 'Create project').click();

  const sentence = 'Field observations remain comparable.';
  const paper = ['\\documentclass{article}', '\\begin{document}', sentence, '\\end{document}', ''].join('\n');
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText(paper);
  await expect(source).toContainText(sentence);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const draftId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const saved = await draftId();
  expect(saved).toMatch(/^[a-f0-9]{48}$/u);

  await page.goto(guide.href);
  await openGuideEditor(cta, workbench);
  await expect(source).toContainText(sentence);
  await expect(gallery).toBeHidden();
  expect(await draftId()).toBe(saved);
  await source.getByText(sentence, { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');

  await button(page, 'Insert reference').click();
  const references = page.getByRole('dialog', { name: 'Insert reference', exact: true });
  await button(references, 'Import bibliography…').click();
  const bib = [
    '@book{field2026, author={Chen, Mira}, title={Portable Field Calibration}, publisher={Example Press}, year={2026}}',
    '@book{other2025, author={Lane, Alex}, title={Unselected Survey Reference}, publisher={Example Press}, year={2025}}',
  ].join('\n\n');
  const bibName = 'field-methods.bib';
  await references.getByLabel('Choose a bibliography file').setInputFiles({
    name: bibName, mimeType: 'text/plain', buffer: Buffer.from(bib),
  });
  await expect(references.getByRole('heading', { name: /field-methods\.bib/ })).toBeFocused();
  await expect(references.getByRole('textbox', { name: 'New bibliography path' })).toHaveValue(bibName);
  const importRows = references.getByRole('list', { name: 'Incoming bibliography records' });
  await expect(importRows.getByRole('checkbox', { name: /Portable Field Calibration/ })).toBeChecked();
  const unselected = importRows.getByRole('checkbox', { name: /Unselected Survey Reference/ });
  await expect(unselected).toBeChecked();
  await unselected.uncheck();
  await expect(references.getByRole('status').filter({ hasText: '1 selected' })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('citation-bibtex-review.png') });
  await button(references, 'Add to project').click();
  await expect(references.getByText('Added 1 to ' + bibName)).toBeVisible();
  const search = references.getByRole('searchbox', { name: 'Search references or labels' });
  await search.fill('field2026');
  await references.getByRole('checkbox', { name: /Portable Field Calibration/ }).check();
  const changes = references.getByLabel('Bibliography change preview');
  await expect(changes).toContainText('\\bibliographystyle{plain}');
  await expect(changes).toContainText('\\bibliography{field-methods}');
  await button(references, 'Link, insert and compile').click();
  await expect(references).toBeHidden();
  const citation = 'Field observations remain comparable~\\cite{field2026}.';
  await expect(source).toContainText(citation);
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 65_000 });
  const printed = page.locator('.latex-paper[data-active=true] .textLayer');
  const marker = /Field observations remain comparable\s*\[\s*1\s*\]\./u;
  await expect(printed).toContainText(marker);
  await expect(printed).toContainText(/Portable field calibration/i);
  await page.screenshot({ path: evidence.outputPath('citation-compiled-pdf.png') });

  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const archive = await download(page, button(exports, 'Download source ZIP'));
  const project = await openProjectArchive(new File([archive], 'citation-source.zip'));
  expect(project.files[project.main]).toContain(citation);
  expect(project.files[project.main]).toContain('\\bibliography{field-methods}');
  expect(project.files[bibName]).toContain('@book{field2026');
  expect(project.files[bibName]).not.toContain('other2025');
  const pdf = await download(page, button(page.locator('.latex-preview-actions'), 'Download PDF'));
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const document = await task.promise;
    expect(document.numPages).toBe(1);
    const content = await (await document.getPage(1)).getTextContent();
    const text = content.items.map(({ str }) => str).join(' ');
    expect(text).toMatch(marker);
    expect(text).toContain('References');
    expect(text).toMatch(/Portable field calibration/i);
    expect(text).not.toMatch(/Unselected survey reference/i);
  } finally { await task.destroy(); }
  await writeFile(evidence.outputPath('citation-compiled.pdf'), pdf);
  expect(requests).toEqual([]);
});

test('compiles the PDF appendix guide with selected pages in the requested order', async ({ page, context, baseURL }, evidence) => {
  const guide = new URL('./latex-pdf-appendix-en.html', baseURL);
  const workbench = guideEditor(baseURL);
  const title = 'Add a PDF Appendix to LaTeX';
  const usePdfPages = '\\usepackage{pdfpages}';
  const includeAppendix = '\\includepdf[pages={2,1}]{appendix.pdf}';
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const cta = page.locator('.tool-page-actions').getByRole('link', { name: 'Open LaTeX workbench', exact: true });
  const source = page.locator('.cm-content');
  const draftId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const requests = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== workbench.origin || url.pathname.startsWith('/api/latex/') ||
      !['GET', 'HEAD'].includes(request.method()))) requests.push([request.method(), url.href]);
  });

  await page.goto('./latex-templates-en.html');
  const related = page.locator('.tool-related').getByRole('link', { name: title, exact: true });
  await expect(related).toHaveAttribute('href', './latex-pdf-appendix-en.html');
  await related.click();
  await expect(page).toHaveURL(guide.href);
  await expect(page.locator('.static-tool-shell')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.locator('.tool-instructions')).toContainText(usePdfPages);
  await expect(page.locator('.tool-instructions')).toContainText(includeAppendix);
  await openGuideEditor(cta, workbench);
  await expect(page).toHaveURL(workbench.href);
  await expect(gallery.getByRole('radio', { name: 'Blank document', exact: true })).toBeChecked();
  await button(gallery, 'Create project').click();

  const attachment = await PDFDocument.create();
  const font = await attachment.embedFont(StandardFonts.Helvetica);
  const markers = ['Appendix field page one', 'Appendix field page two', 'Appendix field page three'];
  for (const marker of markers) {
    const appendixPage = attachment.addPage([420, 560]);
    appendixPage.drawText(marker, { x: 48, y: 480, size: 21, font });
  }
  const original = Buffer.from(await attachment.save());
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Add files').click()]);
  await chooser.setFiles({ name: 'appendix.pdf', mimeType: 'application/pdf', buffer: original });
  const appendixFile = button(page, 'appendix.pdf');
  await expect(appendixFile).toBeVisible();
  await appendixFile.click();
  const attachmentPreview = page.locator('.latex-binary');
  await expect(attachmentPreview.getByRole('img', { name: 'Page 1 of 3', exact: true })).toBeVisible();
  await button(attachmentPreview, 'Next PDF page').click();
  await expect(attachmentPreview.getByRole('img', { name: 'Page 2 of 3', exact: true })).toBeVisible();
  expect(await download(page, button(attachmentPreview, 'Download file'))).toEqual(original);
  await button(page, 'main.tex').click();

  const manuscript = 'Field measurements manuscript.';
  const paper = ['\\documentclass{article}', '\\begin{document}', manuscript, '\\end{document}', ''].join('\n');
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText(paper);
  await expect(source).toContainText(manuscript);
  await appendixFile.click();
  const range = attachmentPreview.getByRole('textbox', { name: 'Pages', exact: true });
  const insertAppendix = button(attachmentPreview, 'Insert as PDF appendix');
  await range.fill('9');
  await expect(insertAppendix).toBeDisabled();
  await range.fill('2,1');
  await insertAppendix.click();
  await expect(source).toContainText(includeAppendix);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const saved = await draftId();
  expect(saved).toMatch(/^[a-f0-9]{48}$/u);

  await page.goto(guide.href);
  await openGuideEditor(cta, workbench);
  await expect(gallery).toBeHidden();
  await expect(appendixFile).toBeVisible();
  await expect(source).toContainText(includeAppendix);
  expect(await draftId()).toBe(saved);
  const footer = page.locator('.latex-preview-footer');
  await expect(footer.getByText('pdfLaTeX', { exact: true })).toBeVisible();
  await button(page, 'Compile').click();
  await expect(footer.getByRole('status')).toContainText('Compiled', { timeout: 65_000 });

  const printed = page.locator('.latex-paper[data-active=true] .textLayer');
  const next = button(page, 'Next page');
  await expect(printed).toContainText(manuscript);
  await next.click();
  await expect(printed).toContainText(markers[1]);
  await page.screenshot({ path: evidence.outputPath('appendix-reordered-preview.png') });
  await next.click();
  await expect(printed).toContainText(markers[0]);
  await expect(next).toBeDisabled();

  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const archive = await download(page, button(exports, 'Download source ZIP'));
  const project = await openProjectArchive(new File([archive], 'appendix-source.zip'));
  expect(project.main).toBe('main.tex');
  expect(project.engine).toBe('pdflatex');
  expect(project.files[project.main]).toContain(usePdfPages);
  expect(project.files[project.main]).toContain(includeAppendix);
  expect(project.files[project.main]).toContain(manuscript);
  expect(Buffer.from(project.files['appendix.pdf']).equals(original)).toBe(true);

  const pdf = await download(page, button(page.locator('.latex-preview-actions'), 'Download PDF'));
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const document = await task.promise;
    expect(document.numPages).toBe(3);
    const pageTexts = await Promise.all([1, 2, 3].map(async (index) => {
      const content = await (await document.getPage(index)).getTextContent();
      return content.items.map(({ str }) => str).join(' ');
    }));
    const printedMarkers = pageTexts.map((text) => [manuscript, ...markers].filter((marker) => text.includes(marker)));
    expect(printedMarkers).toEqual([[manuscript], [markers[1]], [markers[0]]]);
  } finally { await task.destroy(); }
  await writeFile(evidence.outputPath('appendix-compiled.pdf'), pdf);
  await writeFile(evidence.outputPath('appendix-source.zip'), archive);
  expect(requests).toEqual([]);
});

test('keeps ViTeX local on invitation and remembered-room entry and delivers editable source, review ZIP and PDF', async ({ page, baseURL }) => {
  const sockets = [];
  const accountRequests = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/latex/')) accountRequests.push(request.url());
  });
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    window.roomSocketAttempts = [];
    window.WebSocket = class extends NativeWebSocket {
      constructor(url, protocols) {
        window.roomSocketAttempts.push(String(url));
        super(url, protocols);
      }
    };
  });
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const invitation = new URL('latex/?lang=en', baseURL);
  invitation.hash = new URLSearchParams({ relay, room: '2'.repeat(48) }).toString();
  await page.goto(invitation.href);
  await expect(page.locator('meta[name="strata-collaboration"]')).toHaveAttribute('content', 'local-only');
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy).toContain("connect-src 'self' http://127.0.0.1:*");
  expect(policy).not.toMatch(/\bwss?:/);
  await expect(page.getByRole('dialog', { name: 'New LaTeX project' }).getByRole('radio', { name: 'Blank document' })).toBeChecked();
  await expect(button(page, 'Join project')).toHaveCount(0);
  expect(await page.evaluate(() => window.roomSocketAttempts)).toEqual([]);

  const wording = 'Local only delivery revision';
  const draft = '\\documentclass{article}\n\\begin{document}\nDraft before editing.\n\\end{document}\n';
  const edited = draft.replace('Draft before editing.', wording + '.');
  const picker = page.getByLabel('Choose LaTeX project');
  await picker.setInputFiles({ name: 'Local delivery.tex', mimeType: 'text/plain', buffer: Buffer.from(draft) });
  const source = page.locator('.cm-content');
  await expect(source).toContainText('Draft before editing.');
  await expect(button(page, 'Offline review')).toBeVisible();
  await expect(button(page, 'Join project')).toHaveCount(0);
  expect(await page.evaluate(() => window.roomSocketAttempts)).toEqual([]);
  await button(page, 'Open project list').click();
  const projects = page.getByRole('dialog', { name: 'LaTeX projects' });
  await expect(projects).toBeVisible();
  await expect(button(projects, 'Online projects')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText(edited);
  await expect(source).toContainText(wording);
  const projectId = await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  expect(projectId).toMatch(/^[0-9a-f]{48}$/);
  await page.evaluate(({ id, relay }) => {
    localStorage.setItem('strata.latex.room.v1/' + id, JSON.stringify({ server: relay, name: 'Synthetic room' }));
  }, { id: projectId, relay });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await expect(source).toContainText(wording);
  expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBe(projectId);

  await button(page, 'Find LaTeX tools').click();
  const finder = page.getByRole('dialog', { name: 'Find LaTeX tools' });
  const query = finder.getByRole('combobox', { name: 'Search tools' });
  await query.fill('live room invite');
  await expect(finder.getByRole('status')).toContainText('No matching commands or locations.');
  await query.fill('review ZIP');
  await finder.getByRole('option', { name: 'Offline review', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Offline review', exact: true });
  await expect(review).toBeVisible();
  await expect(review.getByLabel('Relay address')).toHaveCount(0);
  await expect(button(review, 'Join a room')).toHaveCount(0);
  await button(review, 'Send a review ZIP').click();
  const request = page.getByRole('dialog', { name: 'Send a review ZIP' });
  const reviewZip = await download(page, button(request, 'Download request ZIP'));
  const reviewCopy = await openProjectArchive(new File([reviewZip], 'request.zip'));
  expect(reviewCopy.exchange.kind).toBe('request');
  expect(reviewCopy.files[reviewCopy.main]).toContain(wording);

  await button(page, 'Offline review').click();
  await button(review, 'Review returned changes').click();
  const returned = page.getByRole('dialog', { name: 'Review returned changes', exact: true });
  const returnInput = returned.getByLabel('Choose return ZIP');
  const diagnostic = returned.locator('details.structured-diagnostic');
  await returnInput.setInputFiles({ name: 'damaged.zip', mimeType: 'application/zip', buffer: Buffer.from('damaged archive') });
  await expect(returned.getByRole('alert')).toHaveText('Could not read the ZIP. Choose another file or ask for a new copy.');
  await expect(diagnostic.locator('p')).toBeHidden();
  await diagnostic.getByText('Technical details', { exact: true }).click();
  await expect(diagnostic.locator('p')).toHaveText('File format is not recognized');
  await returnInput.setInputFiles({ name: 'request.zip', mimeType: 'application/zip', buffer: reviewZip });
  await expect(returned.getByRole('alert')).toHaveText('Choose the return ZIP downloaded from the review copy.');
  await expect(diagnostic).toHaveCount(0);
  await button(returned, 'Close dialog').click();
  await expect(source).toContainText(wording);

  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const sourceZip = await download(page, button(exports, 'Download source ZIP'));
  const sourceCopy = await openProjectArchive(new File([sourceZip], 'source.zip'));
  expect(sourceCopy.files[sourceCopy.main]).toBe(edited);
  await picker.setInputFiles({ name: 'Reopened source.zip', mimeType: 'application/zip', buffer: sourceZip });
  await expect(source).toContainText(wording);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).not.toBe(projectId);

  await button(page, 'Compile').click();
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 65_000 });
  await exports.locator('.latex-export-menu > summary').click();
  const pdf = await download(page, button(exports, 'Download PDF'));
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  try {
    const document = await task.promise;
    expect(document.numPages).toBe(1);
    const output = await document.getPage(1);
    const text = await output.getTextContent();
    expect(text.items.map((item) => item.str).join(' ')).toContain(wording);
  } finally { await task.destroy(); }
  expect(await page.evaluate(() => window.roomSocketAttempts)).toEqual([]);
  expect(sockets).toEqual([]);
  expect(accountRequests).toEqual([]);
});

test.describe('explicit LaTeX sample launcher', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  const editor = page => page.locator('.latex-source .cm-content');
  const templates = page => page.locator('dialog.latex-template-dialog');

  test('paints the packaged sample and localized desktop editor from the explicit launcher', async ({ page, baseURL }, info) => {
    await page.addInitScript(title => {
      if (new URL(location.href).searchParams.get('view') !== 'sample') return;
      history.replaceState({ ...history.state, launchProbe: 'keep this history state' }, '', location.href);
      const timing = (window.sampleLaunchTiming = { editorMs: null, paperMs: null, visibleFrameMs: null });
      function measure() {
        if (timing.editorMs === null) {
          const source = document.querySelector('.latex-source .cm-content[contenteditable="true"]');
          if (source?.textContent.includes(title) && source.getClientRects().length) timing.editorMs = performance.now();
        }
        if (timing.paperMs === null) {
          const sheet = document.querySelector('.latex-paper[data-page="1"][data-rendered="true"]');
          const raster = sheet?.querySelector('.latex-page-raster[data-visible="true"] > canvas');
          if (raster?.width && raster.height && raster.getClientRects().length) timing.paperMs = performance.now();
        }
        if (timing.editorMs !== null && timing.paperMs !== null) {
          requestAnimationFrame(() => { timing.visibleFrameMs = performance.now(); });
        } else if (performance.now() < 15_000) requestAnimationFrame(measure);
      }
      requestAnimationFrame(measure);
    }, quickStartTitle);

    const closed = new URL('latex/?lang=zh&from=sample-launcher', baseURL);
    const entry = new URL(closed);
    entry.searchParams.set('view', 'sample');
    const assetUrl = new URL('sample.pdf', entry);
    let pdf;
    page.on('response', response => {
      if (response.url() === assetUrl.href && response.request().method() === 'GET') pdf ??= response;
    });
    await page.goto(entry.href, { waitUntil: 'commit' });
    await page.waitForFunction(() => Number.isFinite(window.sampleLaunchTiming?.visibleFrameMs), null, { timeout: 16_000 });
    const timing = await page.evaluate(() => window.sampleLaunchTiming);
    await expect(page).toHaveURL(closed.href);
    await expect(templates(page)).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    const fileMenu = page.locator('[data-workbench-menu="file"] > summary');
    await expect(fileMenu).toHaveText('文件');
    await expect(editor(page)).toBeEditable();
    const firstPage = page.locator('.latex-paper[data-page="1"][data-rendered="true"]');
    await expect(firstPage.locator('.textLayer')).toContainText(quickStartTitle);
    expect(pdf?.status()).toBe(200);
    await fileMenu.press('Enter');
    const bytes = await download(page, page.locator('[data-workbench-menu="file"]')
      .getByRole('button', { name: '下载 PDF', exact: true }));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const packagedSample = await readFile(new URL('../../public/latex/sample.pdf', import.meta.url));
    expect(sha256).toBe(createHash('sha256').update(packagedSample).digest('hex'));
    const sampleTiming = {
      ...timing, locale: await page.locator('html').getAttribute('lang'), menu: await fileMenu.textContent(),
      sample: { path: assetUrl.pathname, bytes: bytes.length, sha256 },
    };
    const timingJson = JSON.stringify(sampleTiming);
    console.log('sample-launch-timing ' + timingJson);
    await info.attach('sample-launch-timing', { body: timingJson, contentType: 'application/json' });
    // Check persistence even if the launcher misses its performance target.
    expect.soft(timing.visibleFrameMs).toBeLessThanOrEqual(3000);
    expect(await page.evaluate(() => history.state?.launchProbe)).toBe('keep this history state');

    await editor(page).press('Control+End');
    await page.keyboard.insertText('\n% Keep this edit from the direct sample.');
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const catalog = () => page.evaluate(() => ({
      id: sessionStorage.getItem('strata.latex.last.v1') ?? localStorage.getItem('strata.latex.last.v1'),
      entries: JSON.parse(localStorage.getItem('strata.latex.projects.v1') ?? '[]').map(item => item.id),
    }));
    const original = await catalog();
    expect(original.id).toMatch(/^[a-f0-9]{48}$/u);
    expect(original.entries).toEqual([original.id]);

    await page.reload();
    await expect(page).toHaveURL(closed.href);
    // CodeMirror only renders lines near the viewport. Revisit the appended line after reload.
    await editor(page).press('Control+End');
    await expect(editor(page)).toContainText('Keep this edit from the direct sample.');
    expect(await catalog()).toEqual(original);
  });

  test('preserves the ordinary first gallery and the explicit template intent', async ({ page, baseURL }) => {
    const plain = new URL('latex/?lang=en', baseURL);
    await page.goto(plain.href);
    await expect(templates(page)).toBeVisible();
    await expect(editor(page)).toHaveCount(0);

    const closed = new URL('latex/?lang=fr&from=template-guide', baseURL);
    const entry = new URL(closed);
    entry.searchParams.set('view', 'templates');
    await page.goto(entry.href);
    await expect(templates(page)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page).toHaveURL(closed.href);
    await expect(editor(page)).toHaveCount(0);
  });

  test('resumes an existing draft from the sample link without creating an example', async ({ page, baseURL }) => {
    const marker = 'Keep this particular saved field notebook.';
    await page.goto(new URL('latex/?lang=en&view=templates', baseURL).href);
    await expect(templates(page)).toBeVisible();
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: 'Field notebook.tex', mimeType: 'text/plain',
      buffer: Buffer.from(['\\documentclass{article}', '\\begin{document}', marker, '\\end{document}', ''].join('\n')),
    });
    await expect(editor(page)).toContainText(marker);
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const catalog = () => page.evaluate(() => ({
      id: sessionStorage.getItem('strata.latex.last.v1') ?? localStorage.getItem('strata.latex.last.v1'),
      entries: JSON.parse(localStorage.getItem('strata.latex.projects.v1') ?? '[]').map(({ id, title }) => ({ id, title })),
    }));
    const original = await catalog();
    expect(original.id).toMatch(/^[a-f0-9]{48}$/u);
    expect(original.entries.map(item => item.id)).toEqual([original.id]);

    const closed = new URL('latex/?lang=zh&from=sample-launcher', baseURL);
    const entry = new URL(closed);
    entry.searchParams.set('view', 'sample');
    await page.goto(entry.href);
    await expect(page).toHaveURL(closed.href);
    await expect(editor(page)).toContainText(marker);
    await expect(page.locator('[data-workbench-menu="file"] > summary')).toHaveText('文件');
    await expect(templates(page)).toHaveCount(0);
    expect(await catalog()).toEqual(original);

    await page.evaluate(() => {
      localStorage.removeItem('strata.latex.last.v1');
      sessionStorage.removeItem('strata.latex.last.v1');
    });
    await page.goto(entry.href);
    await expect(page).toHaveURL(closed.href);
    const projects = page.getByRole('dialog', { name: 'LaTeX 项目', exact: true });
    const existing = projects.getByRole('button', { name: original.entries[0].title, exact: true });
    await expect(existing).toBeVisible();
    await expect(editor(page)).toHaveCount(0);
    expect(await catalog()).toEqual({ ...original, id: null });
    await existing.click();
    await expect(editor(page)).toContainText(marker);
    expect(await catalog()).toEqual(original);
  });

  test('keeps ambiguous entry queries in the original first gallery', async ({ page, baseURL }) => {
    const mixed = new URL('latex/?lang=en&view=sample&view=templates&from=sample-launcher', baseURL);
    await page.goto(mixed.href);
    await expect(templates(page)).toBeVisible();
    await expect(editor(page)).toHaveCount(0);
    await expect(page).toHaveURL(mixed.href);

    const linked = new URL('latex/?lang=en&view=sample&project=example-existing#section', baseURL);
    await page.goto(linked.href);
    await expect(templates(page)).toBeVisible();
    await expect(editor(page)).toHaveCount(0);
    await expect(page).toHaveURL(linked.href);
  });

  test('preserves the localized SEO pathname for the explicit sample', async ({ page, baseURL }) => {
    const closed = new URL('latex/editor-de.html', baseURL);
    const entry = new URL(closed);
    entry.searchParams.set('view', 'sample');
    await page.goto(entry.href);
    await expect(page).toHaveURL(closed.href);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('[data-workbench-menu="file"] > summary')).toHaveText('Datei');
    await expect(editor(page)).toContainText(quickStartTitle);
  });
});
