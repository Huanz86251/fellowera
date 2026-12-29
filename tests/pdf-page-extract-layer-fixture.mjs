import { degrees, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

export async function layeredExtractionPdf({ unsupported = false, reversed = false } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { catalog, context } = pdf;
  const name = PDFName.of;
  const text = PDFString.of;
  const operating = context.register(context.obj({ Type: 'OCG', Name: text('Operating layer') }));
  const alternate = context.register(context.obj({ Type: 'OCG', Name: text('Alternate layout') }));
  catalog.set(name('OCProperties'), context.obj({
    OCGs: [operating, alternate],
    D: { BaseState: 'ON', OFF: [alternate], Order: [operating, alternate] },
    ...(unsupported && { Configs: [{ Name: text('Alternate review'), BaseState: 'OFF', ON: [alternate] }] }),
  }));

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([420, 560]);
  first.drawText('Equipment sheet 1', { x: 45, y: 460, size: 18, font });
  const turned = pdf.addPage([500, 620]);
  if (reversed) turned.node.set(name('CropBox'), context.obj([462, 568, 17, 28]));
  else turned.setCropBox(17, 28, 445, 540);
  turned.setRotation(degrees(90));
  const continuation = pdf.addPage([420, 560]);
  for (const [index, page] of [turned, continuation].entries()) {
    page.node.setFontDictionary(name('Proof'), font.ref);
    page.node.Resources().set(name('Properties'), context.obj({ Operating: operating, Alternate: alternate }));
    page.node.addContentStream(context.register(context.flateStream([
      `BT /Proof 18 Tf 45 460 Td (Equipment sheet ${index + 2}) Tj ET`,
      '/OC /Operating BDC 0 .5 .2 rg 45 370 110 45 re f EMC',
      '/OC /Alternate BDC .8 .3 .2 rg 170 365 90 60 re f EMC',
    ].join('\n'))));
  }
  return pdf.save({ useObjectStreams: false });
}
