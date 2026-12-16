import { normalizeDigits } from '../shared/locale-number.js';
import { pdfZoomRange } from './pdfReadingView.js';
import { clamp } from './viewPreferences.js';

const actualScale = 96 / 72;
const zoomSteps = [pdfZoomRange[0], 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, pdfZoomRange[1]];
export const previewZoomPresets = [50, 75, 100, 125, 150, 200, 300, 400];

export function previewScale(zoom, basis, { width, height }) {
  switch (zoom.kind) {
    case 'entry': return zoom.factor;
    case 'actual': return actualScale;
    case 'percent': return actualScale * zoom.percent / 100;
    case 'page': return Math.max(0.1, Math.min(width / basis.width, height / basis.height));
    default: return clamp(width / basis.width, 0.1, 3) * zoom.factor;
  }
}

export function previewZoomPercent(scale) {
  return scale / actualScale * 100;
}

export function stepPreviewZoom(percent, direction) {
  const shown = Math.round(percent);
  return direction > 0 ? zoomSteps.find((next) => next > shown) : zoomSteps.findLast((next) => next < shown);
}

export function wheelPreviewZoom(percent, deltaY, deltaMode, viewportHeight) {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? viewportHeight : 1);
  return clamp(percent * Math.exp(-pixels * 0.002), zoomSteps[0], zoomSteps.at(-1));
}

export function parsePreviewZoom(value) {
  const digits = normalizeDigits(value).trim().replace('−', '-');
  if (/^[+-]?\d+$/.test(digits)) return clamp(Number(digits), zoomSteps[0], zoomSteps.at(-1));
}
