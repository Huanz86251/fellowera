import { canvasPng } from '../shared/io.js';
import { worksheetIconArtwork } from './worksheet-icon-artwork.js';

import { worksheetBarArtwork } from '../spreadsheet/worksheet-data-bars.js';

export { worksheetBarArtwork };

export function worksheetCellAppearance(format, width, height) {
  const bar = format?.dataBar;
  const icon = format?.iconSet;
  const shapes = bar ? worksheetBarArtwork(bar, width, height) : [];
  const hideValue = bar?.showValue === false || icon?.showValue === false;
  const marker = icon && worksheetIconArtwork(icon, width, height);
  if (marker) shapes.push(...marker.shapes);
  const space = !hideValue && marker ? marker.size + marker.inset : 0;
  const align = format?.align ?? (icon ? (icon.rtl ? 'left' : 'right') : undefined);
  return { shapes, hideValue, align, left: icon?.rtl ? 0 : space, right: icon?.rtl ? space : 0,
    marker: marker && { rtl: icon.rtl, size: marker.size, inset: marker.inset } };
}

export function createWorksheetCellMedia() {
  let canvas, context;
  const files = new Map();
  const images = [];
  return {
    images,
    file(shapes, background) {
      if (!shapes.length) return undefined;
      const key = JSON.stringify([background, shapes]);
      if (!files.has(key)) {
        const file = 'worksheet-cell-' + (images.length + 1) + '.png';
        files.set(key, file);
        images.push({ file, blob() {
          if (!canvas) {
            canvas = document.createElement('canvas');
            canvas.width = 640;
            canvas.height = 128;
            context = canvas.getContext('2d');
            context.scale(canvas.width, canvas.height);
          }
          context.clearRect(0, 0, 1, 1);
          if (background !== 'none') {
            context.fillStyle = background;
            context.fillRect(0, 0, 1, 1);
          }
          for (const { x, y, width, height, color, fade, endColor, d } of shapes) {
            if (d) {
              context.save();
              context.translate(x, y);
              context.scale(width / 16, height / 16);
              context.fillStyle = color;
              context.fill(new Path2D(d));
              context.restore();
              continue;
            }
            let paint = color;
            if (fade) {
              paint = context.createLinearGradient(fade === 'left' ? x + width : x, 0, fade === 'left' ? x : x + width, 0);
              paint.addColorStop(0, color);
              paint.addColorStop(1, endColor);
            }
            context.fillStyle = paint;
            context.fillRect(x, y, width, height);
          }
          return canvasPng(canvas);
        } });
      }
      return files.get(key);
    },
  };
}
