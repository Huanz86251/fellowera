import { guardLocalConversions } from './converter-requests.js';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Document, ExternalHyperlink, Packer, Paragraph, TextRun } from 'docx';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { utils, write } from 'xlsx';
import { packPresentation } from '../../src/diagram/presentation-package.js';
import { officeRoot } from '../../src/app/office/runtime.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const runtime = url => url.pathname.startsWith(officeRoot);
const officeMime = 'application/vnd.openxmlformats-officedocument.';

async function report() {
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun({ text: 'Orchard survey', bold: true })] }),
    new Paragraph({ children: [new ExternalHyperlink({ link: 'https://example.invalid/field-notes',
      children: [new TextRun('Field notes')] })] }),
    new Paragraph({ text: 'Survey week 12', pageBreakBefore: true }),
  ] }] });
  return { name: 'private-field-study.docx', mimeType: officeMime + 'wordprocessingml.document', buffer: await Packer.toBuffer(doc) };
}

function budget() {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ['Garden budget', 'Amount'], ['Tree guards', 60], ['Garden ties', 37.5],
    ['Total', { t: 'n', f: 'SUM(B2:B3)', v: 97.5, z: '0.00' }],
  ]);
  sheet['!cols'] = [{ wch: 24 }, { wch: 13 }];
  utils.book_append_sheet(book, sheet, 'Garden');
  return { name: 'private-garden.xlsx', mimeType: officeMime + 'spreadsheetml.sheet', buffer: write(book, { type: 'buffer', bookType: 'xlsx' }) };
}

async function briefing() {
  const slides = ['Field briefing', 'Next visit'].map(name => ({
    name, images: [], links: [],
    objects: `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="520000" y="420000"/><a:ext cx="6800000" cy="1200000"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3200"/><a:t>${name}</a:t></a:r></a:p></p:txBody></p:sp>`,
  }));
  const deck = await packPresentation({ title: 'Briefing', width: 12192000, height: 6858000, slides, images: [] },
    AbortSignal.timeout(5000));
  return { name: 'private-briefing.pptx', mimeType: officeMime + 'presentationml.presentation', buffer: Buffer.from(await deck.arrayBuffer()) };
}

async function openOffice(page, baseURL) {
  const downloads = [];
  const monitor = await guardLocalConversions(page, baseURL, /private-|Orchard|Garden/, url => {
    if (runtime(url)) downloads.push(url.pathname);
  });
  await page.goto('/office-to-pdf-en.html');
  const pane = page.locator('.pdf-converter');
  await expect(button(pane, 'Choose an Office file')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveCount(0);
  return { pane, downloads, unexpected: monitor() };
}

async function choose(page, pane, file) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(pane, 'Choose an Office file').click()]);
  await picker.setFiles(file);
}

async function downloadPdf(page, pane, name, archivePath) {
  const save = button(pane, archivePath ? 'Download PDF/A-2b' : 'Download PDF');
  await expect(save.or(pane.getByRole('alert'))).toBeVisible({ timeout: 120_000 });
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(pane.getByRole('link', { name: 'Preview PDF' })).toHaveAttribute('href', /^blob:/);
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(download.suggestedFilename()).toBe(name);
  if (archivePath) await download.saveAs(archivePath);
  const task = getDocument({ data: new Uint8Array(await readFile(await download.path())) });
  try {
    const pdf = await task.promise;
    if (archivePath) {
      const { metadata } = await pdf.getMetadata();
      expect(metadata.get('pdfaid:part')).toBe('2');
      expect(metadata.get('pdfaid:conformance')).toBe('B');
    }
    const text = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const content = await (await pdf.getPage(index)).getTextContent();
      text.push(content.items.map(item => item.str).join(' ').replace(/\s+/g, ' '));
    }
    return text;
  } finally { await task.destroy(); }
}

test('loads LibreOffice only on conversion and preserves searchable DOCX page breaks', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await report());
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-field-study.pdf');
  expect(pages).toEqual([expect.stringContaining('Orchard survey'), expect.stringContaining('Survey week 12')]);
  expect(downloads.length).toBeGreaterThan(0);
  expect(unexpected).toEqual([]);
  await button(pane, 'Remove file').click();
  await expect(button(pane, 'Choose an Office file')).toBeVisible();
  await expect(button(pane, 'Download PDF')).toHaveCount(0);
});

test('a workbook dropped on a phone prints its total locally', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  await page.setViewportSize({ width: 360, height: 800 });
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  const file = budget();
  await pane.evaluate((node, { name, mimeType, bytes }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, { name: file.name, mimeType: file.mimeType, bytes: [...file.buffer] });
  await expect(pane).toContainText(file.name);
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-garden.pdf');
  expect(pages).toHaveLength(1);
  expect(pages[0]).toContain('Garden budget');
  expect(pages[0]).toMatch(/Total\s+97[.,]50/);
  expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(unexpected).toEqual([]);
});

test('preserves PPTX slide order and text in the downloaded PDF', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await briefing());
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-briefing.pdf');
  expect(pages).toEqual([expect.stringContaining('Field briefing'), expect.stringContaining('Next visit')]);
  expect(unexpected).toEqual([]);
});

test('exports a searchable multilingual Office archive and clears it when switching format', async ({ page, baseURL }, evidence) => {
  test.setTimeout(145_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  const phrases = ['Garden glossary', 'Café, forêt, piñata', '春の庭に花が咲く', '봄 정원에 꽃이 핍니다', '春天的花园'];
  const children = phrases.map((text, index) => new Paragraph({
    children: [new TextRun({ text, font: index > 1 ? 'Noto Sans CJK SC' : 'Liberation Serif' })],
  }));
  const doc = new Document({ sections: [{ children }] });
  await choose(page, pane, { name: 'private-glossary.docx', mimeType: officeMime + 'wordprocessingml.document',
    buffer: await Packer.toBuffer(doc) });
  await button(pane, 'PDF/A-2b').click();
  expect(downloads).toEqual([]);
  await button(pane, 'Create PDF/A-2b').click();
  const pages = await downloadPdf(page, pane, 'private-glossary-pdfa-2b.pdf', evidence.outputPath('glossary.pdf'));
  expect(pages).toHaveLength(1);
  for (const text of phrases) expect(pages[0]).toContain(text);
  await button(pane, 'PDF').click();
  await expect(button(pane, 'Download PDF/A-2b')).toHaveCount(0);
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  expect(unexpected).toEqual([]);
});

test('rejects invalid files before downloading the engine and allows cancellation', async ({ page, baseURL }) => {
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, { name: 'old.doc', mimeType: 'application/msword', buffer: Buffer.from('unsupported') });
  await expect(pane.getByRole('alert')).toContainText('Choose one DOCX, XLSX or PPTX file.');
  await choose(page, pane, { ...budget(), name: 'wrong.docx' });
  await button(pane, 'Convert to PDF').click();
  await expect(pane.getByRole('alert')).toContainText('could not be converted');
  expect(downloads).toEqual([]);
  await button(pane, 'Remove file').click();
  await choose(page, pane, await report());
  const downloading = page.waitForRequest(request => runtime(new URL(request.url())));
  await button(pane, 'Convert to PDF').click();
  await downloading;
  await button(pane, 'Cancel').click();
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(pane.getByRole('progressbar')).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test('keeps one readable download meter while Office assets are pending and resets it on cancel', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const { pane, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await report());
  const held = new Set();
  const release = Promise.withResolvers();
  const origin = new URL(baseURL).origin;
  // Stall only same-origin runtime GETs. Anything else still goes through the privacy guard.
  await page.route(url => url.origin === origin && !url.search &&
    (runtime(url) || url.pathname.startsWith('/engines/pdf-edit/')), async route => {
    const request = route.request();
    if (request.method() !== 'GET' || request.postData() || /private-|Orchard|Garden/.test(request.url())) return route.fallback();
    held.add(new URL(request.url()).pathname.split('/').pop());
    await release.promise;
    await route.abort();
  });
  try {
    const changes = await pane.evaluateHandle(root => {
      const labels = [];
      const observer = new MutationObserver(() => {
        const text = root.querySelector('.download-file')?.textContent;
        if (text && text !== labels.at(-1)?.text) labels.push({ text, time: performance.now() });
      });
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      return { labels, observer };
    });
    await button(pane, 'Convert to PDF').click();
    const meter = pane.getByRole('progressbar');
    const name = pane.locator('.download-file');
    await expect.poll(() => held.size).toBeGreaterThan(1);
    await expect(meter).toHaveCount(1);
    await expect(name).toBeVisible();
    await expect(pane.locator('.download-bytes')).toHaveText(/^0 MB \/ \d+(?:\.\d+)? MB$/);
    await expect(meter).toHaveAttribute('aria-valuetext', /Elapsed [1-9]/);
    await expect(pane.getByText(/^Elapsed [2-9]/)).toBeVisible();
    const labels = await changes.evaluate(({ labels, observer }) => { observer.disconnect(); return labels; });
    expect(labels.length).toBeGreaterThan(0);
    for (const [index, { text, time }] of labels.entries()) {
      expect([...held].some(file => text.includes(file)), text).toBe(true);
      if (index) expect(time - labels[index - 1].time).toBeGreaterThanOrEqual(1900);
    }
    expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await button(pane, 'Cancel').click();
    await expect(meter).toHaveCount(0);
    await expect(name).toHaveCount(0);
    await expect(button(pane, 'Convert to PDF')).toBeEnabled();
    expect(unexpected).toEqual([]);
  } finally { release.resolve(); }
});
