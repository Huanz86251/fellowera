import { photoPaperBox, photoPdfLimits } from './photo-pdf-layout.js';

const mmToPt = 72 / 25.4;
export const photoOverlapChoices = Object.freeze([0, 3, 5, 10]);

// A reviewed break depends on the prepared image and paper geometry.
export function photoSplitKey(settings, options) {
  const custom = options.paper === 'custom' ? [options.width, options.height] : [];
  return JSON.stringify([settings, options.paper, options.orientation, options.margin, ...custom]);
}

export function photoSplitGeometry(source, options, overlapMm) {
  const { width, height, logicalWidth, logicalHeight } = source;
  if (![width, height].every((value) => Number.isInteger(value) && value > 0 && value <= 100_000)) {
    throw new Error('The photo dimensions are unavailable.');
  }
  if (options.paper === 'image') throw new Error('Choose a fixed paper size to split a photo across pages.');
  if (!photoOverlapChoices.includes(overlapMm)) throw new Error('Choose a supported page overlap.');
  const paper = photoPaperBox(logicalWidth, logicalHeight, options);
  const rowHeight = paper.availableWidth * (logicalHeight / logicalWidth) / height;
  const capacity = Math.floor(paper.availableHeight / rowHeight + 1e-8);
  const overlap = Math.round(overlapMm * mmToPt / rowHeight);
  if (capacity < 2 || overlap > capacity / 4) throw new Error('Use less overlap or taller paper to split this photo.');
  return { ...paper, height, rowHeight, capacity, overlap };
}

export function photoSplitRanges(geometry, cuts) {
  const { height, capacity, overlap } = geometry;
  if (!Array.isArray(cuts) || cuts.length >= photoPdfLimits.pagesPerPhoto) throw new Error('One photo can fill up to 60 pages. Choose taller paper or fit it on one page.');
  let previous = 0;
  return [...cuts, height].map((end, index) => {
    const start = index ? previous - overlap : 0;
    if (!Number.isInteger(end) || end <= previous || end > height || start < 0 || end - start > capacity || (!index && cuts.length && end <= overlap)) {
      throw new Error('The page breaks no longer fit. Review them again.');
    }
    previous = end;
    return { start, end };
  });
}

export function photoBandLayout(geometry, { start, end }) {
  const { pageWidth, pageHeight, rowHeight, availableWidth, margin, capacity, height } = geometry;
  if (![start, end].every(Number.isInteger) || start < 0 || end <= start || end > height || end - start > capacity) {
    throw new Error('The photo section does not fit its page. Review the page breaks.');
  }
  const bandHeight = (end - start) * rowHeight;
  return { pageWidth, pageHeight, x: margin, y: pageHeight - margin - bandHeight, width: availableWidth, height: bandHeight };
}

export function photoBreakBounds(geometry, cuts, index) {
  const previous = cuts[index - 1] ?? 0;
  const start = index ? previous - geometry.overlap : 0;
  const remaining = photoPdfLimits.pagesPerPhoto - index - 1;
  const earliest = geometry.height - remaining * (geometry.capacity - geometry.overlap);
  const halfPage = start + Math.floor(geometry.capacity / 2);
  return {
    min: Math.max(previous + 1, geometry.overlap + 1, Math.min(cuts[index], halfPage), earliest),
    max: Math.min(geometry.height - 1, start + geometry.capacity),
  };
}

export function movePhotoBreak(geometry, cuts, index, row, activity) {
  const { min, max } = photoBreakBounds(geometry, cuts, index);
  if (!Number.isInteger(row) || row < min || row > max) throw new Error('Choose a break within the paper bounds.');
  const next = cuts.slice();
  next[index] = row;
  const start = row - geometry.overlap;
  const following = next[index + 1] ?? geometry.height;
  if (following > row && following - start <= geometry.capacity) return next;
  return suggestPhotoBreaks(geometry, activity, next.slice(0, index + 1));
}

// Estimate quiet bands using local contrast. The background may be dark, light
// or transparent, so luminance alone does not distinguish text from a gap.
export function photoRowActivity(rgba, width, height) {
  const activity = new Uint8Array(height);
  const previous = new Uint8Array(width);
  const inset = Math.floor(width * .035);
  const limit = Math.max(1, Math.floor((width - inset * 2) * .013));
  for (let y = 0; y < height; y++) {
    let horizontal = 0, vertical = 0, left = 0;
    for (let x = inset; x < width - inset; x++) {
      const offset = (y * width + x) * 4;
      const luminance = (rgba[offset] * 54 + rgba[offset + 1] * 183 + rgba[offset + 2] * 19) >> 8;
      const value = 255 - Math.round((255 - luminance) * rgba[offset + 3] / 255);
      if (x > inset && Math.abs(value - left) >= 22) horizontal++;
      if (y && Math.abs(value - previous[x]) >= 18) vertical++;
      previous[x] = value;
      left = value;
    }
    activity[y] = horizontal >= limit || vertical >= limit ? 1 : 0;
  }
  return activity;
}

export function quietPhotoBreak(activity, row, height, clearance = 6) {
  if (!activity?.length) return false;
  const center = Math.round(row / height * activity.length);
  const radius = Math.max(1, Math.ceil(activity.length / height * clearance));
  if (center < radius || center + radius >= activity.length) return false;
  for (let y = center - radius; y <= center + radius; y++) if (activity[y]) return false;
  return true;
}

// Keep the physical overlap on both sheets and give every source row one text owner.
export function photoRecognitionRanges(ranges, activity) {
  const height = ranges.at(-1).end;
  let start = 0;
  return ranges.map((range, index) => {
    const next = ranges[index + 1];
    let end = range.end;
    if (next && next.start < end) {
      const low = Math.max(start + 1, next.start);
      const middle = Math.floor((low + end) / 2);
      let gap;
      for (let distance = 0; activity?.length && distance <= end - low; distance++) {
        const earlier = middle - distance, later = middle + distance;
        if (earlier >= low && quietPhotoBreak(activity, earlier, height)) { gap = earlier; break; }
        if (later <= end && quietPhotoBreak(activity, later, height)) { gap = later; break; }
      }
      end = gap ?? middle;
    }
    const owned = { start, end };
    start = end;
    return owned;
  });
}

export function suggestPhotoBreaks(geometry, activity, preceding = []) {
  const { height, capacity, overlap } = geometry;
  const limit = photoPdfLimits.pagesPerPhoto;
  const step = capacity - overlap;
  const cuts = preceding.slice();
  let start = cuts.length ? cuts.at(-1) - overlap : 0;
  if (height - start > capacity + (limit - cuts.length - 1) * step) throw new Error('One photo can fill up to 60 pages. Choose taller paper or fit it on one page.');
  while (height - start > capacity) {
    const edge = start + capacity;
    const sheetsRemaining = limit - cuts.length - 1;
    const minimum = Math.max(edge - Math.floor(capacity * .19), height - sheetsRemaining * step, (cuts.at(-1) ?? 0) + 1, overlap + 1);
    // Move an early candidate upward when the nominal split leaves a sliver.
    const remainder = height - edge;
    const preferred = remainder < capacity * .08 ? Math.max(minimum, edge - Math.floor(capacity * .11)) : edge;
    let cut = edge;
    if (activity?.length) {
      let gap;
      for (let candidate = preferred; candidate >= minimum; candidate--) {
        if (!quietPhotoBreak(activity, candidate, height)) continue;
        gap ??= candidate;
        if (!overlap || quietPhotoBreak(activity, candidate - overlap, height)) { gap = candidate; break; }
      }
      cut = gap ?? edge;
    }
    cuts.push(cut);
    start = cut - overlap;
  }
  return cuts;
}
