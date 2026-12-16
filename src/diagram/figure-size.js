const printDpi = 300;
const screenDpi = 96;
const longEdges = { slide: 1920, large: 3840 };
export const maxImageSide = 8000;
export const maxFigureWidthMm = 2540;
const maxImagePixels = 18_000_000;
const maxPdfPoints = 7200;

export function pdfDimensions(box, widthMm) {
  const scale = (widthMm ?? box.width * 25.4 / screenDpi) * 72 / 25.4 / box.width;
  const width = box.width * scale;
  const height = box.height * scale;
  const fits = Number.isFinite(scale) && scale > 0 && Math.max(width, height) <= maxPdfPoints;
  const maxWidthMm = (maxPdfPoints / 72 * 25.4) * (box.width / Math.max(box.width, box.height));
  return { width, height, scale, fits, maxWidthMm };
}

export function pngDimensions(box, options) {
  const { imageSize, widthMm, widthPx } = options;
  const fixedEdge = Object.hasOwn(longEdges, imageSize) ? longEdges[imageSize] : 0;
  const screen = imageSize === 'native' || imageSize === 'pixels' || fixedEdge > 0;
  const dpi = screen ? screenDpi : printDpi;
  const printWidth = widthMm ?? box.width * 25.4 / screenDpi;
  const scale = fixedEdge ? fixedEdge / Math.max(box.width, box.height) :
    imageSize === 'native' ? 1 : imageSize === 'pixels' ? widthPx / box.width : (printWidth * dpi / 25.4) / box.width;
  const toPixels = (side) => Math.max(1, Math.ceil(side * scale - 1e-8));
  const width = toPixels(box.width);
  const height = toPixels(box.height);
  const fits = Number.isFinite(scale) && scale > 0 && width * height <= maxImagePixels && Math.max(width, height) <= maxImageSide;
  return { width, height, scale, dpi, fits };
}
