import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFOperator, PDFOperatorNames, StandardFontEmbedder, StandardFonts,
  degrees, drawText, endMarkedContent, rgb, setGraphicsState } from 'pdf-lib';
import { affineBounds, composeAffine, displayedPageFrame, inverseAffine } from './affine.js';
import { contentText } from './content-stream.js';
import { pdfTextAdvance } from './layer-text.js';
import { appendOwnedPageObject, eraseOwnedPageObjects, ownedPageObjects, pdfGeometry, pdfRectangle } from './page-objects.js';
import { prunePdfObjects } from './pdf-object-graph.js';
import { pdfFontForText } from './pdf-text-layout.js';
import { createScriptText, requiresScriptLayout } from './pdf-script-fonts.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';
import { placeRunningLabels, runningLabelFileLimit, runningLabelSettings, runningLabelText } from './running-labels.js';

const name = PDFName.of;
const markKey = name('StrataRunningLabels'), prefix = 'StrataRunning';
const fonts = { sans: StandardFonts.Helvetica, serif: StandardFonts.TimesRoman, mono: StandardFonts.Courier };
const standardFonts = new Set(Object.values(fonts));
const fontKey = name('LabelFont'), opacityKey = name('LabelOpacity');
// The owned Form writes each label with this explicit font, matrix and hex string.
const labelText = /(?:^|\s)\/(LabelFont|ScriptFont\d+)\s+([\d.+-]+)\s+Tf\s+1\s+0\s+0\s+1\s+([\d.+-]+)\s+([\d.+-]+)\s+Tm\s+(<[\da-fA-F]+>)\s+Tj(?=\s|$)/gu;

export async function openLabelPdf(file, original) {
  if (file.size > runningLabelFileLimit) return { status: 'too-large' };
  const candidate = await loadRewritablePdf(await file.arrayBuffer());
  if (candidate.status !== 'ready') return candidate;
  if (original && original !== file) {
    const base = await loadRewritablePdf(await original.arrayBuffer());
    if (base.status !== 'ready') return base;
  }
  if (candidate.pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA'))) return { status: 'xfa' };
  return candidate;
}

function ownedLabels(page) {
  return ownedPageObjects(page, markKey, prefix).flatMap((record) => {
    const settings = runningLabelSettings(record.settings);
    return settings ? [{ ...record, settings }] : [];
  });
}

export async function inspectRunningLabelFile(file, original) {
  const opened = await openLabelPdf(file, original);
  if (opened.status !== 'ready') return opened;
  const pages = opened.pdf.getPages();
  const labeled = [], sequences = [], variants = new Map();
  for (const [index, page] of pages.entries()) {
    const records = ownedLabels(page);
    if (records.some(({ settings }) => settings.affixes)) sequences.push(index + 1);
    const headers = records.filter(({ settings }) => !settings.affixes);
    if (headers.length) labeled.push(index + 1);
    for (const { settings } of headers) variants.set(JSON.stringify(settings), settings);
  }
  return { status: 'ready', total: pages.length, labeled,
    previous: variants.size === 1 ? variants.values().next().value : null, variants: variants.size,
    ...(sequences.length && { sequences }) };
}

function sizeForLabels(pages, settings, metrics) {
  const fits = (size) => pages.every((page) => placeRunningLabels(page, settings, size, metrics));
  if (fits(settings.size)) return settings.size;
  const minimum = settings.fit ? 6 : settings.size;
  const blocked = pages.find((page) => !placeRunningLabels(page, settings, minimum, metrics));
  if (blocked) throw new Error('The labels do not fit on page ' + blocked.page + '. Shorten the text or reduce the margins or text size.');
  let low = Math.round(minimum * 10), high = Math.floor(settings.size * 10);
  while (low < high) {
    const next = Math.ceil((low + high) / 2);
    if (fits(next / 10)) low = next;
    else high = next - 1;
  }
  return low / 10;
}

function labelAdvance(value, font) {
  const advance = pdfTextAdvance(value, [{ value: '', at: 0, end: value.length }],
    { font, size: 1, charSpace: 0, wordSpace: 0 });
  return advance === undefined ? undefined : advance / 1000;
}

function savedFontMetrics(font) {
  if (!(font instanceof PDFDict)) return null;
  const family = font.lookup(name('BaseFont'))?.decodeText?.();
  if (standardFonts.has(family)) {
    const embedder = StandardFontEmbedder.for(family);
    const ascent = embedder.heightOfFontAtSize(1, { descender: false });
    return { ascent, descent: embedder.heightOfFontAtSize(1) - ascent };
  }
  const descendants = font.lookup(name('DescendantFonts'));
  const descriptor = descendants instanceof PDFArray && descendants.lookup(0)?.lookup?.(name('FontDescriptor'));
  const ascent = descriptor?.lookup?.(name('Ascent'))?.asNumber?.();
  const descent = descriptor?.lookup?.(name('Descent'))?.asNumber?.();
  return ascent > 0 && descent <= 0 ? { ascent: ascent / 1000, descent: -descent / 1000 } : null;
}

function intersectBounds(a, b) {
  const left = Math.max(a[0], b[0]), bottom = Math.max(a[1], b[1]);
  const right = Math.min(a[2], b[2]), top = Math.min(a[3], b[3]);
  return right > left && top > bottom ? [left, bottom, right, top] : null;
}

function savedLabelBounds(plan, { form, matrix }) {
  try {
    const fonts = form.dict.lookup(name('Resources'))?.lookup?.(name('Font'));
    const clip = pdfRectangle(form.dict.lookup(name('BBox')));
    const formMatrix = form.dict.lookup(name('Matrix'));
    const placement = formMatrix ? pdfGeometry(formMatrix, 6) : null;
    if (!fonts || !clip || formMatrix && !placement) return [];
    // Project the saved Form to the current view, including any later page crop or quarter turn.
    const transform = composeAffine(plan.transform, placement ? composeAffine(matrix, placement) : matrix);
    const [a, b, c, d] = transform;
    if (!((b === 0 && c === 0) || (a === 0 && d === 0))) return [];
    const content = contentText([form], 256 * 1024);
    return Array.from(content.matchAll(labelText)).flatMap(([, key, rawSize, rawX, rawY, text]) => {
      const font = fonts.lookup(name(key));
      const metrics = savedFontMetrics(font);
      if (!metrics) return [];
      const size = Number(rawSize), x = Number(rawX), y = Number(rawY);
      if (!(size > 0) || ![size, x, y].every(Number.isFinite)) return [];
      const advance = labelAdvance(text, font);
      if (!(advance > 0)) return [];
      const visible = intersectBounds(clip, [x, y - size * metrics.descent, x + size * advance, y + size * metrics.ascent]);
      return visible ? [affineBounds(transform, visible)] : [];
    });
  } catch { return []; }
}

function addLabels(page, plan, placements, artwork) {
  const { node } = page, { context } = node;
  const resources = { Font: artwork.fonts };
  if (artwork.alpha) resources.ExtGState = { LabelOpacity: artwork.alpha };
  const operators = artwork.alpha ? [setGraphicsState(opacityKey)] : [];
  for (const { row, text, x, y, size } of placements) {
    operators.push(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
      name('Artifact'), context.obj({ Type: 'Pagination', Subtype: row === 0 ? 'Header' : 'Footer' }),
    ]));
    operators.push(...artwork.operators(text, { x, y, size, color: artwork.color }), endMarkedContent());
  }
  const ref = context.register(context.contentStream(operators, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, plan.width, plan.height],
    Resources: resources, StrataRunningLabels: name('Artwork1'),
  }));
  appendOwnedPageObject(page, { ref, matrix: inverseAffine(plan.transform), prefix, marker: markKey, settings: artwork.settingRef });
}

async function labelArtwork(pdf, values, settings, signal, base) {
  if (requiresScriptLayout(values)) {
    return createScriptText(pdf, values, signal, base, { serif: settings.font === 'serif' });
  }
  const font = await pdfFontForText(pdf, values, signal, base, 'header and footer', fonts[settings.font]);
  const ascent = font.heightAtSize(1, { descender: false });
  const texts = new Map(values.map((text) => [text, font.encodeText(text)]));
  await font.embed();
  signal.throwIfAborted();
  const nativeFont = pdf.context.lookup(font.ref);
  return {
    ascent, descent: Math.max(0, font.heightAtSize(1) - ascent), fonts: { LabelFont: font.ref },
    widthOfTextAtSize: (text, size) => size * (labelAdvance(texts.get(text).toString(), nativeFont) ?? font.widthOfTextAtSize(text, 1)),
    operators: (text, options) => drawText(texts.get(text), { ...options, font: fontKey,
      rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) }),
  };
}

export async function prepareRunningLabelFile({ file, original, settings, selected, remove, sequence, clearOutside, base, signal }) {
  signal.throwIfAborted();
  const opened = await openLabelPdf(file, original);
  if (opened.status !== 'ready') return opened;
  const { pdf } = opened, pages = pdf.getPages();
  if (!Array.isArray(selected) || !selected.length || selected.some((page, index) =>
    !Number.isInteger(page) || page < 1 || page > pages.length || index && page <= selected[index - 1])) {
    throw new Error('Choose a valid page range.');
  }
  const active = new Set(selected);
  const changed = new Set();
  const batch = remove ? Boolean(sequence) : Boolean(settings?.affixes);
  const matches = (record) => Boolean(record.settings.affixes) === batch;
  let effectiveSize;
  if (!remove) {
    settings = runningLabelSettings(settings);
    if (!settings) throw new Error('Review the label text and numbering settings.');
    const labels = runningLabelText(settings, selected, pages.length);
    const values = [...new Set(labels.flatMap(({ slots }) => slots).filter(Boolean))];
    const artwork = await labelArtwork(pdf, values, settings, signal, base);
    const metrics = { ascent: artwork.ascent, descent: artwork.descent };
    const widths = new Map(values.map((text) => [text, artwork.widthOfTextAtSize(text, 1)]));
    const plans = labels.map(({ page, slots }) => {
      const source = pages[page - 1], rawUnit = source.node.lookup(name('UserUnit'));
      const unit = rawUnit instanceof PDFNumber ? rawUnit.asNumber() : 1;
      if (!(unit > 0 && unit <= 75000)) throw new Error('Unsupported page unit on page ' + page + '.');
      return { ...displayedPageFrame(source), page, unit, slots, widths: slots.map((text) => widths.get(text) ?? 0) };
    });
    effectiveSize = sizeForLabels(plans, settings, metrics);
    const color = rgb(...[1, 3, 5].map((index) => Number.parseInt(settings.color.slice(index, index + 2), 16) / 255));
    const alpha = settings.opacity < 100 ? pdf.context.register(pdf.context.obj({
      Type: 'ExtGState', CA: settings.opacity / 100, ca: settings.opacity / 100,
    })) : null;
    const style = { ...artwork, color, alpha, settingRef: pdf.context.register(PDFHexString.fromText(JSON.stringify(settings))) };
    for (const plan of plans) {
      signal.throwIfAborted();
      const page = pages[plan.page - 1];
      const records = ownedLabels(page);
      const placements = placeRunningLabels(plan, settings, effectiveSize, metrics);
      const overlap = records.some((record) => !matches(record) && savedLabelBounds(plan, record).some((existing) =>
        placements.some(({ bounds }) => intersectBounds(bounds, existing))));
      if (overlap) return { status: 'position-occupied', page: plan.page };
      eraseOwnedPageObjects(page, records.filter(matches));
      addLabels(page, plan, placements, style);
      changed.add(plan.page);
    }
  }
  if (remove || clearOutside) {
    for (const [index, page] of pages.entries()) {
      const targeted = active.has(index + 1);
      if ((remove ? targeted : !targeted) && eraseOwnedPageObjects(page, ownedLabels(page).filter(matches))) changed.add(index + 1);
    }
  }
  if (!changed.size) return { status: 'unchanged' };
  prunePdfObjects(pdf.context);
  const bytes = await saveRewritablePdf(pdf);
  if (bytes.byteLength > runningLabelFileLimit) return { status: 'too-large' };
  return { status: 'ready', bytes, changed: [...changed].sort((a, b) => a - b), effectiveSize };
}
