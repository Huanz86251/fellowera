import { canvasPng } from './engine.js';
import { recognitionRasterLimits } from './ocr.js';

// Coordinates are relative to the displayed raster's origin, in PDF points.
export async function readOcrCrop(engine, source, canvas, box, sampling, signal, {
  sample = 1, border = 12, whitelist, blocks = false, english = false, segmentation = '7',
} = {}) {
  const x = Math.max(0, Math.floor(box.left * sampling));
  const y = Math.max(0, Math.floor(box.top * sampling));
  const width = Math.min(source.width, Math.ceil(box.right * sampling)) - x;
  const height = Math.min(source.height, Math.ceil(box.bottom * sampling)) - y;
  if (width < 2 || height < 2) return null;
  const { edge, pixels } = recognitionRasterLimits;
  const innerPixels = pixels - 4 * border * edge;
  const zoom = Math.min(sample, (edge - border * 2) / Math.max(width, height),
    Math.sqrt(innerPixels / (width * height)));
  const w = Math.floor(width * zoom), h = Math.floor(height * zoom);
  canvas.width = w + border * 2;
  canvas.height = h + border * 2;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, x, y, width, height, border, border, w, h);
  const blob = await canvasPng(canvas, signal);
  const reading = { output: { text: true, blocks }, options: { tessedit_pageseg_mode: segmentation,
    ...(whitelist && { tessedit_char_whitelist: whitelist }) } };
  const image = await blob.arrayBuffer();
  const result = await (english ? engine.readEnglish(image, reading) : engine.read(image, reading));
  const scale = sampling * zoom;
  return { ...result, scale, origin: { x: x / sampling - border / scale, y: y / sampling - border / scale } };
}
