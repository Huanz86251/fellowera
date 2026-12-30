import { previewPrefix } from '../shared/text-segments.js';
import { affineBounds, composeAffine } from '../pdf/affine.js';
import { embeddedRasterAssets } from './imported-raster.js';
import { boxItem, diagramDefaults, maxDiagramNote, maxDiagramObjects, nearestPort } from './model.js';
import { cleanPageName, makePage } from './pages.js';
import { importedLayers, importedProject } from './project-import.js';
import { decodeSourceXml, readSourceXml, sourceIssue } from './source-xml.js';
import { svgImageBox, svgShapeItem, svgTextItems } from './svg-elements.js';
import { identitySvg, readSvgTransform, svgFraction, svgLength, svgPaint, svgReference, svgRules, svgViewport } from './svg-style.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
export const maxSvgSourceBytes = 4 * 1024 * 1024;
const shapes = new Set(['rect', 'circle', 'ellipse', 'path', 'line', 'polygon', 'polyline']);
const definitionsOnly = new Set(['defs', 'style', 'title', 'desc', 'metadata', 'marker', 'linearGradient', 'radialGradient',
  'pattern', 'mask', 'filter', 'clipPath', 'stop', 'symbol']);

function compatibleCaption(previous, caption, group) {
  const { item, center, baseline, labelWidth, editableCaption } = caption;
  const box = previous?.item;
  if (!editableCaption || !previous?.connectable || previous.path !== group || box.label || box.contours && box.shape === 'rectangle' ||
      Math.abs(center - box.x - box.width / 2) > 3 || labelWidth > box.width * .86 || item.fontSize * 1.19 > box.height * .86 ||
      Math.abs(baseline - box.y - box.height / 2 - item.fontSize * .34) > Math.max(3, item.fontSize * .2)) return false;
  const { label, fontSize, color, bold, italic, underline } = item;
  previous.item = { ...box, label, fontSize, textColor: color, bold, italic, underline };
  return true;
}

function fittedRaster(box, asset, rawAlign) {
  const [alignment, cover] = (rawAlign ?? 'xMidYMid').trim().split(/\s+/);
  if (alignment === 'none') return box;
  if (cover === 'slice') return null;
  const ratio = Math.min(box.width / asset.width, box.height / asset.height);
  const width = Math.max(16, asset.width * ratio);
  const height = Math.max(16, asset.height * ratio);
  const offset = (axis) => alignment.includes(axis + 'Min') ? 0 : alignment.includes(axis + 'Max') ? 1 : .5;
  return { x: box.x + (box.width - width) * offset('x'), y: box.y + (box.height - height) * offset('Y'), width, height };
}

function resolvePorts(members, scale) {
  const anchors = members.filter(({ connectable }) => connectable).map(({ item }) => item);
  const threshold = Math.max(.3, 2 * scale);
  function onlyPort(point) {
    const matches = anchors.map((item) => nearestPort([item], point, threshold, null, { outlineRatios: true })).filter(Boolean);
    return matches.length === 1 ? matches[0].port : null;
  }
  const inferred = [];
  for (const member of members) {
    if (!member.inferPorts) continue;
    const { item } = member;
    const from = onlyPort(item.from.point), to = onlyPort(item.to.point);
    if (!from || !to || from.id === to.id) continue;
    member.item = { ...item, from: { ...item.from, port: from }, to: { ...item.to, port: to } };
    inferred.push(item.id);
  }
  return inferred;
}

function sourceDocument(bytes) {
  if (!bytes.length || bytes.length > maxSvgSourceBytes) throw sourceIssue('svgSize');
  let text;
  try { text = decodeSourceXml(bytes); }
  catch { throw sourceIssue('encoding'); }
  const root = readSourceXml(text, { limit: maxSvgSourceBytes, orderedText: true });
  if (root?.name !== 'svg' || root.namespace && root.namespace !== svgNamespace) throw sourceIssue('format', root?.line);
  return root;
}

async function makeSvgProject(root, basename, signal, labels) {
  const definitions = new Map(), styles = [], notes = new Map();
  const members = [], referenced = new Set();
  const raster = embeddedRasterAssets(signal);
  let lastId = 0, groupNumber = 0, visits = 0;
  const id = () => ++lastId;
  function note(code, node) {
    if (!notes.has(code)) notes.set(code, { code, count: 0, line: node?.line });
    notes.get(code).count++;
  }
  function index(node) {
    if (node.namespace && node.namespace !== svgNamespace) return;
    if (node.attrs.id) {
      if (definitions.has(node.attrs.id)) { definitions.set(node.attrs.id, null); note('svgReferences', node); }
      else definitions.set(node.attrs.id, node);
    }
    if (node.name === 'style') styles.push(node);
    for (const child of node.children) index(child);
  }
  index(root);
  const rules = svgRules(styles, note);
  const styleFor = (node, parent, ancestors) => svgPaint(node, parent, ancestors, rules);
  const rootPaint = styleFor(root, {}, []);
  const viewport = svgViewport(root.attrs, undefined, rootPaint['font-size']);
  const scale = Math.min(1, 2200 / viewport.displayWidth, 1600 / viewport.displayHeight);
  if (scale < 1) note('svgSizes', root);
  const rootMatrix = [scale, 0, 0, scale, 0, 0];
  const rootGroup = [];

  function add(member, path) {
    if (members.length >= maxDiagramObjects) throw sourceIssue('capacity');
    members.push({ ...member, path, locked: false });
  }

  async function walk(node, settings, force = false) {
    signal.throwIfAborted();
    if (++visits > 8000) throw sourceIssue('svgComplex', node.line);
    if (node.namespace && node.namespace !== svgNamespace) { note('svgObjects', node); return; }
    if (definitionsOnly.has(node.name) && !force) return;
    if (node.name === 'script' || node.name === 'switch' || node.name === 'foreignObject' || node.name.startsWith('animate') ||
        node.name === 'set') { note('svgObjects', node); return; }
    const { ancestors, path } = settings;
    const paint = settings.top ? rootPaint : styleFor(node, settings.paint, ancestors);
    if (paint.display === 'none' || svgFraction(paint.opacity) === 0) return;
    const warn = (code) => note(code, node);
    if (svgFraction(paint.opacity) !== 1 || paint['clip-path'] !== 'none' || paint.mask !== 'none' || paint.filter !== 'none' ||
        paint['mix-blend-mode'] !== 'normal' || paint['paint-order'] !== 'normal') warn('svgEffects');
    let context = { ...settings, paint, warn };
    try {
      const transform = readSvgTransform(node.attrs.transform);
      const matrix = composeAffine(settings.matrix, transform);
      if (!matrix.every((value) => Number.isFinite(value) && Math.abs(value) < 1e9)) throw sourceIssue('svgGeometry', node.line);
      if (matrix[0] * matrix[3] === matrix[1] * matrix[2]) return;
      context = { ...context, matrix };
      if (node.name === 'svg' || node.name === 'symbol') {
        const page = settings.top ? viewport : svgViewport(node.attrs, settings, paint['font-size']);
        const clip = affineBounds(matrix, page.pixels);
        context = { ...context, width: page.width, height: page.height, matrix: composeAffine(matrix, page.matrix),
          clips: node.attrs.overflow === 'visible' ? settings.clips : [...settings.clips, clip] };
        if (page.slice) warn('svgEffects');
      }
      if (node.name === 'use') {
        const target = definitions.get(svgReference(node.attrs.href));
        if (!target || referenced.has(target) || referenced.size >= 16) { warn('svgReferences'); return; }
        const x = svgLength(node.attrs.x, context.width, paint['font-size']) ?? 0;
        const y = svgLength(node.attrs.y, context.height, paint['font-size']) ?? 0;
        // A use translates its instance. Only width and height override the referenced viewport.
        const copy = target.name === 'symbol' || target.name === 'svg' ?
          { ...target, attrs: { ...target.attrs, width: node.attrs.width ?? target.attrs.width, height: node.attrs.height ?? target.attrs.height } } : target;
        if (definitionsOnly.has(target.name) && target.name !== 'symbol') { warn('svgReferences'); return; }
        referenced.add(target);
        try { await walk(copy, { ...context, top: false, matrix: composeAffine(matrix, [1, 0, 0, 1, x, y]),
          ancestors: [...ancestors, node], path: [...path, ++groupNumber] }, true); }
        finally { referenced.delete(target); }
        return;
      }
      if (node.name === 'g' || node.name === 'svg' || node.name === 'a' || node.name === 'symbol') {
        if (node.name === 'a' && node.attrs.href) warn('svgReferences');
        const childPath = node.name === 'g' ? [...path, ++groupNumber] : path;
        for (const child of node.children) await walk(child, { ...context, top: false, ancestors: [...ancestors, node], path: childPath });
        return;
      }
      if (paint.visibility !== 'visible' && node.name !== 'text') return;
      if (node.name === 'text') {
        for (const text of svgTextItems(node, context, styleFor, id)) if (!compatibleCaption(members.at(-1), text, path)) add(text, path);
      } else if (node.name === 'image') {
        const box = svgImageBox(node, context);
        if (!box) return;
        const asset = await raster.image(node.attrs.href, node.attrs.href);
        const intended = asset && fittedRaster(box, asset, node.attrs.preserveaspectratio);
        if (intended) add({ item: { ...boxItem(id(), 'image', null, intended, diagramDefaults), asset: asset.id } }, path);
        else warn('svgImages');
      } else if (shapes.has(node.name)) {
        const shape = svgShapeItem(node, id(), { ...context, definitions });
        if (shape) {
          const { item } = shape;
          const description = node.children.find(({ name }) => name === 'desc') ?? node.children.find(({ name }) => name === 'title');
          if (description?.body.trim() && item.kind === 'shape') item.note = previewPrefix(description.body.trim(), maxDiagramNote);
          const [lx, ty, rx, by] = shape.extent;
          if (context.clips.some(([x, y, right, bottom]) => rx < x || lx > right || by < y || ty > bottom)) return;
          if (context.clips.some(([x, y, right, bottom]) => lx < x - .05 || ty < y - .05 || rx > right + .05 ||
              by > bottom + .05)) warn('svgEffects');
          add(shape, path);
        }
      } else warn('svgObjects');
    } catch (error) {
      const issue = error.sourceIssue;
      if (['svgGeometry', 'svgPath', 'svgPathSize'].includes(issue?.code)) note(issue.code, node);
      else throw error;
    }
  }
  await walk(root, { ...viewport, matrix: rootMatrix, rootScale: scale, top: true, paint: {}, ancestors: [], path: rootGroup, clips: [] });
  if (!members.length) return { issue: { code: 'svgEmpty' }, notes: [...notes.values()] };
  const inferred = resolvePorts(members, scale);
  const { objects, layers } = importedLayers(members);
  const name = cleanPageName(basename) || labels?.drawing || 'SVG drawing';
  const page = makePage(name, { objects, layers, settings: { tool: 'select', gridOn: false, hintDismissed: true } });
  const summary = { shapeCount: 0, textCount: 0, edgeCount: 0, imageCount: 0 };
  for (const item of objects) {
    summary[item.kind + 'Count']++;
    if (item.kind === 'shape' && item.label) summary.textCount++;
  }
  const frame = { x: 0, y: 0, width: viewport.displayWidth * scale, height: viewport.displayHeight * scale };
  return { project: importedProject(name, [page], raster.assets), notes: [...notes.values()], summary, inferred, frame };
}

export async function readSvgFile(file, signal, labels) {
  try {
    signal.throwIfAborted();
    if (file.size > maxSvgSourceBytes) throw sourceIssue('svgSize');
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    return await makeSvgProject(sourceDocument(bytes), file.name.replace(/\.svg$/i, ''), signal, labels);
  } catch (error) {
    signal.throwIfAborted();
    return { issue: error.sourceIssue ?? { code: 'read' }, notes: [] };
  }
}

export function svgFreeEndpoints(project, inferred) {
  const ids = new Set(inferred);
  return { ...project, pages: project.pages.map((page) => ({ ...page,
    objects: page.objects.map((item) => ids.has(item.id) ? { ...item, from: { point: item.from.point }, to: { point: item.to.point } } : item) })) };
}
