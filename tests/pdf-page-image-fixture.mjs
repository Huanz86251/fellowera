import { degrees, endMarkedContent, PDFDocument, PDFName, PDFOperator, PDFString, rgb, StandardFonts } from 'pdf-lib';

export async function imageExportPdf({ oversized = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = [
    { size: [360, 550], color: rgb(.74, .16, .11) },
    { size: [500, 460], color: rgb(.13, .36, .65) },
    { size: [630, 420], color: rgb(.08, .34, .31), crop: [40, 34, 500, 310], rotation: 90 },
  ];
  if (oversized) pages.push({ size: [2500, 1800], color: rgb(.21, .51, .25) });
  for (const [index, spec] of pages.entries()) {
    const page = pdf.addPage(spec.size);
    if (spec.crop) page.setCropBox(...spec.crop);
    if (spec.rotation) page.setRotation(degrees(spec.rotation));
    page.drawRectangle({ x: 80, y: 80, width: 134, height: 70, color: spec.color });
    page.drawText('Portable preview ' + (index + 1), { x: 80, y: 180, font, size: 21 });
    if (spec.crop) {
      page.drawRectangle({ x: 18, y: 85, width: 18, height: 40, color: rgb(1, 0, 1) });
      page.drawRectangle({ x: 63, y: 260, width: 28, height: 22, color: rgb(.92, .66, .1) });
    }
  }
  return pdf.save();
}

export async function inheritedStampExportPdf() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const form = (content, resources) => context.register(context.flateStream(content, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 40], ...(resources && { Resources: resources }),
  }));
  const leaf = form('/Badge Do');
  const shared = form('/Owned Do', { XObject: { Owned: leaf, Badge: null } });
  for (const [index, ink] of ['1 0 0', '0 0 1'].entries()) {
    const page = pdf.addPage([220, 260]);
    const badge = form(ink + ' rg 0 0 80 40 re f', {});
    const scope = context.obj({ XObject: { Badge: badge } });
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Name: 'Approved',
      P: page.ref, F: 4, Rect: [60, 100, 140, 140], AP: { N: shared } })));
    if (index) page.node.set(name('Resources'), scope);
    else {
      pdf.catalog.Pages().set(name('Resources'), scope);
      page.node.delete(name('Resources'));
    }
  }
  return pdf.save({ useObjectStreams: false });
}

export async function layeredImageExportPdf() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const page = pdf.addPage([360, 220]);
  const group = (title) => context.register(context.obj({ Type: name('OCG'), Name: PDFString.of(title) }));
  const grid = group('Survey grid');
  const marker = group('Review marker');
  pdf.catalog.set(name('PageMode'), name('UseOC'));
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [grid, marker],
    D: { BaseState: name('ON'), OFF: [marker], Order: [grid, marker] } }));
  page.node.Resources().set(name('Properties'), context.obj({ Grid: grid, Marker: marker }));
  for (const [layer, x, color] of [['Grid', 45, rgb(.8, .12, .16)], ['Marker', 150, rgb(.14, .35, .78)]]) {
    page.pushOperators(PDFOperator.of('BDC', [name('OC'), name(layer)]));
    page.drawRectangle({ x, y: 68, width: 50, height: 50, color });
    page.pushOperators(endMarkedContent());
  }
  page.drawRectangle({ x: 255, y: 68, width: 50, height: 50, color: rgb(.14, .60, .3) });
  return pdf.save();
}

export async function imageSourceLimitPdf({ reader = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const width = 10_000;
  const size = 144;
  const image = (height) => context.register(context.flateStream(new Uint8Array(width / 8 * height), {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 1, ColorSpace: 'DeviceGray',
  }));
  const allowed = image(5_000);
  const limited = image(5_001);
  const place = 'q 144 0 0 144 0 0 cm /Artwork Do Q';
  const form = context.register(context.flateStream(place, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, size, size],
    Resources: { XObject: { Artwork: limited } }, Group: { S: 'Transparency', CS: 'DeviceRGB' } }));
  const pages = [[allowed, place], [form, '/Artwork Do'], [limited, '0 0.8 0 rg 0 0 144 144 re f']];
  const layer = reader ? context.register(context.obj({ Type: name('OCG'), Name: PDFString.of('Large artwork') })) : null;
  if (layer) {
    pdf.catalog.set(name('PageMode'), name('UseOC'));
    pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [layer], D: { BaseState: name('ON'), OFF: [layer], Order: [layer] } }));
    pages.splice(2, 0, [form, '/OC /LargeArtwork BDC /Artwork Do EMC']);
  }
  for (const [index, [artwork, operators]] of pages.entries()) {
    const page = pdf.addPage([layer && index === 2 ? size * 4 : size, size]);
    page.node.set(name('Resources'), context.obj({ XObject: { Artwork: artwork },
      ...(layer && index === 2 ? { Properties: { LargeArtwork: layer } } : {}) }));
    page.node.set(name('Contents'), context.register(context.flateStream(operators)));
    if (reader) page.drawText('Selectable page ' + (index + 1), { x: 4, y: 8, size: 8, color: index ? rgb(0, 0, 0) : rgb(1, 1, 1) });
  }
  return pdf.save({ updateFieldAppearances: false });
}
