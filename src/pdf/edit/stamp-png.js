import { canvasPng } from '../../shared/io.js';
import { embeddedPngPlaneByteLimit, encodeEmbeddedPng } from '../embedded-image-png.js';

// Browser canvas encoders can wait several seconds for an idle task. Small
// interactive stamps can use the same lossless PNG writer as PDF extraction.
export async function stampPng(canvas) {
  const { width, height } = canvas;
  const count = width * height;
  // Bound the RGBA readback and the two output planes together.
  if (count * 8 <= embeddedPngPlaneByteLimit && typeof CompressionStream === 'function') {
    try {
      const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
      const rgb = new Uint8Array(count * 3);
      const alpha = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        rgb[i * 3] = data[i * 4];
        rgb[i * 3 + 1] = data[i * 4 + 1];
        rgb[i * 3 + 2] = data[i * 4 + 2];
        alpha[i] = data[i * 4 + 3];
      }
      const bytes = await encodeEmbeddedPng(rgb, alpha, width, height);
      return new Blob([bytes], { type: 'image/png' });
    } catch {
      // Pixel readback or the stream codec may be unavailable in this browser.
    }
  }
  return canvasPng(canvas);
}
