import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';
import { pdfGeometry, pdfRectangle } from './page-objects.js';

const name = PDFName.of;
const numeric = (value) => value instanceof PDFNumber ? value.asNumber() : undefined;
const values = (array, max) => array instanceof PDFArray && array.size() <= max ? pdfGeometry(array, array.size()) : null;
const xy = (coordinates) => coordinates.map((value) => PDFNumber.of(value).toString()).join(' ');

function markGeometry(item, kind) {
  if (item.has(name('AP'))) return null;
  if (kind === 'Highlight') {
    const quad = values(item.lookup(name('QuadPoints')), 8192);
    return quad?.length && quad.length % 8 === 0 ? { paths: [quad], width: 0 } : null;
  }
  if (kind !== 'Ink') return null;
  const input = item.lookup(name('InkList'));
  const border = item.lookup(name('BS'));
  const style = border instanceof PDFDict ? border.lookup(name('S')) : null;
  if (!(input instanceof PDFArray) || !input.size() || input.size() > 4096 || style && style !== name('S')) return null;
  const originalBorder = item.lookup(name('Border'));
  if (originalBorder instanceof PDFArray && originalBorder.size() > 3) return null;
  const width = (border instanceof PDFDict ? numeric(border.lookup(name('W'))) : undefined) ??
    (originalBorder instanceof PDFArray ? numeric(originalBorder.lookup(2)) : undefined) ?? 1;
  if (!(width > 0 && width <= 144)) return null;
  const paths = [];
  let size = 0;
  for (const entry of input.asArray()) {
    const stroke = values(input.context.lookup(entry), 160_000 - size);
    if (!stroke?.length || stroke.length % 2) return null;
    size += stroke.length;
    paths.push(stroke);
  }
  return { paths, width };
}

// Rebuilt Forms clip to /Rect, but a viewer may paint a live mark beyond it.
// Include the round caps and joins when checking both clipping and stacking.
function overflowBounds({ paths, width }, rectangle) {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const path of paths) {
    for (let index = 0; index < path.length; index += 2) {
      left = Math.min(left, path[index]);
      bottom = Math.min(bottom, path[index + 1]);
      right = Math.max(right, path[index]);
      top = Math.max(top, path[index + 1]);
    }
  }
  const radius = width / 2;
  const bounds = [left - radius, bottom - radius, right + radius, top + radius];
  if (bounds[0] < rectangle[0] || bounds[1] < rectangle[1] || bounds[2] > rectangle[2] || bounds[3] > rectangle[3]) return bounds;
  return null;
}

export function reviewOverflowBounds(item, rectangle) {
  const type = item.lookup(name('Subtype'));
  if (type !== name('Highlight') && type !== name('Ink')) return null;
  const geometry = markGeometry(item, type.decodeText());
  return geometry && overflowBounds(geometry, rectangle);
}

function quadrangles(input) {
  const lines = [];
  for (let index = 0; index < input.length; index += 8) {
    const polygon = [0, 2, 4, 6].map((offset) => input.slice(index + offset, index + offset + 2));
    const middle = polygon.reduce(([x, y], [a, b]) => [x + a / 4, y + b / 4], [0, 0]);
    const direction = ([x, y]) => Math.atan2(y - middle[1], x - middle[0]);
    polygon.sort((a, b) => direction(a) - direction(b));
    const area = polygon.reduce((sum, [x, y], pos) => {
      const [a, b] = polygon[(pos + 1) % polygon.length];
      return sum + x * b - y * a;
    }, 0);
    if (area <= .01 || new Set(polygon.map((point) => point.join(','))).size !== 4) return null;
    lines.push(polygon.map((point, position) => xy(point) + (position ? ' l' : ' m')).join(' ') + ' h f');
  }
  return lines.join('\n');
}

function inkLines({ paths, width }) {
  const lines = [xy([width]) + ' w 1 J 1 j'];
  for (const stroke of paths) {
    const points = [];
    for (let index = 0; index < stroke.length; index += 2) points.push(xy(stroke.slice(index, index + 2)) + (index ? ' l' : ' m'));
    if (points.length === 1) points.push(xy(stroke) + ' l');
    lines.push(points.join(' ') + ' S');
  }
  return lines.join('\n');
}

export function rebuildReviewAppearance(item, kind) {
  const geometry = markGeometry(item, kind);
  if (!geometry || geometry.paths.some((path) => path.some((value) => Math.abs(value) > 1e7))) return null;
  const rectangle = pdfRectangle(item.lookup(name('Rect')));
  if (!rectangle || overflowBounds(geometry, rectangle)) return null;
  const highlighter = kind === 'Highlight';
  const color = item.has(name('C')) ? values(item.lookup(name('C')), 4) : highlighter ? [1, 1, 0] : [0];
  const opacity = item.has(name('CA')) ? numeric(item.lookup(name('CA'))) : 1;
  if (!color || ![1, 3, 4].includes(color.length) || color.some((value) => value < 0 || value > 1) || !(opacity >= 0 && opacity <= 1)) return null;
  const commands = highlighter ? quadrangles(geometry.paths[0]) : inkLines(geometry);
  if (!commands) return null;
  const operator = (highlighter ? { 1: 'g', 3: 'rg', 4: 'k' } : { 1: 'G', 3: 'RG', 4: 'K' })[color.length];
  return { commands: `/ReviewState gs ${xy(color)} ${operator}\n${commands}`, opacity, blend: highlighter ? 'Multiply' : 'Normal' };
}

export function materializeReviewAppearance(context, rectangle, recipe) {
  const stream = context.flateStream(recipe.commands, { Type: 'XObject', Subtype: 'Form', BBox: rectangle,
    Resources: { ExtGState: { ReviewState: { Type: 'ExtGState', BM: recipe.blend, CA: recipe.opacity, ca: recipe.opacity } } } });
  return { stream, ref: context.register(stream) };
}
