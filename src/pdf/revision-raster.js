import { comparisonScale } from './comparison-preview.js';
import { paintPage } from './engine.js';

const analysisEdge = 840;
const gridWidth = 16;
const gridHeight = 20;

export async function revisionRaster(page, canvas, signal, { edge = analysisEdge, recordImages = false } = {}) {
  const size = page.getViewport({ scale: 1 });
  if (!Number.isFinite(size.width + size.height) || size.width <= 0 || size.height <= 0) {
    throw new Error('The page has invalid display dimensions.');
  }
  await paintPage(page, canvas, comparisonScale(size, edge), 1, signal, undefined, undefined, undefined,
    undefined, undefined, { recordImages });
  return { width: size.width, height: size.height,
    image: canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height) };
}

export const samePageSize = (a, b) => Math.abs(a.width - b.width) < .005 && Math.abs(a.height - b.height) < .005;

export function revisionFingerprint({ width, height, image }) {
  const pixels = new Uint32Array(image.data.buffer);
  let first = 2166136261;
  let second = 5381;
  for (const pixel of pixels) {
    first = Math.imul(first ^ pixel, 16777619);
    second = Math.imul(second, 33) ^ pixel;
  }
  const sums = new Float32Array(gridWidth * gridHeight);
  const counts = new Uint32Array(sums.length);
  const { data } = image;
  for (let y = 0; y < image.height; y += 2) {
    const row = Math.floor(y * gridHeight / image.height) * gridWidth;
    for (let x = 0; x < image.width; x += 2) {
      const offset = (y * image.width + x) * 4;
      const cell = row + Math.floor(x * gridWidth / image.width);
      sums[cell] += 255 - (data[offset] + data[offset + 1] + data[offset + 2]) / 3;
      counts[cell]++;
    }
  }
  return { width, height, aspect: width / height, key: [width.toFixed(2), height.toFixed(2), first, second].join(':'),
    grid: Uint8Array.from(sums, (value, index) => Math.round(value / (counts[index] || 1))) };
}

export function rasterChanges(first, second) {
  const a = first.image;
  const b = second.image;
  if (!samePageSize(first, second) || a.width !== b.width || a.height !== b.height) return { resized: true, regions: [], total: 1 };
  const size = 24;
  const columns = Math.ceil(a.width / size);
  const rows = Math.ceil(a.height / size);
  const counts = new Uint32Array(columns * rows);
  for (let y = 0; y < a.height; y++) {
    const cellRow = Math.floor(y / size) * columns;
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      const delta = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
      if (delta >= 20) counts[cellRow + Math.floor(x / size)]++;
    }
  }
  const regions = [];
  for (let start = 0; start < counts.length; start++) {
    if (counts[start] < 6) continue;
    const queue = [start];
    counts[start] = 0;
    let left = columns;
    let right = 0;
    let top = rows;
    let bottom = 0;
    for (let i = 0; i < queue.length; i++) {
      const x = queue[i] % columns;
      const y = Math.floor(queue[i] / columns);
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      for (let row = Math.max(0, y - 1); row <= Math.min(rows - 1, y + 1); row++) {
        for (let column = Math.max(0, x - 1); column <= Math.min(columns - 1, x + 1); column++) {
          const cell = row * columns + column;
          if (counts[cell] < 6) continue;
          counts[cell] = 0;
          queue.push(cell);
        }
      }
    }
    regions.push({ x: left * size / a.width, y: top * size / a.height,
      width: (Math.min(a.width, right * size) - left * size) / a.width,
      height: (Math.min(a.height, bottom * size) - top * size) / a.height });
  }
  return { regions: regions.slice(0, 40), total: regions.length };
}
