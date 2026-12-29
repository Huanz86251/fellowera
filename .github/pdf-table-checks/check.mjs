import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { makeTableHeaderFixture } from '../../tests/pdf-preflight-fixture.mjs';
import { collectPreflightTables, planTableHeaders } from '../../src/pdf/preflight-tables.js';
import { writePreflightObjectCopy } from '../../src/pdf/preflight-object-copy.js';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';

const wasm = fileURLToPath(new URL('../../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const qpdf = await openQpdf(wasm);
const source = await makeTableHeaderFixture();
const pdf = await PDFDocument.load(source, { updateMetadata: false });
const review = collectPreflightTables(pdf, pdf.getPages(), { scope: new Set([1, 2]), review: true });
assert.equal(review.records.length, 1);
const [table] = review.records;
const [title, period, route, arrival] = table.cells;

function change(cell, edit) {
  return { table: table.path, path: cell.path, id: cell.id, role: cell.role, scope: cell.scope,
    headers: cell.headers?.map(({ key }) => key) ?? null, ...edit };
}

async function repair(scope, headers) {
  const changes = [
    change(title, { scope: 'Column' }), change(period, { scope: 'Column' }),
    change(route, { scope }), change(arrival, { headers }),
  ];
  const result = await writePreflightObjectCopy(qpdf, source, (doc, pages) => ({
    plans: [planTableHeaders(doc, pages, changes)], counts: { tableCells: changes.length },
  }));
  assert.equal(result.status, 'ready');
  return result.bytes;
}

// All three edits are legal. Only the first describes both headers and their intended scopes.
const links = [route.identity, period.identity];
const samples = {
  before: source,
  after: await repair('Row', links),
  wrongScope: await repair('Column', links),
  missingLink: await repair('Row', [route.identity]),
};
stdout.write(JSON.stringify(samples, (key, value) =>
  value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value));
