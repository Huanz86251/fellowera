import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument, PDFString, degrees } from 'pdf-lib';
import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const desktop = [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }];
const shortcuts = ['select', 'highlight-text', 'ink', 'shape', 'image', 'redaction'];

async function specimen() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Trial measurements');
  pdf.setAuthor('Testing editor');
  for (const number of [1, 2, 3]) {
    const page = pdf.addPage(number === 2 ? [288, 792] : number === 3 ? [612, 1800] : [612, 792]);
    page.drawText('Trial measurements page ' + number, { x: 62, y: 710 });
    page.drawText('Code          Amount', { x: 62, y: 684 });
    page.drawText('0017          12', { x: 62, y: 660 });
    if (number === 1) page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [62, 708, 260, 730], A: { S: 'URI', URI: PDFString.of('https://example.invalid/measurements') } })));
  }
  return { name: 'three-measurements.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

async function openPdf(page, path = './?lang=en') {
  await page.goto(path);
  await page.locator('input[type=file]').first().setInputFiles(await specimen());
}

async function box(control) {
  return control.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  });
}

test('promotes common PDF edit actions and fits the remaining menu at desktop sizes', async ({ page }, proof) => {
  await page.setViewportSize(desktop[0]);
  await openPdf(page);
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const tools = editor.locator('.edit-desktop-tools');
  const toggle = button(editor, 'Editing tools');
  const menu = editor.locator('.edit-tool-buttons.tools-open');
  const paper = editor.locator('.edit-sheet');
  await expect(paper).toBeVisible();
  const measurements = [];
  for (const viewport of desktop) {
    await page.setViewportSize(viewport);
    await expect(tools).toBeVisible();
    expect(await tools.locator('button').evaluateAll((nodes) => nodes.map((node) => node.dataset.editTool))).toEqual(shortcuts);
    for (const id of shortcuts) await expect(tools.locator('[data-edit-tool="' + id + '"]')).toBeInViewport({ ratio: 1 });
    await toggle.click();
    await expect(menu).toBeVisible();
    expect(await menu.locator('[data-tool-group]:visible').count()).toBe(6);
    const measured = await menu.evaluate((popup) => {
      const frame = popup.getBoundingClientRect();
      const actions = [...popup.querySelectorAll('button')].filter((control) => control.getClientRects().length);
      return { height: frame.height, rendered: actions.length, clipped: actions.filter((control) => {
        const rectangle = control.getBoundingClientRect();
        return rectangle.bottom > frame.bottom + 1 || rectangle.right > frame.right + 1 || rectangle.left < frame.left - 1;
      }).length, overflow: popup.scrollHeight - popup.clientHeight };
    });
    expect(measured.clipped).toBe(0);
    expect(measured.overflow).toBeLessThanOrEqual(1);
    measurements.push({ viewport, ...measured });
    await page.screenshot({ path: proof.outputPath('editor-' + viewport.width + '.png') });
    await toggle.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  for (const [name, id] of [['Highlight text', 'highlight-text'], ['Pen', 'ink'], ['Shapes', 'shape'], ['Redact', 'redaction']]) {
    await button(tools, name).click();
    await expect(editor.locator('.edit-workarea')).toHaveAttribute('data-edit-panel', id);
  }
  await button(tools, 'Select').click();
  await expect(button(tools, 'Select')).toHaveAttribute('aria-pressed', 'true');

  const zoom = editor.getByLabel('Page zoom', { exact: true });
  await zoom.selectOption('1');
  await expect.poll(async () => (await box(paper)).width).toBe(816);
  const before = (await box(paper)).width;
  await button(editor, 'Zoom in').click();
  await expect(zoom).toHaveValue('1.25');
  await expect.poll(async () => (await box(paper)).width).toBeGreaterThan(before);
  await button(editor, 'Zoom out').click();
  await expect(zoom).toHaveValue('1');
  await expect.poll(async () => (await box(paper)).width).toBe(before);
  await zoom.selectOption('width');
  await expect.poll(async () => (await box(paper)).width).toBeGreaterThan(1100);
  const fitted = (await box(paper)).width;
  await button(editor, 'Zoom out').click();
  await expect.poll(async () => (await box(paper)).width).toBeLessThan(fitted);
  await zoom.selectOption('width');
  await button(editor, 'Page 2').click();
  await expect(button(editor, 'Zoom in')).toBeDisabled();
  await button(editor, 'Zoom out').click();
  await expect(zoom).toHaveValue('2.5');
  await button(editor, 'Page 3').click();
  await zoom.selectOption('page');
  await expect(button(editor, 'Zoom out')).toBeDisabled();
  await button(editor, 'Zoom in').click();
  await expect(zoom).toHaveValue('0.75');
  await button(editor, 'Page 1').click();
  await zoom.selectOption('width');

  for (const viewport of [{ width: 800, height: 600 }, { width: 390, height: 840 }]) {
    await page.setViewportSize(viewport);
    await expect(tools).toBeHidden();
    await expect(button(editor, 'Zoom in')).toBeHidden();
    await toggle.click();
    await expect(button(menu, 'Redact')).toBeVisible();
    await toggle.press('Escape');
    await expect(page.locator('.edit-stage')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
  await writeFile(proof.outputPath('editor-widths.json'), JSON.stringify(measurements, null, 2));
});

test('PDF clipboard retries stop after leaving the page or closing its details', async ({ page }) => {
  await openPdf(page);
  await button(page, 'Page details').click();
  const panel = page.getByRole('complementary', { name: 'Document details', exact: true });
  const copy = () => button(panel, 'Copy page text').click();
  const denyFirst = await delayClipboardPermission(page, copy);
  await button(page, 'Next PDF page').click();
  await expect(page.locator('.pdf-location-target')).toHaveAttribute('data-page-count', '2 / 3');
  expect(await denyFirst()).toBe(0);

  const denySecond = await delayClipboardPermission(page, copy);
  await button(panel, 'Close').click();
  await expect(panel).toBeHidden();
  expect(await denySecond()).toBe(0);
});

test('keeps PDF reading width while opening compact page details and flat-form guidance', async ({ page }, proof) => {
  await page.setViewportSize(desktop[0]);
  await openPdf(page);
  const sheet = page.locator('[data-pdf-paper="1"]').first();
  const panel = page.getByRole('complementary', { name: 'Document details', exact: true });
  const toggleDetails = button(page, 'Page details');
  const navigation = page.locator('.pdf-location');
  const toolbar = page.locator('.pdf-viewbar');
  const stage = page.locator('.pdf-stage').first();
  await expect(sheet).toBeVisible();
  const measurements = [];
  for (const viewport of desktop) {
    await page.setViewportSize(viewport);
    const top = await box(toolbar);
    const location = await box(navigation);
    const width = (await box(stage)).width;
    expect(location.y).toBeLessThan(top.y + top.height / 2);
    await toggleDetails.press('Enter');
    await expect(button(panel, 'Close')).toBeFocused();
    await expect(panel.getByText('Trial measurements', { exact: true })).toBeVisible();
    await expect(panel.getByRole('link')).toHaveAttribute('href', 'https://example.invalid/measurements');
    await expect(button(panel, 'Copy page text')).toBeEnabled();
    const details = await box(panel);
    expect(details.height).toBeLessThan(420);
    expect((await box(stage)).width).toBe(width);
    measurements.push({ viewport, toolbar: top, location, stageWidth: width, details });
    await page.screenshot({ path: proof.outputPath('reader-' + viewport.width + '.png') });
    await button(panel, 'Close').press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(toggleDetails).toBeFocused();
  }
  await openPdf(page, './fill-pdf-en.html');
  await expect(page.getByText('This PDF has no fillable fields', { exact: true })).toBeVisible();
  await expect(button(page, 'Fill on the page')).toBeInViewport({ ratio: 1 });
  const start = (await box(stage)).y;
  await page.locator('.pdf-flat-fill .pdf-flat-fill-close').click();
  await expect(page.getByText('This PDF has no fillable fields', { exact: true })).toHaveCount(0);
  await expect(button(page, 'Fill on the page')).toBeFocused();
  expect((await box(stage)).y).toBe(start);
  await button(page, 'Fill on the page').press('Enter');
  await expect(page.locator('.edit-workarea')).toHaveAttribute('data-edit-panel', 'text');
  await button(page, 'Back to reading').click();
  await expect(button(page, 'Fill on the page')).toBeVisible();
  await button(page, 'Next PDF page').click();
  await expect(navigation).toContainText('Page 2 of 3');
  await button(page, 'Previous PDF page').click();
  await expect(navigation).toContainText('Page 1 of 3');

  await page.setViewportSize({ width: 390, height: 840 });
  await expect(toggleDetails).toBeHidden();
  const panels = page.getByRole('group', { name: 'Workspace panels' });
  await button(panels, 'Details').click();
  await expect(panel.getByText('Trial measurements', { exact: true })).toBeVisible();
  await button(panels, 'Document').click();
  await expect(button(page, 'Next PDF page')).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await writeFile(proof.outputPath('reader-widths.json'), JSON.stringify(measurements, null, 2));
});

test('keeps the complete Ukrainian and Swahili OCR mode labels in the PDF-to-Excel setup', async ({ page }, proof) => {
  for (const locale of ['uk', 'sw']) {
    const copy = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    await page.setViewportSize(desktop[0]);
    await openPdf(page, './pdf-to-excel-' + locale + '.html');
    const dialog = page.locator('.table-extract-dialog[open]');
    const mode = dialog.getByLabel(copy.messages['Scan recognition'], { exact: true });
    const language = dialog.locator('.table-recognition-settings select').nth(1);
    for (const viewport of desktop) {
      await page.setViewportSize(viewport);
      const measurement = await mode.evaluate((control) => {
        const style = getComputedStyle(control);
        const context = document.createElement('canvas').getContext('2d');
        context.font = style.font;
        return { label: control.selectedOptions[0].textContent, text: context.measureText(control.selectedOptions[0].textContent).width,
          available: control.clientWidth - parseFloat(style.paddingLeft) - Math.max(18, parseFloat(style.paddingRight)) };
      });
      expect(measurement.label).toBe(copy.messages['When selectable text is missing']);
      expect(measurement.available).toBeGreaterThan(measurement.text);
      expect((await box(language)).y).toBeGreaterThan((await box(mode)).y);
    }
    await page.setViewportSize({ width: 390, height: 840 });
    await mode.selectOption('off');
    await expect(language).toHaveCount(0);
    await mode.selectOption('auto');
    await expect(language).toBeVisible();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: proof.outputPath('ocr-' + locale + '-390.png') });
  }
});

test('resumes the same physical PDF page at its previous reading position', async ({ page }, proof) => {
  const pdf = await PDFDocument.create();
  for (let number = 1; number <= 29; number++) {
    const height = number === 15 ? 1600 : 560 + (number % 3) * 80;
    const sheet = pdf.addPage([number === 15 ? 630 : 395 + (number % 4) * 31, height]);
    if (number % 4 === 0) sheet.setRotation(degrees(90));
    for (let line = 0; line < (number === 15 ? 26 : 5); line++) {
      sheet.drawText('Canal inspection ' + number + ' - station ' + (line + 1), { x: 42, y: height - 36 - line * 53 });
    }
  }
  const source = Buffer.from(await pdf.save());
  await writeFile(proof.outputPath('source.pdf'), source);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Canal inspection.pdf', mimeType: 'application/pdf', buffer: source });
  const layout = page.getByLabel('PDF page layout', { exact: true });
  const zoom = page.getByLabel('PDF zoom', { exact: true });
  await layout.selectOption('OneColumn');
  const jump = page.getByRole('textbox', { name: 'Jump to page', exact: true });
  await jump.fill('15');
  await jump.press('Enter');
  await zoom.selectOption('200');
  const stage = page.locator('.pdf-stage').first();
  const paper = stage.locator('[data-pdf-paper="15"]');
  await expect(paper.locator('canvas')).toBeVisible();
  await expect.poll(() => stage.evaluate((node) => node.scrollHeight)).toBeGreaterThan(2600);
  await stage.evaluate((node) => {
    const paper = node.querySelector('[data-pdf-paper="15"]');
    const frame = node.getBoundingClientRect();
    node.scrollTo(200, node.scrollTop + paper.getBoundingClientRect().top - frame.top + 1510);
  });
  const position = () => stage.evaluate((node) => {
    const paper = node.querySelector('[data-pdf-paper="15"]');
    const bounds = paper?.getBoundingClientRect();
    return { x: node.scrollLeft, y: bounds ? node.getBoundingClientRect().top - bounds.top : null,
      scrollTop: node.scrollTop, scrollWidth: node.scrollWidth, scrollHeight: node.scrollHeight,
      paperWidth: bounds?.width, paperHeight: bounds?.height };
  });
  await expect.poll(async () => Math.abs((await position()).y - 1510)).toBeLessThan(3);
  const before = await position();
  await button(page, 'Edit PDF').click();
  await expect(page.getByRole('region', { name: 'PDF editor', exact: true }).locator('.edit-sheet').first()).toBeVisible();
  await button(page, 'Back to reading').click();
  await expect(layout).toHaveValue('OneColumn');
  await expect(zoom).toHaveValue('200');
  await expect(paper.locator('canvas')).toBeVisible();
  await expect.poll(() => stage.evaluate((node) => node.scrollHeight)).toBeGreaterThan(2600);
  await expect.poll(async () => Math.abs((await position()).y - before.y)).toBeLessThan(3);
  await expect.poll(async () => Math.abs((await position()).x - before.x)).toBeLessThan(3);
  const returned = await position();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  const delivered = await readFile(await download.path());
  expect(delivered.equals(source)).toBe(true);
  await writeFile(proof.outputPath('readback.pdf'), delivered);
  await writeFile(proof.outputPath('position.json'), JSON.stringify({ before, returned, page: 15,
    view: { layout: 'OneColumn', zoom: '200' }, downloadedBytes: delivered.length, byteIdentical: true }, null, 2));
});
