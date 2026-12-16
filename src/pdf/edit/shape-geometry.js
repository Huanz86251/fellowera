// Work in the displayed viewport, then transform every point individually.
// Native vertices and callout leaders must follow page rotation and crop.
export function shapePath(shape, area, transform) {
  const open = shape.type === 'polyline';
  const cloud = shape.type === 'cloud';
  const pattern = open ? [[0, 1], [.3, .2], [.6, .75], [1, 0]] : cloud ?
    [[0, 0], [1, 0], [1, 1], [0, 1]] : [[.5, 0], [1, .4], [.85, 1], [.15, 1], [0, .4]];
  const points = area.vertices ?? pattern.map(([x, y]) => ({ x: area.x + x * area.width, y: area.y + y * area.height }));
  return {
    subtype: open ? 'polyline' : 'polygon',
    vertices: points.map((point) => transform.pixelsToPage(point)),
    color: shape.color, strokeWidth: shape.width, print: true,
    ...(!open && !shape.transparent && { interiorColor: shape.fillColor }),
    ...(cloud && { cloudyIntensity: 1.5, intent: 'polygon-cloud' }),
  };
}

export function calloutPlacement({ x, y, width, height, tip }, transform) {
  const left = !tip || tip.x < x + width / 2;
  const top = tip && tip.y < y + height / 2;
  const box = { x: left ? x + width * .35 : x, y: top ? y + height * .45 : y, width: width * .65, height: height * .55 };
  const edge = { x: left ? box.x : box.x + box.width, y: box.y + box.height / 2 };
  const elbow = { x: edge.x + (left ? -1 : 1) * width * .1, y: edge.y };
  return {
    rect: transform.pixelsToPage(box),
    calloutLine: [tip ?? { x, y: y + height }, elbow, edge].map((point) => transform.pixelsToPage(point)),
  };
}
