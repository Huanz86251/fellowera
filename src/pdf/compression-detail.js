// Use a bounded overview to locate sparse marks between grid centres, then
// compare the same source-resolution tiles before and after compression.
function locateTiles(context, image, tileWidth, tileHeight) {
  const { width, height } = context.canvas;
  context.imageSmoothingEnabled = false;
  // A slight skew keeps a one-pixel rule from falling between every
  // sample row or column, without constructing full-frame mipmaps.
  const skew = .08;
  const sx = skew * width / height, sy = skew * height / width;
  context.setTransform(1, sy, sx, 1, 0, 0);
  context.drawImage(image, 0, 0, width / (1 + skew), height / (1 + skew));
  context.resetTransform();
  const { data } = context.getImageData(0, 0, width, height);
  const levels = luma(data);
  const counts = new Uint32Array(256);
  // Invert only the overview transform. The tiles themselves use untouched
  // image pixels, excluding the four empty corners of the skewed overview.
  const sourceX = (i, j) => (i + .5 - (j + .5) * sx) / (1 - skew);
  const sourceY = (i, j) => (j + .5 - (i + .5) * sy) / (1 - skew);
  let paper = 0, size = 0;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const x = sourceX(i, j), y = sourceY(i, j);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const value = levels[j * width + i];
      if (++counts[value] > counts[paper]) paper = value;
      size++;
    }
  }
  let background = 0;
  for (let k = Math.max(0, paper - 14); k <= Math.min(255, paper + 14); k++) background += counts[k];
  const tiles = [];
  for (let y = 0; y < height; y += tileHeight) {
    for (let x = 0; x < width; x += tileWidth) {
      let cx = x + tileWidth / 2, cy = y + tileHeight / 2, best = 15;
      // Prefer a mark against the page background over a solid block.
      for (let j = y + 1; j < y + tileHeight - 1; j++) {
        for (let i = x + 1; i < x + tileWidth - 1; i++) {
          const k = j * width + i;
          const contrast = Math.abs(levels[k] - paper);
          if (contrast <= best) continue;
          if (Math.min(Math.abs(levels[k - 1] - paper), Math.abs(levels[k + 1] - paper),
            Math.abs(levels[k - width] - paper), Math.abs(levels[k + width] - paper)) > 12) continue;
          const tx = sourceX(i, j), ty = sourceY(i, j);
          if (tx < 0 || ty < 0 || tx >= width || ty >= height) continue;
          cx = tx;
          cy = ty;
          best = contrast;
        }
      }
      const left = Math.min(image.width - tileWidth, Math.max(0, Math.round(cx * image.width / width - tileWidth / 2)));
      const top = Math.min(image.height - tileHeight, Math.max(0, Math.round(cy * image.height / height - tileHeight / 2)));
      tiles.push({ left, top });
    }
  }
  return { tiles, paper, uniform: background >= .55 * size };
}

function sampleTiles(context, image, original, tileWidth, tileHeight, tiles) {
  const { width, height } = context.canvas;
  const sx = image.width / original.width, sy = image.height / original.height;
  context.imageSmoothingEnabled = false;
  let index = 0;
  for (let y = 0; y < height; y += tileHeight) {
    for (let x = 0; x < width; x += tileWidth) {
      const { left, top } = tiles[index++];
      context.drawImage(image, left * sx, top * sy, tileWidth * sx, tileHeight * sy, x, y, tileWidth, tileHeight);
    }
  }
  return context.getImageData(0, 0, width, height).data;
}

function luma(data) {
  const levels = new Uint8Array(data.length / 4);
  for (let i = 0, j = 0; i < levels.length; i++, j += 4) {
    levels[i] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
  }
  return levels;
}

function contrast(pixels, center, step) {
  return (pixels[center - step] + pixels[center + step]) / 2 - pixels[center];
}

// A narrow stroke has similar background on both sides and persists along
// its length. Ignore single speckles, broad boundaries and smooth gradients.
function stroke(pixels, i, across, along, paper) {
  const strength = contrast(pixels, i, across);
  const faint = Math.abs(strength) < 36;
  if (Math.abs(strength) < 18 || Math.abs(pixels[i - across] - pixels[i + across]) > (faint ? 10 : 26)) return 0;
  // Edges in an inset portrait rarely have the paper colour on both sides.
  if (Math.abs(pixels[i] + strength - paper) > 24) return 0;
  // Follow slanted lines as well as horizontal and vertical ones. A
  // similar contrast alone is common in photographic grain, so compare
  // the intensity of both the stroke and its two flanks across three rows.
  const flank = faint ? 9 : 22;
  const tolerance = Math.max(faint ? 6 : 14, Math.min(32, Math.abs(strength) * .3));
  for (let slope = -1; slope <= 1; slope++) {
    const step = along + slope * across / 2;
    if (Math.abs(pixels[i - step] - pixels[i]) <= tolerance && Math.abs(pixels[i + step] - pixels[i]) <= tolerance &&
      Math.abs(pixels[i - step - across] - pixels[i - across]) <= flank && Math.abs(pixels[i - step + across] - pixels[i + across]) <= flank &&
      Math.abs(pixels[i + step - across] - pixels[i - across]) <= flank && Math.abs(pixels[i + step + across] - pixels[i + across]) <= flank) return strength;
  }
  return 0;
}

function findStrokes(pixels, width, height, tileWidth, tileHeight, paper) {
  // Score each region separately. Dense rules at the top of a sheet should
  // neither use up the sample budget nor conceal faded marks farther down.
  const regions = [];
  for (let top = 0; top < height; top += tileHeight) {
    for (let left = 0; left < width; left += tileWidth) {
      // Blank margins around a photo must not turn its texture into type.
      let background = 0;
      for (let y = top; y < top + tileHeight; y++) {
        for (let x = left; x < left + tileWidth; x++) {
          if (Math.abs(pixels[y * width + x] - paper) <= 14) background++;
        }
      }
      if (background < .45 * tileWidth * tileHeight) continue;
      const samples = [];
      for (let y = top + 3; y < top + tileHeight - 3 && samples.length < 96; y++) {
        for (let x = left + 3; x < left + tileWidth - 3 && samples.length < 96; x++) {
          const i = y * width + x;
          const vertical = stroke(pixels, i, 2, width, paper);
          const strength = vertical || stroke(pixels, i, 2 * width, 1, paper);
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
    if (drop >= (Math.abs(strength) < 36 ? 10 : 18) && drop >= Math.abs(strength) * .30) {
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
    const { tiles, paper, uniform } = locateTiles(context, original, tileWidth, tileHeight);
    const data = uniform && sampleTiles(context, original, original, tileWidth, tileHeight, tiles);
    const regions = uniform ? findStrokes(luma(data), width, height, tileWidth, tileHeight, paper) : [];
    const scan = regions.length > 0 && paper >= 190;
    let colored = 0, weak = 0, faded = 0, total = 0;
    for (const region of regions) {
      for (const { i, strength } of region) {
        const j = i * 4;
        const r = data[j], g = data[j + 1], b = data[j + 2];
        if (Math.max(r, g, b) - Math.min(r, g, b) >= 42) colored++;
        if (Math.abs(strength) <= 60) weak++;
        if (strength > 0 && strength <= 40) faded++;
        total++;
      }
    }
    return { width, height, tileWidth, tileHeight, tiles, regions, scan, paper,
      coloredMarks: scan && colored >= 6, faint: scan && weak >= total * .55,
      fadedInk: scan && faded >= total * .6 };
  } catch {
    return null;
  } finally {
    if (scratch) scratch.width = scratch.height = 0;
  }
}

// Very pale ink can disappear during JPEG quantization. Increase only the
// dark side of a local edge. A symmetric unsharp mask can brighten the gaps
// between strokes and introduce halos around small dots and vowel marks.
export function strengthenInk(frame, paper, scale, light = false) {
  const { data, width, height } = frame;
  const levels = luma(data);
  const reduced = scale < .7;
  // For a tight size limit retain the weakest edges at lower gain.
  const gain = light ? .8 : reduced ? 2 : 1.5;
  const threshold = light ? 3 : 4;
  const ceiling = reduced ? 36 : 32;
  const step = 2 * width;
  for (let y = 2; y < height - 2; y++) {
    for (let i = y * width + 2; i < (y + 1) * width - 2; i++) {
      const value = levels[i];
      const density = paper - value;
      if (density <= 4 || density >= 96) continue;
      const j = i * 4;
      const r = data[j], g = data[j + 1], b = data[j + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 12) continue;
      // Read the original neighbourhood throughout the pass. Flat fills,
      // paper grain and edges inside darker pictures get no added contrast.
      const background = Math.max(levels[i - 2], levels[i + 2], levels[i - step], levels[i + step]);
      if (background < paper - 12) continue;
      const edge = Math.min(paper, background) - value;
      if (edge <= threshold) continue;
      const extra = Math.min((edge - threshold) * gain, ceiling, (96 - density) * .75);
      data[j] -= extra;
      data[j + 1] -= extra;
      data[j + 2] -= extra;
    }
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
    const sample = image => luma(sampleTiles(context, image, original, tileWidth, tileHeight, profile.tiles));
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
