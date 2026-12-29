import { PDFDict, PDFHexString, PDFName, PDFNumber, PDFString, toHexString } from 'pdf-lib';
import { SaxesParser } from 'saxes';
import { affineBounds, composeAffine, displayedPageFrame, effectivePageCrop, inverseAffine, normalizedPageBox } from './affine.js';
import { annotationInventory } from './annotation-appearance.js';
import { contentOperations } from './layer-content.js';
import { projectAnnotationPoints, scaleAnnotationBorder, writeAnnotationPoints } from './page-annotation-geometry.js';
import { transformPageContents } from './page-content-transform.js';
import { transformPageDestinations } from './page-destination-transform.js';
import { pageUserUnit, pdfGeometry, pdfRectangle } from './page-objects.js';
import { pageSizeLimit, pageSizePlacement, parsePageSize } from './page-size-plan.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';
import { transformPageTagLayout } from './tagged-page-layout.js';

const name = PDFName.of;
const identity = [1, 0, 0, 1, 0, 0];
const outsideTolerance = .02;
const appearanceSyntaxLimit = 65_536;
const variableTextFieldTypes = new Set(['Tx', 'Ch'].map(name));
const prepressBoxes = ['ArtBox', 'TrimBox', 'BleedBox'];
const relatedAreas = ['RD', 'CO'];
const relatedLengths = ['LL', 'LLE', 'LLO'];
const embeddedMedia = new Set(['Movie', 'Screen', '3D', 'RichMedia', 'Projection'].map(name));
const xhtml = 'http://www.w3.org/1999/xhtml';
const richTextElements = new Set(['body', 'p', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 'sub', 'sup', 's', 'div']);
const cssFont = /(?:^|;)\s*(font-size|font)\s*:\s*([^;]*)(?=;|$)/gdiu;
const pointSize = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))pt\s*$/diu;
const shorthandSize = /(?:^|\s)([+-]?(?:\d+(?:\.\d*)?|\.\d+))pt(?=\s|$)/gdiu;

const isAppearanceText = (value) => (value instanceof PDFString || value instanceof PDFHexString) && value.sizeInBytes() <= appearanceSyntaxLimit;
const byteText = (bytes) => Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
const hexText = (source) => PDFHexString.of(Array.from(source, (character) => toHexString(character.charCodeAt(0))).join(''));

function nativePageFrame(page) {
  const frame = displayedPageFrame(page);
  const unit = pageUserUnit(page);
  if (![frame.width * unit, frame.height * unit].every(Number.isFinite)) {
    throw new Error('page-geometry');
  }
  const crop = effectivePageCrop(page);
  const media = normalizedPageBox(page.getMediaBox());
  const full = normalizedPageBox(page.getCropBox());
  const canonical = unit === 1 && media.x === 0 && media.y === 0 && full.x === 0 && full.y === 0 &&
    full.width === media.width && full.height === media.height;
  return { frame, crop, unit, width: frame.width * unit, height: frame.height * unit, canonical };
}

function annotationPlans(entries, tracked, crop, matrix = identity) {
  if (entries.length > 12_000) throw new Error('annotation-limit');
  return entries.map(({ dict, rectangle }) => {
    if (!(dict instanceof PDFDict) || !rectangle || tracked.get(dict) === null) throw new Error('annotation-geometry');
    if (embeddedMedia.has(dict.lookup(name('Subtype'))) || dict.has(name('Path')) || dict.has(name('Measure'))) throw new Error('interactive-controls');
    if (rectangle[0] < crop.x - outsideTolerance || rectangle[1] < crop.y - outsideTolerance ||
        rectangle[2] > crop.x + crop.width + outsideTolerance || rectangle[3] > crop.y + crop.height + outsideTolerance) {
      throw new Error('annotation-crop');
    }
    const offsets = relatedAreas.flatMap((key) => {
      const value = dict.lookup(name(key));
      if (value === undefined) return [];
      const entries = pdfGeometry(value, key === 'RD' ? 4 : 2);
      if (!entries) throw new Error('annotation-geometry');
      return [[key, entries]];
    });
    return { dict, rectangle: affineBounds(matrix, rectangle), ...projectAnnotationPoints(dict, matrix), offsets };
  });
}

function prepressPlans(page, crop, matrix = identity) {
  return prepressBoxes.flatMap((key) => {
    if (!page.node.has(name(key))) return [];
    const bounds = pdfRectangle(page.node.lookup(name(key)));
    if (!bounds) throw new Error('page-geometry');
    const visible = [Math.max(bounds[0], crop.x), Math.max(bounds[1], crop.y),
      Math.min(bounds[2], crop.x + crop.width), Math.min(bounds[3], crop.y + crop.height)];
    return [[key, visible[0] < visible[2] && visible[1] < visible[3] ? affineBounds(matrix, visible) : null]];
  });
}

function inspect(pdf, inventory, progress) {
  const pages = pdf.getPages();
  return pages.map((page, index) => {
    if (index % 8 === 0) progress?.({ done: index, total: pages.length });
    let dimensions;
    const row = { page: index + 1, rotation: page.getRotation().angle };
    try { dimensions = nativePageFrame(page); }
    catch { return { ...row, issue: 'page-geometry' }; }
    const { width, height, canonical, crop } = dimensions;
    let issue = null;
    try {
      if (page.node.has(name('VP'))) throw new Error('interactive-controls');
      annotationPlans(inventory.pages[index].entries, inventory.tracked, crop);
      prepressPlans(page, crop);
    } catch (error) { issue = error.message; }
    return { ...row, width, height, canonical, issue };
  });
}

function hasXfa(pdf) { return pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA')); }

function variableTextAppearance(widget, form) {
  let type, appearance;
  for (let node = widget, depth = 0; node instanceof PDFDict && depth < 128; node = node.lookup(name('Parent')), depth++) {
    type ??= node.lookup(name('FT'));
    if (type && !variableTextFieldTypes.has(type)) return undefined;
    appearance ??= node.lookup(name('DA'));
    if (type && appearance) break;
  }
  if (!variableTextFieldTypes.has(type)) return undefined;
  if ((appearance instanceof PDFString || appearance instanceof PDFHexString) &&
      appearance.sizeInBytes() <= appearanceSyntaxLimit && !appearance.asBytes().byteLength) appearance = undefined;
  return appearance ?? (form instanceof PDFDict ? form.lookup(name('DA')) : undefined);
}

function scaledDefaultAppearance(appearance, scale) {
  if (!isAppearanceText(appearance)) return null;
  const source = byteText(appearance.asBytes());
  const parts = [];
  let cursor = 0;
  try {
    for (const { value, operands } of contentOperations(source)) {
      if (value !== 'Tf' || operands.length !== 2 || !operands[0].value.startsWith('/')) continue;
      const token = operands[1];
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(token.value)) continue;
      const size = Number(token.value) * scale;
      if (!Number.isFinite(size) || size <= 0) continue;
      parts.push(source.slice(cursor, token.at), PDFNumber.of(size).toString());
      cursor = token.end;
    }
  } catch { return null; }
  if (!cursor) return appearance;
  parts.push(source.slice(cursor));
  return hexText(parts.join(''));
}

function scaleVariableTextDefault(dict, form, scale) {
  if (scale === 1 || dict.lookup(name('Subtype')) !== name('Widget')) return;
  const appearance = variableTextAppearance(dict, form);
  const updated = scaledDefaultAppearance(appearance, scale);
  // A widget-local default preserves the scale on refilling without changing a shared field's other widgets.
  if (updated && updated !== appearance) dict.set(name('DA'), updated);
}

function spliceTypography(source, edits) {
  const parts = [];
  let end = 0;
  for (const [start, next, replacement] of edits) {
    parts.push(source.slice(end, start), replacement);
    end = next;
  }
  parts.push(source.slice(end));
  return parts.join('');
}

function scalePointStyles(source, scale) {
  // These styles use simple point dimensions. Leave complex CSS in its original representation.
  if (/["'\\]|\/\*/u.test(source)) throw new Error('free-text-style');
  const edits = [];
  for (const match of source.matchAll(cssFont)) {
    const [, property, value] = match;
    const sizes = property.toLowerCase() === 'font-size' ? [pointSize.exec(value)].filter(Boolean) :
      value.includes('/') ? [] : [...value.matchAll(shorthandSize)];
    if (sizes.length !== 1) throw new Error('free-text-size');
    const [start, end] = sizes[0].indices[1];
    const size = Number(sizes[0][1]);
    const scaled = size * scale;
    if (!Number.isFinite(scaled) || size < 0) throw new Error('free-text-size');
    if (size > 0) {
      const [offset] = match.indices[2];
      edits.push([offset + start, offset + end, PDFNumber.of(scaled).toString()]);
    }
  }
  return spliceTypography(source, edits);
}

function scaleRichText(source, scale) {
  const parser = new SaxesParser({ xmlns: true });
  const edits = [];
  let depth = 0;
  let style;
  parser.on('doctype', () => { throw new Error('free-text-markup'); });
  parser.on('error', (issue) => { throw issue; });
  parser.on('opentagstart', () => { style = undefined; });
  parser.on('attribute', (attribute) => {
    if (attribute.name !== 'style') return;
    const end = parser.position - 1;
    const quote = source[end];
    const start = source.lastIndexOf(quote, end - 1) + 1;
    // Check the source span before writing. It may contain XML entity spellings or normalized whitespace.
    if ((quote !== '"' && quote !== "'") || start < 1 || source.slice(start, end) !== attribute.value) throw new Error('free-text-style');
    style = [start, end, attribute.value];
  });
  parser.on('opentag', (tag) => {
    if (tag.uri !== xhtml || !richTextElements.has(tag.local) || (!depth && tag.local !== 'body') || depth >= 64) {
      throw new Error('free-text-markup');
    }
    depth++;
    if (style) {
      const [start, end, value] = style;
      const updated = scalePointStyles(value, scale);
      if (updated !== value) edits.push([start, end, updated]);
    }
  });
  parser.on('closetag', () => { depth--; });
  parser.write(source).close();
  return spliceTypography(source, edits);
}

function scaledStyleString(value, scale, rewrite) {
  if (!isAppearanceText(value)) return null;
  const bytes = value.asBytes();
  const little = bytes[0] === 0xff && bytes[1] === 0xfe;
  if (!little && !(bytes[0] === 0xfe && bytes[1] === 0xff)) {
    const bytesAsText = byteText(bytes);
    const offset = bytesAsText.startsWith('\u00ef\u00bb\u00bf') ? 3 : 0;
    const source = bytesAsText.slice(offset);
    const updated = rewrite(source, scale);
    return updated === source ? value : hexText(bytesAsText.slice(0, offset) + updated);
  }
  const encoding = little ? 'utf-16le' : 'utf-16be';
  const source = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(2));
  const updated = rewrite(source, scale);
  if (updated === source) return value;
  if (!little) return PDFHexString.fromText(updated);
  const data = new DataView(new ArrayBuffer(2 + 2 * updated.length));
  data.setUint16(0, 0xfeff, true);
  for (let at = 0; at < updated.length; at++) data.setUint16(2 + 2 * at, updated.charCodeAt(at), true);
  return hexText(byteText(new Uint8Array(data.buffer)));
}

function scaleFreeTextDefaults(dict, scale) {
  if (scale === 1 || dict.lookup(name('Subtype')) !== name('FreeText')) return;
  const appearance = dict.lookup(name('DA'));
  const updated = scaledDefaultAppearance(appearance, scale);
  if (!updated) return;
  const edits = updated === appearance ? [] : [[name('DA'), updated]];
  try {
    for (const [key, rewrite] of [['DS', scalePointStyles], ['RC', scaleRichText]]) {
      const slot = name(key);
      if (!dict.has(slot)) continue;
      const before = dict.lookup(slot);
      const after = scaledStyleString(before, scale, rewrite);
      if (!after) return;
      if (after !== before) edits.push([slot, after]);
    }
  } catch { return; }
  for (const [key, value] of edits) dict.set(key, value);
}

export async function inspectPageSizes(bytes, progress) {
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  if (hasXfa(pdf)) return { status: 'xfa' };
  const inventory = annotationInventory(pdf, () => true);
  return { status, pages: inspect(pdf, inventory, progress) };
}

function planSelectedPage(page, source, placement, inventory) {
  const { paperWidth, paperHeight, artwork } = placement;
  const rotation = (page.getRotation().angle % 360 + 360) % 360;
  const sideways = rotation % 180 !== 0;
  const [width, height] = sideways ? [paperHeight, paperWidth] : [paperWidth, paperHeight];
  const outputFrame = displayedPageFrame({ getMediaBox: () => ({ x: 0, y: 0, width, height }),
    getCropBox: () => ({ x: 0, y: 0, width, height }), getRotation: () => ({ angle: rotation }) });
  const scale = artwork.scale * source.unit;
  const matrix = composeAffine(inverseAffine(outputFrame.transform),
    composeAffine([scale, 0, 0, scale, artwork.x, artwork.y], source.frame.transform));
  const annotations = annotationPlans(inventory.entries, inventory.tracked, source.crop, matrix);
  const boxes = prepressPlans(page, source.crop, matrix);
  return { page, width, height, scale, matrix, annotations, boxes, crop: source.crop };
}

export async function resizePdfPages(bytes, { pages: selected, layout }, progress) {
  const options = parsePageSize(layout);
  if (!options || !Array.isArray(selected) || !selected.length || selected.length > pageSizeLimit || new Set(selected).size !== selected.length) {
    throw new Error('Choose a valid page range and paper size.');
  }
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  if (hasXfa(pdf)) return { status: 'xfa' };
  const all = pdf.getPages();
  if (!selected.every((number) => Number.isInteger(number) && number >= 1 && number <= all.length)) throw new Error('The selected page range changed.');
  const inventory = annotationInventory(pdf, () => true);
  const plans = [];
  for (const number of selected) {
    const page = all[number - 1];
    try {
      const source = nativePageFrame(page);
      const placement = pageSizePlacement(source, options);
      if (!placement.changed) continue;
      if (page.node.has(name('VP'))) throw new Error('interactive-controls');
      plans.push({ number, ...planSelectedPage(page, source, placement, { entries: inventory.pages[number - 1].entries, tracked: inventory.tracked }) });
    } catch (issue) { return { status: 'page-issue', page: number, issue: issue.message }; }
  }
  if (!plans.length) return { status: 'same' };
  const matrices = new Map(plans.map(({ page, matrix }) => [page.ref.tag, matrix]));
  const form = pdf.catalog.lookup(name('AcroForm'));
  for (const [index, { page, width, height, matrix, scale, crop, annotations, boxes }] of plans.entries()) {
    if (index % 4 === 0) progress?.({ phase: 'pages', done: index, total: plans.length });
    const { context } = pdf;
    transformPageContents(page, matrix, crop);
    page.setMediaBox(0, 0, width, height);
    page.setCropBox(0, 0, width, height);
    page.node.delete(name('UserUnit'));
    for (const [key, bounds] of boxes) {
      if (bounds) page.node.set(name(key), context.obj(bounds));
      else page.node.delete(name(key));
    }
    for (const annotation of annotations) {
      const { dict, offsets } = annotation;
      // A uniform change of Rect scales the existing appearance in the PDF viewer.
      writeAnnotationPoints(dict, annotation);
      scaleVariableTextDefault(dict, form, scale);
      scaleFreeTextDefaults(dict, scale);
      scaleAnnotationBorder(dict, scale, true);
      for (const [key, values] of offsets) dict.set(name(key), context.obj(values.map((offset) => offset * scale)));
      for (const key of relatedLengths) {
        const value = dict.lookup(name(key));
        if (value instanceof PDFNumber) dict.set(name(key), PDFNumber.of(scale * value.asNumber()));
      }
    }
  }
  progress?.({ phase: 'write' });
  transformPageDestinations(pdf, matrices);
  transformPageTagLayout(pdf, matrices);
  const output = await saveRewritablePdf(pdf);
  return { status, bytes: output, changed: plans.map(({ number }) => number) };
}
