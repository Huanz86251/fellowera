export async function inflateBounded(bytes, limit, exact = true, signal) {
  signal?.throwIfAborted();
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const cancel = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  const output = exact ? new Uint8Array(limit) : null;
  const chunks = [];
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (offset + value.length > limit) throw new Error('Image stream exceeds its decoded size.');
      if (output) output.set(value, offset);
      else chunks.push(value);
      offset += value.length;
    }
    if (!output) return new Uint8Array(await new Blob(chunks).arrayBuffer());
    if (offset !== limit) throw new Error('Image stream does not match its dimensions.');
    return output;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
  }
}

function paeth(left, above, corner) {
  const estimate = left + above - corner;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - above);
  const c = Math.abs(estimate - corner);
  if (a <= b && a <= c) return left;
  return b <= c ? above : corner;
}

export async function readRaster(bytes, width, height, channels, predictor, flate, signal) {
  signal?.throwIfAborted();
  const stride = width * channels;
  const png = predictor >= 10;
  const length = (stride + (png ? 1 : 0)) * height;
  const raw = flate ? await inflateBounded(bytes, length, true, signal) : bytes;
  if (raw.length !== length) throw new Error('Image stream does not match its dimensions.');
  if (predictor <= 1) return raw;
  if (predictor === 2) {
    for (let offset = 0; offset < raw.length; offset += stride) {
      for (let column = channels; column < stride; column++) raw[offset + column] += raw[offset + column - channels];
    }
    return raw;
  }
  const pixels = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const start = row * (stride + 1);
    const filter = raw[start];
    if (filter > 4) throw new Error('Unknown PNG image row filter.');
    for (let col = 0; col < stride; col++) {
      const offset = row * stride + col;
      const left = col >= channels ? pixels[offset - channels] : 0;
      const above = row ? pixels[offset - stride] : 0;
      const corner = row && col >= channels ? pixels[offset - stride - channels] : 0;
      const previous = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? above :
        filter === 3 ? (left + above) >>> 1 : paeth(left, above, corner);
      pixels[offset] = raw[start + 1 + col] + previous;
    }
  }
  return pixels;
}
