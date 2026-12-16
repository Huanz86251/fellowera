import { PDFDocument, PDFName, PDFRawStream, StandardFonts, TextRenderingMode, beginText, endText,
  concatTransformationMatrix, decodePDFRawStream, popGraphicsState, pushGraphicsState, setFontAndSize, setTextMatrix, setTextRenderingMode, showText } from 'pdf-lib';
import { removeSearchSpacing } from './ocr.js';
import { joinRecognizedCjkWords } from './ocr-review.js';
import { appendPageObjects } from './page-objects.js';

export function layerTransform(corners, width, height) {
  const [[x, y], [rightX, rightY], [topX, topY]] = corners;
  const matrix = [(rightX - x) / width, (rightY - y) / width, (topX - x) / height, (topY - y) / height, x, y];
  if (!matrix.every(Number.isFinite) || matrix[0] * matrix[3] - matrix[1] * matrix[2] <= 0) {
    throw new Error('The recognized text does not have usable page coordinates.');
  }
  return matrix;
}

// Tesseract uses a 500-unit, identity-encoded invisible font and emits
// [ <...0020> ] TJ even between individual syllables. A following Td
// positions the next word independently, so the synthetic space can be
// removed and the invisible advance fitted to the next origin. Work only
// on the generated recognition layer, never the user's original stream.
function compactRecognitionLayer(pdf, prose) {
  const page = pdf.getPage(0);
  const fonts = page.node.Resources()?.lookup(PDFName.of('Font'));
  const font = fonts?.lookup(PDFName.of('f-0-0'));
  if (font?.get(PDFName.of('BaseFont'))?.toString() !== '/GlyphLessFont' ||
      font.get(PDFName.of('Encoding'))?.toString() !== '/Identity-H' ||
      font.lookup(PDFName.of('DescendantFonts'))?.lookup(0)?.get(PDFName.of('DW'))?.asNumber() !== 500) return;
  const stream = page.node.Contents();
  if (!(stream instanceof PDFRawStream)) return;
  const maximum = 8 * 1024 * 1024;
  const bytes = decodePDFRawStream(stream).getBytes(maximum + 1);
  if (bytes.length > maximum || bytes.some((byte) => byte > 127)) return;
  const source = new TextDecoder().decode(bytes);
  if (!source.includes('3 Tr')) return;
  // OCR plain text retains genuine inter-word spaces, unlike the
  // synthetic trailing space in every PDF TJ. Check it in lockstep.
  let offset = 0;
  let size;
  const commands = /\/f-0-0 ([\d.]+) Tf|([\d.]+) Tz \[ <([\da-fA-F]+)0020> \] TJ(?=(?: ([\d.]+) ([-\d.]+) Td [\d.]+ Tz \[ <([\da-fA-F]{4}))?)/gu;
  const content = source.replace(commands, (op, fontSize, scale, hex, dx, dy, next) => {
    if (fontSize) {
      size = Number(fontSize);
      return op;
    }
    if (prose) {
      for (let i = 0; i < hex.length; i += 4) {
        while (/\s/u.test(prose[offset] ?? '')) offset++;
        if (prose.charCodeAt(offset++) !== parseInt(hex.slice(i, i + 4), 16)) {
          prose = undefined;
          break;
        }
      }
      if (prose && /\s/u.test(prose[offset] ?? '')) return op;
    }
    if (!size || hex.length % 4 || !(dx > 0) || Math.abs(dy) > size * .25) return op;
    const pair = String.fromCharCode(parseInt(hex.slice(-4), 16)) + ' ' + String.fromCharCode(parseInt(next, 16));
    if (removeSearchSpacing(pair) === pair) return op;
    const width = size * Number(scale) / 200 * (hex.length / 4);
    if (!width || dx > width + size * .65) return op;
    return (200 * dx / size / (hex.length / 4)).toFixed(4) + ' Tz [ <' + hex + '> ] TJ';
  });
  if (content !== source) page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(content)));
}

export async function appendTextLayer(pdf, pageNumber, layer, corners, prose) {
  const recognized = await PDFDocument.load(layer, { updateMetadata: false });
  if (recognized.getPageCount() !== 1 || recognized.context.enumerateIndirectObjects().some(([, object]) =>
    object instanceof PDFRawStream && object.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'))) {
    throw new Error('The recognition engine did not return a text-only PDF layer.');
  }
  compactRecognitionLayer(recognized, prose);
  const [embedded] = await pdf.embedPdf(recognized, [0]);
  const matrix = layerTransform(corners, embedded.width, embedded.height);
  const page = pdf.getPage(pageNumber - 1);
  appendPageObjects(page, [{ ref: embedded.ref, matrix, prefix: 'OCR' }]);
}

export function appendReviewedTextLayer(pdf, pageNumber, { corners, width, height, words }, font) {
  if (![width, height].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error('The reviewed scan has invalid dimensions.');
  }
  const fontName = PDFName.of('ReviewedOCR');
  // Set a font at the start of each ActualText span. PDF readers
  // use its size to recover selection bounds across the shaped glyphs.
  const firstFace = font.operators && PDFName.of(Object.keys(font.fonts)[0]);
  const operators = [beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
  // Shaped runs start their own text objects. The invisible rendering
  // mode is a graphics state parameter and persists between text objects.
  if (font.operators) operators.push(endText());
  words = joinRecognizedCjkWords(words);
  for (const [index, word] of words.entries()) {
    const text = word.text.trim().normalize('NFC');
    if (!text) continue;
    const rise = word.baseline - word.y;
    const ascent = rise > 0 && rise <= word.height * 1.5 ? rise : word.height * .85;
    const size = ascent / (font.ascent ?? font.heightAtSize(1, { descender: false }));
    const measured = font.widthOfTextAtSize(text, size);
    if (![word.x, word.y, word.width, word.height, word.baseline, size, measured].every(Number.isFinite) ||
      size <= 0 || measured <= 0 || word.width <= 0) throw new Error('The reviewed word has invalid coordinates.');
    if (font.operators) {
      operators.push(pushGraphicsState(),
        concatTransformationMatrix(word.width / measured, 0, 0, 1, word.x, height - word.baseline),
        beginText(), setFontAndSize(firstFace, size), endText(),
        ...font.operators(text, { x: 0, y: 0, size }), popGraphicsState());
      continue;
    }
    const space = words[index + 1]?.line === word.line ? ' ' : '';
    operators.push(setFontAndSize(fontName, size),
      setTextMatrix(word.width / measured, 0, 0, 1, word.x, height - word.baseline),
      showText(font.encodeText(text + space)));
  }
  if (!font.operators) operators.push(endText());
  const form = pdf.context.formXObject(operators, {
    BBox: [0, 0, width, height], Resources: { Font: font.fonts ?? { ReviewedOCR: font.ref } },
  });
  appendPageObjects(pdf.getPage(pageNumber - 1), [
    { ref: pdf.context.register(form), matrix: layerTransform(corners, width, height), prefix: 'OCR' },
  ]);
}

export async function englishOcrTextLayer({ width, height, words }) {
  const pdf = await PDFDocument.create();
  pdf.addPage([width, height]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  appendReviewedTextLayer(pdf, 1, { width, height, words, corners: [[0, 0], [width, 0], [0, height]] }, font);
  return pdf.save();
}
