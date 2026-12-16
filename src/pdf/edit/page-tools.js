import { pageKey, samePage } from './session.js';

export function pageSelectionOrder(pages, keys) {
  return pages.filter(({ ref }) => keys.has(pageKey(ref)));
}

export function pageMove(pages, keys, destination) {
  const moving = pageSelectionOrder(pages, keys);
  const rest = pages.filter(({ ref }) => !keys.has(pageKey(ref)));
  if (!moving.length || !rest.length || !Number.isInteger(destination) || destination < 1 || destination > rest.length + 1) return null;
  const index = destination - 1;
  const order = [...rest.slice(0, index), ...moving, ...rest.slice(index)];
  if (order.every((page, at) => page === pages[at])) return null;
  return { index, refs: moving.map(({ ref }) => ref), position: rest[index] ? { before: rest[index].ref } : 'end' };
}

export function pageDrop(pages, keys, target, after) {
  if (keys.has(pageKey(target))) return null;
  const rest = pages.filter(({ ref }) => !keys.has(pageKey(ref)));
  const index = rest.findIndex(({ ref }) => pageKey(ref) === pageKey(target));
  return index < 0 ? null : pageMove(pages, keys, index + (after ? 2 : 1));
}

export function deletesOpeningPage({ openDestination, openAction }, refs) {
  const root = openAction?.root;
  const destination = openDestination ?? (root?.type === 'goto' && openAction.incomplete === false &&
    openAction.warnings?.length === 0 && root.next?.length === 0 ? root.destination : null);
  return refs.some((ref) => samePage(ref, destination?.page));
}

// A new sheet has no crop, rotation or UserUnit of its own. Match the
// visible paper beside the insertion point in physical PDF points.
export function blankPageSize({ size, rotation, userUnit }) {
  const scale = userUnit || 1;
  const width = size.width * scale, height = size.height * scale;
  return rotation % 180 ? { width: height, height: width } : { width, height };
}

export function rotationOps(pages, delta) {
  const groups = new Map();
  for (const page of pages) {
    const rotation = (page.rotation + delta + 360) % 360;
    if (!groups.has(rotation)) groups.set(rotation, []);
    groups.get(rotation).push(page.ref);
  }
  return [...groups].map(([rotation, pages]) => ({ type: 'pages.rotate', pages, rotation }));
}
