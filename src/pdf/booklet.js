import {
  PDFAcroTerminal, PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier, PDFPageEmbedder, PDFPageLeaf,
  PrintScaling, clip, concatTransformationMatrix, drawObject, endPath, popGraphicsState, pushGraphicsState, rectangle,
} from 'pdf-lib';
import { composeAffine, displayedPageFrame } from './affine.js';
import { annotationAppearance, annotationFlags, annotationPrintFlag, appearanceViewFlags, paintAnnotation,
  placementForAppearance } from './annotation-appearance.js';
import { bookletPlan } from './booklet-plan.js';
import { appendPageObjects, pageUserUnit, pdfGeometry, pdfRectangle } from './page-objects.js';
import { fitPaperArtwork } from './paper-size.js';
import { pdfCopyByteLimit } from './pdf-copy-worker.js';
import { prunePdfObjects } from './pdf-object-graph.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const identity = [1, 0, 0, 1, 0, 0];
const hidden = 2;
const widget = name('Widget');
const link = name('Link');
const redact = name('Redact');
const off = name('Off');
const printableMarks = new Set([
  'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Stamp', 'Ink', 'Line', 'Square',
  'Circle', 'Polygon', 'PolyLine',
].map(name));

function widgetAppearances(pdf, form) {
  const appearances = new Map();
  if (!(form instanceof PDFDict) || form.lookup(name('NeedAppearances')) === PDFBool.True) return appearances;
  for (const [field] of pdf.getForm().acroForm.getAllFields()) {
    if (!(field instanceof PDFAcroTerminal)) continue;
    const value = pdf.context.lookup(field.getInheritableAttribute(name('V')));
    const widgets = field.getWidgets().map(({ dict }) => [dict, annotationAppearance(dict, value)]);
    const matches = !(value instanceof PDFName) || value === off || widgets.some(([, appearance]) => appearance?.state === value);
    for (const [dict, appearance] of widgets) {
      appearances.set(dict, matches && !appearances.has(dict) ? appearance : null);
    }
  }
  return appearances;
}

function linkHasNoPrintedAppearance(dict) {
  if (dict.has(name('AP'))) return false;
  // A border style overrides the legacy border. The default width is visible.
  if (dict.has(name('BS'))) {
    const style = dict.lookup(name('BS'));
    const width = style instanceof PDFDict && style.lookup(name('W'));
    return width instanceof PDFNumber && width.asNumber() === 0;
  }
  const border = dict.lookup(name('Border'));
  if (!(border instanceof PDFArray) || border.size() !== 4) return pdfGeometry(border, 3)?.[2] === 0;
  // The optional fourth entry is a dash pattern, independent of the stroke width.
  const pattern = border.lookup(3);
  if (!(pattern instanceof PDFArray)) return false;
  const lengths = pdfGeometry(pattern, pattern.size());
  if (!lengths || lengths.some((length) => length < 0) || (lengths.length && lengths.every((length) => length === 0))) return false;
  const dimensions = border.clone();
  dimensions.remove(3);
  return pdfGeometry(dimensions, 3)?.[2] === 0;
}

function printableObjects(page, bounds, getWidgetAppearances) {
  const { context } = page.node;
  const objects = [];
  for (const ref of page.node.Annots()?.asArray() ?? []) {
    const dict = context.lookup(ref);
    if (!(dict instanceof PDFDict)) return null;
    const subtype = dict.lookup(name('Subtype'));
    if (subtype === redact) return null;
    const flags = annotationFlags(dict);
    if (!(flags & annotationPrintFlag) || flags & hidden) continue;
    const rect = pdfRectangle(dict.lookup(name('Rect')));
    if (!rect || rect[2] <= rect[0] || rect[3] <= rect[1]) return null;
    if (rect[2] <= bounds[0] || rect[3] <= bounds[1] || rect[0] >= bounds[2] || rect[1] >= bounds[3]) continue;
    if (subtype === link && linkHasNoPrintedAppearance(dict)) continue;
    if (flags & appearanceViewFlags || subtype !== widget && !printableMarks.has(subtype)) return null;
    const appearance = subtype === widget ? getWidgetAppearances().get(dict) : annotationAppearance(dict);
    const matrix = placementForAppearance(appearance, rect);
    if (!matrix) return null;
    objects.push(paintAnnotation(context, { dict, rectangle: rect }, appearance, matrix, 'PrintMark'));
  }
  return objects;
}

async function embedArtwork(page, bounds, copy, output) {
  const { node } = page;
  const contents = node.get(name('Contents'));
  if (!contents) return null;
  const artwork = PDFPageLeaf.fromMapWithContext(new Map([
    [name('Type'), name('Page')],
    [name('Contents'), contents],
    [name('Resources'), node.getInheritableAttribute(name('Resources')) ?? node.context.obj({})],
  ]), node.context);
  const [left, bottom, right, top] = bounds;
  const embedder = await PDFPageEmbedder.for(copy.copy(artwork), { left, bottom, right, top }, identity);
  const ref = await embedder.embedIntoContext(output.context);
  const group = node.get(name('Group'));
  if (group) output.context.lookup(ref).dict.set(name('Group'), copy.copy(group));
  return ref;
}

export async function buildBookletPdf(bytes, { indices, paper, binding }, progress = () => {}) {
  if (bytes.byteLength > pdfCopyByteLimit) return { status: 'too-large' };
  const plan = bookletPlan(indices, { paper, binding });
  progress({ phase: 'read' });
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  const acro = pdf.catalog.lookup(name('AcroForm'));
  if (acro instanceof PDFDict && acro.has(name('XFA'))) return { status: 'xfa' };
  if (indices.some((number) => number > pdf.getPageCount())) throw new Error('The selected booklet pages changed.');

  const output = await PDFDocument.create();
  output.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
  const copy = PDFObjectCopier.for(pdf.context, output.context);
  const layers = pdf.catalog.get(name('OCProperties'));
  if (layers) output.catalog.set(name('OCProperties'), copy.copy(layers));
  let widgets;
  const getWidgetAppearances = () => widgets ??= widgetAppearances(pdf, acro);
  for (const [index, { slots }] of plan.sides.entries()) {
    const sheet = output.addPage([plan.width, plan.height]);
    for (const slot of slots) {
      if (slot.page === null) continue;
      const page = pdf.getPage(slot.page - 1);
      const frame = displayedPageFrame(page);
      const unit = pageUserUnit(page);
      const fit = fitPaperArtwork(frame.width * unit, frame.height * unit, slot.width, slot.height);
      const scale = fit.scale * unit;
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('A selected page has unreadable print dimensions.');
      const marks = printableObjects(page, frame.bounds, getWidgetAppearances);
      if (!marks) return { status: 'print-appearance', page: slot.page };
      if (marks.length) appendPageObjects(page, marks);
      const ref = await embedArtwork(page, frame.bounds, copy, output);
      if (!ref) continue;

      // The form uses original PDF coordinates. Apply the CropBox offset exactly once.
      const matrix = composeAffine([scale, 0, 0, scale, slot.x + fit.x, slot.y + fit.y], frame.transform);
      const key = sheet.node.newXObject('BookletPage', ref);
      sheet.pushOperators(pushGraphicsState(), rectangle(slot.x, slot.y, slot.width, slot.height), clip(), endPath(),
        concatTransformationMatrix(...matrix), drawObject(key), popGraphicsState());
    }
    progress({ phase: 'layout', done: index + 1, total: plan.sides.length });
  }
  progress({ phase: 'write' });
  prunePdfObjects(output.context);
  const result = await saveRewritablePdf(output, { minimumVersion: pdfVersion(pdf) });
  return { status: 'ready', bytes: result, sheetCount: plan.sheetCount, sideCount: plan.sides.length, blankPages: plan.blankPages };
}
