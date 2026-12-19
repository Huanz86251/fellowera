import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { cjkPdf } from '../pdf-fixture.mjs';
import { revisionFixture } from '../pdf-revision-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (view, name) => view.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function openComparison(page, earlier, revised, { compact = false } = {}) {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles(earlier);
  const launch = await readerPdfTool(page, 'Compare PDF versions');
  await launch.click();
  const dialog = page.getByRole('dialog', { name: 'Compare PDF versions' });
  await dialog.getByRole('region', { name: 'Revised', exact: true }).locator('input[type=file]').setInputFiles(revised);
  return dialog;
}

async function downloadReport(page, dialog, testInfo, name) {
  const completed = page.waitForEvent('download', { timeout: 25_000 });
  await button(dialog, 'Download report PDF').click();
  const download = await completed;
  expect(download.suggestedFilename()).toBe('PDF-comparison-report.pdf');
  const bytes = await readFile(await download.path());
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath(name), bytes);
  await expect.poll(() => page.workers().some((worker) => /\/revision-report\.worker(?:-[^/]+)?\.js(?:\?.*)?$/.test(worker.url()))).toBe(false);
  return PDFDocument.load(bytes, { updateMetadata: false });
}

function imageCount(document) {
  return document.getPages().reduce((count, page) => {
    const objects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    return count + (objects?.keys().length ?? 0);
  }, 0);
}

test('downloads page evidence and internal index links without uploading either input', async ({ page }, evidence) => {
  const dialog = await openComparison(page,
    file('service-earlier.pdf', await revisionFixture(false)),
    file('service-revised.pdf', await revisionFixture(true)));
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByText('5 pages with changes', { exact: true })).toBeVisible();
  await button(dialog, 'Export report').click();
  const report = await downloadReport(page, dialog, evidence, 'comparison-with-images.pdf');
  expect(report.getTitle()).toBe('PDF comparison report');
  expect(report.getPageCount()).toBeGreaterThanOrEqual(3);
  expect(imageCount(report)).toBe(5);
  expect(report.catalog.lookup(PDFName.of('Outlines'), PDFDict).get(PDFName.of('Count')).asNumber()).toBe(7);
  expect(report.getPage(0).node.Annots().size()).toBe(5);
  expect(unexpected).toEqual([]);
});

test('keeps the CJK text filter and retries a cancelled report export on a narrow screen', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openComparison(page,
    file('巡检初稿.pdf', await cjkPdf('交付状态：等待审核')),
    file('巡检修订.pdf', await cjkPdf('交付状态：完成验收')), { compact: true });
  await dialog.getByLabel('Include images and layout', { exact: true }).uncheck();
  await button(dialog, 'Compare versions').click();
  await dialog.getByLabel('Filter by change type', { exact: true }).selectOption('text');
  await dialog.getByLabel('Find page or changed text').fill('验收');
  await expect(dialog.locator('ins')).toContainText('验收');
  await button(dialog, 'Export report').click();
  await dialog.getByLabel('Report scope').selectOption('filtered');
  await dialog.getByLabel('Include page images').uncheck();
  const worker = /\/revision-report\.worker(?:-[^/]+)?\.js(?:\?.*)?$/;
  let release;
  const suspended = new Promise((done) => { release = done; });
  await page.route(worker, async (route) => { await suspended; await route.continue().catch(() => {}); });
  try {
    await button(dialog, 'Download report PDF').click();
    await expect(button(dialog, 'Cancel export')).toBeVisible();
    await button(dialog, 'Cancel export').click();
    await expect(button(dialog, 'Download report PDF')).toBeEnabled();
  } finally {
    release();
    await page.unroute(worker);
  }
  const report = await downloadReport(page, dialog, evidence, 'comparison-cjk-filter.pdf');
  expect(report.getPageCount()).toBe(2);
  expect(report.getPage(0).node.Annots().size()).toBe(1);
  expect(imageCount(report)).toBe(0);
  await expect(dialog.getByLabel('Find page or changed text')).toHaveValue('验收');
});

test('exports only page findings when an input restricts content extraction', async ({ page }, evidence) => {
  const dialog = await openComparison(page,
    file('service-earlier.pdf', await revisionFixture(false)),
    file('restricted.pdf', await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url))));
  await dialog.getByLabel('PDF password').fill('synthetic-fixture-reader');
  await button(dialog, 'Unlock').click();
  await expect(dialog.getByText(/One PDF restricts text extraction/)).toBeVisible();
  await expect(dialog.getByLabel('Compare wording')).toHaveCount(0);
  await expect(dialog.getByLabel('Scan recognition')).toHaveCount(0);
  await button(dialog, 'Compare versions').click();
  await button(dialog, 'Export report').click();
  await expect(dialog.getByText(/Source extraction is restricted/)).toBeVisible();
  await expect(dialog.getByLabel('Include page images')).toHaveCount(0);
  const report = await downloadReport(page, dialog, evidence, 'comparison-restricted.pdf');
  expect(report.getPageCount()).toBeGreaterThan(1);
  expect(imageCount(report)).toBe(0);
});

const reportCases = [
  {
    locale: 'de', language: 'German', tools: 'PDF-Werkzeuge suchen', finder: 'Ein PDF-Werkzeug finden',
    compare: 'PDF-Versionen vergleichen', revised: 'Überarbeitete Version', run: 'Versionen vergleichen',
    export: 'Bericht exportieren', download: 'Bericht als PDF herunterladen',
    filename: 'PDF-Vergleichsbericht.pdf', title: 'PDF-Vergleichsbericht',
    outline: ['Vergleich im Überblick', 'Ergebnisverzeichnis'], labels: ['Berichtsumfang', 'Verglichene Seiten'],
  },
  {
    locale: 'pt-br', language: 'Brazilian Portuguese', tools: 'Pesquisar ferramentas de PDF', finder: 'Buscar uma ferramenta PDF',
    compare: 'Comparar versões do PDF', revised: 'Versão revisada', run: 'Comparar versões',
    export: 'Exportar relatório', download: 'Baixar relatório em PDF',
    filename: 'Relatório-de-comparação-de-PDFs.pdf', title: 'Relatório de comparação de PDFs',
    outline: ['Visão geral da comparação', 'Índice de resultados'], labels: ['Escopo do relatório', 'Páginas comparadas'],
  },
  {
    locale: 'ar', language: 'Arabic', tools: 'البحث عن أدوات PDF', finder: 'العثور على أداة PDF',
    compare: 'مقارنة إصدارات PDF', revised: 'الإصدار المعدّل', run: 'مقارنة الإصدارين',
    export: 'تصدير التقرير', download: 'تنزيل تقرير PDF',
    filename: 'تقرير-مقارنة-PDF.pdf', title: 'تقرير مقارنة ملفات PDF',
    outline: ['نظرة عامة على المقارنة', 'فهرس الاختلافات'], labels: ['نطاق التقرير', 'الصفحات التي قورنت'],
    details: 'تفاصيل الاختلافات',
  },
  {
    locale: 'ja', language: 'Japanese', tools: 'PDF ツールを探す', finder: 'PDF ツールを探す',
    compare: 'PDF の版を比較', revised: '変更後の版', run: 'バージョンを比較',
    export: 'レポートを出力', download: 'PDF レポートをダウンロード',
    filename: 'PDF-バージョン比較レポート.pdf', title: 'PDF 比較レポート',
    outline: ['比較の概要', '相違点の一覧'], labels: ['レポートの範囲', '比較したページ'],
    details: '相違点の詳細',
  },
];

// Font runs can split a word or insert direction markers without changing the text.
const compactText = text => text.normalize('NFKC').replace(/[\s\u200e\u200f\u2066-\u2069]/gu, '');

async function checkRenderedReport(doc, summaryPage, summary, copy, evidence) {
  const detailPage = await doc.getPage(2);
  const detail = compactText((await detailPage.getTextContent()).items.map(item => item.str).join(''));
  for (const phrase of [copy.details, '22 November', '3 December']) expect(detail).toContain(compactText(phrase));
  for (const text of [summary, detail]) {
    expect(text).not.toMatch(/\[U\+[0-9A-F]+\]|\uFFFD/iu);
  }
  const viewport = summaryPage.getViewport({ scale: 1 });
  const surface = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    await summaryPage.render({ canvas: surface.canvas, viewport }).promise;
    // Check the title band alone, excluding the green rule, the source names and page images.
    const { data } = surface.context.getImageData(0, 54, surface.canvas.width, 30);
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 1] < 150 && data[i + 3] > 128) ink++;
    expect(ink).toBeGreaterThan(150);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('comparison-' + copy.locale + '.png'), surface.canvas.toBuffer('image/png'));
    }
  } finally {
    doc.canvasFactory.destroy(surface);
  }
}

for (const copy of reportCases) {
  test(`carries the ${copy.language} comparison language into the downloaded report and keeps the original filenames`, async ({ page }, evidence) => {
    await page.goto('./?lang=' + copy.locale);
    await page.locator('input[type=file]').first().setInputFiles(file('Harbour draft.pdf', await revisionFixture(false)));
    await button(page, copy.tools).click();
    const finder = page.getByRole('dialog', { name: copy.finder, exact: true });
    await finder.getByRole('combobox').fill(copy.compare);
    await finder.getByRole('option').filter({ hasText: copy.compare }).first().click();
    const dialog = page.getByRole('dialog', { name: copy.compare, exact: true });
    await dialog.getByRole('region', { name: copy.revised, exact: true }).locator('input[type=file]')
      .setInputFiles(file('Harbour final.pdf', await revisionFixture(true)));
    await button(dialog, copy.run).click();
    await button(dialog, copy.export).click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 25_000 }), button(dialog, copy.download).click(),
    ]);
    expect(download.suggestedFilename()).toBe(copy.filename);
    const bytes = await readFile(await download.path());
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(`comparison-${copy.locale}.pdf`), bytes);
    const report = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(report.getTitle()).toBe(copy.title);
    expect(report.getCreator()).toBe('FellowEra');
    expect(report.getPage(0).node.Annots().size()).toBe(5);
    const reading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
    try {
      const doc = await reading.promise;
      const outline = await doc.getOutline();
      expect(outline.slice(0, 2).map(row => row.title)).toEqual(copy.outline);
      const summaryPage = await doc.getPage(1);
      const summary = (await summaryPage.getTextContent()).items.map(item => item.str).join(' ');
      const expected = ['Harbour draft.pdf', 'Harbour final.pdf', ...copy.labels];
      if (copy.locale === 'ar') expected.push('1-5', '1-6');
      if (copy.details) {
        for (const phrase of expected) expect(compactText(summary)).toContain(compactText(phrase));
        await checkRenderedReport(doc, summaryPage, compactText(summary), copy, evidence);
      } else {
        for (const phrase of expected) expect(summary).toContain(phrase);
      }
    } finally {
      await reading.destroy();
    }
  });
}
