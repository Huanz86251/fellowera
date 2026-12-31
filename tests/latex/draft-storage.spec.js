import { openWithExample, localVersionsAction, quickStartTitle } from './start-project.mjs';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import * as Y from 'yjs';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { projectByteLimit, projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { publicFontVersion, publicFontVersions } from '../../src/latex/publicFont.js';

const entry = (base) => new URL('latex/?lang=en', base).href;
const source = (page) => page.locator('.cm-content').first();
const saveState = (page) => page.locator('.latex-local');
const importTex = (page, title) => page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
  name: title + '.tex', mimeType: 'text/plain', buffer: Buffer.from('% ' + title + '\n'),
});

test('reopens the last compiled PDF from the same local draft', async ({ page, baseURL }, evidence) => {
  const title = 'Local preview calibration';
  const marker = 'Original preview calibration.';
  const manuscript = body => [
    '\\documentclass{article}', '\\begin{document}', body, '\\end{document}', '',
  ].join('\n');
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const projects = page.getByRole('dialog', { name: 'LaTeX projects' });
  const preview = page.getByRole('region', { name: 'PDF preview', exact: true });
  const paper = preview.locator('.latex-paper[data-rendered=true] .textLayer');
  const banner = preview.locator('.latex-preview-stale');
  const compile = page.getByRole('button', { name: 'Compile', exact: true });
  async function createProject(name, body) {
    await gallery.getByRole('textbox', { name: 'Project name (optional)' }).fill(name);
    await gallery.getByRole('button', { name: 'Create project', exact: true }).click();
    await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
    await source(page).fill(manuscript(body));
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  }
  async function download(label) {
    const [copy] = await Promise.all([page.waitForEvent('download'),
      preview.getByRole('button', { name: label, exact: true }).click()]);
    return readFile(await copy.path());
  }
  await page.goto(entry(baseURL));
  await createProject(title, marker);
  await compile.click();
  await expect(paper).toContainText(marker, { timeout: 85_000 });
  const first = await download('Download PDF');

  if (process.env.STRATA_SAVE_EVIDENCE) await page.addInitScript(() => {
    const shown = new MutationObserver(() => {
      if (!document.querySelector('.latex-preview .latex-paper[data-rendered=true] .textLayer')) return;
      shown.disconnect();
      requestAnimationFrame(() => performance.mark('retained-pdf-painted'));
    });
    shown.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-rendered'] });
  });
  const reloadRequests = [];
  const countCompilerRequests = request => {
    const { pathname } = new URL(request.url());
    if (/\/(?:runtime\/releases|api\/texlive)\/|(?:tectonic\.worker|compiler\.js)/u.test(pathname)) reloadRequests.push(pathname);
  };
  page.on('request', countCompilerRequests);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(paper).toContainText(marker);
  await expect(banner).toHaveAttribute('data-stale', 'false');
  await expect(banner.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/u);
  expect(await download('Download last successful PDF')).toEqual(first);
  expect(reloadRequests).toEqual([]);
  page.off('request', countCompilerRequests);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: evidence.outputPath('retained-preview.png') });
    const load = await page.evaluate(() => {
      const navigation = performance.getEntriesByType('navigation')[0];
      const [paint] = performance.getEntriesByName('retained-pdf-painted', 'mark');
      return { reloadStartToPaintMs: paint.startTime, domReadyToPaintMs: paint.startTime - navigation.domContentLoadedEventEnd };
    });
    console.log(JSON.stringify({ ...load, bytes: first.length, compilerRequests: reloadRequests }));
  }

  await source(page).fill(manuscript('Edited preview calibration. \\unknownpreviewcommand'));
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(source(page)).toContainText('Edited preview calibration');
  await expect(paper).toContainText(marker);
  await expect(banner).toContainText('Compile successfully to include the current changes.');
  await compile.click();
  await expect(preview.locator('.latex-preview-footer')).toContainText('Compile failed');
  expect(await download('Download last successful PDF')).toEqual(first);

  await page.getByRole('button', { name: 'Open project list' }).click();
  await projects.getByRole('button', { name: 'New project', exact: true }).click();
  await createProject('Separate preview calibration', 'Uncompiled second draft.');
  await expect(preview.getByText('Preview after compiling', { exact: true })).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(paper).toHaveCount(0);

  await page.getByRole('button', { name: 'Open project list' }).click();
  await projects.getByRole('button', { name: title, exact: true }).click();
  await expect(paper).toContainText(marker);
  await expect(banner).toHaveAttribute('data-stale', 'true');
  await source(page).fill(manuscript('Replaced preview calibration.'));
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await compile.click();
  await expect(paper).toContainText('Replaced preview calibration.');
  await expect(banner).toHaveCount(0);
  const latest = await download('Download PDF');
  expect(latest).not.toEqual(first);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(paper).toContainText('Replaced preview calibration.');
  expect(await download('Download last successful PDF')).toEqual(latest);
});

async function insert(page, marker) {
  await source(page).press('Control+Home');
  await page.keyboard.insertText('% ' + marker + '\n');
  await expect(source(page)).toContainText(marker);
}

async function reloadDialogs(page) {
  const dialogs = [];
  const dismiss = async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  };
  page.on('dialog', dismiss);
  try { await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 }); }
  catch (error) { if (!dialogs.includes('beforeunload')) throw error; }
  finally { page.off('dialog', dismiss); }
  return dialogs;
}

async function committedUpdates(page, id) {
  return page.evaluate(async (id) => {
    const name = 'strata-latex/' + (id ?? localStorage.getItem('strata.latex.last.v1'));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('updates', 'readonly');
        const request = transaction.objectStore('updates').getAll();
        transaction.oncomplete = () => resolve(request.result.map((update) => Array.from(update)));
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  }, id);
}

function committedText(rows, path = 'main.tex') {
  const doc = new Y.Doc();
  try {
    for (const row of rows) Y.applyUpdate(doc, Uint8Array.from(row));
    return snapshot(doc).files[path] ?? '';
  } finally { doc.destroy(); }
}

async function probeDraftWrites(page) {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    const probe = window.draftWriteProbe = { next: [], aborted: 0, held: 0, released: 0 };
    IDBObjectStore.prototype.add = function (...args) {
      const request = Reflect.apply(add, this, args);
      if (this.name !== 'updates' || !this.transaction.db.name.startsWith('strata-latex/')) return request;
      const action = probe.next.shift();
      if (action === 'abort') {
        probe.aborted++;
        this.transaction.abort();
      } else if (action === 'abort-after-add' || action === 'quota') {
        request.addEventListener('success', () => {
          probe.aborted++;
          if (action === 'quota') {
            // The request succeeded, but committing the transaction exceeded this origin's quota.
            Object.defineProperty(this.transaction, 'error', { value: new DOMException('Full', 'QuotaExceededError') });
          }
          this.transaction.abort();
        });
      } else if (action === 'hold') {
        request.addEventListener('success', () => {
          const index = ++probe.held;
          // Queue a read from each request callback until the test releases this transaction.
          const wait = () => {
            if (probe.released < index) this.count().onsuccess = wait;
          };
          wait();
        });
      }
      return request;
    };
  });
}

test('distinguishes local templates and advances their times only after a draft commit', async ({ page, baseURL }) => {
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const drafts = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const modified = name => button(drafts, name).locator('.latex-project-modified');
  const openList = async () => {
    await button(page, 'Open project list').click();
    await expect(drafts).toBeVisible();
  };
  await probeDraftWrites(page);
  await page.goto(entry(baseURL));
  await button(gallery, 'Create project').click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await openList();
  const first = 'Blank document';
  const second = 'Blank document (2)';
  const saved = await modified(first).getAttribute('datetime');
  expect(Date.parse(saved)).toBeGreaterThan(0);
  await button(drafts, 'Close dialog').click();
  await page.reload();
  await openList();
  await expect(modified(first)).toHaveAttribute('datetime', saved);
  await button(drafts, 'Close dialog').click();

  await page.clock.setFixedTime(new Date(Date.parse(saved) + 60_000));
  await page.evaluate(() => window.draftWriteProbe.next.push('abort-after-add'));
  await insert(page, 'Pending timestamp');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'failed');
  await openList();
  await expect(modified(first)).toHaveAttribute('datetime', saved);
  await button(drafts, 'Close dialog').click();
  await button(page, 'Retry local save').click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await openList();
  await expect(modified(first)).toHaveAttribute('datetime', new Date(Date.parse(saved) + 60_000).toISOString());

  await button(drafts, 'New project').click();
  await expect(gallery.getByRole('textbox', { name: 'Project name (optional)' })).toHaveAttribute('placeholder', second);
  await button(gallery, 'Create project').click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await openList();
  await expect(modified(second)).toBeVisible();
  const row = drafts.locator('.latex-project-list > div').filter({ has: button(page, first) });
  const remove = button(row, 'Delete');
  const [red, green] = await remove.evaluate(el => getComputedStyle(el).color.match(/\d+/g).map(Number));
  expect(red).toBeGreaterThan(green);
  await remove.click();
  await expect(button(row, 'Cancel')).toBeFocused();
  await button(row, 'Cancel').press('Enter');
  await expect(remove).toBeFocused();
  await expect(button(drafts, first)).toBeVisible();
  await remove.click();
  await button(row, 'Delete project').click();
  await expect(button(drafts, first)).toHaveCount(0);
  await expect(button(drafts, second)).toHaveAttribute('aria-current', 'true');
});

test('uses the desktop header save status to open versions or local recovery', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await probeDraftWrites(page);
  await page.goto(entry(baseURL));
  await importTex(page, 'Header save status manuscript');
  const header = page.locator('.latex-topbar [data-header-save-status]');
  await expect(source(page)).toContainText('Header save status manuscript');
  await expect(header).toHaveAttribute('data-save-state', 'saved');
  const visibleSave = async (state) => {
    const label = 'Local · ' + state;
    await expect(header).toHaveAccessibleName(label);
    await expect(header).toHaveText(label, { useInnerText: true });
    expect(await header.evaluate(button => [...button.querySelectorAll('span')].some(span =>
      span.clientWidth && span.scrollWidth > span.clientWidth))).toBe(false);
  };
  await visibleSave('Saved');
  expect(await header.evaluate((button) => button.nextElementSibling?.dataset.editorTourAnchor)).toBe('compile');

  await header.press('Enter');
  const versions = page.getByRole('dialog', { name: 'Local versions', exact: true });
  await expect(versions).toBeVisible();
  await versions.getByRole('button', { name: 'Close dialog', exact: true }).press('Enter');
  await expect(versions).toBeHidden();
  await expect(header).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => document.fonts.ready);
  const savedWidth = (await header.boundingBox()).width;
  await page.evaluate(() => window.draftWriteProbe.next.push('hold'));
  await insert(page, 'Edit awaiting local storage');
  await expect(header).toHaveAttribute('data-save-state', 'saving');
  await visibleSave('Saving');
  expect((await header.boundingBox()).width).toBe(savedWidth);
  await page.evaluate(() => { window.draftWriteProbe.released = 1; });
  await expect(header).toHaveAttribute('data-save-state', 'saved');
  await visibleSave('Saved');

  await page.evaluate(() => window.draftWriteProbe.next.push('abort'));
  await insert(page, 'Edit awaiting local recovery');
  await expect(header).toHaveAttribute('data-save-state', 'failed');
  await visibleSave('Unsaved');
  expect((await header.boundingBox()).width).toBe(savedWidth);
  await header.click();
  const recovery = page.getByRole('dialog', { name: 'Local save details', exact: true });
  await expect(recovery).toBeVisible();
  await recovery.getByRole('button', { name: 'Retry local save', exact: true }).click();
  await expect(header).toHaveAttribute('data-save-state', 'saved');
  const path = await source(page).getAttribute('aria-label');
  await expect.poll(async () => committedText(await committedUpdates(page), path)).toContain('Edit awaiting local recovery');
  await recovery.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(recovery).toBeHidden();
  await expect(header).toBeFocused();

  await page.setViewportSize({ width: 390, height: 650 });
  await expect(header).toHaveCount(0);
  await expect(page.locator('.latex-source-status-sync')).toHaveAttribute('data-save-state', 'saved');
});

test('reopens each tab’s active draft after another tab opens a different project', async ({ context, page, baseURL }) => {
  async function importDraft(tab, marker) {
    await importTex(tab, marker);
    await expect(source(tab)).toContainText(marker);
    await expect(saveState(tab)).toHaveAttribute('data-save-state', 'saved');
  }

  await page.goto(entry(baseURL));
  await importDraft(page, 'Original tab draft');
  const other = await context.newPage();
  await other.goto(entry(baseURL));
  await expect(source(other)).toContainText('Original tab draft');
  await importDraft(other, 'Other tab draft');

  await page.reload();
  await expect(source(page)).toContainText('Original tab draft');
  await other.reload();
  await expect(source(other)).toContainText('Other tab draft');

  const fresh = await context.newPage();
  await fresh.goto(entry(baseURL));
  await expect(source(fresh)).toContainText('Other tab draft');
});

test('keeps local save feedback visible while editing source on a short phone', async ({ browser, baseURL }, info) => {
  const type = browser.browserType();
  const options = info.project.use.launchOptions || {};
  const largeText = type.name() === 'chromium' ? await type.launch({
    ...options, args: [...(options.args || []), '--blink-settings=minimumFontSize=22'],
  }) : null;
  const context = await (largeText || browser).newContext({ viewport: { width: 320, height: 480 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const status = page.locator('.latex-editor-footer [data-status-item=sync]');
    const editor = page.locator('.latex-source .cm-scroller');
    const button = (name) => page.getByRole('button', { name, exact: true });
    await probeDraftWrites(page);
    await openWithExample(page, entry(baseURL));
    await expect(status).toBeInViewport({ ratio: 1 });
    await expect(status).toHaveAttribute('data-save-state', 'saved');
    await expect(saveState(page)).toBeHidden();
    const { height } = await editor.boundingBox();
    expect(height).toBeGreaterThan(140);

    await page.evaluate(() => window.draftWriteProbe.next.push('hold'));
    await insert(page, 'Pending local write');
    await expect(status).toHaveAttribute('data-save-state', 'saving');
    await expect(status).toBeInViewport({ ratio: 1 });
    expect((await editor.boundingBox()).height).toBe(height);
    await button('Project').tap();
    await expect(status).toBeHidden();
    await expect(saveState(page)).toBeVisible();
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'saving');
    await page.evaluate(() => { window.draftWriteProbe.released = 1; });
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
    await button('Source').tap();
    await expect(status).toHaveAttribute('data-save-state', 'saved');

    await page.evaluate(() => window.draftWriteProbe.next.push('abort-after-add'));
    await insert(page, 'Recovered on the source tab');
    const notice = page.getByRole('complementary', { name: 'Draft storage' });
    const retry = notice.getByRole('button', { name: 'Retry local save' });
    await expect(notice.getByRole('alert')).toBeVisible();
    await expect(status).toHaveAttribute('data-save-state', 'failed');
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(notice.getByRole('button', { name: 'Download draft ZIP' })).toBeInViewport({ ratio: 1 });
    await retry.tap();
    await expect(notice).toHaveCount(0);
    await expect(status).toHaveAttribute('data-save-state', 'saved');
    expect(committedText(await committedUpdates(page))).toContain('Recovered on the source tab');
  } finally {
    await context.close();
    await largeText?.close();
  }
});

test('keeps an aborted draft exportable and waits for all retry commits', async ({ page, baseURL }) => {
  await probeDraftWrites(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const previous = 'Earlier committed draft';
  const interrupted = 'Edit from the aborted transaction';
  const continued = 'Edit after the save failed';
  const late = 'Edit during the first retry transaction';
  await openWithExample(page, entry(baseURL));
  await expect(source(page)).toContainText(quickStartTitle);
  await insert(page, previous);
  await expect.poll(async () => committedText(await committedUpdates(page))).toContain(previous);
  await page.reload();
  await expect(source(page)).toContainText(previous);

  await page.evaluate(() => window.draftWriteProbe.next.push('abort-after-add'));
  await insert(page, interrupted);
  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  await expect(notice.getByRole('alert')).toHaveText('Some draft changes could not be saved.');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'failed');
  await insert(page, continued);
  const old = await committedUpdates(page);
  const original = committedText(old);
  expect(original).toContain(previous);
  expect(original).not.toContain(interrupted);
  expect(original).not.toContain(continued);

  const [download] = await Promise.all([page.waitForEvent('download'),
    notice.getByRole('button', { name: 'Download draft ZIP' }).click()]);
  const archive = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(archive.files['main.tex']).toContain(interrupted);
  expect(archive.files['main.tex']).toContain(continued);

  const retry = notice.getByRole('button', { name: 'Retry local save' });
  await page.evaluate(() => window.draftWriteProbe.next.push('abort'));
  await retry.click();
  await expect.poll(() => page.evaluate(() => window.draftWriteProbe.aborted)).toBe(2);
  await expect(notice.getByRole('alert')).toBeVisible();
  expect(committedText(await committedUpdates(page))).toBe(original);

  await page.evaluate(() => window.draftWriteProbe.next.push('hold', 'hold'));
  await retry.click();
  await expect.poll(() => page.evaluate(() => window.draftWriteProbe.held)).toBe(1);
  await insert(page, late);
  await page.evaluate(() => { window.draftWriteProbe.released = 1; });
  await expect.poll(() => page.evaluate(() => window.draftWriteProbe.held)).toBe(2);
  await expect(notice.getByRole('status')).toHaveText('Retrying local save…');
  await expect(retry).toBeDisabled();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'retrying');
  await page.evaluate(() => { window.draftWriteProbe.released = 2; });
  await expect(saveState(page)).toHaveText('Draft saved in this browser');
  await expect(notice).toHaveCount(0);
  const written = await committedUpdates(page);
  expect(written).toHaveLength(old.length + 2);
  for (const delta of written.slice(old.length)) expect(delta.length).toBeLessThan(256);
  await page.reload();
  for (const marker of [previous, interrupted, continued, late]) await expect(source(page)).toContainText(marker);
  expect(errors).toEqual([]);
});

test('identifies a full local store without confusing it with another failed write', async ({ page, baseURL }) => {
  await probeDraftWrites(page);
  await openWithExample(page, entry(baseURL));
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const before = committedText(await committedUpdates(page));
  await page.evaluate(() => window.draftWriteProbe.next.push('quota', 'abort-after-add'));
  await insert(page, 'Survey data');
  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  await expect(notice.getByRole('alert')).toHaveText('Local storage is full. These changes are pending.');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'failed');
  await insert(page, 'Later observation');
  const backup = notice.getByRole('button', { name: 'Download draft ZIP' });
  await expect(backup).toHaveClass(/\bprimary\b/u);
  const [download] = await Promise.all([page.waitForEvent('download'), backup.click()]);
  const archive = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  const edited = archive.files['main.tex'];
  expect(edited).toContain('Survey data');
  expect(edited).toContain('Later observation');
  const retry = notice.getByRole('button', { name: 'Retry local save' });
  await retry.click();
  await expect(notice.getByRole('alert')).toHaveText('Some draft changes could not be saved.');
  expect(committedText(await committedUpdates(page))).toBe(before);
  await retry.click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(source(page)).toContainText('Later observation');
  expect(committedText(await committedUpdates(page))).toBe(edited);
});

test('protects a failed or pending draft when the browser reloads', async ({ page, baseURL }) => {
  await probeDraftWrites(page);
  const title = 'Draft before reload';
  const edit = 'Edit kept after canceling reload';
  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  await page.goto(entry(baseURL));
  await importTex(page, title);
  await expect(source(page)).toContainText(title);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await source(page).click();
  await page.evaluate(() => window.draftWriteProbe.next.push('abort-after-add'));
  await insert(page, edit);
  await expect(notice.getByRole('alert')).toBeVisible();
  expect(await page.evaluate(() => window.draftWriteProbe.aborted)).toBe(1);
  const dialogs = await reloadDialogs(page);
  await expect(source(page)).toContainText(title);
  expect({ dialogs, retainedEdit: (await source(page).textContent()).includes(edit) })
    .toEqual({ dialogs: ['beforeunload'], retainedEdit: true });

  const [download] = await Promise.all([page.waitForEvent('download'),
    notice.getByRole('button', { name: 'Download draft ZIP' }).click()]);
  const archive = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(archive.files[title + '.tex']).toBe('% ' + edit + '\n% ' + title + '\n');

  await page.evaluate(() => window.draftWriteProbe.next.push('hold'));
  await notice.getByRole('button', { name: 'Retry local save' }).click();
  await expect.poll(() => page.evaluate(() => window.draftWriteProbe.held)).toBe(1);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'retrying');
  expect(await reloadDialogs(page)).toEqual(['beforeunload']);
  await expect(source(page)).toContainText(edit);

  await page.evaluate(() => { window.draftWriteProbe.released = 1; });
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  expect(await reloadDialogs(page)).toEqual([]);
  await expect(source(page)).toContainText(edit);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
});

test('keeps the active draft exportable after another tab deletes its local project', async ({ context, page, baseURL }) => {
  const title = 'Draft left open on first tab';
  const converted = 'Draft kept in memory';
  const otherTitle = 'Unrelated project on second tab';
  const edit = 'Pending edit preserved at deletion';
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const activeId = (tab) => tab.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const databases = (tab) => tab.evaluate(async () =>
    (await indexedDB.databases()).map(({ name }) => name).filter((name) => name.startsWith('strata-latex/')).sort());
  const openList = async (tab) => {
    await button(tab, 'Open project list').click();
    return tab.getByRole('dialog', { name: 'LaTeX projects' });
  };
  await probeDraftWrites(page);
  await page.goto(entry(baseURL));
  await importTex(page, title);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const oldId = await activeId(page);

  const other = await context.newPage();
  await other.goto(entry(baseURL));
  await expect(source(other)).toContainText(title);
  await importTex(other, otherTitle);
  await expect(source(other)).toContainText(otherTitle);
  await expect(saveState(other)).toHaveAttribute('data-save-state', 'saved');
  const otherId = await activeId(other);

  await page.evaluate(() => window.draftWriteProbe.next.push('hold'));
  await insert(page, edit);
  await expect.poll(() => page.evaluate(() => window.draftWriteProbe.held)).toBe(1);
  const firstList = await openList(page);
  const secondList = await openList(other);
  const row = secondList.locator('.latex-project-list > div').filter({ has: button(other, title) });
  await button(row, 'Delete').click();
  await expect(secondList.getByText('Delete from this browser? ' + title)).toBeVisible();
  await button(secondList, 'Delete project').click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'deleted');
  await page.evaluate(() => { window.draftWriteProbe.released = 1; });
  await expect(button(secondList, title)).toHaveCount(0);
  await expect(firstList.getByText(title, { exact: true })).toHaveCount(0);
  expect(await databases(other)).toEqual(['strata-latex/' + otherId]);

  await firstList.getByLabel('Current project name').fill(converted);
  await button(firstList, 'Rename project').click();
  await expect(button(firstList, 'Rename project')).toBeDisabled();
  const catalogIds = await other.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.projects.v1')).map(({ id }) => id));
  expect(catalogIds).toEqual([otherId]);
  await button(firstList, 'Close dialog').click();
  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  await expect(notice.getByRole('alert')).toContainText('This tab can no longer save the draft.');
  await expect(button(notice, 'Retry local save')).toHaveCount(0);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'deleted');
  expect(await reloadDialogs(page)).toEqual(['beforeunload']);
  await expect(source(page)).toContainText(edit);

  const [download] = await Promise.all([page.waitForEvent('download'), button(notice, 'Download draft ZIP').click()]);
  const bytes = await readFile(await download.path());
  const archive = await openProjectArchive(new File([bytes], download.suggestedFilename()));
  expect(archive.files[title + '.tex']).toBe('% ' + edit + '\n% ' + title + '\n');
  await expect(source(other)).toContainText(otherTitle);
  await other.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: download.suggestedFilename(), mimeType: 'application/zip', buffer: bytes,
  });
  await expect(source(other)).toContainText(edit);
  await expect(saveState(other)).toHaveAttribute('data-save-state', 'saved');
  const recoveredId = await activeId(other);
  expect([oldId, otherId]).not.toContain(recoveredId);
  await other.reload();
  await expect(source(other)).toContainText(edit);
  expect(await databases(other)).toEqual(['strata-latex/' + otherId, 'strata-latex/' + recoveredId].sort());
});

test('keeps an unsaved draft through local open, import and new-project requests', async ({ page, baseURL }) => {
  await probeDraftWrites(page);
  const localList = page.getByRole('dialog', { name: 'LaTeX projects' });
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const recovery = page.getByRole('complementary', { name: 'Draft storage' });
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const select = () => button(page, 'Open project list').click();
  const failed = 'Pending source before replacement';
  const saving = 'Source still being committed';
  async function newBlank() {
    await select();
    await button(localList, 'New project').click();
    await expect(gallery.getByRole('radio', { name: 'Blank document' })).toBeChecked();
    await button(gallery, 'Create project').click();
  }
  await page.goto(entry(baseURL));
  await importTex(page, 'Another local draft');
  await expect(source(page)).toContainText('Another local draft');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await importTex(page, 'The original draft');
  await expect(source(page)).toContainText('The original draft');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const original = await page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  await page.evaluate(() => window.draftWriteProbe.next.push('abort-after-add'));
  await insert(page, failed);
  await expect(recovery.getByRole('alert')).toBeVisible();

  await select();
  await button(localList, 'Another local draft').click();
  await expect(localList).toBeHidden();
  await expect(recovery.getByRole('alert')).toBeVisible();
  await importTex(page, 'An imported draft');
  await expect(source(page)).toContainText(failed);
  await newBlank();
  await expect(gallery).toBeHidden();
  await expect(source(page)).toContainText(failed);
  const catalog = await page.evaluate(() => ({
    active: sessionStorage.getItem('strata.latex.last.v1'),
    projects: JSON.parse(localStorage.getItem('strata.latex.projects.v1')),
  }));
  expect(catalog.active).toBe(original);
  expect(catalog.projects.map(({ title }) => title)).toEqual(['The original draft', 'Another local draft']);
  const [download] = await Promise.all([page.waitForEvent('download'), button(recovery, 'Download draft ZIP').click()]);
  const preserved = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(preserved.files['The original draft.tex']).toContain(failed);
  await button(recovery, 'Retry local save').click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await page.evaluate(() => window.draftWriteProbe.next.push('hold'));
  await insert(page, saving);
  await expect.poll(() => page.evaluate(() => window.draftWriteProbe.held)).toBe(1);
  try {
    await select();
    await button(localList, 'Another local draft').click();
    await expect(localList).toBeHidden();
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'saving');
    await expect(source(page)).toContainText(saving);
  } finally { await page.evaluate(() => { window.draftWriteProbe.released = 1; }); }
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');

  await newBlank();
  await expect(source(page)).toContainText('\\documentclass{article}');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await select();
  await button(localList, 'The original draft').click();
  await expect(source(page)).toContainText(failed);
  await expect(source(page)).toContainText(saving);
});

test('asks before replacing a draft when browser storage is unavailable', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('Local project storage is blocked', 'InvalidStateError'); };
  });
  await page.goto(entry(baseURL));
  await importTex(page, 'Source in this tab only');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'unavailable');
  await insert(page, 'An edit in the memory-only draft');

  for (const action of ['dismiss', 'accept']) {
    const handled = page.waitForEvent('dialog', { predicate: async (dialog) => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain('The current draft is only in this tab.');
      await dialog[action]();
      return true;
    } });
    await importTex(page, 'Replacement local project');
    await handled;
    const expected = action === 'dismiss' ? 'An edit in the memory-only draft' : 'Replacement local project';
    await expect(source(page)).toContainText(expected);
  }
});

test('protects a saved IndexedDB draft when its project catalog entry cannot be written', async ({ page, context, baseURL }) => {
  const baseline = 'Registered reference';
  const draft = 'Unlisted section draft';
  const change = 'New note in the unlisted draft';
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.refuseProjectCatalog && this === localStorage && key === 'strata.latex.projects.v1') {
        throw new DOMException('Project catalog is full', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
  });
  await page.goto(entry(baseURL));
  await importTex(page, baseline);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await page.evaluate(() => { window.refuseProjectCatalog = true; });
  await importTex(page, draft);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'unavailable');
  await insert(page, change);
  const unlistedId = await page.evaluate(async () => {
    const known = 'strata-latex/' + localStorage.getItem('strata.latex.last.v1');
    return (await indexedDB.databases()).find(({ name }) => name.startsWith('strata-latex/') && name !== known)
      ?.name.slice('strata-latex/'.length);
  });
  expect(unlistedId).toBeTruthy();
  await expect.poll(async () => committedText(await committedUpdates(page, unlistedId), draft + '.tex')).toContain(change);

  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  await expect(notice.getByRole('alert')).toContainText('Download a draft ZIP to keep a copy.');
  await expect(notice.getByRole('button', { name: 'Retry local save' })).toHaveCount(0);
  const confirmed = page.waitForEvent('dialog', { predicate: async (dialog) => {
    expect(dialog.type()).toBe('confirm');
    expect(dialog.message()).toContain('The current draft is only in this tab.');
    await dialog.dismiss();
    return true;
  } });
  await importTex(page, 'Rejected replacement');
  await confirmed;
  await expect(source(page)).toContainText(draft);
  await expect(source(page)).toContainText(change);

  const [download] = await Promise.all([page.waitForEvent('download'),
    notice.getByRole('button', { name: 'Download draft ZIP' }).click()]);
  const bytes = await readFile(await download.path());
  const reopened = await openProjectArchive(new File([bytes], download.suggestedFilename()));
  expect(reopened.files[draft + '.tex']).toBe('% ' + change + '\n% ' + draft + '\n');

  const receiving = await context.newPage();
  try {
    await receiving.goto(entry(baseURL));
    await expect(source(receiving)).toContainText(baseline);
    await expect(saveState(receiving)).toHaveAttribute('data-save-state', 'saved');
    await receiving.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: download.suggestedFilename(), mimeType: 'application/zip', buffer: bytes,
    });
    await expect(source(receiving)).toContainText(change);
    await expect(saveState(receiving)).toHaveAttribute('data-save-state', 'saved');
    await receiving.reload();
    await expect(source(receiving)).toContainText(change);
  } finally { await receiving.close(); }
});

test('shows both ZIP size limits in the project list and keeps the original draft for retry', async ({ page, baseURL }) => {
  const original = 'Original local draft';
  const activeId = () => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const dialog = page.getByRole('dialog', { name: 'LaTeX projects' });
  const selectZip = dialog.getByRole('button', { name: 'Open ZIP / .tex', exact: true });
  async function picker() {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), selectZip.click()]);
    return chooser;
  }
  await page.clock.install();
  await page.goto(entry(baseURL));
  await importTex(page, original);
  await expect(source(page)).toContainText(original);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const oldId = await activeId();
  await page.getByRole('button', { name: 'Open project list', exact: true }).click();
  await expect(dialog).toBeVisible();

  const nativePicker = await picker();
  const mebibyte = 1024 * 1024;
  const largestFontBundle = Math.max(...publicFontVersions.map(reference =>
    publicFontVersion(reference).assets.reduce((bytes, asset) => bytes + asset.size, 0)));
  // The import picker allows a portable source ZIP to carry its pinned public fonts.
  const excessBytes = projectByteLimit + mebibyte + largestFontBundle + 1;
  await nativePicker.element().evaluate((input, bytes) => {
    const block = new Blob([new Uint8Array(1024 * 1024)]);
    const blocks = Array(Math.floor(bytes / block.size)).fill(block);
    blocks.push(block.slice(0, bytes % block.size));
    const files = new DataTransfer();
    files.items.add(new File(blocks, 'oversized.zip', { type: 'application/zip' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, excessBytes);
  await expect(dialog.getByRole('alert')).toHaveText('The project archive exceeds 97 MiB.');
  await page.clock.fastForward(12_000);
  await expect(dialog.getByRole('alert')).toHaveText('The project archive exceeds 97 MiB.');
  await expect(selectZip).toBeEnabled();
  expect(await activeId()).toBe(oldId);

  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  const manuscript = '\\documentclass{article}\n\\begin{document}Reopened project\\end{document}\n';
  await writer.add('main.tex', new TextReader(manuscript));
  const block = new Blob([new Uint8Array(1024 * 1024)]);
  const member = new Blob(Array(32).fill(block));
  for (const index of [1, 2, 3]) await writer.add('assets/plate-' + index + '.bin', new BlobReader(member));
  const expanded = await writer.close();
  await (await picker()).setFiles({ name: 'expanded.zip', mimeType: 'application/zip', buffer: Buffer.from(await expanded.arrayBuffer()) });
  await expect(dialog.getByRole('alert')).toHaveText('The expanded project is too large.');
  await expect(selectZip).toBeEnabled();
  expect(await activeId()).toBe(oldId);
  await expect(source(page)).toContainText(original);

  const small = await exportProject({ main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': manuscript } });
  await (await picker()).setFiles({ name: 'native.zip', mimeType: 'application/zip', buffer: Buffer.from(await small.arrayBuffer()) });
  await expect(dialog).toBeHidden();
  await expect(source(page)).toContainText('Reopened project');
  expect(await activeId()).not.toBe(oldId);
});

function holdDraftDatabaseOpen(draftId) {
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (...args) {
    const request = Reflect.apply(open, this, args);
    if (draftId ? args[0] !== 'strata-latex/' + draftId : !args[0].startsWith('strata-latex/')) return request;
    IDBFactory.prototype.open = open;
    request.addEventListener('success', (event) => {
      event.stopImmediatePropagation();
      const started = performance.now();
      window.heldDraftDatabase = request.result.name;
      window.releaseDraftOpen = async (delay = 5000) => {
        await new Promise(resolve => setTimeout(resolve, Math.max(0, delay - (performance.now() - started))));
        request.dispatchEvent(new Event('success'));
      };
    }, { once: true });
    return request;
  };
}

async function openImportList(page, baseURL) {
  const title = 'Unchanged local manuscript';
  const activeId = () => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const list = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  await page.goto(entry(baseURL));
  await importTex(page, title);
  await expect(source(page)).toContainText(title);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const id = await activeId();
  await page.getByRole('button', { name: 'Open project list', exact: true }).click();
  // Finish the list's own size lookup before holding an import database.
  await expect(list.getByRole('button', { name: title, exact: true })).toContainText('≈');
  async function pick(file, action = 'Open ZIP / .tex') {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), list.getByRole('button', { name: action, exact: true }).click(),
    ]);
    await chooser.setFiles(file);
  }
  return { id, title, activeId, list, pick };
}

for (const kind of ['tex', 'zip']) {
  test(`a delayed .${kind} import cannot replace the current draft or a newer picker result`, async ({ page, baseURL }) => {
    const { id, title, activeId, list, pick } = await openImportList(page, baseURL);
    const invalid = { name: 'Rejected.tex', mimeType: 'text/plain', buffer: Buffer.from([255, 255, 255]) };
    const tex = { name: 'Pending.tex', mimeType: 'text/plain', buffer: Buffer.from('% Pending source') };
    async function zip(label) {
      const data = await exportProject({ main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': '% ' + label } });
      return { name: label + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await data.arrayBuffer()) };
    }
    const pending = kind === 'tex' ? tex : await zip('Pending ZIP');
    const replacement = kind === 'tex' ? invalid : await zip('Newer ZIP');
    const review = page.getByRole('dialog', { name: 'Open LaTeX project', exact: true });
    const error = list.getByRole('alert').filter({ hasText: 'Rejected.tex' });
    if (kind === 'tex') {
      await pick(invalid);
      await expect(error).toContainText('Save the file as UTF-8');
      expect(await activeId()).toBe(id);
    }
    await page.evaluate(holdDraftDatabaseOpen);
    await pick(pending);
    await expect.poll(() => page.evaluate(() => Boolean(window.releaseDraftOpen))).toBe(true);
    await expect(error).toBeHidden();
    await pick(replacement, kind === 'zip' ? 'Open ZIP with file name options' : undefined);
    await page.evaluate(() => window.releaseDraftOpen(0));
    // Wait for disposal of the superseded session, not just the first visible error.
    await expect.poll(() => page.evaluate(async () =>
      (await indexedDB.databases()).some(db => db.name === window.heldDraftDatabase))).toBe(false);
    expect(await activeId()).toBe(id);
    await expect(source(page)).toContainText(title);
    if (kind === 'tex') {
      await expect(error).toContainText('Save the file as UTF-8');
      await pick(tex);
      await expect(source(page)).toContainText('Pending source');
    } else {
      await expect(review.getByLabel('Main document')).toHaveValue('main.tex');
      await review.getByRole('button', { name: 'Open local copy', exact: true }).click();
      await expect(source(page)).toContainText('Newer ZIP');
    }
  });
}

test('closing the project list cancels a delayed source read and keeps later edits', async ({ page, baseURL }) => {
  const { id, activeId, list, pick, title } = await openImportList(page, baseURL);
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      if (this.name === 'Late.tex') await new Promise(resolve => { window.releaseFileRead = resolve; });
      return bytes;
    };
  });
  await pick({ name: 'Late.tex', mimeType: 'text/plain', buffer: Buffer.from('% Late source') });
  await expect.poll(() => page.evaluate(() => Boolean(window.releaseFileRead))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.evaluate(() => window.releaseFileRead());
  const marker = 'Kept editing after dismissal';
  await insert(page, marker);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  expect(committedText(await committedUpdates(page, id), title + '.tex')).toContain(marker);
  expect(await activeId()).toBe(id);
});

test('saves edits after a slow storage open and reopens the draft with the same delay', async ({ context, page, baseURL }) => {
  await page.goto(entry(baseURL));
  await page.evaluate(holdDraftDatabaseOpen);
  await importTex(page, 'Slow storage source');
  await expect(source(page)).toContainText('Slow storage source');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'opening');
  await insert(page, 'Edit before local storage opens');
  expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBeNull();
  const other = await context.newPage();
  await other.goto(entry(baseURL));
  await expect(other.getByRole('dialog', { name: 'New LaTeX project' })).toBeVisible();
  await other.close();
  await page.evaluate(() => window.releaseDraftOpen());
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).not.toBeNull();
  expect(committedText(await committedUpdates(page), 'Slow storage source.tex')).toContain('Edit before local storage opens');
  await page.close();

  const restored = await context.newPage();
  await restored.addInitScript(holdDraftDatabaseOpen);
  await restored.goto(entry(baseURL));
  await expect.poll(() => restored.evaluate(() => typeof window.releaseDraftOpen)).toBe('function');
  await expect(source(restored)).toHaveCount(0);
  await restored.evaluate(() => window.releaseDraftOpen());
  await expect(source(restored)).toContainText('Slow storage source');
  await expect(source(restored)).toContainText('Edit before local storage opens');
  await expect(saveState(restored)).toHaveAttribute('data-save-state', 'saved');
});

test('canceling a delayed project-list open keeps the current manuscript', async ({ page, baseURL }) => {
  const titleA = 'Current manuscript';
  const titleB = 'Saved manuscript whose open is delayed';
  const laterEdit = 'Continued editing after canceling the project switch';
  const activeId = () => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const local = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  await page.goto(entry(baseURL));
  await importTex(page, titleB);
  await expect(source(page)).toContainText(titleB);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const idB = await activeId();
  await importTex(page, titleA);
  await expect(source(page)).toContainText(titleA);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const idA = await activeId();
  expect(idA).not.toBe(idB);

  // The project list opens the same database to measure each visible draft.
  // Wait for that read before intercepting the actual switch.
  await button(page, 'Open project list').click();
  await expect(button(local, titleB)).toContainText('≈');
  await page.evaluate(id => {
    const originalOpen = IDBFactory.prototype.open;
    const originalClose = IDBDatabase.prototype.close;
    let delayed;
    window.delayedProjectOpenClosed = false;
    IDBDatabase.prototype.close = function (...args) {
      if (this === delayed) {
        window.delayedProjectOpenClosed = true;
        IDBDatabase.prototype.close = originalClose;
      }
      return Reflect.apply(originalClose, this, args);
    };
    IDBFactory.prototype.open = function (name, ...args) {
      const request = Reflect.apply(originalOpen, this, [name, ...args]);
      if (name !== 'strata-latex/' + id) return request;
      IDBFactory.prototype.open = originalOpen;
      request.addEventListener('success', event => {
        event.stopImmediatePropagation();
        delayed = request.result;
        window.releaseDelayedProjectOpen = () => request.dispatchEvent(new Event('success'));
      }, { once: true });
      return request;
    };
  }, idB);

  await button(local, titleB).click();
  await expect.poll(() => page.evaluate(() => typeof window.releaseDelayedProjectOpen)).toBe('function');
  await button(local, 'Close dialog').click();
  await expect(local).toBeHidden();
  await insert(page, laterEdit);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await page.evaluate(() => window.releaseDelayedProjectOpen());
  await expect.poll(() => page.evaluate(id => {
    if (window.delayedProjectOpenClosed) return 'closed';
    return sessionStorage.getItem('strata.latex.last.v1') === id ? 'adopted' : 'pending';
  }, idB), { timeout: 3_000 }).toBe('closed');
  expect(await activeId()).toBe(idA);
  await expect(source(page)).toContainText(laterEdit);

  await button(page, 'Open project list').click();
  await button(local, titleB).click();
  await expect(source(page)).toContainText(titleB);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  expect(await activeId()).toBe(idB);
  await button(page, 'Open project list').click();
  await button(local, titleA).click();
  await expect(source(page)).toContainText(laterEdit);
  expect(committedText(await committedUpdates(page, idA), titleA + '.tex')).toContain(laterEdit);
});

test('reports a timed-out local open in French and supports a fresh retry', async ({ page, baseURL }) => {
  const titleA = 'Manuscrit ouvert';
  const titleB = 'Manuscrit à ouvrir';
  const activeId = () => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const pickTex = title => page.getByLabel('Choisir un projet LaTeX', { exact: true }).setInputFiles({
    name: title + '.tex', mimeType: 'text/plain', buffer: Buffer.from('% ' + title + '\n'),
  });
  await page.goto(new URL('latex/?lang=fr', baseURL).href);
  await pickTex(titleB);
  await expect(source(page)).toContainText(titleB);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const idB = await activeId();
  await pickTex(titleA);
  await expect(source(page)).toContainText(titleA);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const idA = await activeId();
  expect(idA).not.toBe(idB);

  await page.getByRole('button', { name: 'Ouvrir la liste des projets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Projets LaTeX', exact: true });
  const project = dialog.getByRole('button', { name: titleB, exact: true });
  await expect(project).toContainText('≈');
  await page.evaluate(holdDraftDatabaseOpen, idB);
  await project.click();
  await expect.poll(() => page.evaluate(() => typeof window.releaseDraftOpen)).toBe('function');
  await expect(dialog.getByText('Ouverture du projet local…')).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveText('Impossible d’ouvrir le projet local.', { timeout: 20_000 });
  await page.evaluate(() => window.releaseDraftOpen());
  expect(await activeId()).toBe(idA);
  await expect(source(page)).toContainText(titleA);
  await project.click();
  await expect(dialog).toBeHidden();
  await expect(source(page)).toContainText(titleB);
  expect(await activeId()).toBe(idB);
});

test('retries local draft writes after a native database version change', async ({ page, baseURL }, info) => {
  const title = 'An open draft with a closed storage handle';
  const path = title + '.tex';
  const peerEdit = 'Committed by the connection that updated IndexedDB';
  const laterEdit = 'Uncommitted edit retained in the active editor';
  await page.goto(entry(baseURL));
  await importTex(page, title);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const id = await page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  expect(id).toBeTruthy();
  const peer = new Y.Doc();
  let update;
  try {
    for (const row of await committedUpdates(page, id)) Y.applyUpdate(peer, Uint8Array.from(row));
    const current = Y.encodeStateVector(peer);
    projectMaps(peer).files.get(path).insert(0, '% ' + peerEdit + '\n');
    update = Array.from(Y.encodeStateAsUpdate(peer, current));
  } finally { peer.destroy(); }
  const upgraded = await page.evaluate(({ id, update }) => new Promise((resolve, reject) => {
    const open = indexedDB.open('strata-latex/' + id, 2);
    open.onupgradeneeded = () => open.transaction.objectStore('updates').add(Uint8Array.from(update));
    open.onsuccess = () => {
      const version = open.result.version;
      open.result.close();
      resolve(version);
    };
    open.onerror = () => reject(open.error);
  }), { id, update });
  expect(upgraded).toBe(2);
  await insert(page, laterEdit);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'failed');
  const beforeRetry = committedText(await committedUpdates(page, id), path);
  expect(beforeRetry).toContain(peerEdit);
  expect(beforeRetry).not.toContain(laterEdit);

  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  const [download] = await Promise.all([page.waitForEvent('download'),
    notice.getByRole('button', { name: 'Download draft ZIP', exact: true }).click()]);
  const archive = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(archive.files[path]).toContain(laterEdit);
  await page.screenshot({ path: info.outputPath('draft-database-retry.png') });
  const document = await page.evaluate(() => performance.timeOrigin);
  await notice.getByRole('button', { name: 'Retry local save', exact: true }).click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved', { timeout: 4_000 });
  await expect(source(page)).toContainText(peerEdit);
  await expect(source(page)).toContainText(laterEdit);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(document);
  const committed = committedText(await committedUpdates(page, id), path);
  for (const marker of [peerEdit, laterEdit]) expect(committed.split(marker)).toHaveLength(2);
  await page.reload();
  await expect(source(page)).toContainText(peerEdit);
  await expect(source(page)).toContainText(laterEdit);
  expect(await page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'))).toBe(id);
});

test('keeps the edited draft exportable when storage fails after the editor opens', async ({ page, baseURL }) => {
  const title = 'Late storage error';
  const edit = 'Draft retained after the late storage error';
  await page.goto(entry(baseURL));
  await page.evaluate(holdDraftDatabaseOpen);
  await importTex(page, title);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'opening');
  await insert(page, edit);
  await page.evaluate(async () => {
    // Target the initial read even when the room marker shares its transaction.
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'updates' && this.transaction.mode === 'readonly' &&
          this.transaction.db.name.startsWith('strata-latex/')) {
        IDBObjectStore.prototype.getAll = getAll;
        throw new DOMException('Simulated database read failure', 'UnknownError');
      }
      return Reflect.apply(getAll, this, args);
    };
    await window.releaseDraftOpen();
  });
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'unavailable');
  expect(await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'))).toBeNull();
  const notice = page.getByRole('complementary', { name: 'Draft storage' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    notice.getByRole('button', { name: 'Download draft ZIP' }).click(),
  ]);
  const archive = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(archive.files[title + '.tex']).toContain(edit);
});

test('removes a fresh local project superseded during import', async ({ page, baseURL }) => {
  await page.goto(entry(baseURL));
  await importTex(page, 'Existing saved project');
  await expect(source(page)).toContainText('Existing saved project');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const original = await page.evaluate(() => 'strata-latex/' + sessionStorage.getItem('strata.latex.last.v1'));
  await page.evaluate(() => {
    const open = IDBFactory.prototype.open;
    let held;
    IDBFactory.prototype.open = function (...args) {
      const request = Reflect.apply(open, this, args);
      if (!args[0].startsWith('strata-latex/')) return request;
      if (held) {
        IDBFactory.prototype.open = open;
        held.dispatchEvent(new Event('success'));
      } else {
        request.addEventListener('success', (event) => {
          event.stopImmediatePropagation();
          held = request;
          window.supersededDraft = args[0];
        }, { once: true });
      }
      return request;
    };
  });
  await importTex(page, 'Superseded local project');
  await expect.poll(() => page.evaluate(() => window.supersededDraft)).toMatch(/^strata-latex\//u);
  const superseded = await page.evaluate(() => window.supersededDraft);
  expect(superseded).not.toBe(original);
  await importTex(page, 'Latest imported project');
  await expect(source(page)).toContainText('Latest imported project');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await expect.poll(() => page.evaluate(async ({ original, superseded }) => {
    const names = (await indexedDB.databases()).map(({ name }) => name);
    return [names.includes(original), names.includes(superseded)];
  }, { original, superseded })).toEqual([true, false]);
});

test('compacts a legacy draft with both tabs’ edits and retains its named version', async ({ page, context, baseURL }) => {
  const id = 'a'.repeat(48);
  const doc = new Y.Doc();
  putProject(doc, { title: 'Earlier local manuscript', main: 'main.tex', files: { 'main.tex': '% 000\nEarlier local manuscript.\n' } });
  const updates = [Array.from(Y.encodeStateAsUpdate(doc))];
  const version = { ...snapshot(doc), id: 'b'.repeat(48), name: 'Earlier version', time: 1, comments: [] };
  const main = projectMaps(doc).files.get('main.tex');
  for (let index = 1; index < 498; index++) {
    const vector = Y.encodeStateVector(doc);
    doc.transact(() => {
      main.delete(2, 3);
      main.insert(2, String(index).padStart(3, '0'));
    });
    updates.push(Array.from(Y.encodeStateAsUpdate(doc, vector)));
  }
  doc.destroy();
  const fixture = new URL('draft-storage-fixture.html', baseURL).href;
  await page.route(fixture, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Local draft storage fixture</title>' }));
  await page.goto(fixture);
  await page.evaluate(async ({ id, updates, version }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('strata-latex/' + id);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('updates', { autoIncrement: true });
        request.result.createObjectStore('custom');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(['updates', 'custom'], 'readwrite');
        const records = transaction.objectStore('updates');
        for (const update of updates) records.add(Uint8Array.from(update));
        transaction.objectStore('custom').put([version], 'versions');
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
    localStorage.setItem('strata.latex.projects.v1', JSON.stringify([{ id, title: version.title }]));
    localStorage.setItem('strata.latex.last.v1', id);
  }, { id, updates, version });

  const other = await context.newPage();
  await Promise.all([page.goto(entry(baseURL)), other.goto(entry(baseURL))]);
  for (const tab of [page, other]) await expect(source(tab)).toContainText('% 497');
  await insert(page, 'First window entry');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await insert(other, 'Second window entry');
  await expect(saveState(other)).toHaveAttribute('data-save-state', 'saved');
  await insert(page, 'Later first window entry');
  await expect.poll(async () => (await committedUpdates(page)).length).toBe(1);
  await expect(source(page)).toContainText('Second window entry');
  await other.reload();
  for (const marker of ['% 497', 'First window entry', 'Second window entry', 'Later first window entry']) {
    await expect(source(other)).toContainText(marker);
  }
  await (await localVersionsAction(other)).click();
  await expect(other.getByRole('dialog', { name: 'Local versions' }).getByRole('group', { name: 'Earlier version' })).toBeVisible();
});

test('rescues unsaved Chinese text offline without fetching a shared font', async ({ page, baseURL }) => {
  await probeDraftWrites(page);
  await openWithExample(page, entry(baseURL));
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  await button(page, 'New project').click();
  await page.getByRole('searchbox', { name: 'Search templates' }).fill('Chinese article');
  const option = page.getByRole('radio', { name: 'Chinese article', exact: true });
  await page.locator('.latex-template-card').filter({ has: option }).click();
  await button(page, 'Create project').click();
  await expect(source(page)).toContainText('在这里开始写作');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const record = { name: 'stations.fls', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 0, 13, 10]) };
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.latex-rail'), 'Add files').click()]);
  await picker.setFiles(record);
  await expect(button(page.locator('.latex-rail'), record.name)).toBeVisible();
  await button(page.locator('.latex-rail'), 'main.tex').click();
  await expect(source(page)).toContainText('在这里开始写作');
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const requested = [];
  page.on('request', request => requested.push(request.url()));
  await page.context().setOffline(true);
  try {
    await page.evaluate(() => window.draftWriteProbe.next.push('quota'));
    await insert(page, '离线样方记录');
    const notice = page.getByRole('complementary', { name: 'Draft storage' });
    await expect(notice.getByRole('alert')).toContainText('This ZIP excludes cloud attachments and shared fonts.');
    const local = button(notice, 'Download local files (ZIP)');
    const [file] = await Promise.all([page.waitForEvent('download'), local.click()]);
    expect(file.suggestedFilename()).toMatch(/\.local-files\.zip$/u);
    const data = await openProjectArchive(new File([await readFile(await file.path())], file.suggestedFilename()));
    expect(data.files[data.main]).toContain('离线样方记录');
    expect(Buffer.from(data.files[record.name])).toEqual(record.buffer);
    expect(data.files[data.main]).toContain('在这里开始写作');
    expect(data.engine).toBe('xelatex');
    expect(Object.keys(data.files).filter(path => /\.(?:otf|ttf)$/iu.test(path))).toEqual([]);
    expect(requested.filter(url => /\.(?:otf|ttf)(?:\?|$)/iu.test(url))).toEqual([]);
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'failed');
  } finally { await page.context().setOffline(false); }
  await button(page.locator('.latex-draft-notice'), 'Retry local save').click();
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  await page.reload();
  await expect(source(page)).toContainText('离线样方记录');
});

test('filters local drafts, deletes only confirmed rows and keeps another draft open after deleting the current one', async ({ page, baseURL }) => {
  const list = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const row = title => list.locator('.latex-project-list > div').filter({ has: button(page, title) });
  await page.goto(entry(baseURL));
  for (const title of ['Keep this draft', 'Study A', 'Study B']) {
    await importTex(page, title);
    await expect(source(page)).toContainText(title);
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
    const skip = page.locator('.latex-editor-tour-skip');
    if (await skip.isVisible()) await skip.click();
  }
  await button(page, 'Open project list').click();
  await expect(button(list, 'Study B')).toHaveAttribute('aria-current', 'true');
  await expect(button(list, 'Study A')).toContainText('≈');
  await list.getByRole('searchbox').fill('study');
  await expect(list.locator('.latex-project-row')).toHaveCount(2);
  await list.getByRole('combobox').selectOption('name');
  await expect(list.locator('.latex-project-row').first()).toHaveAccessibleName('Study A');
  for (const name of ['Study A', 'Study B']) await row(name).getByRole('checkbox').check();
  await button(list, 'Delete selected (2)').click();
  await expect(list.locator('.latex-delete-project')).toContainText('Study A');
  await button(list, 'Cancel').click();
  await expect(list.locator('.latex-project-row')).toHaveCount(2);
  await button(list, 'Delete selected (2)').click();
  await button(list, 'Delete selected').click();
  await expect(source(page)).toContainText('Keep this draft');
  await button(page, 'Open project list').click();
  await expect(list.locator('.latex-project-row')).toHaveCount(1);
  await expect(button(list, 'Keep this draft')).toHaveAttribute('aria-current', 'true');
  await page.reload();
  await expect(source(page)).toContainText('Keep this draft');
});

test('clears replaceable compiler assets while retaining projects and unrelated browser data', async ({ page, baseURL }) => {
  await page.goto(entry(baseURL));
  const title = 'Retained after removing compiler files';
  await importTex(page, title);
  await expect(source(page)).toContainText(title);
  await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
  const skip = page.locator('.latex-editor-tour-skip');
  if (await skip.isVisible()) await skip.click();
  await page.evaluate(async () => {
    for (const name of ['siglum-wasm-tl2026-v3', 'unrelated']) await caches.open(name);
    const root = await navigator.storage.getDirectory();
    const engine = await root.getDirectoryHandle('bundle-cache', { create: true });
    const packages = await engine.getDirectoryHandle('bundles', { create: true });
    for (const name of ['tl2026-r1-example.data', 'local.data']) await packages.getFileHandle(name, { create: true });
  });
  await page.getByRole('button', { name: 'Open project list', exact: true }).click();
  const list = page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  await list.getByText('Site storage', { exact: true }).click();
  const clear = list.getByRole('button', { name: 'Clear compiler cache', exact: true });
  await clear.click();
  await expect(list).toContainText('Your drafts will stay on this device');
  await clear.click();
  await expect(list.getByRole('status')).toHaveText('Done');
  expect(await page.evaluate(async () => {
    const engine = await (await navigator.storage.getDirectory()).getDirectoryHandle('bundle-cache');
    const packages = await engine.getDirectoryHandle('bundles');
    const files = [];
    for await (const key of packages.keys()) files.push(key);
    return [files, await caches.has('unrelated'), await caches.has('siglum-wasm-tl2026-v3')];
  })).toEqual([['local.data'], true, false]);
  await page.reload();
  await expect(source(page)).toContainText(title);
});
