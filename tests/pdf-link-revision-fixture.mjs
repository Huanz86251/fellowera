import assert from 'node:assert/strict';
import { degrees, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { appendPdfRevision } from '../src/pdf/edit/incremental-revision.js';
import { printedWebLinksFixture } from './pdf-printed-web-links-fixture.mjs';

const name = PDFName.of;

export async function regeneratedLinkPagePdf({ stream = false } = {}) {
  const pdf = await PDFDocument.load(await printedWebLinksFixture(), { updateMetadata: false });
  const stamp = new Date('2026-01-01T12:00:00Z');
  await pdf.attach(Uint8Array.from([5, 20, 0, 4]), 'retained-link-source.bin', { creationDate: stamp, modificationDate: stamp });
  const { context } = pdf;
  const [page] = pdf.getPages();
  const active = PDFRef.of(page.ref.objectNumber, 1);
  const kids = page.node.Parent().Kids();
  assert.equal(kids.get(0), page.ref);
  kids.set(0, active);
  for (const ref of page.node.Annots().asArray()) context.lookup(ref, PDFDict).set(name('P'), active);

  const outlines = context.register(context.obj({ Type: 'Outlines', Count: 1 }));
  const bookmark = context.register(context.obj({ Title: PDFString.of('Station register'), Parent: outlines, Dest: [active, 'Fit'] }));
  const root = context.lookup(outlines, PDFDict);
  root.set(name('First'), bookmark);
  root.set(name('Last'), bookmark);
  pdf.catalog.set(name('Outlines'), outlines);
  context.delete(page.ref);
  context.assign(active, page.node);

  const base = await pdf.save({ useObjectStreams: stream, updateFieldAppearances: false });
  const reopened = await PDFDocument.load(base, { updateMetadata: false });
  const second = reopened.getPage(1);
  second.setRotation(degrees(180));
  return appendPdfRevision(base, reopened.context, [[second.ref, second.node]]);
}
