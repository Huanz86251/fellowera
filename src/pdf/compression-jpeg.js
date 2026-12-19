const tile = 32;
const side = 256;
const stride = side * 4;

// Use identical unscaled sample regions to compare actual JPEG decodes with
// the target raster. Tiling avoids a second full-frame array for each codec.
function sample(context, image, marks) {
  let index = 0;
  for (let y = 0; y < side; y += tile) {
    for (let x = 0; x < side; x += tile) {
      // Interleave ink locations with an even grid for sparse forms.
      const mark = (x + y) % (2 * tile) === 0 ? marks?.[index++] : null;
      const left = mark?.left ?? Math.round((x + tile / 2) * image.width / side - tile / 2);
      const top = mark?.top ?? Math.round((y + tile / 2) * image.height / side - tile / 2);
      context.drawImage(image, left, top, tile, tile, x, y, tile, tile);
    }
  }
  return context.getImageData(0, 0, side, side).data;
}

export function jpegError(reference, decoded) {
  let color = 0, edges = 0;
  for (let i = 0; i < reference.length; i += 4) {
    // Give extra weight to changes across edges. Include all three channels
    // so faint colored ink still counts even at equal luminance.
    const x = (i / 4) % tile, y = Math.floor(i / stride) % tile;
    for (let j = i; j < i + 3; j++) {
      const delta = reference[j] - decoded[j];
      color += delta * delta;
      if (x) edges += (delta - (reference[j - 4] - decoded[j - 4])) ** 2;
      if (y) edges += (delta - (reference[j - stride] - decoded[j - stride])) ** 2;
    }
  }
  return { color, edges };
}

async function decodedError(blob, canvas, context, reference, marks) {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'none', colorSpaceConversion: 'none' });
  try {
    if (bitmap.width !== canvas.width || bitmap.height !== canvas.height) throw new Error('Unexpected JPEG geometry');
    return jpegError(reference, sample(context, bitmap, marks));
  } finally {
    bitmap.close();
  }
}

export async function compareJpeg(canvas, native, quality, profile, original, signal) {
  // Cap the transient RGBA buffer and two sequential bitmap decodes. Keep
  // the native path on constrained devices, tiny icons and very large pages.
  const pixels = canvas.width * canvas.height;
  if (typeof WorkerGlobalScope === 'undefined' || quality < 50 || Math.min(canvas.width, canvas.height) < 256 ||
      pixels > (globalThis.navigator?.deviceMemory <= 4 ? 1_500_000 : 2_600_000)) return native;
  let scratch;
  try {
    const { encode } = await import('@winrisef/jpegli-wasm');
    if (signal?.aborted) return native;
    const distance = (.1 + (100 - quality) * .09) * (profile?.scan ? 1.1 : 1);
    const frame = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const options = { distance, progressive: false, adaptiveQuantization: false,
      chromaSubsampling: profile?.coloredMarks ? '444' : '420' };
    const alternative = await encode(frame, options);
    if (signal?.aborted || alternative.byteLength > native.size) return native;
    const blob = new Blob([alternative], { type: 'image/jpeg' });
    scratch = new OffscreenCanvas(side, side);
    const context = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
    const position = (center, from, to) => Math.min(to - tile, Math.max(0, Math.round(center * to / from - tile / 2)));
    const marks = profile?.scan ? profile.tiles.map(({ left, top }) => ({
      left: position(left + profile.tileWidth / 2, original.width, canvas.width),
      top: position(top + profile.tileHeight / 2, original.height, canvas.height),
    })) : null;
    const reference = sample(context, canvas, marks);
    const baseline = await decodedError(native, canvas, context, reference, marks);
    const candidate = await decodedError(blob, canvas, context, reference, marks);
    if (candidate.color < baseline.color && candidate.edges <= baseline.edges) return blob;
  } catch {
    // Optional SIMD, Wasm or local assets may be unavailable offline.
  } finally {
    if (scratch) scratch.width = scratch.height = 0;
  }
  return native;
}
