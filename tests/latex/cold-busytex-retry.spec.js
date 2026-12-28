import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { busyTexWasmPin, runtimeRelease } from '../../src/latex/runtime-config.js';

const cases = {
  ja: {
    loading: 'ローカルコンパイラを読み込んでいます…', downloadProgress: 'コンパイラの実行環境をダウンロード中…',
    retry: '{time} 以降に再コンパイルしてください',
    compile: 'コンパイル', compiled: 'コンパイル完了', view: '診断を開く', raw: '元のログ',
    diagnostics: '診断を表示', download: 'PDF をダウンロード',
  },
  de: {
    loading: 'Lokaler Compiler wird geladen…', downloadProgress: 'Compiler-Laufzeitumgebung wird heruntergeladen…',
    retry: 'Kompilierung nach {time} erneut versuchen',
    compile: 'Kompilieren', compiled: 'Kompilierung abgeschlossen', view: 'Diagnose ansehen', raw: 'Originalprotokoll',
    diagnostics: 'Diagnose anzeigen', download: 'PDF herunterladen',
  },
  fr: {
    loading: 'Chargement du compilateur local…', downloadProgress: 'Téléchargement de l’environnement du compilateur…',
    retry: 'Relancez la compilation après {time}',
    compile: 'Compiler', compiled: 'Compilation terminée', view: 'Voir les diagnostics', raw: 'Journal brut',
    diagnostics: 'Afficher le diagnostic', download: 'Télécharger le PDF',
  },
  en: {
    loading: 'Loading local compiler…', downloadProgress: 'Downloading compiler runtime…',
    retry: 'Retry compile after {time}',
    compile: 'Compile', compiled: 'Compiled', view: 'View diagnostics', raw: 'Raw log',
    diagnostics: 'Show diagnostics', download: 'Download PDF',
  },
};

const startTime = new Date('2026-12-09T14:15:10.000Z');
const retryTime = new Date('2026-12-09T14:16:10.000Z');
const initialText = 'The original estuary field notes.';
const editedText = 'The edited estuary field notes survive.';
const rawMessage = 'WASM fetch failed: 503 Service Unavailable';
const source = (body) => '\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n' + body + '\n\\end{document}\n';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const locales = [...new Set((process.env.G5_RUNTIME_LOCALES ?? 'ja,de,fr,en').split(','))];

for (const locale of locales) {
  const labels = cases[locale];
  if (!labels) throw new Error('Unknown G5 runtime fixture locale ' + locale);
  test('recovers cold BusyTeX after Retry-After in ' + locale, async ({ browser, baseURL }, testInfo) => {
    const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'UTC',
      viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const firstWasm = Promise.withResolvers();
    const release503 = Promise.withResolvers();
    const lazyCompiler = Promise.withResolvers();
    const releaseCompiler = Promise.withResolvers();
    const requests = [];
    const responses = [];
    const blockedOrigins = new Set();
    try {
      const page = await context.newPage();
      const address = new URL('latex/?lang=' + locale, baseURL);
      const wasm = new URL('latex/runtime/releases/' + runtimeRelease + '/' + busyTexWasmPin.path, baseURL);
      await context.route(url => /^https?:$/u.test(url.protocol) && url.origin !== address.origin, route => {
        blockedOrigins.add(new URL(route.request().url()).origin);
        return route.abort('blockedbyclient');
      });
      await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
      await page.clock.setFixedTime(startTime);
      page.on('response', response => {
        if (response.url() === wasm.href) {
          const headers = response.headers();
          responses.push({ status: response.status(), retryAfter: headers['retry-after'] ?? null,
            type: headers['content-type'] ?? null, encoding: headers['content-encoding'] ?? null,
            bytes: Number(headers['content-length']) || null });
        }
      });
      await page.route(wasm.href, async route => {
        requests.push(await page.evaluate(() => Date.now()));
        if (requests.length > 1) return route.continue();
        firstWasm.resolve();
        await release503.promise;
        return route.fulfill({ status: 503, contentType: 'text/plain', headers: {
          Date: startTime.toUTCString(), 'Retry-After': retryTime.toUTCString(), 'Cache-Control': 'no-store',
        }, body: 'Synthetic maintenance for the pinned WASM resource.\n' });
      });

      await page.goto(address.href);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await page.locator('input.latex-project-picker[accept=".zip,.tex"]').setInputFiles({
        name: 'runtime-retry.tex', mimeType: 'text/plain', buffer: Buffer.from(source(initialText)),
      });
      const sourceEditor = page.locator('.cm-content');
      const draftSaved = page.locator('.latex-local');
      await expect(sourceEditor).toContainText(initialText);
      await expect(draftSaved).toHaveAttribute('data-save-state', 'saved');
      const projectId = await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
      expect(projectId).toMatch(/^[0-9a-f]{48}$/u);
      const compile = page.locator('button[data-editor-tour-anchor="compile"]');
      await expect(compile).toHaveText(labels.compile);
      expect(requests).toEqual([]);

      await page.route(/\/(?:src\/latex\/compiler\.js|assets\/compiler-[\w-]+\.js)(?:\?|$)/u, async route => {
        lazyCompiler.resolve(new URL(route.request().url()).pathname);
        await releaseCompiler.promise;
        await route.continue();
      });
      await compile.click();
      const activity = page.locator('.latex-compile-progress [role="status"]:visible').first();
      const compilerAsset = await Promise.race([lazyCompiler.promise, firstWasm.promise.then(() => null)]);
      let loadingCopy = null;
      if (compilerAsset) {
        loadingCopy = await activity.innerText({ timeout: 2_000 }).catch(() => null);
        if (loadingCopy !== null) expect.soft(loadingCopy, 'lazy compiler loading').toBe(labels.loading);
      }
      releaseCompiler.resolve();
      await firstWasm.promise;
      await expect(activity).toBeVisible();
      const downloadProgress = await activity.innerText();
      expect.soft(downloadProgress, 'cold WASM download progress').toBe(labels.downloadProgress);
      release503.resolve();

      const footer = page.locator('.latex-preview-footer');
      const error = footer.locator('[role="status"].error-text');
      await expect(error).toBeVisible();
      const formattedTime = await page.evaluate(({ locale, time }) =>
        new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' }).format(time),
      { locale, time: retryTime.getTime() });
      const retryCopy = labels.retry.replace('{time}', formattedTime);
      const footerCopy = await error.innerText();
      expect.soft(footerCopy, 'Retry-After footer').toBe(retryCopy);
      await button(footer, labels.view).click();
      const issues = page.locator('.latex-issues');
      const issueHeading = issues.locator('.latex-issue.error strong').first();
      await expect(issueHeading).toBeVisible();
      const headingCopy = await issueHeading.innerText();
      expect.soft(headingCopy, 'localized structured diagnostic').toBe(retryCopy);
      await button(issues, labels.raw).click();
      const originalLog = issues.locator('pre.latex-paste-source');
      await expect(originalLog).toHaveText(rawMessage);
      await button(issues, labels.diagnostics).click();

      await sourceEditor.press('Control+a');
      await page.keyboard.insertText(source(editedText));
      await expect(sourceEditor).toContainText(editedText);
      await expect(draftSaved).toHaveAttribute('data-save-state', 'saved');
      await page.clock.setFixedTime(new Date(retryTime.getTime() - 1));
      await compile.click();
      // Keep the fixed clock before the boundary while allowing any premature dispatch to reach the route.
      await page.waitForTimeout(350);
      expect(requests).toEqual([startTime.getTime()]);
      await expect(error).toBeVisible();
      await expect(sourceEditor).toContainText(editedText);

      await page.clock.setFixedTime(new Date(retryTime.getTime() + 1));
      await compile.click();
      const printed = page.locator('.latex-paper[data-active=true] .textLayer');
      await expect(printed).toContainText(editedText, { timeout: 65_000 });
      await expect(printed).not.toContainText(initialText);
      await expect(footer.getByRole('status')).toContainText(labels.compiled);
      await expect(error).toHaveCount(0);
      expect(requests).toEqual([startTime.getTime(), retryTime.getTime() + 1]);
      expect(responses.map(({ status }) => status)).toEqual([503, 200]);
      expect(responses[0].retryAfter).toBe(retryTime.toUTCString());
      expect(responses[1].type).toMatch(/^application\/wasm\b/u);

      const [download] = await Promise.all([page.waitForEvent('download'), button(page.locator('.latex-preview'), labels.download).click()]);
      const pdf = await readFile(await download.path());
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.byteLength).toBeGreaterThan(1_000);
      await expect(sourceEditor).toContainText(editedText);
      await expect(draftSaved).toHaveAttribute('data-save-state', 'saved');
      expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBe(projectId);
      await writeFile(testInfo.outputPath('runtime-retry-' + locale + '.json'), JSON.stringify({
        locale, wasm: wasm.pathname, pinnedDecodedWasm: busyTexWasmPin, retryAfter: retryTime.toISOString(),
        requests, responses, blockedOrigins: [...blockedOrigins], rawLog: rawMessage,
        copy: { compilerAsset, loading: loadingCopy, expectedLoading: labels.loading,
          downloadProgress, expectedDownloadProgress: labels.downloadProgress,
          footer: footerCopy, issue: headingCopy, expectedRetry: retryCopy },
        pdf: { bytes: pdf.byteLength, sha256: createHash('sha256').update(pdf).digest('hex'), text: editedText },
        sourceRetained: true,
      }, null, 2) + '\n');
    } finally {
      releaseCompiler.resolve();
      release503.resolve();
      await context.close();
    }
  });
}
