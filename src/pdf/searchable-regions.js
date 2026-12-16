import { overlapArea, renderedImageAreas } from './viewport.js';

const placementLimit = 320;
export const scanRegionLimit = 12;
export const searchableTextRunLimit = 30_000;
const areaSize = ({ width, height }) => width * height;

function meet(a, b) {
  const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return (x > 0 && y > 0) ||
    (x >= -1.5 && y > Math.min(a.height, b.height) * .8) ||
    (y >= -1.5 && x > Math.min(a.width, b.width) * .8);
}

function envelope(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export function detectableScanAreas(coordinates, view) {
  const merged = [];
  const placements = renderedImageAreas(coordinates, view, 1);
  const limited = placements.length > placementLimit;
  const considered = limited ? placements.sort((a, b) => areaSize(b) - areaSize(a)).slice(0, placementLimit) : placements;
  for (let area of considered) {
    // Combine adjacent tiles and overlapping placements before recognizing to avoid duplicate text.
    for (let index = merged.length - 1; index >= 0;) {
      if (!meet(area, merged[index])) { index--; continue; }
      area = envelope(area, merged[index]);
      merged.splice(index, 1);
      index = merged.length - 1;
    }
    merged.push(area);
  }
  const minimumArea = Math.min(1_400, view.width * view.height * .003);
  const scans = merged.filter((area) => area.width >= 20 && area.height >= 20 && areaSize(area) >= minimumArea);
  const significant = scans.sort((a, b) => areaSize(b) - areaSize(a)).slice(0, scanRegionLimit)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return { areas: significant, limited: limited || scans.length > scanRegionLimit };
}

export function selectableTextMask(item, style, view) {
  const [a, b, c, d, x, y] = item.transform;
  const origin = view.convertToViewportPoint(x, y);
  const horizontal = view.convertToViewportPoint(x + a, y + b);
  const ascentAxis = view.convertToViewportPoint(x + c, y + d);
  const dx = horizontal[0] - origin[0];
  const dy = horizontal[1] - origin[1];
  const height = Math.hypot(ascentAxis[0] - origin[0], ascentAxis[1] - origin[1]);
  const vertical = style?.vertical || item.dir === 'ttb';
  const length = Math.abs((vertical ? item.height : item.width) * view.userUnit * view.scale);
  if (![...origin, dx, dy, height, length].every(Number.isFinite) || height <= 0) return null;
  const angle = Math.atan2(dy, dx) + (vertical ? Math.PI / 2 : 0);
  const along = [Math.cos(angle), Math.sin(angle)];
  const above = [along[1], -along[0]];
  const ascent = Math.max(.75, Math.min(1.4, style?.ascent ?? .88));
  const descent = Math.max(.22, Math.min(.65, Math.abs(style?.descent ?? .24)));
  const pad = Math.max(1, height * .2);
  const top = height * ascent + pad;
  const bottom = -height * descent - pad;
  const point = (distance, rise) => [
    origin[0] + along[0] * distance + above[0] * rise,
    origin[1] + along[1] * distance + above[1] * rise,
  ];
  // Some OCR fonts place their last visible stroke into the following space advance.
  const overhang = Math.max(pad, Math.hypot(dx, dy) * .58);
  const end = Math.max(length, height * .25) + overhang;
  const corners = [point(-pad, top), point(end, top), point(end, bottom), point(-pad, bottom)];
  const xs = corners.map(([left]) => left);
  const ys = corners.map(([, upper]) => upper);
  const bounds = { x: Math.min(...xs), y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { corners, bounds };
}

export async function readSelectableText(page, signal, view) {
  const text = page.streamTextContent().getReader();
  const stop = () => { void text.cancel(new Error('PDF text inspection stopped.')).catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  const styles = Object.create(null);
  const masks = [];
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await text.read();
      signal.throwIfAborted();
      if (done) return view ? { masks } : false;
      if (!view) {
        if (value.items.some((item) => item.str?.trim())) return true;
        continue;
      }
      Object.assign(styles, value.styles);
      for (const item of value.items) {
        if (!item.str) continue;
        if (masks.length >= searchableTextRunLimit) return { limited: true };
        const mask = selectableTextMask(item, styles[item.fontName], view);
        if (!mask) return { limited: true };
        masks.push(mask);
      }
    }
  } finally {
    // PDF.js can finish a worker stream before acknowledging its cancellation.
    stop();
    text.releaseLock();
    signal.removeEventListener('abort', stop);
  }
}

export function hideSelectableText(canvas, scale, area, masks) {
  const context = canvas.getContext('2d');
  context.save();
  context.setTransform(scale, 0, 0, scale, -area.x * scale, -area.y * scale);
  context.fillStyle = '#fff';
  context.beginPath();
  for (const { bounds, corners } of masks) {
    if (!overlapArea(area, bounds)) continue;
    context.moveTo(...corners[0]);
    for (const corner of corners.slice(1)) context.lineTo(...corner);
    context.closePath();
  }
  context.fill();
  context.restore();
}
