import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { protectionArgs } from '../src/pdf/protection.js';
import { typedBookmarkDestinationsPdf } from './pdf-bookmark-destination-types-fixture.mjs';

export const typedLinkPassword = 'Ordinary synthetic navigation reader';

export async function typedLinkDestinationsPdf({ protectedReader = false } = {}) {
  const pdf = await PDFDocument.load(await typedBookmarkDestinationsPdf(), { updateMetadata: false });
  const { catalog, context } = pdf;
  catalog.set(PDFName.of('PageLayout'), PDFName.of('SinglePage'));
  pdf.getPage(0).node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [200, 90, 300, 105], Contents: PDFString.of('Legacy action C'),
    A: { S: 'GoTo', D: PDFName.of('twin-dest') },
  })));
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  if (!protectedReader) return bytes;
  const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
  const qpdf = await openQpdf(wasm);
  qpdf.FS.writeFile('/plain.pdf', bytes);
  const options = protectionArgs({ openPassword: typedLinkPassword, ownerPassword: 'Ordinary synthetic owner', print: 'none', edit: 'none', copy: false });
  assert.deepEqual(qpdf.withDiagnostics([...options, '/plain.pdf', '/protected.pdf']), { status: 0, stderr: '' });
  return qpdf.FS.readFile('/protected.pdf');
}
