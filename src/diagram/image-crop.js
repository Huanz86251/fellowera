import { shapeGeometry } from './catalog.js';
import { imageOrientationMatrix, orientedImageSize, unrotatedImageFrame, wrapImageRotation } from './image-orientation.js';
import { arcPathCommands, pathCommand } from './paths.js';

export const fullImageCrop = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0, radius: 0 });
const sides = ['left', 'top', 'right', 'bottom'];
const fields = [...sides, 'radius'];
const outlines = new WeakMap();
const minCropFraction = 1 / 8192;

export function imageCropSize({ left, top, right, bottom } = fullImageCrop) {
  return [1 - left - right, 1 - top - bottom];
}

export function readImageCrop(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid image crop.');
  const crop = Object.fromEntries(fields.map((field) => [field, value[field] ?? (field === 'radius' ? 0 : undefined)]));
  const [width, height] = imageCropSize(crop);
  if (fields.some((field) => !Number.isFinite(crop[field]) || crop[field] < 0) ||
      width < minCropFraction || height < minCropFraction || crop.radius > .5) throw new Error('Invalid image crop.');
  return fields.some((field) => crop[field] !== 0) ? crop : undefined;
}

export function imageCropPixels(crop, source) {
  const [width, height] = imageCropSize(crop);
  return { x: crop.left * source.width, y: crop.top * source.height, width: width * source.width, height: height * source.height };
}

export function imageCropFromPixels(box, source, radius = 0) {
  return {
    left: box.x / source.width, top: box.y / source.height,
    right: Math.max(0, 1 - (box.x + box.width) / source.width),
    bottom: Math.max(0, 1 - (box.y + box.height) / source.height), radius,
  };
}

export function imageCropForFrame(frame, source, reference = frame.imageCrop ?? fullImageCrop) {
  const box = imageCropPixels(reference, source);
  const { width: frameWidth, height: frameHeight } = orientedImageSize(frame, frame.imageRotation);
  const aspect = frameWidth / frameHeight;
  const heightAtWidth = box.width / aspect;
  if (Math.abs(heightAtWidth - box.height) <= box.height * 1e-10) return reference;

  const valid = (width, height) => width / source.width >= minCropFraction && height / source.height >= minCropFraction;
  const fittingWidth = Math.min(box.width, box.height * aspect);
  const width = valid(fittingWidth, fittingWidth / aspect) ? fittingWidth : Math.min(source.width, source.height * aspect);
  const height = width / aspect;
  if (!valid(width, height)) return null;

  const center = (start, size, length, limit) => Math.min(Math.max(start + (size - length) / 2, 0), Math.max(0, limit - length));
  const crop = imageCropFromPixels({
    x: center(box.x, box.width, width, source.width),
    y: center(box.y, box.height, height, source.height),
    width, height,
  }, source, reference.radius);
  return imageCropSize(crop).every((fraction) => fraction >= minCropFraction) ? crop : null;
}

export function imageSourceFrame({ x, y, width, height, imageCrop = fullImageCrop }) {
  const [visibleWidth, visibleHeight] = imageCropSize(imageCrop);
  const fullWidth = width / visibleWidth, fullHeight = height / visibleHeight;
  return { x: x - imageCrop.left * fullWidth, y: y - imageCrop.top * fullHeight, width: fullWidth, height: fullHeight };
}

function mirrorCrop(crop, flip) {
  if (!flip) return crop;
  const { left, right, top, bottom, radius } = crop;
  return { left: flip.horizontal ? right : left, right: flip.horizontal ? left : right,
    top: flip.vertical ? bottom : top, bottom: flip.vertical ? top : bottom, radius };
}

function rotateCrop(crop, angle = 0) {
  if (!angle) return crop;
  const offset = 4 - angle / 90;
  return { ...Object.fromEntries(sides.map((side, index) => [side, crop[sides[(index + offset) % 4]]])), radius: crop.radius };
}

export function orientedImageCrop(crop, flip, angle) {
  return rotateCrop(mirrorCrop(crop, flip), angle);
}

export function unorientImageCrop(crop, flip, angle = 0) {
  return mirrorCrop(rotateCrop(crop, wrapImageRotation(-angle)), flip);
}

export function imageArtworkFrame(image) {
  const frame = unrotatedImageFrame(image);
  return image.imageCrop ? imageSourceFrame({ ...frame, imageCrop: image.imageCrop }) : frame;
}

export function imageCropFrame(image, crop) {
  const { imageFlip, imageRotation } = image;
  const current = orientedImageCrop(image.imageCrop ?? fullImageCrop, imageFlip, imageRotation);
  const next = orientedImageCrop(crop, imageFlip, imageRotation);
  const source = imageSourceFrame({ ...image, imageCrop: current });
  const [width, height] = imageCropSize(next);
  return {
    x: source.x + source.width * next.left, y: source.y + source.height * next.top,
    width: width * source.width, height: height * source.height,
  };
}

function roundedClip(radius) {
  const r = radius * 100, far = 100 - r, rightAngle = Math.PI / 2;
  const arc = (x, y, start) => arcPathCommands([x, y], [r, 0], [0, r], start, rightAngle);
  return [
    pathCommand('M', r, 0), pathCommand('L', far, 0), ...arc(far, r, -rightAngle),
    pathCommand('L', 100, far), ...arc(far, far, 0),
    pathCommand('L', r, 100), ...arc(r, far, rightAngle),
    pathCommand('L', 0, r), ...arc(r, r, Math.PI), pathCommand('Z'),
  ];
}

export function imageClipContours(crop) {
  if (!crop?.radius) return undefined;
  if (!outlines.has(crop)) outlines.set(crop, [{ role: 'outline', commands: roundedClip(crop.radius) }]);
  return outlines.get(crop);
}

export function imageClipPath(frame, crop = frame.imageCrop) {
  return shapeGeometry('rectangle', { ...frame, contours: imageClipContours(crop) })[0].d;
}

export function paintDiagramImage(context, bitmap, image) {
  const { x, y, width, height } = unrotatedImageFrame(image);
  const { imageCrop, imageFlip, imageRotation } = image;
  const oriented = imageFlip || imageRotation;
  const scoped = imageCrop?.radius || oriented;
  if (scoped) context.save();
  try {
    if (imageCrop?.radius) context.clip(new Path2D(imageClipPath(image)));
    if (oriented) context.transform(...imageOrientationMatrix(image));
    if (!imageCrop) context.drawImage(bitmap, x, y, width, height);
    else {
      const sourceWidth = bitmap.naturalWidth ?? bitmap.width, sourceHeight = bitmap.naturalHeight ?? bitmap.height;
      const [w, h] = imageCropSize(imageCrop);
      context.drawImage(bitmap, imageCrop.left * sourceWidth, imageCrop.top * sourceHeight, w * sourceWidth, h * sourceHeight,
        x, y, width, height);
    }
  } finally {
    if (scoped) context.restore();
  }
}

export function readExcalidrawImageCrop(value) {
  if (!value) return undefined;
  const { x, y, width, height, naturalWidth, naturalHeight } = value;
  if (![x, y, width, height, naturalWidth, naturalHeight].every(Number.isFinite) ||
    Math.min(x, y) < 0 || Math.min(width, height, naturalWidth, naturalHeight) <= 0 ||
    x + width > naturalWidth + 1e-6 || y + height > naturalHeight + 1e-6) return undefined;
  try { return readImageCrop(imageCropFromPixels({ x, y, width, height }, { width: naturalWidth, height: naturalHeight })); }
  catch { return undefined; }
}

export function readDrawioImageCrop(value) {
  const match = typeof value === 'string' && value.trim().match(/^inset\(([^()]+)\)$/i);
  if (!match) return undefined;
  const parts = match[1].trim().split(/\s+round\s+/i);
  if (parts.length > 2) return undefined;
  const margins = parts[0].trim().split(/\s+/);
  const radius = parts[1]?.trim() ?? '0';
  const percent = (text) => text === '0' || /^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(text);
  if (margins.length > 4 || !margins.every(percent) || !percent(radius)) return undefined;
  const [top, right = top, bottom = top, left = right] = margins.map((value) => parseFloat(value) / 100);
  try { return readImageCrop({ left, top, right, bottom, radius: parseFloat(radius) / 100 }); }
  catch { return undefined; }
}

export function drawioImageCrop({ left, top, right, bottom, radius }) {
  const percent = (value) => Math.round(value * 1e8) / 1e6 + '%';
  const rounding = radius ? ' round ' + percent(radius) : '';
  return 'inset(' + [top, right, bottom, left].map(percent).join(' ') + rounding + ')';
}
