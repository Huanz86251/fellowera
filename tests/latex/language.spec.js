import { expectSameRebuiltPdf } from './rebuilt-pdf.mjs';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import entryBrowserCopy from '../../latex/entry-browser-copy.json' with { type: 'json' };
import entryFailureCopy from '../../latex/entry-failure-copy.json' with { type: 'json' };
import { openProjectArchive } from '../../src/latex/archive.js';
import { localVersionsAction, openWithExample, sourceToolbarAction, quickStartTitle } from './start-project.mjs';

const latexEntryModule = /\/(?:src\/latex\/main\.jsx|assets\/latex-[\w-]+\.js)(?:\?.*)?$/u;

async function pauseEntryTimer(page) {
  await page.clock.install({ time: new Date('2026-12-08T02:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-08T02:00:01Z'));
}

async function openHelpLanguagePicker(page, touch = false) {
  const activate = (target) => touch ? target.tap() : target.press('Enter');
  await activate(page.locator('.latex-workbench-help'));
  const picker = page.locator('.latex-help-drawer .latex-help-language');
  await activate(picker.locator('summary'));
  return picker;
}

test('gives an editor-specific upgrade notice before an unsupported browser can stall on startup', async ({ page }) => {
  await pauseEntryTimer(page);
  await page.addInitScript(() => {
    window.RegExp = new Proxy(RegExp, { construct(target, args) {
      if (String(args[0]).includes('(?<!')) throw new SyntaxError('Lookbehind unavailable');
      return Reflect.construct(target, args);
    } });
  });
  await page.route(latexEntryModule, route => route.abort());
  await page.goto('latex/?lang=ar');
  await page.clock.runFor(21_000);
  const entry = page.locator('.latex-entry-startup');
  await expect(entry.getByRole('status')).toHaveText(entryBrowserCopy.ar);
  await expect(entry.getByRole('button')).toHaveCount(0);
  await expect(entry.locator('a, svg')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
});

test.describe('PDF worker compatibility', () => {
  // The offline service worker can satisfy PDF requests before they reach
  // Playwright. Intercept the original scripts in both isolated realms.
  test.use({ serviceWorkers: 'block' });

  test('older browser APIs still allow a sample, compilation, PDF search and download', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      delete AbortSignal.any;
      delete String.prototype.isWellFormed;
      delete String.prototype.toWellFormed;
      delete Promise.withResolvers;
      delete Map.groupBy;
    });
    // A separate realm runs the bundled PDF workers. Simulate the same older API
    // there before evaluating the production output. Local dev uses module imports.
    const workers = new Set();
    await page.context().route(/\/assets\/pdf\.(worker|renderer)-[\w-]+\.js$/u, async route => {
      const response = await route.fetch();
      workers.add(route.request().url().includes('pdf.renderer-') ? 'renderer' : 'worker');
      await route.fulfill({ response, body: 'delete Promise.withResolvers;\n' + await response.text() });
    });
    await openWithExample(page, 'latex/?lang=en');
    const paper = page.locator('.latex-paper[data-rendered=true]').first();
    await expect(paper).toBeVisible({ timeout: 30_000 });
    const checks = await page.evaluate(async () => {
      const first = new AbortController(), second = new AbortController();
      const both = AbortSignal.any([first.signal, second.signal, first.signal]);
      second.abort('stop');
      first.abort('later');
      const done = Promise.withResolvers();
      done.resolve('ready');
      const groups = Map.groupBy(['one', 'two', 'four'], item => item.length);
      return [both.reason, AbortSignal.any([first.signal, second.signal]).reason, await done.promise,
        'A📄'.isWellFormed(), 'A\uD800'.isWellFormed(), 'A\uDC00📄'.toWellFormed(), groups.get(3)];
    });
    expect(checks).toEqual(['stop', 'later', 'ready', true, false, 'A�📄', ['one', 'two']]);
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Compile').click();
    await expect(page.getByRole('status').filter({ hasText: /^Compiled/u }).first()).toBeVisible({ timeout: 60_000 });
    await expect(paper).toContainText(quickStartTitle);
    await expect(paper.locator('canvas').first()).toBeVisible();
    await button('Find in PDF').click();
    await expect(page.getByLabel('PDF search text', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const download = page.waitForEvent('download');
    await button('Download PDF').click();
    const file = await readFile(await (await download).path());
    expect(file.subarray(0, 5).toString()).toBe('%PDF-');
    if (await page.locator('script[src*="/assets/latex-"]').count()) {
      expect(workers).toEqual(new Set(['worker', 'renderer']));
    }
    expect(errors).toEqual([]);
  });
});

test('keeps the English LaTeX landing and guides available while startup is delayed', async ({ page, baseURL }) => {
  await pauseEntryTimer(page);
  const download = Promise.withResolvers();
  await page.route(latexEntryModule, async route => {
    await download.promise;
    await route.continue();
  });
  await page.goto(new URL('latex/', baseURL).href, { waitUntil: 'commit' });
  const landing = page.locator('#root > .latex-entry');
  const heading = landing.getByRole('heading', { level: 1 });
  const guides = landing.locator('a[href$="latex-templates-en.html"]');
  const recovery = landing.getByRole('link', { name: 'Open site recovery', exact: true });
  const retry = landing.getByRole('button', { name: 'Retry', exact: true });
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(heading).toBeVisible();
  await expect(guides).toBeVisible();
  await expect(recovery).toBeHidden();
  const mark = landing.locator('.latex-entry-wordmark');
  await page.clock.runFor(399);
  await expect(mark).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  await expect(mark.locator('path').first()).toHaveCSS('animation-name', 'latex-entry-write');
  await page.clock.runFor(19_599);
  await expect(retry).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(retry).toBeVisible();
  await expect(heading).toBeVisible();
  await expect(guides).toBeVisible();
  await expect(recovery).toBeHidden();
  download.resolve();
  await page.clock.resume();
  await expect(landing).toHaveCount(0);
  await expect(page.locator('dialog.latex-template-dialog')).toBeVisible();
});

test.describe('Static LaTeX fallback', () => {
  test.use({ javaScriptEnabled: false });
  test('keeps the English recovery link when scripts cannot run', async ({ page, baseURL }) => {
    await page.goto(new URL('latex/', baseURL).href);
    await expect(page.getByRole('link', { name: 'Open site recovery', exact: true })).toBeVisible();
    const templates = page.locator('.latex-entry a[href$="latex-templates-en.html"]');
    await expect(templates).toHaveAccessibleName(/^LaTeX templates\b/iu);
    await expect(templates).toBeVisible();
  });
});

test('keeps slow German entry recoverable without claiming failure before a real load error', async ({ page, baseURL }) => {
  await pauseEntryTimer(page);
  const fail = Promise.withResolvers();
  await page.route(latexEntryModule, async route => {
    await fail.promise;
    await route.abort();
  });
  await page.goto(new URL('latex/?lang=de', baseURL).href, { waitUntil: 'commit' });
  const waiting = page.locator('.latex-entry-startup');
  const retry = waiting.getByRole('button', { name: 'Erneut versuchen' });
  const recovery = waiting.getByRole('link', { name: 'Website-Wiederherstellung öffnen' });
  await expect(waiting.getByRole('status')).toHaveText('Wird geladen…');
  await page.clock.runFor(6500);
  await expect(retry).toHaveCount(0);
  await expect(recovery).toHaveCount(0);
  await page.clock.runFor(13_500);
  await expect(retry).toBeVisible();
  await expect(recovery).toHaveCount(0);
  fail.resolve();
  await expect(waiting.getByRole('status')).toHaveText(entryFailureCopy.de);
  await expect(recovery).toBeVisible();
  await expect(retry).toHaveCount(1);
});

for (const { language, request, direction, retry, recovery } of [
  { language: 'de', request: 'de-DE', direction: 'ltr', retry: 'Erneut versuchen',
    recovery: 'Website-Wiederherstellung öffnen' },
  { language: 'ar', request: 'ar-SA', direction: 'rtl', retry: 'إعادة المحاولة',
    recovery: 'فتح صفحة استعادة الموقع' },
]) {
  test(`uses the requested ${language} before the LaTeX module loads`, async ({ page, baseURL }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: language === 'ar' ? 'reduce' : 'no-preference' });
    await pauseEntryTimer(page);
    await page.route(latexEntryModule, (route) => route.abort());
    const entry = new URL(`latex/?lang=${request}&view=draft#source`, baseURL);
    await page.goto(entry.href);
    const waiting = page.locator('.latex-entry-startup');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
    await expect(waiting.getByRole('status')).toHaveText(entryFailureCopy[language]);
    const logo = waiting.locator('.latex-entry-wordmark');
    await expect(logo).toBeVisible();
    await expect(logo.locator('path').first()).toHaveCSS('animation-name', language === 'ar' ? 'none' : 'latex-entry-write');
    await expect(page.locator('#latex-entry-title')).toBeHidden();
    await expect(page).toHaveTitle((await waiting.getByRole('heading', { level: 1 }).textContent()) + ' | FellowEra');
    await expect(page).toHaveURL(entry.href);
    const button = waiting.getByRole('button', { name: retry, exact: true });
    await expect(button).toBeVisible();
    await page.clock.runFor(20_000);
    await expect(button).toHaveCount(1);
    const link = waiting.getByRole('link', { name: recovery, exact: true });
    const recoveryFrom = process.env.STRATA_PUBLIC_RELEASE !== '1' && process.env.STRATA_LATEX_ACCOUNT_PREVIEW === '1' ? 'pilot' : 'latex';
    await expect(link).toHaveAttribute('href', new URL(`../site-recovery.html?lang=${language}&from=${recoveryFrom}`, entry).href);
    await page.screenshot({ path: testInfo.outputPath('first-frame.png'), animations: 'disabled' });
    await page.unroute(latexEntryModule);
    await button.focus();
    await button.press('Enter');
    await expect(waiting).toHaveCount(0);
    await expect(page).toHaveURL(entry.href);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
  });
}

test('keeps legacy Hebrew and Indonesian links in the requested language before the editor loads', async ({ page, baseURL }) => {
  await pauseEntryTimer(page);
  await page.route(latexEntryModule, route => route.abort());
  for (const [request, expected, dir] of [['iw-IL', 'he', 'rtl'], ['in-ID', 'id', 'ltr']]) {
    await page.goto(new URL('latex/?lang=' + request, baseURL).href);
    await expect(page.locator('html')).toHaveAttribute('lang', expected);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await expect(page.locator('.latex-entry-startup').getByRole('status')).toHaveText(entryFailureCopy[expected]);
  }
});

test('defaults the unqualified LaTeX entry to English with a supported browser language', async ({ page, baseURL }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'languages', { get: () => ['ar-SA', 'fr-FR'] }));
  const entry = new URL('latex/?view=receipt#heading', baseURL);
  await page.goto(entry.href);
  await expect(page.locator('.latex-template-dialog')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page).toHaveURL(entry.href);
});

test('the neutral LaTeX URL follows the tool language while explicit links keep their own language', async ({ page, baseURL }) => {
  await page.goto(new URL('json-viewer-en.html', baseURL).href);
  const picker = page.locator('details.language-picker').first();
  await picker.locator('summary').click();
  await picker.getByRole('link', { name: '简体中文', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  const neutral = new URL('latex/?view=receipt#heading', baseURL);
  const explicit = new URL(neutral);
  explicit.searchParams.set('lang', 'ar');
  for (const [url, language, dir] of [[neutral, 'zh-CN', 'ltr'], [explicit, 'ar', 'rtl'], [neutral, 'zh-CN', 'ltr']]) {
    await page.goto(url.href);
    await expect(page.locator('.latex-template-dialog')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await expect(page).toHaveURL(url.href);
  }
});

test('uses German labels for project actions, source formatting and a named local version', async ({ page, baseURL }) => {
  await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
  await page.goto(new URL('latex/?lang=de', baseURL).href);
  const templates = page.locator('dialog.latex-template-dialog');
  await templates.locator('.latex-template-card').filter({ has: page.locator('input[value="blank"]') }).click();
  await templates.locator('button[type="submit"]').click();
  const source = page.locator('.latex-source');
  await expect(source.getByRole('button', { name: 'Auswahl fett formatieren', exact: true })).toBeEnabled();
  await expect(source.getByRole('button', { name: 'Auswahl hervorheben', exact: true })).toBeEnabled();

  await page.getByRole('button', { name: 'LaTeX-Werkzeuge suchen', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'LaTeX-Werkzeuge suchen', exact: true });
  const query = palette.getByRole('combobox');
  await query.fill('> Projekt öffnen oder importieren');
  await expect(palette.getByRole('option', { name: 'Projekt öffnen oder importieren', exact: true })).toBeVisible();
  await query.fill('> Kompilierprotokoll öffnen');
  const log = palette.getByRole('option', { name: 'Kompilierprotokoll öffnen', exact: true });
  await expect(log).toHaveAttribute('aria-disabled', 'true');
  await expect(log).toContainText('Kompilieren Sie das Projekt, um das Protokoll zu sehen.');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Projektliste öffnen', exact: true }).click();
  const projects = page.getByRole('dialog', { name: 'LaTeX-Projekte', exact: true });
  if (await projects.locator('.latex-online-project-entry').count()) {
    await expect(projects.getByRole('heading', { name: 'Entwürfe auf diesem Gerät', exact: true })).toBeVisible();
  }
  await projects.getByLabel('Aktueller Projektname', { exact: true }).fill('Lokale Prüffassung');
  await projects.getByRole('button', { name: 'Projekt umbenennen', exact: true }).click();
  await expect(page.locator('.latex-project-title')).toHaveText('Lokale Prüffassung');
  await page.keyboard.press('Escape');

  await (await localVersionsAction(page, 'Lokale Versionen')).click();
  const versions = page.getByRole('dialog', { name: 'Lokale Versionen', exact: true });
  await versions.getByRole('button', { name: 'Benannte Versionen', exact: true }).click();
  await expect(versions.getByText('Geben Sie einer Version einen Namen, um einen Entwurf zur Begutachtung oder einen Meilenstein festzuhalten.')).toBeVisible();
  await versions.getByLabel('Versionsname', { exact: true }).fill('Meilenstein Dezember');
  await versions.getByRole('button', { name: 'Aktuelle Version speichern', exact: true }).click();
  await expect(versions.getByRole('group', { name: 'Meilenstein Dezember', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await source.locator('.cm-content').press('Control+End');
  await page.keyboard.insertText('\n% Sprachprobe');
  await expect(page.locator('.latex-pdf-edit-bar')).toContainText('Quelltext und Vorschau nutzen denselben Rückgängig-Verlauf');
});

for (const { locale, direction, reducedMotion, opening, idle, cancel } of [
  { locale: 'en', direction: 'ltr', reducedMotion: 'no-preference', opening: 'Opening local project…',
    idle: 'This is taking longer than usual.', cancel: 'Cancel' },
  { locale: 'ar', direction: 'rtl', reducedMotion: 'reduce', opening: 'جارٍ فتح المشروع المحلي…',
    idle: 'يستغرق هذا وقتًا أطول من المعتاد.', cancel: 'إلغاء' },
]) {
  test(`shows the ${locale} branded wait only during a delayed local draft reopen`, async ({ page, baseURL }, testInfo) => {
    if (direction === 'rtl') await page.setViewportSize({ width: 360, height: 640 });
    await page.emulateMedia({ reducedMotion });
    await openWithExample(page, new URL(`latex/?lang=${locale}`, baseURL).href);
    const source = page.locator('.cm-content').first();
    await expect(source).toBeVisible();
    const draft = ['\\documentclass{article}', '\\begin{document}', 'Saved draft reopen fixture.', '\\end{document}'];
    await source.press('ControlOrMeta+a');
    await page.keyboard.insertText(draft.join('\n'));
    const manuscript = draft.join('');
    await expect(source).toHaveText(manuscript);
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const id = await page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
    expect(id).toBeTruthy();

    await page.addInitScript((database) => {
      const open = IDBFactory.prototype.open;
      const success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
      const requests = new WeakSet();
      IDBFactory.prototype.open = function (name, ...args) {
        const request = open.call(this, name, ...args);
        if (name === database) requests.add(request);
        return request;
      };
      Object.defineProperty(IDBRequest.prototype, 'onsuccess', {
        ...success,
        set(callback) {
          if (!requests.has(this) || !callback) return success.set.call(this, callback);
          success.set.call(this, function (event) {
            window.releaseBrandWaitDraft = () => {
              IDBFactory.prototype.open = open;
              Object.defineProperty(IDBRequest.prototype, 'onsuccess', success);
              callback.call(this, event);
            };
          });
        },
      });
    }, 'strata-latex/' + id);
    await page.clock.install({ time: new Date('2026-12-08T02:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-08T02:00:02Z'));
    async function reopenWithHeldDraft() {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => page.evaluate(() => typeof window.releaseBrandWaitDraft)).toBe('function');
    }
    await reopenWithHeldDraft();

    const wait = page.locator('.brand-wait');
    await page.clock.runFor(399);
    await expect(wait).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(wait).toHaveClass('brand-wait brand-wait-inline');
    await expect(wait.getByRole('status')).toHaveText(opening);
    await expect(wait.getByRole('progressbar')).toHaveCount(0);

    await page.clock.runFor(1600);
    await expect(wait).toHaveClass('brand-wait brand-wait-card');
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
    const mark = wait.locator('.brand-wait-wordmark');
    await expect(mark).toHaveAttribute('aria-hidden', 'true');
    await expect(mark.locator('path').first()).toHaveCSS('animation-name',
      reducedMotion === 'reduce' ? 'none' : 'brand-wait-write');
    const progress = wait.getByRole('progressbar', { name: opening });
    await expect(progress).not.toHaveAttribute('value', /./u);
    await expect(wait.locator('.wait-progress-details > span')).toHaveCount(1);
    await expect(wait.locator('.wait-progress-percent')).toHaveCount(0);
    await expect(wait.locator('.brand-wait-idle')).toHaveCount(0);
    const cancelButton = wait.getByRole('button', { name: cancel, exact: true });
    await expect(cancelButton).toBeVisible();

    await page.clock.runFor(13_000);
    await expect(wait.getByText(idle, { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('brand-wait.png'), animations: 'disabled' });
    await page.clock.runFor(16_000);
    await expect(wait.getByText(idle, { exact: true })).toBeVisible();
    await page.evaluate(() => window.releaseBrandWaitDraft());
    await expect(source).toHaveText(manuscript);
    await expect(wait).toHaveCount(0);
    await page.clock.runFor(15_000);
    await expect(wait).toHaveCount(0);

    if (locale === 'en') {
      await reopenWithHeldDraft();
      await page.clock.runFor(2000);
      await cancelButton.focus();
      await expect(cancelButton).toBeFocused();
      await cancelButton.press('Enter');
      await expect(wait).toHaveCount(0);
      await page.evaluate(() => window.releaseBrandWaitDraft());
      await page.clock.runFor(1000);
      await expect(source).toHaveCount(0);
      const retained = await page.evaluate((draftId) => JSON.parse(localStorage.getItem('strata.latex.projects.v1'))
        .some(({ id }) => id === draftId), id);
      expect(retained).toBe(true);
    }
  });
}

test('opens the English LaTeX workbench when the requested Traditional Chinese catalog is unavailable', async ({ page, baseURL }) => {
  await pauseEntryTimer(page);
  const localeScript = /\/(?:src\/app\/locales\/zh-hant\.json|assets\/zh-hant-[\w-]+\.js)(?:\?.*)?$/u;
  let rejectLocale;
  const blocked = new Promise((resolve) => { rejectLocale = resolve; });
  await page.route(localeScript, async (route) => {
    await blocked;
    await route.abort('failed');
  });
  const entry = new URL('latex/?lang=zh-hant&view=draft#source', baseURL);
  try {
    await page.goto(entry.href, { waitUntil: 'domcontentloaded' });
    const waiting = page.locator('.latex-entry-startup');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant');
    await expect(waiting.getByRole('status')).toBeVisible();
    const retry = waiting.getByRole('button', { name: '重試', exact: true });
    await page.clock.runFor(5000);
    await expect(retry).toHaveCount(0);
    await page.clock.runFor(15_000);
    await expect(retry).toBeVisible();
  } finally { rejectLocale(); }
  await expect(page.getByRole('dialog', { name: 'New LaTeX project' })).toBeVisible();
  await expect(page.getByText('The translation could not load.')).toBeVisible();
  await expect(page.locator('.latex-entry-startup')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveURL(entry.href);
});

test('passes the main workspace locale to the LaTeX tab', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'languages', { get: () => ['en-US'] }));
  await page.goto(new URL('./pt-br.html', baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  const apexRelease = process.env.STRATA_PUBLIC_RELEASE === '1' &&
    process.env.STRATA_SITE_URL?.trim().replace(/\/?$/u, '/') === 'https://fellowera.com/';
  const href = apexRelease ? 'https://fellowera.com/latex/editor-pt-br.html' : './latex/?lang=pt-br';
  const destination = new URL(href, baseURL);
  const bridgeToLocalBuild = destination.origin !== new URL(baseURL).origin;
  if (bridgeToLocalBuild) {
    // Read the matching local build while exercising its exact published address.
    await context.route(destination.origin + '/**', async (route) => {
      const requested = new URL(route.request().url());
      const response = await route.fetch({ url: new URL(requested.pathname + requested.search, baseURL).href });
      await route.fulfill({ response });
    });
  }
  const launch = page.locator('.workspace-tabs').getByRole('link', { name: 'Área de trabalho LaTeX', exact: true });
  await expect(launch).toHaveAttribute('href', href);
  const [latex] = await Promise.all([context.waitForEvent('page'), launch.click()]);
  try {
    await expect(latex).toHaveURL(destination.href);
    await expect(latex.locator('.latex-template-dialog')).toBeVisible();
    await expect(latex.locator('html')).toHaveAttribute('lang', 'pt-BR');
  } finally {
    if (bridgeToLocalBuild) await context.unrouteAll({ behavior: 'wait' });
    await latex.close();
  }
});

for (const { id, tag, picker, compile, ready, preview, manuscript } of [
  { id: 'zh', tag: 'zh-CN', picker: '选择 LaTeX 项目', compile: '编译',
    ready: '等待编译', preview: '编译后显示预览', manuscript: '文稿检查' },
  { id: 'zh-hant', tag: 'zh-Hant', picker: '選擇 LaTeX 專案', compile: '編譯',
    ready: '等待編譯', preview: '編譯後顯示預覽', manuscript: '檢查稿件' },
  { id: 'ja', tag: 'ja', picker: 'LaTeX プロジェクトを選択', compile: 'コンパイル',
    ready: 'コンパイル待ち', preview: 'コンパイル後にプレビューを表示', manuscript: '原稿を確認' },
  { id: 'fr', tag: 'fr', picker: 'Choisir un projet LaTeX', compile: 'Compiler',
    ready: 'Prêt à compiler', preview: 'Aperçu après compilation', manuscript: 'Vérifier le manuscrit' },
  { id: 'ar', tag: 'ar', picker: 'اختر مشروع LaTeX', compile: 'تجميع',
    ready: 'جاهز للتجميع', preview: 'المعاينة بعد التجميع', manuscript: 'فحص المخطوطة' },
]) {
  test(`keeps the ${id} workbench labels when opening a TeX file`, async ({ page, baseURL }) => {
    await page.goto(new URL('latex/?lang=' + id, baseURL).href);
    await expect(page.locator('html')).toHaveAttribute('lang', tag);
    await expect(page.locator('html')).toHaveAttribute('dir', id === 'ar' ? 'rtl' : 'ltr');
    const marker = 'Source stays open across a language change.';
    const content = ['\\documentclass{article}', '\\begin{document}', marker, '\\end{document}', ''].join('\n');
    await page.getByLabel(picker, { exact: true }).setInputFiles({
      name: 'Language sample.tex', mimeType: 'text/plain', buffer: Buffer.from(content),
    });
    const source = page.locator('.cm-content');
    await expect(source).toContainText(marker);
    await expect(page.getByRole('button', { name: compile, exact: true }).last()).toBeVisible();
    await expect(await sourceToolbarAction(page, 'review', manuscript)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: preview, exact: true })).toBeVisible();
    const status = page.locator('.latex-preview-footer [role=status]');
    await expect(status).toHaveText(ready);

    const menu = await openHelpLanguagePicker(page);
    await menu.getByRole('button', { name: 'English', exact: true }).press('Enter');
    await expect(page.locator('.latex-help-drawer')).toHaveCount(0);
    await expect(page.locator('.latex-workbench-help')).toBeFocused();
    await expect(page).toHaveURL(new URL('latex/?lang=en', baseURL).href);
    await expect(status).toHaveText('Ready to compile');
    await expect(source).toContainText(marker);
  });
}

test('keeps TeX glyphs and cursor direction in an Arabic workbench', async ({ page, baseURL }) => {
  await page.goto(new URL('latex/?lang=ar', baseURL).href);
  const command = '\\documentclass{article} % مرحبا';
  const manuscript = [command, '\\begin{document}', 'Bidirectional source sample.', '\\end{document}', ''].join('\n');
  await page.getByLabel('اختر مشروع LaTeX', { exact: true }).setInputFiles({
    name: 'Direction.tex', mimeType: 'text/plain', buffer: Buffer.from(manuscript),
  });
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('.latex-shell')).toHaveCSS('direction', 'rtl');
  const source = page.locator('.latex-source .cm-content');
  const line = source.locator('.cm-line').first();
  await expect(line).toHaveText(command);
  const [slash, letter, firstArabic, lastArabic] = await line.evaluate((node, offsets) => {
    function glyphAt(offset) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (offset >= text.length) {
          offset -= text.length;
          continue;
        }
        const range = document.createRange();
        range.setStart(text, offset);
        range.setEnd(text, offset + 1);
        const { left, right } = range.getBoundingClientRect();
        return { left, right };
      }
      throw new Error('Missing source character');
    }
    return offsets.map(glyphAt);
  }, [0, 1, command.indexOf('م'), command.length - 1]);
  expect(slash.left).toBeLessThan(letter.left);
  expect(firstArabic.left).toBeGreaterThan(lastArabic.left);

  const caret = page.locator('.latex-source .cm-cursor-primary');
  const caretDistance = (x) => caret.evaluate((cursor, target) => Math.abs(cursor.getBoundingClientRect().left - target), x);
  await source.press('Control+Home');
  await expect.poll(() => caretDistance(slash.left)).toBeLessThan(2);
  await source.press('ArrowRight');
  await expect.poll(() => caretDistance(slash.right)).toBeLessThan(2);
  await source.press('Shift+ArrowLeft');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('\\');
});

test('finds the displayed PDF download after switching the local workbench to French', async ({ page, baseURL }) => {
  const entry = new URL('latex/?lang=en', baseURL).href;
  await openWithExample(page, entry);
  await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText('Sample preview');
  const menu = page.locator('.latex-export-menu');
  await menu.locator('summary').press('Enter');
  const [original] = await Promise.all([page.waitForEvent('download'), menu.getByRole('button', { name: 'Download PDF', exact: true }).press('Enter')]);
  const expectedPdf = await readFile(await original.path());
  expect(expectedPdf.subarray(0, 5).toString()).toBe('%PDF-');

  const languages = await openHelpLanguagePicker(page);
  await languages.getByRole('button', { name: 'Français', exact: true }).press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  const finderName = 'Rechercher des outils LaTeX';
  await page.getByRole('button', { name: finderName, exact: true }).press('Enter');
  const finder = page.getByRole('dialog', { name: finderName, exact: true });
  const query = finder.getByRole('combobox');
  const name = 'Télécharger le PDF';
  const result = finder.getByRole('option', { name, exact: true });
  for (const term of ['Download PDF', '下载 PDF', name]) {
    await query.fill(term);
    await expect(result).toHaveAttribute('aria-selected', 'true');
    await expect(result).toHaveAttribute('aria-disabled', 'false');
  }
  const [localized] = await Promise.all([page.waitForEvent('download'), query.press('Enter')]);
  expect(await readFile(await localized.path())).toEqual(expectedPdf);
});

test('keeps the chosen ViTeX language and local draft across reloads on a short phone', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, locale: 'pt-BR', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const button = (name) => page.getByRole('button', { name, exact: true });
    const english = new URL('latex/?lang=en&view=receipt#heading', baseURL);
    const chinese = new URL(english);
    chinese.searchParams.set('lang', 'zh');
    const arabic = new URL(english);
    arabic.searchParams.set('lang', 'ar');
    await page.goto(english.href);
    await expect(page.locator('.latex-template-dialog')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    async function switchTo(name) {
      const picker = await openHelpLanguagePicker(page, true);
      await picker.getByRole('button', { name, exact: true }).tap();
    }

    const original = '\\documentclass{article}\n\\begin{document}\nOriginal draft.\n\\end{document}\n';
    const edit = '% Continue this draft after switching languages';
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: 'Local language draft.tex', mimeType: 'text/plain', buffer: Buffer.from(original),
    });
    const source = page.locator('.cm-content');
    await expect(source).toContainText('Original draft.');
    await source.press('Control+Home');
    await page.keyboard.insertText(edit + '\n');
    await expect(source).toContainText(edit);
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');

    const historyLength = await page.evaluate(() => history.length);
    const workbench = await page.locator('.latex-topbar').elementHandle();
    const activeDraft = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
    const localId = await activeDraft();
    expect(localId).toBeTruthy();
    await switchTo('简体中文');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page).toHaveURL(chinese.href);
    await expect(source).toContainText(edit);
    expect(await workbench.evaluate((element) => element.isConnected)).toBe(true);
    await page.reload();
    await expect(button('编译')).toBeVisible();
    await expect(source).toContainText(edit);

    await switchTo('العربية');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page).toHaveURL(arabic.href);
    await expect(source).toContainText(edit);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(source).toContainText(edit);

    await switchTo('English');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page).toHaveURL(english.href);
    await expect(source).toContainText(edit);
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
    await page.reload();
    await expect(button('Compile')).toBeVisible();
    await expect(source).toContainText(edit);
    expect(await activeDraft()).toBe(localId);

    await page.locator('.latex-export-menu > summary').tap();
    const [file] = await Promise.all([page.waitForEvent('download'), button('Download source ZIP').tap()]);
    const project = await openProjectArchive(new File([await readFile(await file.path())], file.suggestedFilename()));
    expect(project.files[project.main]).toBe(edit + '\n' + original);
  } finally { await context.close(); }
});

const offlineLanguageRecovery = ({ exhaustQuota = false, entry = 'latex/?lang=ar', anotherDraft = false } = {}) => async ({ page, context, baseURL }, testInfo) => {
  let unavailableCompiler = null;
  // Disabling the HTTP cache keeps a warmed production bundle from hiding the update fault.
  await context.route(/\/assets\/compiler-[\w-]{8}\.js(?:\?.*)?$/u, (route) =>
    new URL(route.request().url()).pathname === unavailableCompiler ? route.abort('failed') : route.continue());
  await page.goto(new URL(entry, baseURL).href);
  const manifest = page.locator('meta[name="strata-latex-offline-compiler"]');
  test.skip(await manifest.count() === 0, 'The offline release manifest is emitted by a production build.');

  await page.locator('.latex-template-dialog button[type="submit"]').click();
  const source = page.locator('.cm-content');
  const draft = '% Keep the local source during offline language recovery';
  const printed = 'Offline language recovery.';
  const compile = (tab) => tab.getByRole('button', { name: 'تجميع', exact: true });
  const pdfText = (tab) => tab.locator('.latex-paper .textLayer');
  await source.press('Control+a');
  await page.keyboard.insertText(['\\documentclass{article}', draft, '\\begin{document}', printed, '\\end{document}', ''].join('\n'));
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const activeDraft = (tab) => tab.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const projectId = await activeDraft(page);
  expect(projectId).toBeTruthy();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await compile(page).click();
  await expect(pdfText(page)).toContainText(printed, { timeout: 85_000 });
  async function downloadPdf(tab) {
    const [download] = await Promise.all([tab.waitForEvent('download'), tab.locator('.latex-preview-actions')
      .getByRole('button', { name: 'تنزيل PDF', exact: true }).click()]);
    return readFile(await download.path());
  }
  const original = await downloadPdf(page);
  if (process.env.STRATA_SAVE_EVIDENCE) await testInfo.attach('online.pdf', { body: original, contentType: 'application/pdf' });
  await page.reload();
  await expect(source).toContainText(draft);
  await expect.poll(() => page.evaluate(async () => {
    const home = new URL('./', document.baseURI);
    const cache = await caches.open('strata-latex-offline-v2:' + home.href);
    const compiler = document.querySelector('meta[name="strata-latex-offline-compiler"]').content.split(' ')[0];
    const saved = await Promise.all([cache.match(new URL('?strata-offline-document=2', home)), cache.match(new URL(compiler, home))]);
    return saved.every(Boolean);
  })).toBe(true);
  if (anotherDraft) {
    const other = await context.newPage();
    await other.goto(new URL('latex/?lang=en&view=templates', baseURL).href);
    await other.locator('.latex-template-dialog button[type="submit"]').click();
    await expect.poll(async () => {
      const id = await activeDraft(other);
      return Boolean(id && id !== projectId);
    }).toBe(true);
    await expect(other.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const otherId = await activeDraft(other);
    expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBe(otherId);
    expect(await activeDraft(page)).toBe(projectId);
  }
  await context.setOffline(true);
  const prepared = await page.evaluate(async () => {
    const home = new URL('./', document.baseURI);
    const cache = await caches.open('strata-latex-offline-v2:' + home.href);
    const key = new URL('?strata-offline-document=2', home);
    const stored = await cache.match(key);
    const html = await stored.text();
    const compiler = html.match(/name="strata-latex-offline-compiler" content="([^" ]+)/)[1];
    const shell = html.match(/<script type="module" crossorigin src="([^"]+)"/)[1];
    const names = [compiler, shell].map((file) => file.split('/').at(-1));
    const previousNames = names.map((name) => name.replace(/-[\w-]{8}\.js$/, '-prior001.js'));
    const previous = (text) => text.replaceAll(names[0], previousNames[0]).replaceAll(names[1], previousNames[1]);
    // Preserve a complete verified v2 release while the current tab loses its compiler download.
    for (const file of [compiler, shell]) {
      const asset = await cache.match(new URL(file, home));
      await cache.put(new URL(previous(file), home), new Response(previous(await asset.text()), {
        headers: { 'Content-Type': asset.headers.get('Content-Type') },
      }));
    }
    const preparedHtml = previous(html).replace('<head>', '<head><meta name="strata-test-offline-language" content="recovered">');
    await cache.put(key, new Response(preparedHtml, {
      headers: { 'Content-Type': stored.headers.get('Content-Type') },
    }));
    const unavailable = new URL(compiler, home);
    await cache.delete(unavailable);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(preparedHtml)));
    return { unavailable: unavailable.pathname, fingerprint: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') };
  });
  unavailableCompiler = prepared.unavailable;

  const quota = exhaustQuota ? await context.newCDPSession(page) : null;
  const recoveryRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/sample.offline.html')) recoveryRequests.push(request.url());
  });
  const origin = new URL(baseURL).origin;
  try {
    const address = new URL('latex/sample.offline.html?lang=ar', baseURL);
    if (quota) {
      await quota.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
      const storage = await quota.send('Storage.getUsageAndQuota', { origin });
      expect(storage.quota).toBe(1);
      expect(storage.usage).toBeGreaterThan(storage.quota);
      address.searchParams.set('strata-prepared', prepared.fingerprint);
    }
    await compile(page).click();
    const recovery = page.getByRole('complementary', { name: 'التجميع دون اتصال', exact: true });
    await expect(recovery).toContainText('لم يكتمل تحديث محرّك التجميع');
    const link = recovery.getByRole('link', { name: 'فتح النسخة دون اتصال', exact: true });
    await expect(link).toHaveAttribute('href', address.href);
    if (quota) expect(recoveryRequests).toEqual([]);
    const target = await link.getAttribute('target');
    const opened = target === '_blank' ? context.waitForEvent('page') : page.waitForURL(address.href).then(() => page);
    const [restored] = await Promise.all([opened, link.click()]);
    await expect(restored).toHaveURL(address.href);
    await expect(restored.locator('meta[name="strata-test-offline-language"]')).toHaveAttribute('content', 'recovered');
    await expect(restored.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(restored.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(restored.locator('.cm-content')).toContainText(draft);
    expect(await activeDraft(restored)).toBe(projectId);
    await compile(restored).click();
    // The restored preview may briefly show the previous PDF with the same text.
    await expect(restored.locator('.latex-preview-actions')
      .getByRole('button', { name: 'تنزيل PDF', exact: true })).toBeEnabled({ timeout: 85_000 });
    await expect(pdfText(restored)).toContainText(printed, { timeout: 85_000 });
    const recovered = await downloadPdf(restored);
    expectSameRebuiltPdf(recovered, original);
    if (process.env.STRATA_SAVE_EVIDENCE) await testInfo.attach('offline.pdf', { body: recovered, contentType: 'application/pdf' });
  } finally {
    if (quota) {
      await quota.send('Storage.overrideQuotaForOrigin', { origin });
      await quota.detach();
    }
  }
};

test('preserves the explicit language and local draft when opening the offline release', offlineLanguageRecovery());
test('opens the prepared offline release when its language alias cannot be stored',
  offlineLanguageRecovery({ exhaustQuota: true, entry: 'latex/editor-fr.html?lang=ar' }));
test('preserves the language of a localized LaTeX entry in offline recovery',
  offlineLanguageRecovery({ entry: 'latex/editor-ar.html' }));
test('recovers the original draft after another tab opens a different manuscript', offlineLanguageRecovery({ anotherDraft: true }));

test('retries a failed ViTeX language switch and keeps the latest choice and draft', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 480 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const localeAsset = (id) => new RegExp('/(?:src/app/locales/' + id + '\\.json|assets/' + id + '-[\\w-]{8}\\.js)(?:\\?.*)?$');
  try {
    const page = await context.newPage();
    const entry = new URL('latex/?lang=en&view=draft#source', baseURL);
    await page.goto(entry.href);
    await page.locator('.latex-template-dialog button[type="submit"]').tap();
    const source = page.locator('.cm-content');
    const edit = '% Keep the draft while loading another language';
    await source.press('Control+Home');
    await page.keyboard.insertText(edit + '\n');
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const projectId = await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
    const workbench = await page.locator('.latex-topbar').elementHandle();
    const help = page.locator('.latex-help-drawer');
    const launcher = page.locator('.latex-workbench-help');
    const notice = page.locator('.latex-shell > .startup-notice');
    async function choose(name) {
      const menu = await openHelpLanguagePicker(page, true);
      await menu.getByRole('button', { name, exact: true }).tap();
    }

    await page.route(localeAsset('ar'), (route) => route.abort('failed'), { times: 1 });
    await choose('العربية');
    await expect(help).toHaveCount(0);
    await expect(notice.getByRole('alert')).toHaveText('The translation could not load.');
    await expect(page).toHaveURL(entry.href);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(source).toContainText(edit);
    await notice.getByRole('button', { name: 'Retry', exact: true }).tap();
    const arabic = new URL(entry);
    arabic.searchParams.set('lang', 'ar');
    await expect(page).toHaveURL(arabic.href);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(launcher).toBeFocused();
    await expect(notice).toHaveCount(0);

    let finishGerman;
    const pendingGerman = new Promise((resolve) => { finishGerman = resolve; });
    await page.route(localeAsset('de'), async (route) => {
      await pendingGerman;
      await route.abort('failed');
    }, { times: 1 });
    try {
      const requested = page.waitForRequest(localeAsset('de'));
      await choose('Deutsch');
      const older = await requested;
      await choose('简体中文');
      const chinese = new URL(entry);
      chinese.searchParams.set('lang', 'zh');
      await expect(page).toHaveURL(chinese.href);
      const olderSettled = page.evaluate((url) => import(url).catch(() => null), older.url());
      finishGerman();
      await olderSettled;
      await expect(page).toHaveURL(chinese.href);
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      await expect(notice).toHaveCount(0);
    } finally { finishGerman(); }
    await expect(source).toContainText(edit);
    expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBe(projectId);
    expect(await workbench.evaluate((element) => element.isConnected)).toBe(true);
  } finally { await context.close(); }
});

test('localizes note completions after switching language without replacing the source editor', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.latex-source .cm-content');
  await editor.press('Control+a');
  await page.keyboard.insertText('\\documentclass{article}\n\\begin{document}\nDraft text.');
  await expect(editor).toContainText('Draft text.');
  const original = await editor.elementHandle();

  const languages = await openHelpLanguagePicker(page);
  await languages.getByRole('button', { name: 'Français', exact: true }).press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(editor).toContainText('Draft text.');
  expect(await original.evaluate(node => node.isConnected)).toBe(true);

  for (const [command, label] of [['footnote', 'Note de bas de page'], ['marginpar', 'Note en marge']]) {
    await editor.press('Control+End');
    await page.keyboard.insertText('\n\\' + command.slice(0, -1));
    await editor.press('Control+Space');
    await expect(page.getByRole('listbox').getByRole('option').first().locator('.cm-completionLabel')).toHaveText('\\' + command);
    await editor.press('Tab');
    await expect(editor.locator('.cm-line').last()).toHaveText('\\' + command + '{' + label + '}');
  }
});
