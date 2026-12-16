import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { makeExcel } from '../src/spreadsheet/ooxml.js';

export const measurementCsv = 'Series,Time (s),Signal (mV),Lower,Upper\n' +
  'A,0,10,9,11\nA,1,12,10,13\nA,2,,,\nA,3,14,13,16\nA,4,13,12.6,14.1\n' +
  'B,0,8,6,9\nB,1,9,7.5,9.4\nB,3,11,10,12.5\nB,4,14,12,14.5\n';
export const plotMapping = { x: 1, y: 2, series: 0, lower: 3, upper: 4 };

export async function preciseMeasurements() {
  const text = (raw) => ({ type: 's', raw });
  const { blob } = await makeExcel({ sheets: [{ sheetName: '测量', rows: [[text('测量')]], width: 4, layout: {} }] });
  const reader = new ZipReader(new BlobReader(blob));
  const writer = new ZipWriter(new BlobWriter());
  for (const entry of await reader.getEntries()) {
    const replacements = {
      'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="3"/><xf numFmtId="2"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' +
        '<row r="40"><c r="B40" t="inlineStr"><is><t>时间 (s)</t></is></c><c r="C40" t="inlineStr"><is><t>电压 (mV)</t></is></c></row>' +
        '<row r="41"><c r="B41" s="2"><v>1.234567</v></c><c r="C41" s="1"><v>123456.789</v></c></row>' +
        '<row r="42"><c r="B42" s="2"><v>2.234567</v></c><c r="C42" t="e"><v>#N/A</v></c></row>' +
        '<row r="43"><c r="B43" s="2"><v>3.234567</v></c><c r="C43" s="1"><v>123456.133</v></c></row>' +
        '</sheetData></worksheet>',
    };
    await writer.add(entry.filename, new TextReader(replacements[entry.filename] ?? await entry.getData(new TextWriter())));
  }
  await reader.close();
  return new File([await writer.close()], 'precision.xlsx');
}

export const wideMeasurementsCsv = 'Time (s),Control (mV),Low A,High A,Treatment (mV),Low B,High B\n' +
  '0,8,7,9,11,10,13\n1,9,8,10,12,11,13\n2,, , ,13,12.5,15\n4,12,11,13,unrecorded,,\n' +
  '6,14,13,16,15,13,16\n7,14.5,13.5,15.1,15.2,15.1,16\n';

export const logarithmicMeasurementsCsv = 'Time (s),Signal,Lower,Upper\n' +
  '0,0.01,0.006,0.03\n1,0.1,0.08,0.2\n2,0,,\n3,1,-0.3,2\n4,10,4,16\n5,100,65,160\n6,-1,,\n7,1000,900,1100\n';

export const panelMeasurementsCsv = '时间 (s),电压 (mV),Lower V,Upper V,响应比 (ratio),Lower R,Upper R\n' +
  '0,8,7,9,,,\n1,9,8,11,,,\n2,13,12,15,0.48,0.46,0.49\n4,18,16,20,,,\n' +
  '5,,,,0.21,0.18,0.24\n8,,,,0.08,0.07,0.10\n';
export const panelPlotMapping = { x: 0, traces: [
  { y: 1, name: '电压 (mV)', lower: 2, upper: 3 },
  { y: 4, name: '响应比 (ratio)', lower: 5, upper: 6 },
] };

export const categoryColumnCsv = 'Code,Baseline,Change\n001,4,-2\n010,0,\nA-2,,3\n';
