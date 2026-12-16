import { PDFArray, PDFDict, PDFName, PDFRawStream } from 'pdf-lib';
import { contentText, contentTokens, isContentOperator, pageContentStreams } from './content-stream.js';

const name = PDFName.of;
const pageBudget = 8 * 1024 * 1024;
const fontFiles = ['FontFile', 'FontFile2', 'FontFile3'].map(name);
const textOperators = new Set(['Tj', 'TJ', "'", '"']);
const textPaintModes = new Set([0, 1, 2, 4, 5, 6]);
const paintOperators = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh']);
const allowedFontTypes = new Set(['Type0', 'Type1', 'MMType1', 'TrueType', 'CIDFontType0', 'CIDFontType2'].map(name));

const get = (object, key) => object instanceof PDFDict ? object.lookup(name(key)) : undefined;
const pdfName = (value) => value?.startsWith('/') ? PDFName.of(value.slice(1)) : null;

function inspectFont(font) {
  const subtype = get(font, 'Subtype');
  if (subtype === name('Type3')) return { embedded: true };
  if (!allowedFontTypes.has(subtype)) return {};
  const base = get(font, 'BaseFont');
  let source = font;
  if (subtype === name('Type0')) {
    const children = get(font, 'DescendantFonts');
    if (!(children instanceof PDFArray) || children.size() !== 1) return {};
    source = children.lookup(0);
    if (!(source instanceof PDFDict)) return {};
  }
  const descriptor = get(source, 'FontDescriptor');
  const embedded = descriptor instanceof PDFDict && fontFiles.some((key) => {
    const stream = descriptor.lookup(key);
    return stream instanceof PDFRawStream && stream.getContentsSize() > 0;
  });
  return { embedded, label: base instanceof PDFName ? base.decodeText().slice(0, 160) : null };
}

function appearanceStreams(value) {
  if (value instanceof PDFRawStream) return [value];
  if (!(value instanceof PDFDict)) return [];
  return value.keys().map((key) => value.lookup(key)).filter((entry) => entry instanceof PDFRawStream);
}

export function inspectPreflightPage(page) {
  const missingFonts = new Set();
  const activeForms = new Set();
  const fonts = new Map();
  let complete = true;
  let text = false;
  let images = false;
  let paintedWithRestrictedBlend = false;
  let remaining = pageBudget;

  function fontsUsed(font) {
    if (!fonts.has(font)) fonts.set(font, inspectFont(font));
    const { embedded, label } = fonts.get(font);
    if (embedded === false) missingFonts.add(label);
    if (embedded == null) complete = false;
  }

  function scan(streams, resources, state) {
    if (activeForms.size > 32 || remaining <= 0) { complete = false; return; }
    const data = contentText(streams, remaining);
    remaining -= data.length;
    const stack = [];
    let depth = 0;
    let operands = [];
    let strings = false;
    for (const token of contentTokens(data)) {
      const value = token.value;
      if (value === '[' || value === '<<') { depth++; continue; }
      if (value === ']' || value === '>>') { depth--; continue; }
      if (value === '') {
        const contents = data.slice(token.at + 1, token.end - 1);
        strings ||= data[token.at] === '(' ? contents.replace(/\\(?:\r\n?|\n)/g, '').length > 0 : /\S/u.test(contents);
        continue;
      }
      if (depth > 0) continue;
      if (!isContentOperator(value)) {
        if (operands.length < 16) operands.push(value);
        continue;
      }
      if (value === 'BI') {
        // Inline image byte boundaries require a full PDF content parser.
        images = true;
        complete = false;
        break;
      }
      if (value === 'q') {
        if (stack.length >= 64) { complete = false; break; }
        stack.push({ ...state });
      }
      if (value === 'Q') {
        const saved = stack.pop();
        if (saved) state = saved;
        else complete = false;
      }
      if (value === 'Tf') {
        const key = pdfName(operands[0]);
        const collection = get(resources, 'Font');
        state.font = key && collection instanceof PDFDict ? collection.lookup(key) : undefined;
      }
      if (value === 'Tr') state.mode = Number(operands[0]);
      const showsText = textOperators.has(value) && strings;
      if (showsText) {
        text = true;
        if (state.mode !== 3) fontsUsed(state.font);
      }
      if (state.restrictedBlend && (paintOperators.has(value) || (showsText && textPaintModes.has(state.mode)))) {
        paintedWithRestrictedBlend = true;
      }
      if (value === 'scn' || value === 'SCN') {
        if (operands.some((item) => item.startsWith('/'))) complete = false;
      }
      if (value === 'gs') {
        const key = pdfName(operands[0]);
        const states = get(resources, 'ExtGState');
        const graphics = key && states instanceof PDFDict ? states.lookup(key) : undefined;
        const font = get(graphics, 'Font');
        if (font instanceof PDFArray) state.font = font.lookup(0);
        const blend = get(graphics, 'BM');
        if (blend !== undefined) {
          state.restrictedBlend = blend instanceof PDFName && blend !== name('Normal') && blend !== name('Compatible');
        }
        if (get(graphics, 'SMask') instanceof PDFDict) complete = false;
      }
      if (value === 'Do') {
        const key = pdfName(operands[0]);
        const objects = get(resources, 'XObject');
        const target = key && objects instanceof PDFDict ? objects.lookup(key) : undefined;
        if (target instanceof PDFRawStream && get(target.dict, 'Subtype') === name('Image')) {
          images = true;
          paintedWithRestrictedBlend ||= state.restrictedBlend;
        } else if (target instanceof PDFRawStream && get(target.dict, 'Subtype') === name('Form') && !activeForms.has(target)) {
          activeForms.add(target);
          scan([target], get(target.dict, 'Resources') ?? resources, { ...state });
          activeForms.delete(target);
        } else complete = false;
      }
      operands = [];
      strings = false;
    }
    if (depth !== 0 || stack.length) complete = false;
  }

  try { scan(pageContentStreams(page), page.node.Resources(), { font: null, mode: 0, restrictedBlend: false }); }
  catch { complete = false; }
  // The font scan also reads alternate annotation appearances. Blend findings use page content and its invoked resources.
  const pageContent = { text, images, complete, paintedWithRestrictedBlend };
  try {
    const annotations = page.node.Annots();
    for (let i = 0; i < (annotations?.size() ?? 0); i++) {
      const appearance = get(annotations.lookup(i), 'AP');
      for (const state of ['N', 'R', 'D']) for (const stream of appearanceStreams(get(appearance, state))) {
        scan([stream], get(stream.dict, 'Resources') ?? page.node.Resources(), { font: null, mode: 0, restrictedBlend: false });
      }
    }
  } catch { complete = false; }
  return { text: pageContent.text, images: pageContent.images, pageComplete: pageContent.complete,
    complete, missingFonts: [...missingFonts], paintedWithRestrictedBlend: pageContent.paintedWithRestrictedBlend,
    pageTransparencyGroup: get(get(page.node, 'Group'), 'S') === name('Transparency') };
}
