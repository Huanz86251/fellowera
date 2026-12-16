export const excalidrawShapes = new Map([
  ['rectangle', 'rectangle'], ['rounded', 'rectangle'], ['pill', 'rectangle'], ['ellipse', 'ellipse'], ['diamond', 'diamond'],
]);

export const excalidrawCardinality = new Map([
  ['er-exact-one', 'cardinality_exactly_one'], ['er-zero-one', 'cardinality_zero_or_one'],
  ['er-one-many', 'cardinality_one_or_many'], ['er-zero-many', 'cardinality_zero_or_many'],
]);

export function excalidrawApproximates(item) {
  return Boolean(item.kind === 'table' || item.kind === 'shape' && (!excalidrawShapes.has(item.shape) || item.contours) ||
    item.strokeStyle === 'double' || item.strokeStyle === 'dash-dot' || item.targetPageId ||
    item.bold || item.italic || item.underline || item.kind === 'edge' && [item.startMarker, item.endMarker].some((end) =>
      ['classic', 'double-open', 'cross'].includes(end)));
}
