import { quietPhotoBreak } from './photo-pagination.js';
import { rasterGray } from './raster-lines.js';
import { spreadPosition } from './spread-plan.js';

const bandCount = 7;
const review = Object.freeze({ position: null, kind: 'review' });

function paperTone(gray, count, step, stride, first, last) {
  const histogram = new Uint32Array(256);
  let samples = 0;
  for (let along = first; along < last; along += 3) {
    for (let across = Math.floor(count * .08); across < count * .92; across += 3) {
      histogram[gray[across * stride + along * step]]++;
      samples++;
    }
  }
  let tone = 255, bright = histogram[255];
  while (tone > 0 && bright < samples * .17) bright += histogram[--tone];
  return tone;
}

function measureBand(rgba, gray, count, step, stride, first, last) {
  const paper = paperTone(gray, count, step, stride, first, last);
  const totals = new Float32Array(count), ink = new Float32Array(count), dark = new Float32Array(count);
  const edges = new Float32Array(count), color = new Float32Array(count);
  const length = last - first;
  for (let across = 1; across < count - 1; across++) {
    for (let along = first; along < last; along++) {
      const index = across * stride + along * step;
      const value = gray[index];
      const offset = index * 4;
      const red = rgba[offset], green = rgba[offset + 1], blue = rgba[offset + 2];
      totals[across] += value;
      ink[across] += value < paper - 20;
      dark[across] += value < paper - 29;
      color[across] += Math.max(red, green, blue) - Math.min(red, green, blue) >= 48 && rgba[offset + 3] >= 128;
      edges[across] += Math.abs(value - gray[index - stride]) >= 17 || Math.abs(value - gray[index - step]) >= 16;
    }
    totals[across] /= length;
    ink[across] /= length;
    dark[across] /= length;
    edges[across] /= length;
    color[across] /= length;
  }
  return { paper, mean: totals, ink, dark, edges, color };
}

function blockedColumns(count, protectedRanges) {
  const occupancy = new Int32Array(count + 1);
  for (const [from, to] of protectedRanges) {
    const first = Math.max(0, Math.min(count, Math.floor(from * count)));
    const last = Math.max(0, Math.min(count, Math.ceil(to * count)));
    if (first >= last) continue;
    occupancy[first]++;
    occupancy[last]--;
  }
  const blocked = new Uint8Array(count);
  let crossings = 0;
  for (let column = 0; column < count; column++) {
    crossings += occupancy[column];
    blocked[column] = crossings > 0;
  }
  return blocked;
}

function activity(bands, blocked, mode) {
  return blocked.map((covered, column) => {
    if (covered) return 1;
    const voting = bands.filter(({ paper, mean, ink, dark, edges, color }) => mode === 'gap' ?
      paper >= 122 && mean[column] >= paper - 17 && ink[column] <= .035 && edges[column] <= .07 && color[column] <= .13 :
      paper - mean[column] >= 26 && dark[column] >= .71 && edges[column] <= .18 && color[column] <= .19).length;
    return voting >= bandCount - 1 ? 0 : 1;
  });
}

function openRuns(activity, low, high, minimum, maximum) {
  const runs = [];
  let start = low;
  for (let column = low; column <= high; column++) {
    if (column < high && !activity[column]) continue;
    if (column - start >= minimum && column - start <= maximum) runs.push([start, column]);
    start = column + 1;
  }
  return runs;
}

function average(values, first, last) {
  let sum = 0;
  for (let column = first; column < last; column++) sum += values[column];
  return sum / Math.max(1, last - first);
}

function occupiedBands(bands, first, last) {
  return bands.filter(({ ink, edges }) => average(ink, first, last) >= .012 || average(edges, first, last) >= .018).length;
}

function candidates(bands, blocked, count, mode) {
  const profile = activity(bands, blocked, mode);
  const low = Math.ceil(count * .24), high = Math.floor(count * .76);
  const minimum = Math.max(5, Math.ceil(count * (mode === 'gap' ? .017 : .009)));
  const maximum = Math.floor(count * (mode === 'gap' ? .21 : .11));
  const room = Math.round(count * .14), inset = Math.max(2, Math.round(count * .008));
  const clearance = Math.max(2, count * .0025);
  return openRuns(profile, low, high, minimum, maximum).flatMap(([first, last]) => {
    const middle = (first + last) / 2;
    const position = spreadPosition(middle / count * 100);
    if (!quietPhotoBreak(profile, position * count / 100, count, clearance)) return [];
    const left = occupiedBands(bands, Math.max(1, first - room), first);
    const right = occupiedBands(bands, last, Math.min(count - 1, last + room));
    const support = Math.min(left, right);
    if (support < 4) return [];
    let depth = 0;
    if (mode === 'spine') {
      const contrast = bands.map(({ mean }) => {
        const inside = average(mean, first, last);
        return Math.min(average(mean, first - inset * 3, first - inset), average(mean, last + inset, last + inset * 3)) - inside;
      }).sort((a, b) => b - a);
      depth = contrast[bandCount - 2];
      if (depth < 15) return [];
    }
    const width = (last - first) / count;
    const score = support * .055 + Math.min(.42, width * 5) + Math.min(.2, depth / 150) - Math.abs(.5 - middle / count) * .21;
    return [{ position, kind: mode, score }];
  });
}

export function suggestSpreadGutter({ rgba, width, height, axis, protectedRanges = [] }) {
  const vertical = axis === 'vertical';
  const count = vertical ? width : height;
  const length = vertical ? height : width;
  if (count < 100 || length < 90 || rgba.length !== width * height * 4) return review;
  const gray = rasterGray(rgba, width, height);
  const step = vertical ? width : 1, stride = vertical ? 1 : width;
  const inset = Math.ceil(length * .035), usable = length - inset * 2;
  const bands = Array.from({ length: bandCount }, (_, band) => measureBand(rgba, gray, count, step, stride,
    inset + Math.floor(band * usable / bandCount), inset + Math.floor((band + 1) * usable / bandCount)));
  const blocked = blockedColumns(count, protectedRanges);
  const spines = candidates(bands, blocked, count, 'spine');
  const gaps = candidates(bands, blocked, count, 'gap').filter(({ position }) =>
    !spines.some((spine) => Math.abs(position - spine.position) < 4.5));
  const ranked = [...spines, ...gaps].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || ranked.some((other) => Math.abs(other.position - best.position) >= 4.5 && other.score >= best.score - .13)) return review;
  return { position: best.position, kind: best.kind };
}
