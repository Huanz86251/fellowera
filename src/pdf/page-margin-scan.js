import { rasterGray } from './raster-lines.js';

const edgeLimit = 1000;

function cornerShade(gray, width, left, top, size) {
  const histogram = new Uint16Array(256);
  for (let y = top; y < top + size; y++) for (let x = left; x < left + size; x++) histogram[gray[y * width + x]]++;
  let count = 0;
  for (let shade = 0; shade < histogram.length; shade++) {
    count += histogram[shade];
    if (count > size * size / 2) return shade;
  }
  return 255;
}

function markPixels(rgba, gray, width, height, shades, contrast = 10, chroma = 22) {
  const [nearTop, farTop, nearBottom, farBottom] = shades;
  const pixels = new Uint8Array(gray.length);
  let candidates = 0;
  for (let y = 0; y < height; y++) {
    const vertical = y / (height - 1);
    const left = nearTop + (nearBottom - nearTop) * vertical;
    const right = farTop + (farBottom - farTop) * vertical;
    for (let x = 0; x < width; x++) {
      const i = y * width + x, offset = i * 4;
      const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2];
      const paper = left + (right - left) * x / (width - 1);
      const tinted = Math.max(r, g, b) - Math.min(r, g, b) > chroma && rgba[offset + 3] > 64 && gray[i] < 251;
      if (paper - gray[i] >= contrast || tinted) { pixels[i] = 1; candidates++; }
    }
  }
  return { pixels, candidates };
}

function inkBounds(pixels, width, height, candidates, minimum) {
  let left = width, top = height, right = -1, bottom = -1;
  let substantial = 0;
  const queue = new Int32Array(candidates);
  for (let start = 0; start < pixels.length; start++) {
    if (!pixels[start]) continue;
    let count = 1, cursor = 0;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    queue[0] = start;
    pixels[start] = 0;
    while (cursor < count) {
      const current = queue[cursor++];
      const y = Math.floor(current / width), x = current % width;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      for (let a = Math.max(y - 1, 0); a <= Math.min(y + 1, height - 1); a++) {
        for (let b = Math.max(x - 1, 0); b <= Math.min(x + 1, width - 1); b++) {
          const neighbor = a * width + b;
          if (!pixels[neighbor]) continue;
          pixels[neighbor] = 0;
          queue[count++] = neighbor;
        }
      }
    }
    if (count < minimum) continue;
    substantial += count;
    left = Math.min(left, x0); top = Math.min(top, y0);
    right = Math.max(right, x1); bottom = Math.max(bottom, y1);
  }
  return { substantial, box: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } };
}

function validRaster(rgba, width, height) {
  return [width, height].every((side) => Number.isInteger(side) && side >= 2 && side <= edgeLimit) && rgba?.length === width * height * 4;
}

function paperShades(gray, width, height) {
  const corner = Math.max(1, Math.min(22, Math.floor(Math.min(width, height) * .035)));
  return [[0, 0], [width - corner, 0], [0, height - corner], [width - corner, height - corner]]
    .map(([x, y]) => cornerShade(gray, width, x, y, corner));
}

export function detectPageMargins(rgba, width, height, scale = 1) {
  if (!validRaster(rgba, width, height) || !Number.isFinite(scale) || scale <= 0) return { status: 'uncertain' };
  const gray = rasterGray(rgba, width, height);
  const shades = paperShades(gray, width, height);
  if (Math.min(...shades) < 175 || Math.max(...shades) - Math.min(...shades) > 52) return { status: 'uncertain' };
  const { pixels, candidates } = markPixels(rgba, gray, width, height, shades);
  // At high raster scale one dust pixel can occupy several adjacent samples.
  const minimum = Math.max(4, Math.ceil(3 * scale * scale));
  if (candidates < minimum) return { status: 'blank' };
  const { substantial, box } = inkBounds(pixels, width, height, candidates, minimum);
  if (substantial < minimum * 3) return { status: substantial ? 'uncertain' : 'blank' };
  return { status: 'suggested', box };
}

export function classifyBlankScan(rgba, width, height) {
  if (!validRaster(rgba, width, height)) return 'unreadable';
  const gray = rasterGray(rgba, width, height);
  const shades = paperShades(gray, width, height);
  if (Math.min(...shades) < 218 || Math.max(...shades) - Math.min(...shades) > 26) return 'scan-review';
  const { pixels, candidates } = markPixels(rgba, gray, width, height, shades, 5, 11);
  if (!candidates) return 'clear-scan';
  const xMargin = Math.floor(width * .05);
  const yMargin = Math.floor(height * .05);
  for (let y = yMargin; y < height - yMargin; y++) {
    for (let x = xMargin; x < width - xMargin; x++) {
      if (pixels[y * width + x]) return 'scan-ink';
    }
  }
  return 'scan-review';
}
