import { calendarCsv, sampleTimes } from './worksheet-calendar-fixture.mjs';
import { worksheetCalendarScale } from '../src/diagram/worksheet-plot-calendar.js';
import { measurementCsv, plotMapping, preciseMeasurements, wideMeasurementsCsv, logarithmicMeasurementsCsv, panelMeasurementsCsv, panelPlotMapping, categoryColumnCsv } from './diagram-plot-fixture.mjs';
import { measurementTrace } from '../src/diagram/worksheet-plot-source.js';
import { readWorksheetOrigin } from '../src/diagram/worksheet-origin.js';
import { planWorksheetPlot, plotColumns } from '../src/diagram/worksheet-plot.js';
import { structuredTreeProject } from '../src/diagram/project-import.js';
import { maxDiagramLabel, maxDiagramNote, maxDiagramObjects } from '../src/diagram/model.js';
import { editableTreeSnapshot } from '../src/reader/graph-export.js';
import { layoutTree } from '../src/reader/graph-layout.js';
import { readWorksheetExportCells } from '../src/diagram/worksheet-export.js';
import { keyOf } from '../src/spreadsheet/cells.js';
import { readWorksheetTableWindow, visibleWorksheetTable } from '../src/spreadsheet/sheet-preview-client.js';
import { openSheetPreview } from '../src/spreadsheet/sheet-preview.js';
import { drawioImageCrop, fullImageCrop, imageCropForFrame, imageCropFromPixels, imageCropPixels, imageSourceFrame, orientedImageCrop, readDrawioImageCrop, readExcalidrawImageCrop, unorientImageCrop } from '../src/diagram/image-crop.js';
import { imageOrientationMatrix, orientedImagePoint, orientedImageSize, readImageFlip, rotateImageFrame, unorientedImagePoint } from '../src/diagram/image-orientation.js';
import assert from 'node:assert/strict';
import { pipelineSvg, referencedSvg } from './diagram-svg-fixture.mjs';
import { readSvgFile, svgFreeEndpoints } from '../src/diagram/svg-file.js';
import { readSvgPath } from '../src/diagram/svg-path.js';
import { canInsertContourPoint, contourPoints, contourPointPosition, contourSegments, insertContourPoint, moveContourPoint, nearestContourSegment, setContourAnchorMode } from '../src/diagram/contour-points.js';
import { contourRemovalTarget, planContourRemoval } from '../src/diagram/contour-removal.js';
import { contourJoinTargets, openContourEnds, planContourJoin } from '../src/diagram/contour-join.js';
import { contourCutAnchor, planContourCut } from '../src/diagram/contour-cut.js';
import { planContourSegmentChange, worldContourCommands } from '../src/diagram/contour-topology.js';
import { fitImportedContour } from '../src/diagram/imported-geometry.js';
import { contourBounds, contourSpans, readContours, segmentPoint } from '../src/diagram/paths.js';
import { canClosePenPath, maxPenAnchors, penAnchor, penPathCommands, penPathItem } from '../src/diagram/path-pen.js';
import { readSvgTransform, svgPaintReference, svgReference, svgRules, svgViewport } from '../src/diagram/svg-style.js';
import { affinePoint } from '../src/pdf/affine.js';
import { findDrawingText } from '../src/diagram/drawing-find.js';
import { applyDrawingReplacement, planDrawingReplacement, selectDrawingReplacement } from '../src/diagram/drawing-replace.js';
import { drawingHistory, reconcileDrawingHistories, reduceDrawingHistory, stepSharedDrawingHistory } from '../src/diagram/drawing-history.js';
import { replacementFixture } from './diagram-replace-fixture.mjs';
import { drawingFormatFixture } from './diagram-format-fixture.mjs';
import { applyDrawingStyle, captureDrawingStyle } from '../src/diagram/style-transfer.js';
import { planPostgresDrawing } from '../src/diagram/postgres-drawing.js';
import { isPostgresText, maskPgDumpEnvelope, postgresSource } from '../src/diagram/postgres-format.js';
import { brokenSql, ledgerSql, pgDumpSql } from './diagram-postgres-fixture.mjs';
import { planDbmlDrawing } from '../src/diagram/dbml-drawing.js';
import { databaseRelationText, pruneDatabaseBindings } from '../src/diagram/database-links.js';
import { dbmlSource, isDbmlText } from '../src/diagram/dbml-format.js';
import { aliasDbml, brokenDbml, ledgerDbml } from './diagram-dbml-fixture.mjs';
import { D2 } from '@d2lang/d2';
import { planD2Drawing } from '../src/diagram/d2-drawing.js';
import { d2Source, isD2Text } from '../src/diagram/d2-format.js';
import { layeredLedgerD2, ledgerD2, longSequenceD2, nestedSequenceD2, sequenceD2 } from './diagram-d2-fixture.mjs';
import { instance as graphvizInstance } from '@viz-js/viz';
import { planGraphvizDrawing } from '../src/diagram/graphviz-drawing.js';
import { isGraphvizText } from '../src/diagram/graphviz-format.js';
import { graphvizRecordPorts } from '../src/diagram/graphviz-records.js';
import { workflowDot } from './diagram-graphviz-fixture.mjs';
import test from 'node:test';
import { checkStoredHeaders } from './stored-zip.mjs';
import { crc32, deflateSync, gzipSync, inflateRawSync } from 'node:zlib';
import { decodePDFRawStream, PDFDocument } from 'pdf-lib';
import { BlobReader, BlobWriter, TextReader, TextWriter, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { SaxesParser } from 'saxes';
import { shapeCatalog, shapeGeometry } from '../src/diagram/catalog.js';
import { drawioDocument, drawioFigure } from '../src/diagram/drawio.js';
import { excalidrawDocument } from '../src/diagram/excalidraw-write.js';
import { readExcalidrawFile } from '../src/diagram/excalidraw-file.js';
import { drawingSourceLimit, locateDrawingImage } from '../src/diagram/embedded-drawing.js';
import { excalidrawPng, excalidrawScene, excalidrawSvg } from './diagram-excalidraw-fixture.mjs';
import { readTldrawFile } from '../src/diagram/tldraw-file.js';
import { tldrawFixture, tldrawStrokeEncodings } from './diagram-tldraw-fixture.mjs';
import { planMarkdownOutline } from '../src/diagram/outline-drawing.js';
import { readMindMapFile } from '../src/diagram/mind-map-file.js';
import { readOpmlFile } from '../src/diagram/opml-file.js';
import { largeOpml, opmlReview, opmlSourceNote } from './diagram-opml-fixture.mjs';
import { readXmindFile } from '../src/diagram/xmind-file.js';
import { compatibilityXmind, legacyXmind, xmindArchive, xmindReview, xmindSheets } from './diagram-xmind-fixture.mjs';
import { approvalMindMap, archiveNote } from './diagram-mm-fixture.mjs';
import { addMindMapTopic, mindMapBranch } from '../src/diagram/mind-map-drawing.js';
import { foldedMindMap, mindMapTopology, unfoldTopic, withoutTopicBranch } from '../src/diagram/mind-map.js';
import { looksLikeOutline } from '../src/diagram/outline-format.js';
import { noteAfterReview, researchOutline } from './diagram-outline-fixture.mjs';
import { locateDrawio, readDrawioFile } from '../src/diagram/drawio-file.js';
import { readVisioFile } from '../src/diagram/visio-file.js';
import { visioFixture } from './diagram-visio-fixture.mjs';
import { drawioBorderlessStations, drawioCaptionSource, drawioDirectionPaths, drawioDirections, drawioPacket, drawioPng, drawioSubmission, editableDrawioSvg, pngChunk } from './diagram-drawio-fixture.mjs';
import { tldrawLabel } from '../src/diagram/tldraw-style.js';
import { shapeText } from '../src/diagram/visio-sheets.js';
import { mapCaption } from '../src/diagram/mind-map-text.js';
import { drawioPlainText } from '../src/diagram/drawio-style.js';
import { pdfDimensions, pngDimensions } from '../src/diagram/figure-size.js';
import { smoothPenPoints } from '../src/diagram/pen.js';
import { exportPresentation, exportWorksheetPresentation } from '../src/diagram/presentation.js';
import { planWorksheetSlides, worksheetSlideSettings } from '../src/diagram/worksheet-slides.js';
import { worksheetBarArtwork, worksheetCellAppearance } from '../src/diagram/worksheet-cell-artwork.js';
import { projectWorksheetIconSet, readWorksheetIconSet } from '../src/spreadsheet/worksheet-icon-sets.js';
import { worksheetFormatGrid } from '../src/spreadsheet/worksheet-formatting.js';
import { planSavedWorksheetSlides, savedWorksheetSlideGrids, savedWorksheetSlideSections, worksheetPrintAreas } from '../src/diagram/worksheet-print-slides.js';
import { bandIndices, tableBands } from '../src/shared/table-pagination.js';
import { printGridPosition, printGridSize, worksheetPrintLayout } from '../src/spreadsheet/print-layout.js';
import { openDrawingFile, packDrawingFile } from '../src/diagram/project-file.js';
import { changeDiagramPages, makePage, pageBackgroundGroups, pageBackgrounds, projectPages } from '../src/diagram/pages.js';
import { drawingBackgroundScene, withBackgroundLayers } from '../src/diagram/background.js';
import { drawingPageDestination } from '../src/diagram/page-links.js';
import { laneCenter, laneContains, laneMemberBounds, makeSwimlanePool, resizeSwimlaneBand, sizeSwimlanePool, splitSwimlanePhases, swimlaneCell, swimlaneLayout } from '../src/diagram/swimlanes.js';
import { recognizeStroke, recognizeStrokeGroup } from '../src/diagram/recognize.js';
import { materializeRecognition } from '../src/diagram/drawing.js';
import { buildTemplate, diagramTemplates } from '../src/diagram/templates.js';
import { worksheetItem } from '../src/diagram/media.js';
import { planWorksheetFlow, suggestWorkflowColumns, workflowColumns, workflowRowLimit, worksheetSource } from '../src/diagram/worksheet-flow.js';
import { planWorksheetRefresh, worksheetScope } from '../src/diagram/worksheet-refresh.js';
import { defaultDiagramLayers } from '../src/diagram/layers.js';
import { planMermaidFlow } from '../src/diagram/mermaid-flow.js';
import { planMermaidSequence } from '../src/diagram/mermaid-sequence.js';
import { parseMermaidSequence } from '../src/diagram/mermaid-sequence-source.js';
import { boxedPlantUmlSequence, lifecyclePlantUml, typedPlantUmlSequence } from './diagram-plantuml-fixture.mjs';
import { planPlantUmlSequence, readPlantUmlFile } from '../src/diagram/plantuml-sequence.js';
import { archiveSequence, boxedMermaidSequence, reviewSequence, typedMermaidSequence } from './diagram-sequence-fixture.mjs';
import { isMermaidErText, isMermaidSequenceText, isMermaidText } from '../src/diagram/mermaid-source.js';
import { planMermaidEr } from '../src/diagram/mermaid-er.js';
import { markerPath } from '../src/diagram/styles.js';
import { invoiceEr, nestedEr } from './diagram-er-fixture.mjs';
import { planGraphmlDrawing } from '../src/diagram/graphml-drawing.js';
import { readBpmnFile } from '../src/diagram/bpmn-file.js';
import { approvalBpmn } from './diagram-bpmn-fixture.mjs';
import { readDxfFile } from '../src/diagram/dxf-file.js';
import { exportDxf } from '../src/diagram/dxf-export.js';
import { attributeDxf, binaryPlateDxf, complexDxf, legacyPlateDxf, plateDxf, solidHatchLimitsDxf, visibilityDxf } from './diagram-dxf-fixture.mjs';
import { readGraphmlFile } from '../src/diagram/graphml-file.js';
import { graphmlSelection, maxGraphmlBytes } from '../src/diagram/graphml-format.js';
import { angularJunction, arcLengthKind, circularGeometry, dimensionEnds, dimensionLayout, dimensionSpan, ordinateLayout, ordinateSpan, radialLayout, radialSpan } from '../src/diagram/dimensions.js';
import { pathCommand, splitCubic } from '../src/diagram/paths.js';

import { graphmlDocument } from '../src/diagram/graphml-write.js';
import { groupedGraphml, legacyGraphml, modernGraphml } from './diagram-graphml-fixture.mjs';
import { segmentCrossesBox } from '../src/diagram/routing.js';
import {
  adjacentAngularDimension, alignItem, angularSourceMap, arrangeFlow, arrangeSelection, attachOpenEnds, boxItem, buildFlow, changeImageCrop, imageOrientationPlan,
  radialDimensionFor, refreshDrawingDimensions, replaceImageAsset, diagramDefaults, diagramFile,
  captureDiagramBlock, cloneDiagramItems, connectDiagramBlocks, coordinateDimensionFor, dimensionBetween, dimensionSeriesAxis, duplicateSelection, edgeItem, edgePath, expandGroups, groupSelection, inkItem, parseDiagram, removeItems,
  placeSelectionInLane, refreshSwimlaneMembership, reshapeSwimlanePool, resizeItem, reverseDimensionSeries, shapeMap, swimlaneBandMinimum, throughPort, translateItem, translateSelection, ungroupSelection,
} from '../src/diagram/model.js';
import { figureBoard, figureBounds, figureDelivery, figureHierarchy, figureScene, wrapFigureText } from '../src/diagram/scene.js';
import { exportDrawingPages, exportFigure, svgFigure } from '../src/diagram/export.js';
import { editableDiagramIds, layerOf, mergeDiagramLayers, putOnLayer, visibleDiagramObjects } from '../src/diagram/layers.js';

test('keeps complete characters at imported drawing label limits and preserves original notes', async () => {
  const viz = await graphvizInstance();
  const signal = AbortSignal.timeout(10_000);
  const ignored = () => {};
  const styles = { characterStyles: () => new Map() };
  const scientist = '👩🏾‍🔬';
  for (const [start, symbol, tail, suffix] of [
    [157, scientist, '', '…'], [158, 'e\u0301', '!', '…'], [158, '😀', '!', '…'],
    [159 - scientist.length, scientist, '!!', scientist + '…'], [160 - scientist.length, scientist, '', scientist],
  ]) {
    const prefix = 'a'.repeat(start);
    const text = prefix + symbol + tail;
    const scene = excalidrawScene({ image: false });
    scene.elements.find(({ id }) => id === 'topic').originalText = text;
    const excalidraw = await readExcalidrawFile(new File([JSON.stringify(scene)], 'Note.excalidraw'), null, signal);
    const drawio = await readDrawioFile(new File([drawioCaptionSource([['0', text]])], 'Note.drawio'), null, signal);
    const graphml = `<graphml><key id="label" for="node" attr.name="label" attr.type="string"/>
      <graph edgedefault="directed"><node id="n"><data key="label">${text}</data></node></graph></graphml>`;
    const dbml = planDbmlDrawing(`Table "${text}" {\n "${text}" int\n}`);
    const map = mapCaption(text, [], ignored, 1);
    if (text.length > 160) {
      assert.equal(map.notes[0], text);
      assert.equal(dbml.objects[0].note, text);
      assert.ok(dbml.objects[1].note.startsWith(text));
    }
    const labels = {
      drawio: drawio.project.pages[0].objects[0].label,
      excalidraw: excalidraw.project.pages[0].objects[0].label,
      tldraw: tldrawLabel({ text }, ignored).label,
      visio: shapeText(null, { children: [{ name: 'Text', body: text, children: [] }] }, new Map(), styles, ignored).label,
      d2: planD2Drawing({ shapes: [
        { id: 'n', type: 'rectangle', label: text, pos: { x: 0, y: 0 }, width: 80, height: 60 },
      ] }).objects[0].label,
      graphviz: planGraphvizDrawing(viz.renderJSON(`digraph { n [label="${text}"] }`)).objects[0].label,
      graphml: planGraphmlDrawing(graphml).objects[0].label,
      mindMap: map.label,
      database: dbml.objects[0].label,
    };
    if (text.length > 160) labels.column = dbml.objects[1].label;
    for (const [format, label] of Object.entries(labels)) {
      assert.equal(label, prefix + suffix, `${format} · ${symbol} at offset ${start}`);
    }
  }
});

test('keeps DXF and BPMN labels intact at code point and UTF-16 limits', async () => {
  const prefix = 'a'.repeat(maxDiagramLabel - 1);
  const text = prefix + 'e\u0301x';
  const dxf = await readDxfFile(new File([plateDxf.replace('Mounting plate', text)], 'Plate.dxf'), AbortSignal.timeout(5000));
  const item = dxf.project.pages[0].objects.find(({ label }) => label.startsWith(prefix));
  const source = approvalBpmn.replace('核对资料', text);
  const bpmn = await readBpmnFile(new File([source], 'Approval.bpmn'), undefined, { drawing: 'Drawing', page: String });
  const task = bpmn.project.pages[0].objects.find(({ label }) => label.startsWith(prefix));
  assert.equal(item.label, prefix);
  assert.equal(task.label, prefix);
});

test('retains the original DXF text in a bounded note through save, reopen and draw.io', async () => {
  const signal = AbortSignal.timeout(5000);
  const prefix = 'a'.repeat(maxDiagramLabel - 1) + '😀';
  const text = prefix + ' tail';
  const { project } = await readDxfFile(new File([plateDxf.replace('Mounting plate', text)], 'Plate.dxf'), signal);
  const saved = parseDiagram(await diagramFile(project.pages[0]).text());
  const item = saved.objects.find(({ label }) => label === prefix);
  assert.equal(item.note, text);
  for (const note of ['X'.repeat(maxDiagramNote + 1), 123]) {
    assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [{ ...item, note }] })), /note/);
  }
  const file = new File([await drawioDocument(project.pages, signal)], 'Plate.drawio');
  const copy = await readDrawioFile(file, null, signal);
  assert.ok(copy.project.pages[0].objects.some(({ note }) => note === text));
});

test('avoids partial characters in SVG notes, draw.io tooltips and mind map notes', async () => {
  const signal = AbortSignal.timeout(5000);
  const prefix = 'x'.repeat(maxDiagramNote - 2);
  const text = prefix + 'e\u0301x';
  const xml = drawioCaptionSource([['0', 'A']])
    .replace('<mxCell id="caption-0"', `<UserObject id="caption-0" tooltip="${text}"><mxCell`)
    .replace('</mxCell></root>', '</mxCell></UserObject></root>');
  const drawing = await readDrawioFile(new File([xml], 'Note.drawio'), null, signal);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
    <rect width="100" height="100"><desc>${prefix}👩🏾‍🔬</desc></rect></svg>`;
  const shape = await readSvgFile(new File([svg], 'Box.svg'), signal);
  const map = mapCaption('Box', [prefix + '👩🏾‍🔬'], () => {}, 1);
  assert.equal(drawing.project.pages[0].objects[0].note, prefix + '…');
  assert.equal(shape.project.pages[0].objects[0].note, prefix);
  assert.equal(map.notes[0], prefix);
});

test('shortens category ticks and titles without splitting the final character or changing the source', async () => {
  const prefix = 'a'.repeat(30);
  const name = prefix + '👩🏾‍🔬';
  const workbook = await openSheetPreview(new File([categoryColumnCsv.replace('001', name)], 'balances.csv'));
  const columns = [0, 1, 2];
  const data = await workbook.projectRows(0, { first: 1, last: 3, columns, includeNumbers: true, limit: 12 });
  const mapping = { x: 0, traces: [{ y: 1, name: 'Baseline' }, { y: 2, name: 'Change' }] };
  const title = 'b'.repeat(maxDiagramLabel - 1);
  const plan = planWorksheetPlot(data, columns, mapping, { mode: 'column', scales: { x: 'category' },
    titles: { x: title + '😀', y: 'Count' } });
  assert.equal(plan.unitPoints[0].xText, name);
  assert.ok(plan.items.some(({ label }) => label === title));
  assert.equal(plan.items.find(({ label }) => label?.startsWith(prefix)).label, prefix + '…');
});

test('copies projected JSON cards and connectors within the drawing page object capacity', () => {
  const leaf = (id) => ({ id, node: 'value ' + id, label: 'key ' + id, children: [] });
  const tree = { ...leaf('root'), children: [leaf('first'), leaf('second')] };
  const snapshot = (root, horizontal, geometry) => editableTreeSnapshot(layoutTree(root, horizontal, geometry), 17, (node) => node);
  for (const horizontal of [true, false]) {
    const projected = snapshot(tree, horizontal);
    const project = structuredTreeProject('JSON draft', projected);
    const objects = project.pages[0].objects;
    assert.equal(objects.length, 5);
    assert.equal(objects[1].label, 'key first\nvalue first');
    assert.equal(objects[1].x, projected.nodes[1].x);
    assert.equal(objects[1].y, projected.nodes[1].y);
    assert.deepEqual(objects[3].from.port, { id: 1, side: horizontal ? 'right' : 'bottom', ratio: .5 });
    assert.deepEqual(objects[3].to.port, { id: 2, side: horizontal ? 'left' : 'top', ratio: .5 });
    assert.equal(objects[4].to.port.id, 3);
  }
  const geometry = { width: 20, height: 72, gapX: 2, gapY: 20 };
  const children = Array.from({ length: maxDiagramObjects / 2 }, (_, index) => leaf('k' + index));
  const fits = snapshot({ ...tree, children: children.slice(1) }, false, geometry);
  assert.equal(structuredTreeProject('Fits', fits).pages[0].objects.length, maxDiagramObjects - 1);
  const excess = snapshot({ ...tree, children }, false, geometry);
  assert.equal(excess.nodes.length + excess.edges.length, maxDiagramObjects + 1);
  assert.throws(() => structuredTreeProject('Too many items', excess), { sourceIssue: { code: 'capacity' } });
});

test('opens ASCII, legacy GBK and binary DXF plates at the same physical scale', async () => {
  for (const contents of [plateDxf, legacyPlateDxf(), binaryPlateDxf()]) {
    const result = await readDxfFile(new File([contents], '安装板.DXF'), AbortSignal.timeout(4000));
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.summary, { objects: 9, layers: 5, units: 'mm', dimensions: 1 });
    assert.deepEqual(result.notes, []);
    const [{ objects, layers, dimensionScale }] = result.project.pages;
    assert.equal(dimensionScale.unit, 'mm');
    assert.deepEqual(layers.map(({ name, hidden, locked }) => [name, !!hidden, !!locked]),
      [['Profile', false, false], ['Bores', false, false], ['Centre', false, true], ['Construction', true, false], ['Notes', false, false]]);
    const marks = objects.filter((item) => item.shape === 'ellipse');
    assert.equal(marks.length, 2);
    assert.ok(marks.every((item) => Math.abs(item.width * dimensionScale.factor - 10) < 1e-8));
    assert.equal(objects[4].strokeStyle, 'dash-dot');
    const dimension = objects.find((item) => item.dimension);
    assert.equal(dimension.dimension.mode, 'horizontal');
    assert.ok(Math.abs(dimension.fontSize * dimensionScale.factor - 2.5 * 1.45) < 1e-8);
    assert.ok(Math.abs(dimensionSpan(dimension.from.point, dimension.to.point, dimension.dimension.mode) * dimensionScale.factor - 80) < 1e-8);
    assert.equal(objects.at(-1).label, '安装板 / Plaque');
    const profile = objects[0].contours[0].commands;
    assert.equal(profile.at(-1).type, 'Z');
    assert.ok(profile.some(({ type }) => type === 'C'));
  }
});

test('round-trips editable DXF model space with the physical unit, hidden layer and native dimension', async () => {
  const signal = AbortSignal.timeout(5000);
  const source = await readDxfFile(new File([plateDxf], 'plate.dxf'), signal);
  const page = source.project.pages[0];
  for (const [version, header] of [['r2000', 'AC1015'], ['r2010', 'AC1024']]) {
    const file = exportDxf(page, [], { dxfVersion: version }, signal);
    assert.ok((await file.text()).includes(header));
    const reopened = await readDxfFile(new File([file], 'roundtrip.dxf'), signal);
    assert.deepEqual(reopened.summary, { objects: 9, layers: 5, units: 'mm', dimensions: 1 });
    const [{ objects, layers, dimensionScale }] = reopened.project.pages;
    const measure = objects.find((item) => item.dimension);
    assert.ok(Math.abs(dimensionSpan(measure.from.point, measure.to.point, measure.dimension.mode) * dimensionScale.factor - 80) < 1e-8);
    assert.ok(layers.find((item) => item.name === 'Construction').hidden);
    assert.ok(layers.find((item) => item.name === 'Centre').locked);
    assert.ok(objects.some((item) => item.label === '安装板 / Plaque'));
  }
});

test('keeps page and layer names intact at the drawing name limit', async () => {
  const signal = AbortSignal.timeout(5000);
  const prefix = 'a'.repeat(79);
  for (const [name, expected] of [[prefix + '👩🏽‍🔬', prefix], [prefix + 'e\u0301', prefix], ['a'.repeat(78) + '😀', 'a'.repeat(78) + '😀']]) {
    const xml = drawioCaptionSource([['0', 'A']]).replace('Station captions', name)
      .replace('id="1" parent="0"', 'id="1" parent="0" value="' + name + '"');
    const drawing = await readDrawioFile(new File([xml], 'Copy.drawio'), null, signal);
    const page = drawing.project.pages[0];
    assert.equal(page.name, expected);
    assert.equal(page.layers[0].name, expected);
    const dxf = plateDxf.replaceAll('Profile', name);
    const result = await readDxfFile(new File([dxf], name + '.dxf'), signal);
    assert.equal(result.project.pages[0].name, expected);
    assert.ok(result.project.pages[0].layers.some(layer => layer.name === expected));
  }
});

test('shortens DXF layer names before a whole character, including duplicate suffixes', async () => {
  const prefix = 'a'.repeat(74);
  const full = '😀'.repeat(40);
  const signal = AbortSignal.timeout(5000);
  for (const [name, first, second] of [[prefix + 'e\u0301', prefix, prefix + '-2'], [full, full, '😀'.repeat(39) + '-2']]) {
    const layers = [{ id: 0, name }, { id: 1, name }];
    const objects = layers.map(({ id }) => putOnLayer(boxItem(id + 1, 'shape', 'rectangle',
      { x: id * 120, y: 30, width: 80, height: 40 }, diagramDefaults, 'P' + id), id));
    const file = await exportFigure(objects, { format: 'dxf', title: 'Study', layers, dxfVersion: 'r2010' }, signal);
    const { project } = await readDxfFile(new File([file], 'study.dxf'), signal);
    assert.deepEqual(project.pages[0].layers.map(layer => layer.name), [first, second]);
  }
});

test('does not leave partial symbols in project names or imported frame names', async () => {
  const signal = AbortSignal.timeout(5000);
  const prefix = 'p'.repeat(79);
  const name = prefix + '👩🏽‍🔬';
  const title = 'b'.repeat(159);
  const scene = excalidrawScene({ image: false });
  scene.elements.find(({ type }) => type === 'frame').name = name;
  const file = new File([JSON.stringify(scene)], title + 'e\u0301.excalidraw');
  const { project } = await readExcalidrawFile(file, null, signal);
  assert.equal(project.name, title);
  assert.equal(project.pages[0].panels[0].name, prefix);
  const tldraw = JSON.stringify(tldrawFixture()).replace('手稿区域', name);
  const copy = await readTldrawFile(new File([tldraw], 'Mixed.tldr'), signal);
  assert.equal(copy.project.pages[0].panels[0].name, prefix);
});

test('keeps hidden DXF entities editable without including them in a default export', async () => {
  const signal = AbortSignal.timeout(5000);
  const open = async (data) => (await readDxfFile(new File([data], 'visibility.dxf'), signal)).project.pages[0];
  const page = await open(visibilityDxf());
  const saved = parseDiagram(await diagramFile(page).text());
  const check = ({ objects, layers }, count) => {
    assert.equal(objects.length, count);
    const visible = visibleDiagramObjects(objects, layers);
    assert.deepEqual(visible.map(({ label }) => label).sort(), ['', 'TITLE']);
    assert.equal(visible.find(({ label }) => !label).contours[0].commands.at(-1).type, 'Z');
  };
  check(saved, 5);
  const options = { format: 'dxf', title: 'Visibility', layers: saved.layers, dimensionScale: saved.dimensionScale };
  check(await open(await exportFigure(saved.objects, options, signal)), 2);
  check(await open(await exportFigure(saved.objects, { ...options, includeHidden: true }, signal)), 5);
});

test('applies DXF attribute visibility within each INSERT sequence and across nested blocks', async () => {
  const { project, notes } = await readDxfFile(new File([attributeDxf], 'assembly.dxf'), AbortSignal.timeout(5000));
  assert.deepEqual(notes.map(({ code, count }) => [code, count]), [['dxfPaper', 1], ['dxfPlane', 1]]);
  const { objects, layers } = project.pages[0];
  const visible = visibleDiagramObjects(objects, layers);
  assert.deepEqual(visible.map(({ label }) => label), ['AFTER', 'PART', 'INNER', 'ON', 'CONST', 'NEXT', 'DETACHED', 'FREE']);
  assert.equal(objects.length, 22);
});

test('requires explicit inclusion to export an entirely hidden DXF drawing', async () => {
  const signal = AbortSignal.timeout(5000);
  const open = async (data) => (await readDxfFile(new File([data], 'hidden.dxf'), signal)).project.pages[0];
  const { objects, layers } = await open(visibilityDxf(true));
  const options = { format: 'dxf', title: 'Hidden', layers };
  await assert.rejects(exportFigure(objects, options, signal), /Show a layer/);
  const copy = await open(await exportFigure(objects, { ...options, includeHidden: true }, signal));
  assert.equal(copy.objects.length, 5);
  assert.deepEqual(visibleDiagramObjects(copy.objects, copy.layers), []);
});

test('round-trips a single straight DXF solid hatch with color, calibrated bounds, and no added stroke', async () => {
  const signal = AbortSignal.timeout(5000);
  for (const [dxfVersion, fill] of [['r2010', '#208863'], ['r2000', '#00ff00']]) {
    const item = boxItem(1, 'shape', 'rectangle', { x: 10, y: 20, width: 80, height: 40 }, { ...diagramDefaults, fill });
    const page = { objects: [item], layers: [{ id: 0, name: 'Solid area' }], dimensionScale: { unit: 'mm', factor: 1, precision: 2 } };
    const file = exportDxf(page, [], { dxfVersion }, signal);
    assert.match(await file.text(), /\r?\nHATCH\r?\n/u);
    const reopened = await readDxfFile(new File([file], 'filled-area.dxf'), signal);
    assert.deepEqual(reopened.notes, []);
    assert.equal(reopened.summary.objects, 2);
    const [filledPage] = reopened.project.pages;
    const [area, outline] = filledPage.objects;
    assert.equal(area.fill, fill);
    assert.equal(area.contours[0].role, 'fill');
    assert.equal(area.contours[0].commands.at(-1).type, 'Z');
    assert.equal(outline.contours[0].role, 'outline');
    assert.equal(filledPage.layers[0].name, 'Solid area');
    assert.ok(Math.abs(area.width * filledPage.dimensionScale.factor - 80) < 1e-8);
    assert.ok(Math.abs(area.height * filledPage.dimensionScale.factor - 40) < 1e-8);
    const paths = figureBoard(filledPage)[0].paths;
    assert.equal(paths.length, 1);
    assert.equal(paths[0].fill, fill);
    assert.equal(paths[0].stroke, 'none');
  }
});

test('round-trips literal DXF labels containing caret and percent control sequences', async () => {
  const signal = AbortSignal.timeout(5000);
  const label = 'A^2 ^J %%d %%P %%c %%% {plate} 45°';
  const item = boxItem(1, 'shape', 'rectangle', { x: 10, y: 20, width: 800, height: 70 }, diagramDefaults, label);
  for (const dxfVersion of ['r2000', 'r2010']) {
    const file = exportDxf({ objects: [item] }, [], { dxfVersion }, signal);
    const result = await readDxfFile(new File([file], 'literal.dxf'), signal);
    assert.equal(result.project.pages[0].objects.find((object) => object.label)?.label, label);
  }
});

test('skips unsupported DXF hatch boundaries and planes without filling holes or exceeding the straight edge limit', async () => {
  const result = await readDxfFile(new File([solidHatchLimitsDxf], 'hatch-limits.dxf'), AbortSignal.timeout(5000));
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.notes.map(({ code, count }) => [code, count]), [['dxfEntities', 10], ['dxfPlane', 2]]);
  const [page] = result.project.pages;
  assert.equal(page.objects.length, 2);
  assert.equal(page.objects[0].kind, 'edge');
  assert.equal(page.layers.length, 1);
  assert.equal(page.objects[1].fill, '#208863');
  assert.equal(page.objects[1].contours[0].commands.length, 98);
});

test('keeps escaped DXF MTEXT paths literal while decoding authored paragraphs and formatting', async () => {
  const annotations = [
    [String.raw`Drawing folder C:\\Projects\\Quay\P{\C2;Alignment\~\U+00C9} \S1^2; %%d`,
      String.raw`Drawing folder C:\Projects\Quay` + '\nAlignment É 1/2 °'],
    [String.raw`Folder C:\\\PNext \{aisle\} \\U+0041`, 'Folder C:\\\n' + String.raw`Next {aisle} \U+0041`],
    [String.raw`Literal \\C2;\P{\C5;Check} \S1#2;`, String.raw`Literal \C2;` + '\nCheck 1/2'],
  ];
  for (const [markup, label] of annotations) {
    const source = new File([plateDxf.replace('安装板 / Plaque', markup)], 'Plate notes.dxf');
    const result = await readDxfFile(source, AbortSignal.timeout(4000));
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.notes, []);
    assert.equal(result.project.pages[0].objects.at(-1).label, label);
  }
});

test('keeps authored DXF dimension text and mirrored blocks while reporting excluded geometry', async () => {
  const open = (contents, signal = AbortSignal.timeout(4000)) => readDxfFile(new File([contents], 'blocks.dxf'), signal);
  const result = await open(complexDxf);
  assert.equal(result.issue, undefined);
  assert.equal(result.summary.dimensions, 0);
  assert.equal(result.summary.objects, 12);
  assert.deepEqual(result.notes.map(({ code, count }) => [code, count]),
    [['dxfDimensions', 1], ['dxfReferences', 1], ['dxfPlane', 1], ['dxfPaper', 1]]);
  const [{ objects, dimensionScale }] = result.project.pages;
  assert.ok(objects.some(({ label }) => label === '160 mm'));
  const [first, second] = objects.slice(-2);
  assert.equal(first.shape, 'ellipse');
  assert.equal(second.shape, 'ellipse');
  assert.ok(Math.abs((first.x + first.width / 2 - objects[0].x) * dimensionScale.factor - 6) < 1e-8);
  assert.ok(Math.abs((second.y - first.y) * dimensionScale.factor + 6) < 1e-8);
  assert.ok(Math.abs(first.width * dimensionScale.factor - 2) < 1e-8);
  assert.ok(Math.abs(first.height * dimensionScale.factor - 4) < 1e-8);

  const extreme = await open(plateDxf
    .replace('40\r\n3\r\n1\r\nMounting plate', '40\r\n300\r\n1\r\nMounting plate')
    .replace('40\r\n3\r\n1\r\n安装板', '40\r\n0.0001\r\n1\r\n安装板'));
  assert.equal(extreme.issue, undefined);
  assert.equal(extreme.project.pages[0].objects.find(({ label }) => label === 'Mounting plate').fontSize, 72);
  assert.equal(extreme.project.pages[0].objects.at(-1).fontSize, 10);
  assert.equal((await open(plateDxf.replace('EOF', 'TRUNCATED'))).issue.code, 'dxfFormat');
  assert.equal((await open(new Uint8Array(8 * 1024 * 1024 + 1))).issue.code, 'dxfSize');
  await assert.rejects(open(plateDxf, AbortSignal.abort()), { name: 'AbortError' });
});

const withPressure = (points) => points.map(([x, y]) => [x, y, .5]);
const box = (id, x, y, shape = 'rectangle', label = '') => boxItem(id, 'shape', shape, { x, y, width: 120, height: 80 }, diagramDefaults, label);
const measure = (text, size) => Array.from(text).length * size * .64;

test('wraps long drawing words without separating a combining mark, vowel or emoji', () => {
  const width = (text) => Array.from(text).length * 10;
  for (const character of ['e\u0301', 'سَ', '👩🏾‍🔬']) {
    assert.deepEqual(wrapFigureText('A' + character + 'Z', 20, 10, width), ['A', character, 'Z']);
  }
  assert.deepEqual(wrapFigureText('AB CD\nXYZ', 20, 10, width), ['AB', 'CD', 'XY', 'Z']);
});

test('keeps authored line breaks in drawing labels, worksheet slide layouts and editable tables', async () => {
  const signal = AbortSignal.timeout(5000);
  const text = 'Lot1\u2028Lot2\u2029Lot3\vLot4\nLot5';
  const lines = ['Lot1', 'Lot2', 'Lot3', 'Lot4', 'Lot5'];
  const expected = lines.join('\n');
  const source = await openSheetPreview(new File(['Name,Data\r\nA,"' + text + '"'], 'Notes.csv'));
  const preview = await source.previewWindow(0, { row: 0, column: 0, rows: 2, columns: 2 });
  const shape = { ...box(1, 0, 0, 'rectangle', text), width: 400, height: 160 };
  const table = { ...box(2, 0, 180), kind: 'table', label: 'Notes', width: 300, height: 320, preview };
  assert.deepEqual(figureScene([shape])[0].labels.map(line => line.value), lines);
  const slide = async input => (await planWorksheetSlides(input,
    { name: 'Notes', repeatRows: 1, repeatColumns: 0 }, signal)).slideAt(0).table.preview;
  const control = { ...preview, cells: [['Name', 'Data'], ['A', expected]] };
  assert.deepEqual(await slide(preview), await slide(control));
  const drawing = await drawioFigure([shape, table], 'Lots', signal);
  const { project } = await readDrawioFile(new File([drawing], 'Lots.drawio'), null, signal);
  const [label, grid] = project.pages[0].objects;
  assert.equal(label.label, expected);
  assert.deepEqual(grid.preview.cells, control.cells);
  assert.equal(preview.cells[1][1], text);
});

test('exports an imported table with a complete worksheet caption in draw.io', async () => {
  const prefix = 'a'.repeat(159);
  const source = await openSheetPreview(new File(['Code,Name\r\n0017,North\r\n'], prefix + '😀.csv'));
  const preview = await source.previewWindow(0, { row: 0, column: 0, rows: 2, columns: 2 });
  const table = worksheetItem(1, { id: 'a'.repeat(32) }, { ...source.sheets[0], index: 0 }, preview, [0, 0], diagramDefaults);
  const signal = AbortSignal.timeout(5000);
  const drawing = await drawioFigure([table], 'Regions', signal);
  const { project } = await readDrawioFile(new File([drawing], 'Regions.drawio'), null, signal);
  assert.equal(project.pages[0].objects[0].label, prefix);
  assert.deepEqual(project.pages[0].objects[0].preview.cells, preview.cells);
});

test('shortens worksheet labels at the last complete character in both reading directions', () => {
  const values = ['A👩🏾‍🔬123', 'Ae\u0301BCD', 'مسَاء', 'ABCD', 'Ae\u0301'];
  const table = { ...box(1, 0, 0), kind: 'table', width: 44, height: 180, fontSize: 10, label: 'Measures',
    preview: { row: 0, column: 0, totalRows: values.length, totalColumns: 1, cells: values.map(value => [value]) } };
  const [{ table: { rows } }] = figureScene([table], text => Array.from(text).length * 10);
  assert.deepEqual(rows.map(([line]) => line.value), ['A…', 'A…', 'م…', 'AB…', 'Ae\u0301']);
  assert.equal(rows[2][0].direction, 'rtl');
  assert.deepEqual(table.preview.cells.flat(), values);
});

test('measures the swept arc and its selected span through resize, trimming and recovery', async () => {
  const arc = boxItem(1, 'shape', 'rectangle', { x: 100, y: 100, width: 200, height: 200 }, { ...diagramDefaults, fill: 'none' });
  arc.contours = [{ role: 'outline', commands: readSvgPath('M 100 50 A 50 50 0 1 1 50 0') }];
  const initial = radialDimensionFor(2, arc, diagramDefaults);
  const mark = { ...initial, dimension: { ...initial.dimension, kind: arcLengthKind } };
  const partial = { ...mark, id: 3, dimension: { ...mark.dimension, range: [.25, .75] } };
  const { basis, sourceEnds } = figureScene([arc, mark], measure).find(({ dimension }) => dimension).dimension;
  assert.deepEqual(sourceEnds.map((point) => point.map(Math.round)), [[300, 200], [200, 100]]);
  assert.ok(Math.abs(radialSpan(basis, mark.dimension) - 150 * Math.PI) < 1e-9);
  const values = (items) => figureScene(items, measure).filter(({ dimension }) => dimension).map(({ labels }) => labels[0].value);
  assert.deepEqual(values([arc, mark, partial]), ['⌒471.2 px', '⌒235.6 px']);
  const larger = resizeItem(arc, [340, 340], true);
  const grown = refreshDrawingDimensions([larger, mark, partial]);
  const scale = { unit: 'mm', factor: .5, precision: 1 };
  assert.deepEqual(figureBoard({ objects: grown, dimensionScale: scale }, measure)
    .filter(({ dimension }) => dimension).map(({ labels }) => labels[0].value), ['⌒282.7 mm', '⌒141.4 mm']);
  const anchor = contourPoints(larger).find(({ anchor, refs }) => !anchor && refs.some(([command]) => command === 1));
  const result = planContourCut(grown, larger, { point: anchor }, new Set([1, 2, 3]));
  assert.equal(result.separate, true);
  const trimmed = refreshDrawingDimensions(result.objects);
  assert.deepEqual(values(trimmed), ['⌒188.5 px', '⌒94.2 px']);
  assert.deepEqual(trimmed.filter(({ dimension }) => dimension).map(({ dimension }) => dimension.source), [1, 1]);
  const [first, second] = trimmed.filter(({ kind }) => kind === 'shape');
  const malformed = refreshDrawingDimensions([{ ...first, width: first.width * 1.1 }, ...trimmed.filter(({ dimension }) => dimension), second]);
  assert.deepEqual(values(malformed), ['—', '—']);
  const restored = refreshDrawingDimensions([first, ...malformed.filter(({ dimension }) => dimension), second]);
  assert.deepEqual(values(restored), ['⌒188.5 px', '⌒94.2 px']);
  assert.deepEqual(values(removeItems(malformed, new Set([first.id]))), ['⌒188.5 px', '⌒94.2 px']);
  const translated = translateItem(mark, 80, -80, shapeMap([arc]));
  assert.equal(translated.dimension.placement, 'inside');
  assert.deepEqual(values([arc, translated]), ['⌒471.2 px']);
  const copies = duplicateSelection(trimmed, new Set([1]), 20);
  assert.equal(copies.at(-1).dimension.source, copies[0].id);
  assert.deepEqual(values(copies), ['⌒188.5 px', '⌒94.2 px']);
  const saved = parseDiagram(await diagramFile({ objects: trimmed }).text());
  assert.deepEqual(saved.objects.find(({ id }) => id === 3).dimension.range, [.25, .75]);
  const invalid = { ...partial, dimension: { ...partial.dimension, range: [.75, .25] } };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [arc, invalid] })), /Invalid radial dimension/);
});

test('retains a partial arc-length mark as editable curves, source and Unicode text', async () => {
  const arc = boxItem(1, 'shape', 'rectangle', { x: 130, y: 100, width: 180, height: 180 }, { ...diagramDefaults, fill: 'none' });
  arc.contours = [{ role: 'outline', commands: readSvgPath('M 100 100 A 100 100 0 0 0 0 0') }];
  const original = radialDimensionFor(2, arc, diagramDefaults);
  const mark = { ...original, strokeStyle: 'double', dimension: { ...original.dimension, kind: arcLengthKind,
    placement: 'inside', leader: 18, range: [.125, .875] } };
  const board = { objects: [arc, mark] };
  const figure = figureBoard(board, measure).find(({ dimension }) => dimension);
  assert.equal(figure.labels[0].value, '⌒212.1 px');
  assert.equal(figure.paths.filter(({ d }) => d.includes(' C ')).length, 2);
  assert.deepEqual(figure.dimension.guides.map(([start]) => start), figure.dimension.sourceEnds);
  assert.match(svgFigure(figureBoard(board, measure), { title: 'Survey' }), />⌒212.1 px<\/text>/);
  const signal = AbortSignal.timeout(6000);
  const xml = await drawioFigure(board.objects, 'Survey', signal);
  const local = (await readDrawioFile(new File([xml], 'Survey.drawio'), null, signal)).project.pages[0];
  const reading = local.objects.find(({ dimension }) => dimension);
  assert.equal(reading.dimension.source, local.objects.find(({ kind }) => kind === 'shape').id);
  assert.deepEqual(reading.dimension.range, [.125, .875]);
  assert.equal(figureBoard(local, measure).find(({ dimension }) => dimension).labels[0].value, '⌒212.1 px');
  const editable = excalidrawDocument(board, [], new Map(), signal);
  const parts = editable.elements.filter(({ groupIds }) => groupIds.includes('dimension-2'));
  assert.equal(parts.find(({ type }) => type === 'text').text, '⌒212.1 px');
  assert.equal(parts.filter(({ points }) => points?.length > 10).length, 2);
});

test('distinguishes a nearly closed circular sweep from a full revolution', () => {
  const shape = boxItem(1, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, { ...diagramDefaults, fill: 'none' });
  const withPath = (path) => ({ ...shape, contours: [{ role: 'outline', commands: readSvgPath(path) }] });
  const open = withPath('M300 200 A100 100 0 1 1 299.9998476913 199.8254671634');
  const closed = withPath('M300 200 A100 100 0 0 1 100 200 A100 100 0 0 1 300 200 Z');
  const basis = circularGeometry(open);
  assert.ok(Math.abs(basis.sweep * 180 / Math.PI - 359.9) < 1e-6);
  assert.equal(circularGeometry(closed).sweep, 2 * Math.PI);
  assert.equal(radialDimensionFor(2, open, diagramDefaults).dimension.kind, 'radius');
  assert.equal(radialDimensionFor(2, closed, diagramDefaults).dimension.kind, 'diameter');
});

test('updates linked radius and diameter through proportional resize, invalid outlines, save and duplicate', async () => {
  const circle = boxItem(1, 'shape', 'ellipse', { x: 120, y: 140, width: 100, height: 100 }, diagramDefaults);
  const mark = radialDimensionFor(2, circle, diagramDefaults);
  const radius = { ...mark, id: 3, dimension: { ...mark.dimension, kind: 'radius', placement: 'inside' } };
  const dimensionScale = { unit: 'mm', factor: .5, precision: 2 };
  const figures = (objects) => figureBoard({ objects, dimensionScale }, measure).filter(({ dimension }) => dimension);
  const values = (objects) => figures(objects).map(({ labels }) => labels[0].value);
  assert.deepEqual(values([circle, mark, radius]), ['⌀50 mm', 'R25 mm']);
  const grown = resizeItem(circle, [250, 250], true);
  assert.deepEqual([grown.width, grown.height], [120, 120]);
  const objects = refreshDrawingDimensions([grown, mark, radius]);
  assert.deepEqual(objects[1].from.point, [180, 200]);
  assert.deepEqual(values(objects), ['⌀60 mm', 'R30 mm']);
  const relocated = translateItem(objects[1], -60, -10, shapeMap(objects));
  assert.notEqual(relocated.dimension.direction, mark.dimension.direction);
  assert.deepEqual(values([grown, relocated]), ['⌀60 mm']);
  assert.equal(figures([grown, { ...mark, dimension: { ...mark.dimension, placement: 'inside' } }])[0].dimension.arrows.length, 2);
  const ellipse = { ...grown, width: 152 };
  assert.equal(radialDimensionFor(2, ellipse, diagramDefaults), null);
  const stretched = refreshDrawingDimensions([ellipse, ...objects.slice(1)]);
  assert.deepEqual(values(stretched), ['—', '—']);
  assert.deepEqual(values(stretched.slice(1)), ['—', '—']);
  const reopened = parseDiagram(await diagramFile({ objects: stretched, dimensionScale }).text());
  assert.equal(reopened.objects[1].dimension.unavailable, true);
  assert.deepEqual(values(refreshDrawingDimensions([grown, ...reopened.objects.slice(1)])), ['⌀60 mm', 'R30 mm']);
  const detached = removeItems(stretched, new Set([1]));
  assert.equal(detached[0].dimension.source, undefined);
  assert.deepEqual(values(detached), ['⌀60 mm', 'R30 mm']);
  const copies = duplicateSelection(objects, new Set([1]), 20);
  assert.equal(copies.length, 3);
  assert.equal(copies[1].dimension.source, copies[0].id);
  assert.deepEqual(values(copies), ['⌀60 mm', 'R30 mm']);
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [objects[1]] })), /missing shape/);
  assert.deepEqual(graphmlSelection(objects).edges, []);
});

test('measures a circular SVG arc through exact subdivision and keeps its source through draw.io readback', async () => {
  const signal = AbortSignal.timeout(5000);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="820" height="780">' +
    '<path d="M 780 470 A 400 400 0 0 0 380 70" fill="none" stroke="#233d35"/></svg>';
  const imported = await readSvgFile(new File([svg], 'Quarter arc.svg'), signal);
  const [arc] = imported.project.pages[0].objects;
  const basis = circularGeometry(arc);
  assert.ok(Math.abs(basis.radius - 400) < .00001);
  assert.ok(Math.abs(basis.sweep + Math.PI / 2) < .00001);
  const [origin, curve] = arc.contours[0].commands;
  const vertices = [origin.values, curve.values.slice(0, 2), curve.values.slice(2, 4), curve.values.slice(4)];
  const [left, right] = splitCubic(vertices, .37);
  const subdivided = { ...arc, contours: [{ ...arc.contours[0], commands: [origin,
    ...[left, right].map((span) => pathCommand('C', ...span.slice(1).flat()))] }] };
  assert.ok(Math.abs(circularGeometry(subdivided).radius - 400) < .24);
  assert.equal(circularGeometry({ ...arc, width: arc.width * 1.1 }), null);
  const defaultMark = radialDimensionFor(arc.id + 1, arc, diagramDefaults);
  assert.equal(defaultMark.dimension.kind, 'radius');
  const mark = { ...defaultMark, dimension: { ...defaultMark.dimension, kind: 'diameter' } };
  const internal = { ...mark.dimension, direction: 180, placement: 'inside' };
  const layout = radialLayout(basis, internal, mark.weight);
  assert.equal(layout.arrows.length, 1);
  assert.ok(Math.abs(layout.tip[0] - basis.center[0]) < .001);
  assert.ok(Math.abs(layout.tip[1] - (basis.center[1] - basis.radius)) < .001);
  const xml = await drawioFigure([arc, mark], 'Arc measurements', signal);
  assert.match(xml, /strataDimension=/);
  const result = await readDrawioFile(new File([xml], 'Arc measurements.drawio'), null, signal);
  const saved = result.project.pages[0];
  const source = saved.objects.find((item) => item.contours?.length);
  const annotation = saved.objects.find((item) => item.dimension);
  assert.equal(annotation.dimension.source, source.id);
  assert.equal(figureBoard(saved, measure).find(({ dimension }) => dimension).labels[0].value, '⌀800 px');
  assert.match(svgFigure(figureBoard(saved, measure), { title: 'Arc measurements' }), />⌀800 px<\/text>/);
});

test('keeps a live angle through connected and intersecting lines, disconnection, deletion and duplication', async () => {
  const first = edgeItem(1, [[140, 220], [310, 220]], diagramDefaults, [], 0);
  const second = edgeItem(2, [[140, 220], [260, 100]], diagramDefaults, [], 0);
  const angle = dimensionBetween(3, [first, second], diagramDefaults, new Map());
  assert.deepEqual(angle.dimension.rays, [{ id: 1, end: 'to' }, { id: 2, end: 'to' }]);
  const render = (items) => figureScene(items, measure).find(({ dimension }) => dimension?.vertex);
  assert.equal(render([first, second, angle]).labels[0].value, '45°');
  const reflex = { ...angle, dimension: { ...angle.dimension, reflex: true } };
  assert.equal(render([first, second, reflex]).labels[0].value, '315°');
  const moved = { ...second, to: { point: [20, 100] } };
  const board = refreshDrawingDimensions([first, moved, angle]);
  const drawing = render(board);
  assert.equal(drawing.labels[0].value, '135°');
  assert.ok(drawing.paths.some(({ d }) => d.includes(' C ')));
  assert.equal(render([first, translateItem(moved, 0, -20), board[2]]).labels[0].value, '—');
  assert.equal(render(removeItems(board, new Set([2]))).labels[0].value, '135°');
  const standalone = duplicateSelection(board, new Set([3]), 20)[0];
  assert.deepEqual(standalone.dimension.vertex, [160, 240]);
  assert.equal(standalone.dimension.rays, undefined);
  const copies = duplicateSelection(board, new Set([1, 2]), 20);
  assert.equal(copies.length, 3);
  assert.deepEqual(copies[2].dimension.rays.map(({ id }) => id), copies.slice(0, 2).map(({ id }) => id));
  assert.equal(render(copies).labels[0].value, '135°');
  const saved = parseDiagram(await diagramFile({ objects: board }).text());
  assert.equal(render(saved.objects).labels[0].value, '135°');
  const invalid = { ...angle, dimension: { ...angle.dimension, rays: [{ id: 1, end: 'to' }, { id: 3, end: 'from' }] } };
  assert.throws(() => parseDiagram(JSON.stringify({ objects: [first, second, invalid], format: 'strata-diagram', version: 1 })), /missing line/);

  const a = edgeItem(1, [[0, 0], [300, 0]], diagramDefaults, [], 0);
  const b = edgeItem(2, [[0, 100], [300, -200]], diagramDefaults, [], 0);
  const crossing = dimensionBetween(3, [a, b], diagramDefaults, new Map());
  assert.deepEqual(crossing.dimension.vertex, [100, 0]);
  assert.equal(render([a, b, crossing]).labels[0].value, '45°');
  const adjacent = adjacentAngularDimension(crossing, new Map(), angularSourceMap([a, b]));
  assert.equal(render([a, b, adjacent]).labels[0].value, '135°');
  assert.equal(angularJunction([[[0, 0], [100, 0]], [[0, 10], [100, 10]]]), null);
  assert.equal(dimensionBetween(3, [a, { ...b, elbow: 'horizontal' }], diagramDefaults, new Map()), null);
});

test('round-trips angular rays through draw.io and exports sampled editable arcs for Excalidraw', async () => {
  const first = edgeItem(1, [[145, 220], [500, 220]], diagramDefaults, [], 0);
  const second = edgeItem(2, [[146, 220], [35, 120]], diagramDefaults, [], 0);
  const angle = dimensionBetween(3, [first, second], diagramDefaults, new Map());
  const styled = { ...angle, strokeStyle: 'double' };
  const board = { objects: [first, second, styled] };
  const signal = AbortSignal.timeout(5000);
  const fig = figureBoard(board, measure).find(({ dimension }) => dimension?.vertex);
  assert.ok(fig.paths.filter(({ d }) => d.includes(' C ')).length === 2);
  const xml = await drawioFigure(board.objects, 'Joint angle', signal);
  assert.match(xml, /strataDimension=/);
  const result = await readDrawioFile(new File([xml], 'Joint angle.drawio'), null, signal);
  const reopened = result.project.pages[0];
  const mark = reopened.objects.find(({ dimension }) => dimension?.mode === 'angular');
  assert.equal(mark.dimension.rays.length, 2);
  assert.ok(mark.dimension.rays.every(({ id }) => reopened.objects.some((item) => id === item.id && !item.dimension)));
  assert.equal(mark.label, '');
  assert.equal(figureBoard(reopened).find(({ dimension }) => dimension).labels[0].value, fig.labels[0].value);
  const scene = excalidrawDocument(board, [], new Map(), signal);
  const members = scene.elements.filter(({ groupIds }) => groupIds.includes('dimension-3'));
  assert.equal(members.find(({ type }) => type === 'text').text, fig.labels[0].value);
  assert.equal(members.filter(({ points }) => points?.length > 10).length, 2);
});

test('keeps signed coordinate readings attached to an interior datum and measures true frame centers', async () => {
  const first = boxItem(1, 'shape', 'rectangle', { x: 185, y: 105, width: 30, height: 30 }, diagramDefaults);
  const origin = boxItem(2, 'shape', 'ellipse', { x: 290, y: 220, width: 60, height: 40 }, diagramDefaults);
  const last = boxItem(3, 'shape', 'rectangle', { x: 460, y: 347, width: 40, height: 26 }, diagramDefaults);
  const sources = [first, origin, last];
  const initial = coordinateDimensionFor(4, sources, diagramDefaults);
  const mark = { ...initial, dimension: { ...initial.dimension, datum: 1 } };
  const scale = { unit: 'mm', factor: .025, precision: 1 };
  const formatted = (objects) => figureBoard({ objects, dimensionScale: scale }, measure)
    .find(({ dimension }) => dimension).labels.map(({ value }) => value);
  const objects = [...sources, mark];
  assert.deepEqual(formatted(objects), ['X -3 mm', 'X 0 mm', 'X +4 mm', 'Y +3 mm', 'Y 0 mm', 'Y -3 mm']);
  const move = translateSelection(objects, new Set([2]), 40, -40);
  const changed = ['X -4 mm', 'X 0 mm', 'X +3 mm', 'Y +2 mm', 'Y 0 mm', 'Y -4 mm'];
  assert.deepEqual(formatted(move), changed);
  const saved = parseDiagram(await diagramFile({ objects: move, dimensionScale: scale }).text());
  assert.equal(saved.objects.at(-1).dimension.datum, 1);
  assert.deepEqual(dimensionEnds(saved.objects.at(-1))[1], { point: [360, 200], port: initial.dimension.between[0].port });
  const detached = removeItems(move, new Set([2]));
  assert.deepEqual(dimensionEnds(detached.at(-1))[1], { point: [360, 200] });
  assert.deepEqual(formatted(detached), changed);
  const dormant = cloneDiagramItems([saved.objects.at(-1)], [], 50, 80, shapeMap(saved.objects)).copies;
  assert.deepEqual(formatted(dormant), changed);
  const live = cloneDiagramItems(saved.objects, saved.objects, 50, 80).copies;
  assert.deepEqual(formatted(live), changed);
  assert.equal(dimensionEnds(live.at(-1))[1].port.id, live[1].id);
  assert.equal(coordinateDimensionFor(5, [first, origin], diagramDefaults).dimension.between.length, 0);
  const invalid = { ...mark, dimension: { ...mark.dimension, datum: 3 } };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [...sources, invalid] })), /dimension series/);
});

test('keeps crowded ordinate leaders ordered, separates both label rails and prints unsigned rounded zeros', () => {
  const anchors = [[20, 29.99], [23, 30], [26, 32], [32, 34]];
  const view = { left: 5, right: 44, top: 16, bottom: 52 };
  const options = { axis: 'both', datum: 1, offset: 28 };
  const metrics = (value) => ({ width: value.length * 8, height: 16 });
  const layout = ordinateLayout(anchors, options, view, metrics, { unit: 'mm', factor: .25, precision: 1 });
  assert.deepEqual(layout.map(({ value }) => value), ['X -0.8 mm', 'X 0 mm', 'X +0.8 mm', 'X +2.3 mm',
    'Y 0 mm', 'Y 0 mm', 'Y -0.5 mm', 'Y -1 mm']);
  assert.equal(ordinateSpan(anchors, options), 9);
  const [horizontal, vertical] = ['horizontal', 'vertical'].map((axis) => layout.filter((entry) => entry.axis === axis));
  assert.ok(horizontal.every((entry) => entry.center[1] === view.top - 28));
  assert.ok(vertical.every((entry) => entry.center[0] > Math.max(...horizontal.map(({ center, value }) => center[0] + metrics(value).width / 2))));
  for (const [axis, group] of [horizontal, vertical].entries()) {
    assert.equal(group.filter(({ origin }) => origin).length, 1);
    for (const [index, entry] of group.entries()) {
      assert.deepEqual(entry.points[0], anchors[index]);
      if (index > 0) {
        const previous = group[index - 1];
        const prop = axis ? 'height' : 'width';
        const clearance = (metrics(entry.value)[prop] + metrics(previous.value)[prop]) / 2 + 8;
        assert.ok(entry.center[axis] - previous.center[axis] >= clearance - .00001);
      }
    }
    assert.ok(group.some(({ points }) => points.length === 3));
  }
  const flipped = ordinateLayout(anchors, { ...options, offset: -28 }, view, metrics);
  assert.equal(flipped[0].center[1], view.bottom + 28);
  assert.ok(flipped.at(-1).center[0] < view.left);
});

test('round-trips a two-axis coordinate group through diagrams.net with its selected center', async () => {
  const sources = [box(1, 40, 175, 'rectangle', 'West'), box(2, 220, 110, 'rectangle', 'Datum'),
    box(3, 420, 20, 'rectangle', 'East')];
  const initial = coordinateDimensionFor(4, sources, diagramDefaults);
  const mark = { ...initial, dimension: { ...initial.dimension, datum: 1 } };
  const scale = { unit: 'mm', factor: .05, precision: 2 };
  const signal = AbortSignal.timeout(8000);
  const xml = await drawioFigure([...sources, mark], 'Coordinate witnesses', signal, new Map(), { dimensionScale: scale });
  assert.equal(xml.match(/strataSeriesLabel=1/g).length, 6);
  const received = await readDrawioFile(new File([xml], 'Coordinate witnesses.drawio'), null, signal);
  const [reopened] = received.project.pages;
  assert.equal(reopened.objects.length, 4);
  const item = reopened.objects.find(({ dimension }) => dimension?.kind === 'ordinate');
  assert.equal(item.dimension.axis, 'both');
  assert.equal(shapeMap(reopened.objects).get(dimensionEnds(item)[item.dimension.datum].port.id).label, 'Datum');
  const values = figureBoard(reopened, measure).find(({ dimension }) => dimension).labels.map(({ value }) => value);
  assert.deepEqual(values, ['X -9 mm', 'X 0 mm', 'X +10 mm', 'Y +4.5 mm', 'Y 0 mm', 'Y -3.25 mm']);
});

test('aligns linked chain dimensions on one row and remaps all source references in portable copies', async () => {
  const references = [0, 100, 250, 450].map((x, index) =>
    boxItem(index + 1, 'shape', 'rectangle', { x, y: 150, width: 36, height: 36 }, diagramDefaults));
  const series = dimensionBetween(9, references, diagramDefaults);
  const scale = { unit: 'mm', factor: .2, precision: 1 };
  const render = (objects) => figureBoard({ objects, dimensionScale: scale }, measure).find(({ dimension }) => dimension);
  const objects = [...references, series];
  assert.deepEqual(render(objects).labels.map(({ value }) => value), ['20 mm', '30 mm', '40 mm']);
  const moving = translateSelection(objects, new Set([2]), 50, -40);
  const drawing = render(moving);
  assert.deepEqual(drawing.labels.map(({ value }) => value), ['30 mm', '20 mm', '40 mm']);
  assert.equal(new Set(drawing.labels.map(({ y }) => y)).size, 1);
  assert.equal(drawing.dimension.guides.length, 4);
  const shifted = translateSelection(moving, new Set([9]), 0, -14);
  assert.equal(render(shifted).labels[0].y, drawing.labels[0].y - 14);
  const saved = parseDiagram(await diagramFile({ objects: shifted, dimensionScale: scale }).text());
  const savedMark = saved.objects.at(-1);
  assert.deepEqual(dimensionEnds(savedMark).map(({ port }) => port.id), [1, 2, 3, 4]);
  assert.equal(savedMark.dimension.between[0].point[1], 110);
  const detached = removeItems(saved.objects, new Set([2]));
  assert.deepEqual(dimensionEnds(detached.at(-1))[1], { point: [168, 110] });
  assert.deepEqual(render(detached).labels.map(({ value }) => value), ['30 mm', '20 mm', '40 mm']);
  assert.throws(() => parseDiagram(JSON.stringify({ ...saved, format: 'strata-diagram', version: 1,
    objects: saved.objects.filter((item) => item.id !== 2) })), /missing shape/);
  const { copies } = cloneDiagramItems(saved.objects, saved.objects, 20, 0);
  assert.deepEqual(dimensionEnds(copies.at(-1)).map(({ port }) => port.id), copies.slice(0, 4).map(({ id }) => id));
  assert.deepEqual(render(copies).labels.map(({ value }) => value), ['30 mm', '20 mm', '40 mm']);
  const hidden = saved.objects.map((item) => item.id === 2 ? putOnLayer(item, 1) : item);
  assert.ok(!visibleDiagramObjects(hidden, [{ id: 0 }, { id: 1, hidden: true }]).some((item) => item.id === 9));
});

test('stacks parallel baseline marks with a common datum and round-trips native diagrams.net geometry', async () => {
  const references = [100, 200, 350, 550].map((y, index) =>
    boxItem(index + 1, 'shape', 'rectangle', { x: 210, y, width: 36, height: 36 }, diagramDefaults));
  const initial = dimensionBetween(9, references, diagramDefaults);
  assert.equal(initial.dimension.axis, 'vertical');
  const series = { ...initial, dimension: { ...initial.dimension, kind: 'baseline', spacing: 94 } };
  const scale = { unit: 'mm', factor: .2, precision: 1 };
  const render = (objects) => figureBoard({ objects, dimensionScale: scale }, measure).find(({ dimension }) => dimension);
  const objects = [...references, series];
  const drawing = render(objects);
  assert.deepEqual(drawing.labels.map(({ value }) => value), ['20 mm', '50 mm', '90 mm']);
  assert.deepEqual(drawing.dimension.spans.map(({ points }) => points[0]), [[276, 118], [370, 118], [464, 118]]);
  const reversed = reverseDimensionSeries(series, shapeMap(references));
  assert.equal(reversed.from.port.id, 4);
  assert.deepEqual(render([...references, reversed]).labels.map(({ value }) => value), ['40 mm', '70 mm', '90 mm']);
  const horizontal = dimensionSeriesAxis(series, shapeMap(references), 'horizontal');
  assert.equal(horizontal.from.port.side, 'top');
  assert.equal(render([...references, horizontal]).dimension.spans[0].span, 0);

  const signal = AbortSignal.timeout(8000);
  const xml = await drawioFigure(objects, 'Baseline review', signal, new Map(), { dimensionScale: scale });
  assert.equal(xml.match(/strataSeriesLabel=1/g).length, 3);
  const result = await readDrawioFile(new File([xml], 'Baseline review.drawio'), null, signal);
  const reopened = result.project.pages[0];
  assert.equal(reopened.objects.length, 5);
  const mark = reopened.objects.find(({ dimension }) => dimension?.kind === 'baseline');
  const nodes = shapeMap(reopened.objects);
  assert.ok(dimensionEnds(mark).every(({ port }) => nodes.has(port.id)));
  assert.deepEqual(render(reopened.objects).labels.map(({ value }) => value), ['20 mm', '50 mm', '90 mm']);
});

test('keeps dense chain labels separate while the lines retain a shared row', () => {
  const references = [0, 45, 90, 128].map((x, index) =>
    boxItem(index + 1, 'shape', 'rectangle', { x, y: 150, width: 22, height: 22 }, diagramDefaults));
  const initial = dimensionBetween(9, references, diagramDefaults);
  const series = { ...initial, fontSize: 34 };
  const result = figureBoard({ objects: [...references, series] }, measure).find(({ dimension }) => dimension);
  assert.equal(new Set(result.dimension.spans.map(({ points }) => points[0][1])).size, 1);
  assert.equal(new Set(result.labels.map(({ y }) => y)).size, 3);
  const baseline = { ...series, dimension: { ...series.dimension, kind: 'baseline', spacing: 20 } };
  const stacked = figureBoard({ objects: [...references, baseline] }, measure).find(({ dimension }) => dimension);
  const [one, two] = stacked.labels;
  assert.ok(one.y - two.y > series.fontSize * 1.3);
});

test('projects live dimensions with a page scale and keeps their ports through placement, layout and removal', () => {
  const first = boxItem(1, 'shape', 'rectangle', { x: 40, y: 120, width: 80, height: 48 }, diagramDefaults);
  const second = { ...first, id: 2, x: 240 };
  const dimension = dimensionBetween(3, [first, second], diagramDefaults);
  const width = dimensionBetween(4, [first], diagramDefaults);
  const scale = { unit: 'mm', factor: .625, precision: 2 };
  const labels = (objects) => figureBoard({ objects, dimensionScale: scale }, measure)
    .filter((item) => item.dimension).map((item) => item.labels[0].value);
  const items = [first, second, dimension, width];
  assert.deepEqual(labels(items), ['75 mm', '50 mm']);
  const moved = translateSelection(items, new Set([2]), 40, 0);
  assert.deepEqual(labels(moved), ['100 mm', '50 mm']);
  const shifted = translateSelection(moved, new Set([3]), 0, -25).find(({ id }) => id === 3);
  assert.deepEqual([shifted.from, shifted.to, shifted.dimension.offset], [dimension.from, dimension.to, 55]);
  assert.deepEqual(graphmlSelection(items).edges, []);
  const arranged = arrangeFlow(items, 'vertical');
  assert.ok(arranged);
  assert.deepEqual(arranged.slice(2), items.slice(2));
  const detached = removeItems(moved, new Set([2]));
  assert.deepEqual(detached.find(({ id }) => id === 3).to, { point: [280, 144] });
  assert.deepEqual(labels(detached), ['100 mm', '50 mm']);
  for (const [mode, span] of [['horizontal', 30], ['vertical', 40], ['aligned', 50]]) {
    const layout = dimensionLayout([[0, 0], [30, 40]], { mode, offset: -20 });
    assert.equal(layout.span, span);
    assert.ok(layout.lines.flat(2).every(Number.isFinite));
  }
  assert.equal(dimensionLayout([[5, 5], [5, 5]], dimension.dimension).span, 0);
});

test('round-trips drawing dimension readings and preserves native draw.io labels and editable vector exports', async () => {
  const first = box(1, 0, 100, 'rectangle', 'Reference');
  const second = box(2, 280, 100, 'rectangle', 'Target');
  const dimension = dimensionBetween(3, [first, second], diagramDefaults);
  const board = { objects: [first, second, dimension], dimensionScale: { unit: 'mm', factor: .625, precision: 1 } };
  const signal = AbortSignal.timeout(8000);
  const saved = parseDiagram(await diagramFile(board).text());
  assert.deepEqual(saved.dimensionScale, board.dimensionScale);
  assert.equal(saved.objects[2].label, '');
  assert.throws(() => parseDiagram(JSON.stringify({ ...board, dimensionScale: { unit: 'px', factor: .625, precision: 1 },
    format: 'strata-diagram', version: 1 })), /drawing scale/);
  assert.match(svgFigure(figureBoard(saved, measure), { title: 'Assembly', transparent: true }), />100 mm<\/text>/);
  const xml = await drawioFigure(board.objects, 'Assembly', signal, new Map(), board);
  const result = await readDrawioFile(new File([xml], 'Assembly.drawio'), null, signal);
  const page = result.project.pages[0];
  const restored = page.objects.find((item) => item.dimension);
  assert.deepEqual(page.dimensionScale, board.dimensionScale);
  assert.deepEqual([restored.from.port.side, restored.to.port.side, restored.label], ['right', 'left', '']);
  assert.equal(restored.from.port.id, page.objects.find(({ label }) => label === 'Reference').id);
  assert.equal(figureBoard(page).find(({ dimension }) => dimension).labels[0].value, '100 mm');
  const foreign = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
    '<mxCell id="d1" parent="1" style="shape=dimension;html=1;" value="120 mm" vertex="1">' +
    '<mxGeometry x="45" y="160" width="160" height="40" as="geometry"/></mxCell></root></mxGraphModel>';
  const imported = await readDrawioFile(new File([foreign], 'Width reference.drawio'), null, signal);
  const reference = figureBoard(imported.project.pages[0])[0];
  assert.deepEqual([reference.dimension.span, reference.labels[0].value], [160, '120 mm']);
  const excalidraw = excalidrawDocument(board, [], new Map(), signal);
  const group = excalidraw.elements.filter(({ groupIds }) => groupIds.includes('dimension-3'));
  assert.equal(group.filter(({ type }) => type === 'line').length, 5);
  assert.equal(group.find(({ type }) => type === 'text').text, '100 mm');
});

test('decodes named HTML entities once in imported draw.io labels and preserves literal labels', async () => {
  const labels = [
    ['1', 'Caf&amp;eacute; &amp;times; 2&amp;sup2;&lt;br&gt;مراجعة · 茶室'],
    ['1', '&amp;amp;eacute; &amp;bogus; &amp;#233; &amp;#xD800;'],
    ['0', 'Caf&amp;eacute;'],
  ];
  const cells = labels.map(([html, label], index) =>
    `<mxCell id="label-${index}" parent="1" style="rounded=0;html=${html};" value="${label}" vertex="1">` +
    `<mxGeometry x="0" y="${60 * index}" width="260" height="55" as="geometry"/></mxCell>`).join('');
  const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' + cells + '</root></mxGraphModel>';
  const { project } = await readDrawioFile(new File([xml], 'Names.drawio'), null, AbortSignal.timeout(8000));
  assert.deepEqual(project.pages[0].objects.map(({ label }) => label), [
    'Café × 2²\nمراجعة · 茶室', '&eacute; &bogus; é &#xD800;', 'Caf&eacute;',
  ]);
});

test('keeps editable draw.io caption line boundaries after leading inline text', async () => {
  const signal = AbortSignal.timeout(8000);
  const forms = [
    ['1', 'Intake<div>Review</div>', 'Intake\nReview'],
    ['1', '<div>Arrive</div><div>Finish</div>', 'Arrive\nFinish'],
    ['1', 'Heading<p>First</p><p><br /></p><p>Last</p>', 'Heading\nFirst\n\nLast'],
    ['1', '<span>Caf&eacute;</span><div><b>R&eacute;union</b></div>', 'Café\nRéunion'],
    ['0', 'Intake<div>Literal</div>', 'Intake<div>Literal</div>'],
    ['1', '<strong>p < 0.05</strong>', 'p < 0.05'],
  ];
  const open = (bytes) => readDrawioFile(new File([bytes], 'Station captions.drawio'), null, signal);
  const { project, notes } = await open(drawioCaptionSource(forms));
  assert.deepEqual(project.pages[0].objects.map(({ label }) => label), forms.map(([, , expected]) => expected));
  assert.equal(project.pages[0].objects.at(-1).bold, true);
  assert.deepEqual(notes, [{ code: 'labels', count: 1 }]);
  const reopened = await open(await drawioDocument(project.pages, signal));
  assert.deepEqual(reopened.project.pages[0].objects.map(({ label }) => label), forms.map(([, , expected]) => expected));
  assert.equal(reopened.project.pages[0].objects.at(-1).bold, true);
  const worksheetText = drawioPlainText('  <div>North</div><div>South</div>', true, undefined, { preserveWhitespace: true });
  assert.equal(worksheetText, '  North\nSouth\n');
});

test('identifies four jittered outline types from either direction at desktop and touch scales', () => {
  const outlines = [
    ['rectangle', [[0, 0], [170, 0], [170, 106], [0, 106], [0, 0]]],
    ['ellipse', Array.from({ length: 41 }, (_, i) => [90 + 90 * Math.cos(i * Math.PI / 20), 57 + 57 * Math.sin(i * Math.PI / 20)])],
    ['diamond', [[90, 0], [180, 55], [90, 110], [0, 55], [90, 0]]],
    ['triangle', [[90, 0], [180, 110], [0, 110], [90, 0]]],
  ];
  for (const [shape, outline] of outlines) {
    for (let variant = 0; variant < 12; variant++) {
      const source = variant % 2 ? outline.slice().reverse() : outline;
      const points = source.flatMap(([x, y], i) => {
        if (i === source.length - 1) return [[x, y]];
        const [nx, ny] = source[i + 1];
        return Array.from({ length: 6 }, (_, j) => [x + ((nx - x) * j) / 6, y + ((ny - y) * j) / 6]);
      }).map(([x, y], i) => [x + 50 + 3.2 * Math.sin(i * 1.3 + variant), y + 20 + 3.2 * Math.cos(i * 1.7 + variant)]);
      assert.equal(recognizeStroke(withPressure(points), variant % 3 ? 1 : .55)?.shape, shape, shape + ' ' + variant);
    }
  }
});

test('recognizes an axis line, a right-angle connector, a two-wing arrow, and a check mark', () => {
  const line = recognizeStroke(withPressure([[42, 0], [41, 30], [44, 77], [41, 164]]));
  assert.equal(line.kind, 'edge');
  assert.equal(line.ends[0][0], line.ends[1][0]);
  const elbow = recognizeStroke(withPressure([[0, 0], [72, 2], [150, 0], [155, 107]]));
  assert.equal(elbow.elbow, 'horizontal');
  const arrow = recognizeStroke(withPressure([[0, 10], [120, 10], [98, -7], [120, 10], [98, 27]]));
  assert.equal(arrow.arrow, true);
  assert.equal(recognizeStroke(withPressure([[0, 30], [16, 47], [56, 12]])).kind, 'check');
});

test('keeps short strokes, a partial circle and crossed scribbles as ink', () => {
  const negatives = [
    [[12, 12], [17, 13], [18, 15]],
    Array.from({ length: 30 }, (_, i) => [75 * Math.cos(i * Math.PI / 20), 53 * Math.sin(i * Math.PI / 20)]),
    [[0, 0], [125, 112], [119, 0], [0, 112], [0, 0]],
    [[0, 0], [24, 36], [78, 23], [81, 3], [43, 57], [18, 48], [7, 0]],
  ];
  for (const sketch of negatives) assert.equal(recognizeStroke(withPressure(sketch)), null);
});

test('fits smooth C and U strokes to one native editable cubic with the original endpoints', async () => {
  const samples = (read) => Array.from({ length: 37 }, (_, i) => read(i / 36));
  const sketches = [
    samples((t) => [300 + 82 * Math.cos((110 + 185 * t) * Math.PI / 180), 220 + 82 * Math.sin((110 + 185 * t) * Math.PI / 180)]),
    samples((t) => [390 + 92 * Math.cos(Math.PI * t), 270 + 128 * Math.sin(Math.PI * t)]),
    samples((t) => segmentPoint([[104, 220], [101, 123], [219, 164], [292, 221]], t)),
  ];
  const style = { ...diagramDefaults, strokeStyle: 'dash' };
  for (const [index, sketch] of sketches.entries()) {
    const jittered = sketch.map(([x, y], i) => [x + 1.65 * Math.sin(i * 1.7), y + 1.65 * Math.cos(i * 2.1)]);
    for (const scale of [.55, 1, 2]) for (const ordered of [jittered, jittered.slice().reverse()]) {
      const match = recognizeStroke(withPressure(ordered), scale);
      assert.equal(match?.kind, 'arc', `stroke ${index} at scale ${scale}`);
      assert.deepEqual([match.vertices[0], match.vertices[3]], [ordered[0], ordered.at(-1)]);
      const { item, recognized } = materializeRecognition(match, 1, style, [], 0);
      assert.equal(recognized, 'curve');
      assert.equal(item.fill, 'none');
      assert.equal(item.strokeStyle, 'dash');
      assert.deepEqual(item.contours[0].commands.map(({ type }) => type), ['M', 'C']);
      const reopened = parseDiagram(await diagramFile({ objects: [item] }).text()).objects[0];
      assert.deepEqual(reopened.contours, item.contours);
      const segments = contourSegments(reopened);
      assert.equal(segments.length, 1);
      match.vertices.forEach(([x, y], point) => {
        const [nextX, nextY] = segments[0].projected[point];
        assert.ok(Math.hypot(x - nextX, y - nextY) < 1e-9);
      });
      assert.ok(ordered.slice(1, -1).every((point) => nearestContourSegment(segments, point, 7, 0)), `fit for stroke ${index} at scale ${scale}`);
    }
  }
});

test('keeps clearly ambiguous, cornered or retraced gestures out of the open curve classifier', () => {
  const sampled = (vertices) => Array.from({ length: 31 }, (_, i) => segmentPoint(vertices, i / 30));
  const arc = (from, to, count) => Array.from({ length: count }, (_, i) => {
    const angle = (from + (to - from) * i / (count - 1)) * Math.PI / 180;
    const radius = 57 * (1 + .018 * Math.sin(i * 1.4));
    return [320 + radius * Math.cos(angle), 190 + radius * Math.sin(angle)];
  });
  const zigzag = [[0, 0], [10, -15], [30, -14], [50, -31], [70, -32], [90, -23], [110, -21], [130, 0]]
    .map(([x, y], i) => [x + 3 * Math.sin(i * 1.7), y + 3 * Math.cos(i * 2.1)]);
  const sketches = [
    ['intentional long arc', arc(0, 215, 25)],
    ['S crossing its chord', sampled([[10, 10], [76, -71], [117, 78], [194, 13]])],
    ['S on one side of its chord', sampled([[0, 0], [-30, 100], [-70, 5], [0, 160]])],
    ['turn with a retraced section', [...arc(0, 140, 25), ...arc(140, 110, 10), ...arc(110, 180, 12)]],
    ['jittered zigzag', zigzag],
    ['degenerate duplicate samples', Array.from({ length: 12 }, () => [42, 42])],
  ];
  for (const [name, sketch] of sketches) {
    for (const ordered of [sketch, sketch.slice().reverse()]) assert.equal(recognizeStroke(withPressure(ordered)), null, name);
  }
});

test('rectifies the rounded box and two skewed boxes traced from the user review', () => {
  // Approximate traces from the review screenshot. Coordinates are not original pointer samples.
  const sketches = [
    [[210, 627], [210, 408], [433, 404], [443, 461], [426, 584], [408, 618], [391, 628], [234, 626], [210, 609]],
    [[1188, 300], [1196, 248], [1284, 260], [1287, 270], [1275, 302], [1220, 306], [1188, 302]],
    [[1334, 413], [1337, 366], [1427, 350], [1434, 356], [1445, 398], [1370, 407], [1335, 414]],
  ];
  for (const [index, points] of sketches.entries()) {
    for (const scale of [.55, 1, 2]) {
      for (const order of [points, points.slice().reverse()]) {
        const match = recognizeStroke(withPressure(order), scale);
        assert.equal(match.shape, 'rectangle');
        if (!index) assert.equal(match.height, match.width);
      }
    }
  }
});

test('joins split outlines and arrowheads and preserves disconnected strokes', () => {
  const box = [[[0, 0], [150, 3]], [[150, 96], [0, 99]], [[150, 2], [148, 92]], [[-1, 96], [0, 2]]];
  assert.equal(recognizeStrokeGroup(box).shape, 'rectangle');
  assert.equal(recognizeStrokeGroup([box[0], box[1]]), null);
  assert.equal(recognizeStrokeGroup([[[0, 10], [150, 10]], [[122, -10], [149, 10], [122, 32]]]).arrow, true);
  assert.equal(recognizeStrokeGroup([[[0, 10], [150, 10]], [[149, 10], [122, -10]], [[122, 32], [149, 10]]]).arrow, true);
  assert.equal(recognizeStrokeGroup([[[0, 10], [150, 10]], [[93, 100], [123, 123], [100, 150]]]), null);
});

test('damps small jitter and keeps pen endpoints and pressure in range', () => {
  const points = Array.from({ length: 45 }, (_, i) => [i * 2, i % 2 ? 2 : -2, i % 2 ? .42 : .57]);
  const next = smoothPenPoints(points, 5);
  assert.deepEqual([next[0], next.at(-1)], [points[0], points.at(-1)]);
  assert.ok(next.slice(4, -4).every((point) => Math.abs(point[1]) < 0.85 && point[2] >= .42 && point[2] <= .57));
  const corner = withPressure([[3, 13], [8, 10], [12, 6], [16, 3], [18, 9], [21, 14], [23, 20]]);
  assert.ok(smoothPenPoints(corner, 5)[3][1] < 5);
});

test('supplies at least one hundred unique vector geometries and linked editable templates', async () => {
  const signatures = new Set(shapeCatalog.map(({ id }) => JSON.stringify(shapeGeometry(id))));
  assert.equal(signatures.size, shapeCatalog.length);
  assert.ok(signatures.size >= 100);
  assert.equal(new Set(shapeCatalog.map(({ id }) => id)).size, shapeCatalog.length);
  assert.ok(diagramTemplates.length >= 12);
  for (const language of ['zh', 'en']) {
    for (const template of diagramTemplates) {
      const objects = buildTemplate(template, language);
      assert.deepEqual(parseDiagram(await diagramFile({ objects }).text()).objects, objects);
      const connections = objects.filter(({ kind }) => kind === 'edge');
      assert.equal(connections.length, template.links.length);
      assert.ok(connections.every((item) => item.from.port && item.to.port));
    }
  }
});

test('packs a worksheet source and view, remaps attachment IDs and preserves label emphasis', async () => {
  const source = new File(['Date,Value\n2026-04-01,1234\n'], 'amounts.csv', { type: 'text/csv' });
  const asset = { id: 'test-attachment-001', kind: 'workbook', name: source.name, blob: source };
  const label = boxItem(1, 'text', null, { x: 20, y: 0, width: 230, height: 65 },
    { ...diagramDefaults, italic: true, bold: true, underline: true, textColor: '#00acc1' }, 'Invoice');
  const table = { ...boxItem(2, 'table', null, { x: 20, y: 120, width: 230, height: 85 }, diagramDefaults, 'Amounts'),
    asset: asset.id, sheet: 0, preview: { row: 1, column: 0, totalRows: 2, totalColumns: 2, cells: [['2026-04-01', '1234']] } };
  const objects = [label, table];
  const options = { view: { x: -300, y: 2, width: 820, height: 470 }, tool: 'pen', libraryGroup: 'my', hintDismissed: true };
  const file = await packDrawingFile('project', [{ name: 'Invoice drawing', kind: 'project', objects, settings: options }], new Map([[asset.id, asset]]));
  const reopened = await openDrawingFile(new File([file], 'draft.strata-diagram'), new AbortController().signal);
  assert.deepEqual(reopened.entries[0].settings, options);
  assert.deepEqual(reopened.entries[0].objects[0], label);
  const attachment = reopened.entries[0].objects[1].asset;
  assert.notEqual(attachment, asset.id);
  assert.equal(await reopened.assets.get(attachment).blob.text(), await source.text());
  assert.match(svgFigure(figureScene(objects, measure), { title: 'Invoice' }), /font-weight="700" font-style="italic" text-decoration="underline"/);
});

test('shares dashed and double geometry with SVG and writes native editable draw.io cells and stencils', async () => {
  const a = { ...box(1, 40, 40, 'gear', '齿轮 & <in>'), strokeStyle: 'dash' };
  const b = { ...box(2, 375, 40, 'rectangle', 'Result'), strokeStyle: 'double' };
  const edge = edgeItem(3, [[160, 80], [375, 80]], { ...diagramDefaults, strokeStyle: 'double', startMarker: 'circle', endMarker: 'hollow' }, [a, b], 18);
  const objects = [a, b, edge];
  const scene = figureScene(objects, measure);
  assert.equal(scene[0].paths.length, 4);
  const svg = svgFigure(scene, { title: 'Styles', transparent: true });
  assert.match(svg, /stroke-dasharray="10\.5 7\.8"/);
  assert.equal(scene.find(({ id }) => id === 2).paths.length, 2);
  const xml = await drawioFigure(objects, 'Example', new AbortController().signal);
  const cells = new Map();
  const parser = new SaxesParser();
  parser.on('opentag', (tag) => { if (tag.name === 'mxCell') cells.set(tag.attributes.id, tag.attributes); });
  parser.write(xml).close();
  assert.equal(cells.get('s1').value, '齿轮 & <in>');
  assert.equal(cells.get('s1').vertex, '1');
  assert.equal(cells.get('s3').edge, '1');
  assert.equal(cells.get('s3').source, 's1');
  assert.equal(cells.get('s3').target, 's2');
  assert.match(cells.get('s3').style, /startArrow=oval;startFill=0;.*endArrow=block;endFill=0/);
  const compressed = cells.get('s1').style.match(/shape=stencil\(([^)]+)\)/)[1];
  const stencil = decodeURIComponent(inflateRawSync(Buffer.from(compressed, 'base64')).toString());
  assert.match(stencil, /<shape name="Gear"/);
  assert.match(stencil, /<dashed dashed="1"\/>/);
  assert.match(stencil, /<curve x1=/);
});

test('snaps both ends to edges and keeps bindings through move, resize, and delete', () => {
  const left = box(1, 70, 100);
  const right = box(2, 380, 100);
  const edge = edgeItem(3, [[198, 122], [372, 149]], diagramDefaults, [left, right], 13, true);
  assert.deepEqual(edge.from.port, { id: 1, side: 'right', ratio: 22 / 80 });
  assert.deepEqual(edge.to.port, { id: 2, side: 'left', ratio: 49 / 80 });
  const moved = translateItem(right, 60, 40, shapeMap([left, right]));
  assert.deepEqual(edgePath(edge, shapeMap([left, moved])).at(-1), [440, 189]);
  const resized = resizeItem(left, [205, 210]);
  assert.deepEqual(edgePath(edge, shapeMap([resized, moved]))[0], [205, 130.25]);
  const [keptBox, keptLine] = removeItems([resized, moved, edge], new Set([2]));
  assert.equal(keptBox.id, 1);
  assert.deepEqual(keptLine.to, { point: [440, 189] });
  assert.equal(keptLine.from.port.id, 1);
});

test('a shape placed later attaches the nearby free endpoint and leaves distant endpoints free', () => {
  const left = box(1, 70, 100);
  const line = edgeItem(2, [[191, 140], [374, 140]], diagramDefaults, [left], 10);
  assert.equal(line.to.port, undefined);
  const right = box(3, 380, 100);
  const [joined] = attachOpenEnds([line], right, 12);
  assert.equal(joined.to.port.id, 3);
  assert.strictEqual(attachOpenEnds([line], box(4, 800, 100), 12)[0], line);
});

test('aligns nearby box centers and binds at a non-cardinal point on an ellipse', () => {
  const target = box(1, 70, 100);
  const moved = box(2, 330, 105);
  const aligned = alignItem(moved, [target, moved], 8);
  assert.equal(aligned.item.y, 100);
  assert.deepEqual(aligned.guides, [{ y: 100 }]);
  assert.equal(alignItem({ ...moved, y: 120 }, [target], 8).guides.length, 0);
  const circle = box(3, 380, 100, 'ellipse');
  const edge = edgeItem(4, [[225, 105], [395, 110]], diagramDefaults, [target, circle], 13, true);
  assert.equal(edge.to.port.id, 3);
  const point = edgePath(edge, shapeMap([target, circle])).at(-1);
  assert.ok(point[0] > 380 && point[0] < 410 && point[1] > 100 && point[1] < 140);
  const [x, y] = edgePath(edge, shapeMap([target, { ...circle, x: 430 }])).at(-1);
  assert.equal(x - point[0], 50);
  assert.equal(y, point[1]);
});

test('moves a selection rigidly at the canvas boundary and keeps its external and internal bindings', () => {
  const first = box(1, 11_960, 160);
  const second = box(2, 11_720, 250);
  const neighbor = box(3, 11_850, 480);
  const internal = { ...edgeItem(4, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(first, 'bottom'), to: throughPort(second, 'top') };
  const dangling = { ...edgeItem(5, [[11_650, 300], [0, 0]], diagramDefaults, [], 0, true),
    to: throughPort(neighbor, 'left') };
  const original = [first, second, neighbor, internal, dangling];
  const moved = translateSelection(original, new Set([1, 2, 4, 5]), 200, -14);

  assert.deepEqual(moved.slice(0, 3).map(({ x, y }) => [x, y]), [[12_000, 146], [11_760, 236], [11_850, 480]]);
  assert.equal(moved[2], neighbor);
  assert.equal(moved[3], internal);
  assert.deepEqual(edgePath(internal, shapeMap(moved)), [[12_060, 226], [11_820, 236]]);
  assert.deepEqual(edgePath(moved[4], shapeMap(moved)), [[11_690, 286], [11_850, 520]]);
});

test('duplicates bound connectors for selected nodes and detaches links to uncopied nodes', () => {
  const [a, b, c, internal, external] = buildFlow(['Read', 'Check', 'Deliver']);
  const copies = duplicateSelection([a, b, c, internal, external], new Set([a.id, b.id, external.id]), 25);
  const [copyA, copyB, copyLink, copyExternal] = copies;
  assert.equal(copyLink.from.port.id, copyA.id);
  assert.equal(copyLink.to.port.id, copyB.id);
  assert.equal(copyExternal.from.port.id, copyB.id);
  assert.equal(copyExternal.to.port, undefined);
  const position = edgePath(external, shapeMap([a, b, c])).at(-1);
  assert.deepEqual(copyExternal.to.point, position.map((value) => value + 25));
  assert.equal(new Set([a, b, c, internal, external, ...copies].map(({ id }) => id)).size, 9);
});

test('lays out mixed-width selections at equal gaps and leaves unrelated objects and connector ports intact', () => {
  const first = box(1, 100, 160);
  const second = { ...box(2, 290, 115), width: 60 };
  const third = { ...box(3, 560, 255), width: 90 };
  const untouched = box(4, 800, 30);
  const edge = { ...edgeItem(5, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(first, 'right'), to: throughPort(second, 'left') };
  const picked = new Set([1, 2, 3, 5]);
  const row = arrangeSelection([first, second, third, untouched, edge], picked, 'top');
  const spaced = arrangeSelection(row, picked, 'horizontal');

  assert.deepEqual(spaced.slice(0, 3).map(({ x, y }) => [x, y]), [[100, 115], [360, 115], [560, 115]]);
  assert.equal(spaced[3], untouched);
  assert.equal(spaced[4], edge);
  assert.deepEqual(edgePath(edge, shapeMap(spaced)), [[220, 155], [360, 155]]);
  assert.equal(arrangeSelection(spaced, picked, 'horizontal'), spaced);
});

test('keeps nested groups and all copied edge terminals separate through portable projects and template insertion', async () => {
  const [request, review, tableNode, delivery, inside, toTable, toDelivery] = buildFlow(['Submit', 'Review', 'Sheet', 'File']);
  const inner = groupSelection([request, review, tableNode, delivery, inside, toTable, toDelivery], new Set([request.id, review.id]));
  const objects = groupSelection(inner, new Set([request.id, tableNode.id]));
  const fixture = await packDrawingFile('project', [{ name: 'Approval', objects }], new Map());
  const reopened = (await openDrawingFile(new File([fixture], 'approval.strata-diagram'))).entries[0].objects;
  const [outerId, innerId] = reopened[0].groupIds;
  assert.deepEqual([...expandGroups(reopened, new Set([review.id]))], [request.id, review.id, tableNode.id, inside.id, toTable.id]);
  assert.equal(reopened[6].groupIds, undefined);
  assert.deepEqual(reopened[4].groupIds, [outerId, innerId]);
  const copies = duplicateSelection(reopened, new Set([request.id]), 33);
  const [copyStart, copyReview, copyTable, copyInside, copyToTable] = copies;
  assert.ok(copyStart.groupIds.every((id) => id !== outerId && id !== innerId));
  assert.deepEqual(copyReview.groupIds, copyStart.groupIds);
  assert.deepEqual([copyInside.from.port.id, copyInside.to.port.id], [copyStart.id, copyReview.id]);
  assert.deepEqual([copyToTable.from.port.id, copyToTable.to.port.id], [copyReview.id, copyTable.id]);
  const inserted = cloneDiagramItems(reopened, [...reopened, ...copies], 0, 480).copies;
  assert.equal(new Set([...reopened, ...copies, ...inserted].flatMap(({ groupIds = [] }) => groupIds)).size, 6);
  const ungrouped = ungroupSelection(reopened, new Set([request.id]));
  assert.deepEqual(ungrouped[0].groupIds, [innerId]);
  assert.equal(ungrouped[2].groupIds, undefined);

  const invalid = reopened.map((item) => item.id === tableNode.id ? { ...item, groupIds: [innerId] } : item);
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: invalid })), /inconsistent membership/);
});

test('aligns an entire group without changing internal offsets, then arranges the grouped flow around the external node', () => {
  const a = box(1, 230, 350);
  const b = box(2, 430, 410);
  const c = box(3, 700, 90);
  const edge = { ...edgeItem(4, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(b, 'right'), to: throughPort(c, 'top') };
  const objects = groupSelection([a, b, c, edge], new Set([1, 2]));
  const arranged = arrangeSelection(objects, new Set([1, 3]), 'top');
  assert.deepEqual(arranged.slice(0, 3).map(({ y }) => y), [90, 150, 90]);
  const flow = arrangeFlow(arranged, 'vertical');
  assert.equal(flow[1].x - flow[0].x, 200);
  assert.equal(flow[1].y - flow[0].y, 60);
  assert.ok(flow[2].y > flow[1].y + flow[1].height);
  assert.deepEqual(flow[3].from.port, edge.from.port);
  assert.deepEqual(flow[3].to.port, edge.to.port);
  assert.deepEqual(edgePath(flow[3], shapeMap(flow))[1], [flow[2].x + 60, flow[2].y]);
});

test('captures a branch without its outside edge and joins two instances between their editable leaf and root', () => {
  const original = buildTemplate(diagramTemplates.find(({ id }) => id === 'branch-block'), 'en');
  const root = original.find(({ label }) => label === 'Main topic');
  const outside = box(99, -120, 55);
  const bridge = { ...edgeItem(100, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(outside, 'right'), to: throughPort(root, 'left') };
  const block = captureDiagramBlock([...original, outside, bridge], new Set([root.id]));
  assert.equal(block.length, original.length);
  assert.equal(block.filter(({ kind }) => kind === 'edge').length, 4);
  assert.equal(new Set(block.map(({ groupIds }) => groupIds[0])).size, 1);
  const next = cloneDiagramItems(block, block, 900, 30).copies;
  const objects = [...block, ...next];
  const selected = new Set(objects.map(({ id }) => id));
  const link = connectDiagramBlocks(objects, selected);
  const nodes = shapeMap(objects);
  assert.equal(nodes.get(link.from.port.id).label, 'Add details');
  assert.equal(nodes.get(link.to.port.id).label, 'Main topic');
  assert.notEqual(nodes.get(link.from.port.id).groupIds[0], nodes.get(link.to.port.id).groupIds[0]);
  assert.equal(connectDiagramBlocks([...objects, link], selected), null);
  const decoded = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [...objects, link] }));
  assert.deepEqual(decoded.objects.at(-1).to.port, link.to.port);
  assert.equal(figureScene(decoded.objects, measure).at(-1).id, link.id);
});

test('keeps an existing two-row selection separate when auto-alignment would create overlapping boxes', () => {
  const items = [box(1, 80, 90), box(2, 320, 110), box(3, 80, 265), box(4, 320, 282)];
  const selected = new Set(items.map(({ id }) => id));
  assert.equal(arrangeSelection(items, selected, 'auto'), items);
  const row = arrangeSelection(items, new Set([1, 2]), 'auto');
  assert.equal(row[0].y, row[1].y);
  assert.deepEqual(row.slice(2), items.slice(2));
});

test('hides covered worksheet values and their clipping markers in offset drawing windows', async () => {
  const { utils, write } = await import('xlsx');
  const prefix = 'x'.repeat(511), anchor = prefix + '👩🏽‍🔬 complete';
  const covered = prefix + '😀 covered', cluster = 'a' + '\u0301'.repeat(520);
  for (const [bookType, extension, start] of [['xlsx', 'xlsx', 850001], ['biff8', 'xls', 19]]) {
    const sheet = utils.aoa_to_sheet([]);
    utils.sheet_add_aoa(sheet, [
      ['Outside', 'Old'], ['Old', covered, null, anchor, covered],
      [null, 'Keep', null, cluster, 'Old'], [], [null, null, 'After'],
    ], { origin: 'I' + start });
    sheet['!ref'] = 'I' + start + ':M' + (start + 4);
    sheet['!merges'] = ['I' + start + ':J' + (start + 1), 'L' + (start + 1) + ':M' + (start + 2)].map(utils.decode_range);
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, sheet, 'Area');
    const file = new File([write(workbook, { type: 'buffer', bookType, bookSST: true })], 'Area.' + extension);
    const book = await openSheetPreview(file);
    const client = { call: (action, query) => {
      assert.equal(action, 'window');
      return book.previewWindow(query.index, query);
    } };
    const selection = { index: 0, row: start, column: 9, rows: 16, columns: 10 };
    const preview = await readWorksheetTableWindow(client, selection);
    const expected = [['', '', prefix, ''], ['Keep', '', '', ''], ['', '', '', ''], ['', 'After', '', '']];
    assert.deepEqual(preview.cells, expected);
    assert.deepEqual(preview.clipped, [[2, prefix.length, anchor.length]]);
    const complete = await readWorksheetTableWindow(client, { ...selection, fullText: true });
    expected[0][2] = anchor;
    assert.deepEqual(complete.cells, expected);
    assert.equal(complete.clipped, undefined);
    const raw = await book.previewWindow(0, { ...selection, fullText: true });
    assert.equal(raw.cells[0][0], covered);
    assert.equal(raw.cells[1][2], cluster);
  }
});

test('preserves physical sheet coordinates when saving only the visible cells of a drawing', async () => {
  const prefix = 'X'.repeat(511);
  const page = { row: 17, column: 1, totalRows: 20, totalColumns: 4,
    cells: [['redacted', 'redacted', 'redacted'], ['redacted', 'Title', 'Top'], [prefix, 'Notes', prefix]],
    clipped: [[keyOf(2, 0), 511, 521], [keyOf(2, 2), 511, 524]], hiddenRows: [0], hiddenColumns: [0] };
  const preview = visibleWorksheetTable(page);
  assert.deepEqual(preview.cells, [['Title', 'Top'], ['Notes', prefix]]);
  assert.deepEqual(preview.clipped, [[keyOf(1, 1), 511, 524]]);
  assert.equal(page.cells[0][0], 'redacted');
  assert.equal(visibleWorksheetTable({ ...page, hiddenRows: [0, 1, 2] }), null);
  assert.equal(visibleWorksheetTable({ ...page, hiddenColumns: [0, 1, 2] }), null);
  const table = { ...box(1, 0, 0), kind: 'table', asset: 'test-workbook-0001', sheet: 1, label: 'Budget', preview };
  const save = (data) => diagramFile({ objects: [{ ...table, preview: data }] }).text();
  const saved = await save(preview);
  assert.ok(!saved.includes('redacted'));
  const { objects: [item] } = parseDiagram(saved);
  assert.deepEqual(item.preview, preview);
  assert.equal(figureScene([item], () => 8)[0].table.title, 'Budget · C19–D20');
  for (const sourceRows of [[1], [1, 1], [1, 3], [2, 1], [-1, 0], [0, 1.5], null]) {
    const invalid = await save({ ...preview, sourceRows });
    assert.throws(() => parseDiagram(invalid), /worksheet offsets/);
  }
  const wide = await save({ ...preview, totalColumns: 100, sourceColumns: [0, 10] });
  assert.throws(() => parseDiagram(wide), /worksheet offsets/);
});

test('keeps inline table previews intact and restores only clipped cells from the workbook', async (context) => {
  const signal = AbortSignal.timeout(5000);
  const prefix = 'x'.repeat(511), exact = 'a'.repeat(510) + '😀';
  const row = [prefix + '😀end', prefix + 'e\u0301end', 'c'.repeat(507) + '👩🏽‍🔬end', exact, prefix];
  const expected = [[prefix, prefix, 'c'.repeat(507), exact, prefix]];
  const table = { ...box(1, 30, 40), kind: 'table', label: 'Data', exportCells: [row],
    preview: { row: 0, column: 0, totalRows: 1, totalColumns: row.length, cells: expected } };
  const drawing = await drawioFigure([table], 'Table', signal);
  const { project } = await readDrawioFile(new File([drawing], 'Table.drawio'), null, signal);
  const { objects: [item] } = parseDiagram(await diagramFile(project.pages[0]).text());
  assert.deepEqual(item.preview.cells, expected);
  assert.deepEqual(item.preview.clipped, row.slice(0, 3).map((value, i) => [i, expected[0][i].length, value.length]));
  const { name, blob } = project.assets.get(item.asset);
  for (const file of [new File([blob], name), new File([row.join(',')], 'test.csv')]) {
    const book = await openSheetPreview(file);
    const range = { row: 0, column: 0, rows: 1, columns: row.length };
    const preview = await book.previewWindow(0, range);
    assert.deepEqual(preview.cells, expected);
    assert.deepEqual(preview.clipped, item.preview.clipped);
    const full = await book.previewWindow(0, { ...range, fullText: true });
    assert.deepEqual(full.cells, [row]);
    assert.equal(full.clipped, undefined);
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'Worker', previous);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    postMessage({ id, action, payload }) {
      if (action === 'window') assert.equal(payload.includeMerges, true);
      const value = action === 'open' ? [] : { cells: [[row[0], row[1], 'changed', exact, row[0]]] };
      this.onmessage({ data: { id, value } });
    }
    terminate() {}
  } });
  // No cell reaches the old 512-unit threshold. Do not expand a matching short literal.
  item.preview.cells[0][3] = 'short';
  const [page] = await readWorksheetExportCells([{ objects: [item] }], project.assets, signal);
  assert.deepEqual(page.objects[0].exportCells, [[row[0], row[1], expected[0][2], 'short', prefix]]);
  // Reopening with a different segmentation version must use the saved cut.
  const foreign = { ...item, preview: { ...item.preview, cells: [[prefix.slice(0, -1)]], clipped: [[0, 510, row[0].length]] } };
  const read = async () => (await readWorksheetExportCells([{ objects: [foreign] }], project.assets, signal))[0].objects[0].exportCells;
  assert.deepEqual(await read(), [[row[0]]]);
  foreign.preview.clipped[0][2]++;
  assert.deepEqual(await read(), foreign.preview.cells);
  foreign.preview.clipped[0][2]--;
  foreign.preview.cells[0][0] = 'x'.repeat(499);
  assert.deepEqual(await read(), foreign.preview.cells);
  const cut = [0, 511, 516];
  for (const clipped of [[[20, 511, 516]], [[-1, 511, 516]], [['0', 511, 516]], [cut, cut], [[3, 512, 518]], [[0, 511, 512]], [0]]) {
    const invalid = { ...item, preview: { ...item.preview, cells: expected, clipped } };
    const source = await diagramFile({ objects: [invalid] }).text();
    assert.throws(() => parseDiagram(source), /worksheet clipping/, JSON.stringify(clipped));
  }
});

test('gives draw.io tables distinct Excel tab names after clipping, escaping and adding suffixes', async () => {
  const signal = AbortSignal.timeout(5000);
  const first = 'x'.repeat(30), duplicate = 't'.repeat(26), exact = 'e'.repeat(29) + '😀';
  const labels = [first + "'more", " ' 'Sales' ' ", 'Table 4', '', first + '😀', first + 'e\u0301', exact,
    duplicate + '😀abc', duplicate + '😀abc', duplicate + '😀abc', 'North\nWest', 'North West', 'café', 'CAFE\u0301',
    "O'Brien", 'History', '[]?:*/\\', 'A' + '\u0301'.repeat(32), 'HISTORY', 'z'.repeat(24) + '_x0041_'];
  const tables = labels.map((label, index) => ({ ...box(index + 1, 80, 80 + 100 * index), kind: 'table', label,
    preview: { row: 0, column: 0, totalRows: 1, totalColumns: 1, cells: [['value ' + index]] } }));
  const drawing = await drawioFigure(tables, 'Tabs', signal);
  const { project } = await readDrawioFile(new File([drawing], 'Tabs.drawio'), null, signal);
  const { blob, name } = project.assets.get(project.pages[0].objects[0].asset);
  const workbook = await openSheetPreview(new File([blob], name));
  assert.deepEqual(workbook.sheets.map(({ name }) => name), [first, 'Sales', 'Table 4', 'Table 4 (2)',
    first.slice(0, 27) + ' (2)', first.slice(0, 27) + ' (3)', exact, duplicate + '😀abc', duplicate + ' (2)',
    duplicate + ' (3)', 'North West', 'North West (2)', 'café', 'CAFE\u0301 (2)', "O'Brien", 'History (2)', 'Table 17', 'Table 18', 'HISTORY (3)', 'z'.repeat(24) + ' x0041_']);
  for (const item of project.pages[0].objects) {
    const copy = await workbook.previewWindow(item.sheet, { row: 0, column: 0, rows: 1, columns: 1 });
    assert.deepEqual(copy.cells, item.preview.cells);
  }
});

test('exports an editable nested group with a worksheet and cross-group connections', async () => {
  const a = box(1, 80, 100, 'rectangle', '送审');
  const b = box(2, 290, 110, 'rectangle', 'Review');
  const table = { ...box(3, 255, 275), width: 220, kind: 'table', label: '审核表',
    preview: { row: 0, column: 0, totalRows: 2, totalColumns: 2, cells: [['阶段', '状态'], ['复核', '待审']],
      layout: { header: .2, rows: [.45, .55], columns: [.4, .6] } } };
  const outside = box(4, 585, 300, 'rectangle', 'Archive');
  const link = (id, from, to, side = 'right', end = 'left') => ({
    ...edgeItem(id, [[0, 0], [0, 0]], diagramDefaults, [], 0, true), from: throughPort(from, side), to: throughPort(to, end),
  });
  const items = [a, b, table, outside, link(5, a, b), link(6, b, table, 'bottom', 'top'), link(7, table, outside)];
  const groups = groupSelection(groupSelection(items, new Set([1, 2])), new Set([2, 3]));
  const [outer, inner] = groups[0].groupIds;
  const scene = figureScene(groups, measure);
  const [edge, hierarchy, node] = figureHierarchy(scene);
  assert.equal(edge.id, 7);
  assert.equal(hierarchy.groupId, outer);
  assert.equal(hierarchy.children.find(({ children }) => children).groupId, inner);
  assert.equal(node.id, 4);

  const signal = new AbortController().signal;
  const svg = svgFigure(scene, { title: '审批流', transparent: true });
  assert.match(svg, new RegExp('<g id="group-' + outer + '">.*<g id="group-' + inner + '">', 's'));
  const drawio = await drawioFigure(groups, '审批流', signal);
  assert.match(drawio, new RegExp('id="g' + inner + '" style="group;" vertex="1" connectable="0" parent="g' + outer + '"'));
  assert.match(drawio, /id="s7"[^>]+parent="1" source="s3" target="s4"/);
  assert.match(drawio, /id="s3"[^>]+childLayout=tableLayout;/);
  assert.match(drawio, /id="s3-r0"[^>]+shape=tableRow;[^>]+parent="s3"/);
  assert.match(drawio, /id="s3-r0-c0"[^>]+value="阶段"[^>]+parent="s3-r0"/);
  const reopened = await readDrawioFile(new File([drawio], '审核.drawio'), null, signal);
  assert.equal(reopened.issue, undefined);
  const decoded = reopened.project.pages[0].objects;
  const decodedTable = decoded.find(({ kind }) => kind === 'table');
  assert.deepEqual(decodedTable.preview.cells, table.preview.cells);
  const returnedGrid = figureScene(decoded).find(({ id }) => id === decodedTable.id).table;
  assert.deepEqual(returnedGrid.columnTracks.map(({ size }) => Math.round(size)), [88, 132]);
  assert.ok(returnedGrid.rowTracks[1].size > returnedGrid.rowTracks[0].size);
  const workbook = reopened.project.assets.get(decodedTable.asset);
  assert.ok(workbook?.blob.size > 0);
  assert.ok(decoded.some(({ kind, from, to }) => kind === 'edge' && from.port?.id === decodedTable.id && to.port));
  const deck = await exportPresentation(groups, scene, figureBounds(scene), { title: '审批流', slideSize: 'drawing' }, new Map(), signal);
  const archive = new ZipReader(new BlobReader(deck));
  try {
    const slide = await (await archive.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    const parser = new SaxesParser({ xmlns: true });
    const nested = [];
    let groupDepth = 0;
    parser.on('opentag', ({ name }) => {
      if (name === 'p:grpSp') groupDepth++;
      if (['p:grpSp', 'p:graphicFrame', 'p:cxnSp'].includes(name)) nested.push([name, groupDepth]);
    });
    parser.on('closetag', ({ name }) => { if (name === 'p:grpSp') groupDepth--; });
    parser.write(slide).close();
    assert.ok(nested.some(([name, depth]) => name === 'p:grpSp' && depth === 2));
    assert.ok(nested.some(([name, depth]) => name === 'p:graphicFrame' && depth === 1));
    assert.ok(nested.some(([name, depth]) => name === 'p:cxnSp' && depth === 0));
    assert.match(slide, /<a:stCxn id="4" idx="3"\/>\s*<a:endCxn id="5" idx="1"\/>/);
    assert.match(slide, /<a:t>待审<\/a:t>/);
  } finally { await archive.close(); }
});

test('routes a connector around a shape, restores a straight line as it moves, and saves the route setting', async () => {
  const start = box(1, 55, 240);
  const end = box(2, 660, 240);
  const obstacle = { ...box(3, 318, 190), width: 160, height: 160 };
  const edge = { ...edgeItem(4, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(start, 'right'), to: throughPort(end, 'left'), avoidShapes: true };
  const items = [start, end, obstacle, edge];
  const direct = [edge.from.point, edge.to.point];
  const routed = edgePath(edge, shapeMap(items));
  assert.ok(routed.length >= 4);
  assert.deepEqual([routed[0], routed.at(-1)], direct);
  assertClearRoute(routed, [obstacle]);
  assert.deepEqual(edgePath({ ...edge, avoidShapes: false }, shapeMap(items)), direct);
  const moved = [start, end, { ...obstacle, y: 405 }, edge];
  assert.deepEqual(edgePath(edge, shapeMap(moved)), direct);
  assert.equal(items[2].y, 190);

  const file = await diagramFile({ objects: items }).text();
  const reopened = parseDiagram(file).objects;
  assert.equal(reopened[3].avoidShapes, true);
  assert.deepEqual(edgePath(reopened[3], shapeMap(reopened)), routed);
  assert.equal(arrangeFlow(reopened, 'vertical')[3].avoidShapes, true);
  const scene = figureScene(items, measure);
  assert.deepEqual(scene.find(({ id }) => id === edge.id).points, routed);
  const signal = new AbortController().signal;
  const drawio = await drawioFigure(items, 'Route around a box', signal);
  assert.match(drawio, /id="s4"[^>]*source="s1" target="s2"/);
  assert.equal(drawio.match(/<mxPoint x=/g).length, routed.length - 2);
  const deck = await exportPresentation(items, scene, figureBounds(scene), { title: 'Routed edge' }, new Map(), signal);
  const zip = new ZipReader(new BlobReader(deck));
  try {
    const slide = await (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    assert.doesNotMatch(slide, /<p:cxnSp>/);
    assert.match(slide, /name="Connector 4"/);
    assert.match(slide, /<a:lnTo>.*<a:lnTo>.*<a:lnTo>/s);
  } finally { await zip.close(); }
});

test('exports single right angles in either direction as native PowerPoint connectors', async () => {
  const routes = [];
  for (const vertical of [false, true]) {
    for (const dx of [-240, 240]) {
      for (const dy of [-164, 164]) {
        const id = routes.length * 3 + 1;
        const x = routes.length * 520 + 280;
        const start = box(id, x, 240), end = box(id + 1, x + dx, 240 + dy);
        const from = throughPort(start, vertical ? (dy > 0 ? 'bottom' : 'top') : (dx > 0 ? 'right' : 'left'));
        const to = throughPort(end, vertical ? (dx > 0 ? 'left' : 'right') : (dy > 0 ? 'top' : 'bottom'));
        const bend = vertical ? [from.point[0], to.point[1]] : [to.point[0], from.point[1]];
        const edge = { ...edgeItem(id + 2, [from.point, to.point], diagramDefaults, [], 0, true),
          from, to, waypoints: [bend] };
        routes.push({ start, end, edge, vertical, dx, dy });
      }
    }
  }
  const sample = routes.at(-1).edge;
  const offAxis = { ...sample, id: 25, waypoints: [[sample.waypoints[0][0] + 6, sample.waypoints[0][1]]] };
  const items = [...routes.flatMap(({ start, end, edge }) => [start, end, edge]), offAxis];
  const scene = figureScene(items, measure);
  const deck = await exportPresentation(items, scene, figureBounds(scene), { title: 'Right angles' }, new Map(), new AbortController().signal);
  const zip = new ZipReader(new BlobReader(deck));
  try {
    const slide = await (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    const native = slide.match(/<p:cxnSp>[\s\S]*?<\/p:cxnSp>/g);
    assert.equal(native.length, 8);
    for (const { start, end, edge, vertical, dx, dy } of routes) {
      const element = native.find((xml) => xml.includes('name="Connector ' + edge.id + '"'));
      assert.match(element, /prst="bentConnector2"/);
      const startId = slide.match(new RegExp('<p:cNvPr id="(\\d+)" name="Rectangle ' + start.id + '"'))[1];
      const endId = slide.match(new RegExp('<p:cNvPr id="(\\d+)" name="Rectangle ' + end.id + '"'))[1];
      assert.match(element, new RegExp('<a:stCxn id="' + startId + '"[^>]*/>'));
      assert.match(element, new RegExp('<a:endCxn id="' + endId + '"[^>]*/>'));
      assert.equal(element.includes('rot="5400000"'), vertical);
      assert.equal(element.includes('flipH="1"'), vertical ? dy < 0 : dx < 0);
      assert.equal(element.includes('flipV="1"'), vertical ? dx > 0 : dy < 0);
    }
    assert.match(slide, /name="Connector 25"/);
    assert.ok(native.every((xml) => !xml.includes('name="Connector 25"')));
  } finally { await zip.close(); }
});

function assertClearRoute(path, obstacles) {
  path.slice(1).forEach(([x, y], index) => {
    const [oldX, oldY] = path[index];
    assert.ok(x === oldX || y === oldY);
    for (const obstacle of obstacles) {
      const crosses = Math.min(x, oldX) < obstacle.x + obstacle.width && Math.max(x, oldX) > obstacle.x &&
        Math.min(y, oldY) < obstacle.y + obstacle.height && Math.max(y, oldY) > obstacle.y;
      assert.equal(crosses, false, 'The route enters object ' + obstacle.id);
    }
  });
}

test('finds a clear orthogonal route among overlapping pictures and worksheet windows', () => {
  const image = { ...box(1, 110, -100), height: 249, kind: 'image' };
  const table = { ...box(2, 190, 86), height: 270, kind: 'table' };
  const finalBox = { ...box(3, 389, -150), height: 312 };
  const obstacles = [image, table, finalBox];
  const edge = { ...edgeItem(4, [[80, 73], [615, 202]], diagramDefaults, [], 0, true), avoidShapes: true };
  const first = edgePath(edge, shapeMap([...obstacles, edge]));
  const reordered = edgePath(edge, shapeMap([...obstacles].reverse()));
  assert.ok(first.length >= 4);
  assert.deepEqual(reordered, first);
  assert.deepEqual(first[0], [80, 73]);
  assert.deepEqual(first.at(-1), [615, 202]);
  assertClearRoute(first, obstacles);

  const right = box(5, 625, 60);
  const left = { ...box(6, 489, 60), width: 126 };
  const facingEnd = { ...edge, from: { point: [400, 200] }, to: throughPort(right, 'left') };
  const narrow = edgePath(facingEnd, shapeMap([left, right]));
  assert.deepEqual(narrow.at(-1), facingEnd.to.point);
  assertClearRoute(narrow, [left]);
});

test('keeps named layers, group membership and hidden endpoint attachments in reusable drawing files', async () => {
  const a = putOnLayer(box(1, 40, 80, 'rectangle', 'Receive'), 3);
  const b = putOnLayer(box(2, 240, 80, 'rectangle', 'Review'), 3);
  const proof = putOnLayer(box(3, 415, 80, 'rectangle', 'Private note'), 5);
  const background = box(4, 50, 50, 'rectangle', 'Reference');
  const edge = (id, from, to) => putOnLayer({ ...edgeItem(id, [[0, 0], [0, 0]], diagramDefaults, [], 0, true),
    from: throughPort(from, 'right'), to: throughPort(to, 'left') }, 3);
  const layers = [{ id: 0, name: null, locked: true }, { id: 3, name: '审核' }, { id: 5, name: 'Draft', hidden: true }];
  const objects = groupSelection([a, b, proof, background, edge(5, a, b), edge(6, b, proof)], new Set([1, 2]));
  assert.deepEqual(objects.filter((item) => item.groupIds).map(({ id }) => id), [1, 2, 5]);
  assert.equal(groupSelection(objects, new Set([1, 3])), objects);
  const visible = visibleDiagramObjects(objects, layers);
  assert.deepEqual(visible.map(({ id }) => id), [1, 2, 4, 5]);
  assert.deepEqual([...editableDiagramIds(objects, layers)], [1, 2, 5]);
  assert.deepEqual(figureScene(visible, measure, layers).map(({ id }) => id), [4, 5, 1, 2]);
  const signal = new AbortController().signal;
  const [regular, all] = await Promise.all([false, true].map(async (includeHidden) =>
    (await exportFigure(objects, { title: 'Approval layers', format: 'drawio', layers, includeHidden }, signal)).text()));
  assert.match(all, /id="1" value="Drawing" parent="0" style="locked=1;"/);
  assert.match(all, /id="l5" value="Draft" parent="0" visible="0"/);
  assert.match(all, /id="s6"[^>]+parent="l3" source="s2" target="s3"/);
  assert.doesNotMatch(regular, /id="l5"|id="s6"|Private note/);
  assert.match(regular, /style="group;" vertex="1" connectable="0" parent="l3"/);

  const entry = { kind: 'template', name: 'Saved workflow', objects, layers, settings: { activeLayerId: 3 } };
  const file = await packDrawingFile('library', [entry], new Map(), { favorites: [] }, signal);
  const loaded = await openDrawingFile(new File([file], 'layers.strata-library'), signal);
  assert.deepEqual(loaded.entries[0], entry);
  const plan = mergeDiagramLayers(layers, layers, false);
  assert.deepEqual([...plan.ids.values()], [1, 2, 4]);
  assert.equal(plan.layers.length, 6);
  const copy = cloneDiagramItems(objects.filter((item) => layerOf(item) === 3), objects, 0, 0, shapeMap(objects),
    { keepExternalPorts: true }).copies;
  const link = copy.find((item) => item.kind === 'edge' && item.to.port?.id === proof.id);
  assert.ok(link && copy.some((item) => item.id === link.from.port?.id));
  assert.notEqual(copy.find((item) => item.groupIds).groupIds[0], objects[0].groupIds[0]);
  const invalid = { ...entry, objects: objects.map((item) => item.id === b.id ? putOnLayer(item, 0) : item) };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, ...invalid })), /spans more than one layer/);
  const dangling = { ...entry, layers: layers.slice(0, 2) };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, ...dangling })), /invalid layer/);
});

test('keeps paper panels in drawing packages and prepares only their shared clipped scene', async () => {
  const left = box(1, 120, 125, 'rectangle', 'Intake');
  const right = box(2, 470, 125, 'rectangle', 'Validation');
  const outside = box(3, 300, 385, 'rectangle', 'Reviewer draft');
  const crossing = edgeItem(4, [[100, 235], [660, 235]], { ...diagramDefaults, color: '#315ea8' }, [], 0, true);
  const objects = [left, right, outside, crossing];
  const panels = [
    { id: 1, name: 'Step 1', label: 'a', x: 100, y: 100, width: 235, height: 175 },
    { id: 2, name: 'Step 2', label: 'b', x: 450, y: 100, width: 240, height: 175 },
  ];
  const signal = new AbortController().signal;
  const file = await packDrawingFile('project', [{ kind: 'project', name: 'Figure set', objects, panels, settings: { panelGuides: false } }],
    new Map(), null, signal);
  const { entries: [reopened] } = await openDrawingFile(new File([file], 'figure-set.strata-diagram'), signal);
  assert.deepEqual(reopened.panels, panels);
  assert.equal(reopened.settings.panelGuides, false);
  assert.deepEqual(parseDiagram(await diagramFile({ objects }).text()), { objects });
  const malformed = { format: 'strata-diagram', version: 1, objects, panels: [panels[0], { ...panels[0] }] };
  assert.throws(() => parseDiagram(JSON.stringify(malformed)), /Invalid figure panel/);
  const scene = figureScene(objects, measure);
  const single = figureDelivery(scene, { panels, scope: '1' }, measure);
  assert.deepEqual(single.box, { x: 100, y: 100, width: 235, height: 175 });
  assert.deepEqual(single.scene.map(({ id }) => id), [4, 1, -1]);
  assert.equal(single.scene[0].points.at(-1)[0], 660);
  const both = figureDelivery(scene, { panels, scope: 'combined', panelLabels: false }, measure);
  assert.deepEqual(both.box, { x: 100, y: 100, width: 590, height: 175 });
  assert.deepEqual(both.scene.map(({ id }) => id), [4, 1, 2]);
  const framed = svgFigure(both.scene, { title: 'Selected regions', widthMm: 180, transparent: true }, new Map(), both);
  assert.match(framed, /viewBox="100 100 590 175"/);
  assert.match(framed, /<clipPath id="figure-panels"><rect[^>]*width="235"[^>]*\/><rect[^>]*x="450"/);
  assert.match(framed, /clip-path="url\(#figure-panels\)"/);
  assert.doesNotMatch(framed, /Reviewer draft/);
});

// A sequential reader must locate each stored entry without a central directory.
async function checkStoredDrawingEntries(file, names) {
  const bytes = Buffer.from(await file.arrayBuffer());
  const contents = [];
  let start = 0;
  for (const name of names) {
    assert.equal(bytes.readUInt32LE(start), 0x04034b50);
    assert.equal(bytes.readUInt16LE(start + 8), 0, name);
    assert.equal(bytes.readUInt16LE(start + 6) & 8, 0, name + ' requires a data descriptor');
    const size = bytes.readUInt32LE(start + 18);
    assert.equal(size, bytes.readUInt32LE(start + 22));
    const end = start + 30 + bytes.readUInt16LE(start + 26);
    assert.equal(bytes.toString('utf8', start + 30, end), name);
    const data = end + bytes.readUInt16LE(start + 28);
    const content = bytes.subarray(data, data + size);
    assert.equal(crc32(content), bytes.readUInt32LE(start + 14));
    contents.push(content);
    start = data + size;
  }
  assert.equal(bytes.readUInt32LE(start), 0x02014b50);
  return contents;
}

test('writes stream-readable stored page archives and reports completed pages', async () => {
  const pages = ['Overview', 'Détail'].map((name, index) => ({ id: 'p' + index, name, objects: [box(1, 80, 60)] }));
  const progress = [];
  const options = { format: 'graphml', onProgress: ({ value }) => progress.push(value) };
  const file = await exportDrawingPages(pages, options, AbortSignal.timeout(5000));
  assert.deepEqual(progress, [0, 1, 2]);
  await checkStoredDrawingEntries(file, ['1 - Overview.graphml', '2 - Détail.graphml']);
  const controller = new AbortController();
  await assert.rejects(exportDrawingPages(pages, { ...options, onProgress: ({ value }) => {
    if (value === 1) controller.abort();
  } }, controller.signal), { name: 'AbortError' });
});

test('validates named pages and keeps stable identities, active view and shared project attachments', async () => {
  const fixture = { objects: [box(1, 80, 60, 'rectangle', 'First step')], settings: { gridOn: false } };
  const first = projectPages(fixture, 'Page 1');
  assert.equal(first[0].id, 'first');
  const draft = changeDiagramPages(first, 'first', { type: 'duplicate', name: '检查' });
  const copy = draft.pages.find(({ id }) => id === draft.activePageId);
  const ordered = changeDiagramPages(draft.pages, copy.id, { type: 'move', step: -1 });
  assert.deepEqual(ordered.pages.map(({ id }) => id), [copy.id, 'first']);
  assert.equal(changeDiagramPages(first, 'first', { type: 'remove' }), null);

  const blob = new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' });
  const asset = { id: '9d03a36f8d1b4d658cc6e74131ac8300', kind: 'image', name: 'reference.jpg', blob, width: 30, height: 24 };
  const picture = { ...boxItem(2, 'image', null, { x: 260, y: 150, width: 70, height: 56 }), asset: asset.id };
  const pages = ordered.pages.map((page) => ({ ...page, objects: [...page.objects, picture] }));
  const saved = await packDrawingFile('project', [{ name: 'Review file', pages, activePageId: copy.id }], new Map([[asset.id, asset]]));
  const { entries: [read], assets } = await openDrawingFile(new File([saved], 'review.strata-diagram'));
  assert.deepEqual(read.pages.map(({ id, name }) => [id, name]), [[copy.id, '检查'], ['first', 'Page 1']]);
  assert.equal(read.activePageId, copy.id);
  assert.equal(read.pages[0].settings.gridOn, false);
  assert.equal(assets.size, 1);
  assert.equal(read.pages[0].objects[1].asset, read.pages[1].objects[1].asset);

  const invalid = { format: 'strata-diagram', version: 2, name: 'Broken', pages: [first[0], first[0]], activePageId: 'first' };
  await assert.rejects(openDrawingFile(new File([JSON.stringify(invalid)], 'broken.strata-diagram')), /Invalid drawing page/);
  const missing = { ...invalid, pages: first, activePageId: copy.id };
  await assert.rejects(openDrawingFile(new File([JSON.stringify(missing)], 'broken.strata-diagram')), /no matching active page/);
});

test('bounds native drawing archives by distinct referenced attachments before writing', async () => {
  const maxAttachments = 4096;
  const blob = new Blob([Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAjElEQVR4nAXBsSoAAABAwXujJMksqySZJasksySrZJYkq8ySJKtZkiS/IEmS/IIkSWZ3ROOa17r2da57vdOY5rSmPZ3pTm/6o1mtalenutWrfjVKK9rRiW70oh+NaIa2daxrPetbw5rWMh3pSk/60pCmtKQtutSjPjWoSS1qU4f0oA8NaEIL2tCBLv4BTVwfwfZYoSEAAAAASUVORK5CYII=', 'base64',
  )], { type: 'image/png' });
  const attachments = Array.from({ length: maxAttachments + 1 }, (_, index) => ({
    id: index.toString(16).padStart(32, '0'), kind: 'image', name: `Tile ${index}.png`, blob, width: 8, height: 8,
  }));
  const assets = new Map(attachments.map((asset) => [asset.id, asset]));
  const image = (index, position) => ({
    ...boxItem(position + 1, 'image', null, { x: (position % 40) * 32, y: Math.floor(position / 40) * 32, width: 20, height: 20 }),
    asset: attachments[index].id,
  });
  const pages = Array.from({ length: 4 }, (_, index) => ({
    id: index ? index.toString(16).padStart(32, '0') : 'first', name: `Page ${index + 1}`,
    objects: Array.from({ length: 1024 }, (_, position) => image(index * 1024 + position, position)),
  }));
  const project = { name: 'Reference tiles', pages, activePageId: 'first' };
  const page = pages[0];
  const edited = (item) => ({ ...project, pages: [{ ...page, objects: [...page.objects, item] }, ...pages.slice(1)] });
  const progress = [];
  await assert.rejects(packDrawingFile('project', [edited(image(maxAttachments, 1024))], assets, undefined, undefined,
    (event) => progress.push(event)), /The drawing exceeds the editable file limit/);
  assert.deepEqual(progress, []);

  const file = await packDrawingFile('project', [edited(image(0, 1024))], assets);
  const { entries: [reopened], assets: reopenedAssets } = await openDrawingFile(new File([file], 'reference-tiles.strata-diagram'));
  assert.equal(reopenedAssets.size, maxAttachments);
  assert.equal(reopened.activePageId, 'first');
  assert.deepEqual(reopened.pages.map(({ objects }) => objects.length), [1025, 1024, 1024, 1024]);
  assert.equal(reopened.pages[0].objects.at(-1).asset, reopened.pages[0].objects[0].asset);
});

test('preserves drawing payload bytes and reopens legacy archives with data descriptors', async () => {
  const blob = new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' });
  const asset = { id: '33e3d2f0a8094533adfb328148c0cf92', kind: 'image', name: 'Repère.jpg', blob, width: 30, height: 24 };
  const shape = { ...box(1, 12, 20, 'rectangle', 'Étude 📐'), note: 'Vérifier « A »\nC:\\Plans' };
  const picture = { ...boxItem(2, 'image', null, { x: 160, y: 20, width: 60, height: 48 }), asset: asset.id };
  for (const attached of [false, true]) {
    const objects = attached ? [shape, picture] : [shape];
    const assets = new Map(attached ? [[asset.id, asset]] : []);
    const descriptors = attached ? [{ id: asset.id, kind: 'image', name: asset.name, size: 4, width: 30, height: 24, mime: 'image/jpeg' }] : [];
    const name = 'Plan de contrôle';
    const pages = [{ id: 'first', name: 'Repère', objects, settings: { gridOn: false } }];
    const flat = { kind: 'project', name, objects };
    const paged = { name, activePageId: 'first', pages };
    for (const [project, payload] of [
      [flat, { format: 'strata-diagram', version: 1, assets: descriptors, ...flat, settings: {} }],
      [paged, { format: 'strata-diagram', version: 2, assets: descriptors, ...paged }],
    ]) {
      const file = await packDrawingFile('project', [project], assets);
      const manifest = JSON.stringify(payload);
      if (!attached) {
        assert.equal(file.type, 'application/json');
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(manifest));
      } else {
        assert.equal(file.type, 'application/zip');
        const contents = await checkStoredDrawingEntries(file, ['strata.json', 'assets/' + asset.id]);
        assert.deepEqual(contents, [Buffer.from(manifest), Buffer.from(await blob.arrayBuffer())]);
        const legacy = new ZipWriter(new BlobWriter('application/zip'), { level: 0, dataDescriptor: true, useWebWorkers: false });
        await legacy.add('strata.json', new TextReader(manifest));
        await legacy.add('assets/' + asset.id, new BlobReader(blob));
        const reopened = await openDrawingFile(new File([await legacy.close()], 'legacy.strata-diagram'));
        assert.equal(reopened.entries[0].name, name);
        assert.deepEqual(Buffer.from(await [...reopened.assets.values()][0].blob.arrayBuffer()), contents[1]);
      }
    }
  }
});

function longNoteShapes() {
  const note = '測'.repeat(11_990);
  return Array.from({ length: 700 }, (_, index) => ({
    ...box(index + 1, (index % 24) * 132, Math.floor(index / 24) * 96, 'rectangle', `Fixture ${index + 1}`),
    note: `${note}\n📐${index + 1}`,
  }));
}

async function inspectDrawingParts(file, project) {
  assert.equal(file.type, 'application/zip');
  const zip = new ZipReader(new BlobReader(file));
  try {
    const entries = new Map((await zip.getEntries()).map((entry) => [entry.filename, entry]));
    const manifest = JSON.parse(await entries.get('strata.json').getData(new TextWriter()));
    assert.equal(manifest.format, 'strata-diagram');
    assert.equal(manifest.version, 3);
    assert.equal(manifest.name, project.name);
    assert.equal(Object.hasOwn(manifest, 'pages'), Object.hasOwn(project, 'pages'));
    const boards = manifest.pages ?? [manifest];
    const expectedBoards = project.pages ?? [project];
    assert.equal(boards.length, expectedBoards.length);
    const names = ['strata.json', ...manifest.assets.map(({ id }) => 'assets/' + id)];
    const fragments = [];
    for (const [boardIndex, { objects: sizes }] of boards.entries()) {
      assert.ok(Array.isArray(sizes));
      const parts = [];
      for (const [partIndex, size] of sizes.entries()) {
        const name = `boards/${boardIndex}/${partIndex}.json`;
        names.push(name);
        assert.ok(Number.isSafeInteger(size) && size > 0 && size <= 4 * 1024 * 1024);
        const entry = entries.get(name);
        assert.ok(entry, name);
        assert.equal(entry.uncompressedSize, size);
        const text = await entry.getData(new TextWriter(), { checkCrc32: true, useWebWorkers: false });
        assert.equal(Buffer.byteLength(text), size);
        const objects = JSON.parse(text);
        assert.ok(Array.isArray(objects) && objects.length > 0);
        parts.push(objects.map(({ id }) => id));
      }
      assert.deepEqual(parts.flat(), expectedBoards[boardIndex].objects.map(({ id }) => id));
      fragments.push(parts);
    }
    assert.deepEqual([...entries.keys()].sort(), names.sort());
    return fragments;
  } finally { await zip.close(); }
}

test('reopens an oversized native drawing board with groups and connectors spanning fragments', async () => {
  const objects = longNoteShapes();
  const first = { ...objects[0], groupIds: [8000], layerId: 4 };
  const last = { ...objects.at(-1), groupIds: [8000], layerId: 4 };
  const from = throughPort(first, 'right');
  const to = throughPort(last, 'left');
  const connector = { ...edgeItem(701, [from.point, to.point], diagramDefaults), from, to };
  objects[0] = first;
  objects[objects.length - 1] = last;
  objects.push(connector);
  const layers = [{ id: 0, name: null }, { id: 4, name: 'Plan', locked: true }];
  const panels = [{ id: 1, name: 'Vue', label: 'a', x: 0, y: 0, width: 240, height: 160 }];
  const dimensionScale = { unit: 'mm', factor: .5, precision: 2 };
  const settings = { gridOn: false, selection: last.id };
  const project = { kind: 'project', name: 'Single board 📐', objects, layers, panels, dimensionScale, settings };
  const legacy = JSON.stringify({ format: 'strata-diagram', version: 1, assets: [], ...project });
  assert.ok(legacy.length < 24 * 1024 * 1024 && Buffer.byteLength(legacy) > 24 * 1024 * 1024);
  const file = await packDrawingFile('project', [project], new Map());
  const [fragments] = await inspectDrawingParts(file, project);
  assert.ok(fragments.length > 1);
  assert.ok(fragments[0].includes(first.id));
  assert.ok(!fragments[0].includes(last.id));
  assert.ok(fragments.at(-1).includes(connector.id));
  const { entries: [reopened] } = await openDrawingFile(new File([file], 'single-board.strata-diagram'));
  assert.equal(reopened.name, project.name);
  assert.equal(Object.hasOwn(reopened, 'pages'), false);
  assert.deepEqual(reopened.objects.map(({ id }) => id), objects.map(({ id }) => id));
  assert.ok(reopened.objects.every(({ note }, index) => note === objects[index].note));
  assert.deepEqual(reopened.objects.filter(({ groupIds }) => groupIds?.includes(8000)).map(({ id }) => id), [first.id, last.id]);
  assert.deepEqual(reopened.objects.at(-1).from, from);
  assert.deepEqual(reopened.objects.at(-1).to, to);
  assert.deepEqual({ layers: reopened.layers, panels: reopened.panels, dimensionScale: reopened.dimensionScale, settings: reopened.settings },
    { layers, panels, dimensionScale, settings });
});

test('reopens an oversized native drawing project with ordered pages, page links and a shared attachment', async () => {
  const shapes = longNoteShapes();
  const pages = Array.from({ length: 7 }, (_, index) => ({
    id: index ? index.toString(16).padStart(32, '0') : 'first',
    name: `ページ ${index + 1}`,
    objects: shapes.slice(index * 100, (index + 1) * 100),
    settings: { gridOn: index % 2 === 0 },
  }));
  const first = pages[0];
  const last = pages.at(-1);
  last.backgroundPageId = first.id;
  first.objects[0] = { ...first.objects[0], targetPageId: last.id };
  pages.splice(3, 0, { id: 'ab'.repeat(16), name: 'Blank', objects: [], settings: {} });
  const bytes = Uint8Array.of(255, 216, 255, 217);
  const blob = new Blob([bytes], { type: 'image/jpeg' });
  const asset = { id: '3b0b3fe538564331ab68fb1b50ca2786', kind: 'image', name: 'Shared.jpg', blob, width: 40, height: 32 };
  const picture = { ...boxItem(701, 'image', null, { x: 8, y: 12, width: 80, height: 64 }), asset: asset.id };
  first.objects.push(picture);
  last.objects.push(picture);
  const project = { name: 'Review pages', activePageId: last.id, pages };
  const file = await packDrawingFile('project', [project], new Map([[asset.id, asset]]));
  const fragments = await inspectDrawingParts(file, project);
  assert.deepEqual(fragments[3], []);
  const { entries: [reopened], assets } = await openDrawingFile(new File([file], 'review-pages.strata-diagram'));
  assert.equal(reopened.activePageId, last.id);
  assert.deepEqual(reopened.pages.map(({ id, name }) => [id, name]), pages.map(({ id, name }) => [id, name]));
  assert.deepEqual(reopened.pages.map(({ settings }) => settings), pages.map(({ settings }) => settings));
  for (const [index, page] of reopened.pages.entries()) {
    assert.deepEqual(page.objects.map(({ id }) => id), pages[index].objects.map(({ id }) => id));
    assert.ok(page.objects.every(({ note }, position) => note === pages[index].objects[position].note));
  }
  const openedFirst = reopened.pages[0], openedLast = reopened.pages.at(-1);
  assert.equal(openedFirst.objects[0].targetPageId, last.id);
  assert.equal(openedLast.backgroundPageId, first.id);
  const attachment = assets.get(openedFirst.objects.at(-1).asset);
  assert.equal(assets.size, 1);
  assert.equal(openedLast.objects.at(-1).asset, attachment.id);
  assert.deepEqual(new Uint8Array(await attachment.blob.arrayBuffer()), bytes);
});

test('rejects incomplete, mis-sized and invalid native drawing part assemblies', async () => {
  const first = box(1, 12, 20, 'rectangle', '研究 📐');
  const second = box(2, 160, 20);
  const from = throughPort(first, 'right');
  const to = throughPort(second, 'left');
  const edge = { ...edgeItem(3, [from.point, to.point], diagramDefaults), from, to };
  const left = JSON.stringify([first]);
  const right = JSON.stringify([second, edge]);
  const sizes = [Buffer.byteLength(left), Buffer.byteLength(right)];
  const open = async (objects, parts) => {
    const writer = new ZipWriter(new BlobWriter('application/zip'), { level: 0, useWebWorkers: false });
    const manifest = { format: 'strata-diagram', version: 3, assets: [], name: 'Two-part drawing', objects };
    await writer.add('strata.json', new TextReader(JSON.stringify(manifest)));
    for (const [index, part] of parts.entries()) await writer.add(`boards/0/${index}.json`, new TextReader(part));
    return openDrawingFile(new File([await writer.close()], 'two-part.strata-diagram'));
  };
  const { entries: [valid] } = await open(sizes, [left, right]);
  assert.deepEqual(valid.objects.map(({ id }) => id), [1, 2, 3]);
  assert.deepEqual(valid.objects[2].from, from);
  await assert.rejects(open(sizes, [left]), /missing or invalid drawing part/i);
  await assert.rejects(open([left.length, sizes[1]], [left, right]), /missing or invalid drawing part/i);
  const oversized = left + ' '.repeat(4 * 1024 * 1024 + 1 - sizes[0]);
  await assert.rejects(open([Buffer.byteLength(oversized), sizes[1]], [oversized, right]), /missing or invalid drawing part/i);
  await assert.rejects(open([sizes[0], 2], [left, '[]']), /invalid drawing part objects/i);
  const broken = JSON.stringify([second, { ...edge, from: { ...from, port: { ...from.port, id: 99 } } }]);
  await assert.rejects(open([sizes[0], Buffer.byteLength(broken)], [left, broken]), /connector refers to a missing shape/i);
});

test('keeps inherited backgrounds portable, prevents cycles and materializes locked template layers', async () => {
  const middleId = 'c8fc568c1eb443cb8a98741cb6e487b1';
  const backId = '0ee48c64542d45c39a7e285a60392f5f';
  const left = { ...box(1, 30, 40, 'rectangle', 'Shared label'), targetPageId: 'first' };
  const right = box(2, 250, 40, 'rectangle', 'Reference');
  const rule = { ...edgeItem(3, [[150, 80], [250, 80]], diagramDefaults), from: throughPort(left, 'right'), to: throughPort(right, 'left') };
  const frame = { id: backId, name: 'Frame', objects: [
    left, right, rule, { ...box(4, 50, 300, 'rectangle', 'Private draft'), layerId: 5 },
  ], layers: [{ id: 0, name: null }, { id: 5, name: 'Draft', hidden: true }] };
  const middle = { id: middleId, name: 'Header', objects: [box(1, 20, 150)], backgroundPageId: backId };
  const first = { id: 'first', name: 'Overview', objects: [box(1, 190, 240)], backgroundPageId: middleId };
  const pages = [first, middle, frame];
  const byId = new Map(pages.map((page) => [page.id, page]));
  const chain = pageBackgrounds(byId, first.id);
  assert.deepEqual(chain.map(({ id }) => id), [backId, middleId]);
  assert.deepEqual([...pageBackgroundGroups(pages)], [pages]);
  assert.equal(changeDiagramPages(pages, backId, { type: 'background', id: first.id }), null);
  const project = await packDrawingFile('project', [{ name: 'Operations', pages, activePageId: first.id }], new Map());
  const [reopened] = (await openDrawingFile(new File([project], 'operations.strata-diagram'))).entries;
  assert.deepEqual(reopened.pages.map(({ backgroundPageId }) => backgroundPageId), [middleId, backId, undefined]);
  const corrupt = JSON.parse(await project.text());
  const reopen = () => openDrawingFile(new File([JSON.stringify(corrupt)], 'corrupt.strata-diagram'));
  corrupt.pages[2].backgroundPageId = 'first';
  await assert.rejects(reopen(), /Invalid drawing page background/);
  corrupt.pages[2].backgroundPageId = '00000000000000000000000000000000';
  await assert.rejects(reopen(), /Invalid drawing page background/);
  const removed = changeDiagramPages(pages, backId, { type: 'remove' }).pages;
  assert.equal(removed[1].backgroundPageId, undefined);
  assert.equal(removed[0].backgroundPageId, middleId);
  assert.equal(changeDiagramPages(pages, 'first', { type: 'duplicate', name: 'Copy' }).pages[1].backgroundPageId, middleId);

  const material = withBackgroundLayers({ objects: first.objects }, chain);
  assert.deepEqual(material.layers.map(({ name, locked }) => [name, locked]), [['Frame', true], ['Header', true], [null, undefined]]);
  assert.equal(new Set(material.objects.map(({ id }) => id)).size, 5);
  const copied = material.objects.find(({ label }) => label === 'Shared label');
  assert.equal(copied.targetPageId, undefined);
  assert.equal(material.objects.find(({ kind }) => kind === 'edge').from.port.id, copied.id);
  assert.equal(material.objects.at(-1), first.objects[0]);
  assert.ok(drawingBackgroundScene(chain, measure).every(({ id }) => typeof id === 'string'));
  const drawio = await drawioDocument(pages, AbortSignal.timeout(1000));
  const [consumer, immediate] = drawio.split('<diagram ').slice(1);
  assert.match(consumer, /style="locked=1;"/);
  assert.match(consumer, /value="Shared label"/);
  assert.doesNotMatch(consumer, /backgroundImage=|Private draft/);
  assert.match(immediate, new RegExp('data:page/id,' + backId));
});

test('keeps drawing page links project-local and validates portable destinations', async () => {
  const id = '267016e44e094950ae512c08403de249';
  const linked = { ...box(1, 120, 160, 'rectangle', 'Review gate'), targetPageId: id };
  const first = { id: 'first', name: 'Overview', objects: [linked] };
  const destination = { id, name: 'Renamed detail', objects: [] };
  const file = await packDrawingFile('project', [{ name: 'Linked file', pages: [destination, first], activePageId: 'first' }], new Map());
  const { entries: [read] } = await openDrawingFile(new File([file], 'linked.strata-diagram'));
  const pages = new Map(read.pages.map((page) => [page.id, page]));
  const shape = read.pages[1].objects[0];
  assert.equal(drawingPageDestination(shape, 'first', pages).name, 'Renamed detail');
  assert.equal(drawingPageDestination(shape, id, pages), undefined);
  assert.equal(drawingPageDestination(shape, 'first', new Map()), undefined);
  const template = await packDrawingFile('template', [{ name: 'Review box', objects: [shape] }], new Map());
  const { entries: [reusable] } = await openDrawingFile(new File([template], 'review.strata-template'));
  assert.equal(reusable.objects[0].targetPageId, undefined);
  assert.equal(shape.targetPageId, id);
  const invalid = { format: 'strata-diagram', version: 2, activePageId: 'first', pages: [{ ...first, objects: [{ ...linked, targetPageId: 'https://example.test' }] }, destination] };
  await assert.rejects(openDrawingFile(new File([JSON.stringify(invalid)], 'bad.strata-diagram')), /Invalid drawing page link/);
});

test('sequences and branch trees arrange with connected ports and leave cyclic drawings in place', () => {
  const pipeline = buildFlow(['Input', 'Process', 'Output']);
  const stages = pipeline.filter(({ kind }) => kind === 'shape');
  assert.ok(stages[0].x < stages[1].x && stages[1].x < stages[2].x);
  const vertical = arrangeFlow(pipeline, 'vertical');
  assert.ok(vertical[0].y < vertical[1].y && vertical[1].y < vertical[2].y);
  assert.equal(vertical[3].from.port.side, 'bottom');
  const branches = buildFlow(['Root', 'Child A', 'Child B'], true);
  assert.equal(branches[1].y, branches[2].y);
  assert.notEqual(branches[1].x, branches[2].x);
  const reverse = { ...pipeline.at(-1), id: 6, from: pipeline.at(-1).to, to: pipeline.at(-1).from };
  assert.equal(arrangeFlow([...pipeline, reverse], 'horizontal'), null);
});

test('round-trips editable bindings, labels and pressure and rejects broken project references', async () => {
  const data = buildFlow(['步骤一', 'Élodie & Jacob']);
  data.at(-1).label = '是 / Yes';
  const project = { objects: [...data, inkItem(4, [[18, 20, .2], [60, 61, .72]], diagramDefaults, true, true)] };
  const text = await diagramFile(project).text();
  const legacy = await openDrawingFile(new File([text], 'legacy.strata-diagram'));
  assert.deepEqual(legacy.entries[0].objects, project.objects);
  assert.deepEqual(parseDiagram(text), project);
  const broken = JSON.parse(text);
  broken.objects[2].to.port.id = 50;
  assert.throws(() => parseDiagram(JSON.stringify(broken)), /missing shape/);
  broken.objects[0].color = 'url(https://example.com)';
  assert.throws(() => parseDiagram(JSON.stringify(broken)), /Invalid diagram style/);
  assert.throws(() => parseDiagram('{"objects":[]}'), /Unsupported/);
});

test('publication SVG retains editable text and paths, escapes labels and uses cropped physical dimensions', () => {
  const items = buildFlow(['研究数据 <A>', 'Model & Results']);
  items.at(-1).label = '→ 是';
  const drawn = figureScene(items, measure);
  const bounds = figureBounds(drawn);
  assert.ok(bounds.width < 640);
  const svg = svgFigure(drawn, { title: '研究 "A"', widthMm: 85, transparent: true });
  assert.match(svg, /width="85mm"/);
  assert.match(svg, /viewBox="[\d -]+"/);
  assert.match(svg, /<title>研究 &quot;A&quot;<\/title>/);
  assert.match(svg, /研究数据 &lt;A&gt;/);
  assert.match(svg, /Model &amp;<\/text>\s*<text[^>]*>Results/);
  assert.match(svg, /→ 是/);
  assert.doesNotMatch(svg, /<pattern|<rect|<image/);
});

test('keeps the slide and print PNG presets in proportion and includes overhanging catalog shapes', () => {
  const scene = figureScene([{ ...box(1, 0, 0, 'crescent'), width: 320, height: 1800 }], measure);
  const bounds = figureBounds(scene);
  assert.ok(bounds.y < -60);
  const tall = pngDimensions(bounds, { imageSize: 'slide' });
  assert.equal(tall.height, 1920);
  assert.equal(tall.dpi, 96);
  assert.equal(tall.fits, true);
  assert.equal(pngDimensions(bounds, { imageSize: 'large' }).height, 3840);
  assert.deepEqual(pngDimensions({ width: 641, height: 320 }, { imageSize: 'native' }),
    { width: 641, height: 320, scale: 1, dpi: 96, fits: true });
  const custom = pngDimensions({ width: 640, height: 320 }, { imageSize: 'pixels', widthPx: 1200 });
  assert.deepEqual([custom.width, custom.height], [1200, 600]);
  const print = pngDimensions({ width: 640, height: 320 }, { widthMm: 180 });
  assert.deepEqual([print.width, print.height, print.dpi], [2126, 1063, 300]);
  assert.equal(pngDimensions(bounds, { imageSize: 'pixels', widthPx: 9000 }).fits, false);
});

test('preflights the selected PDF width against the intrinsic figure height', () => {
  const tall = { width: 160, height: 3190 };
  const invalid = pdfDimensions(tall, 180);
  assert.ok(invalid.height > 7200 && !invalid.fits);
  assert.equal(Math.floor(invalid.maxWidthMm * 100) / 100, 127.39);
  assert.ok(pdfDimensions(tall, 127.39).fits);
  assert.ok(!pdfDimensions(tall, 127.4).fits);
  const natural = pdfDimensions(tall);
  assert.ok(natural.fits && Math.abs(natural.width - 120) < 1e-9);
  assert.ok(pdfDimensions({ width: 3190, height: 160 }, 180).fits);
});

test('packs editable presentation geometry, Unicode, tables, connected ports and shared image bytes', async () => {
  const a = { ...box(1, 10, 10, 'rectangle', '输入 & données'), bold: true, italic: true, underline: true };
  const b = box(2, 250, 40, 'ellipse', '审核');
  const edge = { ...edgeItem(3, [[130, 30], [250, 80]], diagramDefaults, [a, b], 12, true, 'vertical'), strokeStyle: 'dash' };
  const note = { ...box(4, 50, 190, 'crescent', 'Étage'), strokeStyle: 'double' };
  const rasterBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const pictures = new Map([['image', new Blob([rasterBytes], { type: 'image/png' })]]);
  const photo = { ...box(5, 420, 25), kind: 'image', asset: 'image' };
  const table = { ...box(6, 300, 250), width: 280, height: 120, kind: 'table', label: '汇总',
    preview: { row: 0, column: 0, totalRows: 2, totalColumns: 2, cells: [['月份', '金额'], ['三月', '16']] } };
  const mediaEdge = { ...edge, id: 7, from: throughPort(photo, 'bottom'), to: throughPort(table, 'top') };
  const items = [a, b, edge, note, photo, table, mediaEdge, { ...photo, id: 8, x: 560 }, { ...edge, id: 9, endMarker: 'hollow' }];
  const scene = figureScene(items, measure);
  const bounds = figureBounds(scene);
  const signal = new AbortController().signal;
  const slide = await exportPresentation(items, scene, bounds, { title: '报告 & <v1>', slideSize: 'drawing' }, pictures, signal);
  assert.equal(slide.type, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  assert.deepEqual(await checkStoredHeaders(slide), ['ppt/media/image1.png']);
  const archive = new ZipReader(new BlobReader(slide));
  try {
    const entries = await archive.getEntries();
    const parts = new Map();
    for (const entry of entries) {
      if (entry.filename.endsWith('.png')) continue;
      const xml = await entry.getData(new TextWriter(), { checkCrc32: true });
      new SaxesParser({ xmlns: true }).write(xml).close();
      parts.set(entry.filename, xml);
    }
    assert.match(parts.get('docProps/core.xml'), /<dc:creator>FellowEra<\/dc:creator>/);
    assert.match(parts.get('ppt/theme/theme1.xml'), /name="FellowEra"/);
    assert.match(parts.get('ppt/slideMasters/slideMaster1.xml'), /name="FellowEra"/);
    const slideXml = parts.get('ppt/slides/slide1.xml');
    assert.match([...slideXml.matchAll(/<a:t>([^<]+)<\/a:t>/g)].map((match) => match[1]).join(' '), /输入 &amp; données/);
    assert.match(slideXml, /b="1" i="1" u="sng"/);
    assert.match(slideXml, /<a:stCxn id="2" idx="4"\/>\s*<a:endCxn id="3" idx="2"\/>/);
    assert.match(slideXml, /<a:stCxn id="6" idx="2"\/>\s*<a:endCxn id="7" idx="0"\/>/);
    assert.match(slideXml, /<a:prstGeom prst="bentConnector3"/);
    assert.match(slideXml, /<a:prstDash val="dash"/);
    assert.match(slideXml, /<a:custGeom>.*<a:cubicBezTo>/s);
    assert.match(slideXml, /<p:grpSp>/);
    assert.match(slideXml, /<a:tbl>.*<a:t>金额<\/a:t>.*<a:t>16<\/a:t>/s);
    assert.match(slideXml, /<a:tc gridSpan="2">/);
    assert.equal(slideXml.match(/<p:pic>/g).length, 2);
    const media = entries.filter(({ filename }) => filename.startsWith('ppt/media/'));
    assert.equal(media.length, 1);
    assert.deepEqual(await media[0].getData(new Uint8ArrayWriter(), { checkCrc32: true }), rasterBytes);
    assert.match(parts.get('ppt/slides/_rels/slide1.xml.rels'), /Target="\.\.\/media\/image1.png"/);
    assert.doesNotMatch([...parts.values()].join(''), /TargetMode="External"/);
    const [, width, height] = parts.get('ppt/presentation.xml').match(/<p:sldSz cx="(\d+)" cy="(\d+)"/);
    assert.ok(Math.abs(Number(width) / Number(height) - bounds.width / bounds.height) < 1e-5);
  } finally { await archive.close(); }
});

test('exports worksheet heading and cell direction without guessing the proofing language', async () => {
  const signal = AbortSignal.timeout(5000);
  const plan = await planWorksheetSlides({ row: 0, column: 0, cells: [['Report', 'שלום', 'درود']] },
    { name: 'نتائج', repeatRows: 0, repeatColumns: 0 }, signal);
  const zip = new ZipReader(new BlobReader(await exportWorksheetPresentation(plan, signal)));
  try {
    const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const xml = await slide.getData(new TextWriter());
    const paragraphs = [...xml.matchAll(/<a:p>(.*?)<\/a:p>/gs)].map(([, body]) => [
      body.match(/<a:t>(.*?)<\/a:t>/)?.[1], body.match(/algn="(.*?)"/)?.[1], body.match(/rtl="(.*?)"/)?.[1],
    ]);
    assert.deepEqual(paragraphs, [
      ['نتائج · A1:C1', 'r', '1'], ['Report', 'l', '0'], ['שלום', 'r', '1'], ['درود', 'r', '1'],
    ]);
    assert.doesNotMatch(xml, /<a:(?:rPr|endParaRPr)\b[^>]*\blang=/);
  } finally { await zip.close(); }
});

test('lays out selected worksheet bands without repeats and keeps a one-cell heading', async () => {
  const signal = new AbortController().signal;
  const one = await planWorksheetSlides({ row: 41, column: 28, cells: [['Heading only']] },
    { name: 'Offset', repeatRows: 1, repeatColumns: 1 }, signal);
  assert.equal(one.count, 1);
  assert.equal(one.rangeAt(0), 'AC42:AC42');
  assert.deepEqual(one.slideAt(0).table.preview.cells, [['Heading only']]);
  const cells = Array.from({ length: 40 }, (_, r) => Array.from({ length: 25 }, (_, c) => `${r}-${c}`));
  const plan = await planWorksheetSlides({ row: 0, column: 0, cells },
    { name: 'No headers', repeatRows: 0, repeatColumns: 0 }, signal);
  assert.ok(plan.horizontal > 1 && plan.vertical > 1);
  const received = [];
  for (let index = 0; index < plan.count; index++) {
    const { repeatedRows, repeatedColumns, table } = plan.slideAt(index);
    assert.equal(repeatedRows, '');
    assert.equal(repeatedColumns, '');
    assert.equal(table.headingRows, 0);
    assert.ok(table.x + table.width <= plan.box.width && table.y + table.height <= plan.box.height);
    received.push(...table.preview.cells.flat());
  }
  assert.equal(received.length, cells.flat().length);
  assert.deepEqual(new Set(received), new Set(cells.flat()));
  const stopped = AbortSignal.abort();
  await assert.rejects(planWorksheetSlides({ row: 0, column: 0, cells },
    { name: 'Stopped', repeatRows: 1, repeatColumns: 1 }, stopped), { name: 'AbortError' });
});

test('keeps the worksheet gradient end opaque and shades toward white within the inset bar', () => {
  const bar = { start: .2857, end: .75, color: '#117567', gradient: true, outline: '#211c38' };
  const shapes = worksheetBarArtwork(bar, 200, 24);
  const shade = shapes.find(({ fade }) => fade);
  assert.equal(shade.color, '#117567');
  assert.equal(shade.endColor, '#dbeae8');
  assert.equal(shade.fade, 'right');
  assert.ok(shade.y > .08 && shade.y + shade.height < .92);
  const negative = worksheetBarArtwork({ ...bar, color: '#e34967', start: .8, end: .2 }, 200, 24).find(({ fade }) => fade);
  assert.equal(negative.endColor, '#fbe4e8');
  assert.equal(negative.fade, 'left');
});

test('projects only original worksheet border sides when a page cut crosses both axes of a merge', async () => {
  const top = { style: 'dashed', color: '#c53f2e' }, left = { style: 'thin', color: '#444444' };
  const right = { style: 'thick', color: '#17591b' }, bottom = { style: 'double', color: '#00687f' };
  const grid = worksheetFormatGrid([{ borders: { top, left, right, bottom } }], 3, 3);
  grid.add(0, 0, 0);
  const input = { row: 0, column: 0, cells: [['Approval', '', 'N'], ['', '', 'E'], ['B', 'R', 'D']],
    merges: [{ top: 0, left: 0, bottom: 1, right: 1 }], formats: grid.snapshot() };
  const settings = { name: 'Border approval', repeatRows: 0, repeatColumns: 0, rowBreaks: [1], columnBreaks: [1] };
  const plan = await planWorksheetSlides(input, settings, AbortSignal.timeout(5000));
  assert.equal(plan.count, 4);
  assert.deepEqual(Array.from({ length: 4 }, (_, index) => plan.slideAt(index).table.preview.borders.at(0, 0)), [
    { top, left, right: undefined, bottom: undefined }, { top, right, left: undefined, bottom: undefined },
    { bottom, left, top: undefined, right: undefined }, { bottom, right, top: undefined, left: undefined },
  ]);
  assert.equal(plan.slideAt(0, false).table.preview.borders, undefined);
  assert.equal(plan.slideAt(3).table.preview.cells[0][0], '');
});

test('honors manual page starts and fills capacity between them with repeated table bands', () => {
  const sizes = Array(8).fill(10);
  const bands = [...tableBands(sizes, 50, { repeat: 2, breaks: [3, 7] })];
  assert.deepEqual(bands.map(({ first, end, extent, manual }) => [first, end, extent, manual]),
    [[0, 3, 30, false], [3, 6, 50, true], [6, 7, 30, false], [7, 8, 30, true]]);
  assert.deepEqual(bands.map(bandIndices), [[0, 1, 2], [0, 1, 3, 4, 5], [0, 1, 6], [0, 1, 7]]);
  assert.deepEqual([...tableBands(sizes, 100, { repeat: 2, breaks: [2] })].map(bandIndices),
    [[0, 1], [0, 1, 2, 3, 4, 5, 6, 7]]);
  assert.throws(() => [...tableBands(sizes, 50, { repeat: 2, breaks: [1, 7] })], RangeError);
});

test('validates physical worksheet breaks, repeated heading counts and slide capacity', async () => {
  const range = { top: 1, left: 1, bottom: 92, right: 32 };
  const draft = { repeatRow: true, repeatColumn: true, rowHeadings: '2', columnHeadings: '2',
    rowBreaks: '42，12、12 92', columnBreaks: 'q；$F' };
  assert.deepEqual(worksheetSlideSettings(range, draft), {
    repeatRows: 2, repeatColumns: 2, rowBreaks: [10, 40, 90], columnBreaks: [4, 15],
  });
  assert.throws(() => worksheetSlideSettings(range, { ...draft, rowBreaks: '3' }), { field: 'rowBreaks', issue: 'breakHeading' });
  assert.throws(() => worksheetSlideSettings(range, { ...draft, rowBreaks: '94' }), { field: 'rowBreaks', issue: 'breakRange' });
  assert.throws(() => worksheetSlideSettings(range, { ...draft, columnBreaks: 'F2' }), { field: 'columnBreaks', issue: 'breakAddress' });
  assert.throws(() => worksheetSlideSettings(range, { ...draft, columnHeadings: '4.5' }), { field: 'columnHeadings', issue: 'headingCount' });
  const input = { row: 1, column: 1, cells: Array.from({ length: 30 }, () => Array(18).fill('')) };
  const signal = new AbortController().signal;
  await assert.rejects(planWorksheetSlides(input, { name: 'Too tall', repeatRows: 20, repeatColumns: 1 }, signal),
    { field: 'rowHeadings', issue: 'headingCapacity' });
  await assert.rejects(planWorksheetSlides(input, { name: 'Too wide', repeatRows: 1, repeatColumns: 15 }, signal),
    { field: 'columnHeadings', issue: 'headingCapacity' });
});

test('omits hidden worksheet tracks from saved and custom PowerPoint ranges without changing source cells', async () => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  const values = [
    ['ID', 'Hidden column', 'Region'], ['Hidden row', 'Hidden both', 'Hidden detail'],
    ['A', 'Hidden A', 'North'], ['B', 'Hidden B', 'West'],
  ];
  const sheet = utils.aoa_to_sheet(values);
  sheet['!rows'] = [{}, { hidden: true }];
  sheet['!cols'] = [{}, { hidden: true }];
  utils.book_append_sheet(workbook, sheet, 'Regions');
  workbook.Workbook = { Names: [
    { Sheet: 0, Name: '_xlnm.Print_Area', Ref: 'Regions!$C$3:$C$4' },
    { Sheet: 0, Name: '_xlnm.Print_Titles', Ref: 'Regions!$A:$B,Regions!$1:$2' },
  ] };
  const file = new File([write(workbook, { bookType: 'xlsx', type: 'buffer' })], 'Regions.xlsx');
  const book = await openSheetPreview(file);
  const signal = AbortSignal.timeout(5000);
  const custom = await book.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 3, fullText: true,
    includePrintLayout: true, includeFormatting: true, includeMerges: true });
  const sections = savedWorksheetSlideSections(custom.printLayout.areas, custom.printLayout);
  const snapshots = await book.previewPrintRanges(0, savedWorksheetSlideGrids(sections), { includeFormatting: true });
  for (const plan of [
    await planSavedWorksheetSlides(sections, snapshots, 'Regions', signal),
    await planWorksheetSlides(custom, { name: 'Regions', repeatRows: 2, repeatColumns: 2 }, signal),
  ]) {
    const zip = new ZipReader(new BlobReader(await exportWorksheetPresentation(plan, signal)));
    try {
      const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
      const xml = await slide.getData(new TextWriter());
      assert.doesNotMatch(xml, /Hidden/);
      assert.match(xml, /<a:t>North<\/a:t>/);
    } finally { await zip.close(); }
    const { table } = plan.slideAt(0);
    assert.deepEqual(table.preview.cells, [['ID', 'Region'], ['A', 'North'], ['B', 'West']]);
    assert.deepEqual([table.headingRows, table.headingColumns], [1, 1]);
    assert.equal(plan.hiddenTracks, true);
  }
  assert.deepEqual(custom.cells, values);
  // A visible external header is not itself a visible cell in the selected print area.
  const hiddenBody = [{ ...snapshots[0], hiddenRows: [1, 2, 3] }];
  await assert.rejects(planSavedWorksheetSlides(sections, hiddenBody, 'Regions', signal), { issue: 'noVisibleCells' });
});

test('retains visible formats, merge anchors and physical breaks while omitting hidden tracks from slides', async () => {
  const signal = AbortSignal.timeout(5000);
  const paint = worksheetFormatGrid([{ color: '#123456' }], 5, 5);
  paint.add(4, 4, 0);
  const input = { row: 0, column: 0, hiddenRows: [1], hiddenColumns: [1], formats: paint.snapshot(),
    cells: [
      ['Public', '', '', 'D', 'E'],
      ['Hidden row', '', '', '', ''],
      ['A3', 'Hidden anchor', '', 'D3', 'E3'],
      ['A4', '', 'C4', 'D4', 'E4'],
      ['A5', '', 'C5', 'D5', 'E5'],
    ],
    merges: [{ top: 0, bottom: 0, left: 0, right: 2 }, { top: 2, bottom: 2, left: 1, right: 2 }] };
  const options = { name: 'Study', repeatRows: 1, repeatColumns: 1, rowBreaks: [3], columnBreaks: [3] };
  const plan = await planWorksheetSlides(input, options, signal);
  assert.deepEqual(Array.from({ length: plan.count }, (_, i) => plan.rangeAt(i)), ['A1:C3', 'D1:E3', 'A4:C5', 'D4:E5']);
  const first = plan.slideAt(0);
  assert.deepEqual(first.table.preview.cells, [['Public', ''], ['A3', '']]);
  assert.equal(first.table.preview.merges[0].right, 1);
  assert.equal(first.croppedMerges, true);
  const last = plan.slideAt(3);
  assert.equal(last.manualRow, 4);
  assert.equal(last.manualColumn, 'D');
  assert.equal(last.table.preview.formats[2][2].color, '#123456');
  assert.deepEqual(last.table.preview.cells[2], ['A5', 'D5', 'E5']);
  await assert.rejects(planWorksheetSlides({ ...input, hiddenRows: [0, 1, 2, 3, 4] }, options, signal),
    { issue: 'noVisibleCells' });
});

test('keeps equivalent LibreOffice print titles in either order and rejects conflicting names', async () => {
  const { utils, write } = await import('xlsx');
  const name = "Été, An's 1", ref = "'Été, An''s 1'!";
  const values = [['ID', 'Region'], ['A', 'North'], ['B', 'West']];
  async function preview(duplicate) {
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Draft']]), 'Draft');
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(values), name);
    workbook.Workbook = { Sheets: [{ Hidden: 2 }, { Hidden: 0 }], Names: [
      { Sheet: 0, Name: '_xlnm.Print_Titles', Ref: 'Draft!$2:$2' },
      { Sheet: 1, Name: '_xlnm.Print_Area', Ref: ref + '$B$2:$B$3' },
      { Sheet: 1, Name: '_xlnm.Print_Titles', Ref: ref + '$A:$A,' + ref + '$1:$1' },
      { Sheet: 1, Name: '_xlnm.Print_Titles', Ref: duplicate },
    ] };
    const file = new File([write(workbook, { bookType: 'xlsx', type: 'buffer' })], 'Regions.xlsx');
    const book = await openSheetPreview(file);
    const { printLayout } = await book.previewWindow(1, { row: 0, column: 0, rows: 3, columns: 2, includePrintLayout: true });
    return { book, printLayout };
  }
  for (const duplicate of [ref + '$2:$2,' + ref + '$A:$A', 'Draft!$1:$1,' + ref + '$A:$A']) {
    const { printLayout } = await preview(duplicate);
    assert.deepEqual(printLayout.issues, ['titles']);
    assert.deepEqual(printLayout.titles, {});
  }
  const { book, printLayout } = await preview(ref + '$1:$1,' + ref + '$A:$A');
  assert.equal(book.sheets[0].hidden, true);
  assert.deepEqual(printLayout.issues, []);
  const sections = savedWorksheetSlideSections(printLayout.areas, printLayout);
  const snapshots = await book.previewPrintRanges(1, sections.map(({ grid }) => grid));
  const plan = await planSavedWorksheetSlides(sections, snapshots, name, AbortSignal.timeout(5000));
  const slide = plan.slideAt(0);
  assert.equal(slide.range, 'B2:B3');
  assert.equal(slide.repeatedRows, '1');
  assert.equal(slide.repeatedColumns, 'A');
  assert.deepEqual(slide.table.preview.cells, values);
});

test('limits full-axis worksheet print areas to the same used extent in short and expanded Excel notation', () => {
  const used = { top: 0, bottom: 5, left: 0, right: 4 };
  const layout = (areas) => worksheetPrintLayout('Sheet', { areas }, { rows: [], columns: [] });
  const expanded = layout('Sheet!$B$1:$D$1048576,Sheet!$A$2:$XFD$4');
  const short = layout('Sheet!$B:$D,Sheet!$2:$4');
  const areas = worksheetPrintAreas(expanded, used);
  assert.deepEqual(areas, worksheetPrintAreas(short, used));
  assert.deepEqual(areas, [{ top: 0, bottom: 5, left: 1, right: 3 }, { top: 1, bottom: 3, left: 0, right: 4 }]);
  assert.equal(savedWorksheetSlideGrids(savedWorksheetSlideSections(areas, expanded)).length, 2);
  const legacy = worksheetPrintLayout('Sheet', { areas: 'Sheet!$B$1:$D$65536,Sheet!$A$2:$IV$4' },
    { rows: [], columns: [] }, 65536, 256);
  assert.deepEqual(worksheetPrintAreas(legacy, used), areas);
  const bounded = layout('Sheet!$B$1:$D$65536,Sheet!$A$2:$IV$4');
  assert.deepEqual(worksheetPrintAreas(bounded, used), [
    { top: 0, bottom: 65535, left: 1, right: 3 }, { top: 1, bottom: 3, left: 0, right: 255 },
  ]);
  const partial = layout('Sheet!$A$1:$H$10,Sheet!$B$2:$D$1048576');
  const fixed = worksheetPrintAreas(partial, used);
  assert.deepEqual(fixed, [{ top: 0, bottom: 9, left: 0, right: 7 }, { top: 1, bottom: 1048575, left: 1, right: 3 }]);
  assert.throws(() => savedWorksheetSlideGrids(savedWorksheetSlideSections(fixed, partial)), /1\.5 million/);
});

test('keeps a saved print section exact with external titles and combined or partial break spans', async () => {
  const area = { top: 5, bottom: 10, left: 3, right: 8 };
  const layout = { titles: { rows: { first: 1, last: 2 }, columns: { first: 4, last: 4 } }, breaks: {
    rows: [{ position: 6, first: 6, last: 8 }, { position: 6, first: 3, last: 5 }, { position: 7, first: 3, last: 4 }],
    columns: [{ position: 4, first: 5, last: 10 }, { position: 6, first: 5, last: 10 }],
  } };
  const sections = savedWorksheetSlideSections([area], layout);
  assert.deepEqual(sections[0], { area, grid: {
    rows: [{ first: 1, last: 2 }, { first: 5, last: 10 }], columns: [{ first: 4, last: 4 }, { first: 3, last: 3 }, { first: 5, last: 8 }],
  }, repeatRows: 2, repeatColumns: 1, rowBreaks: [3], columnBreaks: [3], omitted: true });
  const { rows, columns } = sections[0].grid;
  const cells = Array.from({ length: printGridSize(rows) }, (_, r) => Array.from({ length: printGridSize(columns) },
    (_, c) => `${printGridPosition(rows, r)}-${printGridPosition(columns, c)}`));
  const plan = await planSavedWorksheetSlides(sections, [{ cells }], 'Source', new AbortController().signal);
  assert.equal(plan.count, 4);
  assert.equal(plan.omitted, true);
  assert.deepEqual([0, 1, 2, 3].map(plan.rangeAt), ['D6:F6', 'G6:I6', 'D7:F11', 'G7:I11']);
  assert.equal(plan.slideAt(0).repeatedRows, '2–3');
  assert.equal(plan.slideAt(0).repeatedColumns, 'E');
  assert.deepEqual(plan.slideAt(0).table.preview.cells.at(-1), ['5-4', '5-3', '5-5']);
  assert.equal(plan.slideAt(3).manualRow, 7);
  assert.equal(plan.slideAt(3).manualColumn, 'G');
});

test('preserves swimlane identity, nested selections and cross-lane ports across editing and round trips', async () => {
  const template = diagramTemplates.find(({ id }) => id === 'swimlanes');
  const start = buildTemplate(template, 'en');
  const [pool, first, second] = start;
  const members = new Set([first.id, second.id]);
  const poolOnly = new Set([pool.id]);
  const grouped = groupSelection(start, members);
  assert.equal(grouped[1].groupIds[0], grouped[2].groupIds[0]);
  assert.strictEqual(groupSelection(start, new Set([first.id, start[3].id])), start);
  assert.strictEqual(groupSelection(start, new Set([pool.id, first.id])), start);
  assert.equal(shapeMap(start).has(pool.id), false);

  const translated = translateSelection(grouped, poolOnly, 50, 95);
  assert.equal(translated[0].x, pool.x + 50);
  assert.equal(translated[1].y, first.y + 95);
  assert.equal(translated[2].x, second.x + 50);
  const handoff = start.find(({ from, to }) => from?.port?.id === second.id && to?.port?.id === start[3].id);
  assert.deepEqual(translated.find(({ id }) => id === handoff.id).to.port, handoff.to.port);

  const [requester, finance] = pool.lanePool.lanes;
  const reordered = reshapeSwimlanePool(grouped, pool, { ...pool,
    lanePool: { direction: 'rows', lanes: [finance, requester] } });
  const row = swimlaneLayout(reordered[0]).lanes[1].content;
  assert.equal(reordered[1].lane.id, requester.id);
  assert.equal(reordered[2].x - reordered[1].x, second.x - first.x);
  assert.ok(laneContains(row, [reordered[1].x, reordered[1].y]));

  const columns = reshapeSwimlanePool(reordered, reordered[0], { ...reordered[0],
    lanePool: { direction: 'columns', lanes: [finance, requester] } });
  const column = swimlaneLayout(columns[0]).lanes[1].content;
  for (const item of columns.slice(1, 3)) {
    assert.ok(laneContains(column, laneCenter(item)));
    assert.ok(item.x + item.width <= column.x + column.width);
  }
  assert.equal(columns[2].x - columns[1].x, second.x - first.x);

  const other = { pool: pool.id, id: finance.id };
  const placed = placeSelectionInLane(grouped, new Set([first.id]), other);
  assert.deepEqual(placed[1].lane, other);
  assert.deepEqual(placed[2].lane, other);
  const returned = refreshSwimlaneMembership(translateSelection(placed, members, 0, -144), members);
  assert.equal(returned[1].lane.id, requester.id);
  assert.deepEqual(parseDiagram(await diagramFile({ objects: returned }).text()).objects[1].lane, first.lane);
  const clone = cloneDiagramItems(grouped, grouped, 30, 45);
  const clonePool = clone.copies.find((item) => item.lanePool);
  assert.equal(clone.copies.find((item) => item.label === first.label).lane.pool, clonePool.id);
  assert.equal(cloneDiagramItems([first], grouped, 30, 45).copies[0].lane, undefined);

  const remaining = reshapeSwimlanePool(start, pool, { ...pool, lanePool: { direction: 'rows', lanes: [finance] } });
  assert.equal(remaining[0].lanePool.lanes.length, 1);
  assert.equal(remaining[1].lane, undefined);
  assert.equal(remaining[1].id, first.id);
  const detached = removeItems(start, poolOnly);
  assert.equal(detached.filter((item) => item.lane).length, 0);
  assert.equal(detached.filter(({ kind }) => kind === 'edge').length, 3);
});

test('validates structural swimlanes and keeps legacy swimlane glyphs ordinary', async () => {
  const [pool, ...members] = buildTemplate(diagramTemplates.find(({ id }) => id === 'swimlanes'), 'en');
  const json = async (objects, layers) => diagramFile({ objects, layers }).text();
  const legacy = box(90, 42, 32, 'swimlane', 'Old annotation');
  assert.equal(shapeMap(parseDiagram(await json([legacy])).objects).get(legacy.id).lanePool, undefined);
  const broken = await json([pool, { ...members[0], lane: { pool: pool.id, id: 990 } }]);
  assert.throws(() => parseDiagram(broken), /missing or off-layer swimlane/);
  const offLayer = await json([pool, putOnLayer(members[0], 1)], [{ id: 0, name: null }, { id: 1, name: 'Review' }]);
  assert.throws(() => parseDiagram(offLayer), /missing or off-layer swimlane/);
  const invalid = await json([{ ...pool, lanePool: { ...pool.lanePool, lanes: [pool.lanePool.lanes[0], pool.lanePool.lanes[0]] } }]);
  assert.throws(() => parseDiagram(invalid), /swimlane name or identity/);
  const layout = arrangeFlow([pool, ...members], 'horizontal');
  assert.ok(layout);
  const slots = swimlaneLayout(pool).lanes;
  for (const item of layout.filter(({ lane }) => lane)) {
    assert.ok(laneContains(slots.find(({ id }) => id === item.lane.id).content, laneCenter(item)));
  }
  const crossing = layout.find(({ from }) => from?.port?.id === members[1].id);
  assert.equal(crossing.to.port.id, members[2].id);
});

test('grows one swimlane by the requested extent and keeps its neighbors and attached steps', async () => {
  const pool = makeSwimlanePool(boxItem(100, 'shape', 'swimlane', { x: 120, y: 120, width: 570, height: 392 }, diagramDefaults, 'Review'),
    ['Intake', 'Review', 'Closure']);
  const before = swimlaneLayout(pool).lanes;
  const a = { ...box(11, 270, 292), lane: { pool: pool.id, id: 2 } };
  const b = { ...box(12, 440, 412), lane: { pool: pool.id, id: 3 } };
  const edge = { ...edgeItem(13, [[390, 330], [440, 450]], diagramDefaults, [], 0, true),
    from: throughPort(a, 'right'), to: throughPort(b, 'left') };
  const items = [pool, a, b, edge];
  assert.deepEqual(before.map(({ span }) => span), [120, 120, 120]);
  const grown = resizeSwimlaneBand(pool, 'lanes', 2, 190, swimlaneBandMinimum(items, pool, 'lanes', 2));
  const result = reshapeSwimlanePool(items, pool, grown);
  const slots = swimlaneLayout(result[0]).lanes;
  assert.deepEqual(slots.map(({ span }) => Math.round(span)), [120, 190, 120]);
  assert.equal(result[0].height - pool.height, 70);
  assert.equal(result[1].y, a.y);
  assert.equal(result[2].y - b.y, 70);
  assert.deepEqual(result[3].to.port, edge.to.port);
  const saved = parseDiagram(await diagramFile({ objects: result }).text()).objects;
  assert.deepEqual(swimlaneLayout(saved[0]).lanes, slots);
  const reduced = resizeSwimlaneBand(grown, 'lanes', 2, 12, swimlaneBandMinimum(result, grown, 'lanes', 2));
  assert.equal(Math.round(swimlaneLayout(reduced).lanes[1].span), 98);
});

test('splits swimlane phases in a clear gap, shifts phase members and preserves native ports', async () => {
  const template = diagramTemplates.find(({ id }) => id === 'swimlanes');
  const start = buildTemplate(template, 'en');
  const [pool, ...members] = start;
  const phases = [{ id: 1, name: 'Submission' }, { id: 2, name: '付款' }];
  const boxes = members.filter(({ kind }) => kind === 'shape').map((item) => laneMemberBounds([item]));
  const proposed = splitSwimlanePhases(sizeSwimlanePool({ ...pool, lanePool: { ...pool.lanePool, phases } }), boxes);
  const added = reshapeSwimlanePool(start, pool, proposed);
  const [a, b] = swimlaneLayout(added[0]).phases;
  assert.equal(a.content.x + a.span, b.content.x);
  assert.ok(boxes.every((box) => b.content.x < box.x || b.content.x > box.x + box.width));
  const payment = added.find(({ label }) => label === 'Record payment');
  assert.ok(laneContains(b.content, laneCenter(payment)));
  const revised = resizeSwimlaneBand(added[0], 'phases', a.id, a.span + 78);
  const result = reshapeSwimlanePool(added, added[0], revised);
  const moved = result.find(({ id }) => id === payment.id);
  assert.equal(Math.round(moved.x - payment.x), 78);
  assert.equal(moved.y, payment.y);
  assert.deepEqual(moved.lane, payment.lane);
  assert.deepEqual(result.filter(({ kind }) => kind === 'edge'), added.filter(({ kind }) => kind === 'edge'));
  assert.equal(Math.round(swimlaneLayout(revised).phases[1].span), Math.round(b.span));
  const rail = figureScene(result, measure).find(({ id }) => id === pool.id).lanePool.phases[1].divider;
  assert.deepEqual(rail.map(([x]) => Math.round(x)), Array(2).fill(Math.round(b.content.x + 78)));
  assert.ok(rail[1][1] > rail[0][1]);

  const reversed = { ...revised, lanePool: { ...revised.lanePool, phases: revised.lanePool.phases.slice().reverse() } };
  const reordered = reshapeSwimlanePool(result, revised, reversed);
  const layout = swimlaneLayout(reordered[0]);
  assert.equal(layout.phases[0].id, b.id);
  assert.ok(laneContains(layout.phases[0].content, laneCenter(reordered.find(({ id }) => id === payment.id))));
  const vertical = reshapeSwimlanePool(reordered, reordered[0], { ...reordered[0],
    lanePool: { ...reordered[0].lanePool, direction: 'columns' } });
  const columns = swimlaneLayout(vertical[0]);
  for (const object of vertical.filter(({ lane }) => lane)) {
    const row = columns.lanes.find(({ id }) => id === object.lane.id);
    assert.ok(columns.phases.some((phase) => laneContains(swimlaneCell(row, phase), laneCenter(object))));
  }
  const restored = parseDiagram(await diagramFile({ objects: vertical }).text()).objects;
  assert.deepEqual(restored[0].lanePool, vertical[0].lanePool);
  const invalid = await diagramFile({ objects: [{ ...vertical[0], lanePool: { ...vertical[0].lanePool,
    phases: [{ id: 1, name: 'Submission', weight: -5 }] } }] }).text();
  assert.throws(() => parseDiagram(invalid), /invalid swimlane phase/i);
  const merged = reshapeSwimlanePool(result, revised, { ...revised, lanePool: { ...revised.lanePool, phases: [phases[1]] } });
  for (const item of result.filter(({ lane }) => lane)) {
    const kept = merged.find(({ id }) => id === item.id);
    assert.equal(kept.x, item.x);
    assert.equal(kept.y, item.y);
  }
  const plain = reshapeSwimlanePool(result, revised, { ...revised, lanePool: { ...revised.lanePool, phases: [] } });
  assert.deepEqual(plain.filter(({ lane }) => lane).map(({ lane }) => lane), result.filter(({ lane }) => lane).map(({ lane }) => lane));
});

test('generates editable roles, stages, labelled branches and rework from worksheet IDs', async () => {
  const mapping = suggestWorkflowColumns(['Step ID', 'Description', 'Next Step ID', 'Function', 'Phase', 'Connector Label', 'Shape Type'], 2);
  const columns = workflowColumns(mapping);
  const values = [
    ['0010', 'Receive request', '0020', 'Requester', 'Submission', '', 'Start'],
    ['0020', 'Review expense', '0030,0040', 'Finance', 'Review', 'Approved,Return', 'Decision'],
    ['0030', 'Pay approved claim', '', 'Finance', 'Payment', '', 'Process'],
    ['0040', 'Return to requester', '0010', 'Requester', 'Review', 'Rework', ''],
  ];
  const data = { rows: values.map((values, index) => ({ row: 24 + index * 2, values })), overflow: false };
  const result = planWorksheetFlow(data, columns, mapping, { title: 'Expense' });
  assert.deepEqual(result.counts, { steps: 4, edges: 4, roles: 2, phases: 3 });
  const [pool, ...items] = parseDiagram(await diagramFile({ objects: result.items }).text()).objects;
  const { lanes, phases } = swimlaneLayout(pool);
  assert.deepEqual(lanes.map(({ name }) => name), ['Requester', 'Finance']);
  assert.deepEqual(phases.map(({ name }) => name), ['Submission', 'Review', 'Payment']);
  const nodes = items.filter(({ kind }) => kind === 'shape');
  for (const [key, label, , role, phase] of values) {
    const step = nodes.find((item) => item.label === label);
    assert.ok(step, key);
    const expectedLane = lanes.find(({ name }) => name === role);
    assert.equal(step.lane.id, expectedLane.id);
    assert.ok(laneContains(swimlaneCell(expectedLane, phases.find(({ name }) => name === phase)), laneCenter(step)));
  }
  const review = nodes.find(({ label }) => label === 'Review expense');
  assert.equal(review.shape, 'diamond');
  const edges = items.filter(({ kind }) => kind === 'edge');
  assert.ok(edges.filter(({ label }) => label).every(({ labelBackground }) => labelBackground === '#ffffff'));
  const scene = figureScene([pool, ...items], measure);
  assert.equal(scene.filter(({ paths }) => paths.some(({ labelBackdrop }) => labelBackdrop)).length, 3);
  assert.deepEqual(edges.map(({ from, to, label }) =>
    [nodes.find(({ id }) => from.port.id === id).label, nodes.find(({ id }) => to.port.id === id).label, label]), [
    ['Receive request', 'Review expense', ''],
    ['Review expense', 'Pay approved claim', 'Approved'],
    ['Review expense', 'Return to requester', 'Return'],
    ['Return to requester', 'Receive request', 'Rework'],
  ]);
});

test('retains worksheet IDs on refresh when long headings share a clipped prefix', () => {
  const prefix = 'a'.repeat(159);
  const headers = [prefix + '😀 Label', prefix, 'Title'];
  const mapping = { ...suggestWorkflowColumns(headers), id: 0 };
  const range = { top: 0, bottom: 1, left: 0, right: 2 };
  const saved = worksheetSource({ totalRows: 2 }, { name: prefix + 'q\u0307' }, range, headers, mapping);
  assert.deepEqual(suggestWorkflowColumns(headers, 0, saved.columns), mapping);
  assert.equal(saved.sheet, prefix);
  assert.equal(saved.columns.id.heading, prefix);
  assert.equal(saved.columns.id.continuation, '😀 Label');
  const legacy = { ...saved.columns, id: { at: 0, heading: headers[0].slice(0, 160) } };
  assert.deepEqual(suggestWorkflowColumns(headers, 0, legacy), mapping);
  assert.equal(suggestWorkflowColumns(['Other', headers[0], 'Title'], 0, saved.columns).id, 1);
});

test('follows the selected heading across a real column swap after reopening the source', () => {
  const prefix = 'a'.repeat(159);
  for (const [short, long] of [[prefix, prefix + '😀 Label'], ['ID', 'ID' + ' '.repeat(158) + 'note'],
    [prefix + ' A', prefix + ' B'], [prefix + ' North', prefix + ' South']]) {
    const headers = [short, long, 'Title'];
    for (const id of [0, 1]) {
      const range = { top: 0, bottom: 1, left: 0, right: 2 };
      const source = worksheetSource({ totalRows: 2 }, { name: 'Steps' }, range, headers, { ...suggestWorkflowColumns(headers), id });
      const item = { kind: 'shape', worksheet: { source, id: 'b'.repeat(32), key: 'A', label: 'Receive', shape: 'rounded', role: '', phase: '' } };
      const { worksheet } = readWorksheetOrigin(item, () => true, () => true);
      const { columns } = worksheet.source;
      source.columns.id.continuation = 'x'.repeat(513 - source.columns.id.heading.length);
      assert.throws(() => readWorksheetOrigin(item, () => true, () => true), /Invalid worksheet/);
      assert.equal(suggestWorkflowColumns(headers, 0, columns).id, id);
      assert.equal(suggestWorkflowColumns([long, short, 'Title'], 0, columns).id, 1 - id);
    }
  }
});

test('distinguishes canonically equivalent series names without changing their spelling', () => {
  const first = measurementTrace({ id: 1, address: 'B', header: 'Café' });
  const next = measurementTrace({ id: 2, address: 'C', header: 'Cafe\u0301' }, [first]);
  assert.equal(next.name, 'C · Cafe\u0301');
  assert.equal(measurementTrace({ id: 3, address: 'D', header: 'café' }, [first]).name, 'café');
});

function worksheetFixture(values, identity = 'a'.repeat(32)) {
  const headers = ['Step ID', 'Title', 'Next', 'Role', 'Phase', 'Connector Label', 'Shape'];
  const mapping = suggestWorkflowColumns(headers);
  const columns = workflowColumns(mapping);
  const range = { top: 0, bottom: values.length, left: 0, right: headers.length - 1 };
  const source = worksheetSource({ totalRows: values.length + 1 }, { name: 'Expense approval' }, range, headers, mapping);
  const { items, issues } = planWorksheetFlow({ rows: values.map((values, index) => ({ row: index + 1, values })) }, columns, mapping,
    { title: 'Expense approval', identity: { id: identity, source } });
  assert.equal(issues, undefined, JSON.stringify(issues));
  return items;
}

test('updates worksheet identities and links while protecting manual edits, unrelated items and portable provenance', async () => {
  const identity = 'a'.repeat(32);
  const original = worksheetFixture([
    ['0010', 'Receive request', '0020', 'Requester', 'Submission', '', 'Start'],
    ['0020', 'Review expense', '0030,0040', 'Finance', 'Review', 'Approved,Return', 'Decision'],
    ['0030', 'Pay approved claim', '', 'Finance', 'Payment', '', 'Process'],
    ['0040', 'Return to requester', '0010', 'Requester', 'Review', 'Rework', ''],
    ['0060', 'Old confirmation', '', 'Requester', 'Payment', '', ''],
  ]);
  const updated = worksheetFixture([
    ['0010', 'Receive request', '0020', 'Requester', 'Submission', '', 'Start'],
    ['0020', 'Review updated', '0040', 'Finance', 'Review', 'Return', 'Decision'],
    ['0030', 'Pay approved claim', '0010', 'Finance', 'Payment', 'Receipt', 'Process'],
    ['0040', 'Request more information', '0010', 'Requester', 'Review', 'Rework', ''],
    ['0050', 'Archive', '0030', 'Finance', 'Payment', 'Retrieve', ''],
  ]);
  const review = original.find(({ worksheet }) => worksheet.key === '0020');
  const returnStep = original.find(({ worksheet }) => worksheet.key === '0040');
  const [pool] = original;
  const note = boxItem(50, 'text', 'text', { x: 32, y: 430, width: 140, height: 42 }, diagramDefaults, 'Internal note');
  const locallyEdited = original.map((item) => item === review ? { ...item, x: item.x - 13, color: '#b04048', fill: '#ffd692' } :
    item === returnStep ? { ...item, label: 'Call the requester' } : item);
  const unrelated = cloneDiagramItems(original, [...locallyEdited, note], 0, 600).copies;
  assert.ok(unrelated.every((item) => item.worksheet === undefined));
  const board = [...locallyEdited, ...unrelated, note];
  const result = planWorksheetRefresh(board, defaultDiagramLayers, identity, updated);
  assert.equal(result.issues, undefined, JSON.stringify(result.issues));
  const reopened = parseDiagram(await diagramFile({ objects: result.objects }).text()).objects;
  assert.equal(reopened.find(({ id }) => id === note.id).label, note.label);
  assert.ok(unrelated.every((item) => reopened.find(({ id }) => id === item.id).worksheet === undefined));
  const actualPool = reopened.find(({ id }) => id === pool.id);
  assert.equal(actualPool.x, pool.x);
  assert.deepEqual(swimlaneLayout(actualPool).phases.slice(0, 2).map(({ span }) => span), swimlaneLayout(pool).phases.slice(0, 2).map(({ span }) => span));
  const actualReview = reopened.find(({ id }) => id === review.id);
  assert.equal(actualReview.label, 'Review updated');
  assert.equal(actualReview.x, review.x - 13);
  assert.equal(actualReview.y, review.y);
  assert.equal(actualReview.color, '#b04048');
  assert.equal(actualReview.fill, '#ffd692');
  assert.equal(reopened.find(({ id }) => id === returnStep.id).label, 'Call the requester');
  assert.equal(result.moved, 0);
  assert.deepEqual(result.changes.filter(({ action }) => action === 'kept').map(({ key }) => key), ['0040']);
  assert.deepEqual(result.changes.filter(({ action }) => action === 'removed').map(({ key }) => key), ['0060', '0020 → 0030']);
  assert.equal(reopened.filter(({ worksheet }) => worksheet?.from).length, 5);
  const steps = new Map(reopened.filter(({ worksheet }) => worksheet?.key).map(({ id, worksheet }) => [id, worksheet.key]));
  assert.deepEqual(reopened.filter(({ worksheet }) => worksheet?.from)
    .map(({ from, to }) => steps.get(from.port.id) + ' → ' + steps.get(to.port.id)).sort(),
    ['0010 → 0020', '0020 → 0040', '0030 → 0010', '0040 → 0010', '0050 → 0030']);
  const visible = figureScene(reopened, measure);
  const retrieve = reopened.find((item) => item.worksheet?.from === '0050');
  assert.deepEqual(visible.find(({ id }) => id === retrieve.id).labels.map(({ value }) => value), ['Retrieve']);
  const captions = visible.filter(({ id, kind }) => kind === 'edge' && reopened.find((item) => item.id === id).worksheet)
    .flatMap(({ labels }) => labels.map(({ x, y, width, fontSize }) => ({ left: x - width / 2, right: x + width / 2, top: y - fontSize, bottom: y + fontSize * .3 })));
  for (const [index, box] of captions.entries()) {
    assert.ok(captions.slice(0, index).every((other) =>
      box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom));
  }
  assert.equal(worksheetScope(reopened, identity).source.sheet, 'Expense approval');
  assert.equal(planWorksheetRefresh(reopened, defaultDiagramLayers, identity, updated).changed, false);
  assert.equal(planWorksheetRefresh(board, [{ id: 0, name: null, locked: true }], identity, updated).issues[0].code, 'lockedSource');
  const wrong = worksheetFixture([['9999', 'Unrelated import', '', 'Finance', 'Review', '', 'Process']]);
  assert.equal(planWorksheetRefresh(board, defaultDiagramLayers, identity, wrong).issues[0].code, 'noMatchingIds');
});

test('refreshes a new worksheet band and preserves a renamed existing lane and manual connections', async () => {
  const identity = 'a'.repeat(32);
  const initial = worksheetFixture([
    ['0010', 'Receive request', '0020', 'Requester', 'Submission', '', 'Start'],
    ['0020', 'Verify expense', '', 'Finance', 'Review', '', 'Process'],
    ['0030', 'Legacy annex', '', 'Finance', 'Review', '', 'Process'],
  ]);
  const [pool] = initial;
  const annex = initial.find(({ worksheet }) => worksheet.key === '0030');
  const note = boxItem(60, 'shape', 'rounded', { x: 32, y: 460, width: 140, height: 48 }, diagramDefaults, 'Policy');
  const hand = { ...edgeItem(61, [[100, 100], [200, 200]], diagramDefaults, [], 0, true),
    from: throughPort(annex, 'bottom'), to: throughPort(note, 'top'), label: 'Manual reference' };
  const named = { ...pool, lanePool: { ...pool.lanePool, lanes: pool.lanePool.lanes.map((lane) =>
    lane.id === 1 ? { ...lane, name: 'Request desk' } : lane) } };
  const before = [named, ...initial.slice(1), note, hand];
  const next = worksheetFixture([
    ['0010', 'Receive request', '0020', 'Requester', 'Submission', '', 'Start'],
    ['0020', 'Verify expense', '0040', 'Archive', 'Closure', 'Filed', 'Process'],
    ['0040', 'File receipt', '', 'Archive', 'Closure', '', 'Process'],
  ]);
  const result = planWorksheetRefresh(before, defaultDiagramLayers, identity, next);
  assert.equal(result.issues, undefined, JSON.stringify(result.issues));
  const objects = parseDiagram(await diagramFile({ objects: result.objects }).text()).objects;
  const final = objects.find(({ id }) => id === pool.id);
  const { lanes, phases } = swimlaneLayout(final);
  assert.deepEqual(lanes.map(({ name }) => name), ['Request desk', 'Finance', 'Archive']);
  assert.deepEqual(phases.map(({ name }) => name), ['Submission', 'Review', 'Closure']);
  const old = before.find(({ worksheet }) => worksheet?.key === '0010');
  const same = objects.find(({ id }) => id === old.id);
  assert.deepEqual([same.x, same.y, same.lane.id], [old.x, old.y, old.lane.id]);
  const current = objects.find(({ worksheet }) => worksheet?.key === '0020');
  assert.equal(current.lane.id, lanes[2].id);
  assert.ok(laneContains(swimlaneCell(lanes[2], phases[2]), laneCenter(current)));
  assert.equal(objects.find(({ id }) => id === annex.id).worksheet, undefined);
  assert.equal(objects.find(({ id }) => id === hand.id).from.port.id, annex.id);
  assert.equal(result.changes.find(({ key }) => key === '0030').action, 'kept');
});

test('reports exact workflow cells and handles ID-free and capacity-limited worksheet plans', () => {
  const mapping = suggestWorkflowColumns(['编号', '步骤名称', '下一步', '条件'], 3);
  const columns = workflowColumns(mapping);
  const row = (row, values) => ({ row, values });
  const duplicates = planWorksheetFlow({ rows: [row(2, ['01', 'A', '02']), row(45, ['01', 'B', ''])] }, columns, mapping);
  assert.deepEqual(duplicates.issues, [{ code: 'duplicateId', row: 45, column: 3, value: '01' }]);
  const missing = planWorksheetFlow({ rows: [row(3, ['001', 'A', '1'])] }, columns, mapping);
  assert.deepEqual(missing.issues, [{ code: 'missingTarget', row: 3, column: 5, value: '1' }]);
  assert.equal(workflowRowLimit(maxDiagramObjects), 512);
  assert.equal(workflowRowLimit(4), 5);
  assert.equal(workflowRowLimit(0), 1);
  assert.deepEqual(planWorksheetFlow({ rows: [], overflow: true }, columns, mapping).issues, [{ code: 'capacity' }]);
  const names = suggestWorkflowColumns(['步骤名称']);
  const linear = planWorksheetFlow({ rows: [row(3, ['收单']), row(9, []), row(12, ['归档'])] }, [0], names);
  assert.deepEqual(linear.counts, { steps: 2, edges: 1, roles: 0, phases: 0 });
  assert.equal(linear.items.find(({ kind }) => kind === 'edge').to.port.id, 3);
  const tooMany = planWorksheetFlow({ rows: [row(3, ['A']), row(12, ['B'])] }, [0], names, { available: 2 });
  assert.deepEqual(tooMany.issues, [{ code: 'capacity' }]);
});

test('keeps Mermaid return loops, labels and native port attachments through drawing moves', async () => {
  const source = [
    'flowchart LR', 'IN["收件"] --> CHECK{"Approved?"}', 'CHECK -->|Yes| DONE["付款"]',
    'CHECK -.->|Return| EDIT["补材料"]', 'EDIT ==>|Recheck| IN',
  ].join('\n');
  const plan = planMermaidFlow(source);
  assert.equal(plan.issue, undefined);
  assert.deepEqual([plan.nodeCount, plan.edgeCount, plan.groupCount], [4, 4, 0]);
  const reopened = parseDiagram(await diagramFile(plan).text()).objects;
  const nodes = shapeMap(reopened);
  const edges = reopened.filter(({ kind }) => kind === 'edge');
  assert.deepEqual(edges.map(({ from, to, label, weight, strokeStyle }) => (
    [nodes.get(from.port.id).label, nodes.get(to.port.id).label, label, weight, strokeStyle]
  )), [
    ['收件', 'Approved?', '', 2, 'solid'], ['Approved?', '付款', 'Yes', 2, 'solid'],
    ['Approved?', '补材料', 'Return', 2, 'dash'], ['补材料', '收件', 'Recheck', 4, 'solid'],
  ]);
  const decision = [...nodes.values()].find(({ label }) => label === 'Approved?');
  assert.equal(decision.shape, 'diamond');
  const shifted = translateSelection(reopened, new Set([decision.id]), 11, 53);
  const outgoing = edges[1];
  const before = edgePath(outgoing, nodes)[0];
  assert.deepEqual(edgePath(outgoing, shapeMap(shifted))[0].map((point) => Math.round(point)), [Math.round(before[0]) + 11, Math.round(before[1]) + 53]);
  const movedNodes = shapeMap(translateSelection(reopened, new Set([decision.id]), 12, 24));
  const { x, y, width, height } = movedNodes.get(decision.id);
  const clearOfDecision = { left: x - 4, top: y - 4, right: x + width + 4, bottom: y + height + 4 };
  const path = edgePath(edges[3], movedNodes);
  assert.ok(path.slice(1).every((point, index) => !segmentCrossesBox(path[index], point, clearOfDecision)));
});

test('Mermaid inline labels keep entity semicolons without joining statements or hex colors', async () => {
  for (const [parse, source] of [
    [planMermaidFlow, 'flowchart LR\nA -- R #amp; D #35;1 --> B; B -- costs #59; fees --> C'],
    [planMermaidEr, 'erDiagram\nA ||--o{ B : R #amp; D #35;1; B ||--o{ C : costs #59; fees'],
  ]) {
    const plan = parse(source + '\nstyle A fill:#123; style B fill:#123456;');
    assert.equal(plan.issue, undefined);
    const { objects } = parseDiagram(await diagramFile(plan).text());
    assert.deepEqual(objects.filter(item => item.kind === 'edge').map(item => item.label), ['R & D #1', 'costs ; fees']);
    assert.equal(objects.find(item => item.label === 'A').fill, '#112233');
    assert.equal(objects.find(item => item.label === 'B').fill, '#123456');
  }
});

test('imports fenced Mermaid with nested direction, styled nodes and connector variants', async () => {
  const source = ['# Design', '\x60\x60\x60mermaid', '---', 'title: Revue des données', '---',
    'flowchart RL', 'subgraph batch ["审核"]', 'direction TB',
    'A@{ shape: dbl-circ, label: "Receive" }:::ready --> B[/Format/]', 'subgraph wrap [Check geometry]', 'direction LR',
    'C[\\Clean\\] o--o D[\\Verify/]', 'end', 'B -. retry .-> C', 'end', 'batch --> E>Deliver]',
    'D x--x E', 'C & D ==> E', 'E ~~~ F[Done]', 'classDef ready fill:#edf9fb,stroke:#177e89,stroke-width:3px,font-style:italic',
    'linkStyle 2 stroke:#435896,stroke-dasharray:1 4', 'click E "https://example.com" "details"',
    '\x60\x60\x60'].join('\n');
  assert.ok(isMermaidText(source));
  const plan = planMermaidFlow(source);
  assert.equal(plan.issue, undefined);
  const objects = parseDiagram(await diagramFile(plan).text()).objects;
  const item = (label) => objects.find((item) => item.label === label);
  assert.deepEqual([plan.nodeCount, plan.edgeCount, plan.groupCount], [6, 7, 2]);
  assert.deepEqual(plan.notes, [{ code: 'action', line: 22 }]);
  assert.equal(item('Revue des données').kind, 'text');
  assert.equal(item('Receive').shape, 'double-circle');
  assert.equal(item('Receive').width, item('Receive').height);
  assert.equal(item('Receive').italic, true);
  assert.equal(item('Receive').fill, '#edf9fb');
  assert.equal(item('Receive').weight, 3);
  assert.ok(item('Receive').y < item('Format').y);
  assert.ok(item('Clean').x < item('Verify').x);
  assert.ok(item('Deliver').x < item('审核').x);
  assert.deepEqual(item('Clean').groupIds, item('Verify').groupIds);
  assert.equal(item('Verify').groupIds.length, 2);
  assert.equal(item('Verify').shape, 'trapezoid-inverted');
  assert.equal(item('Deliver').shape, 'asymmetric');
  assert.equal(item('retry').strokeStyle, 'dot');
  assert.ok(objects.some(({ startMarker, endMarker }) => startMarker === 'circle' && endMarker === 'circle'));
  assert.ok(objects.some(({ startMarker, endMarker }) => startMarker === 'cross' && endMarker === 'cross'));
  assert.ok(objects.some(({ weight, kind }) => kind === 'edge' && weight === 4));
  assert.ok(objects.filter(({ kind }) => kind === 'edge').every(({ from, to }) => from.port && to.port));
});

test('reports the actual Mermaid source line and leaves steps and unsupported types distinct', () => {
  assert.ok(!isMermaidText('Read input\nGraph data\nDeliver'));
  assert.ok(isMermaidText('flowchart sideways'));
  assert.deepEqual(planMermaidFlow('flowchart sideways').issue, { code: 'header', line: 1, detail: undefined });
  assert.deepEqual(planMermaidFlow('sequenceDiagram\nAlice->>Bob: hello').issue, { code: 'type', line: 1, detail: undefined });
  assert.deepEqual(planMermaidFlow('%% source\r\nflowchart BT\r\nA[broken').issue, { code: 'unclosed', line: 3, detail: undefined });
  assert.deepEqual(planMermaidFlow('graph TD; A --> B;', 2).issue, {
    code: 'capacity', line: 1, detail: { current: maxDiagramObjects - 2, limit: maxDiagramObjects, count: 3 },
  });
  const source = ['flowchart BT', 'A[Start] --> B[Finish]', 'B --> B'].join('\n');
  const plan = planMermaidFlow(source);
  assert.equal(plan.issue, undefined);
  const [start, finish, , loop] = plan.objects;
  assert.ok(start.y > finish.y);
  assert.ok(edgePath(loop, shapeMap(plan.objects)).length > 2);
  assert.equal(loop.from.port.id, loop.to.port.id);
});

test('imports yEd GraphML node geometry, legacy styles and explicitly attached multi-bend routes', async () => {
  const plan = planGraphmlDrawing(legacyGraphml);
  assert.equal(plan.issue, undefined);
  assert.deepEqual([plan.nodeCount, plan.edgeCount, plan.groupCount], [4, 4, 0]);
  const objects = parseDiagram(await diagramFile(plan).text()).objects;
  const nodes = shapeMap(objects);
  const edges = objects.filter(({ kind }) => kind === 'edge');
  const decision = objects.find(({ label }) => label === 'Approved?');
  assert.deepEqual([decision.shape, decision.x, decision.y, decision.width, decision.height], ['diamond', 280, 130, 146, 62]);
  assert.equal(edges[2].strokeStyle, 'dash');
  assert.equal(edges[3].weight, 4);
  assert.deepEqual(edges[3].waypoints, [[613, 316], [400, 331], [108, 315]]);
  assert.equal(edges[1].from.port.ratio, .25);
  const moving = translateSelection(objects, new Set([edges[3].from.port.id, edges[3].to.port.id]), 20, 13);
  const movedEdge = moving.find(({ id }) => id === edges[3].id);
  assert.deepEqual(movedEdge.waypoints, [[633, 329], [420, 344], [128, 328]]);
  const rendered = edgePath(movedEdge, shapeMap(moving));
  assert.deepEqual(rendered[0], edgePath(edges[3], nodes)[0].map((value, index) => value + [20, 13][index]));

  const xml = graphmlDocument(objects, 'A & B <approval>');
  assert.match(xml, /<data key="title">A &amp; B &lt;approval&gt;<\/data>/);
  const roundTrip = planGraphmlDrawing(xml);
  assert.equal(roundTrip.issue, undefined);
  const next = shapeMap(roundTrip.objects);
  for (const [index, edge] of roundTrip.objects.filter(({ kind }) => kind === 'edge').entries()) {
    assert.deepEqual(edgePath(edge, next), edgePath(edges[index], nodes));
  }
});

test('reads modern yEd shared colors, Unicode label properties, ports and stored bends', () => {
  const plan = planGraphmlDrawing(modernGraphml);
  assert.equal(plan.issue, undefined);
  const [review, pay, edge] = plan.objects;
  assert.deepEqual([review.label, review.x, review.y, review.fill, review.color, review.textColor, review.fontSize, review.italic],
    ['Vérifié？', -42.5, 28, '#afe7dd', '#166558', '#166558', 16, true]);
  assert.equal(pay.label, '付款');
  assert.deepEqual(edge.from.point, [62.5, 48]);
  assert.equal(edge.label, 'Oui');
  assert.equal(edge.weight, 4);
  assert.equal(edge.strokeStyle, 'dash');
  assert.equal(edge.endMarker, 'triangle');
  assert.deepEqual(edgePath(edge, shapeMap(plan.objects)).slice(1, -1), [[140, 48], [185, 140], [240, 64]]);
});

test('reads GraphML named keys independently for nodes and edges in either declaration order', () => {
  for (const scopes of [['node', 'edge'], ['edge', 'node']]) {
    const keys = scopes.map((scope) => `<key id="label" for="${scope}" attr.name="label" attr.type="string"/>`);
    const source = `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
      ${keys.join('\n')}
      <graph edgedefault="directed">
        <node id="a"><data key="label">Gate</data></node>
        <node id="b"><data key="label">Quai</data></node>
        <edge source="a" target="b"><data key="label">Express</data></edge>
      </graph>
    </graphml>`;
    assert.deepEqual(planGraphmlDrawing(source).objects.map((item) => item.label), ['Gate', 'Quai', 'Express']);
  }
});

test('exports undirected GraphML without mixed-edge overrides and keeps real mixed directions', () => {
  const source = `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
    <graph edgedefault="undirected">
      <node id="gate"/><node id="quay"/>
      <edge source="gate" target="quay"/>
      <edge source="gate" target="quay"/>
    </graph>
  </graphml>`;
  const { objects } = planGraphmlDrawing(source);
  const xml = graphmlDocument(objects, 'Parallel routes');
  assert.match(xml, /<graph id="G" edgedefault="undirected">/u);
  assert.doesNotMatch(xml, /<edge [^>]* directed=/u);
  const [gate, quay, first, second] = objects;
  const mixed = graphmlDocument([gate, quay, first, { ...second, arrow: true, endMarker: 'triangle' }], 'Mixed routes');
  assert.match(mixed, /<graph id="G" edgedefault="directed">/u);
  assert.equal(mixed.match(/ directed="false"/gu)?.length, 1);
  assert.deepEqual(planGraphmlDrawing(mixed).objects.slice(2).map((edge) => edge.endMarker), ['none', 'triangle']);
});

test('lays out plain GraphML nested groups and carries current group connections through editable exchange', async () => {
  const plan = planGraphmlDrawing(groupedGraphml);
  assert.equal(plan.issue, undefined);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const rebuilt = planGraphmlDrawing(graphmlDocument(objects, 'Nested files'));
  assert.equal(rebuilt.issue, undefined);
  const [frame, first, second, visible, inside, outside] = rebuilt.objects;
  assert.equal(frame.label, '前处理');
  assert.equal(frame.groupFrame, true);
  assert.deepEqual(first.groupIds, frame.groupIds);
  assert.deepEqual(second.groupIds, frame.groupIds);
  assert.ok(first.x < second.x && second.x < visible.x);
  assert.equal(visible.label, 'Étape');
  assert.equal(inside.endMarker, 'triangle');
  assert.equal(outside.endMarker, 'none');
  assert.equal(outside.from.port.id, second.id);
  assert.equal(outside.to.port.id, visible.id);
  assert.deepEqual(inside.groupIds, frame.groupIds);
});

test('wraps a backed GraphML connector label that would paint underneath an adjacent node', () => {
  const source = `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
    <key id="edge-label" for="edge" attr.name="label" attr.type="string"/>
    <graph edgedefault="directed">
      <node id="intake"/><node id="review"/>
      <edge source="intake" target="review"><data key="edge-label">Approved &amp; sent</data></edge>
    </graph>
  </graphml>`;
  const { objects: [left, right, edge] } = planGraphmlDrawing(source);
  const reverse = { ...edge, from: edge.to, to: edge.from };
  for (const connector of [edge, reverse]) {
    const objects = [left, right, connector];
    const { labels, points } = figureScene(objects, measure).find(({ kind }) => kind === 'edge');
    assert.equal(labels.map(({ value }) => value).join(' '), 'Approved & sent');
    const labelLeft = Math.min(...labels.map(({ x, width }) => x - width / 2)) - 2;
    const labelRight = Math.max(...labels.map(({ x, width }) => x + width / 2)) + 2;
    assert.ok(labelLeft > left.x + left.width && labelRight < right.x, 'The label and its backdrop fit between the nodes.');
    assert.deepEqual(points, edgePath(connector, shapeMap(objects)));
  }
});

test('reads UTF-16 and compressed GraphML locally and reports malformed files before insertion', async () => {
  const fgz = new File([gzipSync(legacyGraphml)], 'approval.graphmlz');
  assert.equal((await readGraphmlFile(fgz)).nodeCount, 4);
  const utf16 = new File([Buffer.from(legacyGraphml.replace('UTF-8', 'UTF-16'), 'utf16le')], 'approval.graphml');
  assert.equal((await readGraphmlFile(utf16)).objects[0].label, '收件');
  assert.equal((await readGraphmlFile(new File([legacyGraphml], 'bad.graphmlz'))).issue.code, 'archive');
  assert.equal((await readGraphmlFile(new File([gzipSync(Buffer.alloc(maxGraphmlBytes + 1))], 'large.graphmlz'))).issue.code, 'size');
  assert.equal(planGraphmlDrawing('<!DOCTYPE graphml>\n' + groupedGraphml).issue.code, 'dtd');
  assert.equal(planGraphmlDrawing('<graphml><graph edgedefault="directed"><node id="a"/><edge source="a" target="b"/></graph></graphml>').issue.code, 'endpoint');
  assert.equal(planGraphmlDrawing(legacyGraphml, 7).issue.code, 'capacity');
});

test('opens compressed and plain diagrams.net pages with bound geometry, ordered layers and editable export', async () => {
  const signal = new AbortController().signal;
  for (const compressed of [false, true]) {
    const file = new File([drawioPacket({ compressed })], 'Approval.drawio');
    const { project, notes } = await readDrawioFile(file, null, signal);
    assert.equal(project.name, 'Approval');
    assert.deepEqual(notes, []);
    assert.deepEqual(project.pages.map(({ name }) => name), ['Submission', 'Audit', 'Blank']);
    const [first, audit, blank] = project.pages;
    assert.equal(blank.objects.length, 0);
    assert.deepEqual(first.layers, [{ id: 0, name: 'Drawing' }, { id: 1, name: 'Review notes' },
      { id: 2, name: 'Draft', hidden: true, locked: true }]);
    const items = new Map(first.objects.map((item) => [item.label, item]));
    const decision = items.get('核对并签批');
    const edge = items.get('Sortie');
    assert.deepEqual([decision.x, decision.y, decision.shape, decision.fill, decision.italic], [295, 67, 'diamond', '#fff2cc', true]);
    assert.deepEqual(decision.groupIds, items.get('读取').groupIds);
    assert.deepEqual(decision.groupIds, items.get('Forward').groupIds);
    assert.deepEqual(edge.waypoints, [[507, 100], [507, 195]]);
    assert.equal(edge.from.port.id, decision.id);
    assert.equal(edge.to.port.id, items.get('Open audit').id);
    assert.equal(items.get('Open audit').targetPageId, audit.id);
    assert.equal(visibleDiagramObjects(first.objects, first.layers).some(({ label }) => label === 'Hidden note'), false);

    const output = await drawioDocument(project.pages, signal);
    const imported = await readDrawioFile(new File([output], 'Delivered.drawio'), null, signal);
    assert.equal(imported.project.pages[0].objects.filter(({ kind }) => kind === 'edge').length, 2);
    assert.equal(imported.project.pages[0].objects.find(({ label }) => label === 'Open audit').targetPageId, imported.project.pages[1].id);
    const portable = await packDrawingFile('project', [project], project.assets, null, signal);
    const reopened = await openDrawingFile(new File([portable], 'Approval.strata-diagram'), signal);
    assert.deepEqual(reopened.entries[0].pages[0].objects, first.objects);
  }
  const illustrated = await drawioFigure([box(1, 40, 60, 'heart', 'Donor')], 'Stencil', signal);
  const imported = await readDrawioFile(new File([illustrated], 'Stencil.drawio'), null, signal);
  assert.equal(imported.project.pages[0].objects[0].shape, 'heart');
});

test('preserves fully transparent diagrams.net fills and reports approximated partial opacity', async () => {
  const signal = new AbortController().signal;
  const cases = [
    ['fillOpacity=0;', 'none', 0],
    ['fillOpacity=40;', '#d64530', 1],
    ['fillOpacity=100;', '#d64530', 0],
    ['fillColor=none;fillOpacity=40;', 'none', 0],
    ['', '#d64530', 0],
    ['opacity=40;', '#d64530', 1],
    ['fillOpacity=40;opacity=40;', '#d64530', 1],
    ['fillOpacity=0;strokeColor=none;', 'none', 1, '#d64530'],
  ];
  for (const [style, fill, notes, stroke = '#1b3024'] of cases) {
    const source = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="2" value="Review gate" vertex="1" parent="1" ' +
      'style="shape=rectangle;fillColor=#d64530;strokeColor=#1b3024;strokeWidth=4;' + style + '">' +
      '<mxGeometry x="60" y="30" width="160" height="170" as="geometry"/></mxCell></root></mxGraphModel>';
    const parsed = await readDrawioFile(new File([source], 'Review.drawio'), null, signal);
    assert.deepEqual(parsed.notes, notes ? [{ code: 'appearance', count: notes }] : [], style);
    const [gate] = parsed.project.pages[0].objects;
    assert.deepEqual([gate.fill, gate.color, gate.weight, gate.x, gate.y, gate.width, gate.height],
      [fill, stroke, 4, 60, 30, 160, 170], style);
    if (style === 'fillOpacity=0;') {
      const xml = await drawioDocument(parsed.project.pages, signal);
      const reopened = await readDrawioFile(new File([xml], 'Delivered.drawio'), null, signal);
      const [delivered] = reopened.project.pages[0].objects;
      assert.deepEqual([delivered.fill, delivered.color, delivered.weight], ['none', '#1b3024', 4]);
      assert.deepEqual(reopened.notes, []);
    }
  }
});

test('preserves explicitly borderless draw.io rectangles and editable captions', async () => {
  const signal = AbortSignal.timeout(6000);
  const open = (source) => readDrawioFile(new File([source], 'Borderless stations.drawio'), null, signal);
  const imported = await open(drawioBorderlessStations);
  function verify({ project, notes }) {
    assert.deepEqual(notes, []);
    const [page] = project.pages;
    const [queue, stock, control] = page.objects;
    assert.deepEqual(page.objects.map(({ shape, label, width, height }) => [shape, label, width, height]), [
      ['rectangle', 'Queue', 110, 70], ['rectangle', 'Stock', 110, 70], ['rectangle', 'Check', 110, 70],
    ]);
    assert.equal(stock.x - queue.x - queue.width, 5);
    assert.deepEqual([queue.contours?.[0].role, stock.contours?.[0].role, control.contours], ['fill', 'fill', undefined]);
    const scene = figureBoard(page);
    assert.deepEqual(scene.map(({ bounds }) => bounds.right - bounds.left), [110, 110, 120]);
    assert.deepEqual(scene.map(({ paths }) => [paths[0].fill, paths[0].stroke]),
      [['#20a084', 'none'], ['#f6b966', 'none'], ['#a4cade', '#295271']]);
    assert.deepEqual(scene.map(({ labels }, index) => [labels[0].x - page.objects[index].x, labels[0].value]),
      [[55, 'Queue'], [55, 'Stock'], [55, 'Check']]);
  }
  verify(imported);
  verify(await open(await drawioDocument(imported.project.pages, signal)));
});

test('preserves diagrams.net triangle directions and attached tips through editable delivery', async () => {
  const signal = AbortSignal.timeout(6000);
  const open = (source) => readDrawioFile(new File([source], 'Direction markers.drawio'), null, signal);
  const imported = await open(drawioDirections);
  function verify({ project, notes }) {
    assert.deepEqual(notes, []);
    const [board] = project.pages;
    const byLabel = new Map(board.objects.map((item) => [item.label, item]));
    const [east, west, north, south, implicit] = ['East', 'West', 'North', 'South', 'Default'].map((label) => byLabel.get(label));
    const connector = byLabel.get('Route');
    assert.ok(east.contours && west.contours && implicit.contours);
    assert.ok(!north.contours && !south.contours);
    assert.deepEqual([east.width, east.height, west.width, west.height, east.color, west.weight, east.label, west.label],
      [126, 70, 156, 84, '#20453e', 2, 'East', 'West']);
    const dx = east.x - 40;
    const dy = east.y - 60;
    assert.deepEqual(connector.from, { point: [166 + dx, 95 + dy], port: { id: east.id, side: 'right', ratio: .5 } });
    assert.deepEqual(connector.to, { point: [234 + dx, 95 + dy], port: { id: west.id, side: 'left', ratio: .5 } });
    const scene = figureBoard({ objects: [east, west, north, south, implicit].map((item) => ({ ...item, x: item.x - dx, y: item.y - dy })) });
    const paths = new Map(scene.flatMap(({ paths }) => paths.map(({ d, fill }) => [fill, d])));
    for (const [fill, path] of drawioDirectionPaths) assert.equal(paths.get(fill), path);
  }
  verify(imported);
  verify(await open(await drawioDocument(imported.project.pages, signal)));
});

test('discovers editable SVG and PNG containers without treating ordinary images as artwork packages', async () => {
  const signal = new AbortController().signal;
  const source = drawioPacket({ compressed: true });
  for (const [name, data] of [['plain.svg', editableDrawioSvg(source)], ['encoded.svg', editableDrawioSvg(source, true)],
    ['editable.png', drawioPng(source)], ['legacy.png', drawioPng(source, true)]]) {
    const file = new File([data], name);
    const located = await locateDrawio(file, signal);
    assert.equal(located.image, true);
    const opened = await readDrawioFile(file, located, signal);
    assert.equal(opened.project.pages[1].objects[0].label, '审核记录');
  }
  assert.equal(await locateDrawio(new File([drawioPng()], 'photo.png'), signal), null);
  assert.equal(await locateDrawio(new File(['<svg content="nothing relevant"/>'], 'icon.svg'), signal), null);
  assert.deepEqual(await locateDrawio(new File([drawioPng()], 'diagram.drawio.png'), signal), { issue: { code: 'imageData' }, image: true });
});

test('locates diagrams.net XML after document comments in both SVG and PNG', async () => {
  const signal = AbortSignal.timeout(6000);
  const source = '<?xml version="1.0"?><?review stage="2"?><!-- Saved revision -->' + drawioPacket({ compressed: true });
  const original = await readDrawioFile(new File([source], 'Review.drawio'), null, signal);
  assert.equal(original.project.pages.length, 3);
  for (const [name, data] of [['notes.svg', editableDrawioSvg(source)], ['base.svg', editableDrawioSvg(source, true)],
    ['notes.png', drawioPng(source)], ['compressed.png', drawioPng(source, true)]]) {
    const file = new File([data], name);
    const located = await locateDrawio(file, signal);
    assert.equal(located?.source, source, name);
    const reopened = await readDrawioFile(file, located, signal);
    assert.deepEqual(reopened.project.pages.map((page) => page.name), ['Submission', 'Audit', 'Blank']);
  }
});

test('opens Excalidraw SVGs with reformatted XML comments and wrapped scene data', async () => {
  const signal = AbortSignal.timeout(6000);
  for (const legacy of [true, false]) {
    const data = excalidrawSvg(excalidrawScene({ image: false }), legacy)
      .replaceAll('<!-- ', '<!--').replaceAll(' -->', '-->')
      .replace('<!--payload-start-->', '<!--\n payload-start\n-->\n')
      .replace(/(<!--\n payload-start\n-->\n.{64})/, '$1\n');
    const file = new File([data], 'Editable.svg');
    const located = await locateDrawingImage(file, signal);
    assert.equal(located?.carrier, legacy ? 'legacySvg' : 'svg');
    const { project } = await readExcalidrawFile(file, located, signal);
    assert.equal(project.pages[0].objects.find((object) => object.kind === 'edge').label, 'Route');
  }
});

test('keeps SVGs with documentation examples and unrelated metadata as ordinary images', async () => {
  const signal = AbortSignal.timeout(6000);
  const example = excalidrawSvg().split('<metadata>')[1].split('</metadata>')[0];
  for (const body of ['<desc><![CDATA[' + example + ']]></desc>', '<metadata><![CDATA[' + example + ']]></metadata>',
    '<desc>' + example + '</desc>', '<metadata xmlns="urn:notes">' + example + '</metadata>']) {
    const image = new File(['<svg xmlns="http://www.w3.org/2000/svg">' + body + '</svg>'], 'Notes.svg');
    assert.equal(await locateDrawingImage(image, signal), null, body.slice(0, 30));
    assert.equal((await locateDrawingImage(image, signal, 'excalidraw')).issue.code, 'imageData');
  }
  const foreign = editableDrawioSvg(drawioPacket()).replace(' content=', ' xmlns:doc="urn:notes" doc:content=');
  assert.equal(await locateDrawingImage(new File([foreign], 'Notes.svg'), signal), null);
});

function textPng(type, data, keyword = 'mxfile') {
  const png = drawioPng();
  const chunk = pngChunk(type, Buffer.concat([Buffer.from(keyword + '\0'), ...data]));
  return new File([png.subarray(0, -12), chunk, png.subarray(-12)], 'drawing.png');
}

test('reads Latin-1 and legacy UTF-8 diagram PNG text without changing literal percent signs', async () => {
  const signal = new AbortController().signal;
  for (const [label, encoding] of [['Café Noël à Malmö 50% %20', 'latin1'], ['Café 東京 50% %20', 'utf8']]) {
    const source = drawioCaptionSource([['0', label]]);
    const bytes = Buffer.from(source, encoding);
    for (const file of [textPng('tEXt', [bytes]), textPng('zTXt', [Buffer.of(0), deflateSync(bytes)]),
      new File([drawioPng(source, true)], 'encoded.png')]) {
      const opened = await readDrawioFile(file, null, signal);
      assert.equal(opened.issue, undefined);
      assert.equal(opened.project.pages[0].objects[0].label, label);
    }
  }
});

test('discovers international diagram PNG text with optional language, translated keyword and compression', async () => {
  const signal = new AbortController().signal;
  const label = 'Café 東京 · Δ 50% %20';
  const source = drawioCaptionSource([['0', label]]);
  const bytes = Buffer.from(source);
  const translated = Buffer.from('ja-JP\0編集\0');
  for (const file of [
    textPng('iTXt', [Buffer.of(0, 0), translated, bytes]),
    textPng('iTXt', [Buffer.of(1, 0), translated, deflateSync(bytes)], 'mxGraphModel'),
    textPng('iTXt', [Buffer.of(0, 0, 0, 0), Buffer.from(encodeURIComponent(source))]),
  ]) {
    const located = await locateDrawio(file, signal);
    assert.equal(located?.source, source);
    const opened = await readDrawioFile(file, located, signal);
    assert.equal(opened.project.pages[0].objects[0].label, label);
  }
  assert.equal(await locateDrawio(textPng('iTXt', [Buffer.of(0, 0), translated, bytes], 'Description'), signal), null);
});

test('rejects malformed and oversized international diagram PNG text', async () => {
  const signal = new AbortController().signal;
  const xml = Buffer.from(drawioCaptionSource());
  for (const header of [
    Buffer.of(2, 0, 0, 0), Buffer.of(0, 1, 0, 0), Buffer.of(1, 0, 0, 0),
    Buffer.of(0, 0), Buffer.of(0, 0, 0), Buffer.of(0, 0, 255, 0, 0),
    Buffer.of(0, 0, 0, 255, 0), Buffer.of(0, 0, 0, 0, 255), Buffer.of(0, 0, 0, 0, 0),
  ]) {
    const located = await locateDrawio(textPng('iTXt', [header, xml]), signal);
    assert.equal(located?.issue?.code, 'archive', header.toString('hex'));
  }
  const invalid = deflateSync(Buffer.from(drawioCaptionSource([['0', 'Café']]), 'latin1'));
  const compressed = await locateDrawio(textPng('iTXt', [Buffer.of(1, 0, 0, 0), invalid]), signal);
  assert.equal(compressed.issue.code, 'archive');
  const overLimit = deflateSync(Buffer.alloc(drawingSourceLimit + 1, 32));
  const located = await locateDrawio(textPng('iTXt', [Buffer.of(1, 0, 0, 0), overLimit]), signal);
  assert.equal(located.issue.code, 'size');
});

test('keeps source page backgrounds, free endpoints and relative nested geometry in common coordinates', async () => {
  const signal = new AbortController().signal;
  const second = [
    '<mxGraphModel backgroundImage="{&quot;src&quot;:&quot;data:page/id,submission&quot;}"><root>',
    '<mxCell id="0"/><mxCell id="1" parent="0"/>',
    '<mxCell id="card" vertex="1" parent="1"><mxGeometry x="880" y="125" width="130" height="60"/></mxCell>',
    '<mxCell id="port" vertex="1" style="port=1" parent="card"><mxGeometry x="0.5" y="1" relative="1" width="0" height="0"/></mxCell>',
    '<mxCell id="stem" edge="1" source="port" parent="1" style="endArrow=none"><mxGeometry relative="1"><mxPoint as="targetPoint" x="945" y="231"/></mxGeometry></mxCell>',
    '</root></mxGraphModel>',
  ].join('');
  const file = new File([drawioPacket({ second })], 'Approval.xml');
  const { project } = await readDrawioFile(file, null, signal);
  const [source, recipient] = project.pages;
  assert.equal(recipient.backgroundPageId, source.id);
  assert.equal(recipient.objects.length, 2);
  const card = recipient.objects.find(({ kind }) => kind === 'shape');
  const line = recipient.objects.find(({ kind }) => kind === 'edge');
  assert.deepEqual(line.from, { point: [945, 185], port: { id: card.id, side: 'bottom', ratio: .5 } });
  assert.deepEqual(line.to, { point: [945, 231] });
});

test('reports diagrams.net XML, hierarchy, compression and attachment errors without opening a partial drawing', async () => {
  const signal = new AbortController().signal;
  const parse = (input) => readDrawioFile(new File([input], 'broken.drawio'), null, signal);
  for (const [source, code] of [
    ['<!DOCTYPE mxfile><mxfile/>', 'dtd'],
    ['<mxfile><diagram>broken!</diagram></mxfile>', 'archive'],
    [drawioPacket().replace('id="audit" name=', 'id="submission" name='), 'duplicatePage'],
    [drawioPacket({ first: drawioSubmission.replace('parent="layer"', 'parent="approve"') }), 'parents'],
    [drawioPacket({ first: drawioSubmission.replace('target="approve"', 'target="absent"') }), 'endpoints'],
    ['<mxfile>' + '<diagram><mxGraphModel/></diagram>'.repeat(49) + '</mxfile>', 'pages'],
  ]) {
    const opened = await parse(source);
    assert.equal(opened.issue.code, code);
    assert.equal(opened.project, undefined);
    if (code === 'endpoints') {
      assert.equal(opened.issue.page, 'Submission');
      assert.ok(opened.issue.line > 1);
    }
  }
});

test('imports editable Visio pages, inherited colors and routes through package relationships', async () => {
  const signal = new AbortController().signal;
  const file = new File([await visioFixture({ image: false })], 'Visio Flow.vsdx');
  const { project, notes } = await readVisioFile(file, signal);
  const [paper, operations, audit] = project.pages;
  assert.equal(project.name, 'Visio Flow');
  assert.deepEqual(project.pages.map(({ name }) => name), ['Shared paper', 'Operations', 'Audit']);
  assert.equal(project.activePageId, operations.id);
  assert.equal(operations.backgroundPageId, paper.id);
  assert.deepEqual(operations.layers, [{ id: 1, name: 'Imported objects' },
    { id: 2, name: 'Reference notes', locked: true }, { id: 3, name: 'Private draft', hidden: true }]);
  const [start, decision, route, curved, rotated] = operations.objects;
  assert.deepEqual([start.x, start.y, start.width, start.height], [48, -720, 192, 96]);
  assert.deepEqual([start.label, start.color, start.fill, start.textColor, start.bold, start.italic],
    ['Start 审核', '#27446a', '#37618a', '#ffffff', true, true]);
  assert.ok(Math.abs(start.weight - 1.728) < 1e-6);
  assert.deepEqual([route.from.port.id, route.to.port.id, route.strokeStyle, route.endMarker, route.label],
    [start.id, decision.id, 'dash', 'triangle', 'approved']);
  assert.deepEqual(route.waypoints, [[264, -672], [264, -739.2], [336, -739.2], [336, -672]]);
  const moved = translateItem(decision, 32, 40);
  assert.deepEqual(edgePath(route, shapeMap([start, moved])).at(-1), [416, -632]);
  assert.equal(decision.targetPageId, audit.id);
  assert.equal(visibleDiagramObjects(operations.objects, operations.layers).some(({ label }) => label === 'Hidden draft'), false);
  assert.deepEqual(curved.groupIds, rotated.groupIds);
  assert.ok(curved.width > 96);
  assert.equal(curved.contours[0].commands[1].type, 'C');
  assert.deepEqual(notes, [{ code: 'externalLinks', count: 1 }]);
});

test('keeps Visio HideText out of saved labels and exports while retaining shapes, routes and explicit overrides', async () => {
  const signal = new AbortController().signal;
  for (const showStart of [false, true]) {
    const file = new File([await visioFixture({ image: false, hideLabels: true, showStart })], 'Review.vsdx');
    const { project } = await readVisioFile(file, signal);
    const saved = await packDrawingFile('project', [project], project.assets, null, signal);
    const { entries: [reopened] } = await openDrawingFile(new File([saved], 'Review.strata-diagram'), signal);
    const { objects, layers } = reopened.pages[1];
    const [start, decision, route, curved] = objects;
    assert.deepEqual([start.label, decision.label, route.label, curved.label],
      [showStart ? 'Start 审核' : '', 'Review decision', '', '']);
    assert.equal(curved.contours[0].commands[1].type, 'C');
    assert.deepEqual([start.bold, start.textColor], [true, '#ffffff']);
    assert.deepEqual([route.from.port.id, route.to.port.id], [start.id, decision.id]);
    const scene = figureScene(objects, measure, layers);
    const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: project.name, slideSize: 'drawing' }, new Map(), signal);
    const reader = new ZipReader(new BlobReader(deck));
    try {
      const part = (await reader.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
      const slide = await part.getData(new TextWriter());
      assert.match(slide, /Review decision/);
      assert.doesNotMatch(slide, /approved|Stencil draft/);
      assert.equal(slide.includes('Start 审核'), showStart);
    } finally { await reader.close(); }
  }
});

test('keeps imported Visio contours editable in FellowEra files, vector output and PPTX', async () => {
  const signal = new AbortController().signal;
  const input = new File([await visioFixture({ image: false })], 'Process.vsdx');
  const { project } = await readVisioFile(input, signal);
  const written = await packDrawingFile('project', [project], project.assets, null, signal);
  const result = await openDrawingFile(new File([written], 'Process.strata-diagram'), signal);
  assert.deepEqual(result.entries[0].pages.map(({ panels, ...page }) => page), project.pages);
  const { objects, layers } = project.pages[1];
  const scene = figureScene(objects, measure, layers);
  assert.ok(scene.some((entry) => entry.paths.some((path) => path.d.includes('C') && path.fill === '#efd2b6')));
  const drawio = await drawioDocument(project.pages, signal);
  assert.match(drawio, /shape=stencil\(/);
  const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: project.name, slideSize: 'drawing' }, new Map(), signal);
  const reader = new ZipReader(new BlobReader(deck));
  try {
    const relations = (await reader.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const slide = await relations.getData(new TextWriter());
    assert.match(slide, /<a:custGeom>/);
    assert.match(slide, /<a:cubicBezTo>/);
    assert.match(slide, /<a:t>Start 审核<\/a:t>/);
  } finally { await reader.close(); }
});

test('reports damaged, encrypted and invalid Visio inputs before opening a partial project', async () => {
  const signal = new AbortController().signal;
  const attempts = [[new Blob(['plain text']), 'format'], [new Blob(['PK malformed']), 'archive'],
    [new Blob([Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0)]), 'lockedFile'],
    [await visioFixture({ missingPage: true, image: false }), 'part'],
    [await visioFixture({ badXml: true, image: false }), 'dtd']];
  for (const [data, code] of attempts) {
    const attempted = await readVisioFile(new File([data], 'Damaged.vsdx'), signal);
    assert.equal(attempted.issue.code, code);
    assert.equal(attempted.project, undefined);
  }
  const stopped = AbortSignal.abort(new DOMException('Import closed', 'AbortError'));
  await assert.rejects(readVisioFile(new File(['PK'], 'Cancelled.vsdx'), stopped), { name: 'AbortError' });
});

test('imports equivalent editable Excalidraw scenes from JSON, trailing PNG data and SVG metadata', async () => {
  const signal = new AbortController().signal;
  const scene = excalidrawScene({ image: false });
  const cases = [['Review.excalidraw', JSON.stringify(scene)], ['Renamed.png', excalidrawPng(scene)],
    ['Plain envelope.png', excalidrawPng(scene, false)], ['Renamed.svg', excalidrawSvg(scene)], ['Legacy.svg', excalidrawSvg(scene, true)]];
  // An image editor can re-save the same byte-string envelope as international text.
  const original = await locateDrawingImage(new File([excalidrawPng(scene)], 'Source.png'), signal);
  const envelope = Buffer.from(original.source);
  const mime = 'application/vnd.excalidraw+json';
  for (const [name, bytes] of [['Scene', envelope], ['Unicode', Buffer.from(JSON.stringify(scene))]]) {
    for (const flag of [0, 1]) {
      const payload = [Buffer.of(flag, 0, 0, 0), flag ? deflateSync(bytes) : bytes];
      cases.push([name + flag + '.png', textPng('iTXt', payload, mime)]);
    }
  }
  let first;
  for (const [filename, bytes] of cases) {
    const file = new File([bytes], filename);
    const located = filename.endsWith('.excalidraw') ? null : await locateDrawingImage(file, signal);
    if (located) assert.equal(located.format, 'excalidraw');
    const { project, notes } = await readExcalidrawFile(file, located, signal);
    const page = project.pages[0];
    assert.equal(page.objects.length, 8);
    const start = page.objects.find((item) => item.label === '起点 审核');
    const edge = page.objects.find(({ kind }) => kind === 'edge');
    const ink = page.objects.find(({ kind }) => kind === 'ink');
    assert.equal(start.shape, 'rounded');
    assert.deepEqual(edge.waypoints, [[282, 104], [282, 150]]);
    assert.deepEqual([edge.from.port.id, edge.to.port.id, edge.label, edge.endMarker], [start.id, 3, 'Route', 'triangle']);
    assert.equal(ink.pen, true);
    assert.deepEqual(ink.points[3], [195, 286, .8]);
    assert.deepEqual(page.panels, [{ id: 1, name: 'Interview panel', label: '', x: 12, y: 20, width: 540, height: 375 }]);
    assert.deepEqual(page.layers, [{ id: 0, name: null }, { id: 1, name: 'Locked artwork', locked: true }]);
    assert.deepEqual(page.objects.filter((item) => item.layerId).map((item) => item.groupIds), [[1, 2], [1, 2], [1]]);
    assert.ok(page.objects.some((item) => item.contours?.length));
    assert.deepEqual(notes.map(({ code }) => code), ['sceneFrames']);
    first ??= page.objects;
    assert.deepEqual(page.objects, first);
  }
  assert.equal(await locateDrawingImage(new File([drawioPng()], 'photo.png'), signal), null);
});

test('exports an editable Excalidraw scene with reciprocal bindings, saved pressure and named frames', async () => {
  const signal = new AbortController().signal;
  const { project } = await readExcalidrawFile(new File([JSON.stringify(excalidrawScene({ image: false }))], 'Intake.excalidraw'), null, signal);
  const page = project.pages[0];
  const document = excalidrawDocument(page, page.panels, new Map(), signal);
  assert.equal(document.type, 'excalidraw');
  const start = document.elements.find((element) => element.id === 'object-1');
  const edge = document.elements.find((element) => element.type === 'arrow');
  assert.ok(start.boundElements.some(({ id, type }) => id === edge.id && type === 'arrow'));
  assert.ok(document.elements.some((element) => element.containerId === start.id && element.text === '起点 审核'));
  assert.equal(edge.endBinding.elementId, 'object-3');
  assert.equal(edge.frameId, 'frame-1');
  assert.equal(document.elements.at(-1).name, 'Interview panel');
  const pressure = document.elements.find(({ type }) => type === 'freedraw').pressures;
  assert.deepEqual(pressure, [.3, .4, .6, .8, .6, .4, .3]);
  const reopened = await readExcalidrawFile(new File([JSON.stringify(document)], 'Export.excalidraw'), null, signal);
  const objects = reopened.project.pages[0].objects;
  const link = objects.find(({ kind }) => kind === 'edge');
  const before = edgePath(link, shapeMap(objects));
  const shifted = objects.map((item) => item.id === link.to.port.id ? translateItem(item, 24, 8) : item);
  const after = edgePath(link, shapeMap(shifted));
  assert.deepEqual(after.at(-1), [before.at(-1)[0] + 24, before.at(-1)[1] + 8]);
  assert.deepEqual(objects.find(({ kind }) => kind === 'ink').points, page.objects.find(({ kind }) => kind === 'ink').points);
  assert.equal(reopened.project.pages[0].panels[0].name, 'Interview panel');
});

test('shifts remote Excalidraw art and panel boxes together and reports invalid scenes before opening', async () => {
  const signal = new AbortController().signal;
  const scene = excalidrawScene({ image: false });
  for (const source of scene.elements) { source.x += 91_000; source.y -= 73_000; }
  const asFile = (data) => new File([data], 'Drawing.excalidraw');
  const opened = await readExcalidrawFile(asFile(JSON.stringify(scene)), null, signal);
  const page = opened.project.pages[0];
  const ink = page.objects.find(({ kind }) => kind === 'ink');
  assert.equal(ink.points[0][0] - page.panels[0].x, 169 - 12);
  assert.equal(ink.points[0][1] - page.panels[0].y, 259 - 20);
  scene.elements[2].id = scene.elements[0].id;
  assert.equal((await readExcalidrawFile(asFile(JSON.stringify(scene)), null, signal)).issue.code, 'sceneObjects');
  assert.equal((await readExcalidrawFile(asFile('['), null, signal)).issue.code, 'sceneJson');
  const image = new File([excalidrawSvg().replace('payload-end', 'invalid-payload-end')], 'review.excalidraw.svg');
  assert.equal((await readExcalidrawFile(image, null, signal)).issue.code, 'imageData');
});

test('imports ordered tldraw pages, frame children, mixed-language labels and two live arrow attachments', async () => {
  const file = new File([JSON.stringify(tldrawFixture({ extra: true }))], 'Mixed.TLDR');
  const { project, notes } = await readTldrawFile(file, new AbortController().signal);
  assert.deepEqual(project.pages.map(({ name }) => name), ['Sketch', '流程复核', 'Blank']);
  assert.equal(project.name, 'Build review');
  const [sketch, review, blank] = project.pages;
  assert.equal(sketch.panels[0].name, '手稿区域');
  assert.deepEqual(sketch.objects[0].label, '实验手稿\nVérifier');
  assert.deepEqual(sketch.objects[1].points, [[104, 122, .25], [124, 106, .5], [114, 122, .25]]);
  assert.equal(blank.objects.length, 0);
  const from = review.objects.find(({ label }) => label === 'Local intake');
  const to = review.objects.find(({ label }) => label === '审核节点');
  const arrow = review.objects.find(({ label }) => label === '移交');
  assert.equal(to.bold, true);
  assert.deepEqual(arrow.from.point, edgePath(arrow, shapeMap(review.objects))[0]);
  assert.equal(arrow.from.port.id, from.id);
  assert.equal(arrow.from.port.side, 'right');
  assert.equal(arrow.to.port.id, to.id);
  assert.equal(arrow.to.port.side, 'left');
  assert.equal(arrow.strokeStyle, 'dash');
  assert.equal(arrow.endMarker, 'open');
  const initial = edgePath(arrow, shapeMap(review.objects));
  const moved = review.objects.map((item) => item === to ? { ...to, x: to.x + 44 } : item);
  assert.equal(edgePath(arrow, shapeMap(moved)).at(-1)[0], initial.at(-1)[0] + 44);
  assert.ok(notes.some(({ code }) => code === 'images'));
  assert.ok(notes.some(({ code }) => code === 'sceneUnsupported'));
  assert.equal(project.assets.size, 0);
  const locked = review.objects.filter(({ layerId }) => layerId);
  assert.equal(locked.length, 3);
  assert.deepEqual(locked[0].groupIds, locked[1].groupIds);
  assert.equal(locked[0].groupIds.length, 2);
  assert.equal(locked[2].groupIds[0], locked[0].groupIds[0]);
  assert.ok(locked[0].contours);
  assert.equal(review.layers.at(-1).locked, true);
});

test('restores mouse and pressure ink across tldraw segment encodings and imports editable arc waypoints', async () => {
  const drawing = tldrawFixture();
  const ink = drawing.records.find(({ id }) => id === 'shape:ink');
  const arrow = drawing.records.find(({ id }) => id === 'shape:arrow');
  const bindings = drawing.records.filter(({ typeName }) => typeName === 'binding');
  drawing.records = drawing.records.filter(({ typeName }) => typeName !== 'binding');
  for (const binding of bindings) {
    arrow.props[binding.props.terminal] = { ...binding.props, type: 'binding', boundShapeId: binding.toId };
  }
  arrow.props.bend = 75;
  for (const [index, encoding] of tldrawStrokeEncodings().entries()) {
    ink.props.segments = [encoding];
    const { project, notes } = await readTldrawFile(new File([JSON.stringify(drawing)], 'Ink.tldr'), new AbortController().signal);
    const [first, last] = project.pages;
    assert.deepEqual(first.objects.find(({ kind }) => kind === 'ink').points, [
      [104, 122, index === 1 ? .5 : .25], [124, 106, .5], [114, 122, index === 1 ? .5 : .25],
    ]);
    const edge = last.objects.find(({ kind }) => kind === 'edge');
    assert.ok(edge.from.port && edge.to.port);
    assert.equal(edge.waypoints.length, 11);
    assert.ok(edge.waypoints[5][1] > Math.max(edge.from.point[1], edge.to.point[1]) + 50);
    assert.ok(notes.some(({ code }) => code === 'paths'));
  }
});

test('recovers the tldraw snapshot active page and reports malformed records or parent cycles', async () => {
  const signal = new AbortController().signal;
  const read = (data) => readTldrawFile(new File([JSON.stringify(data)], 'Snapshot.tldr'), signal);
  const { project } = await read(tldrawFixture({ snapshot: true }));
  assert.equal(project.activePageId, project.pages[1].id);
  assert.equal(project.pages[0].settings.gridOn, true);
  const duplicate = tldrawFixture();
  duplicate.records.push({ ...duplicate.records[1] });
  assert.equal((await read(duplicate)).issue.code, 'tldrawRecords');
  const loop = tldrawFixture();
  const frame = loop.records.find(({ type }) => type === 'frame');
  frame.parentId = 'shape:ink';
  assert.equal((await read(loop)).issue.code, 'parents');
  const corrupt = tldrawFixture();
  corrupt.records.find(({ type }) => type === 'draw').props.segments = [{ path: 'AA==' }];
  assert.equal((await read(corrupt)).issue.code, 'tldrawGeometry');
  assert.equal((await read({ document: { version: 15 } })).issue.code, 'sceneFormat');
});

test('turns the research Markdown outline into native topics, parent connectors and editable notes', () => {
  assert.equal(looksLikeOutline(researchOutline), true);
  assert.equal(looksLikeOutline('Plan\nReview\nFinish'), false);
  assert.equal(looksLikeOutline('1. Plan\n2. Review'), false);
  const expected = [[1, 2], [2, 3], [2, 4], [1, 5], [5, 6]];
  const plan = planMarkdownOutline(researchOutline);
  assert.equal(plan.nodeCount, 6);
  assert.equal(plan.edgeCount, 5);
  const { objects } = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: plan.objects }));
  const nodes = objects.filter(({ kind }) => kind === 'shape');
  assert.deepEqual(nodes.map(({ label }) => label), ['论文计划', '数据', '清洗', '校验', '分析', '运行模型']);
  assert.equal(nodes[1].note, '数据来源须复核。');
  assert.equal(nodes[2].note, '');
  const edges = objects.filter(({ kind }) => kind === 'edge');
  assert.deepEqual(edges.map(({ from, to }) => [from.port.id, to.port.id]), expected);
  const original = edgePath(edges[1], shapeMap(objects));
  const moved = translateSelection(objects, new Set([nodes[2].id]), 10, 20);
  const updated = edgePath(moved.find(({ id }) => id === edges[1].id), shapeMap(moved));
  assert.deepEqual(updated[0], original[0]);
  assert.deepEqual(updated.at(-1), [original.at(-1)[0] + 10, original.at(-1)[1] + 20]);
});

test('adds aligned and bound child and sibling topics without moving the source map', () => {
  for (const [layout, exit, axis] of [['right', 'right', 0], ['balanced', 'right', 0], ['down', 'bottom', 1]]) {
    const { objects } = planMarkdownOutline(researchOutline, 240, layout);
    const anchor = objects.find(({ label }) => label === '数据');
    const added = addMindMapTopic(objects, anchor.id, 'Révision de la provenance');
    const sibling = addMindMapTopic(added.objects, added.child.id, '추가 자료', true);
    const topology = mindMapTopology(sibling.objects);
    assert.deepEqual(sibling.objects.slice(0, objects.length), objects);
    assert.equal(added.child.note, '');
    assert.equal(added.child.topic, layout);
    assert.equal(sibling.child.topic, layout);
    const branches = topology.children.get(anchor.id);
    assert.equal(branches.length, 4);
    assert.ok(branches.every(({ from }) => from.port.side === exit));
    const middle = branches.map((edge) => edgePath(edge, topology.topics)[1][axis]);
    assert.ok(middle.every((value) => Math.abs(value - middle[0]) < .01));
    const key = axis ? 'x' : 'y', size = axis ? 'width' : 'height';
    assert.ok(sibling.child[key] >= added.child[key] + added.child[size] + 25);
    const { objects: parsed } = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: sibling.objects }));
    assert.equal(mindMapTopology(parsed).parents.get(sibling.child.id).from.port.id, anchor.id);
  }
  const { objects } = planMarkdownOutline('# Root\n- Child');
  const [root, existing] = objects;
  const grandchild = addMindMapTopic(objects, existing.id, 'First child');
  assert.equal(grandchild.parent.id, existing.id);
  assert.ok(grandchild.child.x > existing.x + existing.width);
  assert.equal(addMindMapTopic(objects, root.id, 'Invalid peer', true), null);
  assert.equal(addMindMapTopic([{ ...root, x: 11_920 }, existing, objects[2]], root.id, 'No rank space'), null);
  const crowded = [...objects, ...Array.from({ length: maxDiagramObjects - objects.length }, (_, index) => box(10 + index, 0, 0))];
  assert.equal(addMindMapTopic(crowded, root.id, 'No item space'), null);
});

test('folds branch descendants and their attached links, retaining independent layers and nested folds', async () => {
  const { objects } = planMarkdownOutline('# Project\n## Data\n- Clean\n  - Validate\n## Write');
  const [root, data, clean, validate, write] = objects;
  const cross = { ...edgeItem(12, [[0, 0], [0, 0]], diagramDefaults, [], 0, true), from: throughPort(validate, 'left'), to: throughPort(write, 'right') };
  const hidden = putOnLayer(box(13, 200, 200, 'rectangle', 'Hidden art'), 5);
  const layers = [{ id: 0, name: null }, { id: 5, name: 'Draft', hidden: true }];
  const items = [...objects.map((item) => [data.id, clean.id].includes(item.id) ? { ...item, folded: true } : item), cross, hidden];
  assert.deepEqual([...foldedMindMap(items).counts], [[data.id, 2], [clean.id, 1]]);
  assert.deepEqual(visibleDiagramObjects(items, layers).filter(({ topic }) => topic).map(({ label }) => label), ['Project', 'Data', 'Write']);
  assert.ok(!editableDiagramIds(items, layers).has(cross.id));
  const opened = items.map((item) => item.id === data.id ? unfoldTopic(item) : item);
  assert.deepEqual(visibleDiagramObjects(opened, layers).filter(({ topic }) => topic).map(({ label }) => label), ['Project', 'Data', 'Clean', 'Write']);
  const added = addMindMapTopic(items, data.id, 'Round trip');
  assert.deepEqual([...foldedMindMap(added.objects).counts], [[clean.id, 1]]);
  const signal = new AbortController().signal;
  const drawio = async (options) => (await exportFigure(items, { title: 'Folded map', format: 'drawio', layers, ...options }, signal)).text();
  const hiddenOnly = await drawio({ includeHidden: true });
  assert.match(hiddenOnly, /Hidden art/);
  assert.doesNotMatch(hiddenOnly, /Validate|value="Clean"/);
  const expanded = await drawio({ expandBranches: true });
  assert.match(expanded, /value="Validate"/);
  assert.doesNotMatch(expanded, /Hidden art/);
  assert.equal(expanded.match(/edge="1"[^>]*source="[^"]+"[^>]*target="[^"]+"/g).length, 5);
  const grouped = groupSelection(items, new Set([clean.id, write.id]));
  const composed = withBackgroundLayers({ objects: [] }, [{ name: 'Reference', objects: grouped, layers }]);
  const { objects: snapshot } = parseDiagram(await diagramFile(composed).text());
  assert.equal(snapshot.find(({ label }) => label === 'Write').groupIds, undefined);
  assert.ok(snapshot.every(({ layerId }) => layerId > 0));
  assert.ok(visibleDiagramObjects(items, layers).some((item) => item === root));
});

test('preserves independent copies and legacy notes while preventing reattached lines from becoming branches', async () => {
  const { objects } = planMarkdownOutline(researchOutline);
  const [root, data, clean] = objects;
  const branches = objects.filter(({ kind }) => kind === 'edge');
  const cycle = mindMapBranch(20, clean, root, 'right');
  const secondParent = mindMapBranch(21, root, clean, 'right');
  const damaged = [...objects, cycle, secondParent];
  const { objects: recovered } = parseDiagram(await diagramFile({ objects: damaged }).text());
  assert.equal(mindMapTopology(recovered).parents.size, 5);
  assert.equal(recovered.find(({ id }) => id === cycle.id).topicBranch, undefined);
  assert.equal(recovered.find(({ id }) => id === secondParent.id).from.port.id, root.id);
  const { copies, ids } = cloneDiagramItems(objects, objects, 0, 240);
  assert.equal(mindMapTopology([...objects, ...copies]).parents.get(ids.get(clean.id)).from.port.id, ids.get(data.id));
  const { copies: [external] } = cloneDiagramItems([branches[0]], objects, 0, 0, shapeMap(objects), { keepExternalPorts: true });
  assert.equal(external.topicBranch, undefined);
  assert.equal(external.to.port.id, data.id);
  const detached = removeItems(objects, new Set([data.id])).find(({ id }) => id === branches[0].id);
  assert.equal(detached.topicBranch, undefined);
  assert.equal(detached.to.port, undefined);
  const legacy = objects.map(({ topic, ...item }) => item.topicBranch ? withoutTopicBranch(item) : item);
  const { objects: opened } = parseDiagram(await diagramFile({ objects: legacy }).text());
  assert.equal(opened.find(({ id }) => id === data.id).note, data.note);
  assert.equal(mindMapTopology(opened).topics.size, 0);
});

test('opens a Freeplane map with ordered notes, preserved sides, folded descendants and editable cross-links', async () => {
  const signal = new AbortController().signal;
  const review = await readMindMapFile(new File([approvalMindMap], 'Approval.MM'), signal);
  assert.deepEqual(review.summary, { topicCount: 6, linkCount: 2, hiddenCount: 2 });
  const { objects, name } = review.project.pages[0];
  assert.equal(name, 'Approval plan');
  const item = (label) => objects.find((object) => object.label === label);
  const sources = item('Sources'), archive = item('Archive méthode'), receiver = item('Review 審査');
  assert.equal(sources.fill, '#d7eddf');
  assert.equal(sources.bold, true);
  assert.equal(receiver.shape, 'ellipse');
  assert.equal(archive.note, archiveNote);
  assert.doesNotMatch(archive.note, /<a |example\.invalid|<img/);
  assert.ok(item('Protected topic').note);
  assert.doesNotMatch(JSON.stringify(objects), /protected-demo-bytes/);
  const topology = mindMapTopology(objects);
  assert.equal(topology.parents.get(sources.id).from.port.side, 'left');
  assert.equal(topology.parents.get(receiver.id).from.port.side, 'right');
  assert.ok(sources.x < item('Approval plan').x && item('Approval plan').x < receiver.x);
  assert.equal(topology.parents.get(archive.id).from.port.id, sources.id);
  // A relationship between branches keeps native endpoints and an independent stroke style.
  const extra = objects.find(({ label }) => label === 'Refer to review');
  assert.deepEqual([extra.from.port.id, extra.to.port.id], [archive.id, receiver.id]);
  assert.equal(extra.topicBranch, undefined);
  assert.equal(extra.endMarker, 'triangle');
  assert.equal(extra.strokeStyle, 'dash');
  assert.ok(!visibleDiagramObjects(objects).some(({ id }) => id === extra.id));
  assert.ok(review.notes.some(({ code }) => code === 'mmProtected'));
  const source = await drawioDocument([{ ...review.project.pages[0], objects: objects.map(unfoldTopic) }], signal);
  const delivered = await readDrawioFile(new File([source], 'Approval.drawio'), null, signal);
  const page = delivered.project.pages[0];
  const restored = page.objects.find(({ label }) => label === 'Refer to review');
  assert.equal(page.objects.find(({ id }) => id === restored.from.port.id).label, archive.label);
  assert.equal(page.objects.find(({ id }) => id === restored.to.port.id).label, receiver.label);
});

test('reads legacy FreeMind XML, preserves long captions in notes and keeps an all-left map editable', async () => {
  const caption = 'Projekt العربية 日本語 · '.repeat(15) + ' Schluss';
  const map = '<map version="0.9.0"><node TEXT="Racine &amp; résumé" ID="R">' +
    '<node TEXT="' + caption + '" POSITION="left" ID="L">' +
    '<arrowlink DESTINATION="deleted"/><richcontent TYPE="NOTE"><![CDATA[First line\nSecond line]]></richcontent>' +
    '</node></node></map>';
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(map, 'utf16le')]);
  const review = await readMindMapFile(new File([bytes], 'Archive.mm'), new AbortController().signal);
  const [root, child] = review.project.pages[0].objects;
  assert.equal(root.label, 'Racine & résumé');
  assert.equal(root.topic, 'left');
  assert.equal(child.label.length, 160);
  assert.ok(child.label.endsWith('…'));
  assert.equal(child.note, caption + '\n\nFirst line\nSecond line');
  assert.ok(review.notes.some(({ code }) => code === 'mmLongLabels'));
  assert.ok(review.notes.some(({ code }) => code === 'mmMissingLinks'));
  const addition = addMindMapTopic(review.project.pages[0].objects, root.id, 'New branch');
  assert.ok(addition.child.x + addition.child.width < root.x);
  assert.equal(mindMapTopology(addition.objects).parents.get(addition.child.id).from.port.side, 'left');
});

test('reports the native mind map source line for malformed, ambiguous or oversized input', async () => {
  const signal = new AbortController().signal;
  const read = (text) => readMindMapFile(new File([text], 'Invalid.mm'), signal);
  assert.equal((await read('<graphml/>')).issue.code, 'mmFormat');
  assert.equal((await read('<map>\n<node></map>')).issue.code, 'xml');
  assert.equal((await read('<!DOCTYPE map><map><node/></map>')).issue.code, 'dtd');
  const duplicate = await read('<map>\n<node ID="x">\n<node ID="x"/>\n</node></map>');
  assert.deepEqual(duplicate.issue, { code: 'mmIds', line: 3 });
  const broad = await read('<map><node>' + '<node TEXT="Topic"/>'.repeat(maxDiagramObjects / 2) + '</node></map>');
  assert.equal(broad.issue.code, 'capacity');
  const deep = await read('<map>' + '<node>'.repeat(65) + '</node>'.repeat(65) + '</map>');
  assert.equal(deep.issue.code, 'complex');
  await assert.rejects(readMindMapFile(new File(['<map/>'], 'Abort.mm'), AbortSignal.abort()), { name: 'AbortError' });
});

test('opens modern Xmind sheets with saved focus, notes, floating branches and attached relationships', async () => {
  const blob = await xmindArchive({ json: xmindSheets(), xml: compatibilityXmind, metadata: { activeSheetId: 'handoff' } });
  const signal = new AbortController().signal;
  const imported = await readXmindFile(new File([blob], 'Local.XMIND'), signal);
  const { project, reviews, notes } = imported;
  const [first, second] = project.pages;
  assert.deepEqual(project.pages.map(({ name }) => name), ['研究复核', 'Entrega']);
  assert.equal(project.name, 'Local');
  assert.equal(project.activePageId, second.id);
  assert.deepEqual(reviews.get(first.id).summary, { topicCount: 6, linkCount: 1, hiddenCount: 1 });
  assert.equal(reviews.get(first.id).floating[0].label, 'Side note');
  assert.ok(notes.some(({ code, pageId }) => code === 'xmStructures' && pageId === first.id));
  const byLabel = (label) => first.objects.find((item) => item.label === label);
  assert.equal(byLabel('Sources').bold, true);
  assert.equal(byLabel('Sources').fill, '#edf6ea');
  assert.equal(byLabel('Review step').note, 'First span.\nRésumé.\n\nSigned');
  assert.equal(byLabel('Review step').targetPageId, second.id);
  const wire = byLabel('Supporting check');
  assert.equal(wire.strokeStyle, 'dash');
  assert.equal(wire.color, '#723b7c');
  assert.equal(wire.from.port.id, byLabel('Evidence données').id);
  assert.equal(wire.to.port.id, byLabel('Review step').id);
  const map = mindMapTopology(first.objects);
  assert.equal(map.parents.has(byLabel('Side note').id), false);
  assert.equal(map.parents.get(byLabel('Reference').id).from.port.id, byLabel('Side note').id);
  assert.equal(visibleDiagramObjects(first.objects).some(({ id }) => id === wire.id), false);
  assert.equal(second.objects.find(({ topicBranch }) => topicBranch).from.port.side, 'top');
  const equivalent = await packDrawingFile('project', [project], new Map(), undefined, signal);
  const retained = (await openDrawingFile(new File([equivalent], 'Local.strata-diagram'), signal)).entries[0];
  assert.deepEqual(retained.pages.map(({ name }) => name), ['研究复核', 'Entrega']);
  assert.equal(retained.activePageId, second.id);
  assert.equal(retained.pages[0].objects.find(({ label }) => label === 'Review step').targetPageId, second.id);
});

test('routes an Xmind relationship around the topic between opposite branches', async () => {
  const signal = new AbortController().signal;
  const archive = await xmindArchive({ json: [{
    id: 'opposite', title: 'Opposite branches',
    rootTopic: { id: 'centre', title: 'Evidence review', children: { attached: [
      { id: 'right', title: 'Source record' }, { id: 'left', title: 'Approval record' },
    ] } },
    relationships: [{ end1Id: 'right', end2Id: 'left', title: 'Compare original against approval' }],
  }] });
  const { project } = await readXmindFile(new File([archive], 'Evidence.xmind'), signal);
  const clearCentre = (page) => {
    const nodes = shapeMap(page.objects);
    const root = page.objects.find(({ label }) => label === 'Evidence review');
    const wire = page.objects.find(({ label }) => label === 'Compare original against approval');
    const bounds = { left: root.x, top: root.y, right: root.x + root.width, bottom: root.y + root.height };
    const path = edgePath(wire, nodes);
    assert.equal(nodes.get(wire.from.port.id).label, 'Source record');
    assert.equal(nodes.get(wire.to.port.id).label, 'Approval record');
    assert.ok(path.length > 2);
    assert.ok(path.slice(1).every((point, index) => !segmentCrossesBox(path[index], point, bounds)));
    return { wire, bounds };
  };
  const [first] = project.pages;
  const { wire, bounds } = clearCentre(first);
  const figure = figureScene(first.objects).find(({ id }) => id === wire.id);
  assert.ok(figure.labels.length > 0);
  for (const { x, y, width, fontSize } of figure.labels) {
    assert.ok(x + width / 2 <= bounds.left || x - width / 2 >= bounds.right ||
      y + fontSize * .3 <= bounds.top || y - fontSize >= bounds.bottom);
  }
  const xml = await drawioDocument(project.pages, signal);
  const delivery = await readDrawioFile(new File([xml], 'Evidence.drawio'), undefined, signal);
  clearCentre(delivery.project.pages[0]);
});

test('reads XML-only Xmind files with ordered XHTML notes and legacy relationship endpoints', async () => {
  const archive = await xmindArchive({ xml: legacyXmind });
  const imported = await readXmindFile(new File([archive], 'Archive.xmind'), new AbortController().signal);
  const [page] = imported.project.pages;
  assert.equal(page.name, '旧版审核');
  assert.deepEqual(imported.reviews.get(page.id).summary, { topicCount: 5, linkCount: 1, hiddenCount: 1 });
  const item = (label) => page.objects.find((object) => object.label === label);
  assert.equal(item('原始记录').note, 'Keep evidence & provenance.');
  const relation = item('Retention');
  assert.equal(relation.from.port.id, item('日付').id);
  assert.equal(relation.to.port.id, item('Destination').id);
  const branches = mindMapTopology(page.objects);
  assert.equal(branches.parents.get(item('原始记录').id).from.port.side, 'left');
  assert.equal(branches.parents.has(item('Standalone').id), false);
});

test('warns once about Xmind review comments without copying them into the drawing or its notes', async () => {
  const signal = AbortSignal.timeout(8000);
  async function open(comments, json) {
    const blob = await xmindArchive({ xml: legacyXmind, json, comments });
    return readXmindFile(new File([blob], 'Review.xmind'), signal);
  }
  for (const json of [undefined, xmindSheets()]) {
    for (const comments of [undefined, xmindReview.replace(/<comment .+<\/comment>/u, '')]) {
      const { project, notes } = await open(comments, json);
      assert.ok(project);
      assert.equal(notes.some(note => note.code === 'xmComments'), false);
    }
    for (const comments of [xmindReview, '<comments><comment', 'x'.repeat(256 * 1024 + 1)]) {
      const { project, notes } = await open(comments, json);
      assert.ok(project);
      assert.deepEqual(notes.filter(note => note.code === 'xmComments'), [{ code: 'xmComments' }]);
      assert.doesNotMatch(JSON.stringify({ project, notes }), /Private feedback|Sample Reviewer/u);
    }
  }
});

test('diagnoses damaged, protected and over-capacity Xmind archives before opening a project', async () => {
  const signal = new AbortController().signal;
  const select = (archive) => readXmindFile(new File([archive], 'Input.xmind'), signal);
  const invalid = await select(await xmindArchive({ json: '{bad', xml: legacyXmind }));
  assert.equal(invalid.issue.code, 'xmJson');
  assert.equal((await select(await xmindArchive({ json: {}, xml: legacyXmind }))).issue.code, 'xmFormat');
  assert.equal((await select('not a zip')).issue.code, 'archive');
  assert.equal((await select(await xmindArchive({ json: xmindSheets(), password: 'encrypted' }))).issue.code, 'lockedFile');
  const copies = Array.from({ length: 49 }, () => xmindSheets()[0]);
  assert.equal((await select(await xmindArchive({ json: copies }))).issue.code, 'pages');
  const broken = xmindSheets();
  broken[0].rootTopic.children.attached[0].id = broken[0].rootTopic.id;
  assert.equal((await select(await xmindArchive({ json: broken }))).issue.code, 'xmTopics');
  await assert.rejects(readXmindFile(new File([''], 'Cancel.xmind'), AbortSignal.abort()), { name: 'AbortError' });
});

test('reads Markdown heading levels, nested lists, notes, frontmatter and inline labels locally', () => {
  const input = '# Résumé\n\n## **Données &amp; contrôle**\n\n' +
    '1. First\n   1. [x] **完成**\n      - [titre](https://example.invalid/)\n' +
    '2. Second\n\n   Separate explanation.\n\n' +
    '### Résultats\n\n~~~python\n# not a heading\n~~~\n\n## 日本語\n\n- ![画像](https://example.invalid/image.svg)\n';
  const { outline, objects } = planMarkdownOutline(input);
  assert.equal(outline.label, 'Résumé');
  assert.deepEqual(outline.children.map(({ label }) => label), ['Données & contrôle', '日本語']);
  const data = outline.children[0];
  assert.deepEqual(data.children.map(({ label }) => label), ['First', 'Second', 'Résultats']);
  assert.deepEqual(data.children[0].children[0].children.map(({ label }) => label), ['titre']);
  assert.equal(data.children[0].children[0].label, '☑ 完成');
  assert.deepEqual(data.children[1].notes, ['Separate explanation.']);
  assert.match(objects.find(({ label }) => label === 'Résultats').note, /# not a heading/);
  assert.equal(outline.children[1].children[0].label, '画像');

  const titled = planMarkdownOutline('---\ntitle: "Release outline"\n---\n\n## 主題\n\n- 단계\n\n## Revisión\n\n- Validar\n', 240);
  assert.equal(titled.outline.label, 'Release outline');
  assert.deepEqual(titled.outline.children.map(({ label }) => label), ['主題', 'Revisión']);
  const list = planMarkdownOutline('- Topic\n  - Pass\n    - détail\n  - Fail');
  assert.deepEqual(list.outline.children[0].children.map(({ label }) => label), ['détail']);
  const title = planMarkdownOutline('Paper title\n===========\n\nMethods\n-------\n\n- Fit');
  assert.equal(title.outline.label, 'Paper title');
  assert.equal(title.outline.children[0].label, 'Methods');
});

test('lays out three Markdown tree orientations within canvas bounds and reports actionable line limits', () => {
  const sides = {
    right: new Set(['right']), balanced: new Set(['left', 'right']), down: new Set(['bottom']),
  };
  for (const direction of Object.keys(sides)) {
    const { objects } = planMarkdownOutline(researchOutline, 240, direction);
    const boxes = objects.filter(({ kind }) => kind === 'shape');
    const links = objects.filter(({ kind }) => kind === 'edge');
    assert.deepEqual(new Set(links.filter(({ from }) => from.port.id === 1).map(({ from }) => from.port.side)), sides[direction]);
    for (const [index, first] of boxes.entries()) for (const second of boxes.slice(index + 1)) {
      assert.ok(first.x + first.width <= second.x || second.x + second.width <= first.x ||
        first.y + first.height <= second.y || second.y + second.height <= first.y);
    }
  }
  const differentWidths = planMarkdownOutline('# Root\n- A\n- Some longer words and more text\n- Medium-sized topic');
  const topicNodes = shapeMap(differentWidths.objects);
  const branchColumns = differentWidths.objects.filter(({ kind }) => kind === 'edge')
    .map((item) => Math.round(edgePath(item, topicNodes)[1][0] * 1000) / 1000);
  assert.equal(new Set(branchColumns).size, 1);
  const maximum = '# Root\n' + Array.from({ length: 119 }, (_, index) => '- Branch ' + index + '\n').join('');
  assert.equal(planMarkdownOutline(maximum, 240).objects.length, 239);
  assert.equal(planMarkdownOutline(maximum + '- Too many\n', 240).issue.code, 'capacity');
  assert.equal(planMarkdownOutline('plain prose without a heading').issue.code, 'outlineEmpty');
  assert.deepEqual(planMarkdownOutline('# Short\n\n- ' + 'A'.repeat(161)).issue, { code: 'longLabel', line: 3 });
  assert.deepEqual(planMarkdownOutline('# Topic\n\n' + 'A'.repeat(12_001)).issue, { code: 'longNote', line: 3 });
});

test('round-trips Markdown notes and linked shapes in draw.io and writes PowerPoint descriptions without active markup', async () => {
  const { objects } = planMarkdownOutline(researchOutline);
  const data = objects.find(({ label }) => label === '数据');
  data.note = noteAfterReview;
  const signal = new AbortController().signal;
  const xml = await drawioFigure(objects, 'Outline', signal);
  assert.match(xml, /tooltip="[^"]*&amp;lt;img[^"]*"/);
  assert.doesNotMatch(xml, /<img\b/);
  const imported = await readDrawioFile(new File([xml], 'Outline.drawio'), undefined, signal);
  const nodes = imported.project.pages[0].objects;
  const restored = nodes.find(({ label }) => label === '数据');
  assert.equal(restored.note, noteAfterReview);
  assert.equal(nodes.filter((item) => item.kind === 'edge' && item.from.port?.id === restored.id).length, 2);
  const scene = figureScene(objects);
  const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: 'Outline' }, new Map(), signal);
  const zip = new ZipReader(new BlobReader(deck));
  try {
    const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const xml = await slide.getData(new TextWriter());
    assert.match(xml, /descr="处理已复核。&#10;第二行保留 &amp; 字面 &lt;img[^"]*"/);
    assert.equal((xml.match(/<a:stCxn /g) ?? []).length, 5);
    assert.equal((xml.match(/<a:endCxn /g) ?? []).length, 5);
  } finally { await zip.close(); }
});

test('keeps comparisons alongside real HTML in OPML, FreeMind and XMind topics', async () => {
  const signal = new AbortController().signal;
  const xml = '<opml version="2.0"><body><outline text="p &lt; 0.05 and n &gt; 30" ' +
    '_note="x &lt; 2 &lt;b&gt;and&lt;/b&gt; y &gt; 3"/></body></opml>';
  const rich = 'x < 2 <b>and</b> y > 3';
  const mm = '<map version="1.0.1"><node TEXT="Check"><richcontent TYPE="NOTE">' +
    '<![CDATA[<html><body>' + rich + '</body></html>]]></richcontent></node></map>';
  const rootTopic = { id: 'root', title: 'Check', notes: { html: { content: rich } } };
  const archive = await xmindArchive({ json: [{ id: 'one', title: 'Study', rootTopic }] });
  const topics = [];
  for (const [read, source, name] of [
    [readOpmlFile, xml, 'Test.opml'], [readMindMapFile, mm, 'Test.mm'], [readXmindFile, archive, 'Test.xmind'],
  ]) {
    const { project } = await read(new File([source], name), signal);
    const { label, note } = project.pages[0].objects.find(({ kind }) => kind === 'shape');
    topics.push([label, note]);
  }
  const note = 'x < 2 and y > 3';
  assert.deepEqual(topics, [['p < 0.05 and n > 30', note], ['Check', note], ['Check', note]]);
});

test('writes comparisons as XML text and protects literal HTML and entities in OPML', async () => {
  const signal = new AbortController().signal;
  const source = '<opml version="2.0"><body><outline text="&lt;b&gt;Draft&lt;/b&gt; &amp;lt;" _textFormat="plain" ' +
    '_note="p \\&lt; 0.05 and n \\&gt; 30" _noteFormat="markdown"/></body></opml>';
  const open = (xml) => readOpmlFile(new File([xml], 'Draft.opml'), signal);
  const { project } = await open(source);
  const { objects, layers } = project.pages[0];
  const output = await exportFigure(objects, { format: 'opml', title: project.name, layers }, signal);
  const xml = await output.text();
  assert.ok(xml.includes('_note="p \\&lt; 0.05 and n \\&gt; 30"'));
  assert.ok(xml.includes('&amp;lt;b&amp;gt;Draft&amp;lt;/b&amp;gt; &amp;amp;lt;'));
  const { outline } = await open(xml);
  assert.equal(outline.label, '<b>Draft</b> &lt;');
  assert.equal(outline.notes[0], 'p \\< 0.05 and n \\> 30');
});

test('keeps OPML roots, branch order, mixed-language notes, completion and display folds through local round trips', async () => {
  const signal = new AbortController().signal;
  const source = new File([opmlReview], 'Review.OPML');
  const inspected = await readOpmlFile(source, signal);
  const { project, outline, floating, notes, summary } = inspected;
  const [page] = project.pages;
  assert.equal(project.name, '资料复核');
  assert.deepEqual(summary, { topicCount: 6, hiddenCount: 1 });
  assert.equal(outline.label, 'Plan & preuve');
  assert.deepEqual(floating.map((item) => item.label), ['Entrega']);
  assert.ok(notes.some(({ code }) => code === 'opmlFormatting'));
  assert.ok(notes.some(({ code }) => code === 'opmlLinks'));
  const topology = mindMapTopology(page.objects);
  const nodes = Object.fromEntries([...topology.topics.values()].map((item) => [item.label, item]));
  assert.deepEqual(topology.children.get(nodes['Plan & preuve'].id).map(({ to }) => topology.topics.get(to.port.id).label),
    ['Sources', 'Sign-off']);
  assert.equal(nodes.Sources.note, opmlSourceNote);
  assert.equal(nodes.原本.note, 'Literal <keep>\nDo not execute.');
  assert.equal(nodes.Versand.note, 'https://example.invalid/review');
  assert.equal(nodes.Sources.folded, true);
  assert.equal(nodes['Sign-off'].completed, true);
  assert.equal(nodes.Entrega.completed, false);
  const completed = figureScene(page.objects).find(({ id }) => id === nodes['Sign-off'].id);
  assert.equal(completed.labels.map(({ value }) => value).join(' '), '☑ Sign-off');

  const saved = await packDrawingFile('project', [project], new Map(), undefined, signal);
  const portable = await openDrawingFile(new File([saved], 'Review.strata-diagram'), signal);
  const local = portable.entries[0].pages[0];
  assert.equal(local.objects.find(({ label }) => label === 'Sign-off').completed, true);
  assert.equal(local.objects.find(({ label }) => label === 'Sources').note, opmlSourceNote);

  const delivered = await exportFigure(local.objects, { format: 'opml', title: project.name, layers: local.layers }, signal);
  assert.equal(delivered.type, 'text/x-opml;charset=utf-8');
  const xml = await delivered.text();
  assert.match(xml, /<expansionState>1,4<\/expansionState>/);
  assert.match(xml, /<outline text="Sign-off" _complete="true"\/>/);
  assert.match(xml, /Literal &amp;lt;keep&amp;gt;&#10;Do not execute/);
  const reopened = await readOpmlFile(new File([xml], 'Review.opml'), signal);
  const restored = reopened.project.pages[0].objects;
  assert.deepEqual(reopened.summary, summary);
  assert.equal(restored.find(({ label }) => label === 'Entrega').completed, false);
  assert.deepEqual(restored.filter(({ kind }) => kind === 'shape').map(({ label, note, completed }) => [label, note, !!completed]),
    local.objects.filter(({ kind }) => kind === 'shape').map(({ label, note, completed }) => [label, note, !!completed]));
});

test('reviews one complete branch from an oversized OPML outline with a bounded preview', async () => {
  const result = await readOpmlFile(new File([largeOpml()], 'Full archive.opml'), new AbortController().signal);
  assert.equal(result.branches.count, 16882);
  assert.equal(result.project, undefined);
  assert.ok(!result.branches.choices.some(({ label }) => label === 'Project inventory'));
  const choice = result.branches.choices.find(({ label }) => label === 'Workshop review');
  assert.equal(choice.count, 3);
  const selected = result.branches.open(choice.id);
  assert.equal(selected.project.name, 'Workshop review');
  assert.equal(selected.summary.topicCount, 3);
  assert.deepEqual(selected.project.pages[0].objects.filter(({ kind }) => kind === 'shape').map(({ label }) => label),
    ['Workshop review', '现场核对', '日付']);
  assert.equal(selected.outline.notes[0], 'Night shift');
  assert.ok(selected.notes.some(({ code }) => code === 'opmlSubset'));
  assert.deepEqual(result.branches.open(1), { issue: { code: 'capacity' } });
});

test('reads legacy local OPML and reports malformed outlines, unavailable folds and unsafe declarations', async () => {
  const signal = new AbortController().signal;
  const read = (source) => readOpmlFile(new File([source], 'Archive.opml'), signal);
  const plain = '<?xml version="1.0" encoding="UTF-16"?><opml version="1.1"><head><expansionState>22</expansionState></head>' +
    '<body><outline text="정리"><outline text=""/><outline text="تدقيق" _textFormat="plain"/></outline></body></opml>';
  const legacy = await read(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(plain, 'utf16le')]));
  assert.deepEqual(legacy.summary, { topicCount: 3, hiddenCount: 0 });
  assert.equal(legacy.outline.children[0].label, '');
  assert.equal(legacy.outline.children[1].label, 'تدقيق');
  assert.equal(legacy.notes[0].code, 'opmlFolds');
  assert.equal((await read('<map/>')).issue.code, 'opmlFormat');
  assert.equal((await read('<opml version="2.0"><body/></opml>')).issue.code, 'opmlEmpty');
  assert.equal((await read('<opml version="2.0"><body>\n<outline/></body></opml>')).issue.code, 'opmlTopic');
  assert.equal((await read('<!DOCTYPE opml><opml version="2.0"><body/></opml>')).issue.code, 'dtd');
  await assert.rejects(readOpmlFile(new File(['<opml/>'], 'Cancel.opml'), AbortSignal.abort()), { name: 'AbortError' });
});

test('limits OPML delivery to the active visible topic tree while retaining folded descendants', async () => {
  const signal = new AbortController().signal;
  const { project } = await readOpmlFile(new File([opmlReview], 'Review.opml'), signal);
  const page = project.pages[0], graph = mindMapTopology(page.objects);
  const excluded = [...graph.topics.values()].find(({ label }) => label === 'Entrega').id;
  const hidden = new Set([excluded, ...graph.children.get(excluded).map(({ to }) => to.port.id)]);
  const objects = page.objects.map((item) => hidden.has(item.id) ? { ...item, layerId: 14 } : item);
  objects.push(boxItem(100, 'shape', 'rectangle', { x: 0, y: 300, width: 120, height: 60 }, diagramDefaults, 'ordinary'));
  const output = await exportFigure(objects, { format: 'opml', title: 'Current', layers: [
    { id: 0, name: null }, { id: 14, name: 'Hidden', hidden: true },
  ] }, signal);
  const xml = await output.text();
  assert.match(xml, /text="原本"/);
  assert.doesNotMatch(xml, /Entrega|Versand|ordinary/);
});

test('uses Graphviz geometry for cluster membership, editable record cells and source ports', async () => {
  const viz = await graphvizInstance();
  const plan = planGraphvizDrawing(viz.renderJSON(workflowDot));
  assert.deepEqual([plan.nodeCount, plan.edgeCount, plan.groupCount], [3, 4, 3]);
  const saved = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: plan.objects }));
  const items = Object.fromEntries(saved.objects.filter((item) => item.label).map((item) => [item.label, item]));
  assert.deepEqual(items['入口'].groupIds, [items['处理'].id, items['入口'].id]);
  assert.deepEqual(items['Arrivée'].groupIds, items['入口'].groupIds);
  assert.ok(items['Arrivée'].contours.some(({ role }) => role === 'detail'));
  assert.deepEqual(items['Aprobado'].groupIds, items['待审'].groupIds);
  assert.deepEqual(items['Aprobado'].groupIds.slice(0, -1), items['处理'].groupIds);
  assert.deepEqual(graphvizRecordPorts('{<first> First\\|half|{<left> left|right}|<last> Last}'),
    ['first', 'left', null, 'last']);
  assert.equal(items['Validé'].from.port.id, items['Aprobado'].id);
  assert.equal(items['Validé'].to.port.id, items['مراجعة'].id);
  assert.equal(items['Validé'].strokeStyle, 'dash');
  assert.equal(items['Validé'].startMarker, 'circle');
  assert.equal(items['重试'].to.port.id, items['待审'].id);
  assert.equal(items['再核对'].from.port.id, items['再核对'].to.port.id);
  assert.ok(items['再核对'].waypoints.length > 3);
  const nodes = shapeMap(saved.objects);
  const path = edgePath(items['Validé'], nodes);
  const moved = translateSelection(saved.objects, new Set([items['مراجعة'].id]), 16, 9);
  const next = edgePath(moved.find(({ id }) => id === items['Validé'].id), shapeMap(moved));
  assert.deepEqual(next[0], path[0]);
  assert.deepEqual(next.at(-1), [path.at(-1)[0] + 16, path.at(-1)[1] + 9]);

  const output = await drawioDocument([{ id: 'ports', name: 'Ports', objects: saved.objects }], new AbortController().signal);
  assert.match(output, /value="Aprobado"/);
  assert.match(output, /value="Validé"[^>]+source="[^"]+"[^>]+target="[^"]+"/);
});

test('keeps rounded Graphviz record cells and their named ports through a save and a move', async () => {
  const viz = await graphvizInstance();
  for (const rank of ['TB', 'BT', 'LR', 'RL']) {
    const layout = viz.renderJSON(`digraph {
      rankdir=${rank}
      inbox [shape=Mrecord style=filled fillcolor="#abddcd" label="{<one> Top|{<two> A\\|B|<three> Next}|<four> Last}"]
      start -> inbox:four [label="receive"]
      inbox:two -> finish [label="send"]
    }`);
    const plan = planGraphvizDrawing(layout);
    assert.equal(plan.groupCount, 1, rank);
    assert.deepEqual(plan.notes, []);
    const saved = parseDiagram(await diagramFile(plan).text());
    const frame = saved.objects.find(item => item.groupFrame);
    assert.equal(frame.shape, 'rounded');
    assert.equal(frame.fill, '#abddcd');
    const fields = saved.objects.filter(item => !item.groupFrame && item.groupIds?.includes(frame.id));
    assert.deepEqual(fields.map(item => item.label), ['Top', 'A|B', 'Next', 'Last']);
    const receive = saved.objects.find(item => item.label === 'receive');
    const send = saved.objects.find(item => item.label === 'send');
    assert.equal(receive.to.port.id, fields[3].id);
    assert.equal(send.from.port.id, fields[1].id);
    const before = edgePath(send, shapeMap(saved.objects));
    const moved = translateSelection(saved.objects, new Set([fields[1].id]), 7, 13);
    const after = edgePath(moved.find(item => item.id === send.id), shapeMap(moved));
    assert.deepEqual(after.at(-1), before.at(-1));
    assert.deepEqual(after[0], [before[0][0] + 7, before[0][1] + 13]);
    assert.equal(planGraphvizDrawing(layout, plan.objects.length - 1).issue.code, 'dotCapacity');
  }
});

test('keeps an uncertain rounded record together instead of guessing the field for a port', async () => {
  const viz = await graphvizInstance();
  const source = 'digraph { n [shape=Mrecord label="<x> First|<y> Second"]; n:y -> target }';
  for (const broken of ['missing', 'partial', 'outside', 'extra']) {
    const layout = viz.renderJSON(source);
    const node = layout.objects.find(item => item.name === 'n');
    const line = node._draw_.find(item => item.op === 'L');
    if (broken === 'missing') node._draw_ = node._draw_.filter(item => item !== line);
    if (broken === 'partial') line.points[0][1] += 3;
    if (broken === 'outside') line.points.forEach(point => { point[0] += 1000; });
    if (broken === 'extra') node._draw_.push(line);
    const plan = planGraphvizDrawing(layout);
    assert.equal(plan.groupCount, 0, broken);
    assert.equal(plan.objects[0].label, 'First\nSecond');
    assert.ok(plan.notes.some(item => item.code === 'dotPorts'));
  }
});

test('preserves transparent Graphviz fills and hidden outlines through editable saves', async () => {
  const viz = await graphvizInstance();
  const plan = planGraphvizDrawing(viz.renderJSON(`digraph {
    node [style=filled, shape=box, fillcolor="#297154"]
    clear [fillcolor=transparent]
    empty [fillcolor=none]
    alpha [fillcolor="#2180f000"]
    plain [color=transparent, shape=ellipse]
    zero [penwidth=0]
    solid [color="#203040"]
    plain -> zero
  }`));
  const saved = parseDiagram(await diagramFile(plan).text());
  const scene = figureBoard(saved).filter(({ kind }) => kind === 'shape');
  assert.deepEqual(Object.fromEntries(scene.map(({ labels, paths }) =>
    [labels[0].value, [paths[0].fill, paths[0].stroke]])), {
    clear: ['none', '#000000'], empty: ['none', '#000000'], alpha: ['none', '#000000'],
    plain: ['#297154', 'none'], zero: ['#297154', 'none'], solid: ['#297154', '#203040'],
  });
  assert.deepEqual(plan.notes, []);
  const [edge] = saved.objects.filter(({ kind }) => kind === 'edge');
  assert.equal(edge.from.port.id, saved.objects.find(({ label }) => label === 'plain').id);
  assert.equal(edge.to.port.id, saved.objects.find(({ label }) => label === 'zero').id);
  const partial = planGraphvizDrawing(viz.renderJSON('graph { a [style=filled, fillcolor="#29715480"] }'));
  assert.equal(partial.objects[0].fill, '#297154');
  assert.deepEqual(partial.notes, [{ code: 'dotAppearance', count: 1 }]);
});

test('keeps a named record connection and its caption if DOT omits route and label geometry', async () => {
  const viz = await graphvizInstance();
  const layout = viz.renderJSON('digraph { a [shape=record,label="{<in> Input|<out> Output}"] a:out -> b [label="Sent"] }');
  const [edge] = layout.edges;
  delete edge._draw_;
  delete edge._ldraw_;
  delete edge.pos;
  const plan = planGraphvizDrawing(layout);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const saved = objects.find(item => item.kind === 'edge');
  assert.equal(saved.label, 'Sent');
  assert.equal(saved.from.port.id, objects.find(item => item.label === 'Output').id);
  assert.equal(saved.to.port.id, objects.find(item => item.label === 'b').id);
  assert.ok(plan.notes.some(({ code }) => code === 'dotLabels'));
  edge.label = 'A'.repeat(159) + '🌊';
  assert.equal(planGraphvizDrawing(layout).objects.at(-1).label, 'A'.repeat(159) + '…');
});

test('keeps sibling yEd labels on the same editable node or edge without guessing their positions', () => {
  const classic = legacyGraphml.replace('</y:NodeLabel>', '</y:NodeLabel><y:NodeLabel>Inbox</y:NodeLabel>')
    .replace('</y:EdgeLabel>', '</y:EdgeLabel><y:EdgeLabel/><y:EdgeLabel>&lt;html&gt;Paid&lt;br&gt;today&lt;/html&gt;</y:EdgeLabel>');
  const modern = modernGraphml.replace('<y:Label Text="付款"/>', '<y:Label Text="付款"/><y:Label Text="Pay"/>')
    .replace('<y:Label Text="Oui"/>', '<y:Label Text="Oui"/><y:Label Text="Proceed"/>');
  for (const [source, node, caption, edge, text] of [
    [classic, 0, '收件\nInbox', 5, 'Yes\nPaid\ntoday'], [modern, 1, '付款\nPay', 2, 'Oui\nProceed'],
  ]) {
    const { objects, notes } = planGraphmlDrawing(source);
    assert.equal(objects[node].label, caption);
    assert.equal(objects[edge].label, text);
    assert.equal(objects[edge].labelAnchors, undefined);
    assert.ok(notes.some(({ code }) => code === 'labels'));
  }
});

test('exports free yEd label boxes and a single complete GraphML value in reading order', () => {
  const [a, b, edge] = buildFlow(['Parent', 'Child']);
  const labelAnchors = [{ end: 'from', offset: [10, 45] }, { end: 'center', offset: [0, -9] }, { end: 'to', offset: [-10, -45] }];
  const label = '1 & 2\ncontains\n<3';
  const xml = graphmlDocument([a, b, { ...edge, label, labelAnchors }], 'Labels');
  const boxes = [...xml.matchAll(/<y:EdgeLabel [^>]*modelName="free"[^>]*height="([^"]+)"/gu)];
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every(([, height]) => Number(height) > 0));
  assert.match(xml, /<\/y:PolyLineEdge><\/data><data key="label">1 &amp; 2\ncontains\n&lt;3<\/data>/u);
  const { objects, notes } = planGraphmlDrawing(xml);
  assert.deepEqual(notes, []);
  assert.equal(objects[2].label, label);
  assert.deepEqual(objects[2].labelAnchors, labelAnchors);
  assert.deepEqual([objects[2].from.port.id, objects[2].to.port.id], [a.id, b.id]);
});

test('keeps the current yEd text when an editor changes labels or removes trustworthy placement data', () => {
  const [a, b, edge] = buildFlow(['Parent', 'Child']);
  const labelAnchors = [{ end: 'from', offset: [3, 8] }, { end: 'to', offset: [-4, -6] }];
  const label = 'One\nMany';
  const xml = graphmlDocument([a, b, { ...edge, label, labelAnchors }], 'Labels');
  for (const [changed, text = label] of [
    [xml.replace('>One</y:EdgeLabel>', '>None</y:EdgeLabel>'), 'None\nMany'],
    [xml.replace('>One</y:EdgeLabel>', '>Many</y:EdgeLabel>').replace(/(>Many<\/y:EdgeLabel>.*?)>Many<\/y:EdgeLabel>/u, '$1>One</y:EdgeLabel>'), 'Many\nOne'],
    [xml.replace('>One</y:EdgeLabel>', '></y:EdgeLabel>'), 'Many'],
    [xml.replace(/<data key="label">[^<]*<\/data>/u, '')],
    [xml.replace(/(<y:EdgeLabel [^>]*?)width="[^"]+"/u, '$1width="-5"')],
    [xml.replace(/(<y:EdgeLabel [^>]*?)x="[^"]+"/u, '$1x="1e200"')],
    [xml.replace(/(<y:EdgeLabel [^>]*?)modelName="free"/u, '$1modelName="custom"')],
  ]) {
    assert.notEqual(changed, xml);
    const { objects, notes } = planGraphmlDrawing(changed);
    assert.equal(objects[2].label, text);
    assert.equal(objects[2].labelAnchors, undefined);
    assert.ok(notes.some(({ code }) => code === 'labels'));
  }
});

test('bounds GraphML endpoint metadata and retains complete native captions through the Unicode limit', () => {
  const [a, b, edge] = buildFlow(['Parent', 'Child']);
  const label = ' 😀' + '😀'.repeat(maxDiagramLabel - 3) + ' ';
  const labelAnchors = [{ end: 'from', offset: [15, 8] }];
  const xml = graphmlDocument([a, b, { ...edge, label, labelAnchors }], 'Caption');
  const restored = planGraphmlDrawing(xml);
  assert.equal(restored.objects[2].label, label);
  assert.deepEqual(restored.notes, []);
  assert.equal(restored.objects[2].labelAnchors[0].end, 'from');
  for (const bad of [
    xml.replaceAll(label, label + 'x'),
    xml.replace('>from</data>', '>north</data>'),
    xml.replace('>from</data>', '>from</data><data key="endLabels">to</data>'),
    xml.replace('>from</data>', '>' + 'from,'.repeat(10_000) + 'to</data>'),
  ]) {
    const { objects, notes } = planGraphmlDrawing(bad);
    assert.equal(objects[2].labelAnchors, undefined);
    assert.ok(objects[2].label.endsWith('…'));
    assert.ok(notes.some(({ code }) => code === 'labels'));
  }
});

test('preserves DOT endpoint captions through movement, direction changes and native reload', async () => {
  const viz = await graphvizInstance();
  for (const rank of ['LR', 'TB', 'RL', 'BT']) {
    for (const target of ['b', 'a']) {
      const source = `digraph { rankdir=${rank}; a -> ${target} [label="has", taillabel="1", headlabel="many"] }`;
      const layout = viz.renderJSON(source);
      const plan = planGraphvizDrawing(layout);
      const board = parseDiagram(await diagramFile(plan).text());
      const edge = board.objects.at(-1);
      assert.equal(edge.label, '1\nhas\nmany', source);
      assert.ok(!plan.notes.some(({ code }) => code === 'dotLabels'));
      assert.deepEqual(edge.labelAnchors.map(a => a.end), ['from', 'center', 'to']);
      const before = figureBoard(board).find(drawing => drawing.id === edge.id).labels;
      const raw = layout.edges[0];
      const [left, , , top] = layout.bb.split(',').map(Number);
      for (const [index, field] of ['_tldraw_', '_ldraw_', '_hldraw_'].entries()) {
        const { pt: [x, y], text } = raw[field].find(cmd => cmd.op === 'T');
        assert.equal(before[index].value, text);
        assert.ok(Math.hypot(before[index].x - 40 - (x - left) * 4 / 3, before[index].y - 40 - (top - y) * 4 / 3) < .01);
      }
      for (const end of ['from', 'to']) {
        const objects = translateSelection(board.objects, new Set([edge[end].port.id]), 72, 48);
        const reopened = parseDiagram(await diagramFile({ objects }).text());
        const after = figureBoard(reopened).find(drawing => drawing.id === edge.id).labels;
        assert.equal(after.length, 3);
        for (const [index, line] of after.entries()) {
          const shift = target === 'a' || edge.labelAnchors[index].end === end ? 1 : index === 1 ? .5 : 0;
          assert.ok(Math.hypot(line.x - before[index].x - 72 * shift, line.y - before[index].y - 48 * shift) < .01);
        }
      }
    }
  }
});

test('keeps visible DOT endpoint text but ignores transparent label paint and untrusted positions', async () => {
  const viz = await graphvizInstance();
  const layout = options => viz.renderJSON(`digraph { a -> b [${options}] }`);
  const last = input => planGraphvizDrawing(input).objects.at(-1);
  const painted = last(layout('headlabel="A\\nB", labelfontcolor="#123456", labelfontsize=18'));
  assert.equal(painted.label, 'A\nB');
  assert.equal(painted.fontSize, 24);
  assert.equal(painted.textColor, '#123456');
  assert.deepEqual(painted.labelAnchors.map(a => a.end), ['to', 'to']);
  const hidden = last(layout('headlabel="hidden", label="visible", labelfontcolor=transparent'));
  assert.equal(hidden.label, 'visible');
  assert.equal(hidden.labelAnchors, undefined);
  const bad = layout('headlabel="Kept", taillabel="Top"');
  bad.edges[0]._hldraw_.find(c => c.op === 'T').pt = [Infinity, 4];
  assert.equal(last(bad).label, 'Top\nKept');
  assert.equal(last(bad).labelAnchors, undefined);
  const long = last(layout('headlabel="' + 'x'.repeat(200) + '", label="Original"'));
  assert.equal(long.label, 'Original');
  assert.equal(long.labelAnchors, undefined);
  const data = JSON.parse(await diagramFile(planGraphvizDrawing(layout('headlabel="one"'))).text());
  const edge = data.objects.at(-1);
  const anchor = { end: 'to', offset: [3, 6] };
  for (const invalid of [null, {}, [null], [false], [{ ...anchor, end: 'tail' }], [{ end: 'from' }],
    [{ ...anchor, offset: [1, 2, 3] }], [{ ...anchor, offset: [1, '2'] }], [{ ...anchor, offset: [1e9, 1] }],
    Array(65).fill(anchor)]) {
    edge.labelAnchors = invalid;
    assert.throws(() => parseDiagram(JSON.stringify(data)), /Invalid connector/);
  }
  edge.labelAnchors = [anchor];
  edge.label = 'Changed\nline count';
  assert.equal(parseDiagram(JSON.stringify(data)).objects.at(-1).labelAnchors, undefined);
});

test('keeps anchored labels through text replacement and removes stale positions after changing the rows', async () => {
  const viz = await graphvizInstance();
  const plan = planGraphvizDrawing(viz.renderJSON('digraph { a -> b [taillabel="one", label="owns", headlabel="many"] }'));
  const page = { ...plan, id: 'page' };
  const original = plan.objects.at(-1);
  for (const replacement of ['has', 'has\nseveral', '']) {
    const edits = planDrawingReplacement([page], { text: 'owns', replacement, scope: 'all' });
    const updated = applyDrawingReplacement([page], edits).get(page.id).at(-1);
    assert.equal(updated.label, 'one\n' + replacement + '\nmany');
    assert.deepEqual(updated.labelAnchors, replacement === 'has' ? original.labelAnchors : undefined);
  }
  assert.equal(original.labelAnchors.length, 3);
  const mixed = planGraphvizDrawing(viz.renderJSON('digraph { a -> b [label="has", headlabel="many", labelfontsize=22] }'));
  assert.ok(mixed.notes.some(({ code }) => code === 'dotLabels'));
});

test('exports separate editable PowerPoint text boxes for the ends of a DOT relation', async () => {
  const viz = await graphvizInstance();
  const plan = planGraphvizDrawing(viz.renderJSON('digraph { rankdir=BT; a -> b [label="has", taillabel="1", headlabel="many"] }'));
  const scene = figureBoard(plan);
  const deck = await exportPresentation(plan.objects, scene, figureBounds(scene), { title: 'Relations', slideSize: 'drawing' },
    new Map(), new AbortController().signal);
  const archive = new ZipReader(new BlobReader(deck));
  try {
    const entry = (await archive.getEntries()).find(file => file.filename === 'ppt/slides/slide1.xml');
    const xml = await entry.getData(new TextWriter());
    const captions = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g).filter(box => /<a:t>(1|has|many)<\/a:t>/.test(box));
    assert.equal(captions.length, 3);
    assert.equal(new Set(captions.map(box => box.match(/<a:off [^>]*>/)[0])).size, 3);
    assert.doesNotMatch(xml, /<a:ext [^>]*c[xy]="-/);
  } finally {
    await archive.close();
  }
});

test('keeps only painted Graphviz labels and arrowheads when a connector shaft is invisible', async () => {
  const viz = await graphvizInstance();
  for (const [style, label, marks] of [
    ['color=transparent, label=Status', 'Status', 0],
    ['color=none, xlabel=Outside', 'Outside', 0],
    ['penwidth=0, dir=both, arrowtail=dot, fillcolor="#336699"', '', 2],
    ['color=none, dir=back, fillcolor="#336699", headlabel=End', 'End', 1],
    ['color=none, fillcolor="#336699", arrowhead=onormal, taillabel=Start', 'Start', 0],
  ]) {
    const plan = planGraphvizDrawing(viz.renderJSON(`digraph { A -> B [${style}] }`));
    const board = parseDiagram(await diagramFile(plan).text());
    const last = board.objects.at(-1);
    assert.equal(last.hideShaft, true, style);
    assert.equal(last.label, label);
    const items = translateSelection(board.objects, new Set([last.to.port.id]), 56, 30);
    const art = figureBoard({ ...board, objects: items }).find(item => item.kind === 'edge');
    assert.equal(art.paths.length, marks, style);
    assert.ok(art.paths.every(part => part.stroke === 'none' && part.fill === '#336699'));
    assert.equal(art.labels.map(t => t.value).join('\n'), label);
    if (label) assert.equal(last.labelAnchors.length, 1);
    if (!marks) {
      const restored = { ...last, label: '' };
      const next = parseDiagram(await diagramFile({ objects: [...items.slice(0, -1), restored] }).text());
      assert.equal(next.objects.at(-1).hideShaft, undefined);
      assert.ok(figureBoard(next).find(item => item.kind === 'edge').paths.length);
    }
    const store = JSON.parse(await diagramFile(board).text());
    store.objects.at(-1).hideShaft = 'yes';
    assert.throws(() => parseDiagram(JSON.stringify(store)), /Invalid connector/);
  }
  const invisible = viz.renderJSON('digraph { A -> B [color=none, label=Hidden, fontcolor=transparent] }');
  assert.equal(planGraphvizDrawing(invisible, 2).edgeCount, 0);
  const visible = viz.renderJSON('digraph { A -> B [color="transparent:#334455", headlabel=End] }');
  const line = planGraphvizDrawing(visible).objects.at(-1);
  assert.equal(line.color, '#334455');
  assert.equal(line.hideShaft, undefined);
});

test('does not reinstate invisible DOT paths in slides or after editable exchange', async () => {
  const viz = await graphvizInstance();
  const signal = new AbortController().signal;
  for (const withMarker of [false, true]) {
    const style = withMarker ? 'fillcolor="#336699"' : 'label="No line"';
    const plan = planGraphvizDrawing(viz.renderJSON(`digraph { A -> B [color=transparent, ${style}] }`));
    const board = parseDiagram(await diagramFile(plan).text());
    const scene = figureBoard(board);
    const deck = await exportPresentation(board.objects, scene, figureBounds(scene), { title: 'Links', slideSize: 'drawing' },
      new Map(), signal);
    const archive = new ZipReader(new BlobReader(deck));
    try {
      const entry = (await archive.getEntries()).find(file => file.filename === 'ppt/slides/slide1.xml');
      const slide = await entry.getData(new TextWriter());
      const connection = slide.match(/<p:cxnSp>[\s\S]*?<\/p:cxnSp>/)?.[0];
      assert.ok(connection);
      assert.match(connection, /<a:ln><a:noFill\/><\/a:ln>/);
      assert.match(connection, /<a:stCxn /);
      assert.match(connection, /<a:endCxn /);
      assert.match(slide, withMarker ? /<a:srgbClr val="336699"/ : /<a:t>No line<\/a:t>/);
    } finally {
      await archive.close();
    }
    const draw = await drawioDocument([{ id: 'p1', name: 'Links', objects: board.objects }], signal);
    const graph = graphmlDocument(board.objects, 'Links', signal);
    const excal = excalidrawDocument(board, [], new Map(), signal);
    if (!withMarker) {
      assert.match(draw, /strokeColor=none;[^"]*" edge="1"/);
      assert.match(graph, /<y:LineStyle color="#00000000"/);
      assert.equal(excal.elements.find(e => e.type === 'arrow').strokeColor, 'transparent');
    }
    const drawio = await readDrawioFile(new File([draw], 'Links.drawio'), null, signal);
    const sketch = await readExcalidrawFile(new File([JSON.stringify(excal)], 'Links.excalidraw'), null, signal);
    for (const copy of [planGraphmlDrawing(graph), drawio.project.pages[0], sketch.project.pages[0]]) {
      const edge = copy.objects.find(item => item.kind === 'edge');
      assert.equal(edge.hideShaft, true);
      assert.ok(edge.from.port && edge.to.port);
      assert.equal(edge.label, withMarker ? '' : 'No line');
      const art = figureBoard(copy).find(item => item.kind === 'edge');
      assert.equal(art.paths.length, Number(withMarker));
      if (withMarker) assert.equal(art.paths[0].fill, '#336699');
    }
  }
});

test('omits transparent Graphviz layout edges before counting objects or binding hidden nodes', async () => {
  const viz = await graphvizInstance();
  const layout = viz.renderJSON(`digraph {
    first -> second [color=transparent]
    second -> third [color=none, dir=both]
    third -> spacer [color="#12345600", style=dashed]
    spacer [style=invis]
    first -> third [color="#345678", style=dashed]
  }`);
  const plan = planGraphvizDrawing(layout);
  assert.deepEqual([plan.nodeCount, plan.edgeCount], [3, 1]);
  assert.deepEqual(plan.notes, []);
  assert.equal(planGraphvizDrawing(layout, 4).objects.length, 4);
  assert.equal(planGraphvizDrawing(layout, 3).issue.code, 'dotCapacity');
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const [first, second, third, edge] = objects;
  assert.ok(first.y < second.y && second.y < third.y);
  assert.deepEqual([edge.from.port.id, edge.to.port.id], [first.id, third.id]);
  assert.deepEqual([edge.color, edge.strokeStyle], ['#345678', 'dash']);
});

test('omits zero-width DOT edges only when the arrowheads also have no ink', async () => {
  const viz = await graphvizInstance();
  for (const [options, count] of [
    ['dir=none', 0], ['arrowhead=onormal', 0], ['arrowhead=odot', 0], ['fillcolor=none', 0],
    ['dir=both, arrowhead=odiamond, arrowtail=onormal', 0], ['dir=both, arrowhead=odiamond', 1],
    ['dir=none, label="Status"', 1], ['fillcolor=red', 1], ['dir=back, arrowtail=dot', 1],
  ]) {
    const plan = planGraphvizDrawing(viz.renderJSON(`digraph { a -> b [penwidth=0, ${options}] }`));
    assert.equal(plan.edgeCount, count, options);
    const { objects } = parseDiagram(await diagramFile(plan).text());
    assert.equal(objects.filter(item => item.kind === 'edge').length, count, options);
  }
});

test('retains labelled Graphviz edges and visible strokes or arrow fills', async () => {
  const viz = await graphvizInstance();
  for (const attributes of [
    'color=none, label="Status"', 'color=none, xlabel="Status"', 'color=none, headlabel="Status"',
    'color=none, taillabel="Status"', 'color=none, fillcolor=red', 'color=none, dir=back, fillcolor=red',
    'color="transparent:red"', 'color="#12345601"', 'color="#12345680", style=dashed',
  ]) {
    const plan = planGraphvizDrawing(viz.renderJSON(`digraph { a -> b [${attributes}] }`));
    assert.equal(plan.edgeCount, 1, attributes);
    const { objects } = parseDiagram(await diagramFile(plan).text());
    const edge = objects.find(({ kind }) => kind === 'edge');
    assert.ok(edge, attributes);
    if (attributes.includes(', label=') || attributes.includes(', xlabel=')) assert.equal(edge.label, 'Status');
    if (attributes.includes('style=dashed')) assert.deepEqual([edge.color, edge.strokeStyle], ['#123456', 'dash']);
    if (attributes.includes('fillcolor=red')) assert.equal(attributes.includes('back') ? edge.startMarker : edge.endMarker, 'triangle');
  }
});

test('distinguishes DOT source, preserves undirected edges and reports capacity before insertion', async () => {
  assert.equal(isGraphvizText('/* sample */\nstrict graph { a -- b }'), true);
  assert.equal(isGraphvizText('graph LR\n a --> b'), false);
  assert.equal(isGraphvizText('graph TD\n A[输入] --> B[输出]'), false);
  assert.equal(isGraphvizText('```dot\n'+ workflowDot + '\n```'), true);
  const viz = await graphvizInstance();
  const layout = viz.renderJSON('strict graph { a -- b [style=dotted]; b -- b; a -- h [style=invis]; h [style=invis] }');
  const plan = planGraphvizDrawing(layout);
  assert.deepEqual([plan.nodeCount, plan.edgeCount], [2, 2]);
  assert.ok(plan.objects.filter(({ kind }) => kind === 'edge').every(({ endMarker, startMarker }) =>
    endMarker === 'none' && startMarker === 'none'));
  assert.equal(plan.objects.find(({ strokeStyle }) => strokeStyle === 'dot').kind, 'edge');
  assert.equal(planGraphvizDrawing(viz.renderJSON(workflowDot), 6).issue.code, 'dotCapacity');
  assert.equal(planGraphvizDrawing(viz.renderJSON('graph {}')).issue.code, 'dotEmpty');
});

test('projects D2 layouts into independently movable table rows with exact ordered relationships', async () => {
  const compiler = new D2();
  try {
    const { diagram, graph } = await compiler.compile(layeredLedgerD2, { layout: 'elk' });
    const plan = planD2Drawing(diagram, graph);
    assert.deepEqual([plan.tableCount, plan.fieldCount, plan.edgeCount], [2, 5, 2]);
    const { objects } = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: plan.objects }));
    const labels = new Map(objects.map((item) => [item.label, item]));
    const record = labels.get('reviewer_id  ·  int  ·  [FK]');
    const primary = labels.get('id  ·  int  ·  [PK]');
    const links = [labels.get('Reviewed by'), labels.get('Archived by')];
    const byId = new Map(objects.map((item) => [item.id, item]));
    assert.equal(links[0].from.port.id, record.id);
    assert.equal(byId.get(links[0].to.port.id).label, primary.label);
    assert.equal(byId.get(links[0].to.port.id).groupIds[0], labels.get('Reviewers').id);
    assert.equal(byId.get(links[1].from.port.id).groupIds[0], labels.get('Invoices').id);
    assert.equal(byId.get(links[1].to.port.id).label, 'name  ·  text  ·  [UNQ]');
    assert.equal(links[1].endMarker, 'none');
    const scene = figureScene(objects);
    const frame = scene.findIndex(({ id }) => id === labels.get('Ledger').id);
    assert.ok(frame >= 0 && frame < scene.findIndex(({ id }) => id === links[0].id));
    const start = edgePath(links[0], shapeMap(objects));
    const tableId = labels.get('Invoices').id;
    const selection = new Set(objects.filter(({ groupIds }) => groupIds?.includes(tableId)).map(({ id }) => id));
    const moved = translateSelection(objects, selection, 27, -15);
    const next = edgePath(moved.find(({ id }) => id === links[0].id), shapeMap(moved));
    assert.deepEqual(next[0], [start[0][0] + 27, start[0][1] - 15]);
    assert.deepEqual(next.at(-1), start.at(-1));
    assert.equal(moved.find(({ label }) => label === 'Ledger').x, labels.get('Ledger').x);
    const file = await drawioDocument([{ id: 'schema', name: 'Schema overview', objects: moved }], new AbortController().signal);
    const reopened = await readDrawioFile(new File([file], 'Schema.drawio'), null, new AbortController().signal);
    const output = reopened.project.pages[0].objects;
    const edge = output.find(({ label }) => label === 'Reviewed by');
    assert.equal(output.find(({ id }) => id === edge.from.port.id).label, record.label);
    assert.equal(output.find(({ id }) => id === edge.to.port.id).label, primary.label);
    const reopenedFrame = output.find(({ label }) => label === 'Ledger');
    assert.equal(reopenedFrame.groupFrame, true);
    assert.match(file, /value="Invoices"[^>]+strataGroupFrame=1;verticalAlign=top/);
    const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: 'Database' }, new Map(), new AbortController().signal);
    const zip = new ZipReader(new BlobReader(deck));
    try {
      const page = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
      const xml = await page.getData(new TextWriter());
      for (const title of ['Ledger', 'Invoices', 'Reviewers']) {
        const block = xml.match(/<p:sp>[^]*?<\/p:sp>/g).find((item) => item.includes('<a:t>' + title + '</a:t>'));
        assert.match(block, /<a:bodyPr[^>]*tIns="[1-9]\d*"[^>]*anchor="t"/);
      }
    } finally { await zip.close(); }
    assert.equal(planD2Drawing(diagram, graph, 3).issue.code, 'd2Capacity');
    const sheet = planD2Drawing(diagram.layers[0], graph.layers[0]);
    assert.equal(sheet.edgeCount, 1);
    assert.ok(sheet.objects.some(({ label }) => label === '审核'));
  } finally {
    await compiler.dispose();
  }
});

test('retains D2 sequence lifelines, independent scopes and original message points across a tall activation', async () => {
  const compiler = new D2();
  try {
    for (const [source, count, pieces] of [
      [sequenceD2, 5, 3], [nestedSequenceD2, 7, 4], [longSequenceD2, 30, 4],
    ]) {
      const { diagram, graph } = await compiler.compile(source, { layout: 'elk' });
      const plan = planD2Drawing(diagram, graph);
      assert.equal(plan.issue, undefined);
      assert.deepEqual(plan.notes, []);
      const { objects } = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: plan.objects }));
      const nodes = shapeMap(objects);
      const messages = objects.filter(({ kind }) => kind === 'edge');
      const authored = diagram.connections.filter(({ label }) => label);
      assert.equal(messages.length, count);
      const lifelines = objects.filter((shape) => shape.strokeStyle === 'dash' && shape.contours?.length === 1 &&
        shape.contours[0].commands.length === 2 && shape.contours[0].commands[0].values[0] === shape.contours[0].commands[1].values[0]);
      assert.equal(lifelines.length, pieces);
      for (const [index, original] of authored.entries()) {
        const copy = messages[index];
        assert.equal(copy.label, original.label);
        assert.ok(copy.from.port && copy.to.port);
        assert.equal(copy.strokeStyle === 'dash', original.strokeDash > 0);
        const positions = edgePath(copy, nodes);
        assert.equal(positions.length, original.route.length);
        original.route.forEach(({ x, y }, at) => {
          assert.ok(Math.hypot(positions[at][0] - x, positions[at][1] - y) < .00001, original.label);
        });
      }
      assert.equal(planD2Drawing(diagram, graph, objects.length - 1).issue.code, 'd2Capacity');
      if (source === nestedSequenceD2) {
        const first = messages.find(({ label }) => label === 'Ouvrir');
        const second = messages.find(({ label }) => label === 'Second scope');
        assert.notEqual(first.from.port.id, second.from.port.id);
        const outer = messages.find(({ label }) => label === 'External scope');
        assert.equal(nodes.get(outer.from.port.id).label, 'Étude');
        assert.equal(nodes.get(outer.to.port.id).label, 'Same board');
      }
      if (source === longSequenceD2) {
        assert.equal(objects.filter(({ groupFrame }) => groupFrame).length, 2);
        assert.notEqual(messages[0].to.port.id, messages.at(-1).from.port.id);
        assert.equal(nodes.get(messages[0].to.port.id).groupIds.at(-1), nodes.get(messages.at(-1).from.port.id).groupIds.at(-1));
      }
    }
  } finally {
    await compiler.dispose();
  }
});

test('identifies D2 sources without reinterpreting existing graph and outline inputs', () => {
  assert.equal(isD2Text(ledgerD2), true);
  assert.equal(isD2Text(sequenceD2), true);
  assert.equal(isD2Text('digraph {prepare -> finish}'), false);
  assert.equal(isD2Text('Prepare\nCheck\nDeliver'), false);
  assert.equal(isD2Text('# Instructions\n\n- Review report'), false);
  assert.equal(isD2Text('flowchart TD\n  A --> B'), false);
  const fenced = '\n```d2\nitem: {\n  shape: circle\n}\n```';
  assert.equal(isD2Text(fenced), true);
  assert.equal(d2Source(fenced), '\n\nitem: {\n  shape: circle\n}');
});

test('imports typed Mermaid ER tables, preserves all four cardinalities and moves one grouped entity', async () => {
  assert.ok(isMermaidErText(invoiceEr));
  assert.ok(isMermaidErText('%% note\n---\ntitle: demo\n---\n' + invoiceEr));
  assert.ok(!isMermaidErText('flowchart LR\nA --> B'));
  const plan = planMermaidEr(invoiceEr);
  const { objects } = plan;
  assert.deepEqual([plan.nodeCount, plan.fieldCount, plan.edgeCount], [3, 7, 2]);
  const fields = objects.filter(({ groupIds, groupFrame }) => groupIds?.length && !groupFrame);
  assert.equal(fields.length, 7);
  assert.ok(fields.some(({ label }) => label === 'amount  ·  decimal(12,2)'));
  assert.ok(fields.some(({ note }) => note === 'optionnel'));
  const invoice = objects.find(({ label }) => label === '发票 Invoice');
  const [places, reviews] = objects.filter(({ kind }) => kind === 'edge');
  assert.deepEqual([places.startMarker, places.endMarker, reviews.startMarker, reviews.endMarker],
    ['er-exact-one', 'er-zero-many', 'er-zero-one', 'er-one-many']);
  assert.equal(reviews.strokeStyle, 'dash');
  const start = edgePath(reviews, shapeMap(objects));
  const dx = 23, dy = 36;
  const changed = translateSelection(objects, expandGroups(objects, new Set([invoice.id])), dx, dy);
  const result = parseDiagram(await diagramFile({ objects: changed }).text()).objects;
  const line = result.find(({ id }) => id === reviews.id);
  assert.deepEqual(line.to.port, reviews.to.port);
  const after = edgePath(line, shapeMap(result));
  assert.deepEqual(after.at(-1), start.at(-1).map((position, i) => position + [dx, dy][i]));
  assert.equal(line.endMarker, 'er-one-many');
  assert.deepEqual(after[0], start[0]);
});

test('keeps Mermaid ER aliases, recursive groups, self-relationships and original error lines', () => {
  const fenced = ['\x60\x60\x60mermaid', nestedEr, '\x60\x60\x60'].join('\r\n');
  assert.ok(isMermaidErText(fenced));
  const plan = planMermaidEr(fenced);
  assert.deepEqual([plan.nodeCount, plan.groupCount, plan.fieldCount, plan.edgeCount], [3, 2, 3, 3]);
  const publisher = plan.objects.find(({ label }) => label === 'SUPPLY');
  const groupTitle = plan.objects.find(({ kind, label }) => kind === 'text' && label === 'Catalogue local');
  const child = plan.objects.find(({ label }) => label === 'Éditeur');
  const [publishes, mentors, works] = plan.objects.filter(({ kind }) => kind === 'edge');
  assert.equal(publishes.from.port.id, publisher.id);
  assert.equal(publishes.to.port.id, groupTitle.groupIds.at(-1));
  assert.equal(mentors.from.port.id, child.id);
  assert.equal(mentors.to.port.id, child.id);
  assert.equal(mentors.strokeStyle, 'dash');
  assert.equal(mentors.endMarker, 'er-zero-many');
  assert.equal(works.startMarker, 'er-one-many');
  assert.equal(works.endMarker, 'er-zero-one');
  assert.equal(works.label, 'works %% remotely');
  assert.equal(child.fill, '#eeffff');
  assert.ok(plan.objects.some(({ label }) => label === 'id  ·  uuid  ·  [PK, FK]'));
  assert.deepEqual(planMermaidEr('Guide\n~~~mermaid\nerDiagram\nA |--o{ B : misplaced\n~~~').issue,
    { code: 'erRelation', line: 4, detail: undefined });
  assert.equal(planMermaidEr('erDiagram\nPerson {\n  int id').issue.line, 2);
  assert.equal(planMermaidEr(invoiceEr, 11).issue.code, 'capacity');
});

test('keeps longer entity tables inside native box dimensions without dropping fields', () => {
  const lines = Array.from({ length: 82 }, (_, index) => '  integer field_' + (index + 1));
  const { objects, fieldCount } = planMermaidEr(['erDiagram', 'PAGE {', ...lines, '}'].join('\n'));
  assert.equal(fieldCount, 82);
  const [frame, ...fields] = objects;
  assert.equal(fields.length, fieldCount);
  assert.ok(frame.height <= 1800);
  assert.equal(new Set(fields.map(({ x }) => x)).size, 2);
  assert.ok(fields.every(({ y, height }) => y + height <= frame.y + frame.height));
  assert.ok(fields.at(-1).label.includes('field_82'));
  assert.equal(parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects })).objects.length, fieldCount + 1);
});

test('keeps editable relationship styles across draw.io, GraphML, Excalidraw and PowerPoint', async () => {
  const { objects } = planMermaidEr(invoiceEr);
  const signal = AbortSignal.timeout(4000);
  const edges = (items) => items.filter(({ kind }) => kind === 'edge').map(({ startMarker, endMarker, strokeStyle, from, to }) => {
    assert.ok(from.port && to.port);
    return [startMarker, endMarker, strokeStyle];
  });
  const original = edges(objects);
  const xml = await drawioFigure(objects, 'Invoice', signal);
  assert.match(xml, /startArrow=ERzeroToOne;[^"]*endArrow=ERoneToMany;/);
  const { project: drawio } = await readDrawioFile(new File([xml], 'Invoice.drawio'), null, signal);
  assert.deepEqual(edges(drawio.pages[0].objects), original);
  const graphml = graphmlDocument(objects, 'Invoice', signal);
  assert.match(graphml, /source="crows_foot_one_mandatory" target="crows_foot_many_optional"/);
  assert.deepEqual(edges(planGraphmlDrawing(graphml).objects), original);
  const external = excalidrawDocument({ objects, layers: defaultDiagramLayers }, [], new Map(), signal);
  assert.equal(external.source, 'FellowEra');
  assert.deepEqual(external.elements.filter(({ type }) => type === 'arrow').map(({ startArrowhead, endArrowhead }) =>
    [startArrowhead, endArrowhead]), [['cardinality_exactly_one', 'cardinality_zero_or_many'], ['cardinality_zero_or_one', 'cardinality_one_or_many']]);
  const elements = new Map(external.elements.map((item) => [item.id, item]));
  for (const label of external.elements.filter(({ type }) => type === 'text')) {
    assert.equal(label.fontFamily, 2);
    const host = elements.get(label.containerId);
    if (host?.type === 'rectangle') assert.ok(label.width >= host.width - 12);
  }
  const title = external.elements.find(({ text }) => text === '发票 Invoice');
  assert.equal(title.verticalAlign, 'top');
  const opened = await readExcalidrawFile(new File([JSON.stringify(external)], 'Invoice.excalidraw'), null, signal);
  assert.deepEqual(edges(opened.project.pages[0].objects), original);
  const optional = markerPath([[0, 0], [60, 0]], 'er-zero-many', '#112233', 2);
  assert.ok(optional.trim > 12);
  assert.ok(optional.part.d.includes('C') && optional.part.fill === 'none');
  assert.deepEqual(optional.attachment.point, [60 - optional.trim, 0]);
  const scene = figureScene(objects);
  assert.equal(scene.find(({ id, kind, paths }) => kind === 'edge' && id === objects.at(-1).id && paths.length >= 3)?.paths[0].dash.length, 2);
  const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: 'Invoice', slideSize: 'drawing' }, new Map(), signal);
  const zip = new ZipReader(new BlobReader(deck));
  try {
    const [slide] = (await zip.getEntries()).filter(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const xml = await slide.getData(new TextWriter());
    const names = new Map([...xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]+)"/g)].map(([, id, name]) => [id, name]));
    const bindings = [...xml.matchAll(/<a:stCxn id="(\d+)" idx="0"\/><a:endCxn id="(\d+)" idx="0"\/>/g)];
    assert.deepEqual(bindings.map(([, source, target]) => [names.get(source), names.get(target)]),
      [['Exactly one', 'Zero or more'], ['Zero or one', 'One or more']]);
    assert.match(xml, /<a:prstDash val="dash"\/>/);
  } finally { await zip.close(); }
});

test('imports a composite DBML foreign key as one connector with ordered typed columns', () => {
  const plan = planDbmlDrawing(ledgerDbml);
  assert.deepEqual([plan.tableCount, plan.fieldCount, plan.edgeCount, plan.compositeCount], [2, 6, 1, 1]);
  const { objects } = plan;
  const edge = objects.find(({ kind }) => kind === 'edge');
  const nodes = shapeMap(objects);
  assert.equal(nodes.get(edge.from.port.id).label, 'ledger.entries');
  assert.equal(nodes.get(edge.to.port.id).label, 'ledger.accounts');
  assert.equal(nodes.get(edge.to.port.id).note, 'Primary key: tenant, id');
  assert.deepEqual([edge.startMarker, edge.endMarker], ['er-one-many', 'er-zero-one']);
  const labels = edge.databaseRelation.pairs.map((pair) => pair.map((id) => nodes.get(id).label));
  assert.deepEqual(labels, [['tenant  ·  varchar(12)  ·  [FK]', 'tenant  ·  varchar(12)  ·  [PK]'],
    ['account_id  ·  integer  ·  [FK, NULL]', 'id  ·  integer  ·  [PK]']]);
  assert.equal(edge.databaseRelation.onDelete, 'cascade');
  assert.equal(objects.find(({ label }) => label.startsWith('note  ·')).note, '对账 · révision');

  const before = edgePath(edge, nodes);
  const account = nodes.get(edge.to.port.id);
  const moved = translateSelection(objects, new Set(objects.filter((item) =>
    item.id === account.id || item.databaseColumn === account.id).map(({ id }) => id)), 24, 36);
  assert.deepEqual(edgePath(edge, shapeMap(moved)).at(-1), [before.at(-1)[0] + 24, before.at(-1)[1] + 36]);
  assert.equal(databaseRelationText(edge, shapeMap(moved)), databaseRelationText(edge, nodes));
  assert.equal(planDbmlDrawing(ledgerDbml, 8).issue.code, 'dbmlCapacity');
});

test('reads aliased, inline and recursive DBML relationships and selects the original failing line', () => {
  const { objects } = planDbmlDrawing(aliasDbml);
  const nodes = shapeMap(objects);
  const edges = objects.filter(({ kind }) => kind === 'edge');
  assert.equal(edges.length, 2);
  const [one, self] = edges;
  assert.equal(nodes.get(one.from.port.id).label, 'registre.客户');
  assert.equal(nodes.get(one.to.port.id).label, 'registre.détail');
  assert.ok(databaseRelationText(one, nodes).includes('客户号  ·  integer  ·  [FK, NULL]'));
  assert.deepEqual([one.startMarker, one.endMarker], ['er-zero-one', 'er-exact-one']);
  assert.equal(self.from.port.id, self.to.port.id);
  assert.deepEqual([self.startMarker, self.endMarker], ['er-zero-one', 'er-one-many']);
  const fence = '\x60\x60\x60';
  const fenced = ['', fence + 'dbml', brokenDbml.replace(/\n/g, '\r\n'), fence].join('\r\n');
  assert.equal(isDbmlText(fenced), true);
  assert.deepEqual(planDbmlDrawing(dbmlSource(fenced)).issue, { code: 'dbmlSyntax', line: 16 });
  assert.deepEqual(planDbmlDrawing('Project empty {\n database_type: "PostgreSQL"\n}').issue, { code: 'dbmlEmpty' });
  assert.equal(isDbmlText(ledgerDbml), true);
  assert.equal(isDbmlText(aliasDbml), true);
  assert.equal(isDbmlText('Table of contents\nPrepare\nReview'), false);
});

test('remaps composite DBML associations while cloning and invalidates incomplete selections as a unit', async () => {
  const { objects } = planDbmlDrawing(ledgerDbml);
  const edge = objects.at(-1);
  const { copies, ids } = cloneDiagramItems(objects, objects, 40, 30);
  const copy = copies.at(-1);
  const pairs = edge.databaseRelation.pairs.map((pair) => pair.map((id) => ids.get(id)));
  assert.deepEqual(copy.databaseRelation.pairs, pairs);
  const archive = await packDrawingFile('project', [{ name: 'Ledger', objects: [...objects, ...copies] }], new Map());
  const { entries } = await openDrawingFile(new File([archive], 'Ledger.strata-diagram'));
  assert.deepEqual(entries[0].objects.at(-1).databaseRelation.pairs, pairs);

  const withoutRow = removeItems(objects, new Set([edge.databaseRelation.pairs[0][1]]));
  assert.equal(withoutRow.at(-1).databaseRelation, undefined);
  assert.equal(withoutRow.at(-1).to.port.id, edge.to.port.id);
  assert.equal(cloneDiagramItems([edge], objects, 0, 0, shapeMap(objects)).copies[0].databaseRelation, undefined);
  const detached = { ...edge, from: { point: edge.from.point } };
  assert.equal(pruneDatabaseBindings([...objects.slice(0, -1), detached]).at(-1).databaseRelation, undefined);
  const mismatched = { ...edge, databaseRelation: { pairs: [[edge.databaseRelation.pairs[0][1], edge.databaseRelation.pairs[0][0]]] } };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [...objects.slice(0, -1), mismatched] })),
    /unrelated table or column/);
});

test('keeps composite database mappings in editable draw.io and PowerPoint delivery', async () => {
  const { objects } = planDbmlDrawing(ledgerDbml);
  const edge = objects.at(-1);
  edge.databaseRelation.note = '<Pair> & review\nLine 2';
  const signal = AbortSignal.timeout(4000);
  const xml = await drawioFigure(objects, 'Ledger', signal);
  assert.match(xml, /UserObject[^>]+label="entry_account"[^>]+strataDatabase=/);
  assert.match(xml, /startArrow=ERoneToMany;[^"]+endArrow=ERzeroToOne;/);
  const opened = await readDrawioFile(new File([xml], 'Ledger.drawio'), null, signal);
  assert.deepEqual(opened.notes, []);
  const roundtrip = opened.project.pages[0].objects;
  const reopened = roundtrip.find((item) => item.kind === 'edge');
  assert.equal(databaseRelationText(reopened, shapeMap(roundtrip)), databaseRelationText(edge, shapeMap(objects)));
  const stale = xml.replace('&quot;s' + edge.databaseRelation.pairs[1][1] + '&quot;', '&quot;missing&quot;');
  const withWarning = await readDrawioFile(new File([stale], 'Missing cell.drawio'), null, signal);
  assert.ok(withWarning.notes.some(({ code }) => code === 'databaseBindings'));
  assert.equal(withWarning.project.pages[0].objects.find((item) => item.kind === 'edge').databaseRelation, undefined);
  const scene = figureScene(objects);
  const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: 'Ledger', slideSize: 'drawing' }, new Map(), signal);
  const archive = new ZipReader(new BlobReader(deck));
  try {
    const slide = (await archive.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const xml = await slide.getData(new TextWriter());
    assert.equal(xml.match(/<p:cxnSp>/g)?.length, 1);
    assert.match(xml, /descr="[^"]+tenant[^"]+account_id[^"]+On delete: cascade[^"]+&lt;Pair&gt; &amp; review/);
    assert.match(xml, /<a:stCxn id="\d+" idx="0"\/><a:endCxn id="\d+" idx="0"\/>/);
  } finally { await archive.close(); }
});

test('reads a PostgreSQL dump with two ordered column pairs and editable source notes', async () => {
  const plan = await planPostgresDrawing(pgDumpSql);
  assert.equal(plan.issue, undefined);
  assert.deepEqual([plan.tableCount, plan.fieldCount, plan.edgeCount, plan.compositeCount], [2, 6, 1, 1]);
  assert.deepEqual(plan.notes, []);
  const nodes = shapeMap(plan.objects);
  const edge = plan.objects.find(({ kind }) => kind === 'edge');
  assert.equal(edge.label, 'entry_account');
  assert.deepEqual([edge.startMarker, edge.endMarker], ['er-zero-many', 'er-zero-one']);
  assert.equal(nodes.get(edge.from.port.id).label, 'ledger.entries');
  assert.equal(nodes.get(edge.to.port.id).label, 'ledger.accounts');
  assert.match(nodes.get(edge.to.port.id).note, /简要台账\nPrimary key: tenant, id/);
  assert.equal(plan.objects.find(({ label }) => label.includes('révision')).note, '对账 · révision');
  assert.deepEqual(edge.databaseRelation.pairs.map((pair) => pair.map((id) => nodes.get(id).label)), [
    ['tenant  ·  varchar(12)  ·  [FK]', 'tenant  ·  varchar(12)  ·  [PK]'],
    ['account_id  ·  integer  ·  [FK, NULL]', 'id  ·  integer  ·  [PK]'],
  ]);
  assert.equal(edge.databaseRelation.onDelete, 'cascade');
  assert.equal(edge.databaseRelation.note, 'Keep both keys\nSQL line 18');
  assert.equal((await planPostgresDrawing(ledgerSql, 8)).issue.code, 'postgresCapacity');
});

test('infers PostgreSQL inline, grouped and unique relationships after table and field updates', async () => {
  const source = [
    'SET search_path TO ledger, public;',
    'CREATE TABLE "帐户" ("代码" text PRIMARY KEY, unused int);',
    'CREATE TABLE accounts (id int PRIMARY KEY);',
    'CREATE TABLE entries (account text REFERENCES "帐户", owner int CONSTRAINT owner_fk REFERENCES accounts(id) NOT ENFORCED);',
    'CREATE UNIQUE INDEX entry_account ON entries (account);',
    'ALTER TABLE entries ALTER COLUMN account SET NOT NULL;',
    'ALTER TABLE "帐户" RENAME COLUMN "代码" TO "编号";',
    'ALTER TABLE "帐户" RENAME TO "客户";',
    'ALTER TABLE "客户" DROP COLUMN unused CASCADE;',
    "COMMENT ON COLUMN ledger.\"客户\".\"编号\" IS 'Étiquette';",
  ].join('\n');
  const plan = await planPostgresDrawing(source);
  assert.deepEqual(plan.notes, []);
  const nodes = shapeMap(plan.objects);
  const edges = plan.objects.filter(({ kind }) => kind === 'edge');
  assert.equal(edges.length, 2);
  const aimed = edges.find((edge) => nodes.get(edge.to.port.id).label === 'ledger.客户');
  assert.deepEqual([aimed.startMarker, aimed.endMarker], ['er-zero-one', 'er-exact-one']);
  assert.equal(nodes.get(aimed.databaseRelation.pairs[0][1]).note, 'Étiquette');
  assert.equal(edges.find(({ label }) => label === 'owner_fk').strokeStyle, 'dash');
  assert.ok(!plan.objects.some(({ label }) => label.includes('unused')));
});

test('updates PostgreSQL cardinality after renaming and dropping schema-local unique indexes', async () => {
  const source = [
    'CREATE TABLE company (id integer PRIMARY KEY);',
    ...['west', 'east'].flatMap((schema) => [
      `CREATE TABLE ${schema}.office (company_id integer NOT NULL REFERENCES company);`,
      `CREATE UNIQUE INDEX "One office" ON ${schema}.office (company_id);`,
    ]),
    'SET search_path TO east, west, public;',
    'ALTER INDEX "One office" RENAME TO "Former office";',
    'DROP INDEX IF EXISTS missing, east."Former office";',
  ].join('\n');
  const plan = await planPostgresDrawing(source);
  const nodes = shapeMap(plan.objects);
  const links = plan.objects.filter(({ databaseRelation }) => databaseRelation);
  assert.deepEqual(links.map((edge) => [
    nodes.get(edge.from.port.id).label, edge.startMarker, nodes.get(edge.databaseRelation.pairs[0][0]).label,
  ]), [
    ['west.office', 'er-zero-one', 'company_id  ·  integer  ·  [FK, UK]'],
    ['east.office', 'er-zero-many', 'company_id  ·  integer  ·  [FK]'],
  ]);
  assert.deepEqual(plan.notes, []);
});

test('transfers a PostgreSQL index to its owning constraint without leaving duplicate keys', async () => {
  const source = [
    'CREATE TABLE company (id integer PRIMARY KEY);',
    'CREATE TABLE office (owner integer REFERENCES company);',
    'CREATE UNIQUE INDEX by_owner ON office (owner);',
    'ALTER TABLE office ADD CONSTRAINT owner_key UNIQUE USING INDEX by_owner;',
    'ALTER TABLE office DROP CONSTRAINT owner_key;',
  ].join('\n');
  const plan = await planPostgresDrawing(source);
  assert.deepEqual(plan.notes, []);
  assert.equal(plan.objects.find(({ databaseRelation }) => databaseRelation).startMarker, 'er-zero-many');
  assert.equal(plan.objects.find(({ label }) => label.startsWith('owner ')).label, 'owner  ·  integer  ·  [FK, NULL]');
});

test('resolves index names separately from foreign keys and honours the first matching schema', async () => {
  const source = [
    'CREATE TABLE company (id integer PRIMARY KEY);',
    'CREATE TABLE west.office (owner integer REFERENCES company, deputy integer CONSTRAINT assignment REFERENCES company);',
    'CREATE TABLE east.office (id integer);',
    'CREATE UNIQUE INDEX assignment ON west.office (owner);',
    'CREATE UNIQUE INDEX IF NOT EXISTS assignment ON west.office (deputy);',
    'CREATE INDEX assignment ON east.office (id);',
    'SET search_path TO east, west, public;',
    'DROP INDEX assignment;',
    'ALTER TABLE west.office DROP CONSTRAINT assignment;',
  ].join('\n');
  const plan = await planPostgresDrawing(source);
  assert.deepEqual(plan.objects.filter(({ databaseRelation }) => databaseRelation).map((edge) => edge.startMarker), ['er-zero-one']);
  assert.equal(plan.objects.find(({ label }) => label.startsWith('deputy ')).label, 'deputy  ·  integer  ·  [NULL]');
});

test('drops only PostgreSQL foreign keys tied to the removed candidate key, even after recreation', async () => {
  const source = [
    'CREATE TABLE station (id integer PRIMARY KEY, code integer, zone integer, name text);',
    'CREATE UNIQUE INDEX name_idx ON station (name);',
    'ALTER TABLE station ADD CONSTRAINT station_zone UNIQUE (zone, code);',
    'CREATE TABLE route (origin int REFERENCES station, terminal int REFERENCES station(id),',
    '  location text REFERENCES station(name), area integer, stop integer,',
    '  FOREIGN KEY (stop, area) REFERENCES station(code, zone));',
  ];
  async function check(expected) {
    const plan = await planPostgresDrawing(source.join('\n'));
    assert.deepEqual(plan.notes, []);
    const nodes = shapeMap(plan.objects);
    assert.deepEqual(plan.objects.filter(o => o.databaseRelation)
      .map(o => nodes.get(o.databaseRelation.pairs[0][0]).label.split('  ·  ')[0]), expected);
    return nodes;
  }
  await check(['origin', 'terminal', 'location', 'stop']);
  source.push('ALTER TABLE station DROP CONSTRAINT station_zone CASCADE;', 'ALTER TABLE station ADD UNIQUE (code, zone);');
  await check(['origin', 'terminal', 'location']);
  source.push('DROP INDEX name_idx CASCADE;', 'CREATE UNIQUE INDEX name_idx ON station(name);');
  await check(['origin', 'terminal']);
  source.push('ALTER TABLE station DROP CONSTRAINT station_pkey CASCADE;');
  const fields = await check([]);
  assert.equal([...fields.values()].find(o => o.label.startsWith('id  ·')).label, 'id  ·  integer');
  source.push('ALTER TABLE station ALTER COLUMN id DROP NOT NULL;');
  const changed = await check([]);
  assert.equal([...changed.values()].find(o => o.label.startsWith('id  ·')).label, 'id  ·  integer  ·  [NULL]');
  source.push('ALTER TABLE station ADD PRIMARY KEY (id);');
  await check([]);
});

test('preserves references on a redundant index drop and tracks the key through ownership and renaming', async () => {
  const source = [
    'CREATE TABLE station(code int);',
    'CREATE UNIQUE INDEX first_code ON station(code);',
    'CREATE UNIQUE INDEX second_code ON station(code);',
    'CREATE TABLE route(code int REFERENCES station(code));',
    'ALTER TABLE station ADD CONSTRAINT station_code UNIQUE USING INDEX first_code;',
    'DROP INDEX second_code CASCADE;',
  ];
  const kept = await planPostgresDrawing(source.join('\n'));
  assert.equal(kept.objects.filter(o => o.databaseRelation).length, 1);
  source.push('ALTER INDEX station_code RENAME TO renamed_code;', 'ALTER TABLE station DROP CONSTRAINT renamed_code CASCADE;');
  const dropped = await planPostgresDrawing(source.join('\n'));
  assert.deepEqual(dropped.notes, []);
  assert.equal(dropped.objects.filter(o => o.databaseRelation).length, 0);
});

test('keeps PostgreSQL types and MATCH FULL cardinality and reports skipped source data', async () => {
  const source = [
    'CREATE TABLE ledger.accounts (tenant text, id integer, PRIMARY KEY (tenant, id));',
    'CREATE TABLE ledger.entries (tenant text NOT NULL, account integer, signed_at timestamp(0) WITH TIME ZONE,',
    '   credit numeric(8, -1)[], elapsed interval DAY TO SECOND(3), symbol ledger."Tag"[],',
    '   CONSTRAINT full_pair FOREIGN KEY (tenant, account) REFERENCES ledger.accounts MATCH FULL ON UPDATE RESTRICT,',
    '   CONSTRAINT missing FOREIGN KEY (account) REFERENCES other.table_here(id));',
    "INSERT INTO ledger.entries (tenant, account) VALUES ('hidden sample', 42);",
    'CREATE VIEW ledger.entry_view AS SELECT * FROM ledger.entries;',
  ].join('\n');
  const plan = await planPostgresDrawing(source);
  assert.deepEqual(plan.notes, [
    { code: 'postgresDetails', line: 6, count: 2 },
    { code: 'postgresBinding', line: 5, count: 1 },
  ]);
  const labels = plan.objects.map(({ label }) => label).join('\n');
  for (const type of ['timestamp(0) with time zone', 'numeric(8, -1)[]', 'interval day to second(3)', 'ledger.Tag[]'])
    assert.ok(labels.includes(type), type);
  assert.ok(!labels.includes('hidden sample'));
  const edge = plan.objects.find(({ kind }) => kind === 'edge');
  assert.equal(edge.label, 'full_pair');
  assert.equal(edge.endMarker, 'er-exact-one');
  assert.equal(edge.databaseRelation.onUpdate, 'restrict');
});

test('preserves SQL fence and pg_dump source lines and leaves other psql commands inert', async () => {
  const tick = '\x60'.repeat(3);
  const fenced = [tick + 'sql', brokenSql, tick].join('\r\n');
  assert.equal(isPostgresText(fenced), true);
  assert.equal(isPostgresText('CREATE TABLE ledger.items (id integer);'), true);
  assert.equal(isPostgresText('Read the data\nReview the entries'), false);
  assert.equal(isPostgresText('Create table in the spreadsheet\nAdd the customer name'), false);
  assert.deepEqual((await planPostgresDrawing(postgresSource(fenced))).issue, { code: 'postgresSyntax', line: 5 });
  const dump = pgDumpSql.replace(/\n/g, '\r\n');
  const masked = maskPgDumpEnvelope(dump);
  assert.equal(masked.length, dump.length);
  assert.equal(masked.indexOf('ALTER TABLE'), dump.indexOf('ALTER TABLE'));
  const bad = dump.replace('\\unrestrict Fixture281', '\\unrestrict Wrong281');
  assert.equal(maskPgDumpEnvelope(bad), bad);
  assert.deepEqual((await planPostgresDrawing(bad)).issue, { code: 'postgresSyntax', line: 2 });
  assert.equal((await planPostgresDrawing('-- A dump with no tables')).issue.code, 'postgresEmpty');
});

test('keeps PostgreSQL relation rows in reopened draw.io and slide exports', async () => {
  const plan = await planPostgresDrawing(ledgerSql);
  const signal = AbortSignal.timeout(6000);
  const { objects } = plan;
  const edge = objects.find(({ kind }) => kind === 'edge');
  const notes = databaseRelationText(edge, shapeMap(objects));
  const xml = await drawioFigure(objects, 'SQL ledger', signal);
  const opened = await readDrawioFile(new File([xml], 'SQL ledger.drawio'), null, signal);
  const placed = opened.project.pages[0].objects;
  assert.equal(databaseRelationText(placed.find(({ kind }) => kind === 'edge'), shapeMap(placed)), notes);
  const scene = figureScene(objects);
  const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: 'SQL ledger', slideSize: 'drawing' }, new Map(), signal);
  const archive = new ZipReader(new BlobReader(deck));
  try {
    const slide = (await archive.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    const markup = await slide.getData(new TextWriter());
    assert.match(markup, /descr="[^"]+tenant[^"]+account_id[^"]+On delete: cascade[^"]+SQL line 14/);
    assert.match(markup, /<a:stCxn id="\d+" idx="0"\/><a:endCxn id="\d+" idx="0"\/>/);
  } finally { await archive.close(); }
});

test('condenses same-structure PostgreSQL partitions and retains separately described or connected tables', async () => {
  const source = [
    'CREATE TABLE ledger.entries (id int, at date, PRIMARY KEY (id, at)) PARTITION BY RANGE (at);',
    "CREATE TABLE ledger.entry_old PARTITION OF ledger.entries FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');",
    'CREATE TABLE ledger.entry_new (id int, at date);',
    "ALTER TABLE ledger.entries ATTACH PARTITION ledger.entry_new FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');",
    'CREATE TABLE ledger.entry_linked (id int, at date, PRIMARY KEY (id, at));',
    "ALTER TABLE ledger.entries ATTACH PARTITION ledger.entry_linked FOR VALUES FROM ('2027-01-01') TO ('2028-01-01');",
    'CREATE TABLE ledger.owners (id int, at date, FOREIGN KEY (id, at) REFERENCES ledger.entry_linked);',
    'ALTER TABLE ledger.entries DETACH PARTITION ledger.entry_old;',
    'DROP TABLE ledger.entry_old;',
    "CREATE TABLE ledger.entry_late PARTITION OF ledger.entries FOR VALUES FROM ('2028-01-01') TO ('2029-01-01');",
    "CREATE TABLE ledger.entry_direct PARTITION OF ledger.entries FOR VALUES FROM ('2029-01-01') TO ('2030-01-01');",
    'ALTER TABLE ledger.owners ADD CONSTRAINT direct_fk FOREIGN KEY (id, at) REFERENCES ledger.entry_direct;',
  ].join('\n');
  const plan = await planPostgresDrawing(source);
  assert.equal(plan.issue, undefined);
  assert.deepEqual([plan.tableCount, plan.fieldCount, plan.edgeCount], [4, 8, 2]);
  const parent = plan.objects.find(({ label }) => label === 'ledger.entries');
  assert.match(parent.note, /Partitions \(2\)/);
  assert.match(parent.note, /ledger\.entry_new · SQL line 3/);
  assert.match(parent.note, /ledger\.entry_late · SQL line 10/);
  assert.doesNotMatch(parent.note, /entry_old|entry_linked|entry_direct/);
  const nodes = shapeMap(plan.objects);
  const edges = plan.objects.filter(({ kind }) => kind === 'edge');
  assert.deepEqual(edges.map((edge) => nodes.get(edge.to.port.id).label), ['ledger.entry_linked', 'ledger.entry_direct']);
  assert.equal(edges[1].databaseRelation.pairs.length, 2);
  assert.deepEqual(plan.notes.find(({ code }) => code === 'postgresPartitions'),
    { code: 'postgresPartitions', line: 3, count: 2 });
});

test('drawing result excerpts never cut a flag or a joined emoji in half', () => {
  const excerpt = label => findDrawingText([{ id: 'p', objects: [{ id: 1, kind: 'shape', label }] }], 'goal')[0].excerpt;
  const prefix = 'p'.repeat(27);
  const suffix = 's'.repeat(53);
  assert.equal(excerpt('🇦🇧' + prefix + 'goal' + suffix + '👩‍🔬'), '…' + prefix + 'goal' + suffix + '…');
  assert.equal(excerpt('X🇦🇧' + prefix.slice(3) + 'goal'), '…🇦🇧' + prefix.slice(3) + 'goal');
  assert.equal(excerpt('A İ goal'), 'A İ goal');
  const joined = 'goal' + '\u0300'.repeat(60);
  assert.equal(excerpt(joined), joined);
});

test('finds one visible source object per page across Unicode labels, notes, worksheet cells, and relation metadata', async () => {
  const pageA = makePage('Overview', { objects: [
    { ...boxItem(1, 'shape', 'rectangle', { x: 20, y: 30, width: 120, height: 60 }, diagramDefaults), label: '复核 Alpha' },
    { ...boxItem(2, 'shape', 'rectangle', { x: 20, y: 110, width: 120, height: 60 }, diagramDefaults), label: '复核 Hidden', layerId: 1 },
  ], layers: [{ id: 0, hidden: false, locked: false }, { id: 1, hidden: true, locked: false }] });
  const pageB = makePage('Details', { objects: [
    { ...boxItem(1, 'shape', 'rectangle', { x: 20, y: 30, width: 120, height: 60 }, diagramDefaults), label: '复核 Beta', note: '审查 · révision' },
    { id: 2, kind: 'table', label: 'Worksheet', preview: { cells: [['零件', '00930']] } },
  ] });
  assert.deepEqual(findDrawingText([pageA, pageB], ' 复核 ').map(({ pageId, itemId }) => [pageId, itemId]), [[pageA.id, 1], [pageB.id, 1]]);
  assert.deepEqual(findDrawingText([pageA, pageB], 'RE\u0301VISION', pageA.id), []);
  assert.deepEqual(findDrawingText([pageA, pageB], 'RE\u0301VISION').map(({ field, excerpt }) => [field, excerpt]), [['note', '审查 · révision']]);
  assert.equal(findDrawingText([pageB], '00930')[0].field, 'cell');
  assert.deepEqual(findDrawingText([pageB], ' \n '), []);
  const { objects } = await planPostgresDrawing(ledgerSql);
  const relations = findDrawingText([makePage('Ledger', { objects })], 'ON DELETE: CASCADE');
  assert.equal(relations.length, 1);
  assert.equal(relations[0].field, 'relation');
});

test('drawing search and replacement treat Greek final sigma like medial sigma unless matching case', () => {
  const pages = [{ id: 'p', objects: [
    { id: 1, kind: 'shape', label: 'ΑΘΗΝΑΣ' },
    { id: 2, kind: 'shape', label: 'ΚΟΣΜΟΣ', note: 'σ ς Σ' },
  ] }];
  const fields = { text: 'Σ', replacement: 'X', scope: 'all', includeNotes: true };
  const edits = (changes) => changes.map(({ itemId, kind, after }) => [itemId, kind, after]);
  assert.deepEqual(edits(planDrawingReplacement(pages, { ...fields, matchCase: true })), [
    [1, 'label', 'ΑΘΗΝΑX'], [2, 'label', 'ΚΟXΜΟX'], [2, 'note', 'σ ς X'],
  ]);
  for (const [locale, text] of [['el', 'Σ'], ['en', 'ς'], ['tr-TR', 'σ']]) {
    const options = { ...fields, locale, text };
    const hits = findDrawingText(pages, text, undefined, locale);
    const changes = planDrawingReplacement(pages, options);
    assert.deepEqual({ hits: hits.map(({ excerpt }) => excerpt), edits: edits(changes) }, {
      hits: ['ΑΘΗΝΑΣ', 'ΚΟΣΜΟΣ'],
      edits: [[1, 'label', 'ΑΘΗΝΑX'], [2, 'label', 'ΚΟXΜΟX'], [2, 'note', 'X X X']],
    });
    assert.equal(selectDrawingReplacement(changes[1], options, 2).after, 'ΚΟΣΜΟX');
  }
});

test('uses Turkish case in drawing find and replacement and keeps long match excerpts at their source', () => {
  const shape = (id, label, note) => ({ ...boxItem(id, 'shape', 'rectangle', { x: 20, y: 30, width: 120, height: 60 }, diagramDefaults), label, note });
  const page = makePage('Şehirler', { objects: [
    shape(1, 'İSTANBUL · İSTANBUL'),
    shape(2, 'IĞDIR DEPOSU'),
    shape(3, 'IRMAK', 'İdare · '.repeat(48) + 'East gate ' + 'terminal '.repeat(8)),
  ] });
  const fields = { text: 'istanbul', replacement: 'Kayseri', scope: 'all', locale: 'tr' };
  assert.deepEqual(findDrawingText([page], 'istanbul', undefined, 'tr').map(({ itemId }) => itemId), [1]);
  assert.deepEqual(findDrawingText([page], 'ığdır', page.id, 'tr-TR').map(({ itemId }) => itemId), [2]);
  assert.deepEqual(findDrawingText([page], 'irmak', undefined, 'tr'), []);
  assert.deepEqual(findDrawingText([page], 'irmak', undefined, 'en').map(({ itemId }) => itemId), [3]);
  assert.match(findDrawingText([page], 'east gate', undefined, 'en')[0].excerpt, /East gate/u);
  assert.deepEqual(planDrawingReplacement([page], { ...fields, matchCase: true }), []);
  const plan = planDrawingReplacement([page], fields);
  assert.deepEqual(plan.map(({ itemId, after }) => [itemId, after]), [[1, 'Kayseri · Kayseri']]);
  const second = selectDrawingReplacement(plan[0], fields, 2);
  assert.equal(second.after, 'İSTANBUL · Kayseri');
  assert.deepEqual(applyDrawingReplacement([page], [second]).get(page.id).map(({ label }) => label),
    ['İSTANBUL · Kayseri', 'IĞDIR DEPOSU', 'IRMAK']);
});

test('plans exact editable drawing replacements and rejects stale or oversized fields atomically', () => {
  const project = replacementFixture();
  const fields = { text: '复核旧', replacement: '审查 $&', scope: 'all', pageId: project.activePageId, includeNotes: true };
  const plan = planDrawingReplacement(project.pages, fields);
  assert.equal(plan.reduce((sum, row) => sum + row.count, 0), 6);
  assert.deepEqual(plan.map(({ kind, itemId }) => [kind, itemId]), [['label', 1], ['note', 1], ['label', 5], ['label', 1], ['note', 1]]);
  const second = selectDrawingReplacement(plan[0], fields, 2);
  assert.equal(second.after, '复核旧 · 审查 $&');
  assert.equal(second.count, 1);
  const changed = applyDrawingReplacement(project.pages, [second, ...plan.slice(1)]);
  assert.equal(changed.get(project.pages[0].id)[0].label, '复核旧 · 审查 $&');
  assert.equal(changed.get(project.pages[0].id)[0].italic, true);
  assert.equal(changed.get(project.pages[0].id)[4].to.port.id, 2);
  assert.equal(project.pages[0].objects[0].label, '复核旧 · 复核旧');

  const stale = structuredClone(project.pages);
  stale[1].objects[0].label = 'Already updated';
  assert.equal(applyDrawingReplacement(stale, plan), null);
  stale[1].objects[0].label = project.pages[1].objects[0].label;
  stale[0].layers[0].locked = true;
  assert.equal(applyDrawingReplacement(stale, plan), null);

  const source = structuredClone(project.pages);
  source[0].objects[0].note = 'Révision A / Re\u0301vision B — intact e\u0301 🖋️';
  const accent = planDrawingReplacement(source, { ...fields, text: 'RÉVISION', replacement: '关账', scope: 'selection', selection: new Set([1]) });
  assert.equal(accent[0].after, '关账 A / 关账 B — intact e\u0301 🖋️');
  assert.equal(accent[0].count, 2);
  assert.deepEqual(planDrawingReplacement(source, { ...fields, text: 'RÉVISION', matchCase: true }), []);

  source[0].objects[0].label = 'a'.repeat(maxDiagramLabel);
  source[0].objects[0].note = 'a'.repeat(12000);
  const long = planDrawingReplacement(source, { ...fields, text: 'a', replacement: 'aa', scope: 'selection', selection: new Set([1]) });
  assert.deepEqual(long.map(({ issue, after, count }) => [issue, after, count]), [['length', null, maxDiagramLabel], ['length', null, 12000]]);
  assert.equal(applyDrawingReplacement(source, long), null);
  const whole = selectDrawingReplacement(long[0], { text: 'a', replacement: '' }, maxDiagramLabel);
  assert.equal(whole.after.length, maxDiagramLabel - 1);
  const emoji = planDrawingReplacement(source, { ...fields, text: 'a', replacement: '📝', includeNotes: false,
    scope: 'selection', selection: new Set([1]) });
  assert.equal(emoji[0].after, '📝'.repeat(maxDiagramLabel));
  assert.equal(applyDrawingReplacement(source, emoji).values().next().value[0].label, emoji[0].after);
});

test('replaces swimlane names and relation notes without editing worksheet cells or generated bindings', async () => {
  const pool = makeSwimlanePool(boxItem(900, 'shape', 'swimlane',
    { x: 5, y: 5, width: 600, height: 260 }, diagramDefaults, 'Review'), ['Review desk', 'Merge']);
  const worksheet = { id: 901, kind: 'table', label: 'Sheet', preview: { cells: [['Review']] } };
  const pg = await planPostgresDrawing(ledgerSql);
  const source = [makePage('Audit', { objects: [...pg.objects, pool, worksheet] })];
  const fields = { text: 'Review', replacement: '复核', scope: 'all' };
  const plan = planDrawingReplacement(source, fields);
  const revised = applyDrawingReplacement(source, plan).values().next().value;
  assert.equal(revised.find(({ id }) => id === 900).lanePool.lanes[0].name, '复核 desk');
  assert.equal(revised.find(({ id }) => id === 901).preview.cells[0][0], 'Review');
  const cleared = planDrawingReplacement(source, { ...fields, text: 'Review desk', replacement: '' });
  assert.equal(cleared[0].issue, 'empty');
  const note = planDrawingReplacement(source, { ...fields, text: 'Keep both keys', replacement: '保留外键', includeNotes: true });
  assert.equal(note[0].kind, 'relation-note');
  const edge = applyDrawingReplacement(source, note).values().next().value.find((item) => item.databaseRelation);
  const original = pg.objects.find((item) => item.databaseRelation);
  assert.deepEqual(edge.databaseRelation.pairs, original.databaseRelation.pairs);
  assert.equal(edge.databaseRelation.note.startsWith('保留外键'), true);
});

test('moves shared undo and redo through later page edits and expires divergent groups without a partial change', () => {
  const page = (value) => drawingHistory({ value, edit: undefined });
  const commit = (history, value, order, group) => reduceDrawingHistory(history, { type: 'commit', board: { value, edit: { order, group } } });
  const group = { order: 3, pageIds: ['A', 'B'], bytes: 24 };
  const initial = new Map([
    ['A', commit(commit(page('A0'), 'A previous', 1), 'A replaced', 3, group)],
    ['B', commit(commit(commit(page('B0'), 'B previous', 2), 'B replaced', 3, group), 'B later', 4)],
    ['C', commit(page('C0'), 'C independent', 5)],
  ]);
  const values = (history) => ['A', 'B', 'C'].map((id) => history.get(id).board.value);
  assert.equal(stepSharedDrawingHistory(initial, 'A', 'undo'), 'B');
  assert.deepEqual(values(initial), ['A replaced', 'B replaced', 'C independent']);
  stepSharedDrawingHistory(initial, 'B', 'undo');
  assert.deepEqual(values(initial), ['A previous', 'B previous', 'C independent']);
  stepSharedDrawingHistory(initial, 'A', 'redo');
  assert.deepEqual(values(initial), ['A replaced', 'B replaced', 'C independent']);
  stepSharedDrawingHistory(initial, 'B', 'redo');
  assert.deepEqual(values(initial), ['A replaced', 'B later', 'C independent']);

  stepSharedDrawingHistory(initial, 'A', 'undo');
  stepSharedDrawingHistory(initial, 'B', 'undo');
  initial.set('A', commit(initial.get('A'), 'A alternate', 6));
  reconcileDrawingHistories(initial);
  assert.equal(initial.get('B').future.length, 0);
  assert.deepEqual(values(initial), ['A alternate', 'B previous', 'C independent']);

  const linked = new Map([['A', commit(page('A0'), 'A replaced', 3, group)], ['B', commit(page('B0'), 'B replaced', 3, group)]]);
  linked.delete('B');
  stepSharedDrawingHistory(linked, 'A', 'undo');
  assert.equal(linked.get('A').past.length, 0);
  assert.equal(linked.get('A').board.value, 'A replaced');
});

test('copies compatible drawing styles without changing labels, geometry, attachments or endpoints', () => {
  const { pages } = drawingFormatFixture();
  const objects = pages[0].objects;
  const [source, ellipse, diamond, locked, edge] = objects;
  const style = captureDrawingStyle(source);
  const ids = new Set([2, 3]);
  const applied = applyDrawingStyle(objects, ids, style);
  assert.equal(applied.changed, 2);
  assert.deepEqual(applied.objects[1], { ...ellipse, fill: source.fill, strokeStyle: 'dash',
    color: source.color, weight: 4, fontSize: 25, textColor: source.textColor, bold: true, italic: true, underline: true });
  assert.deepEqual(applied.objects[2], { ...diamond, fill: source.fill, strokeStyle: 'dash',
    color: source.color, weight: 4, fontSize: 25, textColor: source.textColor, bold: true, italic: true, underline: true });
  assert.equal(applied.objects[0], source);
  assert.equal(applied.objects[3], locked);
  assert.equal(applied.objects[4], edge);
  assert.equal(applyDrawingStyle(applied.objects, ids, style).objects, applied.objects);
  const [target] = pages[1].objects;
  const formatted = applyDrawingStyle([target], new Set([target.id]), style, 'text').objects[0];
  assert.deepEqual(formatted, { ...target, fontSize: 25, textColor: source.textColor, bold: true, italic: true, underline: true });
  const cleared = applyDrawingStyle([formatted], new Set([target.id]), captureDrawingStyle(ellipse, 'text')).objects[0];
  assert.deepEqual(cleared, { ...target, textColor: ellipse.color, bold: false, italic: false, underline: false });
});

test('keeps inherited label color and relationship meaning when transferring strokes', () => {
  const [source, ellipse, , , edge] = drawingFormatFixture().pages[0].objects;
  const pen = { id: 7, kind: 'ink', points: [[0, 0, .5]], color: '#9b2338', weight: 7, strokeStyle: 'double' };
  const fromEdge = { ...edge, id: 8, startMarker: 'open', endMarker: 'dot', strokeStyle: 'dot',
    waypoints: [[301, 145], [302, 280]], label: 'Other route' };
  const relationship = { ...edge, id: 9, startMarker: 'er-exact-one', endMarker: 'er-zero-many', strokeStyle: 'dash' };
  const result = applyDrawingStyle([ellipse, edge, relationship], new Set([2, 5, 9]), captureDrawingStyle(pen));
  assert.deepEqual(result.objects[0], { ...ellipse, color: pen.color, weight: pen.weight, strokeStyle: 'double', textColor: ellipse.color });
  assert.equal(result.objects[2].strokeStyle, relationship.strokeStyle);
  assert.equal(result.objects[2].endMarker, relationship.endMarker);
  assert.equal(result.objects[2].from, relationship.from);
  assert.equal(result.objects[2].to, relationship.to);
  const arrows = applyDrawingStyle([edge, relationship], new Set([5, 9]), captureDrawingStyle(fromEdge)).objects;
  assert.deepEqual(arrows[0], { ...edge, startMarker: 'open', endMarker: 'dot', strokeStyle: 'dot' });
  assert.equal(arrows[1], relationship);
  const database = { ...edge, id: 10, databaseRelation: { pairs: [[1, 2]] }, strokeStyle: 'dash', endMarker: 'bar' };
  assert.equal(applyDrawingStyle([database], new Set([10]), captureDrawingStyle(fromEdge)).objects[0], database);
  assert.equal(captureDrawingStyle(pen, 'text'), null);
  assert.equal(captureDrawingStyle({ ...source, kind: 'image' }), null);
});

test('normalizes compact SVG path syntax, reflected controls and elliptical arcs', () => {
  const commands = readSvgPath('M10 10 30 10 h20v15L48 29q2 4 12 0t12 0c2 2 5 3 9 1s12-2 16 0a10 7 30 0114 4z');
  assert.deepEqual(commands.slice(0, 5).map(({ type, values }) => [type, values]), [
    ['M', [10, 10]], ['L', [30, 10]], ['L', [50, 10]], ['L', [50, 25]], ['L', [48, 29]],
  ]);
  assert.deepEqual(commands[6].values.slice(4), [72, 29]);
  assert.deepEqual(commands[8].values.slice(0, 2), [85, 28]);
  assert.deepEqual(commands.at(-2).values.slice(4), [111, 34]);
  assert.equal(commands.at(-1).type, 'Z');
  assert.deepEqual(readSvgPath('M0 0A0 5 0 0 1 20 10').at(-1), { type: 'L', values: [20, 10] });
  assert.throws(() => readSvgPath('M0 0 A2 2 0 2 1 5 5'), ({ sourceIssue }) => sourceIssue.code === 'svgPath');
  assert.throws(() => readSvgPath('L2 2'), ({ sourceIssue }) => sourceIssue.code === 'svgPath');
  assert.throws(() => readSvgPath('M0 0 ' + 'L1 1 '.repeat(601)), ({ sourceIssue }) => sourceIssue.code === 'svgPathSize');
  const matrix = readSvgTransform('translate(10,5) scale(2) rotate(90)');
  const [x, y] = affinePoint(matrix, [5, 2]);
  assert.ok(Math.abs(x - 6) < 1e-10 && Math.abs(y - 15) < 1e-10);
  assert.deepEqual(svgViewport({ width: '192', height: '96', viewbox: '10 20 192 192' }).matrix, [.5, 0, 0, .5, 43, -10]);
});

test('builds editable pen paths from straight and dragged anchors with bounded geometry', () => {
  const nodes = [
    { point: [80, 140] },
    { point: [180, 140] },
    penAnchor({ point: [180, 140] }, [260, 105], [300, 52], 1, false),
    { point: [420, 148] },
  ];
  const commands = readSvgPath('M80 140 L180 140 C180 140 220 158 260 105 C300 52 420 148 420 148');
  assert.deepEqual(penPathCommands(nodes), commands);
  assert.deepEqual(penPathCommands(nodes, true), [...commands, { type: 'Z', values: [] }]);
  assert.equal(canClosePenPath(nodes.slice(0, 2)), false);
  assert.equal(canClosePenPath(nodes.slice(1, 3)), true);
  assert.equal(penPathCommands(nodes.slice(0, 1)), null);
  assert.deepEqual(penAnchor(nodes[0], [120, 141], [120, 141], 1, true).point,
    [80 + Math.hypot(40, 1), 140]);
  const short = penAnchor(undefined, [10, 10], [13, 10], 1, false);
  assert.deepEqual(short, { point: [10, 10] });
  const corner = penAnchor(undefined, [11999, -11980], [12000, -12000], 1, false);
  assert.deepEqual(corner, { point: [11999, -11980], tangent: [1, -20] });
  const largest = Array.from({ length: maxPenAnchors }, (_, index) => ({ point: [-12000 + index * 38, -12000 + index % 5] }));
  largest[0] = { point: [-12000, -12000], tangent: [0, 9] };
  assert.equal(penPathCommands(largest, true).length, maxPenAnchors + 2);
  assert.equal(penPathCommands([...largest, nodes[0]]), null);
  const wide = penPathItem(1, largest, true, diagramDefaults);
  assert.deepEqual(readContours(wide.contours), wide.contours);
  assert.equal(wide.width, 2400);
  const open = penPathItem(2, nodes, false, diagramDefaults);
  const closed = penPathItem(3, nodes, true, diagramDefaults);
  assert.equal(open.fill, 'none');
  assert.equal(closed.fill, diagramDefaults.fill);
  assert.deepEqual(readSvgPath(shapeGeometry(open.shape, open)[0].d), commands);
});

test('moves cubic controls independently and keeps a closed anchor, its controls and native stencil round trip', async () => {
  const item = {
    ...boxItem(1, 'shape', 'rectangle', { x: 40, y: 50, width: 200, height: 100 }, diagramDefaults),
    contours: [
      { role: 'outline', commands: readSvgPath('M0 10 C20 -5 70 5 100 40 C90 90 12 86 0 10 Z M32 38 L48 49 L38 66 Z') },
      { role: 'detail', commands: readSvgPath('M10 10 L30 30') },
    ],
  };
  const points = contourPoints(item);
  const first = points[0];
  assert.deepEqual(first.refs, [[0, 0], [2, 4]]);
  assert.equal(first.controls.length, 2);
  assert.equal(points.filter(({ anchor }) => !anchor).length, 7);
  const firstControl = points.find(({ anchor }) => anchor === first.id);
  const controlEdit = moveContourPoint(item, firstControl, 10, -6);
  assert.deepEqual(controlEdit.contours[0].commands[1].values, [25, -11, 70, 5, 100, 40]);
  assert.equal(controlEdit.contours[0].commands[2], item.contours[0].commands[2]);
  assert.notEqual(controlEdit, item);
  assert.equal(moveContourPoint(item, firstControl, 0, 0), item);
  const anchorEdit = moveContourPoint(item, first, 18, -7);
  const edited = anchorEdit.contours[0].commands;
  assert.deepEqual(contourPointPosition(anchorEdit, first), [58, 53]);
  assert.deepEqual(edited[0].values, [9, 3]);
  assert.deepEqual(edited[1].values, [29, -12, 70, 5, 100, 40]);
  assert.deepEqual(edited[2].values, [90, 90, 21, 79, 9, 3]);
  assert.deepEqual(edited.slice(3), item.contours[0].commands.slice(3));
  assert.equal(anchorEdit.contours[1], item.contours[1]);
  const bounded = moveContourPoint(item, first, 10 ** 9, -(10 ** 9));
  assert.doesNotThrow(() => readContours(bounded.contours));
  assert.deepEqual(bounded.contours[0].commands[0].values, bounded.contours[0].commands[2].values.slice(4));
  assert.deepEqual(bounded.contours[0].commands[1].values.slice(0, 2), [4000, -4000]);
  const styled = { ...anchorEdit, strokeStyle: 'double' };
  const signal = AbortSignal.timeout(8000);
  const output = await drawioFigure([styled], 'Contour', signal);
  const received = await readDrawioFile(new File([output], 'contour.drawio'), null, signal);
  const reopened = received.project.pages[0].objects[0];
  assert.equal(reopened.strokeStyle, 'double');
  assert.deepEqual(reopened.contours, styled.contours);
});

test('splits lines, cubic curves and implicit closing edges while preserving their geometry', () => {
  const original = readSvgPath('M60 156 L82 192 C130 32 290 240 400 74 Z M150 142 L165 160 L150 172 Z');
  const item = { x: 70, y: 90, width: 175, height: 90, contours: [
    { role: 'outline', commands: original },
    { role: 'detail', commands: readSvgPath('M20 20 L50 20') },
  ] };
  const segments = contourSegments(item);
  const cubicPoint = (vertices, t) => {
    const u = 1 - t;
    const weights = [u ** 3, 3 * u ** 2 * t, 3 * u * t ** 2, t ** 3];
    return [0, 1].map((axis) => vertices.reduce((sum, point, index) => sum + point[axis] * weights[index], 0));
  };
  const curve = segments[1];
  const ratio = .37;
  const expected = cubicPoint(curve.projected, ratio);
  const hit = nearestContourSegment(segments, expected, 12, 2);
  assert.equal(hit.segment, curve);
  assert.ok(Math.abs(hit.t - ratio) < .001);
  assert.equal(nearestContourSegment(segments, curve.projected[0], 12, 2), null);
  assert.equal(nearestContourSegment(segments, [1000, 1300], 12, 2), null);

  const added = insertContourPoint(item, curve, ratio);
  assert.equal(added.point.id, '0-2-4');
  const updated = added.item.contours[0].commands;
  const [left, right] = contourSegments(added.item).slice(1, 3);
  for (let index = 0; index <= 200; index++) {
    const t = index / 200;
    const before = cubicPoint(curve.projected, t);
    const after = t < ratio ? cubicPoint(left.projected, t / ratio) :
      cubicPoint(right.projected, (t - ratio) / (1 - ratio));
    assert.ok(Math.hypot(before[0] - after[0], before[1] - after[1]) < 1e-9);
  }
  assert.deepEqual(updated.slice(4), original.slice(3));
  assert.equal(added.item.contours[1], item.contours[1]);
  assert.deepEqual(readContours(added.item.contours), added.item.contours);
  assert.equal(insertContourPoint(added.item, curve, .5), null);
  assert.equal(insertContourPoint(item, curve, 1), null);
  const line = insertContourPoint(item, segments[0], .5);
  assert.deepEqual(line.item.contours[0].commands.slice(0, 3), readSvgPath('M60 156 L71 174 L82 192'));
  const closing = insertContourPoint(item, segments[2], .5);
  assert.equal(segments[2].to, '0-0-0');
  assert.deepEqual(closing.item.contours[0].commands.slice(3, 6), readSvgPath('M60 156 L230 115 Z M150 142').slice(1));
  assert.equal(contourPoints(closing.item).filter(({ anchor }) => !anchor).length,
    contourPoints(item).filter(({ anchor }) => !anchor).length + 1);
});

test('aligns and mirrors the controls of one anchor and retains independent paths', async () => {
  const source = { ...boxItem(1, 'shape', 'rectangle', { x: 50, y: 70, width: 310, height: 110 }, diagramDefaults),
    contours: [{ role: 'outline', commands: readSvgPath('M5 90 C20 38 36 29 48 58 C69 67 80 84 94 46') },
      { role: 'detail', commands: readSvgPath('M38 55 L70 55') }] };
  const joint = (item) => contourPoints(item).find(({ number, anchor }) => number === 2 && !anchor);
  const vectors = (item, point) => {
    const origin = contourPointPosition(item, point);
    return point.controls.map((handle) => contourPointPosition(item, handle).map((value, axis) => value - origin[axis]));
  };
  const first = joint(source);
  assert.equal(first.mode, 'independent');
  const [inward, outward] = vectors(source, first);
  const aligned = setContourAnchorMode(source, first, first.controls[1], 'aligned');
  assert.deepEqual(aligned.contours[0].anchorModes, { 1: 'aligned' });
  const [other, kept] = vectors(aligned, joint(aligned));
  assert.deepEqual(kept, outward);
  assert.ok(Math.abs(Math.hypot(...other) - Math.hypot(...inward)) < 1e-8);
  assert.ok(Math.abs(other[0] * kept[1] - other[1] * kept[0]) < 1e-8);
  assert.ok(other[0] * kept[0] + other[1] * kept[1] < 0);
  const gesture = moveContourPoint(aligned, joint(aligned).controls[0], -14, 26);
  const [lead, partner] = vectors(gesture, joint(gesture));
  assert.ok(Math.abs(Math.hypot(...partner) - Math.hypot(...kept)) < 1e-8);
  assert.ok(Math.abs(lead[0] * partner[1] - lead[1] * partner[0]) < 1e-8);
  assert.deepEqual(gesture.contours[0].commands[1].values.slice(4), source.contours[0].commands[1].values.slice(4));
  assert.equal(gesture.contours[1], source.contours[1]);

  const mirrored = setContourAnchorMode(gesture, joint(gesture), joint(gesture).controls[1], 'mirrored');
  const moved = moveContourPoint(mirrored, joint(mirrored).controls[1], 25, -14);
  const [a, b] = vectors(moved, joint(moved));
  assert.ok(Math.hypot(a[0] + b[0], a[1] + b[1]) < 1e-8);
  assert.equal(joint(moved).mode, 'mirrored');
  const separate = setContourAnchorMode(moved, joint(moved), joint(moved), 'independent');
  assert.equal(separate.contours[0].anchorModes, undefined);
  assert.equal(separate.contours[0].commands, moved.contours[0].commands);
  const [contour] = moved.contours;
  assert.deepEqual(readContours([{ ...contour, anchorModes: { 0: 'mirrored', 1: 'mirrored', 2: 'aligned', 83: 'other' } }])[0].anchorModes,
    { 1: 'mirrored' });
  const output = await drawioFigure([moved], 'Linked handles', AbortSignal.timeout(6000));
  const received = await readDrawioFile(new File([output], 'linked.drawio'), null, AbortSignal.timeout(6000));
  assert.deepEqual(received.project.pages[0].objects[0].contours[0].anchorModes, { 1: 'mirrored' });
});

test('keeps linked closures bounded and remaps retained modes after subdividing a mirrored segment', () => {
  const source = { x: 0, y: 0, width: 100, height: 100, contours: [{ role: 'outline',
    commands: readSvgPath('M10 50 C10 5 100 10 90 50 C80 90 10 95 10 50 Z'),
    anchorModes: { 0: 'mirrored', 1: 'mirrored' } }] };
  const closed = contourPoints(source)[0];
  assert.deepEqual(closed.refs, [[0, 0], [2, 4]]);
  const moved = moveContourPoint(source, closed.controls[0], 33, -19);
  assert.deepEqual(moved.contours[0].commands[1].values.slice(0, 2), [43, -14]);
  assert.deepEqual(moved.contours[0].commands[2].values.slice(2, 4), [-23, 114]);
  const firstSide = insertContourPoint(source, contourSegments(source)[0], .34).item;
  assert.deepEqual(firstSide.contours[0].anchorModes, { 0: 'aligned', 2: 'aligned' });
  const lastSide = insertContourPoint(source, contourSegments(source)[1], .63).item;
  assert.deepEqual(lastSide.contours[0].anchorModes, { 0: 'aligned', 1: 'aligned' });
  assert.deepEqual(lastSide.contours[0].commands.at(-2).values.slice(-2), source.contours[0].commands[0].values);
  assert.deepEqual(readContours(lastSide.contours), lastSide.contours);

  const bound = { ...source, contours: [{ role: 'outline',
    commands: readSvgPath('M3999 0 C3999 -12 3999 -4 3999 0 C3999 4 3999 8 3999 14'), anchorModes: { 1: 'mirrored' } }] };
  const handle = contourPoints(bound).find(({ anchor, handle }) => anchor === '0-1-4' && handle === 2);
  const bounded = moveContourPoint(bound, handle, 20000, 0);
  assert.deepEqual(bounded.contours[0].commands[1].values.slice(2, 4), [3998, -4]);
  assert.deepEqual(bounded.contours[0].commands[2].values.slice(0, 2), [4000, 4]);
  assert.deepEqual(readContours(bounded.contours), bounded.contours);
});

test('finds a folded cubic and enforces the existing path command budget across parts', () => {
  const loop = readSvgPath('M10 50 C-100 -80 200 -80 10 50 Z');
  const item = { x: 0, y: 0, width: 100, height: 100, contours: [{ role: 'outline', commands: loop }] };
  const segments = contourSegments(item);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].to, segments[0].from);
  const hit = nearestContourSegment(segments, [40, -47.5], 8, 5);
  assert.ok(Math.abs(hit.t - .5) < .001);
  assert.equal(insertContourPoint(item, hit.segment, hit.t).item.contours[0].commands.at(-1).type, 'Z');

  const longPath = readSvgPath('M0 3 ' + Array.from({ length: 596 }, (_, index) => 'L' + (index + 1) + ' 3').join(' '));
  const full = { ...item, contours: [...item.contours, { role: 'detail', commands: longPath }] };
  assert.equal(canInsertContourPoint(full), false);
  assert.equal(insertContourPoint(full, contourSegments(full)[0], .5), null);
});

test('keeps a bound terminal on the same curved outline after subdivision', () => {
  const item = { ...boxItem(1, 'shape', 'rectangle', { x: 200, y: 120, width: 400, height: 230 }, diagramDefaults),
    contours: [{ role: 'outline', commands: readSvgPath('M0 100 C0 -180 100 -180 100 100 Z') }] };
  const segment = contourSegments(item)[0];
  const edited = insertContourPoint(item, segment, .37).item;
  const t = .23;
  const ratio = t ** 2 * (3 - 2 * t);
  const expectedY = item.y + item.height * (1 - 8.4 * t * (1 - t));
  assert.ok(Math.abs(throughPort(item, 'top', ratio).point[1] - expectedY) < 1e-6);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    for (const at of [.004, ratio, .333, .5, .834, .996]) {
      const a = throughPort(item, side, at);
      const b = throughPort(edited, side, at);
      assert.deepEqual(a.port, b.port);
      assert.ok(Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1]) < 1e-6);
    }
  }
});

test('removes subdivided cubics exactly after portable readback, including a stationary point and a closed loop', () => {
  const runs = [
    ['M60 156 C110 28 270 240 386 74', .37],
    ['M20 60 C80 10 40 30 60 40', .5],
    ['M20 20 C80 80 20 20 80 80', .5],
    ['M60 156 C240 0 275 232 60 156 Z', .5],
  ];
  for (const [source, ratio] of runs) {
    const original = readSvgPath(source);
    const details = { role: 'detail', commands: readSvgPath('M55 52 L80 66') };
    const item = { ...boxItem(1, 'shape', 'rectangle', { x: 10, y: 100, width: 140, height: 60 }, diagramDefaults),
      contours: [{ role: 'outline', commands: original }, details] };
    const { item: cut, point } = insertContourPoint(item, contourSegments(item)[0], ratio);
    const reopened = { ...cut, contours: readContours(cut.contours) };
    const planned = planContourRemoval(reopened, contourRemovalTarget(reopened, point));
    assert.equal(planned.kind, 'exact', source);
    assert.equal(planned.item.contours[1], reopened.contours[1]);
    assert.ok(planned.point.id);
    const restored = planned.item.contours[0].commands;
    assert.deepEqual(restored.map(({ type }) => type), original.map(({ type }) => type));
    for (const [index, { values }] of restored.entries()) {
      values.forEach((value, axis) => assert.ok(Math.abs(value - original[index].values[axis]) < 1e-8));
    }
  }
});

test('fits a modified cubic with endpoint directions and leaves the source intact until the proposal is used', () => {
  const original = readSvgPath('M60 156 C85 92 137.5 113 198.25 129.25 C259 163.5 328 157 386 74');
  const item = { ...boxItem(1, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, diagramDefaults),
    contours: [{ role: 'outline', commands: original }] };
  const point = contourPoints(item).find(({ id }) => id === '0-1-4');
  const plan = planContourRemoval(item, contourRemovalTarget(item, point));
  assert.equal(plan.kind, 'fit');
  assert.equal(plan.source, item);
  assert.ok(plan.error > 1 && plan.error < 6);
  assert.equal(item.contours[0].commands, original);
  const revised = plan.item.contours[0].commands;
  assert.deepEqual(revised.map(({ type }) => type), ['M', 'C']);
  assert.deepEqual(revised[0], original[0]);
  assert.deepEqual(revised[1].values.slice(4), original[2].values.slice(4));
  const [leftX, leftY, rightX, rightY] = revised[1].values;
  assert.ok(Math.abs((leftX - 60) * -64 - (leftY - 156) * 25) < 1e-8);
  assert.ok(Math.abs((rightX - 386) * 83 - (rightY - 74) * -58) < 1e-8);
  assert.deepEqual(readContours(plan.item.contours), plan.item.contours);
});

test('removes straight anchors and reviews trimmed ends and dash starts without touching another subpath', () => {
  const source = (commands, strokeStyle = 'solid', anchorModes) => ({
    ...boxItem(1, 'shape', 'rectangle', { x: 20, y: 50, width: 80, height: 60 }, { ...diagramDefaults, strokeStyle }),
    contours: [{ role: 'outline', commands: readSvgPath(commands), ...(anchorModes && { anchorModes }) }],
  });
  const target = (item, id) => contourRemovalTarget(item, contourPoints(item).find((point) => point.id === id));
  const compound = source('M0 30 L30 30 L80 30 M35 55 C50 75 55 71 60 70 C65 69 85 61 90 55', 'solid', { 4: 'aligned' });
  const exact = planContourRemoval(compound, target(compound, '0-1-0'));
  assert.equal(exact.kind, 'exact');
  assert.deepEqual(exact.item.contours[0].commands, [...readSvgPath('M0 30 L80 30'), ...compound.contours[0].commands.slice(3)]);
  assert.deepEqual(exact.item.contours[0].anchorModes, { 3: 'aligned' });
  const trim = planContourRemoval(compound, target(compound, '0-0-0'));
  assert.equal(trim.kind, 'trim');
  assert.equal(trim.before, 'M 20 68 L 44 68');
  const closed = source('M50 0 L100 0 L100 100 L0 100 L0 0 Z', 'dash');
  const seam = planContourRemoval(closed, target(closed, '0-0-0'));
  assert.equal(seam.kind, 'seam');
  assert.equal(seam.item.contours[0].commands.at(-1).type, 'Z');
  const continuation = source('M0 0 L44 30 L66 43 Z L10 93 L40 93 L70 105');
  assert.equal(target(continuation, '0-0-0'), null);
  const tail = planContourRemoval(continuation, target(continuation, '0-5-0'));
  assert.deepEqual(tail.item.contours[0].commands.slice(0, 4), continuation.contours[0].commands.slice(0, 4));
  assert.equal(tail.item.contours[0].commands.length, continuation.contours[0].commands.length - 1);
  const triangle = source('M0 0 L80 20 L50 90 Z');
  assert.equal(target(triangle, '0-1-0'), null);
  assert.equal(target(source('M10 10 L90 30'), '0-0-0'), null);
});

test('joins reversed open ends without moving curves, linked controls or other contour sections', () => {
  const firstBox = { x: 25, y: 40, width: 220, height: 150 };
  const secondBox = { x: 245, y: 76, width: 220, height: 110 };
  const part = (source, box, role, anchorModes) => ({
    ...fitImportedContour(readSvgPath(source), box, box.width, box.height, role),
    ...(anchorModes && { anchorModes }),
  });
  const original = 'M40 148 C68 90 98 50 124 60 C150 70 152 30 220 121';
  const first = { ...boxItem(1, 'shape', 'rectangle', firstBox, diagramDefaults), groupIds: [70],
    contours: [part(original, firstBox, 'outline', { 1: 'mirrored' })] };
  const second = { ...boxItem(2, 'shape', 'rectangle', secondBox, { ...diagramDefaults, color: '#a55f34', fill: '#d1ece3' }),
    groupIds: [70], contours: [
      part('M420 142 C392 176 360 199 330 187 C300 175 295 176 254 139', secondBox, 'outline', { 1: 'mirrored' }),
      part('M340 88 L369 108 L380 80 Z', secondBox, 'detail'),
    ] };
  const sibling = { ...boxItem(3, 'shape', 'ellipse', { x: 520, y: 64, width: 50, height: 50 }, diagramDefaults), groupIds: [70] };
  const objects = [first, second, sibling];
  const originalCopy = structuredClone(objects);
  const plan = planContourJoin(objects, openContourEnds(first)[1], openContourEnds(second)[1], new Set([1, 2, 3]));
  assert.equal(plan.issue, undefined);
  assert.ok(Math.abs(plan.gap - Math.hypot(34, 18)) < 1e-8);
  assert.equal(plan.changesPaint, true);
  const [joined, untouched] = plan.objects;
  assert.equal(joined.id, first.id);
  assert.deepEqual(joined.groupIds, [70]);
  assert.deepEqual(untouched, sibling);
  assert.deepEqual(joined.contours[0].anchorModes, { 1: 'mirrored', 4: 'mirrored' });
  assert.equal(plan.point.id, '0-2-4');
  assert.deepEqual(shapeGeometry(joined.shape, joined).map(({ d }) => readSvgPath(d)), [
    readSvgPath(original + ' L254 139 C295 176 300 175 330 187 C360 199 392 176 420 142'),
    readSvgPath('M340 88 L369 108 L380 80 Z'),
  ]);
  assert.deepEqual(objects, originalCopy);
});

test('joins compound subpaths, closes a single curve, and keeps independent anchors editable', () => {
  const item = { ...boxItem(1, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, diagramDefaults),
    contours: [
      { role: 'outline', commands: readSvgPath('M10 0 L20 20 L5 16 Z M10 40 L40 40 M70 30 C64 36 47 42 40 40') },
      { role: 'detail', commands: readSvgPath('M20 80 C20 62 50 71 20 80') },
    ] };
  const ends = openContourEnds(item);
  const editable = new Set([1]);
  const joined = planContourJoin([item], ends[1], ends[3], editable);
  assert.equal(joined.gap, 0);
  assert.equal(joined.closes, false);
  assert.deepEqual(joined.item.contours[0].commands, readSvgPath('M10 0 L20 20 L5 16 Z M10 40 L40 40 C47 42 64 36 70 30'));
  assert.deepEqual(joined.item.contours[1], item.contours[1]);
  const closed = planContourJoin([item], ends[5], ends[4], editable);
  assert.equal(closed.closes, true);
  assert.deepEqual(closed.item.contours[1].commands, [...item.contours[1].commands, { type: 'Z', values: [] }]);
  assert.deepEqual(closed.point.refs, [[0, 0], [1, 4]]);
  const available = Array.from(contourJoinTargets(ends[0], [item], editable));
  assert.deepEqual(available.map(({ key }) => key), [ends[2].key, ends[3].key]);
});

test('rebinds joined path connectors at their previous positions and protects unwritable connectors', () => {
  const source = (id, d, extra = {}) => ({
    ...boxItem(id, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, diagramDefaults),
    contours: [{ role: 'outline', commands: readSvgPath(d) }],
    ...extra,
  });
  const a = source(1, 'M10 25 L40 25');
  const b = source(2, 'M50 50 L70 50');
  const edge = { ...edgeItem(3, [[70, 50], [130, 50]], diagramDefaults, [], 0), from: throughPort(b, 'top', .7) };
  const direction = [openContourEnds(a)[1], openContourEnds(b)[0]];
  const before = edgePath(edge, shapeMap([a, b]))[0];
  const merged = planContourJoin([a, b, edge], ...direction, new Set([1, 2, 3]));
  assert.equal(merged.detached, 0);
  assert.equal(merged.objects[1].from.port.id, a.id);
  assert.deepEqual(edgePath(merged.objects[1], shapeMap(merged.objects))[0], before);

  const withFrame = source(1, 'M0 0 L100 0 L100 100 L0 100 Z M10 25 L40 25');
  const first = openContourEnds(withFrame)[1];
  const draft = [withFrame, b, edge];
  const detached = planContourJoin(draft, first, direction[1], new Set([1, 2, 3]));
  assert.equal(detached.detached, 1);
  assert.deepEqual(detached.objects[1].from, { point: before });
  assert.deepEqual(planContourJoin(draft, first, direction[1], new Set([1, 2])), { issue: 'protectedConnection' });
  assert.equal(draft[2].from.port.id, b.id);
});

test('keeps incompatible path ownership out of the join list and checks portable contour budgets', () => {
  const part = { role: 'outline', commands: readSvgPath('M20 40 L70 70') };
  const plain = (id, fields) => ({ ...boxItem(id, 'shape', 'rectangle', { x: id * 70, y: 20, width: 150, height: 120 }, diagramDefaults),
    contours: [part], ...fields });
  const a = plain(1);
  const choices = [a, plain(2, { groupIds: [15] }), plain(3, { layerId: 1 }), plain(4, { note: 'Keep this note' }),
    plain(5, { databaseTable: true }), plain(6, { lane: { pool: 18, id: 'a' } }), plain(7), plain(8)];
  const editable = new Set([1, 2, 3, 4, 5, 6, 8]);
  const options = Array.from(contourJoinTargets(openContourEnds(a)[1], choices, editable));
  assert.deepEqual(options.map(({ item }) => item.id), [8, 8]);
  const first = plain(1, { contours: Array(14).fill(part) }), second = plain(8, { contours: Array(14).fill(part) });
  assert.deepEqual(planContourJoin([first, second], openContourEnds(first)[1], openContourEnds(second)[0], editable), { issue: 'limit' });
});

test('cuts a cubic at a noncentral position while preserving both curve pieces and their metadata owner', () => {
  const box = { x: 15, y: 42, width: 180, height: 76 };
  const makeSource = readSvgPath('M30 120 C91 8 155 190 222 76');
  const source = { ...boxItem(1, 'shape', 'rectangle', box, { ...diagramDefaults, fill: 'none', strokeStyle: 'dash' }, 'Curve'),
    contours: [fitImportedContour(makeSource, box, box.width, box.height)], note: 'Keep the original note' };
  const segment = contourSegments(source)[0];
  const plan = planContourCut([source], source, { segment, t: .37 }, new Set([1]));
  assert.equal(plan.issue, undefined);
  assert.equal(plan.separate, true);
  assert.equal(plan.changesDashes, true);
  const [before, after] = plan.objects;
  assert.equal(before.id, 1);
  assert.equal(before.label, 'Curve');
  assert.equal(before.note, 'Keep the original note');
  assert.equal(before.x, box.x);
  assert.equal(after.id, 2);
  assert.equal(after.label, '');
  assert.equal(after.note, undefined);
  const spans = [before, after].map((item) => Array.from(contourSpans([{ commands: worldContourCommands(item, item.contours[0].commands) }]))[0].vertices);
  for (let index = 0; index <= 200; index++) {
    const t = index / 200;
    for (const [side, ratio] of [.37 * t, .37 + .63 * t].entries()) {
      const at = segmentPoint(spans[side], t);
      const expected = segmentPoint(segment.projected, ratio);
      assert.ok(Math.hypot(at[0] - expected[0], at[1] - expected[1]) < 1e-9);
    }
  }
  assert.deepEqual(plan.endpoints, [{ item: 1, point: '0-1-4' }, { item: 2, point: '0-0-0' }]);
  assert.equal(source.contours[0].commands.length, 2);
});

test('opens a loop at a chosen anchor or a closing edge and keeps the original continuation and detail paths', () => {
  const remarks = { role: 'detail', commands: readSvgPath('M15 80 L75 90') };
  const outer = { role: 'outline', commands: readSvgPath('M30 180 C70 36 138 43 191 146 L248 215 L98 234 Z L170 200 M0 30 L24 32') };
  const source = { ...boxItem(1, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, diagramDefaults),
    contours: [outer, remarks] };
  const editable = new Set([1]);
  const origin = contourPoints(source).find(({ id }) => id === '0-1-4');
  const opened = planContourCut([source], source, { point: origin }, editable);
  assert.equal(opened.closed, true);
  assert.deepEqual(opened.objects[0].contours[0].commands,
    readSvgPath('M191 146 L248 215 L98 234 L30 180 C70 36 138 43 191 146 M30 180 L170 200 M0 30 L24 32'));
  assert.deepEqual(opened.objects[0].contours[1], remarks);
  assert.deepEqual(opened.endpoints, [{ item: 1, point: '0-4-4' }, { item: 1, point: '0-0-0' }]);
  const closing = contourSegments(source).find(({ index }) => index === 4);
  const byEdge = planContourCut([source], source, { segment: closing, t: .5 }, editable);
  assert.deepEqual(byEdge.objects[0].contours[0].commands,
    readSvgPath('M64 207 L30 180 C70 36 138 43 191 146 L248 215 L98 234 L64 207 M30 180 L170 200 M0 30 L24 32'));
  const alias = { ...source, contours: [{ role: 'outline', commands: readSvgPath('M20 50 C20 3 99 72 20 50 Z') }] };
  const byAlias = planContourCut([alias], alias, { point: contourPoints(alias)[0] }, editable);
  assert.deepEqual(byAlias.objects[0].contours[0].commands, alias.contours[0].commands.slice(0, -1));
  assert.equal(byAlias.endpoints[0].point, '0-1-4');
});

test('cuts a compound filled section without consuming its other sections or linking the cut ends', () => {
  const source = { ...boxItem(1, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, diagramDefaults), groupIds: [75],
    contours: [{ role: 'outline', commands: readSvgPath(
      'M4 6 C10 12 22 18 30 20 C38 22 40 26 55 30 C70 34 80 31 92 29 M22 67 L60 67 L60 88 Z'), anchorModes: { 1: 'mirrored' } }] };
  const point = contourPoints(source).find(({ id }) => id === '0-2-4');
  const plan = planContourCut([source], source, { point }, new Set([1]));
  assert.equal(plan.changesFill, true);
  assert.equal(plan.separate, false);
  assert.deepEqual(plan.objects[0].groupIds, [75]);
  assert.deepEqual(plan.objects[0].contours[0].commands,
    readSvgPath('M4 6 C10 12 22 18 30 20 C38 22 40 26 55 30 M55 30 C70 34 80 31 92 29 M22 67 L60 67 L60 88 Z'));
  assert.deepEqual(plan.objects[0].contours[0].anchorModes, { 1: 'mirrored' });
  assert.deepEqual(plan.endpoints, [{ item: 1, point: '0-2-4' }, { item: 1, point: '0-3-0' }]);
  const points = contourPoints(plan.objects[0]);
  const start = points.find(({ id }) => id === plan.endpoints[1].point);
  const changed = moveContourPoint(plan.objects[0], start, 5, 0);
  assert.deepEqual(changed.contours[0].commands[2], plan.objects[0].contours[0].commands[2]);
  assert.deepEqual(changed.contours[0].commands[3].values, [60, 30]);
});

test('rebinds a cut path terminal to the second piece or protections keep the source unchanged', () => {
  const source = { ...boxItem(1, 'shape', 'rectangle', { x: 0, y: 0, width: 100, height: 100 }, { ...diagramDefaults, fill: 'none' }),
    contours: [{ role: 'outline', commands: readSvgPath('M10 25 L40 25 L70 50 L85 50') }] };
  const point = contourPoints(source)[2];
  assert.equal(contourCutAnchor(source, contourPoints(source)[0]), null);
  assert.equal(contourCutAnchor(source, contourPoints(source).at(-1)), null);
  const edge = { ...edgeItem(2, [[85, 50], [120, 75]], diagramDefaults, [], 0), from: throughPort(source, 'top', .85) };
  const objects = [source, edge];
  const plan = planContourCut(objects, source, { point }, new Set([1, 2]));
  assert.equal(plan.detached, 0);
  const [a, b, linked] = plan.objects;
  assert.equal(linked.from.port.id, b.id);
  assert.deepEqual(edgePath(linked, shapeMap([a, b]))[0], [85, 50]);
  assert.deepEqual(planContourCut(objects, source, { point }, new Set([1])), { issue: 'protectedConnection' });
  assert.equal(edge.from.port.id, 1);
});

function segmentChangeShape(path, fields = {}) {
  return { ...boxItem(1, 'shape', 'rectangle', { x: 30, y: 40, width: 310, height: 150 }, diagramDefaults, 'Contour'),
    contours: [{ role: 'outline', commands: readSvgPath(path) }], ...fields };
}

test('gives a straight contour segment cubic controls at one-third and two-thirds without moving its geometry', () => {
  const source = segmentChangeShape('M10 20 L60 44 C67 52 79 40 90 15 L95 60');
  const segment = contourSegments(source)[0];
  const plan = planContourSegmentChange([source], source, segment, new Set([1]));
  assert.equal(plan.type, 'C');
  assert.equal(plan.item.id, source.id);
  assert.equal(plan.item.label, source.label);
  assert.deepEqual(plan.item.contours[0].commands.slice(2), source.contours[0].commands.slice(2));
  assert.deepEqual(plan.before[0], plan.after[0]);
  assert.deepEqual(plan.before.at(-1), plan.after.at(-1));
  for (let sample = 0; sample <= 200; sample++) {
    const t = sample / 200;
    const expected = segmentPoint(plan.before, t), actual = segmentPoint(plan.after, t);
    assert.ok(Math.hypot(expected[0] - actual[0], expected[1] - actual[1]) < 1e-9);
  }
  assert.equal(contourPoints(plan.item).find(({ id }) => id === plan.point.id).handle, 1);
  assert.equal(planContourSegmentChange([plan.item], plan.item, segment, new Set([1])).issue, 'unavailable');
});

test('straightens the chosen cubic without modifying neighboring controls or valid linkage modes', () => {
  const commands = readSvgPath('M0 5 C8 20 20 20 30 30 C40 40 60 55 70 50 C80 45 88 30 90 20 C92 10 95 4 100 5');
  const detail = { role: 'detail', commands: readSvgPath('M7 80 L90 80') };
  const source = segmentChangeShape('', { contours: [
    { role: 'outline', commands, anchorModes: { 1: 'mirrored', 2: 'mirrored', 3: 'aligned' } }, detail,
  ], groupIds: [12], note: 'Retain this note' });
  const segment = contourSegments(source)[1];
  const plan = planContourSegmentChange([source], source, segment, new Set([1]));
  assert.equal(plan.type, 'L');
  assert.deepEqual(plan.item.contours[0].commands, [commands[0], commands[1], { type: 'L', values: [70, 50] }, ...commands.slice(3)]);
  assert.deepEqual(plan.item.contours[0].anchorModes, { 3: 'aligned' });
  assert.equal(plan.item.contours[1], detail);
  assert.equal(plan.item.groupIds, source.groupIds);
  assert.equal(plan.item.note, source.note);
  assert.deepEqual(plan.after, [plan.before[0], plan.before.at(-1)]);
  assert.equal(plan.point.id, '0-2-0');
});

test('converts an implicit closing edge and restores it to a line with aliases and following modes intact', () => {
  const commands = readSvgPath('M5 20 C25 20 60 13 75 20 L85 70 M15 20 C35 20 60 14 80 20 L65 81 Z M4 50 C12 55 16 60 30 62 C44 64 60 66 75 69');
  const anchorModes = { 8: 'mirrored' };
  const source = segmentChangeShape('', { contours: [{ role: 'outline', commands, anchorModes }] });
  const chosen = contourSegments(source).find(({ index }) => commands[index].type === 'Z');
  const plan = planContourSegmentChange([source], source, chosen, new Set([1]));
  const updated = plan.item.contours[0];
  assert.deepEqual(updated.commands.slice(0, 6), commands.slice(0, 6));
  assert.deepEqual(updated.commands.slice(7), commands.slice(6));
  assert.equal(updated.commands[6].type, 'C');
  assert.deepEqual(updated.commands[6].values.slice(-2), updated.commands[3].values);
  assert.deepEqual(updated.anchorModes, { 9: 'mirrored' });
  const converted = contourSegments(plan.item).find(({ index }) => index === 6);
  assert.equal(converted.toIndex, 3);
  assert.ok(!contourSegments(plan.item).some(({ index }) => index === 7));
  const straight = planContourSegmentChange(plan.objects, plan.item, converted, new Set([1]));
  assert.deepEqual(straight.item.contours[0].commands[6], { type: 'L', values: [15, 20] });
  assert.deepEqual(straight.item.contours[0].commands[7], { type: 'Z', values: [] });
  assert.equal(straight.point.id, '0-3-0');
  assert.deepEqual(readContours(straight.item.contours), straight.item.contours);
});

test('keeps attached ports on the straightened contour and protects an endpoint on a locked connector', () => {
  const source = segmentChangeShape('M0 70 C20 10 70 10 100 70 L100 95 L0 95 Z');
  const edge = { ...edgeItem(2, [[0, 0], [185, -95]], diagramDefaults, [], 0), from: throughPort(source, 'top', .5) };
  const objects = [source, edge];
  const spans = contourSegments(source);
  const result = planContourSegmentChange(objects, source, spans[0], new Set([1, 2]));
  assert.equal(result.moved, 1);
  assert.equal(result.objects[1], edge);
  assert.equal(edge.from.port.id, 1);
  assert.notDeepEqual(edgePath(edge, shapeMap(objects))[0], edgePath(edge, shapeMap(result.objects))[0]);
  assert.deepEqual(edgePath(edge, shapeMap(result.objects))[0], [185, 145]);
  assert.deepEqual(planContourSegmentChange(objects, source, spans[0], new Set([1])), { issue: 'protectedConnection' });
  const straight = segmentChangeShape('M0 70 L100 70 L100 95 L0 95 Z');
  const locked = [straight, edge];
  const curve = planContourSegmentChange(locked, straight, contourSegments(straight)[0], new Set([1]));
  assert.equal(curve.moved, 0);
  assert.equal(curve.objects[1], edge);
});

test('allows replacement at the contour limit and handles a cubic whose endpoints coincide', () => {
  const commands = [{ type: 'M', values: [4, 20] },
    ...Array.from({ length: 598 }, (_, index) => ({ type: 'L', values: [index % 2 === 0 ? 70 : 30, 4 + index / 16] })),
    { type: 'Z', values: [] }];
  const source = segmentChangeShape('', { contours: [{ role: 'outline', commands }] });
  const segments = contourSegments(source);
  assert.equal(planContourSegmentChange([source], source, segments[0], new Set([1])).item.contours[0].commands.length, 600);
  assert.deepEqual(planContourSegmentChange([source], source, segments.at(-1), new Set([1])), { issue: 'limit' });
  const loop = segmentChangeShape('M10 10 C10 70 90 80 10 10 Z');
  assert.deepEqual(planContourSegmentChange([loop], loop, contourSegments(loop)[0], new Set([1])), { issue: 'coincidentEnds' });
});

const cropSource = { width: 240, height: 160 };
const cropWindow = { x: 37, y: 23, width: 137, height: 91 };
const cropAssetId = 'drawing-crop-picture-00';
const cropBox = { x: 30, y: 50, width: 480, height: 320 };
const cropFixture = () => ({ ...boxItem(1, 'image', undefined, cropBox, diagramDefaults), asset: cropAssetId });

test('stores a source crop and restores the same picture without changing its asset or undoable frame', async () => {
  const source = cropFixture();
  const crop = imageCropFromPixels(cropWindow, cropSource, .05);
  const edited = changeImageCrop(source, crop);
  const initial = Object.keys(cropBox).map((key) => cropBox[key]);
  const frame = Object.keys(cropBox).map((key) => edited[key]);
  frame.forEach((value, axis) => assert.ok(Math.abs(value - [104,96,274,182][axis]) < 1e-9));
  assert.equal(edited.asset, source.asset);
  const { objects: [reopened] } = parseDiagram(await diagramFile({ objects: [edited] }).text());
  assert.deepEqual(reopened.imageCrop, crop);
  const restored = changeImageCrop(reopened, fullImageCrop);
  Object.keys(cropBox).forEach((key, index) => assert.ok(Math.abs(restored[key] - initial[index]) < 1e-9));
  assert.equal(restored.imageCrop, undefined);
  assert.equal(restored.asset, cropAssetId);
});

test('fits a new picture around the previous crop center at a uniform scale', () => {
  const item = { ...cropFixture(), ...cropWindow, imageCrop: imageCropFromPixels(cropWindow, cropSource, .5),
    groupIds: [7], layerId: 1, label: 'Survey photo' };
  const same = imageCropForFrame(item, { width: 300, height: 200 });
  assert.deepEqual(same, item.imageCrop);

  const portrait = { width: 160, height: 280 };
  const replacement = imageCropForFrame(item, portrait);
  const previous = imageCropPixels(item.imageCrop, portrait);
  const fitted = imageCropPixels(replacement, portrait);
  assert.ok(Math.abs(fitted.x + fitted.width / 2 - previous.x - previous.width / 2) < 1e-10);
  assert.ok(Math.abs(fitted.y + fitted.height / 2 - previous.y - previous.height / 2) < 1e-10);
  assert.ok(Math.abs(fitted.width / fitted.height - item.width / item.height) < 1e-10);
  assert.equal(replacement.radius, .5);

  const changed = replaceImageAsset(item, 'replacement-image-0001', replacement);
  assert.deepEqual(changed, { ...item, asset: 'replacement-image-0001', imageCrop: replacement });
  assert.equal(item.asset, cropAssetId);
  assert.deepEqual(throughPort(changed, 'top', .2), throughPort(item, 'top', .2));
  const neighbor = { ...cropFixture(), id: 2, x: 300, groupIds: [7], layerId: 1 };
  const [restored] = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [changed, neighbor],
    layers: [{ id: 1, name: 'Survey photos' }] })).objects;
  assert.deepEqual(restored.imageCrop, replacement);
  assert.equal(restored.asset, changed.asset);
});

test('enlarges a very narrow crop when fitting and detects proportions outside the stored crop range', () => {
  const portrait = { width: 160, height: 280 };
  const frame = { width: 137, height: 91, imageCrop: { left: .72, top: 0, right: .2798, bottom: 0, radius: .05 } };
  const crop = imageCropForFrame(frame, portrait);
  const box = imageCropPixels(crop, portrait);
  assert.equal(box.width, 160);
  assert.ok(box.y >= 0 && box.y + box.height <= portrait.height);
  assert.equal(crop.radius, .05);
  assert.equal(imageCropForFrame({ width: 2400, height: 16 }, { width: 1, height: 4096 }), null);
  assert.equal(replaceImageAsset(cropFixture(), cropAssetId, fullImageCrop).imageCrop, undefined);
});

test('keeps picture masks and connector terminals on one visible outline after resizing', () => {
  const crop = imageCropFromPixels(cropWindow, cropSource, .5);
  const edited = changeImageCrop(cropFixture(), crop);
  const resized = resizeItem(edited, [edited.x + 182, edited.y + 106]);
  assert.equal(resized.imageCrop, edited.imageCrop, 'Resize keeps the selected source window');
  const projected = imageSourceFrame(resized);
  assert.ok(projected.width > resized.width && projected.height > resized.height);
  const attached = throughPort(resized, 'top', .2);
  assert.equal(attached.point[0], resized.x + resized.width * .2);
  assert.ok(attached.point[1] > resized.y && attached.point[1] < resized.y + resized.height / 2);
  const scene = figureScene([resized], measure);
  const svg = svgFigure(scene, { title: 'Photo mask', transparent: true }, new Map([[cropAssetId, 'data:image/png;base64,AA==']]));
  assert.match(svg, /clip-path="url\(#figure-picture-1\)"/);
  assert.match(svg, /<clipPath id="figure-picture-1"><path d="[^"]* C /);
});

test('decodes the three observed draw.io inset masks and bounds native rectangular image crops', async () => {
  for (const radius of [0, .05, .5]) {
    const style = 'inset(14.37% 27.5% 28.75% 15.42%' + (radius ? ' round ' + radius * 100 + '%' : '') + ')';
    const parsed = readDrawioImageCrop(style);
    assert.equal(parsed.radius, radius);
    assert.equal(drawioImageCrop(parsed), style);
  }
  assert.equal(readDrawioImageCrop('inset(5px 5% 2%)'), undefined);
  assert.equal(readDrawioImageCrop('inset(50% 0 50% 0)'), undefined);
  assert.equal(readDrawioImageCrop('url(#outside)'), undefined);
  assert.equal(readExcalidrawImageCrop({ ...cropWindow, naturalWidth: 240, naturalHeight: 160 }).radius, 0);
  assert.equal(readExcalidrawImageCrop({ ...cropWindow, naturalWidth: 119, naturalHeight: 160 }), undefined);
  const bad = { ...cropFixture(), imageCrop: { left: .4, right: .9, top: 0, bottom: .2 } };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [bad] })), /Invalid image crop/);
});

test('writes native source rectangles with one shared picture across rectangle and curved silhouettes', async () => {
  const source = cropFixture();
  const items = [0,.05,.5].map((rounding, index) => changeImageCrop({ ...source, id: index + 1, x: 520 * index },
    imageCropFromPixels(cropWindow, cropSource, rounding)));
  const rendered = figureScene(items, measure);
  const picture = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcfoAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' });
  const signal = AbortSignal.timeout(6000);
  const pptx = await exportPresentation(items, rendered, figureBounds(rendered), { title: 'Native crop', slideSize: 'drawing' },
    new Map([[cropAssetId, picture]]), signal);
  const reader = new ZipReader(new BlobReader(pptx));
  try {
    const files = await reader.getEntries();
    const xml = await files.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    assert.equal((xml.match(/<a:srcRect l="15417" t="14375" r="27500" b="28750"\/>/g) ?? []).length, 3);
    assert.equal((xml.match(/<a:cubicBezTo>/g) ?? []).length, 4);
    assert.match(xml, /<a:prstGeom prst="ellipse">/);
    assert.equal(files.filter(({ filename }) => filename.startsWith('ppt/media/')).length, 1);
  } finally { await reader.close(); }
  const scene = excalidrawDocument({ objects: [items[0]] }, [], new Map([[cropAssetId, 'data:image/png;base64,AA==']]), signal,
    new Map([[cropAssetId, cropSource]]));
  const native = scene.elements[0].crop;
  for (const key of Object.keys(cropWindow)) assert.ok(Math.abs(native[key] - cropWindow[key]) < 1e-9);
  assert.ok(Math.abs(imageCropPixels(items[2].imageCrop, cropSource).height - 91) < 1e-9);
});

test('keeps source coordinates and the silhouette when editing a mirrored image crop', () => {
  const crop = imageCropFromPixels(cropWindow, cropSource, .5);
  const original = changeImageCrop(cropFixture(), crop);
  const imageFlip = readImageFlip({ horizontal: true, vertical: true });
  const picture = { ...original, imageFlip };
  const shown = orientedImageCrop(crop, imageFlip);
  assert.ok(Math.abs(imageCropPixels(shown, cropSource).x - 66) < 1e-9);
  assert.ok(Math.abs(imageCropPixels(shown, cropSource).y - 46) < 1e-9);
  assert.deepEqual(orientedImageCrop(shown, imageFlip), crop);
  assert.deepEqual(throughPort(picture, 'right', .35), throughPort(original, 'right', .35));
  const [x, y] = orientedImagePoint(picture, [picture.x, picture.y]);
  assert.ok(Math.abs(x - picture.x - picture.width) < 1e-9);
  assert.ok(Math.abs(y - picture.y - picture.height) < 1e-9);
  assert.deepEqual(imageOrientationMatrix(picture).slice(0, 4), [-1, 0, 0, -1]);

  const next = orientedImageCrop(imageCropFromPixels({ x: 76, y: 46, width: 137, height: 91 }, cropSource, .5), imageFlip);
  const changed = changeImageCrop(picture, next);
  assert.ok(Math.abs(changed.x - picture.x - 20) < 1e-9);
  assert.ok(Math.abs(changed.y - picture.y) < 1e-9);
  assert.ok(Math.abs(imageCropPixels(changed.imageCrop, cropSource).x - 27) < 1e-9);
  const [opened] = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [changed] })).objects;
  assert.deepEqual(opened.imageFlip, imageFlip);
  assert.deepEqual(opened.imageCrop, changed.imageCrop);
  assert.deepEqual(figureScene([opened], measure)[0].image.imageFlip, imageFlip);
  assert.equal(readImageFlip({ horizontal: false }), undefined);
  assert.equal(readImageFlip(undefined), undefined);
  assert.throws(() => readImageFlip({ vertical: 'yes' }), /Invalid image flip/);
});

test('maps crops and source points through every quarter-turn and mirror combination', () => {
  const crop = imageCropFromPixels(cropWindow, cropSource, .5);
  for (const rotation of [0, 90, 180, 270]) {
    for (const horizontal of [false, true]) for (const vertical of [false, true]) {
      const flip = readImageFlip({ horizontal, vertical });
      const shown = orientedImageCrop(crop, flip, rotation);
      assert.deepEqual(unorientImageCrop(shown, flip, rotation), crop);
      const source = orientedImageSize(cropSource, rotation);
      const { width, height } = imageCropPixels(shown, source);
      const portrait = rotation % 180 === 90;
      assert.ok(Math.abs(width - (portrait ? 91 : 137)) < 1e-9);
      assert.ok(Math.abs(height - (portrait ? 137 : 91)) < 1e-9);

      const image = { ...rotateImageFrame(cropFixture(), rotation), imageRotation: rotation, imageFlip: flip };
      const sample = [147, 218];
      const display = orientedImagePoint(image, sample);
      assert.deepEqual(unorientedImagePoint(image, display), sample);
    }
  }
});

test('rotates an image and its attached ports together, including tall legacy frames and protected edges', () => {
  const source = { ...cropFixture(), width: 2100, height: 900, imageCrop: imageCropFromPixels(cropWindow, cropSource, .5) };
  const target = boxItem(2, 'shape', 'rectangle', { x: 2300, y: 215, width: 50, height: 42 });
  const from = throughPort(source, 'right', .35), to = throughPort(target, 'left');
  const edge = { ...edgeItem(3, [[0, 0], [0, 0]], diagramDefaults, [], 0, true), from, to };
  const objects = [source, target, edge];
  assert.equal(imageOrientationPlan(objects, source, 90, undefined, new Set([1, 2])).issue, 'protectedConnection');
  assert.equal(imageOrientationPlan(objects, source, 0, { horizontal: true }, new Set([1, 2])).objects[2], edge);
  const { objects: changed } = imageOrientationPlan(objects, source, 90, undefined, new Set([1, 2, 3]));
  const [picture, neighbor, connection] = changed;
  assert.deepEqual([picture.width, picture.height], [900, 2100]);
  assert.equal(picture.imageCrop, source.imageCrop);
  assert.equal(neighbor, target);
  assert.equal(connection.to, to);
  assert.deepEqual(connection.from.port, { id: source.id, side: 'bottom', ratio: .65 });
  const [px, py] = orientedImagePoint(picture, from.point);
  assert.ok(Math.hypot(connection.from.point[0] - px, connection.from.point[1] - py) < .0001);
  assert.equal(parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: changed })).objects[0].imageRotation, 90);
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1,
    objects: [{ ...picture, imageRotation: 45 }] })), /Invalid image rotation/);

  const boundary = { ...source, y: -12_000 };
  assert.equal(imageOrientationPlan([boundary], boundary, 90, undefined, new Set([1])).issue, 'bounds');
});

test('reflects PowerPoint preset and custom image sites while keeping shared unmodified pixels', async () => {
  const crop = imageCropFromPixels(cropWindow, cropSource, .5);
  const first = { ...changeImageCrop(cropFixture(), crop), imageFlip: { horizontal: true, vertical: true } };
  const second = { ...cropFixture(), id: 2, x: 570, imageFlip: { horizontal: true, vertical: false } };
  const source = throughPort(first, 'right', .35), target = throughPort(second, 'left');
  const edge = { ...edgeItem(3, [[0, 0], [0, 0]], diagramDefaults, [], 0, true), from: source, to: target };
  const items = [first, second, edge];
  const scene = figureScene(items, measure);
  const media = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcfoAAAAASUVORK5CYII=', 'base64');
  const pptx = await exportPresentation(items, scene, figureBounds(scene), { title: 'Mirrored photo', slideSize: 'drawing' },
    new Map([[cropAssetId, new Blob([media], { type: 'image/png' })]]), AbortSignal.timeout(5000));
  const zip = new ZipReader(new BlobReader(pptx));
  try {
    const files = await zip.getEntries();
    const slide = await files.find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    const pictures = slide.match(/<p:pic>[\s\S]*?<\/p:pic>/g);
    assert.equal(pictures.length, 2);
    assert.match(pictures[0], /<a:xfrm flipH="1" flipV="1">/);
    assert.match(pictures[0], /name="px4" fmla="\*\/ w 2289 100000"/);
    assert.match(pictures[0], /name="py4" fmla="\*\/ h 65000 100000"/);
    assert.match(pictures[0], /<a:cxn ang="10800000"><a:pos x="px4" y="py4"/);
    assert.match(pictures[1], /<a:xfrm flipH="1">/);
    assert.match(pictures[1], /<a:prstGeom prst="rect">/);
    assert.match(slide, /<a:stCxn id="2" idx="4"\/><a:endCxn id="3" idx="3"\/>/);
    const picturesInZip = files.filter(({ filename }) => filename.startsWith('ppt/media/'));
    assert.equal(picturesInZip.length, 1);
    assert.deepEqual(Buffer.from(await (await picturesInZip[0].getData(new BlobWriter())).arrayBuffer()), media);
  } finally { await zip.close(); }
});

test('imports editable SVG artwork with measurable coordinates, typography, grouped curves and reviewed ports', async () => {
  const result = await readSvgFile(new File([pipelineSvg], 'Pilot.svg'), AbortSignal.timeout(5000));
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.summary, { shapeCount: 3, textCount: 2, edgeCount: 1, imageCount: 0 });
  const [page] = result.project.pages;
  const source = page.objects.find((item) => item.label === '样本 A');
  const review = page.objects.find((item) => item.label === 'Review');
  const curve = page.objects.find((item) => item.color === '#b65740');
  const edge = page.objects.find(({ kind }) => kind === 'edge');
  assert.deepEqual([source.x, source.y, source.width, source.height, source.fill, source.strokeStyle, source.textColor],
    [40, 62, 155, 76, '#d4e8f8', 'dash', '#17384b']);
  assert.equal(source.bold, true);
  assert.deepEqual(curve.contours[0].commands.map(({ type }) => type), ['M', 'C']);
  assert.deepEqual(source.groupIds, curve.groupIds);
  assert.deepEqual([edge.from.port.id, edge.to.port.id], [source.id, review.id]);
  assert.equal(edge.endMarker, 'triangle');
  const free = svgFreeEndpoints(result.project, result.inferred).pages[0].objects.find(({ kind }) => kind === 'edge');
  assert.deepEqual([free.from, free.to], [{ point: [195, 100] }, { point: [310, 100] }]);
  assert.ok(edge.from.port);
  const packed = await packDrawingFile('project', [result.project], result.project.assets);
  const reopened = (await openDrawingFile(new File([packed], 'Pipeline.strata-diagram'))).entries[0];
  assert.deepEqual(reopened.pages[0].objects, page.objects);
});

test('imports SVG colour inheritance and inline comments without losing the source colours', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80" color="#345678">
    <style>.Tile { fill: #4b7251 ! Important }</style>
    <defs><rect id="Tile" width="50" height="50" fill="currentColor"/></defs>
    <use href="#Tile" color="INHERIT"/>
    <rect x="65" width="50" height="50" fill="#aa0000" style="/* sample */ fill: #994411 /* red */"/>
    <rect x="130" width="50" height="50" class="Tile" style="fill: red"/>
    <g color="currentColor"><rect x="195" width="50" height="50" fill="currentColor"/></g>
    <g fill="#112233"><rect x="260" width="50" height="50" fill="  InHerit "/></g>
    <rect x="325" width="50" height="50" fill="rgba(51, 85, 119, 120%)"/>
  </svg>`;
  const result = await readSvgFile(new File([svg], 'Tiles.svg'), AbortSignal.timeout(3000));
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.project.pages[0].objects.map(({ fill }) => fill),
    ['#345678', '#994411', '#4b7251', '#345678', '#112233', '#335577']);
  assert.deepEqual(result.notes, []);
});

test('accepts optional SVG whitespace before transform arguments without relaxing argument validation', async () => {
  assert.deepEqual(readSvgTransform('translate (10 20), scale\t(2) rotate\n(90 10 5)'),
    readSvgTransform('translate(10 20) scale(2) rotate(90 10 5)'));
  for (const invalid of ['rota te (90)', 'scale (3 2 1)', 'translate (10px, 8)', 'matrix (1,0,0,1)']) {
    assert.throws(() => readSvgTransform(invalid), ({ sourceIssue }) => sourceIssue.code === 'svgGeometry');
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120">
    <g transform="translate (20,10)"><path transform="scale (2)" d="M10 20h30v20h-30Z"/></g>
  </svg>`;
  const { project, issue, notes } = await readSvgFile(new File([svg], 'Shift.svg'), AbortSignal.timeout(3000));
  assert.equal(issue, undefined);
  assert.deepEqual(notes, []);
  const [{ x, y, width, height }] = project.pages[0].objects;
  assert.deepEqual([x, y, width, height], [40, 50, 60, 40]);
});

test('resolves an omitted SVG ellipse radius on the specified axis while respecting explicit zero', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
    <ellipse cx="50" cy="60" rx="10%"/>
    <ellipse cx="120" cy="60" ry="10%" stroke="red"/>
    <ellipse cx="180" cy="60" rx="14" ry="24"/>
    <ellipse cx="220" cy="60" rx="14" ry="0"/>
    <ellipse cx="240" cy="60" rx="0" ry="24"/>
    <ellipse cx="270" cy="60"/>
    <circle cx="290" cy="60" r="10"/>
  </svg>`;
  const { project, notes } = await readSvgFile(new File([svg], 'Radii.svg'), AbortSignal.timeout(3000));
  assert.deepEqual(notes, []);
  assert.deepEqual(project.pages[0].objects.map(({ x, y, width, height }) => [x, y, width, height]), [
    [18, 28, 64, 64], [104, 44, 32, 32], [166, 36, 28, 48], [280, 50, 20, 20],
  ]);
});

test('discards negative SVG radii before resolving the other axis without reviving empty or malformed marks', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
    <ellipse cx="40" cy="40" rx="-12" ry="22"/>
    <ellipse cx="100" cy="40" rx="14" ry="-10%"/>
    <ellipse cx="155" cy="40" rx="-12"/>
    <ellipse cx="200" cy="40" rx="-12" ry="-12"/>
    <ellipse cx="250" cy="40" ry="bad"/>
    <rect x="10" y="90" width="60" height="40" rx="-10" ry="14"/>
    <rect x="90" y="90" width="60" height="40" rx="14" ry="-10"/>
    <rect x="170" y="90" width="60" height="40" rx="0" ry="14"/>
    <rect x="250" y="90" width="60" height="40" rx="-10"/>
  </svg>`;
  const { project, notes } = await readSvgFile(new File([svg], 'Corners.svg'), AbortSignal.timeout(3000));
  assert.deepEqual(notes.map(({ code, count }) => [code, count]), [['svgGeometry', 1]]);
  const [{ objects }] = project.pages;
  assert.deepEqual(objects.map(({ shape }) => shape), ['ellipse', 'ellipse', 'rounded', 'rounded', 'rectangle', 'rectangle']);
  assert.deepEqual(objects.slice(0, 2).map(({ width, height }) => [width, height]), [[44, 44], [28, 28]]);
  const rounded = objects.slice(2, 4).map((item) => shapeGeometry(item.shape, { ...item, x: 0, y: 0 })[0].d);
  assert.match(rounded[0], /^M 14 0 L 46 0 C /);
  assert.equal(rounded[0], rounded[1]);
});

test('classifies inherited and locally sized SVG dashes using the declaring font', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80">
    <g font-size="24" stroke="#004488" fill="none" stroke-width="10" stroke-dasharray=".5em, 1em">
      <rect x="10" y="10" width="70" height="48" font-size="12"/>
      <rect x="104" y="10" width="70" height="48" font-size="12" stroke-dasharray=".5em 1em"/>
    </g>
  </svg>`;
  const { project, notes } = await readSvgFile(new File([svg], 'Dashes.svg'), AbortSignal.timeout(3000));
  // The editor approximates custom dashes, so keep the import warning for both.
  assert.equal(notes.find(note => note.code === 'svgStroke').count, 2);
  assert.deepEqual(project.pages[0].objects.map(item => item.strokeStyle), ['dash', 'dot']);
});

test('resolves SVG em lengths at the viewport, instance or stroke that declares them', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16em" height="8em" font-size="20">
    <defs><rect id="tile" width="40" height="20"/></defs>
    <use href="#tile" x="2em" y="1em" font-size="125%"/>
    <svg x="5em" y="1em" width="6em" height="3em" font-size="1.2em">
      <rect width="100%" height="100%"/>
    </svg>
    <g stroke="red" stroke-width="0.5em">
      <rect x="20" y="100" width="40" height="20" font-size="12"/>
      <rect x="80" y="100" width="40" height="20" font-size="12" stroke-width="0.5em"/>
    </g>
  </svg>`;
  const { project, frame, notes } = await readSvgFile(new File([svg], 'Tiles.svg'), AbortSignal.timeout(3000));
  assert.deepEqual(notes, []);
  assert.deepEqual([frame.width, frame.height], [320, 160]);
  const [{ objects }] = project.pages;
  assert.deepEqual(objects.slice(0, 2).map(({ x, y, width, height }) => [x, y, width, height]),
    [[50, 25, 40, 20], [120, 24, 144, 72]]);
  assert.deepEqual(objects.slice(2).map(item => item.weight), [10, 6]);
});

test('adds referenced SVG and symbol offsets to each use without scaling the origin or changing shared definitions', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
    <defs>
      <svg id="frame" x="16" y="8" width="20" height="20" viewBox="10 10 20 20">
        <rect x="10" y="10" width="20" height="20"/>
      </svg>
      <symbol id="badge" x="10%" y="5%" viewBox="0 0 20 20">
        <rect width="20" height="20"/>
      </symbol>
      <rect id="plain" x="10" y="10" width="20" height="20"/>
    </defs>
    <use href="#frame" x="18" y="28" width="40" height="40"/>
    <use href="#frame" x="75" y="28"/>
    <use href="#badge" x="110" y="30" width="50" height="50"/>
    <use href="#plain" x="200" y="20" width="50" height="50"/>
  </svg>`;
  const { project, notes } = await readSvgFile(new File([svg], 'Frames.svg'), AbortSignal.timeout(3000));
  assert.deepEqual(notes, []);
  const packed = await packDrawingFile('project', [project], project.assets);
  const reopened = (await openDrawingFile(new File([packed], 'Frames.strata-diagram'))).entries[0];
  for (const [page] of [project.pages, reopened.pages]) {
    assert.deepEqual(page.objects.map(({ x, y, width, height }) => [x, y, width, height]), [
      [34, 36, 40, 40], [91, 36, 20, 20], [142, 38, 50, 50], [210, 30, 20, 20],
    ]);
  }
});

test('resolves local SVG symbols and marker names exactly once, keeping escaped IDs distinct', async () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80">
    <defs>
      <rect id="café" width="24" height="24" fill="#006600"/>
      <rect id="caf%C3%A9" width="30" height="24" fill="#990000"/>
    </defs>
    <use href="#caf%C3%A9" x="10" y="8"/>
    <use href="#caf%25C3%25A9" x="60" y="8"/>
  </svg>`;
  const result = await readSvgFile(new File([source], 'Symbols.svg'), AbortSignal.timeout(3000));
  assert.deepEqual(result.notes, []);
  assert.deepEqual(result.project.pages[0].objects.map(({ x, width, fill }) => [x, width, fill]),
    [[10, 24, '#006600'], [60, 30, '#990000']]);
  for (const [raw, id] of [['#%F0%9F%93%8D', '📍'], ['#v\u00a02', 'v\u00a02'], ['#100%', '100%'],
    ['#%FF', undefined], ['file.svg#caf%C3%A9', undefined], ['%23draft', undefined]]) {
    assert.equal(svgReference(raw), id);
    assert.equal(svgPaintReference(`url("${raw}")`), id);
  }
});

test('respects SVG visibility overrides and clips out-of-range alpha before creating editable objects', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80">
    <rect width="40" height="40" display="  NoNe  "/>
    <g style="/* draft */ display: NONE"><rect x="50" width="40" height="40"/></g>
    <g opacity="-0.1"><rect x="100" width="40" height="40"/></g>
    <rect x="150" width="40" height="40" fill-opacity="-3%"/>
    <rect x="200" width="40" height="40" fill="rgba(255,0,0,-0.5)"/>
    <rect x="250" width="40" height="40" stroke="red" stroke-opacity="-10%" fill="none"/>
    <g visibility="hidden"><rect x="300" width="40" height="40" visibility="VISIBLE" opacity="130%"/></g>
    <rect x="350" width="40" height="40" fill-opacity="0.5"/>
  </svg>`;
  const result = await readSvgFile(new File([svg], 'Visibility.svg'), AbortSignal.timeout(3000));
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.project.pages[0].objects.map(({ x }) => x), [300, 350]);
  assert.deepEqual(result.notes.map(({ code, count }) => [code, count]), [['svgPaint', 1]]);
});

test('preserves SVG paint order for crossing connectors after saving, without reordering native edges', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120">
    <path d="M20 30H270" fill="none" stroke="red" stroke-width="6"/>
    <rect x="80" y="10" width="130" height="100" fill="white"/>
    <line x1="20" y1="90" x2="270" y2="90" stroke="blue" stroke-width="6"/>
  </svg>`;
  const { project } = await readSvgFile(new File([svg], 'Crossing lines.svg'), AbortSignal.timeout(3000));
  const packed = await packDrawingFile('project', [project], project.assets);
  const reopened = (await openDrawingFile(new File([packed], 'Lines.strata-diagram'))).entries[0];
  for (const [page] of [project.pages, reopened.pages]) {
    const [behind, shape, above] = page.objects;
    assert.deepEqual(page.objects.map(({ kind }) => kind), ['edge', 'shape', 'edge']);
    assert.deepEqual(figureBoard(page, measure).map(({ id }) => id), [behind.id, shape.id, above.id]);
    const connector = edgeItem(6, [[0, 40], [240, 40]], diagramDefaults, [], 0, false);
    assert.deepEqual(figureScene([shape, connector], measure).map(({ id }) => id), [connector.id, shape.id]);
  }
});

test('ignores empty SVG moves when sizing connectors and keeps relative moves anchored', async () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" fill="none" stroke="green">
    <path d="M10 10L40 50M50000 40000"/>
    <path d="M10 10m30 40l10 15M200 100"/>
    <path d="M20 20h30 M50000 40000 M30 80h50"/>
  </svg>`;
  const { project, notes } = await readSvgFile(new File([source], 'Lines.svg'), AbortSignal.timeout(3000));
  assert.deepEqual(notes, []);
  const [first, relative, compound] = project.pages[0].objects;
  assert.deepEqual([first.kind, relative.kind, compound.kind], ['edge', 'edge', 'shape']);
  assert.deepEqual([first.from.point, first.to.point], [[10, 10], [40, 50]]);
  assert.deepEqual([relative.from.point, relative.to.point], [[40, 50], [50, 65]]);
  assert.deepEqual(readSvgPath(shapeGeometry(compound.shape, compound)[0].d), readSvgPath('M20 20h30 M30 80h50'));
});

test('imports a single SVG pen dot without inventing ink for a butt cap or a move alone', async () => {
  const read = (marks) => readSvgFile(new File([
    `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" fill="none" stroke="#105e24" stroke-width="12">
      ${marks}
    </svg>`], 'Dot.svg'), AbortSignal.timeout(3000));
  const mark = await read('<path d="M30 60h0" stroke-linecap="round"/>');
  assert.equal(mark.issue, undefined);
  assert.deepEqual(mark.notes, []);
  assert.equal(mark.summary.shapeCount, 1);
  const empty = await read(`<path d="M30 60v0"/><path d="M30 60" stroke-linecap="round"/>
    <path d="M10 10 M50 40" stroke-linecap="round"/>
    <line x1="10" y1="10" x2="10" y2="10" stroke-width="0" stroke-linecap="square"/>
    <path d="M20 20h0" fill="red" stroke-linecap="butt"/>`);
  assert.equal(empty.issue.code, 'svgEmpty');
});

test('preserves SVG pen dot footprints under transforms, non-scaling strokes and native save', async () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" fill="none" stroke="#105e24" stroke-width="12">
    <g stroke-linecap="round"><path d="M20 10m10 50h0M100 100" transform="scale(2 1)"/></g>
    <line x1="80" y1="60" x2="80" y2="60" transform="skewX(45)" stroke-linecap="square" stroke="#ef4655"/>
    <polyline points="100,30 100,30 100,30" transform="scale(2)" style="stroke-linecap: square" vector-effect="non-scaling-stroke"/>
    <path d="M20 90h25" stroke-linecap="round"/>
  </svg>`;
  const { project, notes } = await readSvgFile(new File([source], 'Pen.svg'), AbortSignal.timeout(3000));
  const packed = await packDrawingFile('project', [project], project.assets);
  const reopened = (await openDrawingFile(new File([packed], 'Pen.strata-diagram'))).entries[0];
  for (const [page] of [project.pages, reopened.pages]) {
    assert.deepEqual(page.objects.map(({ kind }) => kind), ['shape', 'shape', 'shape', 'edge']);
    const [round, square, fixed] = page.objects;
    assert.deepEqual([round.fill, square.fill, fixed.fill], ['#105e24', '#ef4655', '#105e24']);
    const geometry = (item) => readSvgPath(shapeGeometry(item.shape, item)[0].d);
    assert.ok(geometry(round).some(({ type }) => type === 'C'));
    assert.deepEqual(contourBounds([{ commands: geometry(round) }]), [48, 54, 72, 66]);
    assert.deepEqual(geometry(square), readSvgPath('M128 54H140L152 66H140Z'));
    assert.deepEqual(contourBounds([{ commands: geometry(fixed) }]), [194, 54, 206, 66]);
  }
  assert.deepEqual(notes, []);
});

test('retains imported SVG line caps and joins through native save without changing existing drawing defaults', async () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" fill="none" stroke="#345678">
    <path d="M10 70H90V20"/>
    <polyline points="120,70 150,20 180,70" style="stroke-linecap:square; stroke-linejoin:bevel"/>
    <path d="M210 60Q240 20 250 70L290 20" stroke-linecap="round" stroke-miterlimit="1.5"/>
  </svg>`;
  const { project } = await readSvgFile(new File([source], 'Corners.svg'), AbortSignal.timeout(3000));
  const packed = await packDrawingFile('project', [project], project.assets);
  const saved = (await openDrawingFile(new File([packed], 'Corners.strata-diagram'))).entries[0];
  const scene = figureBoard(saved.pages[0], measure);
  const svg = svgFigure(scene, { title: 'Corners' });
  assert.match(svg, /stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="4"/);
  assert.match(svg, /stroke-linecap="square" stroke-linejoin="bevel"/);
  assert.match(svg, /stroke-linecap="round" stroke-linejoin="miter" stroke-miterlimit="1.5"/);
  const native = edgeItem(1, [[5, 15], [65, 15]], diagramDefaults, [], 0);
  assert.match(svgFigure(figureScene([native], measure), { title: 'Line' }), /stroke-linecap="round" stroke-linejoin="round"/);
  const malformed = { ...native, strokeEnds: { cap: 'square', join: 'miter', limit: -2 } };
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: [malformed] })),
    /Invalid diagram stroke geometry/);
  const [{ objects, layers }] = saved.pages;
  const deliver = (format) => exportFigure(objects, { format, layers, title: 'Corners', widthMm: 100 }, AbortSignal.timeout(5000));
  const pdf = await PDFDocument.load(await (await deliver('pdf')).arrayBuffer());
  const stream = pdf.getPage(0).node.Contents().lookup(0);
  const operators = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  assert.deepEqual(operators.match(/\d+ j\n\d+ J\n[\d.]+ M/g), ['0 j\n0 J\n4 M', '2 j\n2 J\n4 M', '0 j\n1 J\n1.5 M']);
  const archive = new ZipReader(new BlobReader(await deliver('pptx')));
  try {
    const slide = await (await archive.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml').getData(new TextWriter());
    assert.deepEqual(slide.match(/cap="\w+"/g), ['cap="flat"', 'cap="sq"', 'cap="rnd"']);
    assert.deepEqual(slide.match(/<a:(?:miter lim="\d+"|bevel)\/>/g), ['<a:miter lim="400000"/>', '<a:bevel/>', '<a:miter lim="150000"/>']);
  } finally { await archive.close(); }
});

test('preserves cloned SVG symbols, nested transforms and multilingual text while reviewing approximations', async () => {
  const { project, notes, issue } = await readSvgFile(new File([referencedSvg], 'Reference.svg'), AbortSignal.timeout(5000));
  assert.equal(issue, undefined);
  const [{ objects }] = project.pages;
  const [original, , copy] = objects;
  assert.deepEqual([original.x, original.y, original.fill], [46, 28, '#246b67']);
  assert.deepEqual([copy.x, copy.y, copy.fill], [114, 28, '#123456']);
  assert.notDeepEqual(original.groupIds, copy.groupIds);
  const texts = objects.filter(({ kind }) => kind === 'text');
  assert.deepEqual(texts.map(({ label }) => label), ['Révision', '中文', 'العربية']);
  assert.ok(texts[0].y < texts[1].y && texts[1].y < texts[2].y && texts[1].bold);
  assert.ok(objects.some(({ contours }) => contours?.[0].commands.filter(({ type }) => type === 'C').length >= 3));
  assert.ok(['svgReferences', 'svgPaint', 'svgImages', 'svgObjects', 'svgEffects'].every((code) => notes.some((note) => note.code === code)));
  assert.equal(project.assets.size, 0);
});

test('reopens exported RTL SVG text and places styled runs using the whole line width', async () => {
  const label = 'تحقق 42';
  const source = { ...box(1, 30, 40, 'rectangle'), width: 180, height: 70, fontSize: 20, label };
  const svg = svgFigure(figureScene([source], measure), { title: 'RTL labels', transparent: true });
  const signal = AbortSignal.timeout(5000);
  const imported = await readSvgFile(new File([svg], 'Exported RTL labels.svg'), signal);
  assert.equal(imported.issue, undefined);
  const [page] = imported.project.pages;
  assert.ok(page.objects.some((item) => item.label === label));
  const saved = svgFigure(figureScene(page.objects, measure), { title: 'Reopened RTL labels', transparent: true });
  assert.match(saved, /direction="rtl"[^>]*>تحقق 42<\/text>/);

  const runs = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100">' +
    '<text x="240" y="55" text-anchor="middle" direction="rtl" font-size="20"><tspan>ملف</tspan><tspan fill="#36465a">42</tspan></text></svg>';
  const styled = await readSvgFile(new File([runs], 'Styled RTL runs.svg'), signal);
  assert.equal(styled.issue, undefined);
  const labels = styled.project.pages[0].objects;
  assert.deepEqual(labels.map(({ label: text }) => text), ['ملف', '42']);
  assert.deepEqual(labels.map(({ x, width }) => x + width / 2), [252, 222]);
});

test('distinguishes SVG selector comments from spaces without joining identifiers', () => {
  const warnings = [];
  const rules = svgRules([{ body: `
    .outer/**/rect { fill: red }
    .outer >> rect { fill: blue }
    .outer\\2e draft { fill: pink }
    .outer\\ffffff { fill: yellow }
    .仮/**/稿 { display: none }
    .outer\\d800 { display: none }
    rect/* note */.draft/**/#label { display: none }
    .outer /* note */ .draft { fill: green }
  ` }], code => warnings.push(code));
  assert.deepEqual(warnings, Array(6).fill('svgCss'));
  assert.equal(rules.length, 2);
  const group = { name: 'g', attrs: { class: 'outer' } };
  const label = { name: 'rect', attrs: { class: 'draft', id: 'label' } };
  assert.deepEqual(rules.map(rule => rule.matches(label, [])), [false, true]);
  assert.deepEqual(rules.map(rule => rule.matches(label, [group])), [true, true]);
  label.attrs.class = 'draft\u00a0copy';
  assert.deepEqual(rules.map(rule => rule.matches(label, [group])), [false, false]);
});

test('matches multilingual SVG classes and IDs literally, including escaped code points', async () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
    <style>
      .公開 > .仮稿 { display: none }
      #\\1f4cd > .caf\\e9 { fill: #003399 }
      .\\مستودع { fill: #339900 }
    </style>
    <g class="公開" id="📍">
      <rect x="8" width="24" height="24" class="café"/>
      <rect x="40" width="24" height="24" class="cafe\u0301"/>
      <rect x="72" width="24" height="24" class="مستودع"/>
      <text x="10" y="70" class="仮稿">Draft</text>
    </g>
  </svg>`;
  const result = await readSvgFile(new File([source], 'Layers.svg'), AbortSignal.timeout(5000));
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.notes, []);
  assert.deepEqual(result.project.pages[0].objects.map(item => item.fill), ['#003399', '#000000', '#339900']);
});

test('keeps hidden SVG drafts out of saved drawings when ancestor classes repeat', async () => {
  for (const [selector, visible] of [
    ['.chart > .series .draft', false],
    ['.chart > .series .\\64 raft', false],
    ['.chart > .series > .draft', true],
    ['.chart > .series > .series .draft', false],
    ['.chart > .series .series .draft', false],
    ['.chart\t> .series\n.draft', false],
    ['.chart > .missing .draft', true],
  ]) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
      <style>${selector} { display:none }</style>
      <text x="12" y="23">Public</text>
      <g class="chart"><g class="series"><g class="series">
        <text class="draft" x="10" y="70">Draft</text>
      </g></g></g>
    </svg>`;
    const signal = AbortSignal.timeout(5000);
    const result = await readSvgFile(new File([source], 'Draft.svg'), signal);
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.notes, [], selector);
    const packed = await packDrawingFile('project', [result.project], result.project.assets, undefined, signal);
    const saved = await openDrawingFile(new File([packed], 'Draft.strata-diagram'), signal);
    const objects = saved.entries[0].pages[0].objects;
    assert.deepEqual(objects.map(object => object.label), visible ? ['Public', 'Draft'] : ['Public'], selector);
  }
});

test('keeps explicitly visible SVG text runs while reserving the advance of hidden text', async () => {
  const source = (visibility) => `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="180">
    <text x="30" y="45">Heading</text>
    <text x="30" y="78" visibility="${visibility}"><tspan visibility="visible">Gate seven opens</tspan><tspan x="30" y="100">Draft</tspan></text>
    <text x="170" y="130" text-anchor="middle"><tspan>Left</tspan><tspan visibility="${visibility}">Reserve</tspan><tspan>Right</tspan></text>
    <text x="30" y="155" display="none"><tspan visibility="visible">Suppressed</tspan></text>
  </svg>`;
  async function open(visibility) {
    const result = await readSvgFile(new File([source(visibility)], 'Dispatch.svg'), AbortSignal.timeout(5000));
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.notes, []);
    return result.project.pages[0].objects.map(({ label, x, y, width, height }) => ({ label, x, y, width, height }));
  }
  const actual = await open('hidden');
  assert.deepEqual(actual.map(({ label }) => label), ['Heading', 'Gate seven opens', 'Left', 'Right']);
  const reference = (await open('visible')).filter(({ label }) => label !== 'Draft' && label !== 'Reserve');
  assert.deepEqual(actual, reference);
});

test('preserves SVG text advances for unpainted spans, including fully transparent subtrees', async () => {
  async function layout(middle) {
    const rows = ['start', 'middle', 'end'].map((anchor, i) =>
      `<text x="300" y="${40 + i * 50}" text-anchor="${anchor}">Left${middle}<tspan>Right</tspan></text>`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200">${rows.join('')}</svg>`;
    const result = await readSvgFile(new File([svg], 'Labels.svg'), AbortSignal.timeout(5000));
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.notes, []);
    return result.project.pages[0].objects.map(({ label, x, y, width }) => ({ label, x, y, width }));
  }
  const visible = await layout('<tspan>Space</tspan>');
  const neighbours = visible.filter(({ label }) => label !== 'Space');
  assert.equal(neighbours.length, 6);
  for (const attr of ['fill="none"', 'fill="transparent"', 'fill="#f000"', 'fill-opacity="0%"',
    'style="fill:rgba(255,0,0,0)"', 'opacity="0"']) {
    assert.deepEqual(await layout(`<tspan ${attr}>Space</tspan>`), neighbours, attr);
  }
  assert.deepEqual(await layout('<tspan opacity="0"><tspan opacity="1">Space</tspan></tspan>'), neighbours);
  assert.deepEqual(await layout('<tspan fill="none"><tspan fill="black">Space</tspan></tspan>'), visible);
  const removed = await layout('');
  assert.notDeepEqual(removed, neighbours);
  assert.deepEqual(await layout('<tspan display="none">Space</tspan>'), removed);
});

test('restores SVG text in a positive-size descendant without measuring zero-size siblings', async () => {
  const open = (size, body) => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="120">
      <text x="210" y="60" text-anchor="middle" font-size="${size}">${body}</text></svg>`;
    return readSvgFile(new File([source], 'Gate.svg'), AbortSignal.timeout(5000));
  };
  assert.equal((await open(0, 'XX<tspan>YY</tspan>')).issue?.code, 'svgEmpty');
  const reference = await open(20, 'Gate');
  const restored = await open(0, 'XX<tspan font-size="20">Gate</tspan>XX');
  assert.equal(restored.issue, undefined);
  assert.deepEqual(restored.notes, []);
  assert.deepEqual(restored.project.pages[0].objects, reference.project.pages[0].objects);
});

test('keeps a shared SVG text anchor across relative baseline shifts until an absolute position', async () => {
  for (const anchor of ['middle', 'start', 'end']) {
    async function layout(body) {
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="160">
        <text transform="scale(2)" x="105" y="30" text-anchor="${anchor}" font-size="12.5">${body}</text></svg>`;
      const result = await readSvgFile(new File([source], 'Subscripts.svg'), AbortSignal.timeout(5000));
      assert.equal(result.issue, undefined);
      assert.deepEqual(result.notes, []);
      return result.project.pages[0].objects.map(({ label, x, y, width }) => ({ label, center: x + width / 2, y }));
    }
    const plain = await layout('A<tspan>B</tspan><tspan>C</tspan>');
    const raised = plain.map(item => item.label === 'B' ? { ...item, y: item.y - 6 } : item);
    assert.deepEqual(await layout('A<tspan dy="-3">B</tspan><tspan dy="3">C</tspan>'), raised, anchor);
    assert.deepEqual(await layout('A<tspan font-size="0" dy="-3">XX<tspan font-size="12.5">B</tspan></tspan><tspan dy="3">C</tspan>'), raised, anchor);
    const absolute = await layout('A<tspan y="27">B</tspan><tspan y="30">C</tspan>');
    assert.deepEqual(absolute.map(item => item.y), raised.map(item => item.y));
    if (anchor !== 'start') assert.notEqual(absolute[0].center, raised[0].center);
  }
});

test('recovers surrounding SVG objects with a malformed path and exposes issues for unusable documents', async () => {
  const fixed = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M10 10 L nope"/><rect width="60" height="40"/></svg>';
  const open = (text, signal = AbortSignal.timeout(5000)) => readSvgFile(new File([text], 'Sample.svg'), signal);
  const partial = await open(fixed);
  assert.equal(partial.project.pages[0].objects.length, 1);
  assert.deepEqual(partial.notes.map(({ code }) => code), ['svgPath']);
  assert.equal((await open('<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>')).issue.code, 'dtd');
  assert.equal((await open('<svg><g></svg>')).issue.code, 'xml');
  assert.equal((await open('<svg xmlns="http://www.w3.org/2000/svg"><defs/></svg>')).issue.code, 'svgEmpty');
  await assert.rejects(open(fixed, AbortSignal.abort()), { name: 'AbortError' });
});

test('renders every built-in icon band within the reserved worksheet margins', () => {
  const groups = ['3Arrows', '3ArrowsGray', '3Flags', '3TrafficLights1', '3TrafficLights2', '3Signs', '3Symbols', '3Symbols2',
    '4Arrows', '4ArrowsGray', '4RedToBlack', '4Rating', '4TrafficLights', '5Arrows', '5ArrowsGray', '5Rating', '5Quarters',
    '3Stars', '3Triangles', '5Boxes'];
  for (const iconSet of groups) {
    const points = Array.from({ length: Number(iconSet[0]) }, () => ({}));
    const style = readWorksheetIconSet({ iconSet: { iconSet }, points }, true);
    const thresholds = points.slice(1).map((_, index) => index + 1);
    const project = projectWorksheetIconSet(style, thresholds);
    const artwork = points.map((_, index) => worksheetCellAppearance({ iconSet: project(index) }, 180, 30));
    for (const { shapes, left, right } of artwork) {
      assert.equal(left, 0);
      assert.equal(right, 16);
      assert.ok(shapes.every(({ d, color, x, y, width, height }) =>
        d && /^#[0-9a-f]{6}$/u.test(color) && x > .8 && x + width < 1 && y > 0 && y + height < 1), iconSet);
      assert.ok(shapes.length > 0, iconSet);
    }
    assert.equal(new Set(artwork.map(({ shapes }) => JSON.stringify(shapes.map(({ d, color }) => [d, color])))).size, points.length, iconSet);
  }
  assert.deepEqual(worksheetCellAppearance({ iconSet: { mark: 'none', showValue: false } }, 180, 30),
    { shapes: [], hideValue: true, align: 'right', left: 0, right: 0, marker: undefined });
});

test('plots two measured series, eight asymmetric ranges and an explicit break from a local worksheet', async () => {
  const workbook = await openSheetPreview(new File([measurementCsv], 'measurements.csv', { type: 'text/csv' }));
  const columns = plotColumns(plotMapping);
  const data = await workbook.projectRows(0, { first: 1, last: 9, columns, limit: 512, includeNumbers: true });
  const options = { titles: { x: 'Time (s)', y: 'Signal (mV)' } };
  const line = planWorksheetPlot(data, columns, plotMapping, options);
  assert.deepEqual([line.points, line.series, line.gaps, line.intervals], [8, 2, 1, 8]);
  assert.deepEqual(line.issues, []);
  const firstTrace = line.items.find(({ weight, color }) => weight === 2.4 && color === '#22538d');
  const commands = firstTrace.contours[0].commands;
  assert.deepEqual(commands.map(({ type }) => type), ['M', 'L', 'M', 'L']);
  assert.ok(commands[1].values[0] < commands[2].values[0]);
  const [a] = line.unitPoints;
  const b = line.unitPoints.find(({ row }) => row === 2);
  assert.ok(Math.abs((a.plotLower - a.plotUpper) / (b.plotLower - b.plotUpper) - 2 / 3) < 1e-10);
  assert.ok(a.plotUpper < a.plotY && a.plotLower > a.plotY);
  assert.ok(line.items.length < 40);
  const source = { sheet: 0, range: { top: 0, left: 0, right: 4, bottom: 9 }, mapping: plotMapping, mode: 'line' };
  const asset = { id: 'worksheet-plot-source-1', kind: 'workbook', name: 'measurements.csv', blob: new File([measurementCsv], 'measurements.csv') };
  const items = line.items.map((item) => item.id === line.anchor ? { ...item, asset: asset.id, plot: source } : item);
  const blob = await packDrawingFile('project', [{ kind: 'project', name: 'Measurements', objects: items }], new Map([[asset.id, asset]]));
  const { entries: [entry], assets } = await openDrawingFile(new File([blob], 'measurements.strata-diagram'));
  const holder = entry.objects.find(({ plot }) => plot);
  assert.deepEqual(holder.plot, source);
  assert.equal(await assets.get(holder.asset).blob.text(), measurementCsv);
  assert.equal(new Set(entry.objects.flatMap(({ groupIds }) => groupIds ?? [])).size, 1);
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: items.map((item) =>
    item.plot ? { ...item, plot: { ...source, mapping: { ...plotMapping, y: 70 } } } : item) })), /worksheet plot source/);

  const scatter = planWorksheetPlot(data, columns, plotMapping, { ...options, mode: 'scatter' });
  assert.equal(scatter.intervals, 8);
  assert.ok(scatter.items.every(({ weight }) => weight !== 2.4));
});

test('retains source precision and diagnoses invalid data at its physical row', async () => {
  const book = await openSheetPreview(await preciseMeasurements());
  const columns = [1, 2];
  const data = await book.projectRows(0, { first: 40, last: 42, columns, limit: 4, includeNumbers: true });
  const result = planWorksheetPlot(data, columns, { x: 1, y: 2 });
  assert.deepEqual(result.issues, [{ code: 'invalidY', row: 41, column: 2 }]);
  assert.deepEqual(result.unitPoints.map(({ row, x, y }) => [row, x, y]),
    [[40, 1.234567, 123456.789], [42, 3.234567, 123456.133]]);
  assert.ok(result.unitPoints[0].plotY < result.unitPoints[1].plotY);
  assert.ok(result.items.every(({ weight }) => weight !== 2.4));
  assert.deepEqual(planWorksheetPlot(data, columns, { x: 1, y: 2 }, { available: 1 }).issues, [{ code: 'capacity' }]);
  assert.deepEqual(planWorksheetPlot(data, columns, { x: 1, y: 2, lower: 3 }).issues, [{ code: 'columns' }]);
});

test('batches 512 intervals and markers into bounded vectors and keeps numeric signs on distant axes', () => {
  const rows = Array.from({ length: 512 }, (_, index) => {
    const y = (index + 4) * 1e260;
    return { row: index + 1, values: [], numbers: [index - 250, y, y - 1e260, y + 3e260] };
  });
  const plot = planWorksheetPlot({ rows, overflow: false }, [0, 1, 2, 3], { x: 0, y: 1, lower: 2, upper: 3 });
  assert.equal(plot.points, 512);
  assert.equal(plot.intervals, 512);
  assert.ok(plot.items.length < 40);
  assert.ok(plot.unitPoints.every(({ plotX, plotY }) => Number.isFinite(plotX) && Number.isFinite(plotY)));
  assert.ok(plot.items.some(({ label }) => label?.startsWith('-')));
  const text = JSON.stringify({ format: 'strata-diagram', version: 1, objects: plot.items });
  assert.equal(parseDiagram(text).objects.length, plot.items.length);
  assert.deepEqual(planWorksheetPlot({ rows, overflow: true }, [0, 1], { x: 0, y: 1 }).issues, [{ code: 'tooManyRows' }]);
});

test('plots several Y columns with one X, their own errors and cell addresses in a portable source', async () => {
  const csv = wideMeasurementsCsv;
  const file = new File([csv], 'shared-time.csv');
  const mapping = { x: 0, traces: [
    { name: 'Control (mV)', y: 1, lower: 2, upper: 3 }, { name: 'Treatment (mV)', y: 4, lower: 5, upper: 6 },
  ] };
  const columns = plotColumns(mapping);
  assert.deepEqual(columns, [0, 1, 2, 3, 4, 5, 6]);
  const reader = await openSheetPreview(file);
  const projection = await reader.projectRows(0, { first: 1, last: 6, columns, limit: 32, includeNumbers: true });
  const result = planWorksheetPlot(projection, columns, mapping, { titles: { x: 'Time (s)', y: 'Voltage (mV)' } });
  assert.deepEqual([result.points, result.gaps, result.series, result.intervals], [10, 2, 2, 10]);
  assert.deepEqual(result.issues, [{ code: 'invalidY', row: 4, column: 4 }]);
  assert.deepEqual(result.items.filter(({ weight }) => weight === 2.4).map(({ contours: [path] }) => path.commands.map(({ type }) => type).join('')),
    ['MLMLL', 'MLLML']);
  const bothFromRowOne = result.unitPoints.filter(({ row }) => row === 1);
  assert.deepEqual(bothFromRowOne.map(({ series, column, x, y, lower, upper }) => [series, column, x, y, lower, upper]), [
    ['Control (mV)', 1, 0, 8, 7, 9], ['Treatment (mV)', 4, 0, 11, 10, 13],
  ]);
  const source = { sheet: 0, range: { top: 0, bottom: 6, left: 0, right: 6 }, mapping, mode: 'line' };
  const asset = { id: 'wide-source-worksheet-1', kind: 'workbook', name: file.name, blob: file };
  const objects = result.items.map((item) => item.id === result.anchor ? { ...item, asset: asset.id, plot: source } : item);
  const blob = await packDrawingFile('project', [{ kind: 'project', name: 'Measurements', objects }], new Map([[asset.id, asset]]));
  const { entries: [entry], assets } = await openDrawingFile(new File([blob], 'shared-time.strata-diagram'));
  const restored = entry.objects.find(({ plot }) => plot);
  assert.deepEqual(restored.plot, source);
  assert.equal(await assets.get(restored.asset).blob.text(), csv);
  const repeated = { ...mapping, traces: [mapping.traces[0], mapping.traces[0]] };
  assert.deepEqual(planWorksheetPlot(projection, columns, repeated).issues, [{ code: 'columns' }]);
});

test('uses equal distances per logarithmic decade and reviews rows and bounds outside the axis domain', async () => {
  const file = new File([logarithmicMeasurementsCsv], 'logarithmic.csv');
  const book = await openSheetPreview(file);
  const columns = [0, 1, 2, 3];
  const mapping = { x: 0, y: 1, series: null, lower: 2, upper: 3 };
  const data = await book.projectRows(0, { first: 1, last: 8, columns, includeNumbers: true, limit: 24 });
  const scales = { x: 'linear', y: 'log' };
  const line = planWorksheetPlot(data, columns, mapping, { scales, titles: { x: 'Time (s)', y: 'Signal' } });
  assert.deepEqual([line.points, line.gaps, line.intervals], [6, 2, 5]);
  assert.deepEqual(line.issues, [
    { code: 'logY', row: 3, column: 1 }, { code: 'logBounds', row: 4, column: 2 }, { code: 'logY', row: 7, column: 1 },
  ]);
  assert.deepEqual(line.unitPoints.map(({ y }) => y), [.01, .1, 1, 10, 100, 1000]);
  const positions = line.unitPoints.map(({ plotY }) => plotY);
  const decade = positions[0] - positions[1];
  assert.ok(decade > 0 && positions.slice(1).every((pixel, index) => Math.abs(positions[index] - pixel - decade) < 1e-8));
  assert.ok(line.items.some(({ label }) => label === 'Signal (log10)'));
  const marker = line.items.findIndex(({ weight }) => weight === 2.05);
  assert.equal(line.items[marker + 1].weight, 1.3);
  assert.deepEqual(line.items.find(({ weight }) => weight === 2.4).contours[0].commands.map(({ type }) => type), ['M', 'L', 'M', 'L', 'L']);
  const xLog = planWorksheetPlot(data, columns, mapping, { scales: { x: 'log', y: 'linear' } });
  assert.deepEqual(xLog.issues, [{ code: 'logX', row: 1, column: 0 }]);
  const source = { sheet: 0, mode: 'line', range: { top: 0, bottom: 8, left: 0, right: 3 }, mapping, scales };
  const anchor = line.items.find(({ id }) => id === line.anchor);
  const figure = { format: 'strata-diagram', version: 1, objects: line.items.map((item) =>
    item === anchor ? { ...item, asset: 'log-chart-attachment', plot: source } : item) };
  assert.deepEqual(parseDiagram(JSON.stringify(figure)).objects.find(({ plot }) => plot).plot, source);
});

test('prints distinct log axis ticks when positive samples are very close', () => {
  const listed = [1.234567, 1.234568, 1.234569];
  const rows = listed.map((value, row) => ({ row, values: [String(row), String(value)], numbers: [row, value] }));
  const plot = planWorksheetPlot({ rows }, [0, 1], { x: 0, y: 1 }, { scales: { x: 'linear', y: 'log' } });
  assert.deepEqual(plot.unitPoints.map(({ y }) => y), listed);
  const yLabels = plot.items.filter(({ kind, label }) => kind === 'text' && label.startsWith('1.234')).map(({ label }) => label);
  assert.ok(yLabels.length > 2);
  assert.equal(yLabels.length, new Set(yLabels).size);
});

test('aligns the log scale with printed values even when rounded labels look distinct', () => {
  const rows = [1_000_000, 1_000_001].map((value, row) => ({ row, values: [], numbers: [row, value] }));
  const plot = planWorksheetPlot({ rows }, [0, 1], { x: 0, y: 1 }, { scales: { y: 'log' } });
  const [first, last] = plot.unitPoints;
  const ticks = plot.items.filter(({ label }) => Number(label) >= first.y);
  assert.ok(ticks.length >= 3);
  const step = Math.abs(ticks[1].y - ticks[0].y);
  for (const { label, y, height } of ticks) {
    const fraction = Math.log1p((Number(label) - first.y) / first.y) / Math.log1p((last.y - first.y) / first.y);
    const expected = first.plotY + fraction * (last.plotY - first.plotY);
    assert.ok(Math.abs(y + height / 2 - expected) <= .001 * step, label);
  }
});

for (const scale of ['linear', 'log']) {
  test(`keeps adjacent microsecond timestamps separated on ${scale} worksheet axes and in SVG`, async () => {
    const times = [1_700_000_000_000_000, 1_700_000_000_000_001, 1_700_000_000_000_002];
    const csv = ['Clock A (us),Clock B (us)', ...times.map((value) => value + ',' + value)].join('\n');
    const workbook = await openSheetPreview(new File([csv], 'clock-sync.csv', { type: 'text/csv' }));
    const data = await workbook.projectRows(0, { first: 1, last: 3, columns: [0, 1], limit: 4, includeNumbers: true });
    const plot = planWorksheetPlot(data, [0, 1], { x: 0, y: 1 }, { scales: { x: scale, y: scale } });
    assert.deepEqual(plot.unitPoints.map(({ x }) => x), times);
    const [a, b, c] = plot.unitPoints;
    assert.ok(a.plotX < b.plotX && b.plotX < c.plotX && a.plotY > b.plotY && b.plotY > c.plotY);
    assert.ok(Math.abs((a.plotX + c.plotX) / 2 - b.plotX) < .001);
    assert.ok(Math.abs((a.plotY + c.plotY) / 2 - b.plotY) < .001);
    const svg = svgFigure(figureScene(plot.items, measure), { title: 'Clock comparison' });
    for (const { x, plotX, plotY } of plot.unitPoints) {
      const ticks = plot.items.filter(({ label }) => label === String(x));
      assert.equal(ticks.length, 2);
      assert.ok(ticks.some((item) => Math.abs(item.x + item.width / 2 - plotX) < .001));
      assert.ok(ticks.some((item) => Math.abs(item.y + item.height / 2 - plotY) < .001));
      assert.equal(svg.split('>' + x + '</text>').length - 1, 2);
    }
  });
}

test('uses only representable, unique ticks between adjacent measurements', () => {
  for (const scale of ['linear', 'log']) {
    for (const values of [[1, 1 + Number.EPSILON], [Number.MIN_VALUE, 2 * Number.MIN_VALUE], [Number.MIN_VALUE]]) {
      const rows = values.map((y, row) => ({ row, values: [], numbers: [row, y] }));
      const plot = planWorksheetPlot({ rows }, [0, 1], { x: 0, y: 1 }, { scales: { y: scale } });
      const ticks = plot.items.filter(({ kind, y, fontSize }) => kind === 'text' && fontSize === 17 && y < 313);
      assert.deepEqual(ticks.map(({ label }) => Number(label)), values);
    }
  }
});

test('preserves equal error bounds below zero and leaves the zero baseline in column plots', () => {
  const y = -1_700_000_000_000_001;
  const rows = [{ row: 1, values: [], numbers: [1, y, y - 1, y + 1] }];
  const mapping = { x: 0, y: 1, lower: 2, upper: 3 };
  const [point] = planWorksheetPlot({ rows }, [0, 1, 2, 3], mapping).unitPoints;
  assert.ok(point.plotLower > point.plotY && point.plotUpper < point.plotY);
  assert.ok(Math.abs((point.plotLower + point.plotUpper) / 2 - point.plotY) < .001);
  const [column] = planWorksheetPlot({ rows }, [0, 1, 2, 3], mapping, { mode: 'column' }).unitPoints;
  assert.ok(column.plotY > column.plotBaseline);
});


test('stacked worksheet panels share physical X coordinates, distinct Y ranges and a single labeled X axis', async () => {
  const book = await openSheetPreview(new File([panelMeasurementsCsv], 'panels.csv'));
  const columns = plotColumns(panelPlotMapping);
  const projection = await book.projectRows(0, { first: 1, last: 6, columns, includeNumbers: true, limit: 24 });
  const titles = { x: '时间 (s)', y: 'Measurement' };
  const stack = planWorksheetPlot(projection, columns, panelPlotMapping, { layout: 'stacked', titles });
  assert.deepEqual([stack.points, stack.series, stack.intervals, stack.gaps], [7, 2, 7, 5]);
  assert.deepEqual(stack.issues, []);
  const common = stack.unitPoints.filter(({ x }) => x === 2);
  assert.equal(common.length, 2);
  assert.equal(common[0].plotX, common[1].plotX);
  const upperPanel = stack.unitPoints.filter(({ column }) => column === 1);
  const lowerPanel = stack.unitPoints.filter(({ column }) => column === 4);
  assert.ok(Math.max(...upperPanel.map(({ plotY }) => plotY)) < Math.min(...lowerPanel.map(({ plotY }) => plotY)));
  for (const point of common) assert.ok(point.plotUpper < point.plotY && point.plotY < point.plotLower);
  assert.equal(stack.items.filter(({ label }) => label === titles.x).length, 1);
  assert.equal(new Set(stack.items.map(({ groupIds }) => groupIds[0])).size, 1);
  assert.equal(new Set(stack.items.map(({ groupIds }) => groupIds[1])).size, 2);
  const range = { top: 0, bottom: 6, left: 0, right: 6 };
  const source = { sheet: 0, range, mode: 'line', mapping: panelPlotMapping, layout: 'stacked' };
  const figure = { format: 'strata-diagram', version: 1, objects: stack.items.map((item) =>
    item.id === stack.anchor ? { ...item, asset: 'panel-chart-attachment', plot: source } : item) };
  assert.deepEqual(parseDiagram(JSON.stringify(figure)).objects.find(({ plot }) => plot).plot, source);
  const logarithmic = planWorksheetPlot(projection, columns, panelPlotMapping, { layout: 'stacked', titles, scales: { y: 'log' } });
  assert.ok(logarithmic.items.some(({ label }) => label === '响应比 (ratio) (log10)'));
  const logCommon = logarithmic.unitPoints.filter(({ x }) => x === 2);
  assert.equal(logCommon[0].plotX, logCommon[1].plotX);
  const singleRange = { rows: projection.rows.slice(0, 2), overflow: false };
  const missing = planWorksheetPlot(singleRange, columns, panelPlotMapping, { layout: 'stacked', titles });
  assert.deepEqual(missing.issues, [{ code: 'emptyPanel', name: '响应比 (ratio)' }, { code: 'panelCount' }]);
  assert.equal(missing.items, undefined);
});

test('stacking a grouped worksheet keeps the series names and Y units on separate native panels', async () => {
  const book = await openSheetPreview(new File([measurementCsv], 'groups.csv'));
  const columns = plotColumns(plotMapping);
  const projection = await book.projectRows(0, { first: 1, last: 9, columns, includeNumbers: true, limit: 24 });
  const titles = { x: 'Time (s)', y: 'Signal (mV)' };
  const plan = planWorksheetPlot(projection, columns, plotMapping, { layout: 'stacked', mode: 'scatter', titles });
  const common = plan.unitPoints.filter(({ x }) => x === 3);
  assert.equal(common.length, 2);
  assert.equal(common[0].plotX, common[1].plotX);
  assert.ok(plan.items.some(({ label }) => label === 'A · Signal (mV)'));
  assert.ok(plan.items.some(({ label }) => label === 'B · Signal (mV)'));
  assert.ok(plan.items.every(({ weight }) => weight !== 2.4));
});


for (const [axis, first, step] of [
  ['date', Date.parse('2025-12-31T23:59:59.992Z'), 8],
  ['linear', 123456789, 23],
  ['log', 100000, 10],
  ['category', 0, 1],
]) {
  test(`separates worksheet ${axis} tick labels at their actual horizontal positions`, () => {
    const rows = [0, 1, 2].map(row => {
      const value = first + step * row;
      const text = axis === 'category' ? 'Measurement over time at site ' + row : String(value);
      return { row, date: value, values: [text, String(row)], numbers: [value, row] };
    });
    const plot = planWorksheetPlot({ rows }, [0, 1], { x: 0, y: 1 }, { scales: { x: axis, y: 'linear' } });
    const labels = figureScene(plot.items).flatMap(item => item.labels)
      .filter(label => label.y > 313 && label.fontSize <= 17).sort((a, b) => a.x - b.x);
    assert.ok(labels.length >= 2);
    for (const [index, next] of labels.slice(1).entries()) {
      const previous = labels[index];
      const gap = next.x - previous.x - (previous.width + next.width) / 2;
      assert.ok(gap >= 6, previous.value + ' and ' + next.value + ' have a ' + gap + ' px gap');
    }
  });
}

test('labels both sides of a ten-day worksheet date axis across leap day', () => {
  const { ticks } = worksheetCalendarScale(['2024-02-24', '2024-02-29', '2024-03-05'].map(Date.parse));
  const labels = ticks.map(({ label }) => label);
  assert.ok(labels[0] < '2024-02-29' && labels.at(-1) > '2024-02-29', labels.join(', '));
});

test('charts actual elapsed time with readable date ticks and keeps the source address of an invalid date', async () => {
  const book = await openSheetPreview(new File([calendarCsv], 'time.csv'));
  const columns = [0, 1];
  const projection = await book.projectRows(0, { first: 1, last: 5, columns, dateColumn: 0, includeNumbers: true, limit: 12 });
  const titles = { x: '采样时间', y: '反应速率 (mg/s)' };
  const scales = { x: 'date', y: 'linear' };
  const plot = planWorksheetPlot(projection, columns, { x: 0, y: 1 }, { titles, scales });
  const times = plot.unitPoints.map(({ x, xText }) => [x, xText]);
  assert.deepEqual(times, sampleTimes.map((stamp) => [Date.parse(stamp), stamp.slice(0, 16).replace('T', ' ')]));
  const [a, b, c] = plot.unitPoints.map(({ plotX }) => plotX);
  assert.ok(Math.abs((c - b) / (b - a) - 5) < 1e-9);
  assert.deepEqual(plot.issues, [{ code: 'invalidDate', row: 4, column: 0 }, { code: 'invalidDate', row: 5, column: 0 }]);
  assert.ok(plot.items.some(({ label }) => label === '采样时间 (UTC)'));
  assert.ok(plot.items.filter(({ label }) => /^2024-01-\d{2}$/.test(label)).length > 2);
  const nearby = worksheetCalendarScale([Date.parse('2024-01-02T08:30:00.125Z'), Date.parse('2024-01-02T08:30:00.126Z')]);
  assert.equal(nearby.context, '2024-01-02');
  assert.ok(nearby.ticks.some(({ label }) => label === '08:30:00.125'));
  assert.equal(new Set(nearby.ticks.map(({ label }) => label)).size, nearby.ticks.length);
  const longer = worksheetCalendarScale([Date.parse('2024-02-11'), Date.parse('2024-08-21')]);
  assert.ok(longer.ticks.every(({ label }) => /^2024-\d{2}$/.test(label)));
});


test('keeps literal category order, signed columns and a real zero distinct from missing measurements', async () => {
  const workbook = await openSheetPreview(new File([categoryColumnCsv], 'balances.csv'));
  const columns = [0, 1, 2];
  const data = await workbook.projectRows(0, { first: 1, last: 3, columns, includeNumbers: true, limit: 12 });
  const mapping = { x: 0, traces: [{ y: 1, name: 'Baseline' }, { y: 2, name: 'Change' }] };
  const options = { mode: 'column', scales: { x: 'category' } };
  const plan = planWorksheetPlot(data, columns, mapping, options);
  assert.deepEqual([plan.points, plan.series, plan.gaps], [4, 2, 2]);
  assert.deepEqual(plan.unitPoints.map(({ xText, y }) => [xText, y]), [['001', 4], ['010', 0], ['001', -2], ['A-2', 3]]);
  const [above, zero, below] = plan.unitPoints;
  assert.ok(above.plotY < above.plotBaseline);
  assert.equal(zero.plotY, zero.plotBaseline);
  assert.ok(below.plotY > below.plotBaseline);
  assert.ok(above.plotX < below.plotX);
  const labels = plan.items.filter(({ label }) => ['001', '010', 'A-2'].includes(label));
  assert.deepEqual(labels.map(({ label }) => label), ['001', '010', 'A-2']);
  const repeated = { ...data, rows: [...data.rows, { row: 4, values: ['001', '5', ''], numbers: [1, 5, null] }] };
  assert.deepEqual(planWorksheetPlot(repeated, columns, mapping, options).issues, [{ code: 'duplicateColumn', row: 4, column: 0 }]);
  assert.deepEqual(planWorksheetPlot(data, columns, mapping, { ...options, scales: { x: 'category', y: 'log' } }).issues,
    [{ code: 'linearColumn' }]);
});

test('lays out editable Mermaid sequence messages and keeps lifeline attachments when a participant moves', () => {
  const plan = planMermaidSequence(reviewSequence);
  assert.equal(plan.issue, undefined);
  assert.deepEqual([plan.nodeCount, plan.edgeCount, plan.fragmentCount], [3, 6, 2]);
  const { objects } = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: plan.objects }));
  const signals = objects.filter(({ kind, from }) => kind === 'edge' && from.port);
  const nodes = shapeMap(objects);
  const reader = objects.find(({ label }) => label === '读数台');
  const activate = signals[0];
  const pulse = nodes.get(activate.to.port.id);
  assert.equal(pulse.groupIds[0], reader.groupIds[0]);
  assert.equal(pulse.width, 16);
  assert.equal(signals[1].from.port.id, pulse.id);
  assert.equal(signals[2].strokeStyle, 'dash');
  assert.equal(signals[4].from.port.id, pulse.id);
  assert.equal(signals[5].from.port.id, signals[5].to.port.id);
  assert.notEqual(signals[5].from.port.id, pulse.id);
  assert.equal(signals[5].waypoints.length, 2);
  assert.equal(objects.filter(({ groupFrame }) => groupFrame).length, 2);
  assert.deepEqual(objects.filter(({ label }) => /^\d+$/.test(label)).map(({ label }) => label), ['1','2','3','4','5','6']);
  assert.equal(objects.find(({ label }) => label === '核对后保存').kind, 'shape');

  const dx = 36, dy = 14;
  const moved = translateSelection(objects, expandGroups(objects, new Set([reader.id])), dx, dy);
  const after = shapeMap(moved);
  const route = (edge) => edgePath(moved.find(({ id }) => edge.id === id), after);
  const request = edgePath(activate, nodes);
  assert.deepEqual(route(activate), [request[0], [request[1][0] + dx, request[1][1] + dy]]);
  assert.deepEqual(route(signals[5]), edgePath(signals[5], nodes).map(([x, y]) => [x + dx, y + dy]));
});

test('checks Mermaid sequence ordering, arrowheads and source diagnostics inside Markdown', () => {
  const fenced = 'Guide\n~~~mermaid\n---\ntitle: Atelier local\n---\n%%{init: {}}%%\n' + reviewSequence + '\n~~~';
  assert.ok(isMermaidSequenceText(fenced));
  const graph = parseMermaidSequence(fenced, 240);
  assert.equal(graph.title, 'Atelier local');
  assert.deepEqual(graph.notes, [{ code: 'config', line: 6 }]);
  const arrows = [
    'sequenceDiagram', 'autonumber 10 2', 'A<<-->>B: Pair', 'activate A', 'A-)B: Async',
    'A--xB: Cancel', 'autonumber off', 'autonumber off', 'A->B: Without number',
    'autonumber on', 'B-->A: Done', 'deactivate A',
  ].join('\n');
  const plan = planMermaidSequence(arrows);
  assert.equal(plan.issue, undefined);
  assert.deepEqual(plan.objects.filter(({ kind }) => kind === 'edge').map(({ startMarker, endMarker, strokeStyle }) =>
    [startMarker, endMarker, strokeStyle]), [
    ['triangle','triangle','dash'], ['none','open','solid'], ['none','cross','dash'], ['none','none','solid'], ['none','none','dash'],
  ]);
  assert.deepEqual(plan.objects.filter(({ label }) => /^\d+$/.test(label)).map(({ label }) => label), ['10','12','14','16']);
  assert.deepEqual(planMermaidSequence('Guide\n~~~mermaid\nsequenceDiagram\nA->>B: Start\nelse Wrong\n~~~').issue,
    { code: 'sequenceBranch', line: 5 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nA-->>-B: Invalid').issue, { code: 'sequenceActivation', line: 2 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nloop Pending\nA->>B: Read').issue, { code: 'sequenceClose', line: 2 });
  assert.equal(planMermaidSequence(reviewSequence, 20).issue.code, 'capacity');
});

test('keeps Mermaid creation ports and both destruction ends on their editable participant groups', () => {
  const plan = planMermaidSequence(archiveSequence);
  assert.equal(plan.issue, undefined);
  assert.deepEqual([plan.nodeCount, plan.edgeCount], [4, 5]);
  const { objects } = parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: plan.objects }));
  const nodes = shapeMap(objects);
  const [open, create, call, clear, close] = objects.filter(({ kind }) => kind === 'edge');
  const pageItem = (label) => objects.find((item) => item.label === label);
  const gate = pageItem('Accueil'), store = pageItem('临时档案'), auditor = pageItem('Vérificatrice');
  const group = (item) => objects.filter(({ groupIds }) => groupIds?.[0] === item.groupIds[0]);
  const line = (item) => group(item).find(({ strokeStyle, contours }) => strokeStyle === 'dash' && contours);
  const mark = (item) => group(item).find(({ width, contours }) => width === 18 && contours);
  const at = (edge, index) => edgePath(edge, nodes)[index][1];
  assert.equal(open.to.port.id, line(gate).id);
  assert.equal(create.to.port.id, store.id);
  assert.equal(call.to.port.id, auditor.id);
  assert.equal(at(create, 1), store.y + store.height / 2);
  assert.equal(at(call, 1), auditor.y + auditor.height / 2);
  assert.equal(line(store).y, store.y + store.height);
  assert.equal(at(clear, 1), line(store).y + line(store).height);
  assert.equal(clear.endMarker, 'cross');
  assert.equal(mark(store), undefined);
  assert.equal(at(close, 0), line(gate).y + line(gate).height);
  assert.equal(at(close, 0), mark(gate).y + mark(gate).height / 2);
  assert.ok(line(auditor).y > line(gate).y);
  const moved = translateSelection(objects, expandGroups(objects, new Set([store.id])), 35, 11);
  for (const [edge, endpoint] of [[create, 1], [call, 0], [clear, 1]]) {
    const original = edgePath(edge, nodes);
    const received = edgePath(moved.find(({ id }) => id === edge.id), shapeMap(moved));
    assert.deepEqual(received[1 - endpoint], original[1 - endpoint]);
    assert.ok(Math.abs(received[endpoint][0] - original[endpoint][0] - 35) < 1e-6);
    assert.ok(Math.abs(received[endpoint][1] - original[endpoint][1] - 11) < 1e-6);
  }
});

test('projects Mermaid self-creation, activation closure and an outgoing handoff', () => {
  const lines = [
    'sequenceDiagram', 'create actor A as Départ', 'A->>+A: Launch',
    'destroy A', 'create participant B as 接续', 'A->>+B: Handoff', 'deactivate A',
    'Note over A: Last action', 'B->>B: Local', 'destroy B', 'B->>B: Stop',
  ].join('\n');
  const plan = planMermaidSequence(lines);
  assert.equal(plan.issue, undefined);
  const { objects } = plan, nodes = shapeMap(objects);
  const [launch, handoff, local, stop] = objects.filter(({ kind }) => kind === 'edge');
  const head = (label) => objects.find((item) => item.label === label);
  assert.deepEqual([launch.from.port.id, launch.to.port.id, handoff.to.port.id], [head('Départ').id, head('Départ').id, head('接续').id]);
  const y = edgePath(launch, nodes).map((point) => point[1]);
  assert.deepEqual(y, [y[0], y[0], y[3], y[3]]);
  assert.ok(y[3] > y[0]);
  const firstSpan = nodes.get(handoff.from.port.id);
  assert.equal(firstSpan.y, head('Départ').y + head('Départ').height);
  assert.equal(firstSpan.y + firstSpan.height, edgePath(handoff, nodes)[0][1]);
  const secondSpan = nodes.get(local.from.port.id);
  assert.equal(secondSpan.y, head('接续').y + head('接续').height);
  assert.equal(secondSpan.y + secondSpan.height, edgePath(stop, nodes).at(-1)[1]);
});

test('lays out editable participant boxes with stable hierarchy, fills and attached messages', () => {
  const mermaid = planMermaidSequence(boxedMermaidSequence);
  const plant = planPlantUmlSequence(boxedPlantUmlSequence);
  assert.equal(mermaid.issue, undefined);
  assert.equal(plant.issue, undefined);
  const inside = (outer, inner) => inner.x > outer.x && inner.y > outer.y &&
    inner.x + inner.width < outer.x + outer.width && inner.y + inner.height < outer.y + outer.height;
  for (const [plan, firstFill, secondFill] of [[mermaid, '#d8e8f0', 'none'], [plant, '#add8e6', '#f3ecff']]) {
    const byLabel = (label) => plan.objects.find((item) => item.label === label);
    const [outer, other] = plan.objects.filter((item) => item.groupFrame);
    assert.equal(outer.fill, firstFill);
    assert.equal(other.fill, secondFill);
    assert(inside(outer, byLabel('Système local')));
    assert(inside(outer, byLabel('入口')));
    assert(inside(outer, byLabel('账本')));
    assert(!inside(outer, byLabel('Partenaire')));
    assert.deepEqual(byLabel('写入').groupIds, [outer.id]);
    assert.equal(byLabel('Demander').groupIds, undefined);
    assert(byLabel('Demander').from.port && byLabel('Demander').to.port);
    if (plan === plant) {
      assert(inside(outer, other));
      assert(inside(other, byLabel('异步队列')));
      assert.deepEqual(byLabel('异步队列').groupIds.slice(0, -1), [outer.id, other.id]);
      assert.deepEqual(byLabel('Répartir').groupIds, [outer.id, other.id]);
    } else {
      assert(outer.x + outer.width < other.x);
      assert(inside(other, byLabel('Partenaire')));
    }
  }
});

test('keeps tall participant boxes continuous and reports the source line of conflicting declarations', () => {
  const source = ['sequenceDiagram', 'box hsla(210, 60%, 70%, 30%) Audit',
    'participant A', 'participant B', 'end', ...Array.from({ length: 55 }, (_, i) => 'A->>B: Lire ' + i)].join('\n');
  const plan = planMermaidSequence(source);
  const pieces = plan.objects.filter((item) => item.groupFrame);
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0].y + pieces[0].height, pieces[1].y);
  for (const [index, piece] of pieces.entries()) {
    assert.deepEqual(piece.groupIds, pieces[0].groupIds);
    assert.equal(piece.fill, '#dae8f6');
    const [fill, border] = piece.contours;
    assert.equal(fill.role, 'fill');
    assert.equal(border.role, 'detail');
    const seam = index === 0 ? 100 : 0;
    const commands = border.commands;
    assert(!commands.some((command, i) => command.type === 'L' && command.values[1] === seam && commands[i - 1].values[1] === seam));
  }
  const duplicate = 'sequenceDiagram\nbox One\nparticipant A\nend\nbox Two\nparticipant A\nend\nA->>B: Lire';
  assert.deepEqual(planMermaidSequence(duplicate).issue, { code: 'sequenceBoxMember', line: 6 });
  assert.deepEqual(planPlantUmlSequence('@startuml\nbox One\nparticipant A\nA -> B: Open\n@enduml').issue,
    { code: 'sequenceBoxClose', line: 2 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nbox North\nbox South\nparticipant A\nend\nend\nA->>B: Lire').issue,
    { code: 'sequenceBoxNested', line: 3 });
  const empty = planMermaidSequence('sequenceDiagram\nbox Empty region\nend\nA->>B: Lire');
  assert(!empty.objects.some((item) => item.groupFrame));
  const wide = planMermaidSequence(['sequenceDiagram', 'box LightBlue Registre',
    ...Array.from({ length: 16 }, (_, i) => 'participant A' + i), 'end', 'A0->>A15: Verify'].join('\n'));
  assert.equal(wide.issue, undefined);
  assert(wide.objects.filter((item) => item.groupFrame).length > 1);
  assert.equal(wide.objects.find(({ label }) => label === 'Registre').width, 2400);
});

test('points to the original Mermaid lifetime directive or message when its ordering is invalid', () => {
  const { issue } = planMermaidSequence('Guide\n~~~mermaid\nsequenceDiagram\ncreate participant C as New\n%% keep the original line\nA->>B: Other\n~~~');
  assert.deepEqual(issue, { code: 'sequenceCreateMessage', line: 4 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nA->>B: Open\ndestroy B\nA->>C: Other').issue,
    { code: 'sequenceDestroyMessage', line: 3 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nA->>B: Open\ncreate actor C').issue,
    { code: 'sequenceCreateMessage', line: 3 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nA->>B: Open\ndestroy B').issue,
    { code: 'sequenceDestroyMessage', line: 3 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nparticipant C\ncreate participant C\nA->>C: Other').issue,
    { code: 'sequenceActorId', line: 3 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\ndestroy B\nB->>A: Bye\nB->>A: Again').issue,
    { code: 'sequenceActorEnded', line: 4 });
  const deferred = planMermaidSequence('sequenceDiagram\nA->>B: Open\ncreate participant C\nopt Preparation\nNote over A: Wait\nB->>C: Create\nend');
  assert.equal(deferred.issue, undefined);
  assert.equal(deferred.fragmentCount, 1);
});

test('projects Mermaid and PlantUML roles into the same distinct editable symbols', () => {
  const mermaid = planMermaidSequence(typedMermaidSequence);
  const plantUml = planPlantUmlSequence(typedPlantUmlSequence);
  assert.equal(mermaid.issue, undefined);
  assert.equal(plantUml.issue, undefined);
  assert.deepEqual(mermaid.objects, plantUml.objects);
  assert.deepEqual([mermaid.nodeCount, mermaid.edgeCount], [8, 7]);

  const { objects } = mermaid;
  const heads = objects.filter(({ shape, label }) => shape === 'rounded' && label);
  assert.deepEqual(heads.map(({ label }) => label),
    ['审核员', 'Portail', '审批服务', 'Journal, 账本', 'Pièces jointes', "Dossier d'abord", 'Client', '待执行']);
  const marks = heads.map(({ y, groupIds }) =>
    objects.find((item) => item.kind === 'shape' && item.y < y && item.groupIds?.[0] === groupIds[0]));
  assert.equal(marks[6], undefined);
  assert.equal(marks[3].shape, 'database');
  const paths = marks.filter((mark) => mark?.contours).map((mark) => mark.contours[0].commands);
  assert.equal(new Set(paths.map((commands) => JSON.stringify(commands))).size, 6);
  for (const { type, values } of paths.flat()) {
    assert.equal(values.length, { M: 2, L: 2, C: 6, Z: 0 }[type]);
    assert.ok(values.every(Number.isFinite));
  }
  const create = objects.find(({ label }) => label === 'Planifier');
  assert.equal(create.to.port.id, heads.at(-1).id);
  assert.equal(marks.at(-1).y + marks.at(-1).height + 7, heads.at(-1).y);
  assert.equal(edgePath(create, shapeMap(objects)).at(-1)[1], heads.at(-1).y + heads.at(-1).height / 2);
});

test('reports unknown and unclosed Mermaid participant options on their source line', () => {
  const fenced = ['Guide', '~~~mermaid', 'sequenceDiagram', 'participant A@{type: repository}', 'A->>B: Lire', '~~~'].join('\n');
  assert.deepEqual(planMermaidSequence(fenced).issue, { code: 'sequenceRole', line: 4 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nparticipant A@{\n  type: database').issue, { code: 'unclosed', line: 2 });
  assert.deepEqual(planMermaidSequence('sequenceDiagram\nparticipant A@{type: [database]}\nA->>B: Read').issue,
    { code: 'sequenceOptions', line: 2 });
});

test('projects PlantUML nested returns, late creation and destruction into movable sequence parts', async () => {
  const file = new File([lifecyclePlantUml], 'Approval.puml');
  const reviewed = await readPlantUmlFile(file, AbortSignal.timeout(6000), { drawing: 'Untitled drawing' });
  assert.equal(reviewed.issue, undefined);
  const page = reviewed.project.pages[0], { objects } = page;
  assert.deepEqual(reviewed.reviews.get(page.id).summary, { nodeCount: 3, edgeCount: 7, fragmentCount: 1 });
  const nodes = shapeMap(objects);
  const head = objects.find(({ label }) => label === 'Archive');
  const desk = objects.find(({ label }) => label === '审批台');
  const client = objects.find(({ label }) => label === 'Acheteur');
  const signals = objects.filter(({ kind, from }) => kind === 'edge' && from.port);
  const [request, internal, create, innerReturn, outerReturn, destroy] = signals;
  const groupOf = (end) => nodes.get(end.port.id).groupIds[0];
  assert.equal(groupOf(request.from), client.groupIds[0]);
  assert.equal(groupOf(request.to), desk.groupIds[0]);
  assert.equal(internal.from.port.id, request.to.port.id);
  assert.notEqual(internal.to.port.id, request.to.port.id);
  assert.equal(innerReturn.from.port.id, internal.to.port.id);
  assert.equal(outerReturn.from.port.id, request.to.port.id);
  assert.equal(groupOf(outerReturn.to), client.groupIds[0]);
  assert.deepEqual([innerReturn.strokeStyle, outerReturn.strokeStyle], ['dash', 'dash']);
  assert.equal(create.to.port.id, head.id);
  assert.equal(head.y + head.height / 2, edgePath(create, nodes)[1][1]);
  const life = nodes.get(destroy.to.port.id);
  assert.equal(life.y, head.y + head.height);
  const death = edgePath(destroy, nodes)[1];
  assert.equal(life.y + life.height, death[1]);
  const mark = objects.find(({ groupIds, contours, width }) => groupIds?.[0] === head.groupIds[0] && contours && width === 18);
  assert.equal(mark.y + mark.height / 2, death[1]);
  assert.deepEqual(objects.filter(({ label }) => /^\d+$/.test(label)).map(({ label }) => label), ['2','4','6','8','10','12','14']);
  assert.equal(objects.find(({ label }) => label === '保留原始记录').kind, 'shape');
  const moved = translateSelection(objects, expandGroups(objects, new Set([head.id])), 24, 16);
  const movedNodes = shapeMap(moved);
  for (const edge of [create, destroy]) {
    const [from, to] = edgePath(edge, nodes);
    assert.deepEqual(edgePath(moved.find(({ id }) => id === edge.id), movedNodes), [from, [to[0] + 24, to[1] + 16]]);
  }
});

for (const [language, planSequence, source] of [
  ['Mermaid', planMermaidSequence, 'sequenceDiagram\nA->>+B: Submit\nNote over B: Under review\nB-->>-A: Reply'],
  ['PlantUML', planPlantUmlSequence, '@startuml\nA -> B ++ : Submit\nnote over B: Under review\nreturn Reply\n@enduml'],
]) test(language + ' keeps note text above lifelines and activation bars after saving', async () => {
  const plan = planSequence(source);
  assert.equal(plan.issue, undefined);
  const board = parseDiagram(await diagramFile(plan).text());
  const note = board.objects.find(item => item.label === 'Under review');
  const center = note.x + note.width / 2;
  const behind = board.objects.filter(item => item.kind === 'shape' && item !== note && item.x <= center &&
    item.x + item.width >= center && item.y < note.y && item.y + item.height > note.y + note.height);
  assert.equal(behind.length, 2);
  for (const item of behind) assert.ok(board.objects.indexOf(item) < board.objects.indexOf(note));
  const svg = svgFigure(figureBoard(board), { title: 'Approval' });
  const fill = svg.indexOf('fill="' + note.fill + '"');
  assert.ok(fill > 0 && fill < svg.indexOf('>Under review</text>'));
  for (const item of behind) {
    const stroke = svg.lastIndexOf('stroke="' + item.color + '"');
    assert.ok(stroke > 0 && stroke < fill);
  }
});

test('PlantUML treats quotes in messages, conditions and notes as text while keeping aliases unquoted', async () => {
  const source = [
    '@startuml', 'title "Draft" review', 'participant "Proof reader" as R', 'participant "Publisher" as P',
    'alt "ready"', 'R -> P ++ : "First" and "last"', 'note over R,P: "OK" received',
    'return "Done"', 'else "later" on hold', 'P --> R: `id`', 'end', '@enduml',
  ].join('\n');
  const plan = planPlantUmlSequence(source);
  assert.equal(plan.issue, undefined);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const captions = objects.map(item => item.label).filter(Boolean);
  for (const value of ['"Draft" review', 'Proof reader', 'Publisher', 'alt · "ready"', '"First" and "last"',
    '"OK" received', '"Done"', 'else · "later" on hold', '`id`']) assert.ok(captions.includes(value), value);
  assert.equal(plan.nodeCount, 2);
  assert.equal(plan.edgeCount, 3);
  assert.deepEqual(planPlantUmlSequence(source.replace('"First" and "last"', '"' + 'X'.repeat(159) + '"')).issue,
    { code: 'longLabel', line: 6 });
  assert.deepEqual(planPlantUmlSequence(source.replace('participant "Proof reader"', 'participant "Proof reader')).issue,
    { code: 'plantUmlSyntax', line: 3 });
});

test('resolves PlantUML explicit activation, reverse arrows and terminal errors on original lines', () => {
  const text = ['\x60\x60\x60plantuml', '@startuml', "' Comment", 'A -> B: Call', 'activate B',
    'B <- C: Reverse', 'return Reçu', 'A -> N ** : Start', 'N --> A: Ready', 'destroy N', '@enduml', '\x60\x60\x60'].join('\n');
  const plan = planPlantUmlSequence(text);
  assert.equal(plan.issue, undefined);
  const edges = plan.objects.filter(({ kind }) => kind === 'edge');
  assert.equal(edges[2].from.port.id, edges[0].to.port.id);
  assert.equal(edges[2].to.port.id, edges[0].from.port.id);
  assert.equal(edges[2].label, 'Reçu');
  assert.deepEqual(planPlantUmlSequence(text.replace('destroy N', 'destroy N\nN -> A: Later')).issue,
    { code: 'plantUmlLifecycle', line: 11 });
  assert.deepEqual(planPlantUmlSequence('@startuml\nreturn Unknown\n@enduml').issue,
    { code: 'plantUmlReturn', line: 2 });
  assert.deepEqual(planPlantUmlSequence('@startuml\n!include remote.puml\nA -> B: Call\n@enduml').issue,
    { code: 'plantUmlDirective', line: 2 });
  assert.equal(planPlantUmlSequence(lifecyclePlantUml, 12).issue.code, 'capacity');
  assert.deepEqual(planPlantUmlSequence('@startuml\nA -> B: Call').issue, { code: 'plantUmlEnd', line: 1 });
});

test('opens BPMN pools, lanes and explicit routes as editable drawing objects', async () => {
  const labels = { drawing: 'Untitled', page: (number) => 'View ' + number };
  const source = approvalBpmn.replace('bpmnElement="Decision"', 'bpmnElement="Decision" isMarkerVisible="true"');
  const { project, reviews } = await readBpmnFile(new File([source], 'Approval.BPMN'), undefined, labels);
  assert.equal(project.name, 'Approval');
  const [page] = project.pages;
  assert.deepEqual(reviews.get(page.id).summary, { pools: 1, lanes: 2, nodes: 5, edges: 4 });
  const item = (label) => page.objects.find((object) => object.label === label);
  const poolName = item('审批 / Approbation'), laneName = item('收件'), task = item('核对资料');
  const frame = (caption) => page.objects.find((object) => object.groupFrame && object.groupIds.at(-1) === caption.groupIds.at(-1));
  const pool = frame(poolName), lane = frame(laneName);
  assert.deepEqual([pool.x, pool.y, pool.width, pool.height], [80, 55, 760, 330]);
  assert.ok(pool.groupFrame && lane.groupFrame);
  assert.ok(poolName.y + poolName.height < laneName.y);
  assert.deepEqual(lane.groupIds.slice(0, -1), pool.groupIds);
  assert.deepEqual(task.groupIds, lane.groupIds);
  assert.ok(page.objects.some(({ shape }) => shape === 'bpmn-exclusive'));
  const decisionCaption = item('À compléter');
  const decisionEvent = page.objects.find((object) => object.shape === 'ellipse' && object.groupIds.at(-1) === decisionCaption.groupIds.at(-1));
  assert.ok(decisionCaption.x > decisionEvent.x + decisionEvent.width);
  const links = page.objects.filter(({ kind }) => kind === 'edge');
  assert.ok(links.every(({ from, to }) => from.port && to.port));
  const intake = links.find(({ to }) => to.port.id === task.id);
  const outgoing = links.find(({ from }) => from.port.id === task.id);
  const model = shapeMap(page.objects);
  assert.deepEqual(edgePath(intake, model), [[178, 137], [250, 137]]);
  assert.deepEqual(edgePath(outgoing, model), [[382, 137], [493, 137], [493, 259]]);
  assert.deepEqual(outgoing.waypoints, [[493, 137]]);
  model.set(task.id, { ...task, x: task.x + 28 });
  assert.deepEqual(edgePath(intake, model), [[178, 137], [278, 137]]);
});

test('places automatic BPMN captions away from routed edges and nearby artwork', async () => {
  const open = async (source) => {
    const { project } = await readBpmnFile(new File([source], 'Approval.bpmn'), undefined, { drawing: 'Drawing', page: String });
    const [{ objects }] = project.pages;
    const caption = objects.find(({ label }) => label.startsWith('Dossier complet'));
    const gateway = objects.find(({ id }) => id === caption.groupIds.at(-1));
    const frame = objects.find(({ id }) => id === caption.groupIds.at(-2));
    const nodes = shapeMap(objects);
    const paths = objects.filter(({ kind }) => kind === 'edge').map((edge) => edgePath(edge, nodes));
    const { bounds } = figureScene(objects).find(({ id }) => id === caption.id);
    return { caption, gateway, frame, paths, bounds };
  };
  const clear = ({ paths, bounds }) => paths.every((path) =>
    path.slice(1).every((point, index) => !segmentCrossesBox(path[index], point, bounds)));
  const plain = await open(approvalBpmn);
  assert.ok(clear(plain));
  assert.ok(plain.bounds.right < plain.gateway.x);
  const crowded = await open(approvalBpmn
    .replace('<bpmn:startEvent ', '<bpmn:task id="Nearby" name="Nearby task"/><bpmn:startEvent ')
    .replace('<bpmndi:BPMNShape id="Decision_di"', '<bpmndi:BPMNShape id="Nearby_di" bpmnElement="Nearby">' +
      '<dc:Bounds x="315" y="257" width="140" height="53"/></bpmndi:BPMNShape><bpmndi:BPMNShape id="Decision_di"'));
  assert.ok(clear(crowded));
  assert.ok(crowded.bounds.right < crowded.gateway.x && crowded.bounds.top > crowded.gateway.y + crowded.gateway.height);
  assert.ok(crowded.bounds.bottom < crowded.frame.y + crowded.frame.height);
  assert.deepEqual(crowded.paths, plain.paths);
  const authored = await open(approvalBpmn.replace('width="50" height="50"/></bpmndi:BPMNShape>',
    'width="50" height="50"/><bpmndi:BPMNLabel><dc:Bounds x="431" y="323" width="89" height="20"/>' +
      '</bpmndi:BPMNLabel></bpmndi:BPMNShape>'));
  const { x, y, width, height } = authored.caption;
  assert.deepEqual([x, y, width, height], [431, 323, 89, 20]);
  assert.deepEqual(authored.paths, plain.paths);
});

test('reads BPMN views in source order and reports missing drawing geometry', async () => {
  const labels = { drawing: 'Untitled', page: (number) => 'View ' + number };
  const prepare = (source) => readBpmnFile(new File([source], 'Approval.bpmn.xml'), undefined, labels);
  const view = approvalBpmn.slice(approvalBpmn.indexOf('<bpmndi:BPMNDiagram'), approvalBpmn.indexOf('</bpmn:definitions>'));
  const second = view.replace('id="ApprovalDiagram"', 'id="SecondDiagram" name="Site secondaire"');
  const source = approvalBpmn.replace('</bpmn:definitions>', second + '</bpmn:definitions>').replaceAll('bpmndi:', 'stage:').replace('xmlns:bpmndi=', 'xmlns:stage=');
  const { project, reviews } = await prepare(source);
  assert.deepEqual(project.pages.map(({ name }) => name), ['View 1', 'Site secondaire']);
  assert.ok(project.pages.every(({ id }) => reviews.get(id).summary.edges === 4));
  assert.equal((await prepare(approvalBpmn.replace(view, ''))).issue.code, 'bpmnViews');
  assert.equal((await prepare(approvalBpmn.replace('width="760"', 'width="unknown"'))).issue.code, 'bpmnBounds');
});

test('draw.io straight connectors cross the rectangle perimeter along the line between centers', async () => {
  const source = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="a" value="Left" vertex="1" parent="1" style="shape=rectangle;">
      <mxGeometry x="40" y="30" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="b" value="Right" vertex="1" parent="1" style="shape=rectangle;">
      <mxGeometry x="300" y="130" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="link" edge="1" parent="1" source="a" target="b" style="edgeStyle=none;">
      <mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel>`;
  const document = await readDrawioFile(new File([source], 'Two boxes.drawio'), null, AbortSignal.timeout(5000));
  const edge = document.project.pages[0].objects.find(item => item.kind === 'edge');
  assert.equal(edge.from.port.side, 'right');
  assert.equal(edge.to.port.side, 'left');
  const offset = 60 * (100 / 260) / 80;
  assert.ok(Math.abs(edge.from.port.ratio - (.5 + offset)) < 1e-6);
  assert.ok(Math.abs(edge.to.port.ratio - (.5 - offset)) < 1e-6);
});

test('a fixed interior draw.io site stays attached across native save, move and resize', async () => {
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="a" value="Left" vertex="1" parent="1" style="shape=rectangle;">
      <mxGeometry x="40" y="30" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="b" value="Right" vertex="1" parent="1" style="shape=rectangle;">
      <mxGeometry x="300" y="130" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="link" edge="1" parent="1" source="a" target="b" style="exitX=0.75;exitY=0.375;exitPerimeter=0;edgeStyle=none;">
      <mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel>`;
  const input = await readDrawioFile(new File([xml], 'Interior.drawio'), null, AbortSignal.timeout(5000));
  const page = input.project.pages[0];
  const native = parseDiagram(await diagramFile(page).text());
  const edge = native.objects.find(item => item.kind === 'edge');
  const source = native.objects.find(item => item.id === edge.from.port.id);
  const start = () => figureBoard(native).find(item => item.id === edge.id).points[0];
  assert.deepEqual(start(), [source.x + 90, source.y + 30]);
  Object.assign(source, { x: 60, y: 50, width: 240, height: 160 });
  assert.deepEqual(start(), [240, 110]);
  edge.from.port.fixed = [1.1, .25];
  assert.throws(() => parseDiagram(JSON.stringify({ format: 'strata-diagram', version: 1, objects: native.objects })),
    /Invalid diagram port/);
});
