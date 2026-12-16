import { affineBounds, composeAffine, inverseAffine } from './affine.js';
import { normalizePdfText } from './pdf-text-layout.js';
import { runningLabelPages } from './running-labels.js';

export const watermarkPageLimit = 1200;
export const defaultWatermark = Object.freeze({
  kind: 'text', text: '', color: '#526258', size: 40, imageName: '', width: 36,
  opacity: 28, angle: -35, layer: 'front', x: 50, y: 50,
});

const within = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u;

export function watermarkSettings(input) {
  const { kind, text, color, size, imageName, width, opacity, angle, layer, x, y } = input ?? {};
  if (!['text', 'image'].includes(kind) || !['front', 'behind'].includes(layer) ||
      !within(opacity, 1, 100) || !within(angle, -180, 180) || !within(x, 0, 100) || !within(y, 0, 100)) return null;
  const placement = { opacity, angle, layer, x, y };
  if (kind === 'image') {
    if (!within(width, 2, 100) || typeof imageName !== 'string' || !imageName.trim() || imageName.length > 160 ||
        control.test(imageName) || imageName.includes('\n')) return null;
    return { kind, imageName, width, ...placement };
  }
  if (typeof text !== 'string' || text.length > 320 || typeof color !== 'string' ||
      !/^#[\da-f]{6}$/iu.test(color) || !within(size, 6, 350)) return null;
  const normalized = normalizePdfText(text).trim();
  if (!normalized || normalized.length > 320 || normalized.split('\n').length > 5 || control.test(normalized)) return null;
  return { kind, text: normalized, color: color.toLowerCase(), size, ...placement };
}

export function watermarkPages(range, total, parity) {
  if (!['all', 'odd', 'even'].includes(parity)) return null;
  const limit = parity === 'all' ? watermarkPageLimit : watermarkPageLimit * 2 + 1;
  const pages = runningLabelPages(range === 'all' ? `1-${total}` : range, total, parity, limit);
  return pages?.length <= watermarkPageLimit ? pages : null;
}

export function placeWatermark(frame, art, settings, userUnit) {
  const radians = -settings.angle * Math.PI / 180;
  const cosine = Math.cos(radians), sine = Math.sin(radians);
  const rotate = [cosine, sine, -sine, cosine, 0, 0];
  const [left, bottom, right, top] = affineBounds(rotate, [-art.width / 2, -art.height / 2, art.width / 2, art.height / 2]);
  const marginX = Math.min(frame.width / 25, 18 / userUnit), marginY = Math.min(frame.height / 25, 18 / userUnit);
  const requested = settings.kind === 'image' ? frame.width * settings.width / 100 / art.width : settings.size / userUnit;
  const scale = Math.min(requested, (frame.width - 2 * marginX) / (right - left), (frame.height - 2 * marginY) / (top - bottom));
  const insetX = marginX + right * scale, insetY = marginY + top * scale;
  const x = insetX + (frame.width - 2 * insetX) * settings.x / 100;
  const y = frame.height - insetY - (frame.height - 2 * insetY) * settings.y / 100;
  const pose = composeAffine([scale, 0, 0, scale, x, y], rotate);
  const centered = composeAffine(pose, [1, 0, 0, 1, -art.width / 2, -art.height / 2]);
  return { matrix: composeAffine(inverseAffine(frame.transform), centered), fitted: scale < requested - 1e-8 };
}
