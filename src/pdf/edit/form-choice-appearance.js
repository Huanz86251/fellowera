import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import interCyrillic from '@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2?url&no-inline';
import interCyrillicExtended from '@fontsource-variable/inter/files/inter-cyrillic-ext-wght-normal.woff2?url&no-inline';
import interGreek from '@fontsource-variable/inter/files/inter-greek-wght-normal.woff2?url&no-inline';
import interGreekExtended from '@fontsource-variable/inter/files/inter-greek-ext-wght-normal.woff2?url&no-inline';
import interLatinExtended from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url&no-inline';
import { contentText, rewrittenContent } from '../content-stream.js';
import { embedPdfSubset } from '../font.js';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { contentOperations } from '../layer-content.js';
import { selectPdfTextFont, standardPdfFont } from '../pdf-text-layout.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';
import { repairFilledTextAlignment } from './form-text-alignment.js';
import { fieldKey } from './form-values.js';

const name = PDFName.of;
const showText = new Set(['Tj', 'TJ']);
const textPosition = new Set(['Td', 'Tm']);
const textSettings = new Set(['g', 'rg', 'k']);
const appearanceError = 'The visible dropdown choice could not be verified.';
const encodingKeys = new Set(['Length', 'Filter', 'DecodeParms', 'F', 'FFilter', 'FDecodeParms']);
const scriptFonts = [
  [/\p{Script=Cyrillic}/u, [interCyrillic, interCyrillicExtended]],
  [/\p{Script=Greek}/u, [interGreek, interGreekExtended]],
  [/\p{Script=Latin}/u, [interLatinExtended]],
];

export function choiceDisplay(field, value = field.value) {
  if (field.kind !== 'combobox') return null;
  const option = field.options.find((entry) => entry.value === value);
  return option?.label && option.label !== option.value ? option.label : null;
}

const textOf = (object) => object instanceof PDFString || object instanceof PDFHexString ? object.decodeText() : '';
const dictionaryFor = (pdf, { objectNumber, generation = 0 }) => pdf.context.lookup(PDFRef.of(objectNumber, generation));
const numeric = (operand) => /^-?(?:\d+\.?\d*|\.\d+)$/u.test(operand?.value ?? '') ? Number(operand.value) : NaN;
const operands = (operation) => operation?.operands.map(numeric) ?? [];

function labelSlot(content) {
  const operations = [...contentOperations(content)];
  const mark = operations.findIndex(({ value, operands: inputs }) => value === 'BMC' && inputs[0]?.value === '/Tx');
  const end = operations.findIndex(({ value }, index) => index > mark && value === 'EMC');
  if (mark < 0 || end < 0) throw new Error(appearanceError);
  const block = operations.slice(mark + 1, end);
  const clip = block.findIndex(({ value }, index) => value === 're' && block[index + 1]?.value === 'W');
  const start = block.findIndex(({ value }) => value === 'BT');
  const finish = block.findIndex(({ value }, index) => index > start && value === 'ET');
  if (clip < 0 || start <= clip || finish <= start) throw new Error(appearanceError);
  const [x, y, width, height] = operands(block[clip]);
  const body = block.slice(start + 1, finish);
  if (!body.some(({ value }) => showText.has(value)) || body.some(({ value }) =>
    value !== 'Tf' && !showText.has(value) && !textPosition.has(value) && !textSettings.has(value))) {
    throw new Error(appearanceError);
  }
  const font = body.find(({ value }) => value === 'Tf');
  const size = numeric(font?.operands[1]);
  const matrix = body.find(({ value }) => textPosition.has(value));
  const position = operands(matrix);
  if (matrix?.value === 'Tm' && position.slice(0, 4).join(',') !== '1,0,0,1') throw new Error(appearanceError);
  if (![x, y, width, height, size, position.at(-1)].every(Number.isFinite) ||
      Math.min(width, height, size) <= 0 || !font?.operands[0]?.value.startsWith('/')) throw new Error(appearanceError);
  const colors = body.filter(({ value }) => textSettings.has(value)).map((entry) =>
    content.slice(entry.start, entry.end));
  return { x, y, width, height, size, baseline: position.at(-1), sourceFont: font.operands[0].value,
    colors, from: block[start].end, to: block[finish].start };
}

const alignmentKey = name('Q');
const parentKey = name('Parent');

function hasNonNullEntry(owner, key) {
  const raw = owner.get(key);
  return raw !== undefined && owner.context.lookup(raw) !== PDFNull;
}

function textAlignment(owner) {
  const value = owner.lookup(alignmentKey);
  const number = value instanceof PDFNumber ? value.asNumber() : 0;
  return number === 1 || number === 2 ? number : 0;
}

function ownsField(fields, node) {
  return fields instanceof PDFArray && fields.asArray().some((item) => node.context.lookup(item) === node);
}

function alignment(widget, field, form) {
  if (hasNonNullEntry(widget, alignmentKey)) return textAlignment(widget);
  if (hasNonNullEntry(field, alignmentKey)) return textAlignment(field);
  if (!(form instanceof PDFDict)) return 0;

  const seen = new Set();
  let inherited;
  for (let node = field; !seen.has(node) && seen.size < 64;) {
    seen.add(node);
    if (!inherited && hasNonNullEntry(node, alignmentKey)) inherited = node;
    if (!hasNonNullEntry(node, parentKey)) {
      return ownsField(form.lookup(name('Fields')), node) ? textAlignment(inherited ?? form) : 0;
    }
    const parent = node.lookup(parentKey);
    if (!(parent instanceof PDFDict) || !ownsField(parent.lookup(name('Kids')), node)) return 0;
    node = parent;
  }
  return 0;
}

async function paintLabel(pdf, field, widget, form, label, getRuns) {
  const appearances = widget.lookup(name('AP'));
  const normal = appearances instanceof PDFDict && appearances.lookup(name('N'));
  const resources = normal instanceof PDFRawStream && normal.dict.lookup(name('Resources'));
  const sourceFonts = resources instanceof PDFDict && resources.lookup(name('Font'));
  if (!(sourceFonts instanceof PDFDict)) throw new Error(appearanceError);

  const text = contentText([normal], 128 * 1024);
  const slot = labelSlot(text);
  const sourceFont = sourceFonts.lookup(name(slot.sourceFont.slice(1)));
  const fontName = sourceFont instanceof PDFDict && sourceFont.lookup(name('BaseFont'));
  const family = standardPdfFont(fontName instanceof PDFName ? fontName.decodeText() : '');
  const runs = await getRuns(label, family);
  const advance = runs.reduce((total, { font, text }) => total + font.widthOfTextAtSize(text, 1), 0);
  const ascent = Math.max(...runs.map(({ font }) => font.heightAtSize(1, { descender: false })));
  const descent = Math.max(...runs.map(({ font }) => font.heightAtSize(1) - font.heightAtSize(1, { descender: false })));
  const size = Math.min(slot.size, slot.width / Math.max(.01, advance), slot.height / Math.max(.01, ascent + descent));
  const y = Math.max(slot.y + descent * size, Math.min(slot.baseline, slot.y + slot.height - ascent * size));
  const align = alignment(widget, field, form);
  let x = slot.x + (slot.width - advance * size) * (align === 2 ? 1 : align === 1 ? .5 : 0);
  const fonts = sourceFonts.clone();
  const resourcesByFont = new Map();
  const format = (n) => n.toFixed(5);
  const drawing = [...slot.colors];
  for (const { font, text: part } of runs) {
    if (!resourcesByFont.has(font)) {
      const key = fonts.uniqueKey('ChoiceLabel');
      fonts.set(key, font.ref);
      resourcesByFont.set(font, key);
    }
    drawing.push(`${resourcesByFont.get(font)} ${format(size)} Tf`,
      `1 0 0 1 ${format(x)} ${format(y)} Tm`, `${font.encodeText(part)} Tj`);
    x += font.widthOfTextAtSize(part, size);
  }

  const stream = pdf.context.flateStream(rewrittenContent(text, [[slot.from, slot.to, drawing.join('\n')]]));
  for (const [entry, value] of normal.dict.entries()) {
    if (!encodingKeys.has(entry.decodeText())) stream.dict.set(entry, value);
  }
  const artwork = resources.clone();
  artwork.set(name('Font'), fonts);
  stream.dict.set(name('Resources'), artwork);
  const next = appearances.clone();
  next.set(name('N'), pdf.context.register(stream));
  widget.set(name('AP'), next);
}

async function labelRuns(pdf, text, family, signal, base, interFonts) {
  const { font, missing } = await selectPdfTextFont(pdf, [text], signal, base, family);
  if (!missing.length) return [{ font, text }];
  const uncovered = new Set(missing);
  const alternatives = [];
  for (const [script, urls] of scriptFonts) {
    for (const url of urls) {
      if (![...uncovered].some((character) => script.test(character))) break;
      if (!interFonts.has(url)) {
        const data = fetch(url, { signal }).then(async (response) => {
          if (!response.ok) throw new Error('The local dropdown display font could not be opened.');
          return new Uint8Array(await response.arrayBuffer());
        });
        interFonts.set(url, embedPdfSubset(pdf, data, signal, 400));
      }
      const alternate = await interFonts.get(url);
      const codes = new Set(alternate.getCharacterSet());
      const has = (character) => codes.has(character.codePointAt(0));
      if ([...text].every(has)) return [{ font: alternate, text }];
      alternatives.push({ font: alternate, has });
      for (const character of uncovered) if (has(character)) uncovered.delete(character);
    }
  }
  if (uncovered.size) throw new Error('The PDF font could not draw these choice label characters: ' + [...uncovered].slice(0, 8).join(' '));
  const needed = new Set(missing);
  const runs = [];
  for (const character of text) {
    const face = needed.has(character) ? alternatives.find(({ has }) => has(character)).font : font;
    if (runs.at(-1)?.font === face) runs.at(-1).text += character;
    else runs.push({ font: face, text: character });
  }
  return runs;
}

// A registered fallback can be subset independently for each widget. Only
// share complete, identical resources. A matching BaseFont name alone does
// not establish matching widths, CID mapping, ToUnicode or font data.
function sameSubset(context, left, right, budget, depth = 0) {
  if (left === right) return true;
  if (!left || !right || depth > 12 || --budget.nodes < 0 || left.constructor !== right.constructor) return false;
  const same = (a, b) => sameSubset(context, a, b, budget, depth + 1);
  if (left instanceof PDFRef) return same(context.lookup(left), context.lookup(right));
  if (left instanceof PDFDict) return left.keys().length === right.keys().length &&
    left.entries().every(([key, value]) => same(value, right.get(key)));
  if (left instanceof PDFArray) return left.size() === right.size() &&
    left.asArray().every((value, index) => same(value, right.get(index)));
  if (left instanceof PDFRawStream) {
    const a = left.getContents(), b = right.getContents();
    budget.bytes -= a.length;
    return budget.bytes >= 0 && a.length === b.length && same(left.dict, right.dict) && a.every((byte, i) => byte === b[i]);
  }
  return String(left) === String(right);
}

function shareFormFonts(pdf, fields) {
  const seen = new Map();
  let changed = false;
  const budget = { nodes: 100000, bytes: 16 * 1024 * 1024 };
  for (const field of fields) for (const { ref } of field.widgets) {
    if (!ref.objectNumber || budget.nodes < 0 || budget.bytes < 0) continue;
    const widget = dictionaryFor(pdf, ref);
    const appearance = widget?.lookup?.(name('AP'))?.lookup?.(name('N'));
    const fonts = appearance?.dict?.lookup(name('Resources'))?.lookup?.(name('Font'));
    if (!(fonts instanceof PDFDict)) continue;
    for (const [key, reference] of fonts.entries()) {
      if (!(reference instanceof PDFRef)) continue;
      const font = pdf.context.lookup(reference);
      if (!(font instanceof PDFDict) || !font.has(name('EmbedPDFRegisteredFontId'))) continue;
      const family = font.get(name('BaseFont'));
      if (!(family instanceof PDFName)) continue;
      const prior = seen.get(family);
      if (!prior) seen.set(family, reference);
      else if (prior !== reference && sameSubset(pdf.context, prior, reference, budget)) {
        fonts.set(key, prior);
        changed = true;
      }
    }
  }
  if (changed) prunePdfObjects(pdf.context);
  return changed;
}

export async function repairFormChoiceLabels(bytes, fields, { signal = new AbortController().signal, base, textFields = [], sharedFields = [] } = {}) {
  const repairs = fields.map((field) => ({ field, label: choiceDisplay(field) })).filter(({ label }) => label);
  if (!repairs.length && !textFields.length && sharedFields.length < 2) return bytes;
  const source = await loadRewritablePdf(bytes).catch((issue) => {
    if (repairs.length) throw issue;
    return null;
  });
  signal.throwIfAborted();
  if (source?.status !== 'ready') {
    if (repairs.length) throw new Error('This protected copy cannot regenerate a distinct dropdown display label.');
    return bytes;
  }
  const { pdf } = source;
  const form = pdf.catalog.lookup(name('AcroForm'));
  const plans = new Map();
  const interFonts = new Map();
  const getRuns = (label, family) => {
    const key = family + '\n' + label;
    if (!plans.has(key)) plans.set(key, labelRuns(pdf, label, family, signal, base, interFonts));
    return plans.get(key);
  };
  for (const { field, label } of repairs) {
    signal.throwIfAborted();
    const model = dictionaryFor(pdf, field.ref);
    if (!(model instanceof PDFDict) || textOf(model.lookup(name('V'))) !== field.value || !field.widgets.length) {
      throw new Error(appearanceError);
    }
    const labelText = label.replace(/[\r\n\t]+/gu, ' ').normalize('NFC');
    for (const { ref } of field.widgets) {
      const widget = dictionaryFor(pdf, ref);
      if (!(widget instanceof PDFDict) || widget.lookup(name('Subtype')) !== name('Widget') ||
          widget !== model && widget.lookup(name('Parent')) !== model) throw new Error(appearanceError);
      await paintLabel(pdf, model, widget, form, labelText, getRuns);
    }
  }
  const aligned = repairFilledTextAlignment(pdf, textFields, signal);
  const shared = sharedFields.length >= 2 && shareFormFonts(pdf, sharedFields);
  return repairs.length || aligned || shared ? saveRewritablePdf(pdf) : bytes;
}

export function changedChoiceFields(fields, keys) {
  return fields.filter((field) => keys.has(fieldKey(field)) && choiceDisplay(field));
}
