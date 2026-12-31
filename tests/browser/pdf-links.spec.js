import { expectCandidateKeys } from './composition-keys.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';
import { linkFixture } from '../pdf-links-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const linkPanel = (page) => page.getByRole('region', { name: 'PDF links', exact: true });
const fields = (page, label = 'Add PDF link') => page.getByRole('dialog', { name: label, exact: true });
const destination = (dialog) => dialog.getByRole('combobox', { name: 'Link destination', exact: true });
const canvas = (page) => editor(page).locator('.edit-sheet');
const address = (dialog) => dialog.getByPlaceholder('https://example.com', { exact: true });
const name = PDFName.of;

async function open(page, bytes, filename = 'Station links.pdf') {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function searchTool(page, scope) {
  await button(scope, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  const query = finder.getByRole('combobox');
  await query.fill('hyperlink');
  return { finder, query };
}

async function startLinks(page, scope = page) {
  const { query } = await searchTool(page, scope);
  await query.press('Enter');
  const panel = linkPanel(page);
  await expect(panel).toBeVisible();
  return panel;
}

async function drag(page, locator, [fromX, fromY], [toX, toY]) {
  await locator.scrollIntoViewIfNeeded();
  const bounds = await locator.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * fromX, bounds.y + bounds.height * fromY);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * toX, bounds.y + bounds.height * toY, { steps: 12 });
  await page.mouse.up();
}

async function newArea(page, points = [[.12, .47], [.40, .52]]) {
  await button(linkPanel(page), 'Draw area').click();
  await drag(page, canvas(page), ...points);
  const dialog = fields(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function output(page, filename) {
  const waiting = page.waitForEvent('download');
  await button(editor(page), 'Download PDF').click();
  await (await waiting).saveAs(filename);
  return readFile(filename);
}

function nativeLinks(pdf, index) {
  return (pdf.getPage(index).node.Annots()?.asArray() ?? []).map((ref) => pdf.context.lookup(ref, PDFDict))
    .filter((item) => item.get(name('Subtype')) === name('Link'));
}

function byLabel(pdf, index, label) {
  return nativeLinks(pdf, index).find((item) => item.lookup(name('Contents'))?.decodeText?.() === label);
}

test('PDF clipboard retries stop after selecting a different link', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage();
  for (const y of [290, 352]) {
    sheet.node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [35, y, 124, y + 22],
      A: { S: 'URI', URI: PDFString.of('https://example.invalid/' + y) },
    })));
  }
  await open(page, await pdf.save());
  const panel = await startLinks(page);
  const links = panel.getByRole('list', { name: 'PDF link list' }).getByRole('button');
  await links.first().click();
  const deny = await delayClipboardPermission(page, () => button(panel, 'Copy link').click());
  await links.nth(1).click();
  await expect(links.nth(1)).toHaveAttribute('aria-pressed', 'true');
  expect(await deny()).toBe(0);
});

test('draws, resizes and restores a website link and activates its region after reopening', async ({ page, context, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const source = await linkFixture();
  const received = [];
  const web = 'https://example.com/station-check';
  await context.route(web, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Station reference</h1>' }));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) received.push(url.href);
  });
  await open(page, source);
  await button(page, 'Fill form').click();
  const workbench = editor(page);
  await workbench.getByLabel('Retained ID', { exact: true }).fill('G-019');
  const panel = await startLinks(page, workbench);
  const dialog = await newArea(page);
  await dialog.getByRole('textbox', { name: /Link label/ }).fill('阀门检查');
  await address(dialog).fill('example.com/station-draft');
  await expectCandidateKeys(address(dialog), { key: 'Enter' });
  await expect(address(dialog)).toBeFocused();
  await expect(dialog.getByText('https://example.com/station-draft', { exact: true })).toBeVisible();
  await button(dialog, 'Save link').click();
  await expect(dialog).toBeHidden();
  const authored = canvas(page).getByRole('button', { name: '阀门检查', exact: true });
  await expect(authored).toBeVisible();
  const resize = canvas(page).getByRole('button', { name: 'Resize link from bottom right', exact: true });
  await expect(resize).toBeEnabled();
  const start = await authored.boundingBox();
  await authored.press('Shift+ArrowRight');
  await expect.poll(async () => (await authored.boundingBox())?.x ?? 0).toBeGreaterThan(start.x + 3);
  await resize.press('Shift+ArrowDown');
  await expect.poll(async () => (await authored.boundingBox())?.height ?? 0).toBeGreaterThan(start.height + 3);
  await button(panel, 'Edit link').click();
  const change = fields(page, 'Edit PDF link');
  await destination(change).selectOption('website');
  await expect(address(change)).toHaveValue('https://example.com/station-draft');
  await address(change).fill(web);
  await button(change, 'Save link').click();
  await expect(change).toBeHidden();
  await button(panel, 'Remove link').click();
  await button(fields(page, 'Remove this link?'), 'Remove link').click();
  await expect(authored).toHaveCount(0);
  await button(workbench, 'Undo PDF edit').click();
  await expect(authored).toBeVisible();
  expect(received).toEqual([]);
  await page.screenshot({ path: evidence.outputPath('website-editor.png'), animations: 'disabled' });
  const file = await output(page, evidence.outputPath('link-website.pdf'));
  await writeFile(evidence.outputPath('link-source.pdf'), source);
  const saved = await PDFDocument.load(file, { updateMetadata: false });
  const uri = byLabel(saved, 0, '阀门检查').lookup(name('A'), PDFDict).lookup(name('URI')).decodeText();
  expect(uri).toBe(web);
  expect(saved.getForm().getTextField('Retained ID').getText()).toBe('G-019');

  await open(page, file, 'Saved website link.pdf');
  const link = page.locator('.pdf-link-overlay').filter({ visible: true }).and(page.getByRole('link', { name: 'Open link 阀门检查', exact: true }));
  await expect(link).toHaveAttribute('href', web);
  const newPage = context.waitForEvent('page');
  await link.click();
  const target = await newPage;
  await expect(target.getByRole('heading', { name: 'Station reference' })).toBeVisible();
  await target.close();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('previews a precise cropped destination and follows its physical page after reordering', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const source = await linkFixture();
  await open(page, source);
  const panel = await startLinks(page);
  const dialog = await newArea(page, [[.13, .40], [.49, .448]]);
  await dialog.getByRole('textbox', { name: /Link label/ }).fill('Inspect valve location');
  await destination(dialog).selectOption('page');
  const pageField = dialog.getByLabel('Target page or label', { exact: true });
  await expect(pageField).toHaveValue('Plan A');
  await pageField.fill('Missing reference');
  await expect(button(dialog, 'Save link')).toBeDisabled();
  await pageField.fill('#2');
  await button(dialog, 'Use page').click();
  await button(dialog, 'Start at a point').click();
  await dialog.getByRole('combobox', { name: 'Destination zoom', exact: true }).selectOption('1.5');
  const target = button(dialog, 'Choose destination point on preview');
  await expect(target.getByRole('img', { name: 'Destination page preview' })).toBeVisible();
  const bounds = await target.boundingBox();
  const position = { x: Math.floor(bounds.width * .456), y: Math.floor(bounds.height * .324) };
  await target.evaluate((element) => element.addEventListener('click', (event) => {
    const box = element.getBoundingClientRect();
    element.dataset.observedPointer = JSON.stringify({
      width: box.width, height: box.height, x: event.clientX - box.left, y: event.clientY - box.top,
    });
  }, { once: true }));
  await target.click({ position });
  const pointer = JSON.parse(await target.getAttribute('data-observed-pointer'));
  await expect(dialog.getByText('Point selected. Select the preview again to move it.')).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('target-rotated-preview.png'), animations: 'disabled' });
  await button(dialog, 'Save link').click();
  await expect(dialog).toBeHidden();
  await button(panel, 'Preview destination').click();
  const viewing = fields(page, 'Preview link destination');
  await expect(viewing.getByRole('img', { name: 'Destination page preview' })).toBeVisible();
  await button(viewing, 'Open target page in editor').click();
  await expect(canvas(page).getByRole('img', { name: 'Preview of page 2', exact: true })).toBeVisible();
  const workbench = editor(page);
  await button(workbench.getByRole('navigation', { name: 'PDF editing tools' }), 'Organize pages').click();
  await button(workbench.getByRole('complementary', { name: 'Edit options' }), 'Move earlier').click();
  await expect(canvas(page).getByRole('img', { name: 'Preview of page 1', exact: true })).toBeVisible();

  const file = await output(page, evidence.outputPath('link-rotated.pdf'));
  await writeFile(evidence.outputPath('link-rotate-source.pdf'), source);
  await writeFile(evidence.outputPath('target-click.json'), JSON.stringify(pointer));
  const saved = await PDFDocument.load(file, { updateMetadata: false });
  const dest = byLabel(saved, 1, 'Inspect valve location').lookup(name('A'), PDFDict).lookup(name('D'), PDFArray);
  expect(dest.get(0)).toEqual(saved.getPage(0).ref);
  expect(dest.get(1)).toEqual(name('XYZ'));
  expect(dest.lookup(2).asNumber()).toBeCloseTo(40 + pointer.y / pointer.height * 510, 1);
  expect(dest.lookup(3).asNumber()).toBeCloseTo(64 + pointer.x / pointer.width * 580, 1);
  expect(dest.lookup(4).asNumber()).toBe(1.5);
  expect(saved.getPage(0).getRotation().angle).toBe(90);

  await open(page, file, 'Saved internal link.pdf');
  const selector = page.locator('.pdf-outline').getByLabel('Jump to page', { exact: true });
  await selector.fill('#2');
  await selector.press('Enter');
  await page.locator('.pdf-link-overlay').and(page.getByRole('button', { name: 'Inspect valve location', exact: true })).click();
  await expect(page.locator('.pdf-location')).toContainText('Page 1 of 3');
  await expect(page.getByLabel('PDF zoom')).toHaveValue('destination');
  await expect(page.locator('.pdf-sheet').getByText('North inspection station')).toBeAttached();
  await page.screenshot({ path: evidence.outputPath('target-after-reopening.png'), animations: 'disabled' });
});

test('links multiple selected text lines in one edit and preserves imported action chains and locked links', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await open(page, await linkFixture());
  const panel = await startLinks(page);
  await button(panel, 'Select text').click();
  await drag(page, canvas(page), [70 / 600, 178 / 720], [283 / 600, 215 / 720]);
  await button(panel, 'Link selected text').click();
  const dialog = fields(page);
  await expect(dialog.getByText('2 text areas', { exact: true })).toBeVisible();
  await dialog.getByRole('textbox', { name: /Link label/ }).fill('Email fleet support');
  await destination(dialog).selectOption('email');
  await dialog.getByPlaceholder('name@example.com').fill('support@example.invalid');
  await button(dialog, 'Save link').click();
  const workbench = editor(page);
  const active = canvas(page).getByRole('button', { name: 'Email fleet support', exact: true });
  await expect(active).toHaveCount(2);
  await button(workbench, 'Undo PDF edit').click();
  await expect(active).toHaveCount(0);
  await button(workbench, 'Redo PDF edit').click();
  await expect(active).toHaveCount(2);
  await button(panel, 'Whole PDF').click();
  const search = panel.getByRole('searchbox', { name: 'Search links', exact: true });
  await search.fill('locked contact');
  await panel.getByRole('list').getByRole('button', { name: /Locked contact link/ }).click();
  await expect(button(panel, 'Edit link')).toBeDisabled();
  await expect(button(panel, 'Remove link')).toBeDisabled();
  await search.fill('original index');
  await panel.getByRole('list').getByRole('button', { name: /Original index/ }).click();
  await button(panel, 'Edit link').click();
  const edit = fields(page, 'Edit PDF link');
  await expect(destination(edit)).toHaveValue('keep');
  await edit.getByRole('textbox', { name: /Link label/ }).fill('Existing index revised label');
  await button(edit, 'Save link').click();
  await expect(edit).toBeHidden();
  const file = await output(page, evidence.outputPath('link-text.pdf'));
  const saved = await PDFDocument.load(file, { updateMetadata: false });
  const original = byLabel(saved, 0, 'Existing index revised label');
  const chain = original.lookup(name('A'), PDFDict);
  expect(chain.lookup(name('URI')).decodeText()).toBe('https://example.invalid/retained-index');
  expect(chain.lookup(name('Next'), PDFDict).lookup(name('S'))).toEqual(name('GoTo'));
  const fromText = nativeLinks(saved, 0).filter((item) => item.lookup(name('Contents'))?.decodeText?.() === 'Email fleet support');
  expect(fromText).toHaveLength(2);
  for (const item of fromText) expect(item.lookup(name('A'), PDFDict).lookup(name('URI')).decodeText()).toBe('mailto:support@example.invalid');
  expect(byLabel(saved, 1, 'Imported named link').lookup(name('Dest')).decodeText()).toBe('maintenance-appendix');
  expect(byLabel(saved, 2, 'Locked contact link').lookup(name('F')).asNumber()).toBe(128);
});

test('fits the link inspector on a 390 px screen and applies document editing permissions', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await open(page, await linkFixture());
    const panel = await startLinks(page);
    await button(panel, 'Draw area').click();
    await button(editor(page), 'Place in the middle').click();
    const dialog = fields(page);
    await address(dialog).fill('https://');
    await expect(button(dialog, 'Save link')).toBeDisabled();
    await destination(dialog).selectOption('page');
    await button(dialog, 'Start at a point').click();
    const choose = button(dialog, 'Choose destination point on preview');
    await expect(choose).toBeVisible();
    await choose.press('Enter');
    const save = button(dialog, 'Save link');
    await expect(save).toBeEnabled();
    const stickyControls = dialog.locator('.dialog-heading .icon-button, .pdf-link-footer .button');
    const touchTargets = await stickyControls.evaluateAll((controls) => controls.map((control) => {
      const { left, top, width, height, bottom } = control.getBoundingClientRect();
      const center = left + width / 2;
      return { height, top: control.contains(document.elementFromPoint(center, top + 1)),
        bottom: control.contains(document.elementFromPoint(center, bottom - 1)) };
    }));
    expect(touchTargets).toHaveLength(3);
    for (const target of touchTargets) {
      expect(target).toMatchObject({ top: true, bottom: true });
      expect(target.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: evidence.outputPath('link-page-mobile.png'), animations: 'disabled' });
    await destination(dialog).selectOption('phone');
    await dialog.getByPlaceholder('+86 10 5555 0100').fill('+86 (10) 5555-0100');
    await expect(button(dialog, 'Save link')).toBeEnabled();
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: evidence.outputPath('link-mobile.png'), animations: 'disabled' });
    await button(dialog, 'Cancel').click();
    await expect(dialog).toBeHidden();
    await expect(editor(page).locator('.edit-link-source-outline')).toHaveCount(0);
    await page.evaluate(() => {
      document.addEventListener('focusin', function recordFirstLinkFocus(event) {
        const dialog = event.target.closest('dialog[aria-label="Add PDF link"]');
        if (!dialog) return;
        dialog.dataset.firstFocus = event.target.getAttribute('placeholder') ?? 'other control';
        document.removeEventListener('focusin', recordFirstLinkFocus);
      });
    });
    await button(editor(page), 'Place in the middle').click();
    await expect(dialog).toHaveAttribute('data-first-focus', 'https://example.com');
    const label = dialog.getByRole('textbox', { name: /Link label/ });
    await label.fill('Call station');
    await destination(dialog).selectOption('phone');
    const phone = dialog.getByPlaceholder('+86 10 5555 0100');
    await expect(phone).toBeFocused();
    await phone.fill('+86 (10) 5555-0100');
    await expect(label).toHaveValue('Call station');
    await button(dialog, 'Save link').click();
    await expect(dialog).toBeHidden();
    const file = await output(page, evidence.outputPath('link-phone.pdf'));
    const saved = await PDFDocument.load(file, { updateMetadata: false });
    expect(byLabel(saved, 0, 'Call station').lookup(name('A'), PDFDict).lookup(name('URI')).decodeText()).toBe('tel:+861055550100');
    await open(page, await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url)), 'Fill only.pdf');
    await page.getByLabel('PDF password', { exact: true }).fill('form-fixture-fill');
    await button(page, 'Unlock').click();
    const { finder } = await searchTool(page, page);
    await expect(finder.getByRole('option', { name: /Edit PDF links/ })).toHaveAttribute('aria-disabled', 'true');
  } finally { await page.close(); }
});

test('moves and resizes an imported multi-area link while its saved quads and action stay aligned', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const source = await linkFixture();
  await open(page, source);
  const panel = await startLinks(page);
  await button(panel, 'Whole PDF').click();
  await panel.getByRole('searchbox').fill('imported named');
  await panel.getByRole('list').getByRole('button', { name: /Imported named link/ }).click();
  const area = canvas(page).getByRole('button', { name: 'Imported named link', exact: true });
  const corner = canvas(page).getByRole('button', { name: 'Resize link from bottom right', exact: true });
  await expect(corner).toBeEnabled();
  const before = await area.boundingBox();
  await area.press('Shift+ArrowRight');
  await expect.poll(async () => (await area.boundingBox())?.x ?? 0).toBeGreaterThan(before.x + 3);
  await expect(corner).toBeEnabled();
  await corner.press('Shift+ArrowDown');
  await expect.poll(async () => (await area.boundingBox())?.height ?? 0).toBeGreaterThan(before.height + 3);
  await button(editor(page), 'Undo PDF edit').click();
  await expect.poll(async () => (await area.boundingBox())?.height ?? 0).toBeCloseTo(before.height, 0);
  await button(editor(page), 'Redo PDF edit').click();
  await expect.poll(async () => (await area.boundingBox())?.height ?? 0).toBeGreaterThan(before.height + 3);
  const file = await output(page, evidence.outputPath('link-quad-moved.pdf'));
  await writeFile(evidence.outputPath('link-quad-source.pdf'), source);
  const saved = await PDFDocument.load(file, { updateMetadata: false });
  const link = byLabel(saved, 1, 'Imported named link');
  const rect = link.lookup(name('Rect'), PDFArray).asArray().map((value) => value.asNumber());
  const points = link.lookup(name('QuadPoints'), PDFArray).asArray().map((value) => value.asNumber());
  expect(rect[1]).toBeGreaterThan(225);
  expect(rect[2] - rect[0]).toBeGreaterThan(244);
  expect(points[1]).toBeCloseTo(rect[3], 1);
  expect(points[10]).toBeCloseTo(rect[2], 1);
  expect(points[13]).toBeCloseTo(rect[1], 1);
  expect(link.lookup(name('Dest')).decodeText()).toBe('maintenance-appendix');

  await open(page, file, 'Reviewed link regions.pdf');
  const jump = page.locator('.pdf-outline').getByLabel('Jump to page', { exact: true });
  await jump.fill('#2');
  await jump.press('Enter');
  const hits = page.locator('.pdf-link-overlay').and(page.getByRole('button', { name: 'Imported named link', exact: true }));
  await expect(hits).toHaveCount(2);
  await expect(hits.nth(1)).toHaveAttribute('tabindex', '-1');
  await hits.first().scrollIntoViewIfNeeded();
  const areas = await hits.evaluateAll((nodes) => nodes.map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, right: x + width, bottom: y + height };
  }));
  const [left, right] = areas.sort((a, b) => a.x - b.x);
  const gap = { x: (left.right + right.x) / 2, y: (Math.max(left.y, right.y) + Math.min(left.bottom, right.bottom)) / 2 };
  expect(right.x - left.right).toBeGreaterThan(2);
  expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.pdf-link-overlay')), gap)).toBe(false);
  await page.mouse.click(gap.x, gap.y);
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 3');
  await hits.first().click();
  await expect(page.locator('.pdf-location')).toContainText('Page 3 of 3');
});
