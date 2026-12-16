import { fitImportedContour, importedBox } from './imported-geometry.js';
import { imageBoxLimit } from './model.js';
import { pathCommand } from './paths.js';
import { sequenceSections } from './sequence-geometry.js';

const tolerance = 1e-4;

export function d2SequenceLayout(figures, connections, ancestry) {
  const byId = new Map(figures.map((figure) => [figure.id, figure]));
  const hasSequence = figures.some(({ type }) => type === 'sequence_diagram');
  const lifelines = new Map();
  const generated = new Set();
  const spans = new Map();
  if (!hasSequence) return { lifelines, generated, spans };

  for (const connection of connections) {
    const { id, src, dst, route, label, srcArrow, dstArrow } = connection;
    const parent = ancestry.get(src)?.at(-1);
    if (byId.get(parent)?.type !== 'sequence_diagram' || byId.has(dst) || !/-lifeline-end-\d+$/.test(dst) ||
        id !== '(' + src + ' -- )[0]' || label || srcArrow !== 'none' || dstArrow !== 'none' || route?.length !== 2) continue;
    const [start, end] = route;
    if (![start?.x, start?.y, end?.x, end?.y].every(Number.isFinite) || end.y <= start.y ||
        Math.abs(start.x - end.x) > tolerance) continue;
    lifelines.set(src, { x: start.x, start: start.y, end: end.y, connection });
    generated.add(connection);
  }

  for (const { src, dst } of connections) {
    for (const end of [src, dst]) {
      const actor = ancestry.get(end)?.findLast((parent) => lifelines.has(parent));
      if (actor !== undefined) spans.set(end, lifelines.get(actor));
    }
  }
  return { lifelines, generated, spans };
}

function fitted(commands, x, y, width, height, role = 'outline') {
  const box = importedBox([x, y, x + width, y + height]);
  return { ...box, contours: [fitImportedContour(commands, box, box.width, box.height, role)],
    site: { x, y, width, height } };
}

export function d2LifelinePieces({ x, start, end }, capacity) {
  const limit = imageBoxLimit().height;
  if (Math.ceil((end - start) / limit) > capacity) return null;
  return sequenceSections(start, end - start, limit).map(({ start: y, length: height }) =>
    fitted([pathCommand('M', x, y), pathCommand('L', x, y + height)], x, y, 0, height));
}

export function d2SequenceBoxPieces({ x, y, width, height }, stroke, capacity) {
  const limit = imageBoxLimit();
  if (Math.ceil(width / limit.width) * Math.ceil(height / limit.height) > capacity) return null;
  const rows = sequenceSections(y, height, limit.height);
  const columns = sequenceSections(x, width, limit.width);
  return rows.flatMap(({ start: top, length: h }, row) => columns.map(({ start: left, length: w }, column) => {
    const corners = [[left, top], [left + w, top], [left + w, top + h], [left, top + h]];
    const fill = corners.map((point, index) => pathCommand(index ? 'L' : 'M', ...point));
    fill.push(pathCommand('Z'));
    const tile = fitted(fill, left, top, w, h, 'fill');
    if (!stroke) return tile;
    const outer = [row === 0, column === columns.length - 1, row === rows.length - 1, column === 0];
    const outline = corners.flatMap((point, i) => outer[i] ?
      [pathCommand('M', ...point), pathCommand('L', ...corners[(i + 1) % corners.length])] : []);
    if (outline.length) tile.contours.push(fitImportedContour(outline, tile, tile.width, tile.height, 'detail'));
    return tile;
  }));
}

export function d2SequencePort(pieces, point) {
  if (!pieces || !point) return undefined;
  const [x, y] = point;
  return pieces.find(({ site }) => x >= site.x - tolerance && x <= site.x + site.width + tolerance &&
    y >= site.y - tolerance && y <= site.y + site.height + tolerance)?.key;
}
