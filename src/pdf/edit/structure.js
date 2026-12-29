import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { effectivePageCrop } from '../affine.js';
import { contentText, contentTokens, isContentOperator, pageContentStreams, writePageContentEdits } from '../content-stream.js';
import { decodePdfTextString } from '../pdf-object-graph.js';
import { pdfVersion } from '../rewritable-pdf.js';
import { setPageCrop } from '../page-crop.js';
import { contentReferences, ownedPageObjects } from '../page-objects.js';

const name = (value) => PDFName.of(value);
const managedWatermark = name('StrataWatermark');
const watermark = /watermark|水印|filigrane|marca de agua/i;
const textPaint = new Set(['Tj', 'TJ', "'", '"']);
const pathPaint = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);

export function watermarkEdits(content, groups = new Set(), kept = []) {
  let operands = [];
  let nesting = 0;
  let text = 0;
  let renderMode = 0;
  let active = null;
  let count = 0;
  const marks = [];
  const graphics = [];
  const edits = [];
  let nextKept = 0;
  const isOutsideKeptStream = ([start, end]) => {
    while (kept[nextKept]?.end <= start) nextKept++;
    const stream = kept[nextKept];
    return !stream || stream.start >= end;
  };
  for (const token of contentTokens(content)) {
    const { value } = token;
    if (value === '<<' || value === '[') nesting++;
    if (value === '>>' || value === ']') nesting--;
    if (nesting < 0) return null;
    const operator = !nesting && isContentOperator(value);
    if (!operator) {
      if (operands.length < 4096) operands.push(token);
      continue;
    }
    if (value === 'BI') return null;
    if (value === 'q') graphics.push(renderMode);
    if (value === 'Q') {
      if (!graphics.length) return null;
      renderMode = graphics.pop();
    }
    if (value === 'BT') text++;
    if (value === 'ET') text--;
    if (value === 'Tr') renderMode = Number(operands.at(-1)?.value);
    if (text < 0 || text > 1 || marks.length > 256 || graphics.length > 256) return null;
    if (value === 'BDC' || value === 'BMC') {
      const tag = operands[0]?.value;
      const property = operands[1]?.value;
      const subtype = operands.findIndex(({ value }) => value === '/Subtype');
      const marked = tag === '/Watermark' || tag === '/Artifact' && subtype >= 0 && operands[subtype + 1]?.value === '/Watermark' ||
        tag === '/OC' && groups.has(property);
      const entry = marked && !active ? { text, graphics: graphics.length, edits: [], safe: true } : null;
      marks.push(entry);
      if (entry) active = entry;
    } else if (value === 'EMC') {
      if (!marks.length) return null;
      const entry = marks.pop();
      if (entry) {
        if (entry.safe && entry.graphics === graphics.length && entry.text === text) {
          const removed = kept.length ? entry.edits.filter(isOutsideKeptStream) : entry.edits;
          if (removed.length) {
            edits.push(...removed);
            count++;
          }
        }
        active = null;
      }
    } else if (active) {
      if (active.graphics > graphics.length || active.text > text) active.safe = false;
      if (value === 'Do' || value === 'sh') active.edits.push([operands[0]?.at ?? token.at, token.end, '']);
      if (pathPaint.has(value)) active.edits.push([token.at, token.end, ['s', 'b', 'b*'].includes(value) ? 'h n' : 'n']);
      if (textPaint.has(value)) {
        // Text advances affect other glyphs in the same text object. Clipping text also affects later drawing.
        if (active.text || !text || !(renderMode >= 0 && renderMode < 4)) active.safe = false;
        const spacing = operands.slice(0, 2).map(({ value }) => value);
        if (value === '"' && (spacing.length !== 2 || spacing.some((entry) => !Number.isFinite(Number(entry))))) active.safe = false;
        const replacement = value === '"' ? `${spacing[0]} Tw ${spacing[1]} Tc T*` : value === "'" ? 'T*' : '';
        active.edits.push([operands[0]?.at ?? token.at, token.end, replacement]);
      }
    }
    operands = [];
  }
  return nesting || graphics.length || text || marks.length ? null : { edits, count };
}

function namedGroups(page, utf8) {
  const properties = page.node.Resources()?.lookupMaybe(name('Properties'), PDFDict);
  const matches = new Set();
  for (const key of properties?.keys() ?? []) {
    const group = properties.lookupMaybe(key, PDFDict);
    const label = decodePdfTextString(group?.lookup(name('Name')), utf8);
    if (label && watermark.test(label)) matches.add(key.toString());
  }
  return matches;
}

function findRanges(page, utf8) {
  try {
    const streams = pageContentStreams(page);
    const refs = streams?.some((stream) => stream.dict.has(managedWatermark)) ? contentReferences(page) : [];
    const markedStreams = [];
    const content = contentText(streams, undefined, '\n', refs.length ? (index, start, end) => {
      if (streams[index].dict.has(managedWatermark)) markedStreams.push({ ref: refs[index], start, end });
    } : undefined);
    const owned = new Set(markedStreams.length ?
      ownedPageObjects(page, managedWatermark, 'StrataWatermark').map(({ ref }) => ref) : []);
    const kept = markedStreams.filter(({ ref }) => owned.has(ref));
    // Parse the whole page so graphics and marked-content state can cross stream boundaries.
    const marked = watermarkEdits(content, namedGroups(page, utf8), kept);
    return marked && { content, kept, ...marked };
  } catch { return null; }
}

function removeWatermarkAnnotations(page, utf8) {
  const annotations = page.node.Annots();
  let changed = 0;
  for (let index = (annotations?.size() ?? 0) - 1; index >= 0; index--) {
    try {
      const annotation = annotations.lookupMaybe(index, PDFDict);
      const subtype = annotation?.lookupMaybe(name('Subtype'), PDFName)?.toString();
      const subject = decodePdfTextString(annotation?.lookup(name('Subj')), utf8);
      if (subtype === '/Watermark' || (subtype === '/Stamp' || subtype === '/FreeText') && subject && watermark.test(subject)) {
        annotations.remove(index);
        changed++;
      }
    } catch {
      // Leave unrecognized objects in the annotation array.
    }
  }
  return changed;
}

export async function editStructure(bytes, command, pageIndex, box) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = document.getPages();
  const page = pages[pageIndex];
  if (!page) throw new Error('The selected page is no longer available.');
  if (command === 'crop') {
    const current = effectivePageCrop(page);
    setPageCrop(page, { x: current.x + box.x, y: current.y + current.height - box.y - box.height,
      width: box.width, height: box.height }, current);
    return { bytes: await document.save({ updateFieldAppearances: false }), changed: 1 };
  }
  if (!['marks', 'marks-all'].includes(command)) throw new Error('Choose a supported page operation.');
  let changed = 0;
  let skipped = 0;
  const utf8 = pdfVersion(document) >= 2;
  for (const next of command === 'marks-all' ? pages : [page]) {
    changed += removeWatermarkAnnotations(next, utf8);
    const result = findRanges(next, utf8);
    if (!result) { skipped++; continue; }
    if (!result.count) continue;
    next.node.set(name('Contents'), writePageContentEdits(document.context, result));
    changed += result.count;
  }
  return { bytes: changed ? await document.save({ updateFieldAppearances: false }) : null, changed, skipped };
}
