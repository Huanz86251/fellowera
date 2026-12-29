import { photoTransform, drawOrientedImage } from '../../shared/image-exif.js';
import { photoDeclaredSize } from '../../shared/image-dimensions.js';
export { photoDeclaredSize, webpChunkSize } from '../../shared/image-dimensions.js';

export const photoInputBytes = 30 * 1024 * 1024;
export const photoInputPixels = 75_000_000;

function orientBitmap(bitmap, { orientation, correct }) {
  try {
    const { width, height } = bitmap;
    const canvas = orientation >= 5 ? new OffscreenCanvas(height, width) : new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', correct ? { willReadFrequently: true } : undefined);
    drawOrientedImage(context, bitmap, orientation, canvas.width, canvas.height);
    correct?.(context, canvas.width, canvas.height);
    return canvas.transferToImageBitmap();
  } finally { bitmap.close(); }
}

export async function openPhotoBitmap(file, decode = createImageBitmap) {
  if (file.size > photoInputBytes) throw new Error('Choose an image below 30 MiB.');
  const declared = await photoDeclaredSize(file);
  if (declared && declared.width * declared.height > photoInputPixels) throw new Error('Choose an image below 75 megapixels.');
  const transform = await photoTransform(file);
  const bitmap = await decode(transform?.source ?? file, { imageOrientation: 'from-image' });
  if (bitmap.width * bitmap.height > photoInputPixels) {
    bitmap.close(); throw new Error('Choose an image below 75 megapixels.');
  }
  return transform ? orientBitmap(bitmap, transform) : bitmap;
}
