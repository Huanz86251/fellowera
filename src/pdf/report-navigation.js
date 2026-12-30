import { degrees, PDFHexString, PDFName } from 'pdf-lib';

const name = PDFName.of;
const destination = ({ page, top, view }) => view ?? (top == null ? [page.ref, name('Fit')] : [page.ref, name('XYZ'), null, top, null]);

// The report layout already uses the displayed size. Override inherited page-tree geometry.
export function insertReportPage(pdf, index, width, height) {
  const page = pdf.insertPage(index, [width, height]);
  page.setRotation(degrees(0));
  page.setCropBox(0, 0, width, height);
  return page;
}

export function linkReportPage(page, target, rectangle, { label, quads } = {}) {
  const { context } = page.node;
  const ref = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rectangle,
    Border: [0, 0, 0], Dest: destination(target),
    ...(label && { Contents: PDFHexString.fromText(label) }), ...(quads?.length && { QuadPoints: quads }) }));
  page.node.addAnnot(ref);
  return ref;
}

export function bookmarkReport(pdf, entries) {
  if (!entries.length) return;
  const { context } = pdf;
  const refs = entries.map(() => context.nextRef());
  const root = context.register(context.obj({ Type: 'Outlines', First: refs[0], Last: refs.at(-1), Count: refs.length }));
  entries.forEach(({ title, target }, i) => {
    context.assign(refs[i], context.obj({
      Title: PDFHexString.fromText(title), Parent: root, Dest: destination(target),
      ...(refs[i - 1] && { Prev: refs[i - 1] }), ...(refs[i + 1] && { Next: refs[i + 1] }),
    }));
  });
  pdf.catalog.set(name('Outlines'), root);
}
