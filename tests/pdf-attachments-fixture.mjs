import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

const name = PDFName.of;
const string = PDFHexString.fromText;
const encoder = new TextEncoder();
export const attachmentText = {
  gauge: 'Synthetic gauge records\nSample reading 12.7\n',
  workbook: 'Valve,Reading\nA,14.2\nB,18.5\n',
  pin: 'North panel inspection complete.\n',
  firstPagePin: 'South panel inspection complete.\n',
  otherPin: 'North station shift closeout.\n',
  associated: '关联文件。Check the second inspection.\n',
  literal: 'Reference copy with a location in its filename.\n',
};

export async function attachmentFixture({ nested = false, duplicateName, literalName } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: !nested });
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([500, 640]);
  const second = pdf.addPage([500, 640]);
  first.drawText('Daily station log', { x: 64, y: 565, font, size: 22 });
  first.drawText('Supply station pressure', { x: 85, y: 386, font, size: 13 });
  second.setCropBox(39, 75, 407, 501);
  second.setRotation(degrees(90));
  second.drawText('North station inspection', { x: 105, y: 505, font, size: 23 });
  second.drawText('Keep the original plan and report', { x: 130, y: 331, font, size: 14 });
  const field = pdf.getForm().createTextField('Retained ID');
  field.setText('G-007');
  field.addToPage(first, { x: 90, y: 180, width: 150, height: 24, font });

  function spec(filename, description, content, mime, relationship) {
    const bytes = encoder.encode(content);
    const stream = context.register(context.flateStream(bytes, { Type: 'EmbeddedFile', Subtype: name(mime), Params: { Size: bytes.length } }));
    return context.register(context.obj({ Type: 'Filespec', F: string(filename), UF: string(filename),
      Desc: string(description), EF: { F: stream, UF: stream }, ...(relationship && { AFRelationship: relationship }) }));
  }
  const gauge = spec(duplicateName ?? '仪表读数.txt', 'Instrument checks for the report', attachmentText.gauge, 'text/plain', 'Data');
  const workbook = spec('台账.csv', 'Pressure table', attachmentText.workbook, 'text/csv');
  const pin = spec(duplicateName ?? '现场备注.txt', 'North panel log', attachmentText.pin, 'text/plain', nested ? 'Supplement' : undefined);
  const associated = spec(duplicateName ?? '核对说明.txt', 'Supplemental inspection', attachmentText.associated, 'text/plain', 'Supplement');
  const entries = [[string('gauge-records'), gauge]];
  if (literalName) entries.push([string('literal-filename'), spec(literalName, 'Reference copy', attachmentText.literal, 'text/plain')]);
  entries.push([string('table-readings'), workbook]);
  const catalog = context.obj({ EmbeddedFiles: { Names: entries.flat() } });
  if (nested) {
    const leaves = entries.map(([key, spec]) => context.register(context.obj({ Names: [key, spec], Limits: [key, key] })));
    catalog.set(name('EmbeddedFiles'), context.register(context.obj({ Kids: leaves })));
    catalog.set(name('Dests'), context.register(context.obj({ Names: [string('north-station'), [second.ref, 'Fit']] })));
    pdf.catalog.set(name('Version'), name('2.0'));
    first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [64, 360, 190, 379],
      P: first.ref, Border: [0, 0, 0], Dest: string('north-station') })));
  }
  pdf.catalog.set(name('Names'), catalog);
  pdf.catalog.set(name('AF'), context.obj([gauge, associated]));
  second.node.set(name('AF'), context.obj(nested ? [associated, pin] : [associated]));
  function addPin(page, filespec, id, rect) {
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'FileAttachment', Rect: rect,
      P: page.ref, FS: filespec, NM: PDFString.of(id), F: 4, Name: 'Paperclip', Contents: string('Pinned inspection note') })));
  }
  addPin(second, pin, 'inspection-pin', [150, 232, 170, 252]);
  if (duplicateName) {
    addPin(first, spec(duplicateName, 'South panel log', attachmentText.firstPagePin, 'text/plain'),
      'first-page-pin', [180, 232, 200, 252]);
    addPin(second, spec(duplicateName, 'Shift closeout', attachmentText.otherPin, 'text/plain'),
      'second-inspection-pin', [180, 232, 200, 252]);
  }
  second.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [125, 275, 260, 295],
    P: second.ref, Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.invalid/station-manual') } })));
  return pdf.save({ useObjectStreams: false });
}
