import { annotationKey } from '@embedpdf/engine-core/public';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { affinePoint } from './affine.js';
import { pdfCopyByteLimit } from './pdf-copy-worker.js';
import { inspectPageFormRemovals } from './form-page-removal-file.js';
import { inspectDirectBookmarks, simpleLocalDestination } from './page-extract-outline.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const numbers = (array) => array instanceof PDFArray && array.size() <= 8192 ?
  array.asArray().map((entry) => array.context.lookup(entry, PDFNumber).asNumber()) : [];

function linkEntries(page, accepts = (link) => link.has(name('QuadPoints'))) {
  const pageRef = { kind: 'objectNumber', objectNumber: page.ref.objectNumber };
  const annots = page.node.Annots();
  return annots?.asArray().flatMap((indirect, baseIndex) => {
    const link = page.doc.context.lookup(indirect);
    if (!(link instanceof PDFDict) || link.get(name('Subtype')) !== name('Link') || !accepts(link)) return [];
    const ref = indirect instanceof PDFRef ? { kind: 'objectNumber', objectNumber: indirect.objectNumber, page: pageRef } :
      { kind: 'baseIndex', baseIndex, page: pageRef };
    return [{ link, key: annotationKey(ref) }];
  }) ?? [];
}

export function nativeQuadLinks(pdf) {
  return pdf.getPages().flatMap((page) => linkEntries(page).map(({ key }) => key));
}

function borderlessDirectDestination(link) {
  // Updating a link with an implicit or visible border can generate a new appearance.
  if (link.has(name('AP')) || link.has(name('BS')) || link.has(name('QuadPoints'))) return;
  const border = link.lookup(name('Border'));
  if (!(border instanceof PDFArray) || border.size() !== 3 ||
      !border.asArray().every((value) => value instanceof PDFNumber && value.asNumber() === 0)) return;
  return simpleLocalDestination(link);
}

function inspectDirectLinks(pdf, candidates) {
  if (!pdf || !candidates.length) return [];
  const expected = new Map(candidates.map((entry) => [entry.key, entry]));
  const pages = pdf.getPages();
  const refs = new Map(pages.map(({ ref }) => [ref.objectNumber, ref]));
  return pages.flatMap((page) => linkEntries(page, () => true).flatMap(({ link, key }) => {
    const candidate = expected.get(key);
    if (candidate?.source !== page.ref.objectNumber) return [];
    const destination = borderlessDirectDestination(link);
    const target = destination instanceof PDFArray && destination.get(0);
    return target instanceof PDFRef && candidate.target === target.objectNumber &&
      refs.get(target.objectNumber) === target ? [key] : [];
  }));
}

const positiveRect = (rect) => rect.length === 4 && rect.every(Number.isFinite) && rect[2] > rect[0] && rect[3] > rect[1];

export function moveQuadLink(pdf, key, index, previous, next) {
  const page = pdf.getPages()[index];
  const match = page && linkEntries(page).find((entry) => entry.key === key);
  if (!match) throw new Error('The original link area could not be matched.');
  const { link } = match;
  const old = numbers(link.lookup(name('Rect')));
  const points = numbers(link.lookup(name('QuadPoints')));
  if (!positiveRect(old) || !positiveRect(next) || !positiveRect(previous) || old.some((value, i) => Math.abs(value - previous[i]) > 0.05) ||
    !points.length || points.length % 8 || points.some((value) => !Number.isFinite(value))) {
    throw new Error('The original link area has unsupported coordinates.');
  }
  const width = (next[2] - next[0]) / (old[2] - old[0]);
  const height = (next[3] - next[1]) / (old[3] - old[1]);
  const transform = [width, 0, 0, height, next[0] - old[0] * width, next[1] - old[1] * height];
  const transformed = [];
  for (let index = 0; index < points.length; index += 2) transformed.push(...affinePoint(transform, points.slice(index, index + 2)));
  link.set(name('Rect'), pdf.context.obj(next));
  link.set(name('QuadPoints'), pdf.context.obj(transformed));
}

export async function linkGeometryTask(action, { file, key, index, previous, next, candidates = [], fields = [], bookmarks }) {
  if (action === 'inspect-direct-links' || action === 'inspect-page-deletion') {
    const { pdf } = file.size <= pdfCopyByteLimit ? await loadRewritablePdf(await file.arrayBuffer()).catch(() => ({})) : {};
    const keys = inspectDirectLinks(pdf, candidates);
    if (action === 'inspect-direct-links') return { keys };
    const result = { keys, fieldIds: [] };
    if (pdf) {
      try { result.fieldIds = inspectPageFormRemovals(pdf, fields); } catch { /* Keep independent link matches. */ }
    }
    if (bookmarks !== undefined) {
      result.bookmarkIds = [];
      if (pdf) {
        try { result.bookmarkIds = inspectDirectBookmarks(pdf, bookmarks); } catch { /* Skip an unreadable outline. */ }
      }
    }
    return result;
  }
  if (file.size > pdfCopyByteLimit) throw new Error('Link area inspection supports PDFs up to 128 MiB.');
  const { pdf, status } = await loadRewritablePdf(await file.arrayBuffer());
  if (!pdf || status !== 'ready') throw new Error('The PDF restricts link area inspection.');
  if (action === 'inspect') return { keys: nativeQuadLinks(pdf) };
  if (action !== 'move') throw new Error('Unknown link geometry action.');
  moveQuadLink(pdf, key, index, previous, next);
  return { bytes: await saveRewritablePdf(pdf) };
}
