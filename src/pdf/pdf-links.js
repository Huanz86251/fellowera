import { encodePageKey } from '@embedpdf/engine-core';
import { annotationKey } from '@embedpdf/engine-core/public';
import { pdfLinkHref } from './pdf-link-url.js';

export const isPdfLink = (item) => item.subtype === 'link';
export const canChangePdfLink = (item) => !item.locked && !item.lockedContents && !item.readOnly;

export function previewLinkKind(target) {
  if (target?.kind === 'goto') return 'page';
  const href = target?.kind === 'uri' && pdfLinkHref(target.uri);
  if (!href) return '';
  if (/^mailto:/iu.test(href)) return 'email';
  if (/^tel:/iu.test(href)) return 'phone';
  return 'website';
}

export function linkDestinationPage(target, pages) {
  if (target?.kind !== 'goto' || !target.destination?.page) return undefined;
  const key = encodePageKey(target.destination.page);
  return pages.find((page) => encodePageKey(page.ref) === key);
}

export function createPageLink(page, point, zoom) {
  const within = (value, limit) => Number.isFinite(value) ? Math.min(limit, Math.max(0, value)) : undefined;
  if (!point) return { kind: 'goto', destination: { kind: 'fit', page: page.ref } };
  const x = within(point.x, page.size.width);
  const y = within(point.y, page.size.height);
  if (x == null || y == null) return undefined;
  return { kind: 'goto', destination: { kind: 'xyz', page: page.ref, x, y, zoom: zoom > 0 ? zoom : null } };
}

export function projectPdfLinks(annotations, pages) {
  const byPage = new Map(pages.map((page) => [encodePageKey(page.ref), page]));
  return annotations.filter(isPdfLink).flatMap((annotation) => {
    const source = byPage.get(encodePageKey(annotation.page));
    if (!source) return [];
    const destination = annotation.target?.kind === 'goto' && annotation.target.destination?.page ?
      byPage.get(encodePageKey(annotation.target.destination.page)) : undefined;
    return [{ annotation, key: annotationKey(annotation.ref), source, destination }];
  }).sort((a, b) => a.source.index - b.source.index);
}

export function linksTargetingDeletedPages(annotations, removedPages) {
  const removed = new Set(removedPages.map(encodePageKey));
  return annotations.flatMap((annotation) => {
    if (!isPdfLink(annotation) || annotation.ref.kind !== 'objectNumber' || annotation.page.kind !== 'objectNumber' || !canChangePdfLink(annotation) ||
        removed.has(encodePageKey(annotation.page))) return [];
    const target = annotation.target?.kind === 'goto' && annotation.target.destination?.page;
    return target?.kind === 'objectNumber' && removed.has(encodePageKey(target)) ?
      [{ ref: annotation.ref, key: annotationKey(annotation.ref), source: annotation.page.objectNumber,
        target: target.objectNumber, expectedTarget: annotation.target }] : [];
  });
}

export function matchPdfLinks(rows, query) {
  const fold = (value) => String(value ?? '').normalize('NFKC').toLocaleLowerCase();
  const terms = fold(query).trim().split(/\s+/u).filter(Boolean);
  if (!terms.length) return rows;
  return rows.filter(({ annotation, source, destination }) => {
    const text = [annotation.contents, annotation.subject, annotation.target?.uri, source.index + 1, source.label,
      destination && destination.index + 1, destination?.label].map(fold);
    return terms.every((term) => text.some((value) => value.includes(term)));
  });
}

export function textLinkAreas(segments, page) {
  const result = new Map();
  for (const { rect } of segments) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    const x = Math.max(0, rect.x);
    const y = Math.max(0, rect.y);
    const width = Math.min(page.size.width, rect.x + rect.width) - x;
    const height = Math.min(page.size.height, rect.y + rect.height) - y;
    if (width < 1 || height < 1) continue;
    result.set([x, y, width, height].join(':'), { x, y, width, height });
  }
  return [...result.values()];
}
