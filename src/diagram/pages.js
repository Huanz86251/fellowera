import { previewPrefix } from '../shared/text-segments.js';
import { localId, referencedAssets } from './media.js';
import { firstPageId, validDrawingPageId } from './page-links.js';

export const maxDiagramPages = 48;
export const maxPageName = 80;
export { firstPageId };

export const boardContent = ({ objects, layers, panels, settings, dimensionScale }) =>
  ({ objects, layers, panels, settings: settings ?? {}, ...(dimensionScale !== undefined && { dimensionScale }) });
export const documentBoards = (record) => record.pages ?? [record];
export const documentAssets = (record) => referencedAssets(...documentBoards(record).map(({ objects }) => objects));
export const cleanPageName = (value) => previewPrefix(value.trim(), maxPageName);

export function makePage(name, board = { objects: [], settings: { hintDismissed: true } }) {
  return { id: localId(), name, ...boardContent(board),
    ...(board.backgroundPageId && { backgroundPageId: board.backgroundPageId }) };
}

export function projectPages(record, firstName) {
  return record.pages ?? [{ id: firstPageId, name: firstName, ...boardContent(record) }];
}

export function pageBackgrounds(pagesById, pageId) {
  const result = [];
  const seen = new Set([pageId]);
  let target = pagesById.get(pageId)?.backgroundPageId;
  while (target && !seen.has(target)) {
    const page = pagesById.get(target);
    if (!page) break;
    seen.add(target);
    result.push(page);
    target = page.backgroundPageId;
  }
  return result.reverse();
}

export function canUsePageBackground(pagesById, pageId, target) {
  return validDrawingPageId(target) && target !== pageId && pagesById.has(target) &&
    !pageBackgrounds(pagesById, target).some(({ id }) => id === pageId);
}

export function pageBackgroundGroups(pages) {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const groups = new Map();
  for (const page of pages) {
    const root = pageBackgrounds(byId, page.id)[0]?.id ?? page.id;
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(page);
  }
  return groups.values();
}

export function changeDiagramPages(pages, activePageId, action) {
  const index = pages.findIndex(({ id }) => id === activePageId);
  const current = pages[index];
  if (action.type === 'open') {
    return action.id !== activePageId && pages.some(({ id }) => id === action.id) ? { pages, activePageId: action.id } : null;
  }
  if (action.type === 'background') {
    const target = action.id || undefined;
    if (target === current.backgroundPageId) return null;
    const byId = new Map(pages.map((page) => [page.id, page]));
    if (target && !canUsePageBackground(byId, activePageId, target)) return null;
    const { backgroundPageId, ...details } = current;
    const updated = target ? { ...details, backgroundPageId: target } : details;
    return { pages: pages.map((page) => page === current ? updated : page), activePageId };
  }
  if (action.type === 'rename') {
    const name = cleanPageName(action.name);
    return name && name !== current.name ? { pages: pages.map((page) => page === current ? { ...page, name } : page), activePageId } : null;
  }
  if (action.type === 'move') {
    const to = index + action.step;
    if (to < 0 || to >= pages.length) return null;
    const next = pages.slice();
    [next[index], next[to]] = [next[to], next[index]];
    return { pages: next, activePageId };
  }
  if (action.type === 'remove') {
    if (pages.length <= 1) return null;
    const remaining = pages.filter((page) => page !== current).map((page) => {
      if (page.backgroundPageId !== activePageId) return page;
      const { backgroundPageId, ...details } = page;
      return details;
    });
    return { pages: remaining, activePageId: (pages[index + 1] ?? pages[index - 1]).id };
  }
  if (pages.length >= maxDiagramPages || !['add', 'duplicate'].includes(action.type)) return null;
  const created = makePage(action.name, action.type === 'duplicate' ? current : undefined);
  return { pages: [...pages.slice(0, index + 1), created, ...pages.slice(index + 1)], activePageId: created.id };
}

export function validatePageList(pages, activePageId) {
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > maxDiagramPages) throw new Error('Invalid drawing page list.');
  const ids = new Set();
  for (const page of pages) {
    if (!validDrawingPageId(page?.id) || ids.has(page.id) ||
        typeof page.name !== 'string' || !page.name.trim() || page.name.length > maxPageName) throw new Error('Invalid drawing page.');
    ids.add(page.id);
  }
  if (!ids.has(activePageId)) throw new Error('The drawing has no matching active page.');
  if (pages.some(({ backgroundPageId }) => backgroundPageId !== undefined)) {
    const byId = new Map(pages.map((page) => [page.id, page]));
    for (const { id, backgroundPageId } of pages) {
      if (backgroundPageId !== undefined && !canUsePageBackground(byId, id, backgroundPageId)) {
        throw new Error('Invalid drawing page background.');
      }
    }
  }
}
