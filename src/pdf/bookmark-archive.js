import { webLink } from '../data/json.js';
import { explicitDestinationOperands } from './bookmarks.js';

const format = 'strata.pdf.bookmarks';
export const bookmarkTransferLimit = 5000;
export const bookmarkJsonLimit = 12 * 1024 * 1024;
const maxDepth = 128;
const hashPattern = /^[a-f\d]{64}$/u;
const coordinate = (value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
const pageNumber = (value) => Number.isSafeInteger(value) && value > 0 && value <= 100_000 ? value : undefined;
const canReadObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const badArchive = () => new Error('This bookmark file has an invalid or unsupported outline.');
const safeUrl = (value) => typeof value === 'string' && value.length <= 4096 ? webLink(value) : undefined;
const rgb = (value) => typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value) ? value.toLowerCase() : undefined;

export function portableBookmarkView(view) {
  if (!view || typeof view.kind !== 'string') return undefined;
  const nullable = (value) => value == null || coordinate(value);
  const { kind, x, y, width, height, zoom } = view;
  if (kind === 'fit' || kind === 'fitB') return { kind };
  if ((kind === 'fitH' || kind === 'fitBH') && nullable(y)) return { kind, y: y ?? null };
  if ((kind === 'fitV' || kind === 'fitBV') && nullable(x)) return { kind, x: x ?? null };
  if (kind === 'xyz' && nullable(x) && nullable(y) && (zoom == null || coordinate(zoom) && zoom >= 0 && zoom <= 256)) {
    return { kind, x: x ?? null, y: y ?? null, zoom: zoom > 0 ? zoom : null };
  }
  if (kind === 'fitR' && [x, y, width, height].every(coordinate) && width > 0 && height > 0) {
    return { kind, x, y, width, height };
  }
  return undefined;
}

function cleanEntry(raw) {
  if (!canReadObject(raw) || typeof raw.title !== 'string' || raw.title.length > 2048) throw badArchive();
  const number = pageNumber(raw.pageNumber);
  const destination = number && portableBookmarkView(raw.destination);
  const href = safeUrl(raw.href);
  const unsupported = raw.unsupported === true || Boolean(raw.pageNumber != null && !destination || raw.href != null && !href);
  return {
    id: raw.id, parentId: raw.parentId, title: raw.title,
    open: raw.open === true, bold: raw.bold === true, italic: raw.italic === true, color: rgb(raw.color),
    pageNumber: destination ? number : undefined, destination: destination || undefined, href,
    ...(unsupported ? { unsupported: true } : {}),
    ...(raw.reviewView === true ? { reviewView: true } : {}),
  };
}

function cleanEvidence(raw) {
  if (!canReadObject(raw) || !pageNumber(raw.number)) throw badArchive();
  return { number: raw.number, label: typeof raw.label === 'string' ? raw.label.slice(0, 240) : undefined,
    textKey: typeof raw.textKey === 'string' && hashPattern.test(raw.textKey) ? raw.textKey : undefined,
    layoutKey: typeof raw.layoutKey === 'string' && hashPattern.test(raw.layoutKey) ? raw.layoutKey : undefined };
}

export function createBookmarkArchive(items, evidence) {
  const entries = items.map(cleanEntry);
  return { format, version: 1, bookmarks: entries, pages: evidence.map(cleanEvidence) };
}

function readStrata(value) {
  const { version, bookmarks, pages } = value;
  if (version !== 1 || !Array.isArray(bookmarks) || !Array.isArray(pages) ||
    bookmarks.length > bookmarkTransferLimit || pages.length > bookmarkTransferLimit) throw badArchive();
  const seen = new Map();
  const items = bookmarks.map((raw) => {
    const item = cleanEntry(raw);
    const { id, parentId } = item;
    if (!Number.isSafeInteger(id) || id < 0 || seen.has(id) || parentId !== null && !seen.has(parentId)) throw badArchive();
    const depth = parentId === null ? 1 : seen.get(parentId) + 1;
    if (depth > maxDepth) throw badArchive();
    seen.set(id, depth);
    return item;
  });
  const evidence = pages.map(cleanEvidence);
  if (new Set(evidence.map(({ number }) => number)).size !== evidence.length) throw badArchive();
  return { items, evidence, kind: 'strata' };
}

function vendorTarget(value) {
  if (!Array.isArray(value)) return {};
  const [page, mode, a, b, c, d] = value;
  const number = pageNumber(page);
  if (!number) return { unsupported: true };
  // PDF24 stores native coordinates without identifying the old page frame.
  if (typeof mode !== 'string' || !Object.hasOwn(explicitDestinationOperands, mode) ||
      value.length !== explicitDestinationOperands[mode] + 2) return { unsupported: true };
  if (mode === 'FitR' && (![a, b, c, d].every(coordinate) || a >= c || b >= d)) return { unsupported: true };
  if (mode === 'XYZ' && !portableBookmarkView({ kind: 'xyz', x: a, y: b, zoom: c })) return { unsupported: true };
  if (['FitH', 'FitBH', 'FitV', 'FitBV'].includes(mode) && a != null && !coordinate(a)) return { unsupported: true };
  const destination = mode === 'XYZ' ? { kind: 'xyz', zoom: c > 0 ? c : null } :
    mode === 'FitB' ? { kind: 'fitB' } : { kind: 'fit' };
  return { pageNumber: number, destination, reviewView: mode !== 'XYZ' && mode !== 'Fit' && mode !== 'FitB' };
}

function readVendor(value) {
  if (!Array.isArray(value) || value.length > bookmarkTransferLimit) throw badArchive();
  const pending = [{ list: value, index: 0, parentId: null }];
  const items = [];
  while (pending.length) {
    const current = pending.at(-1);
    if (current.index === current.list.length) { pending.pop(); continue; }
    const raw = current.list[current.index++];
    if (items.length >= bookmarkTransferLimit || pending.length > maxDepth ||
      !canReadObject(raw) || raw.children !== undefined && !Array.isArray(raw.children)) throw badArchive();
    const { dest } = raw;
    const suppliedHref = raw.url ?? raw.href ?? (typeof dest === 'string' ? dest : undefined);
    // A PDF24 URL entry can also have a default page destination.
    const target = raw.type === 'url' || suppliedHref != null ? {} : raw.type == null ? vendorTarget(dest) : { unsupported: true };
    const entry = cleanEntry({ ...target, id: items.length, parentId: current.parentId, title: raw.title,
      href: suppliedHref, unsupported: raw.type === 'url' && suppliedHref == null ||
        raw.type != null && raw.type !== 'url' || dest != null && !Array.isArray(dest) && suppliedHref == null || target.unsupported,
      open: raw.open, bold: raw.bold, italic: raw.italic, color: raw.color });
    items.push(entry);
    if (raw.children?.length) pending.push({ list: raw.children, index: 0, parentId: entry.id });
  }
  return { items, evidence: [], kind: 'pdf24' };
}

export function readBookmarkArchive(text) {
  let source;
  try { source = JSON.parse(text.replace(/^\uFEFF/u, '')); }
  catch { throw badArchive(); }
  return source?.format === format ? readStrata(source) : readVendor(source);
}
