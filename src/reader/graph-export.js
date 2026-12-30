import { canvasPng, downloadBlob, fitSuggestedFilename } from '../shared/io.js';
import { graphemeClipper, previewPrefix } from '../shared/text-segments.js';
import { connectionPath } from './graph-layout.js';

export function editableTreeSnapshot(layout, font, describe) {
  const indices = new Map(layout.nodes.map(({ id }, index) => [id, index]));
  return { horizontal: layout.horizontal, width: layout.geometry.width, height: layout.geometry.height, font,
    nodes: layout.nodes.map(({ x, y, label, node }) => ({ x, y, label, detail: describe(node) })),
    edges: layout.edges.map(({ parentId, id }) => [indices.get(parentId), indices.get(id)]) };
}

function clipLine(context, text, width) {
  if (context.measureText(text).width <= width) return text;
  const boundary = graphemeClipper();
  const clipped = offset => text.slice(0, boundary(text, offset, 'left')) + '…';
  let low = 0;
  let high = text.length;
  while (low < high) {
    const length = Math.ceil((low + high) / 2);
    if (context.measureText(clipped(length)).width <= width) low = length;
    else high = length - 1;
  }
  return clipped(low);
}

export async function downloadDiagram(layout, font, caption, describe) {
  const card = layout.geometry;
  const padding = 34;
  const width = layout.width + padding * 2;
  const height = layout.height + padding * 2;
  const ratio = Math.min(1.65, Math.sqrt(14_000_000 / (width * height)), 9_000 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(height * ratio);
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create the diagram image.');
    context.scale(ratio, ratio);
    context.fillStyle = '#f3f8f1';
    context.fillRect(0, 0, width, height);
    context.translate(padding, padding);
    context.strokeStyle = '#689781';
    context.lineWidth = 1.6;
    for (const edge of layout.edges) context.stroke(new Path2D(connectionPath(edge, layout.horizontal)));
    const family = '"Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif';
    context.textBaseline = 'middle';
    for (const { x, y, level, label, node } of layout.nodes) {
      context.beginPath();
      context.roundRect(x, y, card.width, card.height, 13);
      context.fillStyle = level === 0 ? '#e4f3e8' : '#fbfefb';
      context.fill();
      context.strokeStyle = level === 0 ? '#5a947a' : '#b7d3c0';
      context.stroke();
      context.fillStyle = '#203b31';
      context.font = '650 ' + font + 'px ' + family;
      context.fillText(clipLine(context, label, card.width - 28), x + 14, y + card.height * .35);
      context.fillStyle = '#4c685a';
      context.font = '400 ' + Math.max(12, font - 2) + 'px ' + family;
      context.fillText(clipLine(context, describe(node), card.width - 28), x + 14, y + card.height * .66);
    }
    const png = await canvasPng(canvas);
    const name = previewPrefix(caption, 90).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim() || 'strata';
    downloadBlob(png, fitSuggestedFilename(name, '-tree.png'));
  } finally { canvas.width = 0; canvas.height = 0; }
}
