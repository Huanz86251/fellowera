import { expect, test } from '@playwright/test';
import { chooseWorkbenchLayout, openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const order = ['Choose language', 'Command palette', 'Keyboard shortcuts', 'Getting started', 'LaTeX MCP guide', 'LaTeX quick reference', 'New features',
  'Report a problem', 'Support', 'Open site recovery', 'Privacy Policy', 'About FellowEra'];

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:\/\//, (route) => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
});

function helpEntries(help) {
  return help.locator('[data-latex-help-item]');
}

async function closeEntry(page, dialog, item) {
  const focusedHint = dialog.locator('[data-action-tooltip-active="true"]:focus');
  if (await focusedHint.count()) {
    await page.keyboard.press('Escape');
    await expect(focusedHint).toHaveCount(0);
    await expect(dialog).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(item).toBeFocused();
}

async function recordDraftWrites(page) {
  await page.addInitScript(() => {
    let writes = 0;
    window.h1DraftWrites = () => writes;
    for (const method of ['add', 'put', 'delete', 'clear']) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name === 'updates' && this.transaction.db.name.startsWith('strata-latex/')) writes++;
        return original.apply(this, args);
      };
    }
  });
}

test('finds Help entries by their displayed titles and restores the query after reading a guide', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await page.locator('.latex-topbar .latex-help-trigger').press('Enter');
  const help = page.locator('dialog.latex-help-drawer');
  const input = help.getByRole('combobox');
  const selected = help.getByRole('option', { selected: true });
  for (const title of order.slice(1)) {
    await input.fill(title);
    await expect(selected).toHaveAccessibleName(title);
    await expect(input).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));
  }
  await input.fill('Getting started');
  await input.press('Enter');
  const guide = page.getByRole('dialog', { name: 'Getting started', exact: true });
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('link', { name: 'Supported LaTeX packages' })).toHaveAttribute('href', /latex-package-compatibility\.html$/);
  await closeEntry(page, guide, input);
  await expect(input).toHaveValue('Getting started');
  await input.fill('>Getting started');
  await expect(help.getByRole('option', { name: 'Getting started', exact: true })).toHaveCount(0);
  await input.fill('main.tex');
  await expect(selected).toHaveAccessibleName('main.tex');
});

test('opens the ordered workbench help and uses the real finder with files and source hidden', async ({ page, context, baseURL }, info) => {
  const entry = new URL('latex/?lang=en', baseURL);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: entry.origin });
  await recordDraftWrites(page);
  await openWithExample(page, entry.href);
  const browserWrites = [];
  page.on('request', (request) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) browserWrites.push(request.method());
  });

  const editor = page.locator('.cm-content');
  const marker = '% Draft stays open while browsing Help';
  const beforeEditWrites = await page.evaluate(() => window.h1DraftWrites());
  await editor.press('Control+Home');
  await page.keyboard.insertText(marker + '\n');
  await expect(editor).toContainText(marker);
  await expect.poll(() => page.evaluate(() => window.h1DraftWrites())).toBeGreaterThan(beforeEditWrites);
  await expect(page.locator('[data-status-item="sync"]')).toHaveAttribute('data-save-state', 'saved');
  const initialWrites = await page.evaluate(() => window.h1DraftWrites());
  const before = await editor.locator('.cm-line').allTextContents();

  await chooseWorkbenchLayout(page, 'Show project sidebar');
  await chooseWorkbenchLayout(page, 'Preview only');
  await expect(page.locator('.latex-rail')).toBeHidden();
  await expect(editor).toBeHidden();
  const launcher = page.locator('.latex-topbar').getByRole('button', { name: 'Help', exact: true });
  const help = page.getByRole('dialog', { name: 'Help', exact: true });
  await launcher.press('Enter');
  const search = help.getByRole('combobox', { name: 'Search tools', exact: true });
  await expect(search).toBeFocused();
  const expectedOrder = await page.locator('#root[data-latex-public][data-language="en"]').count()
    ? order.toSpliced(4, 0, 'LaTeX editor guide') : order;
  await expect(helpEntries(help)).toHaveText(expectedOrder);
  await help.screenshot({ path: info.outputPath('desktop-preview-help.png') });

  const languagePicker = help.locator('.latex-help-language');
  const languageTrigger = languagePicker.locator('summary');
  await languageTrigger.press('Enter');
  const english = languagePicker.getByRole('button', { name: 'English', exact: true });
  await expect(english).toHaveAttribute('aria-current', 'true');
  await english.focus();
  await page.keyboard.press('Escape');
  await expect(languagePicker).not.toHaveAttribute('open');
  await expect(languageTrigger).toBeFocused();
  await expect(help).toBeVisible();

  await search.fill('main.tex');
  await expect(help.getByRole('option', { name: 'main.tex', exact: true })).toBeVisible();
  await expect(helpEntries(help).first()).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Search tools', exact: true })).toHaveCount(1);
  await search.fill('');
  await expect(helpEntries(help)).toHaveText(expectedOrder);
  await expect(search).toBeFocused();

  const paletteItem = help.getByRole('button', { name: 'Command palette', exact: true });
  await paletteItem.press('Enter');
  const palette = page.getByRole('dialog', { name: 'Find LaTeX tools', exact: true });
  const paletteSearch = palette.getByRole('combobox', { name: 'Search tools', exact: true });
  await expect(paletteSearch).toBeFocused();
  await paletteSearch.fill('main.tex');
  await expect(palette.getByRole('option', { name: 'main.tex', exact: true })).toBeVisible();
  await closeEntry(page, palette, paletteItem);

  const tourItem = help.getByRole('button', { name: 'Getting started', exact: true });
  const tour = page.getByRole('dialog', { name: 'Getting started', exact: true });
  await tourItem.press('Enter');
  await expect(tour).toContainText('Source and preview share Undo');
  await expect(tour).toContainText('Double-click the PDF to jump to its source.');
  await closeEntry(page, tour, tourItem);

  const referenceItem = help.getByRole('button', { name: 'LaTeX quick reference', exact: true });
  const reference = page.getByRole('dialog', { name: 'LaTeX quick reference', exact: true });
  await referenceItem.press('Enter');
  const mathSearch = reference.getByRole('searchbox', { name: 'Search symbols and equations', exact: true });
  await expect(mathSearch).toBeFocused();
  await mathSearch.fill('fraction');
  await mathSearch.press('ArrowDown');
  const fraction = reference.getByRole('button', { name: 'Fraction', exact: true });
  await expect(fraction).toBeFocused();
  await fraction.press('Enter');
  const example = reference.getByRole('region', { name: 'Fraction LaTeX source', exact: true });
  await expect(example.locator('pre code')).toHaveText('\\frac{a}{b}');
  await example.getByRole('button', { name: 'Copy source', exact: true }).press('Enter');
  await expect(example.getByRole('status')).toContainText('LaTeX source copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('\\frac{a}{b}');
  await expect(reference.getByRole('button', { name: 'Fill Fraction parameters', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(fraction).toBeFocused();
  await closeEntry(page, reference, referenceItem);

  const changesItem = help.getByRole('button', { name: 'New features', exact: true });
  const changes = page.getByRole('dialog', { name: 'New features', exact: true });
  await changesItem.press('Enter');
  await expect(changes.locator('dt')).toHaveText(['Project files and folders', 'Find labels and equations', 'Share a project for review']);
  await closeEntry(page, changes, changesItem);

  const recovery = new URL(await help.getByRole('link', { name: 'Open site recovery', exact: true }).getAttribute('href'), entry);
  expect(recovery.pathname).toBe('/site-recovery.html');
  expect(recovery.searchParams.get('from')).toBe('latex');
  expect(recovery.searchParams.get('lang')).toMatch(/^en(?:-US)?$/u);
  await expect(help.getByRole('link', { name: 'LaTeX MCP guide', exact: true }))
    .toHaveAttribute('href', new URL('../latex-mcp/#connect', entry).href);
  const support = help.getByRole('link', { name: 'Support', exact: true });
  expect(new URL(await support.getAttribute('href'), entry).pathname).toBe('/support/');
  const privacy = new URL(await help.getByRole('link', { name: 'Privacy Policy', exact: true }).getAttribute('href'), entry);
  expect(privacy.pathname).toBe('/privacy/');
  const aboutItem = help.getByRole('button', { name: 'About FellowEra', exact: true });
  const about = page.getByRole('dialog', { name: 'About FellowEra', exact: true });
  await aboutItem.press('Enter');
  const build = about.locator('[data-latex-about-build]');
  await expect(build).toBeVisible();
  const version = await build.getAttribute('data-latex-about-build');
  const resources = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname));
  if (version === 'development') {
    await expect(build).toHaveText('Development build');
    expect(resources).toContain('/src/latex/problemReport.js');
  } else {
    expect(version).toMatch(/^[A-Za-z0-9_-]{1,72}-[A-Za-z0-9_-]{8}$/u);
    await expect(build).toHaveText('Version ' + version);
    expect(resources).toContain('/assets/' + version + '.js');
  }
  await closeEntry(page, about, aboutItem);
  await closeEntry(page, help, launcher);

  await chooseWorkbenchLayout(page, 'Side by side');
  await expect(editor).toBeVisible();
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(before);
  expect(await page.evaluate(() => window.h1DraftWrites())).toBe(initialWrites);
  expect(browserWrites).toEqual([]);
});

for (const width of [390, 320]) test(`keeps every Help action reachable in the ${width}px Arabic preview`, async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width, height: width === 320 ? 640 : 843 });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const previewTab = page.locator('.latex-mobile-tabs').getByRole('button', { name: 'المعاينة', exact: true });
  await previewTab.click();
  await expect(page.locator('.latex-shell')).toHaveAttribute('data-tab', 'pdf');
  await expect(page.locator('.latex-rail')).toBeHidden();
  const launcher = page.locator('.latex-topbar').getByRole('button', { name: 'مساعدة', exact: true });
  const help = page.getByRole('dialog', { name: 'مساعدة', exact: true });
  await expect(launcher).toBeInViewport();
  await launcher.press('Enter');
  const search = help.getByRole('combobox');
  await expect(search).toBeFocused();
  const actions = helpEntries(help);
  await expect(actions).toHaveCount(order.length);
  const bounds = await help.evaluate((dialog) => {
    const { left, right } = dialog.getBoundingClientRect();
    return { left, right, width: window.innerWidth, documentWidth: document.documentElement.scrollWidth,
      direction: getComputedStyle(dialog).direction };
  });
  expect(bounds).toMatchObject({ direction: 'rtl', width, documentWidth: width });
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(width);
  await help.screenshot({ path: info.outputPath(`arabic-help-${width}.png`) });
  for (const action of await actions.all()) {
    await page.keyboard.press('Tab');
    await expect(action).toBeFocused();
  }

  const aboutItem = actions.last();
  await expect(aboutItem).toBeInViewport();
  await page.keyboard.press('Enter');
  const about = page.getByRole('dialog').filter({ has: page.locator('[data-latex-about-build]') });
  await expect(about).toBeVisible();
  await closeEntry(page, about, aboutItem);
  await closeEntry(page, help, launcher);
  await expect(page.locator('.latex-shell')).toHaveAttribute('data-tab', 'pdf');
});

test('keeps every File action visible on desktop and scrollable in a short window', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithExample(page, new URL('latex/?lang=de', baseURL).href);
  const header = page.locator('.latex-topbar');
  const file = header.locator('.latex-export-menu');
  const controls = header.locator('.latex-project-title, .latex-workbench-menu > summary, .latex-workbench-help, .latex-tool-trigger, .latex-run-action > button');
  await expect(file.locator('summary')).toBeVisible();
  const heights = await controls.evaluateAll(nodes => nodes.filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(5);
  expect([...new Set(heights)]).toEqual([36]);
  await file.locator('summary').press('Enter');
  const popup = file.locator('.latex-menu-pop');
  await expect(popup).toBeVisible();
  await expect(file.getByRole('button').last()).toBeInViewport({ ratio: 1 });
  expect(await popup.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1440, height: 340 });
  await expect(popup).toBeInViewport({ ratio: 1 });
  await file.getByRole('button').last().scrollIntoViewIfNeeded();
  await expect(file.getByRole('button').last()).toBeInViewport({ ratio: 1 });
});

test('dismisses shared Undo guidance without losing PDF history actions or the local draft', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const bar = page.locator('.latex-pdf-edit-bar');
  const more = page.locator('.latex-preview-more > summary');
  const append = async text => {
    await editor.press('Control+End');
    await page.keyboard.insertText('\n% ' + text);
    await expect(editor).toContainText(text);
  };
  const stage = page.locator('.latex-stage');
  const before = await stage.boundingBox();
  await append('First local edit');
  await expect(page.getByRole('button', { name: 'Undo PDF edit', exact: true })).toBeEnabled();
  expect(await stage.boundingBox()).toEqual(before);
  await more.press('Enter');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('Source and preview share Undo');
  await bar.getByRole('button', { name: 'Got it' }).press('Enter');
  await expect(more).toBeFocused();
  await expect(bar).toBeHidden();
  await more.press('Enter');
  await page.getByRole('button', { name: 'Undo PDF edit', exact: true }).press('Enter');
  await expect(editor).not.toContainText('First local edit');
  await more.press('Enter');
  await page.getByRole('button', { name: 'Redo PDF edit', exact: true }).press('Enter');
  await expect(editor).toContainText('First local edit');
  await expect(bar).toBeHidden();
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
  await page.reload();
  await editor.press('Control+End');
  await expect(editor).toContainText('First local edit');
  await append('Second local edit');
  await expect(bar).toBeHidden();
  await more.press('Enter');
  await expect(page.getByRole('button', { name: 'Undo PDF edit', exact: true })).toBeEnabled();
});

test('keeps the Arabic File menu in front of the source and PDF navigation controls', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  await page.locator('.latex-export-menu > summary').click();
  const popup = page.locator('.latex-export-menu > .latex-menu-pop');
  await expect(popup).toBeVisible();
  const covered = await popup.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const hits = [];
    for (let y = rect.top + 9; y < rect.bottom - 8; y += 8) {
      for (let x = rect.left + 9; x < rect.right - 8; x += 8) {
        const hit = document.elementFromPoint(x, y);
        if (!node.contains(hit)) hits.push(hit?.closest('button')?.getAttribute('aria-label') ?? hit?.tagName);
      }
    }
    return [...new Set(hits)];
  });
  expect(covered).toEqual([]);
});
