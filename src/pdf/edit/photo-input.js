import { photoDeclaredSize } from '../../shared/image-dimensions.js';
export { photoDeclaredSize, webpChunkSize } from '../../shared/image-dimensions.js';

export const photoInputBytes = 30 * 1024 * 1024;
export const photoInputPixels = 75_000_000;

export async function openPhotoBitmap(file, decode = createImageBitmap) {
  if (file.size > photoInputBytes) throw new Error('Choose an image below 30 MiB.');
  const declared = await photoDeclaredSize(file);
  if (declared && declared.width * declared.height > photoInputPixels) throw new Error('Choose an image below 75 megapixels.');
  const bitmap = await decode(file, { imageOrientation: 'from-image' });
  if (bitmap.width * bitmap.height > photoInputPixels) {
    bitmap.close(); throw new Error('Choose an image below 75 megapixels.');
  }
  return bitmap;
}
