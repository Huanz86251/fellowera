import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { typedBookmarkDestinationsPdf } from '../pdf-bookmark-destination-types-fixture.mjs';
import { bookmarkedPdf } from '../pdf-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const outline = (page) => page.getByRole('complementary', { name: 'Browse document' });
const inspector = (page) => page.getByRole('complementary', { name: 'Edit options' });
const row = (root, name) => button(root, name).locator('..');
const editPage = (page) => page.locator('.edit-page-list [aria-current="page"]');
const evidence = process.env.STRATA_BOOKMARK_EVIDENCE;

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Bookmarked reference.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function exported(page, label = 'Download PDF') {
  const download = page.waitForEvent('download');
  await button(page, label).click();
  const event = await download;
  return readFile(await event.path());
}

async function capture(page, filename) {
  if (evidence) await page.screenshot({ path: join(evidence, filename), animations: 'disabled' });
}

test('opens the two typed bookmark destinations after saving a renamed bookmark', async ({ page, context }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const legacy = 'Kept legacy same spelling';
  const renamed = 'Legacy destination kept after rename';
  const source = Buffer.from(await typedBookmarkDestinationsPdf());
  await writeFile(proof.outputPath('typed-bookmarks-source.pdf'), source);

  async function follow(reader, label, target) {
    await button(outline(reader), label).click();
    await expect(reader.locator('.pdf-location-count')).toHaveText(`Page ${target} of 4`);
  }
  async function checkCollision(reader, title) {
    const modern = 'Removed modern child';
    await follow(reader, 'Front', 1);
    if (!await button(outline(reader), modern).isVisible()) await button(outline(reader), 'Expand Removed direct parent').click();
    await follow(reader, modern, 2);
    await follow(reader, 'Front', 1);
    await follow(reader, title, 3);
  }
  await open(page, source);
  await checkCollision(page, legacy);
  await follow(page, 'Removed legacy', 2);
  await follow(page, 'Kept modern', 4);
  await expect(outline(page).getByRole('link', { name: 'External bookmark', exact: true }))
    .toHaveAttribute('href', 'https://example.invalid/outline');

  await button(outline(page), 'Edit bookmarks').click();
  const panel = inspector(page);
  await button(panel, legacy).click();
  await button(panel, 'Edit bookmark').click();
  const dialog = page.getByRole('dialog', { name: 'Edit bookmark', exact: true });
  await expect(dialog.getByLabel('Destination')).toHaveValue('keep');
  await dialog.getByLabel('Bookmark title').fill(renamed);
  await button(dialog, 'Save bookmark').click();
  await expect(button(panel, renamed)).toBeVisible();
  const output = await exported(page);
  await writeFile(proof.outputPath('typed-bookmarks-saved.pdf'), output);
  await button(page, 'Undo PDF edit').click();
  await expect(button(panel, legacy)).toBeVisible();
  const restored = await exported(page);
  await writeFile(proof.outputPath('typed-bookmarks-undone.pdf'), restored);
  expect(restored).toEqual(source);

  const reopened = await context.newPage();
  try {
    await open(reopened, output);
    await checkCollision(reopened, renamed);
  } finally { await reopened.close(); }
});

test('keeps retained bookmark rows from opening stale destinations during a refresh', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const requests = [];
    window.pauseOutlineRead = false;
    window.pendingOutlineReads = () => requests.length;
    window.resumeOutlineRead = () => {
      window.pauseOutlineRead = false;
      for (const send of requests.splice(0)) send();
    };
    window.Worker = class extends NativeWorker {
      postMessage(message, ...args) {
        if (message?.kind === 'outline.read' && window.pauseOutlineRead) {
          requests.push(() => super.postMessage(message, ...args));
          return;
        }
        super.postMessage(message, ...args);
      }
    };
  });
  await open(page, await bookmarkedPdf());
  await button(outline(page), 'Edit bookmarks').click();
  const panel = inspector(page);
  const target = button(panel, 'Quick checks');
  const appendix = button(panel, 'Appendix');
  const source = button(panel, 'Source documentation');
  await target.click();
  await expect(editPage(page)).toHaveText('Page 2');
  await expect(source).toBeEnabled();

  await button(panel, 'Edit bookmark').click();
  const dialog = page.getByRole('dialog', { name: 'Edit bookmark', exact: true });
  await dialog.getByLabel('Destination').selectOption('page');
  await dialog.getByLabel('Page number (1–8)', { exact: true }).fill('7');
  await page.evaluate(() => { window.pauseOutlineRead = true; });
  await button(dialog, 'Save bookmark').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.pendingOutlineReads())).toBe(1);
  await expect(target).toBeVisible();
  await appendix.press('Enter');
  await expect(editPage(page)).toHaveText('Page 2');
  await expect(appendix).toBeFocused();
  await expect(appendix).toBeDisabled();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toBeDisabled();
  await expect(panel.getByText('Reading bookmarks…', { exact: true })).toBeVisible();

  await page.evaluate(() => window.resumeOutlineRead());
  await expect(appendix).toBeEnabled();
  await expect(appendix).toBeFocused();
  await expect(source).toBeEnabled();
  await target.click();
  await expect(editPage(page)).toHaveText('Page 7');

  await button(page, 'Undo PDF edit').click();
  await target.click();
  await expect(editPage(page)).toHaveText('Page 2');
  await button(page, 'Redo PDF edit').click();
  await target.click();
  await expect(editPage(page)).toHaveText('Page 7');
});

test('inserts selected pages and their grouped bookmarks as one undoable change', async ({ page }) => {
  const source = await bookmarkedPdf();
  await open(page, source);
  await button(page, 'Edit PDF').click();
  await button(page.getByRole('navigation', { name: 'PDF editing tools' }), 'Organize pages').click();
  await button(inspector(page), 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview' });
  await overview.getByLabel('Insert another PDF', { exact: true }).setInputFiles({
    name: 'Donor notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  const importer = page.getByRole('dialog', { name: 'Insert selected PDF pages' });
  const bookmarks = importer.locator('summary', { hasText: 'Source bookmarks' });
  await bookmarks.click();
  const search = importer.getByRole('searchbox', { name: 'Search bookmarks' });
  await search.fill('Quick CHECKS');
  await button(importer, 'Quick checks').click();
  await expect(importer.locator('.page-import-full strong')).toHaveText('Source page 2');
  await expect(importer.locator('.page-import-full strong')).toBeFocused();
  await button(importer, 'Back to thumbnails').click();
  await expect(bookmarks).toBeFocused();
  await expect(search).toHaveValue('Quick CHECKS');
  await bookmarks.click();
  await importer.getByLabel('Source page range').fill('5,2');
  await button(importer, 'Select by range').click();
  await importer.getByLabel('Bookmarks in the result').selectOption('group');
  await expect(importer.getByRole('status')).toContainText('5 bookmarks will be added');
  await button(importer, 'Insert 2 pages').click();
  await expect(importer).toHaveCount(0);
  await expect(button(overview, 'Page 2')).toBeFocused();
  await button(overview, 'Return to editing').click();

  await (await editorPdfTool(page, 'Bookmarks')).click();
  await expect(button(inspector(page), 'Donor notes')).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  await expect(button(inspector(page), 'Donor notes')).toHaveCount(0);
  await expect(page.locator('.edit-page-list button')).toHaveCount(8);
  await button(page, 'Redo PDF edit').click();
  await expect(button(inspector(page), 'Donor notes')).toBeVisible();
  await expect(page.locator('.edit-page-list button')).toHaveCount(10);

  const loading = getDocument({ data: new Uint8Array(await exported(page)), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const items = await pdf.getOutline();
    expect(items.map(({ title }) => title)).toEqual(['Field guide', 'Source documentation', 'Appendix', 'Donor notes']);
    const donor = items.at(-1);
    expect(donor.count).toBeLessThan(0);
    expect(await pdf.getPageIndex(donor.dest[0])).toBe(1);
    const [section, site] = donor.items;
    expect(section.title).toBe('Field guide');
    expect(section.dest).toBeNull();
    expect(site.url).toBe('https://example.com/guide');
    const [precise, rotated] = section.items;
    expect(precise.title).toBe('Quick checks');
    expect(await pdf.getPageIndex(precise.dest[0])).toBe(2);
    expect(precise.dest.slice(1)).toEqual([{ name: 'XYZ' }, 40, 200, 2]);
    expect(rotated.title).toBe('交付记录');
    expect(await pdf.getPageIndex(rotated.dest[0])).toBe(1);
    expect((await pdf.getPage(2)).rotate).toBe(90);
    expect(items[0].items[0].dest).toBe('project-checks');
  } finally { await loading.destroy(); }
});

test('edits an embedded outline, keeps imported targets, and opens a precise destination after page reorder', async ({ page }) => {
  const original = await bookmarkedPdf();
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  await open(page, original);
  await button(outline(page), 'Collapse Field guide').click();
  await expect(button(outline(page), 'Quick checks')).toHaveCount(0);
  await outline(page).getByRole('searchbox', { name: 'Search bookmarks' }).fill('CHECKS');
  await expect(button(outline(page), 'Quick checks')).toBeVisible();
  await expect(button(outline(page), 'Appendix')).toHaveCount(0);
  await button(outline(page), 'Quick checks').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 8');
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  await expect(outline(page).getByRole('searchbox')).toHaveValue('CHECKS');
  await outline(page).getByRole('searchbox').clear();
  await expect(outline(page).getByRole('link', { name: 'Source documentation' })).toHaveAttribute('href', 'https://example.com/guide');
  await button(outline(page), 'Edit bookmarks').click();

  const panel = inspector(page);
  await button(panel, 'Quick checks').click();
  await button(panel, 'Edit bookmark').click();
  let dialog = page.getByRole('dialog', { name: 'Edit bookmark' });
  await expect(dialog.getByLabel('Bookmark title')).toBeFocused();
  await dialog.getByLabel('Bookmark title').fill('Checklist notes');
  await expect(dialog.getByLabel('Destination')).toHaveValue('keep');
  await button(dialog, 'Save bookmark').click();
  await expect(button(panel, 'Checklist notes')).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  await expect(button(panel, 'Quick checks')).toBeVisible();
  await button(page, 'Redo PDF edit').click();
  await expect(button(panel, 'Checklist notes')).toBeVisible();

  await button(panel, '交付记录').click();
  await expect(editPage(page)).toHaveText('Page 5');
  const canvas = page.locator('.edit-sheet img');
  await expect(canvas).toBeVisible();
  await expect(page.locator('.edit-sheet')).toHaveAttribute('aria-busy', 'false');
  const width = (await canvas.boundingBox()).width;
  // The old raster stays visible at its new size while a sharper one decodes.
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    const gate = Promise.withResolvers();
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      if (this.src.startsWith('blob:')) await gate.promise;
    };
    window.finishBookmarkZoom = () => {
      HTMLImageElement.prototype.decode = decode;
      gate.resolve();
    };
  });
  await page.getByLabel('Page zoom', { exact: true }).selectOption('2');
  await expect.poll(async () => (await canvas.boundingBox())?.width).toBeGreaterThan(width * 1.8);
  const stage = page.locator('.edit-stage');
  const wanted = await stage.evaluate((viewport) => {
    // The editor scrolls through a continuous run of pages. Offset within the active sheet.
    const active = viewport.querySelector('.edit-sheet').getBoundingClientRect();
    const frame = viewport.getBoundingClientRect();
    viewport.scrollBy(active.left - frame.left + 180, active.top - frame.top + 190);
    const paper = viewport.querySelector('.edit-sheet').getBoundingClientRect();
    const clipping = viewport.getBoundingClientRect();
    return { zoom: paper.width / 700, x: clipping.left - paper.left, y: clipping.top - paper.top };
  });
  expect(wanted.x).toBeGreaterThan(50);
  expect(wanted.y).toBeGreaterThan(50);
  await expect(page.locator('.edit-sheet')).toHaveAttribute('aria-busy', 'true');
  await button(panel, 'Add bookmark').click();
  dialog = page.getByRole('dialog', { name: 'Add bookmark' });
  await page.evaluate(() => window.finishBookmarkZoom());
  await expect(dialog.getByLabel('Destination').locator('option[value="view"]')).toHaveText('Current view of page 5');
  await expect(dialog.getByLabel('Bookmark title')).toBeFocused();
  await dialog.getByLabel('Bookmark title').fill('Inspection · 第五页');
  await dialog.getByLabel('Destination').selectOption('view');
  await dialog.getByLabel('Nest under “交付记录”').check();
  await dialog.getByText('Bookmark appearance').click();
  await dialog.getByLabel('Bold', { exact: true }).check();
  await dialog.getByLabel('Title color').fill('#246749');
  await capture(page, 'add-current-view.png');
  await button(dialog, 'Add bookmark').click();
  await expect(row(panel, 'Inspection · 第五页')).toHaveAttribute('data-bookmark-depth', '2');

  const before = row(panel, 'Appendix');
  const handle = row(panel, 'Inspection · 第五页').locator('[draggable=true]');
  // Scroll the drop row into view before pressing the mouse. Let the browser start
  // the native drag and show the insertion marker before releasing it.
  await before.scrollIntoViewIfNeeded();
  await handle.hover();
  const destination = await before.boundingBox();
  const x = destination.x + 32;
  const y = destination.y + 4;
  await page.mouse.down();
  try {
    await page.mouse.move(x, y, { steps: 10 });
    await page.mouse.move(x + 1, y);
    await expect(before).toHaveAttribute('data-drop', 'before');
  } finally {
    await page.mouse.up();
  }
  await expect(row(panel, 'Inspection · 第五页')).toHaveAttribute('data-bookmark-depth', '0');
  await button(panel, 'Field guide').click();
  await button(panel, 'Delete bookmark').click();
  dialog = page.getByRole('dialog', { name: 'Delete bookmark' });
  await expect(dialog).toContainText('2 nested bookmarks');
  await button(dialog, 'Delete bookmark').click();
  await expect(button(panel, 'Field guide')).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  await expect(button(panel, 'Checklist notes')).toBeVisible();

  await button(panel, 'Inspection · 第五页').click();
  await expect(editPage(page)).toHaveText('Page 5');
  await button(page.getByRole('navigation', { name: 'PDF editing tools' }), 'Organize pages').click();
  await button(panel, 'Move earlier').click();
  await expect(editPage(page)).toHaveText('Page 4');
  await (await editorPdfTool(page, 'Bookmarks')).click();
  await expect(row(panel, 'Inspection · 第五页')).toContainText('4');
  await capture(page, 'bookmarks-editor.png');
  const bytes = await exported(page);
  if (evidence) {
    await writeFile(join(evidence, 'browser-source.pdf'), original);
    await writeFile(join(evidence, 'browser-edited.pdf'), bytes);
  }
  const saved = await PDFDocument.load(bytes);
  expect(saved.getForm().getTextField('Project name').getText()).toBe('Old value');
  const dict = saved.catalog.lookup(PDFName.of('Outlines'), PDFDict);
  const fieldGuide = dict.lookup(PDFName.of('First'), PDFDict);
  const checklist = fieldGuide.lookup(PDFName.of('First'), PDFDict);
  expect(checklist.lookup(PDFName.of('Title')).decodeText()).toBe('Checklist notes');
  expect(checklist.lookup(PDFName.of('Dest')).decodeText()).toBe('project-checks');
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const items = await pdf.getOutline();
    expect(items.map(({ title }) => title)).toEqual(['Field guide', 'Source documentation', 'Inspection · 第五页', 'Appendix']);
    expect(items[1].url).toBe('https://example.com/guide');
    const added = items[2];
    expect(added.bold).toBe(true);
    expect([...added.color]).toEqual([36, 103, 73]);
    expect(await pdf.getPageIndex(added.dest[0])).toBe(3);
    const rotatedPage = await pdf.getPage(4);
    expect(rotatedPage.rotate).toBe(90);
    expect(rotatedPage.view).toEqual([15, 20, 545, 720]);
    const position = rotatedPage.getViewport({ scale: wanted.zoom }).convertToPdfPoint(wanted.x, wanted.y);
    expect(added.dest[1].name).toBe('XYZ');
    expect(added.dest[2]).toBeCloseTo(position[0], 0);
    expect(added.dest[3]).toBeCloseTo(position[1], 0);
    expect(added.dest[4]).toBeCloseTo(wanted.zoom, 2);
  } finally { await loading.destroy(); }

  await button(page, 'Back to reading').click();
  await expect(button(outline(page), 'Inspection · 第五页')).toBeVisible();
  await button(outline(page), 'Inspection · 第五页').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 4 of 8');
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  await expect.poll(() => page.locator('.pdf-stage').evaluate((stage) => stage.scrollTop)).toBeGreaterThan(50);
  await capture(page, 'bookmarks-reader.png');
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(discard, 'Keep editing').click();
  await expect(button(outline(page), 'Inspection · 第五页')).toBeVisible();
  await button(page, 'Close file').click();
  await button(discard, 'Discard changes').click();
  await expect(outline(page)).toHaveCount(0);
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(true);
});

test('on a narrow screen a move dialog places a whole branch without dragging', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await bookmarkedPdf());
  await button(page, 'Browse').click();
  await button(outline(page), 'Edit bookmarks').click();
  const panel = inspector(page);
  await expect(panel.getByRole('heading', { name: 'Bookmarks' })).toBeVisible();
  await button(panel, 'Field guide').click();
  await button(panel, 'Move bookmark').click();
  const dialog = page.getByRole('dialog', { name: 'Move bookmark' });
  await expect(button(dialog, 'Quick checks')).toHaveCount(0);
  await expect(button(dialog, 'Move bookmark')).toBeDisabled();
  await button(dialog, 'Appendix').click();
  await capture(page, 'bookmarks-mobile-move.png');
  await button(dialog, 'Move bookmark').click();
  await expect(row(panel, 'Field guide')).toHaveAttribute('data-bookmark-depth', '1');
  await expect(row(panel, 'Quick checks')).toHaveAttribute('data-bookmark-depth', '2');
  await button(page, 'Undo PDF edit').click();
  await expect(row(panel, 'Field guide')).toHaveAttribute('data-bookmark-depth', '0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('keeps the bookmark filter and branch choices while visiting another PDF navigation tab', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const bytes = await bookmarkedPdf();
  await open(page, bytes);
  const panels = page.getByRole('group', { name: 'Workspace panels' });
  const panel = outline(page);
  const navigation = panel.getByRole('group', { name: 'PDF navigation' });
  const filter = panel.getByRole('searchbox', { name: 'Search bookmarks' });
  const list = panel.getByRole('list', { name: 'Bookmark list' });
  await button(panels, 'Browse').click();
  await button(list, 'Collapse Field guide').click();
  await filter.fill('Quick CHECKS');
  await expect(button(list, 'Quick checks')).toBeVisible();

  await button(navigation, 'Thumbnails').click();
  await expect(filter).toBeHidden();
  await button(panel, 'View page 5').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 5 of 8');
  await button(panels, 'Browse').click();
  await button(navigation, 'Find').click();
  await expect(panel.getByRole('textbox', { name: 'Find PDF text' })).toBeFocused();
  await button(navigation, 'Outline').click();
  await expect(filter).toHaveValue('Quick CHECKS');
  await expect(button(list, 'Quick checks')).toBeVisible();
  await expect(button(list, 'Appendix')).toHaveCount(0);
  await button(list, 'Quick checks').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 8');
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  expect(await exported(page, 'Download this PDF')).toEqual(Buffer.from(bytes));

  await button(panels, 'Browse').click();
  await filter.fill('');
  await expect(button(list, 'Expand Field guide')).toBeVisible();
  await expect(button(list, 'Quick checks')).toHaveCount(0);
  await filter.fill('Appendix');
  await button(page, 'Close file').click();
  await open(page, await bookmarkedPdf({ count: 3 }));
  await button(panels, 'Browse').click();
  await expect(filter).toHaveValue('');
  await expect(button(list, 'Reference 0001')).toBeVisible();
});

test('indexes a long outline in bounded pages and finds an entry beyond the first 1,500 bookmarks', async ({ page }) => {
  await open(page, await bookmarkedPdf({ count: 2400, pageCount: 336 }));
  const panel = outline(page);
  await expect(panel.locator('.pdf-bookmark-row')).toHaveCount(72);
  await button(panel, 'Next bookmarks page').click();
  await expect(button(panel, 'Reference 0073')).toBeVisible();
  const search = panel.getByRole('searchbox', { name: 'Search bookmarks' });
  await search.fill('reference 2400');
  await expect(panel.locator('.pdf-bookmark-row')).toHaveCount(1);
  await button(panel, 'Reference 2400').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 48 of 336');
  await expect(search).toHaveValue('reference 2400');
  await button(panel, 'Edit bookmarks').click();
  await expect(inspector(page)).toContainText('2,400 total');
  await inspector(page).getByRole('searchbox', { name: 'Search bookmarks' }).fill('reference 2399');
  await expect(button(inspector(page), 'Reference 2399')).toBeVisible();
});
