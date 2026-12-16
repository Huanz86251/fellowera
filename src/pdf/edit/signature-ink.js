import { inkStroke } from '../../shared/ink.js';
import { canvasPng } from '../../shared/io.js';

export const signaturePadSize = { width: 960, height: 320 };
const originalWidth = 6;
const outlineSize = 10;

export function signatureStroke({ points, pen }, polished, complete = true) {
  return inkStroke(points, { width: polished ? outlineSize : originalWidth, polished, pen, complete });
}

export function paintSignature(context, shapes, color) {
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = originalWidth;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const shape of shapes) {
    if (shape.filled) context.fill(shape.drawing);
    else context.stroke(shape.drawing);
  }
}

export async function signatureAppearance(shapes, color, polished) {
  const padding = 5;
  const left = Math.floor(Math.min(...shapes.map(({ bounds }) => bounds.left))) - padding;
  const top = Math.floor(Math.min(...shapes.map(({ bounds }) => bounds.top))) - padding;
  const right = Math.ceil(Math.max(...shapes.map(({ bounds }) => bounds.right))) + padding;
  const bottom = Math.ceil(Math.max(...shapes.map(({ bounds }) => bounds.bottom))) + padding;
  const width = right - left;
  const height = bottom - top;
  const canvas = document.createElement('canvas');
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext('2d');
  context.scale(2, 2);
  context.translate(-left, -top);
  paintSignature(context, shapes, color);
  const preview = await canvasPng(canvas);
  if (!polished) return { blob: preview, width, height };

  const { PDFDocument, rgb } = await import('pdf-lib');
  const fill = rgb(...color.slice(1).match(/../g).map((channel) => Number.parseInt(channel, 16) / 255));
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([width, height]);
  for (const shape of shapes) page.drawSvgPath(shape.path, { x: -left, y: height + top, color: fill });
  return { blob: new Blob([await pdf.save()], { type: 'application/pdf' }), preview, width, height };
}
