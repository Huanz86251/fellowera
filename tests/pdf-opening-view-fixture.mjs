import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

const name = PDFName.of;

export async function openingViewFixture({ action = 'direct', layout, panel, count = 8, startPage = 5, layer = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.setTitle('Field brief');
  const pages = Array.from({ length: count }, (_, index) => {
    const page = pdf.addPage([860, 1090]);
    page.drawText(`Field brief · physical page ${index + 1}`, { font, size: 22, x: 104, y: 900 });
    return page;
  });
  const rotated = pages[4];
  if (rotated) {
    rotated.setCropBox(64, 80, 742, 906);
    rotated.setRotation(degrees(90));
    rotated.drawText('Valve detail below the rotated crop', { font, size: 21, x: 270, y: 410 });
  }
  catalog.set(name('ViewerPreferences'), context.register(context.obj({ DisplayDocTitle: false, FitWindow: true, Direction: 'L2R' })));
  if (layout) catalog.set(name('PageLayout'), name(layout));
  if (panel) catalog.set(name('PageMode'), name(panel));
  if (count <= 12) catalog.set(name('PageLabels'), context.obj({ Nums: pages.flatMap((_, index) =>
    [index, { P: PDFHexString.fromText(['Cover', 'Docket', 'A-1', 'A-1', 'Valve-β', 'Closeout'][index] ?? `Note-${index + 1}`) }]) }));
  const chosen = pages[startPage - 1];
  if (action === 'direct') catalog.set(name('OpenAction'), context.obj([chosen.ref, 'XYZ', 249, 400, 1.65]));
  if (action === 'fit') catalog.set(name('OpenAction'), context.obj([chosen.ref, 'Fit']));
  if (action === 'name' || action === 'string') {
    const operand = 'Valve';
    const legacy = context.obj({ D: [pages[1].ref, 'Fit'] });
    const modern = context.obj({ D: [chosen.ref, 'FitR', 180, 270, 610, 725] });
    catalog.set(name('Dests'), context.obj({ [operand]: legacy }));
    catalog.set(name('Names'), context.obj({ Dests: { Names: [PDFString.of(operand), modern] } }));
    catalog.set(name('OpenAction'), context.register(context.obj({ S: 'GoTo', D: action === 'name' ? name(operand) : PDFString.of(operand) })));
  }
  if (action === 'external') catalog.set(name('OpenAction'), context.obj({ S: 'URI', URI: PDFString.of('https://example.com/field-brief') }));
  if (count <= 12) {
    const outlines = context.nextRef();
    const item = context.register(context.obj({ Title: PDFHexString.fromText('Valve bookmark'), Parent: outlines, Dest: [chosen.ref, 'Fit'] }));
    context.assign(outlines, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
    catalog.set(name('Outlines'), outlines);
    const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [99, 865, 330, 945], Border: [0, 0, 0], Dest: [chosen.ref, 'Fit'] }));
    pages[0].node.addAnnot(link);
    const field = pdf.getForm().createTextField('dispatch-id');
    field.setText('00041');
    field.addToPage(pages[0], { x: 105, y: 785, width: 155, height: 35 });
  }
  if (layer) {
    const group = context.register(context.obj({ Type: 'OCG', Name: PDFHexString.fromText('Inspection overlay') }));
    catalog.set(name('OCProperties'), context.obj({ OCGs: [group], D: { Order: [group], ON: [group], BaseState: 'ON' } }));
    const resource = chosen.node.Resources();
    resource.set(name('Properties'), context.obj({ Inspect: group }));
    chosen.node.addContentStream(context.register(context.flateStream('/OC /Inspect BDC\n1 0 0 rg\n100 120 300 250 re f\nEMC\n')));
  }
  if (panel === 'UseAttachments') await pdf.attach('Local handover note.', 'handover.txt', { mimeType: 'text/plain' });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
