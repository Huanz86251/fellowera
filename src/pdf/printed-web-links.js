import { PDFArray, PDFDict, PDFName } from 'pdf-lib';
import { displayedPageFrame } from './affine.js';
import { inNativeDocument, nativeCharBounds, nativeEditableTextObject, pageObjects } from './edit/native-text-edit.js';
import { pdfGeometry, pdfRectangle } from './page-objects.js';
import { authoredLinkHref } from './pdf-link-url.js';
import { loadRewritablePdf } from './rewritable-pdf.js';

const maxPdfBytes = 32 * 1024 * 1024;
const maxPageObjects = 4000;
const maxPageCharacters = 20_000;
const maxAddresses = 64;
const name = PDFName.of;
const textObject = 1;

const unsupported = (reason) => ({ status: 'unsupported', reason, candidates: [] });
const ready = (candidates = []) => ({ status: 'ready', candidates });

function rectangle([left, bottom, right, top]) {
  return [left, bottom, right, top].every(Number.isFinite) && left < right && bottom < top
    ? { left, bottom, right, top } : null;
}

function union(a, b) {
  return { left: Math.min(a.left, b.left), bottom: Math.min(a.bottom, b.bottom),
    right: Math.max(a.right, b.right), top: Math.max(a.top, b.top) };
}

const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
const inside = (a, b) => a.left >= b.left && a.right <= b.right && a.bottom >= b.bottom && a.top <= b.top;

function pageAnnotations(page) {
  if (!page.node.has(name('Annots'))) return { count: 0, bounds: [] };
  const annotations = page.node.lookup(name('Annots'));
  if (!(annotations instanceof PDFArray) || annotations.size() > maxPageObjects) return null;
  const bounds = [];
  for (const entry of annotations.asArray()) {
    const annotation = annotations.context.lookup(entry);
    if (!(annotation instanceof PDFDict) || !(annotation.lookup(name('Subtype')) instanceof PDFName)) return null;
    const box = pdfRectangle(annotation.lookup(name('Rect')));
    if (!box) return null;
    const area = rectangle(box);
    if (area) bounds.push(area);
    else if (annotation.lookup(name('Subtype')) === name('Link') && !annotation.has(name('QuadPoints'))) return null;
    if (!annotation.has(name('QuadPoints'))) continue;
    const quads = annotation.lookup(name('QuadPoints'));
    if (!(quads instanceof PDFArray) || quads.size() % 8 || bounds.length + quads.size() / 8 > maxPageObjects) return null;
    const points = pdfGeometry(quads, quads.size());
    if (!points) return null;
    for (let index = 0; index < points.length; index += 8) {
      const [x1, y1, x2, y2, x3, y3, x4, y4] = points.slice(index, index + 8);
      const quad = rectangle([Math.min(x1, x2, x3, x4), Math.min(y1, y2, y3, y4),
        Math.max(x1, x2, x3, x4), Math.max(y1, y2, y3, y4)]);
      if (!quad) return null;
      bounds.push(quad);
    }
  }
  return { count: annotations.size(), bounds };
}

function pageDrawing(runtime, page, scratch) {
  const count = runtime._FPDFPage_CountObjects(page);
  if (count < 0 || count > maxPageObjects) return null;
  const objects = new Map();
  for (const object of pageObjects(runtime, page)) {
    if (!object || !runtime._FPDFPageObj_GetIsActive(object, scratch)) return null;
    if (!runtime.HEAP32[scratch / 4]) continue;
    if (!runtime._FPDFPageObj_GetBounds(object, scratch, scratch + 4, scratch + 8, scratch + 12)) return null;
    const edges = [...runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 4)];
    if (!edges.every(Number.isFinite) || edges[2] < edges[0] || edges[3] < edges[1]) return null;
    const type = runtime._FPDFPageObj_GetType(object);
    const bounds = rectangle(edges);
    if (bounds) objects.set(object, { bounds, type });
  }
  return objects;
}

function printedHref(text) {
  // A browser may normalize missing delimiters or a shortened numeric host. Do not infer that address from the page.
  const host = /^https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::[0-9]{1,5})?(?:[/?#]|$)/iu.exec(text)?.[1];
  if (!host || !/^[!-~]+$/u.test(text) || /["'<>\\`()[\]{}]|%(?![\da-f]{2})|[.,:;!?&#=]$/iu.test(text)) return undefined;
  const href = authoredLinkHref('website', text);
  return href && new URL(href).hostname === host.toLowerCase() ? href : undefined;
}

function nativeText(runtime, text, count) {
  const characters = [];
  for (let index = 0; index < count; index += 1) {
    const code = runtime._FPDFText_GetUnicode(text, index);
    // Keep one code unit per native index, with a non-whitespace marker for anything outside this feature's alphabet.
    characters.push(code >= 32 && code <= 126 || code === 9 || code === 10 || code === 13
      ? String.fromCharCode(code) : '\ufffd');
  }
  return characters.join('');
}

function visibleTextBox(runtime, text, object, start, end, scratch) {
  const clip = runtime._FPDFPageObj_GetClipPath(object);
  // PDFium reports -1 when its clip handle has no clipping path.
  if (clip && runtime._FPDFClipPath_CountPaths(clip) !== -1) return null;
  if (runtime._FPDFPageObj_HasTransparency(object) ||
      !runtime._FPDFText_GetFillColor(text, start, scratch, scratch + 4, scratch + 8, scratch + 12)) return null;
  const [red, green, blue, alpha] = runtime.HEAPU32.subarray(scratch / 4, scratch / 4 + 4);
  if (alpha !== 255 || Math.min(red, green, blue) >= 220) return null;

  let bounds, baseline;
  let lastX = -Infinity;
  for (let index = start; index < end; index += 1) {
    const angle = runtime._FPDFText_GetCharAngle(text, index);
    if (runtime._FPDFText_GetTextObject(text, index) !== object || runtime._FPDFText_IsGenerated(text, index) !== 0 ||
        runtime._FPDFText_HasUnicodeMapError(text, index) !== 0 || !Number.isFinite(angle) || Math.abs(angle) > .001 ||
        !runtime._FPDFText_GetCharOrigin(text, index, scratch, scratch + 8)) return null;
    const [x, y] = runtime.HEAPF64.subarray(scratch / 8, scratch / 8 + 2);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x <= lastX || Math.abs(y - (baseline ?? y)) > .2) return null;
    lastX = x;
    baseline ??= y;
    const edges = nativeCharBounds(runtime, text, index, scratch);
    const glyph = edges && rectangle(edges);
    if (!glyph) return null;
    bounds = bounds ? union(bounds, glyph) : glyph;
  }
  return bounds && bounds.top - bounds.bottom >= 1 ? bounds : null;
}

function couldContinueBelow(address, following) {
  const height = address.top - address.bottom;
  const gap = address.bottom - following.top;
  return gap >= 0 && gap < height * 1.2 && following.left <= address.right && following.right >= address.left - height;
}

function inspectPage(runtime, page, crop, annotations) {
  if (runtime._FPDFPage_GetAnnotCount(page) !== annotations.count) return unsupported('layout');
  const text = runtime._FPDFText_LoadPage(page);
  const scratch = runtime._malloc(32);
  try {
    if (!text || !scratch) return unsupported('layout');
    const count = runtime._FPDFText_CountChars(text);
    if (count < 0 || count > maxPageCharacters) return unsupported('layout');
    const objects = pageDrawing(runtime, page, scratch);
    if (!objects) return unsupported('layout');
    const rows = [];
    const content = nativeText(runtime, text, count);
    for (const match of content.matchAll(/(?:^|[ \t\r\n])(https?:\/\/[^ \t\r\n]+)/giu)) {
      const value = match[1];
      const start = match.index + match[0].length - value.length;
      const end = start + value.length;
      const href = printedHref(value);
      if (!href) continue;
      const object = nativeEditableTextObject(runtime, text, start);
      if (!objects.has(object)) continue;
      const bounds = visibleTextBox(runtime, text, object, start, end, scratch);
      if (!bounds || !inside(bounds, crop) || annotations.bounds.some((area) => overlaps(bounds, area))) continue;
      let unobscured = true;
      for (const [other, { bounds: area }] of objects) {
        if (other !== object && overlaps(bounds, area)) { unobscured = false; break; }
      }
      if (!unobscured) continue;
      const startsLine = /^ *$/u.test(content.slice(content.lastIndexOf('\n', start - 1) + 1, start));
      const endsLine = /^ *(?:[\r\n]|$)/u.test(content.slice(end));
      rows.push({ object, startsLine, endsLine, candidate: { id: String(start), text: value, href, pdfRect: bounds } });
    }

    // A further ordinary address beginning its own line cannot be part of the address above it.
    const distinctAddressLines = new Set(rows.filter(({ startsLine }) => startsLine).map(({ object }) => object));
    const prose = [...objects].filter(([object, { type }]) => type === textObject && !distinctAddressLines.has(object));
    const candidates = [];
    for (const { object, endsLine, candidate } of rows) {
      if (endsLine && prose.some(([other, { bounds }]) => other !== object && couldContinueBelow(candidate.pdfRect, bounds))) continue;
      candidates.push(candidate);
      if (candidates.length === maxAddresses) break;
    }
    return ready(candidates);
  } finally {
    if (scratch) runtime._free(scratch);
    if (text) runtime._FPDFText_ClosePage(text);
  }
}

export async function detectPrintedWebLinks({ file, page, allowCopy }, loadRuntime) {
  if (allowCopy !== true) return unsupported('permission');
  if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maxPdfBytes) return unsupported('size');
  if (!Number.isSafeInteger(page) || page < 1) return unsupported('selection');
  const bytes = await file.arrayBuffer();
  let crop, annotations;
  try {
    const { pdf, status } = await loadRewritablePdf(bytes);
    if (status !== 'ready') return unsupported(status);
    if (page > pdf.getPageCount()) return unsupported('selection');
    if (pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA'))) return unsupported('layout');
    const sheet = pdf.getPage(page - 1);
    crop = rectangle(displayedPageFrame(sheet).bounds);
    annotations = pageAnnotations(sheet);
  } catch { return unsupported('layout'); }
  if (!crop || !annotations) return unsupported('layout');
  const runtime = await loadRuntime();
  return inNativeDocument(runtime, bytes, page - 1, (_document, sheet) => inspectPage(runtime, sheet, crop, annotations));
}
