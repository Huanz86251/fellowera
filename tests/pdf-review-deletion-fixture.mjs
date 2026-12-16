import { PDFDocument, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { reviewHandoffPdf } from './pdf-review-copy-fixture.mjs';

const key = PDFName.of;
export const reviewDeletionNames = {
  root: 'Check layout before approval.',
  reply: '核对完成，保留链接。',
  sibling: 'Independent writable reply',
};
const kinds = ['root', 'group', 'reply', 'state', 'popup'];
const protection = { group: 128, reply: 128, state: 64, popup: 128 };

export async function reviewDeletionPdf(protectedKind) {
  const pdf = await PDFDocument.load(await reviewHandoffPdf({ unicode: true }), { updateMetadata: false });
  const { context } = pdf;
  const first = pdf.getPage(0);
  const annotations = first.node.Annots().asArray()
    .filter((ref) => context.lookup(ref).get(key('Subtype')) !== key('Widget'));
  for (const [index, ref] of annotations.entries()) {
    const item = context.lookup(ref);
    const kind = kinds[index];
    item.set(key('NM'), PDFString.of('review-delete-' + kind));
    if (kind === 'state') {
      item.set(key('StateModel'), PDFString.of('Review'));
      item.set(key('State'), PDFString.of('Completed'));
    }
    if (kind === protectedKind) item.set(key('F'), PDFNumber.of(item.lookup(key('F')).asNumber() | protection[kind]));
  }
  first.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Text', P: first.ref, Rect: [36, 469, 56, 489], F: 34, IRT: annotations[0], RT: 'R',
    NM: PDFString.of('review-delete-sibling'), Contents: PDFString.of(reviewDeletionNames.sibling),
  })));
  const date = new Date('2025-02-03T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  return pdf.save({ updateFieldAppearances: false, useObjectStreams: false });
}
