export const firstPageId = 'first';

export function validDrawingPageId(value) {
  return value === firstPageId || typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

export function canLinkToDrawingPage(item) {
  return !item?.lanePool && ['shape', 'text', 'image', 'table'].includes(item?.kind);
}

export function drawingPageDestination(item, sourceId, pagesById) {
  const id = item?.targetPageId;
  return validDrawingPageId(id) && id !== sourceId && canLinkToDrawingPage(item) ? pagesById.get(id) : undefined;
}

export function withoutDrawingPageLinks(objects) {
  if (!objects.some(({ targetPageId }) => targetPageId !== undefined)) return objects;
  return objects.map((item) => {
    if (item.targetPageId === undefined) return item;
    const { targetPageId, ...reusable } = item;
    return reusable;
  });
}
