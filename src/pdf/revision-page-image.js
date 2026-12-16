import { comparisonScale } from './comparison-preview.js';
import { pagePng } from './engine.js';

export async function renderRevisionPage(reader, number, canvas, edge, signal, crop, { recordOperations = false } = {}) {
  if (!number) return null;
  let page;
  try {
    page = await reader.page(number);
    const { width, height } = page.getViewport({ scale: 1 });
    if (!Number.isFinite(width + height) || width <= 0 || height <= 0) throw new Error('The page has invalid display dimensions.');
    const area = crop && { x: crop.x * width, y: crop.y * height, width: crop.width * width, height: crop.height * height };
    const blob = await pagePng(page, canvas, comparisonScale(area ?? { width, height }, edge), signal, undefined, undefined, undefined,
      area, undefined, { recordOperations });
    return { blob, width, height, pixelsWide: canvas.width, pixelsHigh: canvas.height,
      ...(recordOperations && { operatorBounds: page.recordedBBoxes }) };
  } catch (issue) {
    signal.throwIfAborted();
    return { error: issue.message };
  } finally { page?.cleanup(); }
}
