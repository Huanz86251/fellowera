export const pdfZoomRange = [25, 400];
const readingModes = new Set(['width', 'page', 'actual', 'percent']);

export function normalizePdfReadingView(value) {
  if (!readingModes.has(value?.mode) || !Number.isSafeInteger(value.page) || value.page < 1 ||
      !validOffset(value.offsetX) || !validOffset(value.offsetY)) return null;
  const { mode, page, offsetX, offsetY } = value;
  const percent = mode === 'percent' ? value.percent : null;
  if (mode === 'percent' && (!Number.isFinite(percent) || percent < pdfZoomRange[0] || percent > pdfZoomRange[1])) return null;
  return { mode, percent, page, offsetX, offsetY };
}

function validOffset(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}
