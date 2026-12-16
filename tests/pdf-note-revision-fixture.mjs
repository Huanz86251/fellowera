import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { appendPdfRevision } from '../src/pdf/edit/incremental-revision.js';
import { editablePdf } from './pdf-fixture.mjs';

export async function noteRevisionSource({ stream = false, marked = false, xfa = false } = {}) {
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const page = pdf.getPage(0);
  const { context } = pdf;
  const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [32, 380, 180, 405],
    A: { S: 'URI', URI: PDFString.of('https://example.test/source') } }));
  page.node.addAnnot(link);
  await pdf.attach(new Uint8Array([5, 20, 0, 4]), 'reading-notes.bin');
  if (marked) page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Redact', Rect: [40, 42, 66, 60] })));
  if (xfa) pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), context.obj([]));
  const bytes = await pdf.save({ useObjectStreams: stream, updateFieldAppearances: false });
  const copied = await PDFDocument.load(bytes, { updateMetadata: false });
  const first = copied.getPage(0);
  first.setRotation(degrees(90));
  return appendPdfRevision(bytes, copied.context, [[first.ref, first.node]]);
}
