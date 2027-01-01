import { expectCandidateKeys } from './composition-keys.js';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { protectionArgs } from '../../src/pdf/protection.js';
import { cjkPdf, editablePdf } from '../pdf-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paper = (page) => page.locator('.edit-sheet[aria-busy=false]');
const marks = (page) => paper(page).locator('.annotation-hit[aria-label="Review"]');
const selected = (page) => paper(page).locator('.annotation-hit.selected');
const tools = (page) => page.locator('.edit-primary-tools button').evaluateAll((nodes) => nodes.map((node) => node.dataset.editTool));

async function moveBurst(page, count, shiftKey = false) {
  // Deliver one held key without test-runner round trips spanning the editor's 300 ms pause.
  await page.evaluate(({ count, shiftKey }) => {
    const options = { key: 'ArrowRight', bubbles: true, cancelable: true, shiftKey };
    for (let index = 0; index < count; index++) {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { ...options, repeat: index > 0 }));
    }
    document.activeElement.dispatchEvent(new KeyboardEvent('keyup', options));
  }, { count, shiftKey });
}

async function open(page, bytes, lang = 'en', edit = true) {
  await page.goto('./?lang=' + lang);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Local review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  const action = button(page, lang === 'zh' ? '编辑 PDF' : 'Edit PDF');
  await expect(action).toBeEnabled({ timeout: 15000 });
  if (edit) {
    await action.click();
    await expect(paper(page)).toBeVisible({ timeout: 20000 });
  }
}

async function readCopy(page, proof, name = 'Download PDF') {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  const path = proof.outputPath('edited.pdf');
  await file.saveAs(path);
  return PDFDocument.load(await readFile(path));
}

function annotations(pdf, index, type) {
  return (pdf.getPage(index).node.Annots()?.asArray() ?? []).map((ref) => pdf.context.lookup(ref))
    .filter((annotation) => annotation.get(PDFName.of('Subtype')).toString() === '/' + type);
}

async function timetable(count) {
  const pdf = await PDFDocument.create();
  for (let number = 1; number <= count; number++) {
    const sheet = pdf.addPage([620, 820]);
    sheet.drawText('Ferry service ' + number, { x: 36, y: 660, size: 18 });
  }
  return pdf.save();
}

test('zooms from the PDF editor and limits its shortcut guide to that view', async ({ page }) => {
  await open(page, await editablePdf());
  const zoom = page.locator('.pdf-edit-magnification select');
  await zoom.selectOption('1');
  await zoom.press('Control+=');
  await expect(zoom).toHaveValue('1');
  await button(page.locator('.edit-desktop-tools'), 'Select').click();
  for (const [key, value] of [['Control+=', '1.25'], ['Meta+Shift+=', '1.6'], ['Control+-', '1.25'], ['Control+0', '1']]) {
    await page.keyboard.press(key);
    await expect(zoom).toHaveValue(value);
  }
  await expect(paper(page)).toBeVisible();
  const guide = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await page.keyboard.press('?');
  await expect(guide.getByText('Page zoom · 100%', { exact: true })).toBeVisible();
  await expect(guide.locator('.shortcuts dt')).toHaveCount(27);
  await expect(guide.getByText('Next match')).toBeVisible();
  await page.keyboard.press('Control+=');
  await expect(zoom).toHaveValue('1');
  await page.keyboard.press('Escape');
  await page.locator('.statusbar button').click();
  await expect(guide.getByText('Zoom in', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'Back to reading').click();
  await expect(zoom).toHaveCount(0);
  await page.locator('.statusbar button').click();
  await expect(guide.locator('.pdf-shortcut-groups')).toHaveCount(0);
  await expect(guide.locator('.shortcuts dt')).toHaveCount(9);
});

test('keeps finding, changing and exporting Chinese PDF wording reachable by task', async ({ page }, proof) => {
  const original = await timetable(3);
  await open(page, original, 'zh');
  const field = page.locator('.pdf-tool-finder input');
  const tool = async (phrase, id) => {
    await page.keyboard.press('Control+/');
    await field.fill(phrase);
    await expect(field).toHaveAttribute('aria-activedescendant', new RegExp('-' + id + '$'));
    await field.press('Enter');
    await expect(field).toHaveCount(0);
  };
  await tool('查找原文', 'find-text');
  const input = page.locator('.edit-content-find input');
  await expect(input).toBeFocused();
  await input.fill('service 2');
  await input.press('Enter');
  await expect(page.locator('.edit-content-find [role=status]')).toHaveText('1 / 1');
  await expect(paper(page).locator('.edit-find-hit polygon').first()).toBeInViewport();
  await input.press('Escape');
  await tool('改文字', 'replace');
  await expect(page.locator('.replace-search input').first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), tool('导出 PDF', 'download')]);
  const path = proof.outputPath('unmodified.pdf');
  await download.saveAs(path);
  expect(await readFile(path)).toEqual(Buffer.from(original));
});

test('routes Spanish firma to visible signing and keeps certificate signing distinct', { tag: '@document-regression' }, async ({ page }, proof) => {
  await page.goto('./?lang=es-es');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Prueba.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await timetable(2)),
  });
  await expect(page.locator('.pdf-reader-edit')).toBeEnabled();
  const tool = async (phrase, id) => {
    await page.keyboard.press('Control+/');
    const field = page.locator('.pdf-tool-finder input');
    await field.fill(phrase);
    await expect(field).toHaveAttribute('aria-activedescendant', new RegExp('-' + id + '$'));
    await field.press('Enter');
    await expect(field).toHaveCount(0);
  };
  await tool('firma', 'signature');
  const dialog = page.locator('.pdf-signature-dialog');
  await expect(dialog).toBeVisible({ timeout: 20000 });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await tool('firma digital', 'certificate-sign');
  await expect(page.locator('.certificate-targets')).toBeVisible();
  await tool('firma manuscrita', 'signature');
  await button(dialog, 'Escribir').click();
  await dialog.getByLabel('Nombre o iniciales').fill('DEMO 42');
  const place = button(dialog, 'Colocar firma');
  await expect(place).toBeEnabled({ timeout: 15_000 });
  await place.press('Enter');
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(button(page, 'Colocar en el centro')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(paper(page), 'Firma escrita con el teclado')).toBeVisible();
  const saved = await readCopy(page, proof, 'Descargar PDF');
  expect(annotations(saved, 0, 'Stamp')).toHaveLength(1);
  expect(annotations(saved, 1, 'Stamp')).toHaveLength(0);
});

test('filters ordinary PDF matches in the reader and editor without keeping stale highlights', async ({ page }) => {
  const original = await PDFDocument.create();
  for (const line of ['CAT cat scatter cat2 Cat CAT_x', 'Blank control', 'CAT']) {
    original.addPage([540, 720]).drawText(line, { x: 35, y: 620, size: 16 });
  }
  await open(page, await original.save(), 'en', false);
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(paper(page)).toBeVisible({ timeout: 20000 });
    }
    await page.keyboard.press('Control+f');
    const bar = page.locator(editor ? '.edit-content-find' : '.search-form');
    const field = bar.getByRole('textbox', { name: 'Find PDF text' });
    const casing = button(bar, 'Match case');
    const whole = button(bar, 'Whole words');
    const status = page.locator(editor ? '.edit-content-find [role=status]' : '.pdf-find-position');
    const hit = page.locator(editor ? '.edit-find-hit polygon' : '.pdf-find-hit').first();
    async function check(index, total) {
      await expect(status).toHaveText(editor ? index + ' / ' + total : 'Match ' + index + ' of ' + total);
      await expect(hit).toBeInViewport();
    }
    await expect(casing).toHaveAttribute('aria-pressed', 'false');
    await field.fill('CAT');
    await field.press('F3');
    await check(1, 7);
    await casing.click();
    await check(1, 3);
    await whole.click();
    await check(1, 2);
    await expect(whole).toBeFocused();
    if (!editor) await expect(page.locator('.result-scroll mark')).toHaveText(['CAT', 'CAT']);
    await whole.press('Shift+F3');
    await check(2, 2);
    await field.fill('No match');
    await expect(hit).toHaveCount(0);
    await field.fill('CAT');
    await field.press('Shift+F3');
    await check(2, 2);
    if (editor) {
      await field.press('Escape');
      await page.keyboard.press('Control+f');
      await expect(whole).toHaveAttribute('aria-pressed', 'true');
      await field.press('Enter');
      await check(2, 2);
    } else {
      await button(bar, 'Reset').click();
      await expect(whole).toHaveAttribute('aria-pressed', 'false');
    }
  }
});

test('keeps accents distinct by default in both PDF views and ignores them on request', async ({ page }) => {
  const original = await PDFDocument.create();
  const first = original.addPage([540, 720]);
  first.drawText('Cafe   Café   CAFÉ   Cafeteria', { x: 36, y: 620, size: 18 });
  first.drawText('C a f é', { x: 36, y: 552, size: 18 });
  original.addPage([540, 720]).drawText('Café', { x: 36, y: 620, size: 18 });
  await open(page, await original.save(), 'en', false);
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(paper(page)).toBeVisible({ timeout: 20000 });
    }
    await page.keyboard.press('Control+f');
    const bar = page.locator(editor ? '.edit-content-find' : '.search-form');
    const field = bar.getByRole('textbox', { name: 'Find PDF text' });
    const accents = button(bar, 'Ignore accents');
    const status = page.locator(editor ? '.edit-content-find [role=status]' : '.pdf-find-position');
    const hit = page.locator(editor ? '.edit-find-hit polygon' : '.pdf-find-hit').first();
    async function check(count) {
      await expect(status).toHaveText(editor ? '1 / ' + count : 'Match 1 of ' + count);
      await expect(hit).toBeInViewport();
    }
    await expect(accents).toHaveAttribute('aria-pressed', 'false');
    await field.fill('Cafe');
    await field.press('F3');
    await check(2);
    await button(bar, 'Whole words').click();
    await check(1);
    await accents.press('Space');
    await expect(accents).toBeFocused();
    await check(4);
    await button(bar, 'Match case').click();
    await check(3);
    await button(bar, 'Ignore spaces').click();
    await check(4);
    await accents.press('Shift+F3');
    await expect(status).toHaveText(editor ? '4 / 4' : 'Match 4 of 4');
    await expect(hit).toBeInViewport();
    await accents.click();
    await check(1);
    await expect(field).toHaveValue('Cafe');
  }
});

test('ignores spaces on demand for ordinary PDF search without combining separate columns', async ({ page }) => {
  const original = await PDFDocument.create();
  const first = original.addPage([540, 720]);
  first.drawText('Part A B 52', { x: 32, y: 600, size: 16 });
  first.drawText('AB', { x: 32, y: 534, size: 16 });
  first.drawText('52', { x: 422, y: 534, size: 16 });
  original.addPage([540, 720]).drawText('Part AB52', { x: 32, y: 600, size: 16 });
  await open(page, await original.save(), 'en', false);
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(paper(page)).toBeVisible({ timeout: 20000 });
    }
    await page.keyboard.press('Control+f');
    const bar = page.locator(editor ? '.edit-content-find' : '.search-form');
    const field = bar.getByRole('textbox', { name: 'Find PDF text' });
    const spaces = button(bar, 'Ignore spaces');
    const status = page.locator(editor ? '.edit-content-find [role=status]' : '.pdf-find-position');
    const hit = page.locator(editor ? '.edit-find-hit polygon' : '.pdf-find-hit').first();
    async function check(index, count) {
      await expect(status).toHaveText(editor ? index + ' / ' + count : 'Match ' + index + ' of ' + count);
      await expect(hit).toBeInViewport();
    }
    await expect(spaces).toHaveAttribute('aria-pressed', 'false');
    await field.fill('AB52');
    await field.press('F3');
    await check(1, 1);
    await spaces.press('Space');
    await expect(spaces).toBeFocused();
    await expect(status).toHaveText(editor ? '1 / 2' : /Match [12] of 2/);
    await spaces.press('F3');
    await check(editor ? 2 : 1, 2);
    await spaces.click();
    await check(1, 1);
  }
});

test('excludes remote columns from the default PDF phrase search while keeping adjacent and wrapped words', async ({ page }) => {
  const original = await PDFDocument.create();
  const first = original.addPage([540, 720]);
  first.drawText('RJ', { x: 32, y: 600, size: 16 });
  first.drawText('71  RJ 71', { x: 418, y: 600, size: 16 });
  const second = original.addPage([540, 720]);
  second.drawText('RJ', { x: 32, y: 600, size: 16 });
  second.drawText('71', { x: 68, y: 600, size: 16 });
  const last = original.addPage([540, 720]);
  last.drawText('RJ', { x: 32, y: 600, size: 16 });
  last.drawText('71', { x: 32, y: 578, size: 16 });
  await open(page, await original.save(), 'en', false);
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(paper(page)).toBeVisible({ timeout: 20000 });
    }
    await page.keyboard.press('Control+f');
    const bar = page.locator(editor ? '.edit-content-find' : '.search-form');
    const field = bar.getByRole('textbox', { name: 'Find PDF text' });
    const status = page.locator(editor ? '.edit-content-find [role=status]' : '.pdf-find-position');
    const hits = page.locator(editor ? '.edit-find-hit polygon' : '.pdf-find-hit');
    await field.fill('RJ 71');
    for (const index of [1, 2, 3]) {
      await field.press('F3');
      await expect(status).toHaveText(editor ? index + ' / 3' : 'Match ' + index + ' of 3');
      await expect(hits.first()).toBeInViewport();
      if (index === 1) {
        await expect(hits).toHaveCount(1);
        if (!editor) await expect(page.locator('.result-scroll mark').first()).toHaveText('RJ 71');
      }
      if (index === 3) await expect(hits).toHaveCount(2);
    }
  }
});

test('moves between PDF text matches with F3 and Ctrl or Command G without stealing tool search input', async ({ page }) => {
  await open(page, await timetable(3));
  await page.keyboard.press('Control+f');
  const field = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
  const status = page.locator('.edit-content-find [role=status]');
  await field.fill('Ferry');
  await expectCandidateKeys(field, { key: 'PageDown' }, { key: 'Enter', shiftKey: true }, { key: 'Escape' });
  await expect(field).toBeFocused();
  await expect(status).toBeEmpty();
  for (const [key, n] of [['F3', 1], ['Control+g', 2], ['Shift+F3', 1], ['Meta+Shift+g', 3]]) {
    await field.press(key);
    await expect(status).toHaveText(n + ' / 3');
    await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page ' + n);
    await expect(paper(page).locator('.edit-find-hit polygon').first()).toBeInViewport();
  }
  await page.keyboard.press('Control+/');
  const tools = page.locator('.pdf-tool-finder input');
  await tools.fill('pen');
  await tools.press('F3');
  await expect(tools).toHaveValue('pen');
  await tools.press('Escape');
  await expect(status).toHaveText('3 / 3');
  await field.fill('service 2');
  await field.press('Meta+g');
  await expect(status).toHaveText('1 / 1');
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
});

test('returns to the same short last page after resizing the editor during signing', async ({ page }, proof) => {
  const original = await PDFDocument.create();
  original.addPage([600, 720]);
  original.addPage([451, 530]).setRotation(degrees(90));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, await original.save());
  const stage = page.locator('.edit-stage');
  const current = paper(page).locator('img');
  await button(page, 'Page 2').click();
  await expect(current).toHaveAttribute('alt', 'Preview of page 2');
  const offset = () => stage.evaluate((node) => node.scrollTop);
  const initial = await offset();
  expect(initial).toBeGreaterThan(900);
  await button(page, 'Sign').click();
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  await button(dialog, 'Type').click();
  const name = dialog.getByLabel('Name or initials');
  await name.fill('Sample QA');

  // The tablet can now show a wider sheet. Exercise it as well as both
  // narrow layouts where the scroll range shrinks below the last sheet.
  const sheetWidth = () => paper(page).evaluate((node) => node.clientWidth);
  const desktopWidth = await sheetWidth();
  for (const viewport of [{ width: 1024, height: 1160 }, { width: 640, height: 1160 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(sheetWidth).toBeLessThan(viewport.width === 1024 ? desktopWidth : 600);
    await expect(current).toHaveAttribute('alt', 'Preview of page 2');
    await expect.poll(() => stage.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(sheetWidth).toBe(desktopWidth);
    await expect(current).toHaveAttribute('alt', 'Preview of page 2');
    await expect.poll(offset).toBeCloseTo(initial, 0);
    await expect(name).toHaveValue('Sample QA');
  }
  await button(dialog, 'Place signature').click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await button(page, 'Place in the middle').click();
  await expect(button(paper(page), 'Typed signature')).toBeVisible();
  const copy = await readCopy(page, proof);
  expect(annotations(copy, 0, 'Stamp')).toHaveLength(0);
  expect(annotations(copy, 1, 'Stamp')).toHaveLength(1);
  await stage.hover();
  await page.mouse.wheel(0, -1000);
  await expect(current).toHaveAttribute('alt', 'Preview of page 1');
});

test('scrolls to page 60 and keeps the working position through edits, layout and zoom', async ({ page }, proof) => {
  await open(page, await timetable(60));
  const stage = page.locator('.edit-stage');
  const layout = page.getByLabel('PDF page layout', { exact: true });
  const current = async (number) => {
    await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page ' + number);
    await expect(page.locator('.edit-page-card[aria-current=page]')).toHaveAccessibleName('Page ' + number);
  };
  const center = () => paper(page).evaluate((sheet) => {
    const box = sheet.getBoundingClientRect();
    const stage = sheet.closest('.edit-stage');
    return (stage.getBoundingClientRect().top + stage.clientHeight / 2 - box.top) / box.height;
  });
  await expect(layout).toHaveValue('OneColumn');
  await stage.hover();
  await page.mouse.wheel(0, 800);
  await current(2);
  await page.mouse.wheel(0, -800);
  await current(1);
  await page.mouse.wheel(0, 120000);
  await current(60);
  expect(await stage.locator('.edit-neighbor').count()).toBeLessThanOrEqual(3);
  await page.keyboard.press('PageUp');
  await current(59);
  await page.keyboard.press('PageDown');
  await current(60);
  await page.mouse.wheel(0, 180);
  await expect.poll(center).toBeGreaterThan(.45);
  const anchor = await center();
  for (const value of ['SinglePage', 'OneColumn']) {
    await layout.selectOption(value);
    await current(60);
    expect(await center()).toBeCloseTo(anchor, 2);
  }
  await page.getByLabel('Page zoom', { exact: true }).selectOption('2');
  await current(60);
  expect(await center()).toBeCloseTo(anchor, 2);
  await button(page, 'Add text').click();
  await page.locator('.edit-inspector textarea').fill('Last service');
  expect(await center()).toBeCloseTo(anchor, 2);
  await button(page, 'Place in the middle').click();
  await expect(selected(page)).toBeFocused();
  const copy = await readCopy(page, proof);
  expect(copy.getPageCount()).toBe(60);
  expect(annotations(copy, 58, 'FreeText')).toHaveLength(0);
  expect(annotations(copy, 59, 'FreeText')[0].get(PDFName.of('Contents')).decodeText()).toBe('Last service');
});

test('draws a text box directly on a partially visible adjacent page and saves its native coordinates', async ({ page }, proof) => {
  await open(page, await timetable(3));
  const stage = page.locator('.edit-stage');
  await stage.hover();
  await page.mouse.wheel(0, 710);
  await expect.poll(() => stage.evaluate((node) => node.scrollTop)).toBe(710);
  await page.keyboard.press('t');
  await page.locator('.edit-inspector textarea').fill('Reviewed');
  const adjacent = stage.locator('.edit-neighbor').first();
  await expect(adjacent.locator('img')).toBeInViewport();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 1');
  const box = await adjacent.boundingBox();
  await page.mouse.move(box.x + box.width * .22, box.y + box.height * .06);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .77, box.y + box.height * .16, { steps: 8 });
  await page.mouse.up();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await expect(selected(page)).toBeInViewport();
  await page.screenshot({ path: proof.outputPath('adjacent-paper.png') });
  const copy = await readCopy(page, proof);
  for (const index of [0, 2]) expect(annotations(copy, index, 'FreeText')).toHaveLength(0);
  const boxes = annotations(copy, 1, 'FreeText');
  expect(boxes).toHaveLength(1);
  const rect = boxes[0].get(PDFName.of('Rect')).asArray().map((item) => item.asNumber());
  const expected = [.22 * 620, .84 * 820, .77 * 620, .94 * 820];
  for (const [index, value] of expected.entries()) expect(Math.abs(rect[index] - value)).toBeLessThan(1.5);
});

async function exposeNextPage(page) {
  const stage = page.locator('.edit-stage');
  await stage.hover();
  await page.mouse.wheel(0, 690);
  await expect.poll(() => stage.evaluate((element) => element.scrollTop)).toBe(690);
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 1');
  const neighbor = stage.locator('.edit-neighbor').first();
  await expect(neighbor.locator('img')).toBeInViewport();
  const bounds = await neighbor.boundingBox();
  return { x: bounds.x + bounds.width * 55 / 620, y: bounds.y + bounds.height * 154 / 820 };
}

const grantClipboard = (page) => page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
const readText = (page) => page.evaluate(() => navigator.clipboard.readText());
const resetText = (page) => page.evaluate(() => navigator.clipboard.writeText('Before copy'));

test('copies original text with the keyboard and the toolbar, then dismisses the selection', async ({ page }) => {
  await open(page, await timetable(3));
  await grantClipboard(page);
  const { x, y } = await exposeNextPage(page);
  await page.mouse.click(x, y);
  const bar = page.locator('.edit-quick-mark');
  await expect(bar).toBeInViewport();
  await resetText(page);
  await page.keyboard.press('Control+c');
  await expect.poll(() => readText(page)).toBe('Ferry');
  await resetText(page);
  await button(bar, 'Copy original text').click();
  await expect.poll(() => readText(page)).toBe('Ferry');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(paper(page).locator('.review-text-selection')).toHaveCount(0);
  await page.mouse.click(x, y);
  await page.keyboard.press('h');
  await expect(page.locator('.review-quote')).toHaveText('Ferry');
  await button(page, 'Find text on this page').click();
  const input = page.getByRole('textbox', { name: 'Text to find', exact: true });
  await input.fill('Local selection');
  await input.selectText();
  await input.press('Control+c');
  await expect.poll(() => readText(page)).toBe('Local selection');
});

test('anchors a sticky note next to the selected word and keeps its draft on the original page', async ({ page }, proof) => {
  await open(page, await timetable(3));
  const { x, y } = await exposeNextPage(page);
  await page.mouse.click(x, y);
  const bar = page.locator('.edit-quick-mark');
  await button(bar, 'Sticky note').click();
  const field = page.getByRole('textbox', { name: 'Note text', exact: true });
  await expect(field).toBeFocused();
  await field.fill('Confirm second departure');
  await button(page, 'Select').click();
  await page.mouse.click(x, y);
  await expect(bar).toBeVisible();
  await expect(button(bar, 'Sticky note')).toHaveCount(0);
  await page.keyboard.press('Control+/');
  const search = page.locator('.pdf-tool-finder').getByRole('combobox');
  await search.fill('sticky note');
  await expect(search).toHaveAttribute('aria-activedescendant', /-sticky-note$/);
  await search.press('Enter');
  await expect(field).toHaveValue('Confirm second departure');
  await button(page, 'Save note').click();
  await expect(page.locator('.review-thread')).toBeVisible();
  const pdf = await readCopy(page, proof);
  for (const index of [0, 2]) expect(annotations(pdf, index, 'Text')).toHaveLength(0);
  const notes = annotations(pdf, 1, 'Text');
  expect(notes).toHaveLength(1);
  expect(notes[0].get(PDFName.of('Contents')).decodeText()).toBe('Confirm second departure');
  const [left, bottom, right, top] = notes[0].get(PDFName.of('Rect')).asArray().map((value) => value.asNumber());
  // Ferry ends at x = 78 pt. Leave a four-point gap and align the 20 pt icon with the text baseline minus the descender.
  expect(left).toBeCloseTo(82, 0);
  expect(bottom).toBeCloseTo(636, 0);
  expect(right - left).toBeCloseTo(20);
  expect(top - bottom).toBeCloseTo(20);
});

test('keeps original text out of the clipboard when the PDF only permits comments', async ({ page }) => {
  const qpdf = await openQpdf(fileURLToPath(new URL('../../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  qpdf.FS.writeFile('/in.pdf', await timetable(3));
  expect(qpdf.withDiagnostics([...protectionArgs({ openPassword: '', ownerPassword: 'Fixture owner', print: 'full', edit: 'comments', copy: false }),
    '/in.pdf', '/out.pdf'])).toEqual({ status: 0, stderr: '' });
  await open(page, qpdf.FS.readFile('/out.pdf'));
  await expect(button(page.locator('.edit-desktop-tools'), 'Highlight text')).toHaveCount(0);
  await expect(button(page.locator('.edit-desktop-tools'), 'Highlight area')).toBeVisible();
  await grantClipboard(page);
  await resetText(page);
  const { x, y } = await exposeNextPage(page);
  await page.mouse.click(x, y);
  const bar = page.locator('.edit-quick-mark');
  await expect(button(bar, 'Highlight text')).toBeVisible();
  await expect(button(bar, 'Copy original text')).toHaveCount(0);
  await expect(button(bar, 'Replace text')).toHaveCount(0);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  expect(await readText(page)).toBe('Before copy');
});

test('keeps all selection actions reachable in Chinese at 320 CSS pixels', async ({ page }, proof) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, await editablePdf(), 'zh');
  await grantClipboard(page);
  await resetText(page);
  const bounds = await paper(page).boundingBox();
  await page.mouse.click(bounds.x + bounds.width * 39 / 320, bounds.y + bounds.height * 32 / 440);
  const bar = page.locator('.edit-quick-mark');
  await expect(bar.getByRole('button')).toHaveCount(7);
  for (const action of await bar.getByRole('button').all()) await expect(action).toBeInViewport({ ratio: .98 });
  await page.screenshot({ path: proof.outputPath('copy-phone-zh.png') });
  await button(bar, '复制原文').click();
  await expect.poll(() => readText(page)).toBe('Keep');
  await button(bar, '替换文字').click();
  const field = page.getByRole('textbox', { name: '替换后的文字', exact: true });
  await expect(field).toHaveValue('Keep');
  await expect(field).toBeInViewport({ ratio: .95 });
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10000 });
  await page.screenshot({ path: proof.outputPath('replace-phone-zh.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('uses the existing word when Edit text opens and keeps a pending draft separate', async ({ page }) => {
  await open(page, await editablePdf());
  const sheet = paper(page);
  const start = await sheet.boundingBox();
  const word = () => page.mouse.click(start.x + start.width * 39 / 320, start.y + start.height * 32 / 440);
  const replace = button(page, 'Edit text');
  const input = page.getByRole('textbox', { name: 'Replacement text', exact: true });
  await word();
  await expect(page.locator('.edit-quick-mark')).toBeVisible();
  await sheet.locator('img').evaluate((image) => {
    const source = image.src;
    const samples = { frames: 0, missing: 0 };
    const check = () => {
      samples.frames++;
      if (!image.isConnected || !image.naturalWidth || !image.getClientRects().length || image.src !== source) samples.missing++;
      frame = requestAnimationFrame(check);
    };
    let frame = requestAnimationFrame(check);
    window.finishSelectionCheck = () => { cancelAnimationFrame(frame); return samples; };
  });
  await replace.click();
  await expect(input).toHaveValue('Keep');
  await expect(input).toBeFocused();
  expect(await input.evaluate((element) => [element.selectionStart, element.selectionEnd])).toEqual([0, 4]);
  const samples = await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(window.finishSelectionCheck()))));
  expect(samples.frames).toBeGreaterThan(0);
  expect(samples.missing).toBe(0);
  await page.keyboard.type('Hold');
  await expect(input).toHaveValue('Hold');
  const current = await sheet.boundingBox();
  for (const k of ['x', 'y', 'width', 'height']) expect(Math.abs(start[k] - current[k])).toBeLessThanOrEqual(1);
  await button(page, 'Select').click();
  await word();
  await replace.click();
  await expect(input).toHaveValue('Hold');
  await expect(input).toBeFocused();
  expect(await input.evaluate((element) => element.selectionStart === element.selectionEnd)).toBeTruthy();
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
});

test('previews and confirms a word replacement from an adjacent selection before downloading and undoing it', async ({ page }, proof) => {
  await open(page, await timetable(3));
  const { x, y } = await exposeNextPage(page);
  await page.mouse.click(x, y);
  const bar = page.locator('.edit-quick-mark');
  await button(bar, 'Replace text').click();
  const field = page.getByRole('textbox', { name: 'Replacement text', exact: true });
  await expect(field).toHaveValue('Ferry');
  await expect(field).toBeFocused();
  await expect(page.locator('.edit-stage')).toHaveJSProperty('scrollTop', 690);
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await page.keyboard.type('Furry');
  await expect(field).toHaveValue('Furry');
  await field.press('Control+Enter');
  const confirm = button(page, 'Confirm replacement');
  await expect(confirm).toBeEnabled({ timeout: 15000 });
  await button(page, 'Back to editing').click();
  await expect(field).toHaveValue('Furry');
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await button(page, 'Replace this match').click();
  await confirm.click();
  await expect(page.getByText('The page text has been replaced.')).toBeVisible();
  const copy = await readCopy(page, proof);
  expect(copy.getPageCount()).toBe(3);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(await readFile(proof.outputPath('edited.pdf'))), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    for (const [index, text] of ['Ferry service 1', 'Furry service 2', 'Ferry service 3'].entries()) {
      const sheet = await pdf.getPage(index + 1);
      expect((await sheet.getTextContent()).items.map((item) => item.str).join('')).toBe(text);
    }
  } finally { await loading.destroy(); }
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
});

test('marks the first word clicked on an adjacent page and saves the native text highlight there', async ({ page }, proof) => {
  await open(page, await timetable(3));
  const { x, y } = await exposeNextPage(page);
  await page.mouse.click(x, y);
  const mark = page.locator('.edit-quick-mark');
  await expect(mark).toBeInViewport();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await expect(page.locator('.edit-stage')).toHaveJSProperty('scrollTop', 690);
  await mark.getByRole('button').first().click();
  await expect(page.locator('.review-panel')).toBeVisible();
  const pdf = await readCopy(page, proof);
  for (const index of [0, 2]) expect(annotations(pdf, index, 'Highlight')).toHaveLength(0);
  const marks = annotations(pdf, 1, 'Highlight');
  expect(marks).toHaveLength(1);
  const points = marks[0].get(PDFName.of('QuadPoints')).asArray().map((value) => value.asNumber());
  expect(points).toHaveLength(8);
  for (const [index, value] of points.entries()) {
    expect(value).toBeGreaterThan(index % 2 ? 650 : 30);
    expect(value).toBeLessThan(index % 2 ? 685 : 85);
  }
});

test('selects an original line on a neighboring page with one click and clears it on tool change', async ({ page }) => {
  await open(page, await timetable(3));
  await button(page, 'Edit text').click();
  const { x, y } = await exposeNextPage(page);
  await page.mouse.click(x, y);
  await expect(page.getByRole('textbox', { name: 'Replacement text', exact: true })).toHaveValue('Ferry service 2');
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await button(page, 'Add text').click();
  await expect(page.locator('.edit-sheet .review-text-selection')).toHaveCount(0);
  await expect(page.locator('.edit-stage')).toHaveJSProperty('scrollTop', 690);
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
});

test('keeps a small adjacent preview during decode and cancels a pending selection on tool change', async ({ page }) => {
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      if (window.pauseAdjacentPage && this.naturalWidth > 700) {
        window.pauseAdjacentPage = false;
        await new Promise((resolve) => { window.releaseAdjacentPage = resolve; });
      }
    };
  });
  await open(page, await timetable(8));
  const { x, y } = await exposeNextPage(page);
  await page.evaluate(() => { window.pauseAdjacentPage = true; });
  await page.mouse.click(x, y);
  await page.waitForFunction(() => Boolean(window.releaseAdjacentPage));
  const preview = page.locator('.edit-neighbor[aria-label="Preview of page 2"] img');
  await expect(preview).toBeInViewport();
  expect(await preview.evaluate((image) => image.naturalWidth * image.naturalHeight)).toBeLessThanOrEqual(384 * 512);
  await expect(page.locator('.edit-quick-mark')).toHaveCount(0);
  await button(page, 'Edit text').click();
  await page.evaluate(() => window.releaseAdjacentPage());
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await expect(page.getByLabel('Find original text')).toBeVisible();
  await expect(page.locator('.review-text-selection, .replacement-entry')).toHaveCount(0);
  await page.mouse.click(x, y);
  await expect(page.getByRole('textbox', { name: 'Replacement text', exact: true })).toHaveValue('Ferry service 2');
});

test('finds working PDF text across cursor batches and edits the page reached by keyboard', async ({ page }, proof) => {
  const ledger = await PDFDocument.create();
  for (let number = 1; number <= 60; number++) {
    const sheet = ledger.addPage([612, 990]);
    sheet.drawText('Dispatch ' + number, { x: 50, y: 930, size: 18 });
    if (number === 22 || number === 60) sheet.drawText('Invoice approved', { x: 68, y: 70, size: 18 });
  }
  await open(page, await ledger.save(), 'en', false);
  const input = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
  await page.keyboard.press('Control+f');
  await expect(input).toBeFocused();
  await button(page, 'Edit PDF').click();
  await expect(paper(page)).toBeVisible({ timeout: 20000 });
  await page.keyboard.press('Control+f');
  await expect(input).toBeFocused();
  await input.fill('invoice');
  await input.press('Enter');
  const status = page.locator('.edit-content-find [role=status]');
  const mark = paper(page).locator('.edit-find-hit polygon').first();
  await expect(status).toHaveText('1 / 2', { timeout: 15000 });
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 22');
  await expect(mark).toBeInViewport();
  await input.press('Shift+Enter');
  await expect(status).toHaveText('2 / 2');
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 60');
  await expect(mark).toBeInViewport();
  await input.press('Enter');
  await expect(status).toHaveText('1 / 2');
  await button(page, 'Next match').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 60');
  await expect(mark).toBeInViewport();
  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('invoice');
  await input.press('Escape');
  await expect(mark).toHaveCount(0);
  await expect(button(page, 'Find text in PDF')).toBeFocused();
  await page.keyboard.press('t');
  await page.locator('.edit-inspector textarea').fill('Invoice checked');
  await button(page, 'Place in the middle').click();
  await expect(selected(page)).toBeFocused();
  const copy = await readCopy(page, proof);
  expect(copy.getPageCount()).toBe(60);
  expect(annotations(copy, 21, 'FreeText')).toHaveLength(0);
  const notes = annotations(copy, 59, 'FreeText');
  expect(notes).toHaveLength(1);
  expect(notes[0].get(PDFName.of('Contents')).decodeText()).toBe('Invoice checked');
});

test('continues past 500 matches, changes pages and resumes after Escape', async ({ page }) => {
  const ledger = await PDFDocument.create();
  for (let number = 0; number < 11; number++) {
    const sheet = ledger.addPage([620, 820]);
    for (let line = 0; line < 50; line++) {
      sheet.drawText('Dispatch item ' + (number * 50 + line + 1), { x: 32, y: 795 - line * 15, size: 11 });
    }
  }
  await open(page, await ledger.save());
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
  const status = page.locator('.edit-content-find [role=status]');
  async function check(count, number) {
    await expect(status).toHaveText(count);
    await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page ' + number);
    await expect(paper(page).locator('.edit-find-hit polygon').first()).toBeInViewport();
  }
  await button(page, 'Whole words').click();
  await button(page, 'Match case').click();
  await input.fill('Dispatch');
  await input.press('Enter');
  await check('1 / 500+', 1);
  for (let number = 2; number <= 10; number++) {
    await input.press('PageDown');
    await check((50 * (number - 1) + 1) + ' / 500+', number);
  }
  await button(page, 'Next matching page').click();
  await check('501 / 550', 11);
  await input.press('Shift+Enter');
  await check('500 / 550', 10);
  await input.press('Enter');
  await check('501 / 550', 11);
  await input.press('PageUp');
  await check('500 / 550', 10);
  await input.press('Escape');
  await page.keyboard.press('Control+k');
  await input.press('Enter');
  await check('500 / 500+', 10);
  await input.fill('Dispatch item');
  await input.press('Shift+Enter');
  await check('550 / 550', 11);
  await input.press('Enter');
  await check('1 / 550', 1);
  await input.fill('unlisted');
  await input.press('Shift+Enter');
  await input.fill('Dispatch item 550');
  await input.press('Enter');
  await check('1 / 1', 11);
});

test('moves between Chinese matches using both page buttons at 320 CSS pixels', async ({ page }, proof) => {
  const ledger = await PDFDocument.load(await cjkPdf());
  const [last] = await ledger.copyPages(ledger, [0]);
  last.node.delete(PDFName.of('Annots'));
  ledger.addPage(last);
  await page.setViewportSize({ width: 320, height: 812 });
  await open(page, await ledger.save(), 'zh');
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox', { name: '搜索 PDF 文字' });
  await input.fill('湖边');
  await input.press('Enter');
  const bar = page.locator('.edit-content-find');
  const status = bar.getByRole('status');
  await expect(status).toHaveText('1 / 2');
  await button(bar, '下一个有匹配结果的页面').click();
  await expect(status).toHaveText('2 / 2');
  await expect(paper(page).locator('.edit-find-hit polygon').first()).toBeInViewport();
  expect(await bar.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBeTruthy();
  await page.screenshot({ path: proof.outputPath('find-pages-zh.png') });
  await button(bar, '上一个有匹配结果的页面').click();
  await expect(status).toHaveText('1 / 2');
  await expect(paper(page).locator('.edit-find-hit polygon').first()).toBeInViewport();
});

test('finds changed native text through the tool finder and drops outdated results on undo', async ({ page }) => {
  await open(page, await editablePdf());
  await button(page, 'Edit text').click();
  await page.getByLabel('Find original text').fill('Original project label');
  await button(page.locator('.edit-inspector'), 'Find').click();
  await button(page, 'Page 1 · Original project label').click();
  await page.getByLabel('Replacement text').fill('Confirmed');
  await button(page, 'Replace this match').click();
  await button(page, 'Confirm replacement').click();
  await expect(page.getByText('The page text has been replaced.')).toBeVisible();
  await page.keyboard.press('Control+/');
  const finder = page.getByRole('combobox', { name: 'Search PDF tools' });
  await expect(finder).toBeFocused();
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
  await expect(finder).toHaveCount(0);
  await expect(input).toBeFocused();
  await input.press('Escape');
  await page.keyboard.press('Control+/');
  await expect(finder).toBeFocused();
  await finder.fill('ctrl f');
  await finder.press('Enter');
  await expect(input).toBeFocused();
  await input.fill('Confirmed');
  await input.press('Enter');
  await expect(page.locator('.edit-find-hit polygon').first()).toBeInViewport();
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  await expect(page.locator('.edit-find-hit')).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Confirmed');
  await input.press('Enter');
  await expect(page.locator('.edit-content-find [role=status]')).toHaveText('No matches');
  await input.fill('Original project label');
  await input.press('Enter');
  await expect(page.locator('.edit-find-hit polygon').first()).toBeInViewport();
});

test('keeps the Chinese find controls and page hit reachable on a narrow phone', async ({ page }, proof) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await open(page, await cjkPdf(), 'zh');
  await button(page, '查找 PDF 正文').click();
  const input = page.getByRole('textbox', { name: '搜索 PDF 文字' });
  await input.fill('湖边');
  await input.press('Enter');
  await expect(page.locator('.edit-find-hit polygon').first()).toBeInViewport();
  await expect(page.locator('.edit-content-find [role=status]')).toHaveText('1 / 1');
  for (const area of ['.edit-header', '.edit-content-find']) {
    expect(await page.locator(area).evaluate((node) => node.scrollWidth <= node.clientWidth && node.clientHeight < 60)).toBeTruthy();
  }
  await page.screenshot({ path: proof.outputPath('find-on-phone.png') });
  await button(page, '加文字').click();
  await expect(input).toHaveCount(0);
  await expect(page.locator('.edit-find-hit')).toHaveCount(0);
  await expect(page.locator('.edit-inspector textarea')).toBeFocused();
});

test('keeps isolated Chinese neighbours in place after shortening and editing the download again', async ({ page }, proof) => {
  const { contentText, pageContentStreams } = await import('../../src/pdf/content-stream.js');
  let bytes = await cjkPdf('溪桥石岸蓝舟');
  for (const [find, replace, expected] of [
    ['桥石岸蓝', '北林', /<6eaa> <53176797> -2000 <821f>/iu],
    ['北林', '松', /<6eaa> <677e> -3000 <821f>/iu],
  ]) {
    await open(page, bytes);
    await button(page, 'Edit text').click();
    await page.getByLabel('Find original text').fill(find);
    await button(page.locator('.edit-inspector'), 'Find').click();
    await button(page, 'Page 1 · ' + find).click();
    await page.getByLabel('Replacement text').fill(replace);
    await button(page, 'Replace this match').click();
    const confirm = button(page, 'Confirm replacement');
    await expect(confirm).toBeEnabled({ timeout: 15000 });
    await expect(page.locator('.replacement-fonts')).toHaveCount(0);
    await confirm.click();
    await expect(page.getByText('The page text has been replaced.')).toBeVisible();
    const copy = await readCopy(page, proof);
    expect(copy.getForm().getTextField('Project name').getText()).toBe('Old value');
    expect(contentText(pageContentStreams(copy.getPage(0)))).toMatch(expected);
    bytes = await readFile(proof.outputPath('edited.pdf'));
  }
});

test('exports a Chinese replacement between the original prefix and suffix', async ({ page }, proof) => {
  await open(page, await cjkPdf());
  await button(page, 'Edit text').click();
  await page.getByLabel('Find original text').fill('红叶');
  await button(page.locator('.edit-inspector'), 'Find').click();
  await button(page, 'Page 1 · 红叶').click();
  await page.getByLabel('Replacement text').fill('龘齉');
  await button(page, 'Replace this match').click();
  const confirm = button(page, 'Confirm replacement');
  await expect(confirm).toBeEnabled({ timeout: 15000 });
  await expect(page.getByText(/Some replacements in this file/)).toHaveCount(0);
  await confirm.click();
  await expect(page.getByText('The page text has been replaced.')).toBeVisible();
  const copy = await readCopy(page, proof);
  expect(copy.getForm().getTextField('Project name').getText()).toBe('Old value');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({
    data: new Uint8Array(await readFile(proof.outputPath('edited.pdf'))), disableFontFace: true, verbosity: 0,
    cMapUrl: join(process.cwd(), 'node_modules', 'pdfjs-dist', 'cmaps') + sep, cMapPacked: true, useWorkerFetch: false,
  });
  try {
    const first = await (await loading.promise).getPage(1);
    const text = (await first.getTextContent()).items.map(({ str }) => str).join('');
    expect(text).toContain('搜索词：龘齉、湖边');
    expect(text).not.toContain('红叶');
  } finally { await loading.destroy(); }
});

test('names imported marks and returns keyboard focus after Escape and consecutive deletes', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([420, 540]);
  const add = (type, x, details) => sheet.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: type, F: 4, Rect: [x, 310, x + 65, 349], ...details,
  })));
  add('Square', 40, { T: PDFString.of('Ava') });
  add('Circle', 130, {});
  add('Line', 220, { L: [220, 310, 285, 349], LE: ['None', 'ClosedArrow'] });
  add('Highlight', 310, { T: PDFString.of('Ben'), QuadPoints: [310, 349, 375, 349, 310, 310, 375, 310] });
  await open(page, await pdf.save());
  await expect(page.locator('.file-meta')).toContainText('1 page');
  await expect(page.locator('.file-meta')).not.toContainText('1 pages');
  await page.keyboard.press('v');
  const list = page.locator('.edit-mark-list');
  await expect(list.getByRole('button')).toHaveText(['Rectangle · Ava', 'Ellipse', 'Arrow', 'Highlight text · Ben']);
  await button(list, 'Rectangle').click();
  await page.keyboard.press('Escape');
  await expect(selected(page)).toHaveCount(0);
  await expect(paper(page)).toBeFocused();
  await button(paper(page), 'Rectangle').click();
  for (const next of ['Ellipse', 'Arrow']) {
    await page.keyboard.press('Delete');
    await expect(selected(page)).toHaveAccessibleName(next);
    await expect(selected(page)).toBeFocused();
  }
  await page.keyboard.press('Delete');
  await expect(paper(page)).toBeFocused();
  await expect(list.getByRole('button')).toHaveText(['Highlight text · Ben']);
  await page.keyboard.press('Control+z');
  await expect(button(list, 'Arrow')).toBeVisible();
});

test('groups arrow moves, restores focus and copies the selected PDF text box through a local cut and cross-page paste', async ({ page }, proof) => {
  await open(page, await editablePdf());
  await page.keyboard.press('t');
  const field = page.locator('.edit-inspector textarea');
  await expect(field).toBeFocused();
  await field.fill('Reviewx');
  await field.press('Backspace');
  await expect(field).toHaveValue('Review');
  await button(page, 'Place in the middle').click();
  await expect(marks(page)).toHaveCount(1);
  await expect(selected(page)).toBeFocused();
  const start = await selected(page).boundingBox();
  const unit = (await paper(page).boundingBox()).width / 320;
  await moveBurst(page, 10);
  await expect.poll(async () => (await selected(page).first().boundingBox())?.x).toBeCloseTo(start.x + 10 * unit, 0);
  await expect(selected(page)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await selected(page).first().boundingBox())?.x).toBeCloseTo(start.x + 9 * unit, 0);
  await expect(selected(page)).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await marks(page).first().boundingBox())?.x).toBeCloseTo(start.x + 10 * unit, 0);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await marks(page).first().boundingBox())?.x).toBeCloseTo(start.x, 0);
  await marks(page).click();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect(marks(page)).toHaveCount(2);
  await expect(selected(page)).toBeFocused();
  expect((await selected(page).boundingBox()).x).toBeCloseTo(start.x + 10 * unit, 0);
  await page.keyboard.press('Control+x');
  await expect(marks(page)).toHaveCount(1);
  await button(page, 'Page 2').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await page.keyboard.press('Control+v');
  await expect(marks(page)).toHaveCount(1);
  await expect(selected(page)).toBeFocused();
  await page.keyboard.press('Control+d');
  await expect(marks(page)).toHaveCount(2);
  await page.keyboard.press('Delete');
  await expect(marks(page)).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(marks(page)).toHaveCount(2);
  await marks(page).last().click();
  await page.keyboard.press('Backspace');
  await expect(marks(page)).toHaveCount(1);
  const copy = await readCopy(page, proof);
  for (const index of [0, 1]) {
    const boxes = annotations(copy, index, 'FreeText');
    expect(boxes).toHaveLength(1);
    expect(boxes[0].get(PDFName.of('Contents')).decodeText()).toBe('Review');
  }
});

test('cascades repeated pastes inward and confirms an unavoidable full-page overlap', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  for (const rect of [[220, 0, 320, 60], [0, 0, 320, 440]]) {
    const sheet = source.addPage([320, 440]);
    sheet.node.addAnnot(source.context.register(source.context.obj({
      Type: 'Annot', Subtype: 'Square', Rect: rect, P: sheet.ref, C: [0, .2, .4], IC: [.4, .6, .8], F: 4,
    })));
  }
  await open(page, await source.save());
  const shapes = paper(page).locator('.annotation-hit');
  await shapes.click();
  await page.keyboard.press('Control+c');
  for (const count of [2, 3, 4]) {
    await page.keyboard.press('Control+v');
    await expect(shapes).toHaveCount(count);
    await expect(selected(page)).toBeFocused();
  }
  await button(page, 'Page 2').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await shapes.click();
  await page.keyboard.press('Control+c');
  const prompt = page.getByRole('dialog', { name: 'Paste', exact: true });
  await page.keyboard.press('Control+v');
  await expect(prompt).toHaveAccessibleDescription(/Paste directly over another annotation/);
  await expect(button(prompt, 'Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(shapes).toHaveCount(1);
  await page.keyboard.press('Control+v');
  await button(prompt, 'Paste').click();
  await expect(shapes).toHaveCount(2);
  await button(page, 'Undo PDF edit').click();
  await expect(shapes).toHaveCount(1);
  await button(page, 'Redo PDF edit').click();
  await expect(shapes).toHaveCount(2);
  const copy = await readCopy(page, proof);
  const bounds = annotations(copy, 0, 'Square').map((shape) => shape.get(PDFName.of('Rect')).asArray().map(Number));
  expect(bounds).toEqual([[220, 0, 320, 60], [210, 10, 310, 70], [200, 20, 300, 80], [190, 30, 290, 90]]);
  expect(annotations(copy, 1, 'Square')).toHaveLength(2);
});

test('moves and copies saved pen strokes once per edit, including every point in both paths', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  source.addPage([440, 480]);
  await open(page, await source.save());
  await page.keyboard.press('p');
  await expect(paper(page)).toHaveClass(/mode-ink/);
  const bounds = await paper(page).boundingBox();
  for (const [from, to] of [[.15, .32], [.32, .15]]) {
    await page.mouse.move(bounds.x + bounds.width * from, bounds.y + bounds.height * .16);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * to, bounds.y + bounds.height * .30, { steps: 10 });
    await page.mouse.up();
  }
  await expect(paper(page).locator('.edit-ink-preview polyline')).toHaveCount(2);
  await button(page, 'Save pen strokes').click();
  const ink = paper(page).locator('.annotation-hit');
  await expect(ink).toHaveCount(1);
  const paths = (pdf) => annotations(pdf, 0, 'Ink').map((a) =>
    a.lookup(PDFName.of('InkList')).asArray().map((line) => line.asArray().map(Number)));
  const [saved] = paths(await readCopy(page, proof));
  expect(saved).toHaveLength(2);
  const start = await ink.boundingBox();
  await ink.click();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await ink.boundingBox())?.x).toBeCloseTo(start.x + 10 * bounds.width / 440, 0);
  await expect(selected(page)).toBeFocused();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect(ink).toHaveCount(2);
  await button(page, 'Undo PDF edit').click();
  await expect(ink).toHaveCount(1);
  await button(page, 'Redo PDF edit').click();
  await expect(ink).toHaveCount(2);
  const copies = paths(await readCopy(page, proof));
  expect(copies).toHaveLength(2);
  for (const [index, strokes] of copies.entries()) {
    expect(strokes).toHaveLength(saved.length);
    for (const [line, points] of strokes.entries()) {
      expect(points).toHaveLength(saved[line].length);
      for (const [i, value] of points.entries()) {
        // Native PDF y coordinates increase upwards, opposite to the canvas.
        expect(value).toBeCloseTo(saved[line][i] + (i % 2 ? -10 * index : 10 * (index + 1)), 2);
      }
    }
  }
});

test('detects a repeated cross-page stroke after import tightens a padded ink rectangle', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const first = source.addPage([420, 520]);
  const points = [105, 370, 135, 420, 175, 350];
  first.node.addAnnot(source.context.register(source.context.obj({
    Type: 'Annot', Subtype: 'Ink', Rect: [75, 330, 210, 460], InkList: [points], P: first.ref,
    C: [.2, .3, .4], BS: { Type: 'Border', W: 3, S: 'S' }, F: 4,
  })));
  source.addPage([420, 520]);
  await open(page, await source.save());
  const marks = paper(page).locator('.annotation-hit');
  await marks.click();
  await page.keyboard.press('Control+c');
  await button(page, 'Page 2').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  for (const count of [1, 2]) {
    await page.keyboard.press('Control+v');
    await expect(marks).toHaveCount(count);
    await expect(selected(page)).toBeFocused();
  }
  const copy = await readCopy(page, proof);
  const paths = annotations(copy, 1, 'Ink').map((a) => a.lookup(PDFName.of('InkList')).get(0).asArray().map(Number));
  expect(paths).toEqual([points, points.map((n, i) => n + (i % 2 ? -10 : 10))]);
});

test('keeps padded arrows in view and separates repeated pastes on a rotated double-unit crop', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const first = source.addPage([600, 800]);
  first.setCropBox(20, 40, 420, 620);
  first.node.addAnnot(source.context.register(source.context.obj({
    Type: 'Annot', Subtype: 'Line', P: first.ref, Rect: [80, 495, 200, 560], L: [84, 500, 194, 556],
    LE: ['None', 'OpenArrow'], C: [0, 0, .5], BS: { W: 2, S: 'S' }, F: 4,
  })));
  const second = source.addPage([600, 800]);
  second.setMediaBox(-200, -180, 650, 820);
  second.setCropBox(-135, -130, 310, 210);
  second.setRotation(degrees(90));
  second.node.set(PDFName.of('UserUnit'), source.context.obj(2));
  await open(page, await source.save());
  const hits = paper(page).locator('.annotation-hit');
  await hits.click();
  await page.keyboard.press('Control+c');
  await button(page, 'Page 2').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  // Unlike a page thumbnail, a zoom control stays focusable while the worker is busy.
  // Pasting from it must still put the new annotation under keyboard control.
  await button(page, 'Zoom in').focus();
  for (const count of [1, 2]) {
    await page.keyboard.press('Control+v');
    await expect(hits).toHaveCount(count);
    await expect(selected(page)).toBeFocused();
  }
  // Move away in the same event turn, before the native worker returns.
  await button(page, 'Zoom in').focus();
  const other = button(page, 'Zoom out');
  await other.evaluate((next) => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
    next.focus();
  });
  await expect(hits).toHaveCount(3);
  await expect(other).toBeFocused();
  await button(page, 'Undo PDF edit').click();
  await expect(hits).toHaveCount(2);
  await button(page, 'Undo PDF edit').click();
  await expect(hits).toHaveCount(1);
  await button(page, 'Redo PDF edit').click();
  await expect(hits).toHaveCount(2);
  const copy = await readCopy(page, proof);
  const lines = annotations(copy, 1, 'Line').map((note) => note.lookup(PDFName.of('L')).asArray().map(Number));
  // Page two has a different origin. Its native x and y run down and right, at two points per unit.
  expect(lines).toEqual([[-55, -98, -83, -43], [-50, -93, -78, -38]]);
});

test('keeps a named stamp in the document when cut cannot preserve its artwork', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const first = source.addPage([320, 440]);
  first.node.addAnnot(source.context.register(source.context.obj({
    Type: 'Annot', Subtype: 'Stamp', P: first.ref, Rect: [70, 160, 180, 230], Name: 'Approved', F: 4,
  })));
  await open(page, await source.save());
  const stamp = paper(page).locator('.annotation-hit');
  await stamp.click();
  await page.keyboard.press('Control+x');
  await expect(page.getByText('This annotation cannot be copied separately.', { exact: false })).toBeVisible();
  await expect(stamp).toHaveCount(1);
  const [saved] = annotations(await readCopy(page, proof), 0, 'Stamp');
  expect(saved.get(PDFName.of('Name'))).toEqual(PDFName.of('Approved'));
});

test('draws a reverse arrow and a vertical line with the original start and release points', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  source.addPage([440, 480]).drawText('Route', { x: 24, y: 450 });
  await open(page, await source.save(), 'en', false);
  const choose = async (phrase, type) => {
    await page.keyboard.press('Control+/');
    const field = page.locator('.pdf-tool-finder input');
    await field.fill(phrase);
    await expect(field).toHaveAttribute('aria-activedescendant', new RegExp('-draw-' + type + '$'));
    await field.press('Enter');
    await expect(page.getByRole('combobox', { name: 'Shape', exact: true })).toHaveValue(type);
    await expect(paper(page)).toHaveClass(/mode-shape/);
  };
  const draw = async ([x, y, endX, endY], arrow) => {
    const box = await paper(page).boundingBox();
    const position = (a, b) => [box.x + a * box.width / 440, box.y + b * box.height / 480];
    await page.mouse.move(...position(x, y));
    await page.mouse.down();
    await page.mouse.move(...position(endX, endY), { steps: 6 });
    const preview = paper(page).locator('.edit-ink-preview line');
    await expect(preview).toHaveCount(1);
    expect(Boolean(await preview.getAttribute('marker-end'))).toBe(arrow);
    await page.mouse.up();
    await expect(selected(page)).toBeFocused();
  };
  const arrow = [329, 148, 82, 74];
  const line = [355, 179, 355, 55];
  await choose('Draw an arrow', 'arrow');
  await draw(arrow, true);
  await choose('Draw a line', 'line');
  await draw(line, false);
  const output = annotations(await readCopy(page, proof), 0, 'Line');
  expect(output).toHaveLength(2);
  for (const [index, [x, y, endX, endY]] of [arrow, line].entries()) {
    const points = output[index].lookup(PDFName.of('L')).asArray().map((value) => value.asNumber());
    const endings = output[index].lookup(PDFName.of('LE')).asArray().map((value) => value.toString());
    expect(endings).toEqual(['/None', index === 0 ? '/OpenArrow' : '/None']);
    expect(points).toHaveLength(4);
    const expected = [x, 480 - y, endX, 480 - endY];
    points.forEach((point, i) => expect(Math.abs(point - expected[i])).toBeLessThan(1));
  }
});

test('edits each native arrow endpoint without translating the fixed end or a locked neighbour', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const sheet = source.addPage([440, 480]);
  const arrow = (dy, flags) => source.context.register(source.context.obj({
    Type: 'Annot', Subtype: 'Line', L: [320, 340 - dy, 90, 405 - dy], LE: ['None', 'OpenArrow'],
    Rect: [80, 326 - dy, 330, 419 - dy], C: [0, .4, .5], F: flags, BS: { W: 3 },
  }));
  sheet.node.set(PDFName.of('Annots'), source.context.obj([arrow(0, 4), arrow(130, 4 + 128)]));
  await open(page, await source.save());
  const objects = paper(page).locator('.annotation-hit');
  const start = button(page, 'Move line start');
  const end = button(page, 'Move line end');
  await objects.last().press('Enter');
  await expect(objects.last()).toHaveAttribute('aria-pressed', 'true');
  await expect(start).toHaveCount(0);
  await expect(end).toHaveCount(0);
  await objects.first().press('Enter');
  await expect(start).toBeVisible();
  const original = await start.getAttribute('style');
  await start.press('Shift+ArrowLeft');
  await expect(start).not.toHaveAttribute('style', original);
  await expect(start).toBeFocused();
  const handle = await end.boundingBox();
  const image = await paper(page).locator('img').first().boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + image.height / 8, { steps: 6 });
  await expect(paper(page).locator('.edit-ink-preview line')).toHaveCount(1);
  await page.mouse.up();
  await expect(end).toBeFocused();
  const output = annotations(await readCopy(page, proof), 0, 'Line');
  const points = output.map((mark) => mark.lookup(PDFName.of('L')).asArray().map((point) => point.asNumber()));
  expect(points).toHaveLength(2);
  expect(points[0].slice(0, 3)).toEqual([310, 340, 90]);
  expect(Math.abs(points[0][3] - 345)).toBeLessThan(1);
  expect(points[1]).toEqual([320, 210, 90, 275]);
  expect(output[0].lookup(PDFName.of('LE')).asArray().map((v) => v.toString())).toEqual(['/None', '/OpenArrow']);
});

test('applies line color and width together and leaves locked and borderless annotations alone', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const sheet = source.addPage([440, 480]);
  const mark = (values) => source.context.register(source.context.obj({ Type: 'Annot', F: 4, C: [0, .4, .6], ...values }));
  sheet.node.set(PDFName.of('Annots'), source.context.obj([
    mark({ Subtype: 'Line', L: [320, 340, 90, 405], LE: ['None', 'OpenArrow'], Rect: [80, 326, 330, 419], BS: { W: 1.5 } }),
    mark({ Subtype: 'Circle', Rect: [200, 220, 300, 285], BS: { W: 2 }, F: 4 + 128 }),
    mark({ Subtype: 'Square', Rect: [70, 100, 250, 150], BS: { W: 0 }, IC: [1, 1, 0] }),
  ]));
  await open(page, await source.save());
  const objects = paper(page).locator('.annotation-hit');
  const appearance = button(page, 'Appearance');
  for (const index of [1, 2]) {
    await objects.nth(index).press('Enter');
    await expect(objects.nth(index)).toHaveAttribute('aria-pressed', 'true');
    await expect(appearance).toHaveCount(0);
  }
  await objects.first().press('Enter');
  await appearance.click();
  const dialog = page.getByRole('dialog', { name: 'Appearance' });
  const color = dialog.getByLabel('Border color');
  const width = dialog.getByRole('combobox', { name: 'Line width' });
  const apply = button(dialog, 'Apply changes');
  await expect(dialog).toHaveAccessibleDescription('Arrow · Page 1');
  await expect(width).toHaveValue('1.5');
  await width.selectOption('4');
  await width.selectOption('1.5');
  await expect(apply).toBeDisabled();
  await color.fill('#cc2266');
  await width.selectOption('8');
  await button(dialog, 'Cancel').click();
  await expect(appearance).toBeFocused();
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await appearance.click();
  await expect(width).toHaveValue('1.5');
  await expect(color).toHaveValue('#006699');
  await color.fill('#cc2266');
  await width.selectOption('8');
  await apply.click();
  await expect(dialog).toHaveCount(0);
  const [arrow] = annotations(await readCopy(page, proof), 0, 'Line');
  const numbers = (key) => arrow.lookup(PDFName.of(key)).asArray().map((v) => v.asNumber());
  expect(numbers('L')).toEqual([320, 340, 90, 405]);
  expect(numbers('C').map((v) => Math.round(v * 255))).toEqual([204, 34, 102]);
  expect(arrow.lookup(PDFName.of('BS')).lookup(PDFName.of('W')).asNumber()).toBe(8);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  await objects.first().press('Enter');
  await appearance.click();
  await expect(width).toHaveValue('1.5');
  await expect(color).toHaveValue('#006699');
});

test('clears an existing rectangle fill and draws a filled ellipse after switching tools', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const sheet = source.addPage([440, 480]);
  sheet.drawText('Site A', { x: 35, y: 403 });
  sheet.node.set(PDFName.of('Annots'), source.context.obj([source.context.register(source.context.obj({
    Type: 'Annot', F: 4, Subtype: 'Square', C: [0, .4, .6], IC: [1, .8, .2], Rect: [23, 384, 166, 435], BS: { W: 2 },
  }))]));
  await open(page, await source.save());
  const shape = paper(page).locator('.annotation-hit').first();
  const dialog = page.getByRole('dialog', { name: 'Appearance' });
  const color = (scope) => scope.getByLabel('Background color', { exact: true });
  const transparent = (scope) => scope.getByRole('checkbox', { name: 'Transparent', exact: true });
  const apply = button(dialog, 'Apply changes');
  await shape.press('Enter');
  await button(page, 'Appearance').click();
  await expect(color(dialog)).toHaveValue('#ffcc33');
  await transparent(dialog).press('Space');
  await expect(color(dialog)).toBeDisabled();
  await transparent(dialog).uncheck();
  await expect(color(dialog)).toHaveValue('#ffcc33');
  await expect(apply).toBeDisabled();
  await transparent(dialog).check();
  await apply.click();
  await expect(shape).toBeFocused();

  await page.locator('[data-edit-tool="shape"]:visible').click();
  const controls = page.locator('.edit-inspector');
  const type = controls.getByRole('combobox', { name: 'Shape', exact: true });
  await type.selectOption('circle');
  await expect(transparent(controls)).toBeChecked();
  await transparent(controls).uncheck();
  await color(controls).fill('#963277');
  await type.selectOption('arrow');
  await expect(color(controls)).toHaveCount(0);
  await expect(transparent(controls)).toHaveCount(0);
  await type.selectOption('circle');
  await expect(color(controls)).toHaveValue('#963277');
  const box = await paper(page).boundingBox();
  await page.mouse.move(box.x + box.width * .3, box.y + box.height * .4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .6, box.y + box.height * .55, { steps: 4 });
  await page.mouse.up();
  await expect(selected(page)).toBeFocused();
  const output = await readCopy(page, proof);
  const rgb = (item, key) => item.lookup(PDFName.of(key))?.asArray().map((v) => Math.round(v.asNumber() * 255)) ?? [];
  const [rectangle] = annotations(output, 0, 'Square');
  expect(rgb(rectangle, 'IC')).toEqual([]);
  expect(rgb(rectangle, 'C')).toEqual([0, 102, 153]);
  expect(rgb(annotations(output, 0, 'Circle')[0], 'IC')).toEqual([150, 50, 119]);
});

test('keeps desktop text in place and preserves three tabbed form drafts across tools and pages', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const first = source.addPage([612, 792]);
  const form = source.getForm();
  form.createTextField('Client').addToPage(first, { x: 72, y: 720, width: 160, height: 24 });
  form.createCheckBox('Consent').addToPage(first, { x: 72, y: 670, width: 18, height: 18 });
  const choice = form.createDropdown('Role');
  choice.addOptions(['Reader', 'Editor']);
  choice.select('Reader');
  choice.addToPage(first, { x: 72, y: 620, width: 128, height: 24 });
  source.addPage([612, 792]);
  await open(page, await source.save());
  const before = await paper(page).boundingBox();
  await page.evaluate(() => {
    const canvas = document.querySelector('.edit-sheet');
    const raster = canvas.querySelector('img');
    window.paperTrace = { samples: 0, blank: 0, shifted: 0 };
    const bounds = canvas.getBoundingClientRect();
    function inspect() {
      if (!window.paperTrace) return;
      const live = canvas.getBoundingClientRect();
      window.paperTrace.samples++;
      if (!canvas.isConnected || !raster.complete || !raster.naturalWidth || !live.width) window.paperTrace.blank++;
      if (['x', 'y', 'width'].some((key) => Math.abs(bounds[key] - live[key]) > 2)) window.paperTrace.shifted++;
      requestAnimationFrame(inspect);
    }
    inspect();
  });
  const quick = await tools(page);
  await page.screenshot({ path: proof.outputPath('first-view.png') });
  for (const label of ['Edit text', 'Add text', 'Organize pages', 'Forms']) {
    await button(page, label).click();
    await expect(paper(page)).toBeVisible();
    expect(await tools(page)).toEqual(quick);
    const current = await paper(page).boundingBox();
    for (const key of ['x', 'y', 'width']) expect(Math.abs(current[key] - before[key])).toBeLessThanOrEqual(2);
  }
  const client = paper(page).getByRole('textbox', { name: 'Client' });
  const consent = paper(page).getByRole('checkbox', { name: 'Consent' });
  const role = paper(page).getByRole('combobox', { name: 'Role' });
  await expect(client).toBeVisible();
  const samples = await page.evaluate(() => {
    const trace = window.paperTrace;
    delete window.paperTrace;
    return trace;
  });
  expect(samples.samples).toBeGreaterThan(2);
  expect(samples.blank).toBe(0);
  expect(samples.shifted).toBe(0);
  await proof.attach('canvas-position', { body: JSON.stringify(samples), contentType: 'application/json' });
  await client.fill('T Harper');
  await client.press('Tab');
  await expect(consent).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(role).toBeFocused();
  await role.selectOption({ label: 'Editor' });
  await page.screenshot({ path: proof.outputPath('fields.png') });
  const draft = paper(page).locator('.page-form-fields[data-preview][inert][aria-hidden=true]');
  async function checkDraft() {
    await expect(draft.locator('[data-draft]')).toHaveCount(3);
    await expect(draft.locator('input[type=text]')).toHaveValue('T Harper');
    await expect(draft.locator('input[type=checkbox]')).toBeChecked();
    await expect(draft.locator('select option:checked')).toHaveText('Editor');
    await expect(client).toHaveCount(0);
    expect(await draft.locator('input, select').evaluateAll((nodes) => nodes.every((node) => {
      const box = node.getBoundingClientRect();
      return !node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }))).toBe(true);
  }
  const hand = button(page, 'Hand tool · pan page');
  await hand.click();
  await checkDraft();
  await hand.click();
  await expect(client).toHaveValue('T Harper');
  for (const name of ['Select', 'Add text']) {
    await button(page, name).click();
    await checkDraft();
  }
  await button(page, 'Page 2').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await expect(paper(page).locator('[data-draft]')).toHaveCount(0);
  await button(page, 'Page 1').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 1');
  await checkDraft();
  await page.screenshot({ path: proof.outputPath('pending-fields.png') });
  await button(page, 'Forms').click();
  await expect(client).toHaveValue('T Harper');
  await expect(consent).toBeChecked();
  await button(page, 'Select').click();
  const copy = await readCopy(page, proof);
  await expect(draft).toHaveCount(0);
  expect(copy.getForm().getTextField('Client').getText()).toBe('T Harper');
  expect(copy.getForm().getCheckBox('Consent').isChecked()).toBe(true);
  expect(copy.getForm().getDropdown('Role').getSelected()).toEqual(['Editor']);
});

test('highlights a word from Select and finds native underline and sticky-note actions in Chinese', async ({ page }, proof) => {
  await open(page, await editablePdf(), 'zh');
  await expect(page.locator('.edit-suggestions')).toBeVisible();
  const area = await paper(page).boundingBox();
  await page.mouse.click(area.x + area.width * 39 / 320, area.y + area.height * 32 / 440);
  const bar = page.locator('.edit-quick-mark');
  await expect(bar).toBeVisible();
  await page.screenshot({ path: proof.outputPath('selected-word.png') });
  await button(bar, '荧光标记').click();
  await expect(page.locator('.review-panel')).toBeVisible();
  for (const [query, id] of [['给文字加下划线', 'underline'], ['便利贴', 'sticky-note'], ['高亮文字', 'highlight-text']]) {
    await page.keyboard.press('Control+/');
    const finder = page.locator('.pdf-tool-finder');
    const search = finder.getByRole('combobox');
    await search.fill(query);
    await expect(search).toHaveAttribute('aria-activedescendant', new RegExp('-' + id + '$'));
    await search.press('Enter');
    if (id === 'sticky-note') await expect(paper(page)).toHaveClass(/mode-review-note/);
    else await expect(page.locator('.review-mark-style select')).toHaveValue(id === 'underline' ? 'underline' : 'highlight');
  }
  const copy = await readCopy(page, proof, '下载 PDF');
  const [mark] = annotations(copy, 0, 'Highlight');
  expect(mark.get(PDFName.of('QuadPoints')).size()).toBeGreaterThanOrEqual(8);
  expect(annotations(copy, 0, 'Square')).toHaveLength(0);
});

test('opens the requested text style from the reader and keeps rectangular highlighting separate', async ({ page }) => {
  await open(page, await editablePdf(), 'en', false);
  await page.keyboard.press('Control+/');
  const input = page.locator('.pdf-tool-finder input');
  await input.fill('strikethrough');
  await expect(input).toHaveAttribute('aria-activedescendant', /-strikeout$/);
  await input.press('Enter');
  await expect(page.locator('.review-mark-style select')).toHaveValue('strikeout', { timeout: 15000 });
  await page.keyboard.press('h');
  await expect(page.locator('.review-mark-style select')).toHaveValue('highlight');
  await button(page, 'Editing tools').click();
  await button(page.locator('.edit-tool-buttons'), 'Highlight area').click();
  await expect(paper(page)).toHaveClass(/mode-highlight/);
});

test('selects Chinese characters in both directions when the font has no embedded glyph outlines', async ({ page }, proof) => {
  await open(page, await cjkPdf('溪桥石岸蓝舟'));
  await page.keyboard.press('h');
  await expect(page.locator('.edit-inspector:visible')).toContainText('Click a word or drag across the text.');
  const drag = async (from, to) => {
    const sheet = await paper(page).boundingBox();
    const x = (value) => sheet.x + value * sheet.width / 320;
    const y = sheet.y + 108 * sheet.height / 440;
    await page.mouse.move(x(from), y);
    await page.mouse.down();
    await page.mouse.move(x(to), y, { steps: 7 });
    await page.mouse.up();
    await expect(page.locator('.review-quote')).toHaveText('桥石岸蓝');
  };
  await drag(49, 103);
  await drag(103, 49);
  await drag(56, 103);
  await button(page, 'Apply text mark').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  const copy = await readCopy(page, proof);
  const [mark] = annotations(copy, 0, 'Highlight');
  const points = mark.get(PDFName.of('QuadPoints')).asArray().map((n) => n.asNumber());
  expect(points).toHaveLength(8);
  expect(points.filter((n, i) => i % 2 === 0)).toEqual([42, 114, 42, 114]);
  expect(copy.getForm().getTextField('Project name').getText()).toBe('Old value');
});

test('highlights two lines directly from the toolbar and keeps area color on the blank page separate', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  const first = source.addPage([400, 480]);
  first.drawText('Ridge Alpha ferry', { x: 50, y: 415, size: 20 });
  first.drawText('Harbour route', { x: 50, y: 360, size: 20 });
  source.addPage([400, 480]);
  await open(page, await source.save());
  const tool = button(page.locator('.edit-desktop-tools'), 'Highlight text');
  await tool.click();
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.edit-inspector:visible')).toContainText('Click a word or drag across the text.');
  const drag = async (x, y, endX, endY) => {
    const sheet = await paper(page).boundingBox();
    const unit = sheet.width / 400;
    await page.mouse.move(sheet.x + x * unit, sheet.y + y * unit);
    await page.mouse.down();
    await page.mouse.move(sheet.x + endX * unit, sheet.y + endY * unit, { steps: 6 });
    await page.mouse.up();
  };
  await drag(114, 58, 74, 113);
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: proof.outputPath('direct-text-mark.png') });
  await button(page, 'Page 2').click();
  await expect(paper(page).locator('img')).toHaveAttribute('alt', 'Preview of page 2');
  await expect(page.locator('.edit-inspector:visible')).toContainText('This page has no selectable text.');
  await button(page.locator('.edit-inspector:visible'), 'Highlight area').click();
  await expect(paper(page)).toHaveClass(/mode-highlight/);
  await drag(56, 36, 140, 97);
  const pdf = await readCopy(page, proof);
  const [mark] = annotations(pdf, 0, 'Highlight');
  const points = mark.get(PDFName.of('QuadPoints')).asArray().map((item) => item.asNumber());
  expect(points).toHaveLength(16);
  expect(Math.min(points[1], points[5])).toBeGreaterThan(Math.max(points[9], points[13]));
  expect(annotations(pdf, 0, 'Square')).toHaveLength(0);
  expect(annotations(pdf, 1, 'Square')).toHaveLength(1);
  expect(annotations(pdf, 1, 'Highlight')).toHaveLength(0);
});

test('summarizes alternating pages for deletion and explains why the last page must stay', async ({ page }) => {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 1000; index++) pdf.addPage([400, 600]);
  await open(page, await pdf.save());
  await button(page, 'Page overview').click();
  const overview = page.locator('.pdf-organizer-dialog');
  const remove = button(overview, 'Delete selected');
  await button(overview, 'Select all').click();
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription('Keep at least one page in the PDF.');
  await button(overview, 'Odd pages').click();
  await remove.click();
  const confirm = page.getByRole('dialog', { name: 'Delete selected pages' });
  await expect(confirm).toHaveAccessibleDescription('Delete these 500 pages? This can be undone.');
  await expect(confirm).toContainText('Odd pages 1, 3, 5 … 999');
  expect((await confirm.innerText()).length).toBeLessThan(150);
  await button(confirm, 'Confirm deletion').click();
  await expect(overview.locator('.page-organizer-selection-status strong')).toContainText('of 500 pages selected');
});

test('routes Delete through confirmation and replays selected-page changes inside Page overview', async ({ page }, proof) => {
  const source = await PDFDocument.create();
  for (const label of ['First', 'Second', 'Third', 'Fourth']) source.addPage().drawText(label);
  await open(page, await source.save());
  await button(page, 'Page overview').click();
  const overview = page.locator('.pdf-organizer-dialog');
  const rows = overview.locator('.page-overview-pick');
  await rows.nth(1).click();
  await rows.nth(2).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Delete');
  await button(page, 'Confirm deletion').click();
  await expect(rows).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(4);
  await page.keyboard.press('Control+Shift+z');
  await expect(rows).toHaveCount(2);
  await button(page, 'Return to editing').click();
  const copy = await readCopy(page, proof);
  expect(copy.getPageCount()).toBe(2);
});

test('ignores blocked moves at the page edge and never adds an empty undo step', async ({ page }) => {
  await open(page, await editablePdf());
  await button(page, 'Add text').click();
  await page.locator('.edit-inspector textarea').fill('Review');
  await button(page, 'Place in the middle').click();
  await expect(selected(page)).toBeFocused();
  const start = await selected(page).boundingBox();
  const sheet = await paper(page).boundingBox();
  await moveBurst(page, 16, true);
  await expect.poll(async () => {
    const box = await selected(page).boundingBox();
    // During decode the old raster is visible but its annotation controls are retired.
    return box ? Math.abs(sheet.x + sheet.width - box.x - box.width) : Infinity;
  }).toBeLessThan(2);
  await expect(selected(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await marks(page).boundingBox())?.x).toBeCloseTo(start.x, 0);
  await page.keyboard.press('Control+z');
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
});

test('keeps the page and tool strip reachable at phone widths in English and Chinese', async ({ page }, proof) => {
  for (const lang of ['zh', 'en']) {
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, await editablePdf(), lang);
    const stage = page.locator('.edit-stage');
    expect((await stage.boundingBox()).height).toBeGreaterThan(487);
    await button(page, lang === 'zh' ? '编辑文字' : 'Edit text').click();
    await expect(page.locator('.edit-inspector:visible')).toHaveCount(1);
    expect((await stage.boundingBox()).height).toBeGreaterThan(285);
    await page.screenshot({ path: proof.outputPath('phone-' + lang + '.png') });
    await page.setViewportSize({ width: 320, height: 640 });
    for (const action of await page.locator('.edit-primary-tools button').all()) await expect(action).toBeInViewport({ ratio: .98 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.goto('about:blank');
  }
});

test('retains arrow keys through a held native change and the following image decode', async ({ page }, proof) => {
  await page.addInitScript(() => {
    window.writes = 0;
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.kind === 'annotations.update' && ++window.writes === 1) {
        window.releaseNative = () => send.call(this, message, ...rest);
        return;
      }
      return send.call(this, message, ...rest);
    };
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      if (window.holdPaint && this.naturalWidth > 300) {
        window.holdPaint = false;
        await new Promise((resolve) => { window.releasePaint = resolve; });
      }
    };
  });
  await open(page, await editablePdf());
  await page.keyboard.press('t');
  await page.locator('.edit-inspector textarea').fill('Review');
  await button(page, 'Place in the middle').click();
  const target = selected(page);
  await expect(target).toBeFocused();
  const start = await target.boundingBox();
  const sheet = await paper(page).boundingBox();
  const unit = sheet.width / 320;
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => !!window.releaseNative);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Escape');
  for (let index = 0; index < 4; index++) await page.keyboard.press('ArrowRight');
  await page.evaluate(() => { window.holdPaint = true; window.releaseNative(); });
  await page.waitForFunction(() => !!window.releasePaint);
  await expect(target).toHaveCount(0);
  for (let index = 0; index < 5; index++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.evaluate(() => window.releasePaint());
  const offset = async (control) => {
    const box = await control.boundingBox({ timeout: 5000 });
    if (!box) return null;
    return [Math.round((box.x - start.x) / unit), Math.round((box.y - start.y) / unit)];
  };
  await expect.poll(() => offset(target)).toEqual([10, 10]);
  await expect(target).toBeFocused();
  expect(await page.evaluate(() => window.writes)).toBe(2);
  await page.keyboard.press('Control+z');
  await expect.poll(() => offset(marks(page))).toEqual([1, 0]);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => offset(marks(page))).toEqual([10, 10]);
  const pdf = await readCopy(page, proof);
  const [box] = annotations(pdf, 0, 'FreeText');
  const rect = box.get(PDFName.of('Rect')).asArray().map((part) => part.asNumber());
  expect(rect[0]).toBeCloseTo((start.x - sheet.x) / unit + 10, 0);
  expect(rect[3]).toBeCloseTo(440 - (start.y - sheet.y) / unit - 10, 0);
});

test('starts the runtime with the editor code and lends the original reader to one checked text change', async ({ page }, proof) => {
  const runtime = /\/assets\/embedpdf-[\w-]+\.wasm(?:\.gz)?(?:\?|$)/u;
  const bundle = /\/assets\/Editor-[\w-]+\.js(?:\?|$)/u;
  const script = Promise.withResolvers();
  const downloads = [];
  page.on('request', (request) => { if (runtime.test(request.url())) downloads.push(request.url()); });
  await page.route(bundle, async (route) => {
    await script.promise;
    await route.continue().catch(() => {});
  });
  await page.addInitScript(() => {
    const Worker = window.Worker;
    window.processorTrace = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        this.file = String(url).split('/').at(-1);
        if (this.file.startsWith('pdf.worker')) window.processorTrace.push('reader');
      }
      postMessage(message, ...transfer) {
        if (this.file.startsWith('replacement.worker')) {
          window.processorTrace.push(message.action);
          if (message.action === 'prepare-runtime' && message.payload != null) window.processorTrace.push('unexpected-input');
        }
        return super.postMessage(message, ...transfer);
      }
      terminate() {
        if (this.file.startsWith('replacement.worker')) window.processorTrace.push('closed');
        return super.terminate();
      }
    };
  });
  await open(page, await editablePdf(), 'en', false);
  expect(downloads).toEqual([]);
  try {
    await Promise.all([page.waitForRequest(bundle), button(page, 'Edit PDF').click()]);
    await expect.poll(() => downloads.length).toBe(1);
    await expect(paper(page)).toHaveCount(0);
  } finally { script.resolve(); }
  await expect(paper(page)).toBeVisible({ timeout: 15000 });
  expect(downloads).toHaveLength(1);
  const trace = () => page.evaluate(() => window.processorTrace);
  const findText = async () => {
    await button(page, 'Edit text').click();
    await page.getByLabel('Find original text').fill('Original project label');
    await button(page.locator('.edit-inspector'), 'Find').click();
    await button(page, 'Page 1 · Original project label').click();
    await expect(page.getByLabel('Replacement text')).toHaveValue('Original project label');
    await expect.poll(async () => (await trace()).at(-1)).toBe('prepare-runtime');
  };
  await findText();
  await button(page, 'Add text').click();
  // A cancelled warm-up is stopped. If the runtime was already ready it
  // may be reused, but switching tools must never send any document bytes.
  expect(await trace()).not.toContain('replace');
  await findText();
  await page.getByLabel('Replacement text').fill('Revised project label');
  const before = await trace();
  expect(before).not.toContain('unexpected-input');
  await button(page, 'Replace this match').click();
  await expect(button(page, 'Confirm replacement')).toBeEnabled({ timeout: 15000 });
  expect((await trace()).slice(before.length)).toEqual(['replace']);
  await page.screenshot({ path: proof.outputPath('replacement-preview.png') });
  await button(page, 'Confirm replacement').click();
  await expect(page.getByText('The page text has been replaced.')).toBeVisible();
  const pdf = await readCopy(page, proof);
  expect(pdf.getPageCount()).toBe(2);
  expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
});

test('reaches the last annotation from the paper and the keyboard without mounting every control', async ({ page }, proof) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([440, 480]);
  sheet.drawText('Depot inspection', { x: 25, y: 435, size: 14 });
  const marks = Array.from({ length: 161 }, (_, i) => pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Square', F: 4, Subj: PDFString.of('Bay ' + (i + 1)), C: [0, 0.4, 0.3],
    Rect: i === 160 ? [275, 320, 373, 358] : [33, 340, 131, 378],
  })));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj(marks));
  await open(page, await pdf.save());
  await page.keyboard.press('v');
  const list = page.locator('.edit-inspector .edit-mark-list');
  const rows = list.getByRole('button');
  const group = page.locator('.edit-inspector .pagination input');
  await expect(rows).toHaveCount(20);
  const box = await paper(page).boundingBox();
  await page.mouse.click(box.x + 324 / 440 * box.width, box.y + 141 / 480 * box.height);
  await expect(selected(page)).toHaveAccessibleName('Bay 161');
  await expect(button(list, 'Bay 161')).toHaveAttribute('aria-pressed', 'true');
  await expect(group).toHaveValue('9');
  await group.fill('1');
  await group.press('Enter');
  await expect(selected(page)).toHaveCount(0);
  await rows.last().press('ArrowDown');
  await expect(button(list, 'Bay 21')).toBeFocused();
  await page.keyboard.press('End');
  await expect(button(list, 'Bay 161')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(selected(page)).toHaveAccessibleName('Bay 161');
  await page.keyboard.press('Delete');
  await expect(group).toHaveValue('8');
  const saved = annotations(await readCopy(page, proof), 0, 'Square');
  expect(saved.map((item) => item.get(PDFName.of('Subj')).decodeText())).toEqual(marks.slice(0, -1).map((_, i) => 'Bay ' + (i + 1)));
  await button(page, 'Undo PDF edit').click();
  await expect(button(list, 'Bay 161')).toBeVisible();
});

test('resizes from the chosen annotation corner with the opposite corner fixed and keeps small marks movable', async ({ page }, proof) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([520, 420]);
  sheet.drawText('Station survey', { x: 40, y: 390, size: 15 });
  const square = (name, rect) => pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Square', F: 4, Subj: PDFString.of(name), Rect: rect, C: [0.1, 0.4, 0.3], BS: { W: 2 },
  }));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([
    square('Ticket office', [130, 145, 330, 295]), square('Lamp', [378, 330, 390, 342]),
  ]));
  await open(page, await pdf.save());
  const office = button(paper(page), 'Ticket office');
  await office.click();
  const resize = (name) => button(paper(page), 'Resize selected object · ' + name + ' corner');
  const first = await office.boundingBox();
  const grip = resize('Top right');
  await grip.focus();
  await grip.press('Shift+ArrowUp');
  await expect.poll(async () => (await office.boundingBox())?.y ?? Infinity).toBeLessThan(first.y - 5);
  await expect(grip).toBeFocused();
  const after = await office.boundingBox();
  expect(Math.abs(after.y + after.height - first.y - first.height)).toBeLessThan(0.1);
  expect(Math.abs(after.x - first.x)).toBeLessThan(0.1);
  await expect(button(paper(page), 'Resize selected object')).toHaveAccessibleDescription('Bottom right corner');
  const lamp = button(paper(page), 'Lamp');
  await lamp.click();
  const before = await lamp.boundingBox();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 42, before.y + before.height / 2 + 6, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await lamp.boundingBox())?.x ?? -1).toBeGreaterThan(before.x + 39);
  const [large, small] = annotations(await readCopy(page, proof), 0, 'Square')
    .map((mark) => mark.get(PDFName.of('Rect')).asArray().map((v) => v.asNumber()));
  [130, 145, 330, 305].forEach((point, i) => expect(large[i]).toBeCloseTo(point, 1));
  expect(small[2] - small[0]).toBeCloseTo(12, 1);
  expect(small[3] - small[1]).toBeCloseTo(12, 1);
});

test('reader and editor visit each expanded German glyph once on Find Next', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([540, 720]).drawText('Straße  ß', { x: 35, y: 620, size: 16 });
  await open(page, await pdf.save(), 'en', false);
  for (const editor of [false, true]) {
    if (editor) {
      await button(page, 'Edit PDF').click();
      await expect(paper(page)).toBeVisible({ timeout: 20000 });
    }
    await page.keyboard.press('Control+f');
    const bar = page.locator(editor ? '.edit-content-find' : '.search-form');
    const field = bar.getByRole('textbox', { name: 'Find PDF text' });
    const status = page.locator(editor ? '.edit-content-find [role=status]' : '.pdf-find-position');
    await field.fill('STRAẞE');
    await field.press('F3');
    await expect(status).toHaveText(editor ? '1 / 1' : 'Match 1 of 1');
    await field.fill('s');
    for (const index of [1, 2, 3, 1]) {
      await field.press('F3');
      await expect(status).toHaveText(editor ? index + ' / 3' : 'Match ' + index + ' of 3');
    }
    if (!editor) await button(bar, 'Reset').click();
  }
});
