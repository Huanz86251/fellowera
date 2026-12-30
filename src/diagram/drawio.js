import { normalizeLineBreaks } from '../shared/text-segments.js';
import { drawioImageCrop } from './image-crop.js';
import { swapImageFlipAxes, unorientedImagePoint, unrotatedImageFrame } from './image-orientation.js';
import { drawioImageDirections } from './drawio-style.js';
import { databaseRelationText, mapDatabaseBinding, validDatabaseBinding } from './database-links.js';
import { topicDisplayLabel } from './mind-map.js';
import { shapesById } from './catalog.js';
import { resolveDimensionEnd, resolveEnd, shapeMap } from './model.js';
import { figureBoard, figureHierarchy, figureScene, worksheetExportText } from './scene.js';
import { defaultDiagramLayers, layerOf, savedDiagramLayers, visibleDiagramObjects } from './layers.js';
import { dashPattern, edgeMarkers, exchangeStroke, markers } from './styles.js';
import { drawingPageDestination } from './page-links.js';
import { pageBackgroundGroups, pageBackgrounds } from './pages.js';
import { withBackgroundLayers } from './background.js';
import { xmlAttribute, xmlText } from './xml.js';
import { laneKey, partitionSwimlaneFigures } from './swimlanes.js';

const round = (number) => Math.round(number * 1000) / 1000;
const cellId = (id) => 's' + id;
const fontStyle = (item) => Number(Boolean(item.bold)) + Number(Boolean(item.italic)) * 2 + Number(Boolean(item.underline)) * 4;
const commonStyle = (item) => `html=0;whiteSpace=wrap;fontFamily=Arial;fontColor=${item.textColor ?? item.color};fontSize=${item.fontSize ?? 18};fontStyle=${fontStyle(item)};`;
const xmlPath = { M: 'move', L: 'line', C: 'curve', Z: 'close' };

function stencilPath(path, x, y, contour) {
  const elements = path.match(/[MLCZ][^MLCZ]*/g).map((segment) => {
    const type = segment[0];
    const coordinates = segment.slice(1).trim().split(/\s+/).filter(Boolean).map(Number);
    const attributes = coordinates.map((value, i) => {
      const vertical = i % 2;
      const name = (vertical ? 'y' : 'x') + (type === 'C' ? Math.floor(i / 2) + 1 : '');
      return ` ${name}="${round(value - (vertical ? y : x))}"`;
    }).join('');
    return `<${xmlPath[type]}${attributes}/>`;
  }).join('');
  const role = contour ? ' strataRole="' + contour.role + '"' : '';
  const modes = contour?.anchorModes ? ' strataAnchorModes="' + xmlAttribute(JSON.stringify(contour.anchorModes)) + '"' : '';
  return `<path${role}${modes}>${elements}</path>`;
}

async function compressedStencil(xml) {
  const encoder = new TextEncoder();
  const stream = new Blob([encoder.encode(encodeURIComponent(xml))]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let ascii = '';
  for (let i = 0; i < bytes.length; i += 8192) ascii += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(ascii);
}

async function stencilShape(item, box, paths) {
  const { x, y, width, height } = box;
  const content = paths.map((part, index) => {
    const stroke = part.stroke !== 'none';
    const fill = part.fill !== 'none';
    const dash = part.dash ? `<dashed dashed="1"/><dashpattern pattern="${part.dash.map((value) => round(value / part.width)).join(' ')}"/>` : '<dashed dashed="0"/>';
    const colors = item.kind === 'table' ? `<strokecolor color="${part.stroke}"/><fillcolor color="${part.fill}"/>` : '';
    return `<save/>${dash}${colors}${stroke ? `<strokewidth width="${round(part.width)}" fixed="1"/>` : ''}` +
      stencilPath(part.d, x, y, item.contours?.[index]) +
      (fill && stroke ? '<fillstroke/>' : fill ? '<fill/>' : '<stroke/>') + '<restore/>';
  }).join('');
  // The cell supplies editable colors and the label. The stencil only carries the geometry.
  const title = item.dimension ? 'Dimension' : shapesById.get(item.shape)?.en ?? 'Pen stroke';
  const xml = `<shape name="${xmlAttribute(title)}" w="${round(width)}" h="${round(height)}" aspect="variable" strokewidth="inherit">` +
    `<foreground><linecap cap="round"/><linejoin join="round"/>${content}</foreground></shape>`;
  return `shape=stencil(${await compressedStencil(xml)});`;
}

function styleDash(item) {
  const dash = dashPattern(item.strokeStyle);
  return dash ? `dashed=1;dashPattern=${dash.join(' ')};` : '';
}

async function vertex(item, drawing, pictures) {
  let box = item;
  let style = commonStyle(item);
  if (item.kind === 'text') {
    style += 'shape=label;fillColor=none;strokeColor=none;align=center;verticalAlign=middle;';
  } else if (item.kind === 'image') {
    style += 'shape=image;imageAspect=0;image=' + pictures.get(item.asset).replace(';base64,', ',') + ';';
    if (item.imageCrop) style += 'clipPath=' + drawioImageCrop(item.imageCrop) + ';';
    if (item.imageRotation) style += 'direction=' + drawioImageDirections[item.imageRotation / 90] + ';';
    const flip = swapImageFlipAxes(item.imageFlip, item.imageRotation);
    if (flip?.horizontal) style += 'flipH=1;';
    if (flip?.vertical) style += 'flipV=1;';
  } else if (item.kind === 'table') {
    const title = worksheetExportText(item, item.label, item.width, drawing.table.header, true);
    style = commonStyle({ ...item, bold: true, fontSize: round(title.fontSize) }) +
      'shape=table;childLayout=tableLayout;container=1;fixedHeader=1;collapsible=0;rounded=0;tableRender=collapsed;' +
      `startSize=${round(drawing.table.header)};verticalAlign=middle;align=left;spacingLeft=7;overflow=hidden;` +
      `fillColor=${drawing.paths[1].fill};swimlaneFillColor=${drawing.paths[0].fill};strokeColor=${item.color};strokeWidth=${drawing.paths[0].width};`;
  } else {
    const shape = shapesById.get(item.shape);
    const native = shape?.native;
    const useStencil = !native || item.contours || item.strokeStyle === 'double';
    if (item.groupFrame) style += 'strataGroupFrame=1;verticalAlign=top;align=center;spacingTop=6;';
    else if (shape?.caption) style += 'verticalLabelPosition=bottom;verticalAlign=top;align=center;spacingTop=5;';
    let stroke = item.color;
    let fill = item.fill;
    if (useStencil) {
      if (item.kind === 'ink') {
        const { left, top, right, bottom } = drawing.bounds;
        box = { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
        stroke = drawing.paths[0].stroke;
        fill = drawing.paths[0].fill;
      }
      // Keep a closed outline fillable when the source had a transparent fill.
      const paths = !item.contours && shape?.parts[0]?.role === 'outline' ?
        drawing.paths.map((part, i) => i === 0 ? { ...part, fill: '#ffffff' } : part) : drawing.paths;
      style += await stencilShape(item, box, paths);
      if (item.contours) style += item.strokeStyle === 'double' ? 'strataDouble=1;' : styleDash(item);
    } else {
      style += `shape=${native};${styleDash(item)}`;
    }
    style += `fillColor=${fill};strokeColor=${stroke};strokeWidth=${item.weight};`;
  }
  return { style, box };
}

function anchorStyle(end, nodes, name) {
  const node = end.port && nodes.get(end.port.id);
  if (!node) return '';
  const frame = unrotatedImageFrame(node);
  const [x, y] = unorientedImagePoint(node, resolveEnd(end, nodes));
  // A small rounding error in a normalized site can move an endpoint by pixels on a large shape.
  const exact = node.contours || node.kind === 'shape' && node.shape === 'rectangle';
  const roundSite = exact ? (value) => Number(value.toFixed(7)) : round;
  return `${name}X=${roundSite((x - frame.x) / frame.width)};${name}Y=${roundSite((y - frame.y) / frame.height)};${name}Perimeter=0;`;
}

const labelAttribute = (text) => xmlAttribute(normalizeLineBreaks(String(text)));
const tooltipAttribute = (note) => note ? ' tooltip="' + xmlAttribute(xmlText(normalizeLineBreaks(String(note))).replace(/\n/g, '<br>')) + '"' : '';

function databaseAttribute(item, nodes) {
  if (!validDatabaseBinding(item, nodes)) return '';
  const binding = mapDatabaseBinding(item, cellId);
  return Object.keys(binding).length ? ' strataDatabase="' + xmlAttribute(JSON.stringify(binding)) + '"' : '';
}

async function dimensionCell(item, drawing, nodes, parent, [dx, dy]) {
  const { left: x, top: y, right, bottom } = drawing.bounds;
  const box = { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
  const series = Boolean(drawing.dimension.spans);
  const label = series ? null : drawing.labels[0];
  const shiftX = label ? label.x - x - box.width / 2 : 0;
  const shiftY = label ? label.y - label.fontSize * .35 - y - box.height / 2 : 0;
  const spacing = (shift, first, last) => (shift < 0 ? last : first) + '=' + round(Math.abs(shift) * 2) + ';';
  const style = commonStyle(item) + await stencilShape(item, box, drawing.paths) +
    `strokeColor=${item.color};fillColor=none;strokeWidth=${item.weight};align=center;verticalAlign=middle;whiteSpace=nowrap;spacing=0;` +
    spacing(shiftX, 'spacingLeft', 'spacingRight') + spacing(shiftY, 'spacingTop', 'spacingBottom') +
    (item.strokeStyle === 'double' ? 'strataDouble=1;' : styleDash(item));
  const relativePoint = ([px, py]) => [(px - x) / box.width, (py - y) / box.height];
  function endpoint(end) {
    return { point: relativePoint(resolveDimensionEnd(item, end, nodes)),
      ...(end.port && { port: { ...end.port, id: cellId(end.port.id) } }) };
  }
  const { vertex, ends } = drawing.dimension;
  const { basis } = drawing.dimension;
  const geometry = basis ? { from: { point: relativePoint(basis.center) }, to: endpoint(item.to),
    source: item.dimension.source === undefined ? undefined : cellId(item.dimension.source) } :
    vertex ? { vertex: relativePoint(vertex), from: { point: relativePoint(ends[0]) }, to: { point: relativePoint(ends[1]) },
    rays: item.dimension.rays?.map((ray) => ({ ...ray, id: cellId(ray.id) })) } : { from: endpoint(item.from), to: endpoint(item.to) };
  const data = { ...item.dimension, ...(basis && { radius: basis.radius, start: basis.start, sweep: basis.sweep,
    unavailable: basis.unavailable }), ...geometry, ...(series && { between: item.dimension.between.map(endpoint) }),
    ...(label && !item.label && { measured: label.value }) };
  const id = cellId(item.id);
  const body = `<UserObject id="${id}" label="${labelAttribute(label?.value ?? '')}" strataDimension="${xmlAttribute(JSON.stringify(data))}">` +
    `<mxCell style="${xmlAttribute(style)}" vertex="1" connectable="0" parent="${parent}">` +
    `<mxGeometry x="${round(x + dx)}" y="${round(y + dy)}" width="${round(box.width)}" height="${round(box.height)}" as="geometry"/></mxCell></UserObject>`;
  if (!series) return body;
  const children = drawing.labels.map((line, index) => {
    const width = line.width + 4;
    const labelStyle = commonStyle(line) + 'shape=label;align=center;verticalAlign=middle;spacing=0;whiteSpace=nowrap;' +
      'fillColor=none;strokeColor=none;strataSeriesLabel=1;';
    return drawioCell(id + '-m' + index, line.value, labelStyle, { x: line.x - x - width / 2,
      y: line.y - y - line.fontSize, width, height: line.fontSize * 1.3 }, id, 0, 0);
  });
  return body + children.join('');
}

function connector(item, points, nodes, parent, [dx, dy]) {
  const [start, end] = edgeMarkers(item);
  const { stroke, markerOnly } = exchangeStroke(item, 'none');
  let style = commonStyle(item) + `strokeColor=${stroke};strokeWidth=${item.weight};labelPosition=center;verticalAlign=bottom;rounded=0;`;
  if (markerOnly) style += `strataMarkerOnly=${markerOnly};`;
  if (item.labelBackground) style += `labelBackgroundColor=${item.labelBackground};`;
  if (item.strokeStyle === 'double' && start === 'none' && end === 'none') style += `shape=link;fillColor=none;width=${round(item.weight * 1.55)};`;
  else style += 'shape=connector;' + styleDash(item);
  for (const [name, id] of [['start', start], ['end', end]]) {
    const [, , , native, fill] = markers.find(([marker]) => marker === id);
    style += `${name}Arrow=${native};${name}Fill=${fill};${name}Size=${round(Math.max(8, item.weight * 3.2))};`;
  }
  style += anchorStyle(item.from, nodes, 'exit') + anchorStyle(item.to, nodes, 'entry');
  const terminal = (side, property) => item[side].port ?
    ` ${property}="${cellId(item[side].port.id)}"` : '';
  const point = ([x, y], property) => `<mxPoint x="${round(x + dx)}" y="${round(y + dy)}"${property ? ` as="${property}"` : ''}/>`;
  const free = (side, property, value) => item[side].port ? '' : point(value, property + 'Point');
  const bends = points.length > 2 ? '<Array as="points">' + points.slice(1, -1).map((value) => point(value)).join('') + '</Array>' : '';
  const geometry = free('from', 'source', points[0]) + free('to', 'target', points.at(-1)) + bends;
  const body = `style="${xmlAttribute(style)}" edge="1" parent="${parent}"${terminal('from', 'source')}${terminal('to', 'target')}>` +
    `<mxGeometry relative="1" as="geometry">${geometry}</mxGeometry></mxCell>`;
  const id = cellId(item.id), label = labelAttribute(item.label);
  const database = databaseAttribute(item, nodes);
  if (!database) return `<mxCell id="${id}" value="${label}" ${body}`;
  const tooltip = tooltipAttribute(databaseRelationText(item, nodes));
  return `<UserObject id="${id}" label="${label}"${database}${tooltip}><mxCell ${body}</UserObject>`;
}

function worksheetTableCells(item, { table, paths }) {
  const { columnTracks, rowTracks } = table;
  const rows = item.exportCells ?? item.preview.cells;
  const tableId = cellId(item.id);
  const gridColor = paths[2]?.stroke ?? item.color;
  const rowStyle = 'shape=tableRow;horizontal=0;startSize=0;swimlaneHead=0;swimlaneBody=0;collapsible=0;' +
    `dropTarget=0;fillColor=none;strokeColor=${gridColor};fixedHeader=1;`;
  return rows.flatMap((values, r) => {
    const row = `${tableId}-r${r}`;
    const { offset, size: height } = rowTracks[r];
    const rowCell = drawioCell(row, '', rowStyle, { x: 0, y: offset, width: item.width, height }, tableId);
    const cells = columnTracks.map(({ offset: x, size: width }, c) => {
      const text = worksheetExportText(item, values[c] ?? '', width, height);
      const style = commonStyle({ ...item, fontSize: round(text.fontSize) }) +
        'shape=partialRectangle;overflow=hidden;pointerEvents=1;verticalAlign=middle;fillColor=none;spacing=0;spacingTop=1;spacingBottom=1;' +
        `strokeColor=${gridColor};align=${text.direction === 'rtl' ? 'right' : 'left'};spacingLeft=${round(text.margin)};spacingRight=${round(text.margin)};`;
      return drawioCell(`${row}-c${c}`, text.value, style, { x, y: 0, width, height }, row);
    });
    return [rowCell, ...cells];
  });
}

function drawioCell(id, value, style, box, parent, dx = 0, dy = 0) {
  return `<mxCell id="${id}" value="${labelAttribute(value)}" style="${xmlAttribute(style)}" vertex="1" connectable="0" parent="${parent}">` +
    `<mxGeometry x="${round(box.x + dx)}" y="${round(box.y + dy)}" width="${round(box.width)}" height="${round(box.height)}" as="geometry"/></mxCell>`;
}

function pageGeometry(page) {
  const { objects, layers = defaultDiagramLayers } = page;
  const visible = visibleDiagramObjects(objects, layers);
  const scene = figureBoard(page);
  const frame = visible === objects || !visible.length ? scene : figureScene(visible, undefined, layers, page.dimensionScale);
  return { ...page, layers, scene, frame };
}

function framePosition(group) {
  const bounds = group.flatMap(({ frame }) => frame.map((drawing) => drawing.bounds));
  const left = bounds.length ? Math.min(...bounds.map((box) => box.left)) : 0;
  const top = bounds.length ? Math.min(...bounds.map((box) => box.top)) : 0;
  const right = bounds.length ? Math.max(...bounds.map((box) => box.right)) : 100;
  const bottom = bounds.length ? Math.max(...bounds.map((box) => box.bottom)) : 100;
  return {
    dx: bounds.length ? 32 - left : 0, dy: bounds.length ? 32 - top : 0,
    paper: group.length > 1 ? 'page="1" pageScale="1" pageWidth="' + Math.ceil(right - left + 64) +
      '" pageHeight="' + Math.ceil(bottom - top + 64) + '"' : 'page="0"',
  };
}

async function drawioPage({ id, name, objects, layers, scene, frame, dimensionScale, backgroundPageId, materializedBackground }, position, pictures, pagesById, defaultLayerName, signal) {
  const nodes = shapeMap(objects);
  const visibleGeometry = frame === scene ? null : new Map(frame.map((drawing) => [drawing.id, drawing]));
  const { dx, dy, paper } = position;
  const byId = new Map(objects.map((item) => [item.id, item]));
  const cells = [];
  async function appendLayer(drawings, parent) {
    const { root, members } = partitionSwimlaneFigures(drawings, byId);
    await append(figureHierarchy(root), parent, [dx, dy], members);
  }
  async function append(drawings, parent, [offsetX, offsetY], members) {
    for (const drawing of drawings) {
      signal.throwIfAborted();
      if (drawing.children) {
        const id = 'g' + drawing.groupId;
        const { left, top, right, bottom } = drawing.bounds;
        cells.push(`<mxCell id="${id}" style="group;" vertex="1" connectable="0" parent="${parent}">` +
          `<mxGeometry x="${round(left + offsetX)}" y="${round(top + offsetY)}" width="${right - left}" height="${bottom - top}" as="geometry"/></mxCell>`);
        await append(drawing.children, id, [-left, -top], members);
        continue;
      }
      const item = byId.get(drawing.id);
      if (drawing.lanePool) {
        const pool = cellId(item.id);
        const { direction, title, corner, lanes, phases } = drawing.lanePool;
        const columns = direction === 'columns';
        const style = 'swimlane;container=1;collapsible=0;rounded=0;swimlaneFillColor=none;' +
          commonStyle({ ...item, fontSize: Math.min(item.fontSize, 17) }) +
          `fillColor=${item.fill};strokeColor=${item.color};strokeWidth=${item.weight};`;
        const stack = `childLayout=stackLayout;resizeParent=1;resizeParentMax=0;horizontalStack=${Number(columns)};`;
        cells.push(drawioCell(pool, item.label, style + (phases.length ? '' : stack) + `horizontal=1;startSize=${title.box.height};`,
          item, parent, offsetX, offsetY));
        let laneParent = pool;
        let offset = item;
        if (phases.length) {
          const start = lanes[0].box;
          offset = { x: start.x, y: start.y, width: item.x + item.width - start.x, height: item.y + item.height - start.y };
          laneParent = pool + '-lanes';
          const blank = 'swimlane;container=1;collapsible=0;horizontal=1;startSize=0;fillColor=none;strokeColor=none;';
          cells.push(drawioCell(laneParent, '', blank + stack, offset, pool, -item.x, -item.y));
          const headerStyle = 'shape=rectangle;rounded=0;' + commonStyle({ ...item, fontSize: Math.min(item.fontSize, 17) }) +
            `fillColor=${item.fill};strokeColor=${item.color};strokeWidth=${item.weight};`;
          cells.push(drawioCell(pool + '-corner', '', headerStyle, corner.box, pool, -item.x, -item.y));
          for (const phase of phases) {
            const id = pool + '-p' + phase.id;
            cells.push(drawioCell(id, phase.name, headerStyle, phase.header, pool, -item.x, -item.y));
            if (!phase.divider) continue;
            const guide = `edgeStyle=none;startArrow=none;endArrow=none;dashed=1;dashPattern=7 5;strokeColor=${item.color};strokeWidth=${Math.max(1, item.weight * .65)};`;
            const point = ([x, y], field) => `<mxPoint x="${round(x - item.x)}" y="${round(y - item.y)}" as="${field}"/>`;
            cells.push(`<mxCell id="${id}-divider" style="${xmlAttribute(guide)}" edge="1" connectable="0" parent="${pool}">` +
              `<mxGeometry relative="1" as="geometry">${point(phase.divider[0], 'sourcePoint')}${point(phase.divider[1], 'targetPoint')}</mxGeometry></mxCell>`);
          }
        }
        for (const lane of lanes) {
          const cell = pool + '-l' + lane.id;
          const header = columns ? lane.header.height : lane.header.width;
          cells.push(drawioCell(cell, lane.name, style + `horizontal=1;direction=${columns ? 'east' : 'north'};startSize=${header};`,
            lane.box, laneParent, -offset.x, -offset.y));
          const contents = members.get(laneKey({ pool: item.id, id: lane.id })) ?? [];
          await append(figureHierarchy(contents), cell, [-lane.box.x, -lane.box.y], members);
        }
        continue;
      }
      if (item.dimension) {
        cells.push(await dimensionCell(item, drawing, nodes, parent, [offsetX, offsetY]));
        continue;
      }
      if (item.kind === 'edge') {
        cells.push(connector(item, drawing.points, nodes, parent, [offsetX, offsetY]));
        continue;
      }
      const { style, box } = await vertex(item, drawing, pictures);
      const label = labelAttribute(topicDisplayLabel(item) ?? '');
      const itemId = cellId(item.id);
      const body = `style="${xmlAttribute(style)}" vertex="1" parent="${parent}">` +
        `<mxGeometry x="${round(box.x + offsetX)}" y="${round(box.y + offsetY)}" width="${round(box.width)}" height="${round(box.height)}" as="geometry"/></mxCell>`;
      const destination = drawingPageDestination(item, id, pagesById);
      const link = destination ? ' link="data:page/id,' + xmlAttribute(item.targetPageId) + '"' : '';
      const tooltip = tooltipAttribute(item.note);
      const database = databaseAttribute(item, nodes);
      if (link || tooltip || database) {
        cells.push(`<UserObject id="${itemId}" label="${label}"${link}${tooltip}${database}><mxCell ${body}</UserObject>`);
      } else cells.push(`<mxCell id="${itemId}" value="${label}" ${body}`);
      if (item.kind === 'table') cells.push(...worksheetTableCells(item, drawing));
    }
  }
  if (!savedDiagramLayers(layers)) {
    cells.push('<mxCell id="1" parent="0"/>');
    await appendLayer(scene, '1');
  } else {
    for (const layer of layers) {
      const id = layer.id ? 'l' + layer.id : '1';
      const hidden = layer.hidden ? ' visible="0"' : '';
      const locked = layer.locked ? ' style="locked=1;"' : '';
      cells.push(`<mxCell id="${id}" value="${xmlAttribute(layer.name ?? defaultLayerName)}" parent="0"${hidden}${locked}/>`);
      const items = scene.filter((item) => layerOf(item) === layer.id)
        .map((item) => visibleGeometry?.get(item.id) ?? item);
      await appendLayer(items, id);
    }
  }
  signal.throwIfAborted();
  const background = !materializedBackground && pagesById.has(backgroundPageId) ?
    ' backgroundImage="' + xmlAttribute(JSON.stringify({ src: 'data:page/id,' + backgroundPageId })) + '"' : '';
  const root = dimensionScale ?
    '<UserObject id="0" strataDimensionScale="' + xmlAttribute(JSON.stringify(dimensionScale)) + '"><mxCell/></UserObject>' :
    '<mxCell id="0"/>';
  return `<diagram id="${xmlAttribute(id)}" name="${xmlAttribute(name)}">` +
    `<mxGraphModel ${paper} grid="1" gridSize="10" math="0"${background}><root>${root}\n` +
    cells.join('\n') + '\n</root></mxGraphModel></diagram>';
}

export async function drawioDocument(pages, signal, pictures = new Map(), defaultLayerName = 'Drawing') {
  const diagrams = [];
  const projected = pages.map(pageGeometry);
  const pagesById = new Map(projected.map((page) => [page.id, page]));
  const positions = new Map();
  for (const group of pageBackgroundGroups(projected)) {
    const position = framePosition(group);
    for (const { id } of group) positions.set(id, position);
  }
  for (const page of projected) {
    signal.throwIfAborted();
    const backgrounds = pageBackgrounds(pagesById, page.id);
    // The receiving editor only paints the immediate source page's own objects.
    const board = backgrounds.length > 1 ? pageGeometry({
      ...withBackgroundLayers(page, backgrounds), materializedBackground: true,
    }) : page;
    diagrams.push(await drawioPage(board, positions.get(page.id), pictures, pagesById, defaultLayerName, signal));
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile compressed="false" type="device" pages="${pages.length}">\n` +
    diagrams.join('\n') + '\n</mxfile>';
}

export async function drawioFigure(objects, name, signal, pictures = new Map(), { layers, dimensionScale, defaultLayerName } = {}) {
  return drawioDocument([{ id: 'strata', name, objects, layers, dimensionScale }], signal, pictures, defaultLayerName);
}
