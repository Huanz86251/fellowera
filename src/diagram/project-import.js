import { maxDiagramLayers, putOnLayer } from './layers.js';
import { boundPoint, boxItem, clamp, compactDiagramGroups, diagramDefaults, edgeItem, maxDiagramLabel, maxDiagramObjects, parseDiagram, throughPort } from './model.js';
import { cleanPageName, makePage, pageBackgroundGroups, validatePageList } from './pages.js';
import { sourceIssue } from './source-xml.js';

const offsetPoint = ([x, y], [u, v]) => [x + u, y + v];

export function importedMembership(item, path, layer, groups) {
  let parent = 0;
  const ids = path.map((id) => {
    const key = JSON.stringify([layer, parent, id]);
    if (!groups.has(key)) groups.set(key, groups.size + 1);
    parent = groups.get(key);
    return parent;
  });
  return putOnLayer({ ...item, ...(ids.length && { groupIds: ids }) }, layer);
}

export function importedLayers(members, lockedName) {
  const groups = new Map(), layerList = [{ id: 0, name: null }];
  let locked = false;
  const objects = members.map(({ item, path, locked: fixed }) => {
    if (fixed !== locked) {
      locked = fixed;
      layerList.push({ id: layerList.length, name: locked ? lockedName?.() ?? 'Locked artwork' : null, ...(locked && { locked: true }) });
    }
    return importedMembership(item, path, layerList.at(-1).id, groups);
  });
  const layers = layerList.length > 1 && objects.every(({ layerId }) => layerId) ? layerList.slice(1) : layerList;
  if (layers.length > maxDiagramLayers) throw sourceIssue('capacity');
  return { objects: compactDiagramGroups(objects), layers };
}

function fitPages(pages) {
  const [limit] = boundPoint([Infinity, Infinity]);
  for (const group of pageBackgroundGroups(pages)) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    function include([x, y]) {
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
    for (const { objects, panels } of group) {
      for (const panel of panels ?? []) {
        include([panel.x, panel.y]);
        include([panel.x + panel.width, panel.y + panel.height]);
      }
      for (const item of objects) {
        if (item.kind === 'edge') {
          include(item.from.point); include(item.to.point);
          if (item.dimension?.vertex) include(item.dimension.vertex);
          for (const bend of item.waypoints ?? []) include(bend);
        } else if (item.kind === 'ink') {
          for (const point of item.points) include(point);
        } else {
          include([item.x, item.y]); include([item.x + item.width, item.y + item.height]);
        }
      }
    }
    if (left === Infinity) continue;
    if (![left, top, right, bottom].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e9) ||
        right - left > limit * 2 || bottom - top > limit * 2) throw sourceIssue('bounds');
    const dx = clamp(0, -limit - left, limit - right);
    const dy = clamp(0, -limit - top, limit - bottom);
    if (!dx && !dy) continue;
    const shift = (position) => offsetPoint(position, [dx, dy]);
    const moveBox = (box) => ({ ...box, x: box.x + dx, y: box.y + dy });
    for (const page of group) {
      if (page.panels) page.panels = page.panels.map(moveBox);
      page.objects = page.objects.map((item) => {
        if (item.kind === 'ink') return { ...item, points: item.points.map(([x, y, pressure]) => [...shift([x, y]), pressure]) };
        if (item.kind === 'edge') return {
          ...item, from: { ...item.from, point: shift(item.from.point) }, to: { ...item.to, point: shift(item.to.point) },
          ...(item.dimension?.vertex && { dimension: { ...item.dimension, vertex: shift(item.dimension.vertex) } }),
          ...(item.waypoints && { waypoints: item.waypoints.map(shift) }),
        };
        return moveBox(item);
      });
    }
  }
}

export function importedProject(name, pages, assets) {
  fitPages(pages);
  const activePageId = pages[0].id;
  validatePageList(pages, activePageId);
  for (const page of pages) {
    const normalized = parseDiagram(JSON.stringify({ ...page, format: 'strata-diagram', version: 1 }));
    page.objects = normalized.objects;
    page.layers = normalized.layers;
  }
  return { name, pages, activePageId, assets };
}

export function structuredTreeProject(name, { horizontal, width, height, font, nodes, edges }) {
  if (nodes.length + edges.length > maxDiagramObjects) throw sourceIssue('capacity');
  const title = cleanPageName(name);
  const boxes = nodes.map(({ x, y, label, detail }, index) => {
    const text = label + '\n' + detail;
    if (text.length > maxDiagramLabel) throw sourceIssue('label');
    const style = { ...diagramDefaults, fontSize: font, weight: 1.5, textColor: '#203b31',
      color: index === 0 ? '#5a947a' : '#86ad96', fill: index === 0 ? '#e4f3e8' : '#fbfefb' };
    return boxItem(index + 1, 'shape', 'rounded', { x, y, width, height }, style, text);
  });
  const style = { color: '#689781', weight: 1.6 };
  const connectors = edges.map(([parent, child], index) => {
    const from = throughPort(boxes[parent], horizontal ? 'right' : 'bottom');
    const to = throughPort(boxes[child], horizontal ? 'left' : 'top');
    return { ...edgeItem(boxes.length + index + 1, [from.point, to.point], style, [], 0, false,
      horizontal ? 'horizontal' : 'vertical'), from, to };
  });
  const page = makePage(title, { objects: [...boxes, ...connectors], settings: { tool: 'select', gridOn: false, hintDismissed: true } });
  return importedProject(title, [page], new Map());
}

export function importedDatabaseProject(name, result, fallback) {
  if (result.issue) return result;
  const title = cleanPageName(name) || fallback;
  const { objects, notes, tableCount, fieldCount, edgeCount, compositeCount } = result;
  const page = makePage(title, { objects, settings: { tool: 'select', gridOn: false, hintDismissed: true } });
  return { project: importedProject(title, [page], new Map()),
    reviews: new Map([[page.id, { summary: { tableCount, fieldCount, edgeCount, compositeCount } }]]), notes };
}
