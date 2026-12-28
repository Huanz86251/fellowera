import { degrees, PDFDocument, PDFName, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { embedCjkFont } from '../src/pdf/font.js';

const headers = ['Item code', 'Description', 'Quantity', 'Unit price', 'Reference'];
export const stockRows = [
  [headers, ['00007', 'Valve assembly\nOutdoor service', '12', '1240.50', '001234567890123456'],
    ['00512', 'Café seal', '2', '', '=2+3'], ['04005', '备用卡扣', '-4', '-22.50', 'RF-222']],
  [headers, ['00008', 'Primary housing\nTwo-piece kit', '32', '15.75', '001234567890123457'],
    ['00501', 'Mounting plate', '0', '0.00', 'RF-020'], ['04100', 'Gasket ring', '6', '2.50', 'RF-310']],
];

export async function stockTablePdf(base, { returns } = {}) {
  const pdf = await PDFDocument.create();
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const cjk = await embedCjkFont(pdf, new AbortController().signal, base);
  const columns = [48, 132, 298, 362, 447, 564];
  const rules = [665, 635, 585, 555, 525];
  const ink = rgb(.09, .22, .20);
  for (const [index, rows] of stockRows.entries()) {
    const page = pdf.addPage([612, 792]);
    page.drawText('Inventory transfer register', { x: 48, y: 731, size: 25, font: bold, color: ink });
    page.drawText('Projection by unit - synthetic benchmark', { x: 48, y: 700, size: 12, font: normal, color: ink });
    page.drawRectangle({ x: 48, y: 635, width: 516, height: 30, color: rgb(.89, .95, .91) });
    for (const x of columns) page.drawLine({ start: { x, y: 665 }, end: { x, y: 525 }, thickness: .85, color: ink });
    for (const y of rules) page.drawLine({ start: { x: 48, y }, end: { x: 564, y }, thickness: .85, color: ink });
    rows.forEach((row, rowIndex) => row.forEach((value, col) => {
      value.split('\n').filter(Boolean).forEach((text, line) => {
        const font = /\p{Script=Han}/u.test(text) ? cjk : rowIndex ? normal : bold;
        const size = rowIndex && col === 4 ? 10 : 12;
        const right = rowIndex && (col === 2 || col === 3);
        const x = right ? columns[col + 1] - 8 - font.widthOfTextAtSize(text, size) : columns[col] + 7;
        page.drawText(text, { x, y: rules[rowIndex] - 18 - line * 15, size, font, color: ink });
      });
    }));
    page.drawText('Page ' + (index + 1) + ' / native control', { x: 48, y: 48, size: 11, font: normal, color: ink });
    if (index === 0 && returns) {
      const x = [48, 173, 418, 564];
      const y = [438, 406, 374, 342];
      page.drawText('Returns awaiting inspection', { x: 48, y: 455, size: 16, font: bold, color: ink });
      if (returns === 'open-sides') {
        for (const column of x.slice(1, -1)) page.drawLine({ start: { x: column, y: y[0] }, end: { x: column, y: y.at(-1) }, thickness: .9, color: ink });
        for (const row of y) page.drawLine({ start: { x: x[0], y: row }, end: { x: x.at(-1), y: row }, thickness: .9, color: ink });
      }
      const data = [['Return code', 'Reason', 'Units'], ['R-0042', 'Wrong size', '3'], ['R-0043', 'Duplicate order', '1']];
      data.forEach((row, r) => row.forEach((value, c) =>
        page.drawText(value, { x: x[c] + 8, y: y[r] - 20, size: 12, font: r ? normal : bold, color: ink })));
    }
  }
  return Buffer.from(await pdf.save());
}

export async function shadedInvoicePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const scale = 2.4;
  const page = pdf.addPage([400 / scale, 320 / scale]);
  const point = (x, y) => ({ x: x / scale, y: (320 - y) / scale });
  const x = [30, 90, 180, 245, 315, 378];
  const rules = Array.from({ length: 17 }, (_, index) => 21 + index * 17);
  const gray = (shade) => rgb(shade / 255, shade / 255, shade / 255);
  page.drawRectangle({ ...point(x[0], rules[1]), width: (x.at(-1) - x[0]) / scale, height: 17 / scale, color: gray(180) });
  const draw = (start, end) => page.drawLine({ start, end, thickness: 1 / scale, color: gray(120) });
  for (const y of rules) draw(point(x[0], y + .5), point(x.at(-1), y + .5));
  for (const col of x) draw(point(col + .5, rules[0]), point(col + .5, rules.at(-1)));
  const header = ['SKU', 'Description', 'Qty', 'Unit price', 'Amount'];
  for (let row = 0; row < 16; row++) {
    const cells = row === 0 ? header : ['0' + (100 + row), 'Item ' + row, String(row), '12.50', (row * 12.5).toFixed(2)];
    cells.forEach((text, column) => page.drawText(text, { ...point(x[column] + 7, rules[row] + 12), size: 10 / scale, font }));
  }
  return Buffer.from(await pdf.save());
}

export async function rotatedBorderlessTablePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([500, 620]);
  page.setCropBox(21, 34, 430, 510);
  page.setRotation(degrees(90));
  page.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.2));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const text = (value, x, y, size = 14) => page.drawText(value, { x: y + 21, y: x + 34, size, font, rotate: degrees(90) });
  text('Unrelated title', 54, 44, 23);
  const rows = [['Code', 'Description', 'Count'], ['0042', 'Valve housing', '18'],
    ['', 'Outdoor rated', ''], ['9345', 'Flange seal', '7'], ['8472', 'Tube holder', '6']];
  rows.forEach((row, index) => row.forEach((value, col) => {
    if (value) text(value, [54, 177, 430][col], [124, 166, 182, 218, 260][index]);
  }));
  text('Side note outside the selection', 54, 380);
  return Buffer.from(await pdf.save());
}

export async function suggestedTablesPdf() {
  const pdf = await PDFDocument.create();
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const paragraph = [
    ['The warehouse team checked incoming boxes.', 'The evening team prepared its progress notes.'],
    ['Each shift kept a separate handover record.', 'An engineer reviewed all available documents.'],
    ['Replacement parts arrived early in the day.', 'A separate meeting addressed the open items.'],
    ['The delivery log remained with the depot.', 'Everyone received the updated instructions.'],
  ];
  const text = (page, value, x, y, size = 10, strong = false) =>
    page.drawText(value, { x, y, size, font: strong ? bold : normal });
  const rows = (page, values, starts, top, step) => values.forEach((row, index) => row.forEach((value, col) => {
    if (value) text(page, value, starts[col], top - index * step, 11, index === 0);
  }));
  const prose = (page, title) => {
    text(page, title, 52, 750, 18, true);
    paragraph.forEach(([left, right], i) => {
      text(page, left, 52, 714 - i * 14);
      text(page, right, 320, 714 - i * 14);
    });
  };
  const register = pdf.addPage([612, 792]);
  prose(register, 'Handover report');
  rows(register, [['Code', 'Description', 'Count'], ['0042', 'Valve housing', '18'], ['9345', 'Flange seal', '7'],
    ['8472', 'Tube holder', '6']], [52, 191, 456], 600, 27);
  text(register, 'Outdoor rated', 191, 507, 11);
  text(register, 'Retain this note below the first table.', 52, 465);
  rows(register, [['Status', 'Owner', 'Window'], ['Ready', 'North crew', 'Morning'], ['Draft', 'East crew', 'Afternoon'],
    ['Checked', 'South crew', 'Evening'], ['Filed', 'West crew', 'Night']], [52, 191, 456], 375, 19);
  text(register, 'Read the separate dispatch note.', 52, 242);
  const paired = pdf.addPage([612, 792]);
  text(paired, 'Independent registers', 52, 730, 18, true);
  rows(paired, [['Lot', 'Remaining'], ['0007', '23'], ['0012', '44'], ['0019', '57']], [52, 162], 645, 22);
  rows(paired, [['Batch', 'Ready'], ['0091', '14'], ['0092', '25'], ['0093', '36'], ['0094', '47']], [347, 471], 637, 25);
  prose(pdf.addPage([612, 792]), 'Two columns of body text');
  return Buffer.from(await pdf.save());
}

export async function linkedWordTablePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const inspection = pdf.addPage([612, 792]);
  const annex = pdf.addPage([612, 792]);
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const strong = await pdf.embedFont(StandardFonts.HelveticaBold);
  page.drawText('Field references', { x: 62, y: 730, size: 19, font: strong });
  inspection.drawText('Inspection instructions', { x: 62, y: 730, size: 19, font: strong });
  annex.drawText('Unselected appendix', { x: 62, y: 730, size: 19, font: strong });
  const rows = [['Item', 'Reference', 'Count'], ['0042', 'See Public checklist (local copy)', '18'], ['9345', 'Inspection steps', '14'],
    ['8472', 'Email a reviewer', '7'], ['0007', 'Shared wording', '2'], ['0008', 'Appendix entry', '9']];
  const size = 12;
  rows.forEach((row, index) => row.forEach((text, column) => page.drawText(text, {
    x: [62, 204, 454][column], y: 640 - index * 24, size, font: normal,
  })));
  const uri = (value) => ({ A: { S: 'URI', URI: PDFString.of(value) } });
  const destination = (target) => ({ Dest: [target.ref, PDFName.of('Fit')] });
  const link = (index, target) => {
    const y = 640 - index * 24;
    const label = index === 1 ? 'Public checklist' : rows[index][1];
    const left = 204 + normal.widthOfTextAtSize(rows[index][1].slice(0, rows[index][1].indexOf(label)), size);
    return pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
      Rect: [left, y - 3, left + normal.widthOfTextAtSize(label, size), y + 10], ...target }));
  };
  page.node.set(PDFName.of('Annots'), pdf.context.obj([
    link(1, uri('https://example.org/checklist')), link(2, destination(inspection)), link(3, uri('mailto:qa@example.org')),
    link(4, uri('https://example.org/east')), link(4, uri('https://example.org/west')), link(5, destination(annex)),
  ]));
  return Buffer.from(await pdf.save());
}

export async function rotatedPartialWordLinksPdf(assetBase, { merged = false } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([520, 700]);
  const target = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cjk = await embedCjkFont(pdf, new AbortController().signal, assetBase);
  page.setCropBox(26, 40, 470, 628);
  page.setRotation(degrees(90));
  page.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.1));
  target.drawText('Final inspection procedure', { x: 63, y: 730, font, size: 18 });
  const position = (x, y) => ({ x: y + 26, y: x + 40 });
  const size = 13;
  const draw = (text, x, y, face = font) => page.drawText(text, { ...position(x, y), size, font: face, rotate: degrees(90) });
  const annotations = [];
  function link(prefix, label, x, y, face, href) {
    const start = position(x + face.widthOfTextAtSize(prefix, size), y);
    const end = start.y + face.widthOfTextAtSize(label, size);
    const action = href ? { A: { S: 'URI', URI: PDFString.of(href) } } : { Dest: [target.ref, PDFName.of('Fit')] };
    annotations.push(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
      Rect: [start.x - 11, start.y, start.x + 3, end], ...action })));
  }
  draw('See safety checklist before start', 40, 54);
  link('See ', 'safety checklist', 40, 54, font, 'https://example.org/safety');
  const rows = [
    ['Code', 'Reference', 'Count'], ['0042', '先看验收记录再确认', '14'],
    ['9345', 'Read draft and draft before filing', '8'], ['8472', 'Use shared wording to continue', '5'],
  ];
  const columns = [40, 155, 493, 589];
  const top = 112, rowHeight = 36, bottom = top + rowHeight * rows.length;
  const line = (x1, y1, x2, y2) => page.drawLine({ start: position(x1, y1), end: position(x2, y2), thickness: .85 });
  for (const [index, x] of columns.entries()) {
    if (merged && index === 1) {
      line(x, top, x, top + rowHeight);
      line(x, top + 3 * rowHeight, x, bottom);
    } else line(x, top, x, bottom);
  }
  for (let row = 0; row <= rows.length; row++) {
    const y = top + row * rowHeight;
    line(columns[merged && row === 2 ? 2 : 0], y, columns.at(-1), y);
  }
  const rowBaseline = (row) => top + row * rowHeight + 24;
  rows.forEach((cells, row) => cells.forEach((text, column) => draw(text, columns[column] + 10, rowBaseline(row), /\p{Script=Han}/u.test(text) ? cjk : font)));
  const left = columns[1] + 10;
  link('先看', '验收记录', left, rowBaseline(1), cjk);
  link('Read ', 'draft', left, rowBaseline(2), font, 'https://example.org/first');
  link('Read draft and ', 'draft', left, rowBaseline(2), font, 'https://example.org/second');
  link('Use ', 'shared wording', left, rowBaseline(3), font, 'https://example.org/overlap-a');
  link('Use shared ', 'wording to', left, rowBaseline(3), font, 'https://example.org/overlap-b');
  page.node.set(PDFName.of('Annots'), pdf.context.obj(annotations));
  return Buffer.from(await pdf.save());
}

export async function ruledMergeControlsPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const columns = [53, 212, 418, 561];
  const rows = [652, 615, 578, 541, 504];
  for (const sample of ['Missing', 'Dotted', 'Pale', 'Damaged']) {
    const sheet = pdf.addPage([612, 792]);
    const line = (x1, y1, x2, y2, style) => sheet.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 },
      color: rgb(.18, .27, .22), thickness: 1.1, ...style });
    const text = (value, x, y, size = 12) => sheet.drawText(value, { x, y, size, font });
    columns.forEach((x, index) => line(x, index === 2 ? rows[1] : rows[0], x, rows.at(-1)));
    rows.forEach((y, index) => line(sample === 'Missing' && index === 2 ? columns[1] : columns[0], y, columns.at(-1), y));
    if (sample === 'Dotted') line(columns[2], rows[1], columns[2], rows[0], { dashArray: [1.25, 3.5] });
    if (sample === 'Pale') line(columns[2], rows[1], columns[2], rows[0], { color: rgb(.88, .88, .88) });
    if (sample === 'Damaged') {
      line(columns[2], rows[1], columns[2], rows[1] + 8);
      line(columns[2], rows[0] - 8, columns[2], rows[0]);
    }
    text(sample + ' divider inspection', 53, 730, 22);
    const content = [['Area', 'Readings and methods', ''], ['North quay', '00047', '7.2'],
      [sample === 'Missing' ? '' : 'East quay', '00105', ''], ['South quay', '00236', '12.8']];
    content.forEach((cells, row) => cells.forEach((value, col) => {
      if (!value) return;
      const x = sample === 'Missing' && row === 0 && col === 1 ? columns[2] - font.widthOfTextAtSize(value, 12) / 2 : columns[col] + 8;
      text(value, x, rows[row] - 23);
    }));
    text('The separate blank reading remains editable.', 53, 477);
  }
  return Buffer.from(await pdf.save());
}

async function loadTableScanFont(page) {
  await page.evaluate(async () => {
    // Pin the glyphs in A117. Some Linux Arial substitutes look like All7 to OCR.
    if ([...document.fonts].some(face => face.family === 'ScanTableFixture')) return;
    const font = new FontFace('ScanTableFixture', 'url(' + new URL('engines/pdf-edit/NotoSans-Regular.ttf', document.baseURI) + ')');
    document.fonts.add(await font.load());
  });
}

export async function scanTablePdf(page) {
  await loadTableScanFont(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1050;
    canvas.height = 1250;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const x = [88, 304, 712, 961];
    const y = [196, 305, 423, 541];
    context.strokeStyle = '#313737';
    context.lineWidth = 3;
    for (const left of x) {
      context.beginPath(); context.moveTo(left, y[0]); context.lineTo(left, y.at(-1)); context.stroke();
    }
    for (const top of y) {
      context.beginPath(); context.moveTo(x[0], top); context.lineTo(x.at(-1), top); context.stroke();
    }
    context.fillStyle = '#111';
    context.font = '42px ScanTableFixture';
    const rows = [['Code', 'Product', 'Count'], ['A117', 'Valve housing', '23'], ['B204', 'Service seal', '16']];
    rows.forEach((row, index) => row.forEach((value, col) => context.fillText(value, x[col] + 29, y[index] + 67)));
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(Buffer.from(png, 'base64'));
  pdf.addPage([525, 625]).drawImage(image, { x: 0, y: 0, width: 525, height: 625 });
  pdf.addPage([300, 300]);
  return Buffer.from(await pdf.save());
}

export async function scannedWordReviewPdf(page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1120;
    canvas.height = 1370;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const x = [88, 327, 705, 1032];
    const y = [260, 395, 515, 635, 755];
    context.strokeStyle = '#24332c';
    context.lineWidth = 3;
    function line(x1, y1, x2, y2) {
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
    }
    context.beginPath();
    x.forEach((at, index) => line(at, index === 2 ? y[1] : y[0], at, y.at(-1)));
    y.forEach((at, index) => line(index === 2 ? x[1] : x[0], at, x.at(-1), at));
    context.stroke();
    context.fillStyle = '#18251e';
    context.font = 'bold 52px Arial';
    context.fillText('Field scan register', x[0], 157);
    context.font = '38px Arial';
    context.fillText('Area', x[0] + 22, 342);
    context.fillText('Readings', x[2] - context.measureText('Readings').width / 2, 342);
    context.fillText('North quay', x[0] + 22, 482);
    context.fillText('South quay', x[0] + 22, 722);
    ['00047', '00105', '00236'].forEach((value, index) => context.fillText(value, x[1] + 28, 482 + index * 120));
    context.fillText('7.2', x[2] + 30, 482);
    context.fillText('12.8', x[2] + 30, 722);
    context.fillText('Keep the independent blank reading.', x[0], 840);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(Buffer.from(png, 'base64'));
  const paper = pdf.addPage([745, 620]);
  paper.setCropBox(23, 33, 685, 560);
  paper.setRotation(degrees(90));
  paper.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.1));
  paper.drawImage(image, { x: 708, y: 33, width: 560, height: 685, rotate: degrees(90) });
  const control = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  control.drawText('Native control page remains unchanged.', { x: 48, y: 725, font, size: 17 });
  return Buffer.from(await pdf.save());
}

export async function mixedTablePdf(browserPage, base) {
  const pdf = await PDFDocument.load(await stockTablePdf(base), { updateMetadata: false });
  pdf.removePage(1);
  const scan = await PDFDocument.load(await scanTablePdf(browserPage), { updateMetadata: false });
  const imagePage = await pdf.embedPage(scan.getPage(0));
  pdf.getPage(0).drawPage(imagePage, { x: 48, y: 56, width: 351, height: 418 });
  return Buffer.from(await pdf.save());
}

export async function mixedWordTablePdf(browserPage, ruled = true) {
  await loadTableScanFont(browserPage);
  const png = await browserPage.evaluate((drawRules) => {
    const canvas = document.createElement('canvas');
    canvas.width = 860;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 860, 600);
    const columns = [48, 225, 600, 813];
    const rows = [106, 210, 319, 429];
    if (drawRules) {
      context.strokeStyle = '#26352f';
      context.lineWidth = 3;
      context.beginPath();
      for (const x of columns) { context.moveTo(x, rows[0]); context.lineTo(x, rows.at(-1)); }
      for (const y of rows) { context.moveTo(columns[0], y); context.lineTo(columns.at(-1), y); }
      context.stroke();
    }
    context.fillStyle = '#15221c';
    context.font = '32px ScanTableFixture';
    context.fillText('Photographed inspection register', 47, 61);
    [['Code', 'Product', 'Count'], ['A117', 'Valve housing', '23'], ['B204', 'Service seal', '']]
      .forEach((row, index) => row.forEach((value, col) => context.fillText(value, columns[col] + 22, rows[index] + 61)));
    context.fillStyle = '#21815e';
    context.fillRect(650, 486, 110, 62);
    context.fillStyle = '#15221c';
    context.fillText('Filed inspection mark', 47, 532);
    return canvas.toDataURL('image/png').split(',')[1];
  }, ruled);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([760, 620]);
  sheet.setCropBox(24, 39, 700, 550);
  sheet.setRotation(degrees(90));
  sheet.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.1));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const position = (x, y) => ({ x: y + 24, y: x + 39 });
  const draw = (text, x, y, size = 14) => sheet.drawText(text, { ...position(x, y), size, font, rotate: degrees(90) });
  const line = (x1, y1, x2, y2) => sheet.drawLine({ start: position(x1, y1), end: position(x2, y2), thickness: .9 });
  draw('Native inspection report', 50, 54, 22);
  const link = 'Open the inventory record';
  draw(link, 50, 87);
  const base = position(50, 87);
  const annotation = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
    Rect: [base.x - 15, base.y, base.x + 2, base.y + font.widthOfTextAtSize(link, 14)],
    A: { S: 'URI', URI: PDFString.of('https://example.org/warehouse') } }));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([annotation]));
  const columns = [50, 171, 362, 484];
  const rows = [129, 166, 203, 240];
  for (const x of columns) line(x, rows[0], x, rows.at(-1));
  for (const y of rows) line(columns[0], y, columns.at(-1), y);
  [['Ref', 'Native item', 'Units'], ['00047', 'Digital ledger', '8'], ['00236', 'Native control', '5']]
    .forEach((row, i) => row.forEach((word, col) => draw(word, columns[col] + 8, rows[i] + 24)));
  sheet.drawImage(await pdf.embedPng(Buffer.from(png, 'base64')), { ...position(55, 594), width: 430, height: 300, rotate: degrees(90) });
  draw('SIGNED-493', 351, 487, 11);
  draw('The native closing note stays editable.', 50, 638, 15);
  return Buffer.from(await pdf.save());
}
