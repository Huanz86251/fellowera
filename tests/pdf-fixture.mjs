import { beginMarkedContent, degrees, endMarkedContent, PDFDict, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFString, rgb, StandardFonts } from 'pdf-lib';

export function withPdfHeaderPrefix(bytes, prefix = Uint8Array.of(0xef, 0xbb, 0xbf)) {
  return Buffer.concat([prefix, bytes]);
}

export function withPdfHeaderCommentAtObjectOffset(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const xref = Number(/\nstartxref\s+(\d+)\s+%%EOF\s*$/u.exec(text)?.[1]);
  const object = [...text.slice(0, xref).matchAll(/^\d+ +\d+ +obj\b/gmu)].at(-1);
  const prefixLength = xref - object?.index;
  if (!(prefixLength > 2 && prefixLength < 1024)) throw new Error('The test PDF is missing a nearby ordinary object.');
  return withPdfHeaderPrefix(bytes, Buffer.from('%' + '.'.repeat(prefixLength - 2) + '\n'));
}

export function withClosingComments(bytes) {
  const original = Buffer.from(bytes);
  const footer = original.lastIndexOf('\nstartxref');
  if (footer < 0) throw new Error('The test PDF is missing its closing cross-reference offset.');
  const comments = Buffer.from('\n% Preserved closing comment from the source PDF.\n'.repeat(120));
  return Buffer.concat([original.subarray(0, footer), comments, original.subarray(footer)]);
}

export async function dateTimeFormPdf({ native = false } = {}) {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([520, 580]);
  const second = pdf.addPage([610, 490]);
  second.setCropBox(20, 30, 565, 420);
  second.setRotation(degrees(90));
  const form = pdf.getForm();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const name = PDFName.of;
  first.drawText('Service inspection', { x: 48, y: 525, size: 25, font });
  const settings = [
    ['Inspection date', native ? '29.02.2028' : '2028-02-29', native ? '29.02.2032' : '2032-02-29', 'dd.mm.yyyy', 'Date'],
    ['Inspection time', '23:59', '00:05', 'HH:MM', 'Time'],
    ['Inspection window', native ? '2028-02-29 14:30:00' : '2028-02-29T14:30:00', '', 'yyyy-mm-dd HH:MM:ss', 'Date'],
    ['Inspection reference', '000041', '', '', ''],
  ];
  settings.forEach(([label, value, initial, pattern, family], index) => {
    const y = 445 - index * 89;
    first.drawText(label, { x: 48, y: y + 32, size: 13, font });
    const field = form.createTextField(label);
    field.setText(value);
    field.addToPage(first, { x: 48, y, width: 224, height: 24, font, borderWidth: .8 });
    if (index < 2) {
      const x = 500 - index * 100;
      field.addToPage(second, { x, y: 84, width: 224, height: 24, rotate: degrees(90), font, borderWidth: .8 });
      second.drawText(label, { x: x + 40, y: 84, size: 13, rotate: degrees(90), font });
    }
    if (initial) field.acroField.dict.set(name('DV'), PDFHexString.fromText(initial));
    if (native && family) {
      const script = (event) => ({ S: name('JavaScript'), JS: PDFHexString.fromText('AF' + family + '_' + event +
        'Ex(' + JSON.stringify(pattern) + ');') });
      field.acroField.dict.set(name('AA'), pdf.context.obj({ F: script('Format'), K: script('Keystroke') }));
    }
  });
  return pdf.save();
}

export async function numericFormPdf() {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([520, 580]);
  const second = pdf.addPage([610, 490]);
  second.setCropBox(20, 30, 565, 420);
  second.setRotation(degrees(90));
  const form = pdf.getForm();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const name = PDFName.of;
  const decimal = (event, decimals, separators, negatives = 0, unit = '', prefix = true) =>
    `AFNumber_${event}(${decimals}, ${separators}, ${negatives}, 0, ${JSON.stringify(unit)}, ${prefix});`;

  const values = new Map();
  function field(label, value, y, options, appearance = value) {
    first.drawText(label, { x: 46, y: y + 32, size: 13, font });
    const entry = form.createTextField(label);
    entry.setText(appearance);
    entry.addToPage(first, { x: 46, y, width: 240, height: 24, font, borderWidth: .8, borderColor: rgb(.47, .56, .51) });
    values.set(entry, value);
    if (options) {
      const actions = Object.fromEntries(Object.entries(options).map(([trigger, source]) =>
        [trigger, { S: name('JavaScript'), JS: PDFHexString.fromText(source) }]));
      entry.acroField.dict.set(name('AA'), pdf.context.obj(actions));
    }
    return entry;
  }

  first.drawText('Supply order', { x: 46, y: 524, size: 25, font });
  const amount = field('Unit amount', '1234.5', 446, {
    F: decimal('Format', 2, 2, 3, ' €', false), K: decimal('Keystroke', 2, 2, 3, ' €', false),
    V: 'AFRange_Validate(true, -5000, true, 5000);',
  }, '1.234,50 €');
  amount.addToPage(second, { x: 490, y: 82, width: 226, height: 27, rotate: degrees(90), font, borderWidth: 1 });
  amount.acroField.dict.set(name('DV'), PDFHexString.fromText('1234.5'));
  second.drawText('Linked unit amount', { x: 545, y: 82, size: 14, rotate: degrees(90), font });
  field('Discount rate', '0.125', 363, { F: 'AFPercent_Format(1, 0);', K: 'AFPercent_Keystroke(1, 0);', V: 'AFRange_Validate(true, 0, true, 1);' }, '12.5%');
  field('Units', '10', 280, { F: decimal('Format', 0, 0), K: decimal('Keystroke', 0, 0), V: 'AFRange_Validate(true, 1, false, 0);' });
  field('Order reference', '000071', 197);
  for (const [entry, raw] of values) entry.acroField.setValue(PDFHexString.fromText(raw));
  return pdf.save({ updateFieldAppearances: false });
}

export async function calculatedFormPdf({ order = 'authored', maximum, withCalculations = true } = {}) {
  const pdf = await PDFDocument.load(await numericFormPdf());
  const [first, second] = pdf.getPages();
  const form = pdf.getForm();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const name = PDFName.of;
  const script = (value) => ({ S: name('JavaScript'), JS: PDFHexString.fromText(value) });
  const format = 'AFNumber_Format(2, 2, 3, 0, " €", false);';

  function field(label, raw, shown, x, y, calculate) {
    const entry = form.createTextField(label);
    first.drawText(label, { x, y: y + 30, size: 13, font });
    if (calculate) entry.enableReadOnly();
    entry.setText(shown);
    entry.addToPage(first, { x, y, width: 160, height: 23, font, borderWidth: .8 });
    entry.acroField.setValue(PDFHexString.fromText(raw));
    const actions = { F: script(format) };
    if (calculate) actions.C = script(calculate);
    entry.acroField.dict.set(name('AA'), pdf.context.obj(actions));
    return entry;
  }

  const units = form.getTextField('Units');
  units.acroField.dict.set(name('DV'), PDFHexString.fromText('10'));
  const delivery = field('Delivery charge', '2.75', '2,75 €', 320, 280);
  delivery.acroField.dict.set(name('DV'), PDFHexString.fromText('2.75'));
  const subtotal = field('Line subtotal', '12345', '12.345,00 €', 46, 91,
    withCalculations && 'AFSimple_Calculate("PRD", new Array("Unit amount", "Units"));');
  const total = field('Order total', '12347.75', '12.347,75 €', 320, 91,
    withCalculations && 'AFSimple_Calculate("SUM", ["Line subtotal", "Delivery charge"]);');
  total.setText('12.347,75 €');
  total.addToPage(second, { x: 400, y: 82, width: 226, height: 26, rotate: degrees(90), font, borderWidth: 1 });
  total.acroField.setValue(PDFHexString.fromText('12347.75'));
  second.drawText('Linked order total', { x: 441, y: 82, size: 14, rotate: degrees(90), font });
  if (maximum !== undefined) total.acroField.dict.lookup(name('AA')).set(name('V'),
    pdf.context.obj(script(`AFRange_Validate(false, 0, true, ${maximum});`)));
  const refs = order === 'reverse' ? [total.ref, subtotal.ref] : [subtotal.ref, total.ref];
  if (withCalculations && order !== 'absent') form.acroForm.dict.set(name('CO'), pdf.context.obj(refs));
  return pdf.save({ updateFieldAppearances: false });
}

export async function editablePdf() {
  const document = await PDFDocument.create();
  const page = document.addPage([320, 440]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('Keep this line', { x: 24, y: 401, size: 18, font });
  page.drawText('Original project label', { x: 24, y: 356, size: 14, font });
  page.pushOperators(beginMarkedContent(PDFName.of('Watermark')));
  page.drawText('DRAFT WATERMARK', { x: 125, y: 156, size: 17, font, color: rgb(.68, .68, .68) });
  page.pushOperators(endMarkedContent());
  const field = document.getForm().createTextField('Project name');
  field.setText('Old value');
  field.addToPage(page, { x: 26, y: 55, width: 186, height: 24, font });
  const watermark = document.context.obj({
    Type: PDFName.of('Annot'), Subtype: PDFName.of('Watermark'),
    Rect: [78, 90, 285, 125], Contents: PDFString.of('Publisher mark'),
  });
  page.node.addAnnot(document.context.register(watermark));
  document.addPage([400, 300]).drawText('Second page', { x: 22, y: 242, size: 20, font });
  return document.save();
}

export async function choiceFormPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([520, 620]);
  const second = pdf.addPage([620, 520]);
  second.setCropBox(22, 34, 575, 470);
  second.setRotation(degrees(90));
  first.drawText('Service intake', { x: 38, y: 568, size: 24, font });
  first.drawText('Service window', { x: 38, y: 515, size: 14, font });
  const form = pdf.getForm();
  const period = form.createDropdown('Service window');
  period.addOptions(['Morning', 'Afternoon', 'Evening']);
  period.select('Afternoon');
  period.addToPage(first, { x: 38, y: 469, width: 245, height: 29, font });
  period.addToPage(second, { x: 486, y: 72, width: 245, height: 29, rotate: degrees(90), font });
  second.drawText('Routing', { x: 561, y: 72, rotate: degrees(90), size: 24, font });
  const contact = form.createTextField('Request ID');
  contact.setText('00043');
  contact.addToPage(first, { x: 38, y: 384, width: 190, height: 25, font });
  const regions = form.createOptionList('Dispatch areas');
  regions.addOptions(['North', 'South', 'West']);
  regions.enableMultiselect();
  regions.select(['North']);
  regions.addToPage(second, { x: 321, y: 72, width: 245, height: 88, rotate: degrees(90), font });
  second.drawText('Dispatch areas', { x: 431, y: 72, rotate: degrees(90), size: 14, font });
  return pdf.save();
}

export async function resetFormPdf({ chinese = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([520, 620]);
  const second = pdf.addPage([620, 520]);
  second.setCropBox(22, 34, 575, 470);
  second.setRotation(degrees(90));
  first.drawText('Dispatch request', { x: 38, y: 568, size: 24, font });
  second.drawText('Routing copy', { x: 556, y: 72, rotate: degrees(90), size: 24, font });
  const form = pdf.getForm();
  const name = PDFName.of;
  const remember = (field) => field.acroField.dict.set(name('DV'), field.acroField.dict.get(name('V')));
  function textField(key, label, current, y, defaultValue) {
    const field = form.createTextField(key);
    first.drawText(label, { x: 38, y: y + 32, size: 13, font });
    field.setText(current);
    field.addToPage(first, { x: 38, y, width: 240, height: 24, font });
    if (defaultValue !== undefined) field.acroField.dict.set(name('DV'), PDFHexString.fromText(defaultValue));
    return field;
  }
  const instructions = textField('dispatch.instructions', 'Instructions', 'Stand by', 485, chinese ? '取件柜台' : 'Pickup desk');
  const outside = textField('request.ticket', 'Ticket', '00981', 414, '00007');
  const visitor = textField('dispatch.visitor', 'Visitor', 'Sample visitor', 343);
  const locked = textField('dispatch.locked', 'Office reference', 'Read-only value', 272, 'Prior value');
  locked.enableReadOnly();
  const period = form.createDropdown('dispatch.window');
  period.acroField.setOptions([
    { value: PDFString.of('AM'), display: PDFString.of('Early shift') },
    { value: PDFString.of('PM'), display: PDFString.of('Late shift') },
  ]);
  period.select('Late shift');
  period.addToPage(first, { x: 38, y: 202, width: 240, height: 25, font });
  period.addToPage(second, { x: 484, y: 72, width: 240, height: 25, rotate: degrees(90), font });
  period.acroField.dict.set(name('DV'), PDFString.of('AM'));
  period.acroField.dict.set(name('V'), PDFString.of('PM'));
  const copy = form.createCheckBox('dispatch.copy');
  copy.addToPage(first, { x: 38, y: 153, width: 20, height: 20 });
  first.drawText('Send a copy', { x: 68, y: 158, size: 13, font });
  copy.check();
  remember(copy);
  copy.uncheck();
  const channel = form.createRadioGroup('dispatch.channel');
  channel.addOptionToPage('Email', first, { x: 38, y: 112, width: 18, height: 18 });
  channel.addOptionToPage('Phone', first, { x: 142, y: 112, width: 18, height: 18 });
  first.drawText('Email', { x: 65, y: 116, size: 13, font });
  first.drawText('Phone', { x: 170, y: 116, size: 13, font });
  channel.select('Email');
  remember(channel);
  channel.select('Phone');
  const areas = form.createOptionList('dispatch.areas');
  areas.addOptions(['North', 'South', 'West']);
  areas.enableMultiselect();
  areas.select(['North', 'West']);
  remember(areas);
  areas.select(['South']);
  areas.addToPage(second, { x: 321, y: 72, width: 245, height: 88, rotate: degrees(90), font });
  const button = form.createButton('Restore dispatch');
  button.addToPage('Restore dispatch', first, { x: 38, y: 44, width: 170, height: 32, font });
  const action = pdf.context.obj({ S: name('ResetForm'), Fields: [instructions.acroField.dict.get(name('Parent'))], Flags: 0 });
  button.acroField.getWidgets()[0].dict.set(name('A'), pdf.context.register(action));
  const excluded = form.createButton('Restore except ticket');
  excluded.addToPage('Restore except ticket', first, { x: 233, y: 44, width: 202, height: 32, font });
  excluded.acroField.getWidgets()[0].dict.set(name('AA'), pdf.context.obj({
    U: { S: name('ResetForm'), Fields: [PDFString.of(outside.getName()), visitor.ref], Flags: 1 },
  }));
  return pdf.save({ updateFieldAppearances: false });
}

export async function taggedMergedFormPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([490, 650]);
  pdf.addPage([490, 650]);
  const name = PDFName.of;
  const field = pdf.getForm().createTextField('Route code');
  field.setText('Code 001');
  field.addToPage(page, { x: 34, y: 570, width: 210, height: 26 });
  const merged = field.acroField.dict;
  for (const [key, value] of field.acroField.getWidgets()[0].dict.entries()) {
    if (key !== name('Parent')) merged.set(key, value);
  }
  merged.delete(name('Kids'));
  merged.set(name('DV'), PDFString.of('Original code'));
  page.node.Annots().set(0, field.ref);
  const { context } = pdf;
  const root = context.obj({ Type: name('StructTreeRoot'), ParentTreeNextKey: 1 });
  const rootRef = context.register(root);
  const label = context.register(context.obj({
    Type: name('StructElem'), S: name('Form'), P: rootRef, Pg: page.ref, Alt: PDFString.of('Route code'),
    K: { Type: name('OBJR'), Obj: field.ref, Pg: page.ref },
  }));
  root.set(name('K'), context.obj([label]));
  root.set(name('ParentTree'), context.register(context.obj({ Nums: [0, label] })));
  merged.set(name('StructParent'), context.obj(0));
  pdf.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  pdf.catalog.set(name('StructTreeRoot'), rootRef);
  return pdf.save({ updateFieldAppearances: false });
}

export async function arrangeFormPdf() {
  const pdf = await PDFDocument.load(await resetFormPdf());
  const form = pdf.getForm();
  const page = pdf.getPage(1);
  const name = PDFName.of;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const { context } = pdf;
  page.node.set(name('UserUnit'), context.obj(1.25));
  for (const [label, value, x, y, width, height] of [
    ['Packing code', 'PACK 018', 214, 119, 172, 24],
    ['Dock reference', 'DOCK 42', 382, 143, 112, 21],
  ]) {
    const field = form.createTextField(label);
    field.setText(value);
    field.addToPage(page, { x, y, width, height, rotate: degrees(90), font });
  }
  const dropdown = form.getDropdown('dispatch.window');
  dropdown.acroField.setOptions([
    { value: PDFString.of('AM'), display: PDFHexString.fromText('早班窗口') },
    { value: PDFString.of('PM'), display: PDFHexString.fromText('晚班窗口') },
  ]);
  const widgetRef = dropdown.acroField.Kids().get(1);
  context.lookup(widgetRef, PDFDict).set(name('StructParent'), context.obj(0));
  const root = context.obj({ Type: name('StructTreeRoot'), ParentTreeNextKey: 1 });
  const rootRef = context.register(root);
  const tag = context.register(context.obj({
    Type: name('StructElem'), S: name('Form'), P: rootRef, Pg: page.ref, Alt: PDFString.of('Dispatch window'),
    K: { Type: name('OBJR'), Obj: widgetRef, Pg: page.ref },
  }));
  root.set(name('K'), context.obj([tag]));
  root.set(name('ParentTree'), context.register(context.obj({ Nums: [0, tag] })));
  pdf.catalog.set(name('StructTreeRoot'), rootRef);
  pdf.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  page.node.addAnnot(context.register(context.obj({
    Type: name('Annot'), Subtype: name('Link'), Rect: [528, 390, 552, 468],
    A: { S: name('URI'), URI: PDFString.of('https://example.com/routing') },
  })));
  return pdf.save({ updateFieldAppearances: false });
}

export async function privacyPdf({ xfa = true } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const text = PDFString.of;
  const register = (dictionary) => context.register(context.obj(dictionary));
  const first = pdf.addPage([405, 550]);
  const second = pdf.addPage([515, 400]);
  second.setRotation(degrees(90));
  second.setCropBox(15, 21, 480, 350);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  first.drawText('Public release proof', { x: 33, y: 492, size: 22, font });
  first.drawText('A public link and the delivery form follow.', { x: 33, y: 449, size: 13, font });
  second.drawText('Unchanged reference page', { x: 60, y: 316, size: 18, font });
  pdf.setTitle('Synthetic internal case');
  pdf.setAuthor('Synthetic project owner');
  const identifier = PDFHexString.of('895EF3263E835DA5CB980ED2658A8DEE');
  context.trailerInfo.ID = context.obj([identifier, identifier]);
  context.lookup(context.trailerInfo.Info, PDFDict).set(name('CaseOwner'), text('INTERNAL-CUSTOM'));
  const metadata = (value) => context.register(context.flateStream(
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:proof="urn:fixture" proof:note="' +
    value + '"/></rdf:RDF></x:xmpmeta>', { Type: name('Metadata'), Subtype: name('XML') }));
  pdf.catalog.set(name('Metadata'), metadata('INTERNAL-CATALOG-XMP'));
  second.node.set(name('Metadata'), metadata('INTERNAL-PAGE-XMP'));
  const modified = text('D:20260102030405Z');
  const piece = (value) => context.obj({ ProofEditor: { LastModified: modified,
    Private: context.register(context.flateStream(value)) } });
  pdf.catalog.set(name('PieceInfo'), piece('INTERNAL-CATALOG-APP'));
  second.node.set(name('PieceInfo'), piece('INTERNAL-PAGE-APP'));
  second.node.set(name('LastModified'), modified);
  const seal = context.register(context.flateStream('q 0.16 0.43 0.30 rg 0 0 39 9 re f Q', {
    Type: name('XObject'), Subtype: name('Form'), BBox: context.obj([0, 0, 39, 9]), Resources: context.obj({}),
    LastModified: modified, PieceInfo: piece('INTERNAL-FORM-APP'),
  }));
  first.node.setXObject(name('PublicSeal'), seal);
  first.node.addContentStream(context.register(context.flateStream('q 1 0 0 1 34 393 cm /PublicSeal Do Q')));

  const field = pdf.getForm().createTextField('Case number');
  field.setText('KEEP-081');
  field.addToPage(first, { x: 36, y: 317, width: 165, height: 25, font });
  if (xfa) {
    const xfaTemplate = context.register(context.flateStream('<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="INTERNAL-XFA-ALTERNATE"/></template>'));
    pdf.catalog.lookup(name('AcroForm'), PDFDict).set(name('XFA'), context.obj([text('template'), xfaTemplate]));
  }
  const action = register({ Type: name('Action'), S: name('JavaScript'), JS: text('/* Local inspection fixture. */') });
  pdf.catalog.set(name('OpenAction'), action);
  first.node.set(name('AA'), context.obj({ O: action }));
  field.acroField.dict.set(name('AA'), context.obj({ V: action }));
  const link = register({ Type: name('Annot'), Subtype: name('Link'), Rect: [31, 435, 260, 467], Border: [0, 0, 0],
    A: { S: name('URI'), URI: text('https://example.org/release'), Next: action } });
  first.node.addAnnot(link);
  pdf.catalog.set(name('Names'), context.obj({ JavaScript: { Names: [text('Fixture script'), action] } }));

  const note = register({ Type: name('Annot'), Subtype: name('Text'), Rect: [268, 371, 285, 388],
    Contents: text('INTERNAL-REVIEW'), T: text('Synthetic reviewer') });
  const reply = register({ Type: name('Annot'), Subtype: name('Text'), Rect: [272, 367, 287, 387],
    Contents: text('INTERNAL-REPLY'), IRT: note, RT: name('R'), F: 32 });
  const popup = register({ Type: name('Annot'), Subtype: name('Popup'), Rect: [190, 290, 380, 377], Parent: note });
  context.lookup(note, PDFDict).set(name('Popup'), popup);
  const highlight = register({ Type: name('Annot'), Subtype: name('Highlight'), Rect: [32, 488, 228, 516],
    QuadPoints: [32, 516, 228, 516, 32, 488, 228, 488], Contents: text('INTERNAL-HIGHLIGHT-REVIEW'), C: [1, .83, .18], F: 4 });
  const grouped = register({ Type: name('Annot'), Subtype: name('Underline'), Rect: [31, 441, 249, 462],
    QuadPoints: [31, 462, 249, 462, 31, 441, 249, 441], IRT: highlight, RT: name('Group'),
    Contents: text('INTERNAL-GROUP-REVIEW'), C: [.25, .55, .42], F: 4 });
  const hiddenStamp = register({ Type: name('Annot'), Subtype: name('Stamp'), Rect: [287, 259, 365, 288],
    Contents: text('INTERNAL-HIDDEN-STAMP'), F: 2 });
  const printOnly = register({ Type: name('Annot'), Subtype: name('Square'), Rect: [283, 219, 329, 246],
    Contents: text('INTERNAL-PRINT-ONLY'), C: [.3, .48, .59], F: 36 });
  for (const annotation of [note, reply, popup, highlight, grouped, hiddenStamp, printOnly]) first.node.addAnnot(annotation);
  const embedded = context.register(context.flateStream('INTERNAL-PAGE-ATTACHMENT'));
  const spec = register({ Type: name('Filespec'), F: text('page-note.txt'), EF: { F: embedded } });
  second.node.set(name('AF'), context.obj([spec]));
  second.node.addAnnot(register({ Type: name('Annot'), Subtype: name('FileAttachment'), FS: spec, Rect: [310, 280, 330, 300] }));
  second.node.addAnnot(register({ Type: name('Annot'), Subtype: name('Link'), Rect: [90, 305, 113, 328], Border: [0, 0, 0],
    A: { S: name('GoToE'), F: spec, D: [0, name('Fit')], T: { R: name('C'), N: text('page-note.txt') } } }));
  await pdf.attach(new TextEncoder().encode('INTERNAL-DOCUMENT-ATTACHMENT'), 'notes.txt');
  first.node.set(name('Thumb'), context.register(context.flateStream(new Uint8Array([250, 250, 250]), {
    Type: name('XObject'), Subtype: name('Image'), Width: 1, Height: 1, BitsPerComponent: 8, ColorSpace: name('DeviceRGB'),
  })));

  const visible = register({ Type: name('OCG'), Name: text('Published layer') });
  const hidden = register({ Type: name('OCG'), Name: text('Internal draft layer') });
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [visible, hidden], D: { BaseState: name('ON'), OFF: [hidden], Order: [visible, hidden] } }));
  first.node.Resources().set(name('Properties'), context.obj({ Public: visible, Draft: hidden }));
  for (const [layer, word, y] of [['Public', 'Keep visible layer', 246], ['Draft', 'INTERNAL DRAFT LAYER TEXT', 215]]) {
    first.pushOperators(PDFOperator.of('BDC', [name('OC'), name(layer)]));
    first.drawText(word, { x: 34, y, size: 15, font });
    first.pushOperators(endMarkedContent());
  }
  const tree = register({ Type: name('StructTreeRoot') });
  context.lookup(tree, PDFDict).set(name('K'), register({ Type: name('StructElem'), S: name('Figure'), P: tree, Pg: first.ref,
    Alt: text('INTERNAL-ACCESSIBILITY-TEXT') }));
  pdf.catalog.set(name('StructTreeRoot'), tree);
  pdf.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  return pdf.save({ updateFieldAppearances: false });
}

export async function cjkPdf(text = '搜索词：红叶、湖边') {
  const document = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const page = document.getPage(0);
  const { context } = document;
  const base = PDFName.of('STSong-Light');
  const descriptor = context.register(context.obj({ Type: PDFName.of('FontDescriptor'), FontName: base, Ascent: 752, Descent: -271,
    CapHeight: 737, Flags: 6, FontBBox: [-25, -254, 1000, 880], ItalicAngle: 0, StemV: 58 }));
  const cid = context.register(context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('CIDFontType0'), BaseFont: base, DW: 1000,
    FontDescriptor: descriptor, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 0 } }));
  const font = context.register(context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type0'), BaseFont: base,
    Encoding: PDFName.of('UniGB-UCS2-H'), DescendantFonts: [cid] }));
  page.node.setFontDictionary(PDFName.of('TextCJK'), font);
  const ucs2 = Buffer.from(text, 'utf16le').swap16().toString('hex');
  page.node.addContentStream(context.register(context.flateStream(`BT /TextCJK 18 Tf 24 326 Td <${ucs2}> Tj ET`)));
  const notes = document.getForm().createTextField('Notes');
  notes.enableMultiline();
  notes.addToPage(page, { x: 25, y: 9, width: 186, height: 39 });
  return document.save();
}

export async function detectableFormPdf({ existing = false } = {}) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const ink = rgb(.10, .15, .14);
  const stroke = rgb(.33, .40, .37);
  function draw(page, map, prefix) {
    const point = (x, y) => map.point(x, y);
    function text(value, x, y, size = 11) {
      page.drawText(value, { ...point(x, y), rotate: degrees(map.angle), size, font, color: ink });
    }
    function rule(x, y, to, end = y) {
      page.drawLine({ start: point(x, y), end: point(to, end), color: stroke, thickness: .65 });
    }
    function rect(x, y, width, height) {
      const origin = point(x, y);
      page.drawRectangle({ ...origin, rotate: degrees(map.angle), width, height, borderWidth: .7, borderColor: stroke });
    }
    text(prefix + ' work order', 40, 729, 25);
    text('Enter the details before dispatch.', 40, 704);
    rule(40, 680, 540);
    text('Contact name:', 40, 643);
    rule(154, 639, 540);
    text('Email address:', 40, 600);
    rect(154, 590, 386, 26);
    text('Phone:', 40, 556);
    text('____________________________', 154, 556, 16);
    rect(42, 506, 13, 13);
    text('Notify by email', 65, 508);
    text('Access level:', 40, 468);
    page.drawCircle({ ...point(164, 473), size: 6, borderWidth: .7, borderColor: stroke });
    text('Standard', 178, 468);
    page.drawCircle({ ...point(299, 473), size: 6, borderWidth: .7, borderColor: stroke });
    text('Escorted', 313, 468);
    text('Site notes', 40, 426);
    rect(40, 287, 500, 123);
    text('Reference key (example only)', 40, 245);
    rect(40, 146, 500, 72);
    for (const y of [170, 194]) rule(40, y, 540);
    for (const x of [190, 340]) rule(x, 146, x, 218);
    text('Code', 56, 200);
    text('Example', 202, 200);
    text('Status', 352, 200);
    text('Record ID', 40, 86);
    rect(154, 77, 155, 24);
  }
  const front = document.addPage([580, 780]);
  draw(front, { point: (x, y) => ({ x, y }), angle: 0 }, 'Field services');
  if (existing) {
    const field = document.getForm().createTextField('Record ID');
    field.setText('EXISTING-31');
    field.addToPage(front, { x: 155, y: 78, width: 153, height: 22, font, borderWidth: 0 });
  }
  const turned = document.addPage([810, 640]);
  turned.setCropBox(15, 21, 780, 580);
  turned.setRotation(degrees(90));
  draw(turned, { point: (x, y) => ({ x: 795 - y, y: 21 + x }), angle: 90 }, 'Equipment');
  return document.save();
}

export async function fillableWorkOrderPdf() {
  const document = await PDFDocument.create();
  const form = document.getForm();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const color = rgb(.17, .29, .24);
  const label = (page, text, x, y, size = 12, rotate = 0) =>
    page.drawText(text, { x, y, size, rotate: degrees(rotate), font, color });
  const widget = (x, y, width, height, rotation = 0) => ({ x, y, width, height, rotate: degrees(rotation), font,
    borderWidth: .8, borderColor: rgb(.54, .65, .59), backgroundColor: rgb(.96, .98, .97) });
  const first = document.addPage([420, 550]);
  label(first, 'Service request', 35, 506, 26);
  label(first, 'CONTACT AND FOLLOW-UP', 35, 469, 12);
  label(first, 'Case identifier', 35, 421);
  const caseId = form.createTextField('Case identifier');
  caseId.setText('AUTO-017');
  caseId.enableReadOnly();
  caseId.addToPage(first, widget(164, 410, 213, 24));
  label(first, 'Applicant', 35, 373);
  const applicant = form.createTextField('Applicant');
  applicant.enableRequired();
  applicant.setMaxLength(32);
  applicant.setText('Initial draft');
  applicant.addToPage(first, widget(164, 362, 213, 24));
  label(first, 'Processing', 35, 314);
  const processing = form.createDropdown('Processing');
  processing.addOptions(['Standard', 'Expedited', 'Deferred']);
  processing.select('Standard');
  processing.addToPage(first, widget(164, 303, 213, 24));
  label(first, 'Needs follow-up', 61, 256);
  form.createCheckBox('Needs follow-up').addToPage(first, widget(36, 252, 17, 17));
  const [ident, person, queue, followup] = first.node.Annots().asArray();
  first.node.set(PDFName.of('Annots'), document.context.obj([ident, queue, followup, person]));
  first.node.set(PDFName.of('Tabs'), PDFName.of('R'));
  label(first, 'Continue with the site details after the instructions page.', 35, 198, 10);

  const instructions = document.addPage([420, 550]);
  label(instructions, 'Instructions', 35, 506, 26);
  label(instructions, 'Confirm site details with the local coordinator.', 35, 456);

  const final = document.addPage([570, 478]);
  final.setCropBox(18, 26, 530, 420);
  final.setRotation(degrees(90));
  const turn = (x, y) => ({ x: 548 - y, y: 26 + x });
  const rotatedLabel = (text, x, y, size) => {
    const target = turn(x, y);
    label(final, text, target.x, target.y, size, 90);
  };
  const turnedWidget = (x, y, w, h) => {
    const target = turn(x, y);
    return widget(target.x, target.y, w, h, 90);
  };
  rotatedLabel('Site details', 34, 485, 26);
  rotatedLabel('Applicant', 34, 440);
  applicant.addToPage(final, turnedWidget(163, 430, 216, 24));
  rotatedLabel('Site access', 34, 386);
  const access = form.createRadioGroup('Site access');
  access.addOptionToPage('Public', final, turnedWidget(163, 377, 17, 17));
  access.addOptionToPage('Escorted', final, turnedWidget(271, 377, 17, 17));
  rotatedLabel('Public', 189, 383, 11);
  rotatedLabel('Escorted', 295, 383, 11);
  access.select('Public');
  rotatedLabel('Visit notes', 34, 331);
  const notes = form.createTextField('Visit notes');
  notes.enableMultiline();
  notes.addToPage(final, turnedWidget(34, 220, 345, 94));
  rotatedLabel('Custom code', 34, 178);
  const code = form.createDropdown('Custom code');
  code.addOptions(['A1', 'B2']);
  code.enableEditing();
  code.select('A1');
  code.addToPage(final, turnedWidget(163, 166, 216, 25));
  rotatedLabel('Dispatch areas', 34, 120);
  const areas = form.createOptionList('Dispatch areas');
  areas.addOptions(['North', 'South', 'West']);
  areas.enableMultiselect();
  areas.select(['North']);
  areas.addToPage(final, turnedWidget(163, 56, 216, 77));
  final.node.set(PDFName.of('Tabs'), PDFName.of('A'));
  return document.save();
}

export async function formTabOrderPdf() {
  const pdf = await PDFDocument.load(await fillableWorkOrderPdf());
  const { context } = pdf;
  const name = PDFName.of;
  const first = pdf.getPage(0);
  const recipient = pdf.getPage(2);
  first.node.Annots().insert(2, context.register(context.obj({
    Type: name('Annot'), Subtype: name('Link'), Rect: [35, 180, 195, 198],
    A: { S: name('URI'), URI: PDFString.of('https://example.com/instructions') },
  })));
  recipient.node.set(name('Tabs'), name('R'));
  recipient.node.set(name('UserUnit'), context.obj(1.25));
  const root = context.obj({ Type: name('StructTreeRoot'), ParentTreeNextKey: 2 });
  const rootRef = context.register(root);
  const form = pdf.getForm();
  const widgetRefs = [form.getTextField('Visit notes').acroField.Kids().get(0), form.getTextField('Applicant').acroField.Kids().get(1)];
  const tags = widgetRefs.map((ref, index) => {
    context.lookup(ref, PDFDict).set(name('StructParent'), context.obj(index));
    return context.register(context.obj({ Type: name('StructElem'), S: name('Form'), P: rootRef, Pg: recipient.ref,
      K: { Type: name('OBJR'), Obj: ref, Pg: recipient.ref } }));
  });
  root.set(name('K'), context.obj(tags));
  root.set(name('ParentTree'), context.register(context.obj({ Nums: tags.flatMap((tag, index) => [index, tag]) })));
  pdf.catalog.set(name('StructTreeRoot'), rootRef);
  pdf.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  return pdf.save({ updateFieldAppearances: false });
}

export async function bookmarkedPdf({ count = 0, pageCount = 8 } = {}) {
  const document = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const { context } = document;
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 2; index < pageCount; index++) {
    const page = document.addPage([560, 740]);
    if (index === 4) {
      page.drawText('BOOKMARK CONTROL 5', { x: 152, y: 150, rotate: degrees(90), size: 21, font });
      page.drawText('Field review • Page with a rotated crop', { x: 183, y: 150, rotate: degrees(90), size: 12, font, color: rgb(.15, .4, .28) });
    } else page.drawText(`BOOKMARK CONTROL ${index + 1}`, { x: 46, y: 666, size: 26, font });
  }
  const pages = document.getPages();
  pages[4].setCropBox(15, 20, 530, 700);
  pages[4].setRotation(degrees(90));
  const name = PDFName.of;
  const named = PDFString.of('project-checks');
  document.catalog.set(name('Names'), context.obj({ Dests: { Names: [named, [pages[1].ref, name('XYZ'), 40, 200, 2]] } }));
  function branch(parent, index, items) {
    const entries = items.map(({ title, fields }) => context.obj({ Title: PDFHexString.fromText(title), Parent: parent, ...fields }));
    const refs = entries.map((entry) => context.register(entry));
    index.set(name('First'), refs[0]);
    index.set(name('Last'), refs.at(-1));
    for (let i = 0; i < entries.length; i++) {
      if (i > 0) entries[i].set(name('Prev'), refs[i - 1]);
      if (i < entries.length - 1) entries[i].set(name('Next'), refs[i + 1]);
      if (items[i].children) {
        branch(refs[i], entries[i], items[i].children);
        entries[i].set(name('Count'), context.obj(items[i].closed ? -items[i].children.length : items[i].children.length));
      }
    }
  }
  const root = context.obj({ Type: name('Outlines') });
  const rootRef = context.register(root);
  const items = count ? Array.from({ length: count }, (_, index) => ({
    title: `Reference ${String(index + 1).padStart(4, '0')}`,
    fields: { Dest: [pages[index % pages.length].ref, name('Fit')] },
  })) : [
    { title: 'Field guide', fields: { Dest: [pages[0].ref, name('Fit')] }, children: [
      { title: 'Quick checks', fields: { Dest: named } },
      { title: '交付记录', fields: { Dest: [pages[4].ref, name('Fit')] } },
    ] },
    { title: 'Source documentation', fields: { A: { S: name('URI'), URI: PDFString.of('https://example.com/guide') } } },
    { title: 'Appendix', fields: { Dest: [pages[7].ref, name('Fit')] } },
  ];
  branch(rootRef, root, items);
  root.set(name('Count'), context.obj(count || 5));
  document.catalog.set(name('Outlines'), rootRef);
  return document.save();
}

// Synthetic duplicate across page text, UTF-16 strings, a URI slug, a note
// and two representations of a form answer. The safe field must survive.
export async function redactionPrivacyPdf({ body = true, author = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const secret = 'Quorvane Telbisk';
  const page = pdf.addPage([565, 750]);
  page.drawText('Public statement', { x: 45, y: 700, size: 15 });
  if (body) {
    page.drawText(secret, { x: 48, y: 645, size: 14 });
    pdf.addPage([565, 750]).drawText(secret, { x: 51, y: 665, size: 12 });
  }
  if (author) pdf.setAuthor(secret);
  const register = (entry) => context.register(context.obj(entry));
  const outlines = register({ Type: 'Outlines', Count: 1 });
  const heading = register({ Title: PDFHexString.fromText('Signed by ' + secret), Parent: outlines, Dest: [page.ref, name('Fit')] });
  for (const key of ['First', 'Last']) context.lookup(outlines).set(name(key), heading);
  pdf.catalog.set(name('Outlines'), outlines);
  page.node.addAnnot(register({ Type: 'Annot', Subtype: 'Link', Rect: [30, 500, 193, 530],
    A: { S: 'URI', URI: PDFString.of('https://example.org/profiles/quorvane-tel%62isk') } }));
  page.node.addAnnot(register({ Type: 'Annot', Subtype: 'Text', Rect: [345, 300, 366, 323],
    Contents: PDFHexString.fromText('Call ' + secret), T: PDFString.of('Reviewer') }));
  const form = pdf.getForm();
  for (const [fieldName, value, y] of [['witness', secret, 375], ['reference', 'Public record', 283]]) {
    const field = form.createTextField(fieldName);
    field.setText(value);
    field.addToPage(page, { x: 36, y, width: 215, height: 26 });
  }
  return pdf.save();
}
