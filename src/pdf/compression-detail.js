// Compare the same small regions at source-pixel scale. Reading at most 320²
// pixels per side keeps the cost independent of a scan's full resolution.
function sampleLuma(context, image, original, tileWidth, tileHeight) {
  const { width, height } = context.canvas;
  const sx = image.width / original.width, sy = image.height / original.height;
  context.imageSmoothingEnabled = false;
  for (let y = 0; y < height; y += tileHeight) {
    const top = Math.round((y + tileHeight / 2) * original.height / height - tileHeight / 2);
    for (let x = 0; x < width; x += tileWidth) {
      const left = Math.round((x + tileWidth / 2) * original.width / width - tileWidth / 2);
      context.drawImage(image, left * sx, top * sy, tileWidth * sx, tileHeight * sy, x, y, tileWidth, tileHeight);
    }
  }
  const { data } = context.getImageData(0, 0, width, height);
  const luma = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < luma.length; i++, j += 4) {
    luma[i] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
  }
  return luma;
}

function contrast(pixels, center, step) {
  return (pixels[center - step] + pixels[center + step]) / 2 - pixels[center];
}

// A narrow stroke has similar background on both sides and persists along
// its length. Ignore single speckles, broad boundaries and smooth gradients.
function stroke(pixels, i, across, along) {
  const strength = contrast(pixels, i, across);
  if (Math.abs(strength) < 36 || Math.abs(pixels[i - across] - pixels[i + across]) > 26) return 0;
  // Follow slanted lines as well as horizontal and vertical ones. A
  // similar contrast alone is common in photographic grain, so compare
  // the intensity of both the stroke and its two flanks across three rows.
  const tolerance = Math.max(14, Math.min(32, Math.abs(strength) * .3));
  for (let slope = -1; slope <= 1; slope++) {
    const step = along + slope * across / 2;
    if (Math.abs(pixels[i - step] - pixels[i]) <= tolerance && Math.abs(pixels[i + step] - pixels[i]) <= tolerance &&
      Math.abs(pixels[i - step - across] - pixels[i - across]) <= 22 && Math.abs(pixels[i - step + across] - pixels[i + across]) <= 22 &&
      Math.abs(pixels[i + step - across] - pixels[i - across]) <= 22 && Math.abs(pixels[i + step + across] - pixels[i + across]) <= 22) return strength;
  }
  return 0;
}

function findStrokes(pixels, width, height, tileWidth, tileHeight) {
  // Score each region separately. Dense rules at the top of a sheet should
  // neither use up the sample budget nor conceal faded marks farther down.
  const regions = [];
  for (let top = 0; top < height; top += tileHeight) {
    for (let left = 0; left < width; left += tileWidth) {
      const samples = [];
      for (let y = top + 3; y < top + tileHeight - 3 && samples.length < 96; y++) {
        for (let x = left + 3; x < left + tileWidth - 3 && samples.length < 96; x++) {
          const i = y * width + x;
          const vertical = stroke(pixels, i, 2, width);
          const strength = vertical || stroke(pixels, i, 2 * width, 1);
          if (strength) samples.push({ i, across: vertical ? 1 : width, strength });
        }
      }
      if (samples.length >= 6) regions.push(samples);
    }
  }
  return regions;
}

function strokeLoss(samples, pixels) {
  let faded = 0, loss = 0;
  for (const { i, across, strength } of samples) {
    // A resampler can displace a line by one pixel. Credit the strongest
    // matching contrast nearby, keeping bright and dark strokes distinct.
    const sign = Math.sign(strength);
    const kept = Math.max(0, sign * contrast(pixels, i, 2 * across),
      sign * contrast(pixels, i - across, 2 * across), sign * contrast(pixels, i + across, 2 * across));
    const drop = Math.abs(strength) - kept;
    if (drop >= 18 && drop >= Math.abs(strength) * .30) {
      faded++;
      loss += drop / Math.abs(strength);
    }
  }
  return faded >= 6 && faded >= samples.length * .15 ? loss / faded : 0;
}

export function sampleDetails(original, createCanvas) {
  const tileWidth = Math.min(64, original.width), tileHeight = Math.min(64, original.height);
  if (Math.min(tileWidth, tileHeight) < 8) return null;
  const width = tileWidth * Math.min(5, Math.floor(original.width / tileWidth));
  const height = tileHeight * Math.min(5, Math.floor(original.height / tileHeight));
  let scratch;
  try {
    scratch = createCanvas(width, height);
    const context = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
    const pixels = sampleLuma(context, original, original, tileWidth, tileHeight);
    const regions = findStrokes(pixels, width, height, tileWidth, tileHeight);
    // A light page containing fine marks benefits from the sharper kernel.
    // A textured photo can also contain edges, so require both signals.
    let paper = 0;
    for (const value of pixels) if (value >= 218) paper++;
    const scan = regions.length > 0 && paper >= .60 * pixels.length;
    return { width, height, tileWidth, tileHeight, regions, scan };
  } catch {
    return null;
  } finally {
    if (scratch) scratch.width = scratch.height = 0;
  }
}

export async function measureDetailLoss(original, resized, jpeg, createCanvas, profile) {
  // Limit optional JPEG readback to 12 MiB of decoded pixels.
  const readJpeg = jpeg && resized.width * resized.height <= 3_145_728 && typeof createImageBitmap === 'function';
  const sameSize = original.width === resized.width && original.height === resized.height;
  if (jpeg && sameSize && !readJpeg) return 0;
  if (profile === undefined) profile = sampleDetails(original, createCanvas);
  if (!profile?.regions.length) return 0;
  const { width, height, tileWidth, tileHeight, regions } = profile;
  let scratch, decoded;
  try {
    scratch = createCanvas(width, height);
    const context = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
    const sample = image => sampleLuma(context, image, original, tileWidth, tileHeight);
    const loss = pixels => Math.max(...regions.map(samples => strokeLoss(samples, pixels)));
    // Skip a second full decode when resampling itself has already
    // substantially reduced stroke contrast. Otherwise check JPEG artifacts.
    const measured = jpeg && sameSize ? 0 : loss(sample(resized));
    if (!readJpeg || measured >= .4) return measured;
    try { decoded = await createImageBitmap(jpeg, { imageOrientation: 'none', colorSpaceConversion: 'none' }); }
    catch { return measured; }
    return loss(sample(decoded));
  } catch {
    // A browser without pixel readback can still compress the image.
    return 0;
  } finally {
    decoded?.close?.();
    if (scratch) scratch.width = scratch.height = 0;
  }
}

export function imageDetailRisk(image, result, settings) {
  if (!result.lossy) return;
  const before = Math.max(image.width, image.height), after = Math.max(result.width, result.height);
  const quality = result.filter === 'jpeg' ? Math.round(settings.quality) : null;
  // Sparse marks may fall between sample tiles. Warn on severe reductions
  // even without a measurement, giving actual observed fading priority.
  const ratio = after / before;
  const severe = ratio <= .5 || quality !== null && (quality <= 50 || quality <= 65 && ratio <= .7);
  if (!result.detailLoss && !severe) return;
  const score = result.detailLoss ? 1 + result.detailLoss : 1 - ratio * ((quality ?? 100) / 100);
  return { score, detail: { before, after, quality } };
}
