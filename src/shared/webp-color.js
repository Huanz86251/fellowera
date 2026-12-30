import { isRgbProfile, rgbColor, validRgbProfileSize } from './rgb-color.js';

export async function webpColor(file, signal) {
  // RFC 9649 allows metadata before ICCP, but the profile must precede
  // image data. Keep animation and ambiguous layouts on the native path.
  const header = new DataView(await file.slice(0, 30).arrayBuffer());
  if (header.byteLength < 30 || header.getUint32(4, true) + 8 !== file.size ||
    header.getUint32(16, true) !== 10 || header.getUint8(20) & 2) return;
  let at = 30, profile, image = false;
  for (let count = 1; count < 64 && at + 8 <= file.size; count++) {
    signal?.throwIfAborted();
    const chunk = new DataView(await file.slice(at, at + 8).arrayBuffer());
    const type = String.fromCharCode(...new Uint8Array(chunk.buffer, 0, 4));
    const size = chunk.getUint32(4, true);
    const end = at + 8 + size + size % 2;
    if (type === 'ANIM' || type === 'ANMF' || type === 'VP8X') return;
    if (type === 'ALPH' && (!profile || image)) return;
    if (type === 'VP8 ' || type === 'VP8L') {
      if (!profile || image || !size) return;
      image = true;
    }
    if (type === 'ICCP') {
      if (profile || !validRgbProfileSize(size) || end + 8 > file.size) return;
      profile = { start: at, end, size };
    }
    at = end;
  }
  if (!image || at !== file.size) return;
  const { start, end, size } = profile;
  const bytes = new Uint8Array(await file.slice(start + 8, start + 8 + size).arrayBuffer());
  if (!isRgbProfile(bytes)) return;
  signal?.throwIfAborted();
  const correct = await rgbColor(bytes);
  if (!correct) return;
  // Suppress native profile handling only in the temporary decode input.
  // Otherwise a browser that already handles ICCP would convert twice.
  header.setUint32(4, file.size - (end - start) - 8, true);
  header.setUint8(20, header.getUint8(20) & ~32);
  return { correct, source: new Blob([header.buffer, file.slice(30, start), file.slice(end)], { type: 'image/webp' }) };
}
