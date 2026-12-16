import { dimensionEnds } from './dimensions.js';
import { foldedMindMap } from './mind-map.js';

export const maxDiagramLayers = 240;
export const maxLayerName = 80;
export const defaultDiagramLayers = Object.freeze([Object.freeze({ id: 0, name: null })]);

export const validLayerId = (id) => Number.isInteger(id) && id >= 0 && id <= 1_000_000;
export const layerOf = (item) => item.layerId ?? 0;
export const editableLayer = (layer) => Boolean(layer && !layer.hidden && !layer.locked);

export function readDiagramLayers(raw, objects) {
  if (raw !== undefined && (!Array.isArray(raw) || !raw.length || raw.length > maxDiagramLayers)) {
    throw new Error('Invalid drawing layers.');
  }
  const layers = raw === undefined ? defaultDiagramLayers : raw.map((layer) => {
    if (!validLayerId(layer?.id) || (layer.name !== null && (typeof layer.name !== 'string' ||
        !layer.name.trim() || layer.name.length > maxLayerName)) ||
        (layer.hidden !== undefined && typeof layer.hidden !== 'boolean') ||
        (layer.locked !== undefined && typeof layer.locked !== 'boolean')) {
      throw new Error('Invalid drawing layer.');
    }
    return { id: layer.id, name: layer.name?.trim() ?? null,
      ...(layer.hidden && { hidden: true }), ...(layer.locked && { locked: true }) };
  });
  const ids = new Set(layers.map(({ id }) => id));
  if (ids.size !== layers.length || objects.some((item) => !ids.has(layerOf(item)))) {
    throw new Error('A drawing item refers to an invalid layer.');
  }
  return layers;
}

export function savedDiagramLayers(layers) {
  const [base] = layers;
  return layers.length === 1 && base.id === 0 && base.name === null && !base.hidden && !base.locked ? undefined : layers;
}

export function nextLayerId(layers) {
  const used = new Set(layers.map(({ id }) => id));
  let id = 1;
  while (used.has(id)) id++;
  return id;
}

export function putOnLayer(item, id) {
  if (layerOf(item) === id) return item;
  if (id) return { ...item, layerId: id };
  const { layerId, ...base } = item;
  return base;
}

export function mergeDiagramLayers(current, incoming, empty) {
  if (empty && !savedDiagramLayers(current)) {
    return { layers: incoming, ids: new Map(incoming.map(({ id }) => [id, id])) };
  }
  if (current.length + incoming.length > maxDiagramLayers) return null;
  const layers = current.slice();
  const ids = new Map();
  for (const layer of incoming) {
    const id = nextLayerId(layers);
    layers.push({ ...layer, id });
    ids.set(layer.id, id);
  }
  return { layers, ids };
}

export function visibleDiagramObjects(objects, layers = defaultDiagramLayers, { includeHidden = false, expandBranches = false } = {}) {
  const hiddenItems = expandBranches ? new Set() : foldedMindMap(objects).hidden;
  if (!includeHidden) {
    const hiddenLayers = new Set(layers.filter(({ hidden }) => hidden).map(({ id }) => id));
    if (hiddenLayers.size) {
      for (const item of objects) if (hiddenLayers.has(layerOf(item))) hiddenItems.add(item.id);
    }
  }
  if (!hiddenItems.size) return objects;
  return objects.filter((item) => !hiddenItems.has(item.id) && (item.kind !== 'edge' ||
    dimensionEnds(item).every((end) => !hiddenItems.has(end.port?.id))));
}

export function editableDiagramIds(objects, layers = defaultDiagramLayers) {
  const writable = new Set(layers.filter(editableLayer).map(({ id }) => id));
  return new Set(visibleDiagramObjects(objects, layers).filter((item) => writable.has(layerOf(item))).map(({ id }) => id));
}
