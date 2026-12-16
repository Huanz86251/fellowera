import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openProjectArchive } from '../../src/latex/archive.js';

const manuscript = 'FellowEra cache recovery test.';
const fileName = 'recovery-proof.tex';
const original = '\\documentclass{article}\n\\begin{document}\n' + manuscript + '\n\\end{document}\n';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const currentProject = (page) => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
const cacheNames = (page) => page.evaluate(() => caches.keys());

async function saveDraft(page, address) {
  await page.goto(address.href);
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: fileName, mimeType: 'text/plain', buffer: Buffer.from(original),
  });
  await expect(page.locator('.cm-content')).toContainText(manuscript);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  const id = await currentProject(page);
  expect(id).toBeTruthy();
  return id;
}

test('only clears runtime caches after confirmation and opens the same saved draft again', async ({ page, context, baseURL }) => {
  const address = new URL('latex/?lang=en', baseURL);
  const id = await saveDraft(page, address);
  const scopes = await page.evaluate(async () => {
    const scope = new URL('./', document.baseURI).href;
    const otherScope = new URL('../another-project/', scope).href;
    const base = new URL('../', scope);
    const otherNames = ['another-product', 'strata-latex-offline-v2:' + otherScope];
    const owned = ['strata-latex-offline-v1:' + scope, 'strata-latex-offline-v2:' + scope, 'siglum-wasm-tl2026-v1'];
    await Promise.all([...owned, ...otherNames].map(async (name) => {
      const cache = await caches.open(name);
      await cache.put(base, new Response(name));
    }));
    localStorage.setItem('example-preserved-preference', 'large');
    return { scope, owned, otherNames };
  });
  await context.addCookies([{ url: address.origin, name: 'recovery-test-session', value: 'fixture' }]);
  const registrations = (tab) => tab.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((registration) => registration.scope));
  const compiledRelease = Boolean(await page.locator('meta[name="strata-latex-offline-compiler"]').count());
  const checkHttpCache = process.env.STRATA_REQUIRE_SITE_RECOVERY_HEADER === '1';
  const fingerprint = checkHttpCache && new URL(await page.locator('script[type="module"][crossorigin][src]').first()
    .getAttribute('src'), address).href;
  const transferred = (tab) => tab.evaluate(async (url) => {
    performance.clearResourceTimings();
    await (await fetch(url)).arrayBuffer();
    return performance.getEntriesByName(url).at(-1)?.transferSize ?? null;
  }, fingerprint);
  if (compiledRelease) await expect.poll(() => registrations(page)).toContain(scopes.scope);
  await button(page, 'Help').click();
  const help = page.getByRole('dialog', { name: 'Help', exact: true });
  const [recovery] = await Promise.all([
    context.waitForEvent('page'), help.getByRole('link', { name: 'Open site recovery', exact: true }).click(),
  ]);
  await expect(recovery.getByRole('heading', { name: 'Site recovery' })).toBeVisible();
  await expect(recovery.locator('#recovery-return')).toBeHidden();
  expect(await cacheNames(recovery)).toEqual(expect.arrayContaining(scopes.owned));
  await page.close();
  if (checkHttpCache) {
    await transferred(recovery);
    await expect.poll(() => transferred(recovery)).toBe(0);
  }

  const [request] = await Promise.all([
    recovery.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/site-recovery-clear.txt')),
    button(recovery, 'Clear site cache').click(),
  ]);
  if (checkHttpCache) {
    expect(request.status()).toBe(200);
    expect(await request.headerValue('cache-control')).toContain('no-store');
  }
  await expect(recovery.getByRole('status')).toHaveText('Cache cleanup complete.');
  if (checkHttpCache) expect(await transferred(recovery)).toBeGreaterThan(0);
  await expect(recovery).toHaveURL(new URL('site-recovery.html?lang=en&from=latex', baseURL).href);
  const remaining = await cacheNames(recovery);
  expect(remaining).toEqual(expect.arrayContaining(scopes.otherNames));
  for (const name of scopes.owned) expect(remaining).not.toContain(name);
  expect(await registrations(recovery)).not.toContain(scopes.scope);
  expect(await recovery.evaluate(() => localStorage.getItem('example-preserved-preference'))).toBe('large');
  expect((await context.cookies(address.origin)).find(({ name }) => name === 'recovery-test-session')?.value).toBe('fixture');

  await recovery.getByRole('link', { name: 'Return to the LaTeX workbench' }).click();
  await expect(recovery).toHaveURL(address.href);
  await expect(recovery.locator('.cm-content')).toContainText(manuscript);
  expect(await currentProject(recovery)).toBe(id);
  await button(recovery, 'Compile').click();
  await expect(recovery.locator('.latex-preview-footer [role=status]')).toHaveText(/Compiled ·/, { timeout: 85_000 });
  const [pdf] = await Promise.all([
    recovery.waitForEvent('download'), button(recovery, 'Download PDF').click(),
  ]);
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe('%PDF-');
  await recovery.locator('.latex-export-menu summary').click();
  const [zip] = await Promise.all([
    recovery.waitForEvent('download'), button(recovery, 'Download source ZIP').click(),
  ]);
  const project = await openProjectArchive(new File([await readFile(await zip.path())], zip.suggestedFilename()));
  expect(project.files[project.main]).toBe(original);
});

test('returns cache recovery to the private LaTeX pilot on the same origin', async ({ page, context, baseURL }) => {
  const apex = 'https://fellowera.com';
  await context.route(apex + '/**', async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: new URL(url.pathname + url.search, baseURL).href });
    await route.fulfill({ response });
  });

  await page.goto(apex + '/site-recovery.html?lang=en&from=pilot');
  const link = page.getByRole('link', { name: 'Return to the private LaTeX pilot' });
  await expect(link).toBeHidden();
  await button(page, 'Clear site cache').click();
  await expect(link).toBeVisible();
  expect(await link.evaluate((element) => element.href)).toBe(apex + '/latex-pilot/?lang=en');
});

test('keeps a cache cleanup retry available when the server response is unavailable', async ({ page, context, baseURL }) => {
  const address = new URL('latex/?lang=en', baseURL);
  const id = await saveDraft(page, address);
  await context.addCookies([{ url: address.origin, name: 'recovery-test-session', value: 'fixture' }]);
  await page.goto(new URL('site-recovery.html?lang=en&from=latex', baseURL).href);
  const cleanup = new URL('site-recovery-clear.txt', baseURL).href;
  let requests = 0;
  await page.route(cleanup, (route) => {
    requests++;
    if (requests === 1) return route.fulfill({ status: 503 });
    if (requests === 2) return route.abort('internetdisconnected');
    return route.continue();
  });

  const status = page.getByRole('status');
  const retry = button(page, 'Try again');
  const returnLink = page.getByRole('link', { name: 'Return to the LaTeX workbench' });
  await button(page, 'Clear site cache').click();
  await expect(status).toHaveText('Couldn’t finish clearing the cache. Try again.');
  await expect(returnLink).toBeHidden();
  await retry.click();
  await expect(status).toHaveText('Couldn’t finish clearing the cache. Try again.');
  await expect(retry).toBeEnabled();

  await retry.click();
  await expect(status).toHaveText('Cache cleanup complete.');
  expect(requests).toBe(3);
  expect((await context.cookies(address.origin)).find(({ name }) => name === 'recovery-test-session')?.value).toBe('fixture');
  await returnLink.click();
  await expect(page.locator('.cm-content')).toContainText(manuscript);
  expect(await currentProject(page)).toBe(id);
});

const compilerUnavailable = 'The compiler could not load. Check your connection and try compiling again.';

test('recovers the latest edited draft after a first offline compiler load with automatic compilation on', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ locale: 'en-GB', timezoneId: 'Europe/London', serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const id = await saveDraft(page, new URL('latex/?lang=en', baseURL));
    test.skip(await page.locator('meta[name="strata-latex-offline-compiler"]').count() === 0,
      'This exercises the fingerprinted compiler emitted by a production build.');
    const requests = [];
    page.on('request', request => {
      if (/\/assets\/compiler-[\w-]{8}\.js(?:\?|$)/.test(request.url())) requests.push(request.url());
    });
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    const auto = page.locator('[data-status-item="auto"]');
    if (await auto.getAttribute('aria-pressed') === 'false') await auto.click();
    await expect(auto).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.latex-issues')).toContainText(compilerUnavailable);
    await expect(button(page, 'Compile')).toBeEnabled();
    const source = page.locator('.cm-content');
    await source.locator('.cm-line').filter({ hasText: manuscript }).click();
    await source.press('Home');
    await page.keyboard.insertText('Durham. ');
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    await page.waitForTimeout(1600);
    expect(requests).toHaveLength(1);
    await context.setOffline(false);
    await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText(/Compiled ·/, { timeout: 85_000 });
    await expect(page.locator('.latex-paper[data-active=true] .textLayer')).toContainText('Durham. ' + manuscript);
    expect(requests).toHaveLength(2);
    expect(await currentProject(page)).toBe(id);
  } finally { await context.close(); }
});

test('prompts for recovery after a broken compiler asset while leaving normal compile retry available', async ({ browser, baseURL }) => {
  const address = new URL('latex/?lang=en', baseURL);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const id = await saveDraft(page, address);
    test.skip(await page.locator('meta[name="strata-latex-offline-compiler"]').count() === 0,
      'This exercises the fingerprinted compiler emitted by a production build.');
    const compilerAsset = /\/assets\/compiler-[\w-]{8}\.js(?:\?|$)/;
    await page.route(compilerAsset, (route) => route.abort('connectionrefused'));
    const cacheName = 'siglum-wasm-tl2025-v1';
    await page.evaluate((name) => caches.open(name), cacheName);
    await button(page, 'Compile').click();

    const notice = page.getByRole('complementary', { name: 'Site recovery', exact: true });
    await expect(notice).toContainText('Some site resources could not load.');
    await expect(page.locator('.latex-issues')).toContainText(compilerUnavailable);
    await expect(page.locator('.latex-issues')).not.toContainText('Failed to fetch dynamically imported module');
    const [recovery] = await Promise.all([
      context.waitForEvent('page'), notice.getByRole('link', { name: 'Open site recovery' }).click(),
    ]);
    await expect(recovery.getByRole('heading', { name: 'Site recovery' })).toBeVisible();
    expect(await cacheNames(recovery)).toContain(cacheName);
    await recovery.close();
    await page.unroute(compilerAsset);

    await button(page, 'Compile').click();
    await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText(/Compiled ·/, { timeout: 85_000 });
    await expect(page.locator('.latex-paper[data-active=true] .textLayer')).toContainText(manuscript);
    expect(await currentProject(page)).toBe(id);
  } finally { await context.close(); }
});

test('offers recovery for a fresh incompatible WASM binary with the compiler error visible', async ({ browser, baseURL }) => {
  const address = new URL('latex/?lang=en', baseURL);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const id = await saveDraft(page, address);
    const wasm = /\/busytex\.wasm$/;
    await page.route(wasm, (route) => route.fulfill({
      contentType: 'application/wasm', body: Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]),
    }));
    await button(page, 'Compile').click();
    await expect(page.getByRole('complementary', { name: 'Site recovery' })).toBeVisible();
    await expect(page.locator('.latex-issues')).toContainText('The BusyTeX engine response is missing its memory export.');
    await page.unroute(wasm);
    await button(page, 'Compile').click();
    await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText(/Compiled ·/, { timeout: 85_000 });
    expect(await currentProject(page)).toBe(id);
  } finally { await context.close(); }
});
