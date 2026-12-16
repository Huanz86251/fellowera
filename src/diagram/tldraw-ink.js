import { drawingSampleIndex } from './imported-geometry.js';
import { clamp, maxStrokePoints } from './model.js';
import { decodeSourceBase64, sourceIssue } from './source-xml.js';

function halfNumber(view, offset) {
  const bits = view.getUint16(offset, true);
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = bits >> 10 & 31;
  const fraction = bits & 1023;
  if (exponent === 31) return NaN;
  return exponent ? sign * (1 + fraction / 1024) * 2 ** (exponent - 15) : sign * fraction * 2 ** -24;
}

function encodedSegment(value, dim, legacy) {
  if (dim !== 2 && dim !== 3) throw sourceIssue('tldrawGeometry');
  let bytes;
  try { bytes = decodeSourceBase64(value); }
  catch { throw sourceIssue('tldrawGeometry'); }
  const firstSize = dim * (legacy ? 2 : 4), stride = dim * 2;
  const count = bytes.length ? 1 + (bytes.length - firstSize) / stride : 0;
  if (bytes.length && (bytes.length < firstSize || !Number.isInteger(count))) throw sourceIssue('tldrawGeometry');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { count, *points() {
    if (!count) return;
    const start = (axis, fallback) => axis >= dim ? fallback : legacy ? halfNumber(view, axis * 2) : view.getFloat32(axis * 4, true);
    let x = start(0), y = start(1), pressure = start(2, .5);
    yield [x, y, pressure];
    for (let offset = firstSize; offset < view.byteLength; offset += stride) {
      x = (legacy ? 0 : x) + halfNumber(view, offset);
      y = (legacy ? 0 : y) + halfNumber(view, offset + 2);
      if (dim === 3) pressure = (legacy ? 0 : pressure) + halfNumber(view, offset + 4);
      yield [x, y, pressure];
    }
  } };
}

function strokeSegment(segment) {
  if (Array.isArray(segment?.points)) return { count: segment.points.length, *points() {
    for (const point of segment.points) yield [point?.x, point?.y, point?.z ?? .5];
  } };
  if (typeof segment?.path === 'string') return encodedSegment(segment.path, segment.dim ?? 3, false);
  if (typeof segment?.points === 'string') return encodedSegment(segment.points, 3, true);
  throw sourceIssue('tldrawGeometry');
}

export function tldrawStroke(segments, projectPoint, closed, signal, warn) {
  if (!Array.isArray(segments)) throw sourceIssue('tldrawGeometry');
  const records = segments.map(strokeSegment);
  const total = records.reduce((sum, { count }) => sum + count, 0);
  const cap = Math.min(total, maxStrokePoints - Number(closed));
  if (total > cap) warn('paths');
  const points = [];
  let visited = 0;
  for (const record of records) for (const [x, y, pressure] of record.points()) {
    if (visited % 4096 === 0) signal.throwIfAborted();
    if (![x, y, pressure].every(Number.isFinite)) throw sourceIssue('tldrawGeometry');
    if (cap === total || visited === drawingSampleIndex(points.length, total, cap)) {
      points.push([...projectPoint([x, y]), clamp(pressure, 0, 1)]);
    }
    visited++;
  }
  if (closed && points.length > 1) points.push(points[0].slice());
  return points;
}

