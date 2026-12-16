import { formMarks } from './form-geometry.js';

self.onmessage = async ({ data: { id, payload: { blob, scale } } }) => {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    if (width * height > 2_100_000) throw new Error('The page image exceeds the detection size limit.');
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    self.postMessage({ id, value: formMarks(data, width, height, scale) });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  } finally { bitmap?.close(); }
};
