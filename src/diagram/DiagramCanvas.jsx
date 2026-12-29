import { isCompositionKey } from '../shared/keyboard.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { linePath } from '../shared/ink.js';
import { useCapturedGestureTouch } from '../shared/ui.jsx';
import { shapesById } from './catalog.js';
import { DiagramPicture } from './DiagramPicture.jsx';
import { contourPointPosition, moveContourPoint, nearestContourSegment } from './contour-points.js';
import { boxBetween, drawnConnectorEnd, materializeRecognition, shapeBoxAt, shapeDragType } from './drawing.js';
import { alignItem, angularSourceMap, boundPoint, boxItem, canAlign, edgeItem, expandGroups, inkItem, maxStrokePoints, clamp, nearestPort, refreshSwimlaneMembership, reshapeSwimlanePool, resizeItem, resolveEnd, selectionUnits, shapeMap, swimlaneBandMinimum, swimlaneTarget, translateItem, translateSelection } from './model.js';
import { distance, recognizeStroke, straighten } from './recognize.js';
import { visibleDiagramObjects } from './layers.js';
import { figureBounds, figureFamily, figureItem, figureScene } from './scene.js';
import { canBelongToLane, laneCenter, resizeSwimlaneBand, swimlaneBandAxis, swimlaneLayout } from './swimlanes.js';
import { PathCutMark, PathInsertMark, PathJoinMarks, PathOutlineMarks, PathPointMarks, PathSegmentMarks } from './PathEditTools.jsx';
import { PathPenMarks } from './PathPenTools.jsx';
import { canClosePenPath, maxPenAnchors, pathPenTool, penAnchor, penPathItem } from './path-pen.js';

const brushes = new Set(['smart', 'pen', 'polish']);
const lines = new Set(['line', 'arrow']);
const connectorHandles = new Set(['from', 'to']);
const minimumBrushTravel = 4;

function fillViewport(view, size) {
  if (!size.width || !size.height) return view;
  const aspect = size.width / size.height;
  const width = Math.max(view.width, view.height * aspect);
  const height = Math.max(view.height, view.width / aspect);
  return { x: view.x - (width - view.width) / 2, y: view.y - (height - view.height) / 2, width, height };
}

function selectionBox([x, y], [endX, endY]) {
  return { x: Math.min(x, endX), y: Math.min(y, endY), width: Math.abs(endX - x), height: Math.abs(endY - y) };
}

function insideBox(box, { left, top, right, bottom }) {
  return left >= box.x && top >= box.y && right <= box.x + box.width && bottom <= box.y + box.height;
}

function madeObject(gesture, through, options, finished) {
  const { tool, start, scale, points, id, pen } = gesture;
  const { objects, style, snap, nodes } = options;
  const magnet = snap ? 18 / scale : 0;
  if (brushes.has(tool)) {
    if (!gesture.inkMoved) return null;
    const recognition = finished && tool === 'smart' ? recognizeStroke(points, scale) : null;
    const original = inkItem(id, points.slice(), style, false, pen);
    const info = { original, gestureTool: tool, scale, magnet };
    if (recognition) return { ...info, ...materializeRecognition(recognition, id, style, objects, magnet) };
    const width = tool === 'polish' ? Math.min(16, style.weight * 1.55) : style.weight;
    return { ...info, item: { ...original, weight: width, polished: tool !== 'pen' } };
  }
  if (lines.has(tool)) {
    if (finished && distance(start, through) * scale < 5) return null;
    const ends = straighten(start, through);
    const snapScale = snap ? scale : 0;
    const from = drawnConnectorEnd(objects, ends[0], ends[1], snapScale, nodes.get(gesture.fromNode));
    const to = drawnConnectorEnd(objects, ends[1], from.point, snapScale, nodes.get(gesture.toNode), from.port?.id);
    return { item: { ...edgeItem(id, ends, style, objects, 0, tool === 'arrow'), from, to } };
  }
  return { item: boxItem(id, tool === 'text' ? 'text' : 'shape', tool, boxBetween(start, through, tool, scale, gesture.constrained), style), magnet };
}

function objectChange(gesture, through, objects, snap, nodes) {
  const { item, start, handle, scale } = gesture;
  if (gesture.pathPoint) return { item: moveContourPoint(item, gesture.pathPoint, through[0] - start[0], through[1] - start[1]) };
  if (handle === 'resize') return { item: resizeItem(item, through, !gesture.freeResize) };
  if (connectorHandles.has(handle)) {
    const other = item[handle === 'from' ? 'to' : 'from'];
    const end = drawnConnectorEnd(objects, through, resolveEnd(other, nodes), snap ? scale : 0,
      item.dimension ? undefined : nodes.get(gesture.toNode), other.port?.id);
    return { item: { ...item, [handle]: end } };
  }
  const moved = translateItem(item, through[0] - start[0], through[1] - start[1], shapeMap(objects),
    item.dimension?.rays && angularSourceMap(objects));
  return gesture.align && canAlign(item) ? alignItem(moved, objects, 8 / scale) : { item: moved };
}

function changedPoolBand(gesture, through) {
  const { item, band, start } = gesture;
  const { kind, id, resized, minimum } = band;
  const axis = swimlaneBandAxis(item.lanePool.direction, kind) === 'x' ? 0 : 1;
  const slots = swimlaneLayout(item)[kind];
  if (resized) {
    const current = slots.find((slot) => slot.id === id);
    return resizeSwimlaneBand(item, kind, id, current.span + through[axis] - start[axis], minimum);
  }
  const closest = slots.reduce((best, slot) =>
    Math.abs(laneCenter(slot.box)[axis] - through[axis]) < Math.abs(laneCenter(best.box)[axis] - through[axis]) ? slot : best);
  if (closest.id === id) return item;
  const bands = item.lanePool[kind].slice();
  const from = bands.findIndex((slot) => slot.id === id);
  const to = bands.findIndex((slot) => slot.id === closest.id);
  const [moved] = bands.splice(from, 1);
  bands.splice(to, 0, moved);
  return { ...item, lanePool: { ...item.lanePool, [kind]: bands } };
}

function Path({ part, hit, interior, interactive = true, gradientId }) {
  const gradient = !hit && part.gradient;
  const fill = gradient ? 'url(#' + gradientId + ')' : hit ? 'none' : part.fill;
  // SVG implicitly closes open paths for fill hits. Only extend selection to the empty interior of closed outlines.
  const pickInterior = interior && part.d.includes('Z');
  return <>
    {gradient && <defs><linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={gradient.top} y2={gradient.bottom}>
      {gradient.stops.map(([offset, color]) => <stop key={offset} offset={offset} stopColor={color} />)}
    </linearGradient></defs>}
    <path d={part.d} fill={fill} fillOpacity={gradient?.opacity} stroke={hit ? 'transparent' : part.stroke}
      strokeWidth={hit ? 17 : part.width} strokeLinecap={hit ? 'round' : part.strokeEnds?.cap ?? 'round'}
      strokeLinejoin={hit ? 'round' : part.strokeEnds?.join ?? 'round'} strokeMiterlimit={part.strokeEnds?.limit}
      strokeDasharray={hit ? undefined : part.dash?.join(' ')} pointerEvents={interactive ? (pickInterior ? 'all' : undefined) : 'none'}
      vectorEffect={hit ? 'non-scaling-stroke' : undefined} />
  </>;
}

function ArrowLight({ light: { points, midpoint, radius, color, core, duration } }) {
  const glow = <><circle r={radius * 1.6} fill={color} opacity={.24} />
    <circle r={radius} fill={color} opacity={.84} /><circle r={radius * .63} fill={core} /></>;
  return <g aria-hidden="true" pointerEvents="none">
    <g className="diagram-flow-motion" data-arrow-light="">
      <animateMotion path={linePath(points)} dur={duration + 'ms'} repeatCount="indefinite" />
      {glow}
    </g>
    <g className="diagram-flow-still" transform={'translate(' + midpoint.join(' ') + ')'}>{glow}</g>
  </g>;
}

function FigureObject({ drawing, hit, preview, locked, assets, selected }) {
  const { bounds, lanePool } = drawing;
  const paintId = useId();
  const image = drawing.image;
  return <g data-object={hit ? drawing.id : undefined} data-figure-id={preview ? undefined : drawing.id}
    data-figure-kind={drawing.kind} data-dimension={drawing.dimension ? '' : undefined}
    data-angle={drawing.dimension?.vertex ? '' : undefined} data-lane-pool={lanePool?.direction}
    data-selected={selected || undefined} data-locked={locked || undefined} pointerEvents={preview || locked ? 'none' : undefined}>
    {drawing.note && !preview && <title>{drawing.note}</title>}
    {image && <DiagramPicture image={image} blob={assets?.get(image.asset)?.blob} />}
    {hit && drawing.kind === 'text' && <rect x={bounds.left} y={bounds.top} width={bounds.right - bounds.left}
      height={bounds.bottom - bounds.top} fill="transparent" />}
    {drawing.paths.map((part, i) => <Path key={i} part={part} gradientId={paintId + '-' + i}
      interactive={!lanePool} interior={!preview && !locked && drawing.kind === 'shape' && i === 0} />)}
    {drawing.light && !preview && <ArrowLight light={drawing.light} />}
    {hit && drawing.paths.filter((part) => !lanePool || !part.dash).map((part, i) => <Path key={'hit' + i} part={part} hit />)}
    {drawing.labels.map((line, i) => <text key={i} x={line.x} y={line.y} fontSize={line.fontSize} fontFamily={figureFamily}
      fontStyle={line.italic ? 'italic' : undefined} fontWeight={line.bold ? 700 : undefined} textDecoration={line.underline ? 'underline' : undefined}
      direction={line.direction} textAnchor={line.anchor === 'start' && line.direction === 'rtl' ? 'end' : line.anchor ?? 'middle'}
      fill={line.color} pointerEvents={preview || locked || lanePool ? 'none' : 'visiblePainted'}>{line.value}</text>)}
    {lanePool && !preview && !locked && <g aria-hidden="true" fill="transparent" pointerEvents="all">
      <rect {...lanePool.title.box} data-object={drawing.id} data-pool-title="" />
      {lanePool.lanes.map((lane) => <rect key={lane.id} {...lane.header} data-object={drawing.id}
        data-lane-id={lane.id} data-lane-header={lanePool.direction === 'rows' ? 'row' : 'column'} />)}
      {lanePool.phases.map((phase) => <rect key={phase.id} {...phase.header} data-object={drawing.id}
        data-phase-id={phase.id} data-phase-header={lanePool.direction === 'rows' ? 'column' : 'row'} />)}
    </g>}
  </g>;
}

function BandHandles({ item, pool, unit }) {
  return ['lanes', 'phases'].flatMap((kind) => {
    const axis = swimlaneBandAxis(pool.direction, kind);
    return pool[kind].map(({ id, header, span }) => {
      const across = axis === 'x' ? 'height' : 'width';
      const x = header.x + header.width * (axis === 'x' ? 1 : .5);
      const y = header.y + header.height * (axis === 'y' ? 1 : .5);
      const strip = Math.min(10 * unit, span * .22);
      const cross = Math.min(14 * unit, header[across] * .48);
      const width = axis === 'x' ? strip : cross;
      const height = axis === 'y' ? strip : cross;
      return <g key={kind + id}>
        <rect className="diagram-band-handle" x={x - width / 3} y={y - height / 3}
          width={2 * width / 3} height={2 * height / 3} rx={unit * 2} />
        <rect x={x - width} y={y - height} width={2 * width} height={2 * height}
          fill="transparent" data-object={item.id} data-band-resize={kind} data-band-id={id} data-axis={axis} />
      </g>;
    });
  });
}

function Handles({ drawing, item, nodes, unit }) {
  if (drawing.dimension?.vertex || drawing.dimension?.basis || drawing.dimension?.spans)
    return <rect className="diagram-selection" {...figureBounds([drawing], 3 * unit)} />;
  if (item.kind === 'edge') {
    return [item.from, item.to].map((end, index) => {
      const [x, y] = resolveEnd(end, nodes);
      return <circle key={index} className="diagram-handle" cx={x} cy={y} r={7 * unit}
        data-object={item.id} data-handle={index ? 'to' : 'from'} />;
    });
  }
  const { left, top, right, bottom } = item.kind === 'ink' ? drawing.bounds :
    { left: item.x, top: item.y, right: item.x + item.width, bottom: item.y + item.height };
  return <>
    <rect className="diagram-selection" x={left - unit * 3} y={top - unit * 3}
      width={right - left + unit * 6} height={bottom - top + unit * 6} />
    {item.kind !== 'ink' && <rect className="diagram-handle" x={right - 5 * unit} y={bottom - 5 * unit}
      width={12 * unit} height={12 * unit} rx={2 * unit} data-object={item.id} data-handle="resize" />}
    {drawing.lanePool && <BandHandles item={item} pool={drawing.lanePool} unit={unit} />}
  </>;
}

export function DiagramCanvas({ objects, layers, dimensionScale, visibleObjects, editableIds, assets, selection, select, tool, style, snap, align, gridOn, space, view, onView, add, change, changeSelection, editLabel, foldedTopics,
  nextId, fontRevision, label, blank, background, backgroundAssets, instructions, canvasRef, selectMode, modeHint, gestureHint, dropFiles, dropSymbol, panels, finishPanel, findTarget, paintStyle,
  placement, placeTemplate,
  pathItem, pathPoints, pathPoint, choosePathPoint, pathRemoval, pathConnection, pathCut, pathSegment, addingPathPoint, pathSegments, addPathPoint, penAnchors, addPenAnchor, finishPenPath }) {
  const svg = useRef(null);
  const drag = useRef(null);
  const touch = useRef(new Map());
  const multi = useRef(null);
  const mouseId = useRef(null);
  const frame = useRef(0);
  const penHover = useRef(null);
  const insertHover = useRef(null);
  const placementHover = useRef(null);
  const [overlay, setOverlay] = useState(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const grid = useId();
  const pathTarget = pathConnection ?? pathCut ?? pathSegment;
  const draft = pathTarget?.plan?.objects ?? overlay?.objects ??
    (overlay?.change ? objects.map((item) => item.id === overlay.change.id ? overlay.change : item) : objects);
  const visible = useMemo(() => draft === objects ? visibleObjects : visibleDiagramObjects(draft, layers),
    [draft, objects, visibleObjects, layers]);
  const scene = useMemo(() => figureScene(visible, undefined, layers, dimensionScale), [visible, layers, dimensionScale, fontRevision]);
  const nodes = useMemo(() => shapeMap(visible), [visible]);
  const options = { objects: visibleObjects, style, snap, nodes };
  const snapTarget = overlay?.snapTarget && scene.find(({ id }) => id === overlay.snapTarget);
  const blockScene = useMemo(() => placement ? figureScene(placement.objects, undefined, undefined, placement.dimensionScale) : [],
    [placement, fontRevision]);
  const blockBounds = useMemo(() => figureBounds(blockScene, 0), [blockScene]);
  const blockPoint = placement && !space && overlay?.placement?.block === placement ? overlay.placement.point : null;
  const selected = selection.size === 1 ? visible.find(({ id, groupIds }) => selection.has(id) && !groupIds?.length) : null;
  const active = selected && scene.find(({ id }) => id === selected.id);
  const pathAnchor = pathPoint?.anchor ?? pathPoint?.id;
  const editingPath = Boolean(pathItem);
  const creatingPath = tool === pathPenTool;
  const shownPathPoints = pathItem ? pathPoints.filter(({ anchor, bend }) =>
    bend ? !addingPathPoint : !anchor || !addingPathPoint && anchor === pathAnchor) : [];
  const pathDraft = overlay?.change && drag.current?.pathPoint && overlay.change.id === pathItem?.id ? overlay.change : pathItem;
  const penDrawing = useMemo(() => {
    const item = creatingPath && penPathItem(nextId, penAnchors, false, style);
    return item ? figureItem(item, nodes, undefined, false) : null;
  }, [creatingPath, nextId, penAnchors, style, nodes]);
  const pendingPen = creatingPath && !space && overlay?.pen?.anchors === penAnchors ? overlay.pen : null;
  const segment = pendingPen && penAnchors.length > 0 && (pendingPen.closing || penAnchors.length < maxPenAnchors) &&
    penPathItem(nextId, [penAnchors.at(-1), pendingPen.closing ? penAnchors[0] : pendingPen.anchor], false, style);
  const found = findTarget && scene.find(({ id }) => id === findTarget.itemId);
  const placedMatch = useRef(null);
  const matchOutline = useRef(null);
  const shown = fillViewport(view, size);
  const unit = size.width ? shown.width / size.width : 1;
  const inViewport = ({ left, top, right, bottom }) => right >= shown.x && bottom >= shown.y &&
    left <= shown.x + shown.width && top <= shown.y + shown.height;
  const joinCandidates = pathConnection?.choices, activeJoinCandidate = pathConnection?.target;
  const visibleJoinEnds = useMemo(() => {
    if (!joinCandidates) return [];
    const inView = joinCandidates.filter(({ position: [x, y] }) => x >= shown.x && x <= shown.x + shown.width &&
      y >= shown.y && y <= shown.y + shown.height);
    if (inView.length <= 120) return inView;
    const cells = new Map();
    for (const candidate of inView) {
      const [x, y] = candidate.position;
      const cell = Math.floor((x - shown.x) / (16 * unit)) + ':' + Math.floor((y - shown.y) / (16 * unit));
      if (!cells.has(cell) || candidate === activeJoinCandidate) cells.set(cell, candidate);
    }
    return Array.from(cells.values());
  }, [joinCandidates, activeJoinCandidate, shown.x, shown.y, shown.width, shown.height, unit]);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(svg.current);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!found || placedMatch.current === findTarget) return;
    placedMatch.current = findTarget;
    const { x, y, width, height } = figureBounds([found], 30);
    onView((previous) => {
      const w = Math.max(previous.width, width);
      const h = Math.max(previous.height, height);
      return { x: x + (width - w) / 2, y: y + (height - h) / 2, width: w, height: h };
    });
    const frame = requestAnimationFrame(() => {
      const outline = matchOutline.current;
      const hub = outline?.closest('.drawing-hub');
      const paper = hub?.closest('.workspace')?.getBoundingClientRect();
      const bar = hub?.querySelector('.diagram-find')?.getBoundingClientRect();
      const target = outline?.getBoundingClientRect();
      if (paper && bar && target && (target.bottom > paper.bottom - 12 || target.top < Math.max(paper.top, bar.bottom) + 12)) {
        outline.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [findTarget, found, onView]);

  useLayoutEffect(() => {
    const current = drag.current;
    if (current && (current.pathPoint ? current.item !== pathItem : pathItem && current.tool !== 'pan')) clearDrag();
  }, [pathItem]);

  useLayoutEffect(() => {
    if (insertHover.current || drag.current?.pathInsertion) clearDrag();
  }, [pathItem, addingPathPoint, space]);

  useLayoutEffect(() => {
    if (drag.current?.pathTargetSource) clearDrag();
  }, [pathTarget?.source, space]);

  useLayoutEffect(() => {
    const current = drag.current;
    if (current?.tool === pathPenTool && (!creatingPath || space || current.anchors !== penAnchors)) clearDrag();
    else if (penHover.current && (!creatingPath || space || penHover.current.anchors !== penAnchors)) clearDrag();
  }, [creatingPath, penAnchors, space]);

  useCapturedGestureTouch(svg, () => {
    const current = drag.current;
    // Keep a completed stroke out of native fling recognition. Chromium can
    // otherwise consume the next toolbar tap even after pointerup was delivered.
    return brushes.has(current?.tool) || lines.has(current?.tool) ||
      current?.tool === 'text' || current?.handle === 'resize' || current?.pathPoint || current?.pathInsertion ||
      current?.tool === 'place-block' || creatingPath && current;
  }, brushes.has(tool) || lines.has(tool) || tool === 'select' || tool === 'text' || editingPath || creatingPath);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    const element = svg.current;
    function wheel(event) {
      if (drag.current || multi.current) return;
      if (penHover.current || insertHover.current || placementHover.current) clearDrag();
      const transform = element.getScreenCTM();
      if (!transform?.a) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      const [x, y] = pointer(event, transform.inverse());
      if (event.ctrlKey || event.metaKey) {
        onView((previous) => zoomAt(previous, x, y, Math.exp(clamp(event.deltaY * delta * .008, -.36, .36))));
      } else {
        const unit = delta / Math.abs(transform.a);
        onView((previous) => ({ ...previous, x: previous.x + unit * event.deltaX, y: previous.y + unit * event.deltaY }));
      }
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [onView]);

  function zoomAt(previous, x, y, factor) {
    const scale = clamp(factor, 145 / previous.width, 25_000 / previous.width);
    return { x: x + (previous.x - x) * scale, y: y + (previous.y - y) * scale,
      width: previous.width * scale, height: previous.height * scale };
  }

  function pointer(event, matrix) {
    const { clientX: x, clientY: y } = event;
    return boundPoint([matrix.a * x + matrix.c * y + matrix.e, matrix.b * x + matrix.d * y + matrix.f]);
  }
  function addPoints(gesture, event) {
    const events = event.getCoalescedEvents?.();
    for (const sample of events?.length ? events : [event]) {
      const next = pointer(sample, gesture.matrix);
      const previous = gesture.points.at(-1);
      if (previous && distance(previous, next) * gesture.scale < 1.15) continue;
      gesture.inkMoved ||= distance(gesture.start, next) * gesture.scale >= minimumBrushTravel;
      const pressure = gesture.pen && sample.pressure > 0 ? sample.pressure : previous?.[2] ?? .5;
      if (gesture.points.length >= maxStrokePoints) gesture.points.pop();
      gesture.points.push([...next, pressure]);
    }
  }
  function renderDraft() {
    frame.current = 0;
    const current = drag.current;
    if (!current) {
      if (addingPathPoint) {
        const hover = insertHover.current;
        const choice = hover && pathInsertionAt(hover, hover.start);
        setOverlay(choice ? { insertion: choice } : null);
      }
      else if (penHover.current) setOverlay({ pen: penHover.current });
      else if (placementHover.current) setOverlay({ placement: placementHover.current });
      return;
    }
    if (current.tool === 'place-block') {
      setOverlay({ placement: { block: current.placement, point: current.through } });
      return;
    }
    if (current.tool === 'pan') {
      const { start, previousView, through } = current;
      onView({ ...previousView, x: previousView.x - (through[0] - start[0]), y: previousView.y - (through[1] - start[1]) });
      return;
    }
    if (current.tool === 'marquee') {
      setOverlay({ marquee: selectionBox(current.start, current.through) });
      return;
    }
    if (current.tool === 'panel') {
      setOverlay({ panel: selectionBox(current.start, current.through) });
      return;
    }
    if (current.pathPoint) {
      const { item } = objectChange(current, current.through);
      setOverlay(item === current.item ? null : { change: item });
      return;
    }
    if (current.pathInsertion) {
      const choice = !current.moved && pathInsertionAt(current, current.through);
      setOverlay(choice ? { insertion: choice } : null);
      return;
    }
    if (current.tool === pathPenTool) {
      setOverlay({ pen: penGesture(current, current.through, current.constrained) });
      return;
    }
    if (current.band) {
      const next = changedPoolBand(current, current.through);
      setOverlay(next === current.item ? null : { objects: reshapeSwimlanePool(objects, current.item, next) });
      return;
    }
    if (current.picked) {
      const next = translateSelection(objects, current.picked,
        current.through[0] - current.start[0], current.through[1] - current.start[1]);
      const members = !current.item.lanePool && current.unit.size === current.picked.size ?
        next.filter((item) => current.picked.has(item.id) && canBelongToLane(item)) : [];
      const lane = swimlaneTarget(next, members);
      setOverlay({ objects: next, lane: lane?.content });
      return;
    }
    if (current.item) {
      if (distance(current.start, current.through) * current.scale < 3) return;
      const { item: change, guides } = objectChange(current, current.through, visibleObjects, snap, nodes);
      const attachment = connectorHandles.has(current.handle) ? change[current.handle] : null;
      const lane = !current.handle && canBelongToLane(change) ? swimlaneTarget(objects, [change]) : null;
      setOverlay(change.lanePool ? { objects: reshapeSwimlanePool(objects, current.item, change) } :
        { change, guides, lane: lane?.content, attachments: attachment?.port ? [attachment.point] : [], snapTarget: attachment?.port?.id });
      return;
    }
    const result = madeObject(current, current.through, options, false);
    if (!result) { setOverlay(null); return; }
    const item = result.item;
    const attachments = item.kind === 'edge' ? [item.from, item.to].filter((end) => end.port).map(({ point }) => point) :
      current.tool === 'smart' && snap ? [nearestPort(visibleObjects, current.through, 18 / current.scale)?.point].filter(Boolean) : [];
    setOverlay({ drawing: figureItem(item, nodes, undefined, false), attachments, snapTarget: item.to?.port?.id });
  }
  function redraw() {
    if (!frame.current) frame.current = requestAnimationFrame(renderDraft);
  }

  function hit(event) {
    return document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-object], [data-figure-id]');
  }
  function connectorNode(event) {
    const canvas = svg.current;
    for (const element of canvas.ownerDocument.elementsFromPoint(event.clientX, event.clientY)) {
      if (element === canvas) break;
      const group = element.closest('[data-figure-id]');
      if (group?.ownerSVGElement !== canvas) continue;
      const node = nodes.get(Number(group.dataset.figureId));
      if (node && (!node.contours || node.contours.some(({ commands }) => commands.some(({ type }) => type === 'Z')))) return node.id;
    }
  }
  function itemAt(target) {
    const id = Number(target?.dataset.object ?? target?.dataset.figureId);
    return editableIds.has(id) ? objects.find((item) => item.id === id) : undefined;
  }
  function clearDrag() {
    drag.current = null;
    penHover.current = null;
    insertHover.current = null;
    placementHover.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    setOverlay(null);
  }
  function gestureAt(event, pointerId, mode, target) {
    const transform = svg.current.getScreenCTM();
    if (!transform?.a) return null;
    const matrix = transform.inverse();
    const point = pointer(event, matrix);
    return { tool: mode, matrix, scale: Math.abs(transform.a), start: point, through: point,
      id: nextId, pointerId, pen: event.pointerType === 'pen', points: [], previousView: view, target };
  }
  function touchFrame() {
    const [a, b] = [...touch.current.values()];
    if (!b) return null;
    return { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2,
      spread: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) };
  }
  function startItemGesture(gesture, item) {
    const unit = expandGroups(objects, new Set([item.id]));
    const picked = selection.has(item.id) ? selection : unit;
    gesture.unit = unit;
    select(picked, item.id);
    gesture.item = item;
    const { handle, laneId, phaseId, bandResize, bandId } = gesture.target.dataset;
    gesture.handle = handle;
    const band = Number(bandId || laneId || phaseId);
    if (item.lanePool && picked.size === 1 && band) {
      const kind = bandResize || (phaseId ? 'phases' : 'lanes');
      gesture.band = { id: band, kind, resized: Boolean(bandResize), minimum: bandResize ? swimlaneBandMinimum(objects, item, kind, band) : 0 };
    }
    if (picked.size > 1 || item.groupIds?.length || item.lanePool && !gesture.handle && !gesture.band) gesture.picked = picked;
  }

  function beginChord(event, pointerId) {
    if ((event.buttons & 3) !== 3 || drag.current?.chord || pointerId === null) return;
    const target = drag.current?.target ?? hit(event);
    const item = tool === 'path' || creatingPath || placement ? undefined : itemAt(target);
    const gesture = gestureAt(event, pointerId, item ? 'select' : 'pan', target);
    if (!gesture) return;
    clearDrag();
    if (item) {
      selectMode();
      startItemGesture(gesture, item);
    }
    gesture.chord = true;
    svg.current.setPointerCapture(pointerId);
    drag.current = gesture;
  }

  function nearestPathPoint(point, radius, candidates = shownPathPoints) {
    let closest;
    let limit = radius;
    for (const handle of candidates) {
      const offset = distance(point, contourPointPosition(pathItem, handle));
      if (offset < limit || offset === limit && handle.id === pathPoint.id) {
        limit = offset;
        closest = handle;
      }
    }
    return closest;
  }

  function pathInsertionAt({ scale, touch }, point) {
    return nearestContourSegment(pathSegments, point, (touch ? 22 : 12) / scale, (touch ? 6 : 5) / scale);
  }

  function movedPastTap({ start, scale, touch }, point) {
    return distance(start, point) * scale > (touch ? 12 : 7);
  }

  function penGesture(gesture, through, constrained) {
    const { start, scale, anchors } = gesture;
    const anchor = penAnchor(anchors.at(-1), start, through, scale, constrained);
    const closing = gesture.closePen && distance(start, through) * scale < 4;
    return { anchors, anchor, closing };
  }

  function penClosesAt(gesture, touch) {
    return canClosePenPath(penAnchors) && distance(penAnchors[0].point, gesture.start) * gesture.scale <= (touch ? 22 : 11);
  }

  function start(event) {
    if (event.pointerType === 'mouse') {
      mouseId.current = event.pointerId;
      if ((event.buttons & 3) === 3) { beginChord(event.nativeEvent, event.pointerId); return; }
    }
    if (event.pointerType === 'touch') {
      touch.current.set(event.pointerId, event.nativeEvent);
      svg.current.setPointerCapture(event.pointerId);
      const frame = touchFrame();
      if (frame && !multi.current) {
        const gesture = gestureAt(frame, event.pointerId, 'pan');
        clearDrag();
        multi.current = gesture && { gesture, frame };
      }
      if (multi.current) return;
    }
    if (drag.current || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
    if (event.button === 1) event.preventDefault();
    const mode = space || event.button === 1 ? 'pan' : placement ? 'place-block' : tool;
    const target = hit(event);
    const gesture = gestureAt(event.nativeEvent, event.pointerId, mode, target);
    if (!gesture) return;
    svg.current.focus({ preventScroll: true });
    if (mode === 'place-block') {
      gesture.placement = placement;
      gesture.touch = event.pointerType === 'touch';
    } else if (mode === 'path') {
      if (pathRemoval) return;
      gesture.touch = event.pointerType === 'touch';
      if (pathTarget) {
        gesture.pathTargetSource = pathTarget.source;
      } else if (addingPathPoint) {
        insertHover.current = null;
        gesture.pathInsertion = true;
      } else {
        const point = nearestPathPoint(gesture.start, (gesture.touch ? 22 : 11) / gesture.scale);
        if (!point) return;
        choosePathPoint(point.id);
        gesture.pathPoint = point;
      }
      gesture.item = pathItem;
    } else if (mode === pathPenTool) {
      penHover.current = null;
      gesture.anchors = penAnchors;
      gesture.closePen = penClosesAt(gesture, event.pointerType === 'touch');
      gesture.constrained = event.shiftKey;
    } else if (mode === 'select') {
      const item = itemAt(target);
      if (item && event.shiftKey) {
        const picked = new Set(selection);
        const remove = picked.has(item.id);
        for (const id of expandGroups(objects, new Set([item.id]))) {
          if (remove) picked.delete(id);
          else picked.add(id);
        }
        select(picked);
        return;
      }
      if (item) startItemGesture(gesture, item);
      else {
        gesture.tool = 'marquee';
        gesture.picked = event.shiftKey ? selection : new Set();
      }
    } else if (mode === 'format') {
      gesture.paintId = itemAt(target)?.id;
    } else if (mode !== 'pan') {
      if (selection.size) select(new Set());
    }
    svg.current.setPointerCapture(event.pointerId);
    drag.current = gesture;
    if (snap && lines.has(mode)) gesture.fromNode = connectorNode(event);
    if (brushes.has(mode)) addPoints(gesture, event.nativeEvent);
    if (mode !== 'select' && mode !== 'format' && !gesture.pathTargetSource) redraw();
  }
  function move(event) {
    if (event.pointerType === 'mouse' && (event.buttons & 3) === 3) beginChord(event.nativeEvent, event.pointerId);
    if (event.pointerType === 'touch' && touch.current.has(event.pointerId)) touch.current.set(event.pointerId, event.nativeEvent);
    if (multi.current && event.pointerType === 'touch') {
      const now = touchFrame();
      if (!now) return;
      const { gesture, frame } = multi.current;
      const { previousView, start, matrix } = gesture;
      const focused = zoomAt(previousView, ...start, Math.max(20, frame.spread) / Math.max(20, now.spread));
      const [x, y] = pointer(now, matrix);
      const scale = focused.width / previousView.width;
      onView({ ...focused, x: focused.x - (x - start[0]) * scale, y: focused.y - (y - start[1]) * scale });
      return;
    }
    const current = drag.current;
    if (!current) {
      if (placement && !space && event.pointerType === 'mouse' && !event.buttons) {
        const gesture = gestureAt(event.nativeEvent, event.pointerId, 'place-block');
        if (!gesture) return;
        placementHover.current = { block: placement, point: gesture.start };
        redraw();
      } else if (addingPathPoint && !space && event.pointerType === 'mouse' && !event.buttons) {
        const gesture = gestureAt(event.nativeEvent, event.pointerId, 'path');
        if (!gesture) return;
        insertHover.current = gesture;
        redraw();
      } else if (creatingPath && !space && penAnchors.length && event.pointerType === 'mouse' && !event.buttons) {
        const gesture = gestureAt(event.nativeEvent, event.pointerId, pathPenTool);
        if (!gesture) return;
        gesture.anchors = penAnchors;
        gesture.closePen = penClosesAt(gesture, false);
        penHover.current = penGesture(gesture, gesture.start, event.shiftKey);
        redraw();
      }
      return;
    }
    if (current.pointerId !== event.pointerId) return;
    if (current.chord && (event.buttons & 3) !== 3) { end(event); return; }
    current.through = pointer(event.nativeEvent, current.matrix);
    if (snap && (lines.has(current.tool) || connectorHandles.has(current.handle))) current.toNode = connectorNode(event);
    if (current.pathTargetSource) {
      if (movedPastTap(current, current.through)) current.moved = true;
      return;
    }
    if (current.pathInsertion && movedPastTap(current, current.through)) current.moved = true;
    if (current.tool === pathPenTool || current.tool === 'ellipse') current.constrained = event.shiftKey;
    current.freeResize = event.altKey;
    if (current.tool === 'format') {
      if (distance(current.start, current.through) * current.scale > 8) current.paintId = undefined;
      return;
    }
    current.align = align && !event.altKey;
    if (brushes.has(current.tool)) addPoints(current, event.nativeEvent);
    redraw();
  }
  function end(event, cancel = false) {
    if (event.pointerType === 'touch') {
      touch.current.delete(event.pointerId);
      if (multi.current) {
        if (!touch.current.size) multi.current = null;
        return;
      }
    }
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    clearDrag();
    if (cancel) return;
    const through = pointer(event.nativeEvent, current.matrix);
    if (snap && (lines.has(current.tool) || connectorHandles.has(current.handle))) current.toNode = connectorNode(event);
    if (current.tool === 'place-block') {
      if (current.placement === placement && !movedPastTap(current, through)) placeTemplate(through);
      return;
    }
    if (current.tool === 'pan') {
      const { previousView, start } = current;
      onView({ ...previousView, x: previousView.x - (through[0] - start[0]), y: previousView.y - (through[1] - start[1]) });
      return;
    }
    if (current.tool === 'panel') {
      finishPanel(selectionBox(current.start, through));
      return;
    }
    if (current.tool === 'format') {
      if (tool === 'format' && current.paintId && distance(current.start, through) * current.scale <= 8) paintStyle(current.paintId);
      return;
    }
    if (current.pathPoint) {
      if (current.item === pathItem && distance(current.start, through) * current.scale >= 1.5) {
        const { item } = objectChange(current, through);
        if (item !== current.item) change(item);
      }
      return;
    }
    if (current.pathTargetSource) {
      if (current.pathTargetSource !== pathTarget?.source || current.moved || movedPastTap(current, through)) return;
      if (pathSegment) {
        const choice = pathInsertionAt(current, through);
        if (choice) pathSegment.select(choice.segment.id);
        return;
      }
      if (pathCut) {
        const point = nearestPathPoint(through, (current.touch ? 18 : 10) / current.scale, pathCut.anchors);
        if (point) pathCut.select({ point }, 'p:' + point.id);
        else if (pathCut.canCutSegment) {
          const choice = pathInsertionAt(current, through);
          if (choice) pathCut.select({ segment: choice.segment, t: choice.t });
        }
        return;
      }
      let best, limit = (current.touch ? 22 : 11) / current.scale;
      for (const candidate of visibleJoinEnds) {
        const offset = distance(through, candidate.position);
        if (offset < limit) { best = candidate; limit = offset; }
      }
      if (best) pathConnection.select(best.key);
      return;
    }
    if (current.pathInsertion) {
      if (!addingPathPoint || current.item !== pathItem || current.moved || movedPastTap(current, through)) return;
      const choice = pathInsertionAt(current, through);
      if (choice) addPathPoint(choice.segment, choice.t);
      else {
        const point = nearestPathPoint(through, (current.touch ? 22 : 11) / current.scale);
        if (point) choosePathPoint(point.id);
      }
      return;
    }
    if (current.tool === pathPenTool) {
      if (!creatingPath || current.anchors !== penAnchors) return;
      const { anchor, closing } = penGesture(current, through, event.shiftKey);
      if (closing) finishPenPath(true);
      else addPenAnchor(anchor);
      return;
    }
    const moved = distance(current.start, through) * current.scale >= 3;
    if (current.tool === 'marquee') {
      const box = selectionBox(current.start, through);
      const enclosed = moved ? selectionUnits(scene, editableIds).filter(({ items }) => items.every(({ bounds }) => insideBox(box, bounds)))
        .flatMap(({ items }) => items) : [];
      select(new Set([...current.picked, ...enclosed.map(({ id }) => id)]));
      return;
    }
    if (current.item) {
      current.align = align && !event.altKey;
      current.freeResize = event.altKey;
      if (current.band) {
        if (moved) {
          const next = changedPoolBand(current, through);
          if (next !== current.item) changeSelection(reshapeSwimlanePool(objects, current.item, next));
        }
      } else if (current.picked) {
        if (moved) changeSelection(refreshSwimlaneMembership(
          translateSelection(objects, current.picked, through[0] - current.start[0], through[1] - current.start[1]), current.picked));
        else if (!current.chord) select(current.unit, current.item.id);
      } else if (moved) change(objectChange(current, through, visibleObjects, snap, nodes).item);
      return;
    }
    if (brushes.has(current.tool)) addPoints(current, event.nativeEvent);
    if (current.tool === 'ellipse') current.constrained = event.shiftKey;
    const result = madeObject(current, through, options, true);
    if (result) add(result);
  }
  function doubleClick(event) {
    if (placement) return;
    if (creatingPath && !space) { finishPenPath(false); return; }
    if (tool !== 'select') return;
    const target = hit(event);
    const item = itemAt(target);
    if (item && item.kind !== 'ink') editLabel(item, Number(target.dataset.laneId) || undefined, Number(target.dataset.phaseId) || undefined);
  }

  function drop(event) {
    const types = event.dataTransfer.types;
    if (!types.includes(shapeDragType) && !types.includes('application/x-strata-symbol') && !types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const shape = event.dataTransfer.getData(shapeDragType);
    const gesture = gestureAt(event.nativeEvent, 0, shape);
    if (!gesture) return;
    if (types.includes('Files')) { dropFiles?.(Array.from(event.dataTransfer.files), gesture.start); return; }
    if (types.includes('application/x-strata-symbol')) { dropSymbol?.(event.dataTransfer.getData('application/x-strata-symbol'), gesture.start); return; }
    if (!shapesById.has(shape)) return;
    add({ item: boxItem(nextId, 'shape', shape, shapeBoxAt(gesture.start, shape), style), magnet: snap ? 18 / gesture.scale : 0 });
  }

  return <div className={'diagram-canvas-wrap tool-' + (space ? 'pan' : placement ? 'place-block' : addingPathPoint ? 'path-insert' : pathConnection ? 'path-join' : pathCut ? 'path-cut' : pathSegment ? 'path-segment' : tool)}>
    <svg ref={(element) => { svg.current = canvasRef.current = element; }} className="diagram-canvas" viewBox={[shown.x, shown.y, shown.width, shown.height].join(' ')}
      role="region" aria-label={label} aria-describedby={instructions} tabIndex={0}
      onPointerDown={start} onPointerMove={move} onPointerUp={end}
      onPointerLeave={() => { if ((penHover.current || insertHover.current || placementHover.current) && !drag.current) clearDrag(); }}
      onKeyDown={(event) => {
        if (isCompositionKey(event)) return;
        const current = drag.current;
        if (current?.pathPoint && (['Escape', 'Delete', 'Backspace'].includes(event.key) || event.key.startsWith('Arrow')) ||
            current?.tool === pathPenTool && ['Escape', 'Enter'].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
        }
        if (event.key === 'Escape') clearDrag();
      }}
      onPointerCancel={(event) => end(event, true)} onLostPointerCapture={(event) => end(event, true)} onDoubleClick={doubleClick}
      onMouseDown={(event) => beginChord(event.nativeEvent, mouseId.current)}
      onMouseUp={(event) => {
        if (drag.current?.chord && (event.buttons & 3) !== 3) {
          end({ nativeEvent: event.nativeEvent, pointerId: mouseId.current, altKey: event.altKey, pointerType: 'mouse' });
        }
      }}
      onContextMenu={(event) => event.preventDefault()} onDrop={drop}
      onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.stopPropagation(); } }}
      onDragLeave={(event) => { if (event.dataTransfer.types.includes('Files')) event.stopPropagation(); }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.some((type) => [shapeDragType, 'application/x-strata-symbol', 'Files'].includes(type))) {
          event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
        }
      }}>
      <defs><pattern id={grid} width={24} height={24} patternUnits="userSpaceOnUse">
        <circle cx={12} cy={12} r={.8} fill="#b4c8ba" />
      </pattern></defs>
      <rect x={shown.x} y={shown.y} width={shown.width} height={shown.height} fill="#fff" />
      {gridOn && <rect x={shown.x} y={shown.y} width={shown.width} height={shown.height} fill={'url(#' + grid + ')'} />}
      {background.length > 0 && <g data-drawing-background="" aria-hidden="true" pointerEvents="none">
        {background.filter(({ bounds }) => inViewport(bounds)).map((drawing) =>
          <FigureObject key={drawing.id} drawing={drawing} preview assets={backgroundAssets} />)}
      </g>}
      {scene.map((drawing) => {
        const locked = !editableIds.has(drawing.id);
        return <FigureObject key={drawing.id} drawing={drawing} hit={(tool === 'select' || tool === 'format') && !locked} locked={locked}
          assets={inViewport(drawing.bounds) ? assets : undefined} selected={tool === 'select' && !locked && selection.has(drawing.id)} />;
      })}
      {found && <rect ref={matchOutline} className="diagram-find-highlight" aria-hidden="true" data-find-item={found.id}
        {...figureBounds([found], 5 * unit)} rx={5 * unit} />}
      {foldedTopics.size > 0 && <g aria-hidden="true" pointerEvents="none">
        {scene.filter(({ id, bounds }) => foldedTopics.has(id) && inViewport(bounds)).map(({ id, bounds }) => {
          const caption = '+' + foldedTopics.get(id);
          const width = (12 + caption.length * 7) * unit;
          const x = bounds.right - width - 6 * unit;
          const y = bounds.top - 11 * unit;
          return <g key={id} className="diagram-fold-badge" transform={`translate(${x} ${y})`}>
            <rect width={width} height={20 * unit} rx={10 * unit} />
            <text x={width / 2} y={14 * unit} fontSize={12 * unit} textAnchor="middle">{caption}</text>
          </g>;
        })}
      </g>}
      <g aria-hidden="true" pointerEvents="none">
        {panels.map(({ id, label, name, x, y, width, height }) => <g key={id} data-panel-id={id}>
          <rect className="diagram-panel-guide" x={x} y={y} width={width} height={height} />
          <text className="diagram-panel-guide-label" x={x + 4 * unit} y={y - 5 * unit} fontSize={12 * unit}>{label || name}</text>
        </g>)}
      </g>
      {active && tool === 'select' && <Handles drawing={active} item={selected} nodes={nodes} unit={unit} />}
      {tool === 'select' && !active && selectionUnits(scene, selection).map(({ groupId, items }) =>
        <rect key={groupId === undefined ? 's' + items[0].id : 'g' + groupId}
          data-selection-group={groupId} className="diagram-selection" {...figureBounds(items, unit * 3)} />)}
      {pathItem && !pathRemoval && !pathConnection && !pathSegment && <PathPointMarks item={pathDraft}
        points={pathCut?.anchors ?? shownPathPoints} active={pathPoint.id} unit={unit} />}
      {pathRemoval && <PathOutlineMarks {...pathRemoval} />}
      {pathSegment?.plan?.after && <PathSegmentMarks plan={pathSegment.plan} unit={unit} />}
      {pathConnection && <PathJoinMarks {...pathConnection} choices={visibleJoinEnds} unit={unit} />}
      {pathCut?.plan?.position && <PathCutMark position={pathCut.plan.position} unit={unit} />}
      {addingPathPoint && !space && overlay?.insertion && <PathInsertMark point={overlay.insertion.point} unit={unit} />}
      {creatingPath && <g aria-hidden="true" pointerEvents="none">
        {penDrawing && <g data-pen-draft=""><FigureObject drawing={penDrawing} preview /></g>}
        {segment && <g className="diagram-pen-preview"><FigureObject drawing={figureItem(segment, nodes, undefined, false)} preview /></g>}
        <PathPenMarks anchors={penAnchors} pending={pendingPen?.anchor} closing={pendingPen?.closing} unit={unit} />
      </g>}
      {overlay?.lane && <rect className="diagram-lane-target" {...overlay.lane} />}
      {overlay?.marquee && <rect className="diagram-marquee" {...overlay.marquee} />}
      {overlay?.panel && <rect className="diagram-panel-draft" {...overlay.panel} />}
      {overlay?.drawing && <FigureObject drawing={overlay.drawing} preview />}
      {blockPoint && <g className="diagram-block-preview" data-block-preview="" pointerEvents="none" aria-hidden="true"
        transform={`translate(${blockPoint[0] - blockBounds.x - blockBounds.width / 2} ${blockPoint[1] - blockBounds.y - blockBounds.height / 2})`}>
        {blockScene.map((drawing) => <FigureObject key={drawing.id} drawing={drawing} preview assets={placement.assets} />)}
        <rect className="diagram-block-outline" {...blockBounds} />
      </g>}
      {overlay?.guides?.map((guide, index) => <line key={index} className="diagram-align-guide"
        x1={guide.x ?? shown.x} y1={guide.y ?? shown.y} x2={guide.x ?? shown.x + shown.width} y2={guide.y ?? shown.y + shown.height} />)}
      {snapTarget && <rect aria-hidden="true" data-snap-target={snapTarget.id} className="diagram-selection"
        {...figureBounds([snapTarget], unit * 3)} rx={3 * unit} />}
      {overlay?.attachments?.map(([x, y], index) => <circle key={index} className="diagram-snap-point" cx={x} cy={y}
        r={7 * unit} pointerEvents="none" />)}
    </svg>
    {!visible.length && !background.length && !overlay && !creatingPath && !placement && blank}
    {modeHint && <div className="diagram-mode-hint">{modeHint}</div>}
    {gestureHint}
  </div>;
}
