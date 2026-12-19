// Flat backgrounds and repeated ink colors often compress better as raw
// samples than as row differences. Skip a full pass on noisy photos. This
// sample only selects an encoder. Every pixel still participates in encoding.
const maxPixels = 10_000_000;
const sampleLimit = 4096;

function mostlyFlat(pixels, count, channels) {
  if (count <= sampleLimit) return true;
  let repeated = 0;
  const step = (count - 1) / sampleLimit;
  for (let i = 0; i < sampleLimit; i++) {
    const offset = Math.floor((i + .5) * step) * channels;
    if (pixels[offset] === pixels[offset + channels] && (channels === 1 ||
      (pixels[offset + 1] === pixels[offset + 4] && pixels[offset + 2] === pixels[offset + 5]))) repeated++;
  }
  return repeated >= sampleLimit * .75;
}

async function deflate(pixels) {
  const stream = new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// PDF row padding starts over on each scanline. The output cursor never
// overtakes the input cursor, so reuse the one-byte index buffer.
function packBits(indices, width) {
  let out = 0;
  for (let row = 0; row < indices.length; row += width) {
    let value = 0;
    for (let x = 0; x < width; x++) {
      value |= indices[row + x] << (7 - (x & 7));
      if ((x & 7) === 7 || x + 1 === width) {
        indices[out++] = value;
        value = 0;
      }
    }
  }
  return indices.subarray(0, out);
}

// Input is a decoded, unmasked 8-bit raster. Preserve the original color
// space even for neutral RGB. A single colored pixel must survive unchanged.
export async function compactRaster(pixels, width, height, channels) {
  const count = width * height;
  if (!(pixels instanceof Uint8Array) || (channels !== 1 && channels !== 3) ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      count > maxPixels || pixels.length !== count * channels || !mostlyFlat(pixels, count, channels)) return null;
  if (channels === 1) return { bytes: await deflate(pixels) };

  const indices = new Uint8Array(count);
  const colors = new Map();
  const palette = new Uint8Array(256 * 3);
  let previous = -1, index = 0;
  for (let pos = 0, offset = 0; pos < count; pos++, offset += 3) {
    const rgb = (pixels[offset] << 16) | (pixels[offset + 1] << 8) | pixels[offset + 2];
    if (rgb !== previous) {
      index = colors.get(rgb);
      if (index === undefined) {
        if (colors.size === 256) return { bytes: await deflate(pixels) };
        index = colors.size;
        colors.set(rgb, index);
        palette[index * 3] = pixels[offset];
        palette[index * 3 + 1] = pixels[offset + 1];
        palette[index * 3 + 2] = pixels[offset + 2];
      }
      previous = rgb;
    }
    indices[pos] = index;
  }
  const bits = colors.size <= 2 ? 1 : 8;
  const bytes = await deflate(bits === 1 ? packBits(indices, width) : indices);
  return { bytes, palette: palette.subarray(0, colors.size * 3), bits };
}
