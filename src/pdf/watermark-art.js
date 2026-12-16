import {
  PDFDict, PDFName, PDFOperator, PDFOperatorNames, PDFRawStream, PDFRef,
  appendBezierCurve, closePath, concatTransformationMatrix, drawObject, endMarkedContent, fill, lineTo, moveTo,
  setFillingRgbColor, setGraphicsState,
} from 'pdf-lib';
import { loadScriptFonts } from './pdf-script-fonts.js';

const name = PDFName.of;
const imageKey = name('WatermarkImage'), opacityKey = name('WatermarkOpacity');
const pathOperators = { moveTo, lineTo, bezierCurveTo: appendBezierCurve, closePath };

export class WatermarkGlyphError extends Error {}

async function outlineText(settings, signal, base) {
  const { layout, missing } = await loadScriptFonts([settings.text], signal, base);
  if (missing.length) {
    throw new WatermarkGlyphError('The local watermark font could not draw one or more characters. Edit the watermark text or use an image.');
  }
  const lines = settings.text.split('\n').map(layout);
  const leading = Math.max(1.25, ...lines.map(({ bbox: { minY, maxY } }) => maxY - minY + .1)), padding = .025;
  const runs = lines.flatMap((run, index) => {
    const { minX, minY, maxX, maxY } = run.bbox;
    if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) return [];
    const baseline = (lines.length - 1 - index) * leading;
    return [{ run, x: -(maxX + minX) / 2, baseline, width: maxX - minX,
      bottom: minY + baseline, top: maxY + baseline }];
  });
  if (!runs.length) throw new Error('Choose visible watermark text.');
  const width = Math.max(...runs.map((run) => run.width)) + padding * 2;
  const bottom = Math.min(...runs.map((run) => run.bottom)) - padding;
  const height = Math.max(...runs.map((run) => run.top)) + padding - bottom;
  const rgb = [1, 3, 5].map((index) => Number.parseInt(settings.color.slice(index, index + 2), 16) / 255);
  const operators = [setFillingRgbColor(...rgb)];
  // Draw decorative wording as paths so repeated watermarks stay out of document search and extraction.
  for (const { run, x, baseline } of runs) {
    for (const item of run.glyphs) {
      const offsetX = width / 2 + x + item.x, offsetY = baseline - bottom + item.y;
      let lastX, lastY;
      for (const { command, args } of item.glyph.path.commands) {
        const values = args.map((value, index) => value * item.scale + (index % 2 ? offsetY : offsetX));
        let draw = pathOperators[command];
        // TrueType uses quadratic curves, while PDF paths use cubic controls.
        if (command === 'quadraticCurveTo') {
          const [cx, cy, endX, endY] = values;
          values.splice(0, 2, (lastX + 2 * cx) / 3, (lastY + 2 * cy) / 3, (endX + 2 * cx) / 3, (endY + 2 * cy) / 3);
          draw = appendBezierCurve;
        }
        if (!draw) throw new Error('The local watermark font uses an unsupported outline.');
        operators.push(draw(...values.map((value) => Math.round(value * 1e6) / 1e6)));
        if (values.length) [lastX, lastY] = values.slice(-2);
      }
    }
  }
  operators.push(fill());
  return { width, height, operators };
}

export function reusableWatermarkImage(form) {
  const resources = form.dict.lookup(name('Resources'));
  const images = resources instanceof PDFDict ? resources.lookup(name('XObject')) : null;
  const ref = images instanceof PDFDict ? images.get(imageKey) : null;
  if (!(ref instanceof PDFRef)) return null;
  const image = images.context.lookup(ref);
  if (!(image instanceof PDFRawStream) || image.dict.lookup(name('Subtype')) !== name('Image')) return null;
  const width = image.dict.lookup(name('Width'))?.asNumber?.(), height = image.dict.lookup(name('Height'))?.asNumber?.();
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { ref, width, height } : null;
}

async function imageArt(pdf, photo, source) {
  const image = photo ? await pdf.embedPng(await photo.arrayBuffer()) : source;
  if (!image) throw new Error('Choose a watermark image.');
  const height = image.height / image.width;
  return { width: 1, height, resources: { XObject: { WatermarkImage: image.ref } },
    operators: [concatTransformationMatrix(1, 0, 0, height, 0, 0), drawObject(imageKey)] };
}

export async function createWatermarkArtwork(pdf, settings, photo, source, marker, signal, base) {
  const art = settings.kind === 'text' ? await outlineText(settings, signal, base) : await imageArt(pdf, photo, source);
  signal.throwIfAborted();
  const { context } = pdf;
  const resources = art.resources ?? {};
  const operators = [PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
    name('Artifact'), context.obj({ Type: 'Pagination', Subtype: 'Watermark' }),
  ])];
  if (settings.opacity < 100) {
    const opacity = settings.opacity / 100;
    const alpha = context.register(context.obj({ Type: 'ExtGState', CA: opacity, ca: opacity }));
    resources.ExtGState = { WatermarkOpacity: alpha };
    operators.push(setGraphicsState(opacityKey));
  }
  operators.push(...art.operators, endMarkedContent());
  const stream = context.contentStream(operators, { Type: 'XObject', Subtype: 'Form', FormType: 1,
    BBox: [0, 0, art.width, art.height], Resources: resources });
  stream.dict.set(marker, name('Artwork1'));
  return { ref: context.register(stream), width: art.width, height: art.height };
}
