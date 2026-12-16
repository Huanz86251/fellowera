import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { PDFDocument, PDFHexString } from 'pdf-lib';
import { stringCell } from '../src/spreadsheet/cells.js';
import { makeExcel } from '../src/spreadsheet/ooxml.js';
import { exchangeFormPdf } from './pdf-form-data-fixture.mjs';

export async function batchFillTemplatePdf({ distinctChoices = false } = {}) {
  const pdf = await PDFDocument.load(await exchangeFormPdf(), { updateMetadata: false });
  const form = pdf.getForm();
  form.getCheckBox('Needs follow-up').check();
  if (distinctChoices) {
    const field = form.getDropdown('Processing').acroField;
    field.setOptions(field.getOptions().map((option) => option.value.decodeText() === 'Deferred' ?
      { ...option, display: PDFHexString.fromText('稍后处理') } : option));
  }
  return pdf.save();
}

export const northNotes = '现场核对\n第二行已确认';
const referenceCell = (raw) => ({ type: 'n', raw });

async function styleFixtureWorkbook(blob, sheet, styles, cells) {
  const reader = new ZipReader(new BlobReader(blob));
  const writer = new ZipWriter(new BlobWriter(blob.type));
  try {
    for (const entry of await reader.getEntries()) {
      let source = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/styles.xml') {
        const declarations = styles.map(({ id, code }) => `<numFmt numFmtId="${id}" formatCode="${code}"/>`).join('');
        const formats = styles.map(({ id }) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('');
        source = source.replace('<fonts ', `<numFmts count="${styles.length}">${declarations}</numFmts><fonts `)
          .replace('<cellXfs count="5">', `<cellXfs count="${5 + styles.length}">`)
          .replace('</cellXfs>', formats + '</cellXfs>');
      }
      if (entry.filename === `xl/worksheets/sheet${sheet}.xml`) {
        source = source.replace(/(<c r="([A-Z]+\d+)")(?: s="\d+")?/gu, (match, start, address) =>
          cells[address] === undefined ? match : start + ' s="' + (5 + cells[address]) + '"');
      }
      await writer.add(entry.filename, new TextReader(source));
    }
    return new Uint8Array(await (await writer.close()).arrayBuffer());
  } finally { await reader.close(); }
}

export async function batchFillWorkbook() {
  const rows = [
    [stringCell('Dispatch schedule')], [],
    ['Private column', 'Applicant', 'Account.reference', 'Case identifier', 'Needs follow-up', 'Processing', 'Visit notes',
      'Dispatch areas', 'Delivery file', 'Device access code'].map(stringCell),
    [null, stringCell('北区巡检'), referenceCell('81'), stringCell('CHANGE-ONE'), null, stringCell('Deferred'),
      stringCell(northNotes), stringCell('["West","South"]'), stringCell('service'), stringCell('DENIED')],
    [null, stringCell('Service B'), referenceCell('82'), stringCell('CHANGE-TWO'), { type: 'b', raw: '0' },
      stringCell('Standard'), stringCell('Keep paper size'), null, stringCell('service')],
    [null, stringCell('Invalid row'), null, null, null, stringCell('Missing option'), null, null, stringCell('invalid')],
    [null, stringCell('Unselected'), null, null, null, null, null, null, stringCell('unselected')],
  ];
  const { blob } = await makeExcel({ name: 'Dispatch.xlsx', sheets: [
    { sheetName: 'Cover', width: 1, rows: [[stringCell('Use Dispatch')], [stringCell('Synthetic fixture')]] },
    { sheetName: 'Dispatch', width: 10, rows, layout: { header: true } },
  ] });
  return styleFixtureWorkbook(blob, 2, [{ id: 166, code: '000000' }], { C4: 0, C5: 0 });
}

export async function numericBatchWorkbook(values = [
  ['-1234.555', '0.07495', '89'], ['5000.001', '0.15', '90'], ['5000', '1', '91'],
]) {
  const rows = [
    ['Unit amount', 'Discount rate', 'Order reference'].map(stringCell),
    ...values.map((row) => row.map(referenceCell)),
  ];
  const { blob } = await makeExcel({ name: 'Supply orders.xlsx', sheets: [{ sheetName: 'Orders', width: 3, rows, layout: { header: true } }] });
  const styles = Object.fromEntries(values.flatMap((_, index) => ['A', 'B', 'C'].map((column, style) => [column + (index + 2), style])));
  return styleFixtureWorkbook(blob, 1, [{ id: 166, code: '$#,##0.00' }, { id: 167, code: '0.0%' }, { id: 168, code: '000000' }],
    styles);
}

export async function dateTimeBatchWorkbook() {
  const rows = [
    ['Inspection date', 'Inspection time', 'Inspection reference'].map(stringCell),
    [referenceCell('46812'), referenceCell('0.5'), stringCell('000073')],
    [referenceCell('60'), referenceCell('0.5'), stringCell('000074')],
    [referenceCell('46813'), referenceCell(String(86340 / 86400)), stringCell('000075')],
    [referenceCell('46813'), stringCell('27:99'), stringCell('000076')],
    [referenceCell('46813'), referenceCell(String(.5 + .25 / 86400)), stringCell('000077')],
    [referenceCell('46813'), referenceCell('1.125'), stringCell('000078')],
  ];
  const { blob } = await makeExcel({ name: 'Inspection dates.xlsx', sheets: [{ sheetName: 'Schedule', width: 3, rows, layout: { header: true } }] });
  const dates = Object.fromEntries(rows.slice(1).map((_, index) => ['A' + (index + 2), 0]));
  return styleFixtureWorkbook(blob, 1, [{ id: 166, code: 'm/d/yy' }, { id: 167, code: 'hh:mm' }, { id: 168, code: '[h]:mm' }],
    { ...dates, B2: 1, B3: 1, B4: 1, B6: 1, B7: 2 });
}

export async function calculatedBatchWorkbook() {
  const rows = [
    ['Unit amount', 'Units', 'Delivery charge', 'Order total', 'Order reference'].map(stringCell),
    [referenceCell('0.123456789'), referenceCell('12'), referenceCell('2.75'), referenceCell('999'), stringCell('000073')],
    [referenceCell('2000'), referenceCell('20'), referenceCell('1'), referenceCell('999'), stringCell('000074')],
    [referenceCell('100.25'), referenceCell('3'), referenceCell('2.75'), referenceCell('999'), stringCell('000075')],
  ];
  const { blob } = await makeExcel({ name: 'Calculated orders.xlsx', sheets: [{ sheetName: 'Orders', width: 5, rows, layout: { header: true } }] });
  return styleFixtureWorkbook(blob, 1, [{ id: 166, code: '$#,##0.00' }], { A2: 0, A3: 0, A4: 0, C2: 0, C3: 0, C4: 0 });
}
