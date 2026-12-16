import { pdfDestinationOf, pdfRectOf } from '@embedpdf/engine-core/public';
import { validOpeningTarget } from '../bookmarks.js';
import { cancellable } from './session.js';

// This optional check never limits the selection or the ordinary export.
const pageLimit = 128;
const annotationLimit = 2_000;
const textLimit = 64 * 1024;
const views = {
  fit: ['Fit'], fitH: ['FitH', 'top'], fitV: ['FitV', 'left'], fitR: ['FitR', 'left', 'bottom', 'right', 'top'],
  fitB: ['FitB'], fitBH: ['FitBH', 'top'], fitBV: ['FitBV', 'left'], xyz: ['XYZ', 'left', 'top', 'zoom'],
};
const objectNumber = (ref) => ref?.kind === 'objectNumber' ? ref.objectNumber : undefined;

function nativeLink(row, page) {
  const { left, bottom, right, top } = pdfRectOf(row.rect, page.pdfCropBox);
  const { nm, contents, target, actions } = row;
  const activation = actions?.activate;
  const simple = !actions ? 'direct' : Object.keys(actions).length === 1 && !activation?.incomplete &&
    !activation?.warnings?.length && activation?.root?.type === 'goto' && !activation.root.next?.length ? 'action' : null;
  const writable = !row.locked && !row.lockedContents && !row.readOnly;
  return {
    rect: [left, bottom, right, top], nm, contents,
    ...(simple && writable && target?.kind === 'goto' && { spelling: simple, target: target.destination }),
  };
}

export function protectedExtractNavigation(document, pages, signal) {
  const byRef = new Map(pages.map((page) => [objectNumber(page.ref), page]));
  const captured = new Map();
  let annotationsLeft = annotationLimit, textLeft = textLimit;
  async function read(page) {
    if (captured.has(page)) return captured.get(page);
    if (captured.size >= pageLimit || annotationsLeft <= 0 || textLeft < 0 || !page.pdfCropBox) return null;
    captured.set(page, null);
    const { annotations } = await cancellable(document.annotations.list({ pages: [page.ref] }), signal);
    annotationsLeft -= annotations.length;
    if (annotationsLeft < 0) return null;
    const links = [];
    for (const row of annotations) {
      if (row.subtype !== 'link') continue;
      if (!row.rect) return null;
      textLeft -= (row.nm?.length ?? 0) + (row.contents?.length ?? 0);
      if (textLeft < 0) return null;
      links.push(nativeLink(row, page));
    }
    captured.set(page, links);
    return links;
  }
  return async (indices) => {
    if (indices.length > pageLimit) return null;
    const selected = indices.map((number) => pages[number - 1]);
    const retained = new Map(selected.map((page, index) => [objectNumber(page.ref), index + 1]));
    if (retained.has(undefined) || retained.size !== selected.length) return null;
    const snapshot = [];
    try {
      for (const page of selected) {
        const links = await read(page);
        if (!links) return null;
        snapshot.push({ box: page.pdfCropBox, rotation: page.rotation, links: links.map(({ target, ...link }) => {
          if (!target) return link;
          const ref = objectNumber(target.page), origin = byRef.get(ref);
          if (ref === undefined || !origin?.pdfCropBox) return link;
          const page = retained.get(ref);
          if (!page) return { ...link, omitted: true };
          const raw = pdfDestinationOf(target, () => origin.pdfCropBox);
          const [type, ...keys] = views[raw.kind] ?? [];
          const destination = { page, type, values: keys.map((key) => raw[key]) };
          return validOpeningTarget(destination) ? { ...link, destination } : link;
        }) });
      }
      return snapshot;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  };
}
