import { readExifOrientation } from '../shared/image-exif.js';
import { openPhotoBitmap, photoDeclaredSize, webpChunkSize } from '../pdf/edit/photo-input.js';
import { normalizeDigits } from '../shared/locale-number.js';

export const imageConversionFormats = Object.freeze({ png: { mime: 'image/png', extension: 'png', label: 'PNG' },
  jpeg: { mime: 'image/jpeg', extension: 'jpg', label: 'JPEG' }, webp: { mime: 'image/webp', extension: 'webp', label: 'WebP' } });
export const imageConversionAccept = 'image/png,image/jpeg,image/webp,.png,.jpeg,.jpg,.webp';
export const imageConversionLimits = Object.freeze({ bytes: 16 * 1024 ** 2, side: 4096, pixels: 12_500_000 });
export const imageConversionQuality = Object.freeze({ initial: 86, max: 100 });

export function imageConversionSetting(value, max, formatNumber) {
  const text = normalizeDigits(String(value ?? '')).trim();
  if (!text) return undefined;
  const integer = Number(text.replace(/\D/gu, ''));
  if (integer < 1 || integer > max) return NaN;
  // Accept grouping exactly as shown in the local hint, without guessing decimal separators.
  if (!/^\d+$/u.test(text) && (!formatNumber || normalizeDigits(formatNumber(integer)) !== text)) return NaN;
  return integer;
}

const read = async (file, start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer());
const tag = (bytes, offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

function issue(code) {
  throw Object.assign(new Error(code), { issue: { code } });
}

function imageFormat(bytes) {
  if (pngSignature.every((byte, index) => bytes[index] === byte)) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if (tag(bytes, 0) === 'RIFF' && tag(bytes, 8) === 'WEBP') return 'webp';
  return null;
}

function checkDimensions(size) {
  if (!Number.isSafeInteger(size?.width) || !Number.isSafeInteger(size?.height) || size.width < 1 || size.height < 1) issue('input');
  const { width, height } = size;
  if (Math.max(width, height) > imageConversionLimits.side || width * height > imageConversionLimits.pixels) issue('dimensions');
}

const sameSize = (a, b) => a.width === b.width && a.height === b.height;

async function checkExifOrientation(metadata) {
  const orientation = await readExifOrientation(metadata);
  if (!orientation) issue('input');
  if (orientation.value < 1 || orientation.value > 8) issue('orientation');
  return orientation.value;
}

async function inspectPng(file) {
  let at = 8;
  let imageData = false;
  let orientation;
  for (let chunks = 0; chunks < 4096 && at + 12 <= file.size; chunks++) {
    const bytes = await read(file, at, at + 8);
    const length = view(bytes).getUint32(0);
    const type = tag(bytes, 4);
    const next = at + 12 + length;
    if (next > file.size || at === 8 && (type !== 'IHDR' || length !== 13)) issue('input');
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') issue('animation');
    if (type === 'IDAT') imageData = true;
    if (type === 'eXIf') {
      if (orientation !== undefined) issue('input');
      orientation = await checkExifOrientation(file.slice(at + 8, next - 4));
    }
    if (type === 'IEND') {
      if (imageData && length === 0) return orientation;
      break;
    }
    at = next;
  }
  issue('input');
}

async function inspectWebp(file, prefix, declared) {
  if (view(prefix).getUint32(4, true) + 8 !== file.size) issue('input');
  let at = 12;
  let frame;
  let advertisesExif = false;
  let orientation;
  for (let chunks = 0; chunks < 64 && at + 8 <= file.size; chunks++) {
    const bytes = await read(file, at, at + 18);
    const type = tag(bytes, 0);
    const length = view(bytes).getUint32(4, true);
    const next = at + 8 + length + length % 2;
    if (next > file.size) issue('input');
    if (type === 'ANIM' || type === 'ANMF') issue('animation');
    if (type === 'VP8X') {
      if (at !== 12 || length !== 10) issue('input');
      if (bytes[8] & 2) issue('animation');
      advertisesExif = Boolean(bytes[8] & 8);
    }
    if (type === 'EXIF') {
      if (!advertisesExif || orientation !== undefined) issue('input');
      orientation = await checkExifOrientation(file.slice(at + 8, at + 8 + length));
    }
    if (type === 'VP8 ' || type === 'VP8L') {
      if (frame) issue('input');
      frame = webpChunkSize(type, bytes.subarray(8), length);
      checkDimensions(frame);
    }
    at = next;
  }
  if (!frame || at !== file.size || !sameSize(frame, declared)) issue('input');
  if (advertisesExif && orientation === undefined) issue('input');
  return orientation;
}

export async function inspectConversionSource(file) {
  if (file.size > imageConversionLimits.bytes) issue('bytes');
  const prefix = await read(file, 0, 12);
  const format = imageFormat(prefix);
  if (!format) issue('format');
  const declared = await photoDeclaredSize(file);
  checkDimensions(declared);
  let orientation;
  if (format === 'png') orientation = await inspectPng(file);
  if (format === 'webp') orientation = await inspectWebp(file, prefix, declared);
  // openPhotoBitmap applies the transform once. Compare its result with the displayed dimensions.
  if (orientation >= 5) return { format, width: declared.height, height: declared.width };
  return { format, ...declared };
}

export async function convertImage(file, format, update, settings = {}) {
  if (!Object.hasOwn(imageConversionFormats, format)) issue('format');
  const maxEdge = imageConversionSetting(settings.maxEdge, imageConversionLimits.side);
  const quality = (format === 'png' ? undefined : imageConversionSetting(settings.quality, imageConversionQuality.max)) ?? imageConversionQuality.initial;
  if (Number.isNaN(maxEdge) || Number.isNaN(quality)) issue('settings');
  const source = await inspectConversionSource(file);
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') issue('runtime');
  update('decoding');
  let bitmap;
  try { bitmap = await openPhotoBitmap(file); }
  catch { issue('input'); }
  let canvas;
  try {
    checkDimensions(bitmap);
    if (!sameSize(bitmap, source) && (source.format !== 'jpeg' || bitmap.width !== source.height || bitmap.height !== source.width)) issue('resized');
    const scale = maxEdge === undefined ? 1 : Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) issue('runtime');
    if (format === 'jpeg') {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
    }
    if (scale < 1) context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    bitmap = null;
    update('encoding');
    const { mime } = imageConversionFormats[format];
    let blob;
    try { blob = await canvas.convertToBlob({ type: mime, quality: quality / 100 }); }
    catch { issue('encoder'); }
    if (blob?.type !== mime || imageFormat(await read(blob, 0, 12)) !== format) issue('encoder');
    return { blob, width, height };
  } finally {
    bitmap?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
}
