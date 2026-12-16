import { photoQuadIssue } from './image-perspective.js';

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const area = (points) => Math.abs(points.reduce((sum, point, index) => {
  const next = points[(index + 1) % points.length]; return sum + point[0] * next[1] - next[0] * point[1];
}, 0)) / 2;

function convexHull(points) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lower = [], upper = [];
  for (const point of points) {
    while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  for (let index = points.length - 1; index >= 0; index--) {
    const point = points[index];
    while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function quadrilateral(hull) {
  const points = [...hull];
  while (points.length > 4) {
    let minimum = Infinity, remove = 0;
    for (let index = 0; index < points.length; index++) {
      const loss = Math.abs(cross(points[(index + points.length - 1) % points.length], points[index], points[(index + 1) % points.length]));
      if (loss < minimum) { minimum = loss; remove = index; }
    }
    points.splice(remove, 1);
  }
  if (points.length !== 4) return null;
  const first = points.reduce((best, point, index) => point[0] + point[1] < points[best][0] + points[best][1] ? index : best, 0);
  return [...points.slice(first), ...points.slice(0, first)];
}

function splitBrightness(histogram, count) {
  const total = histogram.reduce((sum, value, index) => sum + value * index, 0);
  let low = 0, sum = 0, best = 0, threshold = 127;
  for (let value = 0; value < 255; value++) {
    low += histogram[value]; sum += histogram[value] * value;
    if (!low || low === count) continue;
    const between = low * (count - low) * (sum / low - (total - sum) / (count - low)) ** 2;
    if (between > best) { best = between; threshold = value; }
  }
  return threshold;
}

function grayAt(gray, width, height, x, y) {
  return gray[Math.max(0, Math.min(height - 1, Math.round(y))) * width + Math.max(0, Math.min(width - 1, Math.round(x)))];
}

function fittedLine(points) {
  let line;
  for (let iteration = 0; iteration < 3; iteration++) {
    if (points.length < 8) return null;
    const x = points.reduce((sum, p) => sum + p[0], 0) / points.length;
    const y = points.reduce((sum, p) => sum + p[1], 0) / points.length;
    let xx = 0, yy = 0, xy = 0;
    for (const p of points) { xx += (p[0] - x) ** 2; yy += (p[1] - y) ** 2; xy += (p[0] - x) * (p[1] - y); }
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    const a = -Math.sin(angle), b = Math.cos(angle);
    line = [a, b, a * x + b * y];
    const errors = points.map((p) => Math.abs(a * p[0] + b * p[1] - line[2]));
    const ordered = [...errors].sort((m, n) => m - n), limit = Math.max(.85, ordered[Math.floor(ordered.length / 2)] * 2.5);
    points = points.filter((_, index) => errors[index] <= limit);
  }
  return line;
}

function refineBoundary(quad, boundary, gray, width, height) {
  const groups = quad.map(() => []);
  const edges = quad.map((a, index) => {
    const b = quad[(index + 1) % 4], dx = b[0] - a[0], dy = b[1] - a[1];
    return { a, dx, dy, length: Math.hypot(dx, dy) };
  });
  for (const p of boundary) {
    let closest = -1, distance = Math.max(width, height) * .03;
    for (const [index, edge] of edges.entries()) {
      const { a, dx, dy, length } = edge;
      const along = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length ** 2;
      const offset = Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / length;
      if (along < .12 || along > .88 || offset >= distance) continue;
      const nx = -dy / length * 3, ny = dx / length * 3;
      if (grayAt(gray, width, height, p[0] + nx, p[1] + ny) - grayAt(gray, width, height, p[0] - nx, p[1] - ny) < 10) continue;
      closest = index; distance = offset;
    }
    if (closest >= 0) groups[closest].push(p);
  }
  const lines = groups.map(fittedLine);
  if (lines.some((line) => !line)) return quad;
  const result = lines.map((current, index) => {
    const previous = lines[(index + 3) % 4], determinant = previous[0] * current[1] - previous[1] * current[0];
    if (Math.abs(determinant) < .05) return null;
    return [(previous[2] * current[1] - previous[1] * current[2]) / determinant,
      (previous[0] * current[2] - previous[2] * current[0]) / determinant];
  });
  if (result.some((point, index) => !point || Math.hypot(point[0] - quad[index][0], point[1] - quad[index][1]) > Math.max(width, height) * .04 ||
    point[0] < 0 || point[1] < 0 || point[0] >= width || point[1] >= height)) return quad;
  const normalized = result.map(([x, y]) => [x / (width - 1), y / (height - 1)]);
  return photoQuadIssue(normalized) ? quad : result;
}

function boundaryContrast(points, gray, width, height) {
  let contrast = 0;
  for (let index = 0; index < 4; index++) {
    const a = points[index], b = points[(index + 1) % 4];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nx = -(b[1] - a[1]) / length * 4, ny = (b[0] - a[0]) / length * 4;
    for (const t of [.25, .5, .75]) {
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      contrast += grayAt(gray, width, height, x + nx, y + ny) - grayAt(gray, width, height, x - nx, y - ny);
    }
  }
  return contrast / 12;
}

export function findPaperCorners(data, width, height) {
  const count = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 3 || count > 1_000_000 || data.length !== count * 4) {
    throw new Error('Page boundary detection needs a bounded image preview.');
  }
  const gray = new Uint8Array(count), histogram = new Uint32Array(256);
  for (let index = 0; index < count; index++) {
    const at = index * 4;
    gray[index] = data[at + 3] < 210 ? 0 : Math.round(data[at] * .2126 + data[at + 1] * .7152 + data[at + 2] * .0722);
    histogram[gray[index]]++;
  }
  const split = splitBrightness(histogram, count);
  const queue = new Int32Array(count);
  let best = null;
  for (const threshold of new Set([Math.max(85, split + 1), Math.max(120, Math.round((split + 255) / 2)), 205])) {
    const visited = new Uint8Array(count);
    const inside = (index) => gray[index] >= threshold && data[index * 4 + 3] >= 210;
    for (let seed = 0; seed < count; seed++) {
      if (visited[seed] || !inside(seed)) continue;
      let start = 0, end = 1; queue[0] = seed; visited[seed] = 1;
      while (start < end) {
        const index = queue[start++], x = index % width;
        for (const next of [x ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
          if (next >= 0 && next < count && !visited[next] && inside(next)) { visited[next] = 1; queue[end++] = next; }
        }
      }
      if (end < count * .08 || end > count * .97) continue;
      const boundary = [];
      let borders = 0;
      for (let index = 0; index < end; index++) {
        const at = queue[index], x = at % width, y = Math.floor(at / width);
        if (!x || x === width - 1 || !y || y === height - 1) borders++;
        if (!x || x === width - 1 || !y || y === height - 1 || !inside(at - 1) || !inside(at + 1) || !inside(at - width) || !inside(at + width)) boundary.push([x, y]);
      }
      if (borders > (width + height) * .65) continue;
      const hull = convexHull(boundary);
      let quad = quadrilateral(hull);
      if (!quad) continue;
      const hullArea = area(hull);
      if (area(quad) / hullArea < .9) continue;
      quad = refineBoundary(quad, boundary, gray, width, height);
      const quadArea = area(quad);
      const corners = quad.map(([x, y]) => [x / (width - 1), y / (height - 1)]);
      if (photoQuadIssue(corners) || quadArea / hullArea < .9 || quadArea / hullArea > 1.08 || end / quadArea < .72) continue;
      const contrast = boundaryContrast(quad, gray, width, height);
      if (contrast < 10) continue;
      const score = quadArea / count * Math.min(1, end / quadArea) * Math.min(1, contrast / 70);
      if (!best || score > best.score) best = { corners, score };
    }
  }
  return { corners: best?.corners ?? null };
}
