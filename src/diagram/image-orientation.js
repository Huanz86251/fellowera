const rotations = [[1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1], [0, -1, 1, 0]];
const sides = ['top', 'right', 'bottom', 'left'];

export function readImageFlip(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid image flip.');
  const { horizontal = false, vertical = false } = value;
  if (typeof horizontal !== 'boolean' || typeof vertical !== 'boolean') throw new Error('Invalid image flip.');
  return horizontal || vertical ? { horizontal, vertical } : undefined;
}

export function readImageRotation(value) {
  if (value === undefined || value === 0) return undefined;
  if (![90, 180, 270].includes(value)) throw new Error('Invalid image rotation.');
  return value;
}

export const wrapImageRotation = (angle) => ((angle % 360) + 360) % 360;
export const swapsImageAxes = (angle) => angle === 90 || angle === 270;

export function nativeImageRotation(angle) {
  const wrapped = wrapImageRotation(angle);
  const quarter = Math.round(wrapped / 90) * 90;
  return Math.abs(wrapped - quarter) < 1e-6 ? wrapImageRotation(quarter) : null;
}

export function imageFlipScale(flip) {
  return [flip?.horizontal ? -1 : 1, flip?.vertical ? -1 : 1];
}

export function swapImageFlipAxes(flip, angle) {
  if (!flip || !swapsImageAxes(angle)) return flip;
  return { horizontal: flip.vertical, vertical: flip.horizontal };
}

export function orientedImageSize({ width, height }, angle) {
  return swapsImageAxes(angle) ? { width: height, height: width } : { width, height };
}

export function rotateImageFrame({ x, y, width, height }, angle) {
  if (!swapsImageAxes(angle)) return { x, y, width, height };
  const offset = (width - height) / 2;
  return { x: x + offset, y: y - offset, width: height, height: width };
}

export const unrotatedImageFrame = (image) => rotateImageFrame(image, image.imageRotation);

export function imageOrientationMatrix({ x, y, width, height, imageFlip, imageRotation = 0 }) {
  const [sx, sy] = imageFlipScale(imageFlip);
  const [a, b, c, d] = rotations[imageRotation / 90].map((entry, index) => (entry * (index < 2 ? sx : sy)) || 0);
  const cx = x + width / 2, cy = y + height / 2;
  return [a, b, c, d, cx - a * cx - c * cy, cy - b * cx - d * cy];
}

export function orientedImagePoint(image, [x, y]) {
  const [a, b, c, d, e, f] = imageOrientationMatrix(image);
  return [a * x + c * y + e, b * x + d * y + f];
}

export function unorientedImagePoint(image, [x, y]) {
  const [a, b, c, d, e, f] = imageOrientationMatrix(image);
  return [a * (x - e) + b * (y - f), c * (x - e) + d * (y - f)];
}

export function imageSvgTransform(image) {
  return image.imageFlip || image.imageRotation ? 'matrix(' + imageOrientationMatrix(image).join(' ') + ')' : undefined;
}

export function rotateImagePort({ side, ratio }, angle) {
  const index = sides.indexOf(side);
  const [a, b, c, d] = rotations[angle / 90];
  const nextSide = sides[(index + angle / 90) % sides.length];
  const nextRatio = index % 2 ? c + d : a + b;
  return { side: nextSide, ratio: nextRatio < 0 ? 1 - ratio : ratio };
}
