import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts } from 'pdf-lib';
import { contentText, rewrittenContent } from '../content-stream.js';
import { contentOperations } from '../layer-content.js';
import { pdfTextAdvance } from '../layer-text.js';
import { pdfHexString } from '../pdf-object-graph.js';

const name = PDFName.of;
const key = name('Q');
const colors = new Set(['g', 'G', 'rg', 'RG', 'k', 'K']);
const path = new Set(['re', 'm', 'l', 'h']);
const paint = new Set(['n', 'f', 'f*', 'S']);
const standardTextFonts = new Set(Object.values(StandardFonts).filter((font) => font !== 'Symbol' && font !== 'ZapfDingbats'));
const replacedKeys = new Set(['Length', 'Filter', 'DecodeParms']);

const coordinate = ({ value }) => /^-?(?:\d+\.?\d*|\.\d+)$/u.test(value) ? Number(value) : NaN;
const values = (dict, entry) => {
  const array = dict.lookup(name(entry));
  return array instanceof PDFArray ? array.asArray().map((number) => number instanceof PDFNumber ? number.asNumber() : NaN) : [];
};

function defaultTextField(model, field) {
  const seen = new Set();
  const path = [];
  for (let entry = model; entry instanceof PDFDict && !seen.has(entry) && seen.size < 64;) {
    seen.add(entry);
    if (entry.has(key) || entry.has(name('RV')) || entry.has(name('DS'))) return false;
    const flags = entry.lookup(name('Ff'));
    if (flags instanceof PDFNumber && (flags.asNumber() & (1 << 25))) return false;
    const part = entry.lookup(name('T'))?.decodeText?.();
    if (!part) return false;
    path.unshift(part);
    if (!entry.has(name('Parent'))) return path.join('.') === field.name;
    entry = entry.lookup(name('Parent'));
  }
  return false;
}

function ordinaryPaint(operations) {
  let depth = 0;
  let openPath = false;
  for (const operation of operations) {
    if (operation.value === 'q') depth++;
    else if (operation.value === 'Q') depth--;
    else if (path.has(operation.value)) openPath = true;
    else if (paint.has(operation.value)) openPath = false;
    else if (!colors.has(operation.value) && operation.value !== 'w' && operation.value !== 'd') return false;
    if (depth < 0) return false;
  }
  return !depth && !openPath;
}

const matchingCoordinate = (value, expected) => Math.abs(value - expected) < .0001;
const matchesOperands = ({ operands }, expected) => operands.length === expected.length &&
  expected.every((value, index) => matchingCoordinate(coordinate(operands[index]), value));
const validRgb = ({ operands }) => operands.length === 3 && operands.map(coordinate).every((value) => value >= 0 && value <= 1);

function matchesDashedFrame(border, operations, half, right, top) {
  const [dash, ...frame] = operations;
  const pattern = values(border, 'D');
  const { operands } = dash;
  if (pattern.length !== 2 || operands.length !== 5 || operands[0].value !== '[' || operands[3].value !== ']' ||
      coordinate(operands[4]) !== 0) return false;
  const lengths = operands.slice(1, 3).map(coordinate);
  if (!pattern.every((length, index) => length > 0 && lengths[index] > 0 && matchingCoordinate(lengths[index], length))) return false;
  const points = [[half, half], [half, top - half], [right - half, top - half], [right - half, half], [half, half]];
  return frame.every((operation, index) => matchesOperands(operation, points[index]));
}

function rectangularBorderInset(widget, operations, box, clip) {
  const border = widget.lookup(name('BS'));
  const declared = border instanceof PDFDict && border.lookup(name('W'));
  if (!(declared instanceof PDFNumber)) return null;
  const style = border.lookup(name('S'));
  const dashed = style === name('D');
  if (!dashed && (border.has(name('D')) || border.has(name('S')) && style !== name('S'))) return null;
  const instructions = dashed ? 'q rg re f* RG w d m l l l l S Q' : 'q rg re f* RG w re s Q';
  if (operations.map(({ value }) => value).join(' ') !== instructions) return null;

  const [open, fillColor, background, fill, strokeColor, strokeWidth] = operations;
  const [stroke, close] = operations.slice(-2);
  const [left, bottom, right, top] = box;
  const width = declared.asNumber();
  if (!(width > 0) || left !== 0 || bottom !== 0 || !validRgb(fillColor) || !validRgb(strokeColor) ||
      [open, fill, stroke, close].some(({ operands }) => operands.length) ||
      !matchesOperands(strokeWidth, [width]) || !matchesOperands(background, [0, 0, right, top]) ||
      !matchesOperands(clip, [width, width, right - 2 * width, top - 2 * width])) return null;
  const half = width / 2;
  const matchesFrame = dashed ? matchesDashedFrame(border, operations.slice(6, -2), half, right, top) :
    matchesOperands(operations[6], [half, half, right - width, top - width]);
  return matchesFrame ? width : null;
}

function textPosition(content, stream, widget, value, alignment) {
  const operations = [...contentOperations(content)];
  const start = operations.findIndex(({ value, operands }) => value === 'BMC' && operands.length === 1 && operands[0].value === '/Tx');
  if (start < 0) return null;
  const drawing = operations.slice(0, start);
  // The pinned writer emits one clipped, single-line text run with its normal baseline in Td.
  const run = operations.slice(start + 1).filter(({ value }) => !colors.has(value));
  if (run.map(({ value }) => value).join(' ') !== 'q re W n BT Tf Td Tj ET Q EMC') return null;
  const [, clip, , , , font, position, show] = run;
  const [left, bottom, width, height] = clip.operands.map(coordinate);
  const [x, y] = position.operands.map(coordinate);
  const box = values(stream.dict, 'BBox');
  const [boxLeft, boxBottom, boxRight, boxTop] = box;
  if (box.length !== 4 || clip.operands.length !== 4 || position.operands.length !== 2 ||
      ![left, bottom, width, height, x, y, ...box].every(Number.isFinite) ||
      width <= 0 || height <= 0 || left < boxLeft || left + width > boxRight || bottom < boxBottom || bottom + height > boxTop ||
      y < bottom || y > bottom + height) return null;

  let inset = 0;
  if (x !== left || drawing.some(({ value }) => value === 's')) {
    inset = rectangularBorderInset(widget, drawing, box, clip);
    if (inset === null || !matchingCoordinate(x, left + inset)) return null;
  } else if (!ordinaryPaint(drawing)) return null;

  const resource = font.operands[0]?.value;
  if (font.operands.length !== 2 || !resource?.startsWith('/')) return null;
  const size = coordinate(font.operands[1]);
  const fonts = stream.dict.lookup(name('Resources'))?.lookup?.(name('Font'));
  const face = fonts instanceof PDFDict && fonts.lookup(name(resource.slice(1)));
  if (!(face instanceof PDFDict) || face.lookup(name('Subtype')) !== name('Type1') || face.has(name('FontDescriptor')) ||
      face.has(name('ToUnicode')) || !standardTextFonts.has(face.lookup(name('BaseFont'))?.decodeText?.())) return null;
  const encoding = face.lookup(name('Encoding'));
  if (encoding && encoding !== name('WinAnsiEncoding') && encoding !== name('StandardEncoding')) return null;
  if (encoding !== name('WinAnsiEncoding') && /['`]/u.test(value)) return null;
  const token = show.operands[0];
  if (show.operands.length !== 1 || token.value) return null;
  const text = content.slice(token.at, token.end);
  const samples = text.startsWith('(') ? PDFString.of(text.slice(1, -1)).asBytes() :
    text.startsWith('<') ? pdfHexString(text.slice(1, -1)).asBytes() : null;
  if (samples?.length !== value.length || samples.some((sample, index) => sample !== value.charCodeAt(index))) return null;
  const units = pdfTextAdvance(content, show.operands, { font: face, size, charSpace: 0, wordSpace: 0 });
  // PDFium also pads the text by one stroke width inside its clipping rectangle.
  const usableWidth = width - 2 * inset;
  const remaining = usableWidth - units * size / 1000;
  if (!(size > 0) || !(remaining > .001 && remaining < usableWidth)) return null;
  const leftOperand = position.operands[0];
  return [leftOperand.at, leftOperand.end, String(PDFNumber.of(left + inset + remaining * (alignment === 2 ? 1 : .5)))];
}

function alignWidget(pdf, model, widgetRef, value, alignment) {
  const widget = pdf.context.lookup(widgetRef);
  if (!(widget instanceof PDFDict) || widget.lookup(name('Subtype')) !== name('Widget') || widget.has(key) ||
      widget !== model && widget.lookup(name('Parent')) !== model) return false;
  const appearances = widget.lookup(name('AP'));
  const stream = appearances instanceof PDFDict && !appearances.has(name('R')) && !appearances.has(name('D')) && appearances.lookup(name('N'));
  if (!(stream instanceof PDFRawStream) || stream.dict.has(name('F')) || stream.dict.has(name('StructParent')) ||
      stream.dict.has(name('StructParents')) || stream.dict.lookup(name('Subtype')) !== name('Form') ||
      stream.dict.has(name('Matrix')) && values(stream.dict, 'Matrix').join(',') !== '1,0,0,1,0,0') return false;
  let content, edit;
  try {
    content = contentText([stream], 128 * 1024);
    edit = textPosition(content, stream, widget, value, alignment);
  } catch { return false; }
  if (!edit) return false;
  const nextStream = pdf.context.flateStream(rewrittenContent(content, [edit]));
  for (const [entry, object] of stream.dict.entries()) {
    if (!replacedKeys.has(entry.decodeText())) nextStream.dict.set(entry, object);
  }
  const next = appearances.clone();
  next.set(name('N'), pdf.context.register(nextStream));
  widget.set(name('AP'), next);
  return true;
}

export function repairFilledTextAlignment(pdf, fields, signal) {
  if (!fields.length) return false;
  const acro = pdf.catalog.lookup(name('AcroForm'));
  const q = acro instanceof PDFDict && !acro.has(name('XFA')) && acro.lookup(key);
  const alignment = q instanceof PDFNumber && q.asNumber();
  if (alignment !== 1 && alignment !== 2) return false;
  let changed = false;
  for (const field of fields) {
    signal.throwIfAborted();
    const { ref, value } = field;
    if (field.kind !== 'text' || field.multiline || field.comb || field.password || ref.kind !== 'objectNumber' ||
        typeof value !== 'string' || !value.length || value.length > 512 || /[^\x20-\x7e]/u.test(value)) continue;
    const fieldRef = PDFRef.of(ref.objectNumber, ref.generation ?? 0);
    const model = pdf.context.lookup(fieldRef);
    if (!(model instanceof PDFDict) || model.lookup(name('V'))?.decodeText?.() !== value || !defaultTextField(model, field)) continue;
    const kids = model.lookup(name('Kids'));
    for (const { ref } of field.widgets) {
      if (ref.kind !== 'objectNumber') continue;
      const widgetRef = PDFRef.of(ref.objectNumber, ref.generation ?? 0);
      if (widgetRef !== fieldRef && (!(kids instanceof PDFArray) || !kids.asArray().includes(widgetRef))) continue;
      if (alignWidget(pdf, model, widgetRef, value, alignment)) changed = true;
    }
  }
  return changed;
}
