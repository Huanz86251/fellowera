import { affinePoint } from '../pdf/affine.js';
import { fitImportedContour, importedBox } from './imported-geometry.js';
import { boxItem, clamp, diagramDefaults, edgeItem, maxDiagramLabel, maxEdgeWaypoints } from './model.js';
import { arcPathCommands, contourBounds, maxContourCommands, pathCommand, projectPathCommands } from './paths.js';
import { measureFigureText } from './scene.js';
import { readSvgPath } from './svg-path.js';
import { svgColor, svgFraction, svgLength, svgNumbers, svgPaintReference } from './svg-style.js';
import { validStrokeEnds } from './styles.js';
import { sourceIssue } from './source-xml.js';

const meanSize = ({ width, height }) => Math.hypot(width, height) / Math.SQRT2;
const xAxis = new Set(['x', 'x1', 'x2', 'cx', 'rx', 'width', 'dx']);
const yAxis = new Set(['y', 'y1', 'y2', 'cy', 'ry', 'height', 'dy']);
const sizedValue = (value, key, context) => svgLength(value, xAxis.has(key) ? context.width : yAxis.has(key) ? context.height : meanSize(context),
  context.paint['font-size']);
const axes = (matrix) => [Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3])];
const upright = ([a, b, c, d]) => a > 0 && d > 0 && Math.abs(b) < 1e-8 && Math.abs(c) < 1e-8;

function coordinate(node, key, context, fallback = 0) {
  if (node.attrs[key] === undefined) return fallback;
  const length = sizedValue(node.attrs[key], key, context);
  if (length === undefined) throw sourceIssue('svgGeometry', node.line);
  return length;
}

function pointCommands(points, closed) {
  if (points.length % 2 || points.length < 4) throw sourceIssue('svgGeometry');
  const commands = [];
  for (let i = 0; i < points.length; i += 2) commands.push(pathCommand(i ? 'L' : 'M', points[i], points[i + 1]));
  if (closed) commands.push(pathCommand('Z'));
  return commands;
}

function ellipseCommands(x, y, rx, ry) {
  return [pathCommand('M', x + rx, y),
    ...arcPathCommands([x, y], [rx, 0], [0, ry], 0, Math.PI * 2), pathCommand('Z')];
}

function svgRadii(name, at) {
  if (name === 'circle') {
    const r = at('r');
    return [r, r];
  }
  // Missing and negative radii use the opposite axis after resolving percentages. Zero is explicit.
  const radius = (axis) => {
    const value = at(axis, -1);
    return value < 0 ? null : value;
  };
  const rx = radius('rx'), ry = radius('ry');
  return [rx ?? ry ?? 0, ry ?? rx ?? 0];
}

function svgShape(node, context) {
  const { name, attrs } = node;
  const at = (key, fallback) => coordinate(node, key, context, fallback);
  if (name === 'path') {
    // Resolve relative coordinates before discarding moves without a segment. A zero-length stroke can still paint a dot.
    const path = readSvgPath(attrs.d ?? '');
    const commands = path.filter(({ type }, i) => type !== 'M' || (i + 1 < path.length && path[i + 1].type !== 'M'));
    return { commands };
  }
  if (name === 'line') return { commands: pointCommands([at('x1'), at('y1'), at('x2'), at('y2')], false) };
  if (name === 'polyline' || name === 'polygon') return { commands: pointCommands(svgNumbers(attrs.points, (maxContourCommands - 1) * 2), name === 'polygon') };
  if (name === 'rect') {
    const x = at('x'), y = at('y'), right = x + at('width'), bottom = y + at('height');
    if (right <= x || bottom <= y) return null;
    const [xRadius, yRadius] = svgRadii(name, at);
    const rx = clamp(xRadius, 0, (right - x) / 2), ry = clamp(yRadius, 0, (bottom - y) / 2);
    if (!rx || !ry) return { standard: 'rectangle', commands: pointCommands([x, y, right, y, right, bottom, x, bottom], true) };
    const arc = (u, v) => 'A ' + rx + ' ' + ry + ' 0 0 1 ' + u + ' ' + v;
    const d = `M ${x + rx} ${y} H ${right - rx} ${arc(right, y + ry)}
      V ${bottom - ry} ${arc(right - rx, bottom)} H ${x + rx} ${arc(x, bottom - ry)} V ${y + ry} ${arc(x + rx, y)} Z`;
    return { shape: 'rounded', connectable: true, commands: readSvgPath(d) };
  }
  const x = at('cx'), y = at('cy');
  const [rx, ry] = svgRadii(name, at);
  if (rx <= 0 || ry <= 0) return null;
  return { standard: 'ellipse', commands: ellipseCommands(x, y, rx, ry) };
}

// Zero-length edges cannot be routed. Keep the cap itself as an editable filled contour.
function penDotCommands(point, width, { paint, matrix, rootScale }) {
  const fixed = paint['vector-effect'] === 'non-scaling-stroke';
  const [x, y] = fixed ? affinePoint(matrix, point) : point;
  const r = width * (fixed ? rootScale : 1) / 2;
  const commands = paint['stroke-linecap'] === 'round' ? ellipseCommands(x, y, r, r) :
    pointCommands([x - r, y - r, x + r, y - r, x + r, y + r, x - r, y + r], true);
  return fixed ? commands : projectPathCommands(commands, matrix);
}

function ink(value, fallback, opacity, context) {
  const { paint, warn } = context;
  const fraction = svgFraction(opacity);
  if (fraction === 0) return 'none';
  const resolved = svgColor(value, paint.color);
  if (resolved === 'none') return resolved;
  if (fraction !== 1 || resolved === undefined) warn('svgPaint');
  return resolved ?? fallback;
}

// A straight stroke's area scales by |det(A)|, but its length depends on
// direction. Divide the area change by the length change to get its width
// perpendicular to the transformed line. For a bent path the editor has one
// weight, so use the aggregate lengths (control polygons for cubic curves).
function projectedStrokeScale(commands, [a, b, c, d]) {
  let original = 0, projected = 0, x, y, start;
  for (const { type, values } of commands) {
    if (type === 'M') {
      start = values;
      [x, y] = start;
      continue;
    }
    const points = type === 'Z' ? start : values;
    for (let i = 0; i < points.length; i += 2) {
      const dx = points[i] - x, dy = points[i + 1] - y;
      original += Math.hypot(dx, dy);
      projected += Math.hypot(a * dx + c * dy, b * dx + d * dy);
      x = points[i];
      y = points[i + 1];
    }
  }
  const area = Math.abs(a * d - b * c);
  return projected ? area * original / projected : Math.sqrt(area);
}

function shapePaint(node, context, dot, commands) {
  const { paint, warn, matrix } = context;
  const [sx, sy] = axes(matrix);
  const fill = node.name === 'line' ? 'none' : ink(paint.fill, '#d7dfe4', paint['fill-opacity'], context);
  const stroke = ink(paint.stroke, '#25323a', paint['stroke-opacity'], context);
  const sourceWeight = sizedValue(paint['stroke-width'], 'r', context) ?? 1;
  const hasLine = stroke !== 'none' && sourceWeight > 0;
  const fixed = paint['vector-effect'] === 'non-scaling-stroke';
  // A skew can have two equal-length axes that are no longer perpendicular.
  const distorted = !fixed && hasLine && !dot && (Math.abs(sx - sy) > .01 * Math.max(sx, sy) ||
    Math.abs(matrix[0] * matrix[2] + matrix[1] * matrix[3]) > .01 * sx * sy);
  const scale = fixed ? context.rootScale : distorted ? projectedStrokeScale(commands, matrix) : Math.sqrt(sx * sy);
  const scaled = sourceWeight * scale;
  if (hasLine && !dot && (scaled < 1 || scaled > 16 || distorted)) warn('svgStroke');
  let strokeStyle = 'solid';
  if (hasLine && paint['stroke-dasharray'] !== 'none') {
    const dash = paint['stroke-dasharray'].trim().split(/[\s,]+/).map((v) => sizedValue(v, 'r', context));
    if (dash.every((value) => Number.isFinite(value) && value >= 0) && dash.some(Boolean)) {
      strokeStyle = dash.length > 2 ? 'dash-dot' : dash[0] <= .7 * sourceWeight ? 'dot' : 'dash';
    }
    warn('svgStroke');
  }
  if (hasLine && svgLength(paint['stroke-dashoffset']) !== 0) warn('svgStroke');
  if (fill !== 'none' && paint['fill-rule'] !== 'nonzero') warn('svgPaint');
  const style = { ...diagramDefaults, color: hasLine ? stroke : fill, weight: clamp(scaled, 1, 16), strokeStyle, fill };
  if (hasLine) {
    const ends = { cap: paint['stroke-linecap'], join: paint['stroke-linejoin'], limit: Number(paint['stroke-miterlimit']) };
    if (!validStrokeEnds(ends)) warn('svgStroke');
    else if (ends.cap !== 'round' || ends.join !== 'round') style.strokeEnds = ends;
  }
  return { style, hasLine, sourceWeight };
}

function marker(value, context) {
  if (value === 'none') return 'none';
  const definition = context.definitions.get(svgPaintReference(value));
  if (definition?.name !== 'marker') { context.warn('svgReferences'); return 'none'; }
  const glyphs = definition.children.filter(({ name }) => name !== 'title' && name !== 'desc');
  const [glyph] = glyphs;
  context.warn('markers');
  if (glyphs.length !== 1) return 'triangle';
  const hollow = glyph.attrs.fill === 'none' || definition.attrs.fill === 'none';
  if (glyph.name === 'circle' || glyph.name === 'ellipse') return hollow ? 'circle' : 'dot';
  if (glyph.name === 'line') return 'bar';
  if (glyph.name === 'polygon' && svgNumbers(glyph.attrs.points, 24).length === 8) return hollow ? 'hollow-diamond' : 'diamond';
  return hollow ? glyph.name === 'polyline' || glyph.name === 'path' && !/z/i.test(glyph.attrs.d ?? '') ? 'open' : 'hollow' : 'triangle';
}

export function svgShapeItem(node, id, context) {
  const source = svgShape(node, context);
  if (!source || source.commands.length < 2) return null;
  const { matrix, paint, warn } = context;
  const point = source.commands[0].values;
  const dot = source.commands.every(({ type, values }, index) => !index ||
    type !== 'M' && values.every((value, i) => value === point[i % 2]));
  const { style, hasLine, sourceWeight } = shapePaint(node, context, dot, source.commands);
  if (!hasLine && style.fill === 'none') return null;
  if (dot) {
    if (!hasLine || !['round', 'square'].includes(paint['stroke-linecap'])) return null;
    style.fill = style.color;
  }
  const commands = dot ? penDotCommands(point, sourceWeight, context) : projectPathCommands(source.commands, matrix);
  const extent = contourBounds([{ commands }]);
  const [x, y, right, bottom] = extent;
  if (!extent.every(Number.isFinite)) throw sourceIssue('svgGeometry', node.line);
  const straight = hasLine && style.fill === 'none' && commands[0].type === 'M' && commands.slice(1).every(({ type }) => type === 'L');
  if (straight && commands.length <= maxEdgeWaypoints + 2) {
    const route = commands.map(({ values }) => values).filter((position, i, all) => !i ||
      position.some((value, axis) => value !== all[i - 1][axis]));
    if (route.length < 2) return null;
    const startMarker = marker(paint['marker-start'], context), endMarker = marker(paint['marker-end'], context);
    if (paint['marker-mid'] !== 'none') warn('markers');
    const item = edgeItem(id, [route[0], route.at(-1)], style, [], 0, endMarker !== 'none');
    return { item: { ...item, sourceOrder: true, startMarker, endMarker, ...(route.length > 2 && { waypoints: route.slice(1, -1) }) },
      extent, inferPorts: startMarker !== 'none' || endMarker !== 'none' };
  }
  if (paint['marker-start'] !== 'none' || paint['marker-end'] !== 'none' || paint['marker-mid'] !== 'none') warn('svgCurveMarkers');
  const box = importedBox(extent, warn);
  const standard = source.standard && upright(matrix) && right - x >= 16 && bottom - y >= 16 && hasLine;
  const contours = standard ? undefined : [fitImportedContour(commands, box, Math.max(16, right - x), Math.max(16, bottom - y), hasLine && !dot ? 'outline' : 'fill')];
  const item = boxItem(id, 'shape', source.standard ?? source.shape ?? 'rectangle', box, style);
  return { item: { ...item, ...(contours && { contours }) }, extent, connectable: Boolean(source.standard || source.connectable ||
    style.fill !== 'none' && commands.some(({ type }) => type === 'Z')) };
}

function textCoordinate(attrs, key, context) {
  const value = attrs[key];
  if (value === undefined) return undefined;
  const first = value.trim().split(/[\s,]+/);
  if (first.length > 1) context.warn('svgText');
  return sizedValue(first[0], key, context);
}

export function svgTextItems(node, context, styleFor, nextId) {
  const { matrix, warn } = context;
  const [sx, sy] = axes(matrix);
  if (!upright(matrix) || Math.abs(sx - sy) > .01 * Math.max(sx, sy)) warn('svgText');
  const lines = [];
  let x = 0, y = 0, line;
  let foldedSpacing = false;
  function walk(text, paint, ancestors, root, inheritedSpace, transparent = false) {
    const xmlSpace = text.xmlSpace ?? inheritedSpace;
    if (paint.display === 'none') return;
    // Unpainted glyphs still advance the cursor. A child can restore fill or
    // visibility, but cannot undo a fully transparent parent group.
    const opacity = svgFraction(paint.opacity);
    const suppressed = transparent || opacity === 0;
    const visible = !suppressed && paint.visibility === 'visible';
    if (!suppressed && (opacity !== 1 || paint['clip-path'] !== 'none' || paint.mask !== 'none' || paint.filter !== 'none')) warn('svgEffects');
    const typed = { ...context, paint };
    const at = (key) => textCoordinate(text.attrs, key, typed);
    const dx = at('dx') ?? 0, dy = at('dy') ?? 0;
    const position = [at('x'), at('y')];
    // Only absolute positioning starts a new anchored chunk. Relative dy
    // changes the running baseline without splitting the horizontal advance.
    y = (position[1] ?? y) + dy;
    if (root || position.some((value) => value !== undefined)) {
      x = position[0] ?? (line ? line.x + line.width / sx : x);
      line = { x: x + dx, anchor: paint['text-anchor'], rtl: paint.direction === 'rtl', width: 0, runs: [] };
      lines.push(line);
    } else line.width += dx * sx;
    if (text.attrs.rotate || text.attrs.textlength || paint['dominant-baseline'] !== 'auto' || paint['alignment-baseline'] !== 'auto' ||
        paint['letter-spacing'] !== 'normal' || paint['word-spacing'] !== 'normal' || paint.stroke !== 'none' ||
        paint['font-family'] && !/^(Arial|sans-serif)(?:\s*,.*)?$/i.test(paint['font-family'])) warn('svgText');
    const size = paint['font-size'] * sy;
    if (size > 0 && (size < 10 || size > 72)) warn('svgText');
    const fontSize = clamp(size, 10, 72);
    const color = visible && size > 0 ? ink(paint.fill, '#25323a', paint['fill-opacity'], typed) : 'none';
    const style = { ...diagramDefaults, color, fontSize, bold: paint['font-weight'] === 'bold' || Number(paint['font-weight']) >= 600,
      italic: /^(italic|oblique)/.test(paint['font-style']), underline: paint['text-decoration'].includes('underline') };
    for (const value of text.content ?? []) {
      if (typeof value !== 'string') {
        if (value.name === 'tspan' || value.name === 'a') {
          const parents = [...ancestors, text];
          walk(value, styleFor(value, paint, parents), parents, false, xmlSpace, suppressed);
        } else if (value.name !== 'title' && value.name !== 'desc') warn('svgText');
        continue;
      }
      // A child can restore a positive size. Only the zero-size glyphs have no advance.
      if (size <= 0) continue;
      const normalized = value.replace(/\s+/g, ' ');
      const prior = line.runs.at(-1);
      const content = !prior || prior.text.endsWith(' ') ? normalized.trimStart() : normalized;
      if (visible && !foldedSpacing && xmlSpace === 'preserve' && content !== value.replace(/[\t\r\n]/g, ' ')) foldedSpacing = true;
      if (!content) continue;
      let part = '';
      function push() {
        const width = measureFigureText(part, fontSize, style);
        line.runs.push({ text: part, y, offset: line.width, width, style, visible: color !== 'none' });
        line.width += width;
        part = '';
      }
      for (const char of content) {
        if (part.length + char.length > maxDiagramLabel) { warn('svgText'); push(); }
        part += char;
      }
      if (part) push();
    }
  }
  const inheritedSpace = context.ancestors.findLast(({ xmlSpace }) => xmlSpace)?.xmlSpace;
  walk(node, context.paint, context.ancestors, true, inheritedSpace);
  const items = lines.flatMap(({ x, width, anchor, rtl, runs }) => {
    const shift = anchor === 'middle' ? width / 2 : (anchor === 'end') !== rtl ? width : 0;
    return runs.filter(({ text, visible }) => visible && text.trim()).map((run) => {
      const [start, baseline] = affinePoint(matrix, [x, run.y]);
      const label = run.text.trim();
      const leading = measureFigureText(run.text.slice(0, run.text.indexOf(label)), run.style.fontSize, run.style);
      const labelWidth = measureFigureText(label, run.style.fontSize, run.style);
      const offset = rtl ? width - run.offset - run.width : run.offset;
      const center = start - shift + offset + leading + labelWidth / 2;
      const boxWidth = clamp(labelWidth / .86 + 4, 16, 2400), height = Math.max(20, run.style.fontSize * 1.6);
      const box = { x: center - boxWidth / 2, y: baseline - height / 2 - run.style.fontSize * .34, width: boxWidth, height };
      return { item: boxItem(nextId(), 'text', null, box, run.style, label), editableCaption: runs.length === 1 && upright(matrix) && anchor === 'middle',
        center, baseline, labelWidth };
    });
  });
  if (foldedSpacing && items.length) warn('svgTextSpacing');
  return items;
}

export function svgImageBox(node, context) {
  if (!upright(context.matrix)) { context.warn('svgImages'); return null; }
  const x = coordinate(node, 'x', context), y = coordinate(node, 'y', context);
  const width = coordinate(node, 'width', context), height = coordinate(node, 'height', context);
  if (width <= 0 || height <= 0) return null;
  return importedBox([...affinePoint(context.matrix, [x, y]), ...affinePoint(context.matrix, [x + width, y + height])], context.warn);
}
