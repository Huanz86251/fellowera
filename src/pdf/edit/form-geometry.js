import { rasterLines } from '../raster-lines.js';

function darkness(ink, width, height) {
  const stride = width + 1;
  const sum = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += ink[y * width + x];
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row;
    }
  }
  return (left, top, right, bottom) => {
    const x0 = Math.max(0, Math.floor(left));
    const x1 = Math.min(width, Math.ceil(right));
    const y0 = Math.max(0, Math.floor(top));
    const y1 = Math.min(height, Math.ceil(bottom));
    if (x1 <= x0 || y1 <= y0) return 0;
    return (sum[y1 * stride + x1] - sum[y0 * stride + x1] - sum[y1 * stride + x0] + sum[y0 * stride + x0]) /
      ((x1 - x0) * (y1 - y0));
  };
}

function lowerStroke(strokes, position) {
  let lower = 0;
  let upper = strokes.length;
  while (lower < upper) {
    const next = (lower + upper) >> 1;
    if (strokes[next].at < position) lower = next + 1;
    else upper = next;
  }
  return lower;
}

function between(strokes, first, last, test) {
  for (let i = lowerStroke(strokes, first); i < strokes.length && strokes[i].at <= last; i++) {
    if (test(strokes[i])) return true;
  }
  return false;
}

function boxesOnPage(horizontal, vertical, density, width, height, scale) {
  const tolerance = Math.max(2, scale * 1.65);
  const margin = Math.max(2, scale * 2.5);
  const boxes = [];
  const edges = new Set();
  const sides = (at, y0, y1, exact) => between(vertical, at - tolerance, at + tolerance, (edge) =>
    edge.start <= y0 + tolerance && edge.end >= y1 - tolerance &&
    (!exact || edge.start >= y0 - tolerance && edge.end <= y1 + tolerance));
  for (let index = 0; index < horizontal.length; index++) {
    const upper = horizontal[index];
    const size = upper.end - upper.start;
    if (size > width * .96 || upper.start < margin || upper.at < margin) continue;
    for (let j = index + 1; j < horizontal.length; j++) {
      const lower = horizontal[j];
      const high = lower.at - upper.at;
      if (high > Math.min(height * .48, scale * 245)) break;
      if (high < scale * 6 || lower.at > height - margin ||
          Math.abs(upper.start - lower.start) > tolerance || Math.abs(upper.end - lower.end) > tolerance) continue;
      const { start: left, end: right, at: top } = upper;
      const { at: bottom } = lower;
      if (!sides(left, top, bottom, false) || !sides(right, top, bottom, false)) continue;
      const grid = between(vertical, left + tolerance, right - tolerance, (line) =>
        line.start <= top + tolerance && line.end >= bottom - tolerance) ||
        between(horizontal, top + tolerance, bottom - tolerance, (line) =>
          line.start <= left + tolerance && line.end >= right - tolerance);
      edges.add(upper);
      edges.add(lower);
      if (grid) continue;
      const blank = density(left + margin, top + margin, right - margin, bottom - margin) <= .022;
      const frame = sides(left, top, bottom, true) && sides(right, top, bottom, true);
      if ((!blank || !frame) && size >= scale * 100 && high >= scale * 20 && high <= scale * 49 &&
          density(left + margin, top + high * .52, right - margin, bottom - margin) < .012) {
        boxes.push({ shape: 'band', x: left, y: top, width: size, height: high });
        break;
      }
      if (!blank || !frame) continue;
      const square = Math.min(size, high) >= scale * 7.5 && Math.max(size, high) < scale * 25 &&
        size / high > .65 && size / high < 1.5;
      if (!square && (size < scale * 32 || high < scale * 11)) continue;
      boxes.push({ shape: square ? 'square' : 'box', x: left, y: top, width: size, height: high });
      break;
    }
  }
  const rules = horizontal.filter((line) => {
    if (edges.has(line) || line.end - line.start < scale * 34 || line.start < margin || line.at < scale * 15 || line.at > height - margin) return false;
    let joints = 0;
    return !between(vertical, line.start - tolerance, line.end + tolerance, (edge) => {
      if (edge.start > line.at + tolerance || edge.end < line.at - tolerance || edge.end - edge.start < scale * 8) return false;
      joints++;
      return joints >= 2 || edge.start < line.at - scale * 4 && edge.end > line.at + scale * 4;
    });
  });
  return [...boxes, ...rules.map(({ at, start, end }) => ({ shape: 'line', x: start, y: at, width: end - start, height: 0 }))];
}

function roundMarks(ink, width, height, density, scale) {
  const matches = [];
  const visited = new Uint8Array(ink.length);
  const queue = new Int32Array(ink.length);
  const eight = [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i] || visited[i]) continue;
    queue[0] = i;
    visited[i] = 1;
    let count = 1;
    let x0 = i % width, x1 = x0, y0 = Math.floor(i / width), y1 = y0;
    for (let head = 0; head < count; head++) {
      const pixel = queue[head];
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const [dx, dy] of eight) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const offset = ny * width + nx;
        if (!ink[offset] || visited[offset]) continue;
        visited[offset] = 1;
        queue[count++] = offset;
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (Math.min(w, h) < scale * 7 || Math.max(w, h) > scale * 23 || w / h < .75 || w / h > 1.34 ||
        count / (w * h) > .57) continue;
    const lightCenter = density(x0 + w * .27, y0 + h * .27, x1 - w * .27, y1 - h * .27) < .08;
    const insetX = w * .15, insetY = h * .15;
    const corners = [[x0, y0], [x1 - insetX, y0], [x0, y1 - insetY], [x1 - insetX, y1 - insetY]];
    if (lightCenter && corners.every(([x, y]) => density(x, y, x + insetX, y + insetY) < .29) &&
        density(x0 + w * .36, y0, x1 - w * .36, y0 + insetY) > .12 &&
        density(x0, y0 + h * .36, x0 + insetX, y1 - h * .36) > .12) {
      matches.push({ shape: 'round', x: x0, y: y0, width: w, height: h });
    }
  }
  return matches;
}

export function formMarks(rgba, width, height, scale) {
  if (!Number.isFinite(scale) || scale <= 0 || width < 16 || height < 16) return [];
  const { ink, horizontal, vertical } = rasterLines(rgba, width, height, scale);
  const density = darkness(ink, width, height);
  horizontal.sort((a, b) => a.at - b.at);
  vertical.sort((a, b) => a.at - b.at);
  return [...boxesOnPage(horizontal, vertical, density, width, height, scale), ...roundMarks(ink, width, height, density, scale)];
}
