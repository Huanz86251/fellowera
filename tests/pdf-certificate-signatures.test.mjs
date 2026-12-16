import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readLocalCertificates, verifyDetachedCms } from '../src/pdf/signature-cms.js';
import { appendedRevisionPath, retainsSignedPrefix, signedRange, verifiedByteSpans } from '../src/pdf/signature-ranges.js';
import { signatureFixtures, tamperedApproval } from './pdf-certificate-fixture.mjs';

const date = new Date('2026-11-16T00:00:00Z');
const sample = (name) => readFile(new URL(name, signatureFixtures));

test('matches each appended revision to the exact opened signed base', () => {
  const base = { index: 1, xrefOffset: 31, end: 43 };
  const first = { index: 2, xrefOffset: 53, end: 66 };
  const second = { index: 3, xrefOffset: 72, end: 89 };
  const snapshot = { chainValid: true, revisions: [{ index: 0, xrefOffset: 11, end: 25 }, base, first, second] };
  assert.deepEqual(appendedRevisionPath(snapshot, base, 44, 89), [first, second]);
  assert.equal(appendedRevisionPath(snapshot, { ...base, xrefOffset: 30 }, 44, 89), null);
  assert.equal(appendedRevisionPath(snapshot, base, 44, 88), null);
  assert.equal(appendedRevisionPath({ ...snapshot, chainValid: false }, base, 44, 89), null);
  assert.equal(appendedRevisionPath({ ...snapshot, revisions: [snapshot.revisions[0], base, second] }, base, 44, 89), null);
  assert.equal(appendedRevisionPath({ ...snapshot, revisions: [snapshot.revisions[0], base, first, { ...second, xrefOffset: 65 }] }, base, 44, 89), null);
});

async function inspect(bytes, check) {
  const file = new Blob([bytes]);
  const loader = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await loader.promise;
    const signatures = await pdf.getSignatures();
    for (const signature of signatures) {
      const payload = await pdf.getSignatureData(signature.id);
      const range = signedRange(signature.byteRange, file.size);
      const data = await verifiedByteSpans(file, range, payload);
      assert.ok(data, 'The PDF.js byte spans must cover a complete signed revision');
      await check({ signature, range, file, payload, data });
    }
    return signatures;
  } finally { await loader.destroy(); }
}

test('verifies detached CMS without assigning trust and matches a separately supplied DER signer', async () => {
  const signer = await sample('signer.cer');
  const fingerprint = createHash('sha256').update(signer).digest('hex').toUpperCase();
  const anchors = await readLocalCertificates([new Blob([signer])], date);
  const signatures = await inspect(await sample('approved.pdf'), async ({ signature, range, file, payload, data }) => {
    const result = await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, [], date);
    assert.equal(result.integrity, 'verified');
    assert.equal(result.certificate.fingerprint, fingerprint);
    assert.equal(result.certificate.subject, 'Maya Chen');
    assert.equal(result.trust, 'no-anchors');
    assert.equal(range.end, file.size);
    const trusted = await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, anchors, date);
    assert.equal(trusted.trust, 'matched');
    assert.equal(trusted.trustAnchor, fingerprint);
  });
  assert.equal(signatures.length, 1);
});

test('verifies both incremental signatures and builds each certificate path to a supplied CA', async () => {
  const anchor = await readLocalCertificates([new Blob([await sample('trusted-root.pem')])], date);
  const unrelated = await readLocalCertificates([new Blob([await sample('certification-root.pem')])], date);
  const differentSigner = await readLocalCertificates([new Blob([await sample('signer.cer')])], date);
  const previous = await sample('approved.pdf');
  const signatures = await inspect(await sample('reviewed.pdf'), async ({ signature, range, file, payload, data }) => {
    const result = await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, [...unrelated, ...anchor], date);
    assert.equal(result.integrity, 'verified');
    assert.equal(result.trust, 'chain');
    assert.equal(result.trustAnchor, anchor[0].fingerprint);
    assert.equal(result.hash, 'SHA-256');
    if (result.certificate.subject === 'Maya Chen') {
      assert.equal(signature.modificationsAfterSignature, 1);
      assert.deepEqual(Buffer.from(await file.slice(0, range.end).arrayBuffer()), previous);
    } else {
      assert.equal(result.certificate.subject, 'Jon Reyes');
      assert.equal(signature.subFilter, 'ETSI.CAdES.detached');
      assert.equal(signature.modificationsAfterSignature, 0);
      assert.equal((await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, differentSigner, date)).trust, 'unknown');
    }
  });
  assert.equal(signatures.length, 2);
});

test('rejects changed signed bytes and distinguishes unsupported signature formats', async () => {
  await inspect(await tamperedApproval(), async ({ signature, payload, data }) => {
    assert.deepEqual(await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, [], date),
      { integrity: 'invalid', issue: 'digest', hash: 'SHA-256' });
    assert.deepEqual(await verifyDetachedCms(payload.pkcs7, data, 'ETSI.RFC3161', [], date),
      { integrity: 'unsupported', issue: 'format' });
  });
});

test('requires the original signature string and complete PDF trailer within the signed ranges', async () => {
  assert.deepEqual(signedRange([1, 20, 25, 100], 125), { issue: 'range' });
  assert.deepEqual(signedRange([0, 20, 25, 101], 125), { issue: 'range' });
  assert.deepEqual(signedRange([0, 20, 25, 160 * 1024 * 1024], 200 * 1024 * 1024), { issue: 'size' });
  await inspect(await sample('approved.pdf'), async ({ range, file, payload }) => {
    const altered = new Uint8Array(await file.arrayBuffer());
    altered[range.gapStart + 1] = altered[range.gapStart + 1] === 48 ? 49 : 48;
    assert.equal(await verifiedByteSpans(new Blob([altered]), range, payload), null);
    const clipped = { ...range, remaining: range.remaining - 16, end: range.end - 16 };
    assert.equal(await verifiedByteSpans(file, clipped, { ...payload, data: [payload.data[0], payload.data[1].subarray(0, clipped.remaining)] }), null);
  });
});

test('reports current expiry separately from signed content and refuses invalid certificate inputs', async () => {
  await assert.rejects(readLocalCertificates([new Blob(['This is not a certificate.'])], date));
  const root = await readLocalCertificates([new Blob([await sample('trusted-root.pem')])], date);
  await inspect(await sample('approved.pdf'), async ({ signature, payload, data }) => {
    const expired = await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, root, new Date('2056-01-01'));
    assert.equal(expired.integrity, 'verified');
    assert.equal(expired.trust, 'expired');
  });
});

test('requires an exact original prefix before allowing any incremental output', async () => {
  const original = await sample('certified-review.pdf');
  const revised = await sample('certified-review-page-changed.pdf');
  const signal = new AbortController().signal;
  const file = new Blob([original]);
  assert.equal(await retainsSignedPrefix(file, revised, signal), true);
  assert.equal(await retainsSignedPrefix(file, original, signal), true);
  assert.equal(await retainsSignedPrefix(file, original.subarray(1), signal), false);
  const changed = Buffer.from(revised);
  changed[original.length - 1] ^= 1;
  assert.equal(await retainsSignedPrefix(file, changed, signal), false);
  await assert.rejects(retainsSignedPrefix(file, revised, AbortSignal.abort()), { name: 'AbortError' });
});

test('keeps prior certification integrity separate from a later page rewrite', async () => {
  await inspect(await sample('certified-review-page-changed.pdf'), async ({ signature, payload, data }) => {
    const anchor = await readLocalCertificates([new Blob([await sample('certification-root.pem')])], date);
    const result = await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, anchor, date);
    assert.equal(result.integrity, 'verified');
    assert.equal(result.trust, 'chain');
    assert.equal(signature.modificationsAfterSignature, 1);
  });
});
