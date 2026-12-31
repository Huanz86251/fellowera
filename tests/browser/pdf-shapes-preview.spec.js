import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { editablePdf } from '../pdf-fixture.mjs';
import { originalTextPdf } from '../pdf-replacement-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paper = (page) => page.locator('.edit-sheet[aria-busy=false]');
const selected = (page) => paper(page).locator('.annotation-hit.selected');
const inspector = (page) => page.locator('.edit-inspector');
async function open(page, bytes, locale = 'en') {
  await page.goto('./?lang=' + locale);
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Field notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await page.locator('.pdf-reader-edit').first().click({ timeout: 20_000 });
  await expect(paper(page)).toBeVisible({ timeout: 20_000 });
}

test('draws native paths and callouts, restyles them and exports local stamps and initials', async ({ page }, run) => {
  test.setTimeout(90_000);
  await open(page, await editablePdf());
  for (const type of ['polygon', 'polyline', 'cloud', 'callout']) {
    await page.keyboard.press('r');
    await inspector(page).getByRole('combobox', { name: 'Shape', exact: true }).selectOption(type);
    if (type === 'callout') await inspector(page).locator('textarea').fill('Check first');
    if (type === 'polygon') {
      const actions = page.locator('.edit-path-actions');
      for (const [x, y] of [[90, 80], [240, 95], [190, 166]]) await paper(page).click({ position: { x, y } });
      await button(actions, 'Undo').click();
      await expect(button(actions, 'Done')).toBeDisabled();
      await paper(page).click({ position: { x: 150, y: 170 } });
      await button(actions, 'Done').click();
    } else {
      const index = ['polyline', 'cloud', 'callout'].indexOf(type);
      const box = await paper(page).boundingBox();
      await page.mouse.move(box.x + 80, box.y + 190 + index * 115);
      await page.mouse.down();
      await page.mouse.move(box.x + 320, box.y + 275 + index * 115, { steps: 4 });
      await page.mouse.up();
    }
    await expect(selected(page)).toBeVisible();
    await button(inspector(page), 'Appearance').click();
    const dialog = page.getByRole('dialog', { name: 'Appearance' });
    await dialog.getByLabel('Border color').fill('#bb1456');
    await button(dialog, 'Apply changes').click();
    await expect(dialog).toBeHidden();
    await expect(selected(page)).toBeVisible();
    const before = await selected(page).evaluate((node) => node.getBoundingClientRect().x);
    await selected(page).press('ArrowRight');
    await expect.poll(async () => (await selected(page).boundingBox())?.x ?? 0).toBeGreaterThan(before);
    await button(inspector(page), 'Delete selected annotation').click();
    await expect(selected(page)).toHaveCount(0);
    await button(page, 'Undo PDF edit').click();
    await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  }

  await page.keyboard.press('r');
  await expect(inspector(page).locator('.edit-stamps button')).toHaveCount(6);
  await button(inspector(page), 'Approved').click();
  await button(page, 'Place in the middle').click();
  await expect(selected(page)).toHaveAccessibleName('Approved');
  await button(page, 'Sign').click();
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  await button(dialog, 'Type').click();
  await dialog.getByLabel('Name or initials').fill('Émilie García');
  await button(dialog, 'Initials').click();
  const initials = dialog.getByRole('textbox', { name: 'Initials' });
  await expect(initials).toHaveValue('ÉG');
  await initials.fill('É.G.');
  await button(dialog, 'Place signature').click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await paper(page).click({ position: { x: 355, y: 70 } });
  await expect(selected(page)).toHaveAccessibleName('Initials');
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const file = run.outputPath('notations.pdf');
  await download.saveAs(file);
  const pdf = await PDFDocument.load(await readFile(file));
  const name = PDFName.of;
  const all = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
  const marks = (kind) => all.filter((note) => note.get(name('Subtype')) === name(kind));
  const [polygon, cloud] = marks('Polygon');
  expect(polygon.get(name('Vertices')).size()).toBe(6);
  expect(cloud.lookup(name('BE')).get(name('S'))).toBe(name('C'));
  expect(marks('PolyLine')[0].get(name('Vertices')).size()).toBe(8);
  const [callout] = marks('FreeText');
  expect(callout.get(name('IT'))).toBe(name('FreeTextCallout'));
  expect(callout.get(name('CL')).size()).toBe(6);
  expect(callout.get(name('Contents')).decodeText()).toBe('Check first');
  expect(marks('Stamp')).toHaveLength(2);
  for (const note of [polygon, cloud, marks('PolyLine')[0], callout, ...marks('Stamp')]) {
    expect(note.lookup(name('AP')).get(name('N'))).toBeDefined();
  }
});

test('keeps the Arabic editor usable during find and mirrors undo and redo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await editablePdf(), 'ar');
  for (const icon of ['undo', 'redo']) {
    await expect(page.locator('.pdf-editor .lucide-' + icon + '-2').first()).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
  }
  const stage = page.locator('.edit-stage');
  await expect.poll(() => stage.evaluate((node) => node.clientHeight / innerHeight)).toBeGreaterThanOrEqual(.65);
  await page.locator('.edit-find-trigger').click();
  await expect(page.locator('.edit-content-find')).toBeVisible();
  await expect.poll(() => stage.evaluate((node) => node.clientHeight / innerHeight)).toBeGreaterThanOrEqual(.65);
});

test('reuses PDF processors across three replacement and two watermark previews', async ({ page }) => {
  test.setTimeout(90_000);
  const started = [];
  page.on('worker', (worker) => {
    const url = new URL(worker.url());
    started.push(url.protocol === 'blob:' ? 'pdf.worker.preloaded' : url.pathname.split('/').at(-1));
  });
  await open(page, await originalTextPdf());
  await button(page, 'Edit text').click();
  const panel = page.getByRole('region', { name: 'Replace text on the page' });
  await panel.getByLabel('Find original text').fill('North intake');
  await button(panel, 'Find').click();
  await button(panel, 'Page 1 · North intake').click();
  const field = panel.getByRole('textbox', { name: 'Replacement text' });
  for (const value of ['East gate', 'West gate', 'Main gate']) {
    await field.fill(value);
    await button(panel, 'Replace this match').click();
    const dialog = page.getByRole('dialog', { name: 'Preview changes to original text' });
    await expect(button(dialog, 'Confirm replacement')).toBeEnabled({ timeout: 18_000 });
    await button(dialog, 'Back to editing').click();
  }
  await field.fill('North intake');
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('add watermark');
  await page.getByRole('option', { name: /^Add or edit PDF watermarks/u }).click();
  const dialog = page.getByRole('dialog', { name: 'Add or edit PDF watermarks' });
  for (const text of ['ONE', 'TWO']) {
    await dialog.getByRole('textbox', { name: 'Watermark text' }).fill(text);
    await button(dialog, 'Preview watermark').click();
    await expect(button(dialog, 'Apply in editor')).toBeEnabled({ timeout: 15_000 });
    await button(dialog, 'Change settings').click();
  }
  expect(started.filter((name) => name.startsWith('pdf.worker')), started.join(', ')).toHaveLength(1);
  expect(started.filter((name) => name.startsWith('watermark.worker'))).toHaveLength(1);
  expect(started.filter((name) => name.startsWith('replacement.worker'))).toHaveLength(1);
  expect(started.length, started.join(', ')).toBeLessThanOrEqual(6);
});
