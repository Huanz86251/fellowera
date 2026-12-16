import { endMarkedContent, PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFString, StandardFonts } from 'pdf-lib';
import { writeStructureParents } from '../src/pdf/tagged-page-objects.js';

function drawMarkedText(page, role, mcid, text, options, tagged = true) {
  if (tagged) page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of(role), page.doc.context.obj({ MCID: mcid })]));
  page.drawText(text, options);
  if (tagged) page.pushOperators(endMarkedContent());
}

export async function wordTaggedTablePdf({ tagged = true } = {}) {
  const pdf = await PDFDocument.create();
  const { catalog, context } = pdf;
  const name = PDFName.of;
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const root = context.nextRef();
  const document = context.nextRef();
  const table = context.nextRef();
  const parents = context.obj([]);
  function leaf(owner, role, text, x, y, options = {}) {
    const { size = 12, bold: emphasized, bounds, width, attributes } = options;
    const ref = context.nextRef();
    const mcid = parents.size();
    const properties = [bounds && { O: 'Layout', BBox: bounds, Width: width }, attributes && { O: 'Table', ...attributes }].filter(Boolean);
    const tag = context.obj({ Type: 'StructElem', S: role, P: owner, Pg: page.ref, ...(properties.length && { A: properties }) });
    if (text) {
      tag.set(name('K'), context.obj(mcid));
      parents.push(ref);
      drawMarkedText(page, role, mcid, text, { x, y, size, lineHeight: 13, font: emphasized ? bold : font }, tagged);
    }
    context.assign(ref, tag);
    return ref;
  }
  const heading = leaf(document, 'H1', 'Harbor Inspection Summary', 64, 722, { size: 26, bold: true });
  const introduction = leaf(document, 'P', 'The following rows record the morning equipment checks.', 64, 686);
  const rows = [
    [{ text: 'Area', at: 0, header: true }, { text: 'Readings', at: 1, across: 2, header: true }],
    [{ text: 'North quay', at: 0, down: 2, header: true }, { text: '00047', at: 1 }, { text: '7.2', at: 2 }],
    [{ text: '00105', at: 1 }, { text: '', at: 2 }],
    [{ text: 'South quay', at: 0, header: true }, { text: '00236', at: 1 }, { text: '12.8', at: 2 }],
  ];
  const positions = [64, 245, 395, 540];
  const nativeRows = rows.map((row, i) => {
    const ref = context.nextRef();
    const top = 640 - i * 25;
    const cells = row.map(({ text, at, across = 1, down = 1, header }) => leaf(ref, header ? 'TH' : 'TD', text,
      positions[at] + 5, top - 16, { bold: header, bounds: [positions[at], top - down * 25, positions[at + across], top],
        width: positions[at + across] - positions[at],
        attributes: { ...(across > 1 && { ColSpan: across }), ...(down > 1 && { RowSpan: down }),
          ...(header && { Scope: i === 0 ? 'Column' : 'Row' }) } }));
    context.assign(ref, context.obj({ Type: 'StructElem', S: 'TR', P: table, Pg: page.ref, K: cells }));
    return ref;
  });
  const following = leaf(document, 'P', 'Inspector notes remain editable after the table.', 64, 512);
  const link = leaf(document, 'Link', 'Inspection brief', 64, 477);
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [63, 475, 157, 491],
    Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/inspection') } })));
  if (tagged) {
    context.assign(table, context.obj({ Type: 'StructElem', S: 'Table', P: document, Pg: page.ref, K: nativeRows }));
    context.assign(document, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: [heading, introduction, table, following, link] }));
    const tree = context.obj({ Type: 'StructTreeRoot', K: document, ParentTreeNextKey: 1 });
    writeStructureParents(tree, new Map([[0, parents]]));
    context.assign(root, tree);
    catalog.set(name('StructTreeRoot'), root);
    catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
    catalog.set(name('Lang'), PDFString.of('en'));
    page.node.set(name('StructParents'), context.obj(0));
  }
  return pdf.save({ updateFieldAppearances: false });
}

export async function wordTaggedListPdf() {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const name = PDFName.of;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = Array.from({ length: 3 }, () => pdf.addPage([612, 792]));
  const parentTree = new Map(pages.map((page, index) => {
    page.node.set(name('StructParents'), context.obj(index));
    return [index, context.obj([])];
  }));
  pages[1].setCropBox(18, 24, 574, 738);
  const root = context.nextRef();
  const document = context.nextRef();
  const mainList = context.nextRef();
  function assign(ref, role, parent, page, kids, options = {}) {
    context.assign(ref, context.obj({ Type: 'StructElem', S: role, P: parent, K: kids, ...options, ...(page && { Pg: page.ref }) }));
    return ref;
  }
  function leaf(role, parent, pageIndex, text, x, y, href) {
    const ref = context.nextRef();
    const page = pages[pageIndex];
    const owners = parentTree.get(pageIndex);
    const mcid = owners.size();
    owners.push(ref);
    drawMarkedText(page, role, mcid, text, { x, y, font, size: 13 });
    let content = mcid;
    if (href) {
      const key = parentTree.size;
      const annotation = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', StructParent: key, P: page.ref,
        Rect: [x, y - 3, x + font.widthOfTextAtSize(text, 13), y + 13], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of(href) } }));
      page.node.addAnnot(annotation);
      parentTree.set(key, ref);
      content = [mcid, { Type: 'OBJR', Pg: page.ref, Obj: annotation }];
    }
    return assign(ref, role, parent, page, content);
  }
  function entry(parent, pageIndex, [label, text, href], x, y, nestedItems) {
    const item = context.nextRef(), body = context.nextRef(), paragraph = context.nextRef();
    const page = pages[pageIndex];
    const marker = leaf('Lbl', item, pageIndex, label, x, y);
    let wording;
    if (href) wording = assign(paragraph, 'P', body, page, [leaf('Link', paragraph, pageIndex, text, x + 45, y, href)]);
    else wording = leaf('P', body, pageIndex, text, x + 45, y);
    const parts = [wording];
    if (nestedItems) {
      const nested = context.nextRef();
      const children = nestedItems.map((child, index) => entry(nested, pageIndex, child, x + 45, y - 23 * (index + 1)));
      parts.push(assign(nested, 'L', body, page, children, { C: 'ChildNumbering' }));
    }
    return assign(item, 'LI', parent, page, [marker, assign(body, 'LBody', item, page, parts)]);
  }
  const before = leaf('P', document, 0, 'Checklist for reopening.', 54, 724);
  const main = [
    entry(mainList, 0, ['IV.', 'Check the site'], 54, 676, [['(a)', 'Entrance check'], ['(b)', 'Permit copy']]),
    entry(mainList, 1, ['V.', 'Inspect the fan'], 54, 696, [['(a)', 'Measure the clearance'], ['(b)', 'Open the readings', 'https://example.org/readings']]),
    entry(mainList, 2, ['VI.', 'File the summary'], 54, 702),
  ];
  function separate(scheme, row, y) {
    const ref = context.nextRef();
    return assign(ref, 'L', document, pages[2], [entry(ref, 2, row, 54, y)], { A: { O: 'List', ListNumbering: scheme } });
  }
  assign(mainList, 'L', document, null, main, { A: { O: 'List', ListNumbering: 'UpperRoman' } });
  const literal = separate('Decimal', ['00047', 'Keep the literal identifier.'], 640);
  const bullet = separate('Disc', ['•', 'Retain this loose note.'], 588);
  const after = leaf('P', document, 2, 'Stable wording after the list.', 54, 545);
  assign(document, 'Document', root, null, [before, mainList, literal, bullet, after]);
  const tree = context.obj({ Type: 'StructTreeRoot', K: document, ParentTreeNextKey: parentTree.size,
    ClassMap: { ChildNumbering: { O: 'List', ListNumbering: 'LowerAlpha' } } });
  writeStructureParents(tree, parentTree);
  context.assign(root, tree);
  catalog.set(name('StructTreeRoot'), root);
  catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  catalog.set(name('Lang'), PDFString.of('en'));
  return pdf.save({ updateFieldAppearances: false });
}
