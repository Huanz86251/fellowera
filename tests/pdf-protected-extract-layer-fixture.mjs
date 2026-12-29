import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { protectionArgs } from '../src/pdf/protection.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { layeredExtractionPdf } from './pdf-page-extract-layer-fixture.mjs';

export const protectedLayerExtractionPassword = 'Equipment fixture reader';

async function unlayeredPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (let page = 1; page <= 2; page++) {
    pdf.addPage([420, 560]).drawText(`Unlayered sheet ${page}`, { x: 45, y: 450, size: 18 });
  }
  return pdf.save({ useObjectStreams: false });
}

export async function protectedLayeredExtractionPdf({ layered = true, copy = true, unsupported = false, reversed = false } = {}) {
  const bytes = layered ? await layeredExtractionPdf({ unsupported, reversed }) : await unlayeredPdf();
  const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
  const qpdf = await openQpdf(wasm);
  const source = '/layer-test.pdf';
  const output = '/layer-test-protected.pdf';
  qpdf.FS.writeFile(source, bytes);
  const result = qpdf.withDiagnostics([...protectionArgs({
    openPassword: protectedLayerExtractionPassword, ownerPassword: 'Equipment fixture owner', print: 'full', edit: 'all', copy,
  }), source, output]);
  assert.deepEqual(result, { status: 0, stderr: '' });
  return qpdf.FS.readFile(output);
}
