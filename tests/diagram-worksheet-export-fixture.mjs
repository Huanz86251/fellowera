import { read, utils, write } from 'xlsx';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';

export const worksheetTitle = '审批明细';
export const worksheetLongMemo = '逐项复核付款凭证。 Keep the original approval history. '.repeat(13) + '最后核验签收记录。';
export const worksheetDeliveryRows = [
  ['编号', '审批内容', '区域'],
  ['000017', '核对员工六月差旅报销原始凭证，然后送交财务负责人进行复核。', '深圳'],
  ['000018', 'Vérifier le montant, la devise, la date et la pièce justificative originale.', 'Paris'],
  ['000019', '正文 <literal> & facture\n\n第二行  保留空格', '=1+2'],
  ['000020', worksheetLongMemo, '0007'],
  ['000021', 'Check '.repeat(85) + 'A👩🏽‍🔬 sign-off', ''],
];

export function worksheetDeliveryFile() {
  const rows = Array.from({ length: 17 }, () => []);
  rows[0] = ['The supporting worksheet starts at B18.'];
  for (const values of worksheetDeliveryRows) rows.push([null, ...values]);
  const sheet = utils.aoa_to_sheet(rows);
  sheet.B19 = { t: 'n', v: 17, z: '000000' };
  sheet.D22 = { t: 'n', f: 'SUM(3,4)', v: 7, z: '0000' };
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, worksheetTitle);
  return write(workbook, { bookType: 'xlsx', type: 'buffer', bookSST: true });
}

export const worksheetSlideRows = Array.from({ length: 92 }, (_, row) => Array.from({ length: 32 }, (_, column) => {
  if (!row) return column ? `Expense field ${column}` : '审批编号';
  if (!column) return String(row).padStart(6, '0');
  if (row === 91 && column === 31) return worksheetLongMemo + '\n\n末行  保留空格';
  if (row === 91 && column === 29) return '0007';
  if (row === 91 && column === 30) return '';
  if (row === 1 && column === 1) return '=1+2';
  return `R${row}-F${column}`;
}));

export function worksheetSlidesFile() {
  const sheet = utils.aoa_to_sheet([['OUTSIDE-ABOVE'], ...worksheetSlideRows.map((row) => ['OUTSIDE-LEFT', ...row]), ['OUTSIDE-BELOW']]);
  sheet.B3 = { t: 'n', v: 1, z: '000000' };
  sheet.AE93 = { t: 'n', f: 'SUM(3,4)', v: 7, z: '0000' };
  sheet['!ref'] = 'A1:AH94';
  sheet.AH2 = { t: 's', v: 'OUTSIDE-RIGHT' };
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, worksheetTitle);
  return write(workbook, { bookType: 'xlsx', type: 'buffer', bookSST: true });
}

export const printWorksheetTitle = "Data, O'Brien";
export const savedPrintAreas = ['F9:Q44', 'V63:AG93'];
export const worksheetMergeTitle = '审批与复核 / Révision';
export const worksheetFormatTitle = '付款批准 / Approbation';

export async function worksheetConditionalFile() {
  const sheet = utils.aoa_to_sheet([
    ['票据', '金额', '状态', '优先级', '审批'],
    ['APP-001', 199, '通过', 15, '通过'],
    ['APP-002', 650, '待复核', 48, '暂停'],
    ['APP-003', 1018, '通过', 83, '通过'],
    ['APP-004', -80, '退款', 100, '退款'],
    [], [null, null, null, 1], [null, null, null, 3], [null, null, null, 'Ignored'],
    [], [null, null, null, 9], [null, null, null, 11], [], [null, null, null, 2], [null, null, null, 2],
  ]);
  sheet.B3.f = '500+150';
  for (const row of [2, 3, 4, 5]) sheet['B' + row].z = '#,##0.00';
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Approval cues');
  book.Workbook = { Names: [{ Sheet: 0, Name: '_xlnm.Print_Area', Ref: "'Approval cues'!$A$1:$D$5" }] };
  const source = new ZipReader(new BlobReader(new Blob([write(book, { bookType: 'xlsx', type: 'buffer', bookSST: true })])));
  try {
    const output = new ZipWriter(new BlobWriter());
    for (const entry of await source.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/styles.xml') xml = xml.replace(/<tableStyles|<\/styleSheet>/u, (next) => [
        '<dxfs count="5">',
        '<dxf><font><b/><color rgb="FF673522"/></font><fill><patternFill><bgColor rgb="FFFCE8A6"/></patternFill></fill></dxf>',
        '<dxf><font><color rgb="FFFFFFFF"/></font><fill><patternFill><bgColor rgb="FFE34967"/></patternFill></fill></dxf>',
        '<dxf><font><color rgb="FFFFFFFF"/></font><fill><patternFill><bgColor rgb="FF6244AB"/></patternFill></fill></dxf>',
        '<dxf><border><bottom style="dashed"><color rgb="FF00687F"/></bottom></border></dxf>',
        '<dxf><fill><patternFill><bgColor rgb="FFFCE8A6"/></patternFill></fill></dxf>',
        '</dxfs>', next,
      ].join(''));
      if (entry.filename === 'xl/worksheets/sheet1.xml') xml = xml.replace('</sheetData>', [
        '</sheetData><conditionalFormatting sqref="B2:B5">',
        '<cfRule type="cellIs" dxfId="4" priority="1" operator="greaterThan" stopIfTrue="1"><formula>1000</formula></cfRule>',
        '<cfRule type="cellIs" dxfId="1" priority="3" operator="lessThan"><formula>0</formula></cfRule>',
        '<cfRule type="cellIs" dxfId="0" priority="2" operator="greaterThan"><formula>500</formula></cfRule>',
        '<cfRule type="expression" dxfId="3" priority="4"><formula>MOD(B2,2)=0</formula></cfRule>',
        '</conditionalFormatting><conditionalFormatting sqref="C2:C5">',
        '<cfRule type="expression" dxfId="2" priority="5"><formula>AND($E2="暂停",LEN(C2)&gt;0)</formula></cfRule>',
        '</conditionalFormatting><conditionalFormatting sqref="D2:D5"><cfRule type="colorScale" priority="6"><colorScale>',
        '<cfvo type="min"/><cfvo type="max"/><color rgb="FFE6F5F1"/><color rgb="FF117567"/>',
        '</colorScale></cfRule></conditionalFormatting>',
        '<conditionalFormatting sqref="D7:D12"><cfRule type="colorScale" priority="7"><colorScale>',
        '<cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/>',
        '<color rgb="FF000000"/><color rgb="FFFF8000"/><color rgb="FFFFFFFF"/>',
        '</colorScale></cfRule></conditionalFormatting>',
        '<conditionalFormatting sqref="D14:D15"><cfRule type="colorScale" priority="8"><colorScale>',
        '<cfvo type="min"/><cfvo type="max"/><color rgb="FF465208"/><color rgb="FF11DA07"/>',
        '</colorScale></cfRule></conditionalFormatting>',
        '<conditionalFormatting sqref="E2:E5"><cfRule type="expression" priority="9" dxfId="4"><formula>OtherSheet!A2&gt;0</formula></cfRule></conditionalFormatting>',
      ].join(''));
      await output.add(entry.filename, new TextReader(xml));
    }
    return Buffer.from(await (await output.close()).arrayBuffer());
  } finally { await source.close(); }
}

export async function worksheetRankedFile(bookType = 'xlsx') {
  const sheet = utils.aoa_to_sheet([
    ['Ticket', 'Top two', 'Bottom quarter', 'At least average', 'One deviation', 'Lower boundary', 'Decimals',
      'Near average', 'Tiny percentage', 'Missing cache'],
    ['EX-001', 100, 100, 0, 0, 0, .1, 1 - 4e-15, 14, 4],
    ['EX-002', 90, 90, 3, 0, 0, .2, 1, 12, 0],
    ['EX-003', 90, 90, 6, 1, 2, .3, 1 + 4e-15, 17, 3],
    ['EX-004', 999, 75, 9, 7, 2],
    ['EX-005', 999, 50, 12, 8],
    ['EX-006', 999, 25],
    ['EX-007', 20, 20],
    ['EX-008', 1, 1],
    ['EX-009', 0, 0],
    ['Pending', 'Pending', true],
    ['Unavailable', '', ''],
  ]);
  sheet.C12 = { t: 'e', v: 42 };
  sheet.B4.f = 'SUM(45,45)';
  sheet['!rows'] = [null, { hidden: true }];
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Ranking');
  book.Workbook = { Names: [{ Sheet: 0, Name: '_xlnm.Print_Area', Ref: 'Ranking!$A$1:$E$12' }] };
  const source = new ZipReader(new BlobReader(new Blob([write(book, { bookType, type: 'buffer', bookSST: true })])));
  const fill = (color) => '<dxf><fill><patternFill><bgColor rgb="FF' + color + '"/></patternFill></fill></dxf>';
  try {
    const output = new ZipWriter(new BlobWriter());
    for (const entry of await source.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/styles.xml') xml = xml.replace(/<tableStyles|<\/styleSheet>/u, (next) =>
        '<dxfs count="5">' + ['DEC0FF', 'FFE6AA', 'BDEBD4', 'A8DCED'].map(fill).join('') +
        '<dxf><font><i/><color rgb="FF70342A"/></font></dxf></dxfs>' + next);
      if (entry.filename === 'xl/worksheets/sheet1.xml') xml = xml.replace(/<c r="J3"[^>]*>[\s\S]*?<\/c>/u,
        '<c r="J3"><f>8+5</f></c>').replace('</sheetData>', [
        '</sheetData><conditionalFormatting sqref="B2:B4 B8:B11">',
        '<cfRule type="top10" dxfId="0" priority="1" rank="2"/></conditionalFormatting>',
        '<conditionalFormatting sqref="C2:C12"><cfRule type="top10" dxfId="1" priority="2" rank="25" percent="1" bottom="1"/></conditionalFormatting>',
        '<conditionalFormatting sqref="D2:D6"><cfRule type="aboveAverage" dxfId="2" priority="3" stopIfTrue="1" equalAverage="1"/>',
        '<cfRule type="expression" dxfId="4" priority="4"><formula>TRUE</formula></cfRule></conditionalFormatting>',
        '<conditionalFormatting sqref="E2:E6"><cfRule type="aboveAverage" dxfId="3" priority="5" stdDev="1"/></conditionalFormatting>',
        '<conditionalFormatting sqref="F2:F5"><cfRule type="aboveAverage" dxfId="3" priority="6" aboveAverage="0" stdDev="1"/></conditionalFormatting>',
        '<conditionalFormatting sqref="G2:G4"><cfRule type="aboveAverage" dxfId="2" priority="7"/></conditionalFormatting>',
        '<conditionalFormatting sqref="H2:H4"><cfRule type="aboveAverage" dxfId="2" priority="8"/></conditionalFormatting>',
        '<conditionalFormatting sqref="I2:I4"><cfRule type="top10" dxfId="0" priority="9" rank="0" percent="1"/>',
        '<cfRule type="aboveAverage" dxfId="4" priority="10" aboveAverage="0" equalAverage="1"/></conditionalFormatting>',
        '<conditionalFormatting sqref="J2:J4"><cfRule type="top10" dxfId="0" priority="11" rank="1" stopIfTrue="1"/>',
        '<cfRule type="expression" dxfId="4" priority="12"><formula>TRUE</formula></cfRule></conditionalFormatting>',
      ].join(''));
      await output.add(entry.filename, new TextReader(xml));
    }
    return Buffer.from(await (await output.close()).arrayBuffer());
  } finally { await source.close(); }
}

export async function worksheetDataBarFile() {
  const sheet = utils.aoa_to_sheet([
    ['Ticket', 'Variance', 'Amount', 'Legacy gradient', 100],
    ['EXP-01', -40, 20, -100, 20],
    ['EXP-02', -10, 40, -60, 40],
    ['EXP-03', 0, 60, -40, 60],
    ['EXP-04', 25, 100, -20, 100],
    ['EXP-05', 100, null, 0, 75],
    ['EXP-06', 'Unavailable', 'Unavailable'],
  ]);
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Variance');
  book.Workbook = { Names: [{ Sheet: 0, Name: '_xlnm.Print_Area', Ref: 'Variance!$A$1:$C$7' }] };
  const source = new ZipReader(new BlobReader(new Blob([write(book, { bookType: 'xlsx', type: 'buffer', bookSST: true })])));
  const modern = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
  const excel = 'http://schemas.microsoft.com/office/excel/2006/main';
  const variance = '{326223FD-A392-4D6C-B3C7-799BA6568C7E}';
  const amount = '{D2EA88B1-3688-4662-AA71-46BF6CB2D33F}';
  const savedLink = (id) => '<extLst><ext uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}"><x14:id xmlns:x14="' + modern + '">' +
    id + '</x14:id></ext></extLst>';
  const bounds = '<cfvo type="min"/><cfvo type="max"/>';
  const modernBounds = '<x14:cfvo type="min"/><x14:cfvo type="max"/>';
  try {
    const output = new ZipWriter(new BlobWriter());
    for (const entry of await source.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/worksheets/sheet1.xml') {
        const view = '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>';
        xml = xml.includes('<sheetViews>') ? xml.replace(/<sheetViews>.*?<\/sheetViews>/su, view) : xml.replace('<sheetData>', view + '<sheetData>');
        xml = xml.replace('</sheetData>', [
          '</sheetData><conditionalFormatting sqref="B2:B7"><cfRule type="dataBar" priority="1"><dataBar>',
          bounds, '<color rgb="FF117567"/></dataBar>', savedLink(variance), '</cfRule></conditionalFormatting>',
          '<conditionalFormatting sqref="C2:C7"><cfRule type="dataBar" priority="2"><dataBar showValue="0">',
          bounds, '<color rgb="FF6244AB"/></dataBar>', savedLink(amount), '</cfRule></conditionalFormatting>',
          '<conditionalFormatting sqref="D2:D6"><cfRule type="dataBar" priority="3"><dataBar>',
          bounds, '<color rgb="FFAA7D11"/></dataBar></cfRule></conditionalFormatting>',
        ].join('')).replace('</worksheet>', [
          '<extLst><ext uri="{78C0D931-6437-407D-A8EE-F0AAD7539E65}"><x14:conditionalFormattings xmlns:x14="', modern, '" xmlns:xm="', excel, '">',
          '<x14:conditionalFormatting><x14:cfRule type="dataBar" id="', variance, '">',
          '<x14:dataBar minLength="0" maxLength="100" gradient="0" direction="leftToRight">',
          modernBounds, '<x14:negativeFillColor rgb="FFE34967"/><x14:axisColor rgb="FF211C38"/></x14:dataBar>',
          '</x14:cfRule><xm:sqref>$B$2:$B$7</xm:sqref></x14:conditionalFormatting>',
          '<x14:conditionalFormatting><x14:cfRule type="dataBar" id="', amount, '">',
          '<x14:dataBar minLength="0" maxLength="100" gradient="0" direction="rightToLeft" axisPosition="none" negativeBarColorSameAsPositive="1">',
          modernBounds, '</x14:dataBar></x14:cfRule><xm:sqref>C2:C7</xm:sqref></x14:conditionalFormatting>',
          '<x14:conditionalFormatting><x14:cfRule type="dataBar" priority="4"><x14:dataBar minLength="0" maxLength="100" border="1" axisPosition="none">',
          '<x14:cfvo type="num"><xm:f>0</xm:f></x14:cfvo><x14:cfvo type="formula"><xm:f>$E$1</xm:f></x14:cfvo>',
          '<x14:fillColor rgb="FF579CB8"/><x14:borderColor rgb="FF143B56"/></x14:dataBar>',
          '</x14:cfRule><xm:sqref>E2:E7</xm:sqref></x14:conditionalFormatting>',
          '</x14:conditionalFormattings></ext></extLst></worksheet>',
        ].join(''));
      }
      await output.add(entry.filename, new TextReader(xml));
    }
    return Buffer.from(await (await output.close()).arrayBuffer());
  } finally { await source.close(); }
}

export async function worksheetIconSetFile() {
  const scores = [20, 49, 50, 80, 80.5, 99];
  const sheet = utils.aoa_to_sheet([
    ['Ticket', 'Traffic light', 'Direction', 'Custom', 50],
    ...scores.map((score, index) => ['RV-' + (index + 1), score, score, score]),
    ['RV-7', 'Pending', 'Pending', 'Pending'],
  ]);
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Rating');
  book.Workbook = { Names: [{ Sheet: 0, Name: '_xlnm.Print_Area', Ref: 'Rating!$A$1:$D$7' }] };
  const source = new ZipReader(new BlobReader(new Blob([write(book, { bookType: 'xlsx', type: 'buffer', bookSST: true })])));
  const modern = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
  const excel = 'http://schemas.microsoft.com/office/excel/2006/main';
  try {
    const output = new ZipWriter(new BlobWriter());
    for (const entry of await source.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/worksheets/sheet1.xml') {
        const view = '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>';
        xml = xml.includes('<sheetViews>') ? xml.replace(/<sheetViews>.*?<\/sheetViews>/su, view) : xml.replace('<sheetData>', view + '<sheetData>');
        xml = xml.replace('</sheetData>', [
          '</sheetData><conditionalFormatting sqref="B2:B8"><cfRule type="iconSet" priority="1"><iconSet showValue="0" reverse="1">',
          '<cfvo type="percent" val="0"/><cfvo type="num" val="50"/><cfvo type="num" val="80" gte="0"/>',
          '</iconSet></cfRule></conditionalFormatting>',
        ].join('')).replace('</worksheet>', [
          '<extLst><ext uri="{78C0D931-6437-407D-A8EE-F0AAD7539E65}"><x14:conditionalFormattings xmlns:x14="', modern, '" xmlns:xm="', excel, '">',
          '<x14:conditionalFormatting><x14:cfRule type="iconSet" priority="2" id="{ECC316E3-5E70-48D6-A441-23DCA38FBBF3}">',
          '<x14:iconSet iconSet="3Triangles"><x14:cfvo type="percent"><xm:f>0</xm:f></x14:cfvo>',
          '<x14:cfvo type="percent"><xm:f>33</xm:f></x14:cfvo><x14:cfvo type="percent"><xm:f>67</xm:f></x14:cfvo>',
          '</x14:iconSet></x14:cfRule><xm:sqref>C2:C8</xm:sqref></x14:conditionalFormatting>',
          '<x14:conditionalFormatting><x14:cfRule type="iconSet" priority="3" id="{B4005CED-ED92-46A4-8BE1-B340D9231D19}">',
          '<x14:iconSet iconSet="3TrafficLights1" custom="1" reverse="1"><x14:cfvo type="percent"><xm:f>0</xm:f></x14:cfvo>',
          '<x14:cfvo type="formula"><xm:f>$E$1</xm:f></x14:cfvo><x14:cfvo type="num" gte="0"><xm:f>80</xm:f></x14:cfvo>',
          '<x14:cfIcon iconSet="3Flags" iconId="0"/><x14:cfIcon iconSet="NoIcons" iconId="0"/><x14:cfIcon iconSet="3Symbols2" iconId="2"/>',
          '</x14:iconSet></x14:cfRule><xm:sqref>D2:D8</xm:sqref></x14:conditionalFormatting>',
          '</x14:conditionalFormattings></ext></extLst></worksheet>',
        ].join(''));
      }
      await output.add(entry.filename, new TextReader(xml));
    }
    return Buffer.from(await (await output.close()).arrayBuffer());
  } finally { await source.close(); }
}

export function worksheetMergedFile(bookType = 'xlsx') {
  const sheet = utils.aoa_to_sheet([
    [worksheetMergeTitle, 'HIDDEN-B1', 'HIDDEN-C1'],
    ['HIDDEN-A2', '', '', 'HIDDEN-D2'],
    ['立项 000041', 'B3', 'C3', 'D3'],
    ['HIDDEN-A4', 'B4', 'C4', 'D4'],
    ['HIDDEN-A5', 'B5', 'C5', 'D5'],
    ['A6', 'B6', 'C6', 'D6'],
  ]);
  sheet['!merges'] = ['A1:D2', 'A3:A5', 'H6:J7'].map(utils.decode_range);
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Merge review');
  return write(workbook, { bookType, type: 'buffer', bookSST: bookType === 'xlsx' });
}

export async function worksheetStyledFile({ borders = false } = {}) {
  const sheet = utils.aoa_to_sheet([[worksheetFormatTitle], ['Amount', 37.5], ['复核 / Revue']]);
  sheet.B2.z = '0.00';
  sheet['!merges'] = [utils.decode_range('A1:B1')];
  sheet['!ref'] = 'A1:C4';
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Styled delivery');
  book.Workbook = { Names: [{ Sheet: 0, Name: '_xlnm.Print_Area', Ref: "'Styled delivery'!$A$1:$C$4" }] };
  const source = new ZipReader(new BlobReader(new Blob([write(book, { bookType: 'xlsx', type: 'buffer', bookSST: true })])));
  try {
    const output = new ZipWriter(new BlobWriter());
    for (const entry of await source.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/worksheets/sheet1.xml') xml = xml.replace('<c r="A1"', '<c r="A1" s="2"')
        .replace('<c r="A3"', '<c r="A3" s="3"').replace('</sheetData>', '<row r="4"><c r="C4" s="4"/></row></sheetData>');
      if (borders && entry.filename === 'xl/worksheets/sheet1.xml') xml = xml.replace('</row>', '<c r="B1" s="5"/></row>')
        .replace('</row><row r="4">', '<c r="B3" s="6"/></row><row r="4">');
      if (entry.filename === 'xl/theme/theme1.xml') xml = xml.replace(/<a:accent1>[^<]*<a:srgbClr[^>]*\/>[^<]*<\/a:accent1>/u,
        '<a:accent1><a:srgbClr val="202020"/></a:accent1>');
      if (entry.filename === 'xl/styles.xml') xml = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="11"/><name val="Arial"/><color theme="1"/></font>
    <font><b/><sz val="14"/><name val="Arial"/><color rgb="FFFFFFFF"/></font>
    <font><b val="0"/><i/><u/><sz val="11"/><name val="Arial"/><color rgb="FFFFFFFF"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF223B56"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor indexed="2"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill>
  </fills>
  <borders count="${borders ? 6 : 1}">
    <border><left/><right/><top/><bottom/><diagonal/></border>${borders ? `
    <border><left style="hair"><color rgb="FF444444"/></left><top style="medium"><color rgb="FFD8366B"/></top><bottom style="double"><color rgb="FF00687F"/></bottom></border>
    <border><right style="thick"><color rgb="FF17591B"/></right><top style="mediumDashed"><color rgb="FFEA8300"/></top><bottom style="double"><color rgb="FF00687F"/></bottom></border>
    <border><top style="dashed"><color rgb="FFC53F2E"/></top></border>
    <border diagonalUp="1"><left style="dotted"><color rgb="FF9A5BCC"/></left><diagonal style="dashDot"><color rgb="FF2251AD"/></diagonal></border>
    <border><top style="thin"><color rgb="FF112233"/></top></border>` : ''}
  </borders>
  <cellStyleXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="${borders ? 3 : 0}"><alignment horizontal="right"/></xf>
  </cellStyleXfs>
  <cellXfs count="${borders ? 7 : 5}">
    <xf xfId="0" numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf xfId="0" numFmtId="2" fontId="0" fillId="0" borderId="${borders ? 5 : 0}" applyNumberFormat="1"/>
    <xf xfId="0" numFmtId="0" fontId="1" fillId="2" borderId="${borders ? 1 : 0}"><alignment horizontal="center" vertical="center"/></xf>
    <xf xfId="1" numFmtId="0" fontId="${borders ? 2 : 1}" fillId="${borders ? 3 : 2}" borderId="${borders ? 3 : 0}" applyFont="0" applyFill="0" applyAlignment="0" applyBorder="0"/>
    <xf xfId="0" numFmtId="0" fontId="0" fillId="4" borderId="${borders ? 4 : 0}"><alignment vertical="center"/></xf>${borders ? `
    <xf xfId="0" numFmtId="0" fontId="1" fillId="2" borderId="2"><alignment horizontal="center" vertical="center"/></xf>
    <xf xfId="1" numFmtId="0" fontId="0" fillId="0" borderId="0" applyBorder="0"/>` : ''}
  </cellXfs>
  <cellStyles count="2"><cellStyle name="Normal" xfId="0" builtinId="0"/><cellStyle name="Review" xfId="1"/></cellStyles>
  <colors><indexedColors><rgbColor rgb="FF000000"/><rgbColor rgb="FFFFFFFF"/><rgbColor rgb="FF007C78"/></indexedColors></colors>
</styleSheet>`;
      await output.add(entry.filename, new TextReader(xml));
    }
    return Buffer.from(await (await output.close()).arrayBuffer());
  } finally { await source.close(); }
}

export async function worksheetSavedPrintFile() {
  const book = read(worksheetSlidesFile(), { cellNF: true });
  book.Sheets[printWorksheetTitle] = book.Sheets[worksheetTitle];
  book.SheetNames[0] = printWorksheetTitle;
  const key = "'Data, O''Brien'!";
  book.Workbook.Names = [
    { Sheet: 0, Name: '_xlnm.Print_Area', Ref: key + '$F$9:$Q$44,' + key + '$V$63:$AG$93' },
    { Sheet: 0, Name: '_xlnm.Print_Titles', Ref: key + '$B:$C,' + key + '$2:$3' },
  ];
  const source = new ZipReader(new BlobReader(new Blob([write(book, { bookType: 'xlsx', type: 'buffer', bookSST: true })])));
  try {
    const output = new ZipWriter(new BlobWriter());
    for (const entry of await source.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/worksheets/sheet1.xml') xml = xml.replace('</worksheet>',
        '<rowBreaks count="5" manualBreakCount="4"><brk id="11" min="5" max="16" man="1"/>' +
        '<brk id="16" min="5" max="16"/><brk id="41" min="5" max="16" man="1"/>' +
        '<brk id="67" min="21" max="32" man="1"/><brk id="89" min="21" max="32" man="1"/></rowBreaks>' +
        '<colBreaks count="2" manualBreakCount="2"><brk id="10" min="8" max="43" man="1"/>' +
        '<brk id="26" min="62" max="92" man="1"/></colBreaks></worksheet>');
      await output.add(entry.filename, new TextReader(xml));
    }
    return Buffer.from(await (await output.close()).arrayBuffer());
  } finally { await source.close(); }
}
