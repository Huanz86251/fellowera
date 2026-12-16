import { PDFDocument } from 'pdf-lib';
import { fillableWorkOrderPdf } from './pdf-fixture.mjs';

export const siteNotes = '现场记录\n入口编号 000071';

export async function exchangeFormPdf() {
  const pdf = await PDFDocument.load(await fillableWorkOrderPdf(), { updateMetadata: false });
  const fields = pdf.getForm();
  const page = pdf.getPage(1);
  const account = fields.createTextField('Account.reference');
  account.setText('000014');
  account.addToPage(page, { x: 35, y: 364, width: 210, height: 25 });
  const restricted = fields.createTextField('Do not export');
  restricted.setText('LOCAL-ONLY-018');
  restricted.disableExporting();
  restricted.addToPage(page, { x: 35, y: 306, width: 210, height: 25 });
  const password = fields.createTextField('Device access code');
  password.setText('DEVICE-TEST');
  password.enablePassword();
  password.addToPage(page, { x: 35, y: 247, width: 210, height: 25 });
  return pdf.save();
}

export const sampleFormXfdf = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><fields>' +
  '<field name="Applicant"><value>北区服务组</value></field>' +
  '<field name="Account"><field name="reference"><value>000071</value></field></field>' +
  '<field name="Needs follow-up"><value>Yes</value></field>' +
  '<field name="Site access"><value>Escorted</value></field>' +
  '<field name="Dispatch areas"><value>West</value><value>South</value></field>' +
  '<field name="Visit notes"><value>' + siteNotes + '</value></field>' +
  '<field name="Custom code"><value/></field>' +
  '<field name="Case identifier"><value>DO-NOT-WRITE</value></field>' +
  '<field name="Processing"><value>Unknown option</value></field>' +
  '<field name="Missing field"><value>ignore</value></field>' +
  '</fields></xfdf>';
