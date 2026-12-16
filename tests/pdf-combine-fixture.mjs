import { PDFDocument, PDFHexString, PDFName, PDFString, degrees } from 'pdf-lib';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;

export async function combineFixture(label, { pageCount = 3 } = {}) {
  const appendix = label === 'Appendix';
  const pdf = await PDFDocument.load(await taggedPagesPdf(label, {
    language: appendix ? 'fr' : 'en', pageCount, interactive: false,
  }), { updateMetadata: false });
  const { context, catalog } = pdf;
  const pages = pdf.getPages();
  const [first, middle] = pages, last = pages.at(-1);
  if (appendix) {
    last.setCropBox(7, 9, 330, 458);
    last.setRotation(degrees(90));
  }
  const field = pdf.getForm().createTextField('Record ID');
  field.setText(appendix ? '00073' : '00041');
  field.addToPage(first, { x: 32, y: 350, width: 104, height: 28 });
  catalog.set(name('PageLabels'), context.obj({ Nums: [0, { S: 'D', P: PDFHexString.fromText(appendix ? '附件-' : 'A-') }] }));

  const legacy = context.obj([first.ref, 'XYZ', 52, 390, 1.25]);
  const modern = context.obj([last.ref, 'FitR', 22, 120, 255, 442]);
  catalog.set(name('Dests'), context.obj({ Section: legacy }));
  catalog.set(name('Names'), context.obj({ Dests: { Names: [PDFString.of('Section'), modern] } }));
  catalog.set(name('OpenAction'), context.obj({ S: 'GoTo', D: name('Section') }));

  const link = (page, description, target, y) => page.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [32, y, 143, y + 16], Border: [0, 0, 0],
    Contents: PDFString.of(description), A: { S: 'GoTo', D: target },
  })));
  link(last, 'Link to the cover', name('Section'), 300);
  link(first, 'Link to the last page', PDFString.of('Section'), 275);
  link(last, 'Link to excluded page', [middle.ref, 'Fit'], 245);

  const root = context.nextRef();
  const leading = context.nextRef(), trailing = context.nextRef();
  context.assign(leading, context.obj({ Title: PDFHexString.fromText(label + ' cover'), Parent: root,
    Next: trailing, F: 2, C: [0.2, 0.55, 0.3], Dest: name('Section') }));
  context.assign(trailing, context.obj({ Title: PDFHexString.fromText(label + ' last page'), Parent: root,
    Prev: leading, Dest: PDFString.of('Section') }));
  context.assign(root, context.obj({ Type: 'Outlines', First: leading, Last: trailing, Count: 2 }));
  catalog.set(name('Outlines'), root);
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
