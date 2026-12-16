import { pdfFontPlan } from '../pdf-script-fonts.js';

const size = 128;
const script = '"Strata Signing Script"';
const signingFaces = new Map();

function signingFonts(value, style) {
  const { files } = pdfFontPlan(value);
  const names = files.map((file) => '"Strata Signing ' + file + '"');
  const primary = style === 'script' ? [script] : ['Arial', '"Strata Signing Print CJK"', script];
  const fallback = style === 'script' ? 'serif' : 'sans-serif';
  const font = size + 'px ' + [...primary, ...names, fallback].join(', ');
  return { files, names, font };
}

export async function loadSigningFonts(value, style) {
  const { files, names, font } = signingFonts(value, style);
  for (const [i, file] of files.entries()) {
    if (signingFaces.has(file)) continue;
    const url = new URL('engines/pdf-edit/' + file, document.baseURI);
    const face = new FontFace(names[i], 'url("' + url.href + '")');
    document.fonts.add(face);
    signingFaces.set(file, face);
  }
  await document.fonts.load(font, value);
}

export function paintSignatureName(canvas, { value, style, color, direction }) {
  value = value.normalize('NFC');
  const { font } = signingFonts(value, style);
  const context = canvas.getContext('2d');
  function setTextStyle() {
    context.font = font;
    context.direction = direction;
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
  }
  setTextStyle();
  const metrics = context.measureText(value);
  const left = Math.floor(-metrics.actualBoundingBoxLeft);
  const right = Math.ceil(metrics.actualBoundingBoxRight);
  const top = Math.floor(-metrics.actualBoundingBoxAscent);
  const bottom = Math.ceil(metrics.actualBoundingBoxDescent);
  if (right <= left || bottom <= top) return false;

  // Measure actual ink, including accents and overhangs, with the same font and direction used to draw.
  const padding = 8;
  const width = right - left + padding * 2;
  const height = bottom - top + padding * 2;
  const scale = Math.min(2, 4096 / width);
  canvas.width = Math.min(4096, Math.ceil(width * scale));
  canvas.height = Math.ceil(height * scale);
  context.scale(scale, scale);
  setTextStyle();
  context.fillStyle = color;
  context.fillText(value, padding - left, padding - top);
  return true;
}
