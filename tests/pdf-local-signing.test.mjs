import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildDetachedCms, webCryptoSigner } from '@embedpdf/core-signature';
import { importSigningIdentities } from '../src/pdf/signing-identity.js';
import { readLocalCertificates, verifyDetachedCms } from '../src/pdf/signature-cms.js';

const fixtures = new URL('./fixtures/pdf-signing/', import.meta.url);
const sample = async (name) => new Blob([await readFile(new URL(name, fixtures))]);
const date = new Date('2026-11-17T00:00:00Z');
const password = 'specimen-cert-420';

test('unlocks both AES and legacy 3DES identities and matches the same RSA certificate', async () => {
  const [modern] = await importSigningIdentities(await sample('benchmark-signing-identity.p12'), password, date);
  const [legacy] = await importSigningIdentities(await sample('legacy-signing-identity.pfx'), password, date);
  assert.deepEqual(modern.details, legacy.details);
  assert.equal(modern.details.subject, 'Strata Lab Approver');
  assert.equal(modern.details.chainSize, 2);
  assert.equal(modern.privateKey.extractable, false);
  assert.equal(legacy.privateKey.extractable, false);
});

test('reads a Unicode P12 password and verifies a CAdES signature using the included EC certificate', async () => {
  const [identity] = await importSigningIdentities(await sample('unicode-ec-identity.p12'), '现场 Pass 26', date);
  assert.equal(identity.details.subject, '林薇');
  assert.equal(identity.details.issue, null);
  assert.equal(identity.privateKey.extractable, false);
  const body = new TextEncoder().encode('Fixture for detached PDF certificate signing');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const cms = await buildDetachedCms({ digest, hash: 'sha256', profile: 'cades-b', signer: webCryptoSigner(identity) });
  const trusted = await readLocalCertificates([await sample('test-signing-root.pem')], date);
  const result = await verifyDetachedCms(cms, body.buffer, 'ETSI.CAdES.detached', trusted, date);
  assert.equal(result.integrity, 'verified');
  assert.equal(result.trust, 'chain');
  assert.equal(result.certificate.fingerprint, identity.details.fingerprint);
});

test('reports an incorrect password and refuses an invalid certificate container', async () => {
  await assert.rejects(importSigningIdentities(await sample('benchmark-signing-identity.p12'), 'wrong', date), { issue: 'password' });
  await assert.rejects(importSigningIdentities(new Blob(['Bad container']), '', date), { issue: 'container' });
});

test('keeps an expired identity visible for explanation and identifies the signing restriction', async () => {
  const [expired] = await importSigningIdentities(await sample('expired-identity.p12'), password, date);
  assert.equal(expired.details.issue, 'expired');
  assert.equal(expired.details.subject, 'Expired lab identity');
});
