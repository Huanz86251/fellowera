import { expect, test } from '@playwright/test';
import { sourceToolbarAction, quickStartTitle } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const completionKey = 'strata.latex.editor-tour.v1';
const draftKey = 'strata.latex.last.v1';
const firstMarker = 'UpperEstuaryMarker';
const secondMarker = 'LowerEstuaryMarker';
const manuscript = ['\\documentclass{article}', '\\begin{document}', firstMarker,
  '\\newpage', secondMarker, '\\end{document}', ''].join('\n');

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const tour = (page) => page.locator('[data-latex-editor-tour]');
const editor = (page) => page.locator('.latex-source .cm-content');
const currentDraft = (page) => page.evaluate((key) => sessionStorage.getItem(key) ?? localStorage.getItem(key), draftKey);
const completion = (page) => page.evaluate((key) => localStorage.getItem(key), completionKey);

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const accountOrigin = process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN ?
    new URL(process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN).origin : origin;
  await context.route(/^https?:\/\//, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === accountOrigin && request.method() === 'GET' && url.pathname === '/api/latex/auth/session' &&
        ['?include=account-profile', '?include=latex-onboarding-v1'].includes(url.search)) {
      return route.fulfill({ json: { signedIn: false }, headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
      } });
    }
    return url.origin === origin ? route.continue() : route.abort();
  });
});

async function createProject(page, { kind = 'sample', title } = {}) {
  const gallery = page.locator('dialog.latex-template-dialog');
  await expect(gallery).toBeVisible();
  await expect(tour(page)).toBeHidden();
  await gallery.locator('.latex-template-card').filter({ has: page.locator(`input[value="${kind}"]`) }).click();
  if (title) await gallery.getByRole('textbox', { name: 'Project name (optional)', exact: true }).fill(title);
  await gallery.locator('button[type="submit"]').click();
  await expect(gallery).toBeHidden();
  await expect(editor(page)).toBeVisible();
}

async function next(page, label = 'Next') {
  await button(tour(page), label).press('Enter');
}

async function verifyAnchor(page, name, anchor, target) {
  const guide = tour(page);
  await expect(guide).toHaveAttribute('data-tour-step', name);
  await expect(guide).toHaveAttribute('data-tour-anchor', anchor);
  await verifyHighlight(page, anchor, target);
}

async function verifyHighlight(page, anchor, target) {
  const highlight = page.locator(`[data-latex-tour-highlight][data-tour-target="${anchor}"]`);
  await expect(target).toBeInViewport();
  await expect(highlight).toBeVisible();
  await expect.poll(async () => {
    const [live, marked] = await Promise.all([target.boundingBox(), highlight.boundingBox()]);
    if (!live || !marked) return false;
    const overlap = (axis, length) => Math.min(live[axis] + live[length], marked[axis] + marked[length]) - Math.max(live[axis], marked[axis]);
    return overlap('x', 'width') > Math.min(live.width, marked.width) / 2 &&
      overlap('y', 'height') > Math.min(live.height, marked.height) / 2;
  }).toBe(true);
}

async function startManualTour(page, labels = { help: 'Help', gettingStarted: 'Getting started', start: 'Start tour' }) {
  const helpButton = button(page.locator('.latex-topbar'), labels.help);
  await helpButton.press('Enter');
  const help = page.locator('dialog.latex-help-drawer');
  const item = button(help, labels.gettingStarted);
  await item.press('Enter');
  const tips = page.getByRole('dialog', { name: labels.gettingStarted, exact: true });
  const start = button(tips, labels.start);
  await start.press('Enter');
  await expect(tour(page)).toHaveAttribute('data-tour-step', 'source');
  return { tips, start, help, helpButton, item };
}

test('walks the first editor tour with real compile and SyncTeX, then remembers completion', async ({ page, baseURL }, info) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.h4CompileCount = 0;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.isTourCompiler = /\/strata-compiler-v\d+\.js$/u.test(new URL(url, location.href).pathname);
      }
      postMessage(message, ...args) {
        if (this.isTourCompiler && message?.type === 'compile') window.h4CompileCount++;
        return super.postMessage(message, ...args);
      }
    };
  });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await createProject(page);
  const guide = tour(page);
  const compile = button(page, 'Compile');
  const sync = page.locator('.latex-split-sync');
  const splitter = page.getByRole('separator', { name: 'Resize source and PDF', exact: true });

  await verifyAnchor(page, 'source', 'source', page.locator('.latex-source .cm-editor'));
  await expect(guide).toHaveAccessibleName('Getting started');
  await expect(guide).toContainText('Step 1 of 4');
  await expect(button(guide, 'Skip')).toBeVisible();
  await editor(page).press('Control+a');
  await page.keyboard.insertText(manuscript);
  await expect(editor(page)).toContainText(secondMarker);
  await expect(page.locator('[data-status-item="sync"]')).toHaveAttribute('data-save-state', 'saved');
  const sourceLines = await editor(page).locator('.cm-line').allTextContents();
  const projectId = await currentDraft(page);
  expect(projectId).toBeTruthy();

  await next(page);
  await verifyAnchor(page, 'compile', 'compile', compile);
  await expect(guide).toContainText('Step 2 of 4');
  await expect(guide).toContainText('Ctrl+Enter');
  await expect(button(guide, 'Skip')).toBeVisible();
  await next(page);
  await verifyAnchor(page, 'sync', 'sync', sync);
  await verifyHighlight(page, 'preview', page.locator('.latex-preview-tools-desktop'));
  await expect(guide).toContainText('Step 3 of 4');
  await expect(button(guide, 'Skip')).toBeVisible();
  await expect(button(guide, 'Next')).toBeEnabled();
  await expect(button(sync, 'Show in PDF')).toBeDisabled();
  expect(await page.evaluate(() => window.h4CompileCount)).toBe(0);
  expect(await completion(page)).toBeNull();

  await button(guide, 'Back').press('Enter');
  await verifyAnchor(page, 'compile', 'compile', compile);
  await compile.click();
  const paper = page.locator('.latex-paper[data-active="true"]');
  await expect(paper.locator('.textLayer')).toContainText(firstMarker, { timeout: 65_000 });
  await expect(compile).toBeEnabled();
  expect(await page.evaluate(() => window.h4CompileCount)).toBe(1);
  await next(page);
  await verifyAnchor(page, 'sync', 'sync', sync);

  const firstLine = editor(page).locator('.cm-line').filter({ hasText: firstMarker });
  const secondLine = editor(page).locator('.cm-line').filter({ hasText: secondMarker });
  await expect(paper).toHaveAttribute('data-page', '1');
  await secondLine.click();
  await button(sync, 'Show in PDF').click();
  await expect(paper).toHaveAttribute('data-page', '2');
  await expect(paper.locator('.latex-pdf-highlight').first()).toBeVisible();
  await firstLine.click();
  await expect(editor(page).locator('.cm-activeLine')).toHaveText(firstMarker);
  const toSource = button(sync, 'Select in PDF to show in source');
  await toSource.click();
  await expect(toSource).toHaveAttribute('aria-pressed', 'true');
  const printed = paper.locator('.textLayer').getByText(secondMarker, { exact: true });
  await printed.click();
  await expect(editor(page).locator('.cm-activeLine')).toHaveText(secondMarker);
  await expect(page.locator('[data-status-item="position"]')).toHaveAccessibleName(/Ln 5, Col \d+/u);
  await page.screenshot({ path: info.outputPath('desktop-synctex-tour.png') });

  await next(page);
  await verifyAnchor(page, 'layout', 'layout', splitter);
  await expect(guide).toContainText('Step 4 of 4');
  await expect(button(guide, 'Skip')).toBeVisible();
  const view = page.locator('.latex-view-menu');
  await verifyHighlight(page, 'view', view.locator(':scope > summary'));
  const minimum = await splitter.getAttribute('aria-valuemin');
  await splitter.press('Home');
  await expect(splitter).toHaveAttribute('aria-valuenow', minimum);
  await view.locator(':scope > summary').press('Enter');
  await expect(view).toHaveAttribute('open', '');
  await view.locator(':scope > summary').press('Enter');
  await expect(view).not.toHaveAttribute('open');
  expect(await completion(page)).toBeNull();
  await button(guide, 'Finish').press('Enter');
  await expect(guide).toBeHidden();
  expect(await completion(page)).toBe('complete');

  await page.reload();
  await expect(editor(page)).toContainText(secondMarker);
  expect(await editor(page).locator('.cm-line').allTextContents()).toEqual(sourceLines);
  expect(await currentDraft(page)).toBe(projectId);
  await expect(guide).toBeHidden();
  await button(page, 'Open project list').click();
  await button(page.getByRole('dialog', { name: 'LaTeX projects', exact: true }), 'New project').click();
  await createProject(page, { kind: 'blank', title: 'Second ordinary project' });
  await expect(button(page, 'Open project list')).toContainText('Second ordinary project');
  expect(await currentDraft(page)).not.toBe(projectId);
  expect(await completion(page)).toBe('complete');
  await expect(guide).toBeHidden();
});

test.describe('narrow visitor with touch', () => {
  test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });

  test('keeps all Arabic tour steps reachable at 320 and 390 pixels and replays after Skip', async ({ page, baseURL }, info) => {
    const labels = { help: 'مساعدة', gettingStarted: 'بدء الاستخدام', start: 'ابدأ الجولة', next: 'التالي', skip: 'تخطٍّ' };
    await page.goto(new URL('latex/?lang=ar', baseURL).href);
    await createProject(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    expect(await editor(page).evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
    const guide = tour(page);
    const tabs = page.locator('.latex-mobile-tabs');
    const steps = [
      ['source', 'source', page.locator('.latex-source .cm-editor')],
      ['compile', 'compile', button(page, 'تجميع')],
      ['sync', 'pdf-tab', button(tabs, 'المعاينة')],
      ['layout', 'pane-tabs', tabs],
    ];
    for (const [step, anchor, target] of steps) {
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: width === 320 ? 568 : 780 });
        await verifyAnchor(page, step, anchor, target);
        await expect(button(guide, labels.skip)).toBeInViewport();
        const geometry = await guide.evaluate((element) => {
          const { left, top, right, bottom } = element.getBoundingClientRect();
          return { left, top, right, bottom, width: innerWidth, height: innerHeight,
            documentWidth: document.documentElement.scrollWidth, direction: getComputedStyle(element).direction };
        });
        expect(geometry).toMatchObject({ width, documentWidth: width, direction: 'rtl' });
        expect(geometry.left).toBeGreaterThanOrEqual(0);
        expect(geometry.top).toBeGreaterThanOrEqual(0);
        expect(geometry.right).toBeLessThanOrEqual(width);
        expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);
        if (step === 'sync') await page.screenshot({ path: info.outputPath(`arabic-tour-${width}.png`) });
      }
      if (step !== 'layout') await button(guide, labels.next).tap();
    }

    const projectId = await currentDraft(page);
    await button(guide, labels.skip).tap();
    await expect(guide).toBeHidden();
    expect(await completion(page)).toBe('complete');
    await page.reload();
    await expect(editor(page)).toContainText(quickStartTitle);
    expect(await currentDraft(page)).toBe(projectId);
    await expect(guide).toBeHidden();

    const { tips, start, help, helpButton, item } = await startManualTour(page, labels);
    await expect(button(guide, labels.next)).toBeFocused();
    await next(page, labels.next);
    await expect(guide).toHaveAttribute('data-tour-step', 'compile');
    await page.keyboard.press('Escape');
    await expect(guide).toBeHidden();
    await expect(start).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tips).toBeHidden();
    await expect(item).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await expect(helpButton).toBeFocused();
    expect(await completion(page)).toBe('complete');
  });
});

test('keeps the first tour step clear of the editable lines while typing and resizing', async ({ page, baseURL }, info) => {
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await createProject(page);
  const guide = tour(page);
  const source = editor(page);
  await expect(guide).toHaveAttribute('data-tour-step', 'source');
  await source.press('Control+a');
  await page.keyboard.insertText(manuscript);
  for (const [width, height] of [[1440, 900], [1024, 720]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => guide.evaluate(card => {
      const text = document.querySelector('.latex-source .cm-editor').getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      return text.height > 0 && bounds.top >= text.bottom - 1 && bounds.bottom <= innerHeight;
    })).toBe(true);
    await source.locator('.cm-line').filter({ hasText: firstMarker }).click();
    await expect(source).toBeFocused();
    await source.press('End');
    await page.keyboard.insertText(' ' + width);
    await expect(guide).toBeVisible();
  }
  await expect(source).toContainText(firstMarker + ' 1440 1024');
  await page.screenshot({ path: info.outputPath('tour-beside-manuscript.png') });
  await next(page);
  await expect(button(guide, 'Next')).toBeFocused();
  await button(guide, 'Back').press('Enter');
  await expect(guide).toHaveAttribute('data-tour-step', 'source');
  await expect(button(guide, 'Next')).toBeFocused();
  await source.press('Escape');
  await expect(guide).toBeHidden();
  await expect(source).toContainText(firstMarker + ' 1440 1024');
  expect(await completion(page)).toBeNull();
});

test('lets a first-time local author move straight from guidance into review without completing the tour', async ({ page, baseURL }) => {
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await createProject(page);
  await expect(tour(page)).toBeVisible();
  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  await expect(page.getByRole('dialog', { name: 'Review comments', exact: true })).toBeVisible();
  await expect(tour(page)).toHaveCount(0);
  expect(await completion(page)).toBeNull();
});

test('dismisses the tour with storage denied and keeps the active source editable', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage is blocked for this page.', 'SecurityError'); },
    });
  });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  expect(await page.evaluate(() => {
    try { window.localStorage.getItem('strata.latex.editor-tour.v1'); }
    catch (error) { return error.name === 'SecurityError'; }
    return false;
  })).toBe(true);
  await createProject(page);
  const guide = tour(page);
  await expect(guide).toHaveAttribute('data-tour-step', 'source');
  await editor(page).press('Control+Home');
  await editor(page).press('ArrowRight');
  const position = page.locator('[data-status-item="position"]');
  await expect(position).toHaveAccessibleName('Ln 1, Col 2');
  await editor(page).press('Escape');
  await expect(guide).toBeHidden();
  await expect(editor(page)).toBeFocused();
  await expect(position).toHaveAccessibleName('Ln 1, Col 2');
  await editor(page).press('Home');
  await page.keyboard.insertText('% This draft remains editable.\n');
  await expect(editor(page)).toContainText('This draft remains editable.');

  const { start } = await startManualTour(page);
  await button(guide, 'Skip').press('Enter');
  await expect(guide).toBeHidden();
  await expect(start).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toContainText('This draft remains editable.');
});
