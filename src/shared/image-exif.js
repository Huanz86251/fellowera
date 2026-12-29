import { webpColor } from './webp-color.js';

const tag = (view, offset = 0) => String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
const read = async (file, from, to) => new DataView(await file.slice(from, to).arrayBuffer());

// Accept both a bare TIFF directory and the optional Exif header. Read only
// IFD0, since a thumbnail can have its own, unrelated orientation.
export async function readExifOrientation(metadata) {
  const prefix = await read(metadata, 0, 14);
  if (prefix.byteLength < 8) return null;
  const start = tag(prefix) === 'Exif' && prefix.getUint16(4) === 0 ? 6 : 0;
  const little = prefix.getUint16(start) === 0x4949;
  if (prefix.byteLength < start + 8 || !little && prefix.getUint16(start) !== 0x4d4d) return null;
  const offset = start + prefix.getUint32(start + 4, little);
  if (prefix.getUint16(start + 2, little) !== 42 || offset < start + 8 || offset + 2 > metadata.size) return null;
  const count = (await read(metadata, offset, offset + 2)).getUint16(0, little);
  const length = count * 12;
  if (offset + 2 + length > metadata.size) return null;
  const fields = await read(metadata, offset + 2, offset + 2 + length);
  let orientation;
  for (let index = 0; index < length; index += 12) {
    if (fields.getUint16(index, little) !== 0x0112) continue;
    if (orientation || fields.getUint16(index + 2, little) !== 3 || fields.getUint32(index + 4, little) !== 1) return null;
    orientation = { value: fields.getUint16(index + 8, little), position: offset + 2 + index + 8, little };
  }
  return orientation ?? { value: 1 };
}

async function pngTransform(file, signal) {
  let at = 8;
  for (let chunks = 0; chunks < 4096 && at + 12 <= file.size; chunks++) {
    signal?.throwIfAborted();
    const chunk = await read(file, at, at + 8);
    const type = tag(chunk, 4);
    const next = at + chunk.getUint32(0) + 12;
    if (next > file.size || type === 'IEND') return;
    if (type === 'eXIf') {
      const orientation = await readExifOrientation(file.slice(at + 8, next - 4));
      if (!orientation || orientation.value < 2 || orientation.value > 8) return;
      // Some engines ignore eXIf. Omit this entire ancillary chunk, including
      // its CRC, in the temporary decode input and orient the result ourselves.
      const source = new Blob([file.slice(0, at), file.slice(next)], { type: 'image/png' });
      return { source, orientation: orientation.value };
    }
    at = next;
  }
}

export async function photoTransform(file, signal) {
  const header = await read(file, 0, 21);
  if (header.byteLength >= 16 && header.getUint32(0) === 0x89504e47 &&
    header.getUint32(4) === 0x0d0a1a0a && tag(header, 12) === 'IHDR') return pngTransform(file, signal);
  // Extended WebP advertises the ICC profile in bit 5 and EXIF in bit 3.
  if (header.byteLength < 21 || tag(header) !== 'RIFF' || tag(header, 8) !== 'WEBP' ||
    tag(header, 12) !== 'VP8X') return;
  const flags = header.getUint8(20);
  const color = flags & 32 ? await webpColor(file, signal) : undefined;
  signal?.throwIfAborted();
  if (!(flags & 8)) return color;
  const declared = color?.source.size ?? (header.getUint32(4, true) + 8);
  const exif = await webpOrientation(color?.source ?? file, declared, signal);
  return color && exif ? { ...color, ...exif } : exif ?? color;
}

async function webpOrientation(file, declared, signal) {
  const end = Math.min(file.size, declared);
  let at = 12;
  for (let chunks = 0; chunks < 64 && at + 8 <= end; chunks++) {
    signal?.throwIfAborted();
    const chunk = await read(file, at, at + 8);
    const length = chunk.getUint32(4, true);
    const next = at + 8 + length;
    if (next > end) return;
    if (tag(chunk) === 'EXIF') {
      const orientation = await readExifOrientation(file.slice(at + 8, next));
      if (!orientation || orientation.value < 2 || orientation.value > 8) return;
      // Some engines ignore WebP EXIF. Set the tag to 1 in the temporary
      // decode input. We then apply the transform once on every engine.
      const pos = at + 8 + orientation.position;
      const neutral = new Uint8Array(orientation.little ? [1, 0] : [0, 1]);
      const source = new Blob([file.slice(0, pos), neutral, file.slice(pos + 2)], { type: 'image/webp' });
      return { source, orientation: orientation.value };
    }
    at = next + length % 2;
  }
}

const transforms = {
  2: [-1, 0, 0, 1], 3: [-1, 0, 0, -1], 4: [1, 0, 0, -1],
  5: [0, 1, 1, 0], 6: [0, 1, -1, 0], 7: [0, -1, -1, 0], 8: [0, -1, 1, 0],
};

// The output canvas is already sized for the final orientation. Draw into
// it directly so a downscaled figure never needs a full-size intermediate.
export function drawOrientedImage(context, image, orientation, width, height) {
  if (!orientation) return context.drawImage(image, 0, 0, width, height);
  const [w, h] = orientation >= 5 ? [height, width] : [width, height];
  context.setTransform(...transforms[orientation], width / 2, height / 2);
  context.drawImage(image, -w / 2, -h / 2, w, h);
}
