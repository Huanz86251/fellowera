import { pointBounds } from '../shared/ink.js';
import { boundPoint, shapeMap } from './model.js';
import { segmentCrossesBox } from './routing.js';
import { figureItem, textBounds } from './scene.js';

const clearance = 3;
const gap = 7;

function boundsOf({ x, y, width, height }, padding = 0) {
  return pointBounds([[x, y], [x + width, y + height]], padding);
}

function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function within(box, frame) {
  return box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom;
}

function captionLocations(caption, owner) {
  const { x, y, width, height } = owner;
  const left = x - gap - caption.width, right = x + width + gap;
  const top = y - gap - caption.height, bottom = y + height + gap;
  const midX = x + (width - caption.width) / 2, midY = y + (height - caption.height) / 2;
  return [caption, ...[[midX, bottom], [right, midY], [left, midY], [midX, top],
    [left, bottom], [right, bottom], [left, top], [right, top]].map(([x, y]) => ({ ...caption, x, y }))];
}

export function placeBpmnCaptions(objects, automaticCaptions) {
  if (!automaticCaptions.size) return objects;
  const nodes = shapeMap(objects);
  const obstacles = [], routes = [];
  for (const item of objects) {
    if (automaticCaptions.has(item.id)) continue;
    const { points, bounds, labels } = figureItem(item, nodes);
    if (item.kind === 'edge') {
      routes.push({ points, bounds: pointBounds(points) });
      if (labels.length) obstacles.push({ id: item.id, bounds: pointBounds(textBounds(labels)) });
    } else {
      obstacles.push({ id: item.id, bounds });
    }
  }
  return objects.map((caption) => {
    if (!automaticCaptions.has(caption.id)) return caption;
    const owner = nodes.get(caption.groupIds.at(-1));
    const frameIds = caption.groupIds.slice(0, -1);
    const frame = nodes.get(frameIds.at(-1));
    const enclosing = frame && boundsOf(frame);
    const placed = captionLocations(caption, owner).find((candidate) => {
      const [x, y] = boundPoint([candidate.x, candidate.y]);
      if (x !== candidate.x || y !== candidate.y) return false;
      const box = boundsOf(candidate, clearance);
      if (enclosing && !within(box, enclosing)) return false;
      if (obstacles.some(({ id, bounds }) => !frameIds.includes(id) && overlaps(box, bounds))) return false;
      return !routes.some(({ points, bounds }) => overlaps(box, bounds) &&
        points.some((point, index) => index > 0 && segmentCrossesBox(points[index - 1], point, box)));
    }) ?? caption;
    obstacles.push({ id: caption.id, bounds: boundsOf(placed) });
    return placed;
  });
}
