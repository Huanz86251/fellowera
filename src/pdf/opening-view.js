import { validOpeningTarget } from './bookmarks.js';

export { validOpeningTarget };

export const openingLayouts = ['SinglePage', 'OneColumn', 'TwoColumnLeft', 'TwoColumnRight', 'TwoPageLeft', 'TwoPageRight'];
export const openingPanels = ['UseNone', 'UseOutlines', 'UseThumbs', 'UseOC', 'UseAttachments', 'FullScreen'];

export function openingMagnification(target) {
  const type = target?.type;
  if (type === 'Fit' || type === 'FitB') return 'page';
  if (type === 'FitH' || type === 'FitBH') return 'fit';
  if (type === 'FitV' || type === 'FitBV') return 'height';
  if (type === 'XYZ' && target.values[2] > 0) return String(target.values[2] * 100);
  return '';
}

export function openingCanvasTarget(target) {
  if (!target) return null;
  return { page: target.page, destination: [null, { name: target.type }, ...target.values], opening: true };
}

export function openingTargetFromDestination(target) {
  if (!target?.destination) return null;
  const [, mode, ...values] = target.destination;
  const opening = { page: target.page, type: mode?.name, values };
  return validOpeningTarget(opening) ? opening : null;
}
