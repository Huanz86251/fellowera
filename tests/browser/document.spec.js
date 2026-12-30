import { expectCandidateKeys } from './composition-keys.js';
import { documentStorage } from './document-storage.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { maxDiagramLabel, maxDiagramObjects } from '../../src/diagram/model.js';
import { openDrawingFile } from '../../src/diagram/project-file.js';
import { Workbook } from '../../src/spreadsheet/book.js';

const diagram = (page) => page.getByRole('region', { name: 'Pannable tree diagram' });
const card = (page, label) => page.locator('[data-node-label=' + JSON.stringify(label) + ']');
const rail = (page) => page.getByRole('complementary', { name: 'File navigation' });

async function open(page, en = true) {
  await page.goto(en ? './?lang=en' : './zh.html');
  await expect(page.locator('.tree-canvas')).toHaveCount(0);
  await example(page, en ? 'Weekend plans' : '周末路线');
  await expect(page.getByRole('heading', { name: en ? 'weekend-plans' : '周末路线' })).toBeVisible();
  await page.getByRole('button', { name: en ? 'Tree diagram' : '树状图', exact: true }).click();
  await expect(page.locator('.tree-canvas')).toBeVisible();
}

async function file(page, name, contents) {
  const input = page.getByLabel('Choose a local file');
  await input.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(contents) });
  await expect(page.getByRole('heading', { name: name.replace(/\.[^.]+$/, ''), exact: true })).toBeVisible();
  await mode(page, 'Tree diagram');
}

async function mode(page, text) {
  if (text === 'Add a record') {
    await page.locator('.reader-workflows').getByRole('button', { name: 'More', exact: true }).click();
    await page.locator('.reader-dropdown').getByRole('button', { name: new RegExp('^' + text) }).click();
  } else {
    await page.getByRole('button', { name: text, exact: true }).click();
  }
}

async function example(page, name) {
  await page.locator('.sample-options summary').click();
  await page.locator('.example-menu').getByRole('button', { name: new RegExp(name) }).click();
}

async function download(page) {
  const [event] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download copy', exact: true }).click()]);
  return readFile(await event.path(), 'utf8');
}

test('copies the visible JSON tree into an independently editable drawing that reopens by project ID', async ({ context, page }, testInfo) => {
  await page.goto('./?lang=en');
  const source = { trip: { title: 'Before', region: 'Aster Ridge' }, hidden: { secret: 'Unexpanded value' }, count: 3 };
  await file(page, 'tree-draft.json', JSON.stringify(source));
  const trip = card(page, 'trip').locator('.node-fold');
  if (await trip.getAttribute('aria-expanded') === 'false') await trip.click();
  const title = card(page, 'title');
  async function changeSource(value) {
    await title.locator('.node-body').click();
    await page.getByRole('complementary', { name: 'Selected content' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('textbox', { name: 'Text value' }).fill(value);
    await page.getByRole('button', { name: 'Apply edit' }).click();
    await expect(title).toContainText(value);
    await page.getByRole('button', { name: 'Close details', exact: true }).click();
  }
  await changeSource('Draft');
  await page.getByRole('button', { name: 'Arrange left to right', exact: true }).click();
  await expect(page.locator('.tree-connections path')).toHaveCount(5);
  const launch = page.getByRole('button', { name: 'Continue editing in Diagram Studio', exact: true });
  async function copyTree() {
    const [drawing] = await Promise.all([context.waitForEvent('page'), launch.click()]);
    await expect(drawing).toHaveURL(/\/diagram-editor-en\.html\?tool=diagram&project=[0-9a-f]{32}$/);
    await expect(drawing.locator('g[data-figure-kind="shape"]')).toHaveCount(6);
    await expect(drawing.locator('g[data-figure-kind="edge"]')).toHaveCount(5);
    await expect(drawing.locator('.diagram-save-status')).toHaveText('Saved on this device');
    return drawing;
  }
  async function readDrawing(drawing, artifact) {
    const [saved] = await Promise.all([drawing.waitForEvent('download'), drawing.getByRole('button', { name: 'Save editable file' }).click()]);
    if (process.env.STRATA_SAVE_EVIDENCE) await saved.saveAs(testInfo.outputPath(artifact));
    const result = await openDrawingFile(new File([await readFile(await saved.path())], saved.suggestedFilename()));
    expect(result.entries).toHaveLength(1);
    return result.entries[0].pages[0].objects;
  }
  const first = await copyTree();
  const firstUrl = first.url();
  expect(await first.evaluate(() => window.opener)).toBe(null);
  const original = await readDrawing(first, 'first-copy.strata-diagram');
  expect(original.find(({ id }) => id === 3).label).toBe('title\nDraft');
  expect(original.some(({ label }) => label?.includes('Unexpanded value'))).toBe(false);
  expect(original.find(({ id }) => id === 8)).toMatchObject({ from: { port: { id: 2, side: 'right' } }, to: { port: { id: 3, side: 'left' } } });

  const inspector = first.getByRole('complementary', { name: 'Style and layout' });
  async function changeLabel(id, value) {
    await inspector.getByLabel('Select an item').selectOption(String(id));
    await inspector.getByRole('button', { name: 'Edit label', exact: true }).click();
    await first.getByRole('textbox', { name: 'Label text' }).fill(value);
    await first.getByRole('button', { name: 'Apply label', exact: true }).click();
    await expect(first.locator('g[data-figure-id="' + id + '"]')).toContainText(value);
  }
  await changeLabel(3, 'Drawing text');
  await changeLabel(8, 'Checked');
  const canvas = first.locator('.diagram-canvas');
  const box = await canvas.locator('[data-object="8"][data-handle="to"]').boundingBox();
  const { x, y, width, height } = original.find(({ id }) => id === 3);
  const end = await canvas.evaluate((svg, point) => {
    const moved = new DOMPoint(...point).matrixTransform(svg.getScreenCTM());
    return [moved.x, moved.y];
  }, [x + width / 2, y + height]);
  await first.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await first.mouse.down();
  await first.mouse.move(...end, { steps: 12 });
  await first.mouse.up();
  await expect(first.locator('.diagram-save-status')).toHaveText('Saved on this device');
  await expect(title).toContainText('Draft');
  await changeSource('Later');
  const second = await copyTree();
  expect(second.url()).not.toBe(firstUrl);
  expect((await readDrawing(second, 'second-copy.strata-diagram')).find(({ id }) => id === 3).label).toBe('title\nLater');
  await first.close();

  const reopened = await context.newPage();
  await reopened.goto(firstUrl);
  await expect(reopened.locator('g[data-figure-id="3"]')).toContainText('Drawing text');
  await expect(reopened.locator('g[data-figure-id="8"]')).toContainText('Checked');
  const restored = await readDrawing(reopened, 'reopened-first-copy.strata-diagram');
  expect(restored.find(({ id }) => id === 3).label).toBe('Drawing text');
  expect(restored.find(({ id }) => id === 8)).toMatchObject({ label: 'Checked', from: { port: { id: 2, side: 'right' } }, to: { port: { id: 3, side: 'bottom' } } });
  await expect(page.getByRole('heading', { name: 'tree-draft', exact: true })).toBeVisible();
  const downloadedSource = await download(page);
  expect(JSON.parse(downloadedSource)).toEqual({ ...source, trip: { ...source.trip, title: 'Later' } });
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('source-document.json'), downloadedSource);

  const missing = new URL(firstUrl);
  missing.searchParams.set('project', '00000000000000000000000000000000');
  await reopened.goto(missing.href);
  await expect(reopened.getByRole('heading', { name: 'Local projects' })).toBeVisible();
  await expect(reopened.getByRole('alert')).toContainText('This local drawing is unavailable.');
  await expect(reopened.locator('g[data-figure-id]')).toHaveCount(0);
});

test('keeps complete characters in a downloaded JSON tree name and its labels', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto('./?lang=en');
  const stem = 'Trip-'.repeat(17) + 'West';
  const label = '🇨🇦'.repeat(20);
  const detail = '🧑🏽‍🔧'.repeat(12);
  await file(page, stem + '🧑🏽‍🔧.json', JSON.stringify({ [label]: detail }));
  await expect(card(page, label)).toBeVisible();
  await page.evaluate(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText;
    window.treeLabels = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.treeLabels.push(text);
      return draw.call(this, text, ...args);
    };
  });
  const [png] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download visible diagram as PNG', exact: true }).click()]);
  expect(png.suggestedFilename()).toBe(stem + '-tree.png');
  const labels = await page.evaluate(() => window.treeLabels);
  for (const group of ['🇨🇦', '🧑🏽‍🔧']) {
    const rendered = labels.find(line => line.startsWith(Array.from(group)[0]));
    expect(rendered).toMatch(new RegExp('^(?:' + group + ')+…$', 'u'));
  }
  const bytes = await readFile(await png.path());
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('journey-tree.png'), bytes);
});

test('keeps the narrow JSON tree and its PNG when a visible label cannot fit an editable drawing', async ({ context, page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('./?lang=en');
  const source = { ['x'.repeat(maxDiagramLabel - 'still here'.length)]: 'still here' };
  await file(page, 'wide-text.json', JSON.stringify(source));
  const launch = page.getByRole('button', { name: 'Continue editing in Diagram Studio', exact: true });
  await launch.click();
  await expect(page.getByRole('alert')).toContainText('A visible node has too much text for a drawing label.');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('label-limit.png') });
  await expect.poll(() => context.pages().length).toBe(1);
  const [png] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download visible diagram as PNG', exact: true }).click()]);
  expect((await readFile(await png.path())).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(JSON.parse(await download(page))).toEqual(source);
});

test('reports the native drawing capacity for a deeply expanded JSON tree', async ({ context, page }, testInfo) => {
  // Keep each sibling list on one visible page. Each child contributes a
  // node and a connector. Include the root to exceed the object budget.
  const siblings = 20;
  const depth = Math.ceil(maxDiagramObjects / (2 * siblings));
  await page.setViewportSize({ width: 1440, height: 3320 });
  await page.goto('./?lang=en');
  const leaves = Object.fromEntries(Array.from({ length: siblings - 1 }, (_, i) => ['leaf ' + i, i]));
  let source = 'tip';
  for (let level = depth - 1; level >= 0; level--) source = { ['level ' + level]: source, ...leaves };
  await file(page, 'deep-tree.json', JSON.stringify(source));
  await page.getByRole('button', { name: 'Arrange left to right', exact: true }).click();
  await expect(card(page, 'leaf ' + (siblings - 2)).first()).toBeVisible();
  for (let level = 0; level < depth - 1; level++) {
    const fold = card(page, 'level ' + level).locator('.node-fold');
    if (await fold.getAttribute('aria-expanded') === 'false') await fold.press('Enter');
  }
  await expect(page.locator('.node-card')).toHaveCount(depth * siblings + 1);
  await expect(page.locator('.tree-connections path')).toHaveCount(depth * siblings);
  await page.getByRole('button', { name: 'Continue editing in Diagram Studio', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('The visible tree exceeds the drawing page capacity.');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('object-limit.png') });
  await expect.poll(() => context.pages().length).toBe(1);
  expect(JSON.parse(await download(page))).toEqual(source);
  const library = await context.newPage();
  await library.goto('./en.html?tool=diagram');
  await expect(library.getByRole('heading', { name: 'Local projects' })).toBeVisible();
  await expect(library.locator('.diagram-project-open')).toHaveCount(0);
});

async function pauseDrawingWrite(page, library) {
  await library.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const opening = indexedDB.open('strata-drawing-workspace', 1);
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    let holding = true;
    const transaction = db.transaction('directory', 'readwrite');
    const complete = new Promise((resolve) => { transaction.oncomplete = () => { db.close(); resolve(); }; });
    const directory = transaction.objectStore('directory');
    await new Promise((resolve) => {
      function hold() { if (holding) directory.get('keep transaction active').onsuccess = hold; }
      directory.get('wait for write lock').onsuccess = () => { hold(); resolve(); };
    });
    window.finishDrawingWrite = () => { holding = false; return complete; };
  });
  await page.evaluate(() => {
    window.drawingWriteStarted = false;
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, ...options) {
      const result = transaction.call(this, stores, mode, ...options);
      if (this.name === 'strata-drawing-workspace' && mode === 'readwrite') window.drawingWriteStarted = true;
      return result;
    };
  });
}

test('finishes the captured tree copy while a dirty JSON document is replaced', async ({ context, page }) => {
  const library = await context.newPage();
  await library.goto('./en.html?tool=diagram');
  await expect(library.getByRole('heading', { name: 'Local projects' })).toBeVisible();
  await page.goto('./en.html');
  await file(page, 'saved-tree.json', '{"title":"Before"}');
  await card(page, 'title').locator('.node-body').dblclick();
  await page.getByRole('textbox', { name: 'Text value' }).fill('Captured draft');
  await page.getByRole('button', { name: 'Apply edit' }).click();
  await expect(card(page, 'title')).toContainText('Captured draft');
  await pauseDrawingWrite(page, library);
  const [drawing] = await Promise.all([context.waitForEvent('page'),
    page.getByRole('button', { name: 'Continue editing in Diagram Studio', exact: true }).click()]);
  await page.waitForFunction(() => window.drawingWriteStarted);
  expect(drawing.url()).toBe('about:blank');

  const prompt = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await page.getByRole('button', { name: 'Close file', exact: true }).click();
  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(card(page, 'title')).toContainText('Captured draft');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'replacement.json', mimeType: 'application/json', buffer: Buffer.from('{"title":"Next file"}') });
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByRole('heading', { name: 'replacement', exact: true })).toBeVisible();

  await library.evaluate(() => window.finishDrawingWrite());
  await expect(drawing).toHaveURL(/\/diagram-editor-en\.html\?tool=diagram&project=[0-9a-f]{32}$/);
  await expect(drawing.locator('g[data-figure-kind="shape"]').filter({ hasText: 'Captured draft' })).toHaveCount(1);
  await expect(drawing.locator('.diagram-save-status')).toHaveText('Saved on this device');
  expect(JSON.parse(await download(page))).toEqual({ title: 'Next file' });
});

for (const action of ['navigated', 'closed']) {
  test('keeps a successful drawing copy when the initial new tab was ' + action, async ({ context, page }) => {
    const library = await context.newPage();
    await library.goto('./en.html?tool=diagram');
    await expect(library.getByRole('heading', { name: 'Local projects' })).toBeVisible();
    await page.goto('./en.html');
    await file(page, 'pending-tree.json', '{"title":"Still here"}');
    await pauseDrawingWrite(page, library);
    const [next] = await Promise.all([context.waitForEvent('page'),
      page.getByRole('button', { name: 'Continue editing in Diagram Studio', exact: true }).click()]);
    await page.waitForFunction(() => window.drawingWriteStarted);
    expect(next.url()).toBe('about:blank');
    if (action === 'navigated') await next.goto('./json-viewer-en.html');
    else await next.close();
    await library.evaluate(() => window.finishDrawingWrite());
    await expect(page.locator('.toast[role="status"]')).toHaveText('The drawing copy is saved in Local projects.');
    if (action === 'navigated') {
      await expect(next).toHaveURL(/\/json-viewer-en\.html$/);
      await expect(next.getByRole('heading', { name: 'Online JSON Viewer and Tree Explorer', exact: true })).toBeVisible();
    }
    await expect(page.locator('.toast[role="alert"]')).toHaveCount(0);
    await expect(card(page, 'title')).toContainText('Still here');
    await library.reload();
    await expect(library.locator('.diagram-project-open')).toHaveCount(1);
    await library.locator('.diagram-project-open').click();
    await expect(library.locator('g[data-figure-kind="shape"]').filter({ hasText: 'Still here' })).toHaveCount(1);
  });
}

test('reports a saved tree copy when navigation to its drawing throws', async ({ context, page }) => {
  await page.goto('./en.html');
  await file(page, 'closed-target.json', '{"title":"Ready to edit"}');
  await page.evaluate(() => {
    const open = window.open;
    window.open = (...options) => {
      const popup = open(...options);
      if (!popup) return popup;
      return {
        get document() { return popup.document; },
        get closed() { return popup.closed; },
        set opener(value) { popup.opener = value; },
        close: () => popup.close(),
        location: {
          get href() { return popup.location.href; },
          replace() { throw new DOMException('Navigation could not start.', 'InvalidStateError'); },
        },
      };
    };
  });
  await page.getByRole('button', { name: 'Continue editing in Diagram Studio', exact: true }).click();
  await expect(page.locator('.toast[role="status"]')).toHaveText('The drawing copy is saved in Local projects.');
  await expect.poll(() => context.pages().length).toBe(1);
  const library = await context.newPage();
  await library.goto('./en.html?tool=diagram');
  await expect(library.locator('.diagram-project-open')).toHaveCount(1);
  await library.locator('.diagram-project-open').click();
  await expect(library.locator('g[data-figure-kind="shape"]').filter({ hasText: 'Ready to edit' })).toHaveCount(1);
});

test('keeps the first diagram selection in place between clicks and through a resize', { tag: '@input-compat' }, async ({ page }) => {
  await open(page);
  await file(page, 'journal.json', '{"title":"Before"}');
  const title = card(page, 'title').locator('.node-body');
  await title.hover();
  const before = await title.evaluate(node => node.getBoundingClientRect().top);
  await title.click();
  await expect(page.locator('.reader-location')).toContainText('title');
  await expect(title).toHaveAttribute('aria-current', 'true');
  expect(await title.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(before, 0);
  // Re-paging a branch after the viewport shrinks must not detach a focused card.
  await title.focus();
  await page.setViewportSize({ width: 1320, height: 670 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(title).toBeFocused();
});

test('leaves IME candidate keys to the input method before opening search or applying a JSON edit', { tag: '@input-compat' }, async ({ page }) => {
  await open(page);
  await file(page, 'journal.json', '{"title":"Before"}');
  const title = card(page, 'title').locator('.node-body');
  await expect(title).toBeVisible();
  await expectCandidateKeys(title, { key: 'k', ctrlKey: true }, { key: 'o', metaKey: true });
  await title.dblclick();
  const text = page.getByRole('textbox', { name: 'Text value' });
  await text.fill('Revised title');
  await expectCandidateKeys(text, { key: 'Enter', ctrlKey: true }, { key: 'Enter', metaKey: true });
  await expect(text).toBeFocused();
  await text.press('Control+Enter');
  await expect(text).toBeHidden();
  await expect(title).toContainText('Revised title');
});

test('returns from an open document to the directory and protects an unsaved edit', async ({ page, baseURL }) => {
  await open(page);
  const documents = page.getByRole('banner').getByRole('link', { name: 'FellowEra', exact: true });
  const heading = page.locator('.home-hero').getByRole('heading', { level: 1 });
  await documents.click();
  await expect(heading).toBeVisible();
  await expect(page.getByRole('heading', { name: 'All tools', exact: true })).toBeVisible();
  await file(page, 'trip-draft.json', '{"title":"Weekend plan"}');
  await card(page, 'title').locator('.node-body').dblclick();
  await page.getByRole('textbox', { name: 'Text value' }).fill('Retain the edited plan');
  await page.getByRole('button', { name: 'Apply edit' }).click();
  const prompt = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await documents.click();
  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByRole('heading', { name: 'trip-draft' })).toBeVisible();
  await expect(card(page, 'title')).toContainText('Retain the edited plan');
  await documents.click();
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(heading).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'directory-return.json', mimeType: 'application/json', buffer: Buffer.from('{"title":"From the dedicated reader"}'),
  });
  await expect(page.getByRole('heading', { name: 'directory-return' })).toBeVisible();
  await documents.click();
  await expect(page).toHaveURL(new URL('./', baseURL).href);
  await expect(heading).toBeVisible();

  await example(page, 'Weekend plans');
  await documents.click();
  await expect(heading).toBeVisible();
});

test('opens a top-down Chinese diagram with connected cards, pan, zoom and readable type', async ({ page }) => {
  await open(page, false);
  const cards = page.locator('.node-card');
  await expect(cards).toHaveCount(8);
  await expect(page.locator('.tree-connections path')).toHaveCount(7);
  await expect(page.getByRole('heading', { name: '树状图' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  const plan = await card(page, '行程').boundingBox();
  const parent = await page.locator('.node-root').boundingBox();
  expect(plan.y).toBeGreaterThan(parent.y + parent.height);
  const world = page.locator('.tree-world');
  const previous = await world.getAttribute('style');
  const stage = await page.locator('.tree-canvas').boundingBox();
  await page.mouse.move(stage.x + 40, stage.y + stage.height - 105);
  await page.mouse.down();
  await page.mouse.move(stage.x + 125, stage.y + stage.height - 175, { steps: 8 });
  await page.mouse.up();
  await expect(world).not.toHaveAttribute('style', previous);
  const zoom = await page.locator('.tree-canvas').getAttribute('data-scale');
  await page.getByRole('button', { name: '放大树图' }).click();
  await expect(page.locator('.tree-canvas')).not.toHaveAttribute('data-scale', zoom);
  await page.getByRole('button', { name: '放大字号' }).click();
  await expect(page.locator('.font-control output')).toHaveText('18 px');
  await expect(world).toHaveCSS('--node-font', '18px');
});

test('starts a wide diagram at readable scale and keeps the view controls clickable over details', async ({ page }) => {
  await open(page);
  const contents = '{"title":"Weekend","budget":{"travel":19,"meals":26,"lodging":40},"city":"Hangzhou","days":2,"weather":"clear","walk":"shore"}';
  for (const size of [{ width: 1440, height: 960 }, { width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await file(page, 'weekend-' + size.width + '.json', contents);
    await expect(card(page, 'budget')).toBeVisible();
    const bounds = await page.locator('.tree-canvas').boundingBox();
    for (const box of await page.locator('.node-card').evaluateAll((cards) => cards.map((item) => item.getBoundingClientRect().toJSON()))) {
      expect(box.x).toBeGreaterThanOrEqual(bounds.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    }
    expect(Number(await page.locator('.tree-canvas').getAttribute('data-scale'))).toBeGreaterThanOrEqual(0.94);
    await page.getByRole('button', { name: 'Fit visible tree' }).click();
    expect(Number(await page.locator('.tree-canvas').getAttribute('data-scale'))).toBeGreaterThanOrEqual(0.83);
    await card(page, 'budget').locator('.node-body').click();
    await expect(page.getByRole('complementary', { name: 'Selected content' })).toBeVisible();
    await mode(page, 'Read item by item');
    await expect(page.getByLabel('JSON tree')).toBeVisible();
  }
});

test('keeps the JSON tree steady as the enlarged zoom label changes', async ({ browser, baseURL }, info) => {
  const type = browser.browserType();
  const launchOptions = info.project.use.launchOptions || {};
  const enlarged = type.name() === 'chromium' ? await type.launch({
    ...launchOptions, args: [...(launchOptions.args || []), '--blink-settings=minimumFontSize=22'],
  }) : null;
  const context = await (enlarged || browser).newContext({ baseURL, viewport: { width: 1080, height: 860 }, locale: 'en-US' });
  try {
    const page = await context.newPage();
    await page.goto('./en.html');
    const menu = page.locator('.discovery-tool-menu').nth(1);
    await menu.locator('summary').press('Enter');
    await menu.locator('a[href="./json-viewer-en.html"]').press('Enter');
    const name = 'release/lot~source';
    const value = '  Cedar · ζ  ';
    await page.getByRole('button', { name: 'Paste JSON', exact: true }).press('Enter');
    await page.getByRole('textbox', { name: 'Pasted content', exact: true }).fill(JSON.stringify({ [name]: value }));
    await mode(page, 'Tree diagram');
    await page.getByRole('button', { name: 'Open pasted content', exact: true }).press('Enter');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const node = card(page, name).locator('.node-body');
    await expect(node).toBeVisible();
    const sample = () => node.evaluate((element) => new Promise((resolve) => {
      const canvas = element.closest('.tree-canvas');
      const controls = canvas.nextElementSibling;
      const zoom = controls.querySelector('output');
      const frames = [];
      let settled = 0;
      const read = () => {
        if (++settled > 6) {
          const { x, y, width, height } = element.getBoundingClientRect();
          frames.push([canvas.clientHeight, controls.clientHeight, zoom.getBoundingClientRect().width, zoom.textContent, x, y, width, height]);
        }
        if (frames.length === 12) resolve(frames);
        else requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    }));
    const before = await sample();
    expect(new Set(before.map((frame) => JSON.stringify(frame))).size).toBe(1);
    const zoom = page.getByLabel('Diagram zoom', { exact: true });
    await page.getByRole('button', { name: 'Zoom in', exact: true }).press('Enter');
    await expect(zoom).not.toHaveText(before[0][3]);
    const after = await sample();
    expect(new Set(after.map((frame) => JSON.stringify(frame))).size).toBe(1);
    expect(after[0].slice(0, 3)).toEqual(before[0].slice(0, 3));

    await node.click();
    const selection = page.getByRole('complementary', { name: 'Selected content', exact: true });
    await expect(selection).toBeVisible();
    expect(await selection.locator('.scalar-card').textContent()).toBe(value);
  } finally {
    await context.close();
    await enlarged?.close();
  }
});

test('resizes cards and sibling windows without clipping larger reading fonts', async ({ page }) => {
  await open(page);
  const content = JSON.stringify({ 计划名称: '社区周末活动', 预算: { 餐费: 20, 车费: 18 }, 活动: ['散步'], 未办事项: ['确认'],
    说明: '周末都有空', 订单号: 'NS0004' });
  await file(page, '社区周末活动.json', content);
  const label = page.locator('.node-root .node-copy');
  const more = page.getByRole('button', { name: 'Increase reading font size' });
  let current = 17;
  for (const target of [17, 22, 26]) {
    for (; current < target; current++) await more.click();
    await expect(page.locator('.font-control output')).toHaveText(target + ' px');
    for (const size of [{ width: 1440, height: 960 }, { width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await expect(label.locator('strong')).toHaveCSS('font-size', target + 'px');
      await expect.poll(() => label.evaluate((item) => {
        const copy = item.getBoundingClientRect();
        const card = item.closest('.node-card');
        const bounds = card.getBoundingClientRect();
        const pager = card.querySelector('.node-pager')?.getBoundingClientRect();
        return copy.top >= bounds.top + 5 && copy.bottom <= bounds.bottom - 5 && (!pager || copy.bottom <= pager.top - 2);
      })).toBe(true);
    }
  }
  await page.keyboard.press('Escape');
  const next = page.getByRole('button', { name: 'Next items in 社区周末活动' });
  for (const field of ['预算', '活动', '未办事项', '说明', '订单号']) {
    await next.click();
    await expect(card(page, field)).toBeVisible();
  }
});

test('dragging a JSON card reparents the value and undo and redo keep exact numbers', async ({ page }) => {
  await open(page);
  await file(page, 'rooms.json', '{"north":{"chair":{"value":9007199254740997}},"south":{"table":1}}');
  await expect(card(page, 'chair')).toBeVisible();
  await card(page, 'chair').locator('.node-body').dragTo(card(page, 'south'), { targetPosition: { x: 75, y: 38 } });
  await expect(page.getByText('Branch moved. You can undo the change.')).toBeVisible();
  await expect(page.locator('.reader-location')).toContainText('south');
  const updated = await download(page);
  expect(updated).toContain('"north":{}');
  expect(updated).toContain('"south":{"table":1,"chair":{"value":9007199254740997}}');
  await page.getByRole('button', { name: 'Undo edit', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Redo edit', exact: true })).toBeEnabled();
  expect(await download(page)).toContain('"north":{"chair":{"value":9007199254740997}}');
  await page.getByRole('button', { name: 'Redo edit', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo edit', exact: true })).toBeEnabled();
  expect(await download(page)).toContain('"south":{"table":1,"chair":{"value":9007199254740997}}');
});

test('compares JSONL trees, moves a card between two records and preserves a bad row on download', { tag: '@input-compat' }, async ({ page }) => {
  await open(page);
  await file(page, 'two-rooms.jsonl', '{"north":{"cup":"blue"},"title":"North room"}\r\n{"south":{"shelf":true},"title":"South room"}\r\nbad input\r\n');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await rail(page).getByRole('checkbox', { name: 'Compare South room' }).check();
  const lanes = page.locator('.tree-lane');
  await expect(lanes).toHaveCount(2);
  await expect(lanes.first()).toContainText('North room');
  await expect(lanes.last()).toContainText('South room');
  await lanes.first().getByRole('button', { name: 'Expand north' }).click();
  await expect(lanes.first().locator('[data-node-label="cup"]')).toBeVisible();
  await lanes.first().getByRole('button', { name: 'Move cup' }).dragTo(lanes.last().locator('[data-node-label="south"]'),
    { targetPosition: { x: 48, y: 38 } });
  await expect(page.getByText('Branch moved. You can undo the change.')).toBeVisible();
  const selected = rail(page).locator('.rail-item[aria-current="true"]');
  await expect(selected).toContainText('South room');
  await mode(page, 'Undo edit');
  await expect(selected).toContainText('North room');
  await mode(page, 'Redo edit');
  await expect(selected).toContainText('South room');
  const contents = await download(page);
  expect(contents).toBe('{"north":{},"title":"North room"}\r\n{"south":{"shelf":true,"cup":"blue"},"title":"South room"}\r\nbad input\r\n');
});

test('filters with multiple rules, sorts beyond the first page and keeps results while browsing', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', (event) => {
          if (event.data.id !== this.orderRequest || !event.data.value?.token) return;
          // Delay delivery of the genuine sort result while exercising the conversion entry.
          event.stopImmediatePropagation();
          window.releaseJsonlOrder = () => this.onmessage(event);
        });
      }
      postMessage(message, ...args) {
        if (message.action === 'order') this.orderRequest = message.id;
        return super.postMessage(message, ...args);
      }
    };
  });
  await open(page);
  const entries = Array.from({ length: 90 }, (_, index) => JSON.stringify({
    title: 'Route ' + (index + 1), area: index % 2 === 0 ? 'coast' : 'inland', score: index, note: 'walk',
  })).join('\n');
  await file(page, 'routes.jsonl', entries);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('textbox', { name: 'Find records' })).toBeFocused();
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  const rules = page.locator('.filter-rule');
  await rules.first().getByLabel('Field', { exact: true }).fill('area');
  await rules.first().getByLabel('Value', { exact: true }).fill('coast');
  await page.getByRole('button', { name: 'Add condition' }).click();
  await rules.nth(1).getByLabel('Field', { exact: true }).fill('score');
  await rules.nth(1).getByLabel('Condition', { exact: true }).selectOption('gt');
  await rules.nth(1).getByLabel('Value', { exact: true }).fill('5');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rail(page).getByText('Matching records (42)')).toBeVisible();
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByLabel('Sort by field').fill('score');
  await page.getByLabel('Direction').selectOption('true');
  await page.getByRole('button', { name: 'Apply order' }).click();
  await expect.poll(() => page.evaluate(() => typeof window.releaseJsonlOrder)).toBe('function');
  expect(await download(page)).toBe(entries);
  const actions = page.locator('.reader-workflows');
  const convert = actions.getByRole('button', { name: 'Download another format', exact: true });
  await expect(actions.getByRole('status')).toHaveText('Sorting…');
  await expect(convert).toBeDisabled();
  await expect(actions.getByRole('button', { name: 'Edit multiple values', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Read as a table', exact: true })).toBeEnabled();

  await page.evaluate(() => window.releaseJsonlOrder());
  await expect(actions.getByRole('status')).toHaveCount(0);
  await convert.click();
  const converter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(converter.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await converter.getByLabel('Columns', { exact: false }).fill('score');
  const [sorted] = await Promise.all([page.waitForEvent('download'),
    converter.getByRole('button', { name: 'Create download', exact: true }).click()]);
  expect(sorted.suggestedFilename()).toBe('routes-matches.csv');
  const scores = Array.from({ length: 42 }, (_, index) => String(88 - 2 * index));
  expect(await readFile(await sorted.path(), 'utf8')).toBe('\uFEFFscore\r\n' + scores.join('\r\n') + '\r\n');

  await expect(rail(page).locator('.rail-item').first()).toContainText('Route 89');
  await expect(rail(page).locator('.rail-item').first()).toHaveAttribute('aria-current', 'true');
  await rail(page).locator('.rail-item').nth(1).click();
  await expect(diagram(page).locator('.node-root')).toContainText('Route 87');
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(rail(page).getByText('Matching records (42)')).toBeVisible();
  await expect(rail(page).locator('.rail-item').first()).toContainText('Route 89');
  await page.getByRole('button', { name: 'Next records', exact: true }).click();
  await expect(rail(page).locator('.rail-item').first()).toContainText('Route 39');
  await mode(page, 'Read as a table');
  await expect(page.locator('.table-toolbar')).toContainText('Matching records');
  await expect(page.getByRole('columnheader', { name: 'score' })).toHaveAttribute('aria-sort', 'descending');
  await page.locator('.records tbody th button').first().click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toBeVisible();
  await mode(page, 'Read item by item');
  await expect(page.getByLabel('JSON tree')).toBeVisible();
});

test('opens a table from one JSONL branch and preserves conventional list and text views', async ({ page }) => {
  await open(page);
  const rows = [
    { inventory: [{ name: 'Oats', '': 2, '""': 12, count: 2 }, { name: 'Pear', '': 4, '""': 14, count: 4 }], title: 'Kitchen' },
    { title: 'Porch', plants: ['Aloe'] },
  ];
  await file(page, 'pantry.jsonl', rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  await card(page, 'inventory').getByRole('button', { name: 'Preview table for inventory', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Branch table preview' });
  await expect(preview.getByRole('table')).toContainText('Oats');
  await expect(preview.getByRole('columnheader', { name: '$[""]', exact: true })).toBeVisible();
  await expect(preview.getByRole('columnheader', { name: '$[' + JSON.stringify('""') + ']', exact: true })).toBeVisible();
  await expect(diagram(page)).toBeVisible();
  await preview.getByRole('button', { name: 'Open full table' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('table')).toContainText('Oats');
  await expect(page.getByRole('table')).toContainText('count');
  await mode(page, 'Read item by item');
  await expect(page.getByLabel('JSON tree')).toBeVisible();
  await mode(page, 'Original text');
  await expect(page.locator('.syntax')).toContainText('"Pear"');
  await page.getByRole('button', { name: 'Tree diagram', exact: true }).click();
  await expect(diagram(page)).toBeVisible();
  await mode(page, 'Read item by item');
  await rail(page).getByRole('button', { name: /Porch/ }).click();
  await expect(page.getByLabel('JSON tree')).toContainText('Porch');
  await expect(diagram(page)).toHaveCount(0);
});

for (const format of ['JSON', 'JSONL']) {
  test(`keeps a renamed ${format} branch table and child selection through undo and redo`, async ({ page }) => {
    const lines = format === 'JSONL';
    const oldName = lines ? 'measurements / 测' : 'measurements';
    const newName = lines ? '$bench ' : 'bench';
    const totals = '[{"unit":"Alpha","value":9007199254740993123},{"unit":"Omega","value":null}]';
    const contents = lines ?
      '\ufeff{"title":"Plant A","group":{"' + oldName + '":' + totals + '}}\r\n' +
      '{"title":"Plant B","group":{"$bench ":[{"unit":"Unrelated","value":false}]}}\n' :
      '{"measurements":' + totals + ',"side":false}';
    const renamed = contents.replace(JSON.stringify(oldName) + ':', JSON.stringify(newName) + ':');
    const path = (name) => (lines ? '$.group[' + JSON.stringify(name) + ']' : '$.' + name) + '[0]';

    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
      name: 'Measurements.' + format.toLowerCase(),
      mimeType: lines ? 'application/x-ndjson' : 'application/json',
      buffer: Buffer.from(contents),
    });
    const tree = page.getByLabel('JSON tree');
    const selected = page.getByRole('complementary', { name: 'Selected content' });
    await tree.getByRole('button', { name: oldName, exact: true }).click();
    await selected.getByRole('button', { name: 'Rename field', exact: true }).click();
    const rename = page.getByRole('dialog', { name: 'Rename field', exact: true });
    await rename.getByLabel('Field name').fill(newName);
    await rename.getByRole('button', { name: 'Apply edit', exact: true }).click();
    await selected.getByRole('button', { name: 'Read this branch as a table', exact: true }).click();

    const table = page.getByRole('table');
    const unit = table.getByRole('columnheader', { name: 'unit', exact: true });
    await unit.getByRole('button').click();
    await unit.getByRole('button').click();
    await expect(unit).toHaveAttribute('aria-sort', 'descending');
    await table.getByRole('button', { name: 'Item 1', exact: true }).click();
    const address = selected.locator('.path-chip code');
    await expect(address).toHaveText(path(newName));

    await mode(page, 'Undo edit');
    await expect(address).toHaveText(path(oldName));
    await expect(unit).toHaveAttribute('aria-sort', 'descending');
    await expect(table.locator('tbody tr').first()).toContainText('Omega');
    await expect(table.getByRole('button', { name: 'Item 1', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect(table).toContainText('9007199254740993123');
    await expect(table).not.toContainText('Unrelated');
    expect(await download(page)).toBe(contents);

    await page.keyboard.press('Control+Shift+z');
    await expect(address).toHaveText(path(newName));
    await expect(unit).toHaveAttribute('aria-sort', 'descending');
    await expect(table.getByRole('button', { name: 'Item 1', exact: true })).toHaveAttribute('aria-current', 'true');
    expect(await download(page)).toBe(renamed);
  });
}

test('a JSONL table header orders the full filtered record set', async ({ page }) => {
  await open(page);
  const entries = Array.from({ length: 60 }, (_, index) => JSON.stringify({
    title: 'Note ' + index, count: index, place: index % 2 ? 'desk' : 'shelf',
  })).join('\n');
  await file(page, 'shelves.jsonl', entries);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByLabel('Field', { exact: true }).fill('place');
  await page.getByLabel('Value', { exact: true }).fill('desk');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rail(page).getByText('Matching records (30)')).toBeVisible();
  await mode(page, 'Read as a table');
  const column = page.getByRole('columnheader', { name: 'count' });
  await column.getByRole('button').click();
  await expect(column).toHaveAttribute('aria-sort', 'ascending');
  await column.getByRole('button').click();
  await expect(column).toHaveAttribute('aria-sort', 'descending');
  await expect(page.locator('.records tbody tr').first()).toContainText('Note 59');
  await expect(rail(page).locator('.rail-item').first()).toContainText('Note 59');
});

test('clips long message and tool previews at complete characters and preserves the original', async ({ page }) => {
  await open(page);
  const mark = '👩🏾‍🔬';
  const text = 'a'.repeat(11998);
  const args = 'b'.repeat(3999);
  const line = JSON.stringify({ title: 'Observations', messages: [
    { role: 'assistant', content: text + mark, tool_calls: [{ function: { name: 'measure', arguments: args + mark } }] },
  ] });
  await file(page, 'survey.jsonl', line + '\n');
  await page.getByRole('button', { name: 'Read as chat', exact: true }).click();
  const message = page.locator('.message-card');
  await expect(message.locator('.message-limit')).toBeVisible();
  expect((await message.locator('.message-content').textContent()).slice(-8)).toBe('aaaaaaaa');
  expect((await message.locator('.message-tool pre').textContent()).slice(-8)).toBe('bbbbbbbb');
  expect(await download(page)).toBe(line + '\n');
});

test('distinguishes short, aliased and shortened chat roles across records', { tag: '@file-compat' }, async ({ page }) => {
  await open(page);
  const prefix = 'Reviewer'.padEnd(60, '-');
  const roles = ['human', 'user', 'user' + 'e' + '\u0301'.repeat(65), prefix, prefix + 'A', prefix + 'B'];
  const records = ['First', 'Second'].map((title, index) => ({
    title,
    messages: (index ? [...roles].reverse() : roles).map((role) => ({ role, content: title + ' ' + roles.indexOf(role) })),
  }));
  await file(page, 'roles.jsonl', records.map((row) => JSON.stringify(row)).join('\n'));
  await page.getByRole('button', { name: 'Read as chat', exact: true }).click();
  const selector = page.getByLabel('Filter messages by role');
  const cards = page.locator('.message-card');
  await expect(cards).toHaveCount(6);
  const labels = await selector.getByRole('option').allTextContents();
  expect(new Set(labels).size).toBe(7);
  await expect(page.locator('.message-human')).toHaveCount(2);
  await selector.selectOption('human');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('First 0');
  await selector.selectOption({ label: labels[5] });
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('First 4');
  await rail(page).getByRole('button', { name: /Second/ }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Second 4');
  await expect(selector.locator('option:checked')).toHaveText(labels[5]);
  await selector.selectOption('');
  await expect(cards).toHaveCount(6);
});

test('uses ChatML-style conversation cards, role filters and message field selectors', async ({ page }) => {
  await open(page);
  await example(page, 'Conversations');
  await page.getByRole('button', { name: 'Read as chat', exact: true }).click();
  await expect(page.locator('.message-card')).toHaveCount(2);
  await expect(page.locator('.message-card').first()).toContainText('Can I keep mint by a window?');
  await page.getByLabel('Filter messages by role').selectOption('assistant');
  await expect(page.locator('.message-card')).toHaveCount(1);
  await expect(page.locator('.message-card')).toContainText('indirect morning light');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('button', { name: 'Filter by message role', exact: true }).click();
  await page.locator('.filter-rule').getByLabel('Value', { exact: true }).fill('assistant');
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(rail(page).getByText('Matching records (3)')).toBeVisible();
  await rail(page).getByRole('button', { name: /Weekend walks/ }).click();
  await expect(page.getByRole('heading', { name: 'Conversation', exact: true })).toBeVisible();
  await expect(page.getByLabel('Filter messages by role')).toHaveValue('assistant');
  await expect(page.locator('.message-card')).toHaveCount(1);
  await expect(page.locator('.message-card')).toContainText('Spend the first day along the lake');
  await file(page, 'mixed.jsonl', [
    { title: 'Chat one', messages: [{ role: 'assistant', content: 'One' }] },
    { title: 'Plain note', note: 'Just a note' },
    { title: 'Chat two', messages: [{ role: 'assistant', content: 'Two' }] },
  ].map((row) => JSON.stringify(row)).join('\n'));
  await page.getByRole('button', { name: 'Read as chat', exact: true }).click();
  await page.getByLabel('Filter messages by role').selectOption('assistant');
  await rail(page).getByRole('button', { name: /Plain note/ }).click();
  await expect(diagram(page)).toBeVisible();
  await rail(page).getByRole('button', { name: /Chat two/ }).click();
  await expect(page.getByLabel('Filter messages by role')).toHaveValue('assistant');
  await expect(page.locator('.message-card')).toContainText('Two');
});

test('opens pasted malformed JSONL and repairs the line without discarding others', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await page.getByRole('button', { name: 'Paste JSONL/NDJSON', exact: true }).click();
  await page.getByLabel('Pasted content').fill('{"id":1}\nbroken\n{"id":4}');
  await page.getByRole('button', { name: 'Open pasted content' }).click();
  await expect(page.getByRole('heading', { name: /^Pasted content JSONL \d{4}-\d{2}-\d{2}/u })).toBeVisible();
  await rail(page).getByRole('button', { name: /Record 2/ }).click();
  await expect(page.locator('.syntax')).toHaveText('broken');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'JSON value' }).fill('{');
  await page.getByRole('button', { name: 'Apply edit' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await page.getByRole('textbox', { name: 'JSON value' }).fill('{"id":2}');
  await page.getByRole('button', { name: 'Apply edit' }).click();
  expect(await download(page)).toBe('{"id":1}\n{"id":2}\n{"id":4}');
});

test('keeps a JSONL draft when the browser cancels Download copy', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, acceptDownloads: false });
  try {
    const page = await context.newPage();
    await page.goto('./jsonl-viewer-en.html');
    await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
      name: 'checkout.jsonl', mimeType: 'application/x-ndjson',
      buffer: Buffer.from('{"title":"Before checkout","dock":"A04"}\r\n{"title":"Second entry","dock":"A07"}\r\n'),
    });
    await mode(page, 'Tree diagram');
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const title = card(page, 'title').locator('.node-body').first();
    await title.dblclick();
    await page.getByRole('textbox', { name: 'Text value' }).fill('Retain bin 44');
    await button(page, 'Apply edit').click();
    await expect(title).toContainText('Retain bin 44');
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();

    const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
    expect(copy.suggestedFilename()).toBe('checkout.edited.jsonl');
    expect(await copy.failure()).not.toBeNull();
    await expect(page.getByRole('status').filter({ hasText: 'Check your browser downloads.' })).toHaveText(
      'Download requested for checkout.edited.jsonl. Check your browser downloads.');
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();

    await button(page, 'Close file').click();
    const prompt = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
    await button(prompt, 'Keep editing').click();
    await expect(title).toContainText('Retain bin 44');
    await button(page, 'Close file').click();
    await button(prompt, 'Discard changes').click();
    await expect(button(page, 'Choose JSONL/NDJSON file')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('reopens a cleared UTF-8 BOM JSONL copy and saves a new first record', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'events.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from('\uFEFF{"id":1}\r\n'),
  });
  await mode(page, 'Tree diagram');
  await page.locator('.node-root .node-body').click();
  await page.getByRole('button', { name: 'Remove record', exact: true }).click();
  await page.getByRole('dialog', { name: 'Remove value' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('.file-meta')).toContainText('0 records');
  const cleaned = await download(page);
  expect(cleaned).toBe('\uFEFF');

  await expect(page.getByRole('button', { name: 'Download copy', exact: true })).toBeEnabled();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open file', exact: true }).click()]);
  await picker.setFiles({ name: 'cleared.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(cleaned) });
  await page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true })
    .getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'cleared', exact: true })).toBeVisible();
  const count = await page.locator('.file-meta').innerText();
  await mode(page, 'Add a record');
  await page.getByRole('textbox', { name: 'JSON value', exact: true }).fill('{"id":2}');
  await page.getByRole('button', { name: 'Apply edit', exact: true }).click();
  expect(await download(page)).toBe('\uFEFF{"id":2}');
  expect(count).toContain('0 records');
  await expect(page.locator('.file-meta').getByText('1 record', { exact: true })).toBeVisible();
});

test('reveals a deep branch on a later child window and offers clickable links', async ({ page }) => {
  await open(page);
  const roots = Array.from({ length: 140 }, (_, index) => ({ id: index, link: 'https://example.test/mint' }));
  await file(page, 'wide.json', JSON.stringify({ 'items.list': roots }));
  await page.getByRole('button', { name: 'Jump to a field', exact: true }).click();
  await page.getByLabel('Field name or path').fill('$["items.list"][126].link');
  await page.getByRole('button', { name: 'Jump', exact: true }).click();
  await expect(page.locator('.node-selected')).toContainText('link');
  await card(page, 'link').locator('.node-body').click();
  await expect(page.locator('.detail-sheet').getByRole('link', { name: 'Open link', exact: true })).toHaveAttribute('href', 'https://example.test/mint');
});

for (const kind of ['JSON', 'JSONL']) {
  test('jumps to an exact ' + kind + ' field with a literal trailing space', async ({ page }) => {
    const lines = kind === 'JSONL';
    const record = JSON.stringify({ foo: 'Plain field', 'foo ': 'Trailing space field', 'a~b/c ': 'Escaped field' });
    await page.goto('./' + kind.toLowerCase() + '-viewer-en.html');
    await page.getByLabel(lines ? 'Choose JSONL/NDJSON file' : 'Choose JSON file', { exact: true }).setInputFiles({
      name: 'field-locations.' + kind.toLowerCase(), mimeType: lines ? 'application/x-ndjson' : 'application/json',
      buffer: Buffer.from(lines ? '{"foo":"First record"}\nbroken\n' + record + '\n' : record),
    });
    await mode(page, 'Tree diagram');
    async function jump(path) {
      await page.getByRole('button', { name: lines ? 'Jump to a record' : 'Jump to a field', exact: true }).click();
      const input = page.getByLabel(lines ? 'Record number or field in the current record' : 'Field name or path');
      await expect(input).toBeFocused();
      await input.fill(path);
      await input.press('Enter');
      await expect(input).toBeHidden();
    }
    if (lines) {
      await jump('  ３  ');
      await expect(diagram(page).locator('.node-root.node-selected')).toHaveAttribute('data-node-label', 'Plain field');
    }
    for (const [path, key, value] of [
      ['/foo ', 'foo ', 'Trailing space field'], ['/foo', 'foo', 'Plain field'], ['/a~0b~1c ', 'a~b/c ', 'Escaped field'],
      ['  $.foo  ', 'foo', 'Plain field'],
    ]) {
      await jump(path);
      const selected = card(page, key);
      await expect(selected.locator('.node-body')).toHaveAttribute('aria-current', 'true');
      await expect(selected).toContainText(value);
      await expect.poll(async () => {
        const [viewport, target] = await Promise.all([diagram(page).boundingBox(), selected.boundingBox()]);
        if (!viewport || !target) return Infinity;
        return Math.abs(viewport.x + viewport.width / 2 - target.x - target.width / 2);
      }).toBeLessThan(12);
    }
  });
}

for (const kind of ['JSON', 'JSONL']) {
  test('jumps to an exact ' + kind + ' pointer longer than the shared prefix', async ({ page }) => {
    const lines = kind === 'JSONL';
    const prefix = 'p'.repeat(1599);
    const field = prefix + '~项目/end ';
    const pointer = '/' + prefix + '~0项目~1end ';
    const record = JSON.stringify({ [prefix]: 'Short control value', [field]: 'Exact long field value' });
    await page.goto('./' + kind.toLowerCase() + '-viewer-en.html');
    await page.getByLabel(lines ? 'Choose JSONL/NDJSON file' : 'Choose JSON file', { exact: true }).setInputFiles({
      name: 'long-field.' + kind.toLowerCase(), mimeType: lines ? 'application/x-ndjson' : 'application/json',
      buffer: Buffer.from(lines ? '{"title":"Earlier record"}\n' + record : record),
    });
    await mode(page, 'Tree diagram');
    const jump = page.getByRole('button', { name: lines ? 'Jump to a record' : 'Jump to a field', exact: true });
    const input = page.getByLabel(lines ? 'Record number or field in the current record' : 'Field name or path');
    if (lines) {
      await jump.click();
      await input.fill('２');
      await input.press('Enter');
      await expect(input).toBeHidden();
    }
    await jump.click();
    await expect(input).toBeFocused();
    await page.keyboard.insertText(pointer);
    await input.press('Enter');
    await expect(input).toBeHidden();
    await expect(diagram(page).locator('.node-selected')).toContainText('Exact long field value', { timeout: 3000 });
    await expect(card(page, prefix).locator('.node-body')).not.toHaveAttribute('aria-current', 'true');
  });
}

test('switches tree orientation and edits a text value directly from the card', async ({ page }) => {
  await open(page);
  await file(page, 'letters.json', '{"note":"Say hello","group":{"first":1,"second":2}}');
  await page.getByRole('button', { name: 'Arrange left to right' }).click();
  const main = await page.locator('.node-root').boundingBox();
  const child = await card(page, 'note').boundingBox();
  expect(child.x).toBeGreaterThan(main.x + main.width);
  const [diagramCopy] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download visible diagram as PNG' }).click()]);
  expect((await readFile(await diagramCopy.path())).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await card(page, 'note').locator('.node-body').dblclick();
  const text = page.getByRole('textbox', { name: 'Text value' });
  await expect(text).toHaveValue('Say hello');
  await text.fill('Hello, "mint"');
  await page.getByRole('button', { name: 'Apply edit' }).click();
  expect(JSON.parse(await download(page)).note).toBe('Hello, "mint"');
});

test('keeps existing line endings while editing a multiline JSONL text value', async ({ page }) => {
  const note = 'North gate\r\n\rConfirm seals\rLegacy slot\nOpen for inbound';
  const unchanged = '{ "id": "00042", "note": "Keep this row" }  \r\n';
  const record = (text) => '{"id":"00017","quantity":9007199254740993,"note":' + JSON.stringify(text) + '}\r\n';
  const original = record(note) + unchanged;
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'Line handoff.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(original),
  });
  await mode(page, 'Tree diagram');
  const selected = card(page, 'note').locator('.node-body');
  await selected.click();
  await page.getByRole('complementary', { name: 'Selected content' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
  const text = editor.getByRole('textbox', { name: 'Text value', exact: true });
  await expect(text).toHaveValue(note.replace(/\r\n?/gu, '\n'));
  await text.press('Control+Home');
  await text.press('End');
  await text.press('Delete');
  const at = (await text.inputValue()).indexOf('Legacy slot') + 'Legacy'.length;
  await text.evaluate((input, position) => input.setSelectionRange(position, position), at);
  await text.press('Enter');
  await text.press('Control+End');
  await page.keyboard.type('!');

  const edited = 'North gate\rConfirm seals\rLegacy\n slot\nOpen for inbound!';
  await editor.getByRole('button', { name: 'Edit as JSON', exact: true }).click();
  const raw = editor.getByRole('textbox', { name: 'JSON value', exact: true });
  await expect(raw).toHaveValue(JSON.stringify(edited));
  const explicit = edited.replace('Confirm seals\r', 'Confirm seals\r\n');
  await raw.fill(JSON.stringify(explicit));
  await editor.getByRole('button', { name: 'Apply edit', exact: true }).click();
  await expect(selected).toContainText('Open for inbound!');
  expect(await download(page)).toBe(record(explicit) + unchanged);
  await page.getByRole('button', { name: 'Undo edit', exact: true }).click();
  await expect(selected).not.toContainText('Open for inbound!');
  expect(await download(page)).toBe(original);
});

test('native text undo restores the line endings at the start of simple editing', async ({ page }) => {
  const initial = 'A\r\nB';
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({ name: 'Undo note.jsonl', mimeType: 'application/x-ndjson',
    buffer: Buffer.from(JSON.stringify({ note: initial }) + '\n') });
  await mode(page, 'Tree diagram');
  await card(page, 'note').locator('.node-body').click();
  await page.getByRole('complementary', { name: 'Selected content' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
  const text = editor.getByRole('textbox', { name: 'Text value', exact: true });
  const raw = editor.getByRole('textbox', { name: 'JSON value', exact: true });
  async function undoDeletion(expected) {
    await expect(text).toHaveValue('A\nB');
    await text.evaluate((input) => input.setSelectionRange(1, 1));
    await text.press('Delete');
    await expect(text).toHaveValue('AB');
    await text.press('ControlOrMeta+z');
    await expect(text).toHaveValue('A\nB');
    await editor.getByRole('button', { name: 'Edit as JSON', exact: true }).click();
    await expect(raw).toHaveValue(JSON.stringify(expected));
  }
  await undoDeletion(initial);
  const revised = 'A\rB';
  await raw.fill(JSON.stringify(revised));
  await editor.getByRole('button', { name: 'Simple input', exact: true }).click();
  await undoDeletion(revised);
  await editor.getByRole('button', { name: 'Apply edit', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(await download(page)).toBe(JSON.stringify({ note: revised }) + '\n');
});

const plantNotes = '{"title":"Mint","status":"review","note":"Water today"}\nbad\n{"title":"Aloe","status":"done","note":"Water today"}\n';

test('previews a bulk edit, applies it to filtered lines and downloads the current results as CSV', async ({ page }) => {
  await open(page);
  await file(page, 'plant-notes.jsonl', plantNotes);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByLabel('Field', { exact: true }).fill('status');
  await page.getByLabel('Value', { exact: true }).fill('review');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rail(page).getByText('Matching records (1)')).toBeVisible();
  await mode(page, 'Edit multiple values');
  await page.getByLabel('Find text').fill('Water today');
  await page.getByLabel('Replace with').fill('Water tomorrow');
  await page.getByRole('button', { name: 'Preview changes' }).click();
  await expect(page.getByRole('region', { name: 'Edit preview' })).toContainText('Values to update (1)');
  await page.getByRole('button', { name: 'Apply changes' }).click();
  await expect(page.getByText('Values updated (1). You can undo this change.')).toBeVisible();
  const edited = await download(page);
  expect(edited).toContain('"note":"Water tomorrow"');
  expect(edited).toContain('"title":"Aloe","status":"done","note":"Water today"');
  await expect(rail(page).getByText('Matching records (1)')).toBeVisible();
  await mode(page, 'Download another format');
  await page.getByLabel('Columns', { exact: false }).fill('title\nnote');
  const [exported] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Create download' }).click()]);
  const csv = await readFile(await exported.path(), 'utf8');
  expect(csv.replace(/^\uFEFF/, '')).toBe('title,note\r\nMint,Water tomorrow\r\n');
  await page.getByRole('button', { name: 'Undo edit' }).click();
  expect(await download(page)).not.toContain('Water tomorrow');
});

test('exports JSONL to XLSX by touch on a short Arabic phone with enlarged text', async ({ browser, baseURL }, info) => {
  const type = browser.browserType();
  const options = info.project.use.launchOptions || {};
  const enlarged = type.name() === 'chromium' ? await type.launch({
    ...options, args: [...(options.args || []), '--blink-settings=minimumFontSize=22'],
  }) : null;
  const context = await (enlarged || browser).newContext({ baseURL, viewport: { width: 320, height: 568 },
    locale: 'ar', isMobile: true, hasTouch: true });
  try {
    const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
    const page = await context.newPage();
    await page.goto('./jsonl-viewer-ar.html');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.getByLabel(messages['Choose JSONL/NDJSON file'], { exact: true }).setInputFiles({
      name: 'mobile-records.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"id":"0017","count":6}\n{"id":"0249","count":9}\n'),
    });
    const workflows = page.locator('.reader-workflows');
    const more = workflows.getByRole('button', { name: messages.More ?? 'More', exact: true });
    await more.tap();
    const reading = workflows.getByRole('button', { name: messages['Download another format'], exact: true });
    await expect(reading).toBeVisible();
    await expect.poll(() => reading.evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    })).toBe(true);
    await reading.tap();
    const exportDialog = page.getByRole('dialog', { name: messages['Download another format'], exact: true });
    await exportDialog.getByLabel(messages['File format'], { exact: true }).selectOption('xlsx');
    const [download] = await Promise.all([page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: messages['Create download'], exact: true }).tap()]);
    expect(download.suggestedFilename()).toBe('mobile-records.xlsx');
    const bytes = await readFile(await download.path());
    const { book } = await Workbook.open(new File([bytes], download.suggestedFilename()));
    expect(book.value({ row: 1, col: 0 }).cell).toMatchObject({ raw: '0017', type: 's' });
    expect(book.value({ row: 2, col: 0 }).cell).toMatchObject({ raw: '0249', type: 's' });
    await expect(page.getByRole('heading', { name: 'mobile-records', exact: true })).toBeVisible();
    await expect(more).toBeFocused();
  } finally {
    await context.close();
    await enlarged?.close();
  }
});

test('exports a literal JSON Pointer column with trailing whitespace and trims dot paths', async ({ page }, evidence) => {
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'routes.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(
      '{"code":"0017","code ":"0042","status":"Accepted"}\n{"code":"0018","code ":"0009","status":"Pending"}\n'),
  });
  await mode(page, 'Download another format');
  const exporter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await exporter.getByLabel('File format', { exact: true }).selectOption('csv');
  await exporter.getByLabel('Columns', { exact: false }).fill('/code \r\n  $.status  \r\n');
  const [copy] = await Promise.all([page.waitForEvent('download'),
    exporter.getByRole('button', { name: 'Create download', exact: true }).click()]);
  if (process.env.STRATA_SAVE_EVIDENCE) await copy.saveAs(evidence.outputPath('routes.csv'));
  expect(copy.suggestedFilename()).toBe('routes.csv');
  const csv = await readFile(await copy.path(), 'utf8');
  expect(csv).toBe('\uFEFF/code ,$.status\r\n0042,Accepted\r\n0009,Pending\r\n');
});

test('waits for the JSONL filter before opening result-scoped file tools', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', (event) => {
          const result = event.data.value;
          if (!result?.counts || !Number.isInteger(result.available)) return;
          // The worker scans real records. Deliver the result after observing the waiting UI.
          event.stopImmediatePropagation();
          window.releaseJsonlFilter = () => this.onmessage(event);
        });
      }
    };
  });
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'plant-notes.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(plantNotes),
  });
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see' });
  await filter.getByLabel('Field', { exact: true }).fill('status');
  await filter.getByLabel('Value', { exact: true }).fill('missing');
  await filter.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof window.releaseJsonlFilter)).toBe('function');
  const actions = page.locator('.reader-workflows');
  const edit = actions.getByRole('button', { name: 'Edit multiple values', exact: true });
  const convert = actions.getByRole('button', { name: 'Download another format', exact: true });
  await expect(actions.getByRole('status')).toHaveText('Finding matches…');
  await expect(edit).toBeDisabled();
  await expect(convert).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Read as a table', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Download copy', exact: true })).toBeEnabled();

  await page.evaluate(() => window.releaseJsonlFilter());
  await expect(rail(page).getByText('Matching records (0)')).toBeVisible();
  await expect(actions.getByRole('status')).toHaveCount(0);
  await expect(edit).toBeEnabled();
  await convert.click();
  const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(dialog.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await dialog.getByLabel('Columns', { exact: false }).fill('title');
  const [copy] = await Promise.all([page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Create download', exact: true }).click()]);
  expect(copy.suggestedFilename()).toBe('plant-notes-matches.csv');
  expect(await readFile(await copy.path(), 'utf8')).toBe('\uFEFFtitle\r\n');
  expect(await download(page)).toBe(plantNotes);
});

test('shows a small JSONL record in bytes without changing a filename containing units', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  const buffer = Buffer.from(JSON.stringify({ text: 'A'.repeat(44) }));
  expect(buffer.byteLength).toBe(55);
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: '128 MiB.jsonl', mimeType: 'application/x-ndjson', buffer,
  });
  const heading = page.locator('.document-name');
  await expect(heading.getByRole('heading')).toHaveText('128 MiB');
  await expect(heading).toContainText('55 B');
  await expect(heading.getByText('1 record', { exact: true })).toBeVisible();
});

test('stops a JSONL conversion without losing settings or delivering its late result', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.conversionResults = [];
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', (event) => {
          const result = event.data.value;
          if (!(result?.blob instanceof Blob) || !Number.isInteger(result.written)) return;
          // Hold the real conversion replies so the first can arrive during the retry.
          event.stopImmediatePropagation();
          window.conversionResults.push(() => this.onmessage(event));
        });
      }
    };
  });
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'plant-notes.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(plantNotes),
  });
  await mode(page, 'Download another format');
  const converter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  const format = converter.getByLabel('File format', { exact: true });
  const fields = converter.getByLabel('Columns', { exact: false });
  const create = converter.getByRole('button', { name: 'Create download', exact: true });
  const stop = converter.getByRole('button', { name: 'Stop', exact: true });
  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));

  await format.selectOption('xlsx');
  await fields.fill('note\ntitle');
  await create.click();
  await expect.poll(() => page.evaluate(() => window.conversionResults.length)).toBe(1);
  await stop.click();
  await expect(converter).toBeVisible();
  await expect(format).toHaveValue('xlsx');
  await expect(fields).toHaveValue('note\ntitle');
  await expect(create).toBeEnabled();

  await format.selectOption('csv');
  await create.click();
  await expect.poll(() => page.evaluate(() => window.conversionResults.length)).toBe(2);
  await page.evaluate(() => {
    window.conversionResults.shift()();
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  });
  await expect(stop).toBeVisible();
  await expect(create).toBeDisabled();
  expect(downloads).toEqual([]);

  const [retried] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.conversionResults.shift()())]);
  await expect(converter).toBeHidden();
  const csv = await readFile(await retried.path(), 'utf8');
  expect(csv.replace(/^\uFEFF/, '')).toBe('note,title\r\nWater today,Mint\r\nWater today,Aloe\r\n');
  expect(downloads).toEqual(['plant-notes.csv']);

  await mode(page, 'Download another format');
  await converter.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(converter).toBeHidden();
});

test('switching away from CSV ignores hidden columns without losing the draft', { tag: '@file-compat' }, async ({ page }) => {
  const prices = '{"unit price":9007199254740993123}\n{"unit price":84}\n';
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'prices.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(prices),
  });
  for (const destination of ['json', 'jsonl']) {
    await mode(page, 'Download another format');
    const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
    const format = dialog.getByLabel('File format', { exact: true });
    const fields = dialog.getByLabel('Columns', { exact: false });
    await format.selectOption('csv');
    await fields.fill('unit price');
    await format.selectOption(destination);
    await expect(fields).toHaveCount(0);
    await format.selectOption('xlsx');
    await expect(fields).toHaveValue('unit price');
    await format.selectOption(destination);
    const [copy] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }),
      dialog.getByRole('button', { name: 'Create download', exact: true }).click()]);
    expect(copy.suggestedFilename()).toBe('prices.' + destination);
    const expected = destination === 'jsonl' ? prices : '[\n' + prices.trimEnd().replace('\n', ',\n') + '\n]\n';
    expect(await readFile(await copy.path(), 'utf8')).toBe(expected);
    await expect(dialog).toBeHidden();
  }
});

test('keeps sorted JSONL download settings when a generated record crosses the line limit', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:/u, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const first = '{"title":"First record","group":"keep","rank":1}';
  const middle = '{"title":"Excluded record","group":"skip","rank":9}';
  const template = '{"title":"Full final record","group":"keep","rank":2,"text":""}';
  const available = 8 * 1024 * 1024 - Buffer.byteLength(template);
  const text = '雪'.repeat(Math.floor(available / 3)) + 'a'.repeat(available % 3);
  const last = template.replace('""}', '"' + text + '"}');
  const source = [first, middle, last].join('\n');
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'sorted-boundary.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(source),
  });
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see' });
  await filter.getByLabel('Field', { exact: true }).fill('group');
  await filter.getByLabel('Value', { exact: true }).fill('keep');
  await filter.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(rail(page).getByText('Matching records (2)')).toBeVisible();
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByLabel('Sort by field').fill('rank');
  await page.getByLabel('Direction').selectOption('true');
  await page.getByRole('button', { name: 'Apply order' }).click();
  await expect(rail(page).locator('.rail-item').first()).toContainText('Full final record');

  const downloads = [];
  page.on('download', (copy) => downloads.push(copy.suggestedFilename()));
  await mode(page, 'Download another format');
  const converter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  const scope = converter.getByLabel('Scope', { exact: true });
  const format = converter.getByLabel('File format', { exact: true });
  const create = converter.getByRole('button', { name: 'Create download', exact: true });
  await expect(scope).toHaveValue('results');
  await format.selectOption('jsonl');
  await create.click();
  const error = converter.getByRole('alert');
  await expect(error).toContainText('A converted JSONL record can contain up to 8.3 MB, including its line ending.');
  await expect(error).toContainText('Record 3');
  await expect(scope).toHaveValue('results');
  await expect(format).toHaveValue('jsonl');
  await expect(create).toBeEnabled();
  expect(downloads).toEqual([]);

  await format.selectOption('json');
  const [copy] = await Promise.all([page.waitForEvent('download'), create.click()]);
  expect(copy.suggestedFilename()).toBe('sorted-boundary-matches.json');
  const records = JSON.parse(await readFile(await copy.path(), 'utf8'));
  expect(records.map(({ rank }) => rank)).toEqual([2, 1]);
  expect(records[0].text === text).toBe(true);
  await expect(converter).toBeHidden();
  expect(await download(page) === source).toBe(true);
});

test('returns keyboard focus to the action that opened a JSONL file tool', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'plant-notes.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(plantNotes),
  });
  for (const [name, closeWithEscape] of [['Download another format', true], ['Edit multiple values', false]]) {
    const trigger = page.getByRole('button', { name, exact: true });
    await trigger.press('Enter');
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeVisible();
    if (closeWithEscape) await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page.getByRole('heading', { name: 'plant-notes', exact: true })).toBeVisible();
  }
});

test('finds structural differences in two JSON files and opens a changed field', async ({ page }) => {
  await open(page);
  const source = '{"color":"sage","retired":true,"nested":{"id":9007199254740997}}';
  await file(page, 'left.json', source);
  await card(page, 'nested').locator('.node-body').click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toBeVisible();
  await mode(page, 'Compare differences');
  const comparison = page.getByLabel('Choose a JSON file to compare');
  await comparison.setInputFiles({ name: 'same.json', mimeType: 'application/json', buffer: Buffer.from(source) });
  await expect(page.getByText('The values match')).toBeVisible();
  await comparison.setInputFiles({
    name: 'right.json', mimeType: 'application/json', buffer: Buffer.from('{"color":"mint","number":2,"nested":{"id":9007199254740997}}'),
  });
  await expect(page.getByRole('button', { name: 'All 3', exact: true })).toBeVisible();
  const comparisonPanel = page.getByRole('dialog', { name: 'Compare differences', exact: true });
  await comparisonPanel.getByRole('button', { name: 'Added 1', exact: true }).click();
  await comparison.setInputFiles({ name: 'right.json', mimeType: 'application/json', buffer: Buffer.from('{"color":') });
  await expect(comparisonPanel.getByRole('alert')).toContainText('The comparison file is not valid JSON.');
  await comparison.setInputFiles({
    name: 'right.json', mimeType: 'application/json', buffer: Buffer.from(source.replace('sage', 'mint')),
  });
  await expect(comparisonPanel.getByRole('button', { name: 'All 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await comparisonPanel.getByRole('button', { name: 'Added 0', exact: true }).click();
  await expect(comparisonPanel.getByRole('button', { name: 'Added 0', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const noMatches = comparisonPanel.getByRole('status').filter({ hasText: 'No matches' });
  await expect(noMatches).toBeVisible();
  await expect(comparisonPanel.getByRole('table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Changed 1', exact: true }).click();
  await expect(noMatches).toHaveCount(0);
  await expect(page.locator('.diff-grid tbody tr')).toHaveCount(1);
  await expect(page.locator('.diff-grid tbody tr')).toContainText('mint');
  await page.locator('.diff-grid').getByRole('button', { name: '$.color', exact: true }).click();
  await expect(page.locator('.node-selected')).toContainText('color');
});

test('suggests a repair for an invalid JSON file and opens the reviewed copy locally', async ({ page }) => {
  await open(page);
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'stems.json', mimeType: 'application/json', buffer: Buffer.from("{name: 'Mint', count: 2,}"),
  });
  const dialog = page.getByRole('dialog', { name: 'This JSON needs a repair' });
  await dialog.getByRole('button', { name: 'Suggest a repair' }).click();
  await expect(dialog.getByRole('textbox', { name: /Suggested draft/ })).toHaveValue(/"name": "Mint"/);
  await dialog.getByRole('button', { name: 'Open revised copy' }).click();
  await expect(page.getByRole('heading', { name: 'stems', exact: true })).toBeVisible();
  await mode(page, 'Tree diagram');
  await expect(card(page, 'name')).toContainText('Mint');
});

test('generates and checks JSON Schema in the local worker', async ({ page }) => {
  // The dedicated worker does not inherit the page's compatibility helpers.
  let bundledWorker = false;
  await page.context().route(/\/assets\/schema\.worker-[\w-]+\.js$/u, async route => {
    const response = await route.fetch();
    bundledWorker = true;
    await route.fulfill({ response, body: 'delete Map.groupBy; delete Promise.withResolvers;\n' + await response.text() });
  });
  await open(page);
  await file(page, 'mint-plants.json', '{"name":"Mint","count":2}');
  await mode(page, 'Check against a schema');
  await page.getByRole('button', { name: 'Generate from this example' }).click();
  const schema = page.getByRole('textbox', { name: 'JSON Schema' });
  await expect(schema).toHaveValue(/required/);
  await page.getByRole('button', { name: 'Validate selection' }).click();
  const results = page.getByRole('region', { name: 'Schema check results' });
  await expect(results).toContainText('The content matches this schema.');
  await schema.fill('{"properties":{"count":{"minimum":3}}}');
  await page.getByRole('button', { name: 'Validate selection' }).click();
  await expect(results).toContainText('Schema issues (1)');
  await expect(results).toContainText('$.count');
  await expect(results).toContainText('The value is below the allowed minimum.');
  await expect(results).toContainText('/count');
  if (await page.locator('script[type=module][src*="/assets/"]').count()) expect(bundledWorker).toBe(true);
});

test('matches a literal reference field in JSON data using the local schema worker', async ({ page }) => {
  await open(page);
  await file(page, 'invoice.json', '{"$ref":"invoice/127"}');
  await mode(page, 'Check against a schema');
  const schema = page.getByRole('textbox', { name: 'JSON Schema' });
  const validate = page.getByRole('button', { name: 'Validate selection' });
  const results = page.getByRole('region', { name: 'Schema check results' });
  await schema.fill('{"const":{"$ref":"invoice/127"}}');
  await validate.click();
  await expect(results).toContainText('The content matches this schema.');
  await schema.fill('{"const":{"$ref":"invoice/128"}}');
  await validate.click();
  await expect(results).toContainText('Schema issues (1)');
  await schema.fill('{"$ref":"invoice/127"}');
  await validate.click();
  await expect(schema).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Put referenced definitions in $defs in this schema.')).toBeVisible();
});

test('seeks late JSONL records without rendering the whole file', async ({ page }) => {
  await open(page);
  const text = Array.from({ length: 20000 }, (_, index) => '{"name":"Note ' + (index + 1) + '","count":' + index + '}').join('\n');
  await file(page, 'notes.jsonl', text);
  await page.getByRole('button', { name: 'Jump to a record', exact: true }).click();
  await page.getByLabel('Record number or field in the current record').fill('19999');
  await page.getByRole('button', { name: 'Jump', exact: true }).click();
  await expect(diagram(page).locator('.node-root')).toContainText('Note 19999');
  await expect(rail(page).locator('.rail-item')).toHaveCount(25);
});

test('renders, searches and exports a PDF from the static build', async ({ page }) => {
  await open(page);
  await example(page, 'Field notes');
  await expect(page.getByRole('heading', { name: 'reading-field-notes', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to reading', exact: true }).click();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await page.getByRole('button', { name: 'Reading the source', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open page jump' })).toHaveAttribute('data-page-count', '2 / 2');
  await page.getByRole('button', { name: 'Reading', exact: true }).click();
  await expect(page.getByRole('article')).toContainText('Reading the source');
  await page.getByRole('button', { name: 'Find text in PDF', exact: true }).click();
  await page.getByLabel('Find PDF text').fill('field notes');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Page details', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export text' }).click()]);
  expect(await readFile(await download.path(), 'utf8')).toContain('Reading the source');
});

test('the document storage guard rejects unknown entries and invalid feedback values', async ({ page }) => {
  await page.goto('./?lang=en');
  await page.evaluate(() => {
    sessionStorage.setItem('fellowera.feedback.completed', '1');
    sessionStorage.setItem('fellowera.feedback.prompt', 'seen');
    localStorage.setItem('fellowera.feedback.quietUntil', String(Date.now() + 30 * 86_400_000));
  });
  expect(await documentStorage(page)).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
  await page.evaluate(() => {
    sessionStorage.setItem('fellowera.feedback.completed', 'sample.pdf');
    sessionStorage.setItem('fellowera.feedback.prompt', '20001');
    sessionStorage.setItem('fellowera.feedback.extra', '1');
    localStorage.setItem('fellowera.feedback.quietUntil', 'sample.pdf');
    localStorage.setItem('document', '1');
  });
  expect(await documentStorage(page)).toEqual({ local: 2, session: 3, dbs: 0, caches: 0 });
});

test('keeps a dropped document in memory and clears it when the session closes', async ({ page }) => {
  await open(page);
  const requests = [];
  page.on('request', (request) => requests.push({ method: request.method(), url: request.url() }));
  const transfer = await page.evaluateHandle(() => {
    const payload = new DataTransfer();
    payload.items.add(new File(['{"s":"local-sentinel"}'], 'memory.json', { type: 'application/json' }));
    return payload;
  });
  await page.locator('body').dispatchEvent('dragenter', { dataTransfer: transfer });
  await expect(page.getByText('Drop to open')).toBeVisible();
  await page.locator('body').dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
  await expect(page.getByRole('heading', { name: 'memory', exact: true })).toBeVisible();
  await mode(page, 'Tree diagram');
  await expect(card(page, 's')).toContainText('local-sentinel');
  await page.getByRole('button', { name: 'Close file', exact: true }).click();
  await expect(page.locator('.home-hero').getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('local-sentinel')).toHaveCount(0);
  const storage = await documentStorage(page);
  expect(storage).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
  expect(requests.every(({ method, url }) => method === 'GET' && url.startsWith(new URL(page.url()).origin + '/'))).toBe(true);
});

test('fits a mobile viewport, opens records and supports click-based branch movement', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const navigation = page.getByRole('button', { name: 'Open file navigation', exact: true });
  await navigation.click();
  await rail(page).getByRole('button', { name: /Alderlock/ }).click();
  await expect(page.getByRole('complementary', { name: 'File navigation' })).toBeHidden();
  await expect(diagram(page).locator('.node-root')).toContainText('Alderlock');

  await file(page, 'touch.json', '{"from":{"cup":1},"to":{}}');
  await page.getByRole('button', { name: 'Fit visible tree' }).click();
  const expand = page.getByRole('button', { name: 'Expand from', exact: true });
  if (await expand.isVisible()) await expand.click();
  await page.getByRole('button', { name: 'Move cup' }).click();
  await expect(page.getByText('Choose a destination group to move this branch into.')).toBeVisible();
  await card(page, 'to').locator('.node-body').click();
  await expect(page.getByText('Branch moved. You can undo the change.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('reports measured file progress and time in English before a language is selected', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, locale: 'zh-CN', viewport: { width: 390, height: 844 } });
  try {
    await page.route(/\/document\.worker(?:[.?-]|$)/u, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()) + `
        const nativeSlice = File.prototype.slice;
        File.prototype.slice = function (...range) {
          const slice = nativeSlice.apply(this, range);
          if (this.name === 'progress.jsonl') {
            const read = slice.arrayBuffer.bind(slice);
            slice.arrayBuffer = async () => {
              await new Promise((resolve) => setTimeout(resolve, 300));
              return read();
            };
          }
          return slice;
        };
      ` });
    });
    const line = JSON.stringify({ item: 'x'.repeat(8192) }) + '\n';
    const file = { name: 'progress.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(line.repeat(3072)) };
    await page.goto('./');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.getByLabel('Choose a local file').setInputFiles(file);
    const meter = page.getByRole('progressbar', { name: 'File reading progress' });
    await expect(meter).toHaveAttribute('aria-valuetext', /^[1-9]\d?% · About .+ remaining(?: · Elapsed .+)?$/u);
    await expect(page.getByRole('heading', { name: 'progress', exact: true })).toBeVisible();
    await expect(meter).toHaveCount(0);

    await page.goto('./?lang=zh');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await page.getByLabel('选择本地文件').setInputFiles(file);
    await expect(page.getByRole('progressbar', { name: '文件读取进度' }))
      .toHaveAttribute('aria-valuetext', /^[1-9]\d?% · 预计还需 .+$/u);
    await expect(page.getByRole('heading', { name: 'progress', exact: true })).toBeVisible();
  } finally { await page.close(); }
});
