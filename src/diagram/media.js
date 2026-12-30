import { previewPrefix } from '../shared/text-segments.js';
import { prepareRasterImage } from '../shared/image-preparation.js';
import { boundPoint, boxItem } from './model.js';

export { assetDataUrl } from '../shared/image-preparation.js';

const imageMime = /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/svg+xml', 'image/avif']);
export const imageAccept = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.avif', ...imageTypes].join(',');
export const maxDrawingImageBytes = 48 * 1024 * 1024;
export const imageFile = (file) => imageMime.test(file.name) || imageTypes.has(file.type);
export const localId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

export function drawingImageError(failure, t) {
  return failure.code === 'drawing-image-decode' ?
    t('无法解码此图片。请选择可正常打开的图片文件。', 'Could not decode this image. Choose a valid image file.') : failure.message;
}

export function imageResizeMessage(asset, t, formatNumber) {
  if (!asset.sourceSize) return '';
  const pixels = ({ width, height }) => `\u2066${formatNumber(width)} × ${formatNumber(height)} px\u2069`;
  return t('图片已从 {original} 缩小至 {stored}。', 'Image resized from {original} to {stored}.',
    { original: pixels(asset.sourceSize), stored: pixels(asset) });
}

export async function prepareImage(file, signal) {
  if (file.size > maxDrawingImageBytes) throw new Error('This image file exceeds 48 MiB. Try a smaller image.');
  try {
    const raster = await prepareRasterImage(file, signal);
    return { id: localId(), kind: 'image', name: file.name.slice(0, 180), ...raster };
  } catch (error) {
    if (error?.code === 'image-decode') error.code = 'drawing-image-decode';
    throw error;
  }
}

export function newWorkbookAsset(file) {
  return { id: localId(), kind: 'workbook', name: file.name, blob: file };
}

export function imageItem(id, asset, center, style) {
  const scale = Math.min(1, 420 / asset.width, 320 / asset.height);
  const width = Math.max(16, asset.width * scale);
  const height = Math.max(16, asset.height * scale);
  const [x, y] = boundPoint([center[0] - width / 2, center[1] - height / 2]);
  return { ...boxItem(id, 'image', null, { x, y, width, height }, style), asset: asset.id };
}

export function worksheetItem(id, asset, sheet, preview, at, style) {
  const width = Math.max(218, Math.min(1040, preview.cells[0].length * 112));
  const height = 38 + preview.cells.length * 27;
  const [x, y] = boundPoint(at);
  return { ...boxItem(id, 'table', null, { x, y, width, height }, { ...style, fontSize: 15 }, previewPrefix(String(sheet.name), 160)),
    asset: asset.id, sheet: sheet.index, preview };
}

export function referencedAssets(...projects) {
  return new Set(projects.flatMap((items) => items.flatMap((item) => item.asset ? [item.asset] : [])));
}
