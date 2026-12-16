import { layoutMindMap } from './mind-map-drawing.js';
import { maxDiagramObjects } from './model.js';
import { readMarkdownOutline } from './outline-source.js';

export function planMarkdownOutline(source, available = maxDiagramObjects, direction = 'right', fallback) {
  const scope = Math.min(available, maxDiagramObjects);
  const { root, topics, issue } = readMarkdownOutline(source, fallback, Math.floor((scope + 1) / 2));
  if (issue) return { issue };
  const objects = layoutMindMap(root, direction);
  if (!objects) return { issue: { code: 'outlineLayout' } };
  return { objects, outline: root, nodeCount: topics.length, edgeCount: topics.length - 1, notes: [] };
}

