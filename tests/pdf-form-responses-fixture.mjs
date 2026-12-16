import { PDFDocument } from 'pdf-lib';
import { exchangeFormPdf } from './pdf-form-data-fixture.mjs';

export async function formResponsePair() {
  const original = await exchangeFormPdf();
  const first = await PDFDocument.load(original, { updateMetadata: false });
  const a = first.getForm();
  a.getTextField('Applicant').setText('=1+1');
  a.getTextField('Account.reference').setText('000081');
  a.getCheckBox('Needs follow-up').check();
  a.getOptionList('Dispatch areas').select(['South', 'West']);
  const hidden = a.createTextField('Alternate note');
  hidden.setText('WITHHELD-NOTE');
  hidden.disableExporting();
  hidden.addToPage(first.getPage(1), { x: 35, y: 186, width: 205, height: 24 });

  const second = await PDFDocument.load(original, { updateMetadata: false });
  const b = second.getForm();
  b.getTextField('Applicant').setText('Service team');
  b.getTextField('Account.reference').setText('000082');
  b.getCheckBox('Needs follow-up').uncheck();
  b.removeField(b.getTextField('Visit notes'));
  const offered = b.createTextField('Alternate note');
  offered.setText('Shared note');
  offered.addToPage(second.getPage(1), { x: 35, y: 186, width: 205, height: 24 });

  return [await first.save(), await second.save()];
}
