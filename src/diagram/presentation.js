import { imageClipPath } from './image-crop.js';
import { rotateImagePort, unorientedImagePoint, unrotatedImageFrame, wrapImageRotation } from './image-orientation.js';
import { databaseRelationText } from './database-links.js';
import { pointBounds } from '../shared/ink.js';
import { shapeGeometry, shapesById } from './catalog.js';
import { figureHierarchy, figureScene, worksheetExportText, worksheetTableGeometry } from './scene.js';
import { indexWorksheetMerges } from '../spreadsheet/merge-ranges.js';
import { laneKey, partitionSwimlaneFigures } from './swimlanes.js';
import { withBackgroundLayers } from './background.js';
import { anchoredLabelRows, resolveEnd, shapeMap, throughPort } from './model.js';
import { pathCommands } from './paths.js';
import { packPresentation } from './presentation-package.js';
import { arrowMotionPath, materialFill, slideMotion } from './presentation-effects.js';
import { drawingPageDestination } from './page-links.js';
import { edgeMarkers, hiddenShaft, isRelationshipMarker, markerPath, relationshipMarkers } from './styles.js';
import { worksheetBorderAppearance } from './worksheet-borders.js';
import { createWorksheetCellMedia, worksheetCellAppearance } from './worksheet-cell-artwork.js';
import { xmlAttribute, xmlText } from './xml.js';

const inch = 914400;
const widescreen = { width: inch * 40 / 3, height: inch * 7.5 };
const sideAngles = { top: 16200000, left: 10800000, bottom: 5400000, right: 0 };
const oppositeSide = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
// Connection site indices are zero-based in DrawingML preset geometry.
const boxSites = { top: 0, left: 1, bottom: 2, right: 3 };
const ellipseSites = { top: 0, left: 2, bottom: 4, right: 6 };
const presets = {
  rectangle: ['rect', boxSites], rounded: ['roundRect', boxSites], diamond: ['diamond', boxSites],
  ellipse: ['ellipse', ellipseSites], triangle: ['triangle', { top: 0, left: 1, bottom: 3, right: 5 }],
};
const presetDashes = { dash: 'dash', dot: 'sysDot', 'dash-dot': 'dashDot' };
const presetMarkers = { none: 'none', triangle: 'triangle', open: 'arrow', classic: 'stealth', diamond: 'diamond', dot: 'oval' };
const usesMarkerShape = (marker) => marker === 'cross' || isRelationshipMarker(marker);
const pathTags = { M: 'moveTo', L: 'lnTo', C: 'cubicBezTo' };
const portKey = ({ side, ratio, fixed }) => fixed ? side + ':fixed:' + fixed.join(',') : side + ':' + ratio;
const fill = (value) => value === 'none' ? '<a:noFill/>' : `<a:solidFill><a:srgbClr val="${value.slice(1).toUpperCase()}"/></a:solidFill>`;
const pathFill = (part) => part.gradient ? materialFill(part.gradient) : fill(part.fill);
function geometry(preset, adjustment) {
  const guides = adjustment === undefined ? '<a:avLst/>' :
    `<a:avLst><a:gd name="adj1" fmla="val ${Math.round(adjustment * 100_000)}"/></a:avLst>`;
  return `<a:prstGeom prst="${preset}">${guides}</a:prstGeom>`;
}
function idName(id, name, link, description) {
  const properties = `id="${id}" name="${xmlAttribute(name)}"` + (description ? ' descr="' + xmlAttribute(description) + '"' : '');
  if (!link) return `<p:cNvPr ${properties}/>`;
  return `<p:cNvPr ${properties}><a:hlinkClick r:id="rId${link.relation}" action="ppaction://hlinksldjump"
    tooltip="${xmlAttribute(link.name)}"/></p:cNvPr>`;
}
const groupedName = (name, item) => `${name} ${item.id}`;
const points = (fontSize, scale) => Math.max(100, Math.round(fontSize * scale / 127));

export function presentationLayout(box, size) {
  if (size === 'drawing') {
    // Keep the drawing's aspect within PowerPoint's minimum slide dimensions.
    const scale = Math.min(widescreen.width / box.width, widescreen.height / box.height);
    return { width: Math.max(inch, Math.round(box.width * scale)), height: Math.max(inch, Math.round(box.height * scale)) };
  }
  return widescreen;
}

function coordinateSystem(box, { width, height }) {
  const scale = Math.min(width / box.width, height / box.height);
  const x = (width - box.width * scale) / 2 - box.x * scale;
  const y = (height - box.height * scale) / 2 - box.y * scale;
  return { scale, x, y, length: (distance) => Math.round(distance * scale) };
}

function transform(rect, units, tag = 'a:xfrm', group = false) {
  const x = Math.round(rect.x * units.scale + units.x);
  const y = Math.round(rect.y * units.scale + units.y);
  const w = Math.max(1, units.length(rect.width));
  const h = Math.max(1, units.length(rect.height));
  const offset = `x="${x}" y="${y}"`;
  const extent = `cx="${w}" cy="${h}"`;
  return `<${tag}${rect.rotation ? ` rot="${rect.rotation}"` : ''}${rect.flipH ? ' flipH="1"' : ''}${rect.flipV ? ' flipV="1"' : ''}>
    <a:off ${offset}/><a:ext ${extent}/>${group ? `<a:chOff ${offset}/><a:chExt ${extent}/>` : ''}</${tag}>`;
}

function stroke(part, units, pattern, endings) {
  if (part.stroke === 'none') return '<a:ln><a:noFill/></a:ln>';
  const dash = presetDashes[pattern];
  const attributes = pattern === 'double' ? ' cmpd="dbl"' : '';
  const markers = endings ? ['head', 'tail'].map((tag, i) =>
    `<a:${tag}End type="${endings[i]}" w="med" len="med"/>`).join('') : '';
  const ends = part.strokeEnds;
  const cap = ends?.cap === 'butt' ? 'flat' : ends?.cap === 'square' ? 'sq' : 'rnd';
  const join = ends?.join === 'miter' ? `<a:miter lim="${Math.round(ends.limit * 100000)}"/>` :
    ends?.join === 'bevel' ? '<a:bevel/>' : '<a:round/>';
  return `<a:ln w="${Math.max(1, units.length(part.width))}" cap="${cap}"${attributes}>${fill(part.stroke)}
    <a:prstDash val="${dash ?? 'solid'}"/>${join}${markers}</a:ln>`;
}

function runProperties(line, units, hideText) {
  // Direction belongs to the paragraph. A text run's proofing language is unknown.
  const { value, fontSize, bold, italic, underline, color, fontFace, strike } = line;
  const eastAsian = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value) ? 'Yu Gothic' :
    /\p{Script=Hangul}/u.test(value) ? 'Malgun Gothic' : 'Microsoft YaHei';
  const complex = /\p{Script=Devanagari}/u.test(value) ? 'Nirmala UI' : 'Arial';
  const underscoring = underline === 'double' ? 'dbl' : underline ? 'sng' : 'none';
  const face = fontFace && xmlText(fontFace);
  const textFill = hideText ? '<a:solidFill><a:srgbClr val="' + color.slice(1).toUpperCase() + '"><a:alpha val="0"/></a:srgbClr></a:solidFill>' : fill(color);
  return `sz="${points(fontSize, units.scale)}" b="${bold ? 1 : 0}" i="${italic ? 1 : 0}" u="${underscoring}"${strike ? ' strike="sngStrike"' : ''}>${textFill}
    <a:latin typeface="${face || 'Arial'}"/><a:ea typeface="${face || eastAsian}"/><a:cs typeface="${face || complex}"/>`;
}

function textBody(lines, units, { tag = 'p:txBody', align = 'ctr', anchor = 'ctr', lineHeight, topInset = 0, wrap = 'none', shrink = false, hideText } = {}) {
  const paragraphs = lines.map((line) => {
    if (!line) return '<a:p/>';
    const actualAlign = align === 'auto' ? (line.direction === 'rtl' ? 'r' : 'l') : align;
    const spacing = lineHeight ? `<a:lnSpc><a:spcPts val="${points(lineHeight, units.scale)}"/></a:lnSpc>` : '';
    const props = runProperties(line, units, hideText);
    const preserve = wrap === 'square' && /^\s|\s$/u.test(line.value) ? ' xml:space="preserve"' : '';
    return `<a:p><a:pPr algn="${actualAlign}" rtl="${line.direction === 'rtl' ? 1 : 0}">${spacing}</a:pPr>
      ${line.value ? `<a:r><a:rPr ${props}</a:rPr><a:t${preserve}>${xmlText(line.value)}</a:t></a:r>` : ''}
      <a:endParaRPr ${props}</a:endParaRPr></a:p>`;
  }).join('');
  return `<${tag}><a:bodyPr lIns="0" tIns="${units.length(topInset)}" rIns="0" bIns="0" wrap="${wrap}" anchor="${anchor}">${shrink ? '<a:normAutofit/>' : '<a:noAutofit/>'}</a:bodyPr>
    <a:lstStyle/>${paragraphs || '<a:p/>'}</${tag}>`;
}

function textLineHeight(lines) {
  const scriptSpacing = lines.some(({ value }) => /[\p{Script=Arabic}\p{Script=Devanagari}]/u.test(value));
  return lines[0].fontSize * (scriptSpacing ? 1.38 : 1.19);
}

function shape(id, name, rect, units, geometryXml, style, labels = '', { textBox, link } = {}) {
  return `<p:sp><p:nvSpPr>${idName(id, name, link, rect.note)}<p:cNvSpPr${textBox ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr>
    <p:spPr>${transform(rect, units)}${geometryXml}${style}</p:spPr>${labels}</p:sp>`;
}

function labelBox(id, name, lines, units, link) {
  if (!lines.length) return '';
  const first = lines[0];
  const lineHeight = textLineHeight(lines);
  const width = Math.max(1, ...lines.map((line) => line.width)) + first.fontSize * .44;
  const height = (lines.length - 1) * lineHeight + first.fontSize * 1.35;
  const extra = height - (lines.at(-1).y - first.y + first.fontSize * 1.35);
  const rect = { x: first.x - width / 2, y: first.y - first.fontSize * 1.03 - extra / 2, width, height };
  return shape(id, name, rect, units, geometry('rect'), fill(first.background ?? 'none') + '<a:ln><a:noFill/></a:ln>',
    textBody(lines, units, { anchor: 't', lineHeight }), { textBox: true, link });
}

function itemBox({ bounds }) {
  return { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
}

function customGeometry(paths, box, units, ports) {
  const point = (x, y) => `<a:pt x="${units.length(x - box.x)}" y="${units.length(y - box.y)}"/>`;
  const pathXml = paths.map((part) => {
    const commands = pathCommands(part.d).map(({ type, values }) => {
      if (type === 'Z') return '<a:close/>';
      const coordinates = [];
      for (let i = 0; i < values.length; i += 2) coordinates.push(point(values[i], values[i + 1]));
      const tag = pathTags[type];
      return `<a:${tag}>${coordinates.join('')}</a:${tag}>`;
    }).join('');
    return `<a:path w="${Math.max(1, units.length(box.width))}" h="${Math.max(1, units.length(box.height))}"
      fill="${part.fill === 'none' ? 'none' : 'norm'}" stroke="${part.stroke === 'none' ? 0 : 1}" extrusionOk="0">${commands}</a:path>`;
  }).join('');
  const fraction = (part, whole) => Math.round(part * 100000 / (whole || 1));
  const guides = ports.map(({ point: [x, y] }, i) => `<a:gd name="px${i}" fmla="*/ w ${fraction(x - box.x, box.width)} 100000"/>
    <a:gd name="py${i}" fmla="*/ h ${fraction(y - box.y, box.height)} 100000"/>`).join('');
  const sites = ports.map(({ port }, i) => `<a:cxn ang="${sideAngles[port.side]}"><a:pos x="px${i}" y="py${i}"/></a:cxn>`).join('');
  return `<a:custGeom><a:avLst/><a:gdLst>${guides}</a:gdLst><a:ahLst/><a:cxnLst>${sites}</a:cxnLst><a:rect l="l" t="t" r="r" b="b"/>
    <a:pathLst>${pathXml}</a:pathLst></a:custGeom>`;
}

function pathShape(id, name, box, paths, units, pattern, ports = [], labels = '', link) {
  const part = paths[0];
  return shape(id, name, box, units, customGeometry(paths, box, units, ports),
    pathFill(part) + stroke(part, units, part.dash ? pattern : undefined), labels, { link });
}

function group(id, name, rect, units, children, link) {
  return `<p:grpSp><p:nvGrpSpPr>${idName(id, name, link)}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr>${transform(rect, units, 'a:xfrm', true)}</p:grpSpPr>${children.join('')}</p:grpSp>`;
}

function pictureConnectionSide(item, side) {
  const angle = wrapImageRotation(-(item.imageRotation ?? 0));
  const local = rotateImagePort({ side, ratio: .5 }, angle).side;
  const vertical = local === 'top' || local === 'bottom';
  return item.imageFlip?.[vertical ? 'vertical' : 'horizontal'] ? oppositeSide[local] : local;
}

function planConnections(objects, nodes) {
  const ends = new Map();
  for (const item of objects) if (item.kind === 'edge' && !item.dimension && (hiddenShaft(item) ||
    edgeMarkers(item).every((marker) => marker in presetMarkers || usesMarkerShape(marker)))) {
    for (const endpoint of [item.from, item.to]) if (endpoint.port && nodes.has(endpoint.port.id)) {
      const { id } = endpoint.port;
      if (!ends.has(id)) ends.set(id, new Map());
      ends.get(id).set(portKey(endpoint.port), endpoint);
    }
  }
  return new Map([...nodes.values()].map((item) => {
    const requested = [...(ends.get(item.id)?.values() ?? [])];
    const picture = !item.imageCrop?.radius ? ['rect', boxSites] :
      item.imageCrop.radius === .5 ? ['ellipse', ellipseSites] : undefined;
    const native = item.kind === 'table' ? ['rect', boxSites] :
      !item.contours && item.strokeStyle !== 'double' && requested.every(({ port }) => !port.fixed && port.ratio === .5) ?
        (item.kind === 'image' ? picture : presets[item.shape]) : undefined;
    if (native) return [item.id, { native: native[0],
      sites: new Map(requested.map(({ port }) => [portKey(port), native[1][pictureConnectionSide(item, port.side)]])) }];
    const unique = new Map(Object.keys(sideAngles).map((side) => {
      const endpoint = throughPort(item, side);
      return [portKey(endpoint.port), endpoint];
    }));
    for (const endpoint of requested) unique.set(portKey(endpoint.port), endpoint);
    // DrawingML transforms connection sites with the picture. Write them in the original shape frame.
    const ports = [...unique.values()].map((endpoint) => ({
      port: { ...endpoint.port, side: pictureConnectionSide(item, endpoint.port.side) },
      point: unorientedImagePoint(item, resolveEnd(endpoint, nodes)),
    }));
    return [item.id, { ports, sites: new Map([...unique.keys()].map((key, index) => [key, index])) }];
  }));
}

function drawingShape(id, item, scene, plan, units, nextId, link) {
  const { paths, labels } = scene;
  const name = groupedName(shapesById.get(item.shape).en, item);
  const main = paths[0];
  const attachedLabel = !shapesById.get(item.shape).caption && (plan.native || item.shape !== 'triangle');
  const wrappingLabel = !item.groupFrame && ['rectangle', 'rounded'].includes(item.shape) && !item.contours;
  const body = attachedLabel && labels.length ? textBody(labels, units, {
    lineHeight: textLineHeight(labels), ...(item.groupFrame && { anchor: 't', topInset: 6 }),
    ...(wrappingLabel && { wrap: 'square', shrink: true }),
  }) : '';
  if (plan.native) return shape(id, name, item, units, geometry(plan.native), pathFill(main) + stroke(main, units, item.strokeStyle), body, { link });
  const sharePaint = paths.every((part) => (part.fill === main.fill || part.fill === 'none') &&
    part.stroke === main.stroke && part.width === main.width && Boolean(part.dash) === Boolean(main.dash));
  const details = sharePaint ? [] : paths.slice(1).map((part, index) =>
    pathShape(nextId(), `${name} detail ${index + 1}`, item, [part], units, item.strokeStyle));
  if (!attachedLabel && labels.length) details.push(labelBox(nextId(), name + ' label', labels, units));
  const first = pathShape(id, name, item, sharePaint ? paths : [main], units, item.strokeStyle, plan.ports, body, details.length ? undefined : link);
  return details.length ? group(nextId(), name, itemBox(scene), units, [first, ...details], link) : first;
}

function connectorRect(points, elbow) {
  const [x1, y1] = points[0];
  const [x2, y2] = points.at(-1);
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (elbow === 'vertical') {
    const width = Math.abs(dy);
    const height = Math.abs(dx);
    return { x: (x1 + x2 - width) / 2, y: (y1 + y2 - height) / 2,
      width, height, rotation: 5400000, flipH: dy < 0, flipV: dx > 0 };
  }
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(dx), height: Math.abs(dy), flipH: dx < 0, flipV: dy < 0 };
}

function connectorShape(id, item, name, points, markers, context, route, terminals) {
  const { plan, ids, units, nodes } = context;
  function binding(tag, { port }, terminal) {
    if (terminal) return '<a:' + tag + ' id="' + terminal.id + '" idx="0"/>';
    const site = port && plan.get(port.id)?.sites.get(portKey(port));
    return site == null ? '' : `<a:${tag} id="${ids.get(port.id)}" idx="${site}"/>`;
  }
  const { elbow, preset } = route;
  const ends = [terminals?.[0]?.port.point ?? points[0], terminals?.[1]?.port.point ?? points.at(-1)];
  const rect = connectorRect(ends, elbow);
  let bend;
  if (preset === 'bentConnector3') {
    const axis = elbow === 'vertical' ? 1 : 0;
    const span = ends[1][axis] - ends[0][axis];
    bend = terminals && points.length > 2 && Math.abs(span) > .01 ?
      (points[1][axis] - ends[0][axis]) / span : item.bendPosition;
  }
  const geom = geometry(preset, bend);
  const paint = stroke({ stroke: hiddenShaft(item) ? 'none' : item.color, width: item.weight, strokeEnds: item.strokeEnds }, units, item.strokeStyle, markers);
  return `<p:cxnSp><p:nvCxnSpPr>${idName(id, name, undefined, databaseRelationText(item, nodes))}<p:cNvCxnSpPr>${binding('stCxn', item.from, terminals?.[0])}${binding('endCxn', item.to, terminals?.[1])}
    </p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr>${transform(rect, units)}
    ${geom}<a:noFill/>${paint}</p:spPr></p:cxnSp>`;
}

function rightAngleAxis(points) {
  if (points.length !== 3) return null;
  const [[x1, y1], [x, y], [x2, y2]] = points;
  const same = (one, two) => Math.abs(one - two) <= .001;
  if (same(x1, x2) || same(y1, y2)) return null;
  if (same(y1, y) && same(x, x2)) return 'horizontal';
  if (same(x1, x) && same(y, y2)) return 'vertical';
  return null;
}

function nativeRoute(item, points) {
  const explicitRoute = item.avoidShapes || item.waypoints?.length;
  if (!explicitRoute || points.length <= 2) {
    const elbow = item.avoidShapes ? null : item.elbow;
    return { elbow, preset: elbow ? 'bentConnector3' : 'straightConnector1' };
  }
  const elbow = rightAngleAxis(points);
  return elbow ? { elbow, preset: 'bentConnector2' } : null;
}

function connectorTerminals(objects, scene, nodes, nextId) {
  const connectors = new Map();
  const piecesByNode = new Map();
  const paths = new Map(scene.filter(({ kind }) => kind === 'edge').map(({ id, points }) => [id, points]));
  for (const item of objects) {
    if (item.kind !== 'edge' || item.strokeStyle === 'double') continue;
    const markers = edgeMarkers(item);
    // With no line paint, native DrawingML arrowheads also disappear.
    const separate = hiddenShaft(item) ? marker => marker !== 'none' : usesMarkerShape;
    if (!markers.some(separate) || !markers.every((marker) => marker in presetMarkers || separate(marker))) continue;
    const points = paths.get(item.id);
    const route = points && nativeRoute(item, points);
    if (!route) continue;
    const ends = [item.from, item.to];
    const decorated = markers.map((marker, side) => {
      if (!separate(marker)) return null;
      const owner = ends[side].port;
      if (nodes.get(owner?.id)?.kind !== 'shape') return null;
      const route = side ? points : points.slice().reverse();
      const end = markerPath(route, marker, item.color, item.weight);
      if (!end) return null;
      const name = hiddenShaft(item) ? 'Endpoint marker' : marker === 'cross' ? 'Cross endpoint' : relationshipMarkers.find(([id]) => id === marker)[2];
      const point = end.attachment?.point ?? route.at(-1);
      const box = pointBounds([...end.outline, point, route.at(-1)], item.weight);
      return { id: nextId(), owner: owner.id, name, box: itemBox({ bounds: box }), part: end.attachment?.part ?? end.part,
        port: { point, port: { side: owner.side } } };
    });
    if (markers.some((marker, side) => separate(marker) && !decorated[side])) continue;
    if (route.preset === 'bentConnector2' && rightAngleAxis([
      decorated[0]?.port.point ?? points[0], points[1], decorated[1]?.port.point ?? points[2],
    ]) !== route.elbow) continue;
    connectors.set(item.id, decorated);
    for (const piece of decorated.filter(Boolean)) {
      if (!piecesByNode.has(piece.owner)) piecesByNode.set(piece.owner, []);
      piecesByNode.get(piece.owner).push(piece);
    }
  }
  return { connectors, piecesByNode };
}

function drawingPaths(id, item, scene, context) {
  const { units, nextId } = context;
  const { paths, labels } = scene;
  const rect = itemBox(scene);
  const name = groupedName(item.dimension ? 'Dimension' : item.kind === 'edge' ? 'Connector' : 'Ink', item);
  const decorated = context.terminals.connectors.get(item.id);
  const markers = item.kind === 'edge' && !item.dimension ? edgeMarkers(item).map((marker, side) => decorated?.[side] ? 'none' : presetMarkers[marker]) : [];
  const route = markers.length && markers.every(Boolean) &&
    (!hiddenShaft(item) || markers.every(marker => marker === 'none')) && nativeRoute(item, scene.points);
  const children = route ? [connectorShape(id, item, name, scene.points, markers, context, route, decorated)] :
    paths.filter((part) => !part.labelBackdrop).map((part, index) =>
    pathShape(index === 0 ? id : nextId(), index === 0 ? name : name + ' detail ' + index,
      index === 0 && item.databaseRelation ? { ...rect, note: databaseRelationText(item, context.nodes) } : rect,
      [part], units, item.strokeStyle));
  const separate = scene.dimension?.spans || anchoredLabelRows(item);
  const labelGroups = separate ? labels.map((label) => [label]) : labels.length ? [labels] : [];
  const captions = labelGroups.map((lines, index) =>
    labelBox(nextId(), name + ' label' + (labelGroups.length > 1 ? ' ' + (index + 1) : ''), lines, units));
  // A connector label stays outside the group so the connector can bind to other objects.
  if (route) return children[0] + captions.join('');
  children.push(...captions);
  return children.length > 1 ? group(nextId(), name, rect, units, children) : children[0];
}

function pictureShape(id, item, media, plan, units, link) {
  const frame = { ...unrotatedImageFrame(item), rotation: item.imageRotation && item.imageRotation * 60000,
    flipH: item.imageFlip?.horizontal, flipV: item.imageFlip?.vertical };
  const crop = item.imageCrop;
  const silhouette = plan.native ? geometry(plan.native) :
    customGeometry([{ d: imageClipPath(frame, crop), fill: '#ffffff', stroke: 'none' }], frame, units, plan.ports);
  const attributes = crop ? Object.entries({ l: crop.left, t: crop.top, r: crop.right, b: crop.bottom })
    .map(([key, value]) => key + '="' + Math.round(value * 100000) + '"').join(' ') : '';
  const source = crop ? '<a:srcRect ' + attributes + '/>' : '';
  return `<p:pic><p:nvPicPr>${idName(id, groupedName('Picture', item), link)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rId${media.id}"/>${source}<a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr>${transform(frame, units)}${silhouette}</p:spPr></p:pic>`;
}

function tableMergeAttributes(merge, row, column) {
  if (!merge) return '';
  const { top, bottom, left, right } = merge;
  const attributes = [];
  // DrawingML keeps all grid slots, including cells covered by a merge.
  if (left === column && right > left) attributes.push(` gridSpan="${right - left + 1}"`);
  if (top === row && bottom > top) attributes.push(` rowSpan="${bottom - top + 1}"`);
  if (column > left) attributes.push(' hMerge="1"');
  if (row > top) attributes.push(' vMerge="1"');
  return attributes.join('');
}

function trackSpan(tracks, first, last) {
  const end = tracks[last];
  return end.offset + end.size - tracks[first].offset;
}

const tableAlignments = { left: 'l', center: 'ctr', right: 'r', justify: 'just', distributed: 'dist' };
const tableAnchors = { top: 't', center: 'ctr', bottom: 'b' };

function worksheetLine(tag, line, width, color, units) {
  if (line === null) return `<a:${tag}><a:noFill/></a:${tag}>`;
  if (!line) return `<a:${tag} w="${units.length(width)}">${fill(color)}</a:${tag}>`;
  const appearance = worksheetBorderAppearance[line.style];
  return `<a:${tag} w="${units.length(appearance.width)}" cap="flat" cmpd="${appearance.compound ?? 'sng'}">${fill(line.color)}
    <a:prstDash val="${appearance.preset ?? 'solid'}"/></a:${tag}>`;
}

function tableShape(id, item, { table, paths }, units, link, cellImage) {
  const { title, columnTracks, rowTracks, header } = table;
  const rows = item.exportCells ?? item.preview.cells;
  const columns = columnTracks.length;
  const mergeAt = indexWorksheetMerges(item.preview.merges, rows.length, columns);
  const sizeOf = ({ offset, size }) => units.length(offset + size) - units.length(offset);
  const grid = columnTracks.map((track) => `<a:gridCol w="${sizeOf(track)}"/>`).join('');
  const cell = (value, r, c, height) => {
    const row = r - 1;
    const merge = r ? mergeAt?.(row, c) : undefined;
    const format = r ? item.preview.formats?.[row]?.[c] : undefined;
    const sourceBorders = r ? item.preview.borders?.at(row, c) : undefined;
    const covered = merge && (row !== merge.top || c !== merge.left);
    const heading = !r || (merge?.top ?? row) < (item.headingRows ?? 0);
    const anchor = tableAnchors[format?.vertical] ?? (heading ? 'ctr' : item.bodyAnchor ?? 'ctr');
    const inset = anchor === 't' ? 3 : 0;
    const width = merge && !covered ? trackSpan(columnTracks, c, merge.right) : r ? columnTracks[c].size : item.width;
    const fullHeight = merge && !covered ? trackSpan(rowTracks, row, merge.bottom) : height;
    const appearance = worksheetCellAppearance(covered ? undefined : format, width, fullHeight);
    const align = tableAlignments[covered ? format?.align : appearance.align] ?? 'auto';
    const text = worksheetExportText(item, covered ? '' : value, width, fullHeight - inset, heading, format, appearance.left + appearance.right);
    const left = Math.max(0, units.length(text.margin + appearance.left));
    const rightInset = Math.max(0, units.length(text.margin + appearance.right));
    const attr = r || columns === 1 ? tableMergeAttributes(merge, row, c) : c ? ' hMerge="1"' : ` gridSpan="${columns}"`;
    const inside = paths[2]?.stroke ?? paths[0].stroke;
    // PowerPoint uses the anchor's borders around the entire merged rectangle.
    const right = merge && !covered ? merge.right : c;
    const bottom = merge && !covered ? merge.bottom + 1 : r;
    const borders = [['lnL', 'left', r && c], ['lnR', 'right', r && right < columns - 1],
      ['lnT', 'top', r > 1], ['lnB', 'bottom', r && bottom < rows.length],
      ['lnTlToBr', 'diagonalDown'], ['lnBlToTr', 'diagonalUp']].map(([tag, side, inner]) => {
      const line = sourceBorders?.[side];
      if (inner === undefined && !line) return '';
      return worksheetLine(tag, line, paths[0].width, inner ? inside : paths[0].stroke, units);
    }).join('');
    const background = format?.fill ?? paths[heading ? 1 : 0].fill;
    const imageId = cellImage?.(appearance.shapes, background);
    const paint = imageId ? '<a:blipFill><a:blip r:embed="rId' + imageId + '"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>' : fill(background);
    return `<a:tc${attr}>${textBody(text.lines, units, { tag: 'a:txBody', align, anchor, wrap: 'square', hideText: appearance.hideValue })}
      <a:tcPr marL="${left}" marR="${rightInset}" marT="${units.length(inset)}" marB="0" anchor="${anchor}">${borders}${paint}</a:tcPr></a:tc>`;
  };
  const row = (values, r, track) => `<a:tr h="${sizeOf(track)}">${columnTracks
    .map((_, c) => cell(values[c] ?? '', r, c, track.size)).join('')}</a:tr>`;
  const heading = header > 0 ? row([title], 0, { offset: 0, size: header }) : '';
  const tr = heading + rows.map((values, r) => row(values, r + 1, rowTracks[r])).join('');
  return `<p:graphicFrame><p:nvGraphicFramePr>${idName(id, groupedName('Worksheet', item), link)}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
    ${transform(item, units, 'p:xfrm')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
    <a:tbl><a:tblPr/><a:tblGrid>${grid}</a:tblGrid>${tr}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function worksheetSlideTable(item, units, cellImage) {
  const visual = worksheetTableGeometry(item);
  const frame = tableShape(3, item, visual, units, undefined, cellImage);
  const overlays = item.preview.borders?.overlays;
  if (!overlays?.length) return frame;
  const { rowTracks, columnTracks } = visual.table;
  const { paths } = visual;
  const y = (row) => item.y + (rowTracks[row]?.offset ?? item.height);
  const x = (column) => item.x + (columnTracks[column]?.offset ?? item.width);
  const lines = overlays.map(({ row, column, endRow, endColumn, line, outer }, index) => {
    const left = x(column), top = y(row);
    const box = { x: left, y: top, width: x(endColumn) - left, height: y(endRow) - top };
    const color = outer ? paths[0].stroke : paths[2]?.stroke ?? paths[0].stroke;
    return shape(index + 5, `Worksheet border ${index + 1}`, box, units, geometry('line'),
      worksheetLine('ln', line, paths[0].width, color, units));
  });
  return group(4, 'Worksheet and border segments', item, units, [frame, ...lines]);
}

function renderSlide({ id: pageId, name, objects, scene, box }, layout, pictures, pagesById, signal) {
  const units = coordinateSystem(box, layout);
  const ids = new Map(objects.map(({ id }, index) => [id, index + 2]));
  const byId = new Map(objects.map((item) => [item.id, item]));
  const nodes = shapeMap(objects);
  const plan = planConnections(objects, nodes);
  let extraId = objects.length + 2;
  const nextId = () => extraId++;
  const terminals = connectorTerminals(objects, scene, nodes, nextId);
  const context = { ids, nodes, units, plan, nextId, terminals };
  const { root, members } = partitionSwimlaneFigures(scene, byId);
  const used = new Set(objects.filter(({ kind }) => kind === 'image').map(({ asset }) => asset));
  const media = new Map([...used].map((asset, index) => [asset, { ...pictures.get(asset), id: index + 2 }]));
  const links = new Map();
  const motions = [];
  function lightObject(item, light) {
    if (!light) return '';
    const id = nextId();
    const { points, duration, radius, color, core } = light;
    const [x, y] = points[0];
    const size = radius * 1.45;
    const rect = { x: x - size / 2, y: y - size / 2, width: size, height: size };
    motions.push({ id, path: arrowMotionPath(points, units.scale, layout), duration });
    const glow = `<a:effectLst><a:glow rad="${units.length(radius * .75)}"><a:srgbClr val="${color.slice(1).toUpperCase()}"><a:alpha val="75000"/></a:srgbClr></a:glow></a:effectLst>`;
    return shape(id, groupedName('Arrow light', item), rect, units, geometry('ellipse'),
      fill(core) + stroke({ stroke: color, width: radius * .42 }, units) + glow);
  }
  function pageLink(item) {
    const target = drawingPageDestination(item, pageId, pagesById);
    if (!target) return undefined;
    if (!links.has(item.targetPageId)) links.set(item.targetPageId, { ...target, relation: media.size + links.size + 2 });
    return links.get(item.targetPageId);
  }
  function render(visual) {
    signal.throwIfAborted();
    if (visual.children) {
      return group(nextId(), 'Group ' + visual.groupId, itemBox(visual), units, visual.children.map(render));
    }
    const item = byId.get(visual.id);
    const id = ids.get(item.id);
    const link = pageLink(item);
    if (visual.lanePool) {
      const { title, corner, lanes, phases } = visual.lanePool;
      const caption = item.label || 'Swimlane pool';
      function section(part, name) {
        const paths = part.paths.map((path, index) => pathShape(nextId(), name + (path.dash ? ' divider' : index ? ' heading' : ' frame'),
          part.box, [path], units, path.dash ? 'dash' : undefined));
        if (part.labels.length) paths.push(labelBox(nextId(), name + ' label', part.labels, units));
        return paths;
      }
      const bands = lanes.map((lane) => {
        const inside = members.get(laneKey({ pool: item.id, id: lane.id })) ?? [];
        return group(nextId(), lane.name, lane.box, units, [...section(lane, lane.name), ...figureHierarchy(inside).map(render)]);
      });
      const guides = phases.flatMap((phase) => section(phase, phase.name));
      return group(id, caption, item, units, [
        ...section(title, caption), ...(corner ? section(corner, 'Phase header corner') : []), ...guides, ...bands,
      ]);
    }
    if (item.kind === 'shape') {
      const native = drawingShape(id, item, visual, plan.get(item.id), units, nextId, link);
      const markers = terminals.piecesByNode.get(item.id);
      if (!markers?.length) return native;
      // The connector binds to a marker inside the same group as its endpoint shape.
      const details = markers.map((piece) => pathShape(piece.id, piece.name, piece.box, [piece.part], units, null, [piece.port]));
      const bounds = pointBounds([item, ...markers.map(({ box }) => box)].flatMap(({ x, y, width, height }) =>
        [[x, y], [x + width, y + height]]));
      return group(nextId(), groupedName('Connector markers', item), itemBox({ bounds }), units, [native, ...details]);
    }
    if (item.kind === 'image') return pictureShape(id, item, media.get(item.asset), plan.get(item.id), units, link);
    if (item.kind === 'table') return tableShape(id, item, visual, units, link);
    if (item.kind === 'text') return labelBox(id, groupedName('Text', item), visual.labels, units, link);
    return drawingPaths(id, item, visual, context) + lightObject(item, visual.light);
  }
  const artwork = figureHierarchy(root).map(render).join('');
  return { name, objects: artwork, timing: slideMotion(motions), images: [...media.values()], links: [...links.values()] };
}

export async function exportPresentationDeck(pages, options, pictures, signal) {
  const reference = pages.find(({ scene, backgrounds }) => scene.length || backgrounds?.some(({ objects }) => objects.length)) ?? pages[0];
  const layout = presentationLayout(reference.box, options.slideSize);
  const media = new Map([...pictures].map(([asset, blob], index) =>
    [asset, { blob, file: `image${index + 1}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}` }]));
  const targets = new Map(pages.map(({ id, name }, index) => [id, { name, number: index + 1 }]));
  const layoutNumbers = new Map();
  const backgrounds = [];
  const reportPages = (value) => options.onProgress?.({ phase: 'drawing-presentation-pages', value, max: pages.length });
  reportPages(0);
  const slides = pages.map((page, index) => {
    signal.throwIfAborted();
    const source = page.backgrounds?.at(-1);
    if (source && !layoutNumbers.has(source.id)) {
      const board = withBackgroundLayers({ id: source.id, name: source.name, objects: [] }, page.backgrounds);
      const scene = figureScene(board.objects, undefined, board.layers);
      layoutNumbers.set(source.id, backgrounds.length + 2);
      backgrounds.push(renderSlide({ ...board, scene, box: page.box }, layout, media, targets, signal));
    }
    const slide = { ...renderSlide(page, layout, media, targets, signal), layout: layoutNumbers.get(source?.id) ?? 1 };
    reportPages(index + 1);
    return slide;
  });
  options.onProgress?.({ phase: 'drawing-presentation-finish' });
  return packPresentation({ ...layout, title: options.title, slides, images: [...media.values()], backgrounds }, signal);
}

export async function exportPresentation(objects, scene, box, options, pictures, signal) {
  return exportPresentationDeck([{ id: options.pageId, name: options.pageName ?? options.title, objects, scene, box }], options, pictures, signal);
}

export function exportWorksheetPresentation({ title, count, box, rangeAt, slideAt }, signal, keepFormatting = true) {
  const units = coordinateSystem(box, widescreen);
  const artwork = createWorksheetCellMedia();
  const slides = Array.from({ length: count }, (_, index) => {
    const images = [];
    const used = new Map();
    const cellImage = (shapes, background) => {
      const file = artwork.file(shapes, background);
      if (file && !used.has(file)) {
        const id = images.length + 2;
        used.set(file, id);
        images.push({ file, id });
      }
      return used.get(file);
    };
    return { name: rangeAt(index), images, links: [],
      objects() {
        const { heading, table } = slideAt(index, keepFormatting);
        const body = textBody(heading.lines, units, { align: 'auto', wrap: 'square' });
        return shape(2, 'Worksheet range', heading, units, geometry('rect'), fill('none') + '<a:ln><a:noFill/></a:ln>', body, { textBox: true }) +
          worksheetSlideTable(table, units, cellImage);
      },
    };
  });
  return packPresentation({ ...widescreen, title, slides, images: artwork.images }, signal);
}
