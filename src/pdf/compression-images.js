import { inflateBounded, readRaster } from './stream-predictors.js';

export { inflateBounded, readRaster };

const maxImagePixels = 32_000_000;

export function fitsCanvas(width, height) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 && width * height <= maxImagePixels &&
    width <= 32767 && height <= 32767;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function filteredRaster(pixels, width, height, channels) {
  const stride = width * channels;
  const filtered = new Uint8Array((stride + 1) * height);
  for (let row = 0; row < height; row++) {
    const input = row * stride;
    const output = row * (stride + 1);
    filtered[output] = row ? 2 : 1;
    for (let col = 0; col < stride; col++) {
      const prior = row ? pixels[input + col - stride] : col >= channels ? pixels[col - channels] : 0;
      filtered[output + col + 1] = pixels[input + col] - prior;
    }
  }
  return filtered;
}

function compressionCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function rasterCanvas(pixels, width, height, channels) {
  const canvas = compressionCanvas(width, height);
  const context = canvas.getContext('2d');
  const frame = context.createImageData(width, height);
  for (let offset = 0, out = 0; offset < pixels.length; offset += channels, out += 4) {
    frame.data[out] = pixels[offset];
    frame.data[out + 1] = pixels[offset + (channels === 3 ? 1 : 0)];
    frame.data[out + 2] = pixels[offset + (channels === 3 ? 2 : 0)];
    frame.data[out + 3] = 255;
  }
  context.putImageData(frame, 0, 0);
  return canvas;
}

function unpackCanvas(context, width, height, channels) {
  const data = context.getImageData(0, 0, width, height).data;
  const bytes = new Uint8Array(width * height * channels);
  for (let index = 0, offset = 0; index < bytes.length; index += channels, offset += 4) {
    bytes[index] = data[offset];
    if (channels === 3) {
      bytes[index + 1] = data[offset + 1];
      bytes[index + 2] = data[offset + 2];
    }
  }
  return bytes;
}

export function jpegGeometry(bytes, channels, width, height, standalone = false) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return false;
  let dims = null;
  let hasScan = false;
  let hasQuantization = false;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset++] !== 255) return false;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 218) {
      const scanLength = bytes[offset] * 256 + bytes[offset + 1];
      const components = bytes[offset + 2];
      hasScan = components >= 1 && components <= channels && scanLength === 6 + 2 * components &&
        offset + scanLength < bytes.length - 2;
      break;
    }
    const length = bytes[offset] * 256 + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return false;
    if (standalone && marker === 219 && length >= 67) hasQuantization = true;
    if ([192, 193, 194].includes(marker) && length >= 8) dims = {
      bits: bytes[offset + 2], height: bytes[offset + 3] * 256 + bytes[offset + 4],
      width: bytes[offset + 5] * 256 + bytes[offset + 6], channels: bytes[offset + 7],
    };
    offset += length;
  }
  return (!standalone || hasScan && hasQuantization) && dims?.bits === 8 && dims.width === width && dims.height === height && dims.channels === channels;
}

const pdfWhitespace = (byte) => byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;

function ascii85Bytes(bytes, output) {
  let digits = 0, word = 0, written = 0, index = 0;
  function emit(count) {
    if (word > 0xFFFFFFFF || written + count > output.length) return false;
    for (let i = 0; i < count; i++) output[written++] = word >>> (24 - i * 8);
    return true;
  }
  for (; index < bytes.length; index++) {
    const byte = bytes[index];
    if (pdfWhitespace(byte)) continue;
    if (byte === 126) break;
    if (byte === 122 && !digits) {
      if (!emit(4)) return null;
      continue;
    }
    if (byte < 33 || byte > 117) return null;
    word = word * 85 + byte - 33;
    if (++digits !== 5) continue;
    if (!emit(4)) return null;
    digits = word = 0;
  }
  if (bytes[index + 1] !== 62 || digits === 1 || !bytes.subarray(index + 2).every(pdfWhitespace)) return null;
  if (digits) {
    for (let rest = digits; rest < 5; rest++) word = word * 85 + 84;
    if (!emit(digits - 1)) return null;
  }
  return output.subarray(0, written);
}

function asciiHexBytes(bytes, output) {
  let high = -1, written = 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (pdfWhitespace(byte)) continue;
    if (byte === 62) {
      if (!bytes.subarray(index + 1).every(pdfWhitespace)) return null;
      if (high >= 0) {
        if (written === output.length) return null;
        output[written++] = high << 4;
      }
      return output.subarray(0, written);
    }
    const lower = byte | 32;
    const digit = byte >= 48 && byte <= 57 ? byte - 48 : lower >= 97 && lower <= 102 ? lower - 87 : -1;
    if (digit < 0) return null;
    if (high < 0) { high = digit; continue; }
    if (written === output.length) return null;
    output[written++] = high * 16 + digit;
    high = -1;
  }
  return null;
}

export function unwrapAsciiJpeg({ ascii, bytes, channels, height, width }) {
  const limit = Math.min(32 * 1024 * 1024, ascii === 'hex' ? Math.ceil(bytes.length / 2) : bytes.length - 1);
  const output = new Uint8Array(limit);
  const jpeg = ascii === 'hex' ? asciiHexBytes(bytes, output) : ascii85Bytes(bytes, output);
  return jpeg && jpeg.at(-2) === 255 && jpeg.at(-1) === 217 && jpegGeometry(jpeg, channels, width, height) ? jpeg : null;
}

export async function recodeImage(image, settings, signal) {
  signal?.throwIfAborted();
  const { width, height, channels, bytes, filter, predictor, wrapped } = image;
  const scale = settings.edge ? Math.min(1, settings.edge / Math.max(width, height)) : 1;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const resized = w !== width || h !== height;
  const large = !fitsCanvas(width, height);
  if (!fitsCanvas(w, h) || large && (filter !== 'jpeg' || !resized || image.masked)) return null;
  const photographic = channels === 3 && (filter === 'jpeg' || settings.recodeScans);
  let bitmap;
  let source;
  let canvas;
  try {
    if (filter === 'jpeg') {
      const jpeg = wrapped ? await inflateBounded(bytes, Math.min(64 * 1024 * 1024, bytes.length + width * height * channels), false) : bytes;
      if (!jpegGeometry(jpeg, channels, width, height)) return null;
      if (channels === 1 && !resized) return null;
      // The PDF image dictionary supplies the device color space and geometry.
      const options = { imageOrientation: 'none', colorSpaceConversion: 'none' };
      if (large) Object.assign(options, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }), options);
      if (bitmap.width !== (large ? w : width) || bitmap.height !== (large ? h : height)) return null;
    } else {
      const decoded = await readRaster(bytes, width, height, channels, predictor, filter === 'flate');
      if (!photographic && !resized) {
        return { bytes: await deflate(filteredRaster(decoded, width, height, channels)), width, height, filter: 'flate', resized, lossy: false };
      }
      source = rasterCanvas(decoded, width, height, channels);
    }
    signal?.throwIfAborted();
    canvas = compressionCanvas(w, h);
    const context = canvas.getContext('2d', { alpha: false });
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap ?? source, 0, 0, w, h);
    if (!photographic) {
      const pixels = unpackCanvas(context, w, h, channels);
      return { bytes: await deflate(filteredRaster(pixels, w, h, channels)), width: w, height: h, filter: 'flate', resized, lossy: resized };
    }
    const quality = settings.quality / 100;
    const output = typeof canvas.convertToBlob === 'function'
      ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
      : await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    signal?.throwIfAborted();
    if (output?.type !== 'image/jpeg') return null;
    return { bytes: new Uint8Array(await output.arrayBuffer()), width: w, height: h, filter: 'jpeg', resized, lossy: true };
  } finally {
    bitmap?.close();
    if (source) source.width = source.height = 0;
    if (canvas) canvas.width = canvas.height = 0;
  }
}
