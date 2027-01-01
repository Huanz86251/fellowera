import { imageCropPixels } from './image-crop.js';
import { imageFlipScale, unorientedImagePoint, unrotatedImageFrame } from './image-orientation.js';
import { topicDisplayLabel } from './mind-map.js';
import { excalidrawCardinality, excalidrawShapes } from './excalidraw-style.js';
import { layerOf } from './layers.js';
import { clamp, edgePath, shapeMap } from './model.js';
import { figureBoard } from './scene.js';
import { edgeMarkers, exchangeStroke } from './styles.js';

const markers = new Map([
  ['open', 'arrow'], ['triangle', 'triangle'], ['hollow', 'triangle_outline'], ['classic', 'triangle'],
  ['diamond', 'diamond'], ['hollow-diamond', 'diamond_outline'], ['dot', 'circle'], ['circle', 'circle_outline'],
  ['bar', 'bar'], ['crow', 'crowfoot_many'], ['double-open', 'arrow'], ['cross', 'bar'],
  ...excalidrawCardinality,
]);
const stroke = new Map([['dash', 'dashed'], ['dot', 'dotted'], ['dash-dot', 'dashed']]);
const fillColor = (fill) => !fill || fill === 'none' ? 'transparent' : fill;
const outline = (item) => ({ strokeColor: item.color, strokeWidth: item.weight, strokeStyle: stroke.get(item.strokeStyle) ?? 'solid' });

function contains(panel, bounds) {
  return bounds && panel.x <= bounds.left && panel.y <= bounds.top &&
    panel.x + panel.width >= bounds.right && panel.y + panel.height >= bounds.bottom;
}

function drawingPoints(points) {
  const [x, y] = points[0];
  let left = x, right = x, top = y, bottom = y;
  const offsets = points.map(([px, py]) => {
    left = Math.min(left, px); top = Math.min(top, py); right = Math.max(right, px); bottom = Math.max(bottom, py);
    return [px - x, py - y];
  });
  return { x, y, width: right - left, height: bottom - top, points: offsets };
}

function pointBinding(endpoint, position, nodes) {
  const target = nodes.get(endpoint.port?.id);
  if (!target) return null;
  const frame = unrotatedImageFrame(target);
  const [x, y] = unorientedImagePoint({ ...target, imageFlip: undefined }, position);
  const fixedPoint = [(x - frame.x) / frame.width, (y - frame.y) / frame.height];
  // A closed-shape binding stores normalized coordinates in the destination's unrotated box.
  if (endpoint.port.fixed) return { elementId: 'object-' + target.id, mode: 'inside', fixedPoint: fixedPoint.map(n => clamp(n, 0, 1)) };
  return { elementId: 'object-' + target.id, mode: 'orbit', fixedPoint };
}

export function excalidrawDocument(board, panels, pictures, signal, assets = new Map()) {
  const { objects, layers } = board;
  const seen = new Map();
  const layerLocks = new Map(layers?.map((layer) => [layer.id, Boolean(layer.locked)]));
  const nodes = shapeMap(objects);
  const items = new Map(objects.map((item) => [item.id, item]));
  const artwork = figureBoard(board);
  const geometry = new Map(artwork.map((drawing) => [drawing.id, drawing]));
  const frames = (panels ?? []).slice().sort((first, second) => first.width * first.height - second.width * second.height);
  const updated = Date.now();
  const files = Object.create(null);
  let seed = 1;

  function element(id, type, box, paint = {}) {
    return { id, type, x: box.x, y: box.y, width: box.width, height: box.height,
      angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2,
      strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null,
      seed: seed++ * 16807, version: 1, versionNonce: 0, isDeleted: false, boundElements: [], updated, created: null,
      link: null, locked: false, ...paint };
  }

  function position(item) {
    const art = geometry.get(item.id);
    const panel = frames.find((frame) => contains(frame, art?.bounds));
    return { groupIds: (item.groupIds ?? []).slice().reverse().map((id) => 'group-' + id),
      frameId: panel ? 'frame-' + panel.id : null, locked: layerLocks.get(layerOf(item)) ?? false };
  }

  function label(item, container) {
    const lines = geometry.get(item.id)?.labels ?? [];
    const first = lines[0];
    const fontSize = first?.fontSize ?? item.fontSize;
    const text = item.dimension ? first.value : topicDisplayLabel(item);
    const innerWidth = container?.type === 'rectangle' ? container.width - 12 : 1;
    // The receiving canvas clips imported text to its stored bounds.
    const width = Math.max(1, innerWidth, ...lines.map((line) => line.width + fontSize * .55));
    const height = fontSize * Math.max(1, lines.length) * 1.25;
    const x = first ? first.x - width / 2 : item.x;
    const y = first ? first.y - fontSize : item.y;
    return element(container ? container.id + '-label' : 'object-' + item.id, 'text', { x, y, width, height }, {
      ...position(item), strokeColor: item.textColor ?? item.color, text, originalText: text, fontSize, fontFamily: 2,
      textAlign: 'center', verticalAlign: item.groupFrame ? 'top' : 'middle', containerId: container?.id ?? null,
      autoResize: true, lineHeight: 1.25,
      baseFontSize: null, labelPosition: null,
    });
  }

  for (const { id } of artwork) {
    signal.throwIfAborted();
    const item = items.get(id);
    const key = 'object-' + id;
    let obj;
    if (item.kind === 'text') {
      obj = label(item);
    } else if (item.kind === 'ink') {
      const { points, ...box } = drawingPoints(item.points);
      obj = element(key, 'freedraw', box, { ...outline(item), ...position(item), points,
        pressures: item.pen ? item.points.map((point) => point[2]) : [], simulatePressure: !item.pen,
        strokeOptions: { variability: item.polished ? 'variable' : 'constant', streamline: .5 } });
    } else if (item.dimension) {
      const paint = position(item);
      paint.groupIds = ['dimension-' + id, ...paint.groupIds];
      for (const [index, part] of geometry.get(id).paths.entries()) {
        const { points, ...box } = drawingPoints(part.points);
        const line = element(key + '-' + index, 'line', box, {
          ...paint, points, strokeColor: part.stroke, strokeWidth: part.width,
          strokeStyle: part.dash ? stroke.get(item.strokeStyle) : 'solid',
          startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: null,
        });
        seen.set(line.id, line);
      }
      const text = { ...label(item), ...paint };
      seen.set(text.id, text);
      continue;
    } else if (item.kind === 'edge') {
      const route = edgePath(item, nodes);
      const { points, ...box } = drawingPoints(route);
      const { stroke: strokeColor, markerOnly } = exchangeStroke(item, 'transparent');
      const [start, end] = edgeMarkers(item).map((entry) => markers.get(entry) ?? null);
      const startBinding = pointBinding(item.from, route[0], nodes);
      const endBinding = pointBinding(item.to, route.at(-1), nodes);
      obj = element(key, start || end || startBinding || endBinding || item.label ? 'arrow' : 'line', box, {
        ...outline(item), strokeColor, ...(markerOnly && { customData: { strataMarkerOnly: markerOnly } }),
        ...position(item), points, startBinding, endBinding, startArrowhead: start, endArrowhead: end, elbowed: false,
      });
    } else if (item.kind === 'image') {
      const dataURL = pictures.get(item.asset);
      if (!dataURL) throw new Error('A referenced picture is missing.');
      const fileId = item.asset;
      files[fileId] ??= { id: fileId, mimeType: dataURL.slice(5, dataURL.indexOf(';')), dataURL, created: updated };
      const source = assets.get(fileId);
      const crop = item.imageCrop && !item.imageCrop.radius && source ? { ...imageCropPixels(item.imageCrop, source),
        naturalWidth: source.width, naturalHeight: source.height } : null;
      obj = element(key, 'image', unrotatedImageFrame(item), { ...position(item), fileId, status: 'saved',
        angle: (item.imageRotation ?? 0) * Math.PI / 180, scale: imageFlipScale(item.imageFlip), crop });
    } else {
      obj = element(key, excalidrawShapes.get(item.shape) ?? 'rectangle', item, {
        ...outline(item), ...position(item), backgroundColor: fillColor(item.fill),
        roundness: ['rounded', 'pill'].includes(item.shape) ? { type: 3 } : null,
      });
    }
    seen.set(obj.id, obj);
    if (obj.type !== 'text' && obj.type !== 'image' && topicDisplayLabel(item)) {
      const text = label(item, obj);
      obj.boundElements.push({ type: 'text', id: text.id });
      seen.set(text.id, text);
    }
  }
  for (const obj of seen.values()) if (obj.type === 'arrow') {
    const attached = new Set([obj.startBinding?.elementId, obj.endBinding?.elementId]);
    for (const id of attached) seen.get(id)?.boundElements.push({ type: 'arrow', id: obj.id });
  }
  const elements = [...seen.values()];
  for (const frame of frames) elements.push(element('frame-' + frame.id, 'frame', frame, { name: frame.name }));
  return { type: 'excalidraw', version: 2, source: 'FellowEra', elements, appState: {
    viewBackgroundColor: '#ffffff', gridSize: 20, gridStep: 5, gridModeEnabled: false,
  }, files };
}
