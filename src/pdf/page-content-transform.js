import { PDFArray, PDFName, PDFRef, clip, concatTransformationMatrix, endPath, popGraphicsState, pushGraphicsState, rectangle } from 'pdf-lib';

const contentsKey = PDFName.of('Contents');

export function transformPageContents(page, matrix, { x, y, width, height }) {
  const { context } = page.doc;
  const original = page.node.get(contentsKey);
  const resolved = context.lookup(original);
  // Keep streams indirect so strict readers can decode the resulting Contents array.
  const contents = resolved instanceof PDFArray ? resolved.asArray() : resolved ?
    [original instanceof PDFRef ? original : context.register(resolved)] : [];
  const before = context.register(context.contentStream([pushGraphicsState(), concatTransformationMatrix(...matrix),
    rectangle(x, y, width, height), clip(), endPath()]));
  const after = context.register(context.contentStream([popGraphicsState()]));
  page.node.set(contentsKey, context.obj([before, ...contents, after]));
  page.node.delete(PDFName.of('Thumb'));
}
