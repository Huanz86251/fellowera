import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref } from '../../src/app/web-locales.js';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';

const task = 'add-image-to-pdf';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const key = PDFName.of;

async function figure(page, type) {
  return Buffer.from(await page.evaluate((format) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const picture = canvas.getContext('2d');
    picture.fillStyle = '#f6ead3';
    picture.fillRect(0, 0, 320, 200);
    picture.fillStyle = '#234c3e';
    picture.fillRect(24, 24, 272, 152);
    picture.fillStyle = '#fdfbef';
    picture.font = 'bold 24px sans-serif';
    picture.fillText('FIELD RECORD', 58, 110);
    return canvas.toDataURL(format).split(',')[1];
  }, type), 'base64');
}

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

for (const { locale, width, height, filename, mediaType } of [
  { locale: 'en', width: 1440, height: 1000, filename: 'Field record.png', mediaType: 'image/png' },
  { locale: 'ar', width: 1920, height: 1080, filename: 'Field record.jpg', mediaType: 'image/jpeg' },
]) {
  test(`opens, places and downloads a printable image from the ${locale} desktop guide`, async ({ page, baseURL }, proof) => {
    test.setTimeout(90_000);
    const { messages, tools } = locale === 'en' ? baseToolCopy(locale) :
      JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
    const t = (label) => messages[label] ?? label;
    const origin = new URL(baseURL).origin;
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await page.setViewportSize({ width, height });
    await page.goto(toolHref(task, locale));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
    const source = Buffer.from(await fillableWorkOrderPdf());
    const input = { name: 'Field report.pdf', mimeType: 'application/pdf', buffer: source };
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(input);
    const dialog = page.getByRole('dialog', { name: t('Adjust and insert an image'), exact: true });
    const chooserButton = button(dialog, t('Choose an image'));
    const prepare = button(dialog, t('Place on the page'));
    const center = button(page, t('Place in the middle'));
    const photo = { name: filename, mimeType: mediaType, buffer: await figure(page, mediaType) };
    await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');

    async function prepareImage() {
      // Subscribe before the focus check so the native picker cannot outrun interception.
      const opened = page.waitForEvent('filechooser', {
        timeout: 10_000,
        predicate: (event) => event.element().evaluate((input) =>
          input.matches('dialog.photo-dialog[open] .photo-intake input[type=file]')),
      });
      const [chooser] = await Promise.all([opened, (async () => {
        await expect(chooserButton).toBeFocused();
        await page.keyboard.press('Enter');
      })()]);
      await chooser.setFiles(photo);
      await expect(prepare).toBeEnabled();
      await prepare.press('Enter');
      await expect(center).toBeFocused();
    }

    if (locale === 'en') {
      await prepareImage();
      const before = await center.elementHandle();
      const sheetWidth = () => page.evaluate(() => Math.round(document.querySelector('.edit-sheet')?.getBoundingClientRect().width ?? 0));
      await expect.poll(sheetWidth).toBeGreaterThan(0);
      const oldWidth = await sheetWidth();
      await page.setViewportSize({ width: width - 120, height });
      await expect.poll(async () => {
        const nextWidth = await sheetWidth();
        return nextWidth > 0 && nextWidth !== oldWidth;
      }).toBe(true);
      await expect(center).toBeFocused();
      expect(await before.evaluate((element) => element.isConnected)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(center).toHaveCount(0);
      await expect(button(page, t('Editing tools'))).toBeFocused();
      await page.setViewportSize({ width, height });
      await button(page.locator('.edit-desktop-tools'), t('Insert image')).click();
    }
    await prepareImage();
    const secondPage = page.locator('.edit-page-list').getByRole('button').nth(1);
    await secondPage.click();
    await expect(secondPage).toHaveAttribute('aria-current', 'page');
    await center.press('Enter');
    const placed = button(page.locator('.edit-sheet'), t('Inserted image'));
    await expect(placed).toBeVisible();
    await page.screenshot({ path: proof.outputPath(`insert-image-${locale}.png`) });
    const output = await download(page, button(page, t('Download PDF')));
    await writeFile(proof.outputPath(`insert-image-${locale}.pdf`), output);
    await writeFile(proof.outputPath(`insert-image-${locale}-source.pdf`), source);
    const pdf = await PDFDocument.load(output, { updateMetadata: false, throwOnInvalidObject: true });
    const stamps = pdf.getPages().map((pdfPage) =>
      (pdfPage.node.Annots()?.asArray() ?? []).map((ref) => pdf.context.lookup(ref)).filter((annotation) => annotation.lookup(key('Subtype')) === key('Stamp')));
    expect(stamps.map((row) => row.length)).toEqual([0, 1, 0]);
    const stamp = stamps[1][0];
    expect(stamp.lookup(key('AP')).has(key('N'))).toBe(true);
    expect(stamp.lookup(key('F')).asNumber() & 4).toBe(4);
    expect(pdf.getForm().getFields()).toHaveLength(8);
    await button(page, t('Undo PDF edit')).click();
    expect(await download(page, button(page, t('Download PDF')))).toEqual(source);

    await page.getByLabel(t('Choose a local file'), { exact: true }).setInputFiles({ ...input, name: 'Another field report.pdf' });
    await expect(chooserButton).toBeFocused();
    expect(outside).toEqual([]);
  });
}

test('leaves a certified original downloadable from the image insertion guide', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Certified report.pdf', mimeType: 'application/pdf', buffer: bytes,
  });
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Adjust and insert an image', exact: true })).toHaveCount(0);
  expect(await download(page, button(page, 'Download this PDF'))).toEqual(bytes);
});

async function openDropTarget(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?lang=en');
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 3; i++) doc.addPage([520, 790]).drawText('Plate ' + i, { x: 40, y: 750 });
  const source = Buffer.from(await doc.save());
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Plates.pdf', mimeType: 'application/pdf', buffer: source });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet[aria-busy=false]');
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  return { sheet, source };
}

async function dropFiles(page, files, x, y, paper) {
  const session = await page.context().newCDPSession(page);
  const data = { items: [], files, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await session.send('Input.dispatchDragEvent', { type, x, y, data });
    if (type === 'dragOver' && paper) {
      await expect(paper).toHaveAttribute('data-image-drop', 'Insert image');
      await expect(page.locator('.drop-overlay')).toHaveCount(0);
    }
  }
  await session.detach();
}

test('drops one picture at the scrolled and zoomed paper point', async ({ page }, proof) => {
  const { sheet, source } = await openDropTarget(page);
  const file = proof.outputPath('field.png');
  await writeFile(file, await figure(page, 'image/png'));
  const stage = page.locator('.edit-stage');
  await button(page.locator('.edit-page-list'), 'Page 2').click();
  await page.locator('.pdf-edit-zoom select').selectOption('1.25');
  await expect(sheet.getByRole('img', { name: 'Preview of page 2' })).toBeVisible();
  const view = await stage.boundingBox();
  const x = Math.round(view.x + view.width * .61), y = Math.round(view.y + view.height * .46);
  await page.mouse.move(x, y);
  const scroll = () => stage.evaluate((element) => element.scrollTop);
  const before = await scroll();
  await page.mouse.wheel(0, 180);
  await expect.poll(scroll).toBeGreaterThan(before + 100);
  const rect = await sheet.boundingBox();
  await dropFiles(page, [file], x, y, sheet);
  const dialog = page.getByRole('dialog', { name: 'Adjust and insert an image' });
  await expect(dialog.getByText('Page 2', { exact: true })).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription('Page 2');
  await expect(button(dialog, 'Choose an image')).toBeFocused();
  const insert = button(dialog, 'Insert image');
  await expect(insert).toBeEnabled();
  await insert.press('Enter');
  const mark = button(sheet, 'Inserted image');
  await expect(mark).toBeVisible({ timeout: 15_000 });
  await expect(button(page, 'Place in the middle')).toHaveCount(0);
  const save = button(page, 'Download PDF');
  const bytes = await download(page, save);
  await writeFile(proof.outputPath('scrolled-drop.pdf'), bytes);
  const pages = (await PDFDocument.load(bytes)).getPages();
  expect(pages.map((p) => p.node.Annots()?.size() ?? 0)).toEqual([0, 1, 0]);
  const stamp = pages[1].node.Annots().lookup(0);
  expect(stamp.get(key('Subtype')).toString()).toBe('/Stamp');
  const [left, bottom, right, top] = stamp.lookup(key('Rect')).asArray().map((n) => n.asNumber());
  expect(Math.abs((left + right) / 2 - (x - rect.x) / rect.width * 520)).toBeLessThan(.75);
  expect(Math.abs((bottom + top) / 2 - (1 - (y - rect.y) / rect.height) * 790)).toBeLessThan(.75);
  await button(page, 'Undo PDF edit').click();
  await expect(mark).toHaveCount(0);
  expect(await download(page, save)).toEqual(source);

  await button(page, 'Find PDF tools').press('Enter');
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('perspective correction');
  await finder.getByRole('option', { name: 'Correct a document photo', exact: true }).press('Enter');
  const correction = page.getByRole('dialog', { name: 'Correct a document photo', exact: true });
  const hint = 'Choose a photo, straighten its paper boundary, and place it in the current PDF.';
  await expect(correction.getByText(hint, { exact: true })).toBeVisible();
  await expect(correction).toHaveAccessibleDescription(hint);
  await page.keyboard.press('Escape');
  await expect(correction).toHaveCount(0);
});

test('keeps multiple photos and sidebar drops in the usual photo intake', async ({ page }, proof) => {
  const { sheet } = await openDropTarget(page);
  const files = [proof.outputPath('plate.png'), proof.outputPath('second.jpg')];
  await writeFile(files[0], await figure(page, 'image/png'));
  await writeFile(files[1], await figure(page, 'image/jpeg'));
  for (const [target, photos] of [[sheet, files], [page.locator('.edit-page-list'), [files[0]]]]) {
    const { x, y } = await target.boundingBox();
    await dropFiles(page, photos, Math.round(x + 28), Math.round(y + 28));
    const dialog = page.getByRole('dialog', { name: 'Photos to PDF', exact: true });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Adjust and insert an image' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  }
});
