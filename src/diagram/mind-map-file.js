import { drawioColor } from './drawio-style.js';
import { drawingSourceLimit } from './embedded-drawing.js';
import { assembleMindMap } from './mind-map-drawing.js';
import { clipMapText, mapCaption, mapRichText } from './mind-map-text.js';
import { foldedMindMap } from './mind-map.js';
import { clamp, maxDiagramObjects } from './model.js';
import { cleanPageName, makePage } from './pages.js';
import { displayName } from './project-file.js';
import { importedProject } from './project-import.js';
import { decodeSourceXml, readSourceXml, sourceIssue } from './source-xml.js';

const shapeNames = new Map([['bubble', 'rounded'], ['rectangle', 'rectangle'], ['oval', 'ellipse'],
  ['wide_hexagon', 'hexagon'], ['hexagon', 'hexagon'], ['diamond', 'diamond']]);
const mapTag = (entry, name) => entry?.name === name && !entry.namespace;
const enabled = (value) => value?.toLowerCase() === 'true' || value === '1';
function paintColor(value, warn, line) {
  if (value === undefined) return undefined;
  if (/^#[\da-f]{8}$/i.test(value)) {
    warn('mmStyles', line);
    return value.slice(0, 7).toLowerCase();
  }
  const color = drawioColor(value);
  if (!color) warn('mmStyles', line);
  return color;
}

function numericStyle(value, min, max, warn, line) {
  if (value === undefined) return undefined;
  const size = Number(value);
  if (!Number.isFinite(size) || size < min || size > max) warn('mmStyles', line);
  return Number.isFinite(size) ? clamp(size, min, max) : undefined;
}

function appearance(entry, warn) {
  const { attrs, children, line } = entry;
  const font = children.find((child) => mapTag(child, 'font'))?.attrs ?? {};
  const shape = shapeNames.get(attrs.style);
  if (attrs.style && !shape || attrs.style_ref || attrs.localized_style_ref || attrs.text_align ||
      attrs.numbered || attrs.hgap_quantity || attrs.vshift_quantity || attrs.vgap_quantity ||
      attrs.format && attrs.format !== 'plain' || font.name ||
      children.some((child) => ['icon', 'edge', 'cloud', 'hook'].includes(child.name))) warn('mmStyles', line);
  const fill = paintColor(attrs.background_color, warn, line);
  const textColor = paintColor(attrs.color, warn, line);
  const fontSize = numericStyle(font.size, 10, 72, warn, line);
  const style = { ...(shape && { shape }), ...(fill && { fill }), ...(textColor && textColor !== 'none' && { textColor }),
    ...(fontSize && { fontSize }) };
  if (fill && fill !== 'none' && !style.textColor) {
    const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(fill.slice(at, at + 2), 16));
    style.textColor = .299 * red + .587 * green + .114 * blue > 150 ? '#263e35' : '#ffffff';
  }
  for (const key of ['bold', 'italic', 'underline']) if (font[key] !== undefined) style[key] = enabled(font[key]);
  return style;
}

function arrowMarker(value, fallback, warn, line) {
  if (value === undefined) return fallback;
  if (value.toUpperCase() === 'NONE') return 'none';
  if (value.toUpperCase() !== 'DEFAULT') warn('mmConnectorStyle', line);
  return 'triangle';
}

function linkFrom(source, entry, warn) {
  const { attrs, line } = entry;
  const color = paintColor(attrs.color, warn, line);
  const weight = numericStyle(attrs.width, 1, 16, warn, line);
  const labels = [attrs.source_label, attrs.middle_label, attrs.target_label].filter(Boolean);
  const label = labels.join(' · ');
  if (attrs.shape || attrs.startinclination || attrs.endinclination || attrs.transparency && attrs.transparency !== '255' ||
      labels.length > 1 || label.length > 160) warn('mmConnectorStyle', line);
  const endMarker = arrowMarker(attrs.endarrow, 'triangle', warn, line);
  return { source, target: attrs.destination, line, label: clipMapText(label, 160), arrow: endMarker !== 'none',
    style: { color: color && color !== 'none' ? color : '#546479', ...(weight && { weight }),
      strokeStyle: attrs.dash ? 'dash' : 'solid', startMarker: arrowMarker(attrs.startarrow, 'none', warn, line), endMarker } };
}

function readMap(source, names) {
  const xml = readSourceXml(source, { limit: drawingSourceLimit, orderedText: true });
  if (!mapTag(xml, 'map') || xml.attrs.version && !/^(?:freeplane\s+)?\d+(?:\.\d+){0,3}$/i.test(xml.attrs.version)) {
    throw sourceIssue('mmFormat', xml?.line);
  }
  const roots = xml.children.filter((entry) => mapTag(entry, 'node'));
  if (roots.length !== 1) throw sourceIssue('mmFormat', xml.line);
  const notes = new Map(), ids = new Map(), crossLinks = [];
  let topicCount = 0;
  function warn(code, line) {
    const note = notes.get(code);
    if (note) note.count++;
    else notes.set(code, { code, line, count: 1 });
  }
  function visit(entry, depth) {
    const { attrs, children, line } = entry;
    const id = ++topicCount;
    if (2 * topicCount - 1 > maxDiagramObjects) throw sourceIssue('capacity', line);
    if (attrs.id) {
      if (ids.has(attrs.id)) throw sourceIssue('mmIds', line);
      ids.set(attrs.id, id);
    }
    const text = children.filter((child) => mapTag(child, 'richcontent'));
    const title = text.find((child) => child.attrs.type?.toUpperCase() === 'NODE');
    const protectedTopic = Boolean(attrs.encrypted_content);
    if (protectedTopic) warn('mmProtected', line);
    if (attrs.link) warn('mmLinks', line);
    if (attrs.object) warn('mmResources', line);
    const original = (title ? mapRichText(title, warn) : attrs.text?.trim()) ||
      (protectedTopic ? names.protectedTopic ?? 'Protected topic' : '');
    const textNotes = text.filter(({ attrs }) => ['NOTE', 'DETAILS'].includes(attrs.type?.toUpperCase()))
      .map((child) => mapRichText(child, warn));
    const caption = mapCaption(original, [...textNotes,
      protectedTopic ? names.protectedNote ?? 'Open the original file to unlock this topic.' : ''], warn, line);
    for (const link of children.filter((child) => mapTag(child, 'arrowlink'))) crossLinks.push(linkFrom(id, link, warn));
    const position = attrs.position?.toLowerCase();
    const side = depth === 1 && ['left', 'right'].includes(position) ? position : undefined;
    if (attrs.position && !side) warn('mmStyles', line);
    const descendants = children.filter((child) => mapTag(child, 'node')).map((child) => visit(child, depth + 1));
    return { id, side, ...caption,
      folded: enabled(attrs.folded), appearance: appearance(entry, warn), children: descendants };
  }
  const root = visit(roots[0], 0);
  const links = crossLinks.flatMap(({ target, line, ...link }) => {
    if (ids.has(target)) return [{ ...link, target: ids.get(target) }];
    warn('mmMissingLinks', line);
    return [];
  });
  if (2 * topicCount - 1 + links.length > maxDiagramObjects) throw sourceIssue('capacity');
  const onLeft = root.children.filter(({ side }) => side === 'left').length;
  const layout = onLeft === 0 ? 'right' : onLeft === root.children.length ? 'left' : 'balanced';
  const objects = assembleMindMap(root, layout, links);
  if (!objects) throw sourceIssue('bounds');
  return { root, objects, notes: [...notes.values()], summary: { topicCount, linkCount: links.length,
    hiddenCount: foldedMindMap(objects).hidden.size } };
}

export async function readMindMapFile(file, signal, names = {}) {
  signal.throwIfAborted();
  try {
    if (file.size > drawingSourceLimit) throw sourceIssue('size');
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    let source;
    try { source = decodeSourceXml(bytes); }
    catch { throw sourceIssue('encoding'); }
    const { root, objects, notes, summary } = readMap(source, names);
    const name = displayName(file.name.replace(/\.mm$/i, ''), names.drawing);
    const page = makePage(cleanPageName(root.label) || cleanPageName(name), { objects,
      settings: { tool: 'select', hintDismissed: true, gridOn: false } });
    return { project: importedProject(name, [page], new Map()), outline: root, notes, summary };
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}
