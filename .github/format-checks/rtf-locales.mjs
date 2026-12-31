// Only synthetic RTF headers enter the normal inspector. A one-page PDF
// stands in for the converter output so this needs no Office download.
import { Buffer } from 'node:buffer';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { PDFDocument } from 'pdf-lib';
import { inspectOffice } from '../../src/app/office/office-input.js';
import { finalizeOfficePdf } from '../../src/app/office/slide-tags.js';

const pdf = await PDFDocument.create();
pdf.addPage();
pdf.setLanguage('en-US');
const input = await pdf.save();
for (const source of await json(stdin)) {
  const { language } = await inspectOffice(new File([source], 'report.rtf'));
  const output = await finalizeOfficePdf(input, undefined, { language: language ?? 'en' });
  console.log(JSON.stringify([language, Buffer.from(output).toString('base64')]));
}
