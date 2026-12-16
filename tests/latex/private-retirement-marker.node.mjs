import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import test from 'node:test';
import { observePrivateRetirementOriginal, privateRetirementMarkerDigest, privateStagePartMarkerDigest, writePrivateRetirementMarker,
  writePrivateStagePartMarker } from '../../tools/latex-private-retirement-marker.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const empty = hash(new Uint8Array(0));
const source = Uint8Array.of(17, 42, 91);
const sourceDigest = hash(source);
const createOnly = () => new Headers({ 'If-None-Match': '*' });
const unavailable = new Error('fixture transport failure');

function approval(objectId = 'observed-fixture', { state = 'pending-observed', provider = null } = {}) {
  const key = `staged/${objectId}`;
  const original = provider ? { key, bytes: provider.size, sha256: hash(source), r2Version: provider.version, etag: provider.etag }
    : { key, bytes: source.length, sha256: sourceDigest, r2Version: 'version-original', etag: 'a'.repeat(32) };
  const observed = state === 'pending-observed';
  return {
    attemptId: 'attempt-fixture', identitySha256: hash('known worklist identity'),
    object: { objectId, key, projectId: 'deleted-project-fixture', ownerId: 'owner-fixture', state,
      bytes: original.bytes, sha256: original.sha256, r2Version: observed ? original.r2Version : null,
      etag: observed ? original.etag : null, uploadExpiresAt: observed ? 0 : 1200 },
    original: observed || provider ? original : null,
    approved: true, writerBarrierVerified: true, backupCoverageCleared: true
  };
}

function stageApproval(objectId = 'create-sealed-part-fixture') {
  return {
    stageId: 'sealed-stage-fixture', identitySha256: hash('sealed closure identity'), partSha256: hash('exact closed part proof'),
    attemptId: 'attempt-fixture', object: { objectId, key: `staged/${objectId}`, bytes: source.length, sha256: sourceDigest },
    approved: true, writerBarrierVerified: true, backupCoverageCleared: true
  };
}

function observedStageApproval(objectId = 'create-observed-part-fixture', provider) {
  const value = stageApproval(objectId);
  const { key, bytes, sha256 } = value.object;
  return { ...value, namespaceSha256: hash('exact synthetic provider namespace'), original: { key, bytes, sha256,
    r2Version: provider?.version ?? 'version-stage-original', etag: provider?.etag ?? 'c'.repeat(32) } };
}

function head({ key, bytes, sha256, r2Version, etag }, customMetadata = {}) {
  return { key, size: bytes, version: r2Version, etag, customMetadata, checksums: { sha256: Buffer.from(sha256, 'hex') } };
}

async function marker(value, digest = privateRetirementMarkerDigest) {
  return head({ key: value.object.key, bytes: 0, sha256: empty, r2Version: 'version-marker', etag: 'b'.repeat(32) },
    { 'fellowera-retired': 'v1', retirement: await digest(value) });
}

function providerScript(reads, writes = []) {
  const calls = [];
  const outcome = queue => {
    const value = queue.shift();
    if (value instanceof Error) throw value;
    return value;
  };
  const bucket = {
    async head(key) { calls.push({ method: 'head', key }); return outcome(reads); },
    async put(key, body, options) { calls.push({ method: 'put', key, body, options }); return outcome(writes); }
  };
  return { bucket, calls };
}

const disposition = reason => ({ status: 'held', reason });
const methods = calls => calls.map(call => call.method);

test('retirement commitment matches the exact ordered durable subject', async () => {
  const value = approval();
  const { attemptId, identitySha256, object, original } = value;
  const expected = hash(JSON.stringify(['fellow-era/private-retirement-marker/v1', attemptId, identitySha256,
    [object.objectId, object.key, object.projectId, object.ownerId, object.state, object.bytes, object.sha256,
      object.r2Version, object.etag, object.uploadExpiresAt],
    [original.key, original.bytes, original.sha256, original.r2Version, original.etag]]));
  assert.equal(await privateRetirementMarkerDigest(value), expected);
  assert.equal(await privateRetirementMarkerDigest({ original, object, identitySha256, attemptId }), expected);
  assert.notEqual(await privateRetirementMarkerDigest({ ...value, attemptId: 'other-attempt' }), expected);
  assert.notEqual(await privateRetirementMarkerDigest({ ...value, identitySha256: hash('different identity') }), expected);
  assert.notEqual(await privateRetirementMarkerDigest({ ...value, original: { ...original, r2Version: 'new' },
    object: { ...object, r2Version: 'new' } }), expected);
  await assert.rejects(privateRetirementMarkerDigest({ ...value, original: null }), TypeError);
});

test('invalid approvals and incomplete coverage never contact the provider', async () => {
  const good = approval();
  const { bucket, calls } = providerScript([]);
  for (const name of ['approved', 'writerBarrierVerified', 'backupCoverageCleared']) {
    for (const invalid of [undefined, false, 'true']) {
      assert.deepEqual(await writePrivateRetirementMarker(bucket, { ...good, [name]: invalid }), disposition('coverage-unavailable'));
    }
  }
  for (const bad of [{ ...good, original: undefined }, { ...good, original: null }, { ...good, identitySha256: 'broken' },
    { ...good, attemptId: '' }, { ...good, object: { ...good.object, key: 'other/key' } },
    { ...good, original: { ...good.original, r2Version: 'different-version' } },
    { ...good, original: { ...good.original, etag: 'quoted-etag' } }]) {
    assert.deepEqual(await writePrivateRetirementMarker(bucket, bad), disposition('invalid-approval'));
  }
  assert.deepEqual(calls, []);
});

test('known original absence, different generation and incomplete observations stay held', async () => {
  const value = approval();
  const original = head(value.original);
  const cases = [
    [null, 'original-missing'],
    [{ ...original, version: 'different-original-version' }, 'provider-conflict'],
    [{ ...original, checksums: undefined }, 'provider-observation-incomplete'],
    [undefined, 'provider-observation-incomplete'],
    [unavailable, 'provider-unavailable']
  ];
  for (const [observed, reason] of cases) {
    const { bucket, calls } = providerScript([observed]);
    assert.deepEqual(await writePrivateRetirementMarker(bucket, value), disposition(reason));
    assert.deepEqual(methods(calls), ['head']);
  }
});

test('observes original absence or the exact original or existing marker without writing', async () => {
  const absent = approval('possibly-present', { state: 'pending-unobserved' });
  const pinned = approval('possibly-present', { state: 'pending-unobserved',
    provider: { size: source.length, version: 'original-v1', etag: 'a'.repeat(32) } });
  const verified = { status: 'verified' };
  const existing = await marker(pinned);
  for (const [input, object, expected] of [
    [absent, null, verified],
    [pinned, head(pinned.original), verified],
    [pinned, existing, verified],
    [absent, head(pinned.original), disposition('provider-conflict')],
    [absent, existing, disposition('provider-conflict')],
    [pinned, head({ ...pinned.original, r2Version: 'same-bytes-other-version' }), disposition('provider-conflict')],
    [pinned, null, disposition('original-missing')],
    [pinned, unavailable, disposition('provider-unavailable')],
  ]) {
    const { bucket, calls } = providerScript([object]);
    assert.deepEqual(await observePrivateRetirementOriginal(bucket, input), expected);
    assert.deepEqual(methods(calls), ['head']);
  }
});

test('replacement sends compare-and-swap and only accepts a freshly observed matching marker', async () => {
  const value = approval();
  const original = head(value.original);
  const current = await marker(value);
  current.checksums.sha256 = Uint8Array.from(current.checksums.sha256).buffer;
  const { bucket, calls } = providerScript([original, current], [current]);
  const expected = { status: 'verified', key: value.object.key, retirementSha256: current.customMetadata.retirement,
    marker: { bytes: 0, sha256: empty, r2Version: current.version, etag: current.etag } };
  assert.deepEqual(await writePrivateRetirementMarker(bucket, value), expected);
  assert.deepEqual(methods(calls), ['head', 'put', 'head']);
  assert.deepEqual(calls[1], { method: 'put', key: value.object.key, body: new Uint8Array(0),
    options: { onlyIf: { etagMatches: original.etag }, sha256: empty, customMetadata: current.customMetadata } });

  const racing = providerScript([original, { ...current, version: 'different-marker-version' }], [current]);
  assert.deepEqual(await writePrivateRetirementMarker(racing.bucket, value), disposition('provider-conflict'));
  assert.deepEqual(methods(racing.calls), ['head', 'put', 'head']);

  const falseSuccess = providerScript([original, original], [current]);
  assert.deepEqual(await writePrivateRetirementMarker(falseSuccess.bucket, value), disposition('marker-unverified'));
  assert.deepEqual(methods(falseSuccess.calls), ['head', 'put', 'head']);
});

test('replays verify an ambiguous commit without a second write or trusting another attempt', async () => {
  const value = approval();
  const original = head(value.original);
  const current = await marker(value);
  const happened = providerScript([original, current, current], [unavailable]);
  const receipt = await writePrivateRetirementMarker(happened.bucket, value);
  assert.equal(receipt.status, 'verified');
  assert.deepEqual(await writePrivateRetirementMarker(happened.bucket, value), receipt);
  assert.deepEqual(methods(happened.calls), ['head', 'put', 'head', 'head']);

  const different = providerScript([current]);
  assert.deepEqual(await writePrivateRetirementMarker(different.bucket, { ...value, attemptId: 'different-attempt' }),
    disposition('provider-conflict'));
  assert.deepEqual(methods(different.calls), ['head']);

  const unsighted = providerScript([original, unavailable, current], [unavailable]);
  assert.deepEqual(await writePrivateRetirementMarker(unsighted.bucket, value), disposition('provider-unavailable'));
  assert.deepEqual(await writePrivateRetirementMarker(unsighted.bucket, value), receipt);
  assert.deepEqual(methods(unsighted.calls), ['head', 'put', 'head', 'head']);
});

test('an approved absent reservation uses create-only and preserves an unexpected original', async () => {
  const value = approval('absent-fixture', { state: 'pending-unobserved' });
  const current = await marker(value);
  const created = providerScript([null, current], [current]);
  assert.equal((await writePrivateRetirementMarker(created.bucket, value)).status, 'verified');
  assert.equal(created.calls[1].options.onlyIf.get('If-None-Match'), '*');

  const lateWrite = head({ ...value.object, r2Version: 'late-write', etag: 'a'.repeat(32) });
  const racing = providerScript([null, lateWrite], [null]);
  assert.deepEqual(await writePrivateRetirementMarker(racing.bucket, value), disposition('provider-conflict'));
  assert.deepEqual(methods(racing.calls), ['head', 'put', 'head']);

  const alreadyPresent = providerScript([lateWrite]);
  assert.deepEqual(await writePrivateRetirementMarker(alreadyPresent.bucket, value), disposition('provider-conflict'));
  assert.deepEqual(methods(alreadyPresent.calls), ['head']);
});

test('a formerly unobserved reservation can replace only its separately pinned generation', async () => {
  const value = approval('pinned-reservation-fixture', { state: 'pending-unobserved',
    provider: { size: source.length, version: 'independently-observed', etag: 'c'.repeat(32) } });
  const original = head(value.original);
  const current = await marker(value);
  const { bucket, calls } = providerScript([original, current], [current]);
  assert.equal((await writePrivateRetirementMarker(bucket, value)).status, 'verified');
  assert.deepEqual(calls[1].options.onlyIf, { etagMatches: original.etag });

  const changed = providerScript([{ ...original, version: 'different-provider-generation' }]);
  assert.deepEqual(await writePrivateRetirementMarker(changed.bucket, value), disposition('provider-conflict'));
  assert.deepEqual(methods(changed.calls), ['head']);
});

test('malformed or partial marker metadata cannot witness a receipt', async () => {
  const value = approval('metadata-fixture', { state: 'pending-unobserved' });
  const current = await marker(value);
  for (const partial of [
    { ...current, checksums: {} }, { ...current, customMetadata: { retirement: current.customMetadata.retirement } },
    { ...current, customMetadata: { ...current.customMetadata, unrelated: 'extra' } },
    { ...current, size: 1 }, { ...current, key: 'staged/a-different-key' }
  ]) {
    const { bucket, calls } = providerScript([partial]);
    assert.equal((await writePrivateRetirementMarker(bucket, value)).status, 'held');
    assert.deepEqual(methods(calls), ['head']);
  }
});

test('detached marker binds its domain, exact stage closure, part proof, attempt and payload', async () => {
  const value = stageApproval();
  const { stageId, identitySha256, partSha256, attemptId, object } = value;
  const expected = hash(JSON.stringify(['fellow-era/private-stage-part-retirement-marker/v1', stageId, identitySha256,
    partSha256, attemptId, [object.objectId, object.key, object.bytes, object.sha256]]));
  assert.equal(await privateStagePartMarkerDigest({ object, attemptId, partSha256, identitySha256, stageId }), expected);
  assert.equal(await privateStagePartMarkerDigest({ ...value, object: { ...object, r2Version: null, etag: null } }), expected);
  for (const change of [{ stageId: 'other-stage' }, { identitySha256: hash('other closure') },
    { partSha256: hash('other part proof') }, { attemptId: 'other-attempt' },
    { object: { ...object, objectId: 'create-other-part', key: 'staged/create-other-part' } },
    { object: { ...object, bytes: 4 } }, { object: { ...object, sha256: hash('different payload') } }]) {
    assert.notEqual(await privateStagePartMarkerDigest({ ...value, ...change }), expected);
  }
  const ordinary = { ...approval(object.objectId, { state: 'pending-unobserved' }), identitySha256, attemptId };
  assert.notEqual(await privateRetirementMarkerDigest(ordinary), expected);
  await assert.rejects(privateRetirementMarkerDigest(value), TypeError);
});

test('detached approval requires a sealed creation part and all coverage before provider access', async () => {
  const value = stageApproval();
  const { bucket, calls } = providerScript([]);
  for (const name of ['approved', 'writerBarrierVerified', 'backupCoverageCleared']) {
    assert.deepEqual(await writePrivateStagePartMarker(bucket, { ...value, [name]: false }), disposition('coverage-unavailable'));
  }
  for (const bad of [stageApproval('ordinary-object'), stageApproval('create-'), { ...value, partSha256: '' },
    { ...value, original: null }, { ...value, projectId: 'project' },
    { ...value, object: { ...value.object, projectId: 'project' } },
    { ...value, object: { ...value.object, key: 'staged/create-other-part' } },
    { ...value, object: { ...value.object, r2Version: 'confirmed-version' } },
    { ...value, object: { ...value.object, etag: 'a'.repeat(32) } }]) {
    await assert.rejects(privateStagePartMarkerDigest(bad), TypeError);
    assert.deepEqual(await writePrivateStagePartMarker(bucket, bad), disposition('invalid-approval'));
  }
  assert.deepEqual(calls, []);
});

test('detached marker rejects an occupied matching payload and a marker of a different identity', async () => {
  const value = stageApproval();
  const occupied = head({ ...value.object, r2Version: 'unknown-original', etag: 'a'.repeat(32) });
  const ordinary = await marker(approval(value.object.objectId, { state: 'pending-unobserved' }));
  const otherAttempt = await marker({ ...value, attemptId: 'different-attempt' }, privateStagePartMarkerDigest);
  for (const before of [occupied, ordinary, otherAttempt]) {
    const { bucket, calls } = providerScript([before]);
    assert.deepEqual(await writePrivateStagePartMarker(bucket, value), disposition('provider-conflict'));
    assert.deepEqual(methods(calls), ['head']);
  }
  const race = providerScript([null, occupied], [null]);
  assert.deepEqual(await writePrivateStagePartMarker(race.bucket, value), disposition('provider-conflict'));
  assert.equal(race.calls[1].options.onlyIf.get('If-None-Match'), '*');
});

test('detached marker verifies a lost write response and an exact retry by fresh HEAD', async () => {
  const value = stageApproval();
  const expected = await marker(value, privateStagePartMarkerDigest);
  const { bucket, calls } = providerScript([null, expected, expected], [unavailable]);
  const verified = { status: 'verified', key: value.object.key, retirementSha256: expected.customMetadata.retirement,
    marker: { bytes: 0, sha256: empty, r2Version: expected.version, etag: expected.etag } };
  assert.deepEqual(await writePrivateStagePartMarker(bucket, value), verified);
  assert.deepEqual(await writePrivateStagePartMarker(bucket, value), verified);
  assert.deepEqual(methods(calls), ['head', 'put', 'head', 'head']);
  assert.equal(calls[1].options.onlyIf.get('If-None-Match'), '*');
  assert.deepEqual(calls[1].options.customMetadata, expected.customMetadata);
});

test('observed detached commitment binds the exact original and provider namespace in v2', async () => {
  const value = observedStageApproval();
  const { namespaceSha256, stageId, identitySha256, partSha256, attemptId, object, original } = value;
  const expected = hash(JSON.stringify(['fellow-era/private-stage-part-retirement-marker/v2', namespaceSha256, stageId,
    identitySha256, partSha256, attemptId, [object.objectId, object.key, object.bytes, object.sha256],
    [original.key, original.bytes, original.sha256, original.r2Version, original.etag]]));
  assert.equal(await privateStagePartMarkerDigest(value), expected);
  for (const changed of [{ namespaceSha256: hash('other namespace') },
    { original: { ...original, r2Version: 'other-version' } }, { original: { ...original, etag: 'd'.repeat(32) } }]) {
    assert.notEqual(await privateStagePartMarkerDigest({ ...value, ...changed }), expected);
  }
  const absent = stageApproval(object.objectId);
  assert.notEqual(await privateStagePartMarkerDigest(absent), expected);
  assert.equal(await privateStagePartMarkerDigest({ ...absent, namespaceSha256 }), await privateStagePartMarkerDigest(absent));
});

test('observed detached approval rejects incomplete and mismatched pins before contacting the provider', async () => {
  const value = observedStageApproval();
  const { bucket, calls } = providerScript([]);
  for (const invalid of [{ ...value, namespaceSha256: undefined }, { ...value, namespaceSha256: 'not-a-namespace' },
    { ...value, original: undefined }, { ...value, original: null },
    { ...value, original: { ...value.original, key: 'staged/create-other-key' } },
    { ...value, original: { ...value.original, bytes: source.length + 1 } },
    { ...value, original: { ...value.original, sha256: hash('wrong bytes') } },
    { ...value, original: { ...value.original, r2Version: '' } },
    { ...value, original: { ...value.original, etag: 'missing-digest' } },
    { ...value, object: { ...value.object, r2Version: value.original.r2Version, etag: value.original.etag } }]) {
    await assert.rejects(privateStagePartMarkerDigest(invalid), TypeError);
    assert.deepEqual(await writePrivateStagePartMarker(bucket, invalid), disposition('invalid-approval'));
  }
  assert.deepEqual(calls, []);
});

test('observed detached marker requires a fresh original, uses its ETag, and replays only its v2 fingerprint', async () => {
  const value = observedStageApproval();
  const original = head(value.original);
  const current = await marker(value, privateStagePartMarkerDigest);
  const { bucket, calls } = providerScript([original, current, current], [unavailable]);
  const verified = { status: 'verified', key: value.object.key, retirementSha256: current.customMetadata.retirement,
    marker: { bytes: 0, sha256: empty, r2Version: current.version, etag: current.etag } };
  assert.deepEqual(await writePrivateStagePartMarker(bucket, value), verified);
  assert.deepEqual(await writePrivateStagePartMarker(bucket, value), verified);
  assert.deepEqual(methods(calls), ['head', 'put', 'head', 'head']);
  assert.deepEqual(calls[1].options.onlyIf, { etagMatches: original.etag });

  const absent = stageApproval(value.object.objectId);
  const v1 = await marker(absent, privateStagePartMarkerDigest);
  const otherNamespace = { ...value, namespaceSha256: hash('another provider namespace') };
  for (const [approval, observed, reason] of [[value, null, 'original-missing'],
    [value, { ...original, version: 'same-payload-new-version' }, 'provider-conflict'],
    [value, v1, 'provider-conflict'], [absent, current, 'provider-conflict'], [otherNamespace, current, 'provider-conflict']]) {
    const held = providerScript([observed]);
    assert.deepEqual(await writePrivateStagePartMarker(held.bucket, approval), disposition(reason));
    assert.deepEqual(methods(held.calls), ['head']);
  }
});

const runtimeManifest = process.env.FELLOWERA_TEST_WRANGLER_MANIFEST;
test('local Workerd marks two generations and preserves a competing create with exact HEAD evidence', {
  skip: runtimeManifest ? false : 'requires the pinned isolated native fixture', timeout: 20_000
}, async t => {
  assert.ok(Object.values(networkInterfaces()).flat().every(entry => entry.internal));
  const runtime = createRequire(runtimeManifest);
  const versions = { wrangler: runtime('./package.json').version, miniflare: runtime('miniflare/package.json').version,
    workerd: runtime('workerd/package.json').version };
  assert.deepEqual(versions, { wrangler: '4.168.0', miniflare: '5.20261123.1-beta', workerd: '1.20261123.1' });
  const { Miniflare } = runtime('miniflare');
  const miniflare = new Miniflare({ host: '127.0.0.1', port: 0, cf: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: { name: 'retirement-marker-fixture', compatibilityDate: '2026-11-23',
      manifest: { mainModule: 'main.mjs', modules: { 'main.mjs': { type: 'esm',
        contents: 'export default { fetch() { return new Response(null, { status: 404 }); } };' } } },
      env: { FIXTURE: { type: 'r2', name: 'retirement-marker-fixture' } } } }] });
  try {
    assert.equal((await miniflare.ready).hostname, '127.0.0.1');
    const bucket = await miniflare.getR2Bucket('FIXTURE');
    const original = await bucket.put('staged/native-observed', source, { onlyIf: createOnly(), sha256: sourceDigest });
    const observed = approval('native-observed', { provider: original });
    const absent = approval('native-absent', { state: 'pending-unobserved' });
    let puts = 0;
    const ambiguous = { head: key => bucket.head(key), async put(...args) {
      puts += 1;
      await bucket.put(...args);
      throw unavailable;
    } };
    const receipt = await writePrivateRetirementMarker(ambiguous, observed);
    assert.equal(receipt.status, 'verified');
    assert.notEqual(receipt.marker.r2Version, original.version);
    assert.deepEqual(await writePrivateRetirementMarker(ambiguous, observed), receipt);
    assert.equal(puts, 1);

    const second = await writePrivateRetirementMarker(bucket, absent);
    assert.equal(second.status, 'verified');
    for (const verified of [receipt, second]) {
      const fresh = await bucket.head(verified.key);
      assert.equal(fresh.size, 0);
      assert.equal(fresh.version, verified.marker.r2Version);
      assert.equal(fresh.etag, verified.marker.etag);
      assert.equal(Buffer.from(fresh.checksums.sha256).toString('hex'), empty);
      assert.deepEqual(fresh.customMetadata, { 'fellowera-retired': 'v1', retirement: verified.retirementSha256 });
      assert.equal(await bucket.put(verified.key, source, { onlyIf: createOnly(), sha256: sourceDigest }), null);
    }

    const contested = approval('native-race', { state: 'pending-unobserved' });
    let competitor;
    const race = { head: key => bucket.head(key), async put(key, body, options) {
      competitor = await bucket.put(key, source, { onlyIf: createOnly(), sha256: sourceDigest });
      return bucket.put(key, body, options);
    } };
    assert.deepEqual(await writePrivateRetirementMarker(race, contested), disposition('provider-conflict'));
    const untouched = await bucket.head(contested.object.key);
    assert.equal(untouched.version, competitor.version);
    assert.equal(untouched.size, source.length);
    assert.equal(Buffer.from(untouched.checksums.sha256).toString('hex'), sourceDigest);

    await t.test('sealed detached part uses a distinct create-only marker and preserves matching original bytes', async () => {
      const vacant = stageApproval('create-native-sealed-empty');
      let writes = 0;
      const responseLost = { head: key => bucket.head(key), async put(key, body, options) {
        writes += 1;
        assert.equal(options.onlyIf.get('If-None-Match'), '*');
        const saved = await bucket.put(key, body, options);
        assert.equal(saved.size, 0);
        throw unavailable;
      } };
      const verified = await writePrivateStagePartMarker(responseLost, vacant);
      assert.equal(verified.status, 'verified');
      assert.equal(verified.retirementSha256, await privateStagePartMarkerDigest(vacant));
      assert.deepEqual(await writePrivateStagePartMarker(responseLost, vacant), verified);
      assert.equal(writes, 1);
      const fresh = await bucket.head(vacant.object.key);
      assert.equal(fresh.size, 0);
      assert.equal(fresh.version, verified.marker.r2Version);
      assert.equal(fresh.etag, verified.marker.etag);
      assert.equal(Buffer.from(fresh.checksums.sha256).toString('hex'), empty);
      assert.deepEqual(fresh.customMetadata, { 'fellowera-retired': 'v1', retirement: verified.retirementSha256 });
      assert.equal(await bucket.put(vacant.object.key, source, { onlyIf: createOnly(), sha256: sourceDigest }), null);

      const present = stageApproval('create-native-sealed-present');
      const deposited = await bucket.put(present.object.key, source, { onlyIf: createOnly(), sha256: sourceDigest });
      assert.deepEqual(await writePrivateStagePartMarker(bucket, present), disposition('provider-conflict'));
      const late = stageApproval('create-native-sealed-race');
      let arrived;
      const competing = { head: key => bucket.head(key), async put(key, body, options) {
        arrived = await bucket.put(key, source, { onlyIf: createOnly(), sha256: sourceDigest });
        return bucket.put(key, body, options);
      } };
      assert.deepEqual(await writePrivateStagePartMarker(competing, late), disposition('provider-conflict'));
      for (const [subject, original] of [[present, deposited], [late, arrived]]) {
        const preserved = await bucket.get(subject.object.key);
        assert.equal(preserved.version, original.version);
        assert.equal(preserved.etag, original.etag);
        assert.deepEqual(new Uint8Array(await preserved.arrayBuffer()), source);
      }
    });

    await t.test('observed detached part matches the native original and holds a same-content newer version', async () => {
      const observedId = 'create-native-observed-part';
      const key = 'staged/' + observedId;
      await bucket.put(key, source, { onlyIf: createOnly(), sha256: sourceDigest });
      const before = await bucket.head(key);
      assert.equal(before.size, source.length);
      assert.equal(Buffer.from(before.checksums.sha256).toString('hex'), sourceDigest);
      const value = observedStageApproval(observedId, before);
      let writes = 0;
      const lostResponse = { head: key => bucket.head(key), async put(key, body, options) {
        writes += 1;
        assert.deepEqual(options.onlyIf, { etagMatches: before.etag });
        const stored = await bucket.put(key, body, options);
        assert.equal(stored.size, 0);
        throw unavailable;
      } };
      const verified = await writePrivateStagePartMarker(lostResponse, value);
      assert.equal(verified.status, 'verified');
      assert.notEqual(verified.marker.r2Version, before.version);
      assert.deepEqual(await writePrivateStagePartMarker(lostResponse, value), verified);
      assert.deepEqual(await writePrivateStagePartMarker(lostResponse, stageApproval(observedId)), disposition('provider-conflict'));
      assert.deepEqual(await writePrivateStagePartMarker(lostResponse, { ...value, namespaceSha256: hash('foreign namespace') }),
        disposition('provider-conflict'));
      assert.equal(writes, 1);
      const fresh = await bucket.head(key);
      assert.equal(fresh.size, 0);
      assert.equal(fresh.version, verified.marker.r2Version);
      assert.equal(fresh.etag, verified.marker.etag);
      assert.equal(Buffer.from(fresh.checksums.sha256).toString('hex'), empty);
      assert.deepEqual(fresh.customMetadata, { 'fellowera-retired': 'v1', retirement: await privateStagePartMarkerDigest(value) });
      assert.equal(await bucket.put(key, source, { onlyIf: createOnly(), sha256: sourceDigest }), null);

      const staleId = 'create-native-observed-stale';
      const staleKey = 'staged/' + staleId;
      const old = await bucket.put(staleKey, source, { onlyIf: createOnly(), sha256: sourceDigest });
      const oldApproval = observedStageApproval(staleId, old);
      const newer = await bucket.put(staleKey, source, { onlyIf: { etagMatches: old.etag }, sha256: sourceDigest });
      assert.notEqual(newer.version, old.version);
      assert.equal(newer.etag, old.etag);
      let unexpectedWrites = 0;
      const staleObservation = { head: key => bucket.head(key), async put() { unexpectedWrites++; throw unavailable; } };
      assert.deepEqual(await writePrivateStagePartMarker(staleObservation, oldApproval), disposition('provider-conflict'));
      assert.equal(unexpectedWrites, 0);
      const payload = await bucket.get(staleKey);
      assert.equal(payload.version, newer.version);
      assert.equal(payload.etag, old.etag);
      assert.deepEqual(new Uint8Array(await payload.arrayBuffer()), source);
    });
  } finally {
    await miniflare.dispose();
  }
});
