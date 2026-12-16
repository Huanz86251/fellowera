import { concatTransformationMatrix, drawObject, PDFDocument, PDFHexString, PDFName, PDFString, popGraphicsState,
  pushGraphicsState } from 'pdf-lib';
import { bookmarkedPdf } from './pdf-fixture.mjs';

const name = PDFName.of;

export async function linkedChaptersPdf() {
  const pdf = await PDFDocument.load(await bookmarkedPdf());
  const { context } = pdf, pages = pdf.getPages();
  pdf.catalog.set(name('Dests'), context.register(context.obj({ 'project-checks': [pages[0].ref, name('Fit')] })));
  const outlineRef = pdf.catalog.get(name('Outlines'));
  const outline = context.lookup(outlineRef);
  const last = outline.get(name('Last'));
  const legacy = context.register(context.obj({ Title: PDFString.of('Legacy checks'), Parent: outlineRef, Prev: last, Dest: name('project-checks') }));
  context.lookup(last).set(name('Next'), legacy);
  outline.set(name('Last'), legacy);
  outline.set(name('Count'), context.obj(outline.lookup(name('Count')).asNumber() + 1));
  const entries = [
    ['Retained direct link', { Dest: [pages[0].ref, name('FitH'), 410] }],
    ['Omitted direct page', { Dest: [pages[7].ref, name('Fit')] }],
    ['Retained named link', { Dest: PDFString.of('project-checks') }],
    ['Retained named action', { A: { S: 'GoTo', D: PDFString.of('project-checks') } }],
    ['Retained legacy named link', { Dest: name('project-checks') }],
    ['Safe external link', { A: { S: 'URI', URI: PDFString.of('https://example.com/guide') } }],
    ['Same-page details', { Dest: [pages[4].ref, name('FitV'), 70] }],
  ];
  entries.forEach(([label, target], index) => {
    const y = 260 - index * 22;
    pages[4].node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [50, y, 220, y + 17],
      Border: [0, 0, 0], Contents: PDFString.of(label), ...target,
    })));
  });
  const form = pdf.getForm();
  const field = form.createTextField('Customer number');
  field.addToPage(pages[1], { x: 40, y: 150, width: 180, height: 24 });
  field.setText('REF-000034');
  const excluded = form.createTextField('Omitted record');
  excluded.addToPage(pages[7], { x: 40, y: 150, width: 180, height: 24 });
  excluded.setText('OMITTED-UNSELECTED');
  return pdf.save();
}

export async function splitChaptersPdf() {
  const pdf = await PDFDocument.load(await linkedChaptersPdf());
  const { context } = pdf, pages = pdf.getPages();
  pdf.catalog.set(name('Dests'), context.obj({ 'project-checks': [pages[4].ref, name('Fit')] }));
  const root = context.nextRef(), nested = context.nextRef();
  const titles = ['Review: 北区', 'Website', 'Review: 北区', 'Duplicate start'];
  const destinations = [{ Dest: name('project-checks') }, { A: { S: 'URI', URI: PDFString.of('https://example.com/guide') } },
    { Dest: PDFString.of('project-checks') }, { Dest: [pages[4].ref, name('FitH'), 250] }];
  const refs = titles.map(() => context.nextRef());
  for (const [index, ref] of refs.entries()) {
    context.assign(ref, context.obj({ Title: PDFHexString.fromText(titles[index]), Parent: root, ...destinations[index],
      ...(index > 0 && { Prev: refs[index - 1] }), ...(index < refs.length - 1 && { Next: refs[index + 1] }),
      ...(index === 0 && { First: nested, Last: nested, Count: 1 }) }));
  }
  context.assign(nested, context.obj({ Title: PDFString.of('Detailed checks'), Parent: refs[0], Dest: [pages[6].ref, name('Fit')] }));
  context.assign(root, context.obj({ Type: 'Outlines', First: refs[0], Last: refs.at(-1), Count: refs.length + 1 }));
  pdf.catalog.set(name('Outlines'), root);
  return pdf.save();
}

export async function sizedPagesPdf() {
  const pdf = await PDFDocument.create();
  let seed = 0x1621897b;
  for (const [index, side] of [0, 60, 120, 58].entries()) {
    const page = pdf.addPage([420, 400]);
    page.drawText(`Split size sample ${index + 1}`, { x: 24, y: 364, size: 18 });
    if (!side) continue;
    const pixels = new Uint8Array(side * side * 3);
    for (let offset = 0; offset < pixels.length; offset++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      pixels[offset] = seed;
    }
    const image = pdf.context.register(pdf.context.stream(pixels, {
      Type: 'XObject', Subtype: 'Image', Width: side, Height: side, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    }));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(240, 0, 0, 240, 24, 60),
      drawObject(page.node.newXObject('SizeSample', image)), popGraphicsState());
  }
  return pdf.save();
}
