import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { pdfTreePairs } from '../../src/pdf/pdf-object-graph.js';
import { structureParentEntries } from '../../src/pdf/tagged-page-objects.js';
import { pageDeletionBookmarksPdf, pageDeletionLinksPdf } from '../pdf-page-delete-links-fixture.mjs';
import { nestedPageDeletionFormPdf } from '../pdf-form-page-removal-fixture.mjs';

const task = 'delete-pdf-pages';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const name = PDFName.of;

async function choose(page, trigger, file, multiple, interaction = 'tap') {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), trigger[interaction]()]);
  expect(picker.isMultiple()).toBe(multiple);
  await picker.setFiles(file);
}

async function save(page, label, target, interaction = 'tap') {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, label)[interaction]()]);
  if (target) await download.saveAs(target);
  return readFile(await download.path());
}

test('pastes spreadsheet rows into the selected part of a page range and keeps a wrapped interval closed', async ({ page, context }, evidence) => {
  const source = await PDFDocument.create();
  for (let n = 1; n <= 15; n++) source.addPage([400 + n, 600]).drawText(`Thames schedule ${n}`);
  await page.goto(toolHref(task, 'en'));
  await choose(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Schedule.pdf', await source.save()), false, 'click');
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  const range = overview.getByRole('textbox', { name: 'Page range to select' });
  const select = button(overview, 'Select range');
  const remove = button(overview, 'Delete selected');
  await expect(range).toBeVisible({ timeout: 30_000 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  const paste = async value => {
    await page.evaluate(text => navigator.clipboard.writeText(text), value);
    await range.press('Control+v');
  };
  await range.fill('2,8,14');
  await range.evaluate(input => input.setSelectionRange(2, 3));
  await paste('3\r\n7\t10-\n11\n');
  await expect(range).toHaveValue('2,3,7,10- 11,14');
  await expect(remove).toBeDisabled();
  await range.press('Control+z');
  await expect(range).toHaveValue('2,8,14');
  await range.press('Control+Shift+z');
  await expect(range).toHaveValue('2,3,7,10- 11,14');
  await select.click();
  await remove.click();
  const confirmation = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await expect(confirmation.locator('bdo')).toHaveText('2-3, 7, 10-11, 14');
  await button(confirmation, 'Confirm deletion').click();
  await expect(overview.locator('.page-organizer-selection-status strong')).toHaveText('0 of 9 pages selected');
  await range.fill('3 7');
  await expect(select).toBeDisabled();
  await range.press('Control+a');
  await paste('3\r-7');
  await expect(range).toHaveValue('3,-7');
  await expect(select).toBeDisabled();
  await range.clear();
  await button(overview, 'Return to editing').click();
  const output = await save(page, 'Download PDF', evidence.outputPath('remaining.pdf'), 'click');
  const saved = await PDFDocument.load(output);
  expect(saved.getPages().map(sheet => sheet.getWidth() - 400)).toEqual([1, 4, 5, 6, 8, 9, 12, 13, 15]);
});

test('keeps a pasted closing page number through selection, cancellation, deletion and reopening', async ({ page, context }, evidence) => {
  test.setTimeout(85_000);
  const document = await PDFDocument.create();
  for (let number = 1; number <= 100; number++) {
    document.addPage([410 + number, 540 + number]).drawText(`Thames register entry ${number}`);
  }
  const open = async bytes => {
    await page.goto(toolHref(task, 'en'));
    await choose(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Register.pdf', bytes), false, 'click');
  };
  await open(await document.save());
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  const range = overview.getByRole('textbox', { name: 'Page range to select' });
  const remove = button(overview, 'Delete selected');
  const status = overview.locator('.page-organizer-selection-status strong');
  await expect(range).toBeVisible({ timeout: 30_000 });
  const list = Array.from({ length: 55 }, (_, i) => i + 2).join(',') + ',60-63';
  // Losing the last two digits would turn a closed interval into all remaining pages.
  expect(list.slice(0, 160)).toMatch(/60-$/u);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await page.evaluate(value => navigator.clipboard.writeText(value), list);
  await range.press('Control+v');
  await expect(range).toHaveValue(list);
  await expect(remove).toBeDisabled();
  await button(overview, 'Select range').click();
  await expect(status).toHaveText('59 of 100 pages selected');
  const confirmation = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await remove.click();
  await expect(confirmation.locator('bdo')).toHaveText('2-56, 60-63');
  await button(confirmation, 'Cancel').click();
  await expect(status).toHaveText('59 of 100 pages selected');
  await remove.click();
  await button(confirmation, 'Confirm deletion').click();
  await expect(status).toHaveText('0 of 41 pages selected', { timeout: 30_000 });
  await button(overview, 'Return to editing').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  const bytes = await save(page, 'Download PDF', evidence.outputPath('selected-pages.pdf'), 'click');
  const output = await PDFDocument.load(bytes);
  expect(output.getPages().map(sheet => sheet.getWidth() - 410)).toEqual([
    1, 57, 58, 59, ...Array.from({ length: 37 }, (_, i) => i + 64),
  ]);
  await open(bytes);
  await expect(range).toBeVisible({ timeout: 30_000 });
  await range.fill('1-');
  await button(overview, 'Select range').click();
  await expect(status).toHaveText('41 of 41 pages selected');
  await expect(remove).toBeDisabled();
});

test('selects and confirms pages across three Arabic mobile groups, then verifies undo and replacement', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(110_000);
  const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const text = (id, params = {}) => messages[id].replace(/\{([a-z]+)\}/gu, (marker, key) => params[key] ?? marker);
  const original = await PDFDocument.load(await pageDeletionLinksPdf(), { updateMetadata: false });
  for (let page = 5; page <= 51; page++) original.addPage([275, 385]).drawText('Original page ' + page);
  const source = Buffer.from(await original.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const removed = [3, 26, 50];
  const retained = original.getPages().filter((_, index) => !removed.includes(index + 1));
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await page.goto(toolHref('organize-pdf', 'ar'));
    const entry = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
    await expect(entry).toHaveAttribute('href', toolHref(task, 'ar'));
    await entry.tap();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
    await choose(page, button(page.locator('.tool-page-actions'), text('Choose PDF')), upload('Marked packet.pdf', source), false);
    const overview = page.getByRole('dialog', { name: text('Page overview'), exact: true });
    const remove = button(overview, text('Delete selected'));
    const checked = overview.locator('.page-overview-pick[aria-pressed=true]');
    await expect(overview).toHaveAttribute('dir', 'rtl');
    await expect(checked).toHaveCount(0);
    await expect(remove).toBeInViewport();
    await expect(remove).toBeDisabled();
    await expect(button(overview, text('Select multiple pages'))).toHaveAttribute('aria-pressed', 'true');
    const bounds = await overview.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);

    await button(overview, text('More page actions')).tap();
    await button(overview, text('Select all')).tap();
    await expect(remove).toBeDisabled();
    await expect(overview.getByText(text('Keep at least one page in the PDF.'), { exact: true })).toBeVisible();
    await button(overview, text('Clear selection')).tap();
    await button(overview, text('Back to pages')).tap();

    const digits = await page.evaluate(() => Object.fromEntries([0, 3, 26, 48, 49, 50, 51].map((value) =>
      [value, new Intl.NumberFormat('ar').format(value)])));
    const next = button(overview, text('Next {items} page', { items: text('pages') }));
    for (const [index, number] of removed.entries()) {
      if (index) await next.tap();
      const pick = button(overview, text('Page {page}', { page: digits[number] }));
      await pick.tap();
      await expect(pick).toHaveAttribute('aria-pressed', 'true');
    }
    const count = overview.locator('.page-organizer-selection-status strong');
    await expect(count).toHaveText(text('{count} of {total} pages selected', { count: digits[3], total: digits[51] }));
    const groupRange = overview.locator('.page-count bdo');
    await expect(groupRange).toHaveText(digits[49] + '–' + digits[51]);
    expect(await groupRange.evaluate((element) => {
      const text = element.firstChild;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 2);
      const first = range.getBoundingClientRect().x;
      range.setStart(text, text.length - 2);
      range.setEnd(text, text.length);
      return first < range.getBoundingClientRect().x;
    })).toBe(true);
    await page.screenshot({ path: evidence.outputPath('arabic-delete-selection.png') });
    await remove.tap();
    const confirmation = page.getByRole('dialog', { name: text('Delete selected pages'), exact: true });
    await expect(confirmation).toHaveAttribute('dir', 'rtl');
    await expect(confirmation.locator('bdo')).toHaveText(removed.map((value) => digits[value]).join(', '));
    await expect(button(confirmation, text('Cancel'))).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(remove).toBeFocused();
    await expect(count).toHaveText(text('{count} of {total} pages selected', { count: digits[3], total: digits[51] }));

    await remove.tap();
    await button(confirmation, text('Confirm deletion')).tap();
    await expect(count).toHaveText(text('{count} of {total} pages selected', { count: digits[0], total: digits[48] }));
    await button(overview, text('Return to editing')).tap();
    async function verifyRetained(bytes) {
      const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      expect(doc.getPages().map((sheet) => String(sheet.ref))).toEqual(retained.map((sheet) => String(sheet.ref)));
      expect(doc.getForm().getTextField('Account ID').getText()).toBe('00072');
      const links = doc.getPage(0).node.Annots();
      const cleared = links.asArray().map((ref) => doc.context.lookup(ref)).filter((link) =>
        ['Direct GoTo', 'Direct destination', 'Named destination', 'Named GoTo'].includes(link.lookup(name('Contents'))?.decodeText()));
      expect(cleared).toHaveLength(4);
      expect(cleared.every((link) => !link.has(name('A')) && !link.has(name('Dest')))).toBe(true);
      expect(Boolean(doc.catalog.lookup(name('Dests'))?.has(name('removedChapter')))).toBe(false);
    }
    await verifyRetained(await save(page, text('Download PDF'), evidence.outputPath('selected-removed.pdf')));
    await button(page, text('Undo PDF edit')).tap();
    expect(await save(page, text('Download PDF'))).toEqual(source);
    await button(page, text('Redo PDF edit')).tap();
    await verifyRetained(await save(page, text('Download PDF')));

    const single = await PDFDocument.create();
    single.addPage().drawText('One retained page');
    await choose(page, button(page, text('Open file')), upload('One-page replacement.pdf', await single.save()), true);
    const discard = page.getByRole('dialog', { name: text('Discard unsaved changes?'), exact: true });
    await expect(discard.or(overview)).toBeVisible();
    if (await discard.isVisible()) await button(discard, text('Discard changes')).tap();
    await expect(overview.locator('.page-overview-pick')).toHaveCount(1);
    await expect(remove).toBeDisabled();
    await expect(overview.getByText(text('Keep at least one page in the PDF.'), { exact: true })).toBeVisible();
    expect(outside).toEqual([]);
  } finally { await context.close(); }
});

test('keeps a digitally certified original out of the direct page deletion tool', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(upload('Certified original.pdf', source));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Page overview', exact: true })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
});

test('clears verified direct and named bookmark targets in one desktop deletion and undo', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 980 });
  const source = Buffer.from(await pageDeletionBookmarksPdf());
  const before = await PDFDocument.load(source, { updateMetadata: false });
  const value = (object) => object instanceof PDFDict ? Object.fromEntries(object.entries().map(([key, entry]) =>
    [String(key), value(entry)])) : object instanceof PDFArray ? object.asArray().map(value) : String(object);
  function nodes(pdf) {
    const root = pdf.catalog.lookup(name('Outlines'));
    const entries = new Map();
    function visit(ref) {
      while (ref) {
        const node = pdf.context.lookup(ref);
        entries.set(String(ref), { title: node.lookup(name('Title')).decodeText(), data: value(node) });
        visit(node.get(name('First')));
        ref = node.get(name('Next'));
      }
    }
    visit(root.get(name('First')));
    return entries;
  }
  const expected = nodes(before);
  const originalPage = String(before.getPage(1).ref);
  const changedTitles = [];
  for (const { title, data } of expected.values()) {
    if (data['/Dest']?.[0] === originalPage || ['Removed action', 'Removed legacy', 'Removed modern child'].includes(title)) {
      changedTitles.push(title);
      delete data['/Dest'];
      delete data['/A'];
    }
  }
  expect(changedTitles.sort()).toEqual(['Duplicate title', 'Removed action', 'Removed direct parent', 'Removed legacy', 'Removed modern child']);
  const keptPages = before.getPages().filter((_, index) => index !== 1).map(({ ref }) => String(ref));
  await writeFile(evidence.outputPath('desktop-bookmark-deletion-source.pdf'), source);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
  });

  await page.goto(toolHref(task, 'en'));
  await choose(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Bookmarks with shared page labels.pdf', source), false, 'click');
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  const remove = button(overview, 'Delete selected');
  const fileMeta = page.locator('.document-heading .file-meta');
  await expect(overview.locator('.page-overview-pick')).toHaveCount(4, { timeout: 30_000 });
  await expect(fileMeta).toContainText('4 pages');
  await button(overview, 'Page 2').click();
  await expect(remove).toBeInViewport();
  await remove.click();
  const confirmation = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await expect(confirmation.getByText('Delete page 2? This can be undone.', { exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('desktop-bookmark-deletion-confirm.png') });
  await button(confirmation, 'Confirm deletion').click();
  await expect(overview.locator('.page-overview-pick')).toHaveCount(3);
  await expect(fileMeta).toContainText('3 pages');
  await button(overview, 'Return to editing').click();

  async function verifyOutput(bytes) {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(pdf.getPages().map(({ ref }) => String(ref))).toEqual(keptPages);
    expect(nodes(pdf)).toEqual(expected);
    const legacy = pdf.catalog.lookup(name('Dests'));
    expect(legacy.keys().map(String)).toEqual(['/twin-dest']);
    expect(String(legacy.lookup(name('twin-dest')).get(0))).toBe(keptPages[1]);
    const tree = pdf.catalog.lookup(name('Names')).lookup(name('Dests'));
    expect(pdfTreePairs(tree, 'Names', 20).map(([id]) => id.decodeText())).toEqual(['modern-kept']);
    const links = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
    const named = (title) => links.find((link) => link.lookup(name('Contents'))?.decodeText() === title);
    expect(named('Modern B').has(name('Dest'))).toBe(false);
    expect(named('Legacy B').has(name('A'))).toBe(false);
    expect(named('Legacy C same spelling').get(name('Dest'))).toBe(name('twin-dest'));
    expect(named('Chained B').lookup(name('A')).has(name('Next'))).toBe(true);
    const structure = pdf.catalog.lookup(name('StructTreeRoot'));
    const ids = pdfTreePairs(structure.lookup(name('IDTree')), 'Names', 20).map(([id]) => id.decodeText());
    expect(ids.sort()).toEqual(['heading-1', 'heading-3', 'heading-4']);
    expect([...structureParentEntries(structure).keys()].sort()).toEqual([0, 2, 3, 4, 5]);
  }
  const downloadPdf = (name) => save(page, 'Download PDF', evidence.outputPath('desktop-bookmark-deletion-' + name + '.pdf'), 'click');
  const result = await downloadPdf('result');
  await verifyOutput(result);
  const loading = getDocument({ data: Uint8Array.from(result), stopAtErrors: true });
  try {
    const reopened = await loading.promise;
    const outline = await reopened.getOutline();
    const parent = outline.find(({ title }) => title === 'Removed direct parent');
    expect(parent.dest).toBeNull();
    const child = parent.items.find(({ title }) => title === 'Kept child');
    expect(await reopened.getPageIndex(child.dest[0])).toBe(2);
    expect(parent.items.find(({ title }) => title === 'Removed modern child').dest).toBeNull();
    expect(outline.find(({ title }) => title === 'Removed action').dest).toBeNull();
    expect(outline.find(({ title }) => title === 'Removed legacy').dest).toBeNull();
    const kept = outline.find(({ title }) => title === 'Kept legacy same spelling');
    expect(kept.dest).toBe('twin-dest');
    expect(await reopened.getPageIndex((await reopened.getDestination(kept.dest))[0])).toBe(1);
    const directDuplicates = outline.filter(({ title }) => title === 'Duplicate title');
    expect(directDuplicates[0].dest).toBeNull();
    expect(await reopened.getPageIndex(directDuplicates[1].dest[0])).toBe(1);
  } finally { await loading.destroy(); }
  await button(page, 'Undo PDF edit').click();
  await expect(fileMeta).toContainText('4 pages');
  expect(await downloadPdf('undo')).toEqual(source);
  await button(page, 'Redo PDF edit').click();
  await expect(fileMeta).toContainText('3 pages');
  await verifyOutput(await downloadPdf('redo'));
  await button(page, 'Back to reading').click();
  await expect(button(page, 'Download this PDF')).toBeVisible();
  await expect(fileMeta).toContainText('3 pages');
  expect(outside).toEqual([]);
});

test('starts focused deletion from both German desktop PDF tool finders', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const { messages, searchTerms } = JSON.parse(await readFile(new URL('../../src/app/locales/de.json', import.meta.url), 'utf8'));
  const t = (key, params = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, name) => params[name] ?? token);
  const source = await pageDeletionLinksPdf();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(toolHref('pdf-viewer', 'de'));
  await choose(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), upload('Montagebericht.pdf', source), false, 'click');
  const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
  const finder = button(page, t('Find PDF tools'));
  const search = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
  const remove = button(overview, t('Delete selected'));
  for (const term of searchTerms[task]) {
    await finder.click();
    await search.fill(term);
    const first = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true }).getByRole('option').first();
    await expect(first).toHaveAttribute('id', /-delete-pages$/u);
    await expect(first).toHaveAttribute('aria-disabled', 'false');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await search.press('Enter');
    await expect(button(overview, t('Select multiple pages'))).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    await expect(overview.locator('.page-overview-pick[aria-pressed=true]')).toHaveCount(0);
    await expect(remove).toBeInViewport();
    await expect(remove).toBeDisabled();
    await button(overview, t('Return to editing')).click();
    await expect(page.getByRole('region', { name: t('PDF editor'), exact: true })).toBeVisible();
  }
  await expect(finder).toBeFocused();
  await finder.click();
  await search.fill(searchTerms[task][0]);
  await search.press('Enter');
  await button(overview, t('Page {page}', { page: '2' })).click();
  await page.screenshot({ path: evidence.outputPath('german-desktop-delete-finder.png') });
  await remove.click();
  const confirm = page.getByRole('dialog', { name: t('Delete selected pages'), exact: true });
  await button(confirm, t('Confirm deletion')).click();
  await expect(overview.locator('.page-overview-pick')).toHaveCount(3);
  await button(overview, t('Return to editing')).click();
  const bytes = await save(page, t('Download PDF'), evidence.outputPath('german-desktop-delete-finder.pdf'), 'click');
  const reopened = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(reopened.getPageCount()).toBe(3);
  expect(reopened.getForm().getTextField('Account ID').getText()).toBe('00072');
});

test('deletes nested form placements and refills the surviving field after reopening', async ({ page, baseURL }, evidence) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = Buffer.from(await nestedPageDeletionFormPdf());
  const original = await PDFDocument.load(source, { updateMetadata: false });
  const outside = [];
  const origin = new URL(baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await page.goto(toolHref(task, 'en'));
  await choose(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Nested dispatch form.pdf', source), false, 'click');
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await expect(overview.locator('.page-overview-pick')).toHaveCount(3, { timeout: 30_000 });
  await button(overview, 'Page 2').click();
  await button(overview, 'Delete selected').click();
  const confirm = page.getByRole('dialog', { name: 'Delete selected pages', exact: true });
  await expect(confirm.getByText('Delete page 2? This can be undone.', { exact: true })).toBeVisible();
  await button(confirm, 'Confirm deletion').click();
  await expect(overview.locator('.page-overview-pick')).toHaveCount(2);
  await button(overview, 'Return to editing').click();
  const deleted = await save(page, 'Download PDF', evidence.outputPath('nested-widget-deleted.pdf'), 'click');
  const output = await PDFDocument.load(deleted, { updateMetadata: false, throwOnInvalidObject: true });
  expect(output.getPages().map(({ ref }) => String(ref))).toEqual([String(original.getPage(0).ref), String(original.getPage(2).ref)]);
  const fields = output.getForm();
  expect(fields.getFields().map((field) => field.getName()).sort()).toEqual(['Dispatch.Site.kept', 'Dispatch.Site.shared', 'unplaced']);
  expect(fields.getTextField('Dispatch.Site.kept').getText()).toBe('Alpha');
  expect(fields.getTextField('unplaced').getText()).toBe('Intentional form entry');
  const shared = fields.getTextField('Dispatch.Site.shared').acroField;
  expect(shared.getValue().decodeText()).toBe('00303');
  const [widget] = shared.Kids().asArray();
  expect(shared.Kids().size()).toBe(1);
  expect(output.getPage(1).node.Annots().asArray()).toContain(widget);
  expect(shared.getInheritableAttribute(name('Q')).asNumber()).toBe(1);
  expect(shared.getInheritableAttribute(name('DA')).decodeText()).toContain('/Helv 12 Tf');
  await writeFile(evidence.outputPath('nested-widget-source.pdf'), source);

  await button(page, 'Undo PDF edit').click();
  expect(await save(page, 'Download PDF', undefined, 'click')).toEqual(source);
  await page.goto(toolHref('pdf-viewer', 'en'));
  await choose(page, button(page.locator('.tool-page-actions'), 'Choose PDF'), upload('Nested dispatch form - edited.pdf', deleted), false, 'click');
  await button(page, 'Edit PDF').click();
  await button(page, 'Forms').click();
  const fill = page.getByRole('region', { name: 'Fill forms', exact: true });
  const next = fill.getByRole('textbox', { name: 'Dispatch.Site.shared', exact: true });
  await expect(next).toHaveValue('00303');
  await next.fill('00404');
  const refilled = await save(page, 'Download PDF', evidence.outputPath('nested-widget-refilled.pdf'), 'click');
  const reopened = await PDFDocument.load(refilled, { updateMetadata: false });
  expect(reopened.getForm().getTextField('Dispatch.Site.shared').getText()).toBe('00404');
  expect(reopened.getForm().getTextField('Dispatch.Site.kept').getText()).toBe('Alpha');
  expect(reopened.getForm().getFieldMaybe('Dispatch.Site.removed')).toBeUndefined();
  expect(outside).toEqual([]);
});
