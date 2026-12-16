import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

export async function layeredPdf() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const text = PDFString.of;
  const object = (data) => context.register(context.obj(data));
  const stream = (data, dict) => context.register(context.flateStream(data, dict));
  const first = pdf.addPage([420, 560]);
  const second = pdf.addPage([540, 390]);
  second.setCropBox(18, 20, 492, 353);
  second.setRotation(degrees(90));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const published = object({ Type: name('OCG'), Name: text('Published details') });
  const hidden = object({ Type: name('OCG'), Name: text('Internal prototype') });
  const screen = object({ Type: name('OCG'), Name: text('Reference notes'), Usage: { View: { ViewState: name('ON') },
    Print: { PrintState: name('OFF') } } });
  const mixed = object({ Type: name('OCMD'), OCGs: [published, hidden], P: name('AllOn') });
  const expression = object({ Type: name('OCMD'), OCGs: [published, hidden], VE: [name('And'), published, [name('Not'), hidden]] });
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [published, hidden, screen], D: { BaseState: name('ON'),
    OFF: [hidden], Order: [published, [text('Drafts'), hidden], screen], AS: [
      { Event: name('View'), Category: [name('View')], OCGs: [screen] },
      { Event: name('Print'), Category: [name('Print')], OCGs: [screen] },
    ] }, Configs: [{ Name: text('Layer review'), BaseState: name('ON') }] }));

  const image = (rgb) => stream(Uint8Array.from(rgb), { Type: name('XObject'), Subtype: name('Image'),
    Width: 2, Height: 2, BitsPerComponent: 8, ColorSpace: name('DeviceRGB') });
  const secretImage = image([233, 19, 37, 222, 21, 42, 190, 28, 66, 168, 39, 91]);
  const publicImage = image([61, 122, 90, 94, 129, 122, 32, 84, 126, 151, 162, 168]);
  const box = { Type: name('XObject'), Subtype: name('Form'), BBox: [0, 0, 310, 45] };
  const secretForm = stream('BT /ProofFont 14 Tf 3 14 Td (HIDDEN-OBJECT-FORM-618) Tj ET',
    { ...box, OC: hidden, Resources: context.obj({ Font: { ProofFont: font.ref } }) });
  const publicForm = stream('/OC /Keep BDC BT /ProofFont 14 Tf 3 26 Td (Published nested form) Tj ET EMC\n' +
    '/OC /Mixed BDC BT /ProofFont 14 Tf 3 8 Td (HIDDEN-MEMBERSHIP-FORM-732) Tj ET EMC',
  { ...box, Resources: context.obj({ Font: { ProofFont: font.ref }, Properties: { Keep: expression, Mixed: mixed } }) });

  first.node.setFontDictionary(name('ProofFont'), font.ref);
  first.node.Resources().set(name('Properties'), context.obj({ Public: published, Draft: hidden, Screen: screen }));
  for (const [key, ref] of Object.entries({ PublicImage: publicImage, DraftImage: secretImage, PublicForm: publicForm, DraftForm: secretForm })) {
    first.node.setXObject(name(key), ref);
  }
  second.node.setXObject(name('UnusedDraftAlias'), secretImage);
  first.node.addContentStream(stream([
    'BT /ProofFont 23 Tf 35 506 Td (Layer delivery sheet) Tj ET',
    '/OC /Public BDC',
    'BT /ProofFont 13 Tf 36 472 Td (Public vector and selectable text) Tj ET',
    '0.12 0.4 0.28 rg 36 441 85 8 re f',
    'q 44 0 0 38 36 380 cm /PublicImage Do Q',
    'q 1 0 0 1 36 332 cm /PublicForm Do Q',
    'EMC',
    '/OC /Draft BDC',
    '% INTERNAL-HIDDEN-COMMENT-914',
    'BT /ProofFont 14 Tf 36 269 Td (PRIVATE-LAYER-VECTOR-921) Tj ET',
    '0.9 0.1 0.2 rg 19 67 47 83 re f',
    'q 90 0 0 48 215 340 cm /DraftImage Do Q',
    'q 50 0 0 32 244 395 cm /PublicImage Do Q',
    'q 45 0 0 28 237 341 cm BI /W 8 /H 1 /BPC 8 /CS /G ID  EI DATA EI Q',
    'EMC',
    'q 1 0 0 1 37 241 cm /DraftForm Do Q',
    'BT /ProofFont 13 Tf 36 196 Td (Front) Tj /OC /Draft BDC (SECRET-ADVANCE-206) Tj EMC (Back) Tj ET',
    '/OC /Screen BDC BT /ProofFont 12 Tf 36 133 Td (On-screen reference) Tj ET EMC',
  ].join('\n')));

  const field = pdf.getForm().createTextField('Reference number');
  field.setText('FORM-VISIBLE-47');
  field.addToPage(first, { x: 37, y: 81, width: 176, height: 22, font });
  first.node.addAnnot(object({ Type: name('Annot'), Subtype: name('Text'), OC: hidden, Rect: [251, 430, 268, 448],
    Contents: text('HIDDEN-ANNOTATION-514') }));
  first.node.addAnnot(object({ Type: name('Annot'), Subtype: name('Link'), OC: published, Rect: [33, 454, 268, 479],
    Border: [0, 0, 0], A: { S: name('URI'), URI: text('https://example.org/layer-release') } }));
  second.drawText('Rotated public continuation', { x: 50, y: 302, size: 20, font });
  const outline = object({ Type: name('Outlines') });
  const chapter = object({ Title: text('Continuation'), Parent: outline, Dest: [second.ref, name('Fit')] });
  const tree = context.lookup(outline, PDFDict);
  tree.set(name('First'), chapter);
  tree.set(name('Last'), chapter);
  tree.set(name('Count'), context.obj(1));
  pdf.catalog.set(name('Outlines'), outline);
  return pdf.save({ updateFieldAppearances: false });
}
