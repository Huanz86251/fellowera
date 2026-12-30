import { topicDisplayLabel } from './mind-map.js';
import { inkStroke, linePath, pointBounds } from '../shared/ink.js';
import { graphemeClipper, graphemeSegments, normalizeLineBreaks } from '../shared/text-segments.js';
import { columnName } from '../spreadsheet/cells.js';
import { shapeBounds, shapeGeometry, shapesById } from './catalog.js';
import { angularLayout, angularMode, arcLengthKind, dimensionEnds, dimensionLabel, dimensionLayout, dimensionSeriesLayout, dimensionSpan,
  figureSymbols, hasFigureSymbols, ordinateKind, ordinateLayout, radialLabel, radialLayout, radialMode, seriesMode } from './dimensions.js';
import { anchoredLabelRows, angularDimensionBasis, angularSourceMap, edgePath, labelOrigin, radialDimensionBasis, resolveDimensionEnd, resolveEnd, shapeMap } from './model.js';
import { defaultDiagramLayers, layerOf } from './layers.js';
import { overlapPanelBox, panelBounds } from './panels.js';
import { smoothPenPoints } from './pen.js';
import { segmentCrossesBox } from './routing.js';
import { dashPattern, edgeMarkers, hiddenShaft, markerPath, parallelLines, trimStart } from './styles.js';
import { arrowLight, surfaceGradient } from './appearance.js';
import { swimlaneLayout } from './swimlanes.js';

const portableFallback = '"Segoe UI Symbol", "DejaVu Sans", sans-serif';
export const figureFamily = 'Arial, "Strata Figure Sans", "Strata Diagram CJK", "Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", ' + portableFallback;
export const figureFontFamily = (face) => face ? '"' + face + '", ' + figureFamily : figureFamily;
export const portableFigureFamily = 'Arial, "FellowEra Figure Sans", "Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", ' + portableFallback;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function loadFigureFont(objects) {
  const labels = objects.flatMap(({ label, preview, lanePool }) =>
    [label || '', ...(preview?.cells.flat() ?? []), ...(lanePool?.lanes.map(({ name }) => name) ?? []), ...(lanePool?.phases?.map(({ name }) => name) ?? [])]);
  const sample = labels.find((value) => cjk.test(value));
  const technical = objects.some(({ dimension }) => dimension?.kind === 'diameter' || dimension?.kind === arcLengthKind) ||
    labels.some(hasFigureSymbols);
  const pending = [];
  if (sample) pending.push(document.fonts.load('22px "Strata Diagram CJK"', sample));
  if (technical) pending.push(document.fonts.load('22px "Strata Figure Sans"', figureSymbols));
  return Promise.all(pending).then((fonts) => fonts.flat());
}

let measuring;
export function lineFont(line, family = figureFamily) {
  return `${line.italic ? 'italic ' : ''}${line.bold ? '700 ' : ''}${line.fontSize}px ${family}`;
}

export function measureFigureText(value, size, emphasis) {
  if (typeof document === 'undefined') return value.length * size * .6;
  measuring ??= document.createElement('canvas').getContext('2d');
  measuring.font = lineFont({ ...emphasis, fontSize: size }, figureFontFamily(emphasis?.fontFace));
  return measuring.measureText(value).width;
}

export function textDirection(value) {
  const first = [...value].find((character) => /\p{L}/u.test(character));
  return first && /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(first) ? 'rtl' : 'ltr';
}

export function wrapFigureText(value, maxWidth, size, measure) {
  const rows = [];
  for (const paragraph of normalizeLineBreaks(value).split('\n')) {
    let line = '';
    const tokens = paragraph.match(/\S+|\s+/g) ?? [];
    for (const token of tokens) {
      if (!token.trim()) {
        if (line) line += ' ';
        continue;
      }
      if (line.trim() && measure(line + token, size) > maxWidth) {
        rows.push(line.trimEnd());
        line = '';
      }
      if (measure(token, size) <= maxWidth) {
        line += token;
      } else {
        for (const { segment: character } of graphemeSegments(token)) {
          if (line && measure(line + character, size) > maxWidth) {
            rows.push(line.trimEnd());
            line = '';
          }
          line += character;
        }
      }
    }
    rows.push(line.trimEnd());
  }
  return rows;
}

function labelsFor(item, measure) {
  const label = topicDisplayLabel(item);
  if (!label?.trim()) return [];
  const { x, y, width, height } = item;
  measure = labelMeasure(measure, item);
  const caption = shapesById.get(item.shape)?.caption;
  const narrow = ['diamond', 'triangle'].includes(item.shape);
  const headroom = item.shape === 'triangle' ? .67 : .5;
  const maxWidth = Math.max(12, caption ? Math.max(135, width * 1.25) : width * (narrow ? .55 : .89));
  const maxHeight = Math.max(11, item.groupFrame ? Math.min(44, height * .27) : caption ? 85 : height * (narrow ? .43 : .86));
  let size = item.fontSize;
  const words = label.match(/[\p{Script=Latin}\p{Script=Cyrillic}]{3,22}/gu) ?? [];
  const longestWord = Math.max(1, ...words.map((word) => measure(word, size)));
  size = Math.min(size, Math.max(size * .8, size * maxWidth / longestWord));
  let rows = wrapFigureText(label, maxWidth, size, measure);
  while (size > 10 && rows.length * size * 1.19 > maxHeight) {
    size -= 1;
    rows = wrapFigureText(label, maxWidth, size, measure);
  }
  size = Math.min(size, maxHeight / rows.length / 1.19);
  const center = x + width / 2;
  const baseline = item.groupFrame ? y + 6 + size : caption ? y + height + size + 5 :
    y + height * headroom - (rows.length - 1) * size * .595 + size * .34;
  return rows.map((value, index) => ({
    x: center, y: baseline + index * size * 1.19, value, fontSize: size, width: measure(value, size),
    ...labelStyle(item), direction: textDirection(value),
  }));
}

function labelMeasure(measure, item) {
  return (value, size) => measure(value, size, item);
}

function labelStyle(item) {
  return { color: item.textColor ?? item.color, bold: item.bold, italic: item.italic, underline: item.underline };
}

function worksheetTextSpace(width, inset = 0) {
  const margin = Math.min(7, width * .25);
  return { margin, contentWidth: Math.max(1, (width - 2 * margin - inset) * .92) };
}

export function worksheetRowHeight(input, width, fontSize, emphasis) {
  const { contentWidth } = worksheetTextSpace(width);
  const lines = wrapFigureText(input, contentWidth, fontSize, (text, size) => measureFigureText(text, size, emphasis));
  return Math.ceil(Math.max(fontSize / .57, lines.length * fontSize * 1.28 + 2));
}

export function worksheetExportText(item, input, width, height, heading = false, format, inset = 0) {
  const value = normalizeLineBreaks(input);
  const style = { ...item, ...(heading && { bold: true }), ...format, textColor: format?.color ?? item.textColor ?? item.color };
  const measure = labelMeasure(measureFigureText, style);
  const { margin, contentWidth } = worksheetTextSpace(width, inset);
  const contentHeight = Math.max(1, height - 2);
  const fullSize = Math.max(1, Math.min(format?.fontSize ?? item.fontSize, height * (heading ? .57 : .68)));
  // Allow for the receiving editor's font metrics, then leave native wrapping enabled.
  const fits = (size) => wrapFigureText(value, contentWidth, size, measure).length * size * 1.28 <= contentHeight;
  let fontSize = fullSize;
  if (value && !fits(fullSize)) {
    let minimum = 1, maximum = fullSize;
    for (let step = 0; step < 9; step++) {
      const trial = (minimum + maximum) / 2;
      if (fits(trial)) minimum = trial;
      else maximum = trial;
    }
    fontSize = minimum;
  }
  const direction = textDirection(value);
  return { value, fontSize, margin, direction, lines: value.split('\n').map((line) =>
    ({ value: line, fontSize, ...labelStyle(style), direction, fontFace: format?.fontFace, strike: format?.strike })) };
}

export function textBounds(labels) {
  return labels.flatMap(({ x, y, width, fontSize, anchor }) => {
    const left = anchor === 'start' ? x : x - width / 2;
    return [[left, y - fontSize], [left + width, y + fontSize * .3]];
  });
}

function measuredLabel(item, measure, value, [cx, cy], [nx, ny]) {
  const { weight, fontSize } = item;
  const width = labelMeasure(measure, item)(value, fontSize);
  const gap = 6 + weight / 2 + Math.abs(nx) * width / 2 + Math.abs(ny) * fontSize * .65;
  return [{ ...labelStyle(item), value, width, fontSize, direction: textDirection(value),
    x: cx + nx * gap, y: cy + ny * gap + fontSize * .35 }];
}

function measuredCurves(item, { guides, arcs, arrows }) {
  const { color, weight } = item;
  const path = (line, strokeWidth) => ({ d: linePath(line), points: line, stroke: color, fill: 'none', width: strokeWidth });
  return [...guides.map((line) => path(line, weight * .72)),
    ...arcs.map(({ commands, sampled }) => ({ ...path(sampled, arcs.length > 1 ? weight * .72 : weight),
      d: commands.map(({ type, values }) => type + ' ' + values.map((n) => Math.round(n * 100) / 100).join(' ')).join(' '),
      dash: dashPattern(item.strokeStyle, weight) })),
    ...arrows.map((line) => path(line, weight))];
}

function angleFigure(item, nodes, measure, sources) {
  const basis = angularDimensionBasis(item, nodes, sources);
  const layout = angularLayout(basis, item.dimension, item.weight, item.strokeStyle === 'double');
  const value = item.label.trim() || (basis.unavailable ? '—' : layout.label);
  const labels = measuredLabel(item, measure, value, layout.center, layout.normal);
  const paths = measuredCurves(item, layout);
  const { points } = layout;
  return { id: item.id, kind: item.kind, dimension: { ...layout, ends: basis.ends, unavailable: basis.unavailable }, points, paths, labels,
    bounds: pointBounds([...paths.flatMap((path) => path.points), ...textBounds(labels)], item.weight / 2) };
}

function radialFigure(item, nodes, measure, scale) {
  const { color, weight } = item;
  const double = item.strokeStyle === 'double';
  const basis = radialDimensionBasis(item, nodes);
  const layout = radialLayout(basis, item.dimension, weight, double);
  const { points, arrows, anchor, labelNormal, arcs } = layout;
  const value = item.label.trim() || (basis.unavailable ? '—' : radialLabel(basis, item.dimension, scale));
  const labels = measuredLabel(item, measure, value, anchor, labelNormal);
  const tracks = arcs ? [] : double ? parallelLines(points, weight * .77) : [points];
  const paths = arcs ? measuredCurves(item, layout) :
    [...tracks, ...arrows].map((line) => ({ d: linePath(line), points: line, stroke: color, fill: 'none', width: weight,
      ...(line === points && { dash: dashPattern(item.strokeStyle, weight) }) }));
  return { id: item.id, kind: item.kind, dimension: { ...layout, basis }, points, paths, labels,
    bounds: pointBounds([...paths.flatMap((path) => path.points), ...textBounds(labels)], weight / 2) };
}

function dimensionWitness(item, points) {
  return { d: linePath(points), points, stroke: item.color, fill: 'none', width: item.weight * .72 };
}

function linearDimensionParts(item, { lines, points, normal, center, side }, measure, value) {
  const { color, weight } = item;
  const labels = measuredLabel(item, measure, value, center, normal.map((coordinate) => coordinate * side));
  const tracks = item.strokeStyle === 'double' ? parallelLines(points, weight * .77) : [points];
  const paths = [...tracks, ...lines.slice(3)].map((line) => ({
    d: linePath(line), points: line, stroke: color, fill: 'none', width: weight,
    ...(line === points && { dash: dashPattern(item.strokeStyle, weight) }),
  }));
  return { paths, labels };
}

function dimensionFigure(item, nodes, measure, scale) {
  const layout = dimensionLayout([resolveEnd(item.from, nodes), resolveEnd(item.to, nodes)], item.dimension, item.weight);
  const { lines, span, points } = layout;
  const value = item.label.trim() || dimensionLabel(span, scale);
  const { paths, labels } = linearDimensionParts(item, layout, measure, value);
  return { id: item.id, kind: item.kind, dimension: layout, points,
    paths: [...lines.slice(0, 2).map((line) => dimensionWitness(item, line)), ...paths], labels,
    bounds: pointBounds([...lines.flat(), ...paths.flatMap((path) => path.points), ...textBounds(labels)], item.weight / 2) };
}

function staggerChainLabels(labels, horizontal, side) {
  const { fontSize } = labels[0];
  const spacing = 8 + (horizontal ? fontSize * 1.3 : Math.max(...labels.map(({ width }) => width)));
  const tracks = [];
  return labels.map((label) => {
    const [[left, top], [right, bottom]] = textBounds([label]);
    const start = horizontal ? left : top;
    const end = horizontal ? right : bottom;
    const free = tracks.findIndex((prior) => prior + 6 <= start);
    const track = free < 0 ? tracks.length : free;
    tracks[track] = end;
    const shift = track * spacing * side;
    return horizontal ? { ...label, y: label.y - shift } : { ...label, x: label.x + shift };
  });
}

function dimensionSeriesFigure(item, nodes, measure, scale) {
  const anchors = dimensionEnds(item).map((end) => resolveEnd(end, nodes));
  const { dimension, weight, fontSize } = item;
  const horizontal = dimension.axis === 'horizontal';
  let layout = dimensionSeriesLayout(anchors, dimension, weight);
  const values = layout.spans.map(({ span }) => dimensionLabel(span, scale));
  if (dimension.kind === 'baseline') {
    const measureLabel = labelMeasure(measure, item);
    const spacing = 12 + (horizontal ? fontSize * 1.3 : Math.max(...values.map((value) => measureLabel(value, fontSize))));
    if (spacing > dimension.spacing) layout = dimensionSeriesLayout(anchors, { ...dimension, spacing }, weight);
  }
  const parts = layout.spans.map((span, index) => linearDimensionParts(item, span, measure, values[index]));
  const lines = parts.flatMap((part) => part.labels);
  const labels = dimension.kind === 'chain' ? staggerChainLabels(lines, horizontal, layout.spans[0].side) : lines;
  const paths = [...layout.guides.map((line) => dimensionWitness(item, line)), ...parts.flatMap((part) => part.paths)];
  return { id: item.id, kind: item.kind, dimension: layout, points: layout.spans.at(-1).points, paths, labels,
    bounds: pointBounds([...paths.flatMap((path) => path.points), ...textBounds(labels)], item.weight / 2) };
}

function ordinateDimensionFigure(item, nodes, measure, scale) {
  const ends = dimensionEnds(item);
  const anchors = ends.map((end) => resolveDimensionEnd(item, end, nodes));
  const frame = pointBounds(ends.flatMap((end, index) => {
    const node = nodes.get(end.port?.id);
    return node ? [[node.x, node.y], [node.x + node.width, node.y + node.height]] : [anchors[index]];
  }), 0);
  const originStyle = { ...item, bold: true };
  const spans = ordinateLayout(anchors, item.dimension, frame, (value, origin) => ({
    width: labelMeasure(measure, origin ? originStyle : item)(value, item.fontSize), height: item.fontSize * 1.3,
  }), scale);
  const labels = spans.flatMap(({ center, normal, value, origin }) =>
    measuredLabel(origin ? originStyle : item, measure, value, center, normal));
  const paths = spans.flatMap(({ center: [x, y], points, origin }) => {
    const guide = { ...dimensionWitness(item, points), dash: dashPattern(item.strokeStyle, item.weight) };
    if (!origin) return [guide];
    const radius = Math.max(3, item.weight * 1.6);
    const diamond = [[x, y - radius], [x + radius, y], [x, y + radius], [x - radius, y], [x, y - radius]];
    return [guide, { d: linePath(diamond) + ' Z', points: diamond, fill: item.color, stroke: 'none', width: 0 }];
  });
  return { id: item.id, kind: item.kind, dimension: { spans }, points: spans.at(-1).points, paths, labels,
    bounds: pointBounds([...paths.flatMap((path) => path.points), ...textBounds(labels)], item.weight / 2) };
}

function labelSlotScore(labels, { boxes, paths }) {
  const box = pointBounds(textBounds(labels), 3);
  const collisions = boxes.filter(({ left, top, right, bottom }) =>
    left < box.right && right > box.left && top < box.bottom && bottom > box.top).length;
  const crossing = paths.some((path) => path.some((point, at) => at && segmentCrossesBox(path[at - 1], point, box)));
  return collisions * 2 + Number(crossing);
}

function clearLabelSlot(item, points, measure, space, middle) {
  const size = item.fontSize;
  const rows = wrapFigureText(item.label, 14 * size, size, measure);
  const widths = rows.map((value) => measure(value, size));
  const width = Math.max(...widths);
  let best;
  let pressure = Infinity;
  const shifts = [0, .12, -.12, .24, -.24, .36, -.36];
  const routes = points.slice(1).map((_, index) => index)
    .sort((a, b) => Math.abs(middle.index - a) - Math.abs(middle.index - b));
  const style = { fontSize: size, ...labelStyle(item), background: item.labelBackground };
  for (const index of routes) {
    const [x, y] = points[index];
    const dx = points[index + 1][0] - x;
    const dy = points[index + 1][1] - y;
    if (Math.hypot(dx, dy) < .01) continue;
    const vertical = Math.abs(dy) > Math.abs(dx);
    const at = index === middle.index ? middle.ratio : .5;
    for (const shift of shifts) {
      const ratio = Math.max(.1, Math.min(.9, at + shift));
      for (const side of [1, -1]) {
        const center = x + ratio * dx + (vertical ? side * (width / 2 + 8) : 0);
        const baseline = y + ratio * dy + (vertical ? size * .3 - (rows.length - 1) * size * .595 :
          side === 1 ? -7 - (rows.length - 1) * size * 1.19 : 7 + size);
        const labels = rows.map((value, row) => ({ ...style, value, x: center, y: baseline + row * size * 1.19,
          width: widths[row], direction: textDirection(value) }));
        const score = labelSlotScore(labels, space);
        if (!score) return { labels, score };
        if (score < pressure) { pressure = score; best = labels; }
      }
    }
  }
  return best && { labels: best, score: pressure };
}

function connectorLabels(item, points, measure, space) {
  if (!item.label?.trim()) return [];
  measure = labelMeasure(measure, item);
  const anchored = anchoredLabelRows(item);
  if (anchored) return anchored.map((value, index) => {
    const { end, offset } = item.labelAnchors[index];
    const [x, y] = labelOrigin(end, points[0], points.at(-1));
    return { x: x + offset[0], y: y + offset[1], value, fontSize: item.fontSize, width: measure(value, item.fontSize),
      ...labelStyle(item), direction: textDirection(value), ...(item.labelBackground && { background: item.labelBackground }) };
  });
  const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
  let remaining = lengths.reduce((sum, length) => sum + length, 0) / 2;
  let index = 0;
  while (index < lengths.length - 1 && remaining > lengths[index]) remaining -= lengths[index++];
  const ratio = remaining / (lengths[index] || 1);
  const placement = space && item.labelBackground && clearLabelSlot(item, points, measure, space, { index, ratio });
  if (placement && placement.score < 2) return placement.labels;
  const [x, y] = points[index];
  const dx = points[index + 1][0] - x;
  const dy = points[index + 1][1] - y;
  const fontSize = item.fontSize;
  const vertical = Math.abs(dy) > Math.abs(dx);
  if (vertical && placement) return placement.labels;
  const runWidth = points.every(([, atY]) => Math.abs(atY - y) < .01) ? Math.abs(points.at(-1)[0] - points[0][0]) : Math.abs(dx);
  const labelWidth = vertical ? 14 * fontSize : Math.min(14 * fontSize, Math.max(2.5 * fontSize, runWidth - 14));
  const rows = wrapFigureText(item.label, labelWidth, fontSize, measure);
  const width = Math.max(...rows.map((value) => measure(value, fontSize)));
  const center = x + dx * ratio + (vertical ? width / 2 + 8 : 0);
  const baseline = y + dy * ratio - (vertical ? (rows.length - 1) * fontSize * .595 - fontSize * .3 : 7 + (rows.length - 1) * fontSize * 1.19);
  const labels = rows.map((value, row) => ({ x: center, y: baseline + row * fontSize * 1.19, value, fontSize,
    width: measure(value, fontSize), ...labelStyle(item), ...(item.labelBackground && { background: item.labelBackground }),
    direction: textDirection(value) }));
  return placement && labelSlotScore(labels, space) >= 2 ? placement.labels : labels;
}

function worksheetTracks(length, count, weights, offset = 0) {
  const sizes = weights ?? Array(count).fill(1);
  const scale = length / sizes.reduce((sum, part) => sum + part, 0);
  return sizes.map((part) => {
    const size = part * scale;
    const track = { offset, size };
    offset += size;
    return track;
  });
}

export function worksheetTableGeometry(item) {
  const { x, y, width, height, preview } = item;
  const { cells, layout } = preview;
  const columns = Math.max(...cells.map((values) => values.length));
  const header = layout ? height * layout.header : Math.min(height * .34, 33);
  const rowTracks = worksheetTracks(height - header, cells.length, layout?.rows, header);
  const columnTracks = worksheetTracks(width, columns, layout?.columns);
  const border = { stroke: item.color, fill: 'none', width: Math.min(item.weight, 1.3) };
  const rectangle = (left, top, w, h) => linePath([[left, top], [left + w, top], [left + w, top + h], [left, top + h]]) + ' Z';
  const paths = [{ ...border, d: rectangle(x, y, width, height), fill: '#ffffff' },
    { ...border, d: rectangle(x, y, width, header), fill: '#e0f1e9' }];
  const rules = [];
  for (const { offset } of rowTracks.slice(1)) rules.push(linePath([[x, y + offset], [x + width, y + offset]]));
  for (const { offset } of columnTracks.slice(1)) rules.push(linePath([[x + offset, y + header], [x + offset, y + height]]));
  if (rules.length) paths.push({ ...border, d: rules.join(' '), stroke: '#cbdad4', width: 1 });
  return { paths, table: { header, rowTracks, columnTracks } };
}

function tableScene(item, measure) {
  const { x, y, width, preview } = item;
  const { row, column, cells } = preview;
  const { paths, table } = worksheetTableGeometry(item);
  const { header, rowTracks, columnTracks } = table;
  function text(raw, left, baseline, maxWidth, size, emphasis) {
    const value = raw.replace(/\s+/gu, ' ').trim();
    if (!value || maxWidth < size) return;
    const plain = labelMeasure(measure, emphasis);
    let shown = value;
    if (plain(shown, size) > maxWidth) {
      // Probe only whole characters. Measuring a partial glyph can return a
      // different width, and fully segmenting every wide cell is expensive.
      const cut = graphemeClipper();
      let low = 0;
      let high = value.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const end = cut(value, middle, 'right');
        if (end <= high && plain(value.slice(0, end) + '…', size) <= maxWidth) low = end;
        else high = middle - 1;
      }
      shown = value.slice(0, low) + '…';
    }
    return { x: left, y: baseline, value: shown, fontSize: size, width: plain(shown, size), ...labelStyle(emphasis),
      direction: textDirection(shown), anchor: 'start' };
  }
  const columns = columnTracks.length;
  const lastRow = row + (preview.sourceRows?.at(-1) ?? cells.length - 1);
  const lastColumn = column + (preview.sourceColumns?.at(-1) ?? columns - 1);
  const extent = `${columnName(column + (preview.sourceColumns?.[0] ?? 0))}${row + (preview.sourceRows?.[0] ?? 0) + 1}–${columnName(lastColumn)}${lastRow + 1}`;
  const suffix = preview.totalRows > lastRow + 1 || preview.totalColumns > lastColumn + 1 ? ` / ${preview.totalRows}×${preview.totalColumns}` : '';
  const title = `${item.label} · ${extent}${suffix}`;
  const caption = header > 0 && text(title, x + 8, y + header * .67, width - 16, Math.min(15, header * .57), { ...item, bold: true });
  const rows = cells.map((values, r) => {
    const { offset, size } = rowTracks[r];
    const fontSize = Math.max(1, Math.min(item.fontSize, size * .68));
    return columnTracks.map((track, c) => text(values[c] ?? '', x + track.offset + 7,
      y + offset + size * .64, track.size - 14, fontSize, item));
  });
  return { paths, labels: [caption, ...rows.flat()].filter(Boolean), table: { ...table, title, caption, rows } };
}

export function swimlaneFigure(item, measure = measureFigureText) {
  const { title, corner, lanes, phases } = swimlaneLayout(item);
  const columns = item.lanePool.direction === 'columns';
  const stroke = { stroke: item.color, width: item.weight };
  const path = ({ x, y, width, height }, fill = 'none') => ({
    d: linePath([[x, y], [x + width, y], [x + width, y + height], [x, y + height]]) + ' Z', fill, ...stroke,
  });
  const labels = (area, value) => labelsFor({
    ...item, ...area, shape: 'rectangle', label: value, fontSize: Math.min(item.fontSize, 17),
  }, measure);
  const titlePart = { box: title, paths: [path(title, item.fill)], labels: labels(title, item.label) };
  const laneParts = lanes.map((slot) => ({
    ...slot, paths: [path(slot.box), path(slot.header, item.fill)], labels: labels(slot.header, slot.name),
  }));
  const cornerPart = corner && { box: corner, paths: [path(corner, item.fill)], labels: [] };
  const phaseParts = phases.map((phase, index) => {
    const { x, y, width, height } = phase.content;
    const divider = index ? [[x, y], columns ? [x + width, y] : [x, y + height]] : null;
    const paths = [path(phase.header, item.fill)];
    if (divider) paths.push({ d: linePath(divider), fill: 'none', stroke: item.color, width: Math.max(1, item.weight * .65), dash: [7, 5] });
    return { ...phase, paths, divider, labels: labels(phase.header, phase.name) };
  });
  return { direction: item.lanePool.direction, title: titlePart, corner: cornerPart, lanes: laneParts, phases: phaseParts };
}

function paintOrder(item, nodes) {
  if (item.lanePool || item.groupFrame) return 0;
  // SVG lines can be foreground artwork. Keep their order among shapes in the same layer.
  if (item.kind !== 'edge' || item.sourceOrder) return 2;
  const separateGroup = ({ port }) => nodes.get(port?.id)?.groupIds?.find((id) => !item.groupIds?.includes(id));
  const from = separateGroup(item.from);
  const to = separateGroup(item.to);
  return from && to && from !== to && !item.dimension ? 3 : 1;
}

export function figureItem(item, nodes, measure = measureFigureText, complete = true, space, dimensionScale, angularSources) {
  const { color, weight } = item;
  if (item.lanePool) {
    const pool = swimlaneFigure(item, measure);
    const parts = [pool.title, ...pool.lanes, ...(pool.corner ? [pool.corner] : []), ...pool.phases];
    const { x, y, width, height } = item;
    return { id: item.id, kind: item.kind, lanePool: pool,
      bounds: pointBounds([[x, y], [x + width, y + height]], weight / 2),
      labels: parts.flatMap(({ labels }) => labels), paths: parts.flatMap(({ paths }) => paths) };
  }
  if (item.kind === 'ink') {
    const points = item.polished ? smoothPenPoints(item.points, weight) : item.points;
    const decorated = item.strokeStyle && item.strokeStyle !== 'solid' && points.length > 1;
    if (decorated && item.strokeStyle === 'double') {
      const tracks = parallelLines(points, weight * .8);
      return { id: item.id, kind: item.kind, bounds: pointBounds(tracks.flat(), weight / 2), labels: [],
        paths: tracks.map((track) => ({ d: linePath(track), stroke: color, fill: 'none', width: weight * .72 })) };
    }
    const ink = inkStroke(points, { width: weight, polished: item.polished && !decorated, pen: item.pen, complete });
    return { id: item.id, kind: item.kind, bounds: ink.bounds, labels: [], paths: [
      { d: ink.path, stroke: ink.filled ? 'none' : color, fill: ink.filled ? color : 'none', width: weight, dash: dashPattern(item.strokeStyle, weight) },
    ] };
  }
  if (item.dimension?.mode === angularMode) return angleFigure(item, nodes, measure, angularSources);
  if (item.dimension?.mode === radialMode) return radialFigure(item, nodes, measure, dimensionScale);
  if (item.dimension?.kind === ordinateKind) return ordinateDimensionFigure(item, nodes, measure, dimensionScale);
  if (item.dimension?.mode === seriesMode) return dimensionSeriesFigure(item, nodes, measure, dimensionScale);
  if (item.dimension) return dimensionFigure(item, nodes, measure, dimensionScale);
  if (item.kind === 'edge') {
    const points = space?.edges.get(item.id) ?? edgePath(item, nodes);
    const [from, to] = edgeMarkers(item);
    const start = markerPath(points.slice().reverse(), from, color, weight);
    const end = markerPath(points, to, color, weight);
    const shaft = trimStart(trimStart(points, start?.trim).slice().reverse(), end?.trim).slice().reverse();
    const double = item.strokeStyle === 'double';
    const tracks = hiddenShaft(item) ? [] : double ? parallelLines(shaft, weight * .77) : [shaft];
    const paths = tracks.map((track) => ({ d: linePath(track), stroke: color, fill: 'none', width: double ? weight * .72 : weight,
      ...(item.strokeEnds && { strokeEnds: item.strokeEnds }), dash: dashPattern(item.strokeStyle, weight) }));
    if (start) paths.push(start.part);
    if (end) paths.push(end.part);
    const labels = connectorLabels(item, points, measure, space);
    const labelPoints = [];
    // Disjoint labels must not paint a backdrop across the entire connector.
    const groups = anchoredLabelRows(item) ? labels.map(line => [line]) : [labels];
    for (const group of groups) {
      if (!group.length) continue;
      const corners = textBounds(group);
      const box = pointBounds(corners, 2);
      labelPoints.push(...corners);
      if (space) space.boxes.push(box);
      if (!group[0].background) continue;
      const { left, top, right, bottom } = box;
      const outline = [[left, top], [right, top], [right, bottom], [left, bottom]];
      paths.push({ d: linePath(outline) + ' Z', fill: group[0].background, stroke: 'none', width: 0, labelBackdrop: true });
      labelPoints.push(...outline);
    }
    const light = arrowLight(item, shaft);
    return { id: item.id, kind: item.kind, points, ...(light && { light }),
      bounds: pointBounds([...points, ...tracks.flat(), ...(start?.outline ?? []), ...(end?.outline ?? []), ...labelPoints],
        Math.max(weight / 2, light ? light.radius * 1.6 : 0)), paths, labels };
  }
  const { x, y, width, height } = item;
  if (item.kind === 'table') return { id: item.id, kind: item.kind, bounds: pointBounds([[x, y], [x + width, y + height]], 1), ...tableScene(item, measure) };
  if (item.kind === 'image') return { id: item.id, kind: item.kind, bounds: pointBounds([[x, y], [x + width, y + height]]),
    paths: [], labels: [], image: { asset: item.asset, x, y, width, height,
      ...(item.imageCrop && { imageCrop: item.imageCrop }), ...(item.imageFlip && { imageFlip: item.imageFlip }),
      ...(item.imageRotation && { imageRotation: item.imageRotation }) } };
  const labels = labelsFor(item, measure);
  const points = item.kind === 'shape' ? shapeBounds(item.shape, item) : [[x, y], [x + width, y + height]];
  const paths = [];
  if (item.kind === 'shape') {
    const double = item.strokeStyle === 'double';
    const rail = double ? Math.min(weight * .72, Math.min(width, height) * .11) : weight;
    const geometry = shapeGeometry(item.shape, item);
    const outlined = geometry[0]?.role === 'outline';
    const gradient = surfaceGradient(item.surface, item.fill, y, y + height);
    paths.push(...geometry.map(({ role, d }) => ({ d, stroke: role === 'fill' ? 'none' : color,
      fill: role === 'detail' ? 'none' : item.fill, width: role === 'outline' ? rail : weight,
      ...(item.strokeEnds && { strokeEnds: item.strokeEnds }),
      ...(gradient && role !== 'detail' && { gradient }),
      dash: role === 'outline' || !outlined ? dashPattern(item.strokeStyle, weight) : undefined })));
    if (double) {
      const inset = Math.min(weight * 2, Math.min(width, height) * .2);
      const inner = shapeGeometry(item.shape, { ...item, x: x + inset, y: y + inset, width: width - 2 * inset, height: height - 2 * inset });
      const outlines = inner.filter(({ role }) => role === 'outline');
      paths.push(...(outlines.length ? outlines : inner).map(({ d }) => ({ d, stroke: color, fill: 'none', width: rail })));
    }
  }
  const strokeMargin = paths.some(({ stroke }) => stroke !== 'none') ? weight / 2 : 0;
  const bounds = pointBounds([...points, ...textBounds(labels)], strokeMargin);
  return { id: item.id, kind: item.kind, bounds, paths, labels, ...(item.note && { note: item.note }) };
}

export function figureHierarchy(scene) {
  const root = new Map();
  for (const item of scene) {
    let parent = root;
    for (const groupId of item.groupIds ?? []) {
      const key = 'g' + groupId;
      const group = parent.get(key) ?? { groupId, members: new Map() };
      // A group occupies the paint position of its topmost member.
      parent.delete(key);
      parent.set(key, group);
      parent = group.members;
    }
    parent.set('s' + item.id, item);
  }
  function resolve(members) {
    return [...members.values()].map((member) => {
      if (!member.members) return member;
      const children = resolve(member.members);
      const { x, y, width, height } = figureBounds(children, 0);
      return { groupId: member.groupId, children, bounds: { left: x, top: y, right: x + width, bottom: y + height } };
    });
  }
  return resolve(root);
}

function flattenFigures(figures) {
  return figures.flatMap((figure) => figure.children ? flattenFigures(figure.children) : [figure]);
}

export function figureScene(objects, measure = measureFigureText, layers = defaultDiagramLayers, dimensionScale) {
  const nodes = shapeMap(objects);
  const sources = objects.some(({ dimension }) => dimension?.rays) ? angularSourceMap(objects) : undefined;
  const hasLabels = objects.some((item) => item.kind === 'edge' && item.labelBackground && item.label?.trim());
  const edges = hasLabels ? new Map(objects.filter(({ kind, dimension }) => kind === 'edge' && !dimension)
    .map((item) => [item.id, edgePath(item, nodes)])) : null;
  const space = edges && { edges,
    paths: objects.filter(item => edges.has(item.id) && !hiddenShaft(item)).map(item => edges.get(item.id)),
    boxes: [...nodes.values()].map((node) => pointBounds(shapeBounds(node.shape, node), 2)) };
  const priorities = new Map();
  const items = objects.map((item) => {
    priorities.set(item.id, paintOrder(item, nodes));
    const drawing = figureItem(item, nodes, measure, true, space, dimensionScale, sources);
    return { ...drawing, ...(item.groupFrame && { groupFrame: true }),
      ...(item.groupIds?.length && { groupIds: item.groupIds }), ...(item.layerId !== undefined && { layerId: item.layerId }) };
  });
  const order = new Map(layers.map(({ id }, index) => [id, index]));
  const ordered = items.sort((a, b) => (order.get(layerOf(a)) ?? 0) - (order.get(layerOf(b)) ?? 0) ||
    priorities.get(a.id) - priorities.get(b.id));
  return items.some((item) => item.groupIds) ? flattenFigures(figureHierarchy(ordered)) : ordered;
}

export function figureBoard(board, measure) {
  return figureScene(board.objects, measure, board.layers, board.dimensionScale);
}

export function fixedDimensionLabels(objects, dimensionScale) {
  const calculatedLength = ({ dimension, label }) => dimension && dimension.mode !== angularMode && !label.trim();
  if (!objects.some(calculatedLength)) return objects;
  const nodes = shapeMap(objects);
  return objects.map((item) => {
    if (!calculatedLength(item)) return item;
    if (item.dimension.mode === radialMode) {
      const basis = radialDimensionBasis(item, nodes);
      return { ...item, label: basis.unavailable ? '—' : radialLabel(basis, item.dimension, dimensionScale) };
    }
    const span = dimensionSpan(resolveEnd(item.from, nodes), resolveEnd(item.to, nodes), item.dimension.mode);
    return { ...item, label: dimensionLabel(span, dimensionScale) };
  });
}

function boundingRectangle({ left, top, right, bottom }) {
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function figureDelivery(scene, { panels = [], scope, panelLabels = true }, measure = measureFigureText) {
  if (!scope || scope === 'drawing') return { scene, box: figureBounds(scene), regions: [] };
  const regions = scope === 'combined' ? panels : panels.filter(({ id }) => String(id) === scope);
  if (!regions.length) throw new Error('This figure panel is no longer available.');
  const includes = (bounds) => {
    const box = boundingRectangle(bounds);
    return regions.some((region) => overlapPanelBox(region, box));
  };
  const visible = scene.filter(({ bounds }) => includes(bounds)).map((drawing) => ({
    ...drawing, labels: drawing.labels.filter((line) => includes(pointBounds(textBounds([line])))),
  }));
  if (panelLabels) for (const region of regions) {
    if (!region.label) continue;
    const inset = Math.min(10, region.width * .06, region.height * .06);
    const maxSize = Math.min(22, region.height * .36);
    const widthAtSize = measure(region.label, maxSize, { bold: true });
    const fontSize = maxSize * Math.min(1, (region.width - inset * 2) / (widthAtSize || 1));
    const line = { value: region.label, x: region.x + inset, y: region.y + inset + fontSize,
      width: measure(region.label, fontSize, { bold: true }), fontSize, bold: true, color: '#233d35',
      direction: textDirection(region.label), anchor: 'start' };
    visible.push({ id: -region.id, kind: 'text', bounds: pointBounds(textBounds([line])), labels: [line], paths: [] });
  }
  return { scene: visible, box: panelBounds(regions), regions };
}

export function figureBounds(scene, padding = 24) {
  const xs = scene.flatMap(({ bounds }) => [[bounds.left, bounds.top], [bounds.right, bounds.bottom]]);
  if (!xs.length) return { x: 0, y: 0, width: 100, height: 100 };
  const { left, top, right, bottom } = pointBounds(xs, padding);
  return { x: Math.floor(left), y: Math.floor(top), width: Math.ceil(right) - Math.floor(left), height: Math.ceil(bottom) - Math.floor(top) };
}
