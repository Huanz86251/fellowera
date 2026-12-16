import { PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, rgb } from 'pdf-lib';

export function ascii85(bytes) {
  const encoded = [];
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const chunk = bytes.subarray(offset, offset + 4);
    let value = 0;
    for (let index = 0; index < 4; index++) value = value * 256 + (chunk[index] ?? 0);
    if (value === 0 && chunk.length === 4) { encoded.push('z'); continue; }
    const code = [];
    for (let index = 0; index < 5; index++) { code.unshift(value % 85 + 33); value = Math.floor(value / 85); }
    encoded.push(String.fromCharCode(...code.slice(0, chunk.length + 1)));
  }
  return encoded.join('') + '~>';
}

export async function transparencyGroupCompressionPdf({ inherited = false } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle('Approval stencil sample');
  const date = new Date('2026-01-01T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([736, 240]);
  const key = PDFName.of;
  const width = 1432, height = 32;
  const raster = Uint8Array.from({ length: width * height }, (_, index) => {
    const x = index % width, y = Math.floor(index / width);
    return y < 16 ? (x % 8 < 3 ? 255 : 0) : (x % 12 < 5 ? 192 : 40);
  });
  const alpha = context.register(PDFRawStream.of(context.obj({ Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray',
    Width: width, Height: height, BitsPerComponent: 8, Interpolate: false }), raster));
  const stencil = context.register(context.flateStream('q 716 0 0 44 10 102 cm /Grid Do Q\n', {
    Type: 'XObject', Subtype: 'Form', BBox: [10, 102, 726, 146], ...(!inherited && { Resources: { XObject: { Grid: alpha } } }),
  }));
  const group = context.register(context.flateStream('q /Inner Do Q\n', {
    Type: 'XObject', Subtype: 'Form', BBox: [10, 102, 726, 146], Resources: { XObject: { Inner: stencil } },
    Group: { S: 'Transparency', CS: 'DeviceGray', I: true, K: false },
  }));
  page.node.Resources().set(key('ExtGState'), context.obj({ Overlay: { Type: 'ExtGState',
    SMask: { Type: 'Mask', S: 'Luminosity', G: group, BC: [0] },
  } }));
  if (inherited) page.node.Resources().set(key('XObject'), context.obj({ Grid: alpha }));
  page.drawText('Approval stencil', { x: 24, y: 200, size: 16, font });
  page.drawRectangle({ x: 10, y: 102, width: 716, height: 44, color: rgb(.13, .24, .49) });
  page.node.addContentStream(context.register(context.flateStream('q /Overlay gs 0.89 0.23 0.09 rg 10 102 716 44 re f Q\n')));
  const field = pdf.getForm().createTextField('Case code');
  field.setText('P-0024');
  field.addToPage(page, { x: 24, y: 44, width: 100, height: 20, borderWidth: 0, font });
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [24, 176, 180, 199],
    Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.invalid/approval') } })));

  const second = pdf.addPage([320, 180]);
  second.drawText('Ordinary image control', { x: 22, y: 140, size: 14, font });
  const control = context.register(PDFRawStream.of(context.obj({ Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray',
    Width: 64, Height: 32, BitsPerComponent: 8 }), Uint8Array.from({ length: 2048 }, (_, index) => 80 + index % 64)));
  second.node.Resources().set(key('XObject'), context.obj({ Gray: control }));
  second.node.addContentStream(context.register(context.flateStream('q 128 0 0 64 22 52 cm /Gray Do Q\n')));
  return pdf.save({ useObjectStreams: false });
}
