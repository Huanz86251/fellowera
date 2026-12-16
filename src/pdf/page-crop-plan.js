import { bufferedPageBox, enclosePageBoxes, intersectPageBoxes, minimumCropSide } from './page-crop.js';

export function suggestCropBox(row, result, padding) {
  if (!result?.box) return row.frame;
  const kept = enclosePageBoxes(result.box, row.protectedArea);
  const box = intersectPageBoxes(row.frame, bufferedPageBox(kept, padding));
  return box?.width >= minimumCropSide && box.height >= minimumCropSide ? box : row.frame;
}

export function pageTrimMargins(frame, box) {
  return { top: box.y, right: Math.max(0, frame.width - box.x - box.width),
    bottom: Math.max(0, frame.height - box.y - box.height), left: box.x };
}

export function boxFromTrimMargins(frame, { top, right, bottom, left }) {
  return { x: left, y: top, width: frame.width - left - right, height: frame.height - top - bottom };
}

export function changeTrimMargin(frame, box, edge, amount) {
  if (!Number.isFinite(amount)) return box;
  const margins = pageTrimMargins(frame, box);
  const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[edge];
  const size = edge === 'left' || edge === 'right' ? frame.width : frame.height;
  margins[edge] = Math.max(0, Math.min(amount, size - margins[opposite] - minimumCropSide));
  return boxFromTrimMargins(frame, margins);
}
