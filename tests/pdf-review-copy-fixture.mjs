import { PDFDocument, PDFHexString, PDFName, PDFString, rgb } from 'pdf-lib';
import { fillableWorkOrderPdf } from './pdf-fixture.mjs';

const name = PDFName.of;

export async function reviewHandoffPdf({ unicode = false, extra = 0 } = {}) {
  const document = await PDFDocument.load(await fillableWorkOrderPdf(), { updateMetadata: false });
  const { context } = document;
  const [first, second, third] = document.getPages();
  const add = (page, fields) => {
    const ref = context.register(context.obj({ Type: 'Annot', P: page.ref, ...fields }));
    page.node.addAnnot(ref);
    return ref;
  };
  function appearance(rectangle, commands, multiply = false) {
    return context.register(context.flateStream(commands, { Type: 'XObject', Subtype: 'Form', BBox: rectangle,
      Resources: multiply ? { ExtGState: { Blend: { Type: 'ExtGState', BM: 'Multiply', ca: .43, CA: .43 } } } : {} }));
  }

  const highlighter = [34, 465, 197, 481];
  const root = add(first, { Subtype: 'Highlight', Rect: highlighter, F: 4, C: [1, .81, .23], CA: .43,
    QuadPoints: [34, 481, 197, 481, 34, 465, 197, 465], T: PDFString.of('Morgan'),
    Contents: PDFString.of('Check layout before approval.'),
    AP: { N: appearance(highlighter, '/Blend gs 1 .81 .23 rg 34 465 163 16 re f', true) } });
  const underline = [34, 503, 211, 507];
  add(first, { Subtype: 'Underline', Rect: underline, F: 4, IRT: root, RT: 'Group',
    QuadPoints: [34, 507, 211, 507, 34, 503, 211, 503],
    AP: { N: appearance(underline, '.17 .45 .29 RG 1 w 34 505 m 211 505 l S') } });
  const reply = add(first, { Subtype: 'Text', Rect: [34, 467, 54, 487], F: 34, IRT: root, RT: 'R', T: PDFString.of('Lin'),
    Contents: PDFHexString.fromText(unicode ? '核对完成，保留链接。' : 'Checked the label and kept the link.') });
  add(first, { Subtype: 'Text', Rect: [34, 467, 54, 487], F: 34, IRT: reply, RT: 'R', StateModel: 'Review', State: 'Completed', T: PDFString.of('Lin') });
  const popup = add(first, { Subtype: 'Popup', Rect: [218, 462, 378, 520], Parent: root, F: 0 });
  context.lookup(root).set(name('Popup'), popup);

  add(second, { Subtype: 'Link', Rect: [31, 446, 331, 471], Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.org/review-handoff') } });
  add(second, { Subtype: 'Text', Rect: [355, 368, 378, 391], F: 4, T: PDFString.of('Morgan'),
    Contents: PDFHexString.fromText(unicode ? '收件人请填写下一页。' : 'The recipient should fill in the next page.') });
  add(second, { Subtype: 'Ink', Rect: [42, 248, 144, 286], F: 0, Subj: PDFString.of('Pencil line'), C: [.09, .25, .47], BS: { W: 2 },
    InkList: [[48, 255, 64, 273, 87, 263, 104, 279, 131, 271]] });
  add(third, { Subtype: 'Stamp', Rect: [155, 59, 210, 171], F: 4, Subj: PDFString.of('Handwritten signature'),
    AP: { N: appearance([0, 0, 112, 55], 'q .07 .18 .32 rg 6 14 m 28 45 33 8 50 21 c 65 36 68 14 82 27 c 90 35 101 42 108 37 c 92 38 84 20 71 20 c 59 11 53 29 47 18 c 29 8 28 36 6 14 c f Q') } });

  for (let index = 0; index < extra; index += 1) {
    const x = 35 + index * 22;
    const rect = [x, 201, x + 12, 221];
    add(second, { Subtype: 'Square', Rect: rect, F: 4, Subj: PDFString.of(`Proof mark ${index + 1}`),
      AP: { N: appearance(rect, `.18 .47 .33 RG ${x + 1} 202 10 18 re S`) } });
  }
  return document.save({ updateFieldAppearances: false });
}

export async function mixedReviewHandoffPdf() {
  const pdf = await PDFDocument.load(await reviewHandoffPdf(), { updateMetadata: false });
  const annotation = (page, kind) => pdf.getPage(page).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
    .find((dict) => dict.get(name('Subtype')) === name(kind));
  const highlight = annotation(0, 'Highlight');
  highlight.set(name('Subj'), PDFString.of('Mixed discussion highlight'));
  highlight.set(name('Contents'), PDFHexString.fromText('راجِع الخانة الثانية。核对'));
  annotation(0, 'Text').set(name('Contents'), PDFHexString.fromText('בדיקה 12 · जाँच पूरी करें'));
  annotation(1, 'Text').set(name('Contents'), PDFHexString.fromText('கையொப்பத்தைச் சரிபார்'));
  annotation(2, 'Stamp').set(name('Contents'), PDFHexString.fromText('Approved stamp. 核对完成。'));
  return pdf.save({ updateFieldAppearances: false });
}

export async function reviewPrintGroupPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  function square(page, rectangle, ink, flags, label, parent) {
    const width = rectangle[2] - rectangle[0];
    const height = rectangle[3] - rectangle[1];
    const stream = context.register(context.flateStream(ink + ' rg 0 0 ' + width + ' ' + height + ' re f', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], Resources: {},
    }));
    const ref = context.register(context.obj({ Type: 'Annot', Subtype: 'Square', P: page.ref, Rect: rectangle, F: flags,
      Subj: PDFString.of(label), AP: { N: stream }, ...(parent && { IRT: parent, RT: 'Group' }) }));
    page.node.addAnnot(ref);
    return ref;
  }
  const controls = [
    [36, 'Review with a print-only companion'],
    [38, 'Review with a fully hidden companion'],
    [4, 'Review with a visible companion'],
  ];
  for (const [index, [flags, label]] of controls.entries()) {
    const page = pdf.addPage([300, 260]);
    page.drawText('Inspection sheet ' + (index + 1), { x: 36, y: 235, size: 14 });
    page.drawRectangle({ x: 31, y: 28, width: 240, height: 16, color: rgb(.2, .58, .25) });
    const root = square(page, [36, 166, 96, 216], '0 .25 1', 4, label);
    square(page, [176, 166, 236, 226], '1 0 0', flags, 'Companion', root);
    square(page, [180, 88, 232, 120], '1 0 1', 36, 'Independent print-only witness');
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

// Legal whitespace can occur even between the two digits of one byte.
export async function wrappedDiscussionPdf() {
  const pdf = await PDFDocument.load(await reviewHandoffPdf(), { updateMetadata: false });
  const annotations = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
  const root = annotations.find((dict) => dict.get(name('Subtype')) === name('Highlight'));
  const reply = annotations.find((dict) => dict.get(name('Subtype')) === name('Text') && !dict.has(name('State')));
  const state = annotations.find((dict) => dict.has(name('State')));
  const wrap = (hex) => PDFHexString.of(hex.replace(/.{5}/gu, '$&\r\n\t '));
  const bytes = (text) => wrap(Buffer.from(text).toString('hex'));
  const text = (value) => wrap(PDFHexString.fromText(value).asString());
  root.set(name('T'), text('Renée Li'));
  root.set(name('Contents'), text('Leave 12 mm clear.'));
  root.set(name('Subj'), bytes('Page proof'));
  root.set(name('CreationDate'), bytes('D:20261221140200Z'));
  reply.set(name('Contents'), bytes('Margin confirmed.'));
  reply.set(name('M'), bytes('D:20261222170500Z'));
  state.set(name('State'), bytes('Completed'));
  state.set(name('StateModel'), bytes('Review'));
  return pdf.save({ updateFieldAppearances: false });
}
