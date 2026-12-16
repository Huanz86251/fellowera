import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { privateAssetMaxBytes, privateAssetRecoveryNamespaceHeader } from '../../src/latex/privateAssetReference.js';
import { publicFontAssets, publicFontPrivateRecoveryProfile, publicFontRecoveryHeader, publicFontReference } from '../../src/latex/publicFont.js';
import { createLatexAccountBackup, restoreLatexAccountBackup, withVerifiedManagedLatexRecoveryCopy } from '../../scripts/latex-account-backup.mjs';
import { rehearseManagedLatexLifecyclePrivateCreditedStageExport, rehearseManagedLatexLifecyclePrivateDebtExport,
  rehearseManagedLatexLifecyclePrivateDetachedExport, rehearseManagedLatexLifecyclePrivateExport,
  rehearseManagedLatexLifecyclePrivateMixedDebtExport, rehearseManagedLatexLifecyclePrivatePublicFontExport } from
  '../../scripts/latex-account-managed-recovery-rehearsal.mjs';
import { isMatchingPrivateRecoveryRestore } from '../../scripts/latex-account-private-recovery-binding.mjs';
import { createPrivateAssetAuthority, privateAssetControlPath } from '../../scripts/latex-account-private-assets.mjs';
import { verifiedPrivateRecoveryBinding, verifyPrivateRecoveryMap } from '../../scripts/latex-account-private-recovery-map.mjs';
import { accountQuotaBytes, keptProjectBytes, temporaryDays } from '../../scripts/latex-account-quota-allocation.mjs';
import { prepareLatexQuotaInline } from '../../scripts/latex-account-quota-inline.mjs';
import { prepareLatexQuotaObjects } from '../../scripts/latex-account-quota-objects.mjs';
import { combineLatexQuotaUsage } from '../../scripts/latex-account-quota-summary.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { readLatexAccountReportDatabase } from '../../scripts/latex-account-storage-report.mjs';
import { closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase, runWithIsolatedLatexRecoveryWriter,
  runWithLatexAccountWriter } from '../../scripts/latex-account-writer-lease.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const projectId = 'synthetic-paper';
const path = 'figures/observation.png';
const payload = Buffer.from('Synthetic attachment for verified recovery.');
const siblingPath = 'figures/method.png';
const siblingPayload = Buffer.from('Sibling attachment in the second physical snapshot.');
const targetNamespaceSha256 = hash('isolated recovery bucket');
const mime = 'yjs-v1';
const oldR2Version = 'fixture:archive-generation';
const newR2Version = 'fixture:recovered-generation';
const oldEtag = 'e1'.repeat(16);
const newEtag = 'a2'.repeat(16);
const siteOrigin = 'https://recovery-site.example.test';
const apiOrigin = 'https://recovery-api.example.test';
const fixtureIdentity = {
  authorizationUrl: ({ state }) => 'https://identity.example.test/authorize?' + new URLSearchParams({ state }),
  exchangeCode: () => ({ issuer: 'https://identity.example.test', subject: 'fixture-author' }),
};
const debtPath = 'figures/not-attached.png';
const debtPayload = Buffer.from('Settled upload held on its ordinary reservation.');

async function fixture(t, { withSibling = false, withLifecycle = false, withPublicFont = false, withDetachedStage = false, uploadDebt } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'latex-private-recovery-map-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.sqlite');
  const database = join(dir, 'restored.sqlite');
  const archive = join(dir, 'account.backup');
  const keyFile = join(dir, 'key');
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const sessions = openLatexAccountSessions(original);
  const login = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(login.token, login.state));
  const token = sessions.completeLogin(login.token, { issuer: 'https://identity.example.test', subject: 'fixture-author' }, { state: login.state });
  const principal = sessions.principal(token);
  assert.ok(principal);
  sessions.close();

  const authority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId],
    trackWrites: true }, { now: Date.now, audience: 'https://account.example.test' });
  const quotaUsagePilot = withLifecycle ? { accountIds: [principal.accountId], enforce: true, recoveryDays: 7 } : undefined;
  const privateCreationPilot = withDetachedStage ? { accountIds: [principal.accountId], maxPendingOwnerBytes: 1_000_000,
    maxPendingServiceBytes: 2_000_000 } : undefined;
  const store = openLatexCloudStore(original, { privateAssetAuthority: authority, quotaUsagePilot, privateCreationPilot });
  const doc = new Y.Doc();
  let observation, sibling, historyId, first, second, current, debt, detached;
  try {
    const title = 'Exact old saved attachment';
    const seed = blankLatexAccountStarter(title);
    const { receipt } = store.provisionProject({ projectId, title, ownerId: principal.accountId, members: [], payload: seed });
    Y.applyUpdate(doc, seed);
    const session = accountSessionDigest(token);
    function stageFile(filePath, file, { snapshotId, snapshotRevision }, operationId) {
      const bytes = file.length;
      const sha256 = hash(file);
      const { uploadId: assetId } = store.privateAssets.reserveUpload(principal, session, projectId, snapshotRevision,
        operationId, { path: filePath, snapshotId, byteLength: bytes, sha256 });
      const decide = input => store.privateAssets.uploadDecision(principal, session, { uploadId: assetId, ...input });
      const { writeReceipt } = decide({ action: 'begin-upload', bytes });
      store.finishPrivateAssetWrite({ uploadId: assetId, writeReceipt, outcome: 'settled' });
      const { intent } = decide({ action: 'authorize-confirm' });
      const source = { key: 'staged/' + assetId, bytes, sha256, r2Version: oldR2Version, etag: oldEtag };
      assert.deepEqual(decide({ action: 'commit-upload', intent, observed: source }), { ...source, assetId });
      doc.getMap('files').set(filePath, { kind: 'private-asset-v1', assetId, bytes, sha256 });
      return { path: filePath, assetId, bytes, sha256, oldR2Version, oldEtag, newR2Version, newEtag };
    }
    const scope = store.loadRoomState(projectId, { includeHead: true });
    historyId = scope.historyId;
    function save(revision) {
      const body = Y.encodeStateAsUpdate(doc);
      const saved = store.commitSnapshot(principal, { projectId, expectedRevision: revision, operationId: 'save-' + revision,
        payload: body, format: mime, requireHeadCoverage: true });
      return { snapshotId: saved.snapshotId, snapshotRevision: saved.snapshotRevision, snapshotSha256: hash(body) };
    }
    observation = stageFile(path, payload, { snapshotId: receipt.snapshotId, snapshotRevision: 1 }, 'fixture-upload');
    first = save(1);
    if (withSibling) sibling = stageFile(siblingPath, siblingPayload, first, 'fixture-sibling-upload');
    if (withPublicFont) doc.getMap('settings').set('publicFont', publicFontReference);
    doc.getMap('files').get('main.tex').insert(0, '% Second retained version.\n');
    second = save(2);
    doc.getMap('files').delete(path);
    if (withSibling) doc.getMap('files').delete(siblingPath);
    current = save(3);
    if (withPublicFont) {
      doc.getMap('files').get('main.tex').insert(0, '% Current working draft.\n');
      const base = { headRevision: current.snapshotRevision, snapshotId: current.snapshotId };
      const working = Y.encodeStateAsUpdate(doc);
      assert.equal(store.saveWorkingDraft(principal, projectId, base, undefined, () => working), hash(working));
    }
    if (uploadDebt) {
      const { snapshotId, snapshotRevision } = current;
      const bytes = debtPayload.length;
      const sha256 = hash(debtPayload);
      const reserved = store.privateAssets.reserveUpload(principal, session, projectId, snapshotRevision, 'fixture-private-debt',
        { path: debtPath, snapshotId, byteLength: bytes, sha256 });
      assert.equal(reserved.status, 201);
      const uploadId = reserved.uploadId;
      const { writeReceipt } = store.privateAssets.uploadDecision(principal, session, { action: 'begin-upload', uploadId, bytes });
      assert.match(writeReceipt, /^[A-Za-z0-9_-]{43}$/u);
      if (uploadDebt === 'settled') store.finishPrivateAssetWrite({ uploadId, writeReceipt, outcome: 'settled' });
      debt = { uploadId, bytes, sha256, expiresAt: Date.parse(reserved.expiresAt) };
    }
    if (withDetachedStage) {
      const text = 'A small staged import source.';
      const attachment = Buffer.alloc(131, 4);
      const credential = { kind: 'browser', sessionToken: token, checkpointOwner: accountCheckpointOwner(token, principal) };
      const manifest = { title: 'Detached recovery fixture', main: 'paper.tex', engine: 'pdflatex', files: [
        { path: 'paper.tex', kind: 'text', bytes: Buffer.byteLength(text), sha256: hash(text) },
        { path: 'initial.bin', kind: 'asset', bytes: attachment.length, sha256: hash(attachment) },
      ] };
      detached = store.privateProjectCreation.reserve(credential, { operationId: 'reserve-detached-recovery-fixture', manifest });
      assert.equal(detached.status, 'reserved');
      assert.equal(detached.uploads[0].bytes, attachment.length);
    }
  } finally {
    doc.destroy();
    store.close();
  }

  const capture = await createLatexAccountBackup({ database: original, archive, keyFile });
  const restoreReceipt = await restoreLatexAccountBackup({ database, archive, keyFile });
  const { bytes, sha256: archiveSha256 } = capture.archive;
  const expectedArchive = { bytes, sha256: archiveSha256 };
  const mapped = (saved, file) => ({ projectId, ownerId: principal.accountId, historyId, ...saved, ...file });
  const records = [mapped(first, observation), mapped(second, observation)];
  const payloads = new Map([['staged/' + observation.assetId, payload]]);
  if (sibling) {
    records.push(mapped(second, sibling));
    payloads.set('staged/' + sibling.assetId, siblingPayload);
  }
  const formatTarget = target => ({ key: target.key, bytes: target.bytes, sha256: target.sha256, r2Version: target.r2Version,
    etag: target.etag, body: payloads.get(target.key) });
  const verify = (overrides = {}) => verifyPrivateRecoveryMap({ database, restoreReceipt, archive, keyFile, expectedArchive,
    databaseByteLimit: 8 * 1024 * 1024, targetNamespaceSha256, records, readTarget: formatTarget, ...overrides });
  return { dir, original, database, restoreReceipt, archive, keyFile, current, records, expectedArchive, formatTarget, verify,
    quotaUsagePilot, debt, detached };
}

async function restoredOwner(baseUrl) {
  const auth = '/api/latex/auth';
  const request = (path, options) => fetch(baseUrl + path, { redirect: 'manual', ...options });
  const login = await request(auth + '/login');
  assert.equal(login.status, 303);
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const completed = await request(auth + '/callback?' + new URLSearchParams({ state, code: 'fixture-code' }),
    { headers: { Cookie: login.headers.getSetCookie()[0].split(';', 1)[0] } });
  assert.equal(completed.status, 303);
  const cookie = completed.headers.getSetCookie().find(value => value.startsWith('__Host-strata-latex-session=')).split(';', 1)[0];
  const session = await request(auth + '/session?include=checkpoint-owner&project=' + projectId, { headers: { Cookie: cookie } });
  const { signedIn, checkpointOwner } = await session.json();
  assert.equal(signedIn, true);
  return { request, headers: { Cookie: cookie, Origin: siteOrigin, 'X-Strata-Checkpoint-Owner': checkpointOwner } };
}

test('brands a stable exact recovery binding without rewriting the restored source or duplicate provider reads', async t => {
  const f = await fixture(t);
  const before = await readFile(f.database);
  let reads = 0;
  const readTarget = async target => {
    reads++;
    assert.ok(Object.isFrozen(target));
    assert.deepEqual(target, { key: 'staged/' + f.records[0].assetId, bytes: payload.length, sha256: hash(payload),
      r2Version: newR2Version, etag: newEtag, targetNamespaceSha256 });
    return { ...f.formatTarget(target), body: ReadableStream.from([payload.subarray(0, 11), new Uint8Array(0), payload.subarray(11)]) };
  };
  const verified = await f.verify({ readTarget });
  assert.equal(verified.status, 'verified');
  assert.equal(reads, 1);
  const binding = verifiedPrivateRecoveryBinding(verified, f.database);
  assert.equal(binding.schemaVersion, 1);
  assert.equal(binding.targetNamespaceSha256, targetNamespaceSha256);
  assert.equal(binding.archiveSha256, f.expectedArchive.sha256);
  assert.equal(binding.bindingSha256, verified.bindingSha256);
  assert.deepEqual(binding.records, [...f.records].sort((a, b) => a.snapshotId < b.snapshotId ? -1 : 1));
  assert.ok(Object.isFrozen(binding) && Object.isFrozen(binding.records) && binding.records.every(Object.isFrozen));
  assert.equal(verifiedPrivateRecoveryBinding({ ...verified }), null);
  const clone = join(f.dir, 'different-restored.sqlite');
  await copyFile(f.database, clone);
  assert.equal(verifiedPrivateRecoveryBinding(verified, clone), null);
  const reordered = await f.verify({ records: [...f.records].reverse(), readTarget });
  assert.equal(reordered.bindingSha256, verified.bindingSha256);
  assert.equal(reads, 2);
  assert.deepEqual(await readFile(f.database), before);
});

test('holds invalid records, stale archive identity and a metadata-only attachment claim before provider I/O', async t => {
  const f = await fixture(t);
  const record = f.records[0];
  const never = async () => { assert.fail('Invalid source must hold before provider I/O.'); };
  for (const input of [
    [record, record],
    [record, { ...f.records[1], newR2Version: 'disagreeing-generation' }],
    Array(129).fill(record),
    Array.from({ length: 4 }, (_, index) => ({ ...record, assetId: 'fixture-' + index, path: 'fixture-' + index + '.png',
      bytes: privateAssetMaxBytes })),
    [{ ...record, path: '../other-project' }],
    [{ ...record, snapshotRevision: 0 }],
    [{ ...record, snapshotRevision: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...record, extra: true }],
  ]) {
    assert.deepEqual(await f.verify({ records: input, readTarget: never }), { status: 'held', reason: 'invalid-recovery-map' });
  }
  for (const change of [{ ownerId: 'outside-tenant' }, { historyId: 'other-history' }, { snapshotSha256: hash('newer saved source') },
    { oldR2Version: 'old-provider-is-different' }, { oldEtag: 'cd'.repeat(16) }]) {
    assert.deepEqual(await f.verify({ records: [{ ...record, ...change }], readTarget: never }),
      { status: 'held', reason: 'archive-scope-mismatch' });
  }
  assert.deepEqual(await f.verify({ expectedArchive: { ...f.expectedArchive, sha256: hash('wrong archive') }, readTarget: never }),
    { status: 'held', reason: 'restore-receipt-mismatch' });

  // Simulate an old incomplete reference index on a disposable snapshot. Its Yjs source has no such attachment.
  const db = new DatabaseSync(f.original);
  try {
    db.prepare('INSERT INTO latex_private_asset_snapshot_refs VALUES (?,?,?,?)')
      .run(projectId, f.current.snapshotId, path, record.assetId);
  } finally { db.close(); }
  const archive = join(f.dir, 'unproven-reference.backup');
  const { archive: expectedArchive } = await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile });
  assert.deepEqual(await f.verify({ archive, readTarget: never }), { status: 'held', reason: 'archive-unverified' });
  const database = join(f.dir, 'unproven-reference.sqlite');
  const restoreReceipt = await restoreLatexAccountBackup({ database, archive, keyFile: f.keyFile });
  assert.deepEqual(await f.verify({ database, restoreReceipt, archive, expectedArchive, records: [{ ...record, ...f.current }], readTarget: never }),
    { status: 'held', reason: 'archive-scope-mismatch' });

  const restored = new DatabaseSync(f.database);
  try { restored.prepare('UPDATE latex_projects SET history_revision=revision-1 WHERE id=?').run(projectId); }
  finally { restored.close(); }
  assert.deepEqual(await f.verify({ readTarget: never }), { status: 'held', reason: 'recovered-scope-mismatch' });
});

test('requires an actual restore receipt and refuses sessions created before verification is complete', async t => {
  const f = await fixture(t);
  const never = async () => { assert.fail('Unverified restore receipt must hold before provider I/O.'); };
  for (const overrides of [{ restoreReceipt: undefined }, { restoreReceipt: { ...f.restoreReceipt } }, { database: f.original }]) {
    assert.deepEqual(await f.verify({ ...overrides, readTarget: never }), { status: 'held', reason: 'restore-receipt-mismatch' });
  }
  const held = await f.verify({ readTarget: async target => {
    const sessions = openLatexAccountSessions(f.database);
    try {
      const login = sessions.createLogin('en');
      assert.ok(sessions.claimLogin(login.token, login.state));
      const token = sessions.completeLogin(login.token, { issuer: 'https://identity.example.test', subject: 'fixture-author' }, { state: login.state });
      assert.ok(sessions.principal(token));
    } finally { sessions.close(); }
    return f.formatTarget(target);
  } });
  assert.deepEqual(held, { status: 'held', reason: 'recovered-scope-mismatch' });
  assert.deepEqual(await f.verify({ readTarget: never }), { status: 'held', reason: 'recovered-scope-mismatch' });
});

test('requires the exact physical revision in the archive and restored snapshot with otherwise identical identity', async t => {
  const f = await fixture(t);
  const record = f.records[0];
  const changed = { ...record, snapshotRevision: f.current.snapshotRevision + 1 };
  const never = async () => { assert.fail('A different physical revision must hold before provider I/O.'); };
  assert.deepEqual(await f.verify({ records: [changed], readTarget: never }),
    { status: 'held', reason: 'archive-scope-mismatch' });

  const db = new DatabaseSync(f.database);
  try {
    const metadata = db.prepare('SELECT s.id,s.revision,s.digest,s.payload,p.history_id FROM latex_snapshots AS s ' +
      'JOIN latex_projects AS p ON p.id=s.project_id WHERE s.id=?');
    const before = metadata.get(record.snapshotId);
    assert.equal(before.revision, record.snapshotRevision);
    assert.equal(before.history_id, record.historyId);
    assert.equal(hash(before.payload), record.snapshotSha256);
    assert.equal(db.prepare('UPDATE latex_snapshots SET revision=? WHERE id=?')
      .run(changed.snapshotRevision, record.snapshotId).changes, 1);
    assert.deepEqual({ ...metadata.get(record.snapshotId) }, { ...before, revision: changed.snapshotRevision });
  } finally { db.close(); }
  assert.deepEqual(await f.verify({ records: [record], readTarget: never }),
    { status: 'held', reason: 'recovered-scope-mismatch' });
});

test('compares target generation and complete body and retires an overlong stream', async t => {
  const f = await fixture(t);
  let closed = 0;
  const wrong = Buffer.from(payload);
  wrong[0] ^= 1;
  async function* overlong() {
    try {
      yield payload;
      yield Uint8Array.of(5);
      assert.fail('A stream beyond its byte bound should close.');
    } finally { closed++; }
  }
  for (const change of [
    { r2Version: 'other-generation-with-same-body' },
    { etag: oldEtag },
    { body: wrong },
    { body: payload.subarray(0, -1) },
    { body: overlong() },
  ]) {
    const held = await f.verify({ readTarget: async target => ({ ...f.formatTarget(target), ...change }) });
    assert.deepEqual(held, { status: 'held', reason: 'target-object-unverified' });
    assert.equal(verifiedPrivateRecoveryBinding(held), null);
  }
  assert.equal(closed, 1);
});

test('a retained snapshot released during target read cannot produce a verified map', async t => {
  const f = await fixture(t);
  const reply = await f.verify({ readTarget: async target => {
    const db = new DatabaseSync(f.database);
    try {
      assert.equal(db.prepare('UPDATE latex_snapshots SET payload=NULL WHERE id=?').run(f.records[0].snapshotId).changes, 1);
    } finally { db.close(); }
    return f.formatTarget(target);
  } });
  assert.deepEqual(reply, { status: 'held', reason: 'recovered-scope-mismatch' });
  assert.equal(verifiedPrivateRecoveryBinding(reply), null);
});

test('a live managed recovery can require every private path of each mapped physical snapshot',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withSibling: true });
    const interruption = new Error('synthetic interrupted source');
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    const archive = join(f.dir, 'complete-map.backup');
    const expectedArchive = (await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile })).archive;
    const database = join(f.dir, 'complete-copy.sqlite');
    const databaseByteLimit = 8 * 1024 * 1024;
    const source = { database: f.original, archive, keyFile: f.keyFile, expectedArchive, databaseByteLimit };
    let reads = 0;
    const readTarget = target => {
      reads++;
      return f.formatTarget(target);
    };
    const incomplete = f.records.filter(record => record.path !== siblingPath);
    const missingSibling = { status: 'held', reason: 'incomplete-snapshot-coverage' };
    const invalidReceipt = { status: 'held', reason: 'restore-receipt-mismatch' };
    assert.deepEqual(await f.verify({ requireCompleteSnapshots: true, readTarget }), invalidReceipt);
    let receipt;
    await withVerifiedManagedLatexRecoveryCopy({ ...source, restoreDatabase: database }, async live => {
      receipt = live;
      const options = { ...source, database, restoreReceipt: live, targetNamespaceSha256, records: f.records, readTarget };
      const strict = { ...options, requireCompleteSnapshots: true };
      assert.deepEqual(await verifyPrivateRecoveryMap({ ...strict, restoreReceipt: { ...live } }), invalidReceipt);
      assert.deepEqual(await verifyPrivateRecoveryMap({ ...strict, records: incomplete }), missingSibling);
      const wrong = [...incomplete, { ...f.records.at(-1), sha256: hash('wrong sibling') }];
      assert.deepEqual(await verifyPrivateRecoveryMap({ ...strict, records: wrong }), { status: 'held', reason: 'archive-scope-mismatch' });
      assert.equal(reads, 0);

      const limited = await verifyPrivateRecoveryMap({ ...options, records: incomplete });
      assert.equal(limited.status, 'verified');
      assert.equal(verifiedPrivateRecoveryBinding(limited, database, live).completeSnapshots, undefined);
      assert.equal(reads, 1);

      const earlierOnly = await verifyPrivateRecoveryMap({ ...strict, records: [incomplete[0]] });
      assert.equal(verifiedPrivateRecoveryBinding(earlierOnly, database, live).completeSnapshots, true);
      assert.equal(reads, 2);

      const complete = await verifyPrivateRecoveryMap(strict);
      assert.equal(complete.status, 'verified');
      const binding = verifiedPrivateRecoveryBinding(complete, database, live);
      assert.ok(Object.isFrozen(binding));
      assert.equal(binding.completeSnapshots, true);
      assert.equal(verifiedPrivateRecoveryBinding({ ...complete }, database, live), null);
      assert.equal(verifiedPrivateRecoveryBinding(complete, database), null);
      assert.equal(reads, 4);

      const ordinary = await verifyPrivateRecoveryMap(options);
      const { schemaVersion, archiveSha256, records } = verifiedPrivateRecoveryBinding(ordinary, database, live);
      const legacyDigest = hash(JSON.stringify(['fellowera-private-recovery-map-v1', { schemaVersion, targetNamespaceSha256, archiveSha256, records }]));
      assert.equal(ordinary.bindingSha256, legacyDigest);
      assert.notEqual(complete.bindingSha256, legacyDigest);
      assert.equal(reads, 6);
    });
    assert.deepEqual(await verifyPrivateRecoveryMap({ ...source, database, restoreReceipt: receipt, targetNamespaceSha256,
      records: f.records, readTarget, requireCompleteSnapshots: true }), invalidReceipt);
    assert.equal(reads, 6);
  });

test('a mixed managed receiver preserves recovered quota charges and phase under a complete private map while blocking live quota policy',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withSibling: true, withLifecycle: true });
    const { quotaUsagePilot } = f;
    const [ownerId] = quotaUsagePilot.accountIds;
    const dayMs = 86_400_000;
    const temporarySince = Date.now() - (temporaryDays + 1) * dayMs;
    const interruption = new Error('synthetic interrupted mixed source');
    await assert.rejects(runWithLatexAccountWriter(f.original, (database, writerLease) => {
      const db = openLatexAccountWriterDatabase(database, writerLease);
      try {
        // Seed an already expired temporary period without introducing unrelated large projects.
        assert.equal(db.prepare(`UPDATE latex_project_lifecycle_projects
          SET state='recovery', temporary_since=?, recovery_days=?, owner_priority=3 WHERE owner_id=? AND project_id=?`)
          .run(temporarySince, quotaUsagePilot.recoveryDays, ownerId, projectId).changes, 1);
      } finally { closeLatexAccountWriterDatabase(db, writerLease); }
      throw interruption;
    }), interruption);
    const archive = join(f.dir, 'mixed-source.backup');
    const expectedArchive = (await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile })).archive;
    const source = { database: f.original, archive, keyFile: f.keyFile, expectedArchive, databaseByteLimit: 8 * 1024 * 1024 };
    const beforeBytes = await readFile(f.original);
    function quotaState(database) {
      return readLatexAccountReportDatabase(database, db => {
        const inline = prepareLatexQuotaInline(db).read(ownerId);
        const objects = prepareLatexQuotaObjects(db).read(ownerId);
        const phase = db.prepare(`SELECT state, temporary_since, recovery_days, owner_priority, generation
          FROM latex_project_lifecycle_projects WHERE owner_id=? AND project_id=?`).get(ownerId, projectId);
        return { usage: combineLatexQuotaUsage(inline, objects), privateHistoryBytes: objects.historyBytes, phase };
      }).value;
    }
    const original = quotaState(f.original);
    assert.equal(original.phase.state, 'recovery');
    assert.equal(original.phase.temporary_since, temporarySince);
    assert.equal(original.privateHistoryBytes, payload.length + siblingPayload.length);
    assert.equal(original.usage.releaseCoverage, 'complete');
    const map = (receipt, records, requireCompleteSnapshots) => verifyPrivateRecoveryMap({ ...source,
      database: receipt.database.path, restoreReceipt: receipt, targetNamespaceSha256, records, readTarget: f.formatTarget,
      requireCompleteSnapshots });
    await assert.rejects(withVerifiedManagedLatexRecoveryCopy({ ...source, restoreDatabase: join(f.dir, 'mixed-partial.sqlite') },
      async receipt => {
        const privateAssetRecovery = await map(receipt, f.records.filter(record => record.path !== siblingPath), false);
        assert.equal(privateAssetRecovery.status, 'verified');
        return runWithIsolatedLatexRecoveryWriter(receipt, () => assert.fail('A legacy incomplete binding reached the mixed receiver.'),
          { privateAssetRecovery, quotaUsagePilot });
      }), { code: 'account-recovery-copy-held', message: /requires-complete-enrolled-private-map/u });

    const database = join(f.dir, 'mixed-complete.sqlite');
    let privateBindingSha256;
    const result = await withVerifiedManagedLatexRecoveryCopy({ ...source, restoreDatabase: database }, async receipt => {
      const privateAssetRecovery = await map(receipt, f.records, true);
      assert.equal(privateAssetRecovery.status, 'verified');
      ({ bindingSha256: privateBindingSha256 } = privateAssetRecovery);
      return runWithIsolatedLatexRecoveryWriter(receipt, async (databasePath, writerLease) => {
        const options = { databasePath, writerLease, privateAssetRecovery, siteOrigin: 'https://recovery-site.example.test',
          apiOrigin: 'https://recovery-api.example.test', identity: { authorizationUrl() {}, exchangeCode() {} },
          privateAssets: { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] },
          enablePublicAccount: true, enableWriteQuiescence: true };
        assert.throws(() => createLatexAccountServer({ ...options, quotaUsagePilot }), /Recovery requires an isolated account receiver/u);
        assert.throws(() => openLatexCloudStore(databasePath, { writerLease, quotaUsagePilot }),
          { code: 'account-recovery-quota-policy-mismatch' });
        const receiver = createLatexAccountServer(options);
        try {
          const store = openLatexCloudStore(databasePath, { writerLease });
          try {
            assert.equal(store.readProjectQuota, undefined);
            const owner = { accountId: ownerId };
            const { snapshotId, snapshotRevision, snapshotSha256 } = f.records.at(-1);
            const retained = store.readRetainedDownload(owner, { projectId, snapshotId, revision: snapshotRevision });
            assert.equal(hash(retained.payload), snapshotSha256);
          } finally { store.close(); }
          return quotaState(databasePath);
        } finally {
          receiver.closeRooms();
          await new Promise(resolve => receiver.close(resolve));
        }
      }, { privateAssetRecovery, quotaUsagePilot });
    });
    const quotaPolicySha256 = hash(JSON.stringify(['fellowera-inline-lifecycle-rehearsal-v1', [ownerId],
      quotaUsagePilot.recoveryDays, temporaryDays, keptProjectBytes, accountQuotaBytes]));
    assert.equal(result.lineage.privateBindingSha256, privateBindingSha256);
    assert.equal(result.lineage.quotaPolicySha256, quotaPolicySha256);
    const persisted = readLatexAccountReportDatabase(database, db => db.prepare(`SELECT private_binding_sha256 AS "privateBindingSha256",
      quota_policy_sha256 AS "quotaPolicySha256", closed_at IS NOT NULL AS closed FROM latex_account_isolated_recovery_lineage`).get()).value;
    assert.deepEqual({ ...persisted }, { privateBindingSha256, quotaPolicySha256, closed: 1 });
    assert.deepEqual(result.result, original);
    assert.deepEqual(quotaState(database), original);
    assert.deepEqual(await readFile(f.original), beforeBytes);
  });

test('the opt-in private debt receiver preserves ordinary unconfirmed charges and only serves mapped retained files',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withLifecycle: true, uploadDebt: 'settled' });
    const interruption = new Error('synthetic interrupted ordinary debt writer');
    const denied = () => assert.fail('A refused debt recovery reached the listener.');
    async function capture(fixture, name) {
      const archive = join(fixture.dir, name + '.backup');
      const { archive: expectedArchive } = await createLatexAccountBackup({
        database: fixture.original, archive, keyFile: fixture.keyFile,
      });
      return { database: fixture.original, archive, keyFile: fixture.keyFile, expectedArchive, databaseByteLimit: 8 * 1024 * 1024 };
    }
    function setup(fixture) {
      const [mapped] = fixture.records;
      const targetReads = [];
      const privateAssets = { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] };
      return { mapped, targetReads, service: { siteOrigin, apiOrigin, identity: fixtureIdentity, privateAssets,
        quotaUsagePilot: fixture.quotaUsagePilot,
        recoveryMap: { targetNamespaceSha256, records: [mapped], readTarget(target) {
          targetReads.push(target.key);
          assert.equal(target.key, 'staged/' + mapped.assetId);
          return fixture.formatTarget(target);
        } } } };
    }
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    const source = await capture(f, 'settled-debt');
    const sourceBytes = await readFile(f.original);
    const [ownerId] = f.quotaUsagePilot.accountIds;
    const { debt } = f;
    const accountState = database => readLatexAccountReportDatabase(database, db => {
      const allocation = db.prepare(`SELECT asset.bytes, asset.sha256, asset.expires_at, asset.r2_version, asset.etag,
        tracked.bytes AS tracked_bytes, tracked.sha256 AS tracked_sha256, tracked.settled_count, tracked.last_settled_at
        FROM main.latex_private_assets AS asset JOIN main.latex_private_asset_write_tracking AS tracked ON tracked.object_id=asset.id
        WHERE asset.id=?`).get(debt.uploadId);
      const attempts = db.prepare('SELECT count(*) AS count FROM main.latex_private_asset_write_attempts WHERE object_id=?')
        .get(debt.uploadId).count;
      const savedRefs = db.prepare('SELECT count(*) AS count FROM main.latex_private_asset_snapshot_refs WHERE asset_id=?').get(debt.uploadId).count;
      const workingRefs = db.prepare('SELECT count(*) AS count FROM main.latex_working_draft_asset_refs WHERE asset_id=?').get(debt.uploadId).count;
      const inline = prepareLatexQuotaInline(db).read(ownerId);
      const objects = prepareLatexQuotaObjects(db).read(ownerId);
      return { allocation, attempts, savedRefs, workingRefs, usage: combineLatexQuotaUsage(inline, objects) };
    }).value;
    const original = accountState(f.original);
    const { last_settled_at: settledAt, ...allocation } = original.allocation;
    assert.deepEqual(allocation, { bytes: debt.bytes, sha256: debt.sha256, expires_at: debt.expiresAt, r2_version: null, etag: null,
      tracked_bytes: debt.bytes, tracked_sha256: debt.sha256, settled_count: 1 });
    assert.ok(Number.isSafeInteger(settledAt) && settledAt < debt.expiresAt);
    assert.deepEqual([original.attempts, original.savedRefs, original.workingRefs], [0, 0, 0]);
    const usage = original.usage;
    assert.equal(usage.unrootedBytes, debt.bytes);
    assert.equal(usage.totalBytes, usage.currentBytes + usage.historyBytes + usage.workingBytes + debt.bytes);

    const { mapped, targetReads, service } = setup(f);
    await assert.rejects(rehearseManagedLatexLifecyclePrivateExport({ ...source, restoreDatabase: join(f.dir, 'debt-opt-out.sqlite') },
      service, denied), { code: 'account-recovery-copy-held', message: /requires-original-storage-policy/u });
    targetReads.length = 0;
    const copy = join(f.dir, 'debt-retained-copy.sqlite');
    const result = await rehearseManagedLatexLifecyclePrivateDebtExport({ ...source, restoreDatabase: copy }, service, async ({ baseUrl }) => {
      const { request, headers } = await restoredOwner(baseUrl);
      const download = await request('/api/latex/projects/' + projectId + '/snapshots/' + mapped.snapshotId,
        { headers: { ...headers, 'X-Strata-Expected-Revision': String(mapped.snapshotRevision) } });
      assert.equal(download.status, 200);
      assert.equal(hash(new Uint8Array(await download.arrayBuffer())), mapped.snapshotSha256);
      const quota = await request('/api/latex/project-quota', { headers });
      assert.equal(quota.status, 404);
      await quota.body?.cancel();

      const control = body => request(privateAssetControlPath, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + Buffer.from(service.privateAssets.controlKey).toString('base64url'),
        [privateAssetRecoveryNamespaceHeader]: targetNamespaceSha256 }, body: JSON.stringify(body) });
      const retained = { action: 'authorize-read', projectId, method: 'GET', scope: 'retained', path: mapped.path,
        assetId: mapped.assetId, snapshotId: mapped.snapshotId, revision: mapped.snapshotRevision };
      const permitted = await control(retained);
      assert.equal(permitted.status, 200);
      const { intent, ...observed } = await permitted.json();
      assert.deepEqual(observed, { key: 'staged/' + mapped.assetId, bytes: mapped.bytes, sha256: mapped.sha256,
        r2Version: mapped.newR2Version, etag: mapped.newEtag });
      const confirmed = await control({ ...retained, action: 'confirm-read', intent, observed });
      assert.equal(confirmed.status, 200);
      assert.deepEqual(await confirmed.json(), observed);
      for (const body of [
        { ...retained, path: debtPath, assetId: debt.uploadId },
        { action: 'authorize-confirm', uploadId: debt.uploadId },
        { action: 'begin-upload', uploadId: debt.uploadId, bytes: debt.bytes },
      ]) {
        const refused = await control(body);
        assert.equal(refused.status, 404);
        await refused.body?.cancel();
      }
      return accountState(copy);
    });
    assert.equal(result.status, 'rehearsed-held');
    assert.deepEqual(result.result, original);
    assert.deepEqual(accountState(copy), original);
    assert.deepEqual(targetReads, ['staged/' + mapped.assetId]);
    const stored = readLatexAccountReportDatabase(copy, db => db.prepare(`SELECT private_debt_sha256 AS "privateDebtSha256",
      closed_at IS NOT NULL AS closed FROM main.latex_account_isolated_recovery_lineage`).get()).value;
    assert.match(result.lineage.privateDebtSha256, /^[a-f0-9]{64}$/u);
    assert.deepEqual({ ...stored }, { privateDebtSha256: result.lineage.privateDebtSha256, closed: 1 });
    assert.deepEqual(await readFile(f.original), sourceBytes);

    await runWithLatexAccountWriter(f.original, (database, writerLease) => {
      const db = openLatexAccountWriterDatabase(database, writerLease);
      try {
        assert.equal(db.prepare('UPDATE main.latex_private_asset_write_tracking SET sha256=? WHERE object_id=?')
          .run(hash('different tracked payload'), debt.uploadId).changes, 1);
      } finally { closeLatexAccountWriterDatabase(db, writerLease); }
    });
    const malformed = await capture(f, 'malformed-debt');
    await assert.rejects(rehearseManagedLatexLifecyclePrivateDebtExport({ ...malformed, restoreDatabase: join(f.dir, 'malformed-copy.sqlite') },
      service, denied), { code: 'account-recovery-copy-held' });

    const inFlight = await fixture(t, { withLifecycle: true, uploadDebt: 'unresolved' });
    await assert.rejects(runWithLatexAccountWriter(inFlight.original, () => { throw interruption; }), interruption);
    const unresolved = await capture(inFlight, 'unresolved-debt');
    await assert.rejects(rehearseManagedLatexLifecyclePrivateDebtExport({
      ...unresolved, restoreDatabase: join(inFlight.dir, 'unresolved-copy.sqlite'),
    }, setup(inFlight).service, denied), { code: 'account-recovery-copy-held' });
  });

test('the isolated detached-stage profile keeps its full reservation and will not resume creation',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withLifecycle: true, withDetachedStage: true });
    const [ownerId] = f.quotaUsagePilot.accountIds;
    const [mapped] = f.records;
    const interruption = new Error('synthetic interrupted stage source');
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    const archive = join(f.dir, 'detached-recovery.backup');
    const { archive: expectedArchive, capture } = await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile });
    const source = { database: f.original, archive, keyFile: f.keyFile, expectedArchive, databaseByteLimit: 8 * 1024 * 1024 };
    const now = () => Date.parse(capture.through);
    const captureState = database => readLatexAccountReportDatabase(database, db => {
      const stage = db.prepare('SELECT id, expires_at, manifest_digest FROM main.latex_private_creation_stages WHERE id=?').get(f.detached.stageId);
      return { stage, usage: prepareLatexQuotaObjects(db, { now }).read(ownerId) };
    }).value;
    const originalBytes = await readFile(f.original);
    const original = captureState(f.original);
    assert.equal(original.usage.detachedPendingBytes, 131);
    assert.equal(original.usage.detachedExpiredBytes, 0);
    const service = { siteOrigin, apiOrigin, identity: fixtureIdentity, quotaUsagePilot: f.quotaUsagePilot,
      privateAssets: { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] },
      recoveryMap: { targetNamespaceSha256, records: [mapped], readTarget(target) {
        assert.equal(target.key, 'staged/' + mapped.assetId);
        return f.formatTarget(target);
      } } };
    await assert.rejects(rehearseManagedLatexLifecyclePrivateDebtExport({ ...source, restoreDatabase: join(f.dir, 'stage-opt-out.sqlite') },
      service, () => assert.fail('The ordinary profile admitted a detached stage.')), { code: 'account-recovery-copy-held' });
    const copy = join(f.dir, 'detached-copy.sqlite');
    const result = await rehearseManagedLatexLifecyclePrivateDetachedExport({ ...source, restoreDatabase: copy }, service, async ({ baseUrl }) => {
      const { request, headers } = await restoredOwner(baseUrl);
      const download = await request('/api/latex/projects/' + projectId + '/snapshots/' + mapped.snapshotId,
        { headers: { ...headers, 'X-Strata-Expected-Revision': String(mapped.snapshotRevision) } });
      assert.equal(download.status, 200);
      assert.equal(hash(new Uint8Array(await download.arrayBuffer())), mapped.snapshotSha256);
      for (const action of ['reserve', 'commit']) {
        const response = await request('/api/latex/projects/private-creation/' + action, { method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ stageId: f.detached.stageId }) });
        assert.equal(response.status, 404);
        await response.body?.cancel();
      }
      return captureState(copy);
    });
    assert.deepEqual(result.result, original);
    assert.deepEqual(captureState(copy), original);
    const stored = readLatexAccountReportDatabase(copy, db => db.prepare(`SELECT private_stage_debt_sha256 AS "stageDebt",
      private_debt_sha256 AS "ordinaryDebt", closed_at IS NOT NULL AS closed FROM main.latex_account_isolated_recovery_lineage`).get()).value;
    assert.match(result.lineage.privateStageDebtSha256, /^[a-f0-9]{64}$/u);
    assert.deepEqual({ ...stored }, { stageDebt: result.lineage.privateStageDebtSha256, ordinaryDebt: null, closed: 1 });
    assert.deepEqual(await readFile(f.original), originalBytes);
  });

test('a credited-stage receiver requires a distinct pinned namespace and an actual applied credit',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withLifecycle: true, withDetachedStage: true });
    const interruption = new Error('synthetic interrupted uncredited archive source');
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    const archive = join(f.dir, 'uncredited-source.backup');
    const { archive: expectedArchive } = await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile });
    const source = { database: f.original, archive, keyFile: f.keyFile, expectedArchive, databaseByteLimit: 8 * 1024 * 1024 };
    const [mapped] = f.records;
    const reads = [];
    const service = { siteOrigin, apiOrigin, identity: fixtureIdentity, quotaUsagePilot: f.quotaUsagePilot,
      privateAssets: { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] },
      recoveryMap: { targetNamespaceSha256, records: [mapped], readTarget(target) {
        reads.push(target.key);
        return f.formatTarget(target);
      } } };
    const denied = () => assert.fail('A source without verified credit reached the listener.');
    await assert.rejects(rehearseManagedLatexLifecyclePrivateCreditedStageExport({
      ...source, restoreDatabase: join(f.dir, 'same-namespace.sqlite'),
    }, { ...service, creditedStagePolicy: { sourceNamespaceSha256: targetNamespaceSha256, enrollmentSha256: hash('fixture enrollment') } },
    denied), /must use distinct namespaces/u);
    assert.equal(reads.length, 0);
    await assert.rejects(rehearseManagedLatexLifecyclePrivateCreditedStageExport({
      ...source, restoreDatabase: join(f.dir, 'no-credit.sqlite'),
    }, { ...service, creditedStagePolicy: { sourceNamespaceSha256: hash('fixture original namespace'), enrollmentSha256: hash('fixture enrollment') } },
    denied), { code: 'account-recovery-copy-held' });
    assert.deepEqual(reads, ['staged/' + mapped.assetId]);
  });

test('the mixed profile preserves both archived liabilities while the individual profiles hold a combined source',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withLifecycle: true, withDetachedStage: true, uploadDebt: 'settled' });
    const [ownerId] = f.quotaUsagePilot.accountIds;
    const interruption = new Error('synthetic interrupted mixed-debt source');
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    const archive = join(f.dir, 'mixed-debt-recovery.backup');
    const { archive: expectedArchive, capture } = await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile });
    const capturedAt = Date.parse(capture.through);
    const inventory = database => readLatexAccountReportDatabase(database, db => ({
      usage: combineLatexQuotaUsage(prepareLatexQuotaInline(db).read(ownerId), prepareLatexQuotaObjects(db, {
        now: () => capturedAt,
      }).read(ownerId)),
      ordinary: db.prepare('SELECT id, bytes, sha256, expires_at, r2_version, etag FROM main.latex_private_assets WHERE id=?').get(f.debt.uploadId),
      stage: db.prepare('SELECT id, bytes, manifest_digest, expires_at FROM main.latex_private_creation_stages WHERE id=?').get(f.detached.stageId),
    })).value;
    const original = inventory(f.original);
    const originalBytes = await readFile(f.original);
    assert.equal(original.usage.unrootedBytes, f.debt.bytes);
    assert.equal(original.usage.detachedPendingBytes, 131);
    assert.equal(original.ordinary.expires_at, f.debt.expiresAt);
    assert.equal(original.stage.expires_at, Date.parse(f.detached.expiresAt));
    const options = { database: f.original, archive, keyFile: f.keyFile,
      expectedArchive, databaseByteLimit: 8 * 1024 * 1024 };
    const [mapped] = f.records;
    const service = { siteOrigin, apiOrigin, identity: fixtureIdentity, quotaUsagePilot: f.quotaUsagePilot,
      privateAssets: { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] },
      recoveryMap: { targetNamespaceSha256, records: [mapped], readTarget: f.formatTarget } };
    for (const [rehearse, suffix] of [[rehearseManagedLatexLifecyclePrivateDetachedExport, 'detached'],
      [rehearseManagedLatexLifecyclePrivateDebtExport, 'ordinary']]) {
      await assert.rejects(rehearse({ ...options, restoreDatabase: join(f.dir, suffix + '-mixed-hold.sqlite') }, service,
        () => assert.fail('A mixed source reached the listener through an individual profile.')),
      { code: 'account-recovery-copy-held', message: /requires-original-storage-policy/u });
    }
    const copy = join(f.dir, 'mixed-debt-copy.sqlite');
    const result = await rehearseManagedLatexLifecyclePrivateMixedDebtExport({ ...options, restoreDatabase: copy },
      service, async ({ baseUrl }) => {
        const { request, headers } = await restoredOwner(baseUrl);
        const source = await request('/api/latex/projects/' + projectId + '/snapshots/' + mapped.snapshotId,
          { headers: { ...headers, 'X-Strata-Expected-Revision': String(mapped.snapshotRevision) } });
        assert.equal(source.status, 200);
        assert.equal(hash(new Uint8Array(await source.arrayBuffer())), mapped.snapshotSha256);
        for (const uploadId of [f.debt.uploadId, f.detached.uploads[0].uploadId]) {
          const refused = await request(privateAssetControlPath, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
            Authorization: 'Bearer ' + Buffer.from(service.privateAssets.controlKey).toString('base64url'),
            [privateAssetRecoveryNamespaceHeader]: targetNamespaceSha256 },
          body: JSON.stringify({ action: 'authorize-confirm', uploadId }) });
          assert.equal(refused.status, 404);
          await refused.body?.cancel();
        }
        return inventory(copy);
      });
    assert.equal(result.status, 'rehearsed-held');
    assert.deepEqual(result.result, original);
    assert.deepEqual(inventory(copy), original);
    assert.deepEqual(await readFile(f.original), originalBytes);
    const { privateDebtSha256, privateStageDebtSha256 } = result.lineage;
    assert.match(privateDebtSha256, /^[a-f0-9]{64}$/u);
    assert.match(privateStageDebtSha256, /^[a-f0-9]{64}$/u);
    assert.notEqual(privateDebtSha256, privateStageDebtSha256);
    const lineage = readLatexAccountReportDatabase(copy, db => db.prepare(`SELECT private_debt_sha256 AS "privateDebtSha256",
      private_stage_debt_sha256 AS "privateStageDebtSha256", closed_at IS NOT NULL AS closed
      FROM main.latex_account_isolated_recovery_lineage`).get()).value;
    assert.deepEqual({ ...lineage }, { privateDebtSha256, privateStageDebtSha256, closed: 1 });
  });

test('a combined managed receiver admits one fixed-font physical slot and records all three verified policy bindings',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t, { withSibling: true, withLifecycle: true, withPublicFont: true });
    const { quotaUsagePilot } = f;
    const [ownerId] = quotaUsagePilot.accountIds;
    const older = f.records[0];
    const { snapshotId, snapshotRevision, snapshotSha256, historyId } = f.records.at(-1);
    const selectedSnapshot = { projectId, ownerId, snapshotId, snapshotRevision, snapshotSha256 };
    const records = f.records.filter(record => record.snapshotId === snapshotId);
    const privateAssets = { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] };
    const interruption = new Error('synthetic interrupted source with retained font');
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    async function capture(name) {
      const archive = join(f.dir, name + '.backup');
      const { archive: expectedArchive } = await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile });
      return { database: f.original, archive, keyFile: f.keyFile, expectedArchive, databaseByteLimit: 8 * 1024 * 1024 };
    }
    const source = await capture('combined');
    const sourceBytes = await readFile(f.original);
    const targetReads = [];
    const readTarget = target => {
      targetReads.push(target.key);
      return f.formatTarget(target);
    };
    const denied = () => assert.fail('An unverified recovery reached the listener.');
    const rehearse = (target, selectedRecords, exercise = denied, backup = source) =>
      rehearseManagedLatexLifecyclePrivatePublicFontExport({ ...backup, restoreDatabase: target },
        { siteOrigin, apiOrigin, identity: fixtureIdentity, quotaUsagePilot, selectedSnapshot, privateAssets,
          recoveryMap: { targetNamespaceSha256, records: selectedRecords, readTarget } }, exercise);

    await assert.rejects(rehearse(join(f.dir, 'combined-extra-slot.sqlite'), f.records), {
      code: 'account-private-recovery-map-held', reason: 'public-font-private-selection-mismatch',
    });
    await assert.rejects(rehearse(join(f.dir, 'combined-missing-sibling.sqlite'), [records[0]]), {
      code: 'account-private-recovery-map-held', reason: 'incomplete-snapshot-coverage',
    });
    assert.deepEqual(targetReads, []);

    const copy = join(f.dir, 'combined-complete.sqlite');
    const signatures = await rehearse(copy, records, async ({ baseUrl }) => {
      const { request, headers } = await restoredOwner(baseUrl);
      const download = (id, revision) => request('/api/latex/projects/' + projectId + '/snapshots/' + id, { headers: {
        ...headers, 'X-Strata-Expected-Revision': String(revision),
      } });
      const oldSlot = await download(older.snapshotId, older.snapshotRevision);
      assert.equal(oldSlot.status, 404);
      await oldSlot.body?.cancel();
      const current = await download(f.current.snapshotId, f.current.snapshotRevision);
      assert.equal(current.status, 404);
      await current.body?.cancel();
      const chosen = await download(snapshotId, snapshotRevision);
      assert.equal(chosen.status, 200);
      assert.equal(chosen.headers.get(publicFontRecoveryHeader), publicFontPrivateRecoveryProfile);
      return hash(new Uint8Array(await chosen.arrayBuffer()));
    });
    assert.equal(signatures.status, 'rehearsed-held');
    assert.equal(signatures.result, snapshotSha256);
    assert.deepEqual(targetReads.sort(), records.map(({ assetId }) => 'staged/' + assetId).sort());
    const archiveSha256 = source.expectedArchive.sha256;
    const ordered = [...records].sort((a, b) => a.path < b.path ? -1 : 1);
    const privateBindingSha256 = hash(JSON.stringify(['fellowera-private-recovery-map-v1', {
      schemaVersion: 1, targetNamespaceSha256, archiveSha256, records: ordered, completeSnapshots: true,
    }]));
    const quotaPolicySha256 = hash(JSON.stringify(['fellowera-inline-lifecycle-rehearsal-v1',
      [ownerId], quotaUsagePilot.recoveryDays, temporaryDays, keptProjectBytes, accountQuotaBytes]));
    const publicFontBindingSha256 = hash(JSON.stringify(['fellowera-managed-public-font-v1', archiveSha256,
      { ...selectedSnapshot, siteOrigin, apiOrigin, historyId, publicFont: publicFontReference, privateBindingSha256 }, publicFontAssets]));
    const expected = { privateBindingSha256, quotaPolicySha256, publicFontBindingSha256 };
    for (const [field, value] of Object.entries(expected)) assert.equal(signatures.lineage[field], value);
    const persisted = readLatexAccountReportDatabase(copy, db => db.prepare(`SELECT private_binding_sha256 AS "privateBindingSha256",
      quota_policy_sha256 AS "quotaPolicySha256", public_font_binding_sha256 AS "publicFontBindingSha256",
      closed_at IS NOT NULL AS closed FROM main.latex_account_isolated_recovery_lineage`).get()).value;
    assert.deepEqual({ ...persisted }, { ...expected, closed: 1 });
    assert.deepEqual(await readFile(f.original), sourceBytes);

    await runWithLatexAccountWriter(f.original, (database, writerLease) => {
      const db = openLatexAccountWriterDatabase(database, writerLease);
      try {
        assert.equal(db.prepare("DELETE FROM latex_quota_inline_working_items WHERE project_id=? AND kind='text'")
          .run(projectId).changes, 1);
      } finally { closeLatexAccountWriterDatabase(db, writerLease); }
    });
    const incomplete = await capture('combined-incomplete-quota');
    targetReads.length = 0;
    await assert.rejects(rehearse(join(f.dir, 'combined-refused-quota.sqlite'), records, denied, incomplete), {
      code: 'account-recovery-copy-held', message: /unverified-quota-footprint/u,
    });
    assert.equal(targetReads.length, 2);
  });

test('binds private reads to the live managed rehearsal and keeps the recovered content connection query-only',
  { skip: process.platform !== 'linux' }, async t => {
    const f = await fixture(t);
    const interruption = new Error('synthetic interrupted source');
    await assert.rejects(runWithLatexAccountWriter(f.original, () => { throw interruption; }), interruption);
    const archive = join(f.dir, 'managed-source.backup');
    const pin = (await createLatexAccountBackup({ database: f.original, archive, keyFile: f.keyFile })).archive;
    const databaseByteLimit = 8 * 1024 * 1024;
    const scope = { database: f.original, keyFile: f.keyFile, archive, expectedArchive: pin, databaseByteLimit };
    const database = join(f.dir, 'managed-copy.sqlite');
    const untouched = await readFile(f.original);
    let verified, privateBinding;
    const mappingOptions = { database, archive, keyFile: f.keyFile, databaseByteLimit, expectedArchive: pin,
      targetNamespaceSha256, records: f.records };
    const notRead = () => assert.fail('Unverified access must stop before reading the destination.');
    const siteOrigin = 'https://recovery-site.example.test';
    const apiOrigin = 'https://recovery-api.example.test';
    const identity = { authorizationUrl() {}, exchangeCode() {} };
    const privateAssets = { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] };
    const exercised = await withVerifiedManagedLatexRecoveryCopy({ ...scope, restoreDatabase: database }, async receipt => {
      verified = receipt;
      assert.equal(isMatchingPrivateRecoveryRestore(verified, database, pin), false);
      assert.deepEqual(await verifyPrivateRecoveryMap({ ...mappingOptions, restoreReceipt: { ...receipt }, readTarget: notRead }),
        { status: 'held', reason: 'restore-receipt-mismatch' });
      const sameProvider = f.records.map(row => ({ ...row, newR2Version: row.oldR2Version }));
      assert.deepEqual(await verifyPrivateRecoveryMap({ ...mappingOptions, records: sameProvider, restoreReceipt: receipt, readTarget: notRead }),
        { status: 'held', reason: 'target-generation-not-separated' });
      let observedSignal;
      privateBinding = await verifyPrivateRecoveryMap({ ...mappingOptions, restoreReceipt: receipt, readTarget(target, signal) {
        observedSignal = signal;
        return f.formatTarget(target);
      } });
      assert.equal(privateBinding.status, 'verified');
      assert.ok(observedSignal instanceof AbortSignal && !observedSignal.aborted);
      assert.equal(verifiedPrivateRecoveryBinding(privateBinding, database), null);
      assert.ok(verifiedPrivateRecoveryBinding(privateBinding, database, receipt));
      return runWithIsolatedLatexRecoveryWriter(receipt, (databasePath, writerLease) => {
        assert.throws(() => createLatexAccountServer({ databasePath, writerLease, siteOrigin, apiOrigin, identity, privateAssets }),
          /requires its verified retained-read profile/u);
        const store = openLatexCloudStore(databasePath, { writerLease });
        try {
          const owner = { accountId: f.records[0].ownerId };
          const retained = store.readRetainedDownload(owner,
            { projectId, snapshotId: f.records[0].snapshotId, revision: f.records[0].snapshotRevision });
          assert.equal(hash(retained.payload), f.records[0].snapshotSha256);
          assert.throws(() => store.releaseHistoricalSnapshot(owner, { projectId, snapshotId: f.records[0].snapshotId }),
            error => (error.errcode & 255) === 8);
        } finally { store.close(); }
      }, { privateAssetRecovery: privateBinding });
    });
    assert.equal(exercised.lineage.privateBindingSha256, privateBinding.bindingSha256);
    assert.deepEqual(await readFile(f.original), untouched);
    assert.deepEqual(await verifyPrivateRecoveryMap({ ...mappingOptions, restoreReceipt: verified, readTarget: notRead }),
      { status: 'held', reason: 'restore-receipt-mismatch' });
    assert.throws(() => openLatexCloudStore(database), { code: 'account-writer-lease-required' });

    const detached = join(f.dir, 'proof-lifetime.sqlite');
    const began = Promise.withResolvers();
    const deliver = Promise.withResolvers();
    let running;
    await withVerifiedManagedLatexRecoveryCopy({ ...scope, restoreDatabase: detached }, async receipt => {
      running = verifyPrivateRecoveryMap({ ...mappingOptions, database: detached, restoreReceipt: receipt, async readTarget(target) {
        began.resolve();
        await deliver.promise;
        return f.formatTarget(target);
      } });
      await Promise.race([began.promise, running]);
    });
    deliver.resolve();
    assert.deepEqual(await running, { status: 'held', reason: 'restore-receipt-mismatch' });
  });
