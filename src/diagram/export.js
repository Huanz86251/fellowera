import { canvasPng, fitSuggestedFilename } from '../shared/io.js';
import { staticArrowLight } from './appearance.js';
import { embedCjkFont, embedPdfSubset } from '../pdf/font.js';
import { figureSymbolRanges, hasFigureSymbols } from './dimensions.js';
import { pdfDimensions, pngDimensions } from './figure-size.js';
import { assetDataUrl } from './media.js';
import { imageArtworkFrame, imageClipPath, imageCropSize, paintDiagramImage } from './image-crop.js';
import { imageFlipScale, imageSvgTransform, orientedImagePoint, orientedImageSize } from './image-orientation.js';
import { pathCommands } from './paths.js';
import { figureBoard, figureBounds, figureDelivery, figureHierarchy, lineFont, loadFigureFont, portableFigureFamily } from './scene.js';
import { overlapPanelBox, panelBounds } from './panels.js';
import { drawingPageDestination } from './page-links.js';
import { drawingBackgroundScene, withBackgroundLayers } from './background.js';
import { pageBackgroundGroups, pageBackgrounds } from './pages.js';
import { diagramPageArchiveFormats } from './page-export-formats.js';
import { exportName } from './project-file.js';
import { defaultDiagramLayers, visibleDiagramObjects } from './layers.js';
import { unfoldTopic } from './mind-map.js';
import { xmlText } from './xml.js';

const round = (number) => Math.round(number * 1000) / 1000;
const deliveryPaths = ({ paths, light }) => light ? [...paths, ...staticArrowLight(light)] : paths;
const needsFigureSymbols = (scene) => scene.some(({ labels }) => labels.some(({ value }) => hasFigureSymbols(value)));

async function readFigureSymbols(signal, base = document.baseURI) {
  const url = new URL('engines/diagram/StrataFigureSans-v2.ttf', base);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('The local figure symbol font could not be loaded.');
  return new Uint8Array(await response.arrayBuffer());
}

export function svgFigure(scene, options, pictures = new Map(), { box, regions } = figureDelivery(scene, {})) {
  const width = options.widthMm ?? box.width * 25.4 / 96;
  const height = width * box.height / box.width;
  const bg = options.transparent ? '' : `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="#ffffff"/>`;
  let pictureIndex = 0;
  let gradientIndex = 0;
  function pathMarkup(part) {
    const { gradient } = part;
    const id = gradient && 'figure-material-' + ++gradientIndex;
    const paint = gradient ? '<defs><linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="' +
      gradient.top + '" y2="' + gradient.bottom + '">' +
      gradient.stops.map(([offset, color]) => '<stop offset="' + offset + '" stop-color="' + color + '"/>').join('') +
      '</linearGradient></defs>' : '';
    const fill = gradient ? `fill="url(#${id})" fill-opacity="${gradient.opacity}"` : `fill="${part.fill}"`;
    const { cap = 'round', join = 'round', limit } = part.strokeEnds ?? {};
    const miter = join === 'miter' ? ` stroke-miterlimit="${limit}"` : '';
    return paint + `<path d="${part.d}" ${fill} stroke="${part.stroke}" stroke-width="${part.width}" stroke-linecap="${cap}" stroke-linejoin="${join}"${miter}${part.dash ? ` stroke-dasharray="${part.dash.map(round).join(' ')}"` : ''}/>`;
  }
  function pictureMarkup(image) {
    const crop = image.imageCrop;
    const { x, y, width, height } = imageArtworkFrame(image);
    const id = 'figure-picture-' + ++pictureIndex;
    const mask = crop ? '<defs><clipPath id="' + id + '"><path d="' + imageClipPath(image) + '"/></clipPath></defs>' : '';
    const clipped = crop ? ' clip-path="url(#' + id + ')"' : '';
    const transform = imageSvgTransform(image);
    const bitmap = '<image x="' + round(x) + '" y="' + round(y) + '" width="' + round(width) +
      '" height="' + round(height) + '" preserveAspectRatio="none" href="' + pictures.get(image.asset) + '"' +
      (transform ? ' transform="' + transform + '"' : clipped) + '/>';
    return mask + (crop && transform ? '<g' + clipped + '>' + bitmap + '</g>' : bitmap);
  }
  function render(item) {
    if (item.children) return `<g id="group-${item.groupId}">${item.children.map(render).join('\n')}</g>`;
    return [
      ...(item.image ? [pictureMarkup(item.image)] : []),
      ...deliveryPaths(item).map(pathMarkup),
      ...item.labels.map((line) => `<text x="${round(line.x)}" y="${round(line.y)}" text-anchor="${line.anchor === 'start' && line.direction === 'rtl' ? 'end' : line.anchor ?? 'middle'}" direction="${line.direction}" xml:space="preserve" font-size="${round(line.fontSize)}" fill="${line.color}"${line.bold ? ' font-weight="700"' : ''}${line.italic ? ' font-style="italic"' : ''}${line.underline ? ' text-decoration="underline"' : ''}>${xmlText(line.value)}</text>`),
    ].join('\n');
  }
  const cropped = regions.length > 0;
  const clip = cropped ? '<defs><clipPath id="figure-panels">' + regions.map(({ x, y, width, height }) =>
    `<rect x="${x}" y="${y}" width="${width}" height="${height}"/>`).join('') + '</clipPath></defs>' : '';
  const content = figureHierarchy(scene).map(render).join('\n');
  const symbols = options.symbolFont ?
    '<defs><style>@font-face{font-family:"FellowEra Figure Sans";src:url("' + options.symbolFont + '") format("truetype");unicode-range:' +
    figureSymbolRanges + '}</style></defs>' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" width="${round(width)}mm" height="${round(height)}mm" viewBox="${box.x} ${box.y} ${box.width} ${box.height}"><title>${xmlText(options.title)}</title>\n${bg}${clip}${symbols}<g font-family="${xmlText(portableFigureFamily)}"${cropped ? ' clip-path="url(#figure-panels)"' : ''}>\n${content}\n</g></svg>`;
}

export function paintFigure(context, scene, pictures = new Map()) {
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  for (const item of scene) {
    const { labels, image } = item;
    if (image) paintDiagramImage(context, pictures.get(image.asset), image);
    for (const part of deliveryPaths(item)) {
      const path = new Path2D(part.d);
      if (part.gradient) {
        const { top, bottom, opacity, stops } = part.gradient;
        const fill = context.createLinearGradient(0, top, 0, bottom);
        for (const [offset, color] of stops) fill.addColorStop(offset, color);
        context.save();
        context.globalAlpha *= opacity;
        context.fillStyle = fill;
        context.fill(path);
        context.restore();
      } else if (part.fill !== 'none') { context.fillStyle = part.fill; context.fill(path); }
      if (part.stroke !== 'none') {
        context.lineCap = part.strokeEnds?.cap ?? 'round';
        context.lineJoin = part.strokeEnds?.join ?? 'round';
        context.miterLimit = part.strokeEnds?.limit ?? 4;
        context.lineWidth = part.width;
        context.strokeStyle = part.stroke;
        context.setLineDash(part.dash ?? []);
        context.stroke(path);
      }
    }
    for (const line of labels) {
      context.direction = line.direction;
      context.textAlign = line.anchor === 'start' ? 'left' : 'center';
      context.font = lineFont(line);
      context.fillStyle = line.color;
      context.fillText(line.value, line.x, line.y);
      if (line.underline) context.fillRect(line.x - (line.anchor === 'start' ? 0 : line.width / 2), line.y + line.fontSize * .13,
        line.width, Math.max(.65, line.fontSize * .06));
    }
  }
}

function crc32(data) {
  let value = 0xffffffff;
  for (const byte of data) {
    value ^= byte;
    for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function withDensity(buffer, dpi) {
  // PNG stores integer pixels per meter. Replace the browser's screen density chunk.
  const bytes = new Uint8Array(buffer);
  const source = new DataView(buffer);
  const chunk = new Uint8Array(21);
  const writer = new DataView(chunk.buffer);
  writer.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4);
  const density = Math.round(dpi / .0254);
  writer.setUint32(8, density);
  writer.setUint32(12, density);
  chunk[16] = 1;
  writer.setUint32(17, crc32(chunk.subarray(4, 17)));
  const chunks = [bytes.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const next = offset + 12 + source.getUint32(offset);
    const type = source.getUint32(offset + 4);
    if (type !== 0x70485973) chunks.push(bytes.subarray(offset, next));
    if (type === 0x49484452) chunks.push(chunk);
    offset = next;
  }
  return new Blob(chunks, { type: 'image/png' });
}

async function pngFigure({ scene, box, regions }, options, signal, pictures) {
  const { width, height, scale, dpi, fits } = pngDimensions(box, options);
  if (!fits) {
    throw new Error('The PNG dimensions are too large. Choose a smaller size or a vector format.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!options.transparent) { context.fillStyle = '#fff'; context.fillRect(0, 0, width, height); }
    context.scale(scale, scale);
    context.translate(-box.x, -box.y);
    if (regions.length) clipToPanels(context, regions);
    for (const drawing of scene) {
      signal.throwIfAborted();
      if (!drawing.image) { paintFigure(context, [drawing]); continue; }
      const id = drawing.image.asset;
      const bitmap = await createImageBitmap(pictures.get(id));
      try { paintFigure(context, [drawing], new Map([[id, bitmap]])); } finally { bitmap.close(); }
    }
    const png = await canvasPng(canvas);
    signal.throwIfAborted();
    const raster = withDensity(await png.arrayBuffer(), dpi);
    signal.throwIfAborted();
    return raster;
  } finally { canvas.width = canvas.height = 0; }
}

async function bitmapLabel(line) {
  const scale = 3;
  const padding = 5;
  const width = Math.ceil(line.width + padding * 2 + line.fontSize * .35);
  const height = Math.ceil(line.fontSize * 1.8 + padding * 2);
  const baseline = padding + line.fontSize * 1.05;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  try {
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    paintFigure(context, [{ paths: [], labels: [{ ...line, anchor: 'middle', x: width / 2, y: baseline }] }]);
    return { bytes: await (await canvasPng(canvas)).arrayBuffer(), width, height, baseline };
  } finally { canvas.width = canvas.height = 0; }
}

function pdfPath(path, { moveTo, lineTo, appendBezierCurve, closePath }, x, y) {
  const operators = { M: moveTo, L: lineTo, C: appendBezierCurve, Z: closePath };
  return pathCommands(path).map(({ type, values }) =>
    operators[type](...values.map((value, index) => index % 2 ? y(value) : x(value))));
}

function pdfImageClip(image, library, x, y, scale) {
  if (!image.imageCrop.radius) return [library.rectangle(x(image.x), y(image.y + image.height), image.width * scale, image.height * scale)];
  return pdfPath(imageClipPath(image), library, x, y);
}

function pdfMaterial(page, { d, gradient }, library, x, y) {
  const { clip, endPath, PDFDict, PDFName, PDFOperator, popGraphicsState, pushGraphicsState, setGraphicsState } = library;
  const { context } = page.doc;
  const colors = gradient.stops.map(([, color]) => color.slice(1).match(/../g).map((value) => parseInt(value, 16) / 255));
  const functions = colors.slice(1).map((color, index) => ({
    FunctionType: 2, Domain: [0, 1], C0: colors[index], C1: color, N: 1,
  }));
  const shading = context.register(context.obj({
    ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [0, y(gradient.top), 0, y(gradient.bottom)], Extend: [true, true],
    Function: { FunctionType: 3, Domain: [0, 1], Functions: functions, Bounds: gradient.stops.slice(1, -1).map(([offset]) => offset),
      Encode: functions.flatMap(() => [0, 1]) },
  }));
  const resources = page.node.normalizedEntries().Resources;
  const shadingKey = PDFName.of('Shading');
  const shadings = resources.lookupMaybe(shadingKey, PDFDict) ?? context.obj({});
  const name = shadings.uniqueKey('Material');
  shadings.set(name, shading);
  resources.set(shadingKey, shadings);
  const opacity = gradient.opacity < 1 ? [setGraphicsState(page.node.newExtGState('Material', context.obj({ ca: gradient.opacity })))] : [];
  page.pushOperators(pushGraphicsState(), ...pdfPath(d, library, x, y), clip(), endPath(), ...opacity,
    PDFOperator.of('sh', [name]), popGraphicsState());
}

async function addPdfFigure({ scene, box, regions }, options, signal, pictures, document) {
  const { pdf, library, styledFonts, fontStyle, latin, unicode, covered, symbols, symbolCodes, embeddedPictures } = document;
  const { clip, endPath, rectangle, LineCapStyle, LineJoinStyle, TextRenderingMode, degrees, popGraphicsState,
    pushGraphicsState, rgb, setLineJoin, setLineWidth, setStrokingColor, setTextRenderingMode } = library;
  const { width, height, scale, fits } = pdfDimensions(box, options.widthMm);
  if (!fits) throw new Error('Choose a smaller PDF figure width.');
  const page = pdf.addPage([width, height]);
  const color = (value) => value === 'none' ? undefined : rgb(...value.slice(1).match(/../g).map((byte) => parseInt(byte, 16) / 255));
  if (!options.transparent) page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1) });
  page.pushOperators(setLineJoin(LineJoinStyle.Round));
  const x = (value) => (value - box.x) * scale;
  const y = (value) => height - (value - box.y) * scale;
  if (regions.length) page.pushOperators(pushGraphicsState(), ...regions.map((region) =>
    rectangle(x(region.x), y(region.y + region.height), region.width * scale, region.height * scale)), clip(), endPath());
  for (const item of scene) {
    const { labels, image } = item;
    signal.throwIfAborted();
    if (image) {
      if (!embeddedPictures.has(image.asset)) {
        const blob = pictures.get(image.asset);
        const data = await blob.arrayBuffer();
        embeddedPictures.set(image.asset, await (blob.type === 'image/jpeg' ? pdf.embedJpg(data) : pdf.embedPng(data)));
      }
      const crop = image.imageCrop;
      const frame = imageArtworkFrame(image);
      if (crop) page.pushOperators(pushGraphicsState(), ...pdfImageClip(image, library, x, y, scale), clip(), endPath());
      const [sx, sy] = imageFlipScale(image.imageFlip);
      const [left, bottom] = orientedImagePoint(image, [frame.x, frame.y + frame.height]);
      page.drawImage(embeddedPictures.get(image.asset), { x: x(left), y: y(bottom),
        width: sx * frame.width * scale, height: sy * frame.height * scale, rotate: degrees(-(image.imageRotation ?? 0)) });
      if (crop) page.pushOperators(popGraphicsState());
    }
    for (const part of deliveryPaths(item)) {
      if (part.gradient) pdfMaterial(page, part, library, x, y);
      const ends = part.strokeEnds;
      if (ends) {
        const join = { round: LineJoinStyle.Round, miter: LineJoinStyle.Miter, bevel: LineJoinStyle.Bevel };
        const cap = { round: LineCapStyle.Round, butt: LineCapStyle.Butt, square: LineCapStyle.Projecting };
        page.pushOperators(pushGraphicsState(), setLineJoin(join[ends.join]), library.setLineCap(cap[ends.cap]),
          library.PDFOperator.of('M', [library.PDFNumber.of(ends.limit)]));
      }
      if (!part.gradient || part.stroke !== 'none') page.drawSvgPath(part.d, {
        x: x(0), y: y(0), scale, color: part.gradient ? undefined : color(part.fill), borderColor: color(part.stroke),
        borderWidth: part.stroke === 'none' ? 0 : part.width, borderDashArray: part.dash, borderLineCap: ends ? undefined : LineCapStyle.Round,
      });
      if (ends) page.pushOperators(popGraphicsState());
    }
    for (const line of labels) {
      if (!line.value) continue;
      const chars = labelCodes(line.value);
      const emphasis = Number(Boolean(line.bold)) + 2 * Number(Boolean(line.italic));
      let font = null;
      if (chars.every((code) => latin.has(code))) {
        if (!styledFonts.has(emphasis)) styledFonts.set(emphasis, await pdf.embedFont(fontStyle[emphasis]));
        font = styledFonts.get(emphasis);
      } else if (line.direction === 'ltr') {
        if (chars.every((code) => symbolCodes.has(code))) font = symbols;
        else if (chars.every((code) => covered.has(code))) font = unicode;
      }
      const runs = font ? [{ font, value: line.value }] :
        line.direction === 'ltr' && unicode && symbols && hasFigureSymbols(line.value) ?
          mixedFigureLabelRuns(line.value, unicode, symbols, covered, symbolCodes) : null;
      if (runs) {
        const size = line.fontSize * scale;
        const widths = runs.map(({ font, value }) => font.widthOfTextAtSize(value, size));
        const textWidth = widths.reduce((total, width) => total + width, 0);
        const start = x(line.x) - (line.anchor === 'start' ? 0 : textWidth / 2);
        const textColor = color(line.color);
        let at = start;
        for (const [index, { font, value }] of runs.entries()) {
          const embedded = font === unicode || font === symbols;
          const outline = embedded && line.bold;
          if (outline) page.pushOperators(pushGraphicsState(), setStrokingColor(textColor), setLineWidth(size * .046),
            setTextRenderingMode(TextRenderingMode.FillAndOutline));
          page.drawText(value, { x: at, y: y(line.y), size, font, color: textColor,
            ySkew: embedded && line.italic ? degrees(12) : undefined });
          if (outline) page.pushOperators(popGraphicsState());
          at += widths[index];
        }
        if (line.underline) page.drawRectangle({ x: start, y: y(line.y) - size * .15, width: textWidth,
          height: Math.max(.65 * scale, size * .06), color: color(line.color) });
      } else {
        const bitmap = await bitmapLabel(line);
        const image = await pdf.embedPng(bitmap.bytes);
        page.drawImage(image, { x: x(line.x) - (line.anchor === 'start' ? (bitmap.width - line.width) : bitmap.width) * scale / 2,
          y: y(line.y) - (bitmap.height - bitmap.baseline) * scale,
          width: bitmap.width * scale, height: bitmap.height * scale });
      }
    }
  }
  if (regions.length) page.pushOperators(popGraphicsState());
  return { page, rectangle: ({ left, top, right, bottom }) => [
    Math.max(0, x(left)), Math.max(0, y(bottom)), Math.min(width, x(right)), Math.min(height, y(top)),
  ] };
}

const labelCodes = (value) => [...value].map((character) => character.codePointAt(0));

function mixedFigureLabelRuns(value, unicode, symbols, covered, symbolCodes) {
  if (typeof Intl.Segmenter !== 'function') return null;
  const runs = [];
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const { segment } of graphemes.segment(value)) {
    const codes = labelCodes(segment);
    const font = codes.every((code) => covered.has(code)) ? unicode :
      codes.every((code) => symbolCodes.has(code)) ? symbols : null;
    if (!font) return null;
    const previous = runs.at(-1);
    if (previous?.font === font) previous.value += segment;
    else runs.push({ font, value: segment });
  }
  return runs;
}

async function pdfFigures(plans, options, signal, pictures) {
  const library = await import('pdf-lib');
  const { PDFDocument, StandardFonts } = library;
  signal.throwIfAborted();
  const pdf = await PDFDocument.create();
  pdf.setTitle(options.title);
  const standard = await pdf.embedFont(StandardFonts.Helvetica);
  const styledFonts = new Map([[0, standard]]);
  const fontStyle = [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique];
  const latin = new Set(standard.getCharacterSet());
  const symbols = plans.some(({ scene }) => needsFigureSymbols(scene)) ?
    await embedPdfSubset(pdf, readFigureSymbols(signal, options.assetBase), signal) : null;
  const symbolCodes = new Set(symbols?.getCharacterSet());
  const needsCjk = plans.some(({ scene }) => scene.some(({ labels }) => labels.some((line) => {
    if (line.direction !== 'ltr') return false;
    const codes = labelCodes(line.value);
    return codes.some((code) => !latin.has(code)) && codes.some((code) => !symbolCodes.has(code));
  })));
  const unicode = needsCjk ? await embedCjkFont(pdf, signal, options.assetBase) : null;
  const covered = new Set(unicode?.getCharacterSet());
  const context = { pdf, library, styledFonts, fontStyle, latin, unicode, covered, symbols, symbolCodes, embeddedPictures: new Map() };
  const rendered = [];
  const reportPages = () => options.onProgress?.({ phase: 'drawing-pdf-pages', value: rendered.length, max: plans.length });
  reportPages();
  for (const plan of plans) {
    signal.throwIfAborted();
    rendered.push({ plan, ...await addPdfFigure(plan, options, signal, pictures, context) });
    reportPages();
  }
  if (rendered.length > 1) {
    const { bookmarkReport, linkReportPage } = await import('../pdf/report-navigation.js');
    bookmarkReport(pdf, rendered.map(({ plan, page }) => ({ title: plan.name, target: { page } })));
    const destinations = new Map(rendered.map(({ plan, page }) => [plan.id, { page }]));
    for (const { plan, page, rectangle } of rendered) {
      const objects = new Map(plan.objects.map((item) => [item.id, item]));
      for (const { id, bounds } of plan.scene) {
        const target = drawingPageDestination(objects.get(id), plan.id, destinations);
        if (!target) continue;
        const rect = rectangle(bounds);
        if (rect[0] < rect[2] && rect[1] < rect[3]) linkReportPage(page, target, rect);
      }
    }
  }
  signal.throwIfAborted();
  options.onProgress?.({ phase: 'drawing-pdf-finish' });
  return new Blob([await pdf.save()], { type: 'application/pdf' });
}

function clipToPanels(context, regions) {
  context.beginPath();
  for (const { x, y, width, height } of regions) context.rect(x, y, width, height);
  context.clip();
}

async function rasterPicture(image, box, regions, blob, signal) {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    const [visibleWidth, visibleHeight] = imageCropSize(image.imageCrop);
    const visible = orientedImageSize({ width: bitmap.width * visibleWidth, height: bitmap.height * visibleHeight }, image.imageRotation);
    const pixelWidth = Math.ceil(visible.width - 1e-8), pixelHeight = Math.ceil(visible.height - 1e-8);
    canvas.width = Math.max(1, Math.min(pixelWidth, Math.ceil(box.width * pixelWidth / image.width)));
    canvas.height = Math.max(1, Math.min(pixelHeight, Math.ceil(box.height * pixelHeight / image.height)));
    const context = canvas.getContext('2d');
    context.scale(canvas.width / box.width, canvas.height / box.height);
    context.translate(-box.x, -box.y);
    if (regions.length) clipToPanels(context, regions);
    paintDiagramImage(context, bitmap, image);
    const picture = await canvasPng(canvas);
    signal.throwIfAborted();
    return picture;
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

async function croppedPicture(image, regions, blob, signal) {
  const pieces = regions.map((region) => overlapPanelBox(image, region)).filter(Boolean);
  if (!pieces.length || pieces.some(({ width, height }) => width === image.width && height === image.height)) return null;
  const box = panelBounds(pieces);
  return { box, picture: await rasterPicture(image, box, pieces, blob, signal) };
}

export function drawingPreview(scene, title, padding = 22, pictures = new Map(), frame) {
  return new Blob([svgFigure(scene, { title }, pictures, { box: frame ?? figureBounds(scene, padding), regions: [] })],
    { type: 'image/svg+xml' });
}

function deliveryPage({ objects, layers = defaultDiagramLayers, ...identity }, options) {
  const drawio = options.format === 'drawio';
  const includeHidden = (drawio || options.format === 'dxf') && options.includeHidden, expandBranches = drawio && options.expandBranches;
  const deliveryLayers = includeHidden ? layers : layers.filter(({ hidden }) => !hidden);
  const projected = visibleDiagramObjects(objects, layers, { includeHidden, expandBranches });
  return { ...identity, objects: expandBranches ? projected.map(unfoldTopic) : projected,
    layers: deliveryLayers.length ? deliveryLayers : defaultDiagramLayers };
}

export async function drawingPagePreview(project, pageId, signal, { expandBranches = false, frame } = {}) {
  const pages = new Map(project.pages.map((page) => [page.id, page]));
  const board = withBackgroundLayers(pages.get(pageId), pageBackgrounds(pages, pageId));
  const page = deliveryPage(expandBranches ? { ...board, objects: board.objects.map(unfoldTopic) } : board, {});
  await loadFigureFont(page.objects).catch(() => {});
  const pictures = await pictureUrls(pagePictures([page], project.assets), signal);
  signal.throwIfAborted();
  return drawingPreview(figureBoard(page), page.name, 22, pictures, frame);
}

function drawingPicture(id, assets) {
  const blob = assets.get(id)?.blob;
  if (!blob) throw new Error('A raster image is missing from this drawing.');
  return blob;
}

function pagePictures(pages, assets) {
  const pictures = new Map();
  for (const { objects } of pages) for (const { kind, asset } of objects) {
    if (kind === 'image' && !pictures.has(asset)) pictures.set(asset, drawingPicture(asset, assets));
  }
  return pictures;
}

async function pictureUrls(pictures, signal) {
  const urls = new Map();
  for (const [id, blob] of pictures) {
    signal.throwIfAborted();
    urls.set(id, await assetDataUrl(blob));
  }
  return urls;
}

async function editableDrawio(pages, options, pictures, signal) {
  const { drawioDocument } = await import('./drawio.js');
  const xml = await drawioDocument(pages, signal, await pictureUrls(pictures, signal), options.defaultLayerName);
  return new Blob([xml], { type: 'application/xml' });
}

async function editableWorksheetPages(pages, format, assets, signal) {
  if ((format !== 'drawio' && format !== 'pptx') ||
      !pages.some(({ objects }) => objects.some(({ kind }) => kind === 'table'))) return pages;
  const { readWorksheetExportCells } = await import('./worksheet-export.js');
  return readWorksheetExportCells(pages, assets, signal);
}

export async function exportDrawingPages(pages, options, signal, assets = new Map()) {
  if (pages.length && diagramPageArchiveFormats.includes(options.format)) return exportDrawingPageArchive(pages, options, signal, assets);
  if (!pages.length || !['drawio', 'pptx', 'pdf'].includes(options.format)) throw new Error('No pages are available to export in this format.');
  const delivery = await editableWorksheetPages(pages.map((page) => deliveryPage(page, options)), options.format, assets, signal);
  await loadFigureFont(delivery.flatMap(({ objects }) => objects));
  signal.throwIfAborted();
  const pictures = pagePictures(delivery, assets);
  if (options.format === 'drawio') return editableDrawio(delivery, options, pictures, signal);
  const byId = new Map(delivery.map((page) => [page.id, page]));
  const plans = new Map(delivery.map((page) => [page.id, {
    ...page, scene: figureBoard(page), backgrounds: pageBackgrounds(byId, page.id), regions: [],
  }]));
  for (const group of pageBackgroundGroups(delivery)) {
    signal.throwIfAborted();
    const box = figureBounds(group.flatMap(({ id }) => plans.get(id).scene));
    for (const { id } of group) plans.get(id).box = box;
  }
  const ordered = [...plans.values()];
  if (options.format === 'pdf') {
    const composed = new Map();
    return pdfFigures(ordered.map((plan) => {
      const source = plan.backgrounds.at(-1);
      if (!source) return plan;
      if (!composed.has(source.id)) composed.set(source.id, drawingBackgroundScene(plan.backgrounds));
      return { ...plan, scene: [...composed.get(source.id), ...plan.scene] };
    }), options, signal, pictures);
  }
  const { exportPresentationDeck } = await import('./presentation.js');
  return exportPresentationDeck(ordered, options, pictures, signal);
}

async function exportDrawingPageArchive(pages, options, signal, assets) {
  const { BlobReader, BlobWriter, ZipWriter } = await import('@zip.js/zip.js');
  signal.throwIfAborted();
  const writer = new ZipWriter(new BlobWriter('application/zip'), { level: 0, useWebWorkers: false });
  const byId = new Map(pages.map((page) => [page.id, page]));
  const digits = String(pages.length).length;
  const report = (value) => options.onProgress?.({ phase: 'drawing-page-archive', value, max: pages.length });
  report(0);
  for (const [index, page] of pages.entries()) {
    signal.throwIfAborted();
    const figure = await exportFigure(page.objects, { ...options, scope: 'drawing', allowEmpty: true, title: page.name,
      pageId: page.id, pageName: page.name, layers: page.layers, dimensionScale: page.dimensionScale,
      panels: page.panels, backgrounds: pageBackgrounds(byId, page.id) }, signal, assets);
    signal.throwIfAborted();
    const number = String(index + 1).padStart(digits, '0');
    const name = fitSuggestedFilename(`${number} - ${exportName(page.name)}`, '.' + options.format);
    await writer.add(name, new BlobReader(figure), { signal });
    report(index + 1);
  }
  signal.throwIfAborted();
  return writer.close();
}

async function exportExcalidraw(board, panels, assets, signal) {
  const { excalidrawDocument } = await import('./excalidraw-write.js');
  const pictures = new Map();
  const objects = [];
  for (const item of board.objects) {
    signal.throwIfAborted();
    if (item.kind !== 'image') { objects.push(item); continue; }
    const blob = drawingPicture(item.asset, assets);
    if (!item.imageCrop?.radius) {
      pictures.set(item.asset, blob);
      objects.push(item);
      continue;
    }
    // The receiving picture can edit a rectangular source window. Preserve curved silhouettes in its pixels.
    const masked = await rasterPicture(item, item, [], blob, signal);
    const asset = 'mask-' + item.id + '-' + item.asset;
    pictures.set(asset, masked);
    // Keep the silhouette for connector placement. The pixels already contain the crop and orientation.
    objects.push({ ...item, asset, imageFlip: undefined, imageRotation: undefined });
  }
  const images = await pictureUrls(pictures, signal);
  return new Blob([JSON.stringify(excalidrawDocument({ ...board, objects }, panels, images, signal, assets))],
    { type: 'application/json' });
}

export async function exportFigure(objects, options, signal, assets = new Map()) {
  const { format, scope, backgrounds = [] } = options;
  const drawio = format === 'drawio';
  const pptx = format === 'pptx';
  const graphml = format === 'graphml';
  const excalidraw = format === 'excalidraw';
  const opml = format === 'opml';
  const dxf = format === 'dxf';
  const figures = !drawio && !pptx && !graphml && !excalidraw && !opml && !dxf;
  if (!figures && scope && scope !== 'drawing') throw new Error('Export a figure panel as PNG, SVG or PDF.');
  if (opml) {
    const { opmlDocument } = await import('./opml-write.js');
    const outline = visibleDiagramObjects(objects, options.layers, { expandBranches: true });
    return new Blob([opmlDocument(outline, options.title, signal)], { type: 'text/x-opml;charset=utf-8' });
  }
  const current = deliveryPage({ id: options.pageId ?? 'strata', name: options.pageName ?? options.title, objects,
    layers: options.layers, dimensionScale: options.dimensionScale }, options);
  if (graphml) {
    await loadFigureFont(current.objects);
    const { graphmlDocument } = await import('./graphml-write.js');
    signal?.throwIfAborted();
    return new Blob([graphmlDocument(current.objects, options.title, signal, options.allowEmpty)], { type: 'application/xml' });
  }
  const [page, ...backdrop] = await editableWorksheetPages([current,
    ...backgrounds.map((source) => deliveryPage(source, { ...options, includeHidden: false }))], format, assets, signal);
  const backgroundItems = backdrop.flatMap((source) => source.objects);
  if (!options.allowEmpty && !page.objects.length && !backgroundItems.length && !(excalidraw && options.panels?.length)) throw new Error('Show a layer with drawing content before exporting.');
  await loadFigureFont([...page.objects, ...backgroundItems, ...(figures ? options.panels ?? [] : [])]);
  signal.throwIfAborted();
  if (drawio) {
    const board = withBackgroundLayers(page, backdrop);
    return editableDrawio([board], options, pagePictures([board], assets), signal);
  }
  if (excalidraw) return exportExcalidraw(withBackgroundLayers(page, backdrop), options.panels, assets, signal);
  if (dxf) {
    const { exportDxf } = await import('./dxf-export.js');
    return exportDxf(page, backdrop, options, signal);
  }
  const foreground = figureBoard(page);
  const plan = figureDelivery([...drawingBackgroundScene(backdrop), ...foreground], options);
  const pictures = new Map();
  for (const drawing of plan.scene) {
    signal.throwIfAborted();
    const { image } = drawing;
    if (!image) continue;
    const original = drawingPicture(image.asset, assets);
    const crop = plan.regions.length && options.format !== 'png' ? await croppedPicture(image, plan.regions, original, signal) : null;
    if (crop) {
      const asset = 'panel-image-' + drawing.id;
      pictures.set(asset, crop.picture);
      drawing.image = { ...crop.box, asset };
    } else pictures.set(image.asset, original);
  }
  if (pptx) {
    const { exportPresentationDeck } = await import('./presentation.js');
    return exportPresentationDeck([{ ...page, ...plan, scene: foreground, backgrounds: backdrop }], options, pictures, signal);
  }
  if (format === 'svg') {
    const symbolFont = needsFigureSymbols(plan.scene) ?
      await assetDataUrl(new Blob([await readFigureSymbols(signal, options.assetBase)], { type: 'font/ttf' })) : undefined;
    return new Blob([svgFigure(plan.scene, { ...options, symbolFont }, await pictureUrls(pictures, signal), plan)], { type: 'image/svg+xml' });
  }
  if (options.format === 'png') return pngFigure(plan, options, signal, pictures);
  return pdfFigures([plan], options, signal, pictures);
}
