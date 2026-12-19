import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

test.use({ serviceWorkers: 'block' });

const button = (root, name) => root.getByRole('button', { name, exact: true });
const preset = (root, name) => root.getByRole('radio', { name, exact: true });
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const scanHeight = 2200;

// This is a page image, not a page of live text with a photo in the margins.
// The pen strokes are ordinary printed marks, not a PDF digital signature.
async function scannedSheet(page) {
  return page.evaluate(height => {
    const canvas = document.createElement('canvas');
    canvas.width = 1700;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(canvas.width, height);
    let seed = 17;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const light = 237 + (seed >>> 28);
      pixels.data[i] = light + 3;
      pixels.data[i + 1] = light;
      pixels.data[i + 2] = light - 4;
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    ctx.fillStyle = '#263841';
    // Vary the subpixel phase across a row of one-pixel vertical rules.
    for (let x = 40; x < 1650; x += 19) ctx.fillRect(x, 20, 1, 80);
    ctx.font = 'bold 48px serif';
    ctx.fillText('Instrument checkout record', 128, 150);
    ctx.font = '18px sans-serif';
    ctx.strokeStyle = '#9dabae';
    for (let row = 1; row <= 32; row++) {
      const y = 194 + row * 48;
      ctx.fillText('Station ' + row + '     I0-1l     Calibration  0.012 ± 0.005 mm      Return date  08/09      Lot B8-03', 130, y);
      ctx.strokeRect(128, y + 10, 1436, 1);
    }
    ctx.font = '16px serif';
    ctx.fillText('Read the small-print tolerance before signing. Initials of the second inspector:', 128, 1880);
    ctx.strokeStyle = '#26457e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(826, 1887);
    ctx.bezierCurveTo(924, 1720, 813, 1960, 913, 1840);
    ctx.bezierCurveTo(846, 1910, 1000, 1840, 1028, 1880);
    ctx.lineTo(840, 1894);
    ctx.stroke();
    return canvas.toDataURL('image/jpeg', 0.99);
  }, scanHeight);
}

async function packet(title, scan) {
  const pdf = await PDFDocument.create();
  const cover = pdf.addPage([612, 792]);
  cover.drawText(title, { size: 18, x: 60, y: 695 });
  if (scan) {
    const sheet = pdf.addPage([612, 792]);
    sheet.drawImage(await pdf.embedJpg(scan), { x: 0, y: 0, width: 612, height: 792 });
  }
  // Allow a structural size saving even when the user chooses Preserve images.
  return pdf.save({ useObjectStreams: false });
}

async function inspectCopy(bytes) {
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(2);
  const rasters = pdf.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter(object => object instanceof PDFRawStream && object.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
  expect(rasters).toHaveLength(1);
  return { height: rasters[0].dict.lookup(PDFName.of('Height')).asNumber(), bytes: Buffer.from(rasters[0].getContents()) };
}

async function choose(page, label, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, label).click()]);
  await chooser.setFiles(files);
  const dialog = page.locator('.compress-dialog, .batch-compression-dialog');
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  return dialog;
}

async function compressFinePrint(dialog) {
  await dialog.getByText('Image settings', { exact: true }).click();
  const quality = dialog.getByRole('slider', { name: 'JPEG quality' });
  await quality.press('Home');
  await expect(quality).toHaveValue('40');
  await dialog.getByLabel('Maximum image edge in pixels').fill('600');
}

async function save(page, action) {
  await expect(action).toBeEnabled({ timeout: 30_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), action.click()]);
  return readFile(await file.path());
}

async function checkSecondPage(dialog) {
  await expect(dialog.getByRole('img', { name: 'Compressed page 2' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByLabel('Comparison page', { exact: true })).toHaveValue('2');
  await expect(dialog.getByRole('img', { name: 'Original page 2' })).toBeVisible();
}

async function checkFit(page, items) {
  await expect.poll(() => items.evaluateAll(nodes => nodes.length > 0 && nodes.every(element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.left >= -1 && rect.right <= window.innerWidth + 1 &&
      element.scrollWidth <= element.clientWidth + 1;
  }))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('preserves fine vertical rules better than native scaling in the downloaded scan', async ({ page, baseURL }) => {
  test.slow();
  const requests = unexpectedPdfRequests(page, baseURL);
  const scan = await scannedSheet(page);
  await page.goto(toolHref('compress-pdf', 'en'));
  const dialog = await choose(page, 'Choose PDF', upload('forms.pdf', await packet('Forms', scan)));
  await preset(dialog, 'Smaller').check();
  await button(dialog, 'Prepare preview').click();
  await checkSecondPage(dialog);
  const copy = await inspectCopy(await save(page, button(dialog, 'Download compressed PDF')));
  expect(copy.height).toBe(1300);
  const contrast = await page.evaluate(async ([source, output]) => {
    const decode = url => {
      const bytes = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
      return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }),
        { imageOrientation: 'none', colorSpaceConversion: 'none' });
    };
    const original = await decode(source);
    const result = await decode(output);
    const canvas = new OffscreenCanvas(result.width, result.height);
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(original, 0, 0, canvas.width, canvas.height);
    const native = await createImageBitmap(await canvas.convertToBlob({ type: 'image/jpeg', quality: .65 }));
    function measure(image) {
      ctx.drawImage(image, 0, 0);
      const row = ctx.getImageData(0, 30, canvas.width, 1).data;
      const drops = [];
      for (let x = 40; x < 1650; x += 19) {
        const c = Math.floor((x + .5) * canvas.width / original.width) * 4 + 1;
        drops.push((row[c - 16] + row[c + 16]) / 2 - Math.min(row[c - 4], row[c], row[c + 4]));
      }
      return drops.reduce((sum, n) => sum + n, 0) / drops.length;
    }
    const values = { copy: measure(result), native: measure(native) };
    for (const image of [original, native, result]) image.close();
    return values;
  }, [scan, 'data:image/jpeg;base64,' + copy.bytes.toString('base64')]);
  expect(contrast.copy).toBeGreaterThan(contrast.native + 1);
  expect(requests).toEqual([]);
});

test('keeps faint dots and strokes separate in the downloaded multilingual scan', async ({ page, baseURL }) => {
  test.slow();
  const requests = unexpectedPdfRequests(page, baseURL);
  const scan = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1700;
    canvas.height = 2200;
    const c = canvas.getContext('2d', { alpha: false });
    c.fillStyle = '#f8f8f8';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = '#dcdcdc';
    c.font = '24px sans-serif';
    for (let y = 160; y < 2100; y += 72) {
      c.fillText('Confirm the reference number before signing.  I0-1l  87249', 110, y);
      c.fillText('書類をご確認ください', 850, y);
      c.fillText('يرجى التأكد من رقم الطلب', 1250, y);
    }
    // Use known geometry for the measurements, independent of font fallback.
    for (let x = 100; x < 1560; x += 23) {
      c.fillRect(x, 52, 3, 3);
      c.fillRect(x + 8, 52, 3, 3);
      c.fillRect(x, 63, 11, 2);
    }
    return canvas.toDataURL('image/jpeg', .96);
  });
  await page.goto(toolHref('compress-pdf', 'en'));
  const dialog = await choose(page, 'Choose PDF', upload('reference.pdf', await packet('Reference', scan)));
  await preset(dialog, 'Balanced').check();
  await button(dialog, 'Prepare preview').click();
  await checkSecondPage(dialog);
  const copy = await inspectCopy(await save(page, button(dialog, 'Download compressed PDF')));
  expect(copy.height).toBe(1800);
  const contrast = await page.evaluate(async encoded => {
    const jpeg = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
    const context = new OffscreenCanvas(image.width, 70).getContext('2d');
    context.drawImage(image, 0, 0);
    const row = context.getImageData(0, Math.floor(image.height * 53.5 / 2200), image.width, 1).data;
    const level = x => row[4 * Math.floor(x * image.width / 1700) + 1];
    const gaps = [];
    for (let x = 100; x < 1560; x += 23) {
      gaps.push(level(x + 5.5) - Math.max(level(x + 1.5), level(x + 9.5)));
    }
    image.close();
    return gaps.reduce((sum, delta) => sum + delta, 0) / gaps.length;
  }, copy.bytes.toString('base64'));
  expect(contrast).toBeGreaterThan(32);
  expect(requests).toEqual([]);
});

test('checks the JPEGli candidate against a native fallback under the same upload cap', async ({ page, baseURL }) => {
  test.slow();
  const requests = unexpectedPdfRequests(page, baseURL);
  const scan = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1700;
    canvas.height = 2200;
    const c = canvas.getContext('2d', { alpha: false });
    c.fillStyle = '#f8f8f8';
    c.fillRect(0, 0, 1700, 2200);
    c.fillStyle = '#222';
    for (let x = 40; x < 1650; x += 19) c.fillRect(x, 50, 1, 390);
    c.font = '15px sans-serif';
    for (let y = 518; y < 2150; y += 25) {
      c.fillText('I0-1l | Calibration 0.012 ± 0.005 mm   08/09   Lot B8-03. '.repeat(5), 72, y);
    }
    return canvas.toDataURL('image/jpeg', .98);
  });
  const input = await packet('Calibration', scan);
  const codec = /\/jpegli(?:-[\w-]+)?\.wasm(?:\?.*)?$/u;
  let loaded = false, blocked = false;
  page.on('response', response => { if (codec.test(response.url()) && response.ok()) loaded = true; });
  async function run() {
    await page.goto(toolHref('compress-pdf', 'en'));
    const dialog = await choose(page, 'Choose PDF', upload('calibration.pdf', input));
    await preset(dialog, 'Smaller').check();
    await dialog.getByLabel('Maximum file size (optional)').fill('320');
    await button(dialog, 'Prepare preview').click();
    await checkSecondPage(dialog);
    const pdf = await save(page, button(dialog, 'Download compressed PDF'));
    expect(pdf.length).toBeLessThanOrEqual(320_000);
    return inspectCopy(pdf);
  }
  const enhanced = await run();
  expect(loaded).toBe(true);
  await page.route(codec, route => { blocked = true; return route.abort(); });
  const native = await run();
  expect(blocked).toBe(true);
  expect(enhanced.height).toBeGreaterThanOrEqual(native.height);
  if (enhanced.height === native.height) expect(enhanced.bytes.length).toBeLessThanOrEqual(native.bytes.length);
  expect(requests).toEqual([]);
});

for (const target of [false, true]) {
  test('checks page two and recovers a readable scan after ' + (target ? 'a tight size limit' : 'manual 600px reduction'), async ({ page, baseURL }) => {
    test.slow();
    const requests = unexpectedPdfRequests(page, baseURL);
    const original = await packet('Lab copy', await scannedSheet(page));
    await page.goto(toolHref('compress-pdf', 'en'));
    const dialog = await choose(page, 'Choose PDF', upload('checkout.pdf', original));
    const limit = dialog.getByLabel('Maximum file size (optional)');
    const prepare = button(dialog, 'Prepare preview');
    const download = button(dialog, 'Download compressed PDF');
    const warning = dialog.locator('.compression-detail-risk');
    if (target) {
      await expect(preset(dialog, 'Balanced')).toBeChecked();
      await limit.fill('1');
      await expect(dialog.getByLabel('File size unit')).toHaveValue('KB');
    } else await compressFinePrint(dialog);
    await prepare.click();
    await checkSecondPage(dialog);
    await expect(warning).toBeFocused();
    await expect(warning).toContainText('Check fine details');
    await expect(warning).toContainText('Page 2');
    await expect(warning).toContainText('2,200 → 600 px');
    await expect(warning).toContainText('JPEG 40%');
    if (target) await expect(dialog.locator('[data-over-limit=true]')).toBeVisible();
    await button(dialog, 'Zoom detail').click();
    await expect(dialog.locator('.delivery-preview.detail img').first()).toBeVisible();
    const reducedPdf = await save(page, download);
    const reduced = await inspectCopy(reducedPdf);
    expect(reduced.height).toBe(600);

    // Recovery should immediately prepare a new copy from the source document.
    await button(dialog, target ? 'Try higher quality without the size limit' : 'Try higher quality').click();
    await expect(preset(dialog, 'High quality')).toBeChecked();
    await expect(limit).toHaveValue('');
    await expect(warning).toHaveCount(0);
    await expect(dialog.locator('[data-over-limit=true]')).toHaveCount(0);
    await checkSecondPage(dialog);
    const recovered = await inspectCopy(await save(page, download));
    expect(recovered.height).toBeGreaterThan(reduced.height);
    expect(recovered.bytes.length).toBeGreaterThan(reduced.bytes.length);

    await button(dialog, 'Undo').click();
    await expect(warning).toBeFocused();
    await expect(limit).toHaveValue(target ? '1' : '');
    await expect(warning).toContainText('JPEG 40%');
    await checkSecondPage(dialog);
    expect((await save(page, download)).equals(reducedPdf)).toBe(true);

    if (!target) {
      await preset(dialog, 'Preserve images').check();
      await prepare.click();
      const kept = await inspectCopy(await save(page, download));
      await expect(warning).toHaveCount(0);
      expect(kept.height).toBe(scanHeight);
      expect(kept.bytes.equals((await inspectCopy(original)).bytes)).toBe(true);
    }
    expect(requests).toEqual([]);
  });
}

test.describe('phone compression', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('offers advice above 10 MB without blocking a larger file or its download', async ({ page }) => {
    test.slow();
    // A ruled sheet stored as uncompressed RGB is genuinely larger than 10 MB.
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([612, 792]);
    const { context } = pdf;
    const stride = 1700 * 3;
    const paper = new Uint8Array(stride * scanHeight).fill(246);
    for (let y = 90; y < scanHeight - 90; y += 56) paper.fill(140, stride * y, stride * (y + 2));
    const image = context.register(context.stream(paper, {
      Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', Width: 1700, Height: scanHeight, BitsPerComponent: 8,
    }));
    sheet.node.Resources().set(PDFName.of('XObject'), context.obj({ Scan: image }));
    sheet.node.addContentStream(context.register(context.flateStream('q 612 0 0 792 0 0 cm /Scan Do Q')));
    const source = await pdf.save();
    expect(source.length).toBeGreaterThan(10_000_000);
    await page.goto(toolHref('compress-pdf', 'en'));
    const dialog = await choose(page, 'Choose PDF', upload('ledger.pdf', source));
    const tip = dialog.locator('.compression-phone-tip');
    await expect(tip).toContainText('For large scans, split the PDF into smaller parts or use a computer.');
    await checkFit(page, tip);
    await compressFinePrint(dialog);
    await button(dialog, 'Prepare preview').click();
    const warning = dialog.locator('.compression-detail-risk');
    await expect(warning).toBeFocused({ timeout: 30_000 });
    await checkFit(page, warning);
    const copy = await save(page, button(dialog, 'Download compressed PDF'));
    expect(copy.length).toBeLessThan(source.length);
    expect((await PDFDocument.load(copy)).getPageCount()).toBe(1);
  });

  test('flags only the two scan rows, keeps ZIP available and updates the total after removal', async ({ page, baseURL }) => {
    test.slow();
    const requests = unexpectedPdfRequests(page, baseURL);
    const scan = await scannedSheet(page);
    await page.goto(toolHref('batch-compress-pdf', 'en'));
    const tip = 'On a phone, start with one PDF under 10 MB. High-resolution scans need more memory.';
    await expect(page.locator('.compression-phone-tip')).toContainText(tip);
    const dialog = await choose(page, 'Choose PDFs', [
      upload('north.pdf', await packet('North lab', scan)),
      upload('summary.pdf', await packet('Text-only index')),
      upload('south.pdf', await packet('South lab', scan)),
    ]);
    await expect(dialog.locator('.compression-phone-tip')).toContainText(tip);
    await compressFinePrint(dialog);
    await button(dialog, 'Compress 3 PDFs').click();
    const total = dialog.locator('.compression-risk-total');
    const zip = button(dialog, 'Download ZIP');
    await expect(total).toContainText('Check fine details in 2 files', { timeout: 30_000 });
    await expect(dialog.locator('.batch-file .compression-detail-risk')).toHaveCount(2);
    for (const file of ['north', 'south']) {
      const row = dialog.locator('.batch-file').filter({ hasText: file + '.pdf' });
      await expect(row.locator('.compression-detail-risk')).toContainText('Page 2');
      await expect(button(row, 'Download compressed ' + file + '.pdf')).toBeEnabled();
    }
    await expect(dialog.locator('.batch-file').filter({ hasText: 'summary.pdf' }).locator('.compression-detail-risk')).toHaveCount(0);
    await checkFit(page, dialog.locator('.compression-phone-tip, .batch-file, .compression-detail-risk, .compression-risk-total, .batch-footer'));
    await button(dialog, 'Compare north.pdf').click();
    await checkSecondPage(dialog);
    await expect(dialog.locator('.delivery-comparison')).toBeFocused();
    await expect(dialog.locator('.batch-comparison .compression-detail-risk')).toContainText('2,200 → 600 px');
    const archive = new ZipReader(new Uint8ArrayReader(await save(page, zip)), { useWebWorkers: false });
    try {
      const entries = await archive.getEntries();
      expect(entries).toHaveLength(3);
      for (const file of ['north', 'south']) {
        const entry = entries.find(entry => entry.filename === file + '.compressed.pdf');
        expect(entry).toBeDefined();
        const scan = await inspectCopy(await entry.getData(new Uint8ArrayWriter()));
        expect(scan.height).toBe(600);
      }
    } finally { await archive.close(); }
    await button(dialog, 'Remove north.pdf').click();
    await expect(total).toContainText('south.pdf');
    await button(dialog, 'Remove south.pdf').click();
    await expect(total).toHaveCount(0);
    await expect(zip).toBeEnabled();
    expect(requests).toEqual([]);
  });

  for (const [locale, label, copy] of [
    ['zh', '选择 PDF', /手机.*10 MB.*高分辨率.*内存/u],
    ['de', 'PDF auswählen', /(?:Smartphone|Handy).*10 MB.*Speicher/iu],
  ]) {
    test('shows local advice before and after choosing a PDF in ' + locale, async ({ page }) => {
      await page.goto(toolHref('compress-pdf', locale));
      const tip = page.locator('.compression-phone-tip');
      await expect(tip).toContainText(copy);
      await checkFit(page, tip);
      const dialog = await choose(page, label, upload('notes.pdf', await packet('Text only')));
      const advice = dialog.locator('.compression-phone-tip');
      await expect(advice).toContainText(copy);
      await checkFit(page, advice);
    });
  }
});
