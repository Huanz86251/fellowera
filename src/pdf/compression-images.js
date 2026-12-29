import { inflateBounded, readRaster } from './stream-predictors.js';
import { measureDetailLoss, sampleDetails, strengthenInk } from './compression-detail.js';
import { compactRaster } from './compression-palette.js';
import { compareJpeg } from './compression-jpeg.js';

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
  return inspectJpeg(bytes, channels, width, height, standalone);
}

export function pdfJpegSource(bytes, channels, width, height) {
  const parts = [];
  if (!inspectJpeg(bytes, channels, width, height, false, parts)) return null;
  return new Blob(parts, { type: 'image/jpeg' });
}

function inspectJpeg(bytes, channels, width, height, standalone, parts) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return false;
  let start = 0;
  let dims = null;
  let hasScan = false;
  let hasQuantization = false;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    const markerStart = offset;
    if (bytes[offset++] !== 255) return false;
    while (bytes[offset] === 255) offset++;
    // Marker fill bytes may have consumed the entire remaining header.
    if (offset + 3 > bytes.length) return false;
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
    // Some browsers apply EXIF even with imageOrientation set to "none".
    // PDF operators place the stored samples. Omit APP1 (EXIF/XMP) only
    // from the decoder's input, leaving colour data and original bytes intact.
    if (parts && marker === 0xe1) {
      if (parts.length >= 64) return false;
      parts.push(bytes.subarray(start, markerStart));
      start = offset + length;
    }
    if (standalone && marker === 219 && length >= 67) hasQuantization = true;
    if ([192, 193, 194].includes(marker) && length >= 8) dims = {
      bits: bytes[offset + 2], height: bytes[offset + 3] * 256 + bytes[offset + 4],
      width: bytes[offset + 5] * 256 + bytes[offset + 6], channels: bytes[offset + 7],
    };
    offset += length;
  }
  if (parts) parts.push(bytes.subarray(start));
  return hasScan && (!standalone || hasQuantization) && dims?.bits === 8 && dims.width === width && dims.height === height && dims.channels === channels;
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

function encodedSize(result) {
  // PDF hex strings use two characters per byte, plus the Indexed dictionary.
  return result.bytes.length + (result.palette ? 2 * result.palette.length + 24 : 0);
}

export function reducesImageSize(result, size) {
  return encodedSize(result) + 72 < size * (result.lossy ? .97 : 1);
}

let resizer;
async function resizeDetails(source, canvas, mode, paper, signal) {
  try {
    // The PDF worker already runs off the UI thread. Keep one tile in
    // flight and use the local JS implementation where WASM is unavailable.
    resizer ??= import('pica/pica_main').then(({ default: pica }) =>
      pica({ features: ['js', 'wasm'], concurrency: 1, tile: 768 }));
    const engine = await resizer;
    if (signal?.aborted) return false;
    const options = mode === 'unsharp' ? { unsharpAmount: 125, unsharpRadius: .7, unsharpThreshold: 2 } : {};
    await engine.resize(source, canvas, { filter: 'mks2013', ...options });
    if ((mode === 'ink' || mode === 'light') && !signal?.aborted) {
      const context = canvas.getContext('2d');
      const frame = context.getImageData(0, 0, canvas.width, canvas.height);
      strengthenInk(frame, paper, canvas.width / source.width, mode === 'light');
      context.putImageData(frame, 0, 0);
    }
    return true;
  } catch {
    // Offline chunk misses and restricted canvas implementations still
    // have the browser's high-quality scaler. Redraw the entire output.
    resizer = undefined;
    return false;
  }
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
  let exact;
  try {
    if (filter === 'jpeg') {
      const jpeg = wrapped ? await inflateBounded(bytes, Math.min(64 * 1024 * 1024, bytes.length + width * height * channels), false) : bytes;
      if (channels === 1 && !resized) return null;
      const raster = pdfJpegSource(jpeg, channels, width, height);
      if (!raster) return null;
      // The PDF image dictionary supplies the device color space and geometry.
      const options = { colorSpaceConversion: 'none' };
      if (large) Object.assign(options, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      bitmap = await createImageBitmap(raster, options);
      if (bitmap.width !== (large ? w : width) || bitmap.height !== (large ? h : height)) return null;
    } else {
      const decoded = await readRaster(bytes, width, height, channels, predictor, filter === 'flate');
      if (!resized && !image.masked && !image.interpolated) {
        const compact = await compactRaster(decoded, width, height, channels);
        if (compact) exact = { ...compact, filter: 'raw-flate', width, height, resized, lossy: false };
      }
      if (!photographic && !resized) {
        const packed = await deflate(filteredRaster(decoded, width, height, channels));
        if (exact && encodedSize(exact) < packed.length) return exact;
        return { bytes: packed, width, height, filter: 'flate', resized, lossy: false };
      }
      source = rasterCanvas(decoded, width, height, channels);
    }
    signal?.throwIfAborted();
    canvas = compressionCanvas(w, h);
    const context = canvas.getContext('2d', { alpha: false });
    // A full-size JPEG canvas temporarily costs another four bytes per
    // pixel. Keep the existing low-memory path for oversized pages.
    const pixelBudget = globalThis.navigator?.deviceMemory <= 4 ? 5_000_000 : 10_000_000;
    let profile, mode, filtered = false;
    // The fallback for browsers with no worker canvas must not do the
    // more expensive filter on the UI thread.
    if (typeof WorkerGlobalScope !== 'undefined' && resized && !settings.nativeScale &&
        !large && width * height <= pixelBudget && Math.min(w, h) >= 32) {
      profile = sampleDetails(bitmap ?? source, compressionCanvas);
      if (profile?.scan && bitmap) {
        // Avoid the ImageBitmap orientation workaround in canvas workers.
        try {
          source = compressionCanvas(width, height);
          source.getContext('2d', { alpha: false, willReadFrequently: true }).drawImage(bitmap, 0, 0);
          bitmap.close();
          bitmap = null;
        } catch { /* Retain the decoded bitmap for native scaling. */ }
      }
      if (profile?.scan && !bitmap) {
        // Bound the additional RGBA and luminance buffers to 15 MiB.
        if (profile.faint && !settings.skipInkBoost) {
          mode = profile.fadedInk && w * h <= 3_145_728 ? (settings.lightInkBoost ? 'light' : 'ink') : 'unsharp';
        }
        filtered = await resizeDetails(source, canvas, mode, profile.paper, signal);
      }
      signal?.throwIfAborted();
    }
    if (!filtered) {
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap ?? source, 0, 0, w, h);
    }
    let output, packed;
    // Diagrams can still benefit from a palette after resizing. Compare
    // actual sizes including the palette before picking another lossy step.
    const checkFlat = resized && filter !== 'jpeg' && !image.interpolated && profile?.scan && w * h <= 2_600_000;
    const pixels = !photographic || checkFlat ? unpackCanvas(context, w, h, channels) : null;
    const compact = checkFlat ? await compactRaster(pixels, w, h, channels) : null;
    if (!photographic) {
      packed = await deflate(filteredRaster(pixels, w, h, channels));
    } else {
      const quality = settings.quality / 100;
      output = typeof canvas.convertToBlob === 'function'
        ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
        : await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      signal?.throwIfAborted();
      if (output?.type !== 'image/jpeg') return null;
      if (exact && encodedSize(exact) <= output.size) return exact;
      if (!large && !settings.nativeScale) {
        const candidate = await compareJpeg(canvas, output, settings.quality, profile, bitmap ?? source, signal);
        if (candidate !== output) {
          const encoded = new Uint8Array(await candidate.arrayBuffer());
          if (jpegGeometry(encoded, 3, w, h, true)) {
            output = candidate;
            packed = encoded;
          }
        }
        signal?.throwIfAborted();
      }
      packed ??= new Uint8Array(await output.arrayBuffer());
    }
    const result = { bytes: packed, width: w, height: h, filter: photographic ? 'jpeg' : 'flate', resized, lossy: photographic || resized };
    if (compact && encodedSize(compact) <= packed.length) {
      Object.assign(result, compact, { filter: 'raw-flate' });
      output = null;
    }
    if (filtered) result.sharpened = true;
    if (filtered && mode) result.inkBoost = true;
    if (filtered && mode === 'ink') result.inkRecovery = true;
    // Large JPEGs were decoded directly to thumbnails. Never allocate a
    // full-resolution bitmap just for the optional detail estimate.
    if (!large && result.lossy && reducesImageSize(result, bytes.length)) {
      signal?.throwIfAborted();
      const loss = await measureDetailLoss(bitmap ?? source, canvas, output, compressionCanvas, profile);
      signal?.throwIfAborted();
      if (loss) result.detailLoss = loss;
    }
    return result;
  } finally {
    bitmap?.close();
    if (source) source.width = source.height = 0;
    if (canvas) canvas.width = canvas.height = 0;
  }
}
