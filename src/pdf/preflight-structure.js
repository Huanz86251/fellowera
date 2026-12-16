import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFString, PDFRawStream } from 'pdf-lib';
import { readPdfXmp } from './pdf-xmp.js';
export { readPreflightXmp } from './pdf-xmp.js';
import { walkPdfObjects } from './pdf-object-graph.js';
import { isEmbeddedFile } from './privacy-structure.js';
import { collectPreflightFigures } from './preflight-figures.js';
import { collectPreflightFields } from './preflight-fields.js';
import { collectPreflightTables } from './preflight-tables.js';
import { resolvedTagRole } from './tagged-page-objects.js';

const name = PDFName.of;

const get = (object, key) => object instanceof PDFDict ? object.lookup(name(key)) : undefined;
const flag = (value) => value instanceof PDFBool ? value.asBoolean() : undefined;
const isText = (value) => value instanceof PDFString || value instanceof PDFHexString;
const text = (value) => isText(value) ? value.decodeText().trim().slice(0, 240) : '';
const pdfNumber = (value) => value instanceof PDFNumber ? value.asNumber() : 0;

export function preflightPageControls(page) {
  const annotations = page.node.Annots();
  let controls = 0;
  for (let i = 0; i < (annotations?.size() ?? 0); i++) {
    const annotation = annotations.lookup(i);
    if (pdfNumber(get(annotation, 'F')) & 35) continue;
    const kind = get(annotation, 'Subtype');
    if (kind !== name('Widget') && kind !== name('Link')) continue;
    controls++;
  }
  return { controls, structureTabs: get(page.node, 'Tabs') === name('S') };
}

export function inspectPreflightDocument(pdf, pages, reviewPages, scope = reviewPages) {
  const { catalog, context } = pdf;
  const tree = get(catalog, 'StructTreeRoot');
  const formats = get(catalog, 'OutputIntents');
  let intents = 0;
  if (formats instanceof PDFArray) for (let i = 0; i < formats.size(); i++) {
    const output = formats.lookup(i);
    const icc = get(output, 'DestOutputProfile');
    if (get(output, 'S') === name('GTS_PDFA1') && icc instanceof PDFRawStream && icc.getContentsSize() > 0) intents++;
  }
  let attachments = 0;
  let scripts = false;
  let taggedTables = false;
  const roles = get(tree, 'RoleMap');
  walkPdfObjects(context, (object) => {
    if (isEmbeddedFile(object)) attachments++;
    if (object instanceof PDFDict && get(object, 'S') === name('JavaScript') && object.has(name('JS'))) scripts = true;
    if (tree && !taggedTables && object instanceof PDFDict && object.has(name('S'))) {
      taggedTables = resolvedTagRole(object, roles) === name('Table');
    }
  });
  const names = get(catalog, 'Names');
  if (get(names, 'EmbeddedFiles') && !attachments) attachments = 1;
  const id = context.lookup(context.trailerInfo.ID);
  const { state, profiles, title } = readPdfXmp(catalog);
  return {
    metadata: { state, profiles, title: title?.slice(0, 240) },
    version: get(catalog, 'Version')?.decodeText?.() ?? [context.header.major, context.header.minor].join('.'),
    identifier: id instanceof PDFArray && id.size() === 2 && id.asArray().every((value) => {
      const token = context.lookup(value);
      return (token instanceof PDFHexString || token instanceof PDFString) && token.asBytes().length > 0;
    }),
    marked: flag(get(get(catalog, 'MarkInfo'), 'Marked')) === true,
    structure: tree instanceof PDFDict,
    language: text(get(catalog, 'Lang')),
    displayTitle: flag(get(get(catalog, 'ViewerPreferences'), 'DisplayDocTitle')) === true,
    xfa: Boolean(get(get(catalog, 'AcroForm'), 'XFA')),
    attachments,
    scripts,
    intents,
    figureReview: collectPreflightFigures(pdf, pages, { reviewPages }),
    fieldReview: collectPreflightFields(pdf, pages, { scope, review: Boolean(reviewPages) }),
    tableReview: taggedTables ? collectPreflightTables(pdf, pages, {
      scope: scope ?? new Set(pages.map((_, index) => index + 1)), review: Boolean(reviewPages),
    }) : null,
  };
}
