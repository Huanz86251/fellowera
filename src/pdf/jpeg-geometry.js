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
