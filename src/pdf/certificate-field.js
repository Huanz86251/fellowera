import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { appendPdfRevision, nextPdfRevisionObjectNumber } from './edit/incremental-revision.js';

const key = PDFName.of;

// Upgrade the effective version by revision. Rewriting the original header
// would change the signed prefix of the input.
function requireSigningVersion({ catalog, context }) {
  const version = catalog.lookupMaybe(key('Version'), PDFName)?.decodeText() ?? '';
  const current = /^(?:1\.[7-9]|[2-9]\.\d)$/u;
  if (current.test(context.header.major + '.' + context.header.minor) || current.test(version)) return false;
  catalog.set(key('Version'), key('1.7'));
  return true;
}

export async function prepareUnsignedSigningVersion(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  const { context, catalog } = pdf;
  if (pdf.isEncrypted || catalog.lookup(key('Perms')) || !context.trailerInfo.Root || !requireSigningVersion(pdf)) return bytes;
  return appendPdfRevision(bytes, context, [[context.trailerInfo.Root, catalog]]);
}

// Some readers only inspect /V on the annotation itself. For a single new
// signature, use one indirect object in both Fields and Annots. Append it before
// the signer computes the digest, never repair the signed bytes afterwards.
export async function appendCertificateField(bytes, target, fieldName) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  if (pdf.isEncrypted || pdf.catalog.lookup(key('Perms'))) return null;
  const { catalog, context } = pdf;
  const page = pdf.getPages()[target.page];
  if (!page || !context.trailerInfo.Root) return null;
  const current = catalog.lookupMaybe(key('AcroForm'), PDFDict);
  if (current?.has(key('XFA'))) return null;
  const fields = current?.lookup(key('Fields'), PDFArray)?.clone() ?? context.obj([]);
  const annotations = page.node.Annots()?.clone() ?? context.obj([]);
  const { box, rotation = 0 } = target.placement ?? {};
  const rect = [0, 0, 0, 0];
  if (box) {
    const { x, y, width, height } = box;
    const [w, h] = rotation % 180 ? [height, width] : [width, height];
    const left = x + (width - w) / 2;
    const bottom = y + (height - h) / 2;
    rect.splice(0, 4, left, bottom, left + w, bottom + h);
  }
  const field = context.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFHexString.fromText(fieldName),
    P: page.ref, F: box ? 4 : 2, Rect: rect, MK: { R: rotation }, Border: [0, 0, 0],
  });
  const ref = PDFRef.of(nextPdfRevisionObjectNumber(bytes, context));
  context.assign(ref, field);
  annotations.push(ref);
  fields.push(ref);
  const form = current?.clone() ?? context.obj({});
  form.set(key('Fields'), fields);
  form.set(key('SigFlags'), PDFNumber.of((current?.lookupMaybe(key('SigFlags'), PDFNumber)?.asNumber() ?? 0) | 3));
  const formRef = catalog.get(key('AcroForm'));
  if (!(formRef instanceof PDFRef)) catalog.set(key('AcroForm'), form);
  requireSigningVersion(pdf);
  page.node.set(key('Annots'), annotations);
  return appendPdfRevision(bytes, context, [
    [context.trailerInfo.Root, catalog], [page.ref, page.node], [ref, field],
    ...(formRef instanceof PDFRef ? [[formRef, form]] : []),
  ]);
}
