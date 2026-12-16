export function rasterGray(rgba, width, height) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, offset = 0; i < gray.length; i++, offset += 4) {
    const value = (rgba[offset] * 54 + rgba[offset + 1] * 183 + rgba[offset + 2] * 19) >> 8;
    gray[i] = 255 - ((255 - value) * rgba[offset + 3] >> 8);
  }
  return gray;
}

export function inkMask(gray, width, height) {
  const ink = new Uint8Array(gray.length);
  const histogram = new Uint16Array(16);
  const tile = 64;
  for (let y = 0; y < height; y += tile) for (let x = 0; x < width; x += tile) {
    const bottom = Math.min(height, y + tile);
    const right = Math.min(width, x + tile);
    histogram.fill(0);
    for (let row = y; row < bottom; row++) for (let column = x; column < right; column++) histogram[gray[row * width + column] >> 4]++;
    let shade = 15;
    let count = 0;
    const tail = (bottom - y) * (right - x) * .25;
    while (shade > 0 && (count += histogram[shade]) < tail) shade--;
    const threshold = Math.min(224, shade * 16 - 16);
    for (let row = y; row < bottom; row++) for (let column = x; column < right; column++) {
      const i = row * width + column;
      ink[i] = gray[i] < threshold ? 1 : 0;
    }
  }
  return ink;
}

function traceStrokes(ink, width, height, scale, vertical, minimumLength = 0) {
  const length = vertical ? height : width;
  const count = vertical ? width : height;
  const step = vertical ? width : 1;
  const stride = vertical ? 1 : width;
  const minimum = Math.max(6, Math.round(scale * 6), minimumLength);
  const gutter = Math.max(1, Math.round(scale * .75));
  const tolerance = Math.max(2, Math.round(scale * 1.3));
  const strokes = [];
  let previous = [];
  for (let axis = 0; axis < count; axis++) {
    const row = [];
    let start = -1;
    let end = -1;
    let dark = 0;
    for (let t = 0; t <= length; t++) {
      if (t < length && ink[axis * stride + t * step]) {
        if (start < 0) start = t;
        end = t;
        dark++;
        continue;
      }
      if (start < 0 || t < length && t - end <= gutter) continue;
      if (end - start + 1 >= minimum && dark >= (end - start + 1) * .8) {
        const adjacent = previous.find((stroke) => Math.abs(stroke.start - start) <= tolerance && Math.abs(stroke.end - end) <= tolerance);
        if (adjacent) {
          adjacent.last = axis;
          row.push(adjacent);
        } else {
          const stroke = { start, end, first: axis, last: axis };
          strokes.push(stroke);
          row.push(stroke);
        }
      }
      start = end = -1;
      dark = 0;
    }
    previous = row;
  }
  return strokes.filter(({ first, last }) => last - first <= Math.max(2, scale * 2.25))
    .map(({ first, last, start, end }) => ({ at: (first + last) * .5, start, end, thickness: last - first + 1 }));
}

function shadedHorizontalRules(gray, width, height, scale, measured) {
  const radius = Math.max(2, Math.ceil(scale * 1.25));
  const around = radius * width;
  const contrast = new Uint8Array(gray.length);
  // A rule touching a shaded header can disappear into a wide ink band. A
  // thin dark core is darker than the paper or shading on both sides.
  for (let i = around; i < gray.length - around; i++) {
    const darkerSide = Math.min(gray[i - around], gray[i + around]);
    if (darkerSide < 224 && gray[i] + 18 <= darkerSide) contrast[i] = 1;
  }
  const minimum = Math.max(14 * scale, width * .06);
  const longest = (strokes) => strokes.filter(({ end, start }) => end - start >= minimum)
    .sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 512);
  const knownStrokes = longest(measured);
  return longest(traceStrokes(contrast, width, height, scale, false, minimum)).filter((edge) => !knownStrokes.some((known) =>
    Math.abs(known.at - edge.at) <= radius && known.start <= edge.start + radius && known.end >= edge.end - radius));
}

export function rasterLines(rgba, width, height, scale, { shadedRules = false } = {}) {
  const gray = rasterGray(rgba, width, height);
  const ink = inkMask(gray, width, height);
  const horizontal = traceStrokes(ink, width, height, scale, false);
  const vertical = traceStrokes(ink, width, height, scale, true);
  if (shadedRules) horizontal.push(...shadedHorizontalRules(gray, width, height, scale, horizontal));
  return { gray, ink, horizontal, vertical };
}
