import { documentStorage } from './document-storage.js';
import { regionalCalendarWorkbook } from '../worksheet-calendar-fixture.mjs';
import { expect, test } from '@playwright/test';
import { BlobReader, BlobWriter, TextWriter, ZipReader } from '@zip.js/zip.js';
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { PDFDocument, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { utils as workbookUtils, write as writeWorkbook } from 'xlsx';
import { boxItem, buildFlow, diagramDefaults, edgeItem, edgePath, maxDiagramObjects, parseDiagram, shapeMap, throughPort } from '../../src/diagram/model.js';
import { dimensionEnds } from '../../src/diagram/dimensions.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { projectPages } from '../../src/diagram/pages.js';
import { imageCropForFrame, imageCropFromPixels, imageCropPixels } from '../../src/diagram/image-crop.js';
import { readSvgPath } from '../../src/diagram/svg-path.js';
import { shapeGeometry } from '../../src/diagram/catalog.js';
import { fitImportedContour } from '../../src/diagram/imported-geometry.js';
import { replacementFixture } from '../diagram-replace-fixture.mjs';
import { drawingFormatFixture } from '../diagram-format-fixture.mjs';
import { measurementCsv, preciseMeasurements, wideMeasurementsCsv, logarithmicMeasurementsCsv, panelMeasurementsCsv, panelPlotMapping, categoryColumnCsv } from '../diagram-plot-fixture.mjs';
import { imageOnlySvg, pipelineSvg, rasterSampleSvg, referencedSvg } from '../diagram-svg-fixture.mjs';
import { planGraphmlDrawing } from '../../src/diagram/graphml-drawing.js';
import { invalidD2, layeredLedgerD2, ledgerD2, sequenceD2 } from '../diagram-d2-fixture.mjs';
import { brokenSql, ledgerSql, pgDumpSql } from '../diagram-postgres-fixture.mjs';
import { readDrawioFile } from '../../src/diagram/drawio-file.js';
import { segmentCrossesBox } from '../../src/diagram/routing.js';
import { brokenDbml, ledgerDbml } from '../diagram-dbml-fixture.mjs';
import { databaseRelationText } from '../../src/diagram/database-links.js';
import { invoiceEr } from '../diagram-er-fixture.mjs';
import { archiveSequence, boxedMermaidSequence, reviewSequence, typedMermaidSequence } from '../diagram-sequence-fixture.mjs';
import { boxedPlantUmlSequence, lifecyclePlantUml, typedPlantUmlSequence } from '../diagram-plantuml-fixture.mjs';
import { malformedDot, workflowDot } from '../diagram-graphviz-fixture.mjs';
import { legacyGraphml } from '../diagram-graphml-fixture.mjs';
import { excalidrawPng, excalidrawScene, excalidrawSvg } from '../diagram-excalidraw-fixture.mjs';
import { noteAfterReview, researchOutline } from '../diagram-outline-fixture.mjs';
import { approvalMindMap, archiveNote } from '../diagram-mm-fixture.mjs';
import { compatibilityXmind, legacyXmind, xmindArchive, xmindReview, xmindSheets } from '../diagram-xmind-fixture.mjs';
import { largeOpml, opmlReview, opmlSourceNote } from '../diagram-opml-fixture.mjs';
import { tldrawFixture } from '../diagram-tldraw-fixture.mjs';
import { visioFixture } from '../diagram-visio-fixture.mjs';
import { drawioBorderlessStations, drawioCaptionSource, drawioDirectionPaths, drawioDirections, drawioPacket, drawioPng, drawioSubmission, editableDrawioSvg } from '../diagram-drawio-fixture.mjs';
import { approvalBpmn } from '../diagram-bpmn-fixture.mjs';
import { plateDxf, visibilityDxf } from '../diagram-dxf-fixture.mjs';
import { printWorksheetTitle, savedPrintAreas, worksheetDeliveryFile, worksheetDeliveryRows, worksheetLongMemo, worksheetSavedPrintFile,
  worksheetMergedFile, worksheetMergeTitle, worksheetSlideRows, worksheetSlidesFile, worksheetTitle,
  worksheetStyledFile, worksheetFormatTitle, worksheetConditionalFile, worksheetDataBarFile, worksheetIconSetFile, worksheetRankedFile } from '../diagram-worksheet-export-fixture.mjs';
import { readRange } from '../../src/spreadsheet/cells.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const canvas = (page) => page.locator('.diagram-canvas');
const objects = (page, kind) => canvas(page).locator('g[data-figure-id][data-figure-kind="' + kind + '"]');
const dimensionsOnCanvas = (page) => canvas(page).locator('g[data-figure-id][data-dimension]');
const anglesOnCanvas = (page) => canvas(page).locator('g[data-figure-id][data-angle]');

async function open(page, lang = 'en') {
  await page.goto('./?lang=' + lang + '&tool=diagram');
  await button(page, lang === 'en' ? 'New drawing' : '新建绘图').click();
  await expect(canvas(page)).toBeVisible();
  const hint = button(page, lang === 'en' ? 'Dismiss gesture hint' : '关闭操作提示');
  if (await hint.isVisible()) await hint.click();
}

async function positions(page, points) {
  return canvas(page).evaluate((svg, data) => {
    const matrix = svg.getScreenCTM();
    return data.map(([x, y]) => [matrix.a * x + matrix.c * y + matrix.e, matrix.b * x + matrix.d * y + matrix.f]);
  }, points);
}

async function stroke(page, points, steps = 6) {
  const [start, ...rest] = await positions(page, points);
  await page.mouse.move(...start);
  await page.mouse.down();
  for (const [x, y] of rest) await page.mouse.move(x, y, { steps });
  await page.mouse.up();
}

async function download(page, name) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

async function dimensionDrawing(page, language = 'en') {
  const reference = boxItem(1, 'shape', 'rectangle', { x: 40, y: 120, width: 80, height: 48 }, diagramDefaults, 'A');
  const target = { ...reference, id: 2, x: 240, label: 'B' };
  const connector = { ...edgeItem(3, [[120, 144], [240, 144]], diagramDefaults, [], 0),
    from: throughPort(reference, 'right'), to: throughPort(target, 'left') };
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Dimension review', objects: [reference, target, connector],
    settings: { tool: 'select', hintDismissed: true } }], new Map());
  await page.goto('./?lang=' + language + '&tool=diagram');
  await page.getByLabel(language === 'zh' ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'Dimension review.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await fixture.arrayBuffer()),
  });
  await expect(objects(page, 'shape')).toHaveCount(2);
}

async function seriesDrawing(page, language = 'en') {
  const items = [40, 140, 290, 490].map((x, index) => boxItem(index + 1, 'shape', 'rectangle',
    { x, y: 150, width: 36, height: 36 }, diagramDefaults, 'ABCD'[index]));
  const file = await packDrawingFile('project', [{ kind: 'project', name: 'Dimension series', objects: items,
    settings: { tool: 'select', hintDismissed: true, view: { x: 0, y: 0, width: 580, height: 340 } } }], new Map());
  await page.goto('./?lang=' + language + '&tool=diagram');
  await page.getByLabel(language === 'zh' ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'Dimension series.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await file.arrayBuffer()),
  });
  await expect(objects(page, 'shape')).toHaveCount(4);
}

async function coordinateDrawing(page) {
  const objects = [
    boxItem(1, 'shape', 'ellipse', { x: 184, y: 108, width: 32, height: 24 }, diagramDefaults, 'West'),
    boxItem(2, 'shape', 'rectangle', { x: 290, y: 217, width: 60, height: 46 }, diagramDefaults, 'Datum'),
    boxItem(3, 'shape', 'rectangle', { x: 458, y: 330, width: 44, height: 60 }, diagramDefaults, 'East'),
  ];
  const source = await packDrawingFile('project', [{ kind: 'project', name: 'Offset review', objects,
    dimensionScale: { unit: 'mm', factor: .025, precision: 1 },
    settings: { tool: 'select', hintDismissed: true, view: { x: 0, y: 0, width: 720, height: 475 } } }], new Map());
  await page.goto('./?lang=en&tool=diagram');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Offset review.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await source.arrayBuffer()),
  });
}

async function angleDrawing(page, language = 'en') {
  const rays = [edgeItem(1, [[140, 220], [310, 220]], diagramDefaults, [], 0),
    edgeItem(2, [[140, 220], [260, 100]], diagramDefaults, [], 0)];
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Joint angle', objects: rays,
    settings: { tool: 'select', hintDismissed: true, view: { x: 0, y: 0, width: 460, height: 330 } } }], new Map());
  await page.goto('./?lang=' + language + '&tool=diagram');
  await page.getByLabel(language === 'zh' ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'Joint angle.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await fixture.arrayBuffer()),
  });
  await expect(objects(page, 'edge')).toHaveCount(2);
}

async function radialDrawing(page, language = 'en') {
  const circle = boxItem(1, 'shape', 'ellipse', { x: 132, y: 132, width: 100, height: 100 }, diagramDefaults);
  const arc = boxItem(2, 'shape', 'rectangle', { x: 360, y: 128, width: 90, height: 90 }, { ...diagramDefaults, fill: 'none' });
  arc.contours = [{ role: 'outline', commands: readSvgPath('M 100 100 A 100 100 0 0 0 0 0') }];
  const items = language === 'zh' ? [circle] : [circle, arc];
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Circle and arc', objects: items,
    settings: { tool: 'select', hintDismissed: true, view: { x: 0, y: 0, width: 520, height: 335 } } }], new Map());
  await page.goto('./?lang=' + language + '&tool=diagram');
  await page.getByLabel(language === 'zh' ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'Circle and arc.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await fixture.arrayBuffer()),
  });
  await expect(objects(page, 'shape')).toHaveCount(items.length);
}

test('measures a calibrated arc through resize and cut and exports the arc-length sign', async ({ page, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET'))
      outside.push(request.url());
  });
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="460">' +
    '<path d="M 300 200 A 100 100 0 1 1 200 100" fill="none" stroke="#285d74" stroke-width="4"/></svg>';
  await openPathSample(page, 'Swept arc.svg', source);
  const picker = page.getByLabel('Select an item');
  const dialog = page.getByRole('dialog', { name: 'Add dimension', exact: true });
  await picker.selectOption('1');
  await button(page, 'Add dimension').click();
  await button(dialog, 'Arc length').click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Arc length preview ⌒471.2 px');
  await dialog.getByText('Measure part of the arc', { exact: true }).click();
  await dialog.getByRole('spinbutton', { name: 'End (%)' }).fill('75');
  const first = dialog.getByRole('spinbutton', { name: 'Start (%)' });
  await first.fill('80');
  await expect(button(dialog, 'Apply')).toBeDisabled();
  await first.fill('25');
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Arc length preview ⌒235.6 px');
  await dialog.getByText('Calibrate this page', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('mm');
  await dialog.getByLabel('Known arc length (mm)').fill('120');
  await dialog.getByLabel('Decimal places').selectOption('0');
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Arc length preview ⌒120 mm');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('arc-length-review.png') });
  await button(dialog, 'Apply').click();
  const board = canvas(page);
  const reading = dimensionsOnCanvas(page).locator('text');
  await expect(reading).toHaveText('⌒120 mm');
  await picker.selectOption('1');
  await expect(board.locator('[data-object="1"][data-handle="resize"]')).toBeVisible();
  const [from, to] = await positions(page, [[300, 300], [340, 340]]);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 12 });
  await expect(reading).toHaveText('⌒144 mm');
  await page.mouse.up();

  await picker.selectOption('1');
  await button(page, 'Edit path').click();
  const tools = page.getByRole('group', { name: 'Path editing', exact: true });
  await button(tools, 'Cut path').click();
  const cut = page.getByRole('group', { name: 'Review path cut', exact: true });
  await cut.getByRole('combobox', { name: 'Cut location' }).selectOption({ label: 'Segment 1 midpoint' });
  await expect(reading).toHaveText('⌒24 mm');
  const draft = await download(page, 'Save editable file');
  const original = (await openDrawingFile(new File([draft.bytes], draft.name))).entries[0];
  expect(projectPages(original)[0].objects.filter(({ kind }) => kind === 'shape')).toHaveLength(1);
  await button(cut, 'Apply cut').click();
  await expect(reading).toHaveText('⌒24 mm');
  await button(tools, 'Done').click();
  await button(page, 'Undo drawing').click();
  await expect(reading).toHaveText('⌒144 mm');
  await button(page, 'Redo drawing').click();
  await expect(reading).toHaveText('⌒24 mm');
  const saved = await download(page, 'Save editable file');
  const received = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const working = projectPages(received)[0];
  expect(working.objects.filter(({ kind }) => kind === 'shape')).toHaveLength(2);
  expect(working.objects.find(({ dimension }) => dimension).dimension).toMatchObject({ kind: 'arc-length', source: 1, range: [.25, .75] });

  const files = new Map([['strata-diagram', saved.bytes]]);
  const exportDialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  for (const [format, command, extension] of [
    ['SVG', 'Download figure', 'svg'], ['PNG', 'Download figure', 'png'], ['PDF', 'Download figure', 'pdf'],
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'],
    ['Excalidraw', 'Download editable file', 'excalidraw'],
  ]) {
    await button(page, 'Export').click();
    await button(exportDialog, format).click();
    if (format === 'PDF') await exportDialog.getByLabel('Figure width').selectOption('85');
    const file = await download(page, command);
    expect(file.name.endsWith('.' + extension)).toBe(true);
    files.set(extension, file.bytes);
  }
  const svg = files.get('svg').toString();
  expect(svg).toContain('U+2300,U+2312');
  expect(svg).toContain('>⌒24 mm</text>');
  expect(files.get('png').subarray(1, 4).toString()).toBe('PNG');
  const task = getDocument({ data: new Uint8Array(files.get('pdf')) });
  try {
    const pdf = await task.promise;
    const text = await (await pdf.getPage(1)).getTextContent();
    expect(text.items.map(({ str }) => str).join(' ')).toContain('⌒24 mm');
  } finally { await task.destroy(); }
  const { parts: [slide] } = await presentationParts(files.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<a:t>⌒24 mm</a:t>');
  expect(slide).toContain('<a:cubicBezTo>');
  const reopened = (await readDrawioFile(new File([files.get('drawio')], 'Swept arc.drawio'), null, AbortSignal.timeout(6000))).project.pages[0];
  const dimension = reopened.objects.find(({ dimension }) => dimension?.kind === 'arc-length');
  expect(dimension.dimension.range).toEqual([.25, .75]);
  expect(reopened.objects.find(({ id }) => id === dimension.dimension.source).contours).toHaveLength(1);
  const xc = JSON.parse(files.get('excalidraw'));
  const mark = xc.elements.find(({ text }) => text === '⌒24 mm');
  expect(xc.elements.some(({ groupIds, points }) => groupIds.includes(mark.groupIds[0]) && points?.length > 10)).toBe(true);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, bytes] of files) await writeFile(evidence.outputPath('arc-length.' + extension), bytes);
    await page.screenshot({ path: evidence.outputPath('arc-length-canvas.png') });
  }
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(reading).toHaveText('⌒24 mm');
  expect(outside).toEqual([]);
});

test('chooses an arc-length span by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="340" height="260">' +
      '<path d="M 225 180 A 60 60 0 0 0 165 120" fill="none" stroke="#285d74" stroke-width="5"/></svg>';
    await openPathSample(page, '触屏圆弧.svg', source, true);
    const [curve] = await positions(page, [[207.42, 137.58]]);
    await page.touchscreen.tap(...curve);
    const action = button(page, '添加尺寸');
    await action.tap();
    const dialog = page.getByRole('dialog', { name: '添加尺寸', exact: true });
    const mode = button(dialog, '弧长');
    const target = await mode.boundingBox();
    expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44);
    await mode.tap();
    await expect(dialog.getByRole('img')).toHaveAccessibleName('弧长预览 ⌒94.2 px');
    await button(dialog, '外侧').tap();
    await dialog.getByText('测量一段圆弧', { exact: true }).tap();
    await dialog.getByRole('spinbutton', { name: '终点（%）' }).fill('50');
    await expect(dialog.getByRole('img')).toHaveAccessibleName('弧长预览 ⌒47.1 px');
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const apply = button(dialog, '应用');
    const point = await apply.evaluate((control) => {
      const { x, y, width, height } = control.getBoundingClientRect();
      const target = { x: x + width / 2, y: y + height / 2 };
      return { ...target, hit: control.contains(document.elementFromPoint(target.x, target.y)) };
    });
    expect(point.hit).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('arc-length-touch.png') });
    await page.touchscreen.tap(point.x, point.y);
    await expect(dimensionsOnCanvas(page).locator('text')).toHaveText('⌒47.1 px');
    await button(page, '编辑尺寸').tap();
    const edit = page.getByRole('dialog', { name: '编辑尺寸', exact: true });
    await expect(edit.getByRole('img')).toHaveAccessibleName('弧长预览 ⌒47.1 px');
    await button(edit, '取消').tap();
    await button(page, '撤销绘图').tap();
    await expect(dimensionsOnCanvas(page)).toHaveCount(0);
  } finally { await context.close(); }
});

test('offers arc length for a nearly closed sweep and diameter for a closed circular path', async ({ page }) => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="700" height="420">' +
    '<path d="M300 200 A100 100 0 1 1 299.9998476913 199.8254671634" fill="none" stroke="#285d74"/>' +
    '<path d="M620 200 A100 100 0 0 1 420 200 A100 100 0 0 1 620 200 Z" fill="none" stroke="#285d74"/></svg>';
  await openPathSample(page, 'Open and closed circles.svg', source);
  const picker = page.getByLabel('Select an item');
  const dialog = page.getByRole('dialog', { name: 'Add dimension', exact: true });
  await picker.selectOption('1');
  await button(page, 'Add dimension').click();
  await button(dialog, 'Arc length').click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Arc length preview ⌒628.1 px');
  await button(dialog, 'Cancel').click();
  await picker.selectOption('2');
  await button(page, 'Add dimension').click();
  await expect(button(dialog, 'Arc length')).toHaveCount(0);
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Circle dimension preview ⌀200 px');
});

test('measures a circle and arc, updates on resize, and downloads a selectable diameter sign', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET'))
      outside.push(request.url());
  });
  await radialDrawing(page);
  const picker = page.getByLabel('Select an item');
  const action = button(page, 'Add dimension');
  const dialog = page.getByRole('dialog', { name: 'Add dimension', exact: true });
  const readouts = dimensionsOnCanvas(page);
  const reading = (value) => readouts.getByText(value, { exact: true });
  await picker.selectOption('1');
  await action.click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Circle dimension preview ⌀100 px');
  await button(dialog, 'Linear').click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Dimension preview 100 px');
  await button(dialog, 'Diameter').click();
  await dialog.getByLabel('Leader direction (°)').fill('90');
  await dialog.getByText('Calibrate this page', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('mm');
  await dialog.getByLabel('Known diameter (mm)').fill('50');
  await dialog.getByLabel('Decimal places').selectOption('0');
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Circle dimension preview ⌀50 mm');
  await button(dialog, 'Apply').click();
  await expect(reading('⌀50 mm')).toBeVisible();
  await expect(button(page, 'Edit dimension')).toBeFocused();

  await picker.selectOption('2');
  await action.click();
  await expect(button(dialog, 'Radius')).toHaveAttribute('aria-pressed', 'true');
  await button(dialog, 'Inside').click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Arc dimension preview R45 mm');
  await button(dialog, 'Apply').click();
  await expect(reading('R45 mm')).toBeVisible();

  await picker.selectOption('1');
  const grip = canvas(page).locator('[data-object="1"][data-handle="resize"]');
  await expect(grip).toBeVisible();
  const [start, target] = await positions(page, [[232, 232], [255, 249]]);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...target, { steps: 8 });
  await expect(reading('⌀60 mm')).toBeVisible();
  await page.mouse.up();
  const [nextStart, nextTarget] = await positions(page, [[252, 252], [278, 242]]);
  await page.keyboard.down('Alt');
  await page.mouse.move(...nextStart);
  await page.mouse.down();
  await page.mouse.move(...nextTarget, { steps: 8 });
  await expect(reading('—')).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await button(page, 'Undo drawing').click();
  await expect(reading('⌀60 mm')).toBeVisible();

  const editable = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([editable.bytes], editable.name));
  const board = projectPages(entry)[0];
  expect(board.dimensionScale).toEqual({ unit: 'mm', factor: .5, precision: 0 });
  expect(board.objects.filter(({ dimension }) => dimension?.mode === 'radial').map(({ dimension }) =>
    [dimension.kind, dimension.source, dimension.placement])).toEqual([['diameter', 1, 'outside'], ['radius', 2, 'inside']]);
  const files = new Map([['strata-diagram', editable.bytes]]);
  const exports = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  for (const [format, command, extension] of [
    ['SVG', 'Download figure', 'svg'], ['PNG', 'Download figure', 'png'], ['PDF', 'Download figure', 'pdf'],
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'],
    ['Excalidraw', 'Download editable file', 'excalidraw'],
  ]) {
    await button(page, 'Export').click();
    await button(exports, format).click();
    const file = await download(page, command);
    expect(file.name.endsWith('.' + extension)).toBe(true);
    files.set(extension, file.bytes);
  }
  const svg = files.get('svg').toString();
  expect(svg).toContain('data:font/ttf;base64,');
  expect(svg).toContain('>⌀60 mm</text>');
  expect(files.get('png').subarray(1, 4).toString()).toBe('PNG');
  const loading = getDocument({ data: new Uint8Array(files.get('pdf')) });
  try {
    const pdf = await loading.promise;
    const contents = await (await pdf.getPage(1)).getTextContent();
    expect(contents.items.map(({ str }) => str).join(' ')).toContain('⌀60 mm');
    expect(contents.items.map(({ str }) => str).join(' ')).toContain('R45 mm');
  } finally { await loading.destroy(); }
  const { parts: [slide] } = await presentationParts(files.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<a:t>⌀60 mm</a:t>');
  expect(slide).toContain('<a:t>R45 mm</a:t>');
  const imported = await readDrawioFile(new File([files.get('drawio')], 'Circle and arc.drawio'), null, AbortSignal.timeout(5000));
  const items = imported.project.pages[0].objects;
  const marks = items.filter(({ dimension }) => dimension?.mode === 'radial');
  expect(marks).toHaveLength(2);
  expect(marks.every(({ dimension, label }) => !label && items.some(({ id, kind }) => id === dimension.source && kind === 'shape'))).toBe(true);
  const scene = JSON.parse(files.get('excalidraw'));
  const label = scene.elements.find(({ text }) => text === '⌀60 mm');
  expect(scene.elements.some(({ groupIds, type }) => type === 'line' && groupIds.includes(label.groupIds[0]))).toBe(true);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, bytes] of files) await writeFile(evidence.outputPath('radial.' + extension), bytes);
    await page.screenshot({ path: evidence.outputPath('radial-canvas.png') });
  }
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(reading('⌀60 mm')).toBeVisible();
  await expect(reading('R45 mm')).toBeVisible();
  expect(outside).toEqual([]);
});

test('adds and resizes a circle dimension by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await radialDrawing(page, 'zh');
    const [center] = await positions(page, [[182, 182]]);
    await page.touchscreen.tap(...center);
    const action = button(page, '添加尺寸');
    expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await action.tap();
    const dialog = page.getByRole('dialog', { name: '添加尺寸', exact: true });
    expect((await button(dialog, '半径').boundingBox()).width).toBeGreaterThanOrEqual(44);
    await button(dialog, '半径').tap();
    await button(dialog, '圆内').tap();
    await expect(dialog.getByRole('img')).toHaveAccessibleName('圆尺寸预览 R50 px');
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await button(dialog, '应用').boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('radial-touch.png') });
    await button(dialog, '应用').tap();
    const reading = dimensionsOnCanvas(page);
    await expect(reading.getByText('R50 px', { exact: true })).toBeVisible();
    const [shape, start, target] = await positions(page, [[168, 178], [232, 232], [256, 248]]);
    await page.touchscreen.tap(...shape);
    await expect(canvas(page).locator('[data-object="1"][data-handle="resize"]')).toBeVisible();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start[0], y: start[1] }] });
    for (const progress of [.25, .6, 1]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [{ x: start[0] + (target[0] - start[0]) * progress, y: start[1] + (target[1] - start[1]) * progress }] });
    await expect(reading.locator('text')).toHaveText(/^R[5-7]\d(?:\.\d)? px$/);
    await expect(reading.locator('text')).not.toHaveText('R50 px');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await button(page, '撤销绘图').tap();
    await expect(reading.getByText('R50 px', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('measures and updates a connected drawing angle and downloads the editable arc', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET'))
      outside.push(request.url());
  });
  await angleDrawing(page);
  const action = button(page, 'Add angle');
  await expect(action).toHaveCount(0);
  const [a, b] = await positions(page, [[260, 220], [200, 160]]);
  await page.mouse.click(...a);
  await page.keyboard.down('Shift');
  await page.mouse.click(...b);
  await page.keyboard.up('Shift');
  await action.click();
  const review = page.getByRole('dialog', { name: 'Add angle', exact: true });
  await expect(review.getByRole('img')).toHaveAccessibleName('Angle preview 45°');
  await button(review, 'Reflex angle').click();
  await expect(review.getByRole('img')).toHaveAccessibleName('Angle preview 315°');
  await button(review, 'Smaller angle').click();
  await review.getByRole('spinbutton', { name: 'Arc radius' }).fill('55');
  await review.getByRole('combobox', { name: 'Decimal places', exact: true }).selectOption('0');
  await button(review, 'Apply').click();
  const angle = anglesOnCanvas(page);
  await expect(angle.getByText('45°', { exact: true })).toBeVisible();
  await expect(button(page, 'Edit angle')).toBeFocused();
  const readout = (value) => angle.getByText(value, { exact: true });
  await page.getByLabel('Select an item').selectOption('2');
  const grip = canvas(page).locator('[data-object="2"][data-handle="to"]');
  await expect(grip).toBeVisible();
  const [start, target] = await positions(page, [[260, 100], [20, 100]]);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...target, { steps: 12 });
  await expect(readout('135°')).toBeVisible();
  await page.mouse.up();
  await button(page, 'Undo drawing').click();
  await expect(readout('45°')).toBeVisible();
  await button(page, 'Redo drawing').click();
  await expect(readout('135°')).toBeVisible();
  await page.getByLabel('Select an item').selectOption('2');
  await canvas(page).focus();
  await page.keyboard.press('Shift+ArrowUp');
  await expect(readout('—')).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(readout('135°')).toBeVisible();

  const source = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([source.bytes], source.name));
  const item = projectPages(entry)[0].objects.find(({ dimension }) => dimension?.mode === 'angular');
  expect(item.dimension).toMatchObject({ vertex: [140, 220], radius: 55, reflex: false, rays: [{ id: 1, end: 'to' }, { id: 2, end: 'to' }] });
  const files = new Map([['strata-diagram', source.bytes]]);
  const exportDialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  for (const [format, command, extension] of [
    ['SVG', 'Download figure', 'svg'], ['PNG', 'Download figure', 'png'], ['PDF', 'Download figure', 'pdf'],
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'],
    ['Excalidraw', 'Download editable file', 'excalidraw'],
  ]) {
    await button(page, 'Export').click();
    await button(exportDialog, format).click();
    const downloaded = await download(page, command);
    expect(downloaded.name.endsWith('.' + extension)).toBe(true);
    files.set(extension, downloaded.bytes);
  }
  expect(files.get('svg').toString()).toContain('>135°</text>');
  expect(files.get('svg').toString()).toMatch(/ C [-\d.]/);
  expect(files.get('png').subarray(1, 4).toString()).toBe('PNG');
  const loading = getDocument({ data: new Uint8Array(files.get('pdf')) });
  try {
    const pdf = await loading.promise;
    const contents = await (await pdf.getPage(1)).getTextContent();
    expect(contents.items.map(({ str }) => str).join(' ')).toContain('135°');
  } finally { await loading.destroy(); }
  const { parts: [slide] } = await presentationParts(files.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<a:t>135°</a:t>');
  expect(slide).toContain('<a:cubicBezTo>');
  const imported = await readDrawioFile(new File([files.get('drawio')], 'Joint angle.drawio'), null, AbortSignal.timeout(5000));
  const mark = imported.project.pages[0].objects.find(({ dimension }) => dimension?.mode === 'angular');
  expect(mark.dimension.rays).toHaveLength(2);
  expect(mark.label).toBe('');
  const scene = JSON.parse(files.get('excalidraw'));
  const label = scene.elements.find(({ text }) => text === '135°');
  expect(scene.elements.some(({ groupIds, points }) => groupIds.includes(label.groupIds[0]) && points?.length > 12)).toBe(true);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, bytes] of files) await writeFile(evidence.outputPath('angle.' + extension), bytes);
    await page.screenshot({ path: evidence.outputPath('angle-canvas.png') });
  }
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(readout('135°')).toBeVisible();
  expect(outside).toEqual([]);
});

test('adds and edits a drawing angle by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await angleDrawing(page, 'zh');
    const board = canvas(page);
    const [[x1, y1], [x2, y2]] = await positions(page, [[112, 76], [330, 242]]);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1 }] });
    for (const step of [.35, .7, 1]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [{ x: x1 + (x2 - x1) * step, y: y1 + (y2 - y1) * step }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board.locator('[data-figure-kind="edge"][data-selected="true"]')).toHaveCount(2);
    const action = button(page, '添加角度标注');
    expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await action.tap();
    const review = page.getByRole('dialog', { name: '添加角度标注', exact: true });
    await button(review, '较大角').tap();
    await expect(review.getByRole('img')).toHaveAccessibleName('角度预览 315°');
    expect(await review.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await button(review, '应用').boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('angle-touch.png') });
    await button(review, '应用').tap();
    const angle = anglesOnCanvas(page);
    await expect(angle.getByText('315°', { exact: true })).toBeVisible();
    const actionEdit = button(page, '编辑角度标注');
    await actionEdit.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await actionEdit.boundingBox();
    const center = { x: x + width / 2, y: y + height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...center, x: center.x + 25 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const edit = page.getByRole('dialog', { name: '编辑角度标注', exact: true });
    await expect(edit).toHaveCount(0);
    await actionEdit.tap();
    await button(edit, '较小角').tap();
    await edit.getByRole('spinbutton', { name: '弧线半径' }).fill('48');
    await button(edit, '应用').tap();
    await expect(angle.getByText('45°', { exact: true })).toBeVisible();
    await button(page, '撤销绘图').tap();
    await expect(angle.getByText('315°', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('calibrates drawing dimensions and delivers the updated distance in editable and figure formats', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET'))
      outside.push(request.url());
  });
  await dimensionDrawing(page);
  await expect(button(page, 'Add dimension')).toHaveCount(0);
  await page.getByLabel('Select an item').selectOption('1');
  await button(page, 'Add dimension').click();
  const add = page.getByRole('dialog', { name: 'Add dimension', exact: true });
  await expect(add.getByRole('img')).toHaveAccessibleName('Dimension preview 80 px');
  await add.getByText('Calibrate this page', { exact: true }).click();
  await add.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('mm');
  await add.getByRole('spinbutton', { name: 'Known distance (mm)' }).fill('50');
  await expect(add.getByRole('img')).toHaveAccessibleName('Dimension preview 50 mm');
  await button(add, 'Apply').click();
  const measured = dimensionsOnCanvas(page);
  await expect(measured).toHaveCount(1);
  await expect(button(page, 'Edit dimension')).toBeFocused();
  await page.getByLabel('Select an item').selectOption('3');
  await button(page, 'Add dimension').click();
  await add.getByLabel('Offset (drawing units)').fill('64');
  await button(add, 'Apply').click();
  await expect(measured.getByText('75 mm', { exact: true })).toBeVisible();
  await objects(page, 'shape').getByText('B', { exact: true }).click();
  await canvas(page).focus();
  for (let count = 0; count < 4; count++) await page.keyboard.press('Shift+ArrowRight');
  await expect(measured.getByText('100 mm', { exact: true })).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(measured.getByText('93.8 mm', { exact: true })).toBeVisible();
  await button(page, 'Redo drawing').click();
  await expect(measured.getByText('100 mm', { exact: true })).toBeVisible();
  await expect(measured.getByText('50 mm', { exact: true })).toBeVisible();

  const editable = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([editable.bytes], editable.name));
  const board = projectPages(entry)[0];
  expect(board.dimensionScale).toEqual({ unit: 'mm', factor: .625, precision: 1 });
  expect(board.objects.find(({ id }) => id === 3).dimension).toBeUndefined();
  expect(board.objects.filter(({ dimension }) => dimension).map(({ from, to }) => [from.port.id, to.port.id])).toEqual([[1, 1], [1, 2]]);
  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  const files = new Map([['strata-diagram', editable.bytes]]);
  for (const [format, action, extension] of [
    ['SVG', 'Download figure', 'svg'], ['PNG', 'Download figure', 'png'], ['PDF', 'Download figure', 'pdf'],
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'],
    ['Excalidraw', 'Download editable file', 'excalidraw'],
  ]) {
    await button(page, 'Export').click();
    await button(dialog, format).click();
    const file = await download(page, action);
    expect(file.name).toMatch(new RegExp('\\.' + extension + '$'));
    files.set(extension, file.bytes);
  }
  expect(files.get('svg').toString()).toContain('>100 mm</text>');
  expect(files.get('png').subarray(1, 4).toString()).toBe('PNG');
  const loading = getDocument({ data: new Uint8Array(files.get('pdf')) });
  const pdf = await loading.promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    expect(content.items.map(({ str }) => str).join(' ')).toContain('100 mm');
  } finally { await loading.destroy(); }
  const { parts: [slide] } = await presentationParts(files.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<p:grpSp>');
  expect(slide).toContain('<a:t>100 mm</a:t>');
  const received = await readDrawioFile(new File([files.get('drawio')], 'Measured.drawio'), null, AbortSignal.timeout(5000));
  expect(received.project.pages[0].dimensionScale).toEqual(board.dimensionScale);
  expect(received.project.pages[0].objects.filter(({ dimension }) => dimension).every(({ label, from, to }) => !label && from.port && to.port)).toBe(true);
  const scene = JSON.parse(files.get('excalidraw'));
  expect(scene.elements.find(({ text }) => text === '100 mm').groupIds).toHaveLength(1);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, bytes] of files) await writeFile(evidence.outputPath('measured.' + extension), bytes);
    await page.screenshot({ path: evidence.outputPath('measured-canvas.png') });
  }
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(measured.getByText('100 mm', { exact: true })).toBeVisible();
  expect(outside).toEqual([]);
});

test('keeps a linked dimension series aligned and delivers a reversed baseline as editable text and vectors', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  await seriesDrawing(page);
  await expect(button(page, 'Add dimension')).toHaveCount(0);
  for (const name of 'ABCD') {
    const source = objects(page, 'shape').getByText(name, { exact: true });
    await source.click({ modifiers: name === 'A' ? [] : ['Shift'] });
  }
  await button(page, 'Add dimension').click();
  const add = page.getByRole('dialog', { name: 'Add dimension', exact: true });
  await expect(add.getByRole('img')).toHaveAccessibleName('Dimension preview 100 px, 150 px, 200 px');
  await add.getByText('Calibrate this page', { exact: true }).click();
  await add.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('mm');
  await add.getByRole('spinbutton', { name: 'Known length of the full span (mm)' }).fill('90');
  await button(add, 'Apply').click();
  const reading = dimensionsOnCanvas(page).locator('text');
  await expect(reading).toHaveText(['20 mm', '30 mm', '40 mm']);
  await stroke(page, [[158, 168], [208, 128]]);
  await expect(reading).toHaveText(['30 mm', '20 mm', '40 mm']);
  expect(await reading.evaluateAll((texts) => new Set(texts.map((text) => text.getAttribute('y'))).size)).toBe(1);
  await button(page, 'Undo drawing').click();
  await expect(reading).toHaveText(['20 mm', '30 mm', '40 mm']);
  await button(page, 'Redo drawing').click();

  await reading.first().click();
  await button(page, 'Edit dimension').click();
  const edit = page.getByRole('dialog', { name: 'Edit dimension', exact: true });
  await button(edit, 'Baseline').click();
  await expect(edit.getByRole('img')).toHaveAccessibleName('Dimension preview 30 mm, 50 mm, 90 mm');
  await button(edit, 'Swap datum end').click();
  await expect(edit.getByRole('img')).toHaveAccessibleName('Dimension preview 40 mm, 60 mm, 90 mm');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('baseline-review.png') });
  await button(edit, 'Apply').click();
  await expect(reading).toHaveText(['40 mm', '60 mm', '90 mm']);

  const edited = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([edited.bytes], edited.name));
  const board = projectPages(entry)[0];
  const mark = board.objects.find(({ dimension }) => dimension?.kind === 'baseline');
  expect(dimensionEnds(mark).map(({ port }) => port.id)).toEqual([4, 2, 3, 1]);
  expect(board.dimensionScale).toEqual({ unit: 'mm', factor: .2, precision: 1 });
  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  const files = new Map([['strata-diagram', edited.bytes]]);
  for (const [format, action, extension] of [
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'], ['PDF', 'Download figure', 'pdf'],
  ]) {
    await button(page, 'Export').click();
    await button(dialog, format).click();
    const file = await download(page, action);
    files.set(extension, file.bytes);
  }
  const { parts: [slide] } = await presentationParts(files.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<p:grpSp>');
  expect(slide).toContain('<a:custGeom>');
  const captions = [...slide.matchAll(/<p:sp>([\s\S]+?)<\/p:sp>/g)].map(([, shape]) => shape)
    .filter((shape) => /<a:t>(40|60|90) mm<\/a:t>/.test(shape));
  expect(captions).toHaveLength(3);
  expect(new Set(captions.map((shape) => /<a:off x="\d+" y="(\d+)"/.exec(shape)?.[1])).size).toBe(3);
  const received = await readDrawioFile(new File([files.get('drawio')], 'Baseline.drawio'), null, AbortSignal.timeout(5000));
  const [returned] = received.project.pages;
  expect(returned.objects).toHaveLength(5);
  const restored = returned.objects.find(({ dimension }) => dimension?.kind === 'baseline');
  const restoredNodes = shapeMap(returned.objects);
  expect(dimensionEnds(restored).map(({ port }) => restoredNodes.get(port.id).label)).toEqual(['D', 'B', 'C', 'A']);
  const loading = getDocument({ data: new Uint8Array(files.get('pdf')) });
  try {
    const pdf = await loading.promise;
    const content = await (await pdf.getPage(1)).getTextContent();
    for (const label of ['40 mm', '60 mm', '90 mm']) expect(content.items.some(({ str }) => str === label)).toBe(true);
  } finally { await loading.destroy(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: evidence.outputPath('baseline-canvas.png') });
    for (const [extension, bytes] of files) await writeFile(evidence.outputPath('baseline.' + extension), bytes);
  }
  await button(page, 'Undo drawing').click();
  await expect(reading).toHaveText(['30 mm', '20 mm', '40 mm']);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: edited.name, mimeType: 'application/zip', buffer: edited.bytes,
  });
  await expect(reading).toHaveText(['40 mm', '60 mm', '90 mm']);
});

test('annotates two signed axes about an interior datum and delivers live geometry', async ({ page, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET'))
      outside.push(request.url());
  });
  await coordinateDrawing(page);
  for (const name of ['West', 'Datum', 'East']) {
    await objects(page, 'shape').getByText(name, { exact: true }).click({ modifiers: name === 'West' ? [] : ['Shift'] });
  }
  await button(page, 'Add dimension').click();
  const add = page.getByRole('dialog', { name: 'Add dimension', exact: true });
  await button(add, 'Coordinates').click();
  const datum = add.getByRole('combobox', { name: 'Coordinate origin', exact: true });
  await datum.selectOption({ label: '2. Datum' });
  const original = ['X -3 mm', 'X 0 mm', 'X +4 mm', 'Y +3 mm', 'Y 0 mm', 'Y -3 mm'];
  const moved = ['X -4 mm', 'X 0 mm', 'X +3 mm', 'Y +2 mm', 'Y 0 mm', 'Y -4 mm'];
  const table = add.getByRole('table', { name: 'Coordinate readings' });
  await expect(table.locator('tbody td')).toHaveText(['-3 mm', '+3 mm', '0 mm', '0 mm', '+4 mm', '-3 mm']);
  expect(await table.locator('td').first().evaluate((cell) => parseFloat(getComputedStyle(cell).fontSize))).toBeGreaterThanOrEqual(14);
  await button(add, 'Y').click();
  await expect(table.locator('tbody td')).toHaveText(['+3 mm', '0 mm', '-3 mm']);
  await button(add, 'X + Y').click();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('coordinates-review.png') });
  await button(add, 'Apply').click();
  const reading = dimensionsOnCanvas(page).locator('text');
  await expect(reading).toHaveText(original);
  await stroke(page, [[320, 240], [360, 200]]);
  await expect(reading).toHaveText(moved);
  await button(page, 'Undo drawing').click();
  await expect(reading).toHaveText(original);
  await button(page, 'Redo drawing').click();
  await expect(reading).toHaveText(moved);
  const source = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([source.bytes], source.name));
  const board = projectPages(entry)[0];
  const mark = board.objects.find(({ dimension }) => dimension?.kind === 'ordinate');
  const savedDatum = dimensionEnds(mark)[mark.dimension.datum];
  const shape = shapeMap(board.objects).get(2);
  expect(savedDatum.port.id).toBe(shape.id);
  expect(savedDatum.point).toEqual([shape.x + shape.width / 2, shape.y + shape.height / 2]);
  expect(savedDatum.point[0]).toBeCloseTo(360, 3);
  expect(savedDatum.point[1]).toBeCloseTo(200, 3);
  expect(mark.dimension.axis).toBe('both');

  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  const files = new Map([['strata-diagram', source.bytes]]);
  for (const [format, action, extension] of [
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'], ['PDF', 'Download figure', 'pdf'],
  ]) {
    await button(page, 'Export').click();
    await button(dialog, format).click();
    if (extension === 'pdf') await dialog.getByLabel('Figure width').selectOption('85');
    const file = await download(page, action);
    files.set(extension, file.bytes);
  }
  const { parts: [slide] } = await presentationParts(files.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<p:grpSp>');
  const readings = [...slide.matchAll(/<p:sp>([\s\S]+?)<\/p:sp>/g)].flatMap(([, shape]) =>
    [...shape.matchAll(/<a:t>((?:X|Y) [+\-]?\d+ mm)<\/a:t>/g)].map(([, value]) => ({ shape, value })));
  expect(readings.map(({ value }) => value)).toEqual(moved);
  expect(new Set(readings.map(({ shape }) => /<a:off x="\d+" y="\d+"\/>/.exec(shape)?.[0])).size).toBe(6);
  const received = await readDrawioFile(new File([files.get('drawio')], 'Offsets.drawio'), null, AbortSignal.timeout(5000));
  const [restored] = received.project.pages;
  const restoredMark = restored.objects.find(({ dimension }) => dimension?.kind === 'ordinate');
  expect(shapeMap(restored.objects).get(dimensionEnds(restoredMark)[restoredMark.dimension.datum].port.id).label).toBe('Datum');
  const loading = getDocument({ data: new Uint8Array(files.get('pdf')) });
  try {
    const pdf = await loading.promise;
    const page = await pdf.getPage(1);
    expect((page.view[2] - page.view[0]) * 25.4 / 72).toBeCloseTo(85, 6);
    const content = await page.getTextContent();
    for (const label of moved) expect(content.items.some(({ str }) => str === label)).toBe(true);
  } finally { await loading.destroy(); }

  await button(page, 'Undo drawing').click();
  await expect(reading).toHaveText(original);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: source.name, mimeType: 'application/zip', buffer: source.bytes,
  });
  await expect(reading).toHaveText(moved);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: evidence.outputPath('coordinates-canvas.png') });
    for (const [extension, bytes] of files) await writeFile(evidence.outputPath('coordinates.' + extension), bytes);
  }
});

test('creates a two-reference coordinate group by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await seriesDrawing(page, 'zh');
    const [[x1, y1], [x2, y2]] = await positions(page, [[22, 113], [213, 216]]);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1 }] });
    for (const ratio of [.4, .8, 1]) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [{ x: x1 + (x2 - x1) * ratio, y: y1 + (y2 - y1) * ratio }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await button(page, '添加尺寸').tap();
    const dialog = page.getByRole('dialog', { name: '添加尺寸', exact: true });
    await button(dialog, '坐标尺寸').tap();
    await button(dialog, 'X').tap();
    await dialog.getByRole('combobox', { name: '坐标原点', exact: true }).selectOption('1');
    await expect(dialog.getByRole('table', { name: '坐标读数' }).locator('tbody td')).toHaveText(['-100 px', '0 px']);
    await dialog.getByText('位置与间距', { exact: true }).tap();
    const apply = button(dialog, '应用');
    await expect(apply).toBeInViewport({ ratio: 1 });
    const box = await apply.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    expect(await apply.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), center)).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('coordinates-touch-320.png') });
    await page.touchscreen.tap(center.x, center.y);
    const readings = dimensionsOnCanvas(page).locator('text');
    await expect(readings).toHaveText(['X -100 px', 'X 0 px']);
    await button(page, '撤销绘图').tap();
    await expect(readings).toHaveCount(0);
  } finally { await context.close(); }
});

test('chooses a chain and a baseline after a touch box selection at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await seriesDrawing(page, 'zh');
    const [[x1, y1], [x2, y2]] = await positions(page, [[22, 113], [556, 216]]);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1 }] });
    for (const progress of [.35, .7, 1]) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [{ x: x1 + (x2 - x1) * progress, y: y1 + (y2 - y1) * progress }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const action = button(page, '添加尺寸');
    await expect(action).toBeVisible();
    await action.tap();
    const dialog = page.getByRole('dialog', { name: '添加尺寸', exact: true });
    await expect(dialog.getByRole('img')).toHaveAccessibleName('尺寸预览 100 px, 150 px, 200 px');
    await button(dialog, '基线尺寸').tap();
    await expect(dialog.getByRole('img')).toHaveAccessibleName('尺寸预览 100 px, 250 px, 450 px');
    await dialog.getByText('位置与间距', { exact: true }).tap();
    const submit = button(dialog, '应用');
    await expect(submit).toBeInViewport({ ratio: 1 });
    expect((await submit.boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('baseline-touch-320.png') });
    await submit.tap();
    await expect(dimensionsOnCanvas(page).locator('text')).toHaveText(['100 px', '250 px', '450 px']);
    await button(page, '撤销绘图').tap();
    await expect(dimensionsOnCanvas(page)).toHaveCount(0);
  } finally { await context.close(); }
});

test('places and flips a vertical drawing dimension by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await dimensionDrawing(page, 'zh');
    await objects(page, 'shape').getByText('A', { exact: true }).tap();
    const action = button(page, '添加尺寸');
    await expect(action).toBeVisible();
    expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await action.tap();
    const add = page.getByRole('dialog', { name: '添加尺寸', exact: true });
    await button(add, '垂直').tap();
    await button(add, '换到另一侧').tap();
    await expect(add.getByRole('img')).toHaveAccessibleName('尺寸预览 48 px');
    expect(await add.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await button(add, '应用').boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('measure-touch.png') });
    await button(add, '应用').tap();
    await expect(dimensionsOnCanvas(page).getByText('48 px', { exact: true })).toBeVisible();
    await button(page, '撤销绘图').tap();
    await expect(dimensionsOnCanvas(page)).toHaveCount(0);
    await button(page, '重做绘图').tap();
    await expect(dimensionsOnCanvas(page).getByText('48 px', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('keeps the document, drawing and LaTeX entrances visible with local guidance on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const nav = page.getByRole('navigation', { name: 'Workspaces' });
  const documents = page.getByRole('banner').getByRole('link', { name: 'FellowEra', exact: true });
  const menu = nav.locator('.discovery-compact-nav > summary');
  const drawing = button(nav, 'Diagram Studio');
  const latex = nav.getByRole('link', { name: 'LaTeX workbench', exact: true });
  await expect(documents).toBeVisible();
  await menu.click();
  await expect(drawing).toBeVisible();
  await expect(latex).toBeVisible();
  await menu.click();
  const header = page.getByRole('banner');
  for (const width of [320, 390, 901, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(header, 'Workspace guide').click();
  const guide = page.getByRole('dialog', { name: 'Workspace guide' });
  await expect(guide.getByText('Save and export drawings', { exact: true })).toBeVisible();
  await expect(guide.getByText(/editable slides/)).toBeVisible();
  await button(guide, 'Done').click();
  await menu.click();
  const [latexPage] = await Promise.all([page.waitForEvent('popup'), latex.click()]);
  try {
    await expect(latexPage).toHaveURL(/\/latex\/\?lang=en$/);
    await expect(latexPage.locator('dialog.latex-template-dialog')).toBeVisible();
  } finally { await latexPage.close(); }
  if (!await drawing.isVisible()) await menu.click();
  await drawing.click();
  await expect(page).toHaveURL(/tool=diagram/u);
  await expect(button(header, 'Import file')).toHaveCount(0);
  await expect(button(page, 'Open drawing file')).toBeVisible();
  await expect(button(page, 'New drawing')).toBeVisible();
  await documents.click();
  await expect(page).not.toHaveURL(/tool=diagram/u);
  await expect(button(header, 'Open file')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Choose a file/u })).toBeVisible();
  await expect(page.locator('.home-hero').getByRole('heading', { level: 1 })).toBeVisible();
});

test('recognizes outlines and joins a line before and after the next box is drawn', async ({ page }) => {
  await open(page);
  await button(page, 'Smart draw').click();
  await expect(button(page, 'Smart draw')).toHaveAttribute('aria-pressed', 'true');
  await stroke(page, [[120, 124], [301, 128], [298, 241], [120, 238], [121, 125]]);
  await expect(page.getByText('Recognized as rectangle')).toBeVisible();
  await stroke(page, [[310, 184], [405, 186], [527, 182]]);
  await expect(page.getByText('Recognized as line')).toBeVisible();
  await stroke(page, [[538, 120], [724, 125], [725, 240], [537, 239], [539, 120]]);
  await expect(objects(page, 'shape')).toHaveCount(2);
  await expect(objects(page, 'edge')).toHaveCount(1);
  const edge = objects(page, 'edge').locator('path[stroke="#233d35"]');
  const before = await edge.getAttribute('d');
  await button(page, 'Select and move').click();
  const [from, aligned] = await positions(page, [[618, 175], [690, 177]]);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(aligned[0], aligned[1], { steps: 6 });
  const guide = canvas(page).locator('.diagram-align-guide').first();
  // A stroked SVG line paints at zero geometric height in the browser.
  await expect(guide).toHaveCSS('stroke', 'rgb(38, 129, 93)');
  expect(await guide.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(100);
  await page.mouse.up();
  await expect(canvas(page).locator('.diagram-align-guide')).toHaveCount(0);
  await stroke(page, [[690, 177], [690, 252]]);
  await expect(edge).not.toHaveAttribute('d', before);
  const [center] = await positions(page, [[690, 252]]);
  await page.mouse.dblclick(...center);
  await page.getByLabel('Label text').fill('处理 Process');
  await button(page, 'Apply label').click();
  await expect(canvas(page).getByText('处理 Process')).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(canvas(page).getByText('处理 Process')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(canvas(page).getByText('处理 Process')).toBeVisible();

  await button(page, 'Smart draw').click();
  const circle = Array.from({ length: 25 }, (_, i) => [365 + 59 * Math.cos(i * Math.PI / 12), 400 + 53 * Math.sin(i * Math.PI / 12)]);
  await stroke(page, circle);
  await expect(page.getByText('Recognized as ellipse')).toBeVisible();
  await button(page, 'Keep original stroke').click();
  await expect(objects(page, 'ink')).toHaveCount(1);
  const saved = await download(page, 'Save editable file');
  const project = parseDiagram(saved.bytes.toString());
  const connector = project.objects.find(({ kind }) => kind === 'edge');
  expect(connector.from.port.id).toBe(1);
  expect(connector.to.port.id).toBe(3);
  expect(project.objects.find(({ id }) => id === 3).label).toBe('处理 Process');
  await button(page, 'Close diagram').click();
  await expect(page.getByRole('heading', { name: 'Local projects' })).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: saved.bytes });
  await expect(canvas(page).getByText('处理 Process')).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(1);
});

function density(bytes) {
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'pHYs')
      return [bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12), bytes[offset + 16]];
    offset += length + 12;
  }
  return null;
}

async function presentationParts(bytes, filenames) {
  const reader = new ZipReader(new BlobReader(new Blob([bytes])));
  try {
    const entries = new Map((await reader.getEntries()).map((entry) => [entry.filename, entry]));
    const parts = await Promise.all(filenames.map((name) => entries.get(name).getData(new TextWriter(), { checkCrc32: true })));
    return { files: [...entries.keys()], parts };
  } finally { await reader.close(); }
}

function worksheetSlideReadback(slide) {
  const namespace = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const document = new DOMParser().parseFromString(slide, 'application/xml');
  const table = document.getElementsByTagNameNS(namespace, 'tbl')[0];
  const read = (parent, name, project) => Array.from(parent.getElementsByTagNameNS(namespace, name), project);
  const cells = read(table, 'tr', (row) => read(row, 'tc', (cell) =>
    read(cell, 'p', (line) => read(line, 't', (run) => run.textContent).join('')).join('\n')));
  const spans = read(table, 'tr', (row) => read(row, 'tc', (cell) =>
    Object.fromEntries(Array.from(cell.attributes, (attribute) => [attribute.name, attribute.value]))));
  const gridColumns = table.getElementsByTagNameNS(namespace, 'gridCol').length;
  const range = document.getElementsByTagNameNS(presentation, 'cSld')[0].getAttribute('name');
  return { cells, range, gridColumns, spans };
}

async function verifyWorksheetSlideCoverage(page, bytes, total, { repeatRows, repeatColumns, requested = ['B2:AG93'] }) {
  const files = Array.from({ length: total }, (_, index) => `ppt/slides/slide${index + 1}.xml`);
  const { parts } = await presentationParts(bytes, files);
  const coverage = new Set();
  const ranges = [];
  const areas = requested.map(readRange);
  function band(first, last, repeat) {
    const repeated = first > 1 ? Array.from({ length: repeat }, (_, index) => index + 1) : [];
    return [...repeated, ...Array.from({ length: last - first + 1 }, (_, index) => first + index)];
  }
  for (const xml of parts) {
    const { range, cells } = await page.evaluate(worksheetSlideReadback, xml);
    ranges.push(range);
    const { top, left, bottom, right } = readRange(range);
    expect(areas.some((area) => top >= area.top && bottom <= area.bottom && left >= area.left && right <= area.right)).toBe(true);
    const rows = band(top, bottom, repeatRows), columns = band(left, right, repeatColumns);
    expect(cells).toEqual(rows.map((row) => columns.map((column) => worksheetSlideRows[row - 1][column - 1])));
    for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) {
      const cell = `${row},${column}`;
      expect(coverage.has(cell)).toBe(false);
      coverage.add(cell);
    }
  }
  expect(coverage.size).toBe(areas.reduce((sum, { top, bottom, left, right }) => sum + (bottom - top + 1) * (right - left + 1), 0));
  return ranges;
}

test('builds a multilingual pipeline and exports a paper-width SVG, 300-DPI PNG, and vector PDF locally', async ({ page }, context) => {
  test.setTimeout(60_000);
  const origin = new URL(context.project.use.baseURL).origin;
  const outward = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outward.push(request.url());
  });
  await open(page);
  await button(page, 'Build from text').click();
  await page.getByLabel('Steps, one per line').fill('数据准备\nCoût & résultats\n模型验证\n输出报告');
  await button(page, 'Build diagram').click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(objects(page, 'edge')).toHaveCount(3);
  await page.getByLabel('Select an item').selectOption('5');
  await button(page, 'Edit label').click();
  await page.getByLabel('Label text').fill('校验通过');
  await button(page, 'Apply label').click();
  await button(page, 'Arrange vertically').click();
  await expect(canvas(page).getByText('校验通过')).toBeVisible();
  await button(page, 'Arrange horizontally').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  async function exportAs(format) {
    await button(page, 'Export').click();
    await dialog.getByRole('button', { name: format, exact: true }).click();
    await dialog.getByLabel(format === 'PNG' ? 'Image size' : 'Figure width').selectOption('180');
    await dialog.getByLabel('Transparent background').check();
    return download(page, 'Download figure');
  }
  const svg = await exportAs('SVG');
  expect(svg.bytes.toString()).toContain('width="180mm"');
  expect(svg.bytes.toString()).toContain('校验通过');
  expect(svg.bytes.toString().replace(/<\/text>\s*<text[^>]*>/g, ' ')).toContain('Coût &amp; résultats');
  expect(svg.bytes.toString()).not.toContain('<pattern');
  const png = await exportAs('PNG');
  expect(png.bytes.readUInt32BE(16)).toBe(Math.ceil(180 * 300 / 25.4));
  expect(density(png.bytes)).toEqual([11811, 11811, 1]);
  const alpha = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const image = document.createElement('canvas');
    image.width = picture.width; image.height = picture.height;
    const ctx = image.getContext('2d');
    ctx.drawImage(picture, 0, 0);
    picture.close();
    return ctx.getImageData(0, 0, 1, 1).data[3];
  }, png.bytes.toString('base64'));
  expect(alpha).toBe(0);
  const pdf = await exportAs('PDF');
  const output = await PDFDocument.load(pdf.bytes);
  expect(output.getPage(0).getWidth()).toBeCloseTo(180 * 72 / 25.4, 2);
  const loading = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const document = await loading.promise;
    const content = await (await document.getPage(1)).getTextContent();
    const text = content.items.map((item) => item.str).join(' ');
    expect(text).toContain('数据准备');
    expect(text).toContain('Coût & résultats');
    expect(text).toContain('校验通过');
  } finally { await loading.destroy(); }
  expect(outward).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [format, file] of [['svg', svg], ['png', png], ['pdf', pdf]]) await writeFile(context.outputPath('pipeline.' + format), file.bytes);
    await page.screenshot({ path: context.outputPath('pipeline-editor.png'), fullPage: true });
  }
});

test('downloads an editable slide and copies or downloads a cropped PNG at the displayed size', async ({ page, context }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL).origin;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const outgoing = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outgoing.push(request.url());
  });
  await open(page);
  await button(page, 'Build from text').click();
  await page.getByLabel('Steps, one per line').fill('原始数据\nContrôle qualité\n分析模型\nFinal report');
  await button(page, 'Build diagram').click();
  await button(page, 'Arrange vertically').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  await button(page, 'Export').click();
  await expect(button(dialog, 'PowerPoint (PPTX)')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByText('In Google Slides, use File', { exact: false })).toBeVisible();
  const wide = await download(page, 'Download PPTX');
  const [deck, slide] = (await presentationParts(wide.bytes, ['ppt/presentation.xml', 'ppt/slides/slide1.xml'])).parts;
  expect(wide.name).toMatch(/\.pptx$/);
  expect(deck).toContain('cx="12192000" cy="6858000"');
  expect(slide.match(/<p:cxnSp>/g)).toHaveLength(3);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(3);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(3);
  expect(slide).toContain('<a:t>原始数据</a:t>');
  expect(slide).not.toContain('<p:pic>');
  await button(page, 'Export').click();
  await dialog.getByLabel('Slide size').selectOption('drawing');
  const fitted = await download(page, 'Download PPTX');
  const fittedXml = (await presentationParts(fitted.bytes, ['ppt/presentation.xml'])).parts[0];
  const [, width, height] = fittedXml.match(/<p:sldSz cx="(\d+)" cy="(\d+)"/);
  expect(Number(width)).toBeLessThan(Number(height));

  async function beginPng() {
    await button(page, 'Export').click();
    await button(dialog, 'PNG').click();
  }
  await beginPng();
  await expect(dialog.getByLabel('Transparent background')).not.toBeChecked();
  const sizeText = dialog.locator('.diagram-output-size strong');
  await expect(sizeText).toHaveText(/^\d+ × 1920 px$/);
  const screenWidth = Number((await sizeText.textContent()).split(' ')[0]);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('slide-image-options.png') });
  const png = await download(page, 'Download figure');
  expect([png.bytes.readUInt32BE(16), png.bytes.readUInt32BE(20)]).toEqual([screenWidth, 1920]);
  expect(density(png.bytes)).toEqual([3780, 3780, 1]);

  await beginPng();
  await dialog.getByLabel('Image size').selectOption('pixels');
  await dialog.getByLabel('Width (px)').fill('9000');
  await expect(button(dialog, 'Download figure')).toBeDisabled();
  await dialog.getByLabel('Width (px)').fill('460');
  await dialog.getByLabel('Transparent background').check();
  await expect(sizeText).toHaveText(/^460 × \d+ px$/);
  const customHeight = Number((await sizeText.textContent()).split(' ')[2]);
  await button(dialog, 'Copy image').click();
  await expect(dialog).toHaveCount(0);
  const clipboard = await page.evaluate(async () => {
    const image = (await navigator.clipboard.read()).find(({ types }) => types.includes('image/png'));
    const bitmap = await createImageBitmap(await image.getType('image/png'));
    const canvas = new OffscreenCanvas(1, 1);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const info = [bitmap.width, bitmap.height, ctx.getImageData(0, 0, 1, 1).data[3]];
    bitmap.close();
    return info;
  });
  expect(clipboard).toEqual([460, customHeight, 0]);
  expect(outgoing).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('editable-flow.pptx'), wide.bytes);
    await writeFile(testInfo.outputPath('editable-flow-portrait.pptx'), fitted.bytes);
    await writeFile(testInfo.outputPath('slide-image.png'), png.bytes);
  }
});

test('returns to the drawing download after a recoverable PDF preparation failure', async ({ page }) => {
  let fault;
  await page.route('**/engines/diagram/StrataFigureSans-v2.ttf', async (route) => {
    if (!fault || route.request().resourceType() !== 'fetch') return route.continue();
    const pending = fault;
    fault = null;
    await pending.promise;
    return route.fulfill({ status: 503, body: 'Temporary interruption' });
  });
  await page.goto('./en.html?tool=diagram');
  await button(page, 'Swimlane workflow · Use this example').press('Enter');
  await button(page, 'Dismiss gesture hint').click();
  await canvas(page).getByText('Submit receipts', { exact: true }).dblclick();
  const edit = page.locator('.diagram-inline-text');
  await edit.getByLabel('Label text').fill('⌀ 14');
  await button(edit, 'Apply label').press('Enter');
  await button(page, 'Export').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  await button(dialog, 'PDF').press('Enter');
  const width = dialog.getByLabel('Figure width');
  const name = dialog.getByLabel('File name', { exact: true });
  await width.selectOption('85');
  await name.fill('Figure retry audit');
  const downloadButton = dialog.locator('button[type=submit]');
  async function failExport(moveFocus) {
    const gate = Promise.withResolvers();
    fault = gate;
    try {
      await downloadButton.press('Enter');
      await expect(downloadButton).toBeDisabled();
      await moveFocus?.focus();
    } finally { gate.resolve(); }
    await expect(dialog.getByRole('alert')).toHaveText('The local figure symbol font could not be loaded.');
    await expect(downloadButton).toBeEnabled();
  }
  await failExport();
  await expect(downloadButton).toBeFocused();
  const close = button(dialog, 'Close dialog');
  await failExport(close);
  await expect(close).toBeFocused();
  await expect(width).toHaveValue('85');
  await expect(name).toHaveValue('Figure retry audit');
  const [event] = await Promise.all([page.waitForEvent('download'), downloadButton.press('Enter')]);
  expect(event.suggestedFilename()).toBe('Figure retry audit.pdf');
  const pdf = await PDFDocument.load(await readFile(await event.path()));
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(85 * 72 / 25.4, 2);
});

test('reports a requested SVG when the browser denies a drawing download', async ({ browser, baseURL }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const tr = (key) => messages[key] ?? key;
  const context = await browser.newContext({ baseURL, locale: 'ar', viewport: { width: 1440, height: 900 }, acceptDownloads: false });
  try {
    const page = await context.newPage();
    await page.goto('./ar.html');
    await page.locator('.discovery-directory-link').press('Enter');
    await page.locator('.tool-directory-index a[href="#tool-group-converters"]').press('Enter');
    const converters = page.locator('[aria-labelledby="tool-group-converters"]');
    await converters.getByRole('link', { name: tr('Diagram Studio') + ' · ' + tr('Export') + ' SVG / PNG / PDF / PPTX', exact: true }).press('Enter');
    await page.locator('.tool-landing').getByRole('link', { name: tr('Diagram Studio'), exact: true }).press('Enter');
    await button(page, tr('Swimlane workflow') + ' · ' + tr('Use this example')).press('Enter');
    const hint = button(page, tr('Dismiss gesture hint'));
    if (await hint.isVisible()) await hint.click();
    await canvas(page).getByText('Submit receipts', { exact: true }).dblclick();
    const edit = page.locator('.diagram-inline-text');
    await edit.getByLabel(tr('Label text')).fill('Review 724');
    await button(edit, tr('Apply label')).press('Enter');
    await expect(canvas(page).getByText('Review 724', { exact: true })).toBeVisible();

    const openExport = button(page, tr('Export'));
    const dialog = page.getByRole('dialog', { name: tr('Export drawing'), exact: true });
    const notice = page.locator('.toast[role="status"] .toast-message');
    await openExport.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(openExport).toBeFocused();
    await expect(notice).toHaveCount(0);

    const file = 'مراجعة Q3 - سجل';
    const filename = file + '.svg';
    const expected = tr('Download requested for {name}. Check your browser downloads.').replace('{name}', filename);
    for (const attempt of [1, 2]) {
      await openExport.press('Enter');
      await button(dialog, 'SVG').press('Enter');
      await dialog.getByLabel(tr('File name'), { exact: true }).fill(file);
      const [svg] = await Promise.all([page.waitForEvent('download'), button(dialog, tr('Download figure')).press('Enter')]);
      expect(svg.suggestedFilename()).toBe(filename);
      expect(await svg.failure(), 'Download attempt ' + attempt).not.toBeNull();
      await expect(notice).toHaveText(expected);
      await expect(notice.locator('bdi')).toHaveText(filename);
      await expect(openExport).toBeFocused();
      if (attempt === 1) {
        await button(page, tr('Dismiss file message')).click();
        await expect(notice).toHaveCount(0);
      }
    }
  } finally { await context.close(); }
});

test('reports the editable drawing download request when the browser cancels it', async ({ browser, baseURL }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const tr = (key) => messages[key] ?? key;
  const context = await browser.newContext({ baseURL, locale: 'ar', viewport: { width: 1440, height: 900 }, acceptDownloads: false });
  try {
    const page = await context.newPage();
    await page.goto('./ar.html?tool=diagram&view=projects');
    const name = 'مخطط Q3 - الرصيف';
    const filename = name + '.strata-diagram';
    const source = await packDrawingFile('project', [{ kind: 'project', name, objects: [
      boxItem(1, 'shape', 'rectangle', { x: 20, y: 30, width: 140, height: 88 }, diagramDefaults, 'Quay briefing'),
    ] }], new Map());
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, tr('Open drawing file')).press('Enter')]);
    await chooser.setFiles({ name: filename, mimeType: 'application/octet-stream', buffer: Buffer.from(await source.arrayBuffer()) });
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    const save = button(page, tr('Save editable file'));
    const [drawing] = await Promise.all([page.waitForEvent('download'), save.press('Enter')]);
    expect(drawing.suggestedFilename()).toBe(filename);
    expect(await drawing.failure()).not.toBeNull();
    const notice = page.locator('.toast[role="status"] .toast-message');
    const expected = tr('Download requested for {name}. Check your browser downloads.').replace('{name}', filename);
    await expect(notice).toHaveText(expected);
    await expect(notice.locator('bdi')).toHaveText(filename);
    await expect(save).toBeFocused();
    await expect(objects(page, 'shape')).toHaveCount(1);
  } finally { await context.close(); }
});

test('downloads a custom-width drawing PNG using Arabic digits', async ({ browser, baseURL }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const tr = (key) => messages[key] ?? key;
  const context = await browser.newContext({ baseURL, locale: 'ar', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./ar.html?tool=diagram&view=projects');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await button(page, tr('Approval flow') + ' · ' + tr('Use this example')).tap();
    await button(page, tr('Export')).tap();
    const dialog = page.getByRole('dialog', { name: tr('Export drawing'), exact: true });
    await button(dialog, 'PNG').tap();
    await dialog.getByLabel(tr('Image size')).selectOption('pixels');
    const width = dialog.getByLabel(tr('Width (px)'), { exact: true });
    await width.tap();
    async function enterWidth(value) {
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(value);
    }
    await enterWidth('٥١٢');
    const preview = dialog.locator('.diagram-output-size strong');
    await expect(preview).toHaveText(/^512 × \d+ px$/u);
    const save = button(dialog, tr('Download figure'));
    const widthHint = tr('Enter a whole number from 1 to {max}.').replace('{max}', new Intl.NumberFormat('ar').format(8000));
    for (const invalid of ['٠', '٨٠٠١', '0x200', '512.5', ' ']) {
      await enterWidth(invalid);
      await expect(width).toHaveAttribute('aria-invalid', 'true');
      await expect(width).toHaveAccessibleDescription(widthHint);
      await expect(save).toBeDisabled();
    }
    await enterWidth('٥١٢');
    await expect(preview).toHaveText(/^512 × \d+ px$/u);
    const height = Number((await preview.innerText()).split(' ')[2]);
    const [png] = await Promise.all([page.waitForEvent('download'), save.tap()]);
    const bytes = await readFile(await png.path());
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([512, height]);
  } finally { await context.close(); }
});

test('focuses the PNG download after clipboard denial if the copy action lost focus', async ({ browser, baseURL }, testInfo) => {
  const type = browser.browserType();
  test.skip(type.name() !== 'chromium', 'Clipboard permission is denied through Chromium DevTools.');
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const tr = (key) => messages[key] ?? key;
  const options = testInfo.project.use.launchOptions || {};
  const enlarged = await type.launch({ ...options, args: [...(options.args || []), '--blink-settings=minimumFontSize=22'] });
  try {
    const context = await enlarged.newContext({ baseURL, locale: 'ar', viewport: { width: 320, height: 568 },
      isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    const client = await context.newCDPSession(page);
    const { targetInfo: { browserContextId } } = await client.send('Target.getTargetInfo');
    for (const allowWithoutSanitization of [false, true]) {
      await client.send('Browser.setPermission', { origin: new URL(baseURL).origin, browserContextId, setting: 'denied',
        permission: { name: 'clipboard-write', allowWithoutSanitization } });
    }
    await page.goto('./ar.html?tool=diagram&view=projects');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    expect(await page.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-write' })).state)).toBe('denied');
    await button(page, tr('Approval flow') + ' · ' + tr('Use this example')).tap();

    // Hold the first native rejection long enough to move focus while busy.
    const releaseClipboard = await page.evaluateHandle(() => {
      const { clipboard } = navigator;
      const original = clipboard.write;
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      clipboard.write = async (items) => {
        clipboard.write = original;
        try { await original.call(clipboard, items); }
        catch (error) { await held; throw error; }
      };
      return release;
    });
    await button(page, tr('Export')).tap();
    const dialog = page.getByRole('dialog', { name: tr('Export drawing'), exact: true });
    await button(dialog, 'PNG').tap();
    await dialog.getByLabel(tr('Image size')).selectOption('native');
    const copy = button(dialog, tr('Copy image'));
    const close = button(dialog, tr('Close'));
    const download = button(dialog, tr('Download figure'));
    const failure = dialog.getByRole('alert');
    const notice = tr('Clipboard access is unavailable. Download and insert the PNG.');
    const dimensions = dialog.locator('.diagram-output-size strong');
    await expect(dimensions).toHaveText(/^\d+ × \d+ px$/);
    const expectedSize = (await dimensions.innerText()).match(/\d+/g).map(Number);
    for (let step = 0; step < 12 && !await copy.evaluate((node) => node.matches(':focus')); step += 1) {
      await page.keyboard.press('Tab');
    }
    await expect(copy).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(copy).toBeDisabled();
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    await releaseClipboard.evaluate((release) => release());
    await releaseClipboard.dispose();
    await expect(failure).toHaveText(notice);
    await expect(copy).toBeEnabled();
    await expect(close).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(copy).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(failure).toHaveText(notice);
    await expect(download).toBeFocused();
    await expect(download).toBeInViewport({ ratio: 1 });
    const [png] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    const bytes = await readFile(await png.path());
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual(expectedSize);
  } finally {
    await enlarged.close();
  }
});

test('draws with touch and switches between two pen finishes in a compact Chinese layout', async ({ page }, context) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'zh');
  const root = page.getByRole('region', { name: '绘图工作台' });
  expect(await root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  async function draw(points) {
    const samples = await positions(page, points);
    for (const [i, [x, y]] of samples.entries())
      await touch.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await button(page, '普通笔').click();
  await draw([[91, 195], [177, 173], [227, 199], [282, 160]]);
  await expect(objects(page, 'ink')).toHaveCount(1);
  await expect(objects(page, 'ink').first().locator('path')).toHaveAttribute('d', / L /);
  await button(page, '润色笔').click();
  await draw([[98, 327], [131, 366], [237, 268], [276, 249]]);
  await expect(objects(page, 'ink')).toHaveCount(2);
  await expect(objects(page, 'ink').last().locator('path')).toHaveAttribute('d', / C .* Z$/);
  await button(page, '智能画').click();
  await draw([[111, 441], [308, 437], [308, 536], [112, 538], [110, 442]]);
  await expect(objects(page, 'shape')).toHaveCount(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: context.outputPath('diagram-phone.png'), fullPage: true });
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible();
  await button(page, '关闭绘图').click();
  await expect(page.getByRole('heading', { name: '本地项目' })).toBeVisible();
  await page.locator('.diagram-project-open').first().click();
  await expect(objects(page, 'ink')).toHaveCount(2);
  expect(await documentStorage(page, 'strata-drawing-workspace')).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
});

test('tidies the rounded review rectangle and a box drawn in four strokes, and converts polished ink on request', async ({ page }) => {
  await open(page);
  await button(page, 'Smart draw').click();
  await stroke(page, [[130, 357], [130, 138], [353, 134], [363, 191], [346, 314], [328, 348], [311, 358], [154, 356], [130, 339]]);
  await expect(page.getByText('Recognized as rectangle')).toBeVisible();
  const p = page.keyboard;
  await p.press('Control+z');
  await expect(objects(page, 'shape')).toHaveCount(0);
  await p.press('Control+Shift+z');
  await expect(objects(page, 'shape')).toHaveCount(1);

  await stroke(page, [[512, 120], [678, 121]]);
  await stroke(page, [[679, 242], [513, 243]]);
  await stroke(page, [[677, 123], [678, 240]]);
  await stroke(page, [[513, 242], [511, 122]]);
  await expect(objects(page, 'shape')).toHaveCount(2);
  await expect(objects(page, 'edge')).toHaveCount(0);
  await button(page, 'Keep original stroke').click();
  await expect(objects(page, 'ink')).toHaveCount(4);

  await button(page, 'Polished pen').click();
  await stroke(page, [[619, 413], [740, 414], [739, 512], [623, 510], [620, 416]]);
  await expect(objects(page, 'ink')).toHaveCount(5);
  await button(page, 'Convert stroke').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Auto-fit · Rectangle' }).click();
  await expect(objects(page, 'shape')).toHaveCount(2);
  await expect(objects(page, 'ink')).toHaveCount(4);
});

test('loads the searchable library, inserts a linked template, and downloads style-rich editable interchange', async ({ page }, context) => {
  await open(page);
  const library = page.getByRole('complementary', { name: 'Shape library' });
  await library.getByRole('button', { name: 'All', exact: true }).click();
  expect(await library.locator('[data-shape]').count()).toBeGreaterThanOrEqual(100);
  await library.getByRole('searchbox', { name: 'Search shapes' }).fill('齿轮');
  await expect(library.locator('[data-shape]')).toHaveCount(1);
  await library.getByRole('button', { name: 'Gear', exact: true }).click();
  await page.keyboard.press('Enter');
  await expect(objects(page, 'shape')).toHaveCount(1);
  await button(page, 'Templates').click();
  const templates = page.getByRole('dialog', { name: 'Start from a template' });
  await expect(templates.locator('.diagram-template-card')).toHaveCount(22);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: context.outputPath('template-gallery.png') });
  await templates.getByRole('button', { name: 'Approval flow', exact: true }).click();
  await expect(objects(page, 'shape')).toHaveCount(5);
  await expect(objects(page, 'edge')).toHaveCount(3);
  const inspector = page.getByRole('complementary', { name: 'Style and layout' });
  await inspector.getByLabel('Select an item').selectOption('1');
  await inspector.getByRole('button', { name: 'Dashed', exact: true }).click();
  await inspector.getByRole('button', { name: 'Violet', exact: true }).click();
  await expect(objects(page, 'shape').first().locator('path[stroke="#6445ab"][stroke-dasharray]')).not.toHaveCount(0);
  await inspector.getByRole('button', { name: 'Edit label' }).press('Enter');
  const labelInput = page.getByRole('textbox', { name: 'Label text' });
  await expect(labelInput).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Gear assembly');
  await expect(labelInput).toHaveValue('Gear assembly');
  await button(page, 'Apply label').click();
  await inspector.getByLabel('Select an item').selectOption('2');
  await inspector.getByRole('button', { name: 'Double', exact: true }).click();
  await inspector.getByRole('button', { name: 'Fill', exact: true }).click();
  await inspector.getByRole('button', { name: 'Gold', exact: true }).click();
  await expect(objects(page, 'shape').nth(1).locator('path[stroke="#245493"]')).toHaveCount(2);
  await inspector.getByLabel('Select an item').selectOption('6');
  await inspector.getByLabel('Start marker').selectOption('circle');
  await inspector.getByLabel('End marker').selectOption('double-open');
  await button(page, 'Export').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  await dialog.getByRole('button', { name: 'draw.io', exact: true }).click();
  await expect(dialog.getByLabel('Figure width')).toHaveCount(0);
  const file = await download(page, 'Download editable file');
  expect(file.name).toMatch(/\.drawio$/);
  expect(file.bytes.toString()).toContain('source="s2" target="s3"');
  expect(file.bytes.toString()).toContain('shape=stencil(');
  expect(file.bytes.toString()).toContain('endArrow=doubleBlock;endFill=0');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(context.outputPath('approval.drawio'), file.bytes);
    await button(page, 'Export').click();
    await page.screenshot({ path: context.outputPath('export-options.png') });
    await button(page, 'PDF').click();
    const pdf = await download(page, 'Download figure');
    await writeFile(context.outputPath('styled-approval.pdf'), pdf.bytes);
  }
});

test('shows first-use shortcuts and pans or drags using keyboard, both mouse buttons, and two touch contacts', async ({ page }) => {
  await page.goto('./?lang=en&tool=diagram');
  await expect(button(page, 'New drawing')).toBeVisible();
  await button(page, 'New drawing').click();
  await expect(page.getByRole('complementary', { name: 'Canvas gestures' })).toBeVisible();
  await button(page, 'View shortcuts').click();
  await expect(page.getByRole('dialog', { name: 'Drawing shortcuts' }).getByText('Ctrl / ⌘ + Shift + Z')).toBeVisible();
  await button(page, 'Done').click();
  await button(page, 'Dismiss gesture hint').click();
  await expect(page.getByRole('complementary', { name: 'Canvas gestures' })).toHaveCount(0);
  await button(page, 'Smart draw').click();
  await stroke(page, [[150, 170], [310, 170], [310, 287], [150, 287], [150, 170]]);
  const shape = objects(page, 'shape');
  await expect(shape).toHaveCount(1);
  const before = await shape.locator('path').first().getAttribute('d');
  const [from, to] = await positions(page, [[223, 224], [282, 270]]);
  await page.mouse.move(...from);
  await page.mouse.down({ button: 'left' });
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(to[0], to[1], { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await page.mouse.up({ button: 'left' });
  await expect(shape.locator('path').first()).not.toHaveAttribute('d', before);
  await expect(objects(page, 'ink')).toHaveCount(0);
  await expect(button(page, 'Select and move')).toHaveAttribute('aria-pressed', 'true');

  await canvas(page).focus();
  const formerView = await canvas(page).getAttribute('viewBox');
  await page.keyboard.down('Space');
  await stroke(page, [[585, 240], [635, 280]]);
  await page.keyboard.up('Space');
  await expect(canvas(page)).not.toHaveAttribute('viewBox', formerView);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await button(page, 'Smart draw').click();
  const [a, b] = await positions(page, [[492, 250], [595, 280]]);
  const contacts = [{ x: a[0], y: a[1], id: 1 }, { x: b[0], y: b[1], id: 2 }];
  const initial = (await canvas(page).getAttribute('viewBox')).split(' ').map(Number);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contacts });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contacts.map(({ x, y, id }) => ({ x: x + (id === 1 ? -25 : 52), y: y + 31, id })) });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const panned = (await canvas(page).getAttribute('viewBox')).split(' ').map(Number);
  expect(panned[2]).toBeLessThan(initial[2]);
  expect(panned[1]).not.toEqual(initial[1]);
  await expect(objects(page, 'shape')).toHaveCount(1);
  await expect(objects(page, 'ink')).toHaveCount(0);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'FellowEra', exact: true }).click();
  await expect(button(page, 'Choose a file')).toBeVisible();
  await expect(canvas(page)).toHaveCount(0);
});

async function boxesOnCanvas(page) {
  return objects(page, 'shape').evaluateAll((items) => items.map((item) => {
    const { x, y, width, height } = item.getBBox();
    return { x, y, width, height };
  }));
}

function boxCenter({ x, y, width, height }) {
  return [x + width / 2, y + height / 2];
}

test('box-selects, moves, aligns and duplicates a pipeline with editable connector bindings', async ({ page }, testInfo) => {
  await open(page);
  await expect(button(page, 'Align top')).toHaveCount(0);
  await button(page, 'Build from text').click();
  await page.getByRole('textbox', { name: 'Steps, one per line' }).fill('Read\nValidate\nDeliver');
  await button(page, 'Build diagram').click();
  const shapes = objects(page, 'shape');
  const selected = shapes.and(canvas(page).locator('[data-selected="true"]'));
  const edges = objects(page, 'edge');
  await expect(shapes).toHaveCount(3);
  const before = await boxesOnCanvas(page);
  const [first, second, third] = before;
  const [from, to] = await positions(page, [
    [first.x - 12, first.y - 14], [second.x + second.width + 12, second.y + second.height + 14],
  ]);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps: 5 });
  await expect(canvas(page).locator('.diagram-marquee')).toBeVisible();
  await page.mouse.up();
  await expect(selected).toHaveCount(2);
  const tap = async (box) => {
    const [[x, y]] = await positions(page, [boxCenter(box)]);
    await page.keyboard.down('Shift');
    await page.mouse.click(x, y);
    await page.keyboard.up('Shift');
  };
  await tap(third);
  await expect(selected).toHaveCount(3);
  await tap(third);
  await expect(selected).toHaveCount(2);

  const linkBefore = await edges.first().locator('path').first().getAttribute('d');
  const [x, y] = boxCenter(first);
  await stroke(page, [[x, y], [x - 28, y + 49]]);
  const moved = await boxesOnCanvas(page);
  expect(moved[0].y - before[0].y).toBeCloseTo(49, 0);
  expect(moved[1].y - before[1].y).toBeCloseTo(49, 0);
  expect(moved[2]).toEqual(third);
  await expect(edges.first().locator('path').first()).not.toHaveAttribute('d', linkBefore);
  await page.keyboard.press('Control+z');
  expect(await boxesOnCanvas(page)).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  await tap(third);
  await expect(selected).toHaveCount(3);
  await button(page, 'Align top').click();
  const arranged = await boxesOnCanvas(page);
  expect(arranged.map(({ y }) => y)).toEqual([third.y, third.y, third.y]);
  await button(page, 'Space horizontally').click();
  const spaced = await boxesOnCanvas(page);
  const gap = (left, right) => right.x - left.x - left.width;
  expect(gap(spaced[0], spaced[1])).toBeCloseTo(gap(spaced[1], spaced[2]), 1);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('batch-arrange-desktop.png') });

  await tap(spaced[2]);
  await expect(selected).toHaveCount(2);
  await page.keyboard.press('Control+d');
  await expect(shapes).toHaveCount(5);
  await expect(edges).toHaveCount(3);
  const file = await download(page, 'Save editable file');
  const portable = await openDrawingFile(new File([file.bytes], file.name));
  const exported = portable.entries[0].objects;
  const addedNodes = new Set(exported.filter(({ kind }) => kind === 'shape').slice(3).map(({ id }) => id));
  const copiedLink = exported.filter(({ kind }) => kind === 'edge').at(-1);
  expect(addedNodes.has(copiedLink.from.port.id) && addedNodes.has(copiedLink.to.port.id)).toBe(true);
  await button(page, 'Delete selection').click();
  await expect(shapes).toHaveCount(3);
  await expect(edges).toHaveCount(2);
  await button(page, 'Undo drawing').click();
  await expect(shapes).toHaveCount(5);
  await expect(edges).toHaveCount(3);
});

test('saves nested groups, moves linked members after reopening, and restores an ungrouping with undo', async ({ page }, testInfo) => {
  await open(page);
  await button(page, 'Build from text').click();
  await page.getByRole('textbox', { name: 'Steps, one per line' }).fill('Submit\nReview\nQueue\nFile record');
  await button(page, 'Build diagram').click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  const selected = objects(page, 'shape').and(canvas(page).locator('[data-selected="true"]'));
  const clickBox = async (index, shift = false) => {
    const [at] = await positions(page, [boxCenter((await boxesOnCanvas(page))[index])]);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.click(...at);
    if (shift) await page.keyboard.up('Shift');
  };

  await clickBox(0);
  await clickBox(1, true);
  await button(page, 'Group').click();
  await expect(canvas(page).locator('[data-selection-group]')).toHaveCount(1);
  await clickBox(2, true);
  await page.keyboard.press('Control+g');
  await expect(selected).toHaveCount(3);

  const saved = await download(page, 'Save editable file');
  const readSaved = await openDrawingFile(new File([saved.bytes], saved.name));
  const groupedShapes = readSaved.entries[0].objects.filter(({ kind }) => kind === 'shape');
  expect(groupedShapes.map(({ groupIds }) => groupIds?.length ?? 0)).toEqual([2, 2, 1, 0]);

  await button(page, 'Close diagram').click();
  await page.getByRole('button', { name: /^Untitled drawing / }).click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await clickBox(1);
  await expect(selected).toHaveCount(3);
  await button(page, 'Close diagram').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await chooser.setFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(selected).toHaveCount(0);
  const before = await boxesOnCanvas(page);
  const [x, y] = boxCenter(before[1]);
  const external = readSaved.entries[0].objects.find((item) => item.kind === 'edge' && item.to.port?.id === groupedShapes[3].id);
  const link = canvas(page).locator('[data-figure-id="' + external.id + '"]').locator('path').first();
  const previousLink = await link.getAttribute('d');
  await stroke(page, [[x, y], [x + 20, y + 49]]);
  await expect(selected).toHaveCount(3);
  const moved = await boxesOnCanvas(page);
  for (let index = 0; index < 3; index++) expect(moved[index].y - before[index].y).toBeCloseTo(49, 0);
  expect(moved[3]).toEqual(before[3]);
  await expect(link).not.toHaveAttribute('d', previousLink);

  const [labelAt] = await positions(page, [boxCenter(moved[1])]);
  await page.mouse.dblclick(...labelAt);
  const label = page.locator('.diagram-inline-text');
  await label.getByRole('textbox', { name: 'Label text' }).fill('Approved');
  await button(label, 'Apply label').click();
  await expect(canvas(page).getByText('Approved', { exact: true })).toBeVisible();
  await expect(canvas(page).locator('[data-selection-group]')).toHaveCount(1);
  await button(page, 'Ungroup').click();
  await clickBox(0);
  await expect(selected).toHaveCount(2);
  await button(page, 'Undo drawing').click();
  await clickBox(2);
  await expect(selected).toHaveCount(3);

  await button(page, 'Export').click();
  await expect(page.getByText('PowerPoint may show nested groups', { exact: false })).toBeVisible();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<p:grpSp>/g)).toHaveLength(2);
  expect(slide).toContain('Approved');
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  expect(drawio.bytes.toString().match(/style="group;"/g)).toHaveLength(2);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('approval-groups.pptx'), pptx.bytes);
    await writeFile(testInfo.outputPath('approval-groups.drawio'), drawio.bytes);
    await page.screenshot({ path: testInfo.outputPath('approval-groups.png') });
  }
});

test('routes around a box while it moves and restores the route after reopening an editable drawing', async ({ page }, testInfo) => {
  await open(page);
  const shape = (id, x, y, width, height, label) => ({
    id, kind: 'shape', shape: 'rectangle', x, y, width, height, label, fontSize: 22,
    color: '#233d35', fill: id === 3 ? '#ffe6a3' : '#edf5ee', weight: 3,
  });
  const fixtures = [shape(1, 135, 220, 125, 70, 'Input'), shape(2, 685, 220, 125, 70, 'Output'),
    shape(3, 374, 190, 140, 130, 'Review box'), { id: 4, kind: 'edge', from: { point: [260, 255], port: { id: 1, side: 'right', ratio: .5 } },
      to: { point: [685, 255], port: { id: 2, side: 'left', ratio: .5 } }, color: '#315ea8', weight: 3, arrow: true, elbow: null, label: '' }];
  await button(page, 'Close diagram').click();
  const importDrawing = async (file) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
    await chooser.setFiles(file);
    await expect(objects(page, 'shape')).toHaveCount(3);
  };
  await importDrawing({ name: 'routing.strata-diagram', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'strata-diagram', version: 1, objects: fixtures })) });
  const selector = page.getByLabel('Select an item');
  const line = objects(page, 'edge').locator('path').first();
  const straight = await line.getAttribute('d');
  await selector.selectOption('4');
  const route = page.getByLabel('Connector route');
  await route.selectOption('avoid');
  const rerouted = await line.getAttribute('d');
  expect(rerouted).not.toBe(straight);
  expect(rerouted.match(/ L /g).length).toBeGreaterThan(2);
  const originalBoxes = await boxesOnCanvas(page);
  await button(page, 'Select and move').click();
  await stroke(page, [[444, 255], [444, 421]]);
  await expect(line).toHaveAttribute('d', straight);
  const movedBoxes = await boxesOnCanvas(page);
  expect(movedBoxes[0]).toEqual(originalBoxes[0]);
  expect(movedBoxes[1]).toEqual(originalBoxes[1]);
  await button(page, 'Undo drawing').click();
  await expect(line).toHaveAttribute('d', rerouted);

  const saved = await download(page, 'Save editable file');
  await button(page, 'Close diagram').click();
  await importDrawing({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await expect(line).toHaveAttribute('d', rerouted);
  await selector.selectOption('4');
  await expect(route).toHaveValue('avoid');
  await button(page, 'Export').click();
  await expect(page.getByText('Routed bends stay editable as paths', { exact: false })).toBeVisible();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  expect(drawio.bytes.toString()).toContain('source="s1" target="s2"');
  expect(drawio.bytes.toString().match(/<mxPoint x=/g).length).toBeGreaterThan(2);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: testInfo.outputPath('avoiding-review-box.png') });
    await writeFile(testInfo.outputPath('routed-review.drawio'), drawio.bytes);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'Style').click();
  await expect(route).toHaveValue('avoid');
  await route.selectOption('');
  await expect(line).toHaveAttribute('d', straight);
  await route.selectOption('avoid');
  await expect(line).toHaveAttribute('d', rerouted);
});

async function openLayerFixture(page, options = {}) {
  await open(page);
  const picture = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    const drawn = canvas.getContext('2d');
    drawn.fillStyle = '#ffe48b';
    drawn.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const asset = { id: '2a5bb7ae-566c-4260-93ad-737c900d80fe', kind: 'image', name: 'reference-plan.png',
    blob: new Blob([Buffer.from(picture, 'base64')], { type: 'image/png' }), width: 160, height: 100 };
  const reference = { ...boxItem(1, 'image', null, { x: 76, y: 185, width: 170, height: 107 }), asset: asset.id };
  const shape = (id, x, label) => boxItem(id, 'shape', 'rounded', { x, y: 190, width: 140, height: 90 }, diagramDefaults, label);
  const receive = { ...shape(2, 272, 'Receive'), groupIds: [11], layerId: 6 };
  const review = { ...shape(3, 466, 'Review'), groupIds: [11], layerId: 6 };
  const draft = { ...shape(4, 680, 'Draft details'), layerId: 9 };
  const connect = (id, from, to, groupIds) => ({ ...edgeItem(id, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(from, 'right'), to: throughPort(to, 'left'), layerId: 6, groupIds });
  const layers = [{ id: 0, name: 'Reference', locked: true }, { id: 6, name: 'Review flow' }, { id: 9, name: 'Draft', hidden: options.hidden }];
  const entry = { kind: 'project', name: 'Layered review', objects: [reference, receive, review, draft,
    connect(5, receive, review, [11]), connect(6, review, draft)], layers, settings: { activeLayerId: 6 } };
  const source = await packDrawingFile('project', [entry], new Map([[asset.id, asset]]));
  await button(page, 'Close diagram').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await chooser.setFiles({ name: 'layered-review.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await source.arrayBuffer()) });
  await expect(page.getByRole('heading', { name: 'Layered review' })).toBeVisible();
  const hint = button(page, 'Dismiss gesture hint');
  if (await hint.isVisible()) await hint.click();
  return layers;
}

test('protects a locked reference and moves a whole group to a new layer across local reopen and undo', async ({ page }, testInfo) => {
  const layers = await openLayerFixture(page);
  const drawing = (id) => canvas(page).locator('[data-figure-id="' + id + '"]');
  const reference = drawing(1);
  const referenceImage = reference.locator('image');
  await expect(reference).toHaveAttribute('data-locked', 'true');
  await expect(referenceImage).toHaveAttribute('x', '76');
  await button(page, 'Select and move').click();
  await stroke(page, [[103, 210], [140, 227]]);
  await expect(referenceImage).toHaveAttribute('x', '76');
  await expect(reference).not.toHaveAttribute('data-selected', 'true');
  await canvas(page).focus();
  await page.keyboard.press('Control+a');
  await expect(drawing(2)).toHaveAttribute('data-selected', 'true');
  await expect(reference).not.toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Escape');
  const [receive] = await positions(page, [[338, 235]]);
  await page.mouse.click(...receive);
  await expect(canvas(page).locator('[data-selection-group]')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+l');
  const panel = page.getByRole('dialog', { name: 'Layers' });
  await expect(panel).toBeVisible();
  await button(panel, 'Hide layer Draft').click();
  await button(panel, 'New layer').click();
  const name = panel.getByRole('textbox', { name: 'Layer name' });
  await expect(name).toBeFocused();
  await name.fill('Release flow');
  await button(panel, 'Apply').click();
  await expect(button(panel, 'Release flow')).toHaveAttribute('aria-pressed', 'true');
  await button(panel, 'Move selection to this layer').click();
  await button(panel, 'Reference').click();
  for (let turn = 0; turn < 3; turn++) await button(panel, 'Move layer forward').click();
  await button(panel, 'Done').click();
  await expect(canvas(page).locator('[data-figure-id]').last()).toHaveAttribute('data-figure-id', '1');
  await expect(button(page, 'Layers')).toBeFocused();
  await expect(drawing(4)).toHaveCount(0);
  await expect(drawing(6)).toHaveCount(0);
  await expect(drawing(5)).toBeVisible();
  await expect(referenceImage).toHaveAttribute('x', '76');

  for (let turn = 0; turn < 3; turn++) await button(page, 'Undo drawing').click();
  await expect(canvas(page).locator('[data-figure-id]').first()).toHaveAttribute('data-figure-id', '1');
  await canvas(page).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Drawing on Release flow', { exact: true })).toBeVisible();
  await button(page, 'Text').click();
  const [spot] = await positions(page, [[429, 330]]);
  await page.mouse.click(...spot);
  const label = page.locator('.diagram-inline-text');
  await label.getByRole('textbox', { name: 'Label text' }).fill('Ready to release');
  await button(label, 'Apply label').click();
  await expect(drawing(7)).toHaveText(/Ready to\s*release/);
  const saved = await download(page, 'Save editable file');
  const { entries: [entry], assets } = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(entry.layers.slice(0, 3).map(({ id }) => id)).toEqual(layers.map(({ id }) => id));
  expect(entry.layers.find(({ name }) => name === 'Draft').hidden).toBe(true);
  const target = entry.layers.find(({ name }) => name === 'Release flow');
  expect(entry.settings.activeLayerId).toBe(target.id);
  expect(entry.objects.filter((item) => item.layerId === target.id).map(({ id }) => id)).toEqual([2, 3, 5, 7]);
  expect(entry.objects.find(({ id }) => id === 6).to.port.id).toBe(4);
  expect(assets.size).toBe(1);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await button(page, 'Close diagram').click();
  await page.getByRole('button', { name: /^Layered review / }).click();
  await expect(drawing(4)).toHaveCount(0);
  await expect(reference).toHaveAttribute('data-locked', 'true');
  await button(page, 'Layers').click();
  await expect(button(panel, 'Release flow')).toHaveAttribute('aria-pressed', 'true');
  await button(panel, 'Show layer Draft').click();
  await button(panel, 'Done').click();
  await expect(drawing(4)).toBeVisible();
  await expect(drawing(6)).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('layered-board.strata-diagram'), saved.bytes);
    await page.screenshot({ path: testInfo.outputPath('layered-board.png') });
  }
  await button(page, 'Templates').click();
  await button(page, 'Save current page as a template').click();
  const template = page.getByRole('dialog', { name: 'Save current page as a template' });
  await template.getByLabel('Name').fill('Review with layers');
  await button(template, 'Save').click();
  await button(page, 'Close diagram').click();
  await button(page, 'New drawing').click();
  await button(page, 'Templates').click();
  await button(page, 'My templates').click();
  await button(page, 'Review with layers').click();
  await expect(objects(page, 'image')).toHaveAttribute('data-locked', 'true');
  await button(page, 'Layers').click();
  await expect(button(panel, 'Release flow')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(panel, 'Draft')).toBeVisible();
});

test('exports visible layers as a figure and keeps hidden layers in an optional editable draw.io delivery', async ({ page }, testInfo) => {
  await openLayerFixture(page, { hidden: true });
  const panel = page.getByRole('dialog', { name: 'Layers' });
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'Layers').click();
  await expect(panel).toBeVisible();
  expect(await button(panel, 'Hide layer Reference').evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await button(panel, 'Hide layer Reference').click();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('layers-narrow.png') });
  await button(panel, 'Done').click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(objects(page, 'image')).toHaveCount(0);
  await expect(objects(page, 'edge')).toHaveCount(1);
  await button(page, 'Export').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide).toContain('Receive');
  expect(slide).not.toContain('Draft details');
  expect(slide).not.toContain('<p:pic>');
  await button(page, 'Export').click();
  await button(page, 'SVG').click();
  const svg = await download(page, 'Download figure');
  expect(svg.bytes.toString()).toContain('Receive');
  expect(svg.bytes.toString()).not.toMatch(/Draft details|<image/);
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const reader = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const document = await reader.promise;
    const layerText = await (await document.getPage(1)).getTextContent();
    const text = layerText.items.map(({ str }) => str).join(' ');
    expect(text).toContain('Receive');
    expect(text).not.toContain('Draft details');
  } finally { await reader.destroy(); }
  await button(page, 'Export').click();
  await button(page, 'PNG').click();
  const png = await download(page, 'Download figure');
  const drawn = await page.evaluate(async (bytes) => {
    const pixels = Uint8Array.from(atob(bytes), (character) => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([pixels], { type: 'image/png' }));
    const surface = document.createElement('canvas');
    surface.width = image.width;
    surface.height = image.height;
    const ctx = surface.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let foreground = 0;
    let reference = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 127) foreground++;
      if (data[i] === 255 && data[i + 1] === 228 && data[i + 2] === 139 && data[i + 3] > 127) reference++;
    }
    image.close();
    return { foreground, reference };
  }, png.bytes.toString('base64'));
  expect(drawn.foreground).toBeGreaterThan(30);
  expect(drawn.reference).toBe(0);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const shared = await download(page, 'Download editable file');
  expect(shared.bytes.toString()).toContain('Review flow');
  expect(shared.bytes.toString()).not.toMatch(/Draft details|Reference|data:image/);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  await page.getByRole('checkbox', { name: 'Include hidden layers the recipient can reveal' }).check();
  const complete = await download(page, 'Download editable file');
  expect(complete.bytes.toString()).toContain('value="Reference" parent="0" visible="0" style="locked=1;"');
  expect(complete.bytes.toString()).toContain('value="Draft" parent="0" visible="0"');
  expect(complete.bytes.toString()).toContain('source="s3" target="s4"');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('visible-layers.pptx'), pptx.bytes);
    await writeFile(testInfo.outputPath('visible-layers.svg'), svg.bytes);
    await writeFile(testInfo.outputPath('visible-layers.pdf'), pdf.bytes);
    await writeFile(testInfo.outputPath('visible-layers.png'), png.bytes);
    await writeFile(testInfo.outputPath('visible-layers.drawio'), shared.bytes);
    await writeFile(testInfo.outputPath('all-layers.drawio'), complete.bytes);
  }
});

async function openPanelFixture(page, ready = false) {
  await open(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 185; canvas.height = 86;
    const c = canvas.getContext('2d');
    c.fillStyle = '#efc34d'; c.fillRect(0, 0, 55, 86);
    c.fillStyle = '#eb00d2'; c.fillRect(55, 0, 130, 86);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const asset = { id: 'fd95d867-c3f2-4e59-9efb-5b8649e53a80', kind: 'image', name: 'paper-sample.png',
    blob: new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }), width: 185, height: 86 };
  const box = (id, x, y, width, height, label) => boxItem(id, 'shape', 'rounded', { x, y, width, height }, diagramDefaults, label);
  const picture = { ...boxItem(5, 'image', null, { x: 300, y: 140, width: 185, height: 86 }), asset: asset.id };
  const edge = edgeItem(4, [[156, 262], [646, 262]], { ...diagramDefaults, color: '#315ea8' }, [], 0, false);
  const objects = [box(1, 135, 164, 140, 74, '数据输入'), box(2, 515, 164, 140, 74, 'Validation'),
    box(3, 365, 162, 114, 70, 'Draft only'), edge, picture, { ...box(6, 143, 218, 134, 42, 'Hidden note'), layerId: 4 }];
  const panels = [
    { id: 1, name: 'Intake', label: 'A', x: 110, y: 120, width: 240, height: 185 },
    { id: 2, name: 'Checks', label: 'B', x: 485, y: 120, width: 240, height: 185 },
  ];
  const layerData = [{ id: 0, name: null }, { id: 4, name: 'Draft', hidden: true }];
  const data = await packDrawingFile('project', [{ kind: 'project', name: 'Paper workflow', objects, layers: layerData,
    ...(ready && { panels }) }], new Map([[asset.id, asset]]));
  await button(page, 'Close diagram').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await chooser.setFiles({ name: 'paper-workflow.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await data.arrayBuffer()) });
  await expect(page.getByRole('heading', { name: 'Paper workflow' })).toBeVisible();
  const hint = button(page, 'Dismiss gesture hint');
  if (await hint.isVisible()) await hint.click();
  return panels;
}

test('frames existing objects or a canvas area, then edits and restores the named paper panels', async ({ page }, testInfo) => {
  await openPanelFixture(page);
  await page.getByLabel('Select an item').selectOption('1');
  await button(page, 'Figure panels').click();
  const manager = page.getByRole('dialog', { name: 'Figure panels' });
  await button(manager, 'Frame selection').click();
  await expect(manager.getByLabel('Panel label')).toHaveValue('A');
  await manager.getByLabel('Panel name').fill('Intake panel');
  await button(manager, 'Apply panel changes').click();
  await button(manager, 'Draw panel').click();
  await expect(canvas(page)).toBeFocused();
  await stroke(page, [[485, 120], [725, 305]]);
  await expect(manager.getByLabel('Panel label')).toHaveValue('B');
  await manager.getByLabel('Panel name').fill('Checks panel');
  await button(manager, 'Apply panel changes').click();
  await manager.getByText('Exact bounds', { exact: true }).click();
  const width = manager.getByRole('textbox', { name: 'Panel width', exact: true });
  await width.fill('5');
  await expect(button(manager, 'Apply panel changes')).toBeDisabled();
  await width.fill('246');
  await button(manager, 'Apply panel changes').click();
  await button(manager, 'Done').click();
  await expect(button(page, 'Figure panels')).toBeFocused();
  const panels = canvas(page).locator('[data-panel-id]');
  await expect(panels).toHaveCount(2);
  const second = panels.locator('rect').last();
  await expect(second).toHaveAttribute('width', '246');
  await button(page, 'Undo drawing').click();
  expect(Number(await second.getAttribute('width'))).toBeCloseTo(240, 0);
  await button(page, 'Redo drawing').click();
  await expect(second).toHaveAttribute('width', '246');

  const data = await download(page, 'Save editable file');
  const { entries: [record] } = await openDrawingFile(new File([data.bytes], data.name));
  expect(record.panels.map(({ name, label }) => [name, label])).toEqual([['Intake panel', 'A'], ['Checks panel', 'B']]);
  await button(page, 'Close diagram').click();
  await page.getByRole('button', { name: /^Paper workflow / }).click();
  await expect(panels).toHaveCount(2);
  await expect(second).toHaveAttribute('width', '246');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('paper-workflow.strata-diagram'), data.bytes);
    await page.screenshot({ path: testInfo.outputPath('paper-panels-canvas.png') });
  }
  await button(page, 'Figure panels').click();
  await manager.getByLabel('Manage panel').selectOption('2');
  await button(manager, 'Export this panel').click();
  const exportArea = page.getByLabel('Export area');
  const filename = page.getByLabel('File name');
  await expect(exportArea).toHaveValue('2');
  await expect(button(page, 'SVG')).toHaveAttribute('aria-pressed', 'true');
  await expect(filename).toHaveValue('Paper workflow - B');
  await exportArea.selectOption('1');
  await expect(filename).toHaveValue('Paper workflow - A');
  await exportArea.selectOption('drawing');
  await expect(filename).toHaveValue('Paper workflow');
  await filename.fill('Meeting copy');
  await exportArea.selectOption('2');
  await expect(filename).toHaveValue('Meeting copy');
  await button(page, 'Close dialog').click();
  await button(page, 'Figure panels').click();
  await manager.getByLabel('Show panel guides on canvas').uncheck();
  await button(manager, 'Done').click();
  await expect(panels).toHaveCount(0);
});

test('downloads a panel of a long drawing with its label and a UTF-8 bounded filename', async ({ page }) => {
  const title = '港湾計器の保守記録'.repeat(8) + '第二区画巡視';
  const panel = { id: 1, name: 'Verification', label: '測定点の清浄度', x: 244, y: 30, width: 186, height: 122 };
  const item = boxItem(1, 'shape', 'rectangle', { x: 274, y: 58, width: 120, height: 62 }, diagramDefaults, 'Verify');
  const project = await packDrawingFile('project', [{ kind: 'project', name: title, objects: [item], panels: [panel] }], new Map());
  await page.goto('./en.html?tool=diagram&view=projects');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').press('Enter')]);
  await chooser.setFiles({ name: title + '.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await project.arrayBuffer()) });
  const heading = page.getByRole('heading', { name: title, exact: true });
  await expect(heading).toBeVisible();

  await button(page, 'Figure panels').click();
  await button(page, 'Export this panel').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  const fullStem = title + ' - ' + panel.label;
  await expect(dialog.getByLabel('File name')).toHaveValue(fullStem);
  const svg = await download(page, 'Download figure');
  expect(svg.name).toBe(title.slice(0, 70) + ' - ' + panel.label + '.svg');
  expect(Buffer.byteLength(svg.name)).toBe(238);
  const markup = svg.bytes.toString('utf8');
  expect(markup).toContain('<title>' + fullStem + '</title>');
  expect(markup).toContain('viewBox="244 30 186 122"');
  expect(markup).toContain('>Verify</text>');
  await expect(heading).toBeVisible();
});

test('exports one bilingual panel and their combined crop as SVG, raster and a native-size PDF', async ({ page }, testInfo) => {
  await openPanelFixture(page, true);
  const exporter = () => button(page, 'Export').click();
  await button(page, 'Figure panels').click();
  await page.getByLabel('Manage panel').selectOption('1');
  await button(page, 'Export this panel').click();
  const panelExport = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  await expect(panelExport.getByRole('group', { name: 'Keep editing', exact: true })).toHaveCount(0);
  await expect(panelExport.locator('.diagram-format-option')).toHaveCount(3);
  await expect(button(panelExport, 'SVG')).toHaveAttribute('aria-pressed', 'true');
  await expect(panelExport.getByLabel('Export area')).toHaveValue('1');
  const svg = await download(page, 'Download figure');
  const cropped = await page.evaluate(async (markup) => {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml');
    const image = svg.querySelector('image');
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image.getAttribute('href').split(',').at(-1)),
      (char) => char.charCodeAt(0))], { type: 'image/png' }));
    const surface = document.createElement('canvas');
    surface.width = bitmap.width; surface.height = bitmap.height;
    const context = surface.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, surface.width, surface.height).data;
    const colors = new Set();
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] === 255) colors.add(pixels.slice(i, i + 3).join(','));
    bitmap.close();
    return { viewBox: svg.documentElement.getAttribute('viewBox'), width: surface.width, colors: [...colors],
      text: [...svg.querySelectorAll('text')].map((node) => node.textContent).join(' ') };
  }, svg.bytes.toString());
  expect(cropped).toEqual({ viewBox: '110 120 240 185', width: 50, colors: ['239,195,77'], text: '数据输入 A' });

  await exporter();
  await expect(button(page, 'FellowEra')).toBeVisible();
  await expect(button(page, 'PowerPoint (PPTX)')).toBeVisible();
  await button(page, 'PNG').click();
  await page.getByLabel('Export area').selectOption('combined');
  await page.getByLabel('Image size').selectOption('native');
  await expect(page.getByText('615 × 185 px', { exact: false })).toBeVisible();
  await page.getByLabel('Transparent background').check();
  const png = await download(page, 'Download figure');
  const raster = await page.evaluate(async (encoded) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const c = canvas.getContext('2d');
    c.drawImage(bitmap, 0, 0);
    const pixel = (x) => [...c.getImageData(x, 142, 1, 1).data];
    bitmap.close();
    return { width: canvas.width, height: canvas.height, left: pixel(230), gap: pixel(300), right: pixel(400) };
  }, png.bytes.toString('base64'));
  expect(raster).toEqual({ width: 615, height: 185, left: [49, 94, 168, 255], gap: [0, 0, 0, 0], right: [49, 94, 168, 255] });

  await exporter();
  await button(page, 'PDF').click();
  await page.getByLabel('Export area').selectOption('combined');
  await page.getByLabel('Figure width').selectOption('180');
  const pdf = await download(page, 'Download figure');
  const decoded = await PDFDocument.load(pdf.bytes);
  expect(decoded.getPageCount()).toBe(1);
  expect(decoded.getPage(0).getWidth()).toBeCloseTo(180 / 25.4 * 72, 3);
  expect(decoded.getPage(0).getHeight()).toBeCloseTo(180 / 25.4 * 72 * 185 / 615, 3);
  const reader = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const doc = await reader.promise;
    const words = (await (await doc.getPage(1)).getTextContent()).items.map((item) => item.str).join(' ');
    expect(words).toContain('数据输入');
    expect(words).toContain('Validation');
    expect(words).not.toMatch(/Draft only|Hidden note/);
  } finally { await reader.destroy(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('panel-a.svg'), svg.bytes);
    await writeFile(testInfo.outputPath('paper-panels.png'), png.bytes);
    await writeFile(testInfo.outputPath('paper-panels.pdf'), pdf.bytes);
  }
});

async function openPages(page) {
  await button(page, 'Pages').click();
  const dialog = page.getByRole('dialog', { name: 'Drawing pages' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function renamePage(dialog, name) {
  await dialog.getByLabel('Page name').fill(name);
  await button(dialog, 'Rename page').click();
}

test('keeps separate drawing pages and their undo history across page switching and local reopen', async ({ page, context }, testInfo) => {
  await openPanelFixture(page, true);
  const firstView = await canvas(page).getAttribute('viewBox');
  let manager = await openPages(page);
  await renamePage(manager, 'Intake & 审核');
  await button(manager, 'Duplicate page').click();
  await expect(button(page, 'Pages')).toBeFocused();
  await expect(canvas(page).locator('[data-panel-id]')).toHaveCount(2);
  await button(page, 'Layers').click();
  const layers = page.getByRole('dialog', { name: 'Layers' });
  await button(layers, 'Show layer Draft').click();
  await button(layers, 'Done').click();
  await expect(canvas(page).getByText('Hidden note', { exact: true })).toBeVisible();
  manager = await openPages(page);
  await renamePage(manager, 'Review & Validation');
  const second = await manager.getByLabel('Current page').inputValue();
  await button(manager, 'Move earlier').click();
  await expect(manager.getByLabel('Current page').locator('option')).toHaveText(['1 · Review & Validation', '2 · Intake & 审核']);
  await button(manager, 'Done').click();

  await button(page, 'Text').click();
  await page.mouse.click(...(await positions(page, [[380, 340]]))[0]);
  const label = page.locator('.diagram-inline-text');
  await label.getByLabel('Label text').fill('Reviewed');
  await button(label, 'Apply label').click();
  await expect(canvas(page).getByText('Reviewed', { exact: true })).toBeVisible();
  await button(page, 'Zoom in drawing').click();
  const reviewView = await canvas(page).getAttribute('viewBox');
  expect(reviewView).not.toBe(firstView);

  manager = await openPages(page);
  await manager.getByLabel('Current page').selectOption('first');
  await expect(canvas(page).getByText('Reviewed', { exact: true })).toHaveCount(0);
  await expect(canvas(page).getByText('Hidden note', { exact: true })).toHaveCount(0);
  await expect(canvas(page)).toHaveAttribute('viewBox', firstView);
  manager = await openPages(page);
  await manager.getByLabel('Current page').selectOption(second);
  await expect(canvas(page)).toHaveAttribute('viewBox', reviewView);
  await expect(canvas(page).getByText('Hidden note', { exact: true })).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(canvas(page).getByText('Reviewed', { exact: true })).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(canvas(page).getByText('Reviewed', { exact: true })).toBeVisible();

  manager = await openPages(page);
  await button(manager, 'New page').click();
  await expect(canvas(page).locator('[data-figure-id]')).toHaveCount(0);
  await expect(canvas(page).locator('[data-panel-id]')).toHaveCount(0);
  manager = await openPages(page);
  await button(manager, 'Remove page').click();
  await button(manager, 'Cancel').click();
  await expect(manager.getByLabel('Current page').locator('option')).toHaveCount(3);
  await button(manager, 'Remove page').click();
  await button(manager, 'Delete this page').click();
  manager = await openPages(page);
  await expect(manager.getByLabel('Current page').locator('option')).toHaveCount(2);
  await manager.getByLabel('Current page').selectOption(second);

  const file = await download(page, 'Save editable file');
  const { entries: [saved], assets } = await openDrawingFile(new File([file.bytes], file.name));
  expect(saved.pages.map(({ id, name }) => [id, name])).toEqual([[second, 'Review & Validation'], ['first', 'Intake & 审核']]);
  expect(saved.activePageId).toBe(second);
  expect(saved.pages[0].settings.view).not.toEqual(saved.pages[1].settings.view);
  expect(saved.pages.map(({ panels }) => panels.length)).toEqual([2, 2]);
  expect(assets.size).toBe(1);
  const [attachmentId] = assets.keys();
  expect(saved.pages.map(({ objects }) => objects.find(({ kind }) => kind === 'image').asset)).toEqual([attachmentId, attachmentId]);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('review-pages.strata-diagram'), file.bytes);
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto('./?lang=en&tool=diagram');
  await expect(canvas(reopened).getByText('Reviewed', { exact: true })).toBeVisible();
  await expect(canvas(reopened)).toHaveAttribute('viewBox', reviewView);
  manager = await openPages(reopened);
  await expect(manager.getByLabel('Current page')).toHaveValue(second);
  await expect(manager.getByLabel('Current page').locator('option')).toHaveText(['1 · Review & Validation', '2 · Intake & 审核']);
  if (process.env.STRATA_SAVE_EVIDENCE) await reopened.screenshot({ path: testInfo.outputPath('managed-pages.png') });
});

test('keeps a selected drawing panel when switching from SVG to PDF and accepts all pages explicitly', async ({ page }) => {
  const figure = (id, x, label) => boxItem(id, 'shape', 'rectangle', { x, y: 42, width: 190, height: 72 }, diagramDefaults, label);
  const panel = { id: 1, name: 'Front inspection', label: 'P', x: 10, y: 20, width: 230, height: 114 };
  const first = { id: 'first', name: 'Inspection', panels: [panel], objects: [figure(1, 25, 'Review panel'), figure(2, 350, 'Outside crop')] };
  const other = { id: '267016e44e094950ae512c08403de249', name: 'Internal notes', objects: [figure(1, 25, 'Internal only')] };
  const source = await packDrawingFile('project', [{ name: 'Station Review', pages: [first, other], activePageId: first.id }], new Map());
  await page.goto('./en.html?tool=diagram&view=projects');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').press('Enter')]);
  await picker.setFiles({ name: 'Station Review.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await source.arrayBuffer()) });
  await expect(page.getByRole('heading', { name: 'Station Review', exact: true })).toBeVisible();

  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  const pageScope = dialog.getByLabel('Pages to export');
  const area = dialog.getByLabel('Export area');
  async function choosePanel() {
    await button(page, 'Export').press('Enter');
    await button(dialog, 'PDF').press('Enter');
    await expect(pageScope).toHaveValue('all');
    await button(dialog, 'SVG').press('Enter');
    await area.selectOption('1');
    await button(dialog, 'PDF').press('Enter');
    await expect(pageScope).toHaveValue('current');
    await expect(area).toHaveValue('1');
  }
  await choosePanel();
  const cropped = await download(page, 'Download figure');
  const reader = getDocument({ data: new Uint8Array(cropped.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await reader.promise;
    expect(pdf.numPages).toBe(1);
    const text = (await (await pdf.getPage(1)).getTextContent()).items.map(({ str }) => str).join(' ');
    expect(text).toContain('Review panel');
    expect(text).not.toMatch(/Outside crop|Internal only/);
  } finally { await reader.destroy(); }

  await choosePanel();
  await pageScope.selectOption('all');
  await button(dialog, 'SVG').press('Enter');
  await expect(pageScope).toHaveValue('all');
  await expect(area).toBeHidden();
  await pageScope.selectOption('current');
  await expect(area).toHaveValue('1');
  await pageScope.selectOption('all');
  await button(dialog, 'PDF').press('Enter');
  await expect(pageScope).toHaveValue('all');
  const combined = await download(page, 'Download figure');
  expect((await PDFDocument.load(combined.bytes)).getPageCount()).toBe(2);
});

test('exports ordered drawing pages as editable draw.io and PowerPoint, and as bookmarked PDF', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openPanelFixture(page, true);
  const original = await download(page, 'Save editable file');
  const { entries: [record], assets } = await openDrawingFile(new File([original.bytes], original.name));
  const [picture] = record.objects.filter(({ kind }) => kind === 'image');
  const graph = buildFlow(['Fallback start', 'Fallback check']);
  const fallbackPicture = { ...picture, id: 21, x: 220, y: 410 };
  const first = { id: 'first', name: 'Fallback & steps', objects: [...graph, fallbackPicture] };
  const separator = { id: '15c306e44e094950ae512c08403de249', name: 'Separator', objects: [] };
  const intake = { ...record, id: '267016e44e094950ae512c08403de249', name: '输入 · Intake' };
  const pages = [first, separator, intake];
  const project = await packDrawingFile('project', [{ name: 'Workflow pages', pages, activePageId: intake.id }], assets);
  await button(page, 'Close diagram').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await chooser.setFiles({ name: 'workflow-pages.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await project.arrayBuffer()) });
  await expect(canvas(page).getByText('数据输入', { exact: true })).toBeVisible();
  await expect(canvas(page).getByText('Fallback start', { exact: true })).toHaveCount(0);
  await expect(canvas(page).locator('[data-panel-id]')).toHaveCount(2);
  const offsite = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== new URL(page.url()).origin || request.method() !== 'GET')) offsite.push(url.href);
  });

  await button(page, 'Export').click();
  await expect(page.getByLabel('Pages to export')).toHaveValue('all');
  const pptx = await download(page, 'Download PPTX');
  const { files, parts: [order, slide1, slide2, slide3, relations1, relations3] } = await presentationParts(pptx.bytes, [
    'ppt/presentation.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml', 'ppt/slides/slide3.xml',
    'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/_rels/slide3.xml.rels',
  ]);
  expect(order.match(/<p:sldId /g)).toHaveLength(3);
  expect(slide1).toContain('name="Fallback &amp; steps"');
  expect(slide1).toContain('<p:cxnSp>');
  expect(slide1).toContain('<a:t>Fallback check</a:t>');
  expect(slide2).toContain('name="Separator"');
  expect(slide2).not.toMatch(/<p:(sp|pic|cxnSp)>/);
  expect(slide3).toContain('name="输入 · Intake"');
  expect(slide3).toContain('<a:t>数据输入</a:t>');
  expect(slide3).not.toContain('Hidden note');
  expect(files.filter((path) => path.startsWith('ppt/media/'))).toEqual(['ppt/media/image1.png']);
  expect(relations1).toContain('../media/image1.png');
  expect(relations3).toContain('../media/image1.png');

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  await page.getByLabel('Include hidden layers the recipient can reveal').check();
  const drawio = await download(page, 'Download editable file');
  const diagrams = await page.evaluate((xml) => [...new DOMParser().parseFromString(xml, 'application/xml').querySelectorAll('diagram')].map((node) => ({
    id: node.id, name: node.getAttribute('name'), count: node.querySelectorAll('mxCell[vertex="1"]').length,
    hidden: node.querySelector('mxCell[visible="0"]')?.getAttribute('value') ?? null,
  })), drawio.bytes.toString());
  expect(diagrams.map(({ id, name }) => [id, name])).toEqual(pages.map(({ id, name }) => [id, name]));
  expect(diagrams.map(({ count }) => count)).toEqual([3, 0, 5]);
  expect(diagrams.map(({ hidden }) => hidden)).toEqual([null, null, 'Draft']);

  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const read = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const doc = await read.promise;
    expect(doc.numPages).toBe(3);
    expect((await doc.getOutline()).map(({ title }) => title)).toEqual(pages.map(({ name }) => name));
    const content = [];
    for (const number of [1, 2, 3]) content.push((await (await doc.getPage(number)).getTextContent()).items.map(({ str }) => str).join(' '));
    expect(content[0]).toContain('Fallback check');
    expect(content[1]).toBe('');
    expect(content[2]).toContain('数据输入');
    expect(content[2]).not.toMatch(/Hidden note|Fallback/);
  } finally { await read.destroy(); }

  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  await page.getByLabel('Pages to export').selectOption('current');
  await page.getByLabel('Export area').selectOption('1');
  await page.getByLabel('Figure width').selectOption('custom');
  await page.getByLabel('Width (mm)').fill('88.9');
  const single = await download(page, 'Download figure');
  const singlePdf = await PDFDocument.load(single.bytes);
  expect(singlePdf.getPageCount()).toBe(1);
  expect(singlePdf.getPage(0).getWidth()).toBeCloseTo(252, 3);

  await button(page, 'Export').click();
  await button(page, 'SVG').click();
  await page.getByLabel('Figure width').selectOption('custom');
  await page.getByLabel('Width (mm)').fill('183');
  const svg = await download(page, 'Download figure');
  expect(svg.bytes.toString()).toMatch(/width="183mm"/);
  expect(svg.bytes.toString()).toContain('数据输入');
  expect(svg.bytes.toString()).not.toContain('Fallback start');

  await button(page, 'Export').click();
  await button(page, 'PNG').click();
  await page.getByLabel('Image size').selectOption('custom');
  await page.getByLabel('Width (mm)').fill('132');
  const png = await download(page, 'Download figure');
  expect(png.bytes.readUInt32BE(16)).toBe(1560);
  expect(density(png.bytes)).toEqual([11811, 11811, 1]);
  expect(offsite).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('workflow-pages.pptx'), pptx.bytes);
    await writeFile(testInfo.outputPath('workflow-pages.drawio'), drawio.bytes);
    await writeFile(testInfo.outputPath('workflow-pages.pdf'), pdf.bytes);
    await writeFile(testInfo.outputPath('intake-panel.pdf'), single.bytes);
    await writeFile(testInfo.outputPath('intake-183mm.svg'), svg.bytes);
    await writeFile(testInfo.outputPath('intake-132mm.png'), png.bytes);
  }
});

test('exports a German decimal print width at its actual size', async ({ page }) => {
  await page.goto('./en.html');
  await button(page, 'Diagram Studio').click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.diagram-home'), 'Open drawing file').click()]);
  await picker.setFiles({ name: 'dispatch.mmd', mimeType: 'text/plain',
    buffer: Buffer.from('flowchart LR\n A["Receive material"] --> B["Count units"]\n') });
  const review = page.getByRole('dialog', { name: 'Build from text', exact: true });
  await button(review, 'Review and preview').click();
  await button(review, 'Insert flowchart').click();
  await expect(canvas(page).getByText('Count units', { exact: true })).toBeVisible();
  const language = page.locator('.language-picker');
  await language.locator('summary').press('Enter');
  await language.getByRole('link', { name: 'Deutsch', exact: true }).press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await button(page.locator('.diagram-main-actions'), 'Exportieren').click();
  const dialog = page.getByRole('dialog', { name: 'Zeichnung exportieren', exact: true });
  await button(dialog, 'PDF').click();
  const figureWidth = dialog.getByLabel('Abbildungsbreite');
  await expect(figureWidth.locator('option')).toHaveText([
    '85 mm · Einspaltig', '180 mm · Zweispaltig', 'Benutzerdefinierte Druckbreite', 'Zeichnungsgröße',
  ]);
  await figureWidth.selectOption('custom');
  const width = dialog.getByRole('textbox', { name: 'Breite (mm)', exact: true });
  await width.fill('');
  await width.pressSequentially('42,5');
  await expect(width).toHaveValue('42,5');
  const result = await download(page, 'Abbildung herunterladen');
  const pdf = await PDFDocument.load(result.bytes);
  expect(pdf.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(42.5, 3);
});

test('preflights tall PDF figure dimensions before export in German', async ({ page }) => {
  await page.goto('./en.html?tool=diagram&view=projects');
  const source = '<mxfile><diagram name="Vertical stations"><mxGraphModel><root>' +
    '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
    [50, 3120].map((y, index) => `<mxCell id="${index + 2}" parent="1" vertex="1" value="${index ? 'Outlet' : 'Intake'}" ` +
      'style="rectangle;strokeWidth=1;">' + `<mxGeometry x="80" y="${y}" width="110" height="70" as="geometry"/></mxCell>`).join('') +
    '</root></mxGraphModel></diagram></mxfile>';
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await picker.setFiles({ name: 'Vertical stations.drawio', mimeType: 'application/xml', buffer: Buffer.from(source) });
  const review = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  await button(review, 'Open as new drawing').click();
  await expect(canvas(page).getByText('Intake', { exact: true })).toBeVisible();
  await page.locator('.language-picker summary').press('Enter');
  await page.locator('.language-picker').getByRole('link', { name: 'Deutsch', exact: true }).press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await button(page.locator('.diagram-main-actions'), 'Exportieren').click();
  const dialog = page.getByRole('dialog', { name: 'Zeichnung exportieren', exact: true });
  await button(dialog, 'PDF').click();
  const size = dialog.getByLabel('Abbildungsbreite');
  const submit = button(dialog, 'Abbildung herunterladen');
  await expect(size).toHaveValue('180');
  await expect(size).toHaveAttribute('aria-invalid', 'true');
  await expect(size).toHaveAccessibleDescription('Abbildungsbreite ≤ 127,39 mm');
  await expect(submit).toBeDisabled();
  await size.selectOption('custom');
  const width = dialog.getByRole('textbox', { name: 'Breite (mm)', exact: true });
  await expect(width).toHaveAccessibleDescription('Die Druckbreite muss zwischen 1 und 127,39 mm liegen.');
  await width.fill('127,4');
  await expect(submit).toBeDisabled();
  await width.fill('127,39');
  await expect(submit).toBeEnabled();
  await size.selectOption('85');
  await expect(size).not.toHaveAttribute('aria-invalid');
  await expect(dialog.getByRole('status')).toHaveCount(0);
  const saved = await download(page, 'Abbildung herunterladen');
  const pdf = await PDFDocument.load(saved.bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 3);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(4803.84, 2);
});

test('opens drawing pages by touch at 320px with the canvas clear of the gesture hint', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL,
    viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh&tool=diagram');
    await button(page, '新建绘图').tap();
    const hint = button(page, '关闭操作提示');
    await expect(hint).toBeHidden();
    const pages = button(page, '页面');
    await pages.tap();
    const drawer = page.getByRole('dialog', { name: '绘图页面', exact: true });
    await expect(drawer).toBeVisible();
    const add = button(drawer, '新建页面');
    expect((await add.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await add.tap();
    await expect(drawer).toBeHidden();
    await expect(hint).toBeHidden();
    await pages.tap();
    await expect(drawer.getByLabel('当前页').locator('option')).toHaveCount(2);
    await expect(drawer.getByLabel('页名')).toHaveValue('第 2 页');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  } finally { await context.close(); }
});

test('leaves room to draw by touch on the first screen of a short phone', async ({ browser, baseURL }, testInfo) => {
  const viewport = { width: 320, height: 568 };
  for (const language of ['en', 'ar']) {
    const context = await browser.newContext({ baseURL, viewport, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      await page.goto('./' + language + '.html?tool=diagram');
      await button(page, language === 'ar' ? 'رسم جديد' : 'New drawing').tap();
      const boardView = canvas(page);
      await expect(boardView).toBeVisible();
      const board = await boardView.boundingBox();
      expect(viewport.height - board.y).toBeGreaterThanOrEqual(100);

      const compactTools = page.locator('.discovery-compact-nav');
      const toolMenu = compactTools.locator('summary');
      await expect(toolMenu).toBeVisible();
      const menu = await toolMenu.boundingBox();
      expect(menu.height).toBeGreaterThanOrEqual(40);
      expect(menu.width).toBeGreaterThanOrEqual(44);
      await toolMenu.tap();
      const options = compactTools.locator('.discovery-tool-options');
      await expect(options).toBeVisible();
      await expect(button(options, language === 'ar' ? 'استوديو المخططات' : 'Diagram Studio')).toBeVisible();
      const navigation = await options.locator(':scope > :is(button,a)')
        .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
      expect(navigation.length).toBeGreaterThan(4);
      for (const bounds of navigation) {
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(viewport.width);
      }
      await toolMenu.tap();

      const actions = page.locator('.diagram-main-actions');
      const targets = await actions.getByRole('button').evaluateAll((buttons) => buttons.map((action) => action.getBoundingClientRect().toJSON()));
      expect(targets).toHaveLength(5);
      for (const bounds of targets) {
        expect(bounds.y).toBe(targets[0].y);
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(viewport.width);
      }

      await button(page, language === 'ar' ? 'قلم عادي' : 'Plain pen').tap();
      const drawing = await boardView.boundingBox();
      const point = { x: drawing.x + drawing.width / 2, y: drawing.y + 74 };
      expect(await boardView.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point)).toBe(true);
      await page.touchscreen.tap(point.x, point.y);
      await expect(objects(page, 'ink')).toHaveCount(0);
      const touch = await context.newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      for (const progress of [.3, .65, 1]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove',
          touchPoints: [{ x: point.x + 48 * progress, y: point.y + 12 * progress }] });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(objects(page, 'ink')).toHaveCount(1);
      const exportDrawing = button(actions, language === 'ar' ? 'تصدير' : 'Export');
      await expect(exportDrawing).toBeEnabled();
      const saved = await download(page, language === 'ar' ? 'حفظ الملف القابل للتحرير' : 'Save editable file');
      const { entries: [project] } = await openDrawingFile(new File([saved.bytes], saved.name));
      expect(project.objects.map(({ kind }) => kind)).toEqual(['ink']);
      if (language === 'ar') {
        await exportDrawing.tap();
        const dialog = page.getByRole('dialog', { name: 'تصدير الرسم', exact: true });
        await expect(dialog, 'The first tap on Export after a pen stroke should open the dialog').toBeVisible();
        const downloadFigure = button(dialog, 'تنزيل الرسم');
        for (const format of ['PNG', 'PDF', 'SVG']) {
          const choice = button(dialog, format);
          await choice.tap();
          await expect(choice).toHaveAttribute('aria-pressed', 'true');
          await expect(downloadFigure).toBeEnabled();
        }
        const [file] = await Promise.all([page.waitForEvent('download'), downloadFigure.tap()]);
        expect(file.suggestedFilename()).toMatch(/\.svg$/u);
        const markup = await readFile(await file.path(), 'utf8');
        const svg = await page.evaluate((text) => {
          const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
          return { xmlns: root.namespaceURI, name: root.localName, paths: root.querySelectorAll('g > path[d]').length };
        }, markup);
        expect(svg).toEqual({ xmlns: 'http://www.w3.org/2000/svg', name: 'svg', paths: 1 });
        if (process.env.STRATA_SAVE_EVIDENCE) await file.saveAs(testInfo.outputPath('arabic-drawing.svg'));

        await button(page, 'إغلاق المخطط').tap();
        const name = '\u2068' + project.name + '\u2069';
        await expect(page.locator('.diagram-home-projects li')).toMatchAriaSnapshot(`
          - listitem:
            - button "تنزيل ${name}"
            - button "حذف ${name}"
        `);
      }
    } finally { await context.close(); }
  }
});

test('keeps a drawing library backup readable and reachable on a short RTL screen with enlarged text', async ({ browser, baseURL }, testInfo) => {
  const type = browser.browserType();
  test.skip(type.name() !== 'chromium', 'This regression uses Chromium’s minimum font setting.');
  const options = testInfo.project.use.launchOptions || {};
  const enlarged = await type.launch({ ...options, args: [...(options.args || []), '--blink-settings=minimumFontSize=22'] });
  try {
    const context = await enlarged.newContext({ baseURL, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto('./ar.html?tool=diagram');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const gallery = page.locator('.diagram-home');
    const backup = button(gallery, 'نسخ الأشكال والقوالب احتياطيًا');
    await expect(backup).toBeDisabled();

    const name = 'نسخة المراجعة';
    const label = 'مسار ٤٢';
    const shape = boxItem(1, 'shape', 'rectangle', { x: 30, y: 60, width: 100, height: 46 }, diagramDefaults, label);
    const library = await packDrawingFile('library', [{ kind: 'template', name, objects: [shape] }], new Map());
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(gallery, 'فتح ملف رسم').tap()]);
    await picker.setFiles({ name: 'review.strata-library', mimeType: library.type, buffer: Buffer.from(await library.arrayBuffer()) });
    await expect(page.getByText('استُورد الملف إلى مكتبة الأشكال والقوالب المحلية.', { exact: true })).toBeVisible();
    await expect(backup).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    const fit = await backup.evaluate((control) => {
      const surface = control.closest('.workspace');
      const bounds = control.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(control);
      return {
        horizontalOverflow: surface.scrollWidth - surface.clientWidth,
        controlFits: bounds.left >= 0 && bounds.right <= innerWidth,
        labelFits: [...text.getClientRects()].every((rect) =>
          rect.left >= Math.max(0, bounds.left) && rect.right <= Math.min(innerWidth, bounds.right)),
      };
    });
    expect(fit).toEqual({ horizontalOverflow: 0, controlFits: true, labelFits: true });

    const [file] = await Promise.all([page.waitForEvent('download'), backup.tap()]);
    const bytes = await readFile(await file.path());
    const reopened = await openDrawingFile(new File([bytes], file.suggestedFilename()));
    expect(reopened.type).toBe('library');
    expect(reopened.entries.map((entry) => [entry.kind, entry.name, entry.objects[0].label])).toEqual([['template', name, label]]);
    if (process.env.STRATA_SAVE_EVIDENCE) await file.saveAs(testInfo.outputPath('rtl-gallery-backup.strata-library'));
  } finally { await enlarged.close(); }
});

test('opens inline drawing text on one canvas tap and accepts the next action', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./en.html?tool=diagram');
    await button(page, 'New drawing').tap();
    await button(page, 'Text').tap();

    const board = canvas(page);
    const point = await board.evaluate((element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { x: (left + right) / 2, y: (Math.max(top, 0) + Math.min(bottom, innerHeight - 52)) / 2 };
    });
    expect(await board.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point)).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    const label = page.locator('.diagram-inline-text');
    const text = label.getByRole('textbox', { name: 'Label text' });
    const placed = objects(page, 'text');
    await expect(label).toBeVisible();
    await text.fill('Placed by touch');
    await button(label, 'Apply label').tap();
    await expect(label).toHaveCount(0);
    await expect(placed).toHaveText(/^Placed\s*by\s*touch$/);

    await button(page, 'Style').tap();
    const style = page.getByRole('complementary', { name: 'Style and layout', exact: true });
    await button(style, 'Edit label').tap();
    const dialog = page.getByRole('dialog', { name: 'Edit diagram label', exact: true });
    const dialogText = dialog.getByRole('textbox', { name: 'Label text' });
    await expect(dialogText).toHaveValue('Placed by touch');
    await dialogText.fill('Discard this draft');
    await button(dialog, 'Cancel').tap();
    await expect(dialog).toHaveCount(0);
    await expect(placed).toHaveText(/^Placed\s*by\s*touch$/);

    await board.press('t');
    await board.press('Enter');
    await expect(text).toBeFocused();
    await page.keyboard.type('Placed by keyboard');
    await expect(text).toHaveValue('Placed by keyboard');
    await button(label, 'Apply label').press('Enter');
    await expect(label).toHaveCount(0);
    const saved = await download(page, 'Save editable file');
    const { entries: [project] } = await openDrawingFile(new File([saved.bytes], saved.name));
    expect(project.objects.map(({ kind, label }) => [kind, label])).toEqual([
      ['text', 'Placed by touch'], ['text', 'Placed by keyboard'],
    ]);
  } finally { await context.close(); }
});

const detailPageId = '267016e44e094950ae512c08403de249';
const missingPageId = '15c306e44e094950ae512c08403de249';

async function openLinkedPagesFixture(page, withLinks = false, language = 'en', extraPageName = 'Appendix') {
  await page.goto('./?lang=' + language + '&tool=diagram');
  const english = language === 'en';
  const source = { id: 'first', name: 'Overview', objects: buildFlow(['Review gate', 'Continue']) };
  const detail = { id: detailPageId, name: 'Details', objects: buildFlow(['详细步骤', 'Validation']) };
  const extra = { id: '977016e44e094950ae512c08403de243', name: extraPageName, objects: [] };
  const assets = new Map();
  if (withLinks) {
    const pixels = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 60;
      canvas.height = 30;
      const paint = canvas.getContext('2d');
      paint.fillStyle = '#c79428'; paint.fillRect(0, 0, 60, 30);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const asset = { id: '66d24eabef184865911816ca45404cd7', kind: 'image', name: 'reference.png', width: 60, height: 30,
      blob: new Blob([Buffer.from(pixels, 'base64')], { type: 'image/png' }) };
    const hidden = boxItem(10, 'shape', 'rectangle', { x: 100, y: 340, width: 180, height: 66 }, diagramDefaults, 'Hidden link');
    assets.set(asset.id, asset);
    source.objects[0].targetPageId = detailPageId;
    source.objects[1].targetPageId = missingPageId;
    source.objects.push({ ...boxItem(8, 'image', null, { x: 300, y: 270, width: 120, height: 60 }), asset: asset.id, targetPageId: detailPageId });
    source.objects.push({ ...hidden, layerId: 9, targetPageId: detailPageId });
    source.layers = [{ id: 0, name: null }, { id: 9, name: 'Hidden draft', hidden: true }];
    detail.objects[0].targetPageId = 'first';
    detail.name = '现场 & Details';
  }
  const pages = withLinks ? [detail, source, extra] : [source, detail, extra];
  const data = await packDrawingFile('project', [{ name: 'Audit route', pages, activePageId: source.id }], assets);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, english ? 'Open drawing file' : '打开本地文件').click()]);
  await chooser.setFiles({ name: 'audit-route.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await data.arrayBuffer()) });
  await expect(canvas(page).getByText('Review gate', { exact: true })).toBeVisible();
  const dismiss = button(page, english ? 'Dismiss gesture hint' : '关闭操作提示');
  if (await dismiss.isVisible()) await dismiss.click();
}

test('scopes arrow and deletion shortcuts to the drawing workspace', async ({ page }) => {
  await openLinkedPagesFixture(page);
  const workbench = canvas(page);
  const shape = workbench.locator('g[data-figure-id="1"]');
  const position = () => shape.evaluate((element) => element.getBBox().x);
  await page.getByLabel('Select an item').selectOption('1');
  const before = await position();
  const languages = page.locator('.workspace-utilities .language-picker');
  const trigger = languages.locator('summary');
  await trigger.press('Enter');
  await expect(languages).toHaveAttribute('open');
  await trigger.press('ArrowRight');
  expect(await position()).toBeCloseTo(before, 5);
  await trigger.press('Delete');
  await expect(shape).toBeVisible();
  await trigger.press('Escape');

  await workbench.press('ArrowRight');
  await expect.poll(position).toBeCloseTo(before + 2, 5);
  await workbench.press('Delete');
  await expect(shape).toHaveCount(0);
});

test('keeps keyboard focus in drawing history controls at the last undo and redo', async ({ page }) => {
  await openLinkedPagesFixture(page, false, 'zh');
  const board = canvas(page);
  const shape = board.locator('g[data-figure-id="1"]');
  const position = () => shape.evaluate((element) => element.getBBox().x);
  const original = await position();
  const tools = page.getByRole('group', { name: '编辑与帮助', exact: true });
  const undo = button(tools, '撤销绘图');
  const redo = button(tools, '重做绘图');
  const item = page.getByRole('combobox', { name: '选择图形', exact: true });
  await item.selectOption('1');
  await expect(item).toHaveValue('1');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await board.press('ArrowRight');
  await expect.poll(position).toBeCloseTo(original + 2, 5);
  await board.press('ArrowRight');
  await expect.poll(position).toBeCloseTo(original + 4, 5);

  await undo.press('Enter');
  await expect(undo).toBeFocused();
  await expect.poll(position).toBeCloseTo(original + 2, 5);
  await page.keyboard.press('Enter');
  await expect(undo).toBeDisabled();
  await expect(tools).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(position).toBeCloseTo(original, 5);
  await page.keyboard.press('Tab');
  await expect(redo).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(redo).toBeFocused();
  await expect.poll(position).toBeCloseTo(original + 2, 5);
  await page.keyboard.press('Enter');
  await expect(redo).toBeDisabled();
  await expect(tools).toBeFocused();
  await expect.poll(position).toBeCloseTo(original + 4, 5);
  await page.keyboard.press('Tab');
  await expect(undo).toBeFocused();
});

test('sets page links with undo, follows renamed and reordered pages, and clears unavailable targets', async ({ page, context }, testInfo) => {
  await openLinkedPagesFixture(page, false, 'en', 'Details');
  const manager = await openPages(page);
  await backgroundSettings(manager).locator('summary').click();
  await expect(manager.getByLabel('Background page').locator('option')).toHaveText(['No background', '2 · Details', '3 · Details']);
  await button(manager, 'Done').click();
  await page.getByLabel('Select an item').selectOption('1');
  await button(page, 'Link to page').click();
  const settings = page.getByRole('dialog', { name: 'Page link', exact: true });
  const target = settings.getByLabel('Destination page');
  await expect(target.locator('option')).toHaveText(['No link', '2 · Details', '3 · Details']);
  await target.selectOption({ label: '2 · Details' });
  await button(settings, 'Save page link').click();
  await expect(button(page, 'Open linked page Details')).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(button(page, 'Open linked page Details')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await button(page, 'Open linked page Details').click();
  await expect(canvas(page).getByText('详细步骤', { exact: true })).toBeVisible();
  let pages = await openPages(page);
  await renamePage(pages, '现场 & Details');
  await button(pages, 'Move earlier').click();
  await button(pages, 'Done').click();
  await button(page, 'Back to page Overview').click();
  await expect(button(page, 'Open linked page 现场 & Details')).toBeVisible();
  const linkWarning = 'Links from other pages to this page will stop working.';
  pages = await openPages(page);
  await button(pages, 'Remove page').click();
  await expect(pages.getByText(linkWarning, { exact: true })).toHaveCount(0);
  await button(pages, 'Cancel').click();
  await button(pages, 'Done').click();
  const backup = await download(page, 'Save editable file');
  const { entries: [drawing] } = await openDrawingFile(new File([backup.bytes], backup.name));
  expect(drawing.activePageId).toBe('first');
  expect(drawing.pages.map(({ name }) => name)).toEqual(['现场 & Details', 'Overview', 'Details']);
  expect(drawing.pages[1].objects[0].targetPageId).toBe(detailPageId);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('linked-project.strata-diagram'), backup.bytes);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('./?lang=en&tool=diagram');
  await button(reopened, 'Open linked page 现场 & Details').click();
  await expect(canvas(reopened).getByText('详细步骤', { exact: true })).toBeVisible();
  pages = await openPages(reopened);
  await button(pages, 'Remove page').click();
  await expect(pages.getByText(linkWarning, { exact: true })).toBeVisible();
  await button(pages, 'Delete this page').click();
  await expect(canvas(reopened).getByText('Review gate', { exact: true })).toBeVisible();
  await reopened.getByLabel('Select an item').selectOption('1');
  await expect(reopened.getByText('The linked page is unavailable.', { exact: true })).toBeVisible();
  const edit = button(reopened, 'Edit page link');
  await edit.click();
  const repair = reopened.getByRole('dialog', { name: 'Page link' });
  await expect(repair.getByLabel('Destination page')).toHaveValue('');
  await button(repair, 'Save page link').click();
  await expect(button(reopened, 'Link to page')).toBeVisible();
  await expect(edit).toHaveCount(0);
});

test('opens and returns from a drawing page link on a narrow touch screen with Style open', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await openLinkedPagesFixture(page, true, 'zh');
    await button(page, '样式').tap();
    await page.getByRole('combobox', { name: '选择图形' }).selectOption('1');
    const follow = button(page, '打开链接页面 现场 & Details');
    await expect(follow).toBeVisible();
    expect((await follow.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await follow.tap();
    await expect(canvas(page).getByText('详细步骤', { exact: true })).toBeVisible();
    await button(page, '返回页面 Overview').tap();
    await expect(canvas(page).getByText('Review gate', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  } finally { await context.close(); }
});

test('exports page links as native slide, editable diagram and PDF destinations', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openLinkedPagesFixture(page, true);
  await button(page, 'Export').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [source, returnSlide, sourceRels, returnRels] } = await presentationParts(pptx.bytes, [
    'ppt/slides/slide2.xml', 'ppt/slides/slide1.xml', 'ppt/slides/_rels/slide2.xml.rels', 'ppt/slides/_rels/slide1.xml.rels',
  ]);
  expect(source.match(/a:hlinkClick r:id="rId3" action="ppaction:\/\/hlinksldjump"/g)).toHaveLength(2);
  expect(source).toContain('tooltip="现场 &amp; Details"');
  expect(sourceRels).toContain('Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"');
  expect(sourceRels).toContain('Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide1.xml"');
  expect(returnSlide.match(/a:hlinkClick r:id="rId2"/g)).toHaveLength(1);
  expect(returnRels).toContain('Target="slide2.xml"');
  expect(source).not.toContain('Hidden link');

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const xml = drawio.bytes.toString();
  expect(xml).toContain('<UserObject id="s1" label="Review gate" link="data:page/id,' + detailPageId + '">');
  expect(xml).toContain('<UserObject id="s8" label="" link="data:page/id,' + detailPageId + '">');
  expect(xml).toContain('link="data:page/id,first"');
  expect(xml).toContain('source="s1" target="s2"');
  expect(xml).not.toContain(missingPageId);
  expect(xml).not.toContain('Hidden link');

  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const read = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const document = await read.promise;
    const targetOf = async (number) => {
      const leaf = await document.getPage(number);
      const links = (await leaf.getAnnotations({ intent: 'display' })).filter(({ subtype }) => subtype === 'Link');
      return Promise.all(links.map((link) => document.getPageIndex(link.dest[0])));
    };
    expect(await targetOf(2)).toEqual([0, 0]);
    expect(await targetOf(1)).toEqual([1]);
    expect(await targetOf(3)).toEqual([]);
  } finally { await read.destroy(); }

  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  await page.getByLabel('Pages to export').selectOption('current');
  const single = await download(page, 'Download figure');
  const isolated = await PDFDocument.load(single.bytes);
  expect(isolated.getPageCount()).toBe(1);
  expect(isolated.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: pdf.name, mimeType: 'application/pdf', buffer: pdf.bytes });
  const paper = page.locator('.pdf-sheet-wrap');
  await expect(page.locator('.pdf-location')).toContainText('Page 1 of 3');
  await button(paper, '详细步骤').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 3');
  await expect(button(paper, 'Jump to page 1')).toBeVisible();
  await button(paper, 'Review gate').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 1 of 3');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('linked-pages.drawio'), drawio.bytes);
    await writeFile(testInfo.outputPath('linked-pages.pptx'), pptx.bytes);
    await writeFile(testInfo.outputPath('linked-pages.pdf'), pdf.bytes);
    await writeFile(testInfo.outputPath('linked-single.pdf'), single.bytes);
  }
});

const framePageId = 'c8fc568c1eb443cb8a98741cb6e487b1';
const reviewPageId = '0ee48c64542d45c39a7e285a60392f5f';

async function openBackgroundFixture(page, settings = {}) {
  const { linked, language = 'en' } = settings;
  await page.goto('./?lang=' + language + '&tool=diagram');
  const box = (id, x, y, label, style = diagramDefaults, size = { width: 170, height: 62 }) =>
    boxItem(id, 'shape', 'rectangle', { x, y, ...size }, style, label);
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 18;
    const paint = canvas.getContext('2d');
    paint.fillStyle = '#fa9e3a';
    paint.fillRect(0, 0, 24, 18);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const logo = { id: 'ba80259c7fbb4ae397525bc84bc25935', kind: 'image', name: 'local-logo.png', width: 24, height: 18,
    blob: new Blob([Buffer.from(data, 'base64')], { type: 'image/png' }) };
  const source = { id: framePageId, name: 'Letterhead',
    layers: [{ id: 0, name: null }, { id: 2, name: 'Draft', hidden: true }],
    objects: [
      { ...box(1, -125, 28, 'Shared header A', { ...diagramDefaults, fill: '#acdcef' }, { width: 252, height: 70 }), targetPageId: reviewPageId },
      { ...boxItem(2, 'image', null, { x: 158, y: 43, width: 48, height: 36 }), asset: logo.id },
      { ...box(3, 100, 0, 'Private draft'), layerId: 2 },
    ],
  };
  const consumer = linked ? { backgroundPageId: framePageId } : {};
  const pages = [
    { id: 'first', name: 'Overview', objects: [box(1, -190, 160, 'Receive')], ...consumer },
    { id: reviewPageId, name: '现场复核', objects: [box(1, 370, 219, 'Validate')], ...consumer },
    source,
  ];
  const doc = await packDrawingFile('project', [{ name: 'Operations workflow', pages, activePageId: 'first' }], new Map([[logo.id, logo]]));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, language === 'en' ? 'Open drawing file' : '打开本地文件').click()]);
  await chooser.setFiles({ name: 'operations.strata-diagram', mimeType: doc.type, buffer: Buffer.from(await doc.arrayBuffer()) });
  await expect(canvas(page).getByText('Receive', { exact: true })).toBeVisible();
}

const underlay = (page) => canvas(page).locator('[data-drawing-background]');
const backgroundSettings = (dialog) => dialog.locator('.diagram-background-settings');

async function setFrame(page) {
  const manager = await openPages(page);
  const controls = backgroundSettings(manager);
  await controls.locator('summary').click();
  await controls.getByLabel('Background page').selectOption(framePageId);
  await button(manager, 'Done').click();
  await button(page, 'Fit drawing').click();
}

test('shares a background across drawing pages, protects it from selection and keeps a portable template', async ({ page, context }, testInfo) => {
  await openBackgroundFixture(page);
  await setFrame(page);
  await expect(underlay(page).getByText('Shared header A', { exact: true })).toBeVisible();
  await expect(underlay(page).locator('image')).toHaveAttribute('href', /^blob:/);
  await expect(underlay(page).locator('[data-object], [data-figure-id]')).toHaveCount(0);
  await expect(underlay(page).getByText('Private draft', { exact: true })).toHaveCount(0);
  await button(page, 'Select and move').click();
  await page.mouse.click(...(await positions(page, [[-75, 65]]))[0]);
  await expect(canvas(page).locator('[data-selected]')).toHaveCount(0);

  let manager = await openPages(page);
  await manager.getByLabel('Current page').selectOption(reviewPageId);
  await setFrame(page);
  manager = await openPages(page);
  await backgroundSettings(manager).locator('summary').click();
  await button(manager, 'Edit background page').click();
  await expect(underlay(page)).toHaveCount(0);
  await page.getByLabel('Select an item').selectOption('1');
  await button(page, 'Edit label').click();
  const label = page.getByRole('dialog', { name: 'Edit diagram label' });
  await label.getByLabel('Label text').fill('共享页眉 B');
  await button(label, 'Apply label').click();
  manager = await openPages(page);
  await renamePage(manager, 'Operations frame');
  await button(manager, 'Move earlier').click();
  await button(manager, 'Done').click();
  await button(page, 'Back to page 现场复核').click();
  await expect(underlay(page).getByText('共享页眉 B', { exact: true })).toBeVisible();
  manager = await openPages(page);
  await manager.getByLabel('Current page').selectOption('first');
  await expect(underlay(page).getByText('共享页眉 B', { exact: true })).toBeVisible();

  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(project.entries[0].pages.find(({ id }) => id === framePageId).name).toBe('Operations frame');
  expect(project.entries[0].pages.filter(({ backgroundPageId }) => backgroundPageId === framePageId)).toHaveLength(2);
  expect(project.assets.size).toBe(1);

  await button(page, 'Templates').click();
  await button(page, 'Save current page as a template').click();
  const template = page.getByRole('dialog', { name: 'Save current page as a template' });
  const savedPage = project.entries[0].pages.find(({ id }) => id === project.entries[0].activePageId).name;
  await expect(template.getByText('This template captures the page “' + savedPage + '”.', { exact: true })).toBeVisible();
  await template.getByLabel('Name').fill('Frame workflow');
  await button(template, 'Save').click();
  await expect(template).toBeHidden();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  const reopened = await context.newPage();
  await reopened.goto('./?lang=en&tool=diagram');
  await expect(underlay(reopened).getByText('共享页眉 B', { exact: true })).toBeVisible();
  manager = await openPages(reopened);
  await manager.getByLabel('Current page').selectOption(framePageId);
  manager = await openPages(reopened);
  await button(manager, 'Remove page').click();
  await expect(manager.getByText('Pages using this background will lose its artwork.', { exact: true })).toBeVisible();
  await button(manager, 'Delete this page').click();
  await expect(underlay(reopened)).toHaveCount(0);
  await button(reopened, 'Close diagram').click();
  await button(reopened, 'New drawing').click();
  await button(reopened, 'Templates').click();
  await button(reopened, 'My templates').click();
  await button(reopened, 'Frame workflow').click();
  await expect(objects(reopened, 'image')).toHaveAttribute('data-locked', 'true');
  await expect(canvas(reopened).getByText('共享页眉 B', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('shared-frame.strata-diagram'), saved.bytes);
});

test('exports shared drawing backgrounds at matching page coordinates in editable files and figures', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openBackgroundFixture(page, { linked: true });
  const exportAs = async (format, action, scope) => {
    await button(page, 'Export').click();
    if (format) await button(page, format).click();
    if (scope) await page.getByLabel('Pages to export').selectOption(scope);
    return download(page, action);
  };
  const slides = await exportAs(null, 'Download PPTX');
  const { files, parts: [layout, layoutLinks, first, second, source, firstLinks, secondLinks] } = await presentationParts(slides.bytes, [
    'ppt/slideLayouts/slideLayout2.xml', 'ppt/slideLayouts/_rels/slideLayout2.xml.rels', 'ppt/slides/slide1.xml',
    'ppt/slides/slide2.xml', 'ppt/slides/slide3.xml', 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/_rels/slide2.xml.rels',
  ]);
  expect(firstLinks).toContain('Target="../slideLayouts/slideLayout2.xml"');
  expect(secondLinks).toContain('Target="../slideLayouts/slideLayout2.xml"');
  expect(layoutLinks).toContain('Target="../media/image1.png"');
  expect(files.filter((name) => name.startsWith('ppt/media/'))).toHaveLength(1);
  expect(layout).toContain('Shared header A');
  expect(layout).toContain('<p:pic>');
  expect(layout).not.toContain('hlinkClick');
  expect(source).toContain('Shared header A');
  expect(source).toContain('hlinkClick');
  expect(first).toContain('Receive');
  expect(second).toContain('Validate');
  expect(first + second + layout + source).not.toContain('Private draft');
  expect(first + second).not.toContain('Shared header A');

  const drawio = await exportAs('draw.io', 'Download editable file');
  const parseDrawio = (bytes) => page.evaluate((markup) => {
    const xml = new DOMParser().parseFromString(markup, 'application/xml');
    return [...xml.querySelectorAll('diagram')].map((part) => {
      const model = part.querySelector('mxGraphModel');
      return { id: part.id, paper: ['pageWidth', 'pageHeight'].map((key) => model.getAttribute(key)),
        background: JSON.parse(model.getAttribute('backgroundImage') || 'null')?.src ?? null,
        labels: [...model.querySelectorAll('mxCell[value], UserObject[label]')].map((item) => item.getAttribute('value') ?? item.getAttribute('label')),
        locked: model.querySelectorAll('mxCell[parent="0"][style="locked=1;"]').length };
    });
  }, bytes.toString());
  const xml = await parseDrawio(drawio.bytes);
  expect(xml.map(({ background }) => background)).toEqual(['data:page/id,' + framePageId, 'data:page/id,' + framePageId, null]);
  expect(xml[0].paper).toEqual(xml[1].paper);
  expect(xml[0].paper).toEqual(xml[2].paper);
  expect(xml[2].labels).toContain('Shared header A');
  expect(xml[0].labels).not.toContain('Shared header A');
  const one = await exportAs('draw.io', 'Download editable file', 'current');
  const [detached] = await parseDrawio(one.bytes);
  expect(detached).toMatchObject({ id: 'first', background: null, locked: 1 });
  expect(detached.labels).toEqual(expect.arrayContaining(['Shared header A', 'Receive']));

  const pdf = await exportAs('PDF', 'Download figure');
  const read = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const document = await read.promise;
    const inspect = async (index) => {
      const leaf = await document.getPage(index);
      const marks = (await leaf.getAnnotations()).filter(({ subtype }) => subtype === 'Link');
      const { items } = await leaf.getTextContent();
      const header = items.find(({ str }) => str === 'Shared header A');
      expect(header).toBeTruthy();
      expect(items.map(({ str }) => str)).not.toContain('Private draft');
      return { size: leaf.view, position: header.transform.slice(4), links: marks.length };
    };
    const [a, b, frame] = await Promise.all([inspect(1), inspect(2), inspect(3)]);
    expect(a).toEqual(b);
    expect(frame).toEqual({ ...a, links: 1 });
    expect(a.links).toBe(0);
  } finally { await read.destroy(); }

  const svg = await exportAs('SVG', 'Download figure');
  const art = svg.bytes.toString();
  expect(art).toContain('Shared header A');
  expect(art).toContain('Receive');
  expect(art).toContain('<image ');
  expect(art.indexOf('Shared header A')).toBeLessThan(art.indexOf('Receive'));
  expect(art).not.toContain('Validate');
  expect(art).not.toContain('Private draft');
  const png = await exportAs('PNG', 'Download figure');
  const marks = await page.evaluate(async (encoded) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))], { type: 'image/png' }));
    const surface = document.createElement('canvas');
    surface.width = image.width;
    surface.height = image.height;
    const paint = surface.getContext('2d', { willReadFrequently: true });
    paint.drawImage(image, 0, 0);
    const { data } = paint.getImageData(0, 0, image.width, image.height);
    image.close();
    let blue = false;
    let orange = false;
    for (let i = 0; i < data.length && (!blue || !orange); i += 4) {
      if (data[i + 3] !== 255) continue;
      blue ||= data[i] === 172 && data[i + 1] === 220 && data[i + 2] === 239;
      orange ||= data[i] === 250 && data[i + 1] === 158 && data[i + 2] === 58;
    }
    return { blue, orange };
  }, png.bytes.toString('base64'));
  expect(marks).toEqual({ blue: true, orange: true });
  const pages = await openPages(page);
  await button(pages, 'New page').click();
  await setFrame(page);
  await expect(underlay(page).getByText('Shared header A', { exact: true })).toBeVisible();
  const frameOnly = await exportAs('SVG', 'Download figure');
  expect(frameOnly.bytes.toString()).toContain('Shared header A');
  expect(frameOnly.bytes.toString()).not.toContain('Receive');
  await button(page, 'Templates').click();
  await button(page, 'Save current page as a template').click();
  const template = page.getByRole('dialog', { name: 'Save current page as a template' });
  await template.getByLabel('Name').fill('Reusable frame only');
  await button(template, 'Save').click();
  await expect(template).toBeHidden();
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [name, file] of Object.entries({ 'shared-frame.pptx': slides, 'shared-frame.drawio': drawio,
      'one-page-frame.drawio': one, 'shared-frame.pdf': pdf, 'shared-frame.svg': svg, 'shared-frame.png': png })) {
      await writeFile(testInfo.outputPath(name), file.bytes);
    }
  }
});

test('sets and follows a shared background from the Chinese touch page manager', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await openBackgroundFixture(page, { language: 'zh' });
    await button(page, '页面').tap();
    const manager = page.getByRole('dialog', { name: '绘图页面', exact: true });
    const controls = backgroundSettings(manager);
    await controls.locator('summary').tap();
    await controls.getByLabel('底图页面').selectOption(framePageId);
    const edit = button(manager, '编辑底图页');
    expect((await edit.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await edit.tap();
    await expect(canvas(page).getByText('Shared header A', { exact: true })).toBeVisible();
    await button(page, '返回页面 Overview').tap();
    await expect(underlay(page).getByText('Shared header A', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  } finally { await context.close(); }
});

test('one-finger selection exposes the batch panel on a narrow Chinese drawing', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'zh');
  await button(page, '智能画').click();
  for (const [x, y] of [[100, 205], [226, 230], [355, 195]]) {
    await stroke(page, [[x, y], [x + 92, y], [x + 92, y + 62], [x, y + 62], [x, y]]);
  }
  await expect(objects(page, 'shape')).toHaveCount(3);
  await button(page, '选择与移动').click();
  const style = button(page, '样式');
  await expect(style).toBeVisible();
  const [from, to] = await positions(page, [[87, 182], [460, 310]]);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to[0], y: to[1] }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByText('已选 3 项', { exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: '排列所选' })).toBeHidden();
  await button(page, '排列').click();
  const panel = page.getByRole('complementary', { name: '排列所选' });
  await expect(panel).toBeVisible();
  const canvasArea = await canvas(page).boundingBox();
  const arrangeArea = await panel.boundingBox();
  expect(arrangeArea.y).toBeGreaterThan(canvasArea.y + canvasArea.height * .15);
  for (const item of await panel.getByRole('button').all()) {
    expect((await item.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
  await button(panel, '顶端对齐').click();
  await expect(panel).toBeHidden();
  await expect(button(page, '排列')).toBeFocused();
  const yValues = (await boxesOnCanvas(page)).map(({ y }) => Math.round(y));
  expect(new Set(yValues).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('batch-arrange-mobile.png') });
});

test('inserts an office frame, pictogram and local picture, then keeps them editable in the downloaded slide', async ({ page, context }, evidence) => {
  const origin = new URL(evidence.project.use.baseURL).origin;
  const outward = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outward.push(request.url());
  });
  await open(page);
  const insert = page.getByRole('group', { name: 'Insert', exact: true });
  const library = page.getByRole('complementary', { name: 'Shape library', exact: true });
  await button(insert, 'Frame shapes').click();
  await expect(button(library, 'Frames')).toHaveAttribute('aria-pressed', 'true');
  await expect(library.locator('[data-shape]')).toHaveCount(10);
  await button(library, 'Header frame').click();
  await page.mouse.click(...(await positions(page, [[250, 180]]))[0]);
  const frame = objects(page, 'shape').first();
  const outline = frame.locator('path').first();
  await expect(frame).toBeVisible();

  await button(page, 'Select and move').click();
  await page.mouse.click(...(await positions(page, [[250, 180]]))[0]);
  const pattern = page.getByLabel('Selected stroke pattern', { exact: true });
  const menu = page.locator('.diagram-stroke-menu');
  await pattern.click();
  await button(menu, 'Dotted').focus();
  await page.keyboard.press('Escape');
  await expect(pattern).toBeFocused();
  await expect(menu).toBeHidden();
  await pattern.click();
  await button(menu, 'Dashed').click();
  await expect(outline).toHaveAttribute('stroke-dasharray', /[\d.]+ [\d.]+/);
  await expect(pattern).toBeFocused();
  await expect(button(page, 'Select and move')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Undo drawing').click();
  await expect(outline).not.toHaveAttribute('stroke-dasharray', /./);
  await button(page, 'Redo drawing').click();
  await expect(outline).toHaveAttribute('stroke-dasharray', /./);

  await button(library, 'Office icons').click();
  await expect(library.locator('[data-shape]')).toHaveCount(8);
  await button(library, 'Receipt').click();
  await page.mouse.click(...(await positions(page, [[530, 180]]))[0]);
  await expect(objects(page, 'shape')).toHaveCount(2);
  const viewBeforePicture = await canvas(page).getAttribute('viewBox');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(insert, 'Insert image').click()]);
  expect(await chooser.element().getAttribute('accept')).toContain('image/png');
  await chooser.setFiles({ name: 'local-receipt.png', mimeType: 'image/png', buffer: await samplePng(page) });
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  await expect(canvas(page)).toHaveAttribute('viewBox', viewBeforePicture);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  const project = await download(page, 'Save editable file');
  const portable = await openDrawingFile(new File([project.bytes], project.name), new AbortController().signal);
  const [drawing] = projectPages(portable.entries[0]);
  expect(drawing.objects.map(({ kind, shape, strokeStyle = 'solid' }) => ({ kind, shape, strokeStyle }))).toEqual([
    { kind: 'shape', shape: 'frame-header', strokeStyle: 'dash' },
    { kind: 'shape', shape: 'office-receipt', strokeStyle: 'solid' },
    { kind: 'image', shape: undefined, strokeStyle: 'solid' },
  ]);
  expect(portable.assets.size).toBe(1);

  const reopened = await context.newPage();
  await reopened.goto(page.url());
  await expect(objects(reopened, 'shape').first().locator('path').first()).toHaveAttribute('stroke-dasharray', /./);
  await expect(objects(reopened, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  await reopened.close();

  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('office-drawing.png') });
  await button(page, 'Export').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  await button(dialog, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { files, parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  const vectors = new Map([...slide.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map(([xml]) =>
    [xml.match(/<p:cNvPr [^>]*name="([^"]+)"/)?.[1], xml]));
  expect([...vectors.keys()]).toEqual(['Header frame 1', 'Header frame 1 detail 1', 'Receipt 2']);
  for (const xml of vectors.values()) expect(xml).toContain('<a:custGeom>');
  expect(vectors.get('Header frame 1')).toContain('<a:prstDash val="dash"/>');
  expect(vectors.get('Header frame 1 detail 1')).toContain('<a:prstDash val="solid"/>');
  expect(slide.match(/<p:pic>/g)).toHaveLength(1);
  expect(files.filter((name) => name.startsWith('ppt/media/'))).toHaveLength(1);
  expect(outward).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('office-drawing.pptx'), pptx.bytes);
    await writeFile(evidence.outputPath(project.name), project.bytes);
  }
});

test('keeps the Chinese insert group and line pattern menu usable by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const insert = page.getByRole('group', { name: '插入', exact: true });
    const names = ['图形库', '边框图形', '插入图片', '文字', '从文字生成'];
    await insert.scrollIntoViewIfNeeded();
    const targets = await Promise.all(names.map((name) => button(insert, name).boundingBox()));
    for (const target of targets) {
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
      expect(target.x + target.width).toBeLessThanOrEqual(320);
      expect(target.y).toBe(targets[0].y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

    const frames = button(insert, '边框图形');
    await frames.tap();
    const library = page.getByRole('complementary', { name: '图形库', exact: true });
    await expect(button(library, '边框')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(library, '圆角双框')).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('office-library-touch.png') });
    await button(library, '关闭图形库').tap();
    await expect(library).toBeHidden();
    await expect(frames).toBeFocused();
    await button(insert, '从文字生成').tap();
    const generator = page.getByRole('dialog', { name: '从文字生成图', exact: true });
    await expect(generator).toBeVisible();
    await button(generator, '取消').tap();
    await expect(generator).toBeHidden();

    await button(page, '线段').tap();
    await page.getByLabel('绘制线型', { exact: true }).tap();
    const menu = page.locator('.diagram-stroke-menu');
    const bounds = await menu.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    await button(menu, '双线').tap();
    await expect(menu).toBeHidden();
    await expect(button(page, '线段')).toHaveAttribute('aria-pressed', 'true');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('office-toolbar-touch.png') });
  } finally { await context.close(); }
});

test('completes an open circle and split outline while preserving intentional arcs and the original ink', async ({ page }) => {
  await open(page);
  await button(page, 'Smart draw').click();
  const arc = (x, y, radius, from, to) => Array.from({ length: 25 }, (_, i) => {
    const angle = (from + (to - from) * i / 24) * Math.PI / 180;
    const r = radius * (1 + .018 * Math.sin(i * 1.4));
    return [x + r * Math.cos(angle), y + r * Math.sin(angle)];
  });
  await stroke(page, arc(195, 185, 57, 22, 311));
  await expect(objects(page, 'shape')).toHaveCount(1);
  await expect(page.getByText('Recognized as ellipse', { exact: true })).toBeVisible();
  // The vertices are already sampled. Keep the two gestures within the normal split-stroke window.
  await stroke(page, arc(394, 185, 55, 12, 160), 1);
  await expect(page.getByText('Recognized as a curve.', { exact: true })).toBeVisible();
  await expect(objects(page, 'shape')).toHaveCount(2);
  await stroke(page, arc(394, 185, 55, 352, 183), 1);
  await expect(objects(page, 'shape')).toHaveCount(2);
  await expect(objects(page, 'ink')).toHaveCount(0);
  await button(page, 'Keep original stroke').click();
  await expect(objects(page, 'shape')).toHaveCount(1);
  await expect(objects(page, 'ink')).toHaveCount(2);
  await stroke(page, arc(592, 185, 57, 0, 215));
  await expect(objects(page, 'ink')).toHaveCount(3);
  await stroke(page, [[160, 325], [324, 323], [326, 437], [163, 439], [160, 379]]);
  await expect(objects(page, 'shape')).toHaveCount(2);
  await expect(page.getByText('Recognized as rectangle', { exact: true })).toBeVisible();
});

test('edits a Smart pen arc through its endpoints and on-curve bend handle', async ({ page }) => {
  await open(page);
  await button(page, 'Smart draw').click();
  const sketch = Array.from({ length: 35 }, (_, index) => {
    const t = index / 34;
    return [210 + 270 * t, 262 + 91 * Math.sin(Math.PI * t) + Math.sin(index * 1.7)];
  });
  await stroke(page, sketch, 1);
  await expect(page.getByText('Recognized as a curve.', { exact: true })).toBeVisible();
  await expect(button(page, 'Smart draw')).toHaveAttribute('aria-pressed', 'true');
  const curve = objects(page, 'shape').locator('path[stroke="#233d35"]').first();
  const read = async () => readSvgPath(await curve.getAttribute('d'));
  const before = await read();
  expect(before.map(({ type }) => type)).toEqual(['M', 'C']);
  await button(page, 'Edit curve').click();
  const points = page.getByRole('combobox', { name: 'Path point', exact: true });
  await expect(points.locator('option:checked')).toHaveText('Bend handle');
  const itemPicker = page.getByRole('combobox', { name: 'Select an item', exact: true });
  await expect(itemPicker.locator('option:checked')).toHaveText('Curve');
  const center = (id) => canvas(page).locator(`[data-path-point="${id}"]`).evaluate((mark) => {
    const matrix = mark.transform.baseVal.getItem(0).matrix;
    return [matrix.e, matrix.f];
  });
  const origin = await center('bend');
  await stroke(page, [origin, [origin[0], origin[1] - 28]]);
  const bent = await read();
  expect(bent[0]).toEqual(before[0]);
  expect(bent[1].values.slice(-2)).toEqual(before[1].values.slice(-2));
  expect((await center('bend'))[1]).toBeCloseTo(origin[1] - 28, 0);
  await points.selectOption({ label: 'Anchor 1' });
  await canvas(page).focus();
  await page.keyboard.press('ArrowLeft');
  const startMoved = await read();
  expect(startMoved[0].values[0]).toBeCloseTo(bent[0].values[0] - 2, 2);
  expect(startMoved[1].values.slice(-2)).toEqual(bent[1].values.slice(-2));
  const last = await center('0-1-4');
  await stroke(page, [last, [last[0] + 24, last[1] + 13]]);
  const both = await read();
  expect(both[0]).toEqual(startMoved[0]);
  expect(both[1].values[4]).toBeCloseTo(startMoved[1].values[4] + 24, 0);
  expect(both[1].values[5]).toBeCloseTo(startMoved[1].values[5] + 13, 0);
  await button(page, 'Undo drawing').click();
  expect(await read()).toEqual(startMoved);
  await button(page, 'Undo drawing').click();
  expect(await read()).toEqual(bent);
  await button(page, 'Undo drawing').click();
  expect(await read()).toEqual(before);
  await button(page, 'Redo drawing').click();
  await button(page, 'Redo drawing').click();
  await button(page, 'Redo drawing').click();
  expect(await read()).toEqual(both);
  await button(page, 'Done').click();
  const saved = await download(page, 'Save editable file');
  await button(page, 'Close diagram').click();
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await expect(curve).toBeVisible();
  expect(await read()).toEqual(both);
  const onCurve = await curve.evaluate((element) => {
    const point = element.getPointAtLength(element.getTotalLength() / 2);
    const screen = new DOMPoint(point.x, point.y).matrixTransform(element.getScreenCTM());
    return [screen.x, screen.y];
  });
  await page.mouse.click(...onCurve);
  await button(page, 'Edit path').click();
  await expect(points.getByRole('option', { name: 'Bend handle' })).toHaveCount(1);
});

for (const language of ['en', 'zh']) {
  test(`selects through a Smart pen arc and still edits its stroke (${language})`, async ({ page }) => {
    await open(page, language);
    await button(page, language === 'en' ? 'Smart draw' : '智能画').click();
    await stroke(page, [[315, 225], [435, 225], [435, 285], [315, 285], [315, 225]]);
    await stroke(page, Array.from({ length: 33 }, (_, index) =>
      [200 + 350 * index / 32, 196 + 151 * Math.sin(Math.PI * index / 32)]), 1);
    const shapes = objects(page, 'shape');
    await expect(shapes).toHaveCount(2);
    const box = shapes.first().locator('path').first();
    const curve = shapes.last().locator('path').first();
    await expect(box).toHaveAttribute('fill', 'none');
    await expect(curve).toHaveAttribute('fill', 'none');
    const originalBox = await box.getAttribute('d');
    const originalCurve = await curve.getAttribute('d');
    const commands = readSvgPath(originalCurve);
    expect(commands.map(({ type }) => type)).toEqual(['M', 'C']);
    await button(page, language === 'en' ? 'Select and move' : '选择与移动').click();
    await stroke(page, [[375, 255], [585, 255]]);
    await expect(curve).toHaveAttribute('d', originalCurve);
    await expect(box).not.toHaveAttribute('d', originalBox);
    await page.mouse.click(...(await positions(page, [[375, 255]]))[0]);
    await expect(canvas(page).locator('[data-selected]')).toHaveCount(0);
    const middle = await curve.evaluate((element) => {
      const { x, y } = element.getPointAtLength(element.getTotalLength() / 2);
      return [x, y];
    });
    await page.mouse.click(...(await positions(page, [middle]))[0]);
    await button(page, language === 'en' ? 'Edit path' : '编辑路径').click();
    await expect(canvas(page).locator('[data-path-point="bend"]')).toBeVisible();
    const start = commands[0].values;
    await stroke(page, [start, [start[0] - 36, start[1]]]);
    const edited = readSvgPath(await curve.getAttribute('d'));
    expect(edited[0].values[0]).toBeCloseTo(start[0] - 36, 0);
    expect(edited[1].values.slice(-2)).toEqual(commands[1].values.slice(-2));
  });
}

test('aligns selected worksheet and shape centers in one click and restores them with undo', async ({ page }) => {
  await open(page);
  await importFile(page, 'expense.csv', Buffer.from('Item,Amount\nPaper,12\nInk,24'), 'text/csv');
  const worksheet = page.getByRole('dialog', { name: 'Import worksheets' });
  await button(worksheet, 'Insert 1 sheet').click();
  await expect(objects(page, 'table')).toHaveCount(1);
  const table = await objects(page, 'table').evaluate((item) => {
    const { x, y, width, height } = item.getBBox();
    return { x, y, width, height };
  });
  const boxAt = [table.x - 120, table.y + table.height / 2 + 40];
  const library = page.getByRole('complementary', { name: 'Shape library', exact: true });
  await button(library, 'Rectangle').click();
  await page.mouse.click(...(await positions(page, [boxAt]))[0]);
  await button(page, 'Select and move').click();
  await page.mouse.click(...(await positions(page, [boxAt]))[0]);
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await positions(page, [[table.x + table.width / 2, table.y + table.height / 2]]))[0]);
  await page.keyboard.up('Shift');
  const before = await download(page, 'Save editable file');
  const load = async ({ bytes, name }) => projectPages((await openDrawingFile(new File([bytes], name))).entries[0])[0].objects;
  const beforeItems = await load(before);
  await button(page, 'Auto-align').click();
  await expect(page.getByText('Items aligned. Undo restores their original positions.', { exact: true })).toBeVisible();
  const after = await load(await download(page, 'Save editable file'));
  expect(after[0].y + after[0].height / 2).toBeCloseTo(after[1].y + after[1].height / 2, 5);
  expect(after.map(({ x }) => x)).toEqual(beforeItems.map(({ x }) => x));
  await button(page, 'Undo drawing').click();
  const undone = await load(await download(page, 'Save editable file'));
  expect(undone.map(({ y }) => y)).toEqual(beforeItems.map(({ y }) => y));
});

test('delivers editable metallic and translucent shapes and native moving lights in PowerPoint', async ({ page }, evidence) => {
  await open(page);
  await button(page, 'Build from text').click();
  await page.getByLabel('Steps, one per line').fill('Review request\nApprove expense\nNotify finance');
  await button(page, 'Build diagram').click();
  const inspector = page.getByRole('complementary', { name: 'Style and layout' });
  const selection = inspector.getByLabel('Select an item');
  await selection.selectOption('1');
  await button(inspector, 'Metallic').click();
  await selection.selectOption('2');
  await button(inspector, 'Translucent jelly').click();
  await selection.selectOption('4');
  await button(inspector, 'Flowing light').click();
  await selection.selectOption('5');
  await button(inspector, 'Flowing light').click();
  const animated = canvas(page).locator('[data-arrow-light]').first();
  const position = () => animated.evaluate((element) => element.getCTM().e);
  const initial = await position();
  await expect.poll(position).not.toBeCloseTo(initial, 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(animated).toBeHidden();
  await expect(canvas(page).locator('.diagram-flow-still').first()).toBeVisible();
  await expect(canvas(page).locator('linearGradient')).toHaveCount(2);
  await expect(objects(page, 'shape').nth(1).locator('path').first()).toHaveAttribute('fill-opacity', '0.72');

  const file = await download(page, 'Save editable file');
  const [board] = projectPages((await openDrawingFile(new File([file.bytes], file.name))).entries[0]);
  expect(board.objects.slice(0, 2).map(({ surface }) => surface)).toEqual(['metal', 'jelly']);
  expect(board.objects.filter(({ flowLight }) => flowLight)).toHaveLength(2);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('surface-and-light-editor.png') });
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  const exports = [];
  for (const [format, action] of [['PowerPoint (PPTX)', 'Download PPTX'], ['SVG', 'Download figure'], ['PDF', 'Download figure'], ['PNG', 'Download figure']]) {
    await button(page, 'Export').click();
    await button(dialog, format).click();
    exports.push(await download(page, action));
  }
  const [pptx, svg, pdf, png] = exports;
  const [slide] = (await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml'])).parts;
  expect(slide.match(/<a:gradFill /g)).toHaveLength(2);
  expect(slide).toContain('<a:alpha val="72000"/>');
  expect(slide).toMatch(/<a:bodyPr[^>]*wrap="square"[^>]*><a:normAutofit\/>/);
  expect(slide.match(/<p:animMotion /g)).toHaveLength(2);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(2);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(2);
  expect(svg.bytes.toString().match(/<linearGradient /g)).toHaveLength(2);
  expect(svg.bytes.toString()).toContain('fill-opacity="0.72"');
  const pdfDocument = await PDFDocument.load(pdf.bytes);
  expect(pdfDocument.getPage(0).node.Resources().toString()).toContain('/Shading');
  expect(png.bytes.subarray(1, 4).toString()).toBe('PNG');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const { name, bytes } of exports) await writeFile(evidence.outputPath(name), bytes);
  }
});

test('opens the drawing home picker with the same media formats as the editor', async ({ page }) => {
  await page.goto('./?lang=en&tool=diagram');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  const accept = (await chooser.element().getAttribute('accept')).split(',');
  for (const extension of ['.jpg', '.jpeg', '.xls', '.xlsx', '.csv', '.svg']) expect(accept).toContain(extension);
  await chooser.setFiles({ name: 'expense.csv', mimeType: 'text/csv', buffer: Buffer.from('Type,Total\nPaper,16\nInk,32') });
  const worksheet = page.getByRole('dialog', { name: 'Import worksheets' });
  await button(worksheet, 'Insert 1 sheet').click();
  await expect(objects(page, 'table')).toHaveCount(1);
  const editorAccept = await page.getByLabel('Choose files to import', { exact: true }).getAttribute('accept');
  expect(editorAccept.split(',')).toEqual(accept);
});

test('finds a built-in drawing template by its displayed French title and description', async ({ page }) => {
  await page.goto('./fr.html?tool=diagram&view=projects');
  await button(page, 'Nouveau à partir d’un modèle').press('Enter');
  const library = page.getByRole('dialog', { name: 'Commencer avec un modèle', exact: true });
  const search = library.getByRole('searchbox', { name: 'Rechercher un modèle', exact: true });
  const card = button(library, 'Circuit d’approbation');
  await expect(card).toBeVisible();
  const title = await card.locator('strong').innerText();
  const description = await card.locator('small').innerText();
  for (const query of [title, description, 'Approval flow', '审批流程']) {
    await search.fill(query);
    await expect(card).toBeVisible();
  }
  await search.fill(title);
  await card.press('Enter');
  await expect(library).toBeHidden();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(objects(page, 'edge')).toHaveCount(3);
});

test('creates a local drawing only after choosing a template from the project list', async ({ page }) => {
  await page.goto('./?lang=en&tool=diagram');
  const launch = button(page, 'New from template');
  const library = page.getByRole('dialog', { name: 'Start from a template', exact: true });
  const projects = page.locator('.diagram-project-open');
  await expect(launch).toBeVisible();
  await expect(projects).toHaveCount(0);
  await launch.press('Enter');
  await expect(library).toBeVisible();
  await expect(canvas(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(library).toHaveCount(0);
  await expect(launch).toBeFocused();
  await expect(projects).toHaveCount(0);
  await launch.click();
  await button(library, 'Close dialog').click();
  await expect(launch).toBeVisible();
  await page.reload();
  await expect(launch).toBeVisible();
  await expect(projects).toHaveCount(0);

  await launch.click();
  await button(library, 'Data pipeline').click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(objects(page, 'edge')).toHaveCount(3);
  await button(page, 'Dismiss gesture hint').click();
  await canvas(page).getByText('Source data', { exact: true }).dblclick();
  const label = page.locator('.diagram-inline-text');
  await label.getByLabel('Label text').fill('Monthly records');
  await button(label, 'Apply label').click();
  await button(page, 'Close diagram').click();
  await expect(projects).toHaveCount(1);
  const file = await download(page, 'Download Untitled drawing');
  const { entries: [entry] } = await openDrawingFile(new File([file.bytes], file.name));
  const lookup = shapeMap(entry.objects);
  const [firstLink] = entry.objects.filter(({ kind }) => kind === 'edge');
  expect(lookup.get(firstLink.from.port.id).label).toBe('Monthly records');
  expect(lookup.get(firstLink.to.port.id).label).toBe('Clean and validate');
  await page.reload();
  await projects.click();
  await expect(canvas(page).getByText('Monthly records', { exact: true })).toBeVisible();
});

test('opens a featured drawing as an independent editable project', async ({ page }) => {
  await page.goto('./?lang=en&tool=diagram');
  const examples = page.getByRole('region', { name: 'Editable examples', exact: true });
  const useExample = button(examples, 'Swimlane workflow · Use this example');
  const projects = page.locator('.diagram-project-open');
  await expect(examples.getByRole('button')).toHaveCount(3);
  await expect(projects).toHaveCount(0);
  await useExample.press('Enter');
  await expect(page.getByRole('heading', { name: 'Swimlane workflow', exact: true })).toBeVisible();
  await expect(objects(page, 'shape')).toHaveCount(5);
  await expect(objects(page, 'edge')).toHaveCount(3);
  await button(page, 'Dismiss gesture hint').click();

  await canvas(page).getByText('Submit receipts', { exact: true }).dblclick();
  const label = page.locator('.diagram-inline-text');
  await label.getByLabel('Label text').fill('Submit travel receipts');
  await button(label, 'Apply label').click();
  await button(page, 'Rename drawing').click();
  const rename = page.getByRole('dialog', { name: 'Rename drawing', exact: true });
  await rename.getByLabel('Name').fill('Travel workflow');
  await button(rename, 'Save').click();
  await button(page, 'Close diagram').click();
  await expect(projects).toHaveCount(1);

  const downloaded = await download(page, 'Download Travel workflow');
  const { entries: [project] } = await openDrawingFile(new File([downloaded.bytes], downloaded.name));
  const nodes = shapeMap(project.objects);
  const connectors = project.objects.filter(({ kind }) => kind === 'edge');
  expect(connectors).toHaveLength(3);
  const from = nodes.get(connectors[0].from.port.id);
  const to = nodes.get(connectors[0].to.port.id);
  expect(from.label).toBe('Submit travel receipts');
  expect(to.label).toBe('Send for approval');
  expect(project.objects.find(({ id }) => id === from.lane.pool)).toMatchObject({ shape: 'swimlane' });

  await page.reload();
  await projects.filter({ hasText: 'Travel workflow' }).click();
  await expect(page.getByRole('combobox', { name: 'Select an item' })
    .getByRole('option', { name: 'Submit travel receipts', exact: true })).toHaveCount(1);
  await button(page, 'Close diagram').click();
  await useExample.click();
  await expect(canvas(page).getByText('Submit receipts', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Select an item' })
    .getByRole('option', { name: 'Submit travel receipts', exact: true })).toHaveCount(0);
  await button(page, 'Close diagram').click();
  await expect(projects).toHaveCount(2);
});

test('saves an edited branch as a template and places and connects two copies in the current drawing', async ({ page }, evidence) => {
  await page.goto('./?lang=en&tool=diagram');
  await button(page, 'New from template').click();
  const library = page.getByRole('dialog', { name: 'Start from a template', exact: true });
  await button(library, 'Structures').click();
  await library.getByRole('searchbox', { name: 'Search templates' }).fill('Topic branch module');
  await expect(library.locator('.diagram-template-card')).toHaveCount(1);
  await button(library, 'Topic branch module').click();
  await button(page, 'Dismiss gesture hint').click();
  await expect(objects(page, 'shape')).toHaveCount(6);
  await canvas(page).getByText('Main topic', { exact: true }).dblclick();
  const label = page.locator('.diagram-inline-text');
  await label.getByLabel('Label text').fill('Receipt review');
  await button(label, 'Apply label').click();
  await button(page, 'Templates').click();
  await button(library, 'Save selection as template').click();
  const name = page.getByRole('dialog', { name: 'Save selection as template', exact: true });
  await name.getByLabel('Name').fill('Reusable receipts');
  await button(name, 'Save').click();
  await expect(name).toBeHidden();

  for (let i = 0; i < 3; i++) await button(page, 'Zoom out drawing').click();
  const view = await canvas(page).getAttribute('viewBox');
  await button(page, 'Templates').click();
  await button(library, 'My templates').click();
  const file = await download(page, 'Download Reusable receipts');
  const template = (await openDrawingFile(new File([file.bytes], file.name))).entries[0];
  expect(template.objects.filter(({ kind }) => kind === 'edge')).toHaveLength(4);
  expect(template.objects.filter(({ label }) => label === 'Receipt review')).toHaveLength(1);
  expect(new Set(template.objects.map(({ groupIds }) => groupIds[0])).size).toBe(1);
  await library.getByRole('checkbox', { name: 'Place repeatedly on canvas' }).check();
  await button(library, 'Reusable receipts').click();
  await expect(library).toBeHidden();
  await expect(page.locator('.diagram-placement-bar')).toContainText('Reusable receipts');
  const bounds = await canvas(page).boundingBox();
  const left = [bounds.x + bounds.width * .22, bounds.y + bounds.height * .27];
  const right = [bounds.x + bounds.width * .78, bounds.y + bounds.height * .73];
  await page.mouse.move(...left);
  await expect(canvas(page).locator('[data-block-preview]')).toBeVisible();
  await page.mouse.click(...left);
  await page.mouse.click(...right);
  await expect(objects(page, 'shape')).toHaveCount(18);
  await expect(objects(page, 'edge')).toHaveCount(12);
  await expect(canvas(page)).toHaveAttribute('viewBox', view);
  await button(page, 'Finish placing').click();
  await expect(page.locator('.diagram-placement-bar')).toHaveCount(0);

  const readItems = async () => {
    const saved = await download(page, 'Save editable file');
    return projectPages((await openDrawingFile(new File([saved.bytes], saved.name))).entries[0])[0].objects;
  };
  const placed = await readItems();
  const roots = placed.filter(({ label }) => label === 'Receipt review');
  expect(roots).toHaveLength(3);
  expect(new Set(roots.map(({ groupIds }) => groupIds[0])).size).toBe(3);
  const firstCopy = roots[1];
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await positions(page, [[firstCopy.x + firstCopy.width / 2, firstCopy.y + firstCopy.height / 2]]))[0]);
  await page.keyboard.up('Shift');
  await button(page, 'Connect two blocks').click();
  await expect(objects(page, 'edge')).toHaveCount(13);
  const connected = await readItems();
  const bridge = connected.at(-1);
  const lookup = shapeMap(connected);
  expect(lookup.get(bridge.to.port.id).label).toBe('Receipt review');
  expect(lookup.get(bridge.from.port.id).label).toBe('Add details');
  expect(lookup.get(bridge.to.port.id).groupIds[0]).not.toBe(lookup.get(bridge.from.port.id).groupIds[0]);
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(12);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(13);
  const line = canvas(page).locator(`[data-figure-id="${bridge.id}"] > path`).first();
  const previousPath = await line.getAttribute('d');
  const painted = await canvas(page).locator('[data-figure-id]').evaluateAll((figures) => figures.map((figure) => Number(figure.dataset.figureId)));
  for (const { id } of connected.filter(({ groupFrame }) => groupFrame)) {
    expect(painted.indexOf(bridge.id)).toBeGreaterThan(painted.indexOf(id));
  }
  await page.mouse.click(bounds.x + bounds.width * .08, bounds.y + bounds.height * .8);
  const [start] = await positions(page, [[firstCopy.x + firstCopy.width / 2, firstCopy.y + firstCopy.height / 2]]);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(start[0] - 21, start[1] - 17, { steps: 5 });
  await page.mouse.up();
  await expect(line).not.toHaveAttribute('d', previousPath);
  const movedItems = await readItems();
  const movedLink = movedItems.find(({ id }) => id === bridge.id);
  expect(movedLink.from.port).toEqual(bridge.from.port);
  expect(movedLink.to.port).toEqual(bridge.to.port);
  const otherFrame = movedItems.find(({ groupFrame, groupIds }) => groupFrame && groupIds[0] === roots[0].groupIds[0]);
  const { x, y, width, height } = otherFrame;
  const route = edgePath(movedLink, shapeMap(movedItems));
  expect(route.slice(1).every((point, index) => !segmentCrossesBox(route[index], point,
    { left: x, top: y, right: x + width, bottom: y + height }))).toBe(true);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('linked-repeated-blocks.png') });
  await button(page, 'Export').click();
  const exportDialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  await button(exportDialog, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(12);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(12);
  expect(slide).toContain(`name="Connector ${bridge.id}"`);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('linked-repeated-blocks.pptx'), pptx.bytes);
});

test('copies a framed module through the drawing clipboard into another local project', async ({ page }) => {
  await open(page);
  await button(page, 'Templates').click();
  await button(page, 'Approval handoff module').click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await canvas(page).focus();
  await page.keyboard.press('Control+a');
  // Firefox gives each synthetic clipboard event its own data store.
  const type = 'application/x-strata-drawing-block';
  const token = await canvas(page).evaluate((element, type) => {
    const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.clipboardData.getData(type);
  }, type);
  expect(token).not.toBe('');
  await button(page, 'Close diagram').click();
  await button(page, 'New drawing').click();
  await expect(canvas(page)).toBeVisible();
  await canvas(page).evaluate((element, { type, token }) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    event.clipboardData.setData(type, token);
    element.dispatchEvent(event);
  }, { type, token });
  await expect(objects(page, 'shape')).toHaveCount(4);
  await button(page, 'Copy block').press('Enter');
  await expect(page.locator('.diagram-canvas-notice[role=status]')).toHaveText(
    'Block copied in this drawing workspace. Choose Paste block to insert it.');
  await button(page, 'Paste block').click();
  await expect(objects(page, 'shape')).toHaveCount(8);
  const saved = await download(page, 'Save editable file');
  const [board] = projectPages((await openDrawingFile(new File([saved.bytes], saved.name))).entries[0]);
  const frames = board.objects.filter(({ groupFrame }) => groupFrame);
  expect(frames).toHaveLength(2);
  expect(frames[0].groupIds[0]).not.toBe(frames[1].groupIds[0]);
  expect([frames[1].x, frames[1].y]).not.toEqual([frames[0].x, frames[0].y]);
  expect(board.objects.filter(({ label }) => label === 'Sign off')).toHaveLength(2);
});

test('places several modules by touch and exits at the first tap on a 320-pixel canvas', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '模板').tap();
    const library = page.getByRole('dialog', { name: '从模板开始', exact: true });
    await button(library, '汇报与研究').tap();
    await library.getByRole('checkbox', { name: '在画布上连续放置' }).check();
    await button(library, '检查清单卡').tap();
    await expect(library).toBeHidden();
    const stage = page.locator('.diagram-placement-bar');
    await expect(stage).toContainText('检查清单卡');
    const canvasBox = await canvas(page).boundingBox();
    await page.touchscreen.tap(canvasBox.x + canvasBox.width * .27, canvasBox.y + canvasBox.height * .35);
    await expect(objects(page, 'shape')).toHaveCount(4);
    await page.touchscreen.tap(canvasBox.x + canvasBox.width * .72, canvasBox.y + canvasBox.height * .65);
    await expect(objects(page, 'shape')).toHaveCount(8);
    const finish = button(stage, '完成放置');
    expect((await finish.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('touch-placement.png') });
    await finish.tap();
    await expect(stage).toHaveCount(0);
  } finally { await context.close(); }
});

test('keeps two local template versions identifiable by their saved times', async ({ page }) => {
  await open(page);
  await button(page, 'Build from text').click();
  await page.getByLabel('Steps, one per line').fill('Collect receipts\nApprove');
  await button(page, 'Build diagram').click();
  for (const date of ['2026-10-06T12:30:00Z', '2026-10-06T12:37:00Z']) {
    await page.clock.setFixedTime(new Date(date));
    await button(page, 'Templates').click();
    await button(page, 'Save current page as a template').click();
    const template = page.getByRole('dialog', { name: 'Save current page as a template' });
    await template.getByLabel('Name').fill('Monthly expenses');
    await button(template, 'Save').click();
    await expect(template).toBeHidden();
  }
  await button(page, 'Templates').click();
  await button(page, 'My templates').click();
  const templates = page.getByRole('button', { name: 'Monthly expenses', exact: true });
  await expect(templates).toHaveCount(2);
  const times = await page.locator('.diagram-template-name time').evaluateAll((items) => items.map(({ dateTime }) => dateTime));
  expect(times).toEqual(['2026-10-06T12:37:00.000Z', '2026-10-06T12:30:00.000Z']);
});

test('sets a dashed stroke before drawing and restores styled text and view after closing the tab', async ({ page, context }) => {
  await open(page);
  await button(page, 'Line').click();
  await page.locator('summary[aria-label="Drawing line pattern"]').click();
  await page.locator('.diagram-stroke-menu').getByRole('button', { name: 'Dashed' }).click();
  await stroke(page, [[140, 155], [438, 155]]);
  await expect(objects(page, 'edge').locator('path').first()).toHaveAttribute('stroke-dasharray', /[\d.]+ [\d.]+/);
  await button(page, 'Text').click();
  await page.mouse.click(...(await positions(page, [[342, 287]]))[0]);
  const draft = page.locator('.diagram-inline-text');
  await draft.getByLabel('Label text').fill('Review note');
  await button(draft, 'Apply label').click();
  await button(page, 'Edit label').click();
  const editor = page.getByRole('dialog', { name: 'Edit diagram label' });
  await button(editor, 'Bold').click();
  await button(editor, 'Italic').click();
  await button(editor, 'Underline').click();
  await button(editor, 'Turquoise').click();
  await button(editor, 'Apply label').click();
  const label = canvas(page).getByText('Review note', { exact: true });
  await expect(label).toHaveAttribute('fill', '#00acc1');
  await expect(label).toHaveAttribute('font-style', 'italic');
  await expect(label).toHaveAttribute('font-weight', '700');
  await expect(label).toHaveAttribute('text-decoration', 'underline');
  await button(page, 'My shapes').click();
  await button(page, 'Zoom in drawing').click();
  const view = await canvas(page).getAttribute('viewBox');
  const file = await download(page, 'Save editable file');
  const record = JSON.parse(file.bytes.toString());
  expect(record.settings.style.strokeStyle).toBe('dash');
  expect(record.objects.find(({ kind }) => kind === 'text')).toMatchObject({ textColor: '#00acc1', bold: true, italic: true, underline: true });
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  // Opening the identical preview URL in a new tab simulates returning after a tab close.
  const url = page.url();
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await expect(canvas(reopened).getByText('Review note', { exact: true })).toHaveAttribute('font-style', 'italic');
  await expect(canvas(reopened)).toHaveAttribute('viewBox', view);
  await expect(button(reopened, 'My shapes')).toHaveAttribute('aria-pressed', 'true');
  await button(reopened, 'Export').click();
  await button(reopened, 'SVG').click();
  const svg = await download(reopened, 'Download figure');
  expect(svg.bytes.toString()).toMatch(/font-weight="700" font-style="italic" text-decoration="underline"/);
  expect(svg.bytes.toString()).toContain('stroke-dasharray');
});

function makeSheets(names, bookType) {
  const book = workbookUtils.book_new();
  for (const [index, name] of names.entries()) {
    workbookUtils.book_append_sheet(book, workbookUtils.aoa_to_sheet([['项目', 'Amount'], [`数据-${index + 1}`, 25.5 + index]]), name);
  }
  return writeWorkbook(book, { bookType, type: 'buffer' });
}

async function importFile(page, name, bytes, mimeType = 'application/octet-stream') {
  await page.getByLabel('Choose files to import').setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
}

test('keeps draw.io caption lines separate during editing and delivery', async ({ page }) => {
  await page.goto('./en.html?tool=diagram&view=projects');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await picker.setFiles({ name: 'Station captions.drawio', mimeType: 'application/xml', buffer: Buffer.from(drawioCaptionSource()) });
  const preview = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  await expect(preview.getByRole('img', { name: 'Page preview · Station captions' })).toHaveAttribute('src', /^blob:/);
  await button(preview, 'Open as new drawing').click();
  await canvas(page).getByText('Intake', { exact: true }).dblclick();
  const edit = page.locator('.diagram-inline-text');
  const caption = edit.getByLabel('Label text');
  await expect(caption).toHaveValue('Intake\nReview');
  await caption.fill('Intake\nReview\nApproved');
  await button(edit, 'Apply label').click();
  await expect(canvas(page).locator('text')).toHaveText(['Intake', 'Review', 'Approved', 'Arrive', 'Finish']);
  await button(page, 'Export').click();
  const delivery = page.getByRole('dialog', { name: 'Export drawing' });
  await button(delivery, 'SVG').click();
  const svg = (await download(page, 'Download figure')).bytes.toString();
  expect([...svg.matchAll(/<text\b[^>]*>([^<]+)<\/text>/gu)].map(([, value]) => value))
    .toEqual(['Intake', 'Review', 'Approved', 'Arrive', 'Finish']);
  await button(page, 'Export').click();
  await button(delivery, 'draw.io').click();
  const editable = await download(page, 'Download editable file');
  const { project } = await readDrawioFile(new File([editable.bytes], editable.name), null, AbortSignal.timeout(6000));
  expect(project.pages[0].objects.map(({ label }) => label)).toEqual(['Intake\nReview\nApproved', 'Arrive\nFinish']);
});

test('keeps imported borderless draw.io rectangles and editable labels in exported copies', async ({ page }) => {
  await page.goto('./en.html?tool=diagram&view=projects');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await picker.setFiles({ name: 'Borderless stations.drawio', mimeType: 'application/xml', buffer: Buffer.from(drawioBorderlessStations) });
  const preview = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  await expect(preview.getByRole('img', { name: 'Page preview · Borderless stations' })).toHaveAttribute('src', /^blob:/);
  await button(preview, 'Open as new drawing').click();
  for (const [fill, stroke] of [['#20a084', 'none'], ['#f6b966', 'none'], ['#a4cade', '#295271']]) {
    await expect(canvas(page).locator(`path[fill="${fill}"]`)).toHaveAttribute('stroke', stroke);
  }
  await canvas(page).getByText('Queue', { exact: true }).dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('Queue A');
  await button(editor, 'Apply label').click();
  await button(page, 'Export').click();
  const delivery = page.getByRole('dialog', { name: 'Export drawing' });
  await button(delivery, 'SVG').click();
  const svg = (await download(page, 'Download figure')).bytes.toString();
  expect(svg).toContain('fill="#20a084" stroke="none"');
  expect(svg).toContain('fill="#f6b966" stroke="none"');
  expect(svg).toContain('fill="#a4cade" stroke="#295271"');
  expect(svg).toContain('>Queue A</text>');
  await button(page, 'Export').click();
  await button(delivery, 'draw.io').click();
  const editable = await download(page, 'Download editable file');
  const { project } = await readDrawioFile(new File([editable.bytes], editable.name), null, AbortSignal.timeout(6000));
  const [queue, stock, control] = project.pages[0].objects;
  expect(queue.label).toBe('Queue A');
  expect(stock.x - queue.x - queue.width).toBe(5);
  expect(queue.contours[0].role).toBe('fill');
  expect(stock.contours[0].role).toBe('fill');
  expect(control.contours).toBeUndefined();
  expect(control.color).toBe('#295271');
});

test('keeps diagrams.net sideways triangles and connected tips when editing and exporting', async ({ page }) => {
  await page.goto('./en.html?tool=diagram&view=projects');
  const selecting = page.waitForEvent('filechooser');
  await button(page, 'Open drawing file').click();
  await (await selecting).setFiles({ name: 'Direction markers.drawio', mimeType: 'application/xml', buffer: Buffer.from(drawioDirections) });
  const preview = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  await expect(preview.getByRole('img', { name: 'Page preview · Direction markers' })).toHaveAttribute('src', /^blob:/);
  await button(preview, 'Open as new drawing').click();
  for (const [fill, path] of drawioDirectionPaths) {
    await expect(canvas(page).locator(`path[fill="${fill}"]`)).toHaveAttribute('d', path);
  }
  await canvas(page).getByText('East', { exact: true }).dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('Outbound');
  await button(editor, 'Apply label').click();
  await button(page, 'Export').click();
  const results = page.getByRole('dialog', { name: 'Export drawing' });
  await button(results, 'SVG').click();
  const svg = (await download(page, 'Download figure')).bytes.toString();
  for (const [fill, path] of drawioDirectionPaths) expect(svg).toContain(`d="${path}" fill="${fill}"`);
  expect(svg).toContain('d="M 166 95 L 234 95" fill="none" stroke="#454545"');
  expect(svg).toContain('>Outbound</text>');
  await button(page, 'Export').click();
  await button(results, 'draw.io').click();
  const editable = await download(page, 'Download editable file');
  const readback = await readDrawioFile(new File([editable.bytes], editable.name), null, AbortSignal.timeout(6000));
  const byLabel = new Map(readback.project.pages[0].objects.map((item) => [item.label, item]));
  const east = byLabel.get('Outbound'), west = byLabel.get('West'), connector = byLabel.get('Route');
  expect(east.contours[0].commands[1]).toEqual({ type: 'L', values: [100, 50] });
  expect(west.contours[0].commands[1]).toEqual({ type: 'L', values: [0, 50] });
  expect(connector.from).toEqual({ point: [east.x + east.width, east.y + east.height / 2], port: { id: east.id, side: 'right', ratio: .5 } });
  expect(connector.to).toEqual({ point: [west.x, west.y + west.height / 2], port: { id: west.id, side: 'left', ratio: .5 } });
});

async function samplePng(page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 56;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2aa6b1'; ctx.fillRect(0, 0, 96, 56);
    ctx.fillStyle = '#f9d671'; ctx.fillRect(24, 13, 48, 30);
    return canvas.toDataURL().split(',')[1];
  });
  return Buffer.from(encoded, 'base64');
}

test('drops a picture and imports three small legacy worksheets, then reopens the packaged drawing without network requests', async ({ page }, testInfo) => {
  const outward = [];
  const origin = new URL(testInfo.project.use.baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outward.push(request.url());
  });
  await open(page);
  const bytes = await samplePng(page);
  const data = await page.evaluateHandle((payload) => {
    const input = new DataTransfer();
    input.items.add(new File([Uint8Array.from(atob(payload), (letter) => letter.charCodeAt(0))], 'teal-card.png', { type: 'image/png' }));
    return input;
  }, bytes.toString('base64'));
  const [clientX, clientY] = (await positions(page, [[255, 205]]))[0];
  await page.locator('.topbar').dispatchEvent('dragenter', { dataTransfer: data, clientX: 300, clientY: 25 });
  await expect(page.locator('.drop-overlay')).toBeVisible();
  await canvas(page).dispatchEvent('drop', { dataTransfer: data, clientX, clientY });
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  const book = makeSheets(['汇总', '二月', '三月'], 'biff8');
  await importFile(page, 'finance.XLS', book);
  const dialog = page.getByRole('dialog', { name: 'Import worksheets' });
  await expect(dialog.getByText('数据-1', { exact: true })).toBeVisible();
  for (const name of ['汇总', '二月', '三月']) await expect(dialog.getByRole('checkbox', { name: 'Import ' + name })).toBeChecked();
  await button(dialog, 'Insert 3 sheets').click();
  await expect(objects(page, 'table')).toHaveCount(3);
  await expect(canvas(page).getByText('数据-3', { exact: true })).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('imported-worksheets.png') });
  const project = await download(page, 'Save editable file');
  expect(project.bytes.subarray(0, 2).toString()).toBe('PK');
  const portable = await openDrawingFile(new File([project.bytes], project.name), new AbortController().signal);
  const original = [...portable.assets.values()].find(({ kind }) => kind === 'workbook');
  expect(Buffer.from(await original.blob.arrayBuffer()).equals(book)).toBeTruthy();
  await button(page, 'Close diagram').click();
  await expect(page.getByRole('heading', { name: 'Local projects' })).toBeVisible();
  await page.getByLabel('Choose a drawing, template or library file').setInputFiles({ name: project.name, mimeType: 'application/zip', buffer: project.bytes });
  await expect(objects(page, 'table')).toHaveCount(3);
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  await button(page, 'Export').click();
  const figure = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  await button(figure, 'Excalidraw').click();
  const worksheetNotice = figure.getByText('Excalidraw keeps worksheet names on shapes and omits cell values.', { exact: false });
  await expect(worksheetNotice).toContainText('Choose PowerPoint or draw.io for the visible cells.');
  await expect(worksheetNotice).toContainText('Choose FellowEra (.strata-diagram) to keep the complete workbook.');
  await button(figure, 'PowerPoint (PPTX)').click();
  await expect(worksheetNotice).toHaveCount(0);
  const pptx = await download(page, 'Download PPTX');
  const { files, parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:tbl>/g)).toHaveLength(3);
  expect(slide).toContain('<a:t>数据-3</a:t>');
  expect(files.filter((name) => name.startsWith('ppt/media/'))).toEqual(['ppt/media/image1.png']);
  await button(page, 'Export').click();
  await button(page, 'SVG').click();
  const svg = await download(page, 'Download figure');
  expect(svg.bytes.toString()).toContain('data:image/png;base64,');
  expect(svg.bytes.toString()).toContain('数据-3');
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const loading = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const pdfPage = await (await loading.promise).getPage(1);
    const text = (await pdfPage.getTextContent()).items.map(({ str }) => str).join(' ');
    expect(text).toContain('汇总');
    expect(text).toContain('数据-3');
  } finally { await loading.destroy(); }
  await button(page, 'Export').click();
  await button(page, 'PNG').click();
  await page.getByLabel('Image size').selectOption('180');
  const png = await download(page, 'Download figure');
  expect(density(png.bytes)).toEqual([11811, 11811, 1]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [format, file] of [['strata-diagram', project], ['pdf', pdf], ['png', png], ['svg', svg], ['pptx', pptx]]) {
      await writeFile(testInfo.outputPath('media-table.' + format), file.bytes);
    }
    await button(page, 'Export').click();
    await button(page, 'draw.io').click();
    const interop = await download(page, 'Download editable file');
    await writeFile(testInfo.outputPath('media-table.drawio'), interop.bytes);
  }
  expect(outward).toEqual([]);
});

test('imports only visible worksheet cells and restores their original text after reopening the drawing', async ({ page }) => {
  await open(page);
  const source = workbookUtils.book_new();
  const append = (name, rows) => {
    const sheet = workbookUtils.aoa_to_sheet(rows);
    workbookUtils.book_append_sheet(source, sheet, name);
    return sheet;
  };
  const long = 'X'.repeat(511) + '👩🏽‍🔬 confirmed';
  append('Internal', [['Internal only']]);
  const view = append('View', [['Header', 'Masked column', 'Notes'], ['Masked row', 'Other', 'Other'],
    ['Anchor', 'Other', 'Covered'], ['Report\u2028B', 'Other', long]]);
  view['!cols'] = [{}, { hidden: true }];
  view['!rows'] = [{}, { hidden: true }];
  view['!merges'] = [workbookUtils.decode_range('A3:C3')];
  append('Summary', [['Masked summary']])['!rows'] = [{ hidden: true }];
  source.Workbook = { Sheets: [{ Hidden: 2 }, {}, {}] };
  await importFile(page, 'Field report.xlsx', writeWorkbook(source, { type: 'buffer', bookType: 'xlsx' }));
  const dialog = page.getByRole('dialog', { name: 'Import worksheets' });
  await expect(dialog.getByLabel('Import Internal')).not.toBeChecked();
  await expect(dialog.getByLabel('Import View')).toBeChecked();
  await expect(dialog.getByRole('columnheader')).toHaveText(['#', 'A', 'C']);
  await expect(dialog.getByRole('rowheader')).toHaveText(['1', '3', '4']);
  await expect(dialog.getByText(/Masked|Covered/)).toHaveCount(0);
  await button(dialog, 'Insert 2 sheets').click();
  await expect(dialog.getByRole('alert')).toContainText('Summary · No visible cells');
  await button(dialog, 'Summary').click();
  await expect(dialog.getByText('No visible cells in this range. Choose a different range.', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Insert 2 sheets')).toBeDisabled();
  await dialog.getByLabel('Import Summary').uncheck();
  await button(dialog, 'Insert 1 sheet').click();
  await expect(objects(page, 'table')).toHaveCount(1);
  const saved = await download(page, 'Save editable file');
  const portable = await openDrawingFile(new File([saved.bytes], saved.name));
  const [drawing] = projectPages(portable.entries[0]);
  expect(drawing.objects[0].preview).toMatchObject({ sourceRows: [0, 2, 3], sourceColumns: [0, 2],
    cells: [['Header', 'Notes'], ['Anchor', ''], ['Report\u2028B', long.slice(0, 511)]] });
  await button(page, 'Close diagram').click();
  await page.getByLabel('Choose a drawing, template or library file').setInputFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await expect(objects(page, 'table')).toHaveCount(1);
  await button(page, 'Export').click();
  const slide = await download(page, 'Download PPTX');
  const { parts: [xml] } = await presentationParts(slide.bytes, ['ppt/slides/slide1.xml']);
  const { cells } = await page.evaluate(worksheetSlideReadback, xml);
  expect(cells.slice(1)).toEqual([['Header', 'Notes'], ['Anchor', ''], ['Report\nB', long]]);
  expect(xml).not.toMatch(/Masked|Covered|Internal only/);
});

test('exports the selected worksheet window with complete editable cells from a narrow local file import', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const external = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) external.push(request.url());
    });
    await open(page);
    const source = worksheetDeliveryFile();
    await importFile(page, 'Approval register.xlsx', source);
    const dialog = page.getByRole('dialog', { name: 'Import worksheets' });
    const address = dialog.getByLabel('Go to cell');
    await address.fill('B18');
    await button(dialog, 'Go').click();
    await expect(dialog.getByText('000017', { exact: true })).toBeVisible();
    const insert = button(dialog, 'Insert 1 sheet');
    await insert.scrollIntoViewIfNeeded();
    const point = await insert.evaluate((control) => {
      const box = control.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      return { x, y, hit: control.contains(document.elementFromPoint(x, y)) };
    });
    expect(point.hit).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    await expect(objects(page, 'table')).toHaveCount(1);
    await expect(canvas(page).getByText(/审批明细 · B18–D23/)).toBeVisible();
    const saved = await download(page, 'Save editable file');
    const portable = await openDrawingFile(new File([saved.bytes], saved.name));
    const [drawing] = projectPages(portable.entries[0]);
    expect(drawing.objects[0].preview).toMatchObject({ row: 17, column: 1 });
    expect(drawing.objects[0].preview.cells[4][1]).toBe(worksheetLongMemo.slice(0, 512));
    expect(drawing.objects[0].preview.cells[5][1]).toBe('Check '.repeat(85) + 'A');
    expect(Buffer.from(await [...portable.assets.values()][0].blob.arrayBuffer()).equals(source)).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('worksheet-first-touch.png') });
    await page.setViewportSize({ width: 1360, height: 900 });

    await button(page, 'Export').click();
    const slide = await download(page, 'Download PPTX');
    const { parts: [slideXml] } = await presentationParts(slide.bytes, ['ppt/slides/slide1.xml']);
    const { cells } = await page.evaluate(worksheetSlideReadback, slideXml);
    expect(cells.slice(1)).toEqual(worksheetDeliveryRows);

    await button(page, 'Export').click();
    await button(page, 'draw.io').click();
    const drawio = await download(page, 'Download editable file');
    expect(drawio.bytes.toString()).toContain('childLayout=tableLayout;');
    const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(8000));
    expect(received.issue).toBeUndefined();
    const [table] = received.project.pages[0].objects;
    expect(received.project.pages[0].objects).toHaveLength(1);
    expect(table).toMatchObject({ kind: 'table', label: worksheetTitle, preview: { totalRows: 6, totalColumns: 3 } });
    expect(table.preview.layout.columns.every((weight) => Math.abs(weight - 1 / 3) < .00001)).toBe(true);
    const sourceTable = received.project.assets.get(table.asset);
    const workbook = await openSheetPreview(new File([sourceTable.blob], sourceTable.name));
    const values = await workbook.previewWindow(table.sheet, { row: 0, column: 0, rows: 6, columns: 3, fullText: true });
    expect(values.cells).toEqual(worksheetDeliveryRows);
    await expect.poll(() => page.workers().filter((worker) => /\/sheet-preview\.worker-[^/]+\.js$/u.test(new URL(worker.url()).pathname)).length).toBe(0);
    expect(external).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('approval-register.xlsx'), source);
      await writeFile(evidence.outputPath('approval-worksheet.pptx'), slide.bytes);
      await writeFile(evidence.outputPath('approval-worksheet.drawio'), drawio.bytes);
    }
  } finally {
    await context.close();
  }
});

test('paginates a wide worksheet range into editable slides with repeated headings from a narrow browser', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await context.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...options) {
        if (window.holdWorksheetRange && message.action === 'range') return;
        return post.call(this, message, ...options);
      };
    });
    const page = await context.newPage();
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(request.url());
    });
    await open(page);
    const source = worksheetSlidesFile();
    await importFile(page, 'wide-approval.xlsx', source);
    const intake = page.getByRole('dialog', { name: 'Import worksheets' });
    await expect(intake.getByText(/94 rows × 34 columns/u)).toBeVisible();
    await button(intake, 'Turn into slides').tap();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const range = dialog.getByLabel('Worksheet range');
    await expect(range).toBeFocused();
    await expect(range).toHaveValue('A1:AH94');
    await range.fill('B2:AI93');
    await button(dialog, 'Preview slides').tap();
    await expect(dialog.getByRole('alert')).toHaveText('Choose a range inside the worksheet.');
    await range.fill('B2:AG93');
    await page.evaluate(() => { window.holdWorksheetRange = true; });
    const workbookWorkers = () => page.workers().filter((worker) => /sheet-preview\.worker/u.test(worker.url())).length;
    expect(workbookWorkers()).toBe(1);
    await button(dialog, 'Preview slides').tap();
    await expect.poll(workbookWorkers).toBe(2);
    await button(dialog, 'Stop').tap();
    await expect.poll(workbookWorkers).toBe(1);
    await expect(range).toHaveValue('B2:AG93');
    await expect(button(dialog, 'Preview slides')).toBeFocused();
    await page.evaluate(() => { window.holdWorksheetRange = false; });
    await button(dialog, 'Preview slides').tap();
    const status = dialog.getByText(/\d+ slides · \d+ row groups × \d+ column groups/u);
    await expect(status).toBeVisible();
    const [, total, vertical, horizontal] = (await status.textContent()).match(/(\d+) slides · (\d+) row groups × (\d+) column groups/u).map(Number);
    expect(vertical).toBeGreaterThan(1);
    expect(horizontal).toBeGreaterThan(1);
    const number = dialog.getByLabel('Page number for slides');
    await number.fill(String(total));
    await number.press('Enter');
    await expect(dialog.getByText('Repeats row 2 · Repeats column B', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: /末行\s+保留空格/u })).toHaveCount(1);
    await expect(dialog.getByRole('columnheader', { name: '审批编号' })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('worksheet-slide-preview.png') });

    const [file] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download PowerPoint').tap()]);
    const bytes = await readFile(await file.path());
    expect(file.suggestedFilename()).toBe(worksheetTitle + '.pptx');
    await verifyWorksheetSlideCoverage(page, bytes, total, { repeatRows: 1, repeatColumns: 1 });
    await dialog.getByLabel('Repeat first selected column').uncheck();
    await expect(button(dialog, 'Download PowerPoint')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(button(intake, 'Turn into slides')).toBeFocused();
    await button(intake, 'Close').click();
    await expect.poll(workbookWorkers).toBe(0);
    await expect(objects(page, 'table')).toHaveCount(0);
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('wide-approval.xlsx'), source);
      await writeFile(evidence.outputPath('wide-approval.pptx'), bytes);
      await writeFile(evidence.outputPath('slide-ranges.json'), JSON.stringify({ total, vertical, horizontal }, null, 2));
    }
  } finally { await context.close(); }
});

test('applies manual worksheet page breaks on both axes and repeats two heading rows and columns', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    let workbookWorkers = 0;
    page.on('worker', (worker) => { if (/sheet-preview\.worker/u.test(worker.url())) workbookWorkers++; });
    await open(page);
    const source = worksheetSlidesFile();
    await importFile(page, 'wide-approval.xlsx', source);
    const intake = page.getByRole('dialog', { name: 'Import worksheets' });
    await expect(intake.getByText(/94 rows × 34 columns/u)).toBeVisible();
    await button(intake, 'Turn into slides').tap();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const rows = dialog.getByLabel('Start a new page at rows');
    const columns = dialog.getByLabel('Start a new page at columns');
    const prepare = button(dialog, 'Preview slides');
    const save = button(dialog, 'Download PowerPoint');
    await expect(rows).toBeHidden();
    await dialog.getByText('Page break settings', { exact: true }).tap();
    await expect(rows).toBeVisible();
    await dialog.getByLabel('Worksheet range').fill('B2:AG93');
    await dialog.getByLabel('Rows to repeat from the start').fill('2');
    await dialog.getByLabel('Columns to repeat from the start').fill('2');
    await columns.fill('F2');
    await prepare.tap();
    await expect(columns).toBeFocused();
    await expect(dialog.getByRole('alert')).toHaveText(/F2.*Enter letters such as F/u);
    expect(workbookWorkers).toBe(1);
    await columns.fill('F；Q');
    await rows.fill('3');
    await prepare.tap();
    await expect(rows).toBeFocused();
    await expect(dialog.getByRole('alert')).toHaveText(/3.*splits the repeated headings/u);
    await rows.fill('12，42、12');
    await prepare.tap();
    await expect(dialog.getByRole('heading', { name: `${worksheetTitle} · B2:E11` })).toBeVisible();
    await expect(dialog.getByRole('columnheader')).toHaveCount(8);
    await expect(rows).toBeHidden();
    expect(workbookWorkers).toBe(2);
    const status = dialog.getByText(/\d+ slides · \d+ row groups × \d+ column groups/u);
    const [, total, vertical, horizontal] = (await status.textContent()).match(/(\d+) slides · (\d+) row groups × (\d+) column groups/u).map(Number);
    const number = dialog.getByLabel('Page number for slides');
    await number.fill(String(horizontal + 2));
    await number.press('Enter');
    await expect(dialog.getByText('Repeats rows 2–3 · Repeats columns B–C · Manual break before row 12 · Manual break before column F', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('columnheader', { name: '000001' })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('manual-breaks-preview.png') });
    const [file] = await Promise.all([page.waitForEvent('download'), save.tap()]);
    const bytes = await readFile(await file.path());
    const ranges = await verifyWorksheetSlideCoverage(page, bytes, total, { repeatRows: 2, repeatColumns: 2 });
    expect(ranges[0]).toBe('B2:E11');
    for (const [axis, starts] of [['row', [12, 42]], ['column', [6, 17]]]) {
      const bands = ranges.map((range) => readRange(range)).map(({ top, bottom, left, right }) =>
        axis === 'row' ? [top + 1, bottom + 1] : [left + 1, right + 1]);
      for (const start of starts) {
        expect(bands.some(([first]) => first === start)).toBe(true);
        expect(bands.some(([first, last]) => first < start && last >= start)).toBe(false);
      }
    }
    await dialog.getByText('Page break settings', { exact: true }).tap();
    await button(dialog, 'Clear manual breaks').tap();
    await expect(prepare).toBeFocused();
    await expect(rows).toHaveValue('');
    await expect(columns).toHaveValue('');
    await expect(save).toHaveCount(0);
    await prepare.tap();
    await expect(save).toBeEnabled();
    await expect(dialog.getByRole('heading', { name: `${worksheetTitle} · B2:E11` })).toHaveCount(0);
    expect(workbookWorkers).toBe(2);
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('manual-breaks.xlsx'), source);
      await writeFile(evidence.outputPath('manual-breaks.pptx'), bytes);
      await writeFile(evidence.outputPath('manual-break-ranges.json'), JSON.stringify({ total, vertical, horizontal, ranges }, null, 2));
    }
  } finally { await context.close(); }
});

test('omits hidden rows and columns from editable worksheet slides and declines an entirely hidden range', async ({ page }) => {
  const source = workbookUtils.book_new();
  const sheet = workbookUtils.aoa_to_sheet([
    ['Site', 'Internal', 'Units'], ['North', 'Private', 32], ['HiddenRow', 'Internal', 27], ['South', 'Private', 18],
  ]);
  sheet['!rows'] = [{}, {}, { hidden: true }];
  sheet['!cols'] = [{}, { hidden: true }, {}];
  workbookUtils.book_append_sheet(source, sheet, 'Counts');
  await open(page);
  await importFile(page, 'counts.xlsx', writeWorkbook(source, { bookType: 'xlsx', type: 'buffer', cellStyles: true }));
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Turn into slides').click();
  const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
  const range = dialog.getByLabel('Worksheet range');
  const preview = button(dialog, 'Preview slides');
  await expect(range).toHaveValue('A1:C4');
  await range.fill('B1:B4');
  await preview.click();
  await expect(dialog.getByRole('alert')).toHaveText('No visible cells in this range. Choose a different range.');
  await expect(button(dialog, 'Download PowerPoint')).toHaveCount(0);
  await range.fill('A1:C4');
  await preview.click();
  await expect(dialog.getByText('Hidden rows and columns are omitted from slides.', { exact: true })).toBeVisible();
  await expect(dialog.getByText('1 slide · 1 row group × 1 column group', { exact: true })).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download PowerPoint').click()]);
  const { parts: [xml] } = await presentationParts(await readFile(await file.path()), ['ppt/slides/slide1.xml']);
  expect(xml).not.toMatch(/HiddenRow|Internal|Private/u);
  const { cells } = await page.evaluate(worksheetSlideReadback, xml);
  expect(cells).toEqual([['Site', 'Units'], ['North', '32'], ['South', '18']]);
});

test('uses saved Excel print areas, external titles and manual breaks in editable slides', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await context.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...options) {
        if (window.stopSavedPreview && message.action === 'printRanges') return;
        return post.call(this, message, ...options);
      };
    });
    const page = await context.newPage();
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(request.url());
    });
    await open(page);
    const source = await worksheetSavedPrintFile();
    await importFile(page, 'saved-print-layout.xlsx', source);
    const intake = page.getByRole('dialog', { name: 'Import worksheets' });
    await button(intake, 'Turn into slides').tap();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const summary = dialog.getByText('Saved Excel print settings', { exact: true });
    const useSaved = button(dialog, 'Use saved print layout');
    const save = button(dialog, 'Download PowerPoint');
    const custom = dialog.getByLabel('Worksheet range');
    await expect(custom).toHaveValue('A1:AH94');
    await custom.fill('C5:J17');
    await expect(useSaved).toBeHidden();
    await summary.tap();
    await expect(dialog.getByText('Title rows 2–3 · Title columns B–C', { exact: true })).toBeVisible();
    await page.evaluate(() => { window.stopSavedPreview = true; });
    const workerCount = () => page.workers().filter((worker) => /sheet-preview\.worker/u.test(worker.url())).length;
    await useSaved.tap();
    await expect.poll(workerCount).toBe(2);
    await button(dialog, 'Stop').tap();
    await expect(useSaved).toBeFocused();
    await expect.poll(workerCount).toBe(1);
    await page.evaluate(() => { window.stopSavedPreview = false; });
    await useSaved.tap();
    await expect(dialog.getByRole('heading', { name: `${printWorksheetTitle} · F9:J11` })).toBeVisible();
    await expect(dialog.getByText('Repeats rows 2–3 · Repeats columns B–C', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('columnheader', { name: '000001' })).toBeVisible();
    const status = dialog.getByText(/\d+ slides · 2 saved print areas/u);
    const total = Number((await status.textContent()).match(/^\d+/u)[0]);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('saved-excel-print-preview.png') });
    const [file] = await Promise.all([page.waitForEvent('download'), save.tap()]);
    const bytes = await readFile(await file.path());
    const ranges = await verifyWorksheetSlideCoverage(page, bytes, total, { repeatRows: 2, repeatColumns: 2, requested: savedPrintAreas });
    for (const [key, addresses] of [['top', [11, 41, 67, 89]], ['left', [10, 26]]]) {
      for (const address of addresses) expect(ranges.map(readRange).some((range) => range[key] === address)).toBe(true);
    }
    await summary.tap();
    const picker = dialog.getByRole('combobox', { name: 'Print area', exact: true });
    await picker.selectOption({ label: savedPrintAreas[1] });
    await expect(save).toHaveCount(0);
    await useSaved.tap();
    await expect(dialog.getByRole('heading', { name: `${printWorksheetTitle} · V63:Z67` })).toBeVisible();
    const second = dialog.getByText(/\d+ slides · 1 saved print area$/u);
    const secondCount = Number((await second.textContent()).match(/^\d+/u)[0]);
    const [one] = await Promise.all([page.waitForEvent('download'), save.tap()]);
    await verifyWorksheetSlideCoverage(page, await readFile(await one.path()), secondCount,
      { repeatRows: 2, repeatColumns: 2, requested: [savedPrintAreas[1]] });
    await button(dialog, 'Use a custom range').tap();
    await expect(custom).toBeFocused();
    await expect(custom).toHaveValue('C5:J17');
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('saved-print-layout.xlsx'), source);
      await writeFile(evidence.outputPath('saved-print-layout.pptx'), bytes);
      await writeFile(evidence.outputPath('saved-print-ranges.json'), JSON.stringify({ total, ranges }, null, 2));
    }
  } finally { await context.close(); }
});

test('keeps native merged worksheet cells in the slide preview and on both sides of manual breaks', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await open(page);
    await importFile(page, 'merged-headings.xlsx', worksheetMergedFile());
    const intake = page.getByRole('dialog', { name: 'Import worksheets' });
    await button(intake, 'Turn into slides').tap();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    await expect(dialog.getByLabel('Worksheet range')).toHaveValue('A1:J7');
    await dialog.getByLabel('Worksheet range').fill('A1:D6');
    await dialog.getByLabel('Repeat first selected column').uncheck();
    await dialog.getByText('Page break settings', { exact: true }).tap();
    await dialog.getByLabel('Start a new page at rows').fill('5');
    await dialog.getByLabel('Start a new page at columns').fill('C');
    await button(dialog, 'Preview slides').tap();
    await expect(dialog.getByText('4 slides · 2 row groups × 2 column groups', { exact: true })).toBeVisible();
    const preview = dialog.getByRole('region', { name: 'Slide table preview' });
    const title = preview.getByRole('columnheader', { name: worksheetMergeTitle });
    await expect(title).toHaveAttribute('rowspan', '2');
    await expect(title).toHaveAttribute('colspan', '2');
    await expect(preview.getByText('立项 000041', { exact: true })).toHaveAttribute('rowspan', '2');
    await expect(preview.locator('tbody tr').nth(1).locator('td')).toHaveCount(0);
    await expect(dialog.getByText(/Merged cells crossing a page or selection edge/u)).toBeVisible();
    await expect(preview.getByText(/HIDDEN/u)).toHaveCount(0);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('merged-worksheet-touch.png') });
    const next = button(dialog, 'Next slides page');
    await next.tap();
    await expect(title).toHaveCount(0);
    await expect(preview.locator('th[rowspan="2"][colspan="2"]')).toHaveText('');
    await expect(preview.getByText('D4', { exact: true })).toBeVisible();
    const target = await next.evaluate((control) => {
      control.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      const { x, y, width, height } = control.getBoundingClientRect();
      const center = { x: x + width / 2, y: y + height / 2 };
      return { ...center, hit: control.contains(document.elementFromPoint(center.x, center.y)) };
    });
    expect(target.hit).toBe(true);
    await page.touchscreen.tap(target.x, target.y);
    await expect(title).toHaveAttribute('colspan', '2');
    await expect(title).not.toHaveAttribute('rowspan', '2');
    await expect(preview.getByText('立项 000041', { exact: true })).toHaveCount(0);
    await expect(preview.getByText('B6', { exact: true })).toBeVisible();
    const [file] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download PowerPoint').tap()]);
    const bytes = await readFile(await file.path());
    const names = [1, 2, 3, 4].map((index) => 'ppt/slides/slide' + index + '.xml');
    const { parts } = await presentationParts(bytes, names);
    const slides = await Promise.all(parts.map((xml) => page.evaluate(worksheetSlideReadback, xml)));
    expect(slides.every(({ cells, gridColumns }) => cells.every((row) => row.length === gridColumns))).toBe(true);
    expect(slides[0].spans.slice(0, 2)).toEqual([
      [{ gridSpan: '2', rowSpan: '2' }, { rowSpan: '2', hMerge: '1' }],
      [{ gridSpan: '2', vMerge: '1' }, { hMerge: '1', vMerge: '1' }],
    ]);
    expect(slides[0].spans[2][0]).toEqual({ rowSpan: '2' });
    expect(slides[1].spans[0][0]).toEqual({ gridSpan: '2', rowSpan: '2' });
    expect(slides[2].spans[0][0]).toEqual({ gridSpan: '2' });
    expect(slides.map(({ cells }) => cells[0][0])).toEqual([worksheetMergeTitle, '', worksheetMergeTitle, '']);
    expect(slides.flatMap(({ cells }) => cells.flat()).filter(Boolean)).toEqual([
      worksheetMergeTitle, '立项 000041', 'B3', 'B4', 'C3', 'D3', 'C4', 'D4',
      worksheetMergeTitle, 'B5', 'A6', 'B6', 'C5', 'D5', 'C6', 'D6',
    ]);
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('merged-worksheet-slides.pptx'), bytes);
  } finally { await context.close(); }
});

test('keeps Excel formatting in editable slides and lets a touch user switch to the workbench colors', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await open(page);
    await importFile(page, 'styled-worksheet.xlsx', await worksheetStyledFile());
    await button(page, 'Turn into slides').click();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const keep = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
    await expect(keep).toHaveCount(0);
    await dialog.getByText('Saved Excel print settings', { exact: true }).click();
    await button(dialog, 'Use saved print layout').click();
    const preview = dialog.getByRole('region', { name: 'Slide table preview' });
    const header = preview.getByText(worksheetFormatTitle, { exact: true });
    const review = preview.getByText('复核 / Revue', { exact: true });
    const blank = preview.locator('tr').nth(3).locator('td').nth(2);
    await expect(keep).toBeChecked();
    await expect(header).toHaveAttribute('colspan', '2');
    await expect(header).toHaveCSS('background-color', 'rgb(34, 59, 86)');
    await expect(header).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(header).toHaveCSS('font-weight', '700');
    await expect(header).toHaveCSS('text-align', 'center');
    await expect(header).toHaveCSS('vertical-align', 'middle');
    await expect(review).toHaveCSS('background-color', 'rgb(0, 124, 120)');
    await expect(review).toHaveCSS('font-style', 'italic');
    await expect(review).toHaveCSS('text-align', 'right');
    await expect(review).toHaveCSS('vertical-align', 'bottom');
    await expect(blank).toBeEmpty();
    await expect(blank).toHaveCSS('background-color', 'rgb(144, 144, 144)');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('styled-worksheet-touch.png') });

    const styled = await download(page, 'Download PowerPoint');
    const point = await keep.evaluate((control) => {
      control.scrollIntoView({ block: 'center', behavior: 'instant' });
      const { x, y, width, height } = control.getBoundingClientRect();
      const center = { x: x + width / 2, y: y + height / 2 };
      return { ...center, hit: control === document.elementFromPoint(center.x, center.y) };
    });
    expect(point.hit).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    await expect(keep).not.toBeChecked();
    await expect(header).not.toHaveCSS('background-color', 'rgb(34, 59, 86)');
    await expect(header).toHaveAttribute('colspan', '2');
    const plain = await download(page, 'Download PowerPoint');

    const filename = 'ppt/slides/slide1.xml';
    const [source, theme] = await Promise.all([styled, plain].map(async (file) => (await presentationParts(file.bytes, [filename])).parts[0]));
    const native = await page.evaluate(worksheetSlideReadback, source);
    expect(native).toEqual(await page.evaluate(worksheetSlideReadback, theme));
    expect(native.cells[1][1]).toBe('37.50');
    expect(native.spans[0][0]).toHaveProperty('gridSpan', '2');
    expect(source).toMatch(/<a:pPr algn="ctr"[^>]*>.*?<a:rPr sz="1400" b="1"[^>]*>.*?<a:latin typeface="Arial"/su);
    expect(source).toMatch(/<a:pPr algn="r"[^>]*>.*?<a:rPr sz="1100" b="0" i="1" u="sng"/su);
    expect(source).toMatch(/<a:tcPr [^>]*anchor="ctr"[^>]*>.*?<a:solidFill><a:srgbClr val="223B56"/su);
    for (const color of ['223B56', '007C78', '909090']) {
      expect(source).toContain(`<a:srgbClr val="${color}"/>`);
      expect(theme).not.toContain(`<a:srgbClr val="${color}"/>`);
    }
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('styled-worksheet.pptx'), styled.bytes);
  } finally { await context.close(); }
});

test('preserves worksheet border segments, shared edges and diagonal lines in the editable slide', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await open(page);
    await importFile(page, 'border-approval.xlsx', await worksheetStyledFile({ borders: true }));
    await button(page, 'Turn into slides').click();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    await dialog.getByText('Saved Excel print settings', { exact: true }).click();
    await button(dialog, 'Use saved print layout').click();
    const preview = dialog.getByRole('region', { name: 'Slide table preview' });
    const keep = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
    await expect(keep).toBeChecked();
    const heading = preview.getByText(worksheetFormatTitle, { exact: true });
    await expect(heading).toHaveAttribute('colspan', '2');
    const solid = heading.locator('line[stroke="#d8366b"]');
    const dashed = heading.locator('line[stroke="#ea8300"]');
    await expect(solid).toHaveCount(1);
    await expect(dashed).toHaveCount(1);
    await expect(dashed).toHaveAttribute('data-worksheet-border', 'mediumDashed');
    expect(Number(await solid.getAttribute('x2'))).toEqual(Number(await dashed.getAttribute('x1')));
    await expect(heading.locator('line[data-worksheet-border="double"]')).toHaveCount(4);
    await expect(preview.getByText('37.50', { exact: true })).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    const blank = preview.locator('tr').nth(3).locator('td').nth(2);
    await expect(blank).toBeEmpty();
    await expect(blank.locator('line[data-worksheet-border="dashDot"]')).toHaveAttribute('stroke', '#2251ad');
    await expect(preview.locator('line[data-worksheet-border="dotted"]')).toHaveAttribute('stroke', '#9a5bcc');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('worksheet-bordered-touch.png') });

    const styled = await download(page, 'Download PowerPoint');
    await keep.uncheck();
    await expect(preview.locator('line[data-worksheet-border]')).toHaveCount(0);
    await expect(heading).toHaveAttribute('colspan', '2');
    const plain = await download(page, 'Download PowerPoint');
    const filename = 'ppt/slides/slide1.xml';
    const [source, theme] = await Promise.all([styled, plain].map(async (file) => (await presentationParts(file.bytes, [filename])).parts[0]));
    expect(await page.evaluate(worksheetSlideReadback, source)).toEqual(await page.evaluate(worksheetSlideReadback, theme));
    const actual = await page.evaluate((xml) => {
      const document = new DOMParser().parseFromString(xml, 'application/xml');
      const ns = 'http://schemas.openxmlformats.org/drawingml/2006/main';
      const ppt = 'http://schemas.openxmlformats.org/presentationml/2006/main';
      const direct = (element, name) => Array.from(element.children).find((node) => node.localName === name);
      const readLine = (line) => ({ color: line.getElementsByTagNameNS(ns, 'srgbClr')[0]?.getAttribute('val') ?? null,
        dash: direct(line, 'prstDash')?.getAttribute('val') ?? null, compound: line.getAttribute('cmpd') });
      const rows = Array.from(document.getElementsByTagNameNS(ns, 'tr'), (row) => Array.from(row.children, (cell) => direct(cell, 'tcPr')));
      const group = document.getElementsByTagNameNS(ppt, 'grpSp')[0];
      return {
        cells: [[0, 0, 'lnT'], [0, 0, 'lnB'], [1, 1, 'lnT'], [2, 0, 'lnT'], [3, 2, 'lnL'], [3, 2, 'lnBlToTr']]
          .map(([r, c, key]) => readLine(direct(rows[r][c], key))),
        overlays: Array.from(group.getElementsByTagNameNS(ns, 'ln'), readLine),
        groupedNativeTable: group.getElementsByTagNameNS(ppt, 'graphicFrame').length,
      };
    }, source);
    expect(actual).toEqual({
      cells: [
        { color: null, dash: null, compound: null },
        { color: '00687F', dash: 'solid', compound: 'dbl' },
        { color: '00687F', dash: 'solid', compound: 'dbl' },
        { color: 'C53F2E', dash: 'dash', compound: 'sng' },
        { color: '9A5BCC', dash: 'sysDot', compound: 'sng' },
        { color: '2251AD', dash: 'dashDot', compound: 'sng' },
      ],
      overlays: [{ color: 'D8366B', dash: 'solid', compound: 'sng' }, { color: 'EA8300', dash: 'dash', compound: 'sng' }],
      groupedNativeTable: 1,
    });
    for (const color of ['D8366B', '00687F', 'EA8300', 'C53F2E', '9A5BCC', '2251AD']) expect(theme).not.toContain(`val="${color}"`);
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('segmented-border-slide.pptx'), styled.bytes);
  } finally { await context.close(); }
});

test('exports the conditional colors reviewed in a cropped worksheet as native slide cells', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page);
    await importFile(page, 'conditional-approval.xlsx', await worksheetConditionalFile());
    await button(page, 'Turn into slides').click();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const preview = dialog.getByRole('region', { name: 'Slide table preview' });
    await dialog.getByText('Saved Excel print settings', { exact: true }).click();
    await button(dialog, 'Use saved print layout').click();
    await expect(preview.getByText('1,018.00', { exact: true })).toHaveCSS('background-color', 'rgb(252, 232, 166)');
    await expect(preview.getByText('-80.00', { exact: true })).toHaveCSS('background-color', 'rgb(227, 73, 103)');
    await button(dialog, 'Use a custom range').click();
    const range = dialog.getByLabel('Worksheet range');
    await range.fill('B3:D4');
    await button(dialog, 'Preview slides').click();
    const keep = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
    await expect(keep).toBeChecked();
    await expect(preview.getByText('650.00', { exact: true })).toHaveCSS('color', 'rgb(103, 53, 34)');
    await expect(preview.getByText('待复核', { exact: true })).toHaveCSS('background-color', 'rgb(98, 68, 171)');
    await expect(preview.getByText('48', { exact: true })).toHaveCSS('background-color', 'rgb(148, 196, 188)');
    await expect(preview.getByText('83', { exact: true })).toHaveCSS('background-color', 'rgb(60, 143, 131)');
    const styled = await download(page, 'Download PowerPoint');
    await keep.uncheck();
    await expect(preview.getByText('48', { exact: true })).not.toHaveCSS('background-color', 'rgb(148, 196, 188)');
    const plain = await download(page, 'Download PowerPoint');
    const filename = 'ppt/slides/slide1.xml';
    const [source, theme] = await Promise.all([styled, plain].map(async (file) => (await presentationParts(file.bytes, [filename])).parts[0]));
    expect(await page.evaluate(worksheetSlideReadback, source)).toEqual(await page.evaluate(worksheetSlideReadback, theme));
    for (const color of ['FCE8A6', '673522', '6244AB', '94C4BC', '3C8F83']) {
      expect(source).toContain('val="' + color + '"');
      expect(theme).not.toContain('val="' + color + '"');
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('conditional-worksheet-slide.pptx'), styled.bytes);

    await range.fill('D2:E5');
    await button(dialog, 'Preview slides').click();
    await keep.check();
    await expect(dialog.getByText(/Some Excel conditional rules could not be rendered locally/)).toBeVisible();
    await expect(preview.getByText('15', { exact: true })).toHaveCSS('background-color', 'rgb(230, 245, 241)');
  } finally { await context.close(); }
});

test('exports native ranked and average highlights using the full worksheet rule ranges', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const origin = new URL(baseURL).origin;
    const external = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) external.push(url.href);
    });
    await open(page);
    await importFile(page, 'ranked.xlsx', await worksheetRankedFile());
    await button(page, 'Turn into slides').tap();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const region = dialog.getByRole('region', { name: 'Slide table preview' });
    const cell = (row, column) => region.locator('tr').nth(row).locator('td, th').nth(column);
    await dialog.getByText('Saved Excel print settings', { exact: true }).tap();
    await button(dialog, 'Use saved print layout').tap();
    // EX-001 contributes to the ranking, but Excel hides its row from the slide.
    const tickets = ['Ticket', 'EX-002', 'EX-003', 'EX-004', 'EX-005', 'EX-006',
      'EX-007', 'EX-008', 'EX-009', 'Pending', 'Unavailable'];
    const byTicket = (ticket, column) => region.locator('tr').filter({ hasText: ticket }).locator('td, th').nth(column);
    await expect(region.locator('tr > :first-child')).toHaveText(tickets);
    for (const ticket of ['EX-002', 'EX-003']) {
      await expect(byTicket(ticket, 1)).toHaveText('90');
      await expect(byTicket(ticket, 1)).toHaveCSS('background-color', 'rgb(222, 192, 255)');
    }
    await expect(byTicket('EX-004', 1)).toHaveText('999');
    await expect(byTicket('EX-004', 1)).not.toHaveCSS('background-color', 'rgb(222, 192, 255)');
    for (const ticket of ['EX-008', 'EX-009']) {
      await expect(byTicket(ticket, 2)).toHaveCSS('background-color', 'rgb(255, 230, 170)');
    }
    await expect(byTicket('EX-003', 3)).toHaveCSS('background-color', 'rgb(189, 235, 212)');
    await expect(byTicket('EX-004', 4)).toHaveCSS('background-color', 'rgb(168, 220, 237)');
    await expect(dialog.getByText(/Some Excel conditional rules could not be rendered locally/)).toHaveCount(0);
    const styled = await download(page, 'Download PowerPoint');
    const keep = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
    await keep.uncheck();
    await expect(byTicket('EX-003', 1)).not.toHaveCSS('background-color', 'rgb(222, 192, 255)');
    const plain = await download(page, 'Download PowerPoint');
    const files = ['ppt/slides/slide1.xml'];
    const [source, theme] = await Promise.all([styled, plain].map((file) => presentationParts(file.bytes, files).then(({ parts }) => parts[0])));
    const exported = await page.evaluate(worksheetSlideReadback, source);
    expect(exported).toEqual(await page.evaluate(worksheetSlideReadback, theme));
    expect(exported.cells.map(row => row[0])).toEqual(tickets);
    expect(exported.cells.slice(1, 4).map(row => row[1])).toEqual(['90', '90', '999']);
    for (const color of ['DEC0FF', 'FFE6AA', 'BDEBD4', 'A8DCED']) {
      expect(source).toContain('val="' + color + '"');
      expect(theme).not.toContain('val="' + color + '"');
    }
    await button(dialog, 'Use a custom range').tap();
    await dialog.getByLabel('Worksheet range').fill('B3:E5');
    await button(dialog, 'Preview slides').tap();
    await keep.check();
    await expect(cell(0, 0)).toHaveCSS('background-color', 'rgb(222, 192, 255)');
    await expect(cell(1, 0)).toHaveCSS('background-color', 'rgb(222, 192, 255)');
    await expect(cell(2, 0)).not.toHaveCSS('background-color', 'rgb(222, 192, 255)');
    await expect(cell(2, 1)).not.toHaveCSS('background-color', 'rgb(255, 230, 170)');
    await expect(cell(1, 2)).toHaveCSS('background-color', 'rgb(189, 235, 212)');
    await expect(cell(2, 3)).toHaveCSS('background-color', 'rgb(168, 220, 237)');
    expect(external).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await page.screenshot({ path: evidence.outputPath('worksheet-ranked-highlight-touch.png') });
      await writeFile(evidence.outputPath('worksheet-ranked-highlight.pptx'), styled.bytes);
    }
  } finally { await context.close(); }
});

test('keeps signed worksheet data bars and hidden values inside editable slide cells', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const origin = new URL(baseURL).origin;
    const external = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) external.push(url.href);
    });
    await open(page);
    await importFile(page, 'variance.xlsx', await worksheetDataBarFile());
    await button(page, 'Turn into slides').click();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    await dialog.getByText('Saved Excel print settings', { exact: true }).click();
    await button(dialog, 'Use saved print layout').click();
    const region = dialog.getByRole('region', { name: 'Slide table preview' });
    const cell = (row, column) => region.locator('tr').nth(row).locator('td, th').nth(column);
    const preview = (row, column) => cell(row, column).locator('svg.diagram-worksheet-cell-artwork');
    await expect(region.getByText('EXP-01', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Some Excel conditional rules could not be rendered locally/)).toHaveCount(0);
    await expect(preview(1, 1).locator('rect[fill="#e34967"]')).toHaveCount(1);
    await expect(preview(3, 1).locator('rect[fill="#211c38"]')).not.toHaveCount(0);
    await expect(preview(3, 1).locator('rect[fill="#117567"]')).toHaveCount(0);
    await expect(preview(1, 2)).toHaveCount(0);
    await expect(cell(1, 2).getByText('20', { exact: true })).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    await expect(preview(2, 2).locator('rect[fill="#6244ab"]')).toHaveCount(1);
    const [negative, positive] = await Promise.all([
      preview(1, 1).locator('rect[fill="#e34967"]').getAttribute('x'), preview(4, 1).locator('rect[fill="#117567"]').getAttribute('x'),
    ]);
    expect(Number(negative)).toBeLessThan(Number(positive));
    const styled = await download(page, 'Download PowerPoint');
    const format = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
    await format.uncheck();
    await expect(region.locator('svg.diagram-worksheet-cell-artwork')).toHaveCount(0);
    await expect(cell(1, 2).getByText('20', { exact: true })).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    const plain = await download(page, 'Download PowerPoint');
    const parts = ['ppt/slides/slide1.xml', 'ppt/slides/_rels/slide1.xml.rels'];
    const [source, neutral] = await Promise.all([styled, plain].map((file) => presentationParts(file.bytes, parts)));
    expect(await page.evaluate(worksheetSlideReadback, source.parts[0])).toEqual(await page.evaluate(worksheetSlideReadback, neutral.parts[0]));
    expect(source.parts[0].match(/<a:blipFill>/gu)).toHaveLength(8);
    const hiddenValues = await page.evaluate((xml) => {
      const slide = new DOMParser().parseFromString(xml, 'application/xml');
      const drawings = 'http://schemas.openxmlformats.org/drawingml/2006/main';
      return [...slide.getElementsByTagNameNS(drawings, 'tc')].flatMap((cell) =>
        [...cell.getElementsByTagNameNS(drawings, 'alpha')].some((tag) => tag.getAttribute('val') === '0') ?
          [cell.getElementsByTagNameNS(drawings, 't')[0]?.textContent] : []);
    }, source.parts[0]);
    expect(hiddenValues).toEqual(['20', '40', '60', '100']);
    expect(source.parts[1].match(/\/image"/gu)).toHaveLength(8);
    expect(neutral.parts[0]).not.toContain('<a:blipFill>');
    expect(neutral.parts[0]).not.toContain('<a:alpha');

    await button(dialog, 'Use a custom range').click();
    await dialog.getByLabel('Worksheet range').fill('B3:C5');
    await button(dialog, 'Preview slides').click();
    await format.check();
    await expect(preview(0, 0).locator('rect[fill="#e34967"]')).toHaveCount(1);
    await expect(preview(2, 0).locator('rect[fill="#117567"]')).toHaveCount(1);
    await expect(cell(0, 1).getByText('40', { exact: true })).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    const length = Number(await preview(0, 1).locator('rect[fill="#6244ab"]').getAttribute('width'));
    expect(length).toBeGreaterThan(.23);
    expect(length).toBeLessThan(.25);
    expect(external).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await page.screenshot({ path: evidence.outputPath('worksheet-data-bars-touch.png') });
      await writeFile(evidence.outputPath('worksheet-data-bars.pptx'), styled.bytes);
    }
  } finally { await context.close(); }
});

test('keeps reviewed worksheet threshold icons and editable values in PowerPoint', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const origin = new URL(baseURL).origin;
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await open(page);
    await importFile(page, 'ratings.xlsx', await worksheetIconSetFile());
    await button(page, 'Turn into slides').click();
    const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
    const preview = dialog.getByRole('region', { name: 'Slide table preview' });
    await dialog.getByText('Saved Excel print settings', { exact: true }).click();
    await button(dialog, 'Use saved print layout').click();
    const cell = (row, column) => preview.locator('tr').nth(row).locator('td, th').nth(column);
    const marks = (row, column) => cell(row, column).locator('path[data-worksheet-icon]');
    const keep = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
    await expect(cell(1, 1).getByText('20', { exact: true })).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    await expect(marks(1, 1)).toHaveAttribute('data-worksheet-icon', 'circle-green');
    const circle = await marks(1, 1).boundingBox();
    expect(Math.abs(circle.width - circle.height)).toBeLessThan(.5);
    await expect(cell(1, 2)).toHaveCSS('text-align', 'left');
    await expect(marks(3, 1)).toHaveAttribute('data-worksheet-icon', 'circle-amber');
    await expect(marks(4, 1)).toHaveAttribute('data-worksheet-icon', 'circle-amber');
    await expect(marks(5, 1)).toHaveAttribute('data-worksheet-icon', 'circle-red');
    await expect(marks(4, 2)).toHaveAttribute('data-worksheet-icon', 'triangle-up-green');
    await expect(marks(1, 3)).toHaveAttribute('data-worksheet-icon', 'flag-red');
    await expect(marks(3, 3)).toHaveCount(0);
    await expect(marks(5, 3)).toHaveAttribute('data-worksheet-icon', 'check-green');
    await expect(dialog.getByText(/Some Excel conditional rules could not be rendered locally/)).toHaveCount(0);
    const styled = await download(page, 'Download PowerPoint');
    await keep.uncheck();
    await expect(preview.locator('path[data-worksheet-icon]')).toHaveCount(0);
    await expect(cell(1, 1).getByText('20', { exact: true })).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    const plain = await download(page, 'Download PowerPoint');
    const entries = ['ppt/slides/slide1.xml', 'ppt/slides/_rels/slide1.xml.rels'];
    const [source, neutral] = await Promise.all([styled, plain].map(({ bytes }) => presentationParts(bytes, entries)));
    expect(await page.evaluate(worksheetSlideReadback, source.parts[0])).toEqual(await page.evaluate(worksheetSlideReadback, neutral.parts[0]));
    expect(source.parts[0].match(/<a:blipFill>/gu)).toHaveLength(16);
    expect(source.parts[1].match(/\/image"/gu).length).toBeLessThan(16);
    expect(neutral.parts[0]).not.toContain('<a:blipFill>');
    const cells = await page.evaluate((xml) => {
      const slide = new DOMParser().parseFromString(xml, 'application/xml');
      const ns = 'http://schemas.openxmlformats.org/drawingml/2006/main';
      return [...slide.getElementsByTagNameNS(ns, 'tr')].slice(1).map((row) => [...row.children].slice(1).map((cell) => {
        const get = (name) => cell.getElementsByTagNameNS(ns, name)[0];
        const attributes = get('tcPr');
        return { hidden: get('alpha')?.getAttribute('val') === '0',
          moreRightMargin: Number(attributes.getAttribute('marR')) > Number(attributes.getAttribute('marL')) };
      }));
    }, source.parts[0]);
    expect(cells.map((row) => row[0].hidden)).toEqual(Array(6).fill(true));
    expect(cells.map((row) => row[1].moreRightMargin)).toEqual(Array(6).fill(true));
    expect(cells.map((row) => row[2].moreRightMargin)).toEqual([true, true, false, false, true, true]);
    await button(dialog, 'Use a custom range').click();
    await dialog.getByLabel('Worksheet range').fill('C4:D5');
    await button(dialog, 'Preview slides').click();
    await keep.check();
    await expect(marks(0, 0)).toHaveAttribute('data-worksheet-icon', 'dash-amber');
    await expect(marks(1, 0)).toHaveAttribute('data-worksheet-icon', 'triangle-up-green');
    await expect(marks(0, 1)).toHaveCount(0);
    expect(outside).toEqual([]);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await page.screenshot({ path: evidence.outputPath('worksheet-icon-sets-touch.png') });
      await writeFile(evidence.outputPath('worksheet-icon-sets.pptx'), styled.bytes);
    }
  } finally { await context.close(); }
});

test('jumps to a late worksheet cell beyond the canvas window and retains the entire XLSX source', async ({ page }, testInfo) => {
  await open(page);
  const book = workbookUtils.book_new();
  workbookUtils.book_append_sheet(book, { A1: { t: 's', v: 'First row' }, K300007: { t: 's', v: 'Tail marker' }, '!ref': 'A1:K300007' }, 'Large grid');
  const source = writeWorkbook(book, { bookType: 'xlsx', type: 'buffer', bookSST: true });
  await importFile(page, 'large.xlsx', source);
  const sheet = page.getByRole('dialog', { name: 'Import worksheets' });
  await expect(sheet.getByText(/300,007 rows × 11 columns/)).toBeVisible();
  await expect(sheet.locator('tbody tr')).toHaveCount(16);
  await sheet.getByLabel('Go to cell').fill('K300007');
  await button(sheet, 'Go').click();
  await expect(sheet.getByText('Tail marker', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('late-worksheet-window.png') });
  await button(sheet, 'Insert 1 sheet').click();
  await expect(canvas(page).getByText('Tail marker', { exact: true })).toBeVisible();
  const original = await download(page, 'Download source file');
  expect(original.name).toBe('large.xlsx');
  expect(original.bytes.equals(source)).toBeTruthy();
  await button(page, 'Choose worksheet window').click();
  const worksheet = page.getByRole('dialog', { name: 'Choose a worksheet window' });
  await expect(worksheet.getByLabel('Go to cell')).toHaveValue('K300007');
  await expect(button(worksheet, 'Download source file')).toBeVisible();
});

test('persists an image symbol, a favorite, and a template, and imports a library backup into a fresh browser context', async ({ page, browser }) => {
  await open(page);
  await importFile(page, 'Teal image.png', await samplePng(page), 'image/png');
  await expect(objects(page, 'image')).toHaveCount(1);
  await button(page, 'Favorite Rectangle').click();
  await expect(button(page, 'Favorite Rectangle')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Add to My shapes').click();
  let dialog = page.getByRole('dialog', { name: 'Add to My shapes' });
  await dialog.getByLabel('Name').fill('Teal border');
  await button(dialog, 'Save').click();
  await expect(dialog).toHaveCount(0);
  await button(page, 'Templates').click();
  await button(page, 'Save current page as a template').click();
  dialog = page.getByRole('dialog', { name: 'Save current page as a template' });
  await dialog.getByLabel('Name').fill('Reusable board');
  await button(dialog, 'Save').click();
  await button(page, 'Templates').click();
  await button(page, 'My templates').click();
  const template = await download(page, 'Download Reusable board');
  expect(template.name).toMatch(/\.strata-template$/);
  const templateData = await openDrawingFile(new File([template.bytes], template.name));
  expect(templateData.type).toBe('template');
  expect(templateData.assets.size).toBe(1);
  await button(page, 'Close dialog').click();
  await button(page, 'Close diagram').click();
  await expect(page.getByRole('heading', { name: 'Local projects' })).toBeVisible();
  const backup = await download(page, 'Back up shapes and templates');
  const isolated = await browser.newContext();
  try {
    const clean = await isolated.newPage();
    await clean.goto(page.url());
    await clean.getByLabel('Choose a drawing, template or library file').setInputFiles({ name: backup.name, mimeType: 'application/zip', buffer: backup.bytes });
    await expect(clean.getByText('Imported into the local shape and template library.')).toBeVisible();
    await button(clean, 'New drawing').click();
    await button(clean, 'My shapes').click();
    await expect(button(clean, 'Favorite Rectangle')).toHaveAttribute('aria-pressed', 'true');
    await button(clean, 'Teal border').click();
    await expect(objects(clean, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
    await button(clean, 'Templates').click();
    await button(clean, 'My templates').click();
    await button(clean, 'Reusable board').click();
    await expect(objects(clean, 'image')).toHaveCount(2);
  } finally { await isolated.close(); }
});

test('rejects a stale autosave from another tab and offers a separate local copy', async ({ page, context }) => {
  await open(page);
  await button(page, 'Smart draw').click();
  await button(page, 'Rename drawing').click();
  const rename = page.getByRole('dialog', { name: 'Rename drawing' });
  await rename.getByLabel('Name').fill('Budget diagram');
  await button(rename, 'Save').click();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  const original = new URL(page.url()).searchParams.get('project');
  expect(original ?? '').toMatch(/^[0-9a-f]{32}$/);
  const second = await context.newPage();
  await second.goto(page.url());
  await expect(second.getByRole('heading', { name: 'Budget diagram' })).toBeVisible();
  await stroke(page, [[130, 230], [380, 230]]);
  await expect(objects(page, 'edge')).toHaveCount(1);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await stroke(second, [[130, 140], [270, 140], [270, 220], [130, 220], [130, 140]]);
  await expect(second.getByText(/Another tab changed this project/)).toBeVisible();
  await button(second, 'Save as a local copy').click();
  await expect(second.getByRole('heading', { name: 'Budget diagram copy' })).toBeVisible();
  await expect(second.getByText('Saved on this device', { exact: true })).toBeVisible();
  const copy = new URL(second.url()).searchParams.get('project');
  expect(copy ?? '').toMatch(/^[0-9a-f]{32}$/);
  expect(copy).not.toBe(original);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Budget diagram', exact: true })).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(1);
  await button(second, 'Diagram Studio').click();
  await expect(second).toHaveURL((url) => !url.searchParams.has('project'));
  await expect(second.locator('.diagram-project-open')).toHaveCount(2);
  await second.locator('.diagram-project-open').filter({ has: second.getByText('Budget diagram', { exact: true }) }).click();
  await expect(objects(second, 'edge')).toHaveCount(1);
  await expect(objects(second, 'shape')).toHaveCount(0);
});

test('refreshes the gallery after another tab saves and downloads the displayed drawing revision', async ({ page, context }) => {
  const oldName = 'Parcel handling';
  const newName = 'Parcel handoff';
  const newLabel = 'Checked 0017';
  const shape = boxItem(1, 'shape', 'rectangle', { x: 100, y: 140, width: 160, height: 64 }, diagramDefaults, 'Read manifest');
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: oldName, objects: [shape],
    settings: { tool: 'select', hintDismissed: true } }], new Map());
  await page.goto('./en.html?tool=diagram&view=projects');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
  await picker.setFiles({ name: `${oldName}.strata-diagram`, mimeType: 'application/zip', buffer: Buffer.from(await fixture.arrayBuffer()) });
  const heading = (scope, name) => scope.getByRole('heading', { name, exact: true });
  await expect(heading(page, oldName)).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  const project = page.url();
  expect(new URL(project).searchParams.get('project')).toMatch(/^[0-9a-f]{32}$/u);
  await button(page, 'Close diagram').click();
  const projectButton = page.locator('.diagram-project-open');
  await expect(projectButton).toContainText(oldName);
  const openPage = await page.evaluate(() => performance.timeOrigin);

  const other = await context.newPage();
  // Headless Chromium can keep both tabs focused. Deliver the lifecycle
  // events explicitly and verify the persisted revision on the original page.
  await other.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
  await other.goto(project);
  await expect(heading(other, oldName)).toBeVisible();
  await objects(other, 'shape').dblclick();
  const edit = other.locator('.diagram-inline-text');
  await edit.getByRole('textbox', { name: 'Label text', exact: true }).fill(newLabel);
  await button(edit, 'Apply label').click();
  await button(other, 'Rename drawing').click();
  const rename = other.getByRole('dialog', { name: 'Rename drawing', exact: true });
  await rename.getByLabel('Name', { exact: true }).fill(newName);
  await button(rename, 'Save').click();
  await expect(heading(other, newName)).toBeVisible();
  await expect(other.getByText('Saved on this device', { exact: true })).toBeVisible();

  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')));
  await expect(projectButton).toContainText(newName);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(openPage);
  await projectButton.press('Tab');
  await expect(button(page, `Download ${newName}`)).toBeFocused();
  const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  expect(file.suggestedFilename()).toBe(`${newName}.strata-diagram`);
  const { entries: [entry] } = await openDrawingFile(new File([await readFile(await file.path())], file.suggestedFilename()));
  expect(entry.name).toBe(newName);
  expect(entry.objects).toEqual([expect.objectContaining({ label: newLabel })]);
});

test('downloads and reopens a drawing after duplicating a seventh note-heavy page', async ({ page }) => {
  test.setTimeout(60_000);
  const name = 'Annotated field boards';
  const filename = `${name}.strata-diagram`;
  // A seventh board of these notes crosses the old 24 MiB manifest limit.
  const noteBody = '圖'.repeat(11_994);
  const note = (board, id) => `${board}:${String(id).padStart(3, '0')} ${noteBody}`;
  const shapes = Array.from({ length: 100 }, (_, index) => boxItem(index + 1, 'shape', 'rectangle', {
    x: index % 10 * 132, y: Math.floor(index / 10) * 76, width: 116, height: 58,
  }, diagramDefaults, `Sample ${index + 1}`));
  const pages = Array.from({ length: 6 }, (_, index) => ({
    id: String(index + 1).padStart(32, '0'), name: `Board ${index + 1}`,
    objects: shapes.map((shape) => ({ ...shape, note: note(index + 1, shape.id) })), settings: { hintDismissed: true },
  }));
  const source = await packDrawingFile('project', [{ kind: 'project', name, pages, activePageId: pages.at(-1).id }], new Map());
  const heading = page.getByRole('heading', { name, exact: true });
  const saved = page.getByText('Saved on this device', { exact: true });
  async function pickDrawing(buffer, mimeType) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').click()]);
    await picker.setFiles({ name: filename, mimeType, buffer });
    await expect(heading).toBeVisible();
    await expect(saved).toBeVisible();
  }

  await page.goto('./en.html?tool=diagram&view=projects');
  await pickDrawing(Buffer.from(await source.arrayBuffer()), source.type);
  const initialProject = new URL(page.url()).searchParams.get('project');
  const manager = await openPages(page);
  const currentPage = manager.getByLabel('Current page');
  await expect(currentPage.locator('option')).toHaveCount(6);
  await button(manager, 'Duplicate page').click();
  await expect(manager).toBeHidden();
  await expect(saved).toBeVisible();

  const file = await download(page, 'Save editable file');
  expect(file.name).toBe(filename);
  await button(page, 'Close diagram').click();
  await expect(page).toHaveURL((url) => !url.searchParams.has('project'));
  await pickDrawing(file.bytes, 'application/octet-stream');
  await expect(page).toHaveURL((url) => url.searchParams.has('project') && url.searchParams.get('project') !== initialProject);

  await openPages(page);
  await expect(currentPage.locator('option')).toHaveText([...pages.map(({ name }, index) => `${index + 1} · ${name}`), '7 · Board 6 copy']);
  await expect(currentPage.locator('option:checked')).toHaveText('7 · Board 6 copy');
  await button(manager, 'Done').click();
  await expect(objects(page, 'shape')).toHaveCount(100);
  await expect(objects(page, 'shape').last().locator('title')).toHaveText(note(6, 100));
  await openPages(page);
  await currentPage.selectOption(pages[0].id);
  await expect(objects(page, 'shape').last().locator('title')).toHaveText(note(1, 100));
});

test('keeps editing and portable downloads available when the local storage budget is reached', async ({ page }) => {
  await open(page);
  await button(page, 'Smart draw').click();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('strata-drawing-workspace', 1);
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction(['directory', 'drawings'], 'readwrite');
    tx.objectStore('directory').put({ id: 'fixture', name: 'Storage budget fixture', kind: 'project', revision: 1,
      assets: [], bytes: 192 * 1024 * 1024 - 20, updated: 1, count: 0 }, 'fixture');
    tx.objectStore('drawings').put({ objects: [], settings: {} }, 'fixture');
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
  });
  await stroke(page, [[140, 155], [438, 155]]);
  await expect(page.getByText(/Local storage is full/)).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(1);
  const file = await download(page, 'Save editable file');
  expect(parseDiagram(file.bytes.toString()).objects).toHaveLength(1);
  await button(page, 'Close diagram').click();
  const pending = page.getByRole('dialog', { name: 'Local save pending', exact: true });
  await expect(pending).toBeVisible();
  await page.evaluate(() => {
    const NativeBlob = window.Blob;
    window.Blob = class extends NativeBlob {
      constructor(parts, options) {
        if (options?.type === 'application/json') {
          window.Blob = NativeBlob;
          throw new Error('Synthetic editable file preparation failure');
        }
        super(parts, options);
      }
    };
  });
  const recoveryDownloads = [];
  page.on('download', (file) => recoveryDownloads.push(file.suggestedFilename()));
  const recover = button(pending, 'Download current drawing');
  await recover.press('Enter');
  await expect(pending.getByRole('alert')).toHaveText('The download could not be created.');
  await expect(recover).toBeEnabled();
  expect(recoveryDownloads).toEqual([]);
  const recovery = await download(page, 'Download current drawing');
  const status = pending.getByRole('status');
  await expect(status).toHaveText(`Download requested for ${recovery.name}. Check your browser downloads.`);
  await expect(status.locator('bdi')).toHaveText(recovery.name);
  await expect(pending.getByRole('alert')).toHaveCount(0);
  expect(recoveryDownloads).toEqual([recovery.name]);
  expect(parseDiagram(recovery.bytes.toString()).objects).toEqual(parseDiagram(file.bytes.toString()).objects);
  await button(pending, 'Keep drawing').click();
  await expect(pending).toBeHidden();
  await expect(objects(page, 'edge')).toHaveCount(1);
  await button(page, 'Remove an older project').click();
  await button(page, 'Delete local copy').click();
  await button(page, 'Retry local save').click();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(objects(page, 'edge')).toHaveCount(1);
});

async function swimlaneTemplate(page, lang = 'en') {
  await open(page, lang);
  await button(page, lang === 'en' ? 'Templates' : '模板').click();
  await button(page, lang === 'en' ? 'Swimlane workflow' : '泳道流程').click();
  await expect(canvas(page).locator('g[data-lane-pool="rows"]')).toBeVisible();
}

async function saveSwimlaneDrawing(page, label = 'Save editable file') {
  const file = await download(page, label);
  const { entries: [entry] } = await openDrawingFile(new File([file.bytes], file.name));
  return { file, items: entry.objects };
}

test('moves steps between swimlanes, reorders whole bands and reopens editable membership', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await swimlaneTemplate(page);
  const title = canvas(page).locator('[data-pool-title]');
  const headings = canvas(page).locator('[data-lane-header]');
  const { items } = await saveSwimlaneDrawing(page);
  const pool = items.find(({ lanePool }) => lanePool);
  const first = items.find(({ label }) => label === 'Submit receipts');
  const edge = items.find(({ from }) => from?.port?.id === first.id);
  const center = [first.x + first.width / 2, first.y + first.height / 2];
  const lane = page.getByRole('combobox', { name: 'Swimlane', exact: true });
  await stroke(page, [center, [center[0], center[1] + 144]]);
  await expect(lane).toHaveValue(pool.id + ':2');
  await button(page, 'Undo drawing').click();
  await expect(lane).toHaveValue(pool.id + ':1');
  await button(page, 'Redo drawing').click();
  await expect(lane).toHaveValue(pool.id + ':2');

  const [heading, secondHeading] = await headings.evaluateAll((nodes) =>
    nodes.map((node) => [node.x.baseVal.value + 40, node.y.baseVal.value + node.height.baseVal.value / 2]));
  await stroke(page, [secondHeading, heading]);
  await expect(headings.first()).toHaveAttribute('data-lane-id', '2');
  const start = await title.evaluate((element) => [element.x.baseVal.value + 120, element.y.baseVal.value + 16]);
  await stroke(page, [start, [start[0] + 25, start[1] + 20]]);
  const reordered = await saveSwimlaneDrawing(page);
  expect(reordered.items.find(({ id }) => id === pool.id).x).toBeCloseTo(pool.x + 25, 0);
  const receipt = reordered.items.find(({ id }) => id === first.id);
  expect(receipt.lane).toEqual({ pool: pool.id, id: 2 });
  expect(receipt.x).toBeCloseTo(first.x + 25, 0);
  expect(reordered.items.find(({ id }) => id === edge.id).from.port.id).toBe(first.id);

  await button(page, 'Edit lanes').click();
  const editor = page.getByRole('dialog', { name: 'Edit lanes', exact: true });
  await editor.getByLabel('Lane direction').selectOption('columns');
  await button(editor, 'Add lane').click();
  await editor.getByLabel('Lane name').fill('Controller');
  await button(editor, 'Save lanes').click();
  await expect(canvas(page).locator('[data-lane-pool="columns"]')).toBeVisible();
  await expect(headings).toHaveCount(3);
  await button(page, 'Fit drawing').click();
  const revision = await saveSwimlaneDrawing(page);
  const changed = revision.items.find(({ id }) => id === pool.id);
  expect(changed.lanePool.lanes.map(({ name }) => name)).toEqual(['Finance', 'Controller', 'Requester']);
  for (const object of [first, edge]) expect(revision.items.some(({ id }) => id === object.id)).toBe(true);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).locator('[data-lane-pool="columns"]')).toBeVisible();
  await expect(canvas(page).getByText('Controller', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Select an item', exact: true }).selectOption(String(first.id), { timeout: 6000 });
  await expect(lane).toHaveValue(pool.id + ':2');
  await lane.selectOption({ label: 'Controller' });
  await expect(lane).toHaveValue(pool.id + ':3');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('swimlane-editor.png') });
});

test('exports native swimlanes, editable steps and connected arrows in drawing and slide files', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await swimlaneTemplate(page);
  await canvas(page).locator('[data-lane-id="2"]').dblclick();
  const editor = page.getByRole('dialog', { name: 'Edit lanes', exact: true });
  await expect(editor.getByLabel('Lane name')).toHaveValue('Finance');
  await editor.getByLabel('Lane name').fill('AP 财务');
  await button(editor, 'Save lanes').click();
  await expect(canvas(page).getByText('AP 财务', { exact: true })).toBeVisible();
  const uploads = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) uploads.push(url.href);
  });
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const structure = await page.evaluate((data) => {
    const document = new DOMParser().parseFromString(data, 'application/xml');
    const cell = (label) => [...document.querySelectorAll('mxCell')].find((node) => node.getAttribute('value') === label);
    const label = (id) => document.querySelector('mxCell[id="' + id + '"]')?.getAttribute('value');
    const a = cell('Send for approval');
    const b = cell('Verify amount');
    const edge = document.querySelector(`mxCell[source="${a.id}"][target="${b.id}"]`);
    const lane = cell('AP 财务');
    return [lane.getAttribute('style'), label(lane.getAttribute('parent')), label(a.getAttribute('parent')),
      label(b.getAttribute('parent')), Boolean(edge)];
  }, drawio.bytes.toString());
  expect(structure[0]).toContain('swimlane;');
  expect(structure.slice(1)).toEqual(['Expense approval', 'Requester', 'AP 财务', true]);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<p:grpSp>/g)).toHaveLength(3);
  expect(slide).toContain('name="AP 财务"');
  expect(slide).toContain('<a:t>Verify amount</a:t>');
  expect(slide.match(/<a:stCxn /g)).toHaveLength(3);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(3);
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const read = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const content = await (await (await read.promise).getPage(1)).getTextContent();
    expect(content.items.map(({ str }) => str).join(' ')).toContain('AP 财务');
  } finally { await read.destroy(); }
  expect(uploads).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('expense-swimlanes.drawio'), drawio.bytes);
    await writeFile(testInfo.outputPath('expense-swimlanes.pptx'), pptx.bytes);
    await writeFile(testInfo.outputPath('expense-swimlanes.pdf'), pdf.bytes);
  }
});

test('edits a Chinese swimlane by touch at 320 and 390 pixels', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await swimlaneTemplate(page, 'zh');
    await canvas(page).locator('[data-pool-title]').tap();
    await button(page, '样式').tap();
    await button(page, '编辑泳道').tap();
    const editor = page.getByRole('dialog', { name: '编辑泳道', exact: true });
    await expect(editor.getByLabel('泳道名称')).toBeFocused();
    await button(editor, '添加泳道').tap();
    await editor.getByLabel('泳道名称').fill('复核组');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      for (const control of await editor.locator('form button:visible').all()) {
        expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
      }
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('swimlane-touch-dialog.png') });
    await button(editor, '保存泳道').tap();
    await expect(canvas(page).getByText('复核组', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

async function addApprovalPhases(page, lang = 'en') {
  const localized = lang === 'zh';
  const title = canvas(page).locator('[data-pool-title]');
  if (localized) {
    await title.tap();
    await button(page, '样式').tap();
    await button(page, '编辑泳道').tap();
  } else {
    await title.dblclick();
  }
  const dialog = page.getByRole('dialog', { name: localized ? '编辑泳道' : 'Edit lanes', exact: true });
  await button(dialog, localized ? '阶段' : 'Phases').click();
  await button(dialog, localized ? '添加阶段' : 'Add phase').click();
  const name = dialog.getByRole('textbox', { name: localized ? '阶段名称' : 'Phase name', exact: true });
  await name.fill(localized ? '提交单据' : 'Submission');
  await dialog.getByRole('combobox', { name: localized ? '选择阶段' : 'Phase to edit', exact: true }).selectOption('2');
  await name.fill(localized ? '付款处理' : 'Payment 财务');
  return dialog;
}

test('resizes one swimlane and shifts the following lane and phase bands with their steps', async ({ page }, testInfo) => {
  test.setTimeout(55_000);
  await swimlaneTemplate(page);
  const before = (await saveSwimlaneDrawing(page)).items;
  const pool = before.find(({ lanePool }) => lanePool);
  const firstLane = canvas(page).locator('[data-lane-id="1"]');
  const secondLane = canvas(page).locator('[data-lane-id="2"]');
  const originalY = Number(await secondLane.getAttribute('y'));
  await firstLane.dblclick();
  let editor = page.getByRole('dialog', { name: 'Edit lanes', exact: true });
  await editor.getByRole('spinbutton', { name: 'Lane height', exact: true }).fill('190');
  await button(editor, 'Save lanes').click();
  expect(Number(await firstLane.getAttribute('height'))).toBeCloseTo(190, 2);
  expect(Number(await secondLane.getAttribute('height'))).toBeCloseTo(144, 2);
  expect(Number(await secondLane.getAttribute('y')) - originalY).toBeCloseTo(46, 2);
  const handle = canvas(page).locator('[data-band-resize="lanes"][data-band-id="1"]');
  const point = await handle.evaluate((rect) => {
    const { x, y, width, height } = rect.getBBox();
    return [x + width / 2, y + height / 2];
  });
  await stroke(page, [point, [point[0], point[1] + 24]]);
  expect(Number(await firstLane.getAttribute('height'))).toBeCloseTo(214, 0);
  expect(Number(await secondLane.getAttribute('height'))).toBeCloseTo(144, 2);
  await button(page, 'Undo drawing').click();
  expect(Number(await firstLane.getAttribute('height'))).toBeCloseTo(190, 2);

  editor = await addApprovalPhases(page);
  await button(editor, 'Save phases').click();
  const stage = canvas(page).locator('[data-phase-id="1"]');
  const next = canvas(page).locator('[data-phase-id="2"]');
  await expect(next).toBeVisible();
  const prior = (await saveSwimlaneDrawing(page)).items;
  const priorNode = prior.find(({ label }) => label === 'Record payment');
  const initialX = Number(await next.getAttribute('x'));
  const initialSize = Number(await next.getAttribute('width'));
  await stage.dblclick();
  await expect(editor.getByRole('textbox', { name: 'Phase name' })).toHaveValue('Submission');
  const extent = editor.getByRole('spinbutton', { name: 'Phase width' });
  await extent.fill(String(Number(await extent.inputValue()) + 60));
  await button(editor, 'Save phases').click();
  expect(Number(await next.getAttribute('x')) - initialX).toBeCloseTo(60, 0);
  expect(Number(await next.getAttribute('width'))).toBeCloseTo(initialSize, 2);
  const dividerHandle = canvas(page).locator('[data-band-resize="phases"][data-band-id="1"]');
  const dividerPoint = await dividerHandle.evaluate((rect) => {
    const { x, y, width, height } = rect.getBBox();
    return [x + width / 2, y + height / 2];
  });
  await stroke(page, [dividerPoint, [dividerPoint[0] + 25, dividerPoint[1]]]);
  expect(Number(await next.getAttribute('x')) - initialX).toBeCloseTo(85, 0);
  await button(page, 'Undo drawing').click();
  const saved = (await saveSwimlaneDrawing(page)).items;
  const moved = saved.find(({ id }) => id === priorNode.id);
  expect(moved.x - priorNode.x).toBeCloseTo(60, 0);
  expect(moved.lane).toEqual(priorNode.lane);
  const ports = (items) => items.filter(({ kind }) => kind === 'edge').map(({ from, to }) => [from.port.id, to.port.id]);
  expect(ports(saved)).toEqual(ports(before));
  expect(saved.find(({ id }) => id === pool.id).lanePool.phases.map(({ name }) => name)).toEqual(['Submission', 'Payment 财务']);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('Payment 财务', { exact: true })).toBeVisible();
  expect(Number(await next.getAttribute('width'))).toBeCloseTo(initialSize, 2);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('approval-phase-editor.png') });
});

test('exports a swimlane phase as editable headings and cross-lane dividers with native connections', async ({ page }, testInfo) => {
  test.setTimeout(55_000);
  await swimlaneTemplate(page);
  const dialog = await addApprovalPhases(page);
  await button(dialog, 'Save phases').click();
  await expect(canvas(page).getByText('Payment 财务', { exact: true })).toBeVisible();
  const foreign = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) foreign.push(url.href);
  });
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const facts = await page.evaluate((value) => {
    const xml = new DOMParser().parseFromString(value, 'application/xml');
    const cells = [...xml.querySelectorAll('mxCell')];
    const stage = cells.find((cell) => cell.getAttribute('value') === 'Payment 财务');
    const line = cells.find((cell) => cell.id === stage.id + '-divider');
    return { parent: stage.getAttribute('parent'), dividerParent: line.getAttribute('parent'),
      dash: line.getAttribute('style'), points: [...line.querySelectorAll('mxPoint')].map((p) => [+p.getAttribute('x'), +p.getAttribute('y')]),
      bound: cells.filter((cell) => cell.hasAttribute('source') && cell.hasAttribute('target')).length };
  }, drawio.bytes.toString());
  expect(facts.parent).toBe(facts.dividerParent);
  expect(facts.dash).toContain('dashed=1');
  expect(facts.points[0][0]).toBe(facts.points[1][0]);
  expect(facts.points[1][1] - facts.points[0][1]).toBeGreaterThan(200);
  expect(facts.bound).toBe(3);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<a:t>Submission</a:t>');
  expect(slide).toContain('<a:t>Payment 财务</a:t>');
  expect(slide).toContain('<a:prstDash val="dash"/>');
  expect(slide.match(/<a:stCxn /g)).toHaveLength(3);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(3);
  await button(page, 'Export').click();
  await button(page, 'SVG').click();
  const svg = await download(page, 'Download figure');
  expect(svg.bytes.toString()).toContain('stroke-dasharray="7 5"');
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const read = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const content = await (await (await read.promise).getPage(1)).getTextContent();
    expect(content.items.map(({ str }) => str).join(' ')).toContain('Payment 财务');
  } finally { await read.destroy(); }
  expect(foreign).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, file] of Object.entries({ drawio, pptx, svg, pdf })) {
      await writeFile(testInfo.outputPath('phased-approval.' + extension), file.bytes);
    }
  }
});

test('edits a Chinese swimlane phase with touch at 320 and 390 pixels', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await swimlaneTemplate(page, 'zh');
    const editor = await addApprovalPhases(page, 'zh');
    const extent = editor.getByRole('spinbutton', { name: '阶段宽度', exact: true });
    expect((await extent.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await extent.tap();
    await extent.fill(String(Number(await extent.inputValue()) + 30));
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      for (const control of await editor.locator('form button:visible').all()) {
        expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
      }
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('approval-phase-touch.png') });
    await button(editor, '保存阶段').tap();
    await expect(page.getByRole('complementary', { name: '样式和布局', exact: true })).toBeHidden();
    await expect(canvas(page).getByText('付款处理', { exact: true })).toBeVisible();
    await button(page, '适合窗口').tap();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('approval-phase-touch-canvas.png') });
  } finally { await context.close(); }
});

const expenseCsv = [
  'Id,Title,Next,Role,Phase,Connector Label,Shape Type',
  '0010,Receive request,0020,Requester,Submission,,Start',
  '0020,Review expense,"0030,0040",Finance,Review,"Approved,Return",Decision',
  '0030,Pay approved claim,,Finance,付款,,Process',
  '0040,Return to requester,0010,Requester,Review,Rework,Process',
].join('\r\n');

async function worksheetFlow(page) {
  await button(page, 'Build flowchart').click();
  const dialog = page.getByRole('dialog', { name: 'Build flowchart from worksheet', exact: true });
  await expect(dialog.getByRole('combobox', { name: 'Step name', exact: true })).toBeVisible();
  return dialog;
}

test('generates a worksheet flowchart with editable roles, stages, branch labels and a return loop', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  await open(page);
  const outside = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await importFile(page, 'Expense approval.csv', expenseCsv, 'text/csv');
  const dialog = await worksheetFlow(page);
  await expect(dialog.getByRole('combobox', { name: 'Step ID', exact: true })).toHaveValue('0');
  await expect(dialog.getByRole('combobox', { name: 'Successors', exact: true })).toHaveValue('2');
  await button(dialog, 'Review and preview').click();
  const preview = dialog.getByRole('region', { name: 'Workflow preview', exact: true });
  await expect(preview.getByRole('status')).toHaveText('4 steps · 4 connectors · 2 roles · 3 phases');
  await expect(preview.getByRole('img', { name: 'Preview of the generated flowchart' })).toHaveAttribute('src', /^blob:/);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('worksheet-flow-preview.png') });
  await button(preview, 'Insert flowchart').click();
  await expect(objects(page, 'shape')).toHaveCount(5);
  await expect(objects(page, 'edge')).toHaveCount(4);
  await expect(objects(page, 'table')).toHaveCount(0);
  await expect(canvas(page).getByText('付款', { exact: true })).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  const stored = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([stored.bytes], stored.name));
  const nodes = new Map(entry.objects.map((item) => [item.id, item]));
  const pool = entry.objects.find(({ lanePool }) => lanePool);
  expect(pool.lanePool.lanes.map(({ name }) => name)).toEqual(['Requester', 'Finance']);
  expect(pool.lanePool.phases.map(({ name }) => name)).toEqual(['Submission', 'Review', '付款']);
  expect(entry.objects.filter(({ kind }) => kind === 'edge').map(({ from, to, label }) =>
    [nodes.get(from.port.id).label, nodes.get(to.port.id).label, label])).toEqual([
    ['Receive request', 'Review expense', ''],
    ['Review expense', 'Pay approved claim', 'Approved'],
    ['Review expense', 'Return to requester', 'Return'],
    ['Return to requester', 'Receive request', 'Rework'],
  ]);
  expect(nodes.get(entry.objects.find(({ label }) => label === 'Review expense').id).shape).toBe('diamond');
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.goto('./?lang=en&tool=diagram');
  await expect(objects(page, 'edge')).toHaveCount(4);
  await expect(canvas(page).locator('[data-phase-id]')).toHaveCount(3);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('worksheet-flow-canvas.png') });

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const network = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return [...doc.querySelectorAll('mxCell[edge="1"][source][target]')].map((cell) => cell.getAttribute('value'));
  }, drawio.bytes.toString());
  expect(network.sort()).toEqual(['', 'Approved', 'Return', 'Rework']);
  expect(drawio.bytes.toString().match(/labelBackgroundColor=#ffffff;/g)).toHaveLength(3);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(4);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(4);
  expect(slide).toContain('<a:t>付款</a:t>');
  expect(slide).toContain('<a:t>Rework</a:t>');
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const read = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const content = await (await (await read.promise).getPage(1)).getTextContent();
    expect(content.items.map(({ str }) => str).join(' ')).toContain('付款');
  } finally { await read.destroy(); }
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, file] of Object.entries({ drawio, pptx, pdf })) {
      await writeFile(testInfo.outputPath('worksheet-flow.' + extension), file.bytes);
    }
  }
});

async function selectRevisedWorksheet(page, action, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), action()]);
  await chooser.setFiles(file);
}

async function editableDrawing(page) {
  const { bytes, name } = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([bytes], name));
  return entry.objects;
}

test('keeps visible worksheet data consistent across the table, flowchart and saved plot', async ({ page }) => {
  test.setTimeout(65_000);
  await open(page);
  const book = workbookUtils.book_new();
  const data = workbookUtils.aoa_to_sheet([
    ['Title', 'X', 'Signal', 'Signal', 'ID', 'Title'],
    ['Hidden input', 1, 100, 7, 'A', 'Pack'], ['Hidden input', 2, 101, 999, 'B', 'Blocked'],
    [], ['Hidden input', 3, 102, 8, 'C', 'Ship'],
  ]);
  data['!cols'] = [{ hidden: true }, {}, { hidden: true }];
  data['!rows'] = [{}, {}, { hidden: true }];
  workbookUtils.book_append_sheet(book, data, 'Filtered');
  await importFile(page, 'Filtered.xlsx', writeWorkbook(book, { type: 'buffer', bookType: 'xlsx' }));
  const dialog = page.getByRole('dialog', { name: 'Import worksheets' });
  await expect(dialog.getByText('Pack', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Blocked', { exact: true })).toHaveCount(0);
  const flow = await worksheetFlow(page);
  await expect(flow.getByRole('combobox', { name: 'Step name' })).toHaveValue('5');
  await button(flow, 'Review and preview').click();
  await expect(flow.getByRole('status')).toContainText('2 steps');
  const visibility = page.getByRole('checkbox', { name: 'Include hidden rows and columns' });
  await visibility.check();
  await expect(flow.getByRole('combobox', { name: 'Step name' })).toHaveValue('5');
  await button(flow, 'Review and preview').click();
  await expect(flow.getByRole('status')).toContainText('3 steps');
  await flow.getByText('Roles, phases and shapes', { exact: true }).click();
  const successors = flow.getByRole('combobox', { name: 'Successors' });
  const connector = flow.getByRole('combobox', { name: 'Connector label' });
  await successors.selectOption('');
  await connector.selectOption('2');
  await visibility.uncheck();
  await expect(successors).toHaveValue('');
  await button(flow, 'Review and preview').click();
  await expect(flow.getByRole('status')).toContainText('2 steps');
  await visibility.check();
  await expect(connector).toHaveValue('');
  await button(flow, 'Back to worksheets').click();
  await button(dialog, 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data' });
  const axis = plot.getByRole('combobox', { name: 'Y axis' });
  await expect(visibility).not.toBeChecked();
  await expect(axis).toHaveValue('3');
  await expect(axis.locator('option[value="2"]')).toHaveCount(0);
  await button(plot, 'Preview chart').click();
  await plot.getByText('View plotted values', { exact: true }).click();
  const values = plot.getByRole('table', { name: 'Plotted values' });
  await expect(values.locator('tbody tr')).toHaveCount(2);
  await expect(values.locator('tbody tr').first().locator('th,td')).toHaveText(['2', '1', '7']);
  await expect(values.locator('tbody tr').last().locator('th,td')).toHaveText(['5', '3', '8']);
  await button(plot, 'Adjust columns').click();
  await visibility.check();
  await expect(axis).toHaveValue('3');
  await expect(axis.locator('option[value="2"]')).toHaveCount(1);
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status')).toContainText('3 points');
  await button(plot, 'Insert chart').click();
  const source = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([source.bytes], source.name));
  expect(projectPages(entry)[0].objects.find(item => item.plot).plot).toMatchObject({ includeHidden: true, mapping: { x: 1, y: 3 } });
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: source.name, mimeType: 'application/zip', buffer: source.bytes });
  await canvas(page).getByText('Signal', { exact: true }).click();
  await button(page, 'Chart data').click();
  await expect(visibility).toBeChecked();
  await visibility.uncheck();
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status')).toContainText('2 points');
});

test('clears stale worksheet previews and offers a visible header when a selected row is hidden', async ({ page }) => {
  await open(page);
  const book = workbookUtils.book_new();
  const sheet = workbookUtils.aoa_to_sheet([['X', 'Y'], [1, 2], [3, 4]]);
  sheet['!rows'] = [{ hidden: true }];
  workbookUtils.book_append_sheet(book, sheet, 'Data');
  await importFile(page, 'Header.xlsx', writeWorkbook(book, { type: 'buffer', bookType: 'xlsx' }));
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data' });
  await expect(plot.getByRole('alert')).toContainText('No visible cells');
  await expect(button(plot, 'Preview chart')).toHaveCount(0);
  const toggle = plot.getByRole('checkbox', { name: 'Include hidden rows and columns' });
  await toggle.check();
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status')).toContainText('2 points');
  await button(plot, 'Adjust columns').click();
  await toggle.uncheck();
  await expect(button(plot, 'Preview chart')).toHaveCount(0);
  await plot.getByLabel('Data range').fill('A2:B3');
  await button(plot, 'Read range').click();
  await expect(button(plot, 'Preview chart')).toBeEnabled();
  await expect(toggle).toHaveCount(0);
});

test('keeps complete worksheet headings in chart controls, the preview table and measurement names', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page);
  const x = 'x'.repeat(84) + '😀' + 'a'.repeat(73);
  const first = 'B'.repeat(39);
  const second = 'C'.repeat(39);
  const shared = 'd'.repeat(40);
  const csv = [x + '😀 Time', first + '😀', second + 'q\u0307', shared + ' North', shared + ' South'].join(',') +
    '\r\n0,3,1,1,3\r\n1,8,4,4,5';
  await importFile(page, 'Timing.csv', csv, 'text/csv');
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data', exact: true });
  const axis = plot.getByRole('combobox', { name: 'X axis' });
  await expect(axis).toHaveValue('0');
  expect.soft(await axis.locator('option:checked').textContent()).toBe('A · ' + 'x'.repeat(84));
  await plot.getByText('Series and error bars', { exact: true }).click();
  await button(plot, 'Use measurement columns').click();
  const add = plot.getByRole('combobox', { name: 'Add measurement column' });
  for (const column of ['2', '3', '4']) await add.selectOption(column);
  const names = await plot.getByRole('button', { name: /^Remove series / }).evaluateAll(
    buttons => buttons.map(item => item.getAttribute('aria-label')));
  expect.soft(names).toEqual([first, second, shared, 'E · ' + 'd'.repeat(36)].map(name => 'Remove series ' + name));
  await button(plot, 'Preview chart').click();
  await plot.getByText('View plotted values', { exact: true }).click();
  const table = plot.getByRole('table', { name: 'Plotted values' });
  await expect(table.getByRole('columnheader', { name: x, exact: true })).toBeVisible();
});

test('keeps the mapped ID column when neighbouring headers share a long prefix', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page);
  const prefix = 'a'.repeat(159);
  const name = prefix + '😀.csv';
  const csv = prefix + '😀 Label,' + prefix + ',Title,Role\r\nA1,B1,Receive,Front desk\r\nA2,B2,Close,Shipping';
  await importFile(page, name, csv, 'text/csv');
  const initial = await worksheetFlow(page);
  const stepId = dialog => dialog.getByRole('combobox', { name: 'Step ID', exact: true });
  await stepId(initial).selectOption('0');
  await button(initial, 'Review and preview').click();
  await button(initial, 'Insert flowchart').click();
  const first = await editableDrawing(page);
  const step = first.find(item => item.worksheet?.key === 'A1');
  await page.getByLabel('Select an item').selectOption(String(step.id));
  await selectRevisedWorksheet(page, () => button(page, 'Update from worksheet').click(), {
    name, mimeType: 'text/csv', buffer: Buffer.from(csv.replace('Receive', 'Check in')),
  });
  const dialog = page.getByRole('dialog', { name: 'Update flowchart from worksheet', exact: true });
  await expect(stepId(dialog)).toHaveValue('0');
  await button(dialog, 'Review and preview').click();
  await button(dialog, 'Update flowchart').click();
  await expect(canvas(page).getByText('Check in', { exact: true })).toBeVisible();
  const final = await editableDrawing(page);
  expect(final.find(item => item.worksheet?.key === 'A1')).toMatchObject({ id: step.id, label: 'Check in' });
  expect(final.find(item => item.lanePool).label).toBe(prefix);
  await page.getByLabel('Select an item').selectOption(String(step.id));
  const swapped = csv.split('\r\n').map(line => {
    const [a, b, ...rest] = line.split(',');
    return [b, a, ...rest].join(',');
  }).join('\r\n');
  await selectRevisedWorksheet(page, () => button(page, 'Update from worksheet').click(), {
    name, mimeType: 'text/csv', buffer: Buffer.from(swapped),
  });
  await expect(stepId(dialog)).toHaveValue('1');
});

test('refreshes a selected worksheet workflow by ID with editable exports and one reversible update', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  await open(page);
  const outside = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await importFile(page, 'Expense approval.csv', expenseCsv, 'text/csv');
  const originalDialog = await worksheetFlow(page);
  await button(originalDialog, 'Review and preview').click();
  await button(originalDialog, 'Insert flowchart').click();
  const first = await editableDrawing(page);
  const review = first.find((item) => item.worksheet?.key === '0020');
  const other = first.find((item) => item.worksheet?.key === '0040');
  await stroke(page, [[review.x + review.width / 2, review.y + review.height / 2],
    [review.x + review.width / 2 - 26, review.y + review.height / 2 + 10]]);
  await page.getByLabel('Select an item').selectOption(String(review.id));
  await page.getByLabel('Custom stroke color', { exact: true }).fill('#b04048');
  await page.getByLabel('Select an item').selectOption(String(other.id));
  await button(page, 'Edit label').click();
  const label = page.getByRole('dialog', { name: 'Edit diagram label' });
  await label.getByLabel('Label text').fill('Call the requester');
  await button(label, 'Apply label').click();
  const before = await editableDrawing(page);
  const old = before.find(({ id }) => id === review.id);
  expect(old.x).not.toBe(review.x);
  expect(old.color).toBe('#b04048');

  const workbook = workbookUtils.book_new();
  workbookUtils.book_append_sheet(workbook, workbookUtils.aoa_to_sheet([['Use the expense worksheet']]), 'Index');
  const rows = [
    ['Title', 'Next', 'Id', 'Phase', 'Role', 'Connector Label', 'Shape Type'],
    ['Receive request', '0020', 10, 'Submission', 'Requester', '', 'Start'],
    ['Review updated', '0040', 20, 'Review', 'Finance', 'Return', 'Decision'],
    ['Pay approved claim', '0010', 30, '付款', 'Finance', 'Receipt', 'Process'],
    ['Request more information', '0010', 40, 'Review', 'Requester', 'Rework', 'Process'],
    ['Archive', '0030', 50, '付款', 'Finance', 'Retrieve', 'Process'],
  ];
  const sheet = workbookUtils.aoa_to_sheet(rows);
  for (let row = 2; row <= 6; row++) sheet['C' + row].z = '0000';
  workbookUtils.book_append_sheet(workbook, sheet, 'Expense approval');
  const revised = { name: 'Revised expense.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: writeWorkbook(workbook, { bookType: 'xlsx', type: 'buffer', bookSST: true }) };
  const action = button(page, 'Update from worksheet');
  await selectRevisedWorksheet(page, () => action.click(), revised);
  const dialog = page.getByRole('dialog', { name: 'Update flowchart from worksheet', exact: true });
  await expect(dialog.getByRole('combobox', { name: 'Step ID', exact: true })).toHaveValue('2');
  await expect(dialog.getByRole('combobox', { name: 'Step name', exact: true })).toHaveValue('0');
  await expect(dialog.getByRole('textbox', { name: 'Data range', exact: true })).toHaveValue('A1:G6');
  await button(dialog, 'Review and preview').click();
  const details = dialog.getByRole('list', { name: 'Individual changes' });
  await expect(details.getByText('0020 · Review expense → Review updated', { exact: true })).toBeVisible();
  await expect(details.getByText('0040 · Call the requester', { exact: true })).toBeVisible();
  await expect(details.getByText('0020 → 0030 · Approved', { exact: true })).toBeVisible();
  await expect(details.getByText('0030 → 0010 · Receipt', { exact: true })).toBeVisible();
  await expect(details.getByText('0050 → 0030 · Retrieve', { exact: true })).toBeVisible();
  const result = dialog.getByRole('region', { name: 'Workflow preview', exact: true });
  await expect(result.getByRole('status')).toHaveText('Steps added 1 · Steps updated 1 · Connectors added 2 · Connectors removed 1');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('worksheet-refresh-preview.png') });
  await expect(canvas(page).getByText('Review expense', { exact: true })).toBeVisible();
  await button(result, 'Update flowchart').click();

  await expect(canvas(page).getByText('Review updated', { exact: true })).toBeVisible();
  await expect(canvas(page).getByText('Call the requester', { exact: true })).toBeVisible();
  await expect(objects(page, 'shape')).toHaveCount(6);
  await expect(objects(page, 'edge')).toHaveCount(5);
  const after = await editableDrawing(page);
  const kept = after.find(({ id }) => id === review.id);
  expect([kept.x, kept.y, kept.color, kept.shape]).toEqual([old.x, old.y, old.color, old.shape]);
  expect(after.filter(({ lanePool }) => lanePool)).toHaveLength(1);
  expect(after.filter(({ kind }) => kind === 'edge').map(({ worksheet }) => [worksheet.from, worksheet.to])).not.toContainEqual(['0020', '0030']);
  const receipt = after.find(({ worksheet }) => worksheet?.from === '0030' && worksheet.to === '0010');
  expect(receipt.bendPosition).toBeGreaterThan(0);
  expect(receipt.bendPosition).not.toBe(.5);
  await button(page, 'Undo drawing').click();
  await expect(canvas(page).getByText('Review expense', { exact: true })).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(4);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(5);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('Review updated', { exact: true })).toBeVisible();
  await page.getByLabel('Select an item').selectOption(String(review.id));
  await selectRevisedWorksheet(page, () => action.click(), revised);
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByText('No changes to apply', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Update flowchart')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(action).toBeFocused();
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  expect(drawio.bytes.toString()).toContain('Review updated');
  expect(drawio.bytes.toString()).toContain('Retrieve');
  const bound = await page.evaluate((xml) => new DOMParser().parseFromString(xml, 'application/xml')
    .querySelectorAll('mxCell[edge="1"][source][target]').length, drawio.bytes.toString());
  expect(bound).toBe(5);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(5);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(5);
  expect(slide).toContain('<a:t>Review updated</a:t>');
  expect(slide).toContain(`<a:gd name="adj1" fmla="val ${Math.round(receipt.bendPosition * 100_000)}"/>`);
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, file] of Object.entries({ drawio, pptx, pdf })) {
      await writeFile(testInfo.outputPath('worksheet-refresh.' + extension), file.bytes);
    }
  }
  expect(outside).toEqual([]);
});

test('reviews and cancels a worksheet update by touch in Chinese at 320 and 390 pixels', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const data = '步骤编号,步骤名称,下一步,部门,阶段\n0010,提交单据,0020,申请人,提交\n0020,财务复核,0010,财务,审核';
    const file = (text) => ({ name: '审批.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
    await page.getByLabel('选择要导入的文件').setInputFiles(file(data));
    await button(page, '生成流程图').tap();
    await button(page, '检查并预览').tap();
    await button(page, '插入流程图').tap();
    await button(page, '样式').tap();
    await page.getByLabel('选择图形').selectOption({ label: '财务复核' });
    const action = button(page, '从工作表更新');
    await selectRevisedWorksheet(page, () => action.tap(), file(data.replaceAll('0010', '1090').replaceAll('0020', '2090')));
    const dialog = page.getByRole('dialog', { name: '从工作表更新流程图', exact: true });
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByText(/没有找到原流程图的步骤编号/)).toBeVisible();
    await expect(button(dialog, '更新流程图')).toHaveCount(0);
    await button(dialog, '关闭窗口').tap();
    await expect(action).toBeFocused();
    await selectRevisedWorksheet(page, () => action.tap(), file(data.replace('财务复核', '财务复核并归档')));
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByText('0020 · 财务复核 → 财务复核并归档', { exact: true })).toBeVisible();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      expect((await button(dialog, '更新流程图').boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('worksheet-refresh-touch.png') });
    await button(dialog, '关闭窗口').tap();
    await expect(action).toBeFocused();
    await expect(canvas(page).getByText('财务复核', { exact: true })).toBeVisible();
    await expect(canvas(page).getByText('财务复核并归档', { exact: true })).toHaveCount(0);
  } finally { await context.close(); }
});

function expenseWorkbook() {
  const book = workbookUtils.book_new();
  workbookUtils.book_append_sheet(book, workbookUtils.aoa_to_sheet([['Read the Approval worksheet']]), 'Notes');
  const rows = [
    ['Process Step ID', 'Description', 'Next Step ID', 'Function', 'Phase', 'Connector Label', 'Shape Type'],
    [10, 'Receive request', '0020', 'Requester', 'Submission', '', 'Start'],
    [20, 'Review expense', '0030,0040', 'Finance', 'Review', 'Approved,Return', 'Decision'],
    [30, 'Pay approved claim', '', 'Finance', '付款', '', 'Process'],
    [40, 'Return to requester', '0010', 'Requester', 'Review', 'Rework', 'Process'],
    [50, 'Out of scope step', 'UNKNOWN', 'Requester', 'Review', '', 'Process'],
  ];
  const sheet = workbookUtils.aoa_to_sheet(rows, { origin: 'B50' });
  for (let row = 51; row <= 55; row++) sheet['B' + row].z = '0000';
  workbookUtils.book_append_sheet(book, sheet, 'Approval');
  return writeWorkbook(book, { bookType: 'xlsx', type: 'buffer', bookSST: true });
}

test('maps a late Excel worksheet range, reports a missing successor and keeps formatted step IDs', async ({ page }, testInfo) => {
  await open(page);
  await importFile(page, 'expense-source.xlsx', expenseWorkbook());
  const source = page.getByRole('dialog', { name: 'Import worksheets', exact: true });
  await button(source, 'Approval').click();
  const dialog = await worksheetFlow(page);
  const range = dialog.getByRole('textbox', { name: 'Data range', exact: true });
  await range.fill('B50:H55');
  await button(dialog, 'Read range').click();
  await expect(dialog.getByRole('combobox', { name: 'Step ID', exact: true })).toHaveValue('1');
  await expect(dialog.getByRole('combobox', { name: 'Successors', exact: true })).toHaveValue('3');
  await button(dialog, 'Review and preview').click();
  const issues = dialog.getByRole('region', { name: 'Items to correct', exact: true });
  await expect(issues.getByText(/D55/)).toBeVisible();
  await expect(issues.getByText('UNKNOWN', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Insert flowchart')).toHaveCount(0);
  await expect(objects(page, 'shape')).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('worksheet-flow-row-diagnostics.png') });
  await range.fill('B50:H54');
  await button(dialog, 'Read range').click();
  await expect(dialog.getByRole('combobox', { name: 'Step ID', exact: true })).toHaveValue('1');
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByRole('region', { name: 'Workflow preview', exact: true }).getByRole('status'))
    .toHaveText('4 steps · 4 connectors · 2 roles · 3 phases');
  await button(dialog, 'Insert flowchart').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  const saved = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(entry.objects.some(({ label }) => label === 'Out of scope step')).toBe(false);
  const nodes = new Map(entry.objects.map((item) => [item.id, item.label]));
  expect(entry.objects.filter(({ kind }) => kind === 'edge').map(({ from, to }) =>
    [nodes.get(from.port.id), nodes.get(to.port.id)])).toContainEqual(['Return to requester', 'Receive request']);
});

test('reviews and inserts a worksheet flowchart by touch in Chinese at 320 and 390 pixels', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const tsv = '步骤编号\t步骤名称\t下一步\t部门\t阶段\n0010\t提交单据\t0020\t申请人\t提交\n0020\t财务复核\t0010\t财务\t审核\n';
    await page.getByLabel('选择要导入的文件').setInputFiles({ name: '审批.tsv', mimeType: 'text/tab-separated-values', buffer: Buffer.from(tsv) });
    const source = page.getByRole('dialog', { name: '导入工作表', exact: true });
    const start = button(source, '生成流程图');
    await start.tap();
    let dialog = page.getByRole('dialog', { name: '从工作表生成流程图', exact: true });
    await expect(dialog.getByRole('textbox', { name: '数据范围' })).toBeFocused();
    await button(dialog, '返回工作表').tap();
    await expect(start).toBeFocused();
    await start.tap();
    dialog = page.getByRole('dialog', { name: '从工作表生成流程图', exact: true });
    const review = button(dialog, '检查并预览');
    await review.tap();
    const preview = dialog.getByRole('region', { name: '生成预览', exact: true });
    await expect(preview.getByRole('status')).toHaveText('2 个步骤 · 2 条连线 · 2 个部门 · 2 个阶段');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect((await review.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect((await button(preview, '插入流程图').boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await button(preview, '插入流程图').scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('worksheet-flow-touch.png') });
    }
    await button(preview, '插入流程图').tap();
    await expect(objects(page, 'edge')).toHaveCount(2);
    await expect(canvas(page).getByText('财务复核', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

const mermaidApproval = [
  'flowchart LR', 'IN["收件"] --> CHECK{"Approved?"}', 'CHECK -->|Yes| DONE["付款"]',
  'CHECK -.->|Return| EDIT["补材料"]', 'EDIT ==>|Recheck| IN',
].join('\n');

test('drops a Mermaid flowchart, edits its connected shapes and delivers editable export files', async ({ page }, testInfo) => {
  await open(page);
  const outside = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).hostname !== '127.0.0.1') outside.push(request.url());
  });
  const transfers = await page.evaluateHandle((source) => {
    const data = new DataTransfer();
    data.items.add(new File([source], 'Approval.mmd', { type: 'text/plain' }));
    return data;
  }, mermaidApproval);
  await canvas(page).dispatchEvent('drop', { dataTransfer: transfers });
  await transfers.dispose();
  const dialog = page.getByRole('dialog', { name: 'Build from text', exact: true });
  await expect(dialog.getByText('Approval.mmd', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Mermaid flowchart source' })).toHaveValue(mermaidApproval);
  await button(dialog, 'Review and preview').click();
  const preview = dialog.getByRole('region', { name: 'Mermaid preview' });
  await expect(preview.getByRole('status')).toHaveText('4 nodes · 4 connectors');
  await expect(preview.getByRole('img')).toHaveAttribute('src', /^blob:/);
  await expect(objects(page, 'shape')).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mermaid-preview.png') });
  await button(dialog, 'Insert flowchart').click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(objects(page, 'edge')).toHaveCount(4);
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  const originally = await download(page, 'Save editable file');
  const original = (await openDrawingFile(new File([originally.bytes], originally.name))).entries[0].objects;
  const decision = original.find(({ label }) => label === 'Approved?');
  const label = canvas(page).getByText('Approved?', { exact: true });
  const box = await label.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 18, y + 28, { steps: 6 });
  await page.mouse.up();
  const changed = await download(page, 'Save editable file');
  const { entries: [entry] } = await openDrawingFile(new File([changed.bytes], changed.name));
  const byId = new Map(entry.objects.map((item) => [item.id, item]));
  expect(byId.get(decision.id).y).toBeGreaterThan(decision.y);
  expect(byId.get(decision.id).shape).toBe('diamond');
  expect(entry.objects.filter(({ kind }) => kind === 'edge').map(({ from, to, label }) =>
    [byId.get(from.port.id).label, byId.get(to.port.id).label, label])).toEqual([
    ['收件', 'Approved?', ''], ['Approved?', '付款', 'Yes'],
    ['Approved?', '补材料', 'Return'], ['补材料', '收件', 'Recheck'],
  ]);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.goto('./?lang=en&tool=diagram');
  await expect(objects(page, 'edge')).toHaveCount(4);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mermaid-canvas.png') });

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const links = await page.evaluate((xml) => {
    const cells = new DOMParser().parseFromString(xml, 'application/xml').querySelectorAll('mxCell[edge="1"][source][target]');
    return [...cells].map((cell) => cell.getAttribute('value')).sort();
  }, drawio.bytes.toString());
  expect(links).toEqual(['', 'Recheck', 'Return', 'Yes']);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(4);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(4);
  expect(slide).toContain('<a:t>付款</a:t>');
  expect(slide).toContain('<a:t>Recheck</a:t>');
  expect(slide).toContain('<a:prstDash val="dash"');
  await button(page, 'Export').click();
  await button(page, 'PDF').click();
  const pdf = await download(page, 'Download figure');
  const pdfReader = getDocument({ data: new Uint8Array(pdf.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const content = await (await (await pdfReader.promise).getPage(1)).getTextContent();
    const text = content.items.map(({ str }) => str).join(' ');
    expect(text).toContain('付款');
    expect(text).toContain('Recheck');
  } finally { await pdfReader.destroy(); }
  expect(outside).toEqual([]);

  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [extension, file] of Object.entries({ drawio, pptx, pdf })) {
      await writeFile(testInfo.outputPath('mermaid.' + extension), file.bytes);
    }
  }
});

test('opens an editable PlantUML sequence from disk and preserves lifecycle bindings in native files', async ({ page }, proof) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, outside = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) {
      outside.push([request.method(), request.url()]);
    }
  });
  const picker = page.getByLabel('Choose a local file', { exact: true });
  await expect(picker).toHaveAttribute('accept', /\.puml,\.plantuml/);
  const source = lifecyclePlantUml.replace('title Revue locale', 'title "Draft" review')
    .replace('return 回执', 'return "Receipt" issued');
  await picker.setInputFiles({ name: 'Approval.puml', mimeType: 'text/plain', buffer: Buffer.from(source) });
  const review = page.getByRole('dialog', { name: 'Open PlantUML sequence diagram' });
  await expect(review.getByRole('img', { name: 'Page preview · Approval' })).toBeVisible();
  await expect(review.getByRole('status')).toHaveText('3 participants · 7 messages · 1 fragment');
  await button(review, 'Enlarge preview').click();
  await expect(review.getByRole('region', { name: 'Scrollable sequence drawing' })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('plantuml-file.png') });
  await button(review, 'Open as new drawing').click();
  const label = canvas(page).getByText('Archive', { exact: true });
  await expect(label).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(8);

  async function saved() {
    const file = await download(page, 'Save editable file');
    const { entries: [entry] } = await openDrawingFile(new File([file.bytes], file.name));
    return projectPages(entry)[0].objects;
  }
  const before = await saved();
  expect(before.map(item => item.label)).toEqual(expect.arrayContaining(['"Draft" review', '"Receipt" issued']));
  const head = before.find(({ label: text }) => text === 'Archive');
  const box = await label.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 31, y + 19, { steps: 7 });
  await page.mouse.up();
  const moved = await saved(), next = moved.find(({ id }) => id === head.id);
  const dx = next.x - head.x, dy = next.y - head.y;
  expect(Math.hypot(dx, dy)).toBeGreaterThan(12);
  for (const name of ['加入档案', 'Fermer']) {
    const edge = before.find(({ label: text }) => text === name);
    const [source, end] = edgePath(edge, shapeMap(before));
    const [actualSource, actualEnd] = edgePath(moved.find(({ id }) => id === edge.id), shapeMap(moved));
    expect(actualSource).toEqual(source);
    actualEnd.forEach((value, i) => expect(value).toBeCloseTo(end[i] + [dx, dy][i], 6));
  }
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const reopened = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const received = reopened.project.pages[0].objects;
  expect(received.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port)).toHaveLength(7);
  const create = received.find(({ label: text }) => text === '加入档案');
  const receivedNodes = shapeMap(received), receivedHead = receivedNodes.get(create.to.port.id);
  expect(receivedHead.label).toBe('Archive');
  const sourceModel = moved.find(({ label: text }) => text === 'Fermer');
  const receiverModel = received.find(({ label: text }) => text === 'Fermer');
  const sourceRoute = edgePath(sourceModel, shapeMap(moved));
  const receiverRoute = edgePath(receiverModel, receivedNodes);
  receiverRoute.forEach(([x, y], index) => {
    expect(x - receivedHead.x).toBeCloseTo(sourceRoute[index][0] - next.x, 2);
    expect(y - receivedHead.y).toBeCloseTo(sourceRoute[index][1] - next.y, 2);
  });
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(5);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(5);
  expect(slide).toContain('<a:t>Vérifier</a:t>');
  expect(slide).toContain('<a:t>Validé</a:t>');
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath(drawio.name), drawio.bytes);
    await writeFile(proof.outputPath(pptx.name), pptx.bytes);
  }
});

test('selects an unsupported PlantUML line and inserts a sequence with a first touch at 320 pixels', async ({ browser, baseURL }, proof) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['@startuml\n!include example.puml\nA -> B: Send\n@enduml'], 'External.plantuml', { type: 'text/plain' }));
      return data;
    });
    await canvas(page).dispatchEvent('drop', { dataTransfer: transfer });
    await transfer.dispose();
    const external = page.getByRole('dialog', { name: '打开 PlantUML 时序图' });
    await expect(external.getByRole('alert')).toContainText('第 2 行');
    await expect(button(external, '打开为新绘图')).toHaveCount(0);
    await button(external, '取消').tap();
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await dialog.getByRole('textbox').fill('@startuml\nreturn 无来源\n@enduml');
    const input = dialog.getByRole('textbox', { name: 'PlantUML 时序图源码' });
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 2 行 · return/);
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('return 无来源');
    await input.fill(lifecyclePlantUml);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: '时序图预览' });
    await expect(preview.getByRole('status')).toHaveText('3 个参与方 · 7 条消息 · 1 个片段');
    await button(preview, '放大预览').tap();
    const scrollable = preview.getByRole('region', { name: '可滚动查看的时序图' });
    expect(await scrollable.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('plantuml-touch.png') });
    const commit = button(dialog, '插入时序图');
    await commit.scrollIntoViewIfNeeded();
    const box = await commit.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    expect(await commit.evaluate((el, point) => el.contains(document.elementFromPoint(...point)), [x, y])).toBe(true);
    await page.touchscreen.tap(x, y);
    await expect(canvas(page).getByText('回执', { exact: true })).toBeVisible();
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});

test('keeps hidden DXF artwork out of the canvas and default downloads', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Plate.dxf', buffer: Buffer.from(visibilityDxf()), mimeType: 'application/dxf',
  });
  const review = page.getByRole('dialog', { name: 'Open DXF drawing' });
  await button(review, 'Open as new drawing').click();
  await expect(canvas(page).getByText('TITLE', { exact: true })).toBeVisible();
  await expect(canvas(page).getByText('DRAFT', { exact: true })).toHaveCount(0);
  for (const format of ['SVG', 'DXF']) {
    await button(page, 'Export').click();
    await button(page, format).click();
    const file = await download(page, format === 'SVG' ? 'Download figure' : 'Download DXF');
    const text = file.bytes.toString('utf8');
    expect(text).toContain('TITLE');
    expect(text).not.toContain('DRAFT');
    expect(text).not.toContain('NOTE');
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(file.name), file.bytes);
  }
});

test('opens a calibrated DXF engineering drawing on first touch and saves its editable geometry', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const picker = page.getByLabel('选择本地文件', { exact: true });
    await expect(picker).toHaveAttribute('accept', /\.dxf/);
    await picker.setInputFiles({ name: '安装板.DXF', buffer: Buffer.from(plateDxf), mimeType: 'application/dxf' });
    const review = page.getByRole('dialog', { name: '打开 DXF 工程图' });
    await expect(review.getByRole('status').filter({ hasText: '9 个图元 · 5 个图层 · mm' })).toBeVisible();
    const preview = review.getByRole('img', { name: '页面预览 · 安装板' });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((image) => image.naturalWidth)).toBeGreaterThan(100);
    const openDrawing = button(review, '打开为新绘图');
    await expect(openDrawing).toBeEnabled();
    await openDrawing.tap();
    await expect(canvas(page).getByText('安装板 / Plaque', { exact: true })).toBeVisible();
    await expect(dimensionsOnCanvas(page)).toHaveCount(1);
    await expect(dimensionsOnCanvas(page)).toContainText('80 mm');
    await button(page, '适合窗口').tap();
    const dimensionLabel = dimensionsOnCanvas(page).getByText('80 mm', { exact: true });
    expect(await dimensionLabel.evaluate((text) => text.getBoundingClientRect().height)).toBeGreaterThanOrEqual(10);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('dxf-touch.png') });

    await page.setViewportSize({ width: 1360, height: 900 });
    await page.locator('.language-picker summary').click();
    await page.locator('.language-picker').getByRole('link', { name: 'English', exact: true }).click();
    const native = await download(page, 'Save editable file');
    const { entries: [stored] } = await openDrawingFile(new File([native.bytes], native.name));
    const [{ objects: items, layers, dimensionScale }] = projectPages(stored);
    expect(dimensionScale.unit).toBe('mm');
    expect(items).toHaveLength(9);
    expect(items.filter((item) => item.shape === 'ellipse' && !item.contours)).toHaveLength(2);
    expect(items.find((item) => item.contours?.[0].commands.at(-1).type === 'Z').contours[0].commands.some(({ type }) => type === 'C')).toBe(true);
    expect(layers.find((layer) => layer.name === 'Centre').locked).toBe(true);
    expect(layers.find((layer) => layer.name === 'Construction').hidden).toBe(true);
    const dimension = items.find((item) => item.dimension);
    expect((dimension.to.point[0] - dimension.from.point[0]) * dimensionScale.factor).toBeCloseTo(80, 8);

    await button(page, 'Export').click();
    await button(page, 'SVG').click();
    const vector = await download(page, 'Download figure');
    expect(vector.bytes.toString('utf8')).toContain('80 mm');
    expect(vector.bytes.toString('utf8')).toContain('安装板 / Plaque');
    await button(page, 'Export').click();
    await button(page, 'DXF').click();
    await page.getByRole('combobox', { name: 'CAD version', exact: true }).selectOption('r2010');
    await page.getByRole('checkbox', { name: 'Include hidden layers the recipient can reveal' }).check();
    const cad = await download(page, 'Download DXF');
    expect(cad.name).toMatch(/\.dxf$/u);
    expect(cad.bytes.toString('utf8')).toContain('AC1024');
    expect(cad.bytes.toString('utf8')).toContain('安装板 / Plaque');
    await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
      name: cad.name, buffer: cad.bytes, mimeType: 'application/dxf',
    });
    const roundtrip = page.getByRole('dialog', { name: 'Open DXF drawing' });
    await expect(roundtrip.getByRole('status').filter({ hasText: '9 entities' })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('mounting-plate.strata-diagram'), native.bytes);
      await writeFile(evidence.outputPath('mounting-plate.svg'), vector.bytes);
    }
  } finally {
    await context.close();
  }
});

test('identifies the separate drawing action when an editable BPMN insertion exceeds capacity', async ({ page }) => {
  await page.goto('./en.html?tool=diagram&view=projects');
  const objects = Array.from({ length: maxDiagramObjects - 1 }, (_, index) => boxItem(index + 1, 'shape', 'rectangle', {
    x: 28 + (index % 13) * 90, y: 30 + Math.floor(index / 13) * 48, width: 65, height: 31,
  }, diagramDefaults, index === 0 ? 'Keep archive' : ''));
  const archive = await packDrawingFile('project', [{ kind: 'project', name: 'Archive board', objects }], new Map());
  const [original] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open drawing file').press('Enter')]);
  await original.setFiles({ name: 'Archive board.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()) });
  await expect(page.getByRole('heading', { name: 'Archive board', exact: true })).toBeVisible();
  const [imported] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Import').press('Enter')]);
  await imported.setFiles({ name: 'Dock approval.bpmn', mimeType: 'application/xml', buffer: Buffer.from(approvalBpmn) });
  const review = page.getByRole('dialog', { name: 'Open BPMN process diagram', exact: true });
  const insert = button(review, 'Insert editable objects');
  await expect(insert).toBeEnabled();
  await insert.press('Enter');
  await expect(review.getByRole('alert')).toHaveText('The current page cannot fit these items. Choose “Open as new drawing” to open the file separately.');
  await expect(canvas(page).locator('g[data-figure-kind="shape"]')).toHaveCount(objects.length);
  await button(review, 'Open as new drawing').press('Enter');
  await expect(page.getByRole('heading', { name: 'Dock approval', exact: true })).toBeVisible();
  const saved = await download(page, 'Save editable file');
  const { entries: [draft] } = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(draft.pages[0].objects.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port)).toHaveLength(4);
  expect(draft.pages[0].objects.some(({ label }) => label === 'Keep archive')).toBe(false);
});

test('opens a BPMN approval diagram on the first Chinese touch and exports all four bound flows', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const picker = page.getByLabel('选择本地文件', { exact: true });
    await expect(picker).toHaveAttribute('accept', /\.bpmn/);
    await picker.setInputFiles({ name: '审批流程.BPMN', buffer: Buffer.from(approvalBpmn), mimeType: 'application/xml' });
    const preview = page.getByRole('dialog', { name: '打开 BPMN 流程图' });
    await expect(preview.getByRole('status').filter({ hasText: '1 个参与方框 · 2 条泳道 · 5 个图形 · 4 条连线' })).toBeVisible();
    const openDrawing = button(preview, '打开为新绘图');
    await expect(openDrawing).toBeEnabled();
    await openDrawing.scrollIntoViewIfNeeded();
    const point = await openDrawing.evaluate((item) => {
      const box = item.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      return { x, y, hit: item.contains(document.elementFromPoint(x, y)) };
    });
    expect(point.hit).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    await expect(canvas(page).getByText('核对资料', { exact: true })).toBeVisible();
    await expect(objects(page, 'edge')).toHaveCount(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('bpmn-first-touch.png') });

    await page.setViewportSize({ width: 1360, height: 900 });
    await page.locator('.language-picker summary').click();
    await page.locator('.language-picker').getByRole('link', { name: 'English', exact: true }).click();
    await button(page, 'Fit drawing').click();
    const gatewayTitle = canvas(page).getByText('Dossier complet ?', { exact: true });
    await expect(gatewayTitle).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const glyph = await gatewayTitle.evaluate((text) => {
      const { x, y, width, height } = text.getBBox();
      return { left: x, top: y, right: x + width, bottom: y + height };
    });
    await canvas(page).getByText('核对资料', { exact: true }).dblclick();
    const editor = page.locator('.diagram-inline-text');
    await editor.getByLabel('Label text').fill('复核材料');
    await button(editor, 'Apply label').click();
    const native = await download(page, 'Save editable file');
    const { entries: [entry] } = await openDrawingFile(new File([native.bytes], native.name));
    const items = projectPages(entry)[0].objects;
    const label = (value) => items.find((item) => item.label === value);
    expect(label('复核材料').groupIds).toEqual(label('收件').groupIds);
    expect(label('Vérification').groupIds.slice(0, -1)).toEqual(label('审批 / Approbation').groupIds);
    const gateway = items.find(({ id }) => id === label('Dossier complet\u00a0?').groupIds.at(-1));
    expect(glyph.right).toBeLessThan(gateway.x);
    const boundFlows = items.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port);
    expect(boundFlows).toHaveLength(4);
    const nodes = shapeMap(items);
    for (const flow of boundFlows) {
      const path = edgePath(flow, nodes);
      expect(path.slice(1).some((point, index) => segmentCrossesBox(path[index], point, glyph))).toBe(false);
    }

    await button(page, 'Export').click();
    await button(page, 'draw.io').click();
    const exported = await download(page, 'Download editable file');
    const { project, issue } = await readDrawioFile(new File([exported.bytes], exported.name), null, AbortSignal.timeout(6000));
    expect(issue).toBeUndefined();
    const received = projectPages(project)[0].objects;
    expect(received.some((item) => item.label === '复核材料')).toBe(true);
    expect(received.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port)).toHaveLength(4);

    await button(page, 'Export').click();
    await button(page, 'PowerPoint (PPTX)').click();
    const pptx = await download(page, 'Download PPTX');
    const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
    expect(slide.match(/prst="bentConnector2"/g)).toHaveLength(2);
    expect(slide.match(/<a:stCxn /g)).toHaveLength(4);
    expect(slide.match(/<a:endCxn /g)).toHaveLength(4);
    expect(slide).toContain('复核材料');
    expect(slide).toContain('À compléter');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('approval-bpmn.drawio'), exported.bytes);
      await writeFile(evidence.outputPath('approval-bpmn.pptx'), pptx.bytes);
    }

    async function dropBpmn() {
      const files = await page.evaluateHandle((source) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([source], 'Approval.bpmn.xml', { type: 'application/xml' }));
        return transfer;
      }, approvalBpmn);
      const { x, y, width, height } = await canvas(page).boundingBox();
      await canvas(page).dispatchEvent('drop', { dataTransfer: files, clientX: x + width / 2, clientY: y + height / 2 });
      await files.dispose();
    }
    await dropBpmn();
    const dropPreview = page.getByRole('dialog', { name: 'Open BPMN process diagram' });
    await expect(button(dropPreview, 'Insert editable objects')).toBeEnabled();
    await button(dropPreview, 'Cancel').click();
    await expect(canvas(page).getByText('复核材料', { exact: true })).toBeVisible();
    await expect(objects(page, 'edge')).toHaveCount(4);
    await dropBpmn();
    await button(dropPreview, 'Insert editable objects').click();
    await expect(objects(page, 'edge')).toHaveCount(8);
    await button(page, 'Undo drawing').click();
    await expect(objects(page, 'edge')).toHaveCount(4);
  } finally { await context.close(); }
});

test('reviews Mermaid source and error lines by touch without changing the drawing on cancel', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    const build = button(page, '从文字生成');
    await build.tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图', exact: true });
    await dialog.getByRole('textbox', { name: '步骤，每行一项' }).fill('flowchart LR\nA[收件] --> B{检查');
    const source = dialog.getByRole('textbox', { name: 'Mermaid 流程图源码' });
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toContainText('第 2 行');
    await expect(source).toBeFocused();
    expect(await source.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('A[收件] --> B{检查');
    await source.fill(['\x60\x60\x60mermaid', mermaidApproval, '\x60\x60\x60'].join('\n'));
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'Mermaid 预览' });
    await expect(preview.getByRole('status')).toHaveText('4 个节点 · 4 条连线');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect((await button(dialog, '插入流程图').boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mermaid-touch.png') });
    await button(dialog, '取消').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);
    await expect(build).toBeFocused();
    await page.getByLabel('选择要导入的文件').setInputFiles({ name: '审批.mermaid', mimeType: 'text/plain', buffer: Buffer.from(mermaidApproval) });
    await expect(dialog.getByText('审批.mermaid', { exact: true })).toBeVisible();
    await button(dialog, '检查并预览').tap();
    await button(dialog, '插入流程图').tap();
    await expect(objects(page, 'shape')).toHaveCount(4);
    await expect(objects(page, 'edge')).toHaveCount(4);
  } finally { await context.close(); }
});

test('opens plain and compressed GraphML from the homepage file chooser', async ({ page }) => {
  const files = [
    { name: 'Approval.graphml', mimeType: 'application/xml', buffer: Buffer.from(legacyGraphml) },
    { name: 'Approval.graphmlz', mimeType: 'application/gzip', buffer: gzipSync(legacyGraphml) },
  ];
  for (const file of files) {
    await page.goto('./en.html');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose a file').press('Enter')]);
    const accept = await chooser.element().getAttribute('accept');
    expect(accept.split(',')).toEqual(expect.arrayContaining(['.graphml', '.graphmlz']));
    await chooser.setFiles(file);
    const dialog = page.getByRole('dialog', { name: 'Import GraphML', exact: true });
    await expect(dialog.getByText(file.name, { exact: true })).toBeVisible();
    const preview = dialog.getByRole('region', { name: 'GraphML preview', exact: true });
    await expect(preview.getByRole('status')).toHaveText('4 nodes · 4 connectors');
    await button(dialog, 'Insert drawing').press('Enter');
    await expect(canvas(page).getByText('Approved?', { exact: true })).toBeVisible();
    await expect(objects(page, 'edge')).toHaveCount(4);
    await expect(canvas(page)).toBeFocused();
    await page.keyboard.press('Control+a');
    await expect(objects(page, 'shape').and(canvas(page).locator('[data-selected="true"]'))).toHaveCount(4);
    await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  }
});

test('previews GraphML drop, moves attached shapes and delivers editable GraphML with native bends', async ({ page }, testInfo) => {
  await open(page);
  const external = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url());
  });
  const transfer = await page.evaluateHandle((source) => {
    const data = new DataTransfer();
    data.items.add(new File([source], 'Approval.graphml', { type: 'application/xml' }));
    return data;
  }, legacyGraphml);
  await canvas(page).dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
  const dialog = page.getByRole('dialog', { name: 'Import GraphML' });
  const preview = dialog.getByRole('region', { name: 'GraphML preview' });
  await expect(dialog.getByText('Approval.graphml', { exact: true })).toBeVisible();
  await expect(preview.getByRole('status')).toHaveText('4 nodes · 4 connectors');
  await expect(preview.getByRole('img')).toHaveAttribute('src', /^blob:/);
  expect(await objects(page, 'shape').count()).toBe(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('graphml-preview.png') });
  await button(dialog, 'Insert drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  await expect(canvas(page)).toBeFocused();
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  const before = (await editableDrawing(page)).find(({ label }) => label === 'Approved?');
  expect([before.x, before.y, before.width, before.height]).toEqual([280, 130, 146, 62]);
  const decision = canvas(page).getByText('Approved?', { exact: true });
  const box = await decision.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 16, y + 26, { steps: 6 });
  await page.mouse.up();
  await decision.dblclick();
  const edit = page.locator('.diagram-inline-text');
  await edit.getByLabel('Label text').fill('Approval ready?');
  await button(edit, 'Apply label').click();
  const changed = await editableDrawing(page);
  const moved = changed.find(({ label }) => label === 'Approval ready?');
  const recheck = changed.find(({ label }) => label === 'Recheck');
  expect(moved.y).toBeGreaterThan(before.y);
  expect(moved.shape).toBe('diamond');
  expect(recheck.waypoints).toEqual([[613, 316], [400, 331], [108, 315]]);
  expect(changed.find(({ label }) => label === 'Return').from.port.id).toBe(moved.id);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('Approval ready?')).toBeVisible();
  await page.getByLabel('Select an item').selectOption({ label: 'Recheck' });
  const route = page.getByLabel('Connector route');
  await expect(route).toHaveValue('waypoints');
  await route.selectOption({ label: 'Straight' });
  await expect(route).toHaveValue('');
  await button(page, 'Undo drawing').click();
  await expect(route).toHaveValue('waypoints');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('graphml-canvas.png') });

  await button(page, 'Export').click();
  await button(page, 'GraphML').click();
  const graph = await download(page, 'Download editable file');
  expect(graph.name).toMatch(/\.graphml$/);
  const read = planGraphmlDrawing(graph.bytes.toString());
  expect(read.issue).toBeUndefined();
  const edges = read.objects.filter(({ kind }) => kind === 'edge');
  const nodes = new Map(read.objects.filter(({ kind }) => kind === 'shape').map((item) => [item.id, item]));
  expect(edges.map(({ from, to, label }) => [nodes.get(from.port.id).label, nodes.get(to.port.id).label, label])).toEqual([
    ['收件', 'Approval ready?', ''], ['Approval ready?', '付款', 'Yes'],
    ['Approval ready?', '补材料', 'Return'], ['补材料', '收件', 'Recheck'],
  ]);
  expect(edges.find(({ label }) => label === 'Recheck').waypoints).toEqual(recheck.waypoints);
  expect(edges.find(({ label }) => label === 'Return').strokeStyle).toBe('dash');
  expect([...nodes.values()].find(({ label }) => label === 'Approval ready?').y).toBeCloseTo(moved.y, 2);
  expect(external).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('editable-approval.graphml'), graph.bytes);
});

test('opens compressed GraphML by touch and keeps the canvas unchanged until confirmation', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const tools = page.locator('.discovery-compact-nav');
    await tools.locator('summary').tap();
    await button(tools, '绘图工作台').tap();
    await expect(button(page, '新建绘图')).toBeVisible();
    const input = page.getByLabel('选择本地文件');
    const dialog = page.getByRole('dialog', { name: '导入 GraphML' });
    await input.setInputFiles({ name: '断开的连线.graphml', mimeType: 'text/xml',
      buffer: Buffer.from('<graphml>\n<graph edgedefault="directed"><node id="A"/>\n<edge source="A" target="B"/>\n</graph>\n</graphml>') });
    await expect(dialog.getByRole('alert')).toContainText(/第 3 行.*找不到对应节点/);
    await expect(button(dialog, '插入绘图')).toHaveCount(0);
    await button(dialog, '取消').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);
    const file = { name: '审批.graphmlz', mimeType: 'application/gzip', buffer: gzipSync(legacyGraphml) };
    await input.setInputFiles(file);
    const preview = dialog.getByRole('region', { name: 'GraphML 预览' });
    await expect(preview.getByRole('status')).toHaveText('4 个节点 · 4 条连线');
    await expect(preview.getByRole('img')).toHaveAttribute('src', /^blob:/);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect((await button(dialog, '插入绘图').boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('graphml-touch.png') });
    await button(dialog, '取消').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);
    await input.setInputFiles(file);
    await expect(preview.getByRole('status')).toHaveText('4 个节点 · 4 条连线');
    await button(dialog, '插入绘图').tap();
    await expect(objects(page, 'shape')).toHaveCount(4);
    await expect(objects(page, 'edge')).toHaveCount(4);
    await expect(canvas(page).getByText('付款', { exact: true })).toBeVisible();
    await expect(canvas(page)).toBeFocused();
  } finally { await context.close(); }
});

test('reviews a dropped diagrams.net drawing and opens all pages as a separate editable project', async ({ page }, testInfo) => {
  await openLinkedPagesFixture(page);
  const original = canvas(page).getByText('Review gate', { exact: true });
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  const posted = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).hostname !== '127.0.0.1' || request.method() !== 'GET')) posted.push(request.url());
  });
  const data = await page.evaluateHandle((source) => {
    const drop = new DataTransfer();
    drop.items.add(new File([source], 'Imported approval.drawio', { type: 'application/xml' }));
    return drop;
  }, drawioPacket({ compressed: true }));
  await canvas(page).dispatchEvent('drop', { dataTransfer: data });
  await data.dispose();
  const preview = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  const select = preview.getByLabel('Preview page');
  const hidden = preview.getByRole('status').filter({ hasText: 'Hidden layers are omitted from the preview.' });
  await expect(select.locator('option')).toHaveText(['1 / 3 · Submission', '2 / 3 · Audit', '3 / 3 · Blank']);
  await expect(hidden).toHaveText('Hidden layers are omitted from the preview. Open the drawing and use Layers to show them.');
  await select.selectOption({ label: '2 / 3 · Audit' });
  await expect(preview.getByRole('img', { name: 'Page preview · Audit' })).toHaveAttribute('src', /^blob:/);
  await expect(hidden).toHaveCount(0);
  await select.selectOption({ label: '3 / 3 · Blank' });
  await expect(preview.getByRole('img', { name: 'Page preview · Blank' })).toHaveAttribute('src', /^blob:/);
  await expect(hidden).toHaveCount(0);
  await expect(original).toBeVisible();
  await select.selectOption({ label: '1 / 3 · Submission' });
  await expect(preview.getByRole('img', { name: 'Page preview · Submission' })).toHaveAttribute('src', /^blob:/);
  await expect(hidden).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('drawio-import-preview.png') });
  await button(preview, 'Open as new drawing').click();
  await expect(original).toHaveCount(0);
  await expect(objects(page, 'edge')).toHaveCount(2);
  await expect(canvas(page).getByText('Hidden note', { exact: true })).toHaveCount(0);
  await button(page, 'Layers').click();
  const layers = page.getByRole('dialog', { name: 'Layers' });
  await expect(button(layers, 'Show layer Draft')).toBeVisible();
  await expect(button(layers, 'Unlock layer Draft')).toBeVisible();
  await button(layers, 'Done').click();

  await canvas(page).getByText('Open audit', { exact: true }).click();
  await button(page, 'Open linked page Audit').click();
  await expect(canvas(page).getByText('审核记录', { exact: true })).toBeVisible();
  await button(page, 'Back to page Submission').click();
  const decision = canvas(page).getByText('核对并签批', { exact: true });
  await decision.dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('Reviewed 审核');
  await button(editor, 'Apply label').click();
  await expect(canvas(page).getByText('Reviewed 审核', { exact: true })).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const made = await download(page, 'Download editable file');
  const verified = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const pages = [...doc.querySelectorAll('diagram')];
    const first = pages[0];
    const refs = [...first.querySelectorAll('mxCell[edge="1"]')].map((edge) => [edge.getAttribute('source'), edge.getAttribute('target')]);
    return { pages: pages.map((page) => page.getAttribute('name')), attached: refs.every((edge) => edge.every(Boolean)),
      edges: refs.length, groups: first.querySelectorAll('mxCell[style="group;"]').length,
      link: first.querySelector('UserObject').getAttribute('link'), target: pages[1].id,
      edited: Boolean(first.querySelector('mxCell[value="Reviewed 审核"]')) };
  }, made.bytes.toString());
  expect(verified).toMatchObject({ pages: ['Submission', 'Audit', 'Blank'], edges: 2, attached: true, groups: 1, edited: true });
  expect(verified.link).toBe('data:page/id,' + verified.target);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('drawio-edited-roundtrip.drawio'), made.bytes);
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('Reviewed 审核', { exact: true })).toBeVisible();
  await button(page, 'Close diagram').click();
  await expect(page.locator('.diagram-project-open').filter({ hasText: 'Audit route' })).toBeVisible();
  await expect(page.locator('.diagram-project-open').filter({ hasText: 'Imported approval' })).toBeVisible();
  expect(posted).toEqual([]);
});

test('opens editable drawings from PNG by touch and keeps regular images on the canvas', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh&tool=diagram');
    await button(page, '新建绘图').tap();
    const input = page.getByLabel('选择要导入的文件');
    const ordinary = { name: 'sample.png', mimeType: 'image/png', buffer: drawioPng() };
    await input.setInputFiles(ordinary);
    await expect(objects(page, 'image')).toHaveCount(1);
    const file = { name: '审核图.png', mimeType: 'image/png', buffer: drawioPng(drawioPacket({ compressed: true }), true) };
    const dialog = page.getByRole('dialog', { name: '打开 draw.io 图稿' });
    await input.setInputFiles(file);
    const open = button(dialog, '打开为新绘图');
    await expect(open).toBeEnabled();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    for (const entry of [open, button(dialog, '取消'), button(dialog, '作为图片插入'), dialog.getByLabel('预览页面')]) {
      expect((await entry.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('drawio-touch-preview.png') });
    await button(dialog, '取消').tap();
    await expect(objects(page, 'image')).toHaveCount(1);
    await input.setInputFiles(file);
    await expect(open).toBeEnabled();
    await dialog.getByLabel('预览页面').selectOption({ label: '2 / 3 · Audit' });
    await expect(dialog.getByRole('img', { name: '页面预览 · Audit' })).toHaveAttribute('src', /^blob:/);
    await open.tap();
    await expect(canvas(page).getByText('审核记录', { exact: true })).toBeVisible();
    await expect(objects(page, 'image')).toHaveCount(0);
  } finally { await context.close(); }
});

test('opens embedded diagrams.net SVG from Documents with local picture attachments and offers image fallback', async ({ page }, testInfo) => {
  await page.goto('./?lang=en');
  const data = drawioPng().toString('base64');
  const first = drawioSubmission.replace('</root>', '<mxCell id="media" value="Sample" vertex="1" parent="layer" style="shape=image;image=data:image/png;base64,' +
    data + '"><mxGeometry x="35" y="215" width="180" height="144"/></mxCell></root>');
  const dialog = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /^Choose a file/u }).click()]);
  await chooser.setFiles({ name: 'Pictures.drawio.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from(editableDrawioSvg('<!-- Field sketch -->' + drawioPacket({ first, compressed: true }))) });
  const figure = dialog.getByRole('img');
  await expect(figure).toHaveAttribute('src', /^blob:/);
  expect(await figure.evaluate(async (image) => {
    await image.decode();
    const pixels = document.createElement('canvas');
    pixels.width = image.naturalWidth;
    pixels.height = image.naturalHeight;
    const paint = pixels.getContext('2d');
    paint.drawImage(image, 0, 0);
    const data = paint.getImageData(0, 0, pixels.width, pixels.height).data;
    let matches = 0;
    for (let at = 0; at < data.length; at += 4) {
      if (data[at] === 167 && data[at + 1] === 167 && data[at + 2] === 167 && data[at + 3] === 255) matches++;
    }
    return matches;
  })).toBeGreaterThan(1000);
  await button(dialog, 'Open as new drawing').click();
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  const portable = await download(page, 'Save editable file');
  const opened = await openDrawingFile(new File([portable.bytes], portable.name));
  expect(opened.assets.size).toBe(1);
  const image = opened.entries[0].pages[0].objects.find(({ kind }) => kind === 'image');
  expect(opened.assets.get(image.asset).blob.type).toBe('image/png');
  expect(image.width).toBe(180);

  await page.getByLabel('Choose files to import').setInputFiles({ name: 'flat.drawio.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="26"><rect width="30" height="26" fill="#f00"/></svg>') });
  await expect(dialog.getByRole('alert')).toContainText('no readable drawing data');
  await button(dialog, 'Insert as image').click();
  await expect(objects(page, 'image')).toHaveCount(2);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('drawio-embedded-picture.png') });
});

test('opens Visio drawings locally, follows links from locked groups and exports an editable deck', async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  await openLinkedPagesFixture(page);
  const original = canvas(page).getByText('Review gate', { exact: true });
  const requests = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).host !== new URL(page.url()).host || request.method() !== 'GET')) {
      requests.push(request.url());
    }
  });
  const data = await page.evaluateHandle((base64) => {
    const drop = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    drop.items.add(new File([bytes], 'Visio workflow.vsdx', { type: 'application/vnd.ms-visio.drawing' }));
    return drop;
  }, (await visioFixture({ hideLabels: true, showStart: true })).toString('base64'));
  await canvas(page).dispatchEvent('drop', { dataTransfer: data });
  await data.dispose();
  const preview = page.getByRole('dialog', { name: 'Open Visio drawing' });
  const select = preview.getByLabel('Preview page');
  await expect(select.locator('option')).toHaveText(['1 / 3 · Shared paper', '2 / 3 · Operations', '3 / 3 · Audit']);
  const picture = preview.getByRole('img', { name: 'Page preview · Operations' });
  await expect(picture).toHaveAttribute('src', /^blob:/);
  expect(await picture.evaluate(async (image) => {
    await image.decode();
    const bitmap = document.createElement('canvas');
    bitmap.width = image.naturalWidth;
    bitmap.height = image.naturalHeight;
    const paint = bitmap.getContext('2d');
    paint.drawImage(image, 0, 0);
    const pixel = paint.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let matching = 0;
    for (let index = 0; index < pixel.length; index += 4) {
      if (pixel[index] === 55 && pixel[index + 1] === 97 && pixel[index + 2] === 138) matching++;
    }
    return matching;
  })).toBeGreaterThan(1000);
  await expect(original).toBeVisible();
  await preview.getByText(/Import notes/).click();
  await expect(preview.getByText('Linked or unreadable images are shown as placeholders.')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('visio-import-preview.png') });
  await button(preview, 'Open as new drawing').click();
  await expect(original).toHaveCount(0);
  await expect(objects(page, 'edge')).toHaveCount(1);
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  await expect(canvas(page).getByText(/approved|Stencil draft/)).toHaveCount(0);
  await expect(canvas(page).getByText('Hidden draft', { exact: true })).toHaveCount(0);
  await expect(canvas(page).getByText('Shared header', { exact: true })).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();

  await button(page, 'Pages').click();
  const pages = page.getByRole('dialog', { name: 'Drawing pages' });
  await pages.getByText('Links in groups and locked objects', { exact: true }).click();
  await button(pages, 'Open linked page Shared paper').click();
  await expect(button(page, 'Back to page Operations')).toBeVisible();
  await expect(canvas(page).getByText('Review decision', { exact: true })).toHaveCount(0);
  await button(page, 'Back to page Operations').click();
  const decision = canvas(page).getByText('Review decision', { exact: true });
  await decision.click();
  await button(page, 'Open linked page Audit').click();
  await expect(canvas(page).getByText('审核记录', { exact: true })).toBeVisible();
  await button(page, 'Back to page Operations').click();

  await decision.dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('Reviewed 审核');
  await button(editor, 'Apply label').click();
  await expect(canvas(page).getByText('Reviewed 审核', { exact: true })).toBeVisible();
  const portable = await download(page, 'Save editable file');
  const opened = await openDrawingFile(new File([portable.bytes], portable.name));
  expect(opened.assets.size).toBe(1);
  const operations = opened.entries[0].pages[1];
  const edited = operations.objects.find(({ label }) => label === 'Reviewed 审核');
  expect(operations.objects.find(({ kind }) => kind === 'edge').to.port.id).toBe(edited.id);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const deck = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(deck.bytes, ['ppt/slides/slide2.xml']);
  expect(slide).toContain('Reviewed 审核');
  expect(slide).not.toMatch(/approved|Stencil draft/);
  expect(slide).toContain('<a:cubicBezTo>');
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('Reviewed 审核', { exact: true })).toBeVisible();
  expect(requests).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('visio-edited.pptx'), deck.bytes);
});

test('recovers from an invalid Visio file and opens a selected page on a narrow touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const dialog = page.getByRole('dialog', { name: '打开 Visio 图稿' });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').tap()]);
    await chooser.setFiles({ name: '损坏.vsdx', mimeType: 'application/vnd.ms-visio.drawing', buffer: Buffer.from('PK damaged') });
    await expect(dialog.getByRole('alert')).toContainText('无法读取 Visio 文件中的压缩数据');
    await button(dialog, '取消').tap();
    await expect(button(page, '新建绘图')).toBeVisible();
    const [next] = await Promise.all([page.waitForEvent('filechooser'), button(page, '打开本地文件').tap()]);
    await next.setFiles({ name: '三页图.vsdx', mimeType: 'application/vnd.ms-visio.drawing', buffer: await visioFixture({ image: false }) });
    const selection = dialog.getByLabel('预览页面');
    await selection.selectOption({ label: '3 / 3 · Audit' });
    await expect(dialog.getByRole('img', { name: '页面预览 · Audit' })).toHaveAttribute('src', /^blob:/);
    const confirm = button(dialog, '打开为新绘图');
    for (const control of [selection, confirm, button(dialog, '取消')]) expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('visio-touch-preview.png') });
    await confirm.tap();
    await expect(canvas(page).getByText('审核记录', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('opens a dropped Excalidraw scene as an editable local drawing and exports a bound arrow with the original ink', async ({ page }, testInfo) => {
  await openLinkedPagesFixture(page);
  const original = canvas(page).getByText('Review gate', { exact: true });
  const requests = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== new URL(page.url()).origin || request.method() !== 'GET')) {
      requests.push(request.url());
    }
  });
  const data = await page.evaluateHandle((source) => {
    const drop = new DataTransfer();
    drop.items.add(new File([source], 'Interview.excalidraw', { type: 'application/vnd.excalidraw+json' }));
    return drop;
  }, JSON.stringify(excalidrawScene()));
  const review = page.getByRole('dialog', { name: 'Open Excalidraw drawing' });
  await canvas(page).dispatchEvent('drop', { dataTransfer: data });
  await expect(review.getByRole('img')).toHaveAttribute('src', /^blob:/);
  await expect(original).toBeVisible();
  await button(review, 'Cancel').click();
  await expect(original).toBeVisible();
  await canvas(page).dispatchEvent('drop', { dataTransfer: data });
  await data.dispose();
  await expect(review.getByRole('img')).toHaveAttribute('src', /^blob:/);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('excalidraw-local-preview.png') });
  await button(review, 'Open as new drawing').click();
  await expect(original).toHaveCount(0);
  await expect(canvas(page).getByText('审核草稿', { exact: true })).toBeVisible();
  await expect(objects(page, 'ink')).toHaveCount(1);
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  const readBoard = async () => {
    const file = await download(page, 'Save editable file');
    const { entries, assets } = await openDrawingFile(new File([file.bytes], file.name));
    expect(assets.size).toBe(1);
    return entries[0].pages[0];
  };
  const first = await readBoard();
  const edge = first.objects.find(({ kind }) => kind === 'edge');
  const before = edgePath(edge, shapeMap(first.objects));
  await canvas(page).locator('[data-object="' + edge.to.port.id + '"]').click();
  await page.keyboard.press('Shift+ArrowRight');
  await canvas(page).getByText('审核草稿', { exact: true }).dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('复核完成');
  await button(editor, 'Apply label').click();
  await expect(canvas(page).getByText('复核完成', { exact: true })).toBeVisible();
  const edited = await readBoard();
  const after = edgePath(edited.objects.find(({ id }) => id === edge.id), shapeMap(edited.objects));
  expect(after.at(-1)[0]).toBeGreaterThan(before.at(-1)[0]);
  expect(edited.objects.find(({ kind }) => kind === 'ink').points).toEqual(first.objects.find(({ kind }) => kind === 'ink').points);
  expect(edited.panels[0].name).toBe('Interview panel');
  await button(page, 'Export').click();
  await button(page, 'Excalidraw').click();
  const file = await download(page, 'Download editable file');
  const delivered = JSON.parse(file.bytes.toString());
  expect(file.name).toMatch(/\.excalidraw$/);
  expect(delivered.elements.some(({ text }) => text === '复核完成')).toBe(true);
  expect(delivered.elements.find(({ type }) => type === 'arrow')).toMatchObject({
    startBinding: { elementId: 'object-' + edge.from.port.id }, endBinding: { elementId: 'object-' + edge.to.port.id },
  });
  expect(delivered.elements.find(({ type }) => type === 'freedraw').pressures).toEqual([.3, .4, .6, .8, .6, .4, .3]);
  expect(Object.values(delivered.files)[0].dataURL).toMatch(/^data:image\/png;base64,/);
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('复核完成', { exact: true })).toBeVisible();
  expect(requests).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('excalidraw-reopened-exchange.excalidraw'), file.bytes);
});

test('recognizes renamed Excalidraw images from Documents and keeps an image option on a Chinese touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const [files] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').tap()]);
    await files.setFiles({ name: '附件图.png', mimeType: 'image/png', buffer: excalidrawPng() });
    const review = page.getByRole('dialog', { name: '打开 Excalidraw 图稿' });
    await expect(review.getByRole('img')).toHaveAttribute('src', /^blob:/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const insert = button(review, '作为图片插入');
    const open = button(review, '打开为新绘图');
    for (const target of [insert, open, button(review, '取消')]) {
      expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('excalidraw-touch.png') });
    await insert.tap();
    await expect(objects(page, 'image')).toHaveCount(1);
    await expect(objects(page, 'ink')).toHaveCount(0);
    const input = page.getByLabel('选择要导入的文件');
    await input.setInputFiles({ name: '原图片.excalidraw.png', mimeType: 'image/png', buffer: drawioPng() });
    await expect(review.getByRole('alert')).toContainText('缺少可读取的 Excalidraw 画布数据');
    await button(review, '取消').tap();
    await expect(objects(page, 'image')).toHaveCount(1);
    await input.setInputFiles({ name: '图像.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(excalidrawSvg().replaceAll('<!-- ', '<!--')) });
    await expect(review.getByRole('img')).toHaveAttribute('src', /^blob:/);
    await open.tap();
    await expect(objects(page, 'ink')).toHaveCount(1);
    await expect(canvas(page).getByText('审核草稿', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('previews a tldraw project, keeps arrow attachments through editing and exports the page set', { tag: '@file-compat' }, async ({ page }, testInfo) => {
  await openLinkedPagesFixture(page);
  const requests = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== new URL(page.url()).origin || request.method() !== 'GET')) {
      requests.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const beforeImport = canvas(page).getByText('Review gate', { exact: true });
  const input = page.getByLabel('Choose files to import');
  const file = { name: 'Review.tldr', mimeType: 'application/vnd.tldraw+json',
    buffer: Buffer.from(JSON.stringify(tldrawFixture({ image: true, extra: true }))) };
  const review = page.getByRole('dialog', { name: 'Open tldraw drawing' });
  await input.setInputFiles(file);
  const picker = review.getByLabel('Preview page');
  await expect(review.getByRole('img', { name: 'Page preview · Sketch' })).toHaveAttribute('src', /^blob:/);
  await picker.selectOption({ label: '2 / 3 · 流程复核' });
  await expect(review.getByRole('img', { name: 'Page preview · 流程复核' })).toHaveAttribute('src', /^blob:/);
  await expect(beforeImport).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('tldraw-import-review.png') });
  await button(review, 'Open as new drawing').click();
  await expect(beforeImport).toHaveCount(0);
  const target = canvas(page).getByText('审核节点', { exact: true });
  await expect(target).toBeVisible();
  const read = async () => {
    const file = await download(page, 'Save editable file');
    return openDrawingFile(new File([file.bytes], file.name));
  };
  const first = await read();
  expect(first.assets.size).toBe(1);
  expect(first.entries[0].pages.map(({ name }) => name)).toEqual(['Sketch', '流程复核', 'Blank']);
  const previous = first.entries[0].pages[1];
  const findEdge = (board) => board.objects.find(({ kind }) => kind === 'edge');
  const old = findEdge(previous);
  expect(old.from.port.id).not.toBe(old.to.port.id);
  await target.click();
  await page.keyboard.press('Shift+ArrowRight');
  await target.dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('审核已完成');
  await button(editor, 'Apply label').click();
  const after = await read();
  const changed = after.entries[0].pages[1];
  const updated = findEdge(changed);
  expect(updated.to.port.id).toBe(old.to.port.id);
  expect(edgePath(updated, shapeMap(changed.objects)).at(-1)[0]).toBeGreaterThan(edgePath(old, shapeMap(previous.objects)).at(-1)[0]);
  expect(changed.objects.find(({ id }) => id === updated.to.port.id).label).toBe('审核已完成');
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  await page.getByLabel('Pages to export').selectOption('all');
  const exported = await download(page, 'Download editable file');
  const xml = exported.bytes.toString('utf8');
  expect(xml).toContain('审核已完成');
  expect(xml).toMatch(/<mxCell[^>]+edge="1"[^>]+source="[^"]+"[^>]+target="[^"]+"/);
  expect(xml.match(/<diagram /g)).toHaveLength(3);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('tldraw-converted.drawio'), exported.bytes);

  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('审核已完成', { exact: true })).toBeVisible();
  const pages = await openPages(page);
  await pages.getByLabel('Current page').selectOption(first.entries[0].pages[0].id);
  await expect(objects(page, 'ink')).toHaveCount(1);
  await expect(objects(page, 'image').locator('image')).toHaveAttribute('href', /^blob:/);
  expect(requests).toEqual([]);
});

test('opens a tldraw drop and recovers the file chooser in Chinese on a narrow touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const review = page.getByRole('dialog', { name: '打开 tldraw 图稿' });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').tap()]);
    await chooser.setFiles({ name: '损坏.tldr', mimeType: 'application/json', buffer: Buffer.from('{ invalid') });
    await expect(review.getByRole('alert')).toContainText('图稿的 JSON 有误');
    await button(review, '取消').tap();
    await expect(button(page, '新建绘图')).toBeVisible();
    await button(page, '新建绘图').tap();
    const drag = await page.evaluateHandle((json) => {
      const data = new DataTransfer();
      data.items.add(new File([json], '快照.TLDR', { type: 'application/json' }));
      return data;
    }, JSON.stringify(tldrawFixture({ snapshot: true })));
    await canvas(page).dispatchEvent('drop', { dataTransfer: drag });
    await drag.dispose();
    await expect(review.getByRole('img', { name: '页面预览 · 流程复核' })).toHaveAttribute('src', /^blob:/);
    const picker = review.getByLabel('预览页面');
    const confirm = button(review, '打开为新绘图');
    for (const control of [picker, confirm, button(review, '取消')]) {
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('tldraw-touch-import.png') });
    await confirm.tap();
    await expect(canvas(page).getByText('审核节点', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('builds an editable Markdown mind map, updates a topic note and delivers attached shapes', async ({ page }, testInfo) => {
  await open(page);
  const outbound = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== new URL(page.url()).origin || request.method() !== 'GET')) {
      outbound.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  await button(page, 'Build from text').click();
  const dialog = page.getByRole('dialog', { name: 'Build from text' });
  await dialog.getByLabel('Steps, one per line').fill(researchOutline);
  await expect(button(dialog, 'Mind map')).toHaveAttribute('aria-pressed', 'true');
  const layout = dialog.getByLabel('Map layout');
  await layout.selectOption('balanced');
  const preview = dialog.getByRole('region', { name: 'Mind map preview' });
  await button(dialog, 'Review and preview').click();
  await expect(preview.getByRole('img')).toHaveAttribute('src', /^blob:/);
  await expect(preview.getByRole('status')).toHaveText('6 topics · 5 branches');
  await preview.getByText('Review topics and notes', { exact: true }).click();
  const branch = preview.locator('li').filter({ has: page.getByText('数据来源须复核。', { exact: true }) }).last();
  await expect(branch.getByText('清洗', { exact: true })).toBeVisible();
  await expect(branch.getByText('校验', { exact: true })).toBeVisible();
  await expect(branch.getByText('运行模型', { exact: true })).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('outline-preview.png') });
  await layout.selectOption('down');
  await expect(preview).toHaveCount(0);
  await button(dialog, 'Review and preview').click();
  await expect(preview.getByRole('img')).toHaveAttribute('src', /^blob:/);
  await button(dialog, 'Insert mind map').click();
  await expect(objects(page, 'shape')).toHaveCount(6);
  await expect(objects(page, 'edge')).toHaveCount(5);
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(6);

  const loadBoard = async () => {
    const file = await download(page, 'Save editable file');
    const { entries } = await openDrawingFile(new File([file.bytes], file.name));
    return { file, board: entries[0].pages?.[0] ?? entries[0] };
  };
  const { board: previous } = await loadBoard();
  const destination = previous.objects.find(({ label }) => label === '数据');
  const branchWire = previous.objects.find((item) => item.kind === 'edge' && item.to.port?.id === destination.id);
  expect(branchWire.from.port.side).toBe('bottom');
  const target = canvas(page).getByText('数据', { exact: true });
  await target.click();
  await page.keyboard.press('Shift+ArrowRight');
  await target.dblclick();
  await button(page, 'Text style').click();
  const editor = page.getByRole('dialog', { name: 'Edit diagram label' });
  await editor.getByLabel('Label text').fill('数据复核');
  await editor.getByText('Topic notes', { exact: true }).click();
  await expect(editor.getByLabel('Note text')).toHaveValue('数据来源须复核。');
  await editor.getByLabel('Note text').fill(noteAfterReview);
  await button(editor, 'Apply label').click();
  await expect(canvas(page).getByText('数据复核', { exact: true })).toBeVisible();
  const { file: local, board: next } = await loadBoard();
  const updatedWire = next.objects.find(({ id }) => id === branchWire.id);
  const before = edgePath(branchWire, shapeMap(previous.objects));
  const after = edgePath(updatedWire, shapeMap(next.objects));
  expect(after[0]).toEqual(before[0]);
  expect(after.at(-1)[0]).toBeGreaterThan(before.at(-1)[0]);
  expect(next.objects.find(({ id }) => id === destination.id).note).toBe(noteAfterReview);

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const xml = drawio.bytes.toString();
  expect(xml).toContain('数据复核');
  expect(xml).toMatch(/tooltip="[^"]*处理已复核/);
  expect(xml).toContain('&amp;lt;img');
  expect(xml.match(/edge="1"[^>]*source="[^"]+"[^>]*target="[^"]+"/g)).toHaveLength(5);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const deck = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(deck.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(5);
  expect(slide).toContain('descr="处理已复核。&#10;');
  await page.goto('./?lang=en&tool=diagram');
  await expect(canvas(page).getByText('数据复核', { exact: true })).toBeVisible();
  await canvas(page).getByText('数据复核', { exact: true }).dblclick();
  await button(page, 'Text style').click();
  await editor.getByText('Topic notes', { exact: true }).click();
  await expect(editor.getByLabel('Note text')).toHaveValue(noteAfterReview);
  await button(editor, 'Cancel').click();
  expect(outbound).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('outline-reviewed.drawio'), drawio.bytes);
    await writeFile(testInfo.outputPath('outline-reviewed.pptx'), deck.bytes);
    await writeFile(testInfo.outputPath('outline-reviewed.strata-diagram'), local.bytes);
    await page.screenshot({ path: testInfo.outputPath('outline-canvas.png') });
  }
});

test('opens a local Markdown outline from the Chinese project picker and recovers by canvas drop at 320px', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh&tool=diagram');
    const [file] = await Promise.all([page.waitForEvent('filechooser'), button(page, '打开本地文件').tap()]);
    expect(await page.getByLabel('选择绘图、模板或图形库文件').getAttribute('accept')).toContain('.md,.markdown');
    await file.setFiles({ name: '未列出主题.md', mimeType: 'text/markdown', buffer: Buffer.from('只有一段说明。') });
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await expect(dialog.getByLabel('Markdown 提纲')).toHaveValue('只有一段说明。');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toContainText('至少一个 Markdown 标题或列表项');
    await expect(dialog.getByLabel('Markdown 提纲')).toBeFocused();
    await button(dialog, '取消').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);

    const drop = await page.evaluateHandle((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], '研究纲要.MARKDOWN', { type: 'text/markdown' }));
      return data;
    }, researchOutline);
    await canvas(page).dispatchEvent('drop', { dataTransfer: drop });
    await drop.dispose();
    const layout = dialog.getByLabel('布局');
    await layout.selectOption('right');
    const review = button(dialog, '检查并预览');
    for (const control of [layout, review, button(dialog, '取消')]) expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await review.tap();
    await expect(dialog.getByRole('img', { name: '生成的思维导图' })).toHaveAttribute('src', /^blob:/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('outline-touch-preview.png') });
    await button(dialog, '插入思维导图').tap();
    await expect(objects(page, 'shape')).toHaveCount(6);
    await expect(objects(page, 'edge')).toHaveCount(5);
  } finally { await context.close(); }
});

test('adds mind map topics, restores nested fold state and exports the chosen branch scope', async ({ page, browser }, testInfo) => {
  await open(page);
  const actions = page.getByRole('group', { name: 'Mind map topic' });
  await expect(actions).toHaveCount(0);
  await button(page, 'Build from text').click();
  const builder = page.getByRole('dialog', { name: 'Build from text' });
  await builder.getByLabel('Steps, one per line').fill(researchOutline);
  await button(builder, 'Review and preview').click();
  await button(builder, 'Insert mind map').click();
  const topic = (name) => canvas(page).getByText(name, { exact: true });
  const addChild = button(actions, 'Add child topic');
  await topic('数据').click();
  await page.keyboard.press('Tab');
  await expect(addChild).toBeFocused();
  await page.keyboard.press('Enter');
  const naming = page.getByRole('dialog', { name: 'Add child topic' });
  await expect(naming.getByLabel('Name')).toBeFocused();
  await naming.getByLabel('Name').fill('来源检查');
  await button(naming, 'Add topic').click();
  await expect(canvas(page)).toBeFocused();
  await expect(topic('来源检查')).toBeVisible();
  await button(actions, 'Add sibling topic').click();
  const peer = page.getByRole('dialog', { name: 'Add sibling topic' });
  await peer.getByLabel('Name').fill('补充样本');
  await button(peer, 'Add topic').click();
  await topic('来源检查').click();
  await addChild.click();
  await naming.getByLabel('Name').fill('原始数据记录');
  await button(naming, 'Add topic').click();
  await expect(objects(page, 'shape')).toHaveCount(9);
  await expect(objects(page, 'edge')).toHaveCount(8);

  await topic('来源检查').click();
  await button(actions, 'Collapse branch').click();
  await expect(topic('原始数据记录')).toHaveCount(0);
  await topic('数据').click();
  await button(actions, 'Collapse branch').click();
  const expand = button(actions, 'Expand branch (5)');
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(canvas(page).locator('.diagram-fold-badge')).toHaveText('+5');
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(objects(page, 'edge')).toHaveCount(3);
  await page.keyboard.press('Control+z');
  await expect(objects(page, 'shape')).toHaveCount(8);
  await page.keyboard.press('Control+Shift+z');
  await expect(objects(page, 'shape')).toHaveCount(4);
  await addChild.click();
  await naming.getByLabel('Name').fill('Cancelled child');
  await button(naming, 'Cancel').click();
  await expect(addChild).toBeFocused();
  await expect(expand).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mind-map-fold-desktop.png') });
  await page.reload();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await topic('数据').click();
  await expect(expand).toBeVisible();

  const native = await download(page, 'Save editable file');
  const { entries } = await openDrawingFile(new File([native.bytes], native.name));
  const board = entries[0].pages?.[0] ?? entries[0];
  expect(board.objects.filter((item) => item.folded).map(({ label }) => label)).toEqual(['数据', '来源检查']);
  expect(board.objects.filter((item) => item.topicBranch)).toHaveLength(8);
  expect(board.objects.find(({ label }) => label === '数据').note).toBe('数据来源须复核。');
  await button(page, 'Export').click();
  const deck = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(deck.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(3);
  expect(slide).toContain('数据来源须复核。');
  expect(slide).not.toContain('来源检查');
  await button(page, 'Export').click();
  await button(page, 'SVG').click();
  const figure = await download(page, 'Download figure');
  expect(figure.bytes.toString()).toContain('论文计划');
  expect(figure.bytes.toString()).not.toContain('原始数据记录');
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const visible = await download(page, 'Download editable file');
  expect(visible.bytes.toString()).not.toContain('来源检查');
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  await page.getByLabel('Expand and include folded branches').check();
  const expanded = await download(page, 'Download editable file');
  expect(expanded.bytes.toString()).toContain('原始数据记录');
  expect(expanded.bytes.toString().match(/edge="1"[^>]*source="[^"]+"[^>]*target="[^"]+"/g)).toHaveLength(8);
  await expect(expand).toBeVisible();

  const isolated = await browser.newContext();
  try {
    const reopened = await isolated.newPage();
    await reopened.goto(new URL('?lang=en&tool=diagram', page.url()).href);
    await reopened.getByLabel('Choose a drawing, template or library file').setInputFiles({
      name: native.name, mimeType: 'application/zip', buffer: native.bytes,
    });
    await expect(objects(reopened, 'shape')).toHaveCount(4);
    await canvas(reopened).getByText('数据', { exact: true }).click();
    await button(reopened, 'Expand branch (5)').click();
    await expect(objects(reopened, 'shape')).toHaveCount(8);
    await canvas(reopened).getByText('来源检查', { exact: true }).click();
    await button(reopened, 'Expand branch (1)').click();
    await expect(objects(reopened, 'shape')).toHaveCount(9);
  } finally { await isolated.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('mind-map-folded.pptx'), deck.bytes);
    await writeFile(testInfo.outputPath('mind-map-folded.drawio'), visible.bytes);
    await writeFile(testInfo.outputPath('mind-map-expanded.drawio'), expanded.bytes);
  }
});

test('edits and folds a mind map with reachable touch controls in Chinese at 320px', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const style = button(page, '样式');
    await style.tap();
    await button(page, '从文字生成').tap();
    const builder = page.getByRole('dialog', { name: '从文字生成图' });
    await builder.getByLabel('步骤，每行一项').fill('# 复核流程\n- 收集材料\n- 确认结果');
    await button(builder, '检查并预览').tap();
    await button(builder, '插入思维导图').tap();
    await expect(style).toHaveAttribute('aria-expanded', 'false');
    const topic = (name) => canvas(page).getByText(name, { exact: true });
    await topic('复核流程').tap();
    const actions = page.getByRole('group', { name: '思维导图主题' });
    const child = button(actions, '子主题'), fold = button(actions, '折叠分支');
    for (const control of [child, fold]) expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await child.tap();
    const naming = page.getByRole('dialog', { name: '添加子主题' });
    await expect(naming.getByLabel('名称')).toBeFocused();
    await naming.getByLabel('名称').fill('确认签收');
    await button(naming, '添加主题').tap();
    await expect(topic('确认签收')).toBeVisible();
    await topic('复核流程').tap();
    await fold.tap();
    await expect(objects(page, 'shape')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mind-map-fold-touch.png') });
    await button(actions, '展开分支 (3)').tap();
    await expect(objects(page, 'shape')).toHaveCount(4);
  } finally { await context.close(); }
});

test('reviews a native .mm map, keeps its branch structure and delivers editable cross-links', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    window.drawingPreviewSources = new Map();
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      if (blob.type.startsWith('image/svg+xml')) window.drawingPreviewSources.set(url, blob);
      return url;
    };
  });
  await openLinkedPagesFixture(page);
  const outbound = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== new URL(page.url()).origin || request.method() !== 'GET')) {
      outbound.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const existing = canvas(page).getByText('Review gate', { exact: true });
  const input = page.getByLabel('Choose files to import');
  expect(await input.getAttribute('accept')).toContain('.mm');
  const review = page.getByRole('dialog', { name: 'Open mind map' });
  const image = review.getByRole('img', { name: 'Page preview · Approval plan' });
  await input.setInputFiles({ name: 'Approval.mm', mimeType: 'application/xml', buffer: Buffer.from(approvalMindMap) });
  await expect(review.getByRole('status').filter({ hasText: '6 topics' })).toHaveText('6 topics · 2 cross-links · 2 folded away');
  await expect(image).toHaveAttribute('src', /^blob:/);
  const content = () => image.evaluate((node) => window.drawingPreviewSources.get(node.getAttribute('src')).text());
  await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
  expect(await content()).not.toContain('Protected topic');
  const preview = await image.getAttribute('src');
  await review.getByLabel('Preview all branches').check();
  await expect(image).not.toHaveAttribute('src', preview);
  await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
  expect(await content()).toContain('Protected topic');
  await review.getByText('Review topics and notes', { exact: true }).click();
  await expect(review.getByText(/前に 太字 後ろ & 終了。/)).toBeVisible();
  await review.getByText('Review topics and notes', { exact: true }).click();
  await review.getByText('Import notes', { exact: false }).click();
  await expect(review.getByText(/Protected topics keep their positions/)).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mm-review.png') });
  await button(review, 'Cancel').click();
  await expect(existing).toBeVisible();
  const drop = await page.evaluateHandle((xml) => {
    const data = new DataTransfer();
    data.items.add(new File([xml], 'Approval.MM', { type: 'application/xml' }));
    return data;
  }, approvalMindMap);
  await canvas(page).dispatchEvent('drop', { dataTransfer: drop });
  await drop.dispose();
  await expect(image).toHaveAttribute('src', /^blob:/);
  await button(review, 'Open as new drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(4);
  await expect(objects(page, 'edge')).toHaveCount(4);
  await expect(existing).toHaveCount(0);
  const parent = canvas(page).getByText('Sources', { exact: true });
  const archive = canvas(page).getByText('Archive méthode', { exact: true });
  await parent.click();
  await button(page, 'Expand branch (2)').click();
  await expect(archive).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(7);
  const save = async () => {
    const file = await download(page, 'Save editable file');
    const { entries } = await openDrawingFile(new File([file.bytes], file.name));
    return (entries[0].pages?.[0] ?? entries[0]).objects;
  };
  const first = await save();
  await archive.click();
  await page.keyboard.press('Shift+ArrowDown');
  await archive.dblclick();
  await button(page, 'Text style').click();
  const editor = page.getByRole('dialog', { name: 'Edit diagram label' });
  await editor.getByText('Topic notes', { exact: true }).click();
  await expect(editor.getByLabel('Note text')).toHaveValue(archiveNote);
  await editor.getByLabel('Note text').fill(archiveNote + '\n\nValidated locally.');
  await button(editor, 'Apply label').click();
  await parent.click();
  await button(page, 'Collapse branch').click();
  const updated = await save();
  const independent = (items) => items.find(({ label }) => label === 'Refer to review');
  const originalEdge = edgePath(independent(first), shapeMap(first));
  const movedEdge = edgePath(independent(updated), shapeMap(updated));
  expect(movedEdge[0][1]).toBeCloseTo(originalEdge[0][1] + 10);
  expect(movedEdge.at(-1)).toEqual(originalEdge.at(-1));
  expect(updated.find(({ label }) => label === 'Archive méthode').note).toContain('Validated locally.');
  await page.reload();
  await expect(archive).toHaveCount(0);
  await expect(objects(page, 'shape')).toHaveCount(4);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  await page.getByLabel('Expand and include folded branches').check();
  const editable = await download(page, 'Download editable file');
  expect(editable.bytes.toString()).toContain('Validated locally.');
  expect(editable.bytes.toString()).toContain('Refer to review');
  expect(editable.bytes.toString().match(/edge="1"[^>]*source="[^"]+"[^>]*target="[^"]+"/g)).toHaveLength(7);
  expect(outbound).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('mm-review.drawio'), editable.bytes);
});

test('recovers an invalid .mm file and previews the original fold state on a 320 px Chinese touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const review = page.getByRole('dialog', { name: '打开思维导图' });
    const [broken] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').tap()]);
    await broken.setFiles({ name: '损坏.mm', mimeType: 'application/xml', buffer: Buffer.from('<map>\n<node></map>') });
    await expect(review.getByRole('alert')).toContainText('第 2 行');
    await button(review, '取消').tap();
    await expect(button(page, '新建绘图')).toBeVisible();
    const [file] = await Promise.all([page.waitForEvent('filechooser'), button(page, '打开本地文件').tap()]);
    await file.setFiles({ name: '资料.MM', mimeType: 'application/xml', buffer: Buffer.from(approvalMindMap) });
    const confirm = button(review, '打开为新绘图');
    const all = review.getByLabel('预览全部分支');
    await expect(review.getByRole('status').filter({ hasText: '6 个主题' })).toHaveText('6 个主题 · 2 条交叉连线 · 2 个已折叠');
    await expect(confirm).toBeEnabled();
    for (const control of [confirm, all.locator('..'), button(review, '取消')]) {
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await all.tap();
    await expect(review.getByRole('img')).toHaveAttribute('src', /^blob:/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('mm-review-touch.png') });
    await confirm.tap();
    await expect(objects(page, 'shape')).toHaveCount(4);
    await expect(canvas(page).getByText('加密主题', { exact: true })).toHaveCount(0);
    await canvas(page).getByText('Sources', { exact: true }).tap();
    await button(page, '展开分支 (2)').tap();
    await expect(objects(page, 'shape')).toHaveCount(6);
    await expect(canvas(page).getByText('加密主题', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});
test('reviews an Xmind workbook by sheet and delivers editable page links and relationships', async ({ page }, testInfo) => {
  await openLinkedPagesFixture(page);
  const local = new URL(page.url()).origin, outbound = [];
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== local || request.method() !== 'GET')) {
      outbound.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const bytes = Buffer.from(await (await xmindArchive({
    json: xmindSheets(), xml: compatibilityXmind, metadata: { activeSheetId: 'handoff' }, comments: xmindReview,
  })).arrayBuffer());
  const input = page.getByLabel('Choose files to import');
  expect(await input.getAttribute('accept')).toContain('.xmind');
  const review = page.getByRole('dialog', { name: 'Open Xmind workbook' });
  const sheet = review.getByLabel('Preview page');
  const image = review.getByRole('img', { name: 'Page preview · 研究复核' });
  const firstSheet = { label: '1 / 2 · 研究复核' };
  await input.setInputFiles({ name: 'Research.xmind', mimeType: 'application/zip', buffer: bytes });
  await expect(review.getByText(/Review comments stay in the original Xmind file/)).toBeVisible();
  await expect(review).not.toContainText('Private feedback');
  await expect(sheet.locator('option:checked')).toHaveText('2 / 2 · Entrega');
  await expect(review.getByRole('img', { name: 'Page preview · Entrega' })).toHaveAttribute('src', /^blob:/);
  await sheet.selectOption(firstSheet);
  await expect(review.getByRole('status').filter({ hasText: '6 topics' })).toHaveText('6 topics · 1 cross-link · 1 folded away');
  await expect(image).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
  const foldedPreview = await image.getAttribute('src');
  await review.getByLabel('Preview all branches').check();
  await expect(image).not.toHaveAttribute('src', foldedPreview);
  await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
  await review.getByText('Review topics and notes', { exact: true }).click();
  await expect(review.getByText(/First span\.\s+Résumé\./)).toBeVisible();
  await expect(review.getByText('Side note', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('xmind-review.png') });
  await button(review, 'Cancel').click();
  await expect(canvas(page).getByText('Review gate', { exact: true })).toBeVisible();

  const drop = await page.evaluateHandle((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(data)], 'Research.XMIND', { type: 'application/zip' }));
    return transfer;
  }, [...bytes]);
  await canvas(page).dispatchEvent('drop', { dataTransfer: drop });
  await drop.dispose();
  await sheet.selectOption(firstSheet);
  await button(review, 'Open as new drawing').click();
  const topic = (label) => canvas(page).getByText(label, { exact: true });
  await expect(objects(page, 'shape')).toHaveCount(5);
  await expect(topic('Evidence données')).toHaveCount(0);
  await expect(topic('Reference')).toBeVisible();
  await topic('Sources').click();
  await button(page, 'Expand branch (1)').click();
  await expect(objects(page, 'shape')).toHaveCount(6);
  await expect(objects(page, 'edge')).toHaveCount(5);
  await topic('Evidence données').dblclick();
  await button(page, 'Text style').click();
  const editor = page.getByRole('dialog', { name: 'Edit diagram label' });
  await editor.getByText('Topic notes', { exact: true }).click();
  await expect(editor.getByLabel('Note text')).toHaveValue('Original evidence.');
  await editor.getByLabel('Note text').fill('Reviewed in Strata.');
  await button(editor, 'Apply label').click();
  await topic('Review step').click();
  await button(page, 'Open linked page Entrega').click();
  await expect(topic('Publish 결과')).toBeVisible();
  await button(page, 'Back to page 研究复核').click();
  const native = await download(page, 'Save editable file');
  const { entries: [project] } = await openDrawingFile(new File([native.bytes], native.name));
  expect(project.pages.map(({ name }) => name)).toEqual(['研究复核', 'Entrega']);
  expect(project.activePageId).toBe(project.pages[0].id);
  const items = project.pages[0].objects;
  const evidence = items.find(({ label }) => label === 'Evidence données');
  const step = items.find(({ label }) => label === 'Review step');
  const relationship = items.find(({ label }) => label === 'Supporting check');
  expect(evidence.note).toBe('Reviewed in Strata.');
  expect(step.targetPageId).toBe(project.pages[1].id);
  expect([relationship.from.port.id, relationship.to.port.id]).toEqual([evidence.id, step.id]);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const editable = await download(page, 'Download editable file');
  const xml = editable.bytes.toString();
  expect(xml.match(/<diagram /g)).toHaveLength(2);
  expect(xml).toContain('Reviewed in Strata.');
  expect(xml).toContain('Supporting check');
  expect(xml).toContain('link="data:page/id,' + project.pages[1].id + '"');
  expect(xml).toContain('source="s' + evidence.id + '" target="s' + step.id + '"');
  expect(outbound).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('xmind-workbook.drawio'), editable.bytes);
});

test('opens XML-only Xmind workbooks after a damaged file on a 320 px Chinese touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const review = page.getByRole('dialog', { name: '打开 Xmind 脑图' });
    const bad = await xmindArchive({ json: '{bad', xml: legacyXmind });
    const [broken] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').tap()]);
    await broken.setFiles({ name: '损坏.xmind', mimeType: 'application/zip', buffer: Buffer.from(await bad.arrayBuffer()) });
    await expect(review.getByRole('alert')).toContainText('脑图的 JSON 内容有误');
    await button(review, '取消').tap();
    await expect(button(page, '新建绘图')).toBeVisible();
    const legacy = await xmindArchive({ xml: legacyXmind, comments: xmindReview });
    const [good] = await Promise.all([page.waitForEvent('filechooser'), button(page, '打开本地文件').tap()]);
    await good.setFiles({ name: '旧版.XMIND', mimeType: 'application/zip', buffer: Buffer.from(await legacy.arrayBuffer()) });
    const confirm = button(review, '打开为新绘图');
    const all = review.getByLabel('预览全部分支');
    await expect(review.getByText(/审阅意见会保留在原始 Xmind 文件中/)).toBeVisible();
    await expect(review).not.toContainText('Sample Reviewer');
    await expect(review.getByRole('status').filter({ hasText: '5 个主题' })).toHaveText('5 个主题 · 1 条交叉连线 · 1 个已折叠');
    await expect(confirm).toBeEnabled();
    for (const control of [confirm, all.locator('..'), button(review, '取消')]) {
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await review.getByText('查看提纲和备注', { exact: true }).tap();
    await expect(review.getByText('Keep evidence & provenance.', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('xmind-touch.png') });
    await confirm.tap();
    const topic = (label) => canvas(page).getByText(label, { exact: true });
    await expect(objects(page, 'shape')).toHaveCount(4);
    await expect(topic('日付')).toHaveCount(0);
    await topic('原始记录').tap();
    await button(page, '展开分支 (1)').tap();
    await expect(topic('日付')).toBeVisible();
    await expect(objects(page, 'edge')).toHaveCount(4);
  } finally { await context.close(); }
});

test('opens OPML by chooser and drop and preserves edits, completion and folded branches in editable downloads', async ({ page, browser }, testInfo) => {
  await openLinkedPagesFixture(page);
  await button(page, 'Export').click();
  const exportDialog = page.getByRole('dialog', { name: 'Export drawing' });
  await expect(button(exportDialog, 'OPML')).toHaveCount(0);
  await button(exportDialog, 'Close').click();
  const origin = new URL(page.url()).origin, outside = [];
  await page.route('**/*', (route) => {
    const request = route.request(), target = new URL(request.url());
    if (/^https?:$/.test(target.protocol) && (target.origin !== origin || request.method() !== 'GET')) {
      outside.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const input = page.getByLabel('Choose files to import');
  expect(await input.getAttribute('accept')).toContain('.opml');
  const review = page.getByRole('dialog', { name: 'Open OPML outline' });
  await input.setInputFiles({ name: 'Review.OPML', mimeType: 'text/x-opml', buffer: Buffer.from(opmlReview) });
  await expect(review.getByRole('status').filter({ hasText: '6 topics' })).toHaveText('6 topics · 1 folded away');
  await review.getByText('Review topics and notes', { exact: true }).click();
  await expect(review.getByText('☑ Sign-off', { exact: true })).toBeVisible();
  await expect(review.getByText(/Original & next <label>\s+Deuxième ligne/)).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('opml-review.png') });
  await button(review, 'Cancel').click();
  await expect(canvas(page).getByText('Review gate', { exact: true })).toBeVisible();

  const drop = await page.evaluateHandle((xml) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([xml], 'Review.opml', { type: 'text/x-opml' }));
    return transfer;
  }, opmlReview);
  await canvas(page).dispatchEvent('drop', { dataTransfer: drop });
  await drop.dispose();
  await button(review, 'Open as new drawing').click();
  const topic = (name) => canvas(page).getByText(name, { exact: true });
  await expect(objects(page, 'shape')).toHaveCount(5);
  await expect(topic('原本')).toHaveCount(0);
  await topic('Sources').dblclick();
  await button(page, 'Text style').click();
  const label = page.getByRole('dialog', { name: 'Edit diagram label' });
  await label.getByText('Topic notes', { exact: true }).click();
  await expect(label.getByLabel('Note text')).toHaveValue(opmlSourceNote);
  await label.getByLabel('Note text').fill(opmlSourceNote + 'Reviewed locally.');
  await label.getByLabel('Mark topic complete').check();
  await button(label, 'Apply label').click();
  await expect(topic('☑ Sources')).toBeVisible();
  await button(page, 'Undo drawing').click();
  await expect(topic('Sources')).toBeVisible();
  await button(page, 'Redo drawing').click();
  await expect(topic('☑ Sources')).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(topic('☑ Sources')).toBeVisible();
  await expect(topic('原本')).toHaveCount(0);
  const native = await download(page, 'Save editable file');
  const { entries: [drawing] } = await openDrawingFile(new File([native.bytes], native.name));
  const saved = drawing.pages[0].objects.find(({ label }) => label === 'Sources');
  expect(saved.note).toBe(opmlSourceNote + 'Reviewed locally.');
  expect(saved.completed).toBe(true);
  expect(saved.folded).toBe(true);
  await button(page, 'Export').click();
  await button(exportDialog, 'OPML').click();
  const delivery = await download(page, 'Download editable file');
  expect(delivery.name).toMatch(/\.opml$/);
  const xml = delivery.bytes.toString('utf8');
  expect(xml).toContain('text="Sources" _complete="true"');
  expect(xml).toContain('Reviewed locally.');
  expect(xml).toContain('text="原本"');
  expect(xml).not.toContain('<strong>');
  expect(outside).toEqual([]);

  const context = await browser.newContext();
  try {
    const reopened = await context.newPage();
    await reopened.goto(new URL('?lang=en&tool=diagram', page.url()).href);
    await reopened.getByLabel('Choose a drawing, template or library file').setInputFiles({
      name: delivery.name, mimeType: 'text/x-opml', buffer: delivery.bytes,
    });
    const secondPreview = reopened.getByRole('dialog', { name: 'Open OPML outline' });
    await expect(secondPreview.getByRole('status').filter({ hasText: '6 topics' })).toHaveText('6 topics · 1 folded away');
    await button(secondPreview, 'Open as new drawing').click();
    await expect(canvas(reopened).getByText('☑ Sources', { exact: true })).toBeVisible();
    await expect(objects(reopened, 'shape')).toHaveCount(5);
  } finally {
    await context.close();
  }
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('reviewed-outline.opml'), delivery.bytes);
});

test('finds and opens one branch from a large OPML file on a 320 px Chinese touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    const review = page.getByRole('dialog', { name: '打开 OPML 提纲' });
    const [first] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').tap()]);
    await first.setFiles({ name: '损坏.OPML', mimeType: 'text/x-opml', buffer: Buffer.from('<opml version="2.0"><body>\n<outline/></body></opml>') });
    await expect(review.getByRole('alert')).toContainText('第 2 行');
    await button(review, '取消').tap();
    await expect(button(page, '新建绘图')).toBeVisible();
    const [retry] = await Promise.all([page.waitForEvent('filechooser'), button(page, '打开本地文件').tap()]);
    await retry.setFiles({ name: '全量提纲.opml', mimeType: 'text/x-opml', buffer: Buffer.from(largeOpml()) });
    const branches = review.getByRole('region', { name: '选择提纲分支' });
    await expect(branches.getByText(/16,882 个主题/)).toBeVisible();
    const select = branches.getByLabel('要打开的分支');
    await expect(select.locator('option')).toHaveCount(25);
    expect((await select.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await button(branches, '下一组').tap();
    await expect(select.locator('option').nth(1)).toHaveText('Item 25 · 1 个主题');
    await branches.getByLabel('搜索分支').fill('Workshop review');
    await expect(select.locator('option')).toHaveCount(2);
    await select.selectOption({ label: 'Workshop review · 3 个主题' });
    const confirm = button(review, '打开为新绘图');
    await expect(confirm).toBeEnabled();
    expect((await confirm.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(review.getByRole('img')).toHaveAttribute('src', /^blob:/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('opml-large-touch.png') });
    await confirm.tap();
    await expect(objects(page, 'shape')).toHaveCount(3);
    await expect(canvas(page).getByText('现场核对', { exact: true })).toBeVisible();
    await expect(canvas(page).getByText('Project inventory', { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

for (const shape of ['record', 'Mrecord']) test('opens a dropped Graphviz drawing and keeps ' + shape + ' attachments in editable downloads', async ({ page }, testInfo) => {
  await openLinkedPagesFixture(page);
  const origin = new URL(page.url()).origin, outside = [];
  const started = [], closed = [];
  page.on('worker', (worker) => {
    if (!/^graphviz\.worker(?:-|\.)/.test(new URL(worker.url()).pathname.split('/').at(-1))) return;
    started.push(worker);
    worker.on('close', () => closed.push(worker));
  });
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) {
      outside.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const chooser = page.getByLabel('Choose files to import');
  expect(await chooser.getAttribute('accept')).toContain('.dot,.gv');
  const review = page.getByRole('dialog', { name: 'Open Graphviz drawing' });
  const source = workflowDot.replace('shape=record', 'shape=' + shape)
    .replace('shape=Mdiamond', 'shape=Mdiamond URL="https://example.invalid/diagram"')
    .replace('rankdir=LR', 'rankdir=LR\n  intake -> outcome [color=transparent]');
  await chooser.setInputFiles({ name: 'Approval.GV', mimeType: 'text/vnd.graphviz', buffer: Buffer.from(source) });
  await expect(review.getByText('3 nodes · 4 connectors · 3 groups', { exact: true })).toBeVisible();
  await expect(review.getByRole('img', { name: 'Page preview · Approval' })).toBeVisible();
  await review.getByText('Import notes', { exact: false }).click();
  await expect(review.getByText(/External images, web links and custom resources/)).toBeVisible();
  await expect.poll(() => closed.length).toBe(1);
  expect(started.length).toBe(1);
  await button(review, 'Cancel').click();
  await expect(canvas(page).getByText('Review gate', { exact: true })).toBeVisible();

  const data = await page.evaluateHandle((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], 'Approval.dot', { type: 'text/vnd.graphviz' }));
    return transfer;
  }, source);
  await canvas(page).dispatchEvent('drop', { dataTransfer: data });
  await data.dispose();
  await button(review, 'Open as new drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  await expect(canvas(page).getByText('مراجعة', { exact: true })).toHaveAttribute('direction', 'rtl');
  await button(page, 'Select and move').click();
  await canvas(page).getByText('مراجعة', { exact: true }).dblclick();
  const label = page.locator('.diagram-inline-text');
  await label.getByLabel('Label text').fill('Verified');
  await button(label, 'Apply label').click();
  await expect(canvas(page).getByText('Verified', { exact: true })).toBeVisible();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(canvas(page).getByText('Verified', { exact: true })).toBeVisible();
  const native = await download(page, 'Save editable file');
  const { entries: [drawing] } = await openDrawingFile(new File([native.bytes], native.name));
  const items = Object.fromEntries(drawing.pages[0].objects.filter((item) => item.label).map((item) => [item.label, item]));
  expect(items['Validé'].from.port.id).toBe(items.Aprobado.id);
  expect(items['Validé'].to.port.id).toBe(items['Verified'].id);
  expect(items['重试'].to.port.id).toBe(items['待审'].id);
  expect(items['再核对'].to.port.id).toBe(items['再核对'].from.port.id);
  await button(page, 'Export').click();
  const delivery = page.getByRole('dialog', { name: 'Export drawing' });
  await button(delivery, 'draw.io').click();
  const exported = await download(page, 'Download editable file');
  expect(exported.name).toMatch(/\.drawio$/);
  const xml = exported.bytes.toString('utf8');
  const record = xml.match(/<mxCell\b[^>]*\bvalue="Aprobado"[^>]*>/)?.[0];
  const attached = xml.match(/<mxCell\b[^>]*\bvalue="Validé"[^>]*>/)?.[0];
  expect(attached).toContain('source="' + record.match(/\bid="([^"]+)"/)[1] + '"');
  expect(attached).toMatch(/\btarget="[^"]+"/);
  await expect.poll(() => closed.length).toBe(2);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('graphviz-record.drawio'), exported.bytes);
});

test('edits a Graphviz caption without showing its invisible line on the canvas or after reopening', async ({ page }) => {
  await open(page);
  const source = 'digraph { rankdir=LR; ranksep=3; Left -> Right [color=transparent, label="Pending"] }';
  await importFile(page, 'Labels.dot', source, 'text/vnd.graphviz');
  const review = page.getByRole('dialog', { name: 'Open Graphviz drawing' });
  await button(review, 'Open as new drawing').click();
  const connector = objects(page, 'edge');
  await expect(connector.locator('text')).toHaveText('Pending');
  await expect(connector.locator('path')).toHaveCount(0);
  await connector.getByText('Pending', { exact: true }).dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('Approved');
  await button(editor, 'Apply label').click();
  await expect(connector.locator('text')).toHaveText('Approved');
  const saved = await download(page, 'Save editable file');
  await button(page, 'Close diagram').click();
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await expect(connector.locator('text')).toHaveText('Approved');
  await expect(connector.locator('path')).toHaveCount(0);
});

test('keeps Graphviz endpoint labels attached through movement, editing and export', async ({ page }, testInfo) => {
  await open(page);
  const source = 'digraph { rankdir=LR; ranksep=2; node [shape=box]; ' +
    'Team -> Member [label="has", taillabel="1", headlabel="many", labeldistance=3]; }';
  await importFile(page, 'Membership.dot', source, 'text/vnd.graphviz');
  const review = page.getByRole('dialog', { name: 'Open Graphviz drawing' });
  await button(review, 'Open as new drawing').click();
  const connector = objects(page, 'edge');
  await expect(connector).toHaveCount(1);
  const labels = connector.locator('text');
  const original = ['1', 'has', 'many'], edited = ['1', 'lists', 'many'];
  await expect(labels).toHaveText(original);
  const coordinates = () => canvas(page).locator('[data-figure-id] text').evaluateAll((items) =>
    Object.fromEntries(items.map((item) => [item.textContent, [Number(item.getAttribute('x')), Number(item.getAttribute('y'))]])));
  const initial = await coordinates();
  expect(initial['1'][0]).toBeLessThan(initial.has[0]);
  expect(initial.many[0]).toBeGreaterThan(initial.has[0]);

  await button(page, 'Select and move').click();
  const [x, y] = initial.Member;
  await stroke(page, [[x, y], [x + 40, y + 32]]);
  const moved = await coordinates();
  expect(moved.Team).toEqual(initial.Team);
  expect(moved['1']).toEqual(initial['1']);
  for (const axis of [0, 1]) {
    const delta = moved.Member[axis] - initial.Member[axis];
    expect(delta).toBeGreaterThan(10);
    expect(moved.many[axis] - initial.many[axis]).toBeCloseTo(delta, 3);
    expect(moved.has[axis] - initial.has[axis]).toBeCloseTo(delta / 2, 3);
  }

  await connector.getByText('many', { exact: true }).dblclick();
  const editor = page.locator('.diagram-inline-text');
  const caption = editor.getByLabel('Label text');
  await expect(caption).toHaveValue(original.join('\n'));
  await caption.fill(edited.join('\n'));
  await button(editor, 'Apply label').click();
  await expect(labels).toHaveText(edited);
  await button(page, 'Undo drawing').click();
  await expect(labels).toHaveText(original);
  expect(await coordinates()).toEqual(moved);
  await button(page, 'Redo drawing').click();
  await expect(labels).toHaveText(edited);

  const saved = await download(page, 'Save editable file');
  const { entries: [drawing] } = await openDrawingFile(new File([saved.bytes], saved.name));
  const items = drawing.pages[0].objects;
  const edge = items.find(({ kind }) => kind === 'edge');
  expect(edge.label).toBe(edited.join('\n'));
  expect(edge.from.port.id).toBe(items.find(({ label }) => label === 'Team').id);
  expect(edge.to.port.id).toBe(items.find(({ label }) => label === 'Member').id);
  expect(edge.labelAnchors).toMatchObject([{ end: 'from' }, { end: 'center' }, { end: 'to' }]);
  await button(page, 'Close diagram').click();
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await expect(labels).toHaveText(edited);
  const reopened = await coordinates();
  expect(reopened['1']).toEqual(moved['1']);
  expect(reopened.lists).toEqual(moved.has);
  expect(reopened.many).toEqual(moved.many);

  const delivery = page.getByRole('dialog', { name: 'Export drawing' });
  await button(page, 'Export').click();
  await button(delivery, 'SVG').click();
  const svg = await download(page, 'Download figure');
  const text = await page.evaluate((source) => {
    const document = new DOMParser().parseFromString(source, 'image/svg+xml');
    return [...document.querySelectorAll('text')].map((item) =>
      [item.textContent, Number(item.getAttribute('x')), Number(item.getAttribute('y'))]);
  }, svg.bytes.toString());
  for (const value of edited) {
    const [left, top] = reopened[value];
    expect(text).toContainEqual([value, expect.closeTo(left, 2), expect.closeTo(top, 2)]);
  }
  await button(page, 'Export').click();
  await button(delivery, 'GraphML').click();
  const graph = await download(page, 'Download editable file');
  const imported = planGraphmlDrawing(graph.bytes.toString());
  expect(imported.issue).toBeUndefined();
  const restored = imported.objects.find(({ kind }) => kind === 'edge');
  expect(restored.label).toBe(edge.label);
  expect(restored.labelAnchors).toEqual(edge.labelAnchors.map(({ end, offset }) => ({
    end, offset: offset.map((value) => expect.closeTo(value, 1)),
  })));
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(testInfo.outputPath('graphviz-membership.svg'), svg.bytes);
    await writeFile(testInfo.outputPath('graphviz-membership.graphml'), graph.bytes);
  }
});

test('recovers from a DOT line error and inserts an editable graph by touch with one undo', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await dialog.getByRole('textbox').fill('\n```dot\n' + malformedDot + '\n```');
    const input = dialog.getByLabel('Graphviz DOT 源码');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 4 行 · 无法读取 DOT 图稿/);
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('  input -> -> review;');
    await input.fill('```dot\n' + workflowDot + '\n```');
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'Graphviz 预览' });
    await expect(preview.getByRole('status')).toHaveText('3 个节点 · 4 条连线 · 3 个分组');
    await expect(preview).toBeFocused();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('graphviz-touch.png') });
    await button(dialog, '插入图稿').tap();
    await expect(objects(page, 'edge')).toHaveCount(4);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('opens D2 tables locally, moves one table and saves exact editable field connections', async ({ page }, testInfo) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, outside = [];
  let wasmStarts = 0, wasmStops = 0;
  page.on('worker', (worker) => {
    if (!/^d2\.worker(?:-|\.)/.test(new URL(worker.url()).pathname.split('/').at(-1))) return;
    wasmStarts++;
    worker.once('close', () => wasmStops++);
  });
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) {
      outside.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const chooser = page.getByLabel('Choose a local file');
  expect((await chooser.getAttribute('accept')).split(',')).toContain('.d2');
  const source = ledgerD2.replace('ledger: Ledger {', 'ledger: Ledger {\n  link: https://example.invalid/schema\n  icon: https://example.invalid/schema.svg');
  await chooser.setInputFiles({ name: 'Ledger.D2', mimeType: 'text/plain', buffer: Buffer.from(source) });
  const preview = page.getByRole('dialog', { name: 'Open D2 drawing' });
  await expect(preview.getByText('2 tables · 5 fields · 2 connectors', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(preview.getByRole('img', { name: 'Page preview · Ledger' })).toBeVisible();
  await preview.getByText('Import notes', { exact: false }).click();
  await expect(preview.getByText(/External images or links/)).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('d2-file-preview.png') });
  await button(preview, 'Open as new drawing').click();
  await expect(canvas(page).getByText('Invoices', { exact: true })).toBeVisible();

  async function project() {
    const archive = await download(page, 'Save editable file');
    const { entries: [entry] } = await openDrawingFile(new File([archive.bytes], archive.name));
    return entry.pages[0].objects;
  }
  const before = await project();
  const edge = before.find(({ label }) => label === 'Reviewed by');
  const table = before.find(({ label }) => label === 'Invoices');
  const external = before.find(({ label }) => label === 'Reviewers');
  const initial = edgePath(edge, shapeMap(before));
  const ledgerFrame = before.find(({ label }) => label === 'Ledger');
  const order = await canvas(page).locator('g[data-figure-id]').evaluateAll((items) => items.map((item) => Number(item.dataset.figureId)));
  expect(order.indexOf(ledgerFrame.id)).toBeLessThan(order.indexOf(edge.id));

  await canvas(page).getByText(/reviewer_id/).dblclick();
  const edit = page.locator('.diagram-inline-text');
  await edit.getByLabel('Label text').fill('review_user  ·  int  ·  [FK]');
  await button(edit, 'Apply label').click();
  await expect(canvas(page).getByText(/review_user/)).toBeVisible();
  const location = await canvas(page).getByText('Invoices', { exact: true }).boundingBox();
  expect(location).toBeTruthy();
  const mouse = [location.x + location.width / 2, location.y + location.height / 2];
  await page.mouse.move(...mouse);
  await page.mouse.down();
  await page.mouse.move(mouse[0] + 34, mouse[1] + 24, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(canvas(page).getByText(/review_user/)).toBeVisible();

  const after = await project();
  const moved = after.find(({ id }) => id === table.id);
  const kept = after.find(({ id }) => id === external.id);
  expect(Math.hypot(moved.x - table.x, moved.y - table.y)).toBeGreaterThan(8);
  expect([kept.x, kept.y]).toEqual([external.x, external.y]);
  const bound = after.find(({ id }) => id === edge.id);
  const current = edgePath(bound, shapeMap(after));
  expect(bound.from.port.id).toBe(edge.from.port.id);
  expect(bound.to.port.id).toBe(edge.to.port.id);
  expect(after.find(({ id }) => id === bound.from.port.id).label).toBe('review_user  ·  int  ·  [FK]');
  expect(current.at(-1)).toEqual(initial.at(-1));
  expect(current[0][0] - initial[0][0]).toBeCloseTo(moved.x - table.x, 5);
  expect(current[0][1] - initial[0][1]).toBeCloseTo(moved.y - table.y, 5);

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const file = await download(page, 'Download editable file');
  const endpoint = await page.evaluate((xml) => {
    const cells = [...new DOMParser().parseFromString(xml, 'text/xml').querySelectorAll('mxCell')];
    const line = cells.find((cell) => cell.getAttribute('value') === 'Reviewed by');
    const value = (attribute) => cells.find((cell) => cell.getAttribute('id') === line?.getAttribute(attribute))?.getAttribute('value');
    return [value('source'), value('target')];
  }, file.bytes.toString('utf-8'));
  expect(endpoint).toEqual(['review_user  ·  int  ·  [FK]', 'id  ·  int  ·  [PK]']);
  expect([wasmStarts, wasmStops]).toEqual([1, 1]);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath('d2-fields.drawio'), file.bytes);
});

test('reviews a dropped multi-page D2 source without replacing the current drawing on cancel', async ({ page }) => {
  await openLinkedPagesFixture(page);
  const drop = await page.evaluateHandle((source) => {
    const data = new DataTransfer();
    data.items.add(new File([source], 'Audited schema.d2', { type: 'text/plain' }));
    return data;
  }, layeredLedgerD2);
  await canvas(page).dispatchEvent('drop', { dataTransfer: drop });
  const dialog = page.getByRole('dialog', { name: 'Open D2 drawing' });
  const choices = dialog.getByLabel('Preview page');
  await expect(choices.locator('option')).toHaveText(['1 / 2 · Audited schema', '2 / 2 · Evidence'], { timeout: 15_000 });
  await choices.selectOption({ label: '2 / 2 · Evidence' });
  await expect(dialog.getByRole('img', { name: 'Page preview · Evidence' })).toBeVisible();
  await button(dialog, 'Cancel').click();
  await expect(canvas(page).getByText('Review gate', { exact: true })).toBeVisible();

  await canvas(page).dispatchEvent('drop', { dataTransfer: drop });
  await drop.dispose();
  await choices.selectOption({ label: '2 / 2 · Evidence' });
  await button(dialog, 'Open as new drawing').click();
  await expect(canvas(page).getByText('审核', { exact: true })).toBeVisible();
  const saved = await download(page, 'Save editable file');
  const { entries: [project] } = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(project.pages.map(({ name }) => name)).toEqual(['Audited schema', 'Evidence']);
  expect(project.activePageId).toBe(project.pages[1].id);
});

test('repairs a fenced D2 error on a narrow Chinese touch screen and undoes the insertion', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await dialog.getByRole('textbox').fill('\n```d2\n' + invalidD2 + '\n```');
    const input = dialog.getByLabel('D2 源码');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 4 行 · D2 源码有误/, { timeout: 15_000 });
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('  shape: shape-does-not-exist');
    await input.fill(ledgerD2);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'D2 预览' });
    await expect(preview.getByRole('status')).toHaveText('2 张表 · 5 个字段 · 2 条连线', { timeout: 15_000 });
    await expect(preview).toBeFocused();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('d2-touch.png') });
    await button(dialog, '插入图稿').tap();
    await expect(objects(page, 'edge')).toHaveCount(2);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});

test('opens a D2 sequence, moves its participant and reopens both native file formats', async ({ page }, proof) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, outside = [];
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) {
      outside.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Chronology.d2', mimeType: 'text/plain', buffer: Buffer.from(sequenceD2),
  });
  const review = page.getByRole('dialog', { name: 'Open D2 drawing' });
  await expect(review.getByRole('img', { name: 'Page preview · Chronology' })).toBeVisible({ timeout: 15_000 });
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('d2-sequence-review.png') });
  await button(review, 'Open as new drawing').click();
  await expect(canvas(page).getByText('读数台', { exact: true })).toBeVisible();

  async function saved() {
    const file = await download(page, 'Save editable file');
    const { entries: [entry] } = await openDrawingFile(new File([file.bytes], file.name));
    return { file, items: projectPages(entry)[0].objects };
  }

  const first = await saved();
  const shape = first.items.find(({ label }) => label === '读数台');
  const request = first.items.find(({ label }) => label === '打开记录');
  const loop = first.items.find(({ label }) => label === 'Sync locally');
  const firstMap = shapeMap(first.items);
  expect(edgePath(request, firstMap).map(([, y]) => y)).toEqual([246, 246]);
  expect(edgePath(loop, firstMap).map(([, y]) => y)).toEqual([763, 763, 808, 808]);
  await canvas(page).getByText('审核台', { exact: true }).click();
  await button(page, 'Ungroup').click();
  await page.keyboard.press('Escape');
  await canvas(page).getByText('读数台', { exact: true }).click();
  await expect(page.getByText(/^1 group selected/)).toBeVisible();
  const rect = await canvas(page).getByText('读数台', { exact: true }).boundingBox();
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 31, y + 17, { steps: 9 });
  await page.mouse.up();

  const moved = await saved();
  const newShape = moved.items.find(({ id }) => id === shape.id);
  const dx = newShape.x - shape.x, dy = newShape.y - shape.y;
  expect(Math.hypot(dx, dy)).toBeGreaterThan(12);
  const nextMap = shapeMap(moved.items);
  const movedMessage = moved.items.find(({ id }) => id === request.id);
  const movedLoop = moved.items.find(({ id }) => id === loop.id);
  expect(movedMessage.to.port).toEqual(request.to.port);
  const changed = edgePath(movedMessage, nextMap);
  const stable = edgePath(request, firstMap);
  expect(changed[0]).toEqual(stable[0]);
  expect(changed[1][0] - stable[1][0]).toBeCloseTo(dx, 5);
  expect(changed[1][1] - stable[1][1]).toBeCloseTo(dy, 5);
  for (const [index, [oldX, oldY]] of edgePath(loop, firstMap).entries()) {
    expect(edgePath(movedLoop, nextMap)[index][0] - oldX).toBeCloseTo(dx, 5);
    expect(edgePath(movedLoop, nextMap)[index][1] - oldY).toBeCloseTo(dy, 5);
  }
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: moved.file.name, buffer: moved.file.bytes, mimeType: 'application/zip',
  });
  await expect(canvas(page).getByText('Sync locally', { exact: true })).toBeVisible();

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const file = await download(page, 'Download editable file');
  const result = await readDrawioFile(new File([file.bytes], 'Chronology.drawio'), null, AbortSignal.timeout(10000), {
    drawing: 'Drawing', page: 'Page', layer: 'Drawing', imported: 'Imported',
  });
  expect(result.issue).toBeUndefined();
  const received = projectPages(result.project)[0].objects;
  const receivedMap = shapeMap(received);
  for (const message of moved.items.filter(({ kind }) => kind === 'edge')) {
    const native = received.find(({ kind, label }) => kind === 'edge' && label === message.label);
    expect(native.from.port && native.to.port).toBeTruthy();
    const planned = edgePath(message, nextMap), delivered = edgePath(native, receivedMap);
    expect(delivered).toHaveLength(planned.length);
    for (const [index, point] of delivered.entries()) {
      for (const axis of [0,1]) {
        expect(point[axis] - delivered[0][axis]).toBeCloseTo(planned[index][axis] - planned[0][axis], 2);
      }
    }
  }

  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const { parts: [xml] } = await presentationParts(slide.bytes, ['ppt/slides/slide1.xml']);
  expect(xml.match(/<p:cxnSp>/g)).toHaveLength(4);
  expect(xml.match(/<a:(?:st|end)Cxn id=/g)).toHaveLength(8);
  expect(xml).toContain('Sync locally');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('chronology.strata-diagram'), moved.file.bytes);
    await writeFile(proof.outputPath('chronology.drawio'), file.bytes);
    await writeFile(proof.outputPath('chronology.pptx'), slide.bytes);
    await page.screenshot({ path: proof.outputPath('d2-sequence-restored.png') });
  }
  expect(outside).toEqual([]);
});

test('inserts a pasted D2 sequence on the first touch and undoes it at 320 pixels', async ({ browser, baseURL }, proof) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await dialog.getByRole('textbox').fill(sequenceD2);
    await expect(dialog.getByLabel('D2 源码')).toBeVisible();
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'D2 预览' });
    await expect(preview.getByRole('img')).toBeVisible({ timeout: 15_000 });
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    const apply = button(dialog, '插入图稿');
    await apply.scrollIntoViewIfNeeded();
    const point = await apply.evaluate((node) => {
      const rect = node.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, height: rect.height, firstTap: document.elementFromPoint(x, y)?.closest('button') === node };
    });
    expect(point.height).toBeGreaterThanOrEqual(44);
    expect(point.firstTap).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: proof.outputPath('d2-sequence-touch.png') });
    await page.touchscreen.tap(point.x, point.y);
    await expect(objects(page, 'edge')).toHaveCount(5);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('opens a Mermaid ER drawing, moves an entity and delivers exact relationship markers', async ({ page }, testInfo) => {
  await open(page);
  const origin = new URL(page.url()).origin, outside = [];
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) {
      outside.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const dataTransfer = await page.evaluateHandle((source) => {
    const data = new DataTransfer();
    data.items.add(new File([source], 'Invoice model.mmd', { type: 'text/plain' }));
    return data;
  }, invoiceEr);
  await canvas(page).dispatchEvent('drop', { dataTransfer });
  await dataTransfer.dispose();
  const dialog = page.getByRole('dialog', { name: 'Build from text' });
  await expect(dialog.getByText('Invoice model.mmd', { exact: true })).toBeVisible();
  await button(dialog, 'Review and preview').click();
  const preview = dialog.getByRole('region', { name: 'ER diagram preview' });
  await expect(preview.getByRole('status')).toHaveText('3 entities · 7 fields · 2 relationships');
  await expect(preview.getByRole('img', { name: 'Mermaid ER diagram' })).toBeVisible();
  await expect(objects(page, 'shape')).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('er-review.png') });
  await button(dialog, 'Insert ER diagram').click();
  await expect(objects(page, 'edge')).toHaveCount(2);

  async function project() {
    const archive = await download(page, 'Save editable file');
    return (await openDrawingFile(new File([archive.bytes], archive.name))).entries[0].objects;
  }
  const before = await project();
  const invoice = before.find(({ label }) => label === '发票 Invoice');
  const links = before.filter(({ kind }) => kind === 'edge');
  expect(links.map(({ startMarker, endMarker, strokeStyle }) => [startMarker, endMarker, strokeStyle])).toEqual([
    ['er-exact-one', 'er-zero-many', 'solid'], ['er-zero-one', 'er-one-many', 'dash'],
  ]);
  expect(links.map(({ to }) => to.port.id)).toEqual([invoice.id, invoice.id]);
  const beforeRoute = edgePath(links[0], shapeMap(before));

  await canvas(page).getByText(/reviewer_id/).dblclick();
  await button(page, 'Text style').click();
  const editor = page.getByRole('dialog', { name: 'Edit diagram label' });
  await editor.getByText('Shape notes', { exact: true }).click();
  await expect(editor.getByLabel('Note text')).toHaveValue('optionnel');
  await editor.getByLabel('Label text').fill('review_user · int · [FK]');
  await button(editor, 'Apply label').click();
  const headline = await canvas(page).getByText('发票 Invoice', { exact: true }).boundingBox();
  const [x, y] = [headline.x + headline.width / 2, headline.y + headline.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 52, y + 25, { steps: 9 });
  await page.mouse.up();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(canvas(page).getByText(/review_user/)).toBeVisible();

  const after = await project();
  const moved = after.find(({ id }) => id === invoice.id);
  const installed = after.find(({ id }) => id === links[0].id);
  const line = edgePath(installed, shapeMap(after));
  expect(Math.hypot(moved.x - invoice.x, moved.y - invoice.y)).toBeGreaterThan(12);
  expect(installed.to.port).toEqual(links[0].to.port);
  expect(installed.startMarker).toBe('er-exact-one');
  expect(installed.endMarker).toBe('er-zero-many');
  expect(line[0]).toEqual(beforeRoute[0]);
  expect(line.at(-1)[0] - beforeRoute.at(-1)[0]).toBeCloseTo(moved.x - invoice.x, 5);
  expect(line.at(-1)[1] - beforeRoute.at(-1)[1]).toBeCloseTo(moved.y - invoice.y, 5);
  const picker = page.getByLabel('Select an item');
  await picker.selectOption(String(installed.id));
  const marker = page.getByLabel('End marker');
  await expect(marker).toHaveValue('er-zero-many');
  await expect(marker.locator('optgroup[label="Database relationships"] option')).toHaveCount(4);
  await marker.selectOption('er-exact-one');
  await expect(marker).toHaveValue('er-exact-one');
  await button(page, 'Undo drawing').click();
  await expect(marker).toHaveValue('er-zero-many');

  async function figure(format, action, name) {
    await button(page, 'Export').click();
    const delivery = page.getByRole('dialog', { name: 'Export drawing' });
    await button(delivery, format).click();
    const file = await download(page, action);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath(name), file.bytes);
    return file.bytes;
  }

  const xml = (await figure('draw.io', 'Download editable file', 'invoice.drawio')).toString('utf8');
  const pairs = await page.evaluate((text) => {
    const cells = [...new DOMParser().parseFromString(text, 'text/xml').querySelectorAll('mxCell')];
    return cells.filter((cell) => cell.getAttribute('edge') === '1').map((cell) => {
      const marker = (side) => cell.getAttribute('style').match(new RegExp(side + 'Arrow=([a-zA-Z]+);'))?.[1];
      return [marker('start'), marker('end'), cell.getAttribute('source'), cell.getAttribute('target')];
    });
  }, xml);
  expect(pairs).toEqual([['ERmandOne', 'ERzeroToMany', 's' + installed.from.port.id, 's' + invoice.id],
    ['ERzeroToOne', 'ERoneToMany', 's' + links[1].from.port.id, 's' + invoice.id]]);
  const pptx = await figure('PowerPoint (PPTX)', 'Download PPTX', 'invoice.pptx');
  const zip = new ZipReader(new BlobReader(new Blob([pptx])));
  try {
    const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const contents = await slide.getData(new TextWriter());
    expect(contents.match(/<p:cxnSp>/g)).toHaveLength(2);
    expect(contents.match(/<a:(?:st|end)Cxn id=/g)).toHaveLength(4);
    for (const label of ['Exactly one', 'Zero or one', 'One or more', 'Zero or more']) expect(contents).toContain('name="' + label + '"');
  } finally { await zip.close(); }
  expect(outside).toEqual([]);
});

test('repairs a fenced Mermaid ER source and undoes its insertion on a narrow Chinese touch screen', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await button(dialog, '试用 ER 图示例').tap();
    const source = dialog.getByLabel('Mermaid ER 图源码');
    await expect(source).toBeFocused();
    const broken = '  客户 |--o{ 订单 : 下单';
    await source.fill(['示例', '\x60\x60\x60mermaid', 'erDiagram', broken, '\x60\x60\x60'].join('\n'));
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 4 行 · 请检查关系写法/);
    await expect(source).toBeFocused();
    expect(await source.evaluate((input) => input.value.slice(input.selectionStart, input.selectionEnd))).toBe(broken);
    await source.fill(invoiceEr);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'ER 图预览' });
    await expect(preview.getByRole('status')).toHaveText('3 个实体 · 7 个字段 · 2 条关系');
    await expect(preview).toBeFocused();
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    expect((await button(dialog, '插入 ER 图').boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('er-touch.png') });
    await button(dialog, '取消').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);

    await page.getByLabel('选择要导入的文件').setInputFiles({ name: '应收.mermaid', mimeType: 'text/plain', buffer: Buffer.from(invoiceEr) });
    await expect(source).toHaveValue(invoiceEr);
    await button(dialog, '检查并预览').tap();
    await button(dialog, '插入 ER 图').tap();
    await expect(objects(page, 'edge')).toHaveCount(2);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});

test('opens DBML locally and retains edited composite field pairs after movement and delivery', async ({ page }, testInfo) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, outside = [];
  const workers = [];
  page.on('worker', (worker) => { if (/\/dbml\.worker-[^/]+\.js$/.test(new URL(worker.url()).pathname)) workers.push(worker); });
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) {
      outside.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const chooser = page.getByLabel('Choose a local file');
  await expect(chooser).toHaveAttribute('accept', /\.dbml/);
  await chooser.setInputFiles({ name: 'Ledger.DBML', mimeType: 'text/plain', buffer: Buffer.from(ledgerDbml) });
  const review = page.getByRole('dialog', { name: 'Open DBML database diagram' });
  const summary = review.getByRole('status').filter({ hasText: '2 tables · 6 columns' });
  await expect(summary).toHaveText('2 tables · 6 columns · 1 relationship · 1 multi-column relationship');
  await expect(review.getByRole('img')).toBeVisible();
  expect(workers).toHaveLength(1);
  await expect.poll(() => page.workers().includes(workers[0])).toBe(false);
  await button(review, 'Open as new drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(8);
  await expect(objects(page, 'edge')).toHaveCount(1);

  async function saved() {
    const archive = await download(page, 'Save editable file');
    const [entry] = (await openDrawingFile(new File([archive.bytes], archive.name))).entries;
    return entry.pages[0].objects;
  }
  function connection(items) { return items.find(({ kind }) => kind === 'edge'); }
  const before = await saved();
  const first = connection(before);
  const original = edgePath(first, shapeMap(before));
  const target = before.find(({ id }) => id === first.to.port.id);
  const heading = canvas(page).getByText('ledger.accounts', { exact: true });
  const area = await heading.boundingBox();
  const x = area.x + area.width / 2, y = area.y + area.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 28, y + 45, { steps: 8 });
  await page.mouse.up();
  const moved = await saved();
  const nextTarget = moved.find(({ id }) => id === target.id);
  const delta = [nextTarget.x - target.x, nextTarget.y - target.y];
  expect(Math.hypot(...delta)).toBeGreaterThan(10);
  const movedLine = edgePath(connection(moved), shapeMap(moved));
  expect(movedLine[0]).toEqual(original[0]);
  expect(movedLine.at(-1)[0] - original.at(-1)[0]).toBeCloseTo(delta[0], 5);
  expect(movedLine.at(-1)[1] - original.at(-1)[1]).toBeCloseTo(delta[1], 5);
  expect(connection(moved).databaseRelation).toEqual(first.databaseRelation);

  const editor = page.getByRole('dialog', { name: 'Edit relationship' });
  async function edit() {
    await page.keyboard.press('Escape');
    await page.getByLabel('Select an item').selectOption({ label: 'entry_account' });
    await button(page, 'Edit relationship').click();
    await expect(editor).toBeVisible();
  }
  async function pairs(source, action, update = '') {
    await expect(editor.getByLabel('Source column 1').locator('option:checked')).toHaveText(/^tenant/);
    await expect(editor.getByLabel('Target column 1').locator('option:checked')).toHaveText(/^tenant/);
    await expect(editor.getByLabel('Source column 2').locator('option:checked')).toHaveText(source);
    await expect(editor.getByLabel('Target column 2').locator('option:checked')).toHaveText(/^id/);
    await expect(editor.getByLabel('On delete')).toHaveValue(action);
    await expect(editor.getByLabel('On update')).toHaveValue(update);
  }
  await edit();
  await pairs(/^account_id/, 'cascade');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('dbml-relation.png') });
  const alternative = moved.find(({ label, databaseColumn }) => databaseColumn === first.from.port.id && /^id /.test(label));
  await editor.getByLabel('Source column 2').selectOption(String(alternative.id));
  await editor.getByLabel('On delete').selectOption('restrict');
  await editor.getByLabel('On update').selectOption('cascade');
  await button(editor, 'Save relationship').click();
  await button(page, 'Undo drawing').click();
  await edit();
  await pairs(/^account_id/, 'cascade');
  await button(editor, 'Cancel').click();
  await button(page, 'Redo drawing').click();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await edit();
  await pairs(/^id/, 'restrict', 'cascade');
  await button(editor, 'Cancel').click();
  const restored = await saved();
  expect(connection(restored).databaseRelation.pairs.map((pair) => pair[0])).toEqual([first.databaseRelation.pairs[0][0], alternative.id]);

  async function figure(format, action, filename) {
    await button(page, 'Export').click();
    const exportDialog = page.getByRole('dialog', { name: 'Export drawing' });
    await button(exportDialog, format).click();
    const result = await download(page, action);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath(filename), result.bytes);
    return result;
  }
  const deck = await figure('PowerPoint (PPTX)', 'Download PPTX', 'dbml-ledger.pptx');
  const zip = new ZipReader(new BlobReader(new Blob([deck.bytes])));
  try {
    const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const contents = await slide.getData(new TextWriter());
    expect(contents.match(/<p:cxnSp>/g)).toHaveLength(1);
    expect(contents.match(/<a:(?:st|end)Cxn id=/g)).toHaveLength(2);
    expect(contents).toContain('On update: cascade');
  } finally { await zip.close(); }

  const drawio = await figure('draw.io', 'Download editable file', 'dbml-ledger.drawio');
  const input = page.getByLabel('Choose files to import');
  await input.setInputFiles({ name: drawio.name, mimeType: 'application/xml', buffer: drawio.bytes });
  const importDialog = page.getByRole('dialog', { name: 'Open draw.io drawing' });
  await expect(button(importDialog, 'Open as new drawing')).toBeEnabled();
  await button(importDialog, 'Open as new drawing').click();
  await expect(page.getByRole('dialog', { name: 'Open draw.io drawing' })).toHaveCount(0);
  await edit();
  await pairs(/^id/, 'restrict', 'cascade');
  await button(editor, 'Cancel').click();
  const reopened = await saved();
  expect(databaseRelationText(connection(reopened), shapeMap(reopened))).toBe(databaseRelationText(connection(restored), shapeMap(restored)));
  expect(outside).toEqual([]);
});

test('repairs a DBML field reference on a narrow Chinese touch screen and keeps import decisions reversible', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const dataTransfer = await page.evaluateHandle((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], '对账缺字段.dbml', { type: 'text/plain' }));
      return data;
    }, brokenDbml);
    await canvas(page).dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
    const incoming = page.getByRole('dialog', { name: '打开 DBML 数据库图' });
    await expect(incoming.getByRole('alert')).toHaveText(/第 14 行 · 请检查这一行的 DBML 语法/);
    await button(incoming, '取消').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);
    const style = button(page, '样式');
    await style.tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    const fence = '\x60\x60\x60';
    await dialog.getByRole('textbox').fill(fence + 'dbml\n' + brokenDbml + '\n' + fence);
    const source = dialog.getByLabel('DBML 源码');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 15 行 · 请检查这一行/);
    await expect(source).toBeFocused();
    expect(await source.evaluate((input) => input.value.slice(input.selectionStart, input.selectionEnd))).toContain('accounts.(tenant, missing)');
    await source.fill(fence + 'dbml\n' + ledgerDbml + '\n' + fence);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'DBML 预览' });
    await expect(preview.getByRole('status')).toHaveText('2 张表 · 6 个字段 · 1 条关系 · 1 条多列关系');
    await expect(preview).toBeFocused();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await button(dialog, '插入图稿').tap();
    await expect(objects(page, 'edge')).toHaveCount(1);

    await expect(style).toHaveAttribute('aria-expanded', 'false');
    await style.tap();
    await page.getByLabel('选择图形').selectOption({ label: 'entry_account' });
    await button(page, '编辑关系').tap();
    const editor = page.getByRole('dialog', { name: '编辑关系' });
    await expect(editor.getByLabel('来源字段 2').locator('option:checked')).toHaveText(/^account_id/);
    expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect((await editor.getByLabel('来源字段 2').boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('dbml-touch.png') });
    await button(editor, '取消').tap();
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});

test('opens PostgreSQL SQL from the main file picker and delivers editable table pairs', async ({ page }, testInfo) => {
  const wasm = [], outside = [], workers = [];
  const base = testInfo.project.use.baseURL;
  const origin = new URL(base).origin;
  page.on('worker', (worker) => {
    if (/\/postgres\.worker-[^/]+\.js$/.test(new URL(worker.url()).pathname)) workers.push(worker);
  });
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (!/^https?:$/.test(url.protocol)) return route.continue();
    if (request.method() !== 'GET' || url.origin !== origin) {
      outside.push([request.method(), url.href]);
      return route.abort();
    }
    if (/\/libpg-query-[^/]+\.wasm$/.test(url.pathname)) wasm.push(url.pathname);
    return route.continue();
  });
  await page.goto('./?lang=en');
  const chooser = page.getByLabel('Choose a local file');
  await expect(chooser).toHaveAttribute('accept', /\.sql/);
  expect(wasm).toEqual([]);
  await chooser.setInputFiles({ name: 'Ledger.SQL', mimeType: 'application/sql', buffer: Buffer.from(pgDumpSql) });
  const review = page.getByRole('dialog', { name: 'Open PostgreSQL database diagram' });
  const summary = review.getByRole('status').filter({ hasText: '2 tables · 6 columns' });
  await expect(summary).toHaveText('2 tables · 6 columns · 1 relationship · 1 multi-column relationship');
  await expect(review.getByRole('img')).toBeVisible();
  expect(wasm).toHaveLength(1);
  expect(workers).toHaveLength(1);
  await expect.poll(() => page.workers().includes(workers[0])).toBe(false);
  await button(review, 'Open as new drawing').click();

  async function saved() {
    const file = await download(page, 'Save editable file');
    return (await openDrawingFile(new File([file.bytes], file.name))).entries[0].pages[0].objects;
  }

  await expect(objects(page, 'edge')).toHaveCount(1);
  await expect(canvas(page).locator('text').filter({ hasText: '对账 · révision' })).toBeVisible();
  const start = await saved();
  const previous = start.find(({ kind }) => kind === 'edge');
  const header = await canvas(page).getByText('ledger.accounts', { exact: true }).boundingBox();
  const x = header.x + header.width / 2, y = header.y + header.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 22, y + 45, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  const moved = await saved();
  const relocated = moved.find(({ kind }) => kind === 'edge');
  const end = relocated.to.port.id;
  expect(moved.find(({ id }) => id === end).y).not.toBe(start.find(({ id }) => id === end).y);
  expect(relocated.databaseRelation).toEqual(previous.databaseRelation);

  await page.getByLabel('Select an item').selectOption({ label: 'entry_account' });
  await button(page, 'Edit relationship').click();
  const editor = page.getByRole('dialog', { name: 'Edit relationship' });
  await expect(editor.getByLabel('Source column 2').locator('option:checked')).toHaveText(/^account_id/);
  await expect(editor.getByLabel('On delete')).toHaveValue('cascade');
  await editor.getByLabel('On update').selectOption('restrict');
  await button(editor, 'Save relationship').click();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();

  async function exported(format, action, filename) {
    await button(page, 'Export').click();
    const dialog = page.getByRole('dialog', { name: 'Export drawing' });
    await button(dialog, format).click();
    const file = await download(page, action);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(testInfo.outputPath(filename), file.bytes);
    return file;
  }

  const pptx = await exported('PowerPoint (PPTX)', 'Download PPTX', 'postgres-ledger.pptx');
  const archive = new ZipReader(new BlobReader(new Blob([pptx.bytes])));
  try {
    const slide = (await archive.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const markup = await slide.getData(new TextWriter());
    expect(markup.match(/<p:cxnSp>/g)).toHaveLength(1);
    expect(markup).toContain('On update: restrict');
  } finally { await archive.close(); }

  const drawio = await exported('draw.io', 'Download editable file', 'postgres-ledger.drawio');
  const { project } = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(5000));
  const fs = project.pages[0].objects;
  const remark = databaseRelationText(fs.find(({ kind }) => kind === 'edge'), shapeMap(fs));
  expect(remark).toContain('account_id');
  expect(remark).toContain('On delete: cascade');
  expect(remark).toContain('On update: restrict');
  expect(remark).toContain('SQL line 18');
  expect(outside).toEqual([]);
});

test('selects the original PostgreSQL error line and inserts one reviewed schema at 320 pixels', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    const tick = '\x60'.repeat(3);
    await dialog.getByRole('textbox').fill([tick + 'postgresql', brokenSql, tick].join('\n'));
    const source = dialog.getByLabel('PostgreSQL 源码');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 5 行 · 请检查这一行的 SQL/);
    await expect(source).toBeFocused();
    expect(await source.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(');');
    await source.fill(ledgerSql);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: 'PostgreSQL 预览' });
    await expect(preview.getByRole('status')).toHaveText('2 张表 · 6 个字段 · 1 条关系 · 1 条多列关系');
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await button(dialog, '插入图稿').tap();
    await expect(objects(page, 'edge')).toHaveCount(1);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});

test('cancels a pending PostgreSQL worker and retries the same local SQL drop', async ({ page }) => {
  await open(page);
  const loader = (url) => /\/libpg-query(?:-[^/]+)?\.wasm$/.test(url.pathname);
  const postgresWorker = worker => /\/postgres\.worker(?:-[^/]+)?\.js$/.test(new URL(worker.url()).pathname);
  let allow, pending = false;
  const released = new Promise((resolve) => { allow = resolve; });
  await page.route(loader, async (route) => {
    pending = true;
    await released;
    await route.continue().catch(() => {});
  });
  async function drop() {
    const data = await page.evaluateHandle((source) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([source], 'Ledger.sql', { type: 'text/plain' }));
      return transfer;
    }, ledgerSql);
    await canvas(page).dispatchEvent('drop', { dataTransfer: data });
    await data.dispose();
    return page.getByRole('dialog', { name: 'Open PostgreSQL database diagram' });
  }
  try {
    const review = await drop();
    await expect.poll(() => pending).toBe(true);
    expect(page.workers().filter(postgresWorker)).toHaveLength(1);
    const waiting = review.getByRole('progressbar', { name: 'PostgreSQL · Loading…' });
    await expect(waiting).toHaveAttribute('aria-valuetext', /^Elapsed /);
    await expect(waiting).not.toHaveAttribute('value');
    await button(review, 'Cancel').click();
    await expect.poll(() => page.workers().filter(postgresWorker).length).toBe(0);
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally {
    allow();
    await page.unroute(loader);
  }
  const reopened = await drop();
  await expect(reopened.getByRole('img')).toBeVisible();
  await button(reopened, 'Open as new drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(1);
});

const searchBenchmark = '<mxfile type="device" compressed="false">' +
  [['overview', 'Overview', '复核 Alpha', 'Review tag'], ['details', 'Details', '复核 Beta', '回签 · révision']].map(([id, title, label, note]) =>
    '<diagram id="' + id + '" name="' + title + '"><mxGraphModel grid="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
    '<UserObject id="label" label="' + label + '" tooltip="' + note + '"><mxCell vertex="1" parent="1" style="rounded=1;html=0;">' +
    '<mxGeometry x="90" y="75" width="270" height="58" as="geometry"/></mxCell></UserObject></root></mxGraphModel></diagram>').join('') +
  '</mxfile>';

async function openSearchBenchmark(page, zh = false) {
  await page.goto(zh ? './?lang=zh' : './?lang=en');
  await page.getByLabel(zh ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'review-steps.drawio', mimeType: 'text/xml', buffer: Buffer.from(searchBenchmark),
  });
  const preview = page.getByRole('dialog', { name: zh ? '打开 draw.io 图稿' : 'Open draw.io drawing' });
  await button(preview, zh ? '打开为新绘图' : 'Open as new drawing').click();
  await expect(canvas(page).getByText('复核 Alpha', { exact: true })).toBeVisible();
}

test('finds Chinese drawing labels and French notes across pages without changing artwork', async ({ page }, evidence) => {
  await openSearchBenchmark(page);
  const original = await download(page, 'Save editable file');
  await canvas(page).focus();
  await canvas(page).dispatchEvent('keydown', { key: 'f', ctrlKey: true, isComposing: true, bubbles: true });
  await expect(page.getByRole('search', { name: 'Find in drawing' })).toHaveCount(0, { timeout: 2500 });
  await page.keyboard.press('Control+f');
  const finder = page.getByRole('search', { name: 'Find in drawing' });
  const query = finder.getByRole('searchbox', { name: 'Find in drawing' });
  const status = finder.getByRole('status');
  const highlight = canvas(page).locator('[data-find-item]');
  await expect(query).toBeFocused();
  await query.fill('复核');
  await expect(status).toHaveText('2 matches');
  // Confirming or dismissing a candidate must not navigate or close Find,
  // including browsers that only report 229 on the last composition key.
  for (const key of ['Enter', 'Escape']) {
    await query.dispatchEvent('keydown', { key, keyCode: 229, bubbles: true, cancelable: true });
    await expect(status).toHaveText('2 matches', { timeout: 2500 });
    await expect(query).toBeFocused();
  }
  await query.press('Enter');
  await expect(status).toHaveText('1 of 2');
  await expect(finder.getByText('Overview', { exact: true })).toBeVisible();
  await expect(highlight).toHaveCount(1);
  await query.press('Enter');
  await expect(status).toHaveText('2 of 2');
  await expect(query).toBeFocused();
  await expect(finder.getByText('Details', { exact: true })).toBeVisible();
  await expect(canvas(page).getByText('复核 Beta', { exact: true })).toBeVisible();
  await expect(canvas(page).getByText('复核 Alpha', { exact: true })).toHaveCount(0);
  await expect(highlight).toHaveCount(1);
  expect(await highlight.evaluate((element) => {
    const viewport = element.ownerSVGElement.getBoundingClientRect();
    const match = element.getBoundingClientRect();
    return match.left >= viewport.left && match.top >= viewport.top && match.right <= viewport.right && match.bottom <= viewport.bottom;
  })).toBe(true);
  await query.press('Shift+Enter');
  await expect(finder.getByText('Overview', { exact: true })).toBeVisible();
  await finder.getByLabel('Find scope').selectOption('page');
  await query.fill('RE\u0301VISION');
  await expect(status).toHaveText('No results');
  await finder.getByLabel('Find scope').selectOption('all');
  await expect(status).toHaveText('1 match');
  await button(finder, 'Next match').click();
  await expect(finder.getByText('回签 · révision', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('drawing-find-desktop.png') });
  await query.press('Escape');
  await expect(finder).toHaveCount(0);
  await expect(button(page, 'Find in drawing')).toBeFocused();
  await expect(highlight).toHaveCount(0);
  await expect(button(page, 'Undo drawing')).toBeDisabled();
  const exported = await download(page, 'Save editable file');
  async function artwork({ bytes, name }) {
    const { entries: [entry] } = await openDrawingFile(new File([bytes], name));
    return entry.pages.map(({ id, name: pageName, objects }) => ({ id, name: pageName, objects }));
  }
  expect(await artwork(exported)).toEqual(await artwork(original));
});

test('finds Turkish city labels and reopens the downloaded drawing after localized replacement', async ({ page }, evidence) => {
  await page.goto('./?lang=tr');
  const input = page.getByLabel('Cihazdan dosya seç', { exact: true });
  const source = searchBenchmark.replace('复核 Alpha', 'İSTANBUL AKTARMA').replace('复核 Beta', 'IĞDIR DEPOSU');
  await input.setInputFiles({ name: 'sehirler.drawio', mimeType: 'text/xml', buffer: Buffer.from(source) });
  await button(page.getByRole('dialog', { name: 'draw.io çizimini aç' }), 'Yeni çizim olarak aç').click();
  await expect(canvas(page).getByText('İSTANBUL AKTARMA', { exact: true })).toBeVisible();
  await button(page, 'Çizimde bul').click();
  const finder = page.getByRole('search', { name: 'Çizimde bul' });
  const query = finder.getByRole('searchbox');
  await query.fill('ığdır');
  await expect(finder.getByRole('status')).toHaveText('1 eşleşme');
  await query.press('Enter');
  await expect(finder).toContainText('IĞDIR DEPOSU');
  await query.fill('istanbul');
  await expect(finder.getByRole('status')).toHaveText('1 eşleşme');
  await query.press('Enter');
  await expect(finder).toContainText('İSTANBUL AKTARMA');
  await expect(finder.getByRole('status')).toHaveText('1 / 1');
  await button(finder, 'Değiştir').click();
  const editor = page.getByRole('dialog', { name: 'Çizimdeki metni değiştir' });
  await editor.getByLabel('Yeni metin', { exact: true }).fill('Kayseri');
  await button(editor, 'Değişiklikleri önizle').click();
  await expect(editor.getByRole('list', { name: 'Değişiklik önizlemesi' })).toContainText('Kayseri AKTARMA');
  await expect(editor.getByRole('status')).toHaveText('1 değişiklik seçildi');
  await button(editor, 'Seçilen değişiklikleri uygula').click();
  await expect(canvas(page).getByText('Kayseri AKTARMA', { exact: true })).toBeVisible();
  await button(page, 'Çizim değişikliğini geri al').click();
  await expect(canvas(page).getByText('İSTANBUL AKTARMA', { exact: true })).toBeVisible();
  await button(page, 'Çizim değişikliğini yinele').click();
  const exported = await download(page, 'Düzenlenebilir dosyayı kaydet');
  const { entries: [saved] } = await openDrawingFile(new File([exported.bytes], exported.name));
  expect(saved.pages.map(({ objects }) => objects.map(({ label }) => label))).toEqual([['Kayseri AKTARMA'], ['IĞDIR DEPOSU']]);
  const reopened = await page.context().newPage();
  await reopened.goto('./?lang=tr');
  await reopened.getByLabel('Cihazdan dosya seç', { exact: true }).setInputFiles({
    name: exported.name, mimeType: 'application/json', buffer: exported.bytes,
  });
  await expect(canvas(reopened).getByText('Kayseri AKTARMA', { exact: true })).toBeVisible();
  await reopened.close();
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('sehirler.strata-diagram'), exported.bytes);
});

test('finds a drawing from the Chinese toolbar at 320 pixels and closes without changing the tool', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await openSearchBenchmark(page, true);
    const launch = button(page, '在绘图中查找');
    const mode = button(page, '选择与移动');
    await expect(mode).toHaveAttribute('aria-pressed', 'true');
    await launch.tap();
    const finder = page.getByRole('search', { name: '在绘图中查找' });
    const query = finder.getByRole('searchbox');
    await expect(query).toBeFocused();
    await query.fill('复核');
    await expect(finder.getByRole('status')).toHaveText('2 项');
    await button(finder, '下一处').tap();
    await button(finder, '下一处').tap();
    await expect(finder.getByRole('status')).toHaveText('2 / 2');
    await expect(canvas(page).getByText('复核 Beta', { exact: true })).toBeVisible();
    expect(await finder.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && element.scrollWidth <= element.clientWidth;
    })).toBe(true);
    await expect.poll(() => canvas(page).locator('[data-find-item]').evaluate((element) => {
      const match = element.getBoundingClientRect();
      const bar = document.querySelector('.diagram-find').getBoundingClientRect();
      return bar.top >= 0 && match.top >= bar.bottom && match.bottom <= innerHeight;
    })).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('drawing-find-touch.png') });
    await button(finder, '关闭查找').tap();
    await expect(finder).toHaveCount(0);
    await expect(launch).toBeFocused();
    await expect(mode).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await context.close();
  }
});

async function openReplacementFixture(page, zh = false) {
  const source = replacementFixture();
  const file = await packDrawingFile('project', [source], new Map());
  await page.goto(zh ? './?lang=zh' : './?lang=en');
  await page.getByLabel(zh ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'replacement-review.strata-diagram', mimeType: 'application/json', buffer: Buffer.from(await file.arrayBuffer()),
  });
  await expect(canvas(page).getByText('复核旧 · 复核旧', { exact: true })).toBeVisible();
  return source;
}

test('reviews replacements across pages, preserves native fields and undoes them together after a later edit', async ({ page }, evidence) => {
  const source = await openReplacementFixture(page);
  const drawing = canvas(page);
  const label = (text) => drawing.getByText(text, { exact: true });
  async function editLabel(before, after) {
    await label(before).dblclick();
    const dialog = page.locator('.diagram-inline-text');
    await dialog.getByLabel('Label text').fill(after);
    await button(dialog, 'Apply label').click();
    await expect(label(after)).toBeVisible();
  }
  async function showPage(id) {
    const dialog = await openPages(page);
    await dialog.getByLabel('Current page').selectOption(id);
    await expect(dialog).toHaveCount(0);
  }
  const readProject = async () => {
    const save = await download(page, 'Save editable file');
    const reopened = await openDrawingFile(new File([save.bytes], save.name));
    return { project: reopened.entries[0], bytes: save.bytes };
  };
  await editLabel('下游', '下游已排程');
  await drawing.focus();
  await page.keyboard.press('Control+h');
  const replace = page.getByRole('dialog', { name: 'Replace drawing text' });
  await expect(replace.getByLabel('Find text')).toBeFocused();
  await expect(replace.getByLabel('Replacement scope')).toHaveValue('page');
  await replace.getByLabel('Find text').fill('复核旧');
  await replace.getByLabel('Replace with').fill('终审');
  await replace.getByLabel('Replacement scope').selectOption('all');
  await replace.getByLabel('Include notes').check();
  await button(replace, 'Preview replacements').click();
  await expect(replace.getByRole('status')).toHaveText('6 replacements selected');
  const preview = replace.getByRole('list', { name: 'Replacement preview results' });
  await expect(preview.getByText(/Locked|Hidden/)).toHaveCount(0);
  const first = preview.getByRole('listitem').filter({ has: page.getByText('复核旧 · 复核旧', { exact: true }) });
  await button(first, 'Use one occurrence').click();
  await button(first, 'Next occurrence').click();
  await expect(first.getByText('复核旧 · 终审', { exact: true })).toBeVisible();
  await expect(replace.getByRole('status')).toHaveText('5 replacements selected');
  await expect(label('复核旧 · 复核旧')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('replacement-review-desktop.png') });
  await button(replace, 'Apply selected replacements').click();
  await expect(replace).toHaveCount(0);
  await expect(label('复核旧 · 终审')).toBeVisible();
  await expect(label('复核旧 · Locked')).toBeVisible();
  await showPage(source.pages[1].id);
  await editLabel('终审 · Details', '终审 · Details updated');
  await showPage(source.pages[0].id);
  await drawing.focus();
  await page.keyboard.press('Control+z');
  await expect(label('终审 · Details')).toBeVisible();
  await expect(label('终审 · Details updated')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(label('复核旧 · Details')).toBeVisible();
  const undone = (await readProject()).project;
  expect(undone.pages[0].objects.find(({ id }) => id === 1)).toMatchObject({ label: '复核旧 · 复核旧', note: 'Révision — 复核旧' });
  expect(undone.pages[0].objects.find(({ id }) => id === 2).label).toBe('下游已排程');
  await button(page, 'Redo drawing').click();
  await expect(label('终审 · Details')).toBeVisible();
  const { project, bytes } = await readProject();
  expect(project.pages[0].objects.find(({ id }) => id === 1)).toMatchObject({
    label: '复核旧 · 终审', note: 'Révision — 终审', x: 40, y: 60, italic: true, bold: true, textColor: '#217467',
  });
  expect(project.pages[0].objects.find(({ id }) => id === 3).label).toBe('复核旧 · Locked');
  expect(project.pages[0].objects.find(({ id }) => id === 4).label).toBe('复核旧 · Hidden');
  expect(project.pages[0].objects.find(({ id }) => id === 5)).toMatchObject({
    from: { port: { id: 1 } }, to: { port: { id: 2 } }, label: '终审连线',
  });
  expect(project.pages[1].objects[0]).toMatchObject({ label: '终审 · Details', note: '终审 · Details note' });
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('replacement-result.strata-diagram'), bytes);
    await button(page, 'Export').click();
    await button(page, 'draw.io').click();
    const drawio = await download(page, 'Download editable file');
    await writeFile(evidence.outputPath('replacement-result.drawio'), drawio.bytes);
    await button(page, 'Export').click();
    await button(page, 'PowerPoint (PPTX)').click();
    const pptx = await download(page, 'Download PPTX');
    await writeFile(evidence.outputPath('replacement-result.pptx'), pptx.bytes);
  }
  await button(page, 'Redo drawing').click();
  await expect(label('终审 · Details updated')).toBeVisible();
});

test('previews and cancels a Chinese selection replacement on a 320-pixel touch drawing', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await openReplacementFixture(page, true);
    await canvas(page).scrollIntoViewIfNeeded();
    const [[x, y]] = await positions(page, [[180, 92]]);
    await page.touchscreen.tap(x, y);
    await button(page, '在绘图中查找').tap();
    const find = page.getByRole('search', { name: '在绘图中查找' });
    await find.getByRole('searchbox').fill('复核旧');
    const launch = button(find, '替换');
    await launch.tap();
    const dialog = page.getByRole('dialog', { name: '替换绘图文字' });
    await expect(dialog.getByLabel('查找', { exact: true })).toHaveValue('复核旧');
    await expect(dialog.getByLabel('替换为')).toBeFocused();
    await dialog.getByLabel('替换范围').selectOption('selection');
    await dialog.getByLabel('替换为').fill('首轮');
    await button(dialog, '预览替换').tap();
    await expect(dialog.getByRole('status')).toHaveText('已选 2 处替换');
    await expect(dialog.getByText('首轮 · 首轮', { exact: true })).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('replacement-review-touch.png') });
    await button(dialog, '取消').tap();
    await expect(dialog).toHaveCount(0);
    await expect(launch).toBeFocused();
    await expect(canvas(page).getByText('复核旧 · 复核旧', { exact: true })).toBeVisible();
    await launch.tap();
    await dialog.getByLabel('替换范围').selectOption('selection');
    await dialog.getByLabel('替换为').fill('首轮');
    await button(dialog, '预览替换').tap();
    await button(dialog, '应用所选替换').tap();
    await expect(canvas(page).getByText('首轮 · 首轮', { exact: true })).toBeVisible();
    await button(find, '关闭查找').tap();
    await button(page, '撤销绘图').tap();
    await expect(canvas(page).getByText('复核旧 · 复核旧', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('keeps one replacement undo across ten visited drawing pages and portable reopen', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const pages = Array.from({ length: 10 }, (_, index) => ({
    id: index ? index.toString(16).padStart(32, '0') : 'first', name: 'Phase ' + (index + 1),
    objects: [boxItem(1, 'shape', 'rectangle', { x: 40, y: 70, width: 260, height: 90 }, diagramDefaults, 'Prepare ' + (index + 1))],
    settings: { tool: 'select', hintDismissed: true },
  }));
  const source = await packDrawingFile('project', [{ name: 'Approval chain', pages, activePageId: 'first' }], new Map());
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'approval-chain.strata-diagram', mimeType: 'application/json', buffer: Buffer.from(await source.arrayBuffer()),
  });
  const board = canvas(page);
  await expect(board.getByText('Prepare 1', { exact: true })).toBeVisible();
  await board.focus();
  await page.keyboard.press('Control+h');
  const dialog = page.getByRole('dialog', { name: 'Replace drawing text' });
  await dialog.getByLabel('Find text').fill('Prepare');
  await dialog.getByLabel('Replace with').fill('Review');
  await dialog.getByLabel('Replacement scope').selectOption('all');
  await button(dialog, 'Preview replacements').click();
  await expect(dialog.getByRole('status')).toHaveText('10 replacements selected');
  await button(dialog, 'Apply selected replacements').click();
  for (const [index, { id }] of pages.entries()) {
    if (index) await (await openPages(page)).getByLabel('Current page').selectOption(id);
    await expect(board.getByText('Review ' + (index + 1), { exact: true })).toBeVisible();
  }
  await button(page, 'Undo drawing').click();
  await expect(board.getByText('Prepare 10', { exact: true })).toBeVisible();
  const original = await download(page, 'Save editable file');
  const originalData = await openDrawingFile(new File([original.bytes], original.name));
  expect(originalData.entries[0].pages.map(({ objects }) => objects[0].label)).toEqual(pages.map(({ objects }) => objects[0].label));
  await button(page, 'Redo drawing').click();
  const updated = await download(page, 'Save editable file');
  const reopened = await openDrawingFile(new File([updated.bytes], updated.name));
  expect(reopened.entries[0].pages.map(({ objects }) => objects[0].label)).toEqual(pages.map((_, index) => 'Review ' + (index + 1)));
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('approval-chain-replaced.strata-diagram'), updated.bytes);
});

async function openDrawingFormatFixture(page, chinese = false) {
  const source = drawingFormatFixture();
  const file = await packDrawingFile('project', [source], new Map());
  await page.goto(chinese ? './?lang=zh' : './?lang=en');
  await page.getByLabel(chinese ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles({
    name: 'drawing-styles.strata-diagram', mimeType: 'application/json', buffer: Buffer.from(await file.arrayBuffer()),
  });
  await expect(canvas(page).getByText('Style source', { exact: true })).toBeVisible();
  return source;
}

test('applies full drawing styles to a selection and text styles across pages with one undo', async ({ page }, evidence) => {
  const source = await openDrawingFormatFixture(page);
  const board = canvas(page);
  const choose = (label) => board.getByText(label, { exact: true });
  const toolbar = button(page, 'Format painter');
  const format = page.getByRole('dialog', { name: 'Format painter' });
  const getSaved = async () => {
    const { name, bytes } = await download(page, 'Save editable file');
    return { bytes, project: (await openDrawingFile(new File([bytes], name))).entries[0] };
  };
  await expect(toolbar).toHaveCount(0);
  await choose('Style source').click();
  await toolbar.click();
  await button(format, 'Copy selected style').click();
  await expect(toolbar).toBeFocused();
  await choose('复核').click();
  await choose('Decision').click({ modifiers: ['Shift'] });
  await toolbar.click();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('style-selection.png') });
  await button(format, 'Apply to selection (2)').click();
  await expect(choose('复核')).toHaveAttribute('fill', '#164373');
  await expect(choose('Decision')).toHaveAttribute('fill', '#164373');
  await board.focus();
  await page.keyboard.press('Control+z');
  await expect(choose('Decision')).toHaveAttribute('fill', '#233d35');
  await expect(choose('复核')).toHaveAttribute('fill', '#233d35');
  await page.keyboard.press('Alt+v');
  await expect(choose('Decision')).toHaveAttribute('fill', '#164373');
  await button(page, 'Undo drawing').click();
  await button(page, 'Redo drawing').click();
  await expect(choose('Decision')).toHaveAttribute('fill', '#164373');
  await (await openPages(page)).getByLabel('Current page').selectOption(source.pages[1].id);
  await choose('Text only').click();
  await page.keyboard.press('Control+Alt+v');
  await expect(choose('Text only')).toHaveAttribute('fill', '#164373');
  const { project, bytes } = await getSaved();
  const [original, ellipse, diamond, locked, edge] = source.pages[0].objects;
  const typography = { fontSize: 25, textColor: original.textColor, bold: true, italic: true, underline: true };
  const appearance = { ...typography, fill: original.fill, color: original.color, weight: 4, strokeStyle: 'dash' };
  expect(project.pages[0].objects[1]).toEqual({ ...ellipse, ...appearance });
  expect(project.pages[0].objects[2]).toEqual({ ...diamond, ...appearance });
  expect(project.pages[0].objects[3]).toEqual(locked);
  expect(project.pages[0].objects[4]).toEqual(edge);
  expect(project.pages[1].objects[0]).toEqual({ ...source.pages[1].objects[0], ...typography });
  expect(project.pages[1].objects.slice(1)).toEqual(source.pages[1].objects.slice(1));
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('styled-result.strata-diagram'), bytes);
    await button(page, 'Export').click();
    await button(page, 'draw.io').click();
    const drawio = await download(page, 'Download editable file');
    await writeFile(evidence.outputPath('styled-result.drawio'), drawio.bytes);
    await button(page, 'Export').click();
    await button(page, 'PowerPoint (PPTX)').click();
    const pptx = await download(page, 'Download PPTX');
    await writeFile(evidence.outputPath('styled-result.pptx'), pptx.bytes);
  }
});

test('paints multiple drawing items by touch and skips swipes and locked items at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await openDrawingFormatFixture(page, true);
    const board = canvas(page);
    const label = (name) => board.getByText(name, { exact: true });
    const tap = async (name) => {
      const point = await label(name).boundingBox();
      await page.touchscreen.tap(point.x + point.width / 2, point.y + point.height / 2);
    };
    const toolbar = button(page, '格式刷');
    const dialog = page.getByRole('dialog', { name: '格式刷' });
    await board.scrollIntoViewIfNeeded();
    await tap('Style source');
    await toolbar.tap();
    await button(dialog, '仅文字样式').tap();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await button(dialog, '复制所选样式').tap();
    await toolbar.tap();
    await expect(button(dialog, '仅文字样式')).toHaveAttribute('aria-pressed', 'true');
    await button(dialog, '连续刷格式').tap();
    await expect(board).toBeFocused();
    await board.scrollIntoViewIfNeeded();
    const touch = await context.newCDPSession(page);
    const [start, across] = await positions(page, [[400, 96], [442, 97]]);
    const contact = ([x, y]) => [{ x, y }];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contact(start) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(across) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(start) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(label('复核')).toHaveAttribute('fill', '#233d35');
    await tap('Reference');
    await expect(label('Reference')).toHaveAttribute('fill', '#233d35');
    await tap('复核');
    await tap('Decision');
    await expect(label('复核')).toHaveAttribute('fill', '#164373');
    await expect(label('Decision')).toHaveAttribute('fill', '#164373');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('style-brush-touch.png') });
    await button(page, '完成').tap();
    await expect(page.locator('.tool-format')).toHaveCount(0);
    await button(page, '撤销绘图').tap();
    await expect(label('Decision')).toHaveAttribute('fill', '#233d35');
    await expect(label('复核')).toHaveAttribute('fill', '#164373');
    await button(page, '重做绘图').tap();
    await expect(label('Decision')).toHaveAttribute('fill', '#164373');
    await toolbar.tap();
    await button(dialog, '连续刷格式').tap();
    await page.keyboard.press('Escape');
    await expect(page.locator('.tool-format')).toHaveCount(0);
  } finally { await context.close(); }
});

function svgFile(name, source) {
  return { name, mimeType: 'image/svg+xml', buffer: Buffer.from(source) };
}

test('draws a mixed pen path with draft undo, whole-path undo and native delivery', async ({ page, baseURL }, evidence) => {
  const outside = [];
  const origin = new URL(baseURL).origin;
  await page.route('**/*', (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && request.method() === 'GET') return route.continue();
    outside.push([request.method(), request.url()]);
    return route.abort();
  });
  await open(page);
  const board = canvas(page);
  const clickPoint = async (point) => page.mouse.click(...(await positions(page, [point]))[0]);
  const anchors = board.locator('[data-pen-anchor]');
  await button(page, 'Line').click();
  await stroke(page, [[620, 200], [840, 200]]);
  await expect(objects(page, 'edge')).toHaveCount(1);
  await board.focus();
  await page.keyboard.press('n');
  await expect(button(page, 'Pen path')).toHaveAttribute('aria-pressed', 'true');
  const finish = button(page, 'Finish path');
  await clickPoint([80, 140]);
  await expect(anchors).toHaveCount(1);
  await expect(finish).toBeDisabled();
  await clickPoint([180, 140]);
  await stroke(page, [[260, 105], [300, 52]]);
  await expect(anchors).toHaveCount(3);
  await expect(board.locator('.diagram-pen-control')).toHaveCount(2);
  await expect(objects(page, 'shape')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(anchors).toHaveCount(2);
  await page.keyboard.press('Control+Shift+Z');
  await expect(anchors).toHaveCount(3);
  const languages = page.locator('.workspace-utilities .language-picker');
  const trigger = languages.locator('summary');
  await trigger.press('Enter');
  await expect(languages).toHaveAttribute('open');
  await trigger.press('Backspace');
  await expect(anchors).toHaveCount(3);
  await trigger.press('Escape');
  await board.press('Backspace');
  await expect(anchors).toHaveCount(2);
  await button(page, 'Redo anchor').press('Enter');
  await expect(anchors).toHaveCount(3);
  const [start, end] = await positions(page, [[365, 155], [400, 200]]);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(anchors).toHaveCount(3);
  await expect(finish).toBeEnabled();
  const [[x, y]] = await positions(page, [[420, 148]]);
  await page.mouse.move(x, y);
  await expect(board.locator('.diagram-pen-preview')).toBeVisible();
  await page.mouse.click(x, y);
  await expect(anchors).toHaveCount(4);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('drawing-pen-path.png') });
  await page.keyboard.press('Enter');
  await expect(finish).toHaveCount(0);
  const path = objects(page, 'shape').first().locator('path').first();
  await expect(path).toBeVisible();
  const drawn = await path.getAttribute('d');
  const commands = readSvgPath(drawn);
  expect(commands.map(({ type }) => type)).toEqual(['M', 'L', 'C', 'C']);
  const expected = [80, 140, 180, 140, 180, 140, 220, 158, 260, 105, 300, 52, 420, 148, 420, 148];
  commands.flatMap(({ values }) => values).forEach((value, index) => expect(value).toBeCloseTo(expected[index], 0));
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(0);
  await expect(objects(page, 'edge')).toHaveCount(1);
  await button(page, 'Redo drawing').click();
  await expect(path).toHaveAttribute('d', drawn);
  await clickPoint([132, 140]);
  await button(page, 'Edit path').click();
  await expect(board.locator('[data-path-point]:not([data-control])')).toHaveCount(4);
  await button(page, 'Done').click();
  const saved = await download(page, 'Save editable file');
  const project = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const item = projectPages(project)[0].objects.find(({ contours }) => contours);
  expect(shapeGeometry(item.shape, item)[0].d).toBe(drawn);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const reopened = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const contour = reopened.project.pages[0].objects.find(({ contours }) => contours);
  expect(contour.contours[0].commands.map(({ type }) => type)).toEqual(['M', 'L', 'C', 'C']);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const xml = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(xml.match(/<a:cubicBezTo>/g)).toHaveLength(2);
    expect(xml).toContain('<a:custGeom>');
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('pen-path.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('pen-path.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('pen-path.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: saved.bytes });
  await expect(path).toHaveAttribute('d', drawn);
  expect(outside).toEqual([]);
});

test('retains each unfinished pen path while switching drawing pages', async ({ page }) => {
  const second = 'c308f11e8ac948a3ac88b14907ab228d';
  const pages = [['first', 'Calibration profile'], [second, 'Inspection reference']].map(([id, name]) => ({
    id, name, objects: [boxItem(1, 'shape', 'rectangle', { x: 480, y: 300, width: 253, height: 90 }, diagramDefaults, name)],
    settings: { hintDismissed: true, view: { x: 0, y: 0, width: 840, height: 510 } },
  }));
  const original = await packDrawingFile('project', [{ name: 'Field pen continuity', pages, activePageId: 'first' }], new Map());
  await page.goto('./?lang=en&tool=diagram');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'field-pen.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await original.arrayBuffer()),
  });
  const board = canvas(page);
  const marks = board.locator('[data-pen-anchor]');
  const click = async (point) => page.mouse.click(...(await positions(page, [point]))[0]);
  async function go(id, name) {
    const manager = await openPages(page);
    await manager.getByLabel('Current page').selectOption(id);
    await expect(manager).toHaveCount(0);
    await expect(board.getByText(name, { exact: true })).toBeVisible();
    await expect(button(page, 'Pages')).toBeFocused();
  }
  await button(page, 'Pen path').click();
  await click([112, 146]);
  await click([224, 146]);
  await stroke(page, [[345, 204], [387, 245]]);
  await expect(marks).toHaveCount(3);
  await button(page, 'Undo anchor').click();
  await expect(marks).toHaveCount(2);
  await go(second, 'Inspection reference');
  await expect(marks).toHaveCount(0);
  await button(page, 'Pen path').click();
  await click([141, 99]);
  await expect(marks).toHaveCount(1);
  await go('first', 'Calibration profile');
  await expect(marks).toHaveCount(2);
  await button(page, 'Redo anchor').click();
  await expect(marks).toHaveCount(3);
  await button(page, 'Finish path').click();
  await expect(marks).toHaveCount(0);
  await button(page, 'Undo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(1);
  await expect(marks).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(objects(page, 'shape')).toHaveCount(2);
  await go(second, 'Inspection reference');
  await expect(marks).toHaveCount(1);
  await expect(button(page, 'Finish path')).toBeDisabled();
  const saved = await download(page, 'Save editable file');
  const { entries: [reopened] } = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(reopened.activePageId).toBe(second);
  expect(reopened.pages.map(({ objects }) => objects.length)).toEqual([2, 1]);
  expect(reopened.pages[0].objects[1].contours[0].commands.map(({ type }) => type)).toEqual(['M', 'L', 'C']);
  expect(reopened.pages[1].settings.tool).toBe('select');
});

test('closes pen paths by button and first anchor on a 320 pixel touch canvas', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const board = canvas(page);
    const tap = async (point) => page.touchscreen.tap(...(await positions(page, [point]))[0]);
    const marks = board.locator('[data-pen-anchor]');
    const tool = button(page, '钢笔');
    const bar = page.getByRole('group', { name: '钢笔操作', exact: true });
    await tool.tap();
    await board.scrollIntoViewIfNeeded();
    await tap([67, 145]);
    await tap([254, 146]);
    const [[x, y], [endX, endY]] = await positions(page, [[218, 339], [132, 369]]);
    const touch = await context.newCDPSession(page);
    const contact = (x, y) => [{ x, y }];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contact(x, y) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(endX, endY) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(marks).toHaveCount(3);
    const close = button(bar, '闭合路径');
    expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await close.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await close.evaluate((control) => {
      const rect = control.getBoundingClientRect();
      return control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('pen-path-touch.png') });
    await close.tap();
    await expect(bar).toHaveCount(0);
    const first = objects(page, 'shape').first().locator('path').first();
    const closed = readSvgPath(await first.getAttribute('d'));
    expect(closed.map(({ type }) => type)).toEqual(['M', 'L', 'C', 'C', 'Z']);
    expect(closed[3].values.slice(4)).toEqual(closed[0].values);
    await tool.tap();
    await board.scrollIntoViewIfNeeded();
    const pan = button(page, '平移画布');
    await tap([145, 425]);
    await expect(marks).toHaveCount(1);
    await pan.tap();
    await board.scrollIntoViewIfNeeded();
    const beforeView = await board.getAttribute('viewBox');
    const [[px, py]] = await positions(page, [[300, 450]]);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contact(px, py) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(px + 34, py + 12) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board).not.toHaveAttribute('viewBox', beforeView);
    await expect(marks).toHaveCount(1);
    await pan.tap();
    await board.scrollIntoViewIfNeeded();
    await tap([330, 415]);
    await tap([255, 510]);
    await expect(marks).toHaveCount(3);
    const [[ax, ay]] = await positions(page, [[145, 425]]);
    await page.touchscreen.tap(ax + 13, ay);
    await expect(bar).toHaveCount(0);
    await expect(objects(page, 'shape')).toHaveCount(2);
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible();
    await tool.tap();
    await board.scrollIntoViewIfNeeded();
    await tap([210, 280]);
    await expect(marks).toHaveCount(1);
    await page.reload();
    await expect(objects(page, 'shape')).toHaveCount(2);
    await expect(bar).toHaveCount(0);
    expect(readSvgPath(await first.getAttribute('d'))).toEqual(closed);
  } finally { await context.close(); }
});

async function openPathSample(page, name, source, zh = false) {
  await page.goto('./?lang=' + (zh ? 'zh' : 'en'));
  await page.getByLabel(zh ? '选择本地文件' : 'Choose a local file', { exact: true }).setInputFiles(svgFile(name, source));
  const review = page.getByRole('dialog', { name: zh ? '导入 SVG' : 'Import SVG', exact: true });
  await button(review, zh ? '打开为新绘图' : 'Open as new drawing').click();
  await expect(review).toBeHidden();
  await expect(canvas(page)).toBeVisible();
  await canvas(page).scrollIntoViewIfNeeded();
}

const photoBounds = { x: 37, y: 23, width: 137, height: 91 };
const photoSize = { width: 240, height: 160 };
const photoId = 'drawing-crop-photo-0001';

async function openCropFixture(page, radii, lang = 'en', panels, { withConnector = false, targetRatio = .65, flips = [], lockedConnector = false } = {}) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 160;
    const context = canvas.getContext('2d');
    ['#329477', '#d58b32', '#3578aa', '#9e4461'].forEach((color, index) => {
      context.fillStyle = color;
      context.fillRect(index % 2 * 120, Math.floor(index / 2) * 80, 120, 80);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const bytes = Buffer.from(data, 'base64');
  const asset = { id: photoId, kind: 'image', name: 'test-picture.png', ...photoSize, blob: new Blob([bytes], { type: 'image/png' }) };
  const items = radii.map((radius, index) => ({
    ...boxItem(index + 1, 'image', undefined,
      { x: 40 + 184 * index, y: 30, width: radius === null ? 240 : 137, height: radius === null ? 160 : 91 }, diagramDefaults),
    asset: photoId, ...(radius !== null && { imageCrop: imageCropFromPixels(photoBounds, photoSize, radius) }),
    ...(flips[index] && { imageFlip: flips[index] }),
  }));
  const artwork = withConnector ? [...items, {
    ...edgeItem(items.length + 1, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(items[0], 'right', .35), to: throughPort(items[1], 'left', targetRatio),
    ...(lockedConnector && { layerId: 1 }),
  }] : items;
  const file = await packDrawingFile('project', [{ kind: 'project', name: 'Photo crop study', objects: artwork, panels,
    ...(lockedConnector && { layers: [{ id: 0, name: null }, { id: 1, name: 'Protected connection', locked: true }] }),
    settings: { tool: 'select', hintDismissed: true } }], new Map([[photoId, asset]]));
  await page.goto('./?lang=' + lang);
  await page.getByLabel(lang === 'en' ? 'Choose a local file' : '选择本地文件', { exact: true }).setInputFiles({
    name: 'Photo crop study.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await file.arrayBuffer()),
  });
  const photos = objects(page, 'image').locator('image');
  await expect(photos).toHaveCount(items.length);
  return { bytes, photos };
}

async function cropFields(review) {
  for (const [label, value] of [['Left (px)', 37], ['Top (px)', 23], ['Width (px)', 137], ['Height (px)', 91]]) {
    const input = review.getByRole('spinbutton', { name: label, exact: true });
    await input.fill(String(value));
    await input.press('Tab');
  }
}

const replacementSize = { width: 160, height: 280 };

async function portraitForReplacement(page) {
  const data = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    ['#efb73a', '#4e76a8', '#ab365d', '#227366'].forEach((color, index) => {
      context.fillStyle = color;
      context.fillRect(index % 2 * width / 2, Math.floor(index / 2) * height / 2, width / 2, height / 2);
    });
    context.fillStyle = '#233c56';
    context.fillRect(width / 2 - 14, height / 2 - 14, 28, 28);
    return canvas.toDataURL('image/png').split(',')[1];
  }, replacementSize);
  return { name: 'portrait-study.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
}

async function pictureTransfer(page, replacement) {
  return page.evaluateHandle(({ name, data }) => {
    const buffer = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([buffer], name, { type: 'image/png' }));
    return transfer;
  }, { name: replacement.name, data: replacement.buffer.toString('base64') });
}

const pictureFrame = ({ x, y, width, height }) => [x, y, width, height];
const pictureBytes = async (project, item) => Buffer.from(await project.assets.get(item.asset).blob.arrayBuffer());

test('replaces one cropped picture in place and keeps its shared source through undo and reopen', async ({ page, baseURL }, evidence) => {
  const outside = [];
  const origin = new URL(baseURL).origin;
  await page.route('**/*', (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && request.method() === 'GET') return route.continue();
    outside.push([request.method(), request.url()]);
    return route.abort();
  });
  const { bytes, photos } = await openCropFixture(page, [.5, .05], 'en', undefined, { withConnector: true });
  const replacement = await portraitForReplacement(page);
  const launch = button(page, 'Replace image');
  const review = page.getByRole('dialog', { name: 'Replace image', exact: true });
  const choose = button(review, 'Choose local image');
  const apply = button(review, 'Apply replacement');
  const input = review.getByLabel('Choose replacement image file', { exact: true });
  const framing = button(review, 'Move crop frame');
  const originalOutline = await objects(page, 'image').first().locator('clipPath path').getAttribute('d');
  const connector = objects(page, 'edge').locator('path[d]').first();
  const routing = await connector.getAttribute('d');
  const opened = await download(page, 'Save editable file');
  const baseline = await openDrawingFile(new File([opened.bytes], opened.name));
  const originals = projectPages(baseline.entries[0])[0].objects;
  await expect(launch).toHaveCount(0);
  const photo = photos.first();
  await photo.click();
  const before = await photo.getAttribute('href');
  await launch.click();
  await expect(choose).toBeFocused();
  await expect(apply).toBeDisabled();

  const transfer = await pictureTransfer(page, replacement);
  await review.locator('.diagram-image-replace-intake').dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
  await expect(apply).toBeEnabled();
  await expect(photo).toHaveAttribute('href', before);
  await button(review, 'Cancel').click();
  await expect(launch).toBeFocused();
  await expect(button(page, 'Undo drawing')).toBeDisabled();

  await launch.click();
  await input.setInputFiles({ ...replacement, buffer: bytes });
  await expect(apply).toBeEnabled();
  await input.setInputFiles({ ...replacement, buffer: Buffer.from('invalid bitmap') });
  await expect(review.getByRole('alert')).toHaveText('Could not decode this image. Choose a valid image file.');
  await expect(apply).toBeDisabled();
  await expect(review.getByRole('img', { name: 'Replacement image preview', exact: true })).toHaveCount(0);
  await expect(photo).toHaveAttribute('href', before);
  await input.setInputFiles(replacement);
  await expect(apply).toBeEnabled();
  await expect(review.getByRole('alert')).toHaveCount(0);

  const position = () => framing.evaluate((element) => ({
    top: parseFloat(element.style.top) * 2.8, width: parseFloat(element.style.width) * 1.6,
  }));
  const initial = await position();
  const intended = imageCropForFrame(originals[0], replacementSize);
  expect(initial.top).toBeCloseTo(imageCropPixels(intended, replacementSize).y, 3);
  await button(review, 'Center and fill').click();
  const centered = await position();
  expect(centered.width).toBeCloseTo(160, 4);
  await framing.focus();
  await framing.press('Shift+ArrowDown');
  expect((await position()).top).toBeCloseTo(centered.top + 10, 3);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('replace-photo-desktop.png') });
  await apply.click();
  await expect(review).toHaveCount(0);
  await expect(launch).toBeFocused();
  await expect(photo).not.toHaveAttribute('href', before);
  await expect(objects(page, 'image').first().locator('clipPath path')).toHaveAttribute('d', originalOutline);
  await expect(connector).toHaveAttribute('d', routing);

  await button(page, 'Undo drawing').click();
  await expect(button(page, 'Undo drawing')).toBeDisabled();
  const undone = await download(page, 'Save editable file');
  const undoProject = await openDrawingFile(new File([undone.bytes], undone.name));
  const undoItems = projectPages(undoProject.entries[0])[0].objects;
  expect(undoProject.assets.size).toBe(1);
  expect(await pictureBytes(undoProject, undoItems[0])).toEqual(bytes);
  expect(undoItems[0].imageCrop).toEqual(originals[0].imageCrop);

  await button(page, 'Redo drawing').click();
  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  const [updated, other, connection] = projectPages(project.entries[0])[0].objects;
  expect([updated.id, updated.label, pictureFrame(updated), updated.imageCrop.radius]).toEqual(
    [originals[0].id, originals[0].label, pictureFrame(originals[0]), .5]);
  expect([other.id, pictureFrame(other), other.imageCrop]).toEqual([originals[1].id, pictureFrame(originals[1]), originals[1].imageCrop]);
  expect([connection.from, connection.to]).toEqual([originals[2].from, originals[2].to]);
  const source = project.assets.get(updated.asset);
  expect([source.width, source.height]).toEqual([160, 280]);
  expect(await pictureBytes(project, other)).toEqual(bytes);
  expect(updated.asset).not.toBe(other.asset);
  const visible = imageCropPixels(updated.imageCrop, source);
  expect(visible.y).toBeCloseTo(centered.top + 10, 3);
  expect(visible.width / visible.height).toBeCloseTo(137 / 91, 8);

  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('replace-photo-saved.strata-diagram'), saved.bytes);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(photos).toHaveCount(2);
  await photos.first().click();
  await button(page, 'Crop image').click();
  const crop = page.getByRole('dialog', { name: 'Crop image', exact: true });
  await expect(button(crop, 'Ellipse')).toHaveAttribute('aria-pressed', 'true');
  await expect(crop.getByRole('spinbutton', { name: 'Top (px)', exact: true })).toHaveValue(String(Math.round(visible.y * 100) / 100));
  expect(outside).toEqual([]);
});

test('reframes a portrait replacement with a physical drag and first apply tap at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { photos } = await openCropFixture(page, [.05], 'zh');
    const replacement = await portraitForReplacement(page);
    await photos.first().tap();
    await button(page, '替换图片').tap();
    const review = page.getByRole('dialog', { name: '替换图片', exact: true });
    await review.getByLabel('选择替换图片文件', { exact: true }).setInputFiles(replacement);
    const frame = button(review, '移动裁剪框');
    const before = await frame.evaluate((element) => parseFloat(element.style.top));
    const position = async (control) => {
      await control.scrollIntoViewIfNeeded();
      const point = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
      });
      expect(point.hit).toBe(true);
      return point;
    };
    const { x, y } = await position(frame);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x, y: y + 24 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const after = await frame.evaluate((element) => parseFloat(element.style.top));
    expect(after - before).toBeGreaterThan(5);
    expect(await review.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThan(2);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('replace-photo-320.png') });
    const apply = await position(button(review, '应用替换'));
    await page.touchscreen.tap(apply.x, apply.y);
    await expect(review).toHaveCount(0);
    const saved = await download(page, '保存可编辑文件');
    const project = await openDrawingFile(new File([saved.bytes], saved.name));
    const [item] = projectPages(project.entries[0])[0].objects;
    expect(item.imageCrop.top * 100).toBeCloseTo(after, 4);
    expect(item.imageCrop.radius).toBe(.05);
    expect(pictureFrame(item)).toEqual([40, 30, 137, 91]);
    await button(page, '撤销绘图').tap();
    await expect(button(page, '撤销绘图')).toBeDisabled();
  } finally { await context.close(); }
});

test('exports the replaced photo and original neighbor to native slides, draw.io and a PNG figure', async ({ page }, evidence) => {
  const { bytes, photos } = await openCropFixture(page, [.5, 0], 'en', undefined, { withConnector: true });
  const replacement = await portraitForReplacement(page);
  await photos.first().click();
  await button(page, 'Replace image').click();
  const review = page.getByRole('dialog', { name: 'Replace image', exact: true });
  const transfer = await pictureTransfer(page, replacement);
  await button(review, 'Choose local image').evaluate((element, source) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    event.clipboardData.items.add(source.files[0]);
    element.dispatchEvent(event);
  }, transfer);
  await transfer.dispose();
  await button(review, 'Apply replacement').click();
  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  const [current, other] = projectPages(project.entries[0])[0].objects;
  const now = await pictureBytes(project, current);
  expect(await pictureBytes(project, other)).toEqual(bytes);
  expect(now).not.toEqual(bytes);
  async function figure(format, action, options) {
    await button(page, 'Export').click();
    await button(page, format).click();
    await options?.();
    return download(page, action);
  }
  const deck = await figure('PowerPoint (PPTX)', 'Download PPTX');
  const slideZip = new ZipReader(new BlobReader(new Blob([deck.bytes])));
  try {
    const contents = await slideZip.getEntries();
    const slide = await contents.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    const coords = ['left', 'top', 'right', 'bottom'].map((side) => Math.round(current.imageCrop[side] * 100000));
    expect(slide).toContain('<a:srcRect l="' + coords[0] + '" t="' + coords[1] + '" r="' + coords[2] + '" b="' + coords[3] + '"/>');
    const picture = slide.match(/<p:pic>[\s\S]*?<\/p:pic>/)[0];
    expect(picture).toContain('<a:custGeom>');
    expect(picture.match(/<a:cubicBezTo>/g)).toHaveLength(4);
    expect(slide).toContain('<a:stCxn');
    const media = await Promise.all(contents.filter(({ filename }) => filename.startsWith('ppt/media/')).map(
      async (entry) => Buffer.from(await (await entry.getData(new BlobWriter())).arrayBuffer())));
    expect(media).toHaveLength(2);
    expect(media).toContainEqual(now);
    expect(media).toContainEqual(bytes);
  } finally { await slideZip.close(); }
  const drawio = await figure('draw.io', 'Download editable file');
  const markup = drawio.bytes.toString();
  expect(markup).toContain(now.toString('base64'));
  expect(markup).toContain(bytes.toString('base64'));
  expect(markup).toContain(' round 50%)');
  const svg = await figure('SVG', 'Download figure', () => page.getByLabel('Transparent background', { exact: true }).check());
  expect(svg.bytes.toString()).toContain(now.toString('base64'));
  const view = svg.bytes.toString().match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  const png = await figure('PNG', 'Download figure', async () => {
    await page.getByLabel('Image size').selectOption('pixels');
    await page.getByLabel('Width (px)').fill('800');
    await page.getByLabel('Transparent background', { exact: true }).check();
  });
  const pixels = await page.evaluate(async ({ data, view, sample }) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const [x, y, width, height] = view;
    return sample.map(([px, py]) => [...context.getImageData(
      Math.round((px - x) / width * canvas.width), Math.round((py - y) / height * canvas.height), 1, 1).data]);
  }, { data: png.bytes.toString('base64'), view, sample: [[44, 34], [80, 60], [265, 60]] });
  expect(pixels).toEqual([[0,0,0,0], [239,183,58,255], [50,148,119,255]]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('photo-replacement.pptx'), deck.bytes);
    await writeFile(evidence.outputPath('photo-replacement.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('photo-replacement.svg'), svg.bytes);
    await writeFile(evidence.outputPath('photo-replacement.png'), png.bytes);
    await writeFile(evidence.outputPath('photo-replacement.strata-diagram'), saved.bytes);
    const pdf = await figure('PDF', 'Download figure', () => page.getByLabel('Figure width').selectOption('85'));
    await writeFile(evidence.outputPath('photo-replacement.pdf'), pdf.bytes);
  }
});

const horizontalPictureFlip = { horizontal: true, vertical: false };
const bothPictureFlips = { horizontal: true, vertical: true };

test('flips a selected picture with one undo and edits the oriented source crop after reopening', async ({ page, baseURL }, evidence) => {
  const origin = new URL(baseURL).origin;
  const outside = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && request.method() === 'GET') return route.continue();
    outside.push([request.method(), request.url()]);
    return route.abort();
  });
  const { photos, bytes } = await openCropFixture(page, [.5, .05], 'en', undefined, { withConnector: true });
  const flip = button(page, 'Rotate or flip');
  const photo = photos.first(), other = photos.nth(1);
  const connection = objects(page, 'edge').locator('path[d]').first();
  const route = await connection.getAttribute('d');
  const selectedPath = objects(page, 'image').first().locator('clipPath path');
  const outline = await selectedPath.getAttribute('d');
  await expect(flip).toHaveCount(0);
  await photo.click();
  await flip.click();
  const review = page.getByRole('dialog', { name: 'Rotate or flip', exact: true });
  const horizontal = button(review, 'Flip horizontally'), vertical = button(review, 'Flip vertically');
  const apply = button(review, 'Apply orientation');
  await expect(button(review, 'Left 90°')).toBeFocused();
  await expect(apply).toBeDisabled();
  await horizontal.press('Space');
  await expect(review.locator('image')).toHaveAttribute('transform', 'matrix(-1 0 0 1 137 0)');
  await expect(photo).not.toHaveAttribute('transform', /matrix/);
  await review.press('Escape');
  await expect(flip).toBeFocused();
  await expect(button(page, 'Undo drawing')).toBeDisabled();

  await flip.click();
  await horizontal.click();
  await vertical.click();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('flip-picture-desktop.png') });
  await apply.click();
  await expect(review).toHaveCount(0);
  await expect(flip).toBeFocused();
  const transform = 'matrix(-1 0 0 -1 217 151)';
  await expect(photo).toHaveAttribute('transform', transform);
  await expect(other).not.toHaveAttribute('transform', /matrix/);
  await expect(selectedPath).toHaveAttribute('d', outline);
  await expect(connection).toHaveAttribute('d', route);
  await button(page, 'Undo drawing').click();
  await expect(photo).not.toHaveAttribute('transform', /matrix/);
  await expect(button(page, 'Undo drawing')).toBeDisabled();
  await button(page, 'Redo drawing').click();
  const saved = await download(page, 'Save editable file');
  const data = await openDrawingFile(new File([saved.bytes], saved.name));
  const [a, b] = projectPages(data.entries[0])[0].objects;
  expect(pictureFrame(a)).toEqual([40,30,137,91]);
  expect(a.imageFlip).toEqual(bothPictureFlips);
  expect(b.imageFlip).toBeUndefined();
  expect(a.asset).toBe(b.asset);
  expect(data.assets.size).toBe(1);
  expect(await pictureBytes(data, a)).toEqual(bytes);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(photo).toHaveAttribute('transform', transform);
  await photo.click();
  await button(page, 'Crop image').click();
  const crop = page.getByRole('dialog', { name: 'Crop image', exact: true });
  const left = crop.getByRole('spinbutton', { name: 'Left (px)', exact: true });
  await expect(left).toHaveValue('66');
  await expect(crop.getByRole('spinbutton', { name: 'Top (px)', exact: true })).toHaveValue('46');
  await expect(crop.getByRole('img', { name: 'Original image for cropping' })).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)');
  await left.fill('76');
  await left.press('Tab');
  await button(crop, 'Apply crop').click();
  const edited = await download(page, 'Save editable file');
  const updated = await openDrawingFile(new File([edited.bytes], edited.name));
  const [changed, neighboring] = projectPages(updated.entries[0])[0].objects;
  expect(changed.x).toBeCloseTo(50, 7);
  expect(changed.width).toBeCloseTo(137, 7);
  expect(imageCropPixels(changed.imageCrop, photoSize).x).toBeCloseTo(27, 7);
  expect(changed.imageFlip).toEqual(bothPictureFlips);
  expect(await pictureBytes(updated, neighboring)).toEqual(bytes);
  const replacement = await portraitForReplacement(page);
  await button(page, 'Replace image').click();
  const replaceReview = page.getByRole('dialog', { name: 'Replace image', exact: true });
  await replaceReview.getByLabel('Choose replacement image file').setInputFiles(replacement);
  await expect(replaceReview.getByRole('img', { name: 'Replacement image preview' }))
    .toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)');
  await button(replaceReview, 'Apply replacement').click();
  const replaced = await download(page, 'Save editable file');
  const newProject = await openDrawingFile(new File([replaced.bytes], replaced.name));
  const [newPicture] = projectPages(newProject.entries[0])[0].objects;
  expect(newPicture.imageFlip).toEqual(bothPictureFlips);
  expect(newProject.assets.get(newPicture.asset).height).toBe(280);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('mirrored-picture-edited.strata-diagram'), edited.bytes);
});

test('toggles a mirrored picture and drags its crop by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { photos } = await openCropFixture(page, [0], 'zh');
    const photo = photos.first();
    await photo.tap();
    await button(page, '旋转与翻转').tap();
    const flip = page.getByRole('dialog', { name: '旋转与翻转', exact: true });
    const point = async (control) => {
      await control.scrollIntoViewIfNeeded();
      const position = await control.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
      });
      expect(position.hit).toBe(true);
      return position;
    };
    const tap = async (control) => {
      const { x, y } = await point(control);
      await page.touchscreen.tap(x, y);
    };
    await tap(button(flip, '水平翻转'));
    await expect(button(flip, '水平翻转')).toHaveAttribute('aria-pressed', 'true');
    expect(await flip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('mirror-picture-320.png') });
    await tap(button(flip, '应用调整'));
    await expect(flip).toHaveCount(0);
    await expect(photo).toHaveAttribute('transform', 'matrix(-1 0 0 1 217 0)');
    await tap(button(page, '裁剪图片'));
    const crop = page.getByRole('dialog', { name: '裁剪图片', exact: true });
    const corner = button(crop, '左上角裁剪角点');
    const { x, y } = await point(corner);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x + 20, y: y + 10 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const moved = Number(await crop.getByRole('spinbutton', { name: '距左边（像素）' }).inputValue());
    expect(moved).toBeGreaterThan(75);
    await tap(button(crop, '应用裁剪'));
    await expect(crop).toHaveCount(0);
    const stored = await download(page, '保存可编辑文件');
    const opened = await openDrawingFile(new File([stored.bytes], stored.name));
    const [item] = projectPages(opened.entries[0])[0].objects;
    expect(item.imageFlip).toEqual(horizontalPictureFlip);
    expect(item.imageCrop.right * photoSize.width).toBeCloseTo(moved, 2);
    await button(page, '撤销绘图').tap();
    await expect(photo).toHaveAttribute('transform', 'matrix(-1 0 0 1 217 0)');
  } finally { await context.close(); }
});

test('delivers mirrored pictures and stable connector sites to PowerPoint, draw.io and Excalidraw', async ({ page }, evidence) => {
  const { photos, bytes } = await openCropFixture(page, [.5, 0, 0], 'en', undefined, {
    withConnector: true, targetRatio: .5, flips: [bothPictureFlips, horizontalPictureFlip],
  });
  await expect(photos.first()).toHaveAttribute('transform', /matrix\(-1 0 0 -1/);
  const port = objects(page, 'edge').locator('path[d]').first();
  const route = await port.getAttribute('d');
  expect(route).toMatch(/^M /);
  async function figure(format, action) {
    await button(page, 'Export').click();
    await button(page, format).click();
    return download(page, action);
  }
  const deck = await figure('PowerPoint (PPTX)', 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([deck.bytes])));
  try {
    const entries = await zip.getEntries();
    const slide = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(slide).toContain('<a:xfrm flipH="1" flipV="1">');
    expect(slide).toContain('<a:stCxn id="2" idx="4"/><a:endCxn id="3" idx="3"/>');
    expect(slide).toContain('name="px4" fmla="*/ w 2289 100000"');
    expect(slide).toContain('name="py4" fmla="*/ h 65000 100000"');
    const media = entries.filter(({ filename }) => filename.startsWith('ppt/media/'));
    expect(media).toHaveLength(1);
    expect(Buffer.from(await (await media[0].getData(new BlobWriter())).arrayBuffer())).toEqual(bytes);
  } finally { await zip.close(); }
  const drawio = await figure('draw.io', 'Download editable file');
  const drawioXml = drawio.bytes.toString();
  expect(drawioXml).toContain('round 50%);flipH=1;flipV=1;');
  // Preserve the mirrored crop's normalized connection site at export precision.
  expect(drawioXml).toContain('exitX=0.0228901;exitY=0.65;exitPerimeter=0;');
  const excal = await figure('Excalidraw', 'Download editable file');
  const scene = JSON.parse(excal.bytes.toString());
  const [ellipse, rectangle, original] = scene.elements.filter(({ type }) => type === 'image');
  expect(ellipse.crop).toBeNull();
  expect(ellipse.scale).toEqual([1, 1]);
  expect(rectangle.scale).toEqual([-1, 1]);
  expect(rectangle.crop.x).toBeCloseTo(37, 7);
  expect(original.scale).toEqual([1, 1]);
  expect(original.fileId).toBe(rectangle.fileId);
  expect(Buffer.from(scene.files[rectangle.fileId].dataURL.split(',')[1], 'base64')).toEqual(bytes);
  const firstPixel = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = png;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(30, 20, 1, 1).data];
  }, scene.files[ellipse.fileId].dataURL);
  expect(firstPixel).toEqual([158,68,97,255]);

  async function openConverted(file, title) {
    await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: file.name, mimeType: 'application/octet-stream', buffer: file.bytes });
    const review = page.getByRole('dialog', { name: title, exact: true });
    await button(review, 'Open as new drawing').click();
    await expect(review).toBeHidden();
    return download(page, 'Save editable file');
  }
  const drawioSave = await openConverted(drawio, 'Open draw.io drawing');
  const reopened = await openDrawingFile(new File([drawioSave.bytes], drawioSave.name));
  const reopenedItems = projectPages(reopened.entries[0])[0].objects;
  const reopenedPhotos = reopenedItems.filter(item => item.kind === 'image');
  expect(reopenedPhotos.map(item => item.imageFlip)).toEqual([bothPictureFlips, horizontalPictureFlip, undefined]);
  const edge = reopenedItems.find(item => item.kind === 'edge');
  expect(edge.from.port.side).toBe('right');
  expect(edge.from.port.ratio).toBeCloseTo(.35, 3);
  expect(edge.to.port.side).toBe('left');
  expect(edge.to.port.ratio).toBeCloseTo(.5, 3);
  const excalSave = await openConverted(excal, 'Open Excalidraw drawing');
  const excalProject = await openDrawingFile(new File([excalSave.bytes], excalSave.name));
  const [, mirroredRectangle] = projectPages(excalProject.entries[0])[0].objects.filter(item => item.kind === 'image');
  expect(mirroredRectangle.imageFlip).toEqual(horizontalPictureFlip);
  expect(imageCropPixels(mirroredRectangle.imageCrop, photoSize).x).toBeCloseTo(37, 7);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('mirrored-pictures.pptx'), deck.bytes);
    await writeFile(evidence.outputPath('mirrored-pictures.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('mirrored-pictures.excalidraw'), excal.bytes);
  }
});

test('renders the same mirrored source window in SVG, PNG, PDF and a smaller figure panel', async ({ page }, evidence) => {
  const panel = { id: 1, name: 'Photo detail', label: '', x: 40, y: 30, width: 100, height: 91 };
  await openCropFixture(page, [.5, 0, 0], 'en', [panel], { withConnector: true, flips: [bothPictureFlips, horizontalPictureFlip] });
  async function figure(format, options) {
    await button(page, 'Export').click();
    await button(page, format).click();
    await options?.();
    return download(page, 'Download figure');
  }
  const transparent = () => page.getByLabel('Transparent background', { exact: true }).check();
  const svg = await figure('SVG', transparent);
  const view = svg.bytes.toString().match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  expect(svg.bytes.toString()).toContain('transform="matrix(-1 0 0 -1 217 151)"');
  const png = await figure('PNG', async () => {
    await page.getByLabel('Image size').selectOption('pixels');
    await page.getByLabel('Width (px)').fill('800');
    await transparent();
  });
  const values = await page.evaluate(async ({ data, view }) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const [x, y, width, height] = view;
    return [[44, 34], [70, 50], [254, 50], [438, 50]].map(([px, py]) => [...context.getImageData(
      Math.round((px - x) / width * canvas.width), Math.round((py - y) / height * canvas.height), 1, 1).data]);
  }, { data: png.bytes.toString('base64'), view });
  expect(values).toEqual([[0,0,0,0], [158,68,97,255], [213,139,50,255], [50,148,119,255]]);
  const pdf = await figure('PDF', () => page.getByLabel('Figure width').selectOption('85'));
  const parsed = await PDFDocument.load(pdf.bytes);
  const streams = parsed.getPage(0).node.Contents();
  const raw = streams.asArray().map((stream) => Buffer.from(decodePDFRawStream(parsed.context.lookup(stream)).decode()).toString()).join('\n');
  expect(raw).toMatch(/-[\d.]+ 0 0 -[\d.]+ 0 0 cm/);
  const detail = await figure('SVG', async () => {
    await page.getByLabel('Export area').selectOption('1');
    await transparent();
  });
  expect(detail.bytes.toString()).not.toContain('transform="matrix');
  expect(detail.bytes.toString()).toContain('data:image/png;base64,');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [name, file] of Object.entries({ svg, png, pdf, 'panel.svg': detail })) {
      await writeFile(evidence.outputPath('mirrored-figure.' + name), file.bytes);
    }
  }
});

test('turns a cropped picture around its center and moves one connector endpoint in one undo', async ({ page }, evidence) => {
  const { photos, bytes } = await openCropFixture(page, [.5, 0], 'en', undefined, { withConnector: true, flips: [bothPictureFlips] });
  const action = button(page, 'Rotate or flip');
  const review = page.getByRole('dialog', { name: 'Rotate or flip', exact: true });
  const edge = objects(page, 'edge').locator('path[d]').first();
  const before = await edge.getAttribute('d');

  await expect(action).toHaveCount(0);
  await photos.first().click();
  await action.click();
  await button(review, 'Right 90°').click();
  await expect(review.locator('svg[role="img"]')).toHaveAttribute('viewBox', '0 0 91 137');
  await expect(review.locator('image')).toHaveAttribute('transform', 'matrix(0 -1 1 0 -23 114)');
  await expect(edge).toHaveAttribute('d', before);
  await review.press('Escape');
  await expect(action).toBeFocused();
  await expect(button(page, 'Undo drawing')).toBeDisabled();

  await action.click();
  for (let turn = 0; turn < 4; turn++) await button(review, 'Left 90°').click();
  await expect(button(review, 'Apply orientation')).toBeDisabled();
  await button(review, 'Right 90°').click();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('turn-picture-desktop.png') });
  await button(review, 'Apply orientation').click();
  await expect(action).toBeFocused();
  const rotation = 'matrix(0 -1 1 0 33 184)';
  await expect(photos.first()).toHaveAttribute('transform', rotation);
  await expect(edge).not.toHaveAttribute('d', before);
  await button(page, 'Undo drawing').click();
  await expect(edge).toHaveAttribute('d', before);
  await expect(button(page, 'Undo drawing')).toBeDisabled();
  await button(page, 'Redo drawing').click();
  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  const [picture, neighbor, connector] = projectPages(project.entries[0])[0].objects;
  expect(pictureFrame(picture)).toEqual([63, 7, 91, 137]);
  expect(pictureFrame(neighbor)).toEqual([224, 30, 137, 91]);
  expect(picture.imageRotation).toBe(90);
  expect(connector.from.port).toEqual({ id: picture.id, side: 'bottom', ratio: .65 });
  expect(connector.from.point[0]).toBeCloseTo(122.15, 2);
  expect(connector.from.point[1]).toBeCloseTo(140.86, 2);
  expect(connector.to).toEqual(throughPort(neighbor, 'left', .65));
  expect(picture.asset).toBe(neighbor.asset);
  expect(await pictureBytes(project, picture)).toEqual(bytes);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('turned-picture.strata-diagram'), saved.bytes);

  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(photos.first()).toHaveAttribute('transform', rotation);
  await photos.first().click();
  await button(page, 'Crop image').click();
  const crop = page.getByRole('dialog', { name: 'Crop image', exact: true });
  const left = crop.getByRole('spinbutton', { name: 'Left (px)', exact: true });
  await expect(left).toHaveValue('23');
  await expect(crop.getByRole('spinbutton', { name: 'Top (px)', exact: true })).toHaveValue('66');
  await expect(crop.getByRole('spinbutton', { name: 'Width (px)', exact: true })).toHaveValue('91');
  await expect(crop.getByRole('spinbutton', { name: 'Height (px)', exact: true })).toHaveValue('137');
  await left.fill('29');
  await left.press('Tab');
  await button(crop, 'Apply crop').click();
  const edited = await download(page, 'Save editable file');
  const updated = await openDrawingFile(new File([edited.bytes], edited.name));
  expect(imageCropPixels(projectPages(updated.entries[0])[0].objects[0].imageCrop, photoSize).y).toBeCloseTo(29, 7);

  const replacement = await portraitForReplacement(page);
  await button(page, 'Replace image').click();
  const replace = page.getByRole('dialog', { name: 'Replace image', exact: true });
  await replace.getByLabel('Choose replacement image file').setInputFiles(replacement);
  await expect(replace.getByRole('img', { name: 'Replacement image preview' })).toHaveCSS('transform', 'matrix(0, -1, 1, 0, 0, 0)');
  await button(replace, 'Apply replacement').click();
  const replaced = await download(page, 'Save editable file');
  const reopened = await openDrawingFile(new File([replaced.bytes], replaced.name));
  const [changed, other] = projectPages(reopened.entries[0])[0].objects;
  const window = imageCropPixels(changed.imageCrop, reopened.assets.get(changed.asset));
  expect(window.width / window.height).toBeCloseTo(137 / 91, 8);
  expect(changed.imageRotation).toBe(90);
  expect(changed.imageFlip).toEqual(bothPictureFlips);
  expect(changed.x).toBeCloseTo(69, 7);
  expect(await pictureBytes(reopened, other)).toEqual(bytes);
});

test('keeps a protected connection fixed while reviewing image orientation', async ({ page }) => {
  const { photos } = await openCropFixture(page, [.5, 0], 'en', undefined, { withConnector: true, lockedConnector: true });
  const connector = objects(page, 'edge').locator('path[d]').first();
  const before = await connector.getAttribute('d');
  await photos.first().click();
  await button(page, 'Rotate or flip').click();
  const review = page.getByRole('dialog', { name: 'Rotate or flip', exact: true });
  const apply = button(review, 'Apply orientation');
  await button(review, 'Left 90°').click();
  await expect(review.getByRole('status').filter({ hasText: 'Show and unlock the connected layers' })).toBeVisible();
  await expect(apply).toBeDisabled();
  await button(review, 'Right 90°').click();
  await button(review, 'Flip horizontally').click();
  await apply.click();
  await expect(connector).toHaveAttribute('d', before);
  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  const [picture, , edge] = projectPages(project.entries[0])[0].objects;
  expect(picture.imageRotation).toBeUndefined();
  expect(picture.imageFlip).toEqual(horizontalPictureFlip);
  expect(edge.layerId).toBe(1);
});

test('turns and mirrors a picture on a 320 pixel touch screen and edits the visible crop', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { photos } = await openCropFixture(page, [.05], 'zh');
    const point = async (control) => {
      await control.scrollIntoViewIfNeeded();
      const result = await control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)), height: box.height };
      });
      expect(result.hit).toBe(true);
      return result;
    };
    const tap = async (control) => {
      const { x, y, height } = await point(control);
      expect(height).toBeGreaterThanOrEqual(44);
      await page.touchscreen.tap(x, y);
    };
    await photos.first().tap();
    await button(page, '旋转与翻转').tap();
    const review = page.getByRole('dialog', { name: '旋转与翻转', exact: true });
    await tap(button(review, '左转 90°'));
    await tap(button(review, '水平翻转'));
    await expect(button(review, '水平翻转')).toHaveAttribute('aria-pressed', 'true');
    expect(await review.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThan(2);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('turn-picture-320.png') });
    await tap(button(review, '应用调整'));
    await expect(review).toHaveCount(0);
    await button(page, '裁剪图片').tap();
    const crop = page.getByRole('dialog', { name: '裁剪图片', exact: true });
    const left = crop.getByRole('spinbutton', { name: '距左边（像素）', exact: true });
    await expect(left).toHaveValue('46');
    await expect(crop.getByRole('spinbutton', { name: '距顶部（像素）', exact: true })).toHaveValue('66');
    const { x, y } = await point(button(crop, '左上角裁剪角点'));
    const input = await context.newCDPSession(page);
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x + 18, y: y + 9 }] });
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const margin = Number(await left.inputValue());
    expect(margin).toBeGreaterThan(52);
    await tap(button(crop, '应用裁剪'));
    await expect(crop).toHaveCount(0);
    const saved = await download(page, '保存可编辑文件');
    const project = await openDrawingFile(new File([saved.bytes], saved.name));
    const [picture] = projectPages(project.entries[0])[0].objects;
    expect(picture.imageRotation).toBe(270);
    expect(picture.imageFlip).toEqual({ horizontal: false, vertical: true });
    expect(picture.imageCrop.bottom * photoSize.height).toBeCloseTo(margin, 2);
  } finally {
    await context.close();
  }
});

test('exports turned pictures with native bindings and matching SVG PNG and PDF geometry', async ({ page }, evidence) => {
  const panel = { id: 1, name: 'Turned detail', label: '', x: 63, y: 7, width: 75, height: 116 };
  const { photos, bytes } = await openCropFixture(page, [.5, 0, 0], 'en', [panel],
    { withConnector: true, targetRatio: .5, flips: [bothPictureFlips, horizontalPictureFlip] });
  for (let index = 0; index < 2; index++) {
    await photos.nth(index).click();
    await button(page, 'Rotate or flip').click();
    const review = page.getByRole('dialog', { name: 'Rotate or flip', exact: true });
    await button(review, 'Right 90°').click();
    await button(review, 'Apply orientation').click();
  }
  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  const [ellipse, rectangle, untouched, attached] = projectPages(project.entries[0])[0].objects;
  expect(pictureFrame(rectangle)).toEqual([247, 7, 91, 137]);
  expect(attached.to.port).toEqual({ id: rectangle.id, side: 'top', ratio: .5 });
  async function figure(format, action, settings = async () => {}) {
    await button(page, 'Export').click();
    await button(page, format).click();
    await settings();
    return download(page, action);
  }
  const deck = await figure('PowerPoint (PPTX)', 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([deck.bytes])));
  try {
    const files = await zip.getEntries();
    const slide = await files.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(slide).toContain('<a:xfrm rot="5400000" flipH="1" flipV="1">');
    expect(slide).toContain('<a:xfrm rot="5400000" flipH="1">');
    expect(slide).toContain('<a:stCxn id="2" idx="4"/>');
    expect(slide).toContain('<a:endCxn id="3" idx="3"/>');
    const media = files.filter(({ filename }) => filename.startsWith('ppt/media/'));
    expect(media).toHaveLength(1);
    expect(Buffer.from(await (await media[0].getData(new BlobWriter())).arrayBuffer())).toEqual(bytes);
  } finally { await zip.close(); }
  const drawio = await figure('draw.io', 'Download editable file');
  expect(drawio.bytes.toString()).toContain('direction=south;flipV=1;');
  const excal = await figure('Excalidraw', 'Download editable file');
  const scene = JSON.parse(excal.bytes);
  const [baked, editable, unrotated] = scene.elements.filter(({ type }) => type === 'image');
  expect([baked.width, baked.height, baked.angle, baked.crop]).toEqual([91, 137, 0, null]);
  expect([editable.width, editable.height, editable.angle, editable.scale]).toEqual([137, 91, Math.PI / 2, [-1, 1]]);
  expect(editable.fileId).toBe(unrotated.fileId);
  expect(scene.elements.find(({ type }) => type === 'arrow').endBinding.fixedPoint).toEqual([0, .5]);
  const svg = await figure('SVG', 'Download figure', () => page.getByLabel('Transparent background').check());
  const png = await figure('PNG', 'Download figure', async () => {
    await page.getByLabel('Image size').selectOption('pixels');
    await page.getByLabel('Width (px)').fill('800');
    await page.getByLabel('Transparent background').check();
  });
  const pdf = await figure('PDF', 'Download figure', () => page.getByLabel('Figure width').selectOption('85'));
  const detail = await figure('SVG', 'Download figure', () => page.getByLabel('Export area').selectOption('1'));
  const markup = svg.bytes.toString();
  expect(markup).toContain('transform="matrix(0 -1 1 0 33 184)"');
  expect(detail.bytes.toString()).not.toContain('transform="matrix');
  const view = markup.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  const samples = await page.evaluate(async ({ data, view }) => {
    const decoded = new Image();
    decoded.src = 'data:image/png;base64,' + data;
    await decoded.decode();
    const canvas = document.createElement('canvas');
    canvas.width = decoded.naturalWidth;
    canvas.height = decoded.naturalHeight;
    const pixels = canvas.getContext('2d');
    pixels.drawImage(decoded, 0, 0);
    const [x, y, width, height] = view;
    return [[65, 9], [134, 37], [318, 37], [438, 50]].map(([px, py]) => [...pixels.getImageData(
      Math.round((px - x) / width * canvas.width), Math.round((py - y) / height * canvas.height), 1, 1).data]);
  }, { data: png.bytes.toString('base64'), view });
  expect(samples).toEqual([[0,0,0,0], [158,68,97,255], [213,139,50,255], [50,148,119,255]]);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: drawio.name, mimeType: 'text/xml', buffer: drawio.bytes });
  await button(page.getByRole('dialog', { name: 'Open draw.io drawing', exact: true }), 'Open as new drawing').click();
  const returned = await download(page, 'Save editable file');
  const reopened = await openDrawingFile(new File([returned.bytes], returned.name));
  const items = projectPages(reopened.entries[0])[0].objects;
  const photosBack = items.filter(({ kind }) => kind === 'image');
  expect(photosBack.map(({ imageRotation, imageFlip }) => [imageRotation, imageFlip])).toEqual(
    [[90, bothPictureFlips], [90, horizontalPictureFlip], [undefined, undefined]]);
  expect(photosBack.map(({ width, height }) => [width, height])).toEqual([ellipse, rectangle, untouched].map(({ width, height }) => [width, height]));
  const edgeBack = items.find(({ kind }) => kind === 'edge');
  expect(edgeBack.from.port).toMatchObject({ side: 'bottom' });
  expect(edgeBack.from.port.ratio).toBeCloseTo(.65, 3);
  expect(edgeBack.to.port).toMatchObject({ side: 'top', ratio: .5 });
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [name, file] of Object.entries({ pptx: deck, drawio, excalidraw: excal, svg, png, pdf, 'panel.svg': detail })) {
      await writeFile(evidence.outputPath('turned-pictures.' + name), file.bytes);
    }
  }
});


test('crops by source pixels and restores the original after reopening an editable picture', async ({ page, baseURL }, evidence) => {
  const outside = [];
  const origin = new URL(baseURL).origin;
  await page.route('**/*', (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && request.method() === 'GET') return route.continue();
    outside.push([request.method(), request.url()]);
    return route.abort();
  });
  const { bytes, photos } = await openCropFixture(page, [null]);
  const photo = photos.first();
  const clickCrop = () => button(page, 'Crop image').click();
  const review = page.getByRole('dialog', { name: 'Crop image', exact: true });
  await expect(button(page, 'Crop image')).toHaveCount(0);
  await photo.click();
  await expect(button(page, 'Download image')).toBeVisible();
  await clickCrop();
  await cropFields(review);
  await button(review, 'Rounded').click();
  await button(review, 'Cancel').click();
  await expect(photo).not.toHaveAttribute('clip-path', /url/);
  await expect(button(page, 'Crop image')).toBeFocused();
  await clickCrop();
  await cropFields(review);
  await button(review, 'Rounded').click();
  await button(review, 'Apply crop').click();
  await expect(photo).toHaveAttribute('clip-path', /url/);
  await expect(photo).toHaveAttribute('width', '240');
  const fullImage = await download(page, 'Download full image');
  expect(fullImage.name).toBe('test-picture.png');
  expect(fullImage.bytes).toEqual(bytes);
  await button(page, 'Undo drawing').click();
  await expect(photo).not.toHaveAttribute('clip-path', /url/);
  await button(page, 'Redo drawing').click();
  await expect(photo).toHaveAttribute('clip-path', /url/);
  const saved = await download(page, 'Save editable file');
  const project = await openDrawingFile(new File([saved.bytes], saved.name));
  const [item] = projectPages(project.entries[0])[0].objects;
  expect(item.x).toBeCloseTo(77, 6);
  expect(item.width).toBeCloseTo(137, 6);
  expect(item.imageCrop.radius).toBe(.05);
  expect(project.assets.size).toBe(1);
  const asset = project.assets.get(item.asset);
  expect(Buffer.from(await asset.blob.arrayBuffer())).toEqual(bytes);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('picture-crop-restorable.strata-diagram'), saved.bytes);
  await button(page, 'Close diagram').click();
  await expect(button(page, 'Open drawing file')).toBeEnabled();
  await page.getByLabel('Choose a drawing, template or library file').setInputFiles({
    name: saved.name, mimeType: 'application/zip', buffer: saved.bytes,
  });
  await expect(photo).toHaveAttribute('clip-path', /url/);
  await photo.click();
  await clickCrop();
  await expect(review.getByRole('spinbutton', { name: 'Left (px)', exact: true })).toHaveValue('37');
  await expect(button(review, 'Rounded')).toHaveAttribute('aria-pressed', 'true');
  await button(review, 'Restore full image').click();
  await expect(review.getByRole('spinbutton', { name: 'Width (px)', exact: true })).toHaveValue('240');
  await button(review, 'Apply crop').click();
  await expect(photo).not.toHaveAttribute('clip-path', /url/);
  expect(Number(await photo.getAttribute('x'))).toBeCloseTo(40, 6);
  expect(Number(await photo.getAttribute('height'))).toBeCloseTo(160, 6);
  await button(page, 'Undo drawing').click();
  await expect(photo).toHaveAttribute('clip-path', /url/);
  expect(outside).toEqual([]);
});

test('keeps the selection controls clear of the drawing toolbar on short and narrow phones', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { photos } = await openCropFixture(page, [null]);
    await photos.first().tap();
    const crop = button(page, 'Crop image');
    await expect(crop).toBeVisible();
    for (const [width, height] of [[320, 760], [320, 568], [320, 640], [375, 667], [375, 760], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const result = await crop.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const tools = document.querySelector('.diagram-toolbars').getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        return {
          clear: rect.bottom <= tools.top && tools.bottom <= window.innerHeight,
          hit: [rect.top + 3, rect.bottom - 3].every(y => element.contains(document.elementFromPoint(x, y))),
        };
      });
      expect(result, width + ' by ' + height).toEqual({ clear: true, hit: true });
    }
    await crop.tap();
    await expect(page.getByRole('dialog', { name: 'Crop image', exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('crops an ellipse with a real corner drag and first touch controls at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { photos } = await openCropFixture(page, [null], 'zh');
    const review = page.getByRole('dialog', { name: '裁剪图片', exact: true });
    const physicalPosition = async (control) => {
      await control.scrollIntoViewIfNeeded();
      const point = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
      });
      expect(point.hit).toBe(true);
      return point;
    };
    const physicalTap = async (control) => {
      const { x, y } = await physicalPosition(control);
      await page.touchscreen.tap(x, y);
    };
    await photos.first().tap();
    await physicalTap(button(page, '裁剪图片'));
    await physicalTap(button(review, '椭圆'));
    const corner = review.getByRole('button', { name: '左上角裁剪角点', exact: true });
    const { x, y } = await physicalPosition(corner);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x + 39, y: y + 28 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const left = review.getByRole('spinbutton', { name: '距左边（像素）', exact: true });
    await expect.poll(async () => Number(await left.inputValue())).toBeGreaterThan(20);
    await expect(review.getByRole('button', { name: '椭圆', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await review.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThan(2);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('photo-crop-touch.png') });
    await physicalTap(button(review, '应用裁剪'));
    await expect(review).toHaveCount(0);
    await expect(photos.first()).toHaveAttribute('clip-path', /url/);
    await button(page, '撤销绘图').tap();
    await expect(photos.first()).not.toHaveAttribute('clip-path', /url/);
  } finally { await context.close(); }
});

test('exports native picture masks to slides and draw.io with rectangular Excalidraw cropping', async ({ page }, evidence) => {
  const { bytes, photos } = await openCropFixture(page, [0, .05, .5]);
  const figure = async (format, action) => {
    await button(page, 'Export').click();
    await button(page, format).click();
    return download(page, action);
  };
  const deck = await figure('PowerPoint (PPTX)', 'Download PPTX');
  const slideZip = new ZipReader(new BlobReader(new Blob([deck.bytes])));
  try {
    const contents = await slideZip.getEntries();
    const slide = await contents.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(slide.split('<a:srcRect l="15417" t="14375" r="27500" b="28750"/>')).toHaveLength(4);
    expect(slide.match(/<a:cubicBezTo>/g)).toHaveLength(4);
    expect(slide).toContain('<a:prstGeom prst="ellipse">');
    const media = contents.filter(({ filename }) => filename.startsWith('ppt/media/') && filename.endsWith('.png'));
    expect(media).toHaveLength(1);
    const picture = await media[0].getData(new BlobWriter());
    expect(Buffer.from(await picture.arrayBuffer())).toEqual(bytes);
  } finally { await slideZip.close(); }
  const drawio = await figure('draw.io', 'Download editable file');
  expect(drawio.bytes.toString()).toContain('clipPath=inset(14.375% 27.5% 28.75% 15.416667% round 50%)');
  const excalidraw = await figure('Excalidraw', 'Download editable file');
  const exchange = JSON.parse(excalidraw.bytes.toString());
  expect(exchange.elements[0].crop.x).toBeCloseTo(37, 5);
  expect(exchange.elements[0].crop.naturalWidth).toBe(240);
  expect(exchange.elements[1].crop).toBeNull();
  expect(exchange.elements[2].crop).toBeNull();
  expect(Object.keys(exchange.files)).toHaveLength(3);
  const included = exchange.files[exchange.elements[0].fileId];
  expect(Buffer.from(included.dataURL.split(',')[1], 'base64')).toEqual(bytes);
  const cutout = Buffer.from(exchange.files[exchange.elements[2].fileId].dataURL.split(',')[1], 'base64');
  expect([cutout.readUInt32BE(16), cutout.readUInt32BE(20), cutout[25]]).toEqual([137, 91, 6]);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: drawio.name, mimeType: 'application/xml', buffer: drawio.bytes,
  });
  const review = page.getByRole('dialog', { name: 'Open draw.io drawing', exact: true });
  await button(review, 'Open as new drawing').click();
  await expect(review).toBeHidden();
  await expect(photos).toHaveCount(3);
  await expect(photos.nth(2)).toHaveAttribute('clip-path', /url/);
  const saved = await download(page, 'Save editable file');
  const reopened = await openDrawingFile(new File([saved.bytes], saved.name));
  expect(projectPages(reopened.entries[0])[0].objects.filter(({ kind }) => kind === 'image')
    .map(({ imageCrop }) => imageCrop.radius)).toEqual([0, .05, .5]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('photo-crop-shapes.pptx'), deck.bytes);
    await writeFile(evidence.outputPath('photo-crop-shapes.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('photo-crop-shapes.excalidraw'), excalidraw.bytes);
  }
});

test('renders the same cropped photo in PNG SVG PDF and a smaller named panel', async ({ page }, evidence) => {
  const panels = [{ id: 1, name: 'Photo detail', label: '', x: 40, y: 30, width: 100, height: 91 }];
  await openCropFixture(page, [.5], 'en', panels);
  async function figure(format, options) {
    await button(page, 'Export').click();
    await button(page, format).click();
    await options?.();
    return download(page, 'Download figure');
  }
  const svg = await figure('SVG', () => page.getByLabel('Transparent background', { exact: true }).check());
  const [x, y, width, height] = svg.bytes.toString().match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  expect(svg.bytes.toString()).toContain('clip-path="url(#figure-picture-1)"');
  const png = await figure('PNG', async () => {
    await page.getByLabel('Image size').selectOption('pixels');
    await page.getByLabel('Width (px)').fill('800');
    await page.getByLabel('Transparent background', { exact: true }).check();
  });
  const samples = await page.evaluate(async ({ data, frame }) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = window.document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const [x, y, width, height] = frame;
    return [[44, 34], [93, 66]].map(([px, py]) => [...context.getImageData(
      Math.round((px - x) / width * canvas.width), Math.round((py - y) / height * canvas.height), 1, 1).data]);
  }, { data: png.bytes.toString('base64'), frame: [x, y, width, height] });
  expect(samples).toEqual([[0,0,0,0],[50,148,119,255]]);
  const pdf = await figure('PDF', () => page.getByLabel('Figure width').selectOption('85'));
  const document = await PDFDocument.load(pdf.bytes);
  const contents = document.getPage(0).node.Contents();
  const streams = typeof contents.asArray === 'function' ?
    contents.asArray().map((reference) => document.context.lookup(reference)) : [contents];
  const mark = streams.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString()).join(' ');
  expect(mark.split('\n').filter((line) => line.endsWith(' c'))).toHaveLength(4);
  expect(mark).toContain('W\nn\n');
  const detail = await figure('SVG', () => page.getByLabel('Export area').selectOption('1'));
  expect(detail.bytes.toString()).toContain('viewBox="40 30 100 91"');
  expect(detail.bytes.toString()).toContain('clip-path="url(#figure-panels)"');
  const uri = detail.bytes.toString().split('href="data:image/png;base64,')[1].split('"')[0];
  const section = Buffer.from(uri, 'base64');
  expect([section.readUInt32BE(16), section.readUInt32BE(20), section[25]]).toEqual([100, 91, 6]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('photo-crop-ellipse.svg'), svg.bytes);
    await writeFile(evidence.outputPath('photo-crop-ellipse.png'), png.bytes);
    await writeFile(evidence.outputPath('photo-crop-ellipse.pdf'), pdf.bytes);
    await writeFile(evidence.outputPath('photo-crop-panel.svg'), detail.bytes);
  }
});

test('converts a straight segment to a cubic and moves a new control through save and native delivery', async ({ page, baseURL }, evidence) => {
  const origin = new URL(baseURL).origin;
  const outside = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    if (request.method() === 'GET' && new URL(request.url()).origin === origin) return route.continue();
    outside.push([request.method(), request.url()]);
    return route.abort();
  });
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="435" height="255">' +
    '<path d="M40 170 L210 120 C255 80 305 65 392 155 L362 220" fill="none" stroke="#285d74" stroke-width="5"/></svg>';
  await openPathSample(page, 'Editable line.svg', source);
  const board = canvas(page);
  const outline = board.locator('path[stroke="#285d74"]').first();
  const original = await outline.getAttribute('d');
  const before = readSvgPath(original);
  const [[x, y]] = await positions(page, [[125, 145]]);
  await page.mouse.click(x, y);
  await button(page, 'Edit path').click();
  const edit = page.getByRole('group', { name: 'Path editing', exact: true });
  const action = button(edit, 'Segment type');
  const review = page.getByRole('group', { name: 'Review segment type', exact: true });
  const segment = review.getByRole('combobox', { name: 'Segment', exact: true });
  await page.keyboard.press('c');
  await expect(segment).toBeFocused();
  await segment.selectOption({ label: 'Segment 1 · Line' });
  await expect(review.getByRole('status')).toContainText('The segment stays in place');
  await expect(board.locator('.diagram-segment-marks circle')).toHaveCount(2);
  const preview = await outline.getAttribute('d');
  const commands = readSvgPath(preview);
  expect(commands.map(({ type }) => type).join('')).toBe('MCCL');
  expect(commands[1].values.slice(-2)).toEqual(before[1].values);
  expect(commands[1].values[0]).toBeCloseTo(96.67, 2);
  expect(commands[1].values[2]).toBeCloseTo(153.33, 2);
  expect(commands.slice(2)).toEqual(before.slice(2));
  const draft = await download(page, 'Save editable file');
  const unchanged = (await openDrawingFile(new File([draft.bytes], draft.name))).entries[0];
  expect(shapeGeometry('rectangle', projectPages(unchanged)[0].objects[0])[0].d).toBe(original);
  await segment.focus();
  await page.keyboard.press('Escape');
  await expect(outline).toHaveAttribute('d', original);
  await expect(action).toBeFocused();
  await action.click();
  await page.mouse.click(...(await positions(page, [[125, 145]]))[0]);
  await expect(button(review, 'Make curve')).toBeEnabled();
  await expect(outline).toHaveAttribute('d', preview);
  await page.keyboard.press('Enter');
  await expect(review).toHaveCount(0);
  await expect(board).toBeFocused();
  await page.keyboard.press('Shift+ArrowDown');
  const moved = readSvgPath(await outline.getAttribute('d'));
  expect(moved[1].values[1] - commands[1].values[1]).toBeCloseTo(10, 2);
  expect(moved[1].values.slice(2)).toEqual(commands[1].values.slice(2));
  expect(moved.slice(2)).toEqual(commands.slice(2));
  await button(page, 'Undo drawing').click();
  await expect(outline).toHaveAttribute('d', preview);
  await button(page, 'Undo drawing').click();
  await expect(outline).toHaveAttribute('d', original);
  await button(page, 'Redo drawing').click();
  await button(page, 'Redo drawing').click();
  await button(edit, 'Done').click();
  const saved = await download(page, 'Save editable file');
  const project = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const [item] = projectPages(project)[0].objects;
  expect(readSvgPath(shapeGeometry(item.shape, item)[0].d)).toEqual(moved);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  expect(received.project.pages[0].objects[0].contours[0].commands.map(({ type }) => type).join('')).toBe('MCCL');
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const markup = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(markup.match(/<a:custGeom>/g)).toHaveLength(1);
    expect(markup.match(/<a:cubicBezTo>/g)).toHaveLength(2);
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('converted-curve.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('converted-curve.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('converted-curve.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(button(page, 'Open drawing file')).toBeEnabled();
  await page.getByLabel('Choose a drawing, template or library file', { exact: true }).setInputFiles({
    name: saved.name, mimeType: 'application/json', buffer: saved.bytes,
  });
  await expect(outline).toBeVisible();
  expect(readSvgPath(await outline.getAttribute('d'))).toEqual(moved);
  expect(outside).toEqual([]);
});

test('previews a straightened segment and keeps its connector attached and editable in native files', async ({ page }, evidence) => {
  const frame = { x: 0, y: 0, width: 340, height: 220 };
  const path = { ...boxItem(1, 'shape', 'rectangle', frame,
    { ...diagramDefaults, fill: '#d0ebdf', color: '#285d74', weight: 5 }),
    contours: [fitImportedContour(readSvgPath('M40 140 C105 48 233 44 300 140 L300 200 L40 200 Z'), frame, frame.width, frame.height)] };
  const edge = { ...edgeItem(2, [[170, 68], [170, -40]], { ...diagramDefaults, color: '#98351f' }, [], 0),
    from: throughPort(path, 'top', .5) };
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Curve and attached endpoint', objects: [path, edge],
    settings: { tool: 'select', hintDismissed: true } }], new Map());
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Attached curve.strata-diagram', mimeType: 'application/json', buffer: Buffer.from(await fixture.arrayBuffer()),
  });
  const board = canvas(page);
  await expect(board).toBeVisible();
  const outline = board.locator('path[stroke="#285d74"]').first();
  const connector = board.locator('path[stroke="#98351f"]').first();
  const original = await outline.getAttribute('d');
  const connected = await connector.getAttribute('d');
  await page.mouse.click(...(await positions(page, [[40, 170]]))[0]);
  await button(page, 'Edit path').click();
  const edit = page.getByRole('group', { name: 'Path editing', exact: true });
  await edit.getByRole('combobox', { name: 'Path point', exact: true }).selectOption({ label: 'Control 1 of anchor 1' });
  await button(edit, 'Segment type').click();
  const review = page.getByRole('group', { name: 'Review segment type', exact: true });
  await expect(review.getByRole('combobox', { name: 'Segment', exact: true })).toHaveValue('0-1');
  await expect(review.getByRole('status')).toContainText('The attached connector endpoint will follow the outline');
  const proposed = await outline.getAttribute('d');
  expect(readSvgPath(proposed)).toEqual(readSvgPath('M40 140 L300 140 L300 200 L40 200 Z'));
  expect(readSvgPath(await connector.getAttribute('d'))[0].values).toEqual([170, 140]);
  await expect(board.locator('.diagram-removal-outline [data-original]')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('straightened-preview.png') });
  await button(review, 'Cancel').click();
  await expect(outline).toHaveAttribute('d', original);
  await expect(connector).toHaveAttribute('d', connected);
  await button(edit, 'Segment type').click();
  await button(review, 'Straighten segment').click();
  await expect(outline).toHaveAttribute('d', proposed);
  await button(page, 'Undo drawing').click();
  await expect(connector).toHaveAttribute('d', connected);
  await expect(outline).toHaveAttribute('d', original);
  await button(page, 'Redo drawing').click();
  await expect(outline).toHaveAttribute('d', proposed);
  await button(edit, 'Done').click();
  const saved = await download(page, 'Save editable file');
  const project = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const items = projectPages(project)[0].objects;
  expect(items[1].from.port).toEqual(edge.from.port);
  expect(edgePath(items[1], shapeMap(items))[0]).toEqual([170, 140]);

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const imported = received.project.pages[0].objects;
  const shape = imported.find(({ kind }) => kind === 'shape');
  const link = imported.find(({ kind }) => kind === 'edge');
  expect(shape.contours[0].commands.map(({ type }) => type).join('')).toBe('MLLLZ');
  expect(link.from.port.id).toBe(shape.id);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const markup = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(markup).toContain('<a:custGeom>');
    expect(markup).not.toContain('<a:cubicBezTo>');
    expect(markup).toContain('<a:lnTo>');
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('straightened.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('straightened.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('straightened.pptx'), slide.bytes);
  }
});

test('converts a closing edge after a pinch with first physical taps at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="295" height="270">' +
      '<path d="M30 180 C70 36 138 43 191 146 L248 215 L98 234 Z" fill="#d0ebdf" stroke="#285d74" stroke-width="5"/></svg>';
    await openPathSample(page, '闭合边转曲线.svg', source, true);
    const board = canvas(page);
    const outline = board.locator('path[stroke="#285d74"]').first();
    const original = await outline.getAttribute('d');
    const physicalTap = async (control) => {
      const { x, y, hit } = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
      });
      expect(hit).toBe(true);
      await page.touchscreen.tap(x, y);
    };
    await page.touchscreen.tap(...(await positions(page, [[144, 177]]))[0]);
    await physicalTap(button(page, '编辑路径'));
    const edit = page.getByRole('group', { name: '路径编辑', exact: true });
    const action = button(edit, '线段类型');
    await physicalTap(action);
    const review = page.getByRole('group', { name: '预览线段类型', exact: true });
    const [x, y] = (await positions(page, [[64, 207]]))[0];
    const touch = await context.newCDPSession(page);
    const beforeView = await board.getAttribute('viewBox');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }, { id: 2, x: x + 35, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x - 6, y }, { id: 2, x: x + 45, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board).not.toHaveAttribute('viewBox', beforeView);
    await expect(button(review, '应用转换')).toBeDisabled();
    await expect(outline).toHaveAttribute('d', original);
    const pick = async () => page.touchscreen.tap(...(await positions(page, [[64, 207]]))[0]);
    await pick();
    await expect(review.getByRole('combobox', { name: '线段', exact: true }).locator('option:checked')).toContainText('闭合边');
    const preview = await outline.getAttribute('d');
    const commands = readSvgPath(preview);
    expect(commands.map(({ type }) => type).join('')).toBe('MCLLCZ');
    expect(commands[4].values.slice(-2)).toEqual(commands[0].values);
    await expect(outline).toHaveAttribute('fill', '#d0ebdf');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('curved-closing-edge-touch.png') });
    await physicalTap(button(review, '取消'));
    await expect(outline).toHaveAttribute('d', original);
    await physicalTap(action);
    await pick();
    await physicalTap(button(review, '转为曲线'));
    await expect(review).toHaveCount(0);
    await expect(outline).toHaveAttribute('d', preview);
    await button(page, '撤销绘图').tap();
    await expect(outline).toHaveAttribute('d', original);
  } finally { await context.close(); }
});

test('cuts an open cubic at its midpoint, edits either end, and delivers two editable paths', async ({ page }, evidence) => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="270">' +
    '<path d="M40 148 C90 39 152 30 220 121 L254 139 C295 176 350 233 420 142" fill="none" stroke="#285d74" stroke-width="5"/></svg>';
  await openPathSample(page, 'Cut an open curve.svg', source);
  const board = canvas(page);
  const strokes = board.locator('path[stroke="#285d74"]');
  const original = await strokes.first().getAttribute('d');
  await page.mouse.click(...(await positions(page, [[123.25, 59.5]]))[0]);
  await button(page, 'Edit path').click();
  const tools = page.getByRole('group', { name: 'Path editing', exact: true });
  const cut = page.getByRole('group', { name: 'Review path cut', exact: true });
  const location = cut.getByRole('combobox', { name: 'Cut location', exact: true });
  await board.focus();
  await page.keyboard.press('x');
  await expect(location).toBeFocused();
  await expect(button(cut, 'Apply cut')).toBeDisabled();
  await location.selectOption({ label: 'Segment 1 midpoint' });
  await expect(cut.getByRole('status')).toContainText('coincident cut ends');
  await expect(strokes).toHaveCount(2);
  const preview = await strokes.evaluateAll((elements) => elements.map((path) => path.getAttribute('d')));
  const beforeCommands = readSvgPath(preview[0]);
  const afterCommands = readSvgPath(preview[1]);
  expect(beforeCommands[1].values.slice(4)).toEqual(afterCommands[0].values);
  expect(beforeCommands[1].values.slice(4)).toEqual([123.25, 59.5]);
  expect(afterCommands.map(({ type }) => type).join('')).toBe('MCLC');
  const draft = await download(page, 'Save editable file');
  const unopened = (await openDrawingFile(new File([draft.bytes], draft.name))).entries[0];
  expect(projectPages(unopened)[0].objects).toHaveLength(1);
  await location.focus();
  await page.keyboard.press('Escape');
  await expect(cut).toHaveCount(0);
  await expect(strokes).toHaveCount(1);
  await expect(strokes.first()).toHaveAttribute('d', original);
  await expect(button(tools, 'Cut path')).toBeFocused();

  await button(tools, 'Cut path').click();
  await location.selectOption({ label: 'Segment 1 midpoint' });
  await board.focus();
  await page.keyboard.press('Enter');
  await expect(cut).toHaveCount(0);
  const end = tools.getByRole('combobox', { name: 'Cut endpoint', exact: true });
  await expect(end).toHaveValue('1');
  await page.keyboard.press('ArrowRight');
  await expect(strokes.first()).toHaveAttribute('d', preview[0]);
  let changed = readSvgPath(await strokes.nth(1).getAttribute('d'));
  expect(changed[0].values[0] - afterCommands[0].values[0]).toBeCloseTo(2, 5);
  await button(page, 'Undo drawing').click();
  await expect(strokes.nth(1)).toHaveAttribute('d', preview[1]);
  await end.selectOption({ label: 'Before the cut' });
  await page.keyboard.press('ArrowLeft');
  await expect(strokes.nth(1)).toHaveAttribute('d', preview[1]);
  changed = readSvgPath(await strokes.first().getAttribute('d'));
  expect(changed[1].values[4] - beforeCommands[1].values[4]).toBeCloseTo(-2, 5);
  await button(page, 'Undo drawing').click();
  await expect(strokes.first()).toHaveAttribute('d', preview[0]);
  await button(page, 'Undo drawing').click();
  await expect(strokes).toHaveCount(1);
  await expect(strokes.first()).toHaveAttribute('d', original);
  await button(page, 'Redo drawing').click();
  await expect(strokes).toHaveCount(2);
  await expect(strokes.nth(1)).toHaveAttribute('d', preview[1]);
  await button(tools, 'Done').click();

  const saved = await download(page, 'Save editable file');
  const project = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  expect(projectPages(project)[0].objects.map((item) => shapeGeometry(item.shape, item)[0].d)).toEqual(preview);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const paths = received.project.pages[0].objects.map((item) => readSvgPath(shapeGeometry(item.shape, item)[0].d));
  expect(paths.map((commands) => commands.map(({ type }) => type).join(''))).toEqual(['MC', 'MCLC']);
  expect(paths[0][1].values.slice(-2)).toEqual(paths[1][0].values);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const markup = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(markup.match(/<a:custGeom>/g)).toHaveLength(2);
    expect(markup.match(/<a:cubicBezTo>/g)).toHaveLength(3);
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('cut-open.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('cut-open.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('cut-open.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await expect(button(page, 'Open drawing file')).toBeEnabled();
  await page.getByLabel('Choose a drawing, template or library file', { exact: true }).setInputFiles({
    name: saved.name, mimeType: 'application/json', buffer: saved.bytes,
  });
  await expect(strokes).toHaveCount(2);
  await expect(strokes.first()).toHaveAttribute('d', preview[0]);
  await expect(strokes.nth(1)).toHaveAttribute('d', preview[1]);
});

for (const copy of [
  {
    locale: 'bn',
    anchor: 'অ্যাঙ্কর ৫',
    control: 'অ্যাঙ্কর ৬-এর নিয়ন্ত্রণ বিন্দু ১',
    midpoint: '৫ নম্বর রেখাংশের মধ্যবিন্দু',
    detached: 'সংযোগরেখার ২টি প্রান্ত বিচ্ছিন্ন হয়ে একই জায়গায় থাকবে।',
    moved: 'সংযোগরেখার ৩টি সংযুক্ত প্রান্তবিন্দু সীমারেখার সঙ্গে সরবে।',
    layer: '৪টি উপাদান বেছে নেওয়া হয়েছে',
    group: '১টি গ্রুপ বেছে নেওয়া হয়েছে · ৫টি উপাদান',
  },
  {
    locale: 'id',
    anchor: 'Titik jangkar 5',
    control: 'Titik kendali 1 pada titik jangkar 6',
    midpoint: 'Titik tengah segmen 5',
    detached: '2 ujung konektor akan terlepas dan tetap di posisi semula.',
    moved: '3 ujung konektor yang tersambung akan mengikuti garis luar.',
    layer: '4 objek dipilih',
    group: '1 grup dipilih · berisi 5 objek',
  },
  {
    locale: 'tr',
    anchor: 'Bağlantı noktası 5',
    control: '1. kontrol noktası (bağlantı noktası 6)',
    midpoint: '5. parçanın orta noktası',
    detached: '2 bağlayıcı ucu bulunduğu yerde serbest kalacak.',
    moved: 'Tutturulan 3 bağlayıcı ucu konturu izler.',
    layer: '4 nesne seçildi',
    group: '1 grup seçildi · 5 nesne',
  },
  {
    locale: 'zh-hant',
    anchor: '錨點 5',
    control: '錨點 6 的控制點 1',
    midpoint: '線段 5 的中點',
    detached: '2 個連接線端點會留在原位，成為自由端點。',
    moved: '3 個已附著的連接線端點會隨輪廓移動。',
    layer: '已選取 4 個物件',
    group: '已選取 1 個群組 · 內含 5 個物件',
  },
]) {
  test(`localizes path editing and layer selection counts in ${copy.locale}`, async ({ page }, evidence) => {
    const { messages } = JSON.parse(await readFile(new URL(`../../src/app/locales/${copy.locale}.json`, import.meta.url), 'utf8'));
    const label = (key) => messages[key] ?? key;
    const path = {
      ...boxItem(1, 'shape', 'rectangle', { x: 100, y: 90, width: 530, height: 200 }, { ...diagramDefaults, fill: 'none' }),
      contours: [{ role: 'outline', commands: readSvgPath('M10 40 C15 5 20 30 25 50 L35 35 L45 55 L55 35 C60 20 65 35 70 50 L90 40') }],
    };
    const connectors = [['left', .1], ['right', .2], ['right', .3], ['top', .6], ['bottom', .6]].map(([side, ratio], index) => ({
      ...edgeItem(index + 2, [[100, 100], [250 + 65 * index, 280]], diagramDefaults, [], 0),
      from: throughPort(path, side, ratio),
      layerId: index === 0 ? 3 : 0,
    }));
    const loose = Array.from({ length: 4 }, (_, index) => ({
      ...boxItem(7 + index, 'shape', 'rectangle', { x: 140 + 80 * index, y: 325, width: 42, height: 35 }),
      layerId: 1,
    }));
    const grouped = Array.from({ length: 5 }, (_, index) => ({
      ...boxItem(11 + index, 'shape', 'rectangle', { x: 140 + 80 * index, y: 400, width: 42, height: 35 }),
      layerId: 2, groupIds: [40],
    }));
    const fixture = await packDrawingFile('project', [{
      kind: 'project', name: 'Cut and layer copy',
      objects: [path, ...connectors, ...loose, ...grouped],
      layers: [{ id: 0, name: 'Contour' }, { id: 1, name: 'Loose' }, { id: 2, name: 'Grouped' },
        { id: 3, name: 'Connectors', locked: true }],
      settings: { tool: 'select', hintDismissed: true, view: { x: 0, y: 0, width: 720, height: 530 } },
    }], new Map());
    await page.goto('./?lang=' + copy.locale + '&tool=diagram');
    await page.getByLabel(label('Choose a local file'), { exact: true }).setInputFiles({
      name: 'Cut and layer copy.strata-diagram', mimeType: 'application/zip', buffer: Buffer.from(await fixture.arrayBuffer()),
    });
    await expect(objects(page, 'shape')).toHaveCount(10);
    await page.getByRole('combobox', { name: label('Select an item'), exact: true }).selectOption('1');
    await button(page, label('Edit path')).click();
    const tools = page.getByRole('group', { name: label('Path editing'), exact: true });
    const point = tools.getByRole('combobox', { name: label('Path point'), exact: true });
    const observed = { control: await point.locator('option[value="0-5-2"]').textContent() };
    await point.selectOption('0-5-2');
    await button(tools, label('Segment type')).click();
    const segment = page.getByRole('group', { name: label('Review segment type'), exact: true });
    observed.moved = await segment.getByRole('status').locator('span').last().textContent();
    await button(segment, label('Cancel')).click();
    await button(tools, label('Cut path')).click();
    const cut = page.getByRole('group', { name: label('Review path cut'), exact: true });
    const location = cut.getByRole('combobox', { name: label('Cut location'), exact: true });
    observed.anchor = await location.locator('option[value="p:0-4-0"]').textContent();
    observed.midpoint = await location.locator('option[value="s:4"]').textContent();
    const apply = button(cut, label('Apply cut'));
    await location.selectOption('s:4');
    await expect(cut.getByRole('status')).toHaveText(label('A protected connector needs a new binding at this cut.'));
    await expect(apply).toBeDisabled();
    await button(cut, label('Cancel')).click();
    await button(tools, label('Done')).click();

    const dialog = page.getByRole('dialog', { name: label('Layers'), exact: true });
    await button(page, label('Layers')).click();
    await button(dialog, label('Unlock layer ') + 'Connectors').click();
    await button(dialog, label('Done')).click();
    await button(page, label('Edit path')).click();
    await button(tools, label('Cut path')).click();
    await location.selectOption('s:4');
    observed.detached = await cut.getByRole('status').locator('span').last().textContent();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('localized-cut-review.png') });
    await apply.click();
    await button(tools, label('Done')).click();
    await expect(objects(page, 'shape')).toHaveCount(11);

    const notice = page.locator('.diagram-canvas-notice');
    for (const [name, key] of [['Loose', 'layer'], ['Grouped', 'group']]) {
      await button(page, label('Layers')).click();
      await button(dialog, name).click();
      await button(dialog, label('Select layer items')).click();
      await expect(dialog).toBeHidden();
      observed[key] = await notice.textContent();
    }
    await evidence.attach('localized-path-and-layer-copy', { body: JSON.stringify(observed, null, 2), contentType: 'application/json' });
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('localized-path-and-layer-copy.json'), JSON.stringify(observed, null, 2) + '\n');
    expect(observed).toEqual({
      anchor: copy.anchor, control: copy.control, midpoint: copy.midpoint, detached: copy.detached,
      moved: copy.moved, layer: copy.layer, group: copy.group,
    });
  });
}

test('opens a filled loop by tapping its closing edge after a pinch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="295" height="270">' +
      '<path d="M30 180 C70 36 138 43 191 146 L248 215 L98 234 Z" fill="#d0ebdf" stroke="#285d74" stroke-width="5"/></svg>';
    await openPathSample(page, '闭合轮廓切口.svg', source, true);
    const board = canvas(page);
    const outline = board.locator('path[stroke="#285d74"]').first();
    const original = await outline.getAttribute('d');
    await page.touchscreen.tap(...(await positions(page, [[144, 177]]))[0]);
    await button(page, '编辑路径').tap();
    const tools = page.getByRole('group', { name: '路径编辑', exact: true });
    const cut = page.getByRole('group', { name: '预览断开路径', exact: true });
    const action = button(tools, '断开路径');
    const apply = button(cut, '应用断开');
    const physicalTap = async (control) => {
      const { x, y, hit } = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
      });
      expect(hit).toBe(true);
      await page.touchscreen.tap(x, y);
    };
    await physicalTap(action);
    await cut.getByRole('combobox', { name: '断开位置', exact: true }).selectOption('');
    const middle = async () => (await positions(page, [[64, 207]]))[0];
    const [x, y] = await middle();
    const touch = await context.newCDPSession(page);
    const beforeView = await board.getAttribute('viewBox');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }, { id: 2, x: x + 35, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x - 6, y }, { id: 2, x: x + 45, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board).not.toHaveAttribute('viewBox', beforeView);
    await expect(apply).toBeDisabled();
    await expect(outline).toHaveAttribute('d', original);
    await page.touchscreen.tap(...await middle());
    await expect(cut.getByRole('status')).toContainText('闭合轮廓会打开');
    await expect(board.locator('[data-path-cut]')).toBeVisible();
    const data = readSvgPath(await outline.getAttribute('d'));
    expect(data.map(({ type }) => type).join('')).toBe('MLCLLL');
    expect(data[0].values[0]).toBeCloseTo(64, -1);
    expect(data[0].values[1]).toBeCloseTo(207, -1);
    expect(data[0].values).toEqual(data.at(-1).values);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('open-loop-touch.png') });
    await physicalTap(button(cut, '取消'));
    await expect(outline).toHaveAttribute('d', original);
    await physicalTap(action);
    await page.touchscreen.tap(...await middle());
    await physicalTap(apply);
    await expect(cut).toHaveCount(0);
    const endpoints = tools.getByRole('combobox', { name: '切口端点', exact: true });
    await endpoints.selectOption({ label: '切口前端' });
    await page.keyboard.press('ArrowRight');
    const edited = readSvgPath(await outline.getAttribute('d'));
    expect(edited[0].values).toEqual(data[0].values);
    expect(edited.at(-1).values[0] - edited[0].values[0]).toBeCloseTo(2, 5);
    await button(page, '撤销绘图').tap();
    await button(page, '撤销绘图').tap();
    await expect(outline).toHaveAttribute('d', original);
  } finally { await context.close(); }
});

test('keeps an attached connector with the second cut piece when that piece moves', async ({ page }) => {
  const frame = { x: 0, y: 0, width: 340, height: 220 };
  const path = { ...boxItem(1, 'shape', 'rectangle', frame,
    { ...diagramDefaults, fill: 'none', color: '#285d74' }),
    contours: [fitImportedContour(readSvgPath('M40 100 L130 100 L200 160 L305 160'), frame, frame.width, frame.height)] };
  const edge = { ...edgeItem(2, [[305, 160], [355, 210]], diagramDefaults, [], 0), from: throughPort(path, 'top', 305 / 340) };
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Cut and move', objects: [path, edge],
    settings: { tool: 'select', hintDismissed: true } }], new Map());
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Cut and move.strata-diagram', mimeType: 'application/json', buffer: Buffer.from(await fixture.arrayBuffer()),
  });
  await expect(canvas(page)).toBeVisible();
  await page.mouse.click(...(await positions(page, [[75, 100]]))[0]);
  await button(page, 'Edit path').click();
  await page.getByRole('combobox', { name: 'Path point', exact: true }).selectOption({ label: 'Anchor 3' });
  await button(page, 'Cut path').click();
  await button(page, 'Apply cut').click();
  await button(page, 'Done').click();
  await stroke(page, [[265, 160], [265, 190]]);
  const saved = await download(page, 'Save editable file');
  const result = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const items = projectPages(result)[0].objects;
  const [before, after] = items.filter(({ kind }) => kind === 'shape');
  const [connector] = items.filter(({ kind }) => kind === 'edge');
  expect(connector.from.port.id).toBe(after.id);
  expect(shapeGeometry(before.shape, before)[0].d).toBe('M 40 100 L 130 100 L 200 160');
  const origin = edgePath(connector, shapeMap(items))[0];
  const pathEnd = readSvgPath(shapeGeometry(after.shape, after)[0].d).at(-1).values;
  expect(origin[0]).toBeCloseTo(pathEnd[0], 1);
  expect(origin[1]).toBeCloseTo(pathEnd[1], 1);
  expect(origin[1]).toBeGreaterThan(180);
});

test('joins two open paths with a reviewed bridge and one editable history change', async ({ page }, evidence) => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="270">' +
    '<path d="M40 148 C91 38 152 30 220 121" fill="none" stroke="#285d74" stroke-width="5"/>' +
    '<path d="M420 142 C350 233 295 176 254 139" fill="none" stroke="#a55f34" stroke-width="3"/></svg>';
  await openPathSample(page, 'Open curve pair.svg', source);
  const board = canvas(page);
  const first = board.locator('path[stroke="#285d74"]').first();
  const second = board.locator('path[stroke="#a55f34"]').first();
  const original = await first.getAttribute('d');
  const other = await second.getAttribute('d');
  const [point] = await positions(page, [[123.625, 59.125]]);
  await page.mouse.click(...point);
  await button(page, 'Edit path').click();
  const tools = page.getByRole('group', { name: 'Path editing', exact: true });
  await tools.getByRole('combobox', { name: 'Path point' }).selectOption({ label: 'Anchor 2' });
  await board.focus();
  await page.keyboard.press('j');
  const join = page.getByRole('group', { name: 'Join path ends', exact: true });
  const target = join.getByRole('combobox', { name: 'Connect to', exact: true });
  await expect(target).toBeFocused();
  await expect(button(join, 'Apply join')).toBeDisabled();
  await target.selectOption({ label: 'Path 2 · End' });
  await expect(join.getByRole('status')).toContainText('38.47');
  await expect(join.getByRole('status')).toContainText('first path’s stroke and fill');
  const bridge = board.locator('[data-join-bridge]');
  await expect(bridge).toBeVisible();
  expect(Number(await bridge.getAttribute('x1'))).toBeCloseTo(220, 6);
  expect(Number(await bridge.getAttribute('y2'))).toBeCloseTo(139, 6);
  const proposed = await first.getAttribute('d');
  const commands = readSvgPath(proposed);
  expect(commands).toEqual(readSvgPath('M40 148 C91 38 152 30 220 121 L254 139 C295 176 350 233 420 142'));

  const draft = await download(page, 'Save editable file');
  const unopened = await openDrawingFile(new File([draft.bytes], draft.name));
  expect(projectPages(unopened.entries[0])[0].objects).toHaveLength(2);
  await target.focus();
  await page.keyboard.press('Escape');
  await expect(join).toHaveCount(0);
  await expect(first).toHaveAttribute('d', original);
  await expect(second).toHaveAttribute('d', other);
  await expect(button(tools, 'Join ends')).toBeFocused();

  await button(tools, 'Join ends').click();
  await target.selectOption({ label: 'Path 2 · End' });
  await board.focus();
  await page.keyboard.press('Enter');
  await expect(join).toHaveCount(0);
  await expect(first).toHaveAttribute('d', proposed);
  await expect(second).toHaveCount(0);
  await expect(tools.getByRole('combobox', { name: 'Path point' })).toHaveValue('0-1-4');
  await page.keyboard.press('Control+z');
  await expect(first).toHaveAttribute('d', original);
  await expect(second).toHaveAttribute('d', other);
  await button(page, 'Redo drawing').click();
  await expect(first).toHaveAttribute('d', proposed);
  await button(tools, 'Done').click();

  const saved = await download(page, 'Save editable file');
  const readback = await openDrawingFile(new File([saved.bytes], saved.name));
  const [item] = projectPages(readback.entries[0])[0].objects;
  expect(shapeGeometry(item.shape, item)[0].d).toBe(proposed);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const [projected] = received.project.pages[0].objects;
  const delivered = readSvgPath(shapeGeometry(projected.shape, projected)[0].d);
  expect(delivered.map(({ type }) => type)).toEqual(commands.map(({ type }) => type));
  const translation = commands[0].values.map((value, axis) => delivered[0].values[axis] - value);
  for (const [index, command] of commands.entries()) {
    command.values.forEach((value, coordinate) => expect(delivered[index].values[coordinate] - translation[coordinate % 2]).toBeCloseTo(value, 2));
  }
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const parts = await zip.getEntries();
    const markup = await parts.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(markup.match(/<a:cubicBezTo>/g)).toHaveLength(2);
    expect(markup.match(/<a:lnTo>/g)).toHaveLength(1);
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('joined-ends.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('joined-ends.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('joined-ends.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await expect(button(page, 'Open drawing file')).toBeEnabled();
  await page.getByLabel('Choose a drawing, template or library file', { exact: true }).setInputFiles({
    name: saved.name, mimeType: 'application/json', buffer: saved.bytes,
  });
  await expect(first).toHaveAttribute('d', proposed);
});

test('joins coincident ends on the first real touch after a pinch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="270">' +
      '<path d="M40 148 C91 38 152 30 220 121" fill="none" stroke="#285d74" stroke-width="5"/>' +
      '<path d="M420 142 C350 233 295 176 220 121" fill="none" stroke="#a55f34" stroke-width="3"/></svg>';
    await openPathSample(page, '两段曲线.svg', source, true);
    const board = canvas(page);
    const first = board.locator('path[stroke="#285d74"]').first();
    const second = board.locator('path[stroke="#a55f34"]').first();
    const original = await first.getAttribute('d');
    const other = await second.getAttribute('d');
    await page.touchscreen.tap(...(await positions(page, [[123.625, 59.125]]))[0]);
    await button(page, '编辑路径').tap();
    const tools = page.getByRole('group', { name: '路径编辑', exact: true });
    await tools.getByRole('combobox', { name: '路径点' }).selectOption({ label: '锚点 2' });
    const action = button(tools, '连接端点');
    const physicalTap = async (control) => {
      const { x, y, hit } = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
      });
      expect(hit).toBe(true);
      await page.touchscreen.tap(x, y);
    };
    await physicalTap(action);
    const join = page.getByRole('group', { name: '连接路径端点', exact: true });
    const apply = button(join, '应用连接');
    const endpoint = async () => (await positions(page, [[220, 121]]))[0];
    const touch = await context.newCDPSession(page);
    const [x, y] = await endpoint();
    const beforeView = await board.getAttribute('viewBox');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }, { id: 2, x: x + 34, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x - 6, y }, { id: 2, x: x + 42, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board).not.toHaveAttribute('viewBox', beforeView);
    await expect(apply).toBeDisabled();
    await expect(second).toHaveAttribute('d', other);
    await page.touchscreen.tap(...await endpoint());
    await expect(join.getByRole('status')).toContainText('合为一个锚点');
    await expect(board.locator('[data-join-bridge]')).toHaveCount(0);
    expect(readSvgPath(await first.getAttribute('d')).map(({ type }) => type).join('')).toBe('MCC');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('coincident-join-touch.png') });
    await physicalTap(button(join, '取消'));
    await expect(first).toHaveAttribute('d', original);
    await expect(second).toHaveAttribute('d', other);
    await physicalTap(action);
    await page.touchscreen.tap(...await endpoint());
    await physicalTap(apply);
    await expect(join).toHaveCount(0);
    await expect(second).toHaveCount(0);
    await button(page, '撤销绘图').tap();
    await expect(second).toHaveAttribute('d', other);
    await expect(first).toHaveAttribute('d', original);
  } finally { await context.close(); }
});

test('chooses a target path in a dense endpoint list and closes a single outline', async ({ page }) => {
  const style = { ...diagramDefaults, fill: 'none' };
  const originals = Array.from({ length: 27 }, (_, index) => ({
    ...boxItem(index + 1, 'shape', 'rectangle', { x: 60 + 95 * (index % 8), y: 80 + 160 * Math.floor(index / 8),
      width: 65, height: 60 }, { ...style, color: index ? '#5d816c' : '#215d7e' }),
    contours: [{ role: 'outline', commands: readSvgPath('M0 30 L50 0 L100 90') }],
  }));
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Many open paths', objects: originals,
    settings: { tool: 'select', hintDismissed: true } }], new Map());
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Many open paths.strata-diagram', mimeType: 'application/json', buffer: Buffer.from(await fixture.arrayBuffer()),
  });
  const board = canvas(page);
  const shape = board.locator('path[stroke="#215d7e"]').first();
  const before = await shape.getAttribute('d');
  await page.mouse.click(...(await positions(page, [[76.25, 89]]))[0]);
  await button(page, 'Edit path').click();
  await button(page, 'Join ends').click();
  const join = page.getByRole('group', { name: 'Join path ends', exact: true });
  const path = join.getByRole('combobox', { name: 'Target path', exact: true });
  const target = join.getByRole('combobox', { name: 'Connect to', exact: true });
  await expect(path).toBeFocused();
  await expect(target).toBeDisabled();
  await path.selectOption({ label: 'Selected path' });
  await expect(target.getByRole('option')).toHaveCount(2);
  await target.selectOption({ label: 'End' });
  await expect(button(join, 'Close path')).toBeEnabled();
  await button(join, 'Close path').click();
  await expect(shape).toHaveAttribute('d', before + ' Z');
  await expect(objects(page, 'shape')).toHaveCount(27);
  await button(page, 'Undo drawing').click();
  await expect(shape).toHaveAttribute('d', before);
});

test('removes a subdivided anchor exactly with one undo and an editable compound export', async ({ page }, evidence) => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="290">' +
    '<path d="M60 156 C85 92 137.5 113 198.25 129.25 C259 145.5 328 157 386 74 L360 250 L80 246 Z M156 188 L207 212 L225 197 Z" ' +
    'fill="#d8e9e3" fill-rule="evenodd" stroke="#285d74" stroke-width="5"/></svg>';
  await openPathSample(page, 'Subdivided outline.svg', source);
  const board = canvas(page);
  const curve = board.locator('path[stroke="#285d74"]').first();
  const original = await curve.getAttribute('d');
  await page.mouse.click(...(await positions(page, [[190, 158]]))[0]);
  await button(page, 'Edit path').click();
  const tools = page.getByRole('group', { name: 'Path editing', exact: true });
  const point = tools.getByRole('combobox', { name: 'Path point', exact: true });
  const review = page.getByRole('group', { name: 'Review anchor removal', exact: true });
  await point.selectOption({ label: 'Anchor 2' });
  const marks = board.locator('[data-path-point]:not([data-control])');
  await expect(marks).toHaveCount(8);
  await board.focus();
  await page.keyboard.press('Delete');
  await expect(marks).toHaveCount(7);
  await expect(review).toHaveCount(0);
  const restored = await curve.getAttribute('d');
  const commands = readSvgPath(restored);
  expect(commands[1].values).toEqual([110, 28, 270, 240, 386, 74]);
  expect(commands.map(({ type }) => type).join('')).toBe('MCLLZMLLZ');
  await expect(point).toHaveValue('0-0-0');
  await button(page, 'Undo drawing').click();
  await expect(curve).toHaveAttribute('d', original);
  await button(page, 'Redo drawing').click();
  await expect(curve).toHaveAttribute('d', restored);
  await point.selectOption({ label: 'Control 1 of anchor 1' });
  await expect(button(tools, 'Remove anchor')).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('removed-anchor-exact.png') });
  await button(tools, 'Done').click();

  const saved = await download(page, 'Save editable file');
  const project = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const item = projectPages(project)[0].objects.find(({ contours }) => contours);
  expect(shapeGeometry(item.shape, item)[0].d).toBe(restored);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const exported = received.project.pages[0].objects[0].contours[0].commands;
  expect(exported.map(({ type }) => type).join('')).toBe('MCLLZMLLZ');
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const markup = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(markup.match(/<a:cubicBezTo>/g)).toHaveLength(1);
    expect(markup).toContain('<a:custGeom>');
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('removed-anchor.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('removed-anchor.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('removed-anchor.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: saved.bytes });
  await expect(curve).toHaveAttribute('d', restored);
});

test('previews a fitted anchor removal and applies or cancels from the first touch at 320 pixels', { tag: '@mobile-regression' }, async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="270">' +
      '<path d="M60 156 C85 92 137.5 113 198.25 129.25 C259 163.5 328 157 386 74" stroke="#285d74" stroke-width="5" fill="none"/></svg>';
    await openPathSample(page, '重新拟合.svg', source, true);
    const board = canvas(page);
    const curve = board.locator('path[stroke="#285d74"]').first();
    const original = await curve.getAttribute('d');
    const center = await curve.evaluate((element) => {
      const local = element.getPointAtLength(element.getTotalLength() * .37);
      const screen = new DOMPoint(local.x, local.y).matrixTransform(element.getScreenCTM());
      return [screen.x, screen.y];
    });
    await page.touchscreen.tap(...center);
    await button(page, '编辑路径').tap();
    const tools = page.getByRole('group', { name: '路径编辑', exact: true });
    const point = tools.getByRole('combobox', { name: '路径点', exact: true });
    const remove = button(tools, '移除锚点');
    await expect(point).toBeInViewport({ ratio: 1 });
    await point.selectOption({ label: '锚点 2' });
    const physicalTap = async (control) => {
      const { x, y, hit } = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
      });
      expect(hit).toBe(true);
      await page.touchscreen.tap(x, y);
    };
    const review = page.getByRole('group', { name: '预览移除锚点', exact: true });
    const proposal = board.locator('.diagram-removal-outline [data-proposal]');
    await physicalTap(remove);
    await expect(review.getByRole('status')).toContainText('采样偏移');
    await expect(board.locator('.diagram-removal-outline [data-original]')).toBeVisible();
    await expect(proposal).toBeVisible();
    const planned = await proposal.getAttribute('d');
    await expect(curve).toHaveAttribute('d', original);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('removal-review-touch.png') });
    await physicalTap(button(review, '保留原样'));
    await expect(review).toHaveCount(0);
    await expect(curve).toHaveAttribute('d', original);

    await physicalTap(remove);
    await physicalTap(button(review, '应用移除'));
    await expect(review).toHaveCount(0);
    await expect(curve).toHaveAttribute('d', planned);
    await expect(remove).toHaveCount(0);
    await button(page, '撤销绘图').tap();
    await expect(curve).toHaveAttribute('d', original);
    await expect(point).toBeInViewport({ ratio: 1 });
    await point.selectOption({ label: '锚点 1' });
    await physicalTap(remove);
    await expect(review.getByRole('status')).toContainText('缩短路径');
    await page.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await expect(curve).toHaveAttribute('d', original);
    await button(page, '重做绘图').tap();
    await expect(curve).toHaveAttribute('d', planned);
  } finally { await context.close(); }
});

test('links cubic handles with mouse and keyboard movement and keeps the selected mode in editable files', async ({ page }, evidence) => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="290">' +
    '<path d="M45 180 C90 88 175 75 225 145 C310 172 350 240 427 126" stroke="#31677d" stroke-width="5" fill="none"/></svg>';
  await openPathSample(page, 'Paired curve.svg', source);
  const board = canvas(page);
  const curve = board.locator('path[stroke="#31677d"]').first();
  const sample = await curve.evaluate((element) => {
    const at = element.getPointAtLength(element.getTotalLength() * .45);
    const point = new DOMPoint(at.x, at.y).matrixTransform(element.getScreenCTM());
    return [point.x, point.y];
  });
  await page.mouse.click(...sample);
  await button(page, 'Edit path').click();
  const editor = page.getByRole('group', { name: 'Path editing', exact: true });
  const point = editor.getByRole('combobox', { name: 'Path point', exact: true });
  const linkage = editor.getByRole('combobox', { name: 'Handle linkage', exact: true });
  await expect(linkage).toHaveCount(0);
  await point.selectOption({ label: 'Control 2 of anchor 2' });
  await expect(linkage).toHaveValue('independent');
  const commands = async () => readSvgPath(await curve.getAttribute('d'));
  const paired = (shape) => {
    const anchor = shape[1].values.slice(4);
    return [shape[1].values.slice(2, 4), shape[2].values.slice(0, 2)]
      .map((control) => control.map((value, axis) => value - anchor[axis]));
  };
  const before = await commands();
  await linkage.selectOption('aligned');
  const aligned = await commands();
  expect(aligned[2]).toEqual(before[2]);
  expect(Math.hypot(...paired(aligned)[0])).toBeCloseTo(Math.hypot(...paired(before)[0]), 1);
  const [x, y] = aligned[2].values.slice(0, 2);
  await stroke(page, [[x, y], [x + 21, y - 24]]);
  const bent = await commands();
  const [left, right] = paired(bent);
  expect(bent[2].values[0]).toBeCloseTo(x + 21, 0);
  expect(bent[2].values[1]).toBeCloseTo(y - 24, 0);
  expect(Math.hypot(...left)).toBeCloseTo(Math.hypot(...paired(aligned)[0]), 1);
  expect((left[0] * right[0] + left[1] * right[1]) / (Math.hypot(...left) * Math.hypot(...right))).toBeCloseTo(-1, 5);
  expect(bent[1].values.slice(4)).toEqual(before[1].values.slice(4));
  expect(bent[2].values.slice(2)).toEqual(before[2].values.slice(2));
  await button(page, 'Undo drawing').click();
  expect(await commands()).toEqual(aligned);
  await button(page, 'Redo drawing').click();
  expect(await commands()).toEqual(bent);

  await linkage.selectOption('mirrored');
  await board.focus();
  await page.keyboard.press('Shift+ArrowRight');
  const mirrored = await commands();
  expect(mirrored[2].values[0]).toBeCloseTo(bent[2].values[0] + 10, 1);
  const [a, b] = paired(mirrored);
  expect(Math.hypot(a[0] + b[0], a[1] + b[1])).toBeLessThan(.03);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('linked-controls.png') });
  await button(editor, 'Done').click();
  const saved = await download(page, 'Save editable file');
  const { entries } = await openDrawingFile(new File([saved.bytes], saved.name));
  const authored = projectPages(entries[0])[0].objects.find(({ contours }) => contours);
  expect(authored.contours[0].anchorModes).toEqual({ 1: 'mirrored' });
  expect(readSvgPath(shapeGeometry(authored.shape, authored)[0].d)).toEqual(mirrored);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const received = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  expect(received.project.pages[0].objects[0].contours[0].anchorModes).toEqual({ 1: 'mirrored' });
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const parts = await zip.getEntries();
    const markup = await parts.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(markup.match(/<a:cubicBezTo>/g)).toHaveLength(2);
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('linked-controls.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('linked-controls.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('linked-controls.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: saved.bytes });
  await expect(curve).toBeVisible();
  expect(await commands()).toEqual(mirrored);
  await page.mouse.click(...(await positions(page, [mirrored[1].values.slice(4)]))[0]);
  await button(page, 'Edit path').click();
  await point.selectOption({ label: 'Anchor 2' });
  await expect(linkage).toHaveValue('mirrored');
});

test('reaches mirrored handles on a closed path and cancels a linked touch drag at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="240">' +
      '<path fill="#d9f0e2" stroke="#31526c" stroke-width="3" d="M36 118 C56 45 182 31 205 110 C201 168 67 180 36 118Z"/></svg>';
    await openPathSample(page, '闭合曲线.svg', source, true);
    const board = canvas(page);
    const artwork = board.locator('path[stroke="#31526c"]').first();
    await page.touchscreen.tap(...(await positions(page, [[105, 112]]))[0]);
    await button(page, '编辑路径').tap();
    const tools = page.getByRole('group', { name: '路径编辑', exact: true });
    const linkage = tools.getByRole('combobox', { name: '控制点联动', exact: true });
    const hit = async (control) => control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      return { x, y, available: element.contains(document.elementFromPoint(x, y)) };
    });
    expect((await hit(linkage)).available).toBe(true);
    await linkage.selectOption('mirrored');
    const original = await artwork.getAttribute('d');
    const before = readSvgPath(original);
    const [[x, y]] = await positions(page, [before[1].values.slice(0, 2)]);
    const touch = await context.newCDPSession(page);
    const contact = (x, y) => [{ x, y }];
    const move = async () => {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contact(x, y) });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(x + 14, y + 10) });
      await expect(artwork).not.toHaveAttribute('d', original);
    };
    await move();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(artwork).toHaveAttribute('d', original);
    await move();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const after = readSvgPath(await artwork.getAttribute('d'));
    expect(after[2].values.slice(4)).toEqual(after[0].values);
    expect(after[0]).toEqual(before[0]);
    for (const [axis, value] of after[0].values.entries()) {
      expect(Math.abs(after[1].values[axis] + after[2].values[axis + 2] - value * 2)).toBeLessThan(.03);
    }
    const done = await hit(button(tools, '完成'));
    expect(done.available).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('linked-closure-touch.png') });
    await page.touchscreen.tap(done.x, done.y);
    await expect(tools).toHaveCount(0);
    await button(page, '撤销绘图').tap();
    await expect(artwork).toHaveAttribute('d', original);
  } finally { await context.close(); }
});

test('adds anchors to a drawn curve and a straight segment with one-step history and native delivery', async ({ page, baseURL }, evidence) => {
  const outside = [];
  const origin = new URL(baseURL).origin;
  await page.route('**/*', (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && request.method() === 'GET') return route.continue();
    outside.push([request.method(), request.url()]);
    return route.abort();
  });
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="530" height="350">' +
    '<g><path fill="#dcece6" fill-rule="evenodd" stroke="#27624f" stroke-width="4" ' +
    'd="M80 100 L180 100 C245 20 327 205 405 145 L405 300 L80 300 Z M150 220 L185 255 L215 225 Z"/>' +
    '<rect x="449" y="102" width="50" height="55" fill="#ecd9cb" stroke="#9a523b"/></g></svg>';
  await openPathSample(page, 'Illustration paths.svg', source);
  const board = canvas(page);
  const curve = board.locator('path[stroke="#27624f"]').first();
  const sibling = board.locator('rect[stroke="#9a523b"], path[stroke="#9a523b"]').first();
  const siblingMarkup = await sibling.evaluate((element) => element.outerHTML);
  const original = await curve.getAttribute('d');
  const before = readSvgPath(original);
  const straightMidpoint = before[0].values.map((value, axis) => (value + before[1].values[axis]) / 2);
  await page.mouse.click(...(await positions(page, [straightMidpoint]))[0]);
  await button(page, 'Edit path').click();
  const tools = page.getByRole('group', { name: 'Path editing', exact: true });
  const toggle = button(tools, 'Add anchor');
  const pointChoice = tools.getByRole('combobox', { name: 'Path point', exact: true });
  await expect(tools).toBeVisible();
  await toggle.click();
  await board.focus();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toBeFocused();
  await expect(curve).toHaveAttribute('d', original);

  const samples = (locator) => locator.evaluate((element) => {
    const length = element.getTotalLength();
    return Array.from({ length: 51 }, (_, index) => {
      const point = element.getPointAtLength(length * index / 50);
      return [point.x, point.y];
    });
  });
  const shapeBefore = await samples(curve);
  await toggle.click();
  const curvePoint = [0, 1].map((axis) => before[1].values[axis] * .125 + before[2].values[axis] * .375 +
    before[2].values[axis + 2] * .375 + before[2].values[axis + 4] * .125);
  const [[x, y]] = await positions(page, [curvePoint]);
  await page.mouse.move(x + 3, y - 3);
  await expect(board.locator('[data-path-insert]')).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(x + 40, y - 28, { steps: 5 });
  await page.mouse.up();
  await expect(curve).toHaveAttribute('d', original);
  await page.mouse.click(x + 3, y - 3);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const split = await curve.getAttribute('d');
  const after = readSvgPath(split);
  expect(after.map(({ type }) => type).join('')).toBe('MLCCLLZMLLZ');
  expect(after[3].values.slice(-2)).toEqual(before[2].values.slice(-2));
  expect(after.slice(4)).toEqual(before.slice(3));
  expect(await sibling.evaluate((element) => element.outerHTML)).toBe(siblingMarkup);
  expect(Math.hypot(after[2].values[4] - curvePoint[0], after[2].values[5] - curvePoint[1])).toBeLessThan(9);
  const shapeAfter = await samples(curve);
  for (const [index, [left, top]] of shapeBefore.entries()) {
    expect(Math.hypot(shapeAfter[index][0] - left, shapeAfter[index][1] - top)).toBeLessThan(.08);
  }
  await expect(pointChoice).toHaveValue('0-2-4');
  await button(page, 'Undo drawing').click();
  await expect(curve).toHaveAttribute('d', original);
  await button(page, 'Redo drawing').click();
  await expect(curve).toHaveAttribute('d', split);

  await pointChoice.selectOption({ label: 'Anchor 1' });
  await toggle.click();
  await expect(button(tools, 'Add at midpoint')).toBeEnabled();
  await board.focus();
  await page.keyboard.press('Enter');
  const placed = await curve.getAttribute('d');
  const final = readSvgPath(placed);
  expect(final[1].values).toEqual(straightMidpoint);
  await expect(pointChoice).toHaveValue('0-1-0');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('anchor-insertion.png') });
  await button(tools, 'Done').click();

  const saved = await download(page, 'Save editable file');
  const project = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const item = projectPages(project)[0].objects.find(({ color }) => color === '#27624f');
  expect(shapeGeometry(item.shape, item)[0].d).toBe(placed);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const reopened = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const receiving = reopened.project.pages[0].objects.find(({ color }) => color === '#27624f');
  const delivered = readSvgPath(shapeGeometry(receiving.shape, receiving)[0].d);
  expect(delivered.map(({ type }) => type)).toEqual(final.map(({ type }) => type));
  for (const [index, { values }] of delivered.entries()) {
    for (const [axis, value] of values.entries()) {
      const deliveredOffset = value - delivered[0].values[axis % 2];
      const originalOffset = final[index].values[axis] - final[0].values[axis % 2];
      expect(Math.abs(deliveredOffset - originalOffset)).toBeLessThanOrEqual(.02);
    }
  }
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const xml = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(xml.match(/<a:cubicBezTo>/g)).toHaveLength(2);
    expect(xml).toContain('<a:custGeom>');
  } finally { await zip.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('inserted-anchors.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('inserted-anchors.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('inserted-anchors.pptx'), slide.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: saved.bytes });
  await expect(curve).toHaveAttribute('d', placed);
  expect(outside).toEqual([]);
});

test('adds a closing-edge anchor with a first-screen touch action and ignores a pinch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="285" height="275">' +
      '<path fill="#d9f0e2" stroke="#31526c" stroke-width="3" d="M45 65 L234 78 L199 228 Z"/></svg>';
    await openPathSample(page, '闭合边.svg', source, true);
    const board = canvas(page);
    const artwork = board.locator('path[stroke="#31526c"]').first();
    const original = await artwork.getAttribute('d');
    const [start, , end] = readSvgPath(original);
    const middle = start.values.map((value, axis) => (value + end.values[axis]) / 2);
    await page.touchscreen.tap(...(await positions(page, [[155, 140]]))[0]);
    await button(page, '编辑路径').tap();
    const tools = page.getByRole('group', { name: '路径编辑', exact: true });
    const toggle = button(tools, '添加锚点');
    const target = async (locator) => locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      return { x, y, visible: element.contains(document.elementFromPoint(x, y)) };
    });
    const first = await target(toggle);
    expect(first.visible).toBe(true);
    await page.touchscreen.tap(first.x, first.y);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const beforeView = await board.getAttribute('viewBox');
    const [[x, y]] = await positions(page, [middle]);
    const touch = await context.newCDPSession(page);
    const contact = (id, x, y) => ({ id, x, y });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [contact(1, x, y)] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [contact(1, x, y), contact(2, x + 45, y + 3)] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [contact(1, x - 8, y), contact(2, x + 60, y + 3)] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board).not.toHaveAttribute('viewBox', beforeView);
    await expect(artwork).toHaveAttribute('d', original);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.touchscreen.tap(...(await positions(page, [middle]))[0]);
    await expect(board.locator('[data-path-point]:not([data-control])')).toHaveCount(4);
    const added = readSvgPath(await artwork.getAttribute('d'));
    expect(added[3].type).toBe('L');
    expect(added[4].type).toBe('Z');
    expect(added[3].values[0]).toBeCloseTo(middle[0], 0);
    expect(added[3].values[1]).toBeCloseTo(middle[1], 0);
    const done = await target(button(tools, '完成'));
    expect(done.visible).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('anchor-insertion-touch.png') });
    await page.touchscreen.tap(done.x, done.y);
    await expect(tools).toHaveCount(0);
    await button(page, '撤销绘图').tap();
    await expect(artwork).toHaveAttribute('d', original);
    await button(page, '重做绘图').tap();
    expect(readSvgPath(await artwork.getAttribute('d'))).toEqual(added);
  } finally { await context.close(); }
});

test('edits SVG path points inside a group with zoom, one-step undo and native delivery', async ({ page }, evidence) => {
  await openPathSample(page, 'Editable path.svg', pipelineSvg);
  const board = canvas(page);
  const curve = board.locator('path[stroke="#b65740"]');
  const path = async () => readSvgPath(await curve.getAttribute('d'));
  const before = await path();
  const initialArtwork = await curve.getAttribute('d');
  await expect(button(page, 'Edit path')).toHaveCount(0);
  const [x, y] = await curve.evaluate((element) => {
    const point = element.getPointAtLength(element.getTotalLength() / 2);
    const screen = new DOMPoint(point.x, point.y).matrixTransform(element.getScreenCTM());
    return [screen.x, screen.y];
  });
  await page.mouse.click(x, y);
  await expect(board.locator('[data-selection-group]')).toHaveCount(1);
  await expect(button(page, 'Edit path')).toBeVisible();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('group', { name: 'Path editing', exact: true });
  const choices = editor.getByRole('combobox', { name: 'Path', exact: true });
  await expect(choices.locator('option')).toHaveCount(2);
  const pointChoice = editor.getByRole('combobox', { name: 'Path point', exact: true });
  await expect(pointChoice.locator('option:checked')).toHaveText('Anchor 1');
  await expect(board.locator('[data-path-point][data-control]:not([data-bend])')).toHaveCount(1);
  const chosenCurve = await choices.inputValue();
  await choices.selectOption({ index: 0 });
  await expect(board.locator('[data-path-point]:not([data-control])')).not.toHaveCount(2);
  await choices.selectOption(chosenCurve);
  await expect(board.locator('[data-path-point]:not([data-control])')).toHaveCount(2);
  await button(page, 'Zoom in drawing').click();
  await board.scrollIntoViewIfNeeded();
  const [cx, cy] = before[1].values;
  await stroke(page, [[cx, cy], [cx - 10, cy + 29]]);
  await expect(pointChoice.locator('option:checked')).toHaveText('Control 1 of anchor 1');
  const moved = await path();
  expect(moved[0]).toEqual(before[0]);
  expect(moved[1].values.slice(2)).toEqual(before[1].values.slice(2));
  expect(moved[1].values[0]).toBeCloseTo(cx - 10, 0);
  expect(moved[1].values[1]).toBeCloseTo(cy + 29, 0);
  await button(page, 'Undo drawing').click();
  await expect(curve).toHaveAttribute('d', initialArtwork);
  await button(page, 'Redo drawing').click();
  expect(await path()).toEqual(moved);
  await board.focus();
  await page.keyboard.press('ArrowRight');
  const nudged = await path();
  expect(nudged[1].values[0]).toBeCloseTo(moved[1].values[0] + 2, 2);
  expect(nudged[1].values.slice(1)).toEqual(moved[1].values.slice(1));
  const [start, target] = await positions(page, [nudged[1].values.slice(0, 2), [cx + 10, cy + 12]]);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...target, { steps: 6 });
  await expect.poll(path).not.toEqual(nudged);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(editor).toBeVisible();
  expect(await path()).toEqual(nudged);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('grouped-path-edit.png') });
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(button(page, 'Edit path')).toBeFocused();
  const saved = await download(page, 'Save editable file');
  const drawing = (await openDrawingFile(new File([saved.bytes], saved.name))).entries[0];
  const items = drawing.pages[0].objects;
  const pathItem = items.find(({ color }) => color === '#b65740');
  const edge = items.find(({ kind }) => kind === 'edge');
  expect(pathItem.groupIds).toEqual(edge.groupIds);
  expect([edge.from.port.id, edge.to.port.id].map((id) => items.find((item) => item.id === id).label)).toEqual(['样本 A', 'Review']);
  await button(page, 'Export').click();
  await button(page, 'SVG').click();
  const svg = await download(page, 'Download figure');
  const exportedPath = await page.evaluate((source) => new DOMParser().parseFromString(source, 'image/svg+xml')
    .querySelector('path[stroke="#b65740"]').getAttribute('d'), svg.bytes.toString());
  const [[sx, sy], editedCoordinates] = readSvgPath(exportedPath).map(({ values }) => values);
  expect(editedCoordinates[0] - sx).toBeCloseTo(nudged[1].values[0] - nudged[0].values[0], 2);
  expect(editedCoordinates[1] - sy).toBeCloseTo(nudged[1].values[1] - nudged[0].values[1], 2);
  expect(svg.bytes.toString()).not.toContain('data-path-point');
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const slide = await download(page, 'Download PPTX');
  const zip = new ZipReader(new BlobReader(new Blob([slide.bytes])));
  try {
    const entries = await zip.getEntries();
    const xml = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(xml).toContain('<p:grpSp>');
    expect(xml).toContain('<a:cubicBezTo>');
    expect(xml).toContain('<a:stCxn');
    expect(xml).toContain('<a:endCxn');
  } finally { await zip.close(); }
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const reopened = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const received = reopened.project.pages[0].objects;
  const importedPath = received.find(({ color }) => color === '#b65740');
  const importedEdge = received.find(({ kind }) => kind === 'edge');
  const [[dx, dy], receivedControl] = readSvgPath(shapeGeometry(importedPath.shape, importedPath)[0].d).map(({ values }) => values);
  expect(receivedControl[0] - dx).toBeCloseTo(nudged[1].values[0] - nudged[0].values[0], 1);
  expect(receivedControl[1] - dy).toBeCloseTo(nudged[1].values[1] - nudged[0].values[1], 1);
  expect(importedPath.groupIds).toEqual(importedEdge.groupIds);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('edited-path.strata-diagram'), saved.bytes);
    await writeFile(evidence.outputPath('edited-path.svg'), svg.bytes);
    await writeFile(evidence.outputPath('edited-path.pptx'), slide.bytes);
    await writeFile(evidence.outputPath('edited-path.drawio'), drawio.bytes);
  }
  await button(page, 'Close diagram').click();
  await expect(board).toHaveCount(0);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: saved.bytes });
  await expect(curve).toBeVisible();
  expect(await path()).toEqual(nudged);
  await expect(editor).toHaveCount(0);
});

test('moves closed SVG anchors with forgiving touch targets and cancels a pending drag at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="240">' +
      '<path fill="#d9f0e2" stroke="#31526c" stroke-width="3" d="M36 118 C56 45 182 31 205 110 C201 168 67 180 36 118Z"/></svg>';
    await openPathSample(page, '闭合路径.svg', source, true);
    const board = canvas(page);
    const artwork = board.locator('path[stroke="#31526c"]');
    const original = await artwork.getAttribute('d');
    const path = async () => readSvgPath(await artwork.getAttribute('d'));
    const before = await path();
    const [[x, y]] = await positions(page, [[105, 112]]);
    await page.touchscreen.tap(x, y);
    const editButton = button(page, '编辑路径');
    await editButton.tap();
    const tools = page.getByRole('group', { name: '路径编辑', exact: true });
    const done = button(tools, '完成');
    await expect(tools).toBeVisible();
    await board.scrollIntoViewIfNeeded();
    const [[px, py]] = await positions(page, [before[0].values]);
    const touch = await context.newCDPSession(page);
    const contact = (x, y) => [{ x, y }];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contact(px + 14, py) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(px + 25, py - 14) });
    await expect.poll(path).not.toEqual(before);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(artwork).toHaveAttribute('d', original);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contact(px + 14, py) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contact(px + 25, py - 14) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const after = await path();
    expect(after[0].values).not.toEqual(before[0].values);
    expect(after[0].values).toEqual(after[2].values.slice(4));
    const delta = after[0].values.map((value, index) => value - before[0].values[index]);
    for (const index of [0, 1]) {
      expect(after[1].values[index] - before[1].values[index]).toBeCloseTo(delta[index], 1);
      expect(after[2].values[index + 2] - before[2].values[index + 2]).toBeCloseTo(delta[index], 1);
    }
    expect(after[1].values.slice(2)).toEqual(before[1].values.slice(2));
    expect(after[2].values.slice(0, 2)).toEqual(before[2].values.slice(0, 2));
    expect(await tools.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await done.boundingBox()).height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('closed-path-touch.png') });
    await done.tap();
    await expect(tools).toHaveCount(0);
    await button(page, '撤销绘图').tap();
    await expect(artwork).toHaveAttribute('d', original);
    await button(page, '重做绘图').tap();
    expect(await path()).toEqual(after);
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible();
    await page.reload();
    await expect(artwork).toBeVisible();
    expect(await path()).toEqual(after);
    await expect(tools).toHaveCount(0);
  } finally { await context.close(); }
});

test('opens a reviewed SVG drawing, moves its native connector and delivers editable curves', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(svgFile('Pipeline.svg', pipelineSvg));
  const review = page.getByRole('dialog', { name: 'Import SVG', exact: true });
  await expect(review.getByRole('status').filter({ hasText: /3 shapes · 2 labels · 1 connector/ })).toBeVisible();
  await expect(review.getByRole('checkbox', { name: 'Attach inferred connectors (1)' })).toBeChecked();
  const editable = review.getByRole('img', { name: 'Page preview · Pipeline' });
  await expect(editable).toBeVisible();
  await expect.poll(() => editable.evaluate((image) => image.naturalWidth)).toBe(560);
  await expect.poll(() => editable.evaluate((image) => image.naturalHeight)).toBe(240);
  await button(review, 'Original').click();
  const original = review.getByRole('img', { name: 'Original SVG' });
  await expect(original).toBeVisible();
  await expect.poll(() => original.evaluate((image) => image.naturalWidth)).toBe(560);
  await expect.poll(() => original.evaluate((image) => image.naturalHeight)).toBe(240);
  await button(review, 'Editable drawing').click();
  await expect(review.getByRole('img', { name: 'Page preview · Pipeline' })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('svg-editable-review.png') });
  await button(review, 'Open as new drawing').click();
  const board = canvas(page);
  const label = (value) => board.getByText(value, { exact: true });
  await label('样本 A').click();
  await button(page, 'Ungroup').click();
  await label('样本 A').dblclick();
  const text = page.locator('.diagram-inline-text');
  await text.getByLabel('Label text').fill('样本复核');
  await button(text, 'Apply label').click();
  await label('样本复核').click();
  await board.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  const source = await download(page, 'Save editable file');
  const drawing = (await openDrawingFile(new File([source.bytes], source.name))).entries[0];
  const items = drawing.pages[0].objects;
  const intake = items.find(({ label }) => label === '样本复核');
  const next = items.find(({ label }) => label === 'Review');
  const edge = items.find(({ kind }) => kind === 'edge');
  const curve = items.find(({ color }) => color === '#b65740');
  expect([intake.x, intake.y, intake.width, intake.height]).toEqual([52, 62, 155, 76]);
  expect([edge.from.port.id, edge.to.port.id]).toEqual([intake.id, next.id]);
  expect(edgePath(edge, shapeMap(items))[0][0]).toBeCloseTo(207);
  expect(curve.contours[0].commands.map(({ type }) => type)).toEqual(['M', 'C']);
  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const reopened = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  const received = reopened.project.pages[0].objects;
  const importedEdge = received.find(({ kind }) => kind === 'edge');
  expect([importedEdge.from.port.id, importedEdge.to.port.id].map((id) => received.find((node) => node.id === id).label))
    .toEqual(['样本复核', 'Review']);
  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const archive = new ZipReader(new BlobReader(new Blob([pptx.bytes])));
  try {
    const entries = await archive.getEntries();
    const slide = await entries.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    expect(slide).toContain('样本复核');
    expect(slide).toContain('<a:cubicBezTo>');
    expect(slide).toContain('<a:stCxn');
    expect(slide).toContain('<a:endCxn');
  } finally { await archive.close(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('imported-svg.strata-diagram'), source.bytes);
    await writeFile(evidence.outputPath('imported-svg.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('imported-svg.pptx'), pptx.bytes);
  }
});

test('reviews a dropped SVG at 320 pixels, keeps free endpoints and undoes the full local insertion', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const outside = [];
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === new URL(baseURL).origin) return route.continue();
      outside.push(route.request().url());
      return route.abort();
    });
    await open(page, 'zh');
    const board = canvas(page);
    await board.scrollIntoViewIfNeeded();
    const [[x, y]] = await positions(page, [[240, 240]]);
    const drop = async () => {
      const data = await page.evaluateHandle((source) => {
        const files = new DataTransfer();
        files.items.add(new File([source], '管线.svg', { type: 'image/svg+xml' }));
        return files;
      }, pipelineSvg);
      await board.dispatchEvent('drop', { dataTransfer: data, clientX: x, clientY: y });
      await data.dispose();
    };
    const review = page.getByRole('dialog', { name: '导入 SVG', exact: true });
    await drop();
    await expect(review.getByRole('img')).toBeVisible();
    expect(await review.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
    await button(review, '取消').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);
    await drop();
    const guess = review.getByRole('checkbox', { name: '吸附推断出的连线（1 条）' });
    await guess.tap();
    await expect(guess).not.toBeChecked();
    await button(review, '原图').tap();
    await expect(review.getByRole('img', { name: 'SVG 原图' })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('svg-touch-review.png') });
    await button(review, '插入可编辑图形').tap();
    await expect(board.getByText('样本 A', { exact: true })).toBeVisible();
    const file = await download(page, '保存可编辑文件');
    const data = await openDrawingFile(new File([file.bytes], file.name));
    const items = data.entries[0].objects;
    expect(items).toHaveLength(4);
    const edge = items.find(({ kind }) => kind === 'edge');
    expect(edge.from.port).toBeUndefined();
    expect(edge.to.port).toBeUndefined();
    expect(edge.to.point[0] - edge.from.point[0]).toBeCloseTo(115);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'shape')).toHaveCount(0);
    await button(page, '重做绘图').tap();
    await expect(objects(page, 'shape')).toHaveCount(3);
    expect(outside).toEqual([]);
  } finally { await context.close(); }
});

test('reviews mixed SVG artwork locally and keeps the original image and embedded raster options', { tag: '@file-compat' }, async ({ page, baseURL }) => {
  const outside = [];
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === new URL(baseURL).origin) return route.continue();
    outside.push(route.request().url());
    return route.abort();
  });
  await open(page);
  const input = page.getByLabel('Choose files to import', { exact: true });
  const review = page.getByRole('dialog', { name: 'Import SVG', exact: true });
  // Aim as soon as the comparison controls appear, before the editable image decodes.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const original = document.querySelector('.diagram-svg-review button[aria-pressed="false"]');
      if (!original) return;
      const { x, y, width, height } = original.getBoundingClientRect();
      window.originalAim = [x + width / 2, y + height / 2];
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await input.setInputFiles(svgFile('Mixed.svg', referencedSvg));
  await expect(review.getByText('Some details were simplified. Switch to Original to compare.')).toBeVisible();
  const editable = review.getByRole('img', { name: /^Page preview ·/ });
  await expect.poll(() => editable.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  const original = button(review, 'Original');
  const stillOnTarget = () => original.evaluate(element => element.contains(document.elementFromPoint(...window.originalAim)));
  expect(await stillOnTarget()).toBe(true);
  await original.click();
  await expect(original).toHaveAttribute('aria-pressed', 'true');
  const imagePreview = review.getByRole('img', { name: 'Original SVG' });
  await expect(imagePreview).toBeVisible();
  await expect.poll(() => imagePreview.evaluate(image => image.naturalWidth)).toBe(600);
  expect(await stillOnTarget()).toBe(true);
  await button(review, 'Cancel').click();
  await input.setInputFiles(svgFile('Keep as image.svg', imageOnlySvg));
  await expect(review.getByRole('alert')).toContainText('No editable drawing items');
  await expect(review.getByRole('img', { name: 'Original SVG' })).toBeVisible();
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    window.restoreRasterEncoder = () => { HTMLCanvasElement.prototype.toBlob = toBlob; };
    HTMLCanvasElement.prototype.toBlob = () => { throw new DOMException('Synthetic encoder rejection', 'SecurityError'); };
  });
  await button(review, 'Insert as image').click();
  await expect(review.getByRole('alert').filter({ hasText: 'Could not convert the original to an image' })).toBeVisible();
  await expect(objects(page, 'image')).toHaveCount(0);
  await page.evaluate(() => window.restoreRasterEncoder());
  await button(review, 'Insert as image').click();
  await expect(objects(page, 'image')).toHaveCount(1);
  await input.setInputFiles(svgFile('Broken.svg', '<svg><g></svg>'));
  await expect(review.getByRole('alert')).toContainText('invalid XML');
  await expect(review.getByText('The original preview is unavailable.', { exact: true })).toBeVisible();
  await expect(button(review, 'Insert as image')).toBeDisabled();
  await button(review, 'Cancel').click();
  await input.setInputFiles(svgFile('Raster composite.svg', rasterSampleSvg));
  await expect(review.getByRole('status').filter({ hasText: /2 pictures/ })).toBeVisible();
  await button(review, 'Insert editable objects').click();
  await expect(objects(page, 'image')).toHaveCount(3);
  expect(outside).toEqual([]);
  const file = await download(page, 'Save editable file');
  const packed = await openDrawingFile(new File([file.bytes], file.name));
  expect(packed.assets.size).toBe(2);
  const rasters = packed.entries[0].objects.filter(({ kind }) => kind === 'image');
  expect(rasters[1].asset).toBe(rasters[2].asset);
  const image = packed.assets.get(rasters[0].asset);
  expect([image.width, image.height, image.blob.type]).toEqual([70, 40, 'image/png']);
  const rgba = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const draw = canvas.getContext('2d');
    draw.drawImage(bitmap, 0, 0);
    bitmap.close();
    return [...draw.getImageData(68, 38, 1, 1).data];
  }, [...new Uint8Array(await image.blob.arrayBuffer())]);
  expect(rgba).toEqual([182, 36, 82, 255]);
});

test('plots a worksheet as native chart artwork, retains its CSV and exports the missing interval', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  await open(page);
  const origin = new URL(page.url()).origin;
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await importFile(page, 'Measurements.csv', measurementCsv, 'text/csv');
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data', exact: true });
  await expect(plot.getByRole('combobox', { name: 'X axis' })).toHaveValue('1');
  await expect(plot.getByRole('combobox', { name: 'Y axis' })).toHaveValue('2');
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status').filter({ hasText: '8 points' })).toHaveText('8 points · 2 series · 8 error bars · 1 gap');
  await expect(plot.getByRole('img', { name: 'Chart preview' })).toHaveAttribute('src', /^blob:/);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('worksheet-chart-review.png') });
  await button(plot, 'Insert chart').click();
  await expect(canvas(page).getByText('Signal (mV)', { exact: true })).toBeVisible();
  await expect(objects(page, 'table')).toHaveCount(0);
  await button(page, 'Undo drawing').click();
  await expect(canvas(page).getByText('Signal (mV)', { exact: true })).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(canvas(page).getByText('Signal (mV)', { exact: true })).toBeVisible();
  const source = await download(page, 'Save editable file');
  const { entries: [entry], assets } = await openDrawingFile(new File([source.bytes], source.name));
  const anchor = projectPages(entry)[0].objects.find(({ plot }) => plot);
  expect(anchor.plot).toEqual({ sheet: 0, mode: 'line',
    mapping: { x: 1, y: 2, series: 0, lower: 3, upper: 4 }, range: { top: 0, left: 0, right: 4, bottom: 9 } });
  expect(await assets.get(anchor.asset).blob.text()).toBe(measurementCsv);

  const output = new Map([['strata-diagram', source.bytes]]);
  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  for (const [format, action, extension] of [
    ['SVG', 'Download figure', 'svg'], ['PDF', 'Download figure', 'pdf'],
    ['PowerPoint (PPTX)', 'Download PPTX', 'pptx'], ['draw.io', 'Download editable file', 'drawio'],
  ]) {
    await button(page, 'Export').click();
    await button(dialog, format).click();
    if (extension === 'svg' || extension === 'pdf') await dialog.getByLabel('Figure width').selectOption('85');
    output.set(extension, (await download(page, action)).bytes);
  }
  const exported = await page.evaluate((xml) => {
    const root = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
    const paths = (size) => [...root.querySelectorAll('path[stroke-width="' + size + '"]')];
    return {
      width: root.getAttribute('width'),
      traces: paths('2.4').map((path) => ({ ink: path.getAttribute('stroke'), commands: path.getAttribute('d').match(/[ML]/g).join('') })),
      capAndStems: paths('1.3').flatMap((path) => path.getAttribute('d').match(/M/g)).length,
    };
  }, output.get('svg').toString());
  expect(exported).toEqual({ width: '85mm', traces: [{ ink: '#22538d', commands: 'MLML' }, { ink: '#a24525', commands: 'MLLL' }],
    capAndStems: 24 });
  const pdf = await PDFDocument.load(output.get('pdf'));
  expect(pdf.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);
  const { parts: [slide] } = await presentationParts(output.get('pptx'), ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<p:grpSp>');
  expect(slide).toContain('<a:t>Signal (mV)</a:t>');
  expect(slide).toContain('<a:t>Time (s)</a:t>');
  expect(slide).not.toContain('<p:pic>');
  const drawio = await readDrawioFile(new File([output.get('drawio')], 'chart.drawio'), null, AbortSignal.timeout(5000));
  expect(drawio.project.pages[0].objects.map(({ label }) => label)).toContain('Signal (mV)');
  expect(drawio.project.pages[0].objects.some(({ contours }) => contours?.[0].commands.filter(({ type }) => type === 'M').length === 2)).toBe(true);

  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: source.name, mimeType: 'application/zip', buffer: source.bytes });
  await canvas(page).getByText('Time (s)', { exact: true }).click();
  await button(page, 'Chart data').click();
  await expect(plot.getByRole('textbox', { name: 'Data range' })).toHaveValue('A1:E10');
  await expect(plot.getByRole('combobox', { name: 'X axis' })).toHaveValue('1');
  const original = await download(page, 'Download source file');
  expect(original.name).toBe('Measurements.csv');
  expect(original.bytes.toString()).toBe(measurementCsv);
  await button(plot, 'Scatter').click();
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status').filter({ hasText: '8 points' })).toContainText('8 error bars');
  await button(plot, 'Insert another chart').click();
  await expect(canvas(page).getByText('Time (s)', { exact: true })).toHaveCount(2);
  await button(page, 'Undo drawing').click();
  await expect(canvas(page).getByText('Time (s)', { exact: true })).toHaveCount(1);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: evidence.outputPath('worksheet-chart-canvas.png') });
    for (const [extension, bytes] of output) await writeFile(evidence.outputPath('worksheet-chart.' + extension), bytes);
  }
});

test('reviews unrounded Excel values and applies a late worksheet chart by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const fixture = await preciseMeasurements();
    await page.getByLabel('选择要导入的文件').setInputFiles({ name: fixture.name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await fixture.arrayBuffer()) });
    await button(page.getByRole('dialog', { name: '导入工作表', exact: true }), '生成图表').tap();
    const plot = page.getByRole('dialog', { name: '从工作表绘图', exact: true });
    await plot.getByRole('textbox', { name: '数据范围', exact: true }).fill('B40:C43');
    await button(plot, '读取范围').tap();
    await expect(plot.getByRole('combobox', { name: '横轴 X', exact: true })).toHaveValue('1');
    await expect(plot.getByRole('combobox', { name: '纵轴 Y', exact: true })).toHaveValue('2');
    await button(plot, '预览图表').tap();
    await expect(plot.getByRole('img', { name: '图表预览', exact: true })).toBeVisible();
    await expect(plot.getByText(/C42 ·/)).toBeVisible();
    await plot.getByText('查看所绘数值', { exact: true }).tap();
    const table = plot.getByRole('table', { name: '所绘数值', exact: true });
    await expect(table.getByText('123456.789', { exact: true })).toBeVisible();
    await expect(table.getByText('1.234567', { exact: true })).toBeVisible();
    const visible = await plot.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth, width: window.innerWidth }));
    expect(visible.scroll).toBeLessThanOrEqual(visible.client + 2);
    expect(visible.width).toBe(320);
    await expect(button(plot, '放入图表')).toBeDisabled();
    await plot.getByRole('checkbox', { name: '按当前预览绘制可用数据' }).tap();
    const apply = button(plot, '放入图表');
    const at = await apply.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, height: rect.height, hit: document.elementFromPoint(x, y)?.closest('button') === element };
    });
    expect(at.hit).toBe(true);
    expect(at.height).toBeGreaterThanOrEqual(44);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('worksheet-chart-touch.png') });
    await page.touchscreen.tap(at.x, at.y);
    await expect(canvas(page).getByText('电压 (mV)', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('uses one X and several measurement columns with separate bounds and original source cells', async ({ page }, evidence) => {
  await open(page);
  await importFile(page, 'Wide measurements.csv', wideMeasurementsCsv, 'text/csv');
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data' });
  await plot.getByText('Series and error bars', { exact: true }).click();
  await button(plot, 'Use measurement columns').click();
  await plot.getByRole('combobox', { name: 'Add measurement column' }).selectOption('4');
  await button(plot, 'Use measurement columns').click();
  const traceFields = plot.locator('.diagram-plot-column-set');
  await expect(traceFields).toHaveCount(2);
  for (const [index, low, high] of [[0, '2', '3'], [1, '5', '6']]) {
    const fields = traceFields.nth(index);
    await fields.getByText('Error bars for this series', { exact: true }).click();
    await fields.getByRole('combobox', { name: 'Lower bound' }).selectOption(low);
    await fields.getByRole('combobox', { name: 'Upper bound' }).selectOption(high);
  }
  const title = plot.getByRole('textbox', { name: 'Y axis title' });
  await expect(title).toHaveAttribute('placeholder', 'Value (mV)');
  await title.fill('Voltage (mV)');
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status').filter({ hasText: '10 points' })).toHaveText('10 points · 2 series · 10 error bars · 2 gaps');
  await expect(plot.getByText(/E5 ·/)).toBeVisible();
  await plot.getByText('View plotted values', { exact: true }).click();
  const table = plot.getByRole('table', { name: 'Plotted values' });
  await expect(table.getByRole('row', { name: /^B2 Control/ }).locator('td')).toHaveText(['Control (mV)', '0', '8', '7', '9']);
  await expect(table.getByRole('row', { name: /^E2 Treatment/ }).locator('td')).toHaveText(['Treatment (mV)', '0', '11', '10', '13']);
  await plot.getByRole('checkbox', { name: 'Use the valid data shown in the preview' }).check();
  await button(plot, 'Insert chart').click();
  await expect(canvas(page).getByText('Voltage (mV)', { exact: true })).toBeVisible();
  const saved = await download(page, 'Save editable file');
  const { entries: [entry], assets } = await openDrawingFile(new File([saved.bytes], saved.name));
  const anchor = projectPages(entry)[0].objects.find(({ plot }) => plot);
  expect(anchor.plot.yTitle).toBe('Voltage (mV)');
  expect(anchor.plot.mapping.traces.map(({ y, lower, upper }) => [y, lower, upper])).toEqual([[1, 2, 3], [4, 5, 6]]);
  expect(await assets.get(anchor.asset).blob.text()).toBe(wideMeasurementsCsv);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await canvas(page).getByText('Time (s)', { exact: true }).click();
  await button(page, 'Chart data').click();
  await expect(plot.getByRole('textbox', { name: 'Y axis title' })).toHaveValue('Voltage (mV)');
  await expect(traceFields).toHaveCount(2);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('wide-chart-columns.png') });
  await button(plot, 'Close dialog').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  await button(page, 'Export').click();
  await button(dialog, 'SVG').click();
  await dialog.getByLabel('Figure width').selectOption('85');
  const svg = await download(page, 'Download figure');
  const vector = await page.evaluate((value) => {
    const root = new DOMParser().parseFromString(value, 'image/svg+xml').documentElement;
    const paths = (weight) => [...root.querySelectorAll('path[stroke-width="' + weight + '"]')];
    return { width: root.getAttribute('width'), traces: paths('2.4').map((node) => node.getAttribute('d').match(/[ML]/g).join('')),
      marks: paths('1.3').flatMap((node) => node.getAttribute('d').match(/M/g)).length };
  }, svg.bytes.toString());
  expect(vector).toEqual({ width: '85mm', traces: ['MLMLL', 'MLLML'], marks: 30 });
  await button(page, 'Export').click();
  await button(dialog, 'PDF').click();
  await dialog.getByLabel('Figure width').selectOption('85');
  const pdf = await download(page, 'Download figure');
  const paper = await PDFDocument.load(pdf.bytes);
  expect(paper.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);
  await button(page, 'Export').click();
  await button(dialog, 'PowerPoint (PPTX)').click();
  const slides = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(slides.bytes, ['ppt/slides/slide1.xml']);
  expect(slide).toContain('<a:t>Voltage (mV)</a:t>');
  expect(slide).toContain('<a:t>Control (mV)</a:t>');
  expect(slide).toContain('<a:t>Treatment (mV)</a:t>');
  expect(slide).not.toContain('<p:pic>');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    for (const [suffix, bytes] of [['svg', svg.bytes], ['pdf', pdf.bytes], ['pptx', slides.bytes], ['strata-diagram', saved.bytes]]) {
      await writeFile(evidence.outputPath('wide-measurements.' + suffix), bytes);
    }
  }

});

test('chooses separate Y columns by touch and inserts from the visible review action', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const csv = '时间 (s),对照 (mV),处理 (mV)\n0,8,11\n1,9,12\n2,,13\n4,12,\n6,14,15\n7,14.5,15.2\n';
    await page.getByLabel('选择要导入的文件').setInputFiles({ name: '多列测量.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await button(page.getByRole('dialog', { name: '导入工作表' }), '生成图表').tap();
    const plot = page.getByRole('dialog', { name: '从工作表绘图' });
    await plot.getByText('系列和误差线', { exact: true }).tap();
    await button(plot, '按测量列').tap();
    await plot.getByRole('combobox', { name: '添加测量列' }).selectOption('2');
    await expect(plot.getByRole('textbox', { name: '纵轴标题' })).toHaveAttribute('placeholder', '测量值 (mV)');
    await button(plot, '预览图表').tap();
    await expect(plot.getByRole('status')).toHaveText('10 个数据点 · 2 个系列 · 0 条误差线 · 2 个缺测断口');
    await plot.getByText('查看所绘数值', { exact: true }).tap();
    await expect(plot.getByRole('table', { name: '所绘数值' }).locator('tbody tr')).toHaveCount(10);
    const apply = button(plot, '放入图表');
    let point;
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 760 });
      expect(await plot.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(2);
      point = await apply.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return { x, y, hit: document.elementFromPoint(x, y)?.closest('button') === element };
      });
      expect(point.hit).toBe(true);
      if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('wide-chart-' + width + '.png') });
    }
    await page.touchscreen.tap(point.x, point.y);
    await expect(canvas(page).getByText('测量值 (mV)', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('reviews nonpositive cells on a log axis and restores the original scale in a portable worksheet chart', async ({ page }, evidence) => {
  await open(page);
  await importFile(page, 'Logarithmic measurements.csv', logarithmicMeasurementsCsv, 'text/csv');
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data' });
  await plot.getByText('Axis scales', { exact: true }).click();
  await plot.getByRole('combobox', { name: 'Y scale' }).selectOption('log');
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status').filter({ hasText: '6 points' })).toHaveText('6 points · 1 series · 5 error bars · 2 gaps');
  for (const source of [/B4 ·/, /C5 ·/, /B8 ·/]) await expect(plot.getByText(source)).toBeVisible();
  await expect(button(plot, 'Insert chart')).toBeDisabled();
  await plot.getByRole('checkbox', { name: 'Use the valid data shown in the preview' }).check();
  await button(plot, 'Insert chart').click();
  await expect(canvas(page).getByText('Signal (log10)', { exact: true })).toBeVisible();
  const first = await download(page, 'Save editable file');
  const { entries: [entry], assets } = await openDrawingFile(new File([first.bytes], first.name));
  const anchor = projectPages(entry)[0].objects.find(({ plot }) => plot);
  expect(anchor.plot.scales).toEqual({ x: 'linear', y: 'log' });
  expect(await assets.get(anchor.asset).blob.text()).toBe(logarithmicMeasurementsCsv);
  await button(page, 'Export').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing' });
  await button(dialog, 'SVG').click();
  await dialog.getByLabel('Figure width').selectOption('85');
  const svg = await download(page, 'Download figure');
  const trace = await page.evaluate((xml) => {
    const root = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
    return { width: root.getAttribute('width'), line: root.querySelector('path[stroke-width="2.4"]').getAttribute('d'),
      bars: [...root.querySelectorAll('path[stroke-width="1.3"]')].flatMap((path) => path.getAttribute('d').match(/M/g)).length };
  }, svg.bytes.toString());
  expect(trace.width).toBe('85mm');
  expect(trace.line.match(/[ML]/g).join('')).toBe('MLMLL');
  expect(trace.line).not.toMatch(/Infinity|NaN/);
  expect(trace.bars).toBe(15);
  await button(page, 'Export').click();
  await button(dialog, 'PDF').click();
  await dialog.getByLabel('Figure width').selectOption('85');
  const pdf = await download(page, 'Download figure');
  const paper = await PDFDocument.load(pdf.bytes);
  expect(paper.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);

  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: first.name, mimeType: 'application/zip', buffer: first.bytes });
  await canvas(page).getByText('Time (s)', { exact: true }).click();
  await button(page, 'Chart data').click();
  await expect(plot.getByRole('combobox', { name: 'Y scale' })).toHaveValue('log');
  await expect(plot.getByRole('combobox', { name: 'X scale' })).toHaveValue('linear');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: evidence.outputPath('log-axis-reopened.png') });
    await writeFile(evidence.outputPath('logarithmic-chart.svg'), svg.bytes);
    await writeFile(evidence.outputPath('logarithmic-chart.pdf'), pdf.bytes);
    await writeFile(evidence.outputPath('logarithmic-chart.strata-diagram'), first.bytes);
  }
});


test('stacks worksheet panels on a shared time axis, restores them on touch and exports aligned native figure geometry', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await page.getByLabel('选择要导入的文件').setInputFiles({ name: '分面测量.csv', mimeType: 'text/csv', buffer: Buffer.from(panelMeasurementsCsv) });
    await button(page.getByRole('dialog', { name: '导入工作表' }), '生成图表').tap();
    const plot = page.getByRole('dialog', { name: '从工作表绘图' });
    await expect(plot.getByRole('group', { name: '图表布局' })).toHaveCount(0);
    await plot.getByText('系列和误差线', { exact: true }).tap();
    await button(plot, '按测量列').tap();
    await plot.getByRole('combobox', { name: '添加测量列' }).selectOption('4');
    await expect(button(plot, '叠加')).toHaveAttribute('aria-pressed', 'true');
    await button(plot, '上下分面').tap();
    for (const [index, trace] of panelPlotMapping.traces.entries()) {
      const fields = plot.locator('.diagram-plot-column-set').nth(index);
      await fields.getByText('此列的误差线', { exact: true }).tap();
      await fields.getByRole('combobox', { name: '误差下界' }).selectOption(String(trace.lower));
      await fields.getByRole('combobox', { name: '误差上界' }).selectOption(String(trace.upper));
    }
    await button(plot, '预览图表').tap();
    await expect(plot.getByRole('status')).toHaveText('7 个数据点 · 2 个系列 · 7 条误差线 · 5 个缺测断口');
    const preview = plot.getByRole('img', { name: '图表预览' });
    await expect(preview).toBeVisible();
    const dimension = await preview.evaluate(async (image) => {
      await image.decode();
      return { ratio: image.clientHeight / image.clientWidth, source: image.naturalHeight / image.naturalWidth };
    });
    expect(dimension.ratio).toBeCloseTo(dimension.source, 1);
    await plot.getByText('查看所绘数值', { exact: true }).tap();
    const table = plot.getByRole('table', { name: '所绘数值' });
    await expect(table.getByRole('row', { name: /^B4 电压/ }).locator('td')).toHaveText(['电压 (mV)', '2', '13', '12', '15']);
    await expect(table.getByRole('row', { name: /^E4 响应比/ }).locator('td')).toHaveText(['响应比 (ratio)', '2', '0.48', '0.46', '0.49']);
    const apply = button(plot, '放入图表');
    let touch;
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 780 });
      expect(await plot.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
      touch = await apply.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        return { x, y, hit: document.elementFromPoint(x, y)?.closest('button') === node };
      });
      expect(touch.hit).toBe(true);
      if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('stacked-chart-' + width + '.png') });
    }
    await page.touchscreen.tap(touch.x, touch.y);
    const xTitle = canvas(page).getByText('时间 (s)', { exact: true });
    await expect(xTitle).toBeVisible();
    await button(page, '撤销绘图').tap();
    await expect(xTitle).toHaveCount(0);
    await button(page, '重做绘图').tap();
    await expect(xTitle).toBeVisible();
    const native = await download(page, '保存可编辑文件');
    const { entries: [entry], assets } = await openDrawingFile(new File([native.bytes], native.name));
    const items = projectPages(entry)[0].objects;
    const anchor = items.find(({ plot }) => plot);
    expect(anchor.plot.layout).toBe('stacked');
    expect(anchor.plot.mapping).toEqual(panelPlotMapping);
    expect(new Set(items.map(({ groupIds }) => groupIds[1])).size).toBe(2);
    expect(await assets.get(anchor.asset).blob.text()).toBe(panelMeasurementsCsv);
    await page.getByLabel('选择本地文件', { exact: true }).setInputFiles({ name: native.name, mimeType: 'application/zip', buffer: native.bytes });
    await xTitle.tap();
    await button(page, '图表数据').tap();
    await expect(button(plot, '上下分面')).toHaveAttribute('aria-pressed', 'true');
    await expect(plot.locator('.diagram-plot-column-set')).toHaveCount(2);
    await button(plot, '关闭窗口').tap();

    const exportDialog = page.getByRole('dialog', { name: '导出绘图' });
    await button(page, '导出').tap();
    await button(exportDialog, 'SVG').tap();
    await exportDialog.getByLabel('导出宽度').selectOption('85');
    const svg = await download(page, '下载图像');
    const coordinates = await page.evaluate((xml) => {
      const root = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
      const paths = [...root.querySelectorAll('path[stroke-width="2.05"]')].map((path) => path.getAttribute('d'));
      return { paths, width: root.getAttribute('width'), labels: [...root.querySelectorAll('text')].map((text) => text.textContent) };
    }, svg.bytes.toString());
    const markers = coordinates.paths.map((path) => readSvgPath(path).filter(({ type }) => type === 'M'));
    expect(markers.map((series) => series.length)).toEqual([4, 3]);
    expect(markers[0][2].values[0]).toBeCloseTo(markers[1][0].values[0], 4);
    expect(markers[1][0].values[1] - markers[0][2].values[1]).toBeGreaterThan(140);
    expect(coordinates.width).toBe('85mm');
    expect(coordinates.labels.filter((label) => label === '时间 (s)')).toHaveLength(1);
    await button(page, '导出').tap();
    await button(exportDialog, 'PDF').tap();
    await exportDialog.getByLabel('导出宽度').selectOption('85');
    const pdf = await download(page, '下载图像');
    const paper = await PDFDocument.load(pdf.bytes);
    expect(paper.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);
    await button(page, '导出').tap();
    await button(exportDialog, 'PowerPoint (PPTX)').tap();
    const pptx = await download(page, '下载 PPTX');
    const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
    for (const label of ['时间 (s)', '电压 (mV)', '响应比 (ratio)']) expect(slide).toContain('<a:t>' + label + '</a:t>');
    expect(slide).not.toContain('<p:pic>');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      for (const [extension, file] of [['svg', svg], ['pdf', pdf], ['pptx', pptx], ['strata-diagram', native]]) {
        await writeFile(evidence.outputPath('shared-axis-panels.' + extension), file.bytes);
      }
    }
  } finally { await context.close(); }
});


test('plots Excel calendar dates at their elapsed distances, preserves the 1904 workbook and exports printed date labels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    const workbook = await regionalCalendarWorkbook();
    const bytes = Buffer.from(await workbook.arrayBuffer());
    await page.getByLabel('选择要导入的文件').setInputFiles({ name: workbook.name, mimeType: workbook.type, buffer: bytes });
    await button(page.getByRole('dialog', { name: '导入工作表' }), '生成图表').tap();
    const plot = page.getByRole('dialog', { name: '从工作表绘图' });
    await plot.getByText('坐标轴刻度', { exact: true }).tap();
    await plot.getByRole('combobox', { name: '横轴刻度' }).selectOption('date');
    await button(plot, '预览图表').tap();
    await expect(plot.getByRole('status').filter({ hasText: '3 个数据点' })).toHaveText('3 个数据点 · 1 个系列 · 0 条误差线 · 0 个缺测断口');
    for (const address of [/A5 ·/, /A6 ·/]) await expect(plot.getByText(address)).toBeVisible();
    await plot.getByText('查看所绘数值', { exact: true }).tap();
    const table = plot.getByRole('table', { name: '所绘数值' });
    await expect(table.getByRole('columnheader', { name: '采样时间 (UTC)' })).toBeVisible();
    await expect(table.getByRole('row', { name: /^2 2024/ }).locator('td')).toHaveText(['2024-01-02 08:30', '4']);
    await plot.getByRole('checkbox', { name: '按当前预览绘制可用数据' }).check();
    const apply = button(plot, '放入图表');
    const point = await apply.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, visible: document.elementFromPoint(x, y)?.closest('button') === node };
    });
    expect(point.visible).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('calendar-chart-review.png') });
    await page.touchscreen.tap(point.x, point.y);
    const title = canvas(page).getByText('采样时间 (UTC)', { exact: true });
    await expect(title).toBeVisible();
    const native = await download(page, '保存可编辑文件');
    const { entries: [entry], assets } = await openDrawingFile(new File([native.bytes], native.name));
    const anchor = projectPages(entry)[0].objects.find(({ plot }) => plot);
    expect(anchor.plot.scales).toEqual({ x: 'date', y: 'linear' });
    expect(Buffer.from(await assets.get(anchor.asset).blob.arrayBuffer())).toEqual(bytes);
    await page.getByLabel('选择本地文件', { exact: true }).setInputFiles({ name: native.name, mimeType: 'application/zip', buffer: native.bytes });
    await title.tap();
    await button(page, '图表数据').tap();
    await expect(plot.getByRole('combobox', { name: '横轴刻度' })).toHaveValue('date');
    await button(plot, '关闭窗口').tap();
    const exportDialog = page.getByRole('dialog', { name: '导出绘图' });
    await button(page, '导出').tap();
    await button(exportDialog, 'SVG').tap();
    await exportDialog.getByLabel('导出宽度').selectOption('85');
    const svg = await download(page, '下载图像');
    const scene = await page.evaluate((xml) => {
      const root = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
      return { points: root.querySelector('path[stroke-width="2.05"]').getAttribute('d'), width: root.getAttribute('width'),
        viewWidth: Number(root.getAttribute('viewBox').split(/\s+/)[2]), text: root.textContent };
    }, svg.bytes.toString());
    const [first, second, last] = readSvgPath(scene.points).filter(({ type }) => type === 'M').map(({ values: [x] }) => x);
    // The receiving format stores rounded curve coordinates. Compare their physical displacement.
    const displacementMm = Math.abs((last - second) - 5 * (second - first)) * 85 / scene.viewWidth;
    expect(displacementMm).toBeLessThan(.02);
    expect(scene.text).toContain('2024-01-04');
    expect(scene.width).toBe('85mm');
    await button(page, '导出').tap();
    await button(exportDialog, 'PDF').tap();
    await exportDialog.getByLabel('导出宽度').selectOption('85');
    const pdf = await download(page, '下载图像');
    const paper = await PDFDocument.load(pdf.bytes);
    expect(paper.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('calendar-chart.pdf'), pdf.bytes);
      await writeFile(evidence.outputPath('calendar-chart.svg'), svg.bytes);
      await writeFile(evidence.outputPath('calendar-chart.strata-diagram'), native.bytes);
    }
  } finally { await context.close(); }
});


test('exports grouped category columns with the original codes, a common zero and an empty slot', async ({ page }, evidence) => {
  await open(page);
  await importFile(page, 'balances.csv', categoryColumnCsv, 'text/csv');
  await button(page.getByRole('dialog', { name: 'Import worksheets' }), 'Plot data').click();
  const plot = page.getByRole('dialog', { name: 'Plot worksheet data' });
  await button(plot, 'Columns').click();
  await plot.getByText('Series and error bars', { exact: true }).click();
  await button(plot, 'Use measurement columns').click();
  await plot.getByRole('combobox', { name: 'Add measurement column' }).selectOption('2');
  await button(plot, 'Preview chart').click();
  await expect(plot.getByRole('status')).toHaveText('4 points · 2 series · 0 error bars · 2 empty slots');
  await plot.getByText('View plotted values', { exact: true }).click();
  await expect(plot.getByRole('row', { name: /^B3 Baseline/ }).locator('td')).toHaveText(['Baseline', '010', '0']);
  await expect(plot.getByRole('row', { name: /^C2 Change/ }).locator('td')).toHaveText(['Change', '001', '-2']);
  await button(plot, 'Insert chart').click();
  const axisTitle = canvas(page).getByText('Code', { exact: true });
  await expect(axisTitle).toBeVisible();
  const saved = await download(page, 'Save editable file');
  const { entries: [entry], assets } = await openDrawingFile(new File([saved.bytes], saved.name));
  const anchor = projectPages(entry)[0].objects.find(({ plot }) => plot);
  expect(anchor.plot.mode).toBe('column');
  expect(anchor.plot.scales).toEqual({ x: 'category', y: 'linear' });
  expect(await assets.get(anchor.asset).blob.text()).toBe(categoryColumnCsv);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: saved.name, mimeType: 'application/zip', buffer: saved.bytes });
  await axisTitle.click();
  await button(page, 'Chart data').click();
  await expect(button(plot, 'Columns')).toHaveAttribute('aria-pressed', 'true');
  await plot.getByText('Axis scales', { exact: true }).focus();
  await expect(plot.getByRole('combobox', { name: 'X scale' })).toHaveValue('category');
  await button(plot, 'Close dialog').click();
  const exported = page.getByRole('dialog', { name: 'Export drawing' });
  await button(page, 'Export').click();
  await button(exported, 'SVG').click();
  await exported.getByLabel('Figure width').selectOption('85');
  const svg = await download(page, 'Download figure');
  const vector = await page.evaluate((raw) => {
    const root = new DOMParser().parseFromString(raw, 'image/svg+xml').documentElement;
    return { paths: [...root.querySelectorAll('path[stroke-width="1.25"]')].map((path) => path.getAttribute('d')),
      labels: [...root.querySelectorAll('text')].map((text) => text.textContent) };
  }, svg.bytes.toString());
  const [baseline, change] = vector.paths.map(readSvgPath);
  expect(baseline.map(({ type }) => type).join('')).toBe('MLLLZML');
  expect(change.map(({ type }) => type).join('')).toBe('MLLLZMLLLZ');
  expect(baseline[0].values[1]).toBe(change[0].values[1]);
  expect(baseline[1].values[1]).toBeLessThan(baseline[0].values[1]);
  expect(change[1].values[1]).toBeGreaterThan(change[0].values[1]);
  expect(vector.labels.filter((label) => ['001','010','A-2'].includes(label))).toEqual(['001','010','A-2']);
  await button(page, 'Export').click();
  await button(exported, 'PDF').click();
  await exported.getByLabel('Figure width').selectOption('85');
  const pdf = await download(page, 'Download figure');
  expect((await PDFDocument.load(pdf.bytes)).getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('category-columns.pdf'), pdf.bytes);
    await writeFile(evidence.outputPath('category-columns.svg'), svg.bytes);
    await writeFile(evidence.outputPath('category-columns.strata-diagram'), saved.bytes);
  }
});

test('imports a Mermaid sequence with editable lifelines, activation and native message connections', async ({ page }, evidence) => {
  await open(page);
  const origin = new URL(page.url()).origin, outside = [];
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) {
      outside.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  await importFile(page, 'Reading desk.mmd', reviewSequence, 'text/plain');
  const dialog = page.getByRole('dialog', { name: 'Build from text' });
  await expect(dialog.getByLabel('Mermaid sequence source')).toHaveValue(reviewSequence);
  await button(dialog, 'Review and preview').click();
  const preview = dialog.getByRole('region', { name: 'Sequence diagram preview' });
  await expect(preview.getByRole('status')).toHaveText('3 participants · 6 messages · 2 fragments');
  await expect(preview.getByRole('img', { name: 'Mermaid sequence diagram' })).toBeVisible();
  await expect(objects(page, 'edge')).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('sequence-preview.png') });
  await button(dialog, 'Insert sequence diagram').click();
  await expect(objects(page, 'edge')).toHaveCount(7);

  async function saved() {
    const file = await download(page, 'Save editable file');
    const { entries: [project] } = await openDrawingFile(new File([file.bytes], file.name));
    return { file, items: projectPages(project)[0].objects };
  }

  const original = await saved();
  const anchor = original.items.find(({ label }) => label === '读数台');
  const label = canvas(page).getByText('读数台', { exact: true });
  const rect = await label.boundingBox();
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 37, y + 19, { steps: 8 });
  await page.mouse.up();

  const current = await saved();
  const moved = current.items.find(({ id }) => id === anchor.id);
  const dx = moved.x - anchor.x, dy = moved.y - anchor.y;
  expect(Math.hypot(dx, dy)).toBeGreaterThan(12);
  const expectedMessage = original.items.find(({ label }) => label === '打开记录');
  const editedMessage = current.items.find(({ id }) => id === expectedMessage.id);
  expect(editedMessage.to.port).toEqual(expectedMessage.to.port);
  const before = edgePath(expectedMessage, shapeMap(original.items));
  const after = edgePath(editedMessage, shapeMap(current.items));
  expect(after[0]).toEqual(before[0]);
  expect(after[1][0] - before[1][0]).toBeCloseTo(dx, 5);
  expect(after[1][1] - before[1][1]).toBeCloseTo(dy, 5);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: current.file.name, buffer: current.file.bytes, mimeType: 'application/zip',
  });
  await expect(canvas(page).getByText('载入旧记录', { exact: true })).toBeVisible();
  await expect(canvas(page).getByText('else · 缺少记录', { exact: true })).toBeVisible();

  async function figure(format, action, filename, sized) {
    await button(page, 'Export').click();
    const delivery = page.getByRole('dialog', { name: 'Export drawing' });
    await button(delivery, format).click();
    if (sized) await delivery.getByLabel('Figure width').selectOption('85');
    const file = await download(page, action);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(filename), file.bytes);
    return file.bytes;
  }

  const drawio = await figure('draw.io', 'Download editable file', 'sequence.drawio');
  const { project: imported, issue } = await readDrawioFile(new File([drawio], 'reading.drawio'), null, AbortSignal.timeout(10000), {
    drawing: 'Drawing', page: 'Page', layer: 'Drawing', imported: 'Imported',
  });
  expect(issue).toBeUndefined();
  const messages = projectPages(imported)[0].objects.filter(({ kind, from }) => kind === 'edge' && from.port);
  expect(messages).toHaveLength(6);
  expect(messages.filter(({ strokeStyle }) => strokeStyle === 'dash')).toHaveLength(3);
  expect(messages.every(({ to }) => !!to.port)).toBe(true);
  expect(messages.find(({ label }) => label === 'Sync locally').waypoints).toHaveLength(2);

  const slides = await figure('PowerPoint (PPTX)', 'Download PPTX', 'sequence.pptx');
  const zip = new ZipReader(new BlobReader(new Blob([slides])));
  try {
    const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const xml = await slide.getData(new TextWriter());
    expect(xml.match(/<p:cxnSp>/g)?.length).toBeGreaterThanOrEqual(6);
    expect(xml.match(/<a:(?:st|end)Cxn id=/g)?.length).toBeGreaterThanOrEqual(10);
    for (const text of ['Read item 001', '打开记录', 'Sync locally', 'else · 缺少记录']) expect(xml).toContain(text);
  } finally { await zip.close(); }

  const svg = await figure('SVG', 'Download figure', 'sequence.svg', true);
  expect(svg.toString()).toContain('width="85mm"');
  const pdf = await figure('PDF', 'Download figure', 'sequence.pdf', true);
  expect((await PDFDocument.load(pdf)).getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(85, 6);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('sequence.strata-diagram'), current.file.bytes);
  expect(outside).toEqual([]);
});

test('repairs a fenced Mermaid sequence and inserts it on the first touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await button(dialog, '试用时序图示例').tap();
    const source = dialog.getByLabel('Mermaid 时序图源码');
    await expect(source).toBeFocused();
    await source.fill('示例\n~~~mermaid\nsequenceDiagram\nA->>B: 读取\nelse 不合法\n~~~');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 5 行 · 分支和外层结构不匹配/);
    await expect(source).toBeFocused();
    expect(await source.evaluate((node) => node.value.slice(node.selectionStart, node.selectionEnd))).toBe('else 不合法');
    await source.fill(reviewSequence);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: '时序图预览' });
    await expect(preview.getByRole('status')).toHaveText('3 个参与方 · 6 条消息 · 2 个片段');
    await expect(preview).toBeFocused();
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    const zoom = button(preview, '放大预览');
    await zoom.tap();
    const surface = preview.getByRole('region', { name: '可滚动查看的时序图' });
    await expect(zoom).toHaveAttribute('aria-pressed', 'true');
    await expect(surface).toBeVisible();
    await expect.poll(() => surface.evaluate((node) => [node.scrollWidth > node.clientWidth, node.scrollHeight > node.clientHeight]))
      .toEqual([true, true]);
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await zoom.tap();
    await expect(zoom).toHaveAttribute('aria-pressed', 'false');
    const apply = button(dialog, '插入时序图');
    await apply.scrollIntoViewIfNeeded();
    const point = await apply.evaluate((node) => {
      const rect = node.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, height: rect.height, firstTap: document.elementFromPoint(x, y)?.closest('button') === node };
    });
    expect(point.height).toBeGreaterThanOrEqual(44);
    expect(point.firstTap).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('sequence-touch.png') });
    await page.touchscreen.tap(point.x, point.y);
    await expect(objects(page, 'edge')).toHaveCount(7);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});

test('retains Mermaid lifetime messages when either terminating participant moves and the result is exported', async ({ page }, evidence) => {
  await open(page);
  const outside = [], ownOrigin = new URL(page.url()).origin;
  await page.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== ownOrigin || request.method() !== 'GET')) {
      outside.push([request.method(), request.url()]);
      return route.abort();
    }
    return route.continue();
  });
  await importFile(page, 'Archive sequence.mmd', archiveSequence, 'text/plain');
  const dialog = page.getByRole('dialog', { name: 'Build from text' });
  await button(dialog, 'Review and preview').click();
  const preview = dialog.getByRole('region', { name: 'Sequence diagram preview' });
  await expect(preview.getByRole('status')).toHaveText('4 participants · 5 messages · 0 fragments');
  await expect(preview.getByRole('img', { name: 'Mermaid sequence diagram' })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('lifetime-preview.png') });
  await button(dialog, 'Insert sequence diagram').click();
  await expect(objects(page, 'edge')).toHaveCount(5);

  async function capture() {
    const file = await download(page, 'Save editable file');
    const { entries: [project] } = await openDrawingFile(new File([file.bytes], file.name));
    return { file, items: projectPages(project)[0].objects };
  }

  async function move(before, name, affected) {
    const head = before.items.find(({ label }) => label === name);
    await page.keyboard.press('Escape');
    const label = canvas(page).getByText(name, { exact: true });
    const box = await label.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 31, y + 16, { steps: 7 });
    await page.mouse.up();
    const changed = await capture();
    const next = changed.items.find(({ id }) => id === head.id);
    const dx = next.x - head.x, dy = next.y - head.y;
    expect(Math.hypot(dx, dy)).toBeGreaterThan(12);
    for (const [name, end] of affected) {
      const edge = before.items.find(({ label }) => label === name);
      const from = edgePath(edge, shapeMap(before.items));
      const to = edgePath(changed.items.find(({ id }) => id === edge.id), shapeMap(changed.items));
      expect(to[1 - end]).toEqual(from[1 - end]);
      expect(to[end][0] - from[end][0]).toBeCloseTo(dx, 5);
      expect(to[end][1] - from[end][1]).toBeCloseTo(dy, 5);
    }
    return changed;
  }

  const afterStore = await move(await capture(), '临时档案', [['Créer', 1], ['Confirmer', 0], ['清除', 1]]);
  const afterGate = await move(afterStore, 'Accueil', [['Ouvrir', 1], ['Créer', 0], ['清除', 0], ['返回', 0]]);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: afterGate.file.name, buffer: afterGate.file.bytes, mimeType: 'application/zip',
  });
  await expect(canvas(page).getByText('返回', { exact: true })).toBeVisible();
  expect((await capture()).items).toEqual(afterGate.items);

  async function exportFile(format, action, name) {
    await button(page, 'Export').click();
    await button(page, format).click();
    const file = await download(page, action);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(name), file.bytes);
    return file.bytes;
  }

  const drawio = await exportFile('draw.io', 'Download editable file', 'lifetimes.drawio');
  const { project, issue } = await readDrawioFile(new File([drawio], 'lifetimes.drawio'), null, AbortSignal.timeout(10000));
  expect(issue).toBeUndefined();
  const items = projectPages(project)[0].objects, nodes = shapeMap(items);
  const received = items.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port);
  expect(received.map(({ label }) => label).sort()).toEqual(['Ouvrir', 'Créer', 'Confirmer', '清除', '返回'].sort());
  expect(nodes.get(received.find(({ label }) => label === 'Créer').to.port.id).label).toBe('临时档案');
  expect(received.find(({ label }) => label === '清除').endMarker).toBe('cross');
  const getGroup = (label) => items.find((item) => item.label === label).groupIds[0];
  expect(nodes.get(received.find(({ label }) => label === '返回').from.port.id).groupIds[0]).toBe(getGroup('Accueil'));
  const pptx = await exportFile('PowerPoint (PPTX)', 'Download PPTX', 'lifetimes.pptx');
  const { parts: [slide] } = await presentationParts(pptx, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(5);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(5);
  const mark = /<p:cNvPr id="(\d+)" name="Cross endpoint"/.exec(slide);
  expect(mark).not.toBeNull();
  expect(slide).toContain('<a:endCxn id="' + mark[1] + '" idx="0"/>');
  for (const text of ['Vérificatrice', '临时档案', 'Créer', '清除', '返回']) expect(slide).toContain(text);
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('lifetimes.strata-diagram'), afterGate.file.bytes);
});

test('keeps typed sequence symbols editable and attached in local drawing exports', async ({ page }, evidence) => {
  for (const [name, source] of [['Roles.mmd', typedMermaidSequence], ['Roles.puml', typedPlantUmlSequence]]) {
    const engine = name.endsWith('.puml') ? 'PlantUML' : 'Mermaid';
    let review, apply;
    if (engine === 'Mermaid') {
      await open(page);
      await importFile(page, name, source, 'text/plain');
      const dialog = page.getByRole('dialog', { name: 'Build from text' });
      await button(dialog, 'Review and preview').click();
      review = dialog.getByRole('region', { name: 'Sequence diagram preview' });
      apply = button(dialog, 'Insert sequence diagram');
    } else {
      await page.goto('./?lang=en');
      const picker = page.getByLabel('Choose a local file', { exact: true });
      await picker.setInputFiles({ name, buffer: Buffer.from(source), mimeType: 'text/plain' });
      review = page.getByRole('dialog', { name: 'Open PlantUML sequence diagram' });
      apply = button(review, 'Open as new drawing');
    }
    await expect(review.getByRole('status').filter({ hasText: '8 participants' })).toHaveText('8 participants · 7 messages · 0 fragments');
    await button(review, 'Enlarge preview').click();
    await expect(review.getByRole('region', { name: 'Scrollable sequence drawing' })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath(engine + '-roles-preview.png') });
    await apply.click();
    await expect(objects(page, 'edge')).toHaveCount(7);
    await button(page, 'Fit drawing').click();

    async function savedObjects() {
      const file = await download(page, 'Save editable file');
      const { entries: [drawing] } = await openDrawingFile(new File([file.bytes], file.name));
      if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(engine + '-roles.strata-diagram'), file.bytes);
      return projectPages(drawing)[0].objects;
    }
    const before = await savedObjects();
    const queue = before.find(({ label }) => label === '待执行');
    const mark = before.find((item) => item.groupIds?.[0] === queue.groupIds[0] && item.y < queue.y && item.contours);
    expect(mark).toBeDefined();
    expect(before.filter(({ shape }) => shape === 'database')).toHaveLength(1);
    const label = canvas(page).getByText('待执行', { exact: true });
    await label.scrollIntoViewIfNeeded();
    const box = await label.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 36, y + 27, { steps: 8 });
    await page.mouse.up();
    const after = await savedObjects();
    const newQueue = after.find(({ id }) => id === queue.id), newMark = after.find(({ id }) => id === mark.id);
    const delta = [newQueue.x - queue.x, newQueue.y - queue.y];
    expect(Math.hypot(...delta)).toBeGreaterThan(10);
    expect(newMark.x - mark.x).toBeCloseTo(delta[0], 5);
    expect(newMark.y - mark.y).toBeCloseTo(delta[1], 5);
    const create = before.find(({ label: text }) => text === 'Planifier');
    const original = edgePath(create, shapeMap(before));
    const moved = edgePath(after.find(({ id }) => id === create.id), shapeMap(after));
    expect(moved[0]).toEqual(original[0]);
    moved[1].forEach((number, axis) => expect(number).toBeCloseTo(original[1][axis] + delta[axis], 5));

    await button(page, 'Export').click();
    await button(page, 'draw.io').click();
    const drawio = await download(page, 'Download editable file');
    const { project, issue } = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
    expect(issue).toBeUndefined();
    const native = projectPages(project)[0].objects;
    expect(native.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port)).toHaveLength(7);
    const nativeCreate = native.find(({ label: text }) => text === 'Planifier');
    const nativeQueue = shapeMap(native).get(nativeCreate.to.port.id);
    expect(nativeQueue.label).toBe('待执行');
    expect(native.some((item) => item.groupIds?.[0] === nativeQueue.groupIds[0] && item.y < nativeQueue.y && item.contours)).toBe(true);

    await button(page, 'Export').click();
    await button(page, 'PowerPoint (PPTX)').click();
    const pptx = await download(page, 'Download PPTX');
    const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
    expect(slide.match(/<a:stCxn /g)).toHaveLength(7);
    expect(slide.match(/<a:endCxn /g)).toHaveLength(7);
    expect(slide.match(/<a:custGeom>/g).length).toBeGreaterThanOrEqual(6);
    for (const text of ['Portail', 'Journal, 账本', '待执行', 'Planifier']) expect(slide).toContain(text);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath(engine + '-roles.drawio'), drawio.bytes);
      await writeFile(evidence.outputPath(engine + '-roles.pptx'), pptx.bytes);
    }
  }
});

test('moves a PlantUML participant box with its nested group and exports the attached messages', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({
    name: 'Systems.puml', buffer: Buffer.from(boxedPlantUmlSequence), mimeType: 'text/plain',
  });
  const review = page.getByRole('dialog', { name: 'Open PlantUML sequence diagram' });
  await expect(review.getByRole('status').filter({ hasText: '4 participants · 4 messages · 0 fragments' })).toBeVisible();
  await button(review, 'Open as new drawing').click();
  await button(page, 'Fit drawing').click();
  await expect(objects(page, 'edge')).toHaveCount(4);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('plantuml-participant-boxes.png') });

  async function save() {
    const file = await download(page, 'Save editable file');
    const { entries: [entry] } = await openDrawingFile(new File([file.bytes], file.name));
    return { file, nodes: projectPages(entry)[0].objects };
  }
  const original = await save();
  const label = canvas(page).getByText('Système local', { exact: true });
  const { x, y, width, height } = await label.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 44, y + height / 2 + 33, { steps: 8 });
  await page.mouse.up();
  const moved = await save();
  const group = (nodes) => nodes.find((item) => item.groupFrame && item.fill === '#add8e6');
  const before = group(original.nodes), after = group(moved.nodes);
  const change = [after.x - before.x, after.y - before.y];
  expect(Math.hypot(...change)).toBeGreaterThan(12);
  for (const name of ['Système local', '数据层', '入口', '账本', '异步队列']) {
    const a = original.nodes.find(({ label }) => label === name), b = moved.nodes.find(({ id }) => id === a.id);
    expect(b.x - a.x).toBeCloseTo(change[0], 5);
    expect(b.y - a.y).toBeCloseTo(change[1], 5);
  }
  for (const [name, startMoves, endMoves] of [
    ['Demander', false, true], ['写入', true, true], ['Répartir', true, true], ['Confirmer', true, false],
  ]) {
    const a = edgePath(original.nodes.find(({ label }) => label === name), shapeMap(original.nodes));
    const b = edgePath(moved.nodes.find(({ label }) => label === name), shapeMap(moved.nodes));
    for (const [index, moves] of [[0, startMoves], [1, endMoves]]) {
      b[index].forEach((number, axis) => expect(number).toBeCloseTo(a[index][axis] + (moves ? change[axis] : 0), 5));
    }
  }
  await label.dblclick();
  const editor = page.locator('.diagram-inline-text');
  await editor.getByLabel('Label text').fill('Système vérifié');
  await button(editor, 'Apply label').click();
  const edited = await save();
  expect(edited.nodes.find(({ label }) => label === 'Système vérifié').groupIds).toEqual(after.groupIds);

  await button(page, 'Export').click();
  await button(page, 'draw.io').click();
  const drawio = await download(page, 'Download editable file');
  const { project, issue } = await readDrawioFile(new File([drawio.bytes], drawio.name), null, AbortSignal.timeout(6000));
  expect(issue).toBeUndefined();
  const nodes = projectPages(project)[0].objects;
  const outer = nodes.find((item) => item.groupFrame && item.fill === '#add8e6');
  const inner = nodes.find((item) => item.groupFrame && item.fill === '#f3ecff');
  expect(inner.groupIds.slice(0, -1)).toEqual(outer.groupIds);
  expect(nodes.find(({ label }) => label === '异步队列').groupIds.slice(0, -1)).toEqual(inner.groupIds);
  expect(nodes.filter(({ kind, from, to }) => kind === 'edge' && from.port && to.port)).toHaveLength(4);

  await button(page, 'Export').click();
  await button(page, 'PowerPoint (PPTX)').click();
  const pptx = await download(page, 'Download PPTX');
  const { parts: [slide] } = await presentationParts(pptx.bytes, ['ppt/slides/slide1.xml']);
  expect(slide.match(/<p:grpSp>/g).length).toBeGreaterThanOrEqual(4);
  expect(slide.match(/<a:stCxn /g)).toHaveLength(4);
  expect(slide.match(/<a:endCxn /g)).toHaveLength(4);
  for (const text of ['Système vérifié', '数据层', '异步队列', 'Répartir']) expect(slide).toContain(text);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('participant-boxes.strata-diagram'), edited.file.bytes);
    await writeFile(evidence.outputPath('participant-boxes.drawio'), drawio.bytes);
    await writeFile(evidence.outputPath('participant-boxes.pptx'), pptx.bytes);
  }
});

test('inserts named Mermaid participant boxes on the first narrow touch', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await dialog.getByRole('textbox').fill(boxedMermaidSequence);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: '时序图预览' });
    await expect(preview.getByRole('status')).toContainText('3 个参与方 · 3 条消息 · 0 个片段');
    await button(preview, '放大预览').tap();
    await expect(preview.getByRole('region', { name: '可滚动查看的时序图' })).toBeVisible();
    const insert = button(dialog, '插入时序图');
    await insert.scrollIntoViewIfNeeded();
    const bounds = await insert.boundingBox();
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(button(page, '样式')).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas(page).getByText('Système local', { exact: true })).toBeVisible();
    await expect(objects(page, 'text').filter({ hasText: /Équipe\s*externe/ })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('mermaid-boxes-touch.png') });
  } finally {
    await context.close();
  }
});

test('repairs the original Mermaid lifetime directive and inserts it by touch at 320 pixels', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page, 'zh');
    await button(page, '样式').tap();
    await button(page, '从文字生成').tap();
    const dialog = page.getByRole('dialog', { name: '从文字生成图' });
    await dialog.getByRole('textbox').fill('参考\n~~~mermaid\nsequenceDiagram\ndestroy C\nA->>B: 无关\n~~~');
    const input = dialog.getByLabel('Mermaid 时序图源码');
    await button(dialog, '检查并预览').tap();
    await expect(dialog.getByRole('alert')).toHaveText(/第 4 行 · 请让销毁声明/);
    await expect(input).toBeFocused();
    expect(await input.evaluate((node) => node.value.slice(node.selectionStart, node.selectionEnd))).toBe('destroy C');
    await expect(objects(page, 'edge')).toHaveCount(0);
    await input.fill(archiveSequence);
    await button(dialog, '检查并预览').tap();
    const preview = dialog.getByRole('region', { name: '时序图预览' });
    await expect(preview.getByRole('status')).toHaveText('4 个参与方 · 5 条消息 · 0 个片段');
    await button(preview, '放大预览').tap();
    const surface = preview.getByRole('region', { name: '可滚动查看的时序图' });
    await expect.poll(() => surface.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const insert = button(dialog, '插入时序图');
    await insert.scrollIntoViewIfNeeded();
    const point = await insert.evaluate((el) => {
      const box = el.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      return { x, y, height: box.height, hit: el.contains(document.elementFromPoint(x, y)) };
    });
    expect(point.height).toBeGreaterThanOrEqual(44);
    expect(point.hit).toBe(true);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('lifetime-touch.png') });
    await page.touchscreen.tap(point.x, point.y);
    await expect(objects(page, 'edge')).toHaveCount(5);
    await button(page, '撤销绘图').tap();
    await expect(objects(page, 'edge')).toHaveCount(0);
  } finally { await context.close(); }
});
