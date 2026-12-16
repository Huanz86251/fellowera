import { PDFName } from 'pdf-lib';

export const minimumCropSide = 12;
export const cropPageLimit = 1200;

export function intersectPageBoxes(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function enclosePageBoxes(a, b) {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export function bufferedPageBox(box, points) {
  return { x: box.x - points, y: box.y - points, width: box.width + 2 * points, height: box.height + 2 * points };
}

export function containsPageBox(frame, box, tolerance = .015) {
  return !box || box.x >= frame.x - tolerance && box.y >= frame.y - tolerance &&
    box.x + box.width <= frame.x + frame.width + tolerance && box.y + box.height <= frame.y + frame.height + tolerance;
}

export function samePageBox(a, b, tolerance = .015) {
  return ['x', 'y', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) <= tolerance);
}

export function setPageCrop(page, requested, bounds, minimum = minimumCropSide) {
  const crop = intersectPageBoxes(requested, bounds);
  if (!crop || !Object.values(crop).every(Number.isFinite) || crop.width < minimum || crop.height < minimum) {
    throw new Error('Draw a larger crop rectangle.');
  }
  page.setCropBox(crop.x, crop.y, crop.width, crop.height);
  page.node.delete(PDFName.of('Thumb'));
}
