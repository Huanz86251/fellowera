export function viewportBox(viewport, rectangle) {
  if (rectangle?.length !== 4 || !rectangle.every(Number.isFinite)) return null;
  const [x1, y1, x2, y2] = rectangle;
  const [left, top] = viewport.convertToViewportPoint(x1, y1);
  const [right, bottom] = viewport.convertToViewportPoint(x2, y2);
  return { left: Math.min(left, right), top: Math.min(top, bottom), width: Math.abs(right - left), height: Math.abs(bottom - top) };
}

export function pdfRectangleScrollOffset(viewport, rectangle, width, height) {
  const box = viewportBox(viewport, rectangle);
  return box && [box.left + (box.width - width) / 2, box.top + (box.height - height) / 2];
}

export function pdfAreaRectangle(viewport, { x, y, width, height }) {
  const [x0, y0] = viewport.convertToPdfPoint(x * viewport.width, y * viewport.height);
  const [x1, y1] = viewport.convertToPdfPoint((x + width) * viewport.width, (y + height) * viewport.height);
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

export function pdfTopLeftPoint(viewport, x, y) {
  const unit = viewport.userUnit || 1;
  return { x: (x - viewport.viewBox[0]) * unit, y: (viewport.viewBox[3] - y) * unit };
}

export function printedTextBox(item, view, style) {
  const [a, b, c, d, x, y] = item.transform;
  const scale = Math.hypot(a, b);
  if (item.dir === 'ttb' || scale <= 0 || item.width <= 0) return null;
  const advance = item.width / scale;
  const ascent = style?.ascent ?? 0.82, descent = style?.descent ?? -0.18;
  const bounds = [[0, descent], [0, ascent], [advance, descent], [advance, ascent]].map(([along, height]) =>
    pdfTopLeftPoint(view, x + along * a + height * c, y + along * b + height * d));
  if (!bounds.every((point) => Number.isFinite(point.x + point.y))) return null;
  return { left: Math.min(...bounds.map((point) => point.x)), top: Math.min(...bounds.map((point) => point.y)),
    right: Math.max(...bounds.map((point) => point.x)), bottom: Math.max(...bounds.map((point) => point.y)) };
}

export function normalizedPageBounds(coordinates) {
  if (!coordinates?.every(Number.isFinite)) return null;
  const [x, y, right, bottom] = coordinates.map((value) => Math.max(0, Math.min(1, value)));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function normalizedViewportBox(viewport, rectangle) {
  const bounds = viewportBox(viewport, rectangle);
  if (!bounds) return null;
  const { left, top, width, height } = bounds;
  return normalizedPageBounds([left / viewport.width, top / viewport.height,
    (left + width) / viewport.width, (top + height) / viewport.height]);
}

export function pageDetailBounds(bounds) {
  const width = Math.min(1, Math.max(.1, bounds.width + .07));
  const height = Math.min(1, Math.max(.08, bounds.height + .07));
  const x = Math.max(0, Math.min(1 - width, bounds.x - (width - bounds.width) / 2));
  const y = Math.max(0, Math.min(1 - height, bounds.y - (height - bounds.height) / 2));
  return { x, y, width, height };
}

export function linkRectangles(rect, points) {
  if (!points?.length || points.length % 8) return [rect];
  const result = [];
  for (let index = 0; index < points.length && result.length < 240; index += 8) {
    const x = [points[index], points[index + 2], points[index + 4], points[index + 6]];
    const y = [points[index + 1], points[index + 3], points[index + 5], points[index + 7]];
    const area = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
    if (area.every(Number.isFinite) && area[2] > area[0] && area[3] > area[1]) result.push(area);
  }
  return result.length ? result : [rect];
}

export function renderedImageAreas(coordinates, view, minimum = 12) {
  const result = new Map();
  const clamp = (value) => Math.max(0, Math.min(1, value));
  for (let i = 0; i + 5 < (coordinates?.length ?? 0); i += 6) {
    const [x0, y0, x1, y1, x2, y2] = coordinates.subarray(i, i + 6);
    const x3 = x1 + x2 - x0;
    const y3 = y1 + y2 - y0;
    const left = clamp(Math.min(x0, x1, x2, x3));
    const top = clamp(Math.min(y0, y1, y2, y3));
    const width = (clamp(Math.max(x0, x1, x2, x3)) - left) * view.width;
    const height = (clamp(Math.max(y0, y1, y2, y3)) - top) * view.height;
    if (width < minimum || height < minimum || !Number.isFinite(width * height)) continue;
    const area = { x: left * view.width, y: top * view.height, width, height };
    result.set(Object.values(area).map((value) => value.toFixed(1)).join(','), area);
  }
  return [...result.values()];
}

export function overlapArea(a, b) {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}

export function intersectArea(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function subtractArea(area, cut) {
  const overlap = intersectArea(area, cut);
  if (!overlap) return [area];
  const { x, y, width, height } = area;
  const { x: left, y: top, width: coveredWidth, height: coveredHeight } = overlap;
  const right = left + coveredWidth, bottom = top + coveredHeight;
  return [
    { x, y, width, height: top - y },
    { x, y: bottom, width, height: y + height - bottom },
    { x, y: top, width: left - x, height: coveredHeight },
    { x: right, y: top, width: x + width - right, height: coveredHeight },
  ].filter((box) => box.width > 0 && box.height > 0);
}

export function uprightBox(rect, transform, rotation) {
  const unturned = transform.pixelsToPage(rect);
  if (rotation % 180 === 0) return unturned;
  return {
    x: unturned.x + (unturned.width - unturned.height) / 2,
    y: unturned.y + (unturned.height - unturned.width) / 2,
    width: unturned.height, height: unturned.width,
  };
}
