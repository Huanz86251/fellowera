import { readFileSync } from 'node:fs';
import { webLocales } from '../src/app/web-locales.js';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fillMessage } from '../src/shared/fill-message.js';
import { signatureReportContent } from '../src/pdf/signature-report-content.js';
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
    inventoryCount: 33, allowCopy: true, includeContent: true, recordedDate: () => undefined,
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
  const content = signatureReportContent(source, signatureReportEvidence(reportInput(revisions)),
    (_, en, values) => fillMessage(en, values), 'en-US');
  const data = await createSignatureReport(source, structuredClone(content), signal);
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

test('uses the selected locale for report headings, findings and counts across web languages', async context => {
  context.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.origin, 'https://local.example');
    assert.match(url.pathname, /^\/engines\/pdf-edit\/Noto[\w-]+\.(?:otf|ttf)$/u);
    return new Response(readFileSync('public' + url.pathname));
  });
  const source = new File(['0123456789more\n'], 'Sample.pdf');
  const input = reportInput([{ kind: 'field', fieldKind: 'checkbox', values: ['Off', 'Yes'], places: [] }]);
  for (const { id, base, tag } of webLocales) {
    const messages = id === base ? {} :
      JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).messages;
    const t = (zh, en, values) => {
      const label = id === 'zh' ? zh : id === 'en' ? en : messages[en];
      assert.ok(label, id + ' ' + en);
      const text = fillMessage(label, values);
      assert.doesNotMatch(text, /\{[a-z]+\}/u, id + ' ' + en);
      return text;
    };
    const content = signatureReportContent(source, signatureReportEvidence(input), t, tag);
    assert.equal(content.title, t('PDF 签名核验报告', 'PDF signature verification report'));
    assert.ok(content.summary.some(({ text }) => text?.includes('33')), id);
    assert.ok(content.sections[0].title.includes('Approval field'), id);
    assert.ok(content.sections[0].lines.some(({ text }) => text?.includes(t('已勾选', 'Checked'))), id);
    const data = await createSignatureReport(source, content, signal, 'https://local.example/');
    const reading = getDocument({ data, verbosity: 0 });
    try {
      const doc = await reading.promise;
      assert.equal((await doc.getMetadata()).info.Title, content.title, id);
      assert.equal((await doc.getOutline())[0].title, content.summaryTitle, id);
      const page = await doc.getPage(1);
      const text = (await page.getTextContent()).items.map(item => item.str).join('');
      assert.doesNotMatch(text, /\[U\+[0-9A-F]+\]/u, id);
      assert.ok(text.includes('Sample.pdf'), id);
    } finally { await reading.destroy(); }
  }
});
