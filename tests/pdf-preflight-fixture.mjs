import {
  PDFArray, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, PDFString, StandardFonts, TextRenderingMode,
  beginText, concatTransformationMatrix, degrees, drawObject, endMarkedContent, endText, popGraphicsState, pushGraphicsState, rgb,
  setFontAndSize, setTextMatrix, setTextRenderingMode, showText,
} from 'pdf-lib';
import { writePdfTree } from '../src/pdf/pdf-object-graph.js';

const name = PDFName.of;
const xmpWrapper = (children) => '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
  '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' + children + '</rdf:RDF></x:xmpmeta>';

export function sampleClaims(extra = '') {
  return xmpWrapper('<rdf:Description rdf:about="" xmlns:a="http://www.aiim.org/pdfa/ns/id/" a:part="2" a:conformance="B"' +
    ' xmlns:ua="http://www.aiim.org/pdfua/ns/id/" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<ua:part>1</ua:part><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Dispatch handover</rdf:li></rdf:Alt></dc:title>' +
    extra + '</rdf:Description>');
}

export async function makePreflightFixture() {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const archive = pdf.addPage([350, 520]);
  const fonts = pdf.addPage([350, 520]);
  const base = await pdf.embedFont(StandardFonts.Helvetica);
  const silent = await pdf.embedFont(StandardFonts.Courier);
  const unused = await pdf.embedFont(StandardFonts.TimesRoman);
  const visible = archive.node.newFontDictionary(base.name, base.ref);
  const invisible = archive.node.newFontDictionary(silent.name, silent.ref);
  archive.node.newFontDictionary(unused.name, unused.ref);

  const treeRef = context.nextRef();
  const createTag = (role, mcid) => context.register(context.obj({
    Type: 'StructElem', S: role, P: treeRef, Pg: archive.ref, K: mcid,
  }));
  const earlier = createTag('P', 0);
  const heading = createTag('H1', 1);
  const parentTree = context.register(context.obj({ Nums: [0, [earlier, heading]] }));
  context.assign(treeRef, context.obj({ Type: 'StructTreeRoot', K: [heading, earlier], ParentTree: parentTree }));
  catalog.set(name('StructTreeRoot'), treeRef);
  catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  catalog.set(name('Lang'), PDFString.of('en'));
  catalog.set(name('ViewerPreferences'), context.obj({ DisplayDocTitle: true }));
  archive.node.set(name('StructParents'), context.obj(0));
  catalog.set(name('Metadata'), context.register(context.stream(Buffer.from(sampleClaims()), { Type: 'Metadata', Subtype: 'XML' })));

  const taggedText = (role, id, value, y) => {
    archive.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name(role), context.obj({ MCID: id })]),
      beginText(), setFontAndSize(visible, 18), setTextMatrix(1, 0, 0, 1, 30, y), showText(base.encodeText(value)),
      endText(), endMarkedContent());
  };
  taggedText('P', 0, 'Second paragraph in the declared order', 400);
  taggedText('H1', 1, 'First heading in the declared order', 455);
  archive.pushOperators(pushGraphicsState(), beginText(), setFontAndSize(invisible, 14),
    setTextRenderingMode(TextRenderingMode.Invisible), showText(silent.encodeText('Invisible OCR')), endText(), popGraphicsState());
  const nested = context.register(context.flateStream('BT /FormFont 14 Tf 1 0 0 1 30 430 Tm (Nested form text) Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 350, 520], Resources: { Font: { FormFont: silent.ref } },
  }));
  fonts.pushOperators(drawObject(fonts.node.newXObject('AuditForm', nested)));
  return pdf.save();
}

export async function makeFigureDescriptionFixture() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Chart packet');
  const first = pdf.addPage([480, 660]);
  const second = pdf.addPage([480, 660]);
  first.setCropBox(30, 45, 390, 550);
  first.setRotation(degrees(90));
  const { catalog, context } = pdf;
  first.node.set(name('UserUnit'), context.obj(1.25));
  const root = context.nextRef();
  const packet = context.nextRef();
  const notes = context.nextRef();
  const tag = (role, parent, members, details = {}) => context.register(context.obj({ Type: 'StructElem', S: role, P: parent, K: members, ...details }));
  const opening = tag('H1', packet, 0, { Pg: first.ref });
  const openingChart = tag('TransitChart', packet, [1, { Type: 'MCR', Pg: first.ref, MCID: 2 }], { Pg: first.ref });
  const oldChart = tag('Figure', packet, 3, { Pg: first.ref, Alt: PDFString.of('Earlier regional total'),
    A: [{ O: 'Layout', BBox: [223, 384, 362, 486] }] });
  const writtenLabel = tag('Figure', notes, 0, { ActualText: PDFString.of('Station P7') });
  const chartForm = context.register(context.flateStream('/Figure <</MCID 0>> BDC .13 .29 .57 rg 0 0 253 110 re f EMC', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 253, 110], Resources: {}, StructParents: 2,
  }));
  const laterChart = tag('Figure', notes, { Type: 'MCR', Stm: chartForm, MCID: 0 });
  const last = tag('P', notes, 2);
  context.assign(notes, context.obj({ Type: 'StructElem', S: 'Sect', P: packet, Pg: second.ref, K: [writtenLabel, laterChart, last] }));
  context.assign(packet, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: [opening, openingChart, oldChart, notes] }));
  const parentTree = context.register(context.obj({ Nums: [0, [opening, openingChart, openingChart, oldChart], 1, [writtenLabel, null, last], 2, [laterChart]] }));
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: [packet], ParentTree: parentTree, ParentTreeNextKey: 3,
    RoleMap: { TransitChart: 'Figure' } }));
  catalog.set(name('StructTreeRoot'), root);
  catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  catalog.set(name('Lang'), PDFString.of('en'));
  first.node.set(name('StructParents'), context.obj(0));
  second.node.set(name('StructParents'), context.obj(1));

  function marked(page, role, mcid, paint) {
    page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name(role), context.obj({ MCID: mcid })]));
    paint();
    page.pushOperators(endMarkedContent());
  }
  const green = rgb(.12, .42, .34);
  const blue = rgb(.13, .29, .57);
  marked(first, 'H1', 0, () => first.drawText('Transit report', { x: 64, y: 551, size: 24 }));
  marked(first, 'TransitChart', 1, () => first.drawRectangle({ x: 65, y: 386, width: 47, height: 95, color: green }));
  marked(first, 'TransitChart', 2, () => first.drawRectangle({ x: 125, y: 386, width: 63, height: 144, color: green }));
  marked(first, 'Figure', 3, () => first.drawRectangle({ x: 224, y: 385, width: 135, height: 99, color: blue }));
  marked(second, 'Figure', 0, () => second.drawText('Station P7', { x: 56, y: 555, size: 20 }));
  second.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 66, 386),
    drawObject(second.node.newXObject('StationFigure', chartForm)), popGraphicsState());
  marked(second, 'P', 2, () => second.drawText('Source schedule', { x: 66, y: 321, size: 18 }));
  second.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [62, 316, 210, 343], Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.org/schedule') } })));
  const field = pdf.getForm().createTextField('Route code');
  field.setText('00047');
  field.addToPage(second, { x: 62, y: 246, width: 100, height: 30 });
  return pdf.save();
}

export async function makeReadingOrderFixture() {
  const pdf = await PDFDocument.load(await makeFigureDescriptionFixture(), { updateMetadata: false });
  const tree = pdf.catalog.lookup(name('StructTreeRoot'));
  const packet = tree.lookup(name('K'), PDFArray).lookup(0);
  const children = packet.lookup(name('K'), PDFArray);
  const original = children.asArray();
  for (const [slot, index] of [2, 0, 1, 3].entries()) children.set(slot, original[index]);
  const notes = pdf.context.lookup(original[3]);
  notes.set(name('K'), pdf.context.register(notes.lookup(name('K'), PDFArray)));
  return pdf.save({ updateFieldAppearances: false });
}

export async function makeTableHeaderFixture({ extraIdentifiers = 0, spacedHeaders = false } = {}) {
  const pdf = await PDFDocument.load(await makeFigureDescriptionFixture(), { updateMetadata: false });
  const { context, catalog } = pdf;
  const pages = pdf.getPages();
  const tree = catalog.lookup(name('StructTreeRoot'));
  const packetRef = tree.lookup(name('K'), PDFArray).get(0);
  const packet = context.lookup(packetRef);
  const parents = tree.lookup(name('ParentTree')).lookup(name('Nums'), PDFArray);
  const numbers = [parents.lookup(1), parents.lookup(3)];
  const table = context.nextRef();
  const head = context.nextRef();
  const body = context.nextRef();
  const terms = context.register(context.obj({ O: 'Table', Short: PDFString.of('Period') }));
  const columnId = PDFString.of('period-header');
  const rowId = PDFHexString.fromText('route-header');
  // Write the reference differently from its IDTree key. Whitespace inside hex strings is optional.
  const references = spacedHeaders ? [
    PDFHexString.of(rowId.asString().match(/../gu).join('\r\n')),
    PDFHexString.of('70 65 72\t69 6F 64 2D 68 65 61 64 65 72'),
  ] : [rowId, columnId];
  const ids = [];

  function row(parent, pageIndex, y, entries) {
    const rowRef = context.nextRef();
    const page = pages[pageIndex];
    const cells = entries.map(({ x, width, role, text, structure = {}, identity }) => {
      const id = numbers[pageIndex].size();
      const bbox = context.obj({ O: 'Layout', BBox: [x, y, x + width, y + 29] });
      const cell = context.register(context.obj({ Type: 'StructElem', S: role, P: rowRef, Pg: page.ref, K: id,
        A: context.register(context.obj([bbox, 1, terms])), R: 1, ...structure, ...(identity ? { ID: identity } : {}) }));
      if (identity) ids.push([identity, cell]);
      numbers[pageIndex].push(cell);
      page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name(role), context.obj({ MCID: id })]));
      page.drawRectangle({ x, y, width, height: 29, color: role === 'TH' ? rgb(.89, .94, .9) : rgb(.97, .97, .96),
        borderColor: rgb(.53, .58, .55), borderWidth: .6 });
      page.drawText(text, { x: x + 7, y: y + 9, size: 10 });
      page.pushOperators(endMarkedContent());
      return cell;
    });
    context.assign(rowRef, context.obj({ Type: 'StructElem', S: 'TR', P: parent, Pg: page.ref, K: cells }));
    return rowRef;
  }

  const top = row(head, 0, 302, [
    { x: 63, width: 100, role: 'TH', text: 'Route label' },
    { x: 163, width: 203, role: 'TH', text: 'Daily totals', identity: columnId, structure: { C: 'AcrossTwo' } },
  ]);
  const early = row(body, 0, 273, [
    { x: 63, width: 100, role: 'TH', text: 'Route 77', identity: rowId, structure: { C: 'DownTwo' } },
    { x: 163, width: 97, role: 'TD', text: '00047', structure: {
      A: [{ O: 'Layout', BBox: [163, 273, 260, 302] }, { O: 'Table', Headers: [PDFString.of('missing-header')] }],
    } },
    { x: 260, width: 106, role: 'TD', text: '122' },
  ]);
  const late = row(body, 1, 190, [
    { x: 163, width: 97, role: 'TD', text: '00105', structure: {
      A: [{ O: 'Layout', BBox: [163, 190, 260, 219] }, { O: 'Table', Headers: references }],
    } },
    { x: 260, width: 106, role: 'TD', text: '190' },
  ]);
  context.assign(head, context.obj({ Type: 'StructElem', S: 'THead', P: table, K: [top] }));
  context.assign(body, context.obj({ Type: 'StructElem', S: 'TBody', P: table, K: [early, late] }));
  context.assign(table, context.obj({ Type: 'StructElem', S: 'Table', P: packetRef, T: PDFString.of('Daily passenger report'), K: [head, body] }));
  packet.lookup(name('K'), PDFArray).push(table);
  for (let index = 0; index < extraIdentifiers; index++) {
    const identity = index === 0 ? PDFString.of('FellowEra table header 1') : PDFHexString.fromText(`Section ${index}`);
    const section = context.register(context.obj({ Type: 'StructElem', S: 'Sect', P: packetRef, Pg: pages[0].ref, ID: identity }));
    packet.lookup(name('K'), PDFArray).push(section);
    ids.push([identity, section]);
  }
  ids.sort(([left], [right]) => Buffer.compare(Buffer.from(left.asBytes()), Buffer.from(right.asBytes())));
  tree.set(name('IDTree'), writePdfTree(context, 'Names', ids));
  tree.set(name('ClassMap'), context.obj({
    AcrossTwo: { O: 'Table', ColSpan: 2 }, DownTwo: { O: 'Table', RowSpan: 2 },
  }));
  return pdf.save({ updateFieldAppearances: false });
}

export async function makeFieldDescriptionFixture() {
  const pdf = await PDFDocument.load(await makeFigureDescriptionFixture(), { updateMetadata: false });
  const [first, second] = pdf.getPages();
  const { context, catalog } = pdf;
  const form = pdf.getForm();
  const group = form.createRadioGroup('Dispatch.route');
  group.addOptionToPage('Local', first, { x: 68, y: 282, width: 23, height: 23 });
  group.addOptionToPage('Regional', second, { x: 210, y: 252, width: 23, height: 23 });
  group.select('Local');
  const radioWidgets = group.acroField.getWidgets();
  radioWidgets[0].dict.set(name('TU'), PDFString.of('Local placement prompt'));
  radioWidgets[1].dict.set(name('TU'), PDFString.of('Regional placement prompt'));

  const contact = form.createTextField('Dispatch.contact');
  contact.setText('00189');
  contact.addToPage(second, { x: 70, y: 172, width: 118, height: 27 });
  const control = contact.acroField.getWidgets()[0].dict;
  const controlRef = context.getObjectRef(control);
  const tree = catalog.lookup(name('StructTreeRoot'));
  const packet = tree.lookup(name('K'), PDFArray).get(0);
  const tags = context.lookup(packet).lookup(name('K'), PDFArray);
  const tag = context.register(context.obj({ Type: 'StructElem', S: 'Form', P: packet, Pg: second.ref,
    Alt: PDFString.of('Enter the contact number with leading zeros'), K: { Type: 'OBJR', Obj: controlRef } }));
  tags.push(tag);
  const entries = tree.lookup(name('ParentTree')).lookup(name('Nums'), PDFArray);
  entries.push(context.obj(3));
  entries.push(tag);
  tree.set(name('ParentTreeNextKey'), context.obj(4));
  control.set(name('StructParent'), context.obj(3));

  const hidden = form.createTextField('Hidden reserve');
  hidden.addToPage(first, { x: 203, y: 160, width: 100, height: 30 });
  hidden.acroField.getWidgets()[0].dict.set(name('F'), context.obj(2));
  const trimmed = form.createTextField('Outside crop');
  trimmed.addToPage(first, { x: 432, y: 210, width: 38, height: 25 });
  return pdf.save();
}

export async function makeControlDescriptionFixture() {
  const pdf = await PDFDocument.load(await makeFieldDescriptionFixture(), { updateMetadata: false });
  const [first, second] = pdf.getPages();
  const { context, catalog } = pdf;
  catalog.set(name('Version'), name('2.0'));
  const claims = sampleClaims('<ua:rev>2024</ua:rev>').replace('<ua:part>1', '<ua:part>2').replace(' a:part="2" a:conformance="B"', '');
  catalog.set(name('Metadata'), context.register(context.flateStream(claims, { Type: 'Metadata', Subtype: 'XML' })));
  const root = catalog.lookup(name('StructTreeRoot'));
  const packet = root.lookup(name('K'), PDFArray).get(0);
  const tags = context.lookup(packet).lookup(name('K'), PDFArray);
  const entries = root.lookup(name('ParentTree')).lookup(name('Nums'), PDFArray);
  const group = pdf.getForm().getRadioGroup('Dispatch.route').acroField;
  const [local, regional] = group.getWidgets().map((widget) => widget.dict);
  function bind(control, page, index, options) {
    const own = context.nextRef();
    const parent = options.artifact
      ? context.register(context.obj({ Type: 'StructElem', S: 'Artifact', P: packet, K: [own] }))
      : packet;
    const children = [{ Type: 'OBJR', Obj: context.getObjectRef(control), Pg: page.ref }];
    if (options.label) {
      const { label, x, y, mcid } = options;
      children.unshift(context.register(context.obj({ Type: 'StructElem', S: 'Lbl', Pg: page.ref, P: own, K: mcid })));
      const pageParents = context.lookup(entries.get(page === first ? 1 : 3));
      while (pageParents.size() <= mcid) pageParents.push(context.obj(null));
      pageParents.set(mcid, children[0]);
      page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name('Lbl'), context.obj({ MCID: mcid })]));
      page.drawText(label, { x, y, size: 13 });
      page.pushOperators(endMarkedContent());
    }
    context.assign(own, context.obj({ Type: 'StructElem', S: 'Form', P: parent, Pg: page.ref, K: children }));
    tags.push(options.artifact ? parent : own);
    entries.push(context.obj(index));
    entries.push(own);
    control.set(name('StructParent'), context.obj(index));
  }
  bind(local, first, 4, { label: 'Local service', x: 102, y: 287, mcid: 4 });
  bind(regional, second, 5, { label: 'Regional service', x: 247, y: 259, mcid: 3 });
  local.set(name('AA'), context.obj({ U: { S: 'Named', N: 'NextPage' } }));
  const sample = pdf.getForm().createTextField('Decorative sample');
  sample.addToPage(second, { x: 69, y: 120, width: 118, height: 27 });
  bind(sample.acroField.getWidgets()[0].dict, second, 6, { artifact: true });
  root.set(name('ParentTreeNextKey'), context.obj(7));
  return pdf.save();
}
