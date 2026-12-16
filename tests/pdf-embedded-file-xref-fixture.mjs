import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';

const date = new Date('2025-01-01T00:00:00Z');
const stamp = (pdf, title) => {
  pdf.setTitle(title);
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
};

export async function embeddedFileOffsetFixture({ stored = true, packed = false, indexed = true, appendixPacked = true } = {}) {
  const supplement = await PDFDocument.create();
  stamp(supplement, 'Signed-off appendix');
  supplement.addPage([320, 420]).drawText('Appendix A', { x: 40, y: 380, size: 19 });
  const appendix = await supplement.save({ useObjectStreams: appendixPacked });

  const pdf = await PDFDocument.create(), { context, catalog } = pdf;
  stamp(pdf, 'Inspection binder');
  const first = pdf.addPage([350, 480]);
  first.drawText('Inspection binder', { x: 40, y: 415, size: 20 });
  pdf.addPage([350, 480]).drawText('Original summary', { x: 40, y: 410 });
  const field = pdf.getForm().createTextField('Reference');
  field.setText('REF-074');
  field.addToPage(first, { x: 38, y: 180, width: 115, height: 22 });
  first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [38, 360, 165, 384],
    A: { S: 'URI', URI: PDFString.of('https://example.invalid/inspection') } })));
  const file = 'appendix.pdf';
  const stream = context.register(context[stored ? 'stream' : 'flateStream'](appendix, {
    Type: 'EmbeddedFile', Subtype: 'application/pdf', Params: { Size: appendix.length },
  }));
  if (indexed) {
    const spec = context.register(context.obj({ Type: 'Filespec', F: PDFString.of(file),
      UF: PDFHexString.fromText(file), EF: { F: stream, UF: stream } }));
    catalog.set(PDFName.of('Names'), context.obj({ EmbeddedFiles: { Names: [PDFString.of(file), spec] } }));
  }
  return { bytes: Buffer.from(await pdf.save({ useObjectStreams: packed })), appendix };
}
