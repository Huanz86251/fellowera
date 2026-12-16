import pdfjs from 'pdfjs-dist/package.json' with { type: 'json' };
import { overlapArea, viewportBox } from './viewport.js';

const extraPixelLimit = 1_000_000;
const stampId = /^[1-9]\d*R$/u;
const needsOwnCanvas = ({ hasOwnCanvas, noRotate }) => Boolean(hasOwnCanvas || noRotate);

function staticStamp(annotation) {
  const { id, hasOwnCanvas, hasAppearance, noRotate, annotationFlags, oc, rotation, subtype } = annotation;
  return subtype === 'Stamp' && typeof id === 'string' && stampId.test(id) && hasOwnCanvas && hasAppearance && noRotate &&
    !oc && rotation === 0 && Number.isInteger(annotationFlags) && !(annotationFlags & (1 | 2 | 8 | 32));
}

function reachesOtherAnnotation(stamps, ordinary, halo) {
  return stamps.some(({ box }, index) => {
    const margin = { x: box.x - halo, y: box.y - halo, width: box.width + 2 * halo, height: box.height + 2 * halo };
    return ordinary.some((other) => overlapArea(margin, other) > 0) ||
      stamps.slice(index + 1).some(({ box: other }) => overlapArea(margin, other) > 0);
  });
}

export function planStaticStampPreview(annotations, viewport, ratio = 1) {
  const rotation = ((viewport.rotation % 360) + 360) % 360;
  const physicalScale = viewport.scale * viewport.userUnit;
  const width = Math.floor(viewport.width * ratio), height = Math.floor(viewport.height * ratio);
  if (pdfjs.version !== '6.5.438' || ![90, 180, 270].includes(rotation) || viewport.offsetX || viewport.offsetY ||
      ![physicalScale, ratio, width, height].every((value) => Number.isFinite(value) && value > 0) ||
      annotations.length > 200 || !annotations.some(needsOwnCanvas)) return null;
  const precision = 16 * Number.EPSILON * Math.max(viewport.width, viewport.height);
  const stamps = [], ordinary = [], ids = new Set();
  let extraPixels = 0;
  for (const annotation of annotations) {
    const { id, rect } = annotation;
    if (!needsOwnCanvas(annotation)) {
      const bounds = viewportBox(viewport, rect);
      if (!bounds || !bounds.width || !bounds.height) return null;
      ordinary.push({ x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height });
      continue;
    }
    if (!staticStamp(annotation) || ids.has(id) || rect?.length !== 4 || !rect.every(Number.isFinite)) return null;
    const [left, bottom, right, top] = rect;
    if (left >= right || bottom >= top) return null;
    const [x, y] = viewport.convertToViewportPoint(left, top);
    const box = { x, y, width: (right - left) * physicalScale, height: (top - bottom) * physicalScale };
    // Check the upright appearance against the displayed page. Its unrotated rectangle can extend past the crop.
    if (!Object.values(box).every(Number.isFinite) || x < -precision || y < -precision ||
        x + box.width > viewport.width + precision || y + box.height > viewport.height + precision) return null;
    // Match the pinned renderer's multiplication order when it rounds up each allocation.
    const pixelWidth = Math.ceil((right - left) * ratio * physicalScale);
    const pixelHeight = Math.ceil((top - bottom) * ratio * physicalScale);
    extraPixels += pixelWidth * pixelHeight;
    if (extraPixels > extraPixelLimit) return null;
    ids.add(id);
    stamps.push({ id, rect: rect.slice(), box, pixelWidth, pixelHeight });
  }
  if (reachesOtherAnnotation(stamps, ordinary, 1 / ratio)) return null;
  // PDF.js 6.5.438 allocates the separate appearance using viewport.scale alone.
  // Preserve the page transform while expressing its complete scale in that field.
  const renderViewport = Object.assign(viewport.clone(), { scale: physicalScale, userUnit: 1 });
  if (renderViewport.transform.some((component, index) => component !== viewport.transform[index])) return null;
  return { viewport: renderViewport, ratio, annotationCanvasMap: new Map(), stamps };
}

// Text can invoke nested Type 3 programs, and groups, patterns and soft masks can
// depend on the page backdrop. Keep only resolved vector paint and normal alpha.
const simpleStampOps = [
  'dependency', 'save', 'restore', 'transform', 'setLineWidth', 'setLineCap', 'setLineJoin', 'setMiterLimit', 'setDash',
  'setRenderingIntent', 'setFlatness', 'setStrokeRGBColor', 'setFillRGBColor', 'constructPath', 'stroke', 'closeStroke',
  'fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke', 'endPath', 'clip', 'eoClip',
];

function normalStampState([entries] = []) {
  return Array.isArray(entries) && entries.every((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [key, value] = entry;
    if (key === 'BM') return value === 'source-over';
    return (key === 'CA' || key === 'ca') && Number.isFinite(value) && value >= 0 && value <= 1;
  });
}

export function staticStampOperatorsSafe(operatorList, stamps, ops) {
  const { fnArray, argsArray, lastChunk } = operatorList ?? {};
  if (!lastChunk || !Array.isArray(fnArray) || !Array.isArray(argsArray) ||
      fnArray.length !== argsArray.length || fnArray.length > 120_000 || !stamps.length) return false;
  const ids = new Set(stamps.map(({ id }) => id));
  const remaining = new Set(ids);
  const simple = new Set(simpleStampOps.map((key) => ops[key]).filter(Number.isInteger));
  let active = false;
  let forms = 0;
  for (const [index, op] of fnArray.entries()) {
    const args = argsArray[index];
    if (op === ops.beginAnnotation) {
      if (active) return false;
      const id = args?.[0];
      active = ids.has(id);
      if (active && (!remaining.delete(id) || args[4] !== true)) return false;
    } else if (op === ops.endAnnotation) {
      if (active && forms) return false;
      active = false;
    } else if (active) {
      if (op === ops.paintFormXObjectBegin) forms++;
      else if (op === ops.paintFormXObjectEnd) {
        if (--forms < 0) return false;
      } else if (op === ops.setGState) {
        if (!Array.isArray(args) || !normalStampState(args)) return false;
      } else if (!simple.has(op)) return false;
    }
  }
  return !active && remaining.size === 0;
}

export function composeStaticStampPreview(canvas, plan, ratio = plan.ratio) {
  const { annotationCanvasMap, stamps, viewport } = plan;
  if (plan.ratio !== ratio || annotationCanvasMap.size !== stamps.length ||
      canvas.width !== Math.floor(viewport.width * ratio) || canvas.height !== Math.floor(viewport.height * ratio)) return false;
  const appearances = stamps.map(({ id, pixelWidth, pixelHeight }) => {
    const image = annotationCanvasMap.get(id);
    return image?.width === pixelWidth && image.height === pixelHeight ? image : null;
  });
  if (appearances.some((image) => !image)) return false;
  const context = canvas.getContext('2d');
  if (!context) return false;
  for (const [index, { box }] of stamps.entries()) {
    const { x, y, width, height } = box;
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = 'source-over';
      // Keep ceil-rounded source pixels at raster scale and clip only to the intended rectangle.
      context.beginPath();
      context.rect(x * ratio, y * ratio, width * ratio, height * ratio);
      context.clip();
      context.drawImage(appearances[index], x * ratio, y * ratio);
    } finally { context.restore(); }
  }
  return true;
}
