export const fullPhotoCorners = Object.freeze([[0, 0], [1, 0], [1, 1], [0, 1]].map(Object.freeze));
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function photoQuadIssue(points) {
  if (!Array.isArray(points) || points.length !== 4 || !points.every((point) => Array.isArray(point) && point.length === 2 &&
    point.every((value) => Number.isFinite(value) && value >= 0 && value <= 1))) return 'bounds';
  let area = 0;
  for (let index = 0; index < 4; index++) {
    const a = points[index], b = points[(index + 1) % 4], c = points[(index + 2) % 4];
    if (distance(a, b) < .015 || (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < .0001) return 'crossed';
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area < .01 ? 'small' : null;
}

// Map a unit rectangle to four clockwise image corners. This is projective,
// rather than affine: the denominator varies with both output coordinates.
export function photoProjection(points) {
  if (photoQuadIssue(points)) throw new Error('Choose four separate corners around the document.');
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points;
  const dx = x0 - x1 + x2 - x3, dy = y0 - y1 + y2 - y3;
  const a = x1 - x2, b = x3 - x2, c = y1 - y2, d = y3 - y2;
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < 1e-10) throw new Error('The selected corners are too close together.');
  const g = (dx * d - b * dy) / determinant, h = (a * dy - dx * c) / determinant;
  const matrix = [x1 - x0 + g * x1, x3 - x0 + h * x3, x0,
    y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
  if ([1, 1 + g, 1 + h, 1 + g + h].some((value) => value <= 1e-7)) throw new Error('The document corners produce an unstable perspective.');
  return matrix;
}

export function projectPhotoPoint(matrix, x, y) {
  const denominator = matrix[6] * x + matrix[7] * y + 1;
  return [(matrix[0] * x + matrix[1] * y + matrix[2]) / denominator,
    (matrix[3] * x + matrix[4] * y + matrix[5]) / denominator];
}

export function photoPaperSize(points, width, height, aspect = 'auto') {
  if (photoQuadIssue(points) || !Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
    !['auto', 'a4', 'letter'].includes(aspect)) {
    throw new Error('Choose valid corners, image dimensions and paper proportions.');
  }
  const native = points.map(([x, y]) => [x * (width - 1), y * (height - 1)]);
  const horizontal = Math.max(distance(native[0], native[1]), distance(native[3], native[2])) + 1;
  const vertical = Math.max(distance(native[0], native[3]), distance(native[1], native[2])) + 1;
  const portrait = aspect === 'a4' ? Math.SQRT1_2 : 8.5 / 11;
  const ratio = aspect === 'auto' ? horizontal / vertical : horizontal > vertical ? 1 / portrait : portrait;
  return { width: Math.sqrt(horizontal * vertical * ratio), height: Math.sqrt(horizontal * vertical / ratio) };
}

export function rectifiedPhotoSize(points, width, height, aspect = 'auto', pixels = 10_000_000) {
  if (!Number.isFinite(pixels) || pixels < 4 || pixels > 10_000_000) throw new Error('Choose a valid photo pixel budget.');
  const { width: w, height: h } = photoPaperSize(points, width, height, aspect);
  const scale = Math.min(1, 5200 / Math.max(w, h), Math.sqrt(pixels / (w * h)));
  const output = { width: Math.max(2, Math.floor(w * scale + 1e-8)), height: Math.max(2, Math.floor(h * scale + 1e-8)) };
  if (output.width * output.height > pixels) {
    const larger = output.width > output.height ? 'width' : 'height';
    output[larger] = Math.max(2, Math.floor(pixels / output[larger === 'width' ? 'height' : 'width']));
  }
  return output;
}

export function rectifyPhoto(data, width, height, points, aspect = 'auto', pixels = 10_000_000) {
  if (!(data instanceof Uint8ClampedArray) || data.length !== width * height * 4) throw new Error('The image pixels are unreadable.');
  const output = rectifiedPhotoSize(points, width, height, aspect, pixels);
  const matrix = photoProjection(points);
  if (output.width === width && output.height === height && points.every((point, i) => point.every((value, j) => value === fullPhotoCorners[i][j]))) {
    return { ...output, data: data.slice() };
  }
  const result = new Uint8ClampedArray(output.width * output.height * 4);
  for (let y = 0; y < output.height; y++) {
    const v = y / (output.height - 1);
    for (let x = 0; x < output.width; x++) {
      const u = x / (output.width - 1), denominator = matrix[6] * u + matrix[7] * v + 1;
      const sx = clamp((matrix[0] * u + matrix[1] * v + matrix[2]) / denominator * (width - 1), 0, width - 1);
      const sy = clamp((matrix[3] * u + matrix[4] * v + matrix[5]) / denominator * (height - 1), 0, height - 1);
      const left = Math.floor(sx), top = Math.floor(sy), right = Math.min(width - 1, left + 1), bottom = Math.min(height - 1, top + 1);
      const dx = sx - left, dy = sy - top;
      const indices = [(top * width + left) * 4, (top * width + right) * 4, (bottom * width + left) * 4, (bottom * width + right) * 4];
      const weights = [(1 - dx) * (1 - dy), dx * (1 - dy), (1 - dx) * dy, dx * dy];
      const target = (y * output.width + x) * 4;
      let alpha = 0;
      for (let sample = 0; sample < 4; sample++) alpha += data[indices[sample] + 3] * weights[sample];
      result[target + 3] = alpha;
      if (alpha) for (let channel = 0; channel < 3; channel++) {
        let value = 0;
        for (let sample = 0; sample < 4; sample++) value += data[indices[sample] + channel] * data[indices[sample] + 3] * weights[sample];
        result[target + channel] = value / alpha;
      }
    }
  }
  return { ...output, data: result };
}
