import { drawOrientedImage, photoTransform } from './image-exif.js';
import { imageDeclaredSize } from './image-dimensions.js';
import { canvasPng } from './io.js';

async function loadImage(url) {
  const image = new Image();
  image.src = url;
  try { await image.decode(); }
  catch (failure) {
    if (failure.name !== 'EncodingError') throw failure;
    throw Object.assign(new Error('Could not decode this image. Choose a valid image file.'), { code: 'image-decode' });
  }
  return image;
}

function checkDimensions(width, height) {
  if (!(width > 0 && height > 0) || width * height > 100_000_000) {
    throw Object.assign(new Error('The image cannot be decoded safely at its original dimensions.'), { code: 'image-size' });
  }
}

async function rasterImage(image, file, signal, { orientation, correct } = {}) {
  signal.throwIfAborted();
  const w = orientation >= 5 ? image.naturalHeight : image.naturalWidth;
  const h = orientation >= 5 ? image.naturalWidth : image.naturalHeight;
  checkDimensions(w, h);
  const reduction = Math.min(1, 4096 / Math.max(w, h), Math.sqrt(12_000_000 / (w * h)));
  const width = Math.max(1, Math.round(w * reduction));
  const height = Math.max(1, Math.round(h * reduction));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d', correct ? { willReadFrequently: true } : undefined);
    drawOrientedImage(context, image, orientation, width, height);
    correct?.(context, width, height);
    const jpeg = /\.jpe?g$/i.test(file.name) || file.type === 'image/jpeg';
    const blob = jpeg ? await new Promise((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error('The image could not be encoded.')), 'image/jpeg', .93)) : await canvasPng(canvas);
    signal.throwIfAborted();
    return { blob, width, height, ...(width !== w || height !== h ? { sourceSize: { width: w, height: h } } : {}) };
  } finally { canvas.width = canvas.height = 0; }
}

export async function prepareRasterImage(file, signal) {
  const svg = /\.svg$/i.test(file.name) || file.type === 'image/svg+xml';
  signal.throwIfAborted();
  const size = await imageDeclaredSize(file, svg);
  signal.throwIfAborted();
  if (size) checkDimensions(size.width, size.height);
  const transform = svg ? undefined : await photoTransform(file, signal);
  signal.throwIfAborted();
  const source = svg ? new Blob([file], { type: 'image/svg+xml' }) : transform?.source ?? file;
  const url = URL.createObjectURL(source);
  try {
    return await rasterImage(await loadImage(url), file, signal, transform);
  } catch (error) {
    signal.throwIfAborted();
    if (!svg || error.name !== 'SecurityError') throw error;
    // SVG image mode keeps source markup isolated. Chromium taints a blob-backed canvas for local foreignObject content.
    const portable = await assetDataUrl(source);
    signal.throwIfAborted();
    return rasterImage(await loadImage(portable), file, signal);
  } finally { URL.revokeObjectURL(url); }
}

export function assetDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
