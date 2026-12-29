import { previewPrefix } from '../shared/text-segments.js';
import { defaultDiagramLayers, layerOf, maxLayerName, nextLayerId, putOnLayer, visibleDiagramObjects } from './layers.js';
import { cloneDiagramItems, compactDiagramGroups } from './model.js';
import { withoutDrawingPageLinks } from './page-links.js';
import { figureScene, fixedDimensionLabels } from './scene.js';

export function drawingBackgroundScene(pages, measure) {
  return pages.flatMap(({ id, objects, layers, dimensionScale }) =>
    figureScene(visibleDiagramObjects(objects, layers), measure, layers, dimensionScale).map((drawing) => ({
      ...drawing,
      id: id + '-' + drawing.id,
      ...(drawing.groupIds && { groupIds: drawing.groupIds.map((group) => id + '-' + group) }),
    })));
}

export function withBackgroundLayers(board, backgrounds, defaultName = 'Background') {
  if (!backgrounds.length) return board;
  const foregroundLayers = board.layers ?? defaultDiagramLayers;
  const claimed = foregroundLayers.slice();
  const underlays = [];
  const objects = board.objects.slice();
  const overlay = [];
  for (const page of backgrounds) {
    const visible = visibleDiagramObjects(page.objects, page.layers);
    if (!visible.length) continue;
    const usedLayers = new Set(visible.map(layerOf));
    const ids = new Map();
    for (const layer of page.layers ?? defaultDiagramLayers) {
      if (!usedLayers.has(layer.id)) continue;
      const id = nextLayerId(claimed);
      const label = layer.name ? page.name + ' · ' + layer.name : page.name;
      const copy = { id, name: previewPrefix(label || defaultName, maxLayerName) || null, locked: true };
      underlays.push(copy);
      claimed.push(copy);
      ids.set(layer.id, id);
    }
    const underlay = fixedDimensionLabels(visible, page.dimensionScale);
    const { copies } = cloneDiagramItems(compactDiagramGroups(withoutDrawingPageLinks(underlay)), objects, 0, 0);
    objects.push(...copies);
    overlay.push(...copies.map((item) => putOnLayer(item, ids.get(layerOf(item)))));
  }
  return overlay.length ? { ...board, layers: [...underlays, ...foregroundLayers], objects: [...overlay, ...board.objects] } : board;
}
