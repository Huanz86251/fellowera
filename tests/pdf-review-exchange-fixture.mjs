import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';
import { openQpdf } from '../src/pdf/qpdf-engine.js';

export const reviewIdentifier = '115ef0e43163dc7162a24ae527aa07f1';
export const externalXfdf = (annotations, id = reviewIdentifier, revision = id) => '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><f href="Shift report.pdf"/>' +
  (id ? '<ids original="' + id + '"' + (revision ? ' modified="' + revision + '"' : '') + '/>' : '') +
  '<annots>' + annotations + '</annots></xfdf>';

export const reviewPlacementId = '2ebb354f4837d8e762a9a6542ad36f14';
export const reviewPlacementComment = '<text page="1" name="sampler-check-01" rect="60,345,80,365" icon="Comment" flags="print">' +
  '<contents>Check the sampling method on this sheet.</contents></text>';

export async function reviewPlacementPdf() {
  const pdf = await PDFDocument.create();
  const date = new Date('2026-05-15T09:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const heading of ['Cover', 'Methods', 'Results']) {
    const page = pdf.addPage([360, 480]);
    page.drawText('QA ' + heading, { x: 84, y: 350, font, size: 22 });
  }
  pdf.context.trailerInfo.ID = pdf.context.obj([PDFHexString.of(reviewPlacementId), PDFHexString.of(reviewPlacementId)]);
  return pdf.save({ useObjectStreams: false });
}

export async function reorderedReviewPlacementPdf(source) {
  const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
  const qpdf = await openQpdf(wasm);
  qpdf.FS.writeFile('/source.pdf', source);
  qpdf.FS.writeFile('/reordered.pdf', Uint8Array.of());
  try {
    const changed = qpdf.withDiagnostics(['/source.pdf', '--suppress-recovery', '--pages', '.', '1,3,2', '--', '/reordered.pdf']);
    if (changed.status !== 0) throw new Error(changed.stderr);
    return qpdf.FS.readFile('/reordered.pdf');
  } finally {
    qpdf.FS.unlink('/source.pdf');
    qpdf.FS.unlink('/reordered.pdf');
  }
}

export const continuedReview = externalXfdf([
  '<text page="1" name="original-note" title="工长" rect="148,228,168,248" icon="Comment" flags="print,nozoom,norotate"><contents>已有讨论</contents></text>',
  '<text page="1" name="added-reply" title="陈雨" rect="148,228,168,248" inreplyto="original-note" creationdate="D:20240423152213+05\'00\'"><contents>北区复查完成</contents></text>',
  '<text page="1" name="added-state" title="陈雨" rect="148,228,168,248" inreplyto="original-note" statemodel="Review" state="Completed" flags="hidden,noview"/>',
  '<highlight page="1" name="added-mark" title="林青" rect="130,329,282,347" coords="130,347,282,347,130,329,282,329" color="#dc9b12" opacity="0.48" flags="print"><contents>核对原文</contents></highlight>',
  '<text page="1" name="mark-reply" title="陈雨" rect="130,329,150,349" inreplyto="added-mark"><contents>已核对第二行</contents></text>',
  '<ink page="0" name="added-ink" title="林青" rect="90,370,142,404" color="#184bab" width="2" flags="print"><inklist><gesture>92,400;113,374;140,400</gesture></inklist><contents>手写核对</contents></ink>',
  '<square page="0" name="added-square" title="林青" rect="170,360,248,405" color="#194a91" width="2" flags="print"><contents>框选压力值</contents></square>',
  '<line page="0" name="added-line" title="林青" rect="168,297,246,325" color="#19714c" start="170,300" end="244,322" width="2" flags="print"><contents>划线</contents></line>',
  '<link page="1" name="unsafe-link" rect="165,279,185,297"><OnActivation><Action><URI Name="https://example.invalid/external-content"/></Action></OnActivation></link>',
  '<text page="1" name="outside" rect="0,0,20,20"><contents>Outside crop</contents></text>',
  '<text page="1" name="missing-parent" rect="148,228,168,248" inreplyto="absent"><contents>Missing parent</contents></text>',
  '<text page="90" name="missing-page" rect="148,228,168,248"><contents>Missing page</contents></text>',
].join(''));

export async function reviewExchangePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage([500, 640]);
  const second = doc.addPage([500, 640]);
  first.drawText('Shift report', { x: 64, y: 565, font, size: 22 });
  first.drawText('Verify the pressure and valve readings', { x: 85, y: 386, font, size: 13 });
  second.setCropBox(39, 75, 407, 501);
  second.setRotation(degrees(90));
  second.drawText('North station inspection', { x: 105, y: 505, font, size: 23 });
  second.drawText('Confirm the pressure readings', { x: 130, y: 331, font, size: 14 });
  second.drawText('Unchanged adjacent row', { x: 130, y: 297, font, size: 14 });
  const field = doc.getForm().createTextField('Packet reference');
  field.setText('S-007');
  field.addToPage(first, { x: 90, y: 180, width: 150, height: 24, font });
  const note = doc.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [148, 228, 168, 248], P: second.ref, F: 28, Name: 'Comment',
    NM: PDFString.of('original-note'), T: PDFHexString.fromText('工长'), Contents: PDFHexString.fromText('已有讨论'),
    CreationDate: PDFString.of('D:20231216132211Z'),
  });
  second.node.addAnnot(doc.context.register(note));
  doc.context.trailerInfo.ID = doc.context.obj([PDFHexString.of(reviewIdentifier), PDFHexString.of(reviewIdentifier)]);
  return doc.save();
}

export async function reviewInteriorColorPdf({ reviewer = false } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  context.trailerInfo.ID = context.obj([
    PDFHexString.of('a0027f40d51e367a89d01d2fcac80935'),
    PDFHexString.of('cb010b838617449da431f59009ffb35a'),
  ]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([280, 260]).drawText('Original dispatch control P1', { x: 38, y: 197, size: 16, font });
  const page = pdf.addPage([380, 360]);
  page.setCropBox(16, 24, 338, 316);
  page.setRotation(degrees(90));
  page.drawText('Verify the pressure stencil P2', { x: 47, y: 299, size: 15, font });
  page.drawText('Both markers and seals remain editable', { x: 45, y: 100, size: 12, font });

  function root(nm, x, y, color, contents) {
    const w = 84;
    const h = 68;
    const ap = context.register(context.flateStream(
      'q 0 g 3 w ' + color.join(' ') + ' rg 1.5 1.5 81 65 re B Q\n',
      { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, w, h], Resources: {} },
    ));
    const annotation = context.register(context.obj({
      Type: 'Annot', Subtype: 'Square', P: page.ref, F: 4,
      NM: PDFHexString.fromText(nm), T: PDFHexString.fromText('测试队列'),
      Contents: PDFHexString.fromText(contents),
      Rect: [x, y, x + w, y + h], C: [0, 0, 0], IC: color, BS: { W: 3, S: 'S' }, CA: 1, AP: { N: ap },
    }));
    page.node.addAnnot(annotation);
    return annotation;
  }

  function note(nm, x, y, contents, parent) {
    page.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Text', P: page.ref, F: 32,
      NM: PDFHexString.fromText(nm), T: PDFHexString.fromText('平交 站'),
      Contents: PDFHexString.fromText(contents),
      Rect: [x, y, x + 18, y + 18], Name: 'Comment',
      IRT: parent, RT: 'R',
    })));
  }

  const fill = reviewer ? [0.15, 0.8, 0.2] : [0.9, 0.15, 0.1];
  const focus = root('stencil-focus-148', 54, 157, fill, 'Upper flange clearance');
  const peer = root('calibration-peer-014', 185, 157, [0.1, 0.2, 0.9], 'Second gauge clearance');
  if (reviewer) {
    note('reply-for-green-stencil', 75, 172, 'Only approve the green revision', focus);
    note('reply-for-peer', 196, 172, 'Gauge physically verified', peer);
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
