import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { signatureReportEvidence } from '../src/pdf/signature-report-client.js';
import { createSignatureReport, signatureReportDigests } from '../src/pdf/signature-report.js';

const signal = new AbortController().signal;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex').toUpperCase();

function reportInput(rows) {
  return {
    verification: {
      checkedAt: '2026-11-17T08:00:00.000Z',
      anchors: [{ subject: 'Local test root', issuer: 'Test issuer', fingerprint: 'A'.repeat(64), bytes: [35, 20] }],
      results: [{
        signature: { id: 'S1', fieldName: 'Approval field', subFilter: 'adbe.pkcs7.detached' },
        integrity: 'verified', trust: 'chain', trustAnchor: 'A'.repeat(64), signedEnd: 10, laterRevisions: 1, extraBytes: 5,
      }],
    },
    review: { value: { entries: new Map([['S1', {
      locations: [{ page: 1 }], certification: 3, review: { verdict: 'forbidden', revisions: [{ number: 2, unexplained: 1, rows }] },
    }]]) } },
    inventoryCount: 33, allowCopy: true, includeContent: true, language: 'en', recordedDate: () => undefined,
  };
}

test('hashes the whole source and each exact signed prefix across streaming chunks', async () => {
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const offsets = [bytes.length - 2, 3, 3, 2 * 1024 * 1024 + 7];
  const found = await signatureReportDigests(new Blob([bytes]), offsets, signal);
  assert.equal(found.size, 4);
  for (const offset of new Set([...offsets, bytes.length])) {
    assert.equal(found.get(offset), sha256(bytes.subarray(0, offset)));
  }
  await assert.rejects(signatureReportDigests(new Blob([bytes]), offsets, AbortSignal.abort()), { name: 'AbortError' });
});

test('includes private revision excerpts only with both authorization and opt-in', () => {
  const input = reportInput([
    { kind: 'field', title: 'Private field', values: ['Original entry', 'New entry'], places: [{ page: 1 }] },
    { kind: 'annotation', detail: 'Private comment', places: [{ page: 2 }] },
    { kind: 'rotation', values: [0, 90], places: [{ page: 1 }] },
  ]);
  const preview = (changes) => signatureReportEvidence({ ...input, ...changes });
  const chosen = preview({});
  assert.equal(chosen.anchors[0].bytes, undefined);
  assert.deepEqual(chosen.signatures[0].revisions[0].rows[0].values, ['Original entry', 'New entry']);
  assert.match(JSON.stringify(chosen), /Private comment/);
  const sensitive = /Original entry|New entry|Private comment/;
  assert.doesNotMatch(JSON.stringify(preview({ includeContent: false })), sensitive);
  const restricted = preview({ allowCopy: false });
  assert.doesNotMatch(JSON.stringify(restricted), /Approval field|Private field/);
  assert.doesNotMatch(JSON.stringify(restricted), sensitive);
  assert.deepEqual(restricted.signatures[0].revisions[0].rows[2].values, [0, 90]);
  assert.deepEqual(restricted.signatures[0].revisions[0].rows[2].pages, [1]);
});

test('writes searchable paginated evidence with an index linked to signature details', async () => {
  const bytes = Buffer.from('0123456789more\n');
  const source = new File([bytes], 'Source sample.pdf');
  const revisions = Array.from({ length: 49 }, (_, i) => ({
    kind: 'field', title: 'Reviewed field ' + (i + 1), values: ['Before value ' + (i + 1), 'After value ' + (i + 1)],
    verdict: 'forbidden', places: [{ page: 1 }],
  }));
  const data = await createSignatureReport(source, signatureReportEvidence(reportInput(revisions)), signal);
  const loader = getDocument({ data, verbosity: 0 });
  try {
    const pdf = await loader.promise;
    assert.equal((await pdf.getMetadata()).info.Creator, 'FellowEra');
    assert.ok(pdf.numPages >= 4);
    const outline = await pdf.getOutline();
    assert.deepEqual(outline.map(({ title }) => title), [
      'Verification overview', 'Findings by signature', 'Signature 1 · Approval field', 'Trust certificates selected for this check',
    ]);
    const page = await pdf.getPage(1);
    const links = (await page.getAnnotations()).filter(({ subtype }) => subtype === 'Link');
    assert.equal(links.length, 1);
    assert.deepEqual(links[0].dest, outline[2].dest);
    const content = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const { items } = await (await pdf.getPage(i)).getTextContent();
      assert.ok(items.some(({ str }) => str.includes('FellowEra')));
      content.push(items.map((item) => item.str).join(' '));
    }
    const all = content.join(' ');
    for (const label of ['1 of 33 signatures checked', 'Later changes exceed signature permissions',
      'Outside signature permissions', 'Reviewed field 49', 'After value 49', 'Local test root',
      '1 change lacks a confirmed page or field location', sha256(bytes), sha256(bytes.subarray(0, 10))]) {
      assert.ok(all.includes(label), label);
    }
  } finally { await loader.destroy(); }
});
