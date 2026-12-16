import { PDFBool, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';

const name = PDFName.of;
const created = new Date('2026-01-01T00:00:00Z');
const richValue = '<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" ' +
  'xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:APIVersion="Acrobat:11.0.0" ' +
  'xfa:spec="2.0.2" style="font: Helvetica 12pt"><p><span style="font-weight:bold;color:#24456f">' +
  'Valve released 042</span></p></body>';

export async function staleFormAppearancePdf({ pending = true, alignment = 'document' } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle('Service form appearance proof');
  pdf.setCreationDate(created);
  pdf.setModificationDate(created);
  const { context } = pdf;
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const form = pdf.getForm();
  const acro = form.acroForm.dict;
  acro.set(name('NeedAppearances'), pending ? PDFBool.True : PDFBool.False);
  acro.set(name('Q'), context.obj(2));
  acro.set(name('DA'), PDFString.of('/Helvetica 12 Tf 0 g'));
  acro.set(name('DR'), context.obj({ Font: { Helvetica: sans.ref, 'Helvetica-Bold': bold.ref } }));

  const first = pdf.addPage([360, 280]);
  first.drawText('Dispatch code', { x: 34, y: 229, size: 18, font: sans });
  const code = form.createTextField('Dispatch code');
  const placement = { x: 34, y: 158, width: 236, height: 32, borderWidth: 0 };
  code.setText(pending ? 'PENDING-014' : 'APPROVED-042');
  code.addToPage(first, { ...placement, font: sans });
  code.setFontSize(12);
  code.setAlignment(alignment === 'field' ? 0 : alignment === 'parent' ? 1 : 2);

  const second = pdf.addPage([360, 280]);
  second.drawText('Inspection note', { x: 34, y: 229, size: 18, font: sans });
  const inspection = form.createTextField('Inspection note');
  inspection.setText(pending ? 'Draft valve hold' : 'Valve released 042');
  inspection.addToPage(second, { ...placement, font: bold, textColor: rgb(.14, .27, .44) });
  inspection.setFontSize(12);
  inspection.setAlignment(0);

  const retained = form.createTextField('Retained ID');
  retained.setText('00073');
  retained.addToPage(first, { x: 34, y: 78, width: 100, height: 21, borderWidth: 0, font: sans });
  retained.setFontSize(12);
  retained.setAlignment(0);
  code.updateAppearances(sans);
  inspection.updateAppearances(bold);
  retained.updateAppearances(sans);

  code.acroField.dict.set(name('V'), PDFHexString.fromText('APPROVED-042'));
  if (alignment !== 'field') code.acroField.dict.delete(name('Q'));
  if (alignment === 'parent') {
    const parent = context.register(context.obj({ T: PDFString.of('Group'), Q: 1, Kids: [code.ref] }));
    code.acroField.dict.set(name('Parent'), parent);
    const roots = form.acroForm.Fields();
    roots.set(roots.indexOf(code.ref), parent);
  }
  inspection.enableRichFormatting();
  inspection.acroField.dict.set(name('V'), PDFHexString.fromText('Valve released 042'));
  inspection.acroField.dict.set(name('DS'), PDFString.of('font: Helvetica 12pt'));
  inspection.acroField.dict.set(name('RV'), PDFHexString.fromText(richValue));

  first.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [30, 32, 150, 50], F: 4, Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.invalid/form-audit') },
  })));
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
