export function composeAffine([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

export function inverseAffine([a, b, c, d, e, f]) {
  const scale = a * d - b * c;
  if (!Number.isFinite(scale) || Math.abs(scale) < 1e-8) return null;
  return [d / scale, -b / scale, -c / scale, a / scale, (c * f - d * e) / scale, (b * e - a * f) / scale];
}

export function affinePoint([a, b, c, d, e, f], [x, y]) {
  return [a * x + c * y + e, b * x + d * y + f];
}

export function affineBounds(matrix, [left, bottom, right, top]) {
  const points = [[left, bottom], [right, bottom], [left, top], [right, top]].map((point) => affinePoint(matrix, point));
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// PDF rectangles can specify either diagonal in either direction. Normalize
// each box before intersection so genuinely disjoint pages still fail validation.
export function normalizedPageBox({ x, y, width, height }) {
  return { x: width < 0 ? x + width : x, y: height < 0 ? y + height : y,
    width: Math.abs(width), height: Math.abs(height) };
}

export function effectivePageCrop(page) {
  const media = normalizedPageBox(page.getMediaBox()), crop = normalizedPageBox(page.getCropBox());
  const x = Math.max(media.x, crop.x), y = Math.max(media.y, crop.y);
  return { x, y, width: Math.min(media.x + media.width, crop.x + crop.width) - x,
    height: Math.min(media.y + media.height, crop.y + crop.height) - y };
}

export function displayedPageFrame(page) {
  const { x, y, width, height } = effectivePageCrop(page);
  const rotation = (page.getRotation().angle % 360 + 360) % 360;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || ![0, 90, 180, 270].includes(rotation)) {
    throw new Error('The page has an unreadable crop box or rotation.');
  }
  const transforms = {
    0: [1, 0, 0, 1, -x, -y],
    90: [0, -1, 1, 0, -y, x + width],
    180: [-1, 0, 0, -1, x + width, y + height],
    270: [0, 1, -1, 0, y + height, -x],
  };
  const sideways = rotation % 180 !== 0;
  return { transform: transforms[rotation], width: sideways ? height : width, height: sideways ? width : height,
    bounds: [x, y, x + width, y + height] };
}
