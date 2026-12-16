import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { protectionArgs } from '../src/pdf/protection.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { inheritedPageTreePdf } from './pdf-page-reorder-fixture.mjs';

export const protectedReorderPassword = 'Local worksheet reader 2026';
const ownerPassword = 'Local worksheet permissions 2026';

export async function protectedPageReorderPdf({ assembly = true, fixedLabels = true } = {}) {
  const source = await inheritedPageTreePdf({ useObjectStreams: false, rotatedParent: true });
  const pdf = await PDFDocument.load(source, { updateMetadata: false });
  pdf.setCreationDate(new Date('2026-01-04T00:00:00Z'));
  pdf.setModificationDate(new Date('2026-01-04T00:00:00Z'));
  const { context, catalog } = pdf;
  const outline = context.obj({ Type: 'Outlines', Count: 1 });
  const parent = context.register(outline);
  const bookmark = context.register(context.obj({ Title: PDFString.of('Third physical sheet'), Parent: parent,
    Dest: [pdf.getPage(2).ref, 'Fit'] }));
  outline.set(PDFName.of('First'), bookmark);
  outline.set(PDFName.of('Last'), bookmark);
  catalog.set(PDFName.of('Outlines'), parent);
  if (!fixedLabels) catalog.delete(PDFName.of('PageLabels'));
  await pdf.attach(new Uint8Array([2, 6, 12]), 'fixture.dat');
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  qpdf.FS.writeFile('/plain.pdf', bytes);
  const options = protectionArgs({ openPassword: protectedReorderPassword, ownerPassword,
    print: 'full', edit: assembly ? 'pages' : 'none', copy: true });
  assert.deepEqual(qpdf.withDiagnostics([...options, '--preserve-unreferenced', '/plain.pdf', '/protected.pdf']), { status: 0, stderr: '' });
  return qpdf.FS.readFile('/protected.pdf');
}
