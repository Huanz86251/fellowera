import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { inspectPdfProperties } from '../../src/pdf/document-properties.js';
import { openingViewFixture } from '../pdf-opening-view-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const canvasAt = (root, page) => root.getByLabel(`PDF page ${page}`, { exact: true }).locator('canvas');
const position = (page) => page.locator('.pdf-location-target');

async function open(page, bytes, name = 'Field brief.pdf', language = 'en') {
  await page.goto('./?lang=' + language);
  await chooseFile(page, bytes, name);
}

async function chooseFile(page, bytes, name) {
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.getByRole('heading', { name: name.replace(/\.pdf$/i, ''), level: 1, exact: true })).toBeVisible();
}

async function openSettings(page, language = 'en') {
  const zh = language === 'zh';
  await button(page, zh ? '查找 PDF 工具' : 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: zh ? '查找 PDF 工具' : 'Find a PDF tool' });
  const search = finder.getByRole('combobox');
  await search.fill(zh ? '起始页' : 'start page');
  await expect(finder.getByRole('option', { name: zh ? /设置 PDF 打开视图/ : /Set PDF opening view/ })).toBeVisible();
  await search.press('Enter');
  return page.getByRole('dialog', { name: zh ? '编辑文档属性' : 'Edit document properties' });
}

async function deleteOrganizerPage(page, selected, remaining) {
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(page, 'Page overview').click();
  const organizer = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(organizer, `Page ${selected}`).click();
  await button(organizer, 'Delete selected').click();
  const confirmation = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await button(confirmation, 'Confirm deletion').click();
  await expect(organizer.locator('.page-overview-card')).toHaveCount(remaining);
  await button(organizer, 'Return to editing').click();
}

async function downloadEditedPdf(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  return readFile(await download.path());
}

async function expectRetiredOpeningPageAbsent(bytes, removed) {
  expect(await inspectPdfProperties(bytes)).toMatchObject({ status: 'ready', pages: 3, openingTarget: null, openingAction: 'default' });
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(pdf.context.lookup(removed)).toBeUndefined();
  expect(pdf.getForm().getTextField('dispatch-id').getText()).toBe('00041');
}

function pointRetainedNavigationAtAppendix(pdf) {
  const { catalog, context } = pdf;
  const target = context.obj([pdf.getPage(3).ref, 'Fit']);
  catalog.lookup(PDFName.of('Outlines')).lookup(PDFName.of('First')).set(PDFName.of('Dest'), target);
  pdf.getPage(0).node.Annots().lookup(0).set(PDFName.of('Dest'), target);
}

for (const width of [1200, 1440]) {
  test(`honors a rotated XYZ opening view at ${width}px, keeps zoom when paging and reuses native bookmark navigation`, async ({ page }, evidence) => {
    const source = await openingViewFixture();
    await page.setViewportSize({ width, height: 900 });
    await open(page, source);
    await expect(position(page)).toContainText('Page 5 of 8');
    await expect(position(page)).toContainText('Valve-β');
    const canvas = canvasAt(page, 5);
    await expect(canvas).toBeVisible();
    await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
    await expect.poll(() => canvas.evaluate((node) => parseFloat(node.style.width))).toBeCloseTo(906 * 1.65, 0);
    const opening = () => canvas.evaluate((node) => {
      const sheet = node.getBoundingClientRect();
      const stage = node.closest('.pdf-stage');
      const frame = stage.getBoundingClientRect();
      const x = sheet.left + (400 - 80) * 1.65 - frame.left;
      const y = sheet.top + (249 - 64) * 1.65 - frame.top;
      // The stable scrollbar gutter reserves width outside the scrollable viewport.
      const limit = stage.scrollWidth - stage.offsetWidth;
      const requested = stage.scrollLeft + x - 12;
      return { x, y, requested, limit, expectedX: 12 + Math.max(0, requested - limit) };
    });
    await expect.poll(async () => {
      const { x, y, requested, limit, expectedX } = await opening();
      return (requested > limit) === (width === 1440) &&
        Math.abs(x - expectedX) < .5 && Math.abs(y - 12) < .5;
    }).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('initial-rotated-chrome.png') });
    await button(page, 'Next PDF page').click();
    await expect(canvasAt(page, 6)).toBeVisible();
    await expect(page.getByLabel('PDF zoom')).toHaveValue('165');
    await page.getByLabel('PDF zoom').selectOption('page');
    await expect(page.getByLabel('PDF zoom')).toHaveValue('page');
    await button(page, 'Valve bookmark').click();
    await expect(position(page)).toContainText('Page 5 of 8');
    await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  });
}

test('opens identically named native targets in their own tables and leaves external opening actions inert', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => { if (request.url().includes('example.com/field-brief')) requests.push(request.url()); });
  await open(page, await openingViewFixture({ action: 'name' }), 'Legacy target.pdf');
  await expect(position(page)).toContainText('Page 2 of 8');
  await expect(canvasAt(page, 2)).toBeVisible();
  await chooseFile(page, await openingViewFixture({ action: 'string' }), 'Name tree.pdf');
  await expect(position(page)).toContainText('Page 5 of 8');
  await expect(canvasAt(page, 5)).toBeVisible();
  await chooseFile(page, await openingViewFixture({ action: 'external', panel: 'UseNone' }), 'External instruction.pdf');
  await expect(position(page)).toContainText('Page 1 of 8');
  await expect(canvasAt(page, 1)).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Browse document' })).toHaveCount(0);
  await button(page, 'Show navigation').click();
  await expect(page.getByRole('complementary', { name: 'Browse document' })).toBeVisible();
  expect(requests).toEqual([]);
});

test('reopens after deleting the starting page and sets a new one on a reviewed copy', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(15_000);
  const original = await PDFDocument.load(await openingViewFixture({ action: 'fit', count: 4, startPage: 2 }), { updateMetadata: false });
  const { catalog, context } = original;
  const removed = original.getPage(1).ref;
  pointRetainedNavigationAtAppendix(original);
  const destination = PDFString.of('retained-section');
  catalog.set(PDFName.of('Names'), context.obj({ Dests: { Names: [destination, [original.getPage(3).ref, 'Fit']] } }));
  const linkTitle = 'Retained section';
  original.getPage(0).node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [100, 720, 270, 765], Border: [0, 0, 0], Contents: PDFString.of(linkTitle), Dest: destination })));
  const source = await original.save({ useObjectStreams: false, updateFieldAppearances: false });
  const origin = new URL(baseURL).origin;
  const outside = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    const address = new URL(request.url());
    if (/^https?:$/u.test(address.protocol) && (address.origin !== origin || request.method() !== 'GET')) {
      outside.push([address.origin, request.method()]);
      return route.abort();
    }
    return route.continue();
  });

  await open(page, source, 'Starting page.pdf');
  await expect(position(page)).toContainText('Page 2 of 4');
  await deleteOrganizerPage(page, 2, 3);
  const deletedBytes = await downloadEditedPdf(page);
  await expectRetiredOpeningPageAbsent(deletedBytes, removed);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  const undoBytes = await downloadEditedPdf(page);
  expect(undoBytes).toEqual(Buffer.from(source));
  await button(page, 'Redo PDF edit').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  const redoBytes = await downloadEditedPdf(page);
  await expectRetiredOpeningPageAbsent(redoBytes, removed);
  await open(page, deletedBytes, 'Starting page removed.pdf');
  await expect(position(page)).toContainText('Page 1 of 3');
  await button(page, linkTitle).click();
  await expect(position(page)).toContainText('Page 3 of 3');

  const dialog = await openSettings(page);
  await expect(button(dialog, 'Clear saved starting position')).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'Starting page' }).fill('#2');
  await button(dialog, 'Use page').click();
  await dialog.getByLabel('Opening magnification').selectOption('page');
  await button(dialog, 'Review corrected copy').click();
  await expect(dialog.getByRole('region', { name: 'Verified changes' })).toContainText('Page 2 · Fit page');
  const [corrected] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download corrected copy').click()]);
  const correctedBytes = await readFile(await corrected.path());
  expect(await inspectPdfProperties(correctedBytes)).toMatchObject({ status: 'ready', pages: 3,
    openingTarget: { page: 2, type: 'Fit', values: [] } });
  await open(page, correctedBytes, 'New starting page.pdf');
  await expect(position(page)).toContainText('Page 2 of 3');
  await expect(canvasAt(page, 2)).toBeVisible();
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('opening-delete-source.pdf'), source);
    await writeFile(evidence.outputPath('opening-delete-retained.pdf'), deletedBytes);
    await writeFile(evidence.outputPath('opening-delete-undo.pdf'), undoBytes);
    await writeFile(evidence.outputPath('opening-delete-redo.pdf'), redoBytes);
    await writeFile(evidence.outputPath('opening-delete-reviewed.pdf'), correctedBytes);
  }
});

test('drops a sole GoTo opening action when deleting its page in an untagged PDF without named targets', async ({ page }, evidence) => {
  const original = await PDFDocument.load(await openingViewFixture({ action: 'fit', count: 4, startPage: 2 }), { updateMetadata: false });
  const { catalog, context } = original;
  const removed = original.getPage(1).ref;
  catalog.set(PDFName.of('OpenAction'), context.register(context.obj({ S: 'GoTo', D: [removed, 'Fit'] })));
  pointRetainedNavigationAtAppendix(original);
  const source = await original.save({ useObjectStreams: false, updateFieldAppearances: false });

  await open(page, source, 'GoTo starting page.pdf');
  await expect(position(page)).toContainText('Page 2 of 4');
  await deleteOrganizerPage(page, 2, 3);
  const edited = await downloadEditedPdf(page);
  await expectRetiredOpeningPageAbsent(edited, removed);
  await open(page, edited, 'GoTo starting page removed.pdf');
  await expect(position(page)).toContainText('Page 1 of 3');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('opening-delete-goto-source.pdf'), source);
    await writeFile(evidence.outputPath('opening-delete-goto-retained.pdf'), edited);
  }
});

test('requires a pending starting page to be confirmed before reviewing or downloading PDF properties', async ({ page }) => {
  await open(page, await openingViewFixture());
  const dialog = await openSettings(page);
  const start = dialog.getByRole('textbox', { name: 'Starting page' });
  const review = button(dialog, 'Review corrected copy');
  await dialog.getByLabel('Navigation on open').selectOption('UseThumbs');
  await expect(review).toBeEnabled();
  await start.fill('#2');
  await expect(review).toBeDisabled();
  await expect(button(dialog, 'Title and language')).toBeDisabled();
  await start.press('Enter');
  await expect(start).toHaveValue('Docket');
  await review.click();
  const download = button(dialog, 'Download corrected copy');
  await expect(download).toBeEnabled();
  await start.fill('#99');
  await button(dialog, 'Use page').click();
  await expect(start).toHaveAttribute('aria-invalid', 'true');
  await expect(download).toBeDisabled();
  await button(dialog, 'Cancel').click();
  await expect(start).toHaveValue('Docket');
  await expect(download).toBeEnabled();
  await start.fill('A-1');
  await button(dialog, 'Use page').click();
  await expect(download).toBeDisabled();
  await dialog.getByRole('button', { name: /Physical page 4/ }).click();
  await review.click();
  const [copy] = await Promise.all([page.waitForEvent('download'), download.click()]);
  const properties = await inspectPdfProperties(await readFile(await copy.path()));
  expect(properties).toMatchObject({ openingTarget: { page: 4 }, openingPanel: 'UseThumbs' });
});

test('picks a labeled page and a point, previews a facing spread and reopens the checked PDF copy', async ({ page }, evidence) => {
  const source = await openingViewFixture();
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, source);
  const origin = new URL(page.url()).origin;
  const outside = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) outside.push(request.url());
  });
  const dialog = await openSettings(page);
  const start = dialog.getByRole('textbox', { name: 'Starting page' });
  await expect(start).toBeFocused();
  await expect(start).toHaveValue('Valve-β');
  await start.fill('A-1');
  await button(dialog, 'Use page').click();
  await dialog.getByRole('button', { name: /Physical page 4/ }).click();
  const preview = dialog.getByRole('region', { name: 'Opening location preview' });
  await expect(canvasAt(preview, 4)).toBeVisible();
  await start.fill('Valve-β');
  await button(dialog, 'Use page').click();
  await expect(canvasAt(preview, 5)).toBeVisible();
  await dialog.getByRole('spinbutton', { name: 'Zoom percentage' }).fill('175');
  await button(dialog, 'Set a point on the page').click();
  const hit = button(preview, 'Choose the starting point on the preview');
  await expect(hit).toBeFocused();
  const bounds = await hit.boundingBox();
  await hit.evaluate((node) => node.addEventListener('click', (event) => {
    const area = node.getBoundingClientRect();
    document.documentElement.dataset.openingPoint = JSON.stringify([(event.clientX - area.left) / area.width, (event.clientY - area.top) / area.height]);
  }, { once: true }));
  await hit.click({ position: { x: bounds.width * .45, y: bounds.height * .34 } });
  const [x, y] = JSON.parse(await page.locator('html').getAttribute('data-opening-point'));
  await button(preview, 'Whole page').click();
  await expect(preview.getByRole('img', { name: 'Starting point' })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('opening-whole-page.png') });
  await button(preview, 'On open').click();
  await dialog.getByLabel('Navigation on open').selectOption('UseThumbs');
  await dialog.getByRole('combobox', { name: 'Page layout', exact: true }).selectOption('TwoPageRight');
  await expect(canvasAt(preview, 4)).toBeVisible();
  await expect(canvasAt(preview, 5)).toBeVisible();
  await button(dialog, 'Review corrected copy').click();
  const verified = dialog.getByRole('region', { name: 'Verified changes' });
  await expect(verified).toContainText('Page 5 · 175%');
  await expect(preview.getByText('Verified copy')).toBeVisible();
  await expect(canvasAt(preview, 5)).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download corrected copy').click()]);
  const bytes = await readFile(await download.path());
  const result = await inspectPdfProperties(bytes);
  expect(result).toMatchObject({ openingTarget: { page: 5, type: 'XYZ' }, openingLayout: 'TwoPageRight', openingPanel: 'UseThumbs' });
  expect(result.openingTarget.values[0]).toBeCloseTo(64 + 742 * y, 1);
  expect(result.openingTarget.values[1]).toBeCloseTo(80 + 906 * x, 1);
  expect(result.openingTarget.values[2]).toBe(1.75);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('opening-source.pdf'), source);
    await download.saveAs(evidence.outputPath('opening-copy.pdf'));
    await page.screenshot({ path: evidence.outputPath('opening-preview.png') });
  }
  await button(dialog, 'Close').click();
  await expect(button(page, 'Find PDF tools')).toBeFocused();
  await chooseFile(page, bytes, download.suggestedFilename());
  await expect(page.getByLabel('PDF page layout')).toHaveValue('TwoPageRight');
  await expect(position(page)).toContainText('Page 5 of 8');
  await expect(canvasAt(page, 4)).toBeVisible();
  await expect(canvasAt(page, 5)).toBeVisible();
  const thumbnails = page.getByLabel('Page thumbnails', { exact: true });
  await expect(button(thumbnails, 'View page 5')).toHaveAttribute('aria-current', 'page');
  await expect(button(thumbnails, 'View page 5').locator('img')).toBeVisible();
  await button(thumbnails, 'View page 2').click();
  await expect(position(page)).toContainText('Page 2 of 8');
  await chooseFile(page, await openingViewFixture({ panel: 'UseAttachments' }), 'Attachment start.pdf');
  await expect(position(page)).toContainText('Page 5 of 8');
  const viewAttachments = button(page, 'View attachments');
  await viewAttachments.click();
  const attachments = page.getByRole('dialog', { name: /PDF attachments/i });
  await expect(attachments.getByText('handover.txt', { exact: true })).toBeVisible();
  await button(attachments, 'Close dialog').click();
  await expect(viewAttachments).toBeFocused();
  await expect(position(page)).toContainText('Page 5 of 8');
  expect(outside).toEqual([]);
});

test('starts a long continuous layout near a late page and bounds live page canvases while scrolling and jumping', async ({ page }) => {
  await open(page, await openingViewFixture({ action: 'fit', layout: 'OneColumn', count: 120, startPage: 65 }), 'Long field report.pdf');
  const stage = page.locator('.pdf-arranged-stage');
  await expect(position(page)).toContainText('Page 65 of 120');
  await expect(canvasAt(stage, 65)).toBeVisible();
  await expect(page.getByLabel('PDF page layout')).toHaveValue('OneColumn');
  const nextRow = stage.locator('[data-pdf-row="65"]');
  const nextPosition = await nextRow.evaluate((row) => row.offsetTop - row.closest('.pdf-stage').scrollTop);
  await stage.hover();
  await page.mouse.wheel(0, nextPosition + 28);
  await expect(position(page)).toContainText('Page 66 of 120');
  await expect(canvasAt(stage, 66)).toBeVisible();
  expect(await stage.locator('[data-pdf-row]').count()).toBeLessThanOrEqual(41);
  expect(await stage.locator('canvas').count()).toBeLessThanOrEqual(3);
  const first = Number(await stage.locator('[data-pdf-row]').first().getAttribute('data-pdf-row'));
  const edge = first + 39;
  await stage.locator(`[data-pdf-row="${edge}"]`).evaluate((row) => row.scrollIntoView({ block: 'start', container: 'nearest' }));
  await expect.poll(async () => Number(await stage.locator('[data-pdf-row]').first().getAttribute('data-pdf-row'))).toBeGreaterThan(first);
  await expect(position(page)).toContainText(`Page ${edge + 1} of 120`);
  await expect(canvasAt(stage, edge + 1)).toBeVisible();
  await button(page, 'Open page jump').click();
  const jump = page.getByRole('dialog', { name: 'Jump to page' });
  await jump.getByLabel('Jump to page', { exact: true }).fill('113');
  await button(jump, 'Go').click();
  await expect(position(page)).toContainText('Page 113 of 120');
  await expect(canvasAt(stage, 113)).toBeVisible();
  expect(await stage.locator('canvas').count()).toBeLessThanOrEqual(3);
});

test('shows document layers without leaving the opening page and repaints the chosen visibility', async ({ page }) => {
  await open(page, await openingViewFixture({ action: 'fit', panel: 'UseOC', layer: true }), 'Inspection layers.pdf');
  const layer = page.getByRole('checkbox', { name: 'Inspection overlay' });
  const canvas = canvasAt(page, 5);
  await expect(layer).toBeChecked();
  await expect(canvas).toBeVisible();
  const original = await canvas.evaluate((node) => node.toDataURL());
  await layer.uncheck();
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((node) => node.toDataURL())).not.toBe(original);
  await expect(position(page)).toContainText('Page 5 of 8');
});

test('opens ordinary page thumbnails from tool search and keeps the current page in the bounded rail', async ({ page }) => {
  await open(page, await openingViewFixture({ action: 'fit', panel: 'UseNone', count: 48, startPage: 36 }), 'Ordinary page previews.pdf');
  await expect(position(page)).toContainText('Page 36 of 48');
  await expect(page.getByRole('complementary', { name: 'Browse document' })).toHaveCount(0);
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('page previews');
  await finder.getByRole('option', { name: /Browse page thumbnails/ }).click();
  const thumbnails = page.getByLabel('Page thumbnails', { exact: true });
  const selected = button(thumbnails, 'View page 36');
  await expect(selected).toHaveAttribute('aria-current', 'page');
  await expect(selected.locator('img')).toBeVisible();
  expect(await thumbnails.getByRole('button').count()).toBe(18);
  expect(await selected.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const rail = node.closest('.pdf-thumbnails').getBoundingClientRect();
    return box.top >= rail.top - 1 && box.bottom <= rail.bottom + 1;
  })).toBe(true);
  await button(page, 'Reading').click();
  await button(thumbnails, 'View page 34').click();
  await expect(canvasAt(page, 34)).toBeVisible();
  await expect(position(page)).toContainText('Page 34 of 48');
  await expect(button(thumbnails, 'View page 34')).toHaveAttribute('aria-current', 'page');
});

test('starts manually browsed thumbnail groups at their first page without moving the PDF', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, await openingViewFixture({ action: 'fit', panel: 'UseNone', count: 43, startPage: 18 }), 'Browse many pages.pdf');
    await expect(position(page)).toContainText('Page 18 of 43');
    await button(page, 'Find PDF tools').tap();
    const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
    await finder.getByRole('combobox').fill('page previews');
    await finder.getByRole('option', { name: /Browse page thumbnails/ }).tap();
    const thumbnails = page.getByLabel('Page thumbnails', { exact: true });
    const card = (number) => button(thumbnails, `View page ${number}`);
    await expect(card(18)).toHaveAttribute('aria-current', 'page');
    await expect(card(18)).toBeInViewport({ ratio: 0.99 });
    await button(page, 'Next pages page').tap();
    await expect(card(19)).toBeInViewport({ ratio: 0.99 });
    const panels = page.getByRole('group', { name: 'Workspace panels' });
    await button(panels, 'Document').tap();
    await expect(position(page)).toContainText('Page 18 of 43');
    await button(panels, 'Browse').tap();
    await expect(card(19)).toBeInViewport({ ratio: 0.99 });
    await button(page, 'Previous pages page').tap();
    await expect(card(1)).toBeInViewport({ ratio: 0.99 });
    await expect(card(18)).toHaveAttribute('aria-current', 'page');
    const group = page.getByRole('textbox', { name: 'Page number for pages', exact: true });
    await group.fill('3');
    await group.press('Enter');
    await expect(card(37)).toBeInViewport({ ratio: 0.99 });
    await card(37).tap();
    await expect(position(page)).toContainText('Page 37 of 43');
    await button(panels, 'Browse').tap();
    await expect(card(37)).toHaveAttribute('aria-current', 'page');
    await expect(card(37)).toBeInViewport({ ratio: 0.99 });
  } finally { await context.close(); }
});

async function overlayPixel(locator) {
  return locator.evaluate((node) => {
    const canvas = node instanceof HTMLCanvasElement ? node : document.createElement('canvas');
    if (canvas !== node) {
      if (!node.complete || !node.naturalWidth) return null;
      canvas.width = node.naturalWidth;
      canvas.height = node.naturalHeight;
      canvas.getContext('2d').drawImage(node, 0, 0);
    }
    if (!canvas.width || !canvas.height) return null;
    return [...canvas.getContext('2d').getImageData(canvas.width * .18, canvas.height * .25, 1, 1).data];
  });
}

test('finds layers without an opening pane and preserves the zoomed detail, thumbnail and original download', async ({ page }) => {
  const source = await openingViewFixture({ action: 'fit', layer: true, layout: 'SinglePage' });
  await open(page, source, 'Ordinary layered plan.pdf');
  const stage = page.locator('.pdf-stage');
  const canvas = canvasAt(page, 5);
  const thumb = button(page.getByLabel('Page thumbnails', { exact: true }), 'View page 5').locator('img');
  await button(page, 'Thumbnails').click();
  await expect(thumb).toBeVisible();
  await expect.poll(() => overlayPixel(thumb)).toEqual([255, 0, 0, 255]);
  await page.getByLabel('PDF zoom', { exact: true }).selectOption('200');
  await expect.poll(() => canvas.evaluate((node) => node.clientWidth)).toBeGreaterThan(1500);
  await button(page, 'Find').click();
  const search = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
  await search.fill('Valve detail');
  await search.press('Enter');
  await button(page, 'Next match').click();
  await expect(page.locator('.pdf-find-hit').first()).toBeVisible();
  await button(page, 'Layers').click();
  const layer = page.getByRole('checkbox', { name: 'Inspection overlay', exact: true });
  await expect(layer).toBeChecked();
  await expect.poll(() => overlayPixel(canvas)).toEqual([255, 0, 0, 255]);
  const scroll = await stage.evaluate((node) => {
    node.scrollTo(240, 800);
    return [node.scrollLeft, node.scrollTop];
  });
  expect(scroll[0]).toBeGreaterThan(100);
  expect(scroll[1]).toBeGreaterThan(600);
  await layer.uncheck();
  await expect.poll(() => overlayPixel(canvas)).toEqual([255, 255, 255, 255]);
  await expect(page.locator('.pdf-find-hit').first()).toBeVisible();
  expect(await stage.evaluate((node) => [node.scrollLeft, node.scrollTop])).toEqual(scroll);
  await expect(page.getByLabel('PDF zoom', { exact: true })).toHaveValue('200');
  await expect(position(page)).toContainText('Page 5 of 8');
  await button(page, 'Thumbnails').click();
  await expect(thumb).toBeVisible();
  await expect.poll(() => overlayPixel(thumb)).toEqual([255, 255, 255, 255]);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(Buffer.from(source));
  await chooseFile(page, source, 'Layer defaults restored.pdf');
  await button(page, 'Layers').click();
  await expect(layer).toBeChecked();
  await expect.poll(() => overlayPixel(canvas)).toEqual([255, 0, 0, 255]);
});

test('keeps thumbnails and optional layers reachable on a 320-pixel touch reader', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, await openingViewFixture({ action: 'fit', layer: true }), 'Touch navigation.pdf');
    const workspace = page.getByRole('group', { name: 'Workspace panels' });
    await button(workspace, 'Browse').tap();
    const navigation = page.getByRole('group', { name: 'PDF navigation' });
    await expect(button(navigation, 'Layers')).toBeVisible();
    expect(await navigation.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await button(navigation, 'Thumbnails').tap();
    await button(page.getByLabel('Page thumbnails', { exact: true }), 'View page 2').tap();
    await expect(position(page)).toContainText('Page 2 of 8');
    await expect(canvasAt(page, 2)).toBeVisible();
    await button(workspace, 'Browse').tap();
    await expect(button(page.getByLabel('Page thumbnails', { exact: true }), 'View page 2')).toHaveAttribute('aria-current', 'page');
    await button(navigation, 'Layers').tap();
    await expect(page.getByRole('checkbox', { name: 'Inspection overlay', exact: true })).toBeChecked();
  } finally { await context.close(); }
});

test('clears the opening location from the Chinese touch editor without losing earlier edits', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, await openingViewFixture({ action: 'direct' }), '设备交接.pdf', 'zh');
    await button(page, '编辑 PDF').tap();
    const editor = page.getByRole('region', { name: 'PDF 编辑器' });
    await expect(editor).toBeVisible();
    await (await editorPdfTool(page, '整理页面', { touch: true })).tap();
    await button(editor, '页面总览').tap();
    const organizer = page.getByRole('dialog', { name: '页面总览' });
    await button(organizer, '右转').tap();
    await button(organizer, '返回编辑').tap();
    const dialog = await openSettings(page, 'zh');
    await expect(dialog.getByLabel('起始页')).toBeFocused();
    await button(dialog, '移除打开位置').tap();
    const review = button(dialog, '核对修改后的副本');
    await review.scrollIntoViewIfNeeded();
    expect(await review.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await review.tap();
    await expect(dialog.getByRole('region', { name: '已核对的更改' })).toContainText('由阅读器决定');
    const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, '下载修改后的副本').tap()]);
    const saved = await PDFDocument.load(await readFile(await download.path()), { updateMetadata: false });
    expect(saved.catalog.has(PDFName.of('OpenAction'))).toBe(false);
    expect(saved.getPage(4).getRotation().angle).toBe(180);
    if (process.env.STRATA_SAVE_EVIDENCE) await download.saveAs(evidence.outputPath('opening-mobile-cleared.pdf'));
    await button(dialog, '关闭').tap();
    await expect(button(editor, '撤销 PDF 修改')).toBeEnabled();
    await expect.poll(() => page.workers().filter((worker) => /document-properties\.worker/.test(worker.url())).length).toBe(0);
  } finally { await context.close(); }
});

test('scrolls an unauthored PDF through its final page and honors authored layouts before the local preference', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const pdf = await PDFDocument.create();
  for (let number = 1; number <= 6; number++) pdf.addPage([595, 842]).drawText('Local reading witness ' + number, { x: 64, y: 700 });
  const original = Buffer.from(await pdf.save());
  pdf.catalog.set(PDFName.of('PageLayout'), PDFName.of('TwoPageRight'));
  const authored = Buffer.from(await pdf.save());
  const upload = async (bytes) => {
    await page.goto('./pdf-viewer-en.html');
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Reader layout.pdf', mimeType: 'application/pdf', buffer: bytes,
    });
    await expect(page.locator('.pdf-stage canvas').first()).toBeVisible();
  };
  await upload(original);
  const layout = page.getByLabel('PDF page layout');
  await expect(layout).toHaveValue('OneColumn');
  const stage = page.locator('.pdf-stage');
  await stage.hover();
  await page.mouse.wheel(0, 10000);
  await expect(page.getByText('Page 6 of 6', { exact: true })).toBeVisible();
  await expect(stage.getByLabel('PDF page 6').locator('canvas')).toBeVisible();
  await layout.selectOption('SinglePage');
  await upload(original);
  await expect(layout).toHaveValue('SinglePage');
  await upload(authored);
  await expect(layout).toHaveValue('TwoPageRight');
});

test('identifies a hidden text match and reveals only its optional layer for viewing', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 640]);
  const { catalog, context } = pdf;
  const hidden = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Draft prices') }));
  catalog.set(PDFName.of('OCProperties'), context.obj({ OCGs: [hidden], D: { Order: [hidden], OFF: [hidden] } }));
  const font = await pdf.embedFont('Helvetica');
  sheet.node.setFontDictionary(PDFName.of('Brief'), font.ref);
  sheet.node.Resources().set(PDFName.of('Properties'), context.obj({ Draft: hidden }));
  sheet.node.addContentStream(context.register(context.flateStream(
    'BT /Brief 15 Tf 54 555 Td (Published rates) Tj ET\n/OC /Draft BDC BT /Brief 15 Tf 54 490 Td (CONFIDENTIAL) Tj ET EMC')));
  const bytes = await pdf.save();
  const ink = (picture) => picture.evaluate((node) => {
    const canvas = document.createElement('canvas');
    canvas.width = 500;
    canvas.height = 640;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(node, 0, 0, 500, 640);
    const { data } = ctx.getImageData(50, 133, 134, 19);
    return data.some((channel, index) => index % 4 === 0 && channel < 110 && data[index + 3] > 150);
  });
  for (const edit of [false, true]) {
    await open(page, bytes, 'Layered rates.pdf');
    if (edit) await button(page, 'Edit PDF').click();
    const picture = edit ? page.locator('.edit-sheet img').first() : canvasAt(page, 1);
    await expect(picture).toBeVisible();
    await page.keyboard.press('Control+f');
    const input = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
    await input.fill('CONFIDENTIAL');
    await input.press('Enter');
    const show = button(page, 'Show layer');
    await expect(show).toBeVisible();
    await expect(page.locator('.pdf-find-layer:visible')).toContainText('Hidden layer · Draft prices');
    expect(await ink(picture)).toBe(false);
    await show.click();
    await expect.poll(() => ink(picture)).toBe(true);
    if (edit) {
      await button(page.locator('.edit-content-find'), 'Close').click();
      await expect.poll(() => ink(picture)).toBe(false);
    } else {
      const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
      expect(await readFile(await file.path())).toEqual(Buffer.from(bytes));
    }
  }
});
