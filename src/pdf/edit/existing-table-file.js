import { degrees, PDFName, rgb } from 'pdf-lib';
import { affineBounds, affinePoint, displayedPageFrame, inverseAffine } from '../affine.js';
import { pdfPageShape } from '../annotation-appearance.js';
import { pdfCopyByteLimit } from '../pdf-copy-worker.js';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { pdfRectangle } from '../page-objects.js';
import { openPageReview } from '../page-removal-safety.js';
import { normalizePdfText, pdfFontForText, standardPdfFont, wrapPdfText } from '../pdf-text-layout.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from '../rewritable-pdf.js';
import { existingTableChangeLimit, existingTableTextLimit } from './existing-table-plan.js';
import { addedNativeGlyphs, clearNativeTextQuads, inNativeDocument, nativeCharBounds, nativeEditableTextObject, nativeGlyphKeys,
  nativeGlyphs, nativeTextStyle, pageObjects, saveNativePdf } from './native-text-edit.js';

const plain = (value) => value?.replace(/\s/gu, '').normalize('NFC');
const overlaps = ([a, b, c, d], [x, y, right, top]) => Math.min(c, right) - Math.max(a, x) > .04 && Math.min(d, top) - Math.max(b, y) > .04;
const within = ([left, bottom, right, top], { x, y }) => x >= left && x < right && y >= bottom && y < top;

function cellBounds(box, frame) {
  const { x, y, width, height } = box ?? {};
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      x + width > 1.0001 || y + height > 1.0001 || width * frame.width < 5 || height * frame.height < 5) return null;
  return [x * frame.width, (1 - y - height) * frame.height, (x + width) * frame.width, (1 - y) * frame.height];
}

function viewGlyph(point, frame) {
  const [x, y] = affinePoint(frame.transform, [point.x, point.y]);
  return { ...point, x, y };
}

function visualLines(points) {
  const groups = [];
  for (const point of points.slice().sort((a, b) => b.y - a.y)) {
    const current = groups.at(-1);
    if (current && Math.abs(current[0].y - point.y) <= .85) current.push(point);
    else groups.push([point]);
  }
  return groups.map((line) => line.sort((a, b) => a.x - b.x || a.index - b.index));
}

const letters = (points) => plain(visualLines(points).flat().map(({ code }) => String.fromCodePoint(code)).join(''));

function charRight(runtime, text, scratch, index, frame) {
  const bounds = nativeCharBounds(runtime, text, index, scratch);
  return bounds && affineBounds(frame.transform, bounds)[2];
}

function placement(cell, style, rowSample, colSample) {
  const [left, bottom, right, top] = cell.bounds;
  const first = cell.lines[0];
  const sourceLine = first ?? colSample?.lines[0];
  const sourceBox = first ? cell.bounds : colSample?.bounds;
  let leftGap = sourceLine ? sourceLine[0].x - sourceBox[0] : 3;
  let rightGap = sourceLine ? sourceBox[2] - Math.max(...sourceLine.map(({ right }) => right)) : 3;
  const align = leftGap > 4 && rightGap > 4 && Math.abs(leftGap - rightGap) < 3 ? 'center' :
    rightGap < leftGap * .68 && rightGap < Math.max(14, (right - left) * .24) ? 'right' : 'left';
  if (align === 'left') rightGap = Math.min(leftGap, 6);
  if (align === 'right') leftGap = Math.min(rightGap, 6);
  if (align === 'center') leftGap = rightGap = Math.min(leftGap, rightGap, 6);
  return { style, align, left: left + Math.max(1.25, leftGap), right: right - Math.max(1.25, rightGap), bottom, top,
    baseline: first?.[0].y ?? rowSample?.lines[0]?.[0].y ?? (top + bottom - style.size * .55) / 2 };
}

function fitCell(edit, font) {
  const { style, align, left, right, bottom, top, baseline } = edit.placement;
  for (let ratio = 100; ratio >= 70; ratio -= 3) {
    const size = Math.max(Math.min(7, style.size), style.size * ratio / 100);
    const leading = Math.max(size * 1.19, edit.leading * size / style.size);
    const width = (text) => font.widthOfTextAtSize(text, size);
    const lines = wrapPdfText(edit.value, right - left, width);
    const ascender = font.heightAtSize(size, { descender: false });
    const descent = font.heightAtSize(size) - ascender;
    const start = Math.min(baseline, top - ascender - .7);
    if (start - (lines.length - 1) * leading - descent < bottom + .7 || lines.some((line) => width(line) > right - left + .01)) continue;
    return { size, reduced: size < style.size - .01, lines: lines.flatMap((text, row) => !text.trim() ? [] :
      [{ text, x: align === 'right' ? right - width(text) : align === 'center' ? (right + left - width(text)) / 2 : left,
        y: start - leading * row }]) };
  }
  throw new Error(`The new text does not fit cell ${edit.label}. Shorten it or remove a line.`);
}

export async function rewriteExistingTable(runtime, bytes, { pageIndex, changes, base }, signal = new AbortController().signal) {
  const source = await openPageReview(bytes);
  if (source.status !== 'ready') return { status: source.status };
  const { pdf } = source;
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pdf.getPageCount() ||
      !Array.isArray(changes) || !changes.length || changes.length > existingTableChangeLimit) throw new Error('Choose cells on the current page.');
  const page = pdf.getPage(pageIndex), frame = displayedPageFrame(page), inverse = inverseAffine(frame.transform);
  const expectedShape = pdfPageShape(pdf);
  const samples = new Map();
  function sample(box) {
    const bounds = cellBounds(box, frame);
    if (!bounds) return null;
    const key = bounds.join('|');
    if (!samples.has(key)) samples.set(key, { bounds, points: [] });
    return samples.get(key);
  }
  const edits = changes.map(({ label, box, before, value, rowBox, columnBox }) => {
    const cell = sample(box);
    if (!cell || typeof before !== 'string' || typeof value !== 'string' || value.length > existingTableTextLimit ||
        typeof label !== 'string' || !/^(?:\d+ · )?[A-Z]{1,3}\d{1,3}$/u.test(label)) throw new Error('Review the selected cell values.');
    return { label, cell, before: plain(before), value: normalizePdfText(value), rowSample: sample(rowBox), colSample: sample(columnBox) };
  });
  const widgets = (page.node.Annots()?.asArray() ?? []).flatMap((ref) => {
    const dict = pdf.context.lookup(ref);
    const rectangle = dict?.lookup?.(PDFName.of('Rect'));
    const box = dict?.get?.(PDFName.of('Subtype')) === PDFName.of('Widget') && pdfRectangle(rectangle);
    return box ? [affineBounds(frame.transform, box)] : [];
  });
  for (const [index, { label, cell }] of edits.entries()) {
    if (edits.slice(0, index).some((edit) => overlaps(cell.bounds, edit.cell.bounds))) throw new Error('Some changed cells overlap. Review one table area.');
    if (widgets.some((box) => overlaps(cell.bounds, box))) throw new Error(`Cell ${label} contains a form field. Use Fill form to change it.`);
  }
  const survivors = [];
  const regionList = [...samples.values()];
  const cleared = inNativeDocument(runtime, bytes, pageIndex, (document, nativePage) => {
    const objects = pageObjects(runtime, nativePage), topLevel = new Set(objects);
    const styles = new Map();
    nativeGlyphs(runtime, nativePage, (point, text, scratch) => {
      const viewed = viewGlyph(point, frame);
      const boxes = regionList.filter(({ bounds }) => within(bounds, viewed));
      if (boxes.length) {
        viewed.object = nativeEditableTextObject(runtime, text, point.index);
        viewed.right = charRight(runtime, text, scratch, point.index, frame) ?? viewed.x;
        if (viewed.object && topLevel.has(viewed.object)) {
          if (!styles.has(viewed.object)) {
            try { styles.set(viewed.object, nativeTextStyle(runtime, text, point.index, scratch)); }
            catch { styles.set(viewed.object, null); }
          }
          viewed.style = styles.get(viewed.object);
        }
        for (const cell of boxes) cell.points.push(viewed);
      }
      if (!edits.some(({ cell }) => within(cell.bounds, viewed))) survivors.push(point);
    });
    for (const cell of regionList) cell.lines = visualLines(cell.points);
    const selected = new Set(), quads = [];
    for (const edit of edits) {
      const { label, before, cell, rowSample, colSample } = edit;
      if (letters(cell.points) !== before || cell.points.length && cell.points.some((point) => !point.style)) {
        throw new Error(`Cell ${label} does not have independently editable page text. Check its position or choose a different cell.`);
      }
      const style = cell.lines[0]?.[0].style ?? colSample?.lines[0]?.[0].style ?? rowSample?.lines[0]?.[0].style ??
        { family: 'Helvetica', size: Math.min(12, (cell.bounds[3] - cell.bounds[1]) * .46), color: [.12, .18, .15] };
      edit.placement = placement(cell, style, rowSample, colSample);
      edit.leading = cell.lines.length > 1 ? cell.lines[0][0].y - cell.lines[1][0].y : 0;
      if (!cell.points.length) continue;
      for (const { object } of cell.points) selected.add(object);
      const [left, bottom, right, top] = cell.bounds;
      quads.push([[left, top], [right, top], [left, bottom], [right, bottom]].flatMap((point) => affinePoint(inverse, point)));
    }
    if (!quads.length) return null;
    clearNativeTextQuads(runtime, nativePage, objects, selected, quads);
    return saveNativePdf(runtime, document);
  });
  signal.throwIfAborted();
  if (cleared && nativeGlyphKeys(inNativeDocument(runtime, cleared, pageIndex, (_, nativePage) => nativeGlyphs(runtime, nativePage).position)) !== nativeGlyphKeys(survivors)) {
    throw new Error('Changing these cells would alter neighboring page text. Review the table area.');
  }
  const output = cleared ? await loadRewritablePdf(cleared) : source;
  if (output.status !== 'ready' || pdfPageShape(output.pdf) !== expectedShape) throw new Error('The page geometry or annotations changed.');
  const target = output.pdf.getPage(pageIndex);
  const fonts = new Map(), fallback = [];
  for (const edit of edits.filter(({ value }) => value.trim())) {
    const name = standardPdfFont(edit.placement.style.family);
    if (!fonts.has(name)) {
      const font = await output.pdf.embedFont(name);
      fonts.set(name, { font, coverage: new Set(font.getCharacterSet()) });
    }
    const { font, coverage } = fonts.get(name);
    if (Array.from(edit.value).some((char) => char !== '\n' && !coverage.has(char.codePointAt(0)))) fallback.push(edit);
    else edit.font = font;
  }
  if (fallback.length) {
    const same = await pdfFontForText(output.pdf, fallback.map(({ value }) => value), signal, base, 'table cell');
    for (const edit of fallback) edit.font = same;
  }
  const angle = degrees(Math.atan2(inverse[1], inverse[0]) * 180 / Math.PI);
  let reduced = 0;
  for (const edit of edits.filter(({ font }) => font)) {
    const { font } = edit;
    const plan = fitCell(edit, font);
    if (plan.reduced) reduced += 1;
    for (const { text, x, y } of plan.lines) {
      const [left, baseline] = affinePoint(inverse, [x, y]);
      target.drawText(text, { x: left, y: baseline, rotate: angle, size: plan.size, font, color: rgb(...edit.placement.style.color) });
    }
  }
  target.node.delete(PDFName.of('Thumb'));
  prunePdfObjects(output.pdf.context);
  const result = await saveRewritablePdf(output.pdf, { minimumVersion: pdfVersion(pdf) });
  signal.throwIfAborted();
  if (result.byteLength > pdfCopyByteLimit) return { status: 'too-large' };
  const added = addedNativeGlyphs(runtime, result, pageIndex, survivors).map((point) => viewGlyph(point, frame));
  if (added.some((glyph) => !edits.some(({ cell }) => within(cell.bounds, glyph))) ||
      edits.some(({ cell, value }) => letters(added.filter((glyph) => within(cell.bounds, glyph))) !== plain(value))) {
    throw new Error('The rewritten cells could not be verified. Review the text and table boundaries.');
  }
  return { status: 'ready', bytes: result, reduced };
}
