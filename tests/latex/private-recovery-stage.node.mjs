import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { inspectExpiredPrivateStage } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { prepareCombinedPrivateRecoveryDebt, prepareOrdinaryPrivateRecoveryDebt } from '../../scripts/latex-account-private-recovery-debt.mjs';
import { prepareDetachedPrivateRecoveryStages } from '../../scripts/latex-account-private-recovery-stage.mjs';
import { latexPrivateRetirementReceiptSchema } from '../../scripts/latex-account-private-retirement.mjs';
import { latexPrivateStageBalanceSchema } from '../../scripts/latex-account-private-stage-balance.mjs';
import { preparePrivateStageClosure } from '../../scripts/latex-account-private-stage-closure.mjs';
import { prepareLatexQuotaObjects } from '../../scripts/latex-account-quota-objects.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';

const hash = input => createHash('sha256').update(input).digest('hex');
const title = 'Synthetic staged manuscript';
const projectId = 'recovery-stage-fixture';
const retiredProjectId = 'recovery-retired-fixture';
const main = '\\documentclass{article}\n\\begin{document}\nA synthetic test.\n\\end{document}\n';
const held = { code: 'account-recovery-copy-held', reason: 'unverified-detached-private-stage-debt' };
const ordinaryHeld = { code: 'account-recovery-copy-held', reason: 'unverified-ordinary-private-debt' };

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try { return run(); }
  finally { db.exec('ROLLBACK'); }
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fellowera-stage-recovery-'));
  const database = join(dir, 'account.sqlite');
  let time = 1_800_000_000_000;
  const now = () => time;
  const sessions = openLatexAccountSessions(database, now);
  function signIn(subject) {
    const { state, token } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const sessionToken = sessions.completeLogin(token, { issuer: 'https://identity.example.test', subject }, { state });
    const principal = sessions.principal(sessionToken);
    assert.ok(principal);
    return { ownerId: principal.accountId, principal, session: accountSessionDigest(sessionToken),
      credential: { kind: 'browser', sessionToken,
      checkpointOwner: accountCheckpointOwner(sessionToken, principal) } };
  }
  const owner = signIn('enrolled');
  const peer = signIn('unenrolled');
  sessions.close();
  const accountIds = [owner.ownerId];
  const authority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32),
    projectIds: [projectId, retiredProjectId], trackWrites: true }, { now, audience: 'https://account.example.test' });
  const store = openLatexCloudStore(database, { now, privateAssetAuthority: authority,
    quotaUsagePilot: { accountIds, enforce: true },
    privateCreationPilot: { accountIds: [...accountIds, peer.ownerId],
      maxPendingOwnerBytes: 10_000, maxPendingServiceBytes: 20_000 } });
  const { receipt } = store.provisionProject({ projectId, title, ownerId: owner.ownerId, members: [],
    payload: blankLatexAccountStarter(title) });
  const db = new DatabaseSync(database);
  t.after(() => { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

  const stages = store.privateProjectCreation;
  function reserve(operationId, entries, actor = owner) {
    return stages.reserve(actor.credential, { operationId, manifest: { title, main: 'main.tex', engine: 'pdflatex', files: [
      { path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(main), sha256: hash(main) },
      ...entries.map(([path, bytes]) => ({ path, kind: 'asset', bytes, sha256: hash(path) })),
    ] } });
  }
  function ready({ uploadId, bytes, sha256 }) {
    const { intent } = stages.uploadDecision(owner.credential, { action: 'authorize-confirm', uploadId });
    const observed = { key: 'staged/' + uploadId, bytes, sha256, r2Version: 'fixture-version', etag: sha256.slice(0, 32) };
    assert.ok(stages.uploadDecision(owner.credential, { action: 'commit-upload', uploadId, intent, observed }));
  }
  function startWrite({ uploadId, bytes }) {
    const { writeReceipt } = stages.uploadDecision(owner.credential, { action: 'begin-upload', uploadId, bytes });
    assert.ok(writeReceipt);
    return () => store.finishPrivateAssetWrite({ uploadId, writeReceipt, outcome: 'settled' });
  }
  function reserveOrdinary(bytes, target = projectId) {
    const base = target === projectId ? receipt : store.provisionProject({ projectId: target, title,
      ownerId: owner.ownerId, members: [], payload: blankLatexAccountStarter(title) }).receipt;
    const sha256 = hash(target);
    const reserved = store.privateAssets.reserveUpload(owner.principal, owner.session, target, base.snapshotRevision,
      'ordinary-upload-' + target, { path: 'images/ordinary.png', snapshotId: base.snapshotId, byteLength: bytes, sha256 });
    assert.equal(reserved.status, 201);
    const { uploadId } = reserved;
    const { writeReceipt } = store.privateAssets.uploadDecision(owner.principal, owner.session, { action: 'begin-upload', uploadId, bytes });
    assert.ok(writeReceipt);
    return { ...reserved, bytes, sha256, finish: () => store.finishPrivateAssetWrite({ uploadId, writeReceipt, outcome: 'settled' }),
      remove: () => store.deleteProject(owner.principal,
        { projectId: target, operationId: 'retire-' + target, expectedRevision: base.snapshotRevision }) };
  }
  const prepare = (connection = db, at = now(), cohort = accountIds) =>
    prepareDetachedPrivateRecoveryStages(connection, at, cohort);
  function inspect(connection = db, at = now()) {
    const proof = prepare(connection, at);
    const usage = prepareLatexQuotaObjects(connection, { now: () => at }).read(owner.ownerId);
    proof.verify(owner.ownerId, usage);
    return { proof, usage };
  }
  return { db, database, owner, peer, receipt, now, moveClock: at => { time = at; }, reserve, ready, startWrite,
    prepare, inspect, accountIds, reserveOrdinary };
}

test('detached recovery preserves capture-time charges and real registrations without maintenance indexes', t => {
  const f = fixture(t);
  const empty = transaction(f.db, () => f.inspect().proof.sha256);
  const stage = f.reserve('stage-open', [['images/pending.png', 131]]);
  const [part] = stage.uploads;
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'latex_snapshot_refs_by_asset'").get(), undefined);
  const expiry = Date.parse(stage.expiresAt);
  const digest = transaction(f.db, () => {
    const { proof, usage } = f.inspect(f.db, expiry - 1);
    assert.equal(usage.detachedPendingBytes, 131);
    assert.equal(usage.detachedExpiredBytes, 0);
    assert.equal(proof.hasTrackedPart(part.uploadId), true);
    assert.equal(proof.hasTrackedPart('not-a-proven-part'), false);
    assert.throws(() => proof.verify(f.peer.ownerId, usage), held);
    assert.throws(() => proof.verify(f.owner.ownerId, { ...usage, detachedPendingBytes: 0 }), held);
    return proof.sha256;
  });
  assert.match(digest, /^[a-f0-9]{64}$/u);
  assert.notEqual(digest, empty);
  const reopened = new DatabaseSync(f.database, { readOnly: true });
  try {
    assert.equal(transaction(reopened, () => f.inspect(reopened, expiry - 1).proof.sha256), digest);
    transaction(reopened, () => {
      const { proof, usage } = f.inspect(reopened, expiry);
      assert.notEqual(proof.sha256, digest);
      assert.equal(usage.detachedPendingBytes, 0);
      assert.equal(usage.detachedExpiredBytes, 131);
    });
  } finally { reopened.close(); }
});

test('detached recovery verifies an actual seal with a ready sibling and an older write settled after closure', t => {
  const f = fixture(t);
  const indexSql = readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8');
  f.db.exec(indexSql);
  // UTF-16 writer order reverses these paths relative to SQLite BINARY order.
  const activeWritePath = 'images/𠀀.png';
  const readyPath = 'images/\uE000.png';
  const stage = f.reserve('stage-expired', [[activeWritePath, 83], [readyPath, 90]]);
  assert.deepEqual(stage.uploads.map(part => part.path), [readyPath, activeWritePath]);
  const delayed = stage.uploads.find(part => part.path === activeWritePath);
  const ready = stage.uploads.find(part => part.path === readyPath);
  const finishDelayedWrite = f.startWrite(delayed);
  f.startWrite(ready)();
  f.ready(ready);
  const expiry = Date.parse(stage.expiresAt);
  f.moveClock(expiry);
  const { identitySha256 } = transaction(f.db, () => inspectExpiredPrivateStage(f.db, stage.stageId, expiry));
  const close = preparePrivateStageClosure(f.db, { now: f.now });
  assert.deepEqual(close({ stageId: stage.stageId, identitySha256 }),
    { status: 'closed', stageId: stage.stageId, identitySha256, closedAt: expiry, replayed: false });
  assert.throws(() => transaction(f.db, f.prepare), held);
  f.moveClock(expiry + 25);
  finishDelayedWrite();
  const open = f.reserve('stage-still-open', [['images/open.png', 131]]);
  const snapshot = transaction(f.db, () => {
    const { proof, usage } = f.inspect();
    assert.equal(usage.detachedPendingBytes, 131);
    assert.equal(usage.detachedExpiredBytes, 173);
    for (const part of [...stage.uploads, ...open.uploads]) assert.equal(proof.hasTrackedPart(part.uploadId), true);
    const writes = f.db.prepare('SELECT settled_count AS count,last_settled_at AS at FROM latex_private_asset_write_tracking WHERE object_id=?')
      .get(delayed.uploadId);
    assert.deepEqual({ ...writes }, { count: 1, at: expiry + 25 });
    return proof.sha256;
  });
  assert.equal(transaction(f.db, () => f.inspect().proof.sha256), snapshot);
  f.db.exec('DROP INDEX latex_snapshot_refs_by_asset; DROP INDEX latex_working_refs_by_asset;');
  assert.equal(transaction(f.db, () => inspectExpiredPrivateStage(f.db, stage.stageId, expiry)), null);
  assert.equal(transaction(f.db, () => f.inspect().proof.sha256), snapshot);
  assert.throws(() => transaction(f.db, () => f.prepare(f.db, expiry - 1)), held);
  assert.throws(() => transaction(f.db, () => {
    f.db.exec("DROP TRIGGER latex_private_creation_closed_write; CREATE TRIGGER latex_private_creation_closed_write " +
      "BEFORE INSERT ON latex_private_asset_write_attempts BEGIN SELECT 1; END;");
    f.prepare();
  }), held);
  assert.throws(() => transaction(f.db, () => {
    f.db.prepare('UPDATE latex_private_creation_stage_closures SET identity_sha256=? WHERE stage_id=?')
      .run(hash('different seal'), stage.stageId);
    f.prepare();
  }), held);
});

test('detached recovery holds malformed manifests, tracking, aliases and orphan closure rows', t => {
  const f = fixture(t);
  const stage = f.reserve('stage-no-credit', [['images/open.png', 131]]);
  const [part] = stage.uploads;
  const { manifest } = f.db.prepare('SELECT manifest FROM latex_private_creation_stages WHERE id=?').get(stage.stageId);
  function rejects(change) {
    assert.throws(() => transaction(f.db, () => { change(); f.prepare(); }), held);
  }
  for (const rewritten of [JSON.stringify(JSON.parse(manifest), null, 1), manifest.replace('"pdflatex"', '"unknown"')]) {
    rejects(() => f.db.prepare('UPDATE latex_private_creation_stages SET manifest=?,manifest_digest=? WHERE id=?')
      .run(rewritten, hash(rewritten), stage.stageId));
  }
  rejects(() => f.db.prepare('UPDATE latex_private_asset_write_tracking SET bytes=bytes+1 WHERE object_id=?').run(part.uploadId));
  rejects(() => f.db.prepare('DELETE FROM latex_private_asset_write_tracking WHERE object_id=?').run(part.uploadId));
  rejects(() => f.db.prepare('UPDATE latex_private_asset_write_tracking SET settled_count=1,last_settled_at=? WHERE object_id=?')
    .run(f.now() + 1, part.uploadId));
  rejects(() => f.db.prepare(`INSERT INTO latex_private_assets
    (project_id,id,path,actor_id,session_digest,operation_id,base_revision,base_snapshot_id,base_history_id,bytes,sha256,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(projectId, part.uploadId, part.path, f.owner.ownerId, hash('synthetic session'),
      'same-object-alias', 1, f.receipt.snapshotId, 'fixture-history', part.bytes, part.sha256, f.now() + 1));
  rejects(() => f.db.prepare('INSERT INTO latex_private_creation_stage_closures VALUES (?,?,?)')
    .run('missing-stage', hash('orphan signature'), f.now()));
  const proof = transaction(f.db, () => f.inspect().proof.sha256);
  assert.match(proof, /^[a-f0-9]{64}$/u);
});

test('detached recovery only admits enrolled owners and holds populated settlement scope', t => {
  const f = fixture(t);
  f.reserve('enrolled-stage', [['images/enrolled.png', 131]]);
  f.db.exec(latexPrivateStageBalanceSchema);
  assert.match(transaction(f.db, () => f.inspect().proof.sha256), /^[a-f0-9]{64}$/u);
  assert.throws(() => transaction(f.db, () => {
    f.db.prepare('INSERT INTO latex_private_stage_balance_scope VALUES (1,?,?)').run(hash('test namespace'), hash('test enrollment'));
    f.prepare();
  }), held);
  f.reserve('peer-stage', [['images/peer.png', 12]], f.peer);
  assert.throws(() => transaction(f.db, f.prepare), held);
  assert.throws(() => transaction(f.db, () => f.prepare(f.db, f.now(), [...f.accountIds, f.peer.ownerId])), held);
});

test('mixed recovery reconciles four charge categories independently at the same capture time', t => {
  const f = fixture(t);
  const ownerId = f.owner.ownerId;
  f.reserveOrdinary(41).finish();
  const retirement = f.reserveOrdinary(53, retiredProjectId);
  retirement.remove();
  f.moveClock(f.now() + 1);
  retirement.finish();
  transaction(f.db, () => {
    const { usage } = f.inspect();
    prepareOrdinaryPrivateRecoveryDebt(f.db, f.now())(ownerId, usage);
  });

  const expires = f.reserve('mixed-stage-expired', [['images/old.png', 67]]);
  f.moveClock(Date.parse(expires.expiresAt));
  f.reserve('mixed-stage-pending', [['images/new.png', 89]]);
  const { verify, usage } = transaction(f.db, () => {
    const { proof: stage, usage } = f.inspect();
    assert.deepEqual([usage.unrootedBytes, usage.pendingReleaseBytes, usage.detachedPendingBytes, usage.detachedExpiredBytes],
      [41, 53, 89, 67]);
    assert.throws(() => prepareOrdinaryPrivateRecoveryDebt(f.db, f.now()), ordinaryHeld);
    const { verify, stageSha256 } = prepareCombinedPrivateRecoveryDebt(f.db, f.now(), f.accountIds);
    assert.equal(stageSha256, stage.sha256);
    verify(ownerId, usage);
    assert.throws(() => verify(ownerId, { ...usage, unrootedBytes: 42, pendingReleaseBytes: 52 }), ordinaryHeld);
    assert.throws(() => verify(ownerId, { ...usage, detachedPendingBytes: 90, detachedExpiredBytes: 66 }), held);
    assert.throws(() => verify(f.peer.ownerId, { ...usage, unrootedBytes: 0, pendingReleaseBytes: 0 }), held);
    return { verify, usage };
  });
  assert.throws(() => verify(ownerId, usage), ordinaryHeld);
});

test('mixed recovery admits only verified stage trackers and holds ordinary or stage aliases and settlement claims', t => {
  const f = fixture(t);
  const ordinary = f.reserveOrdinary(43);
  const stage = f.reserve('mixed-stage-proof', [['images/import.png', 71]]);
  const [part] = stage.uploads;
  const prepare = () => prepareCombinedPrivateRecoveryDebt(f.db, f.now(), f.accountIds);
  function rejects(expected, change) {
    assert.throws(() => transaction(f.db, () => { change?.(); prepare(); }), expected);
  }
  rejects(held);
  ordinary.finish();
  const retirement = f.reserveOrdinary(59, retiredProjectId);
  retirement.finish();
  retirement.remove();

  rejects(ordinaryHeld, () => {
    f.db.prepare('INSERT INTO latex_private_asset_write_tracking (object_id,bytes,sha256,registered_at) VALUES (?,?,?,?)')
      .run('create-zz-unproven', part.bytes, part.sha256, f.now());
    assert.equal(f.prepare().hasTrackedPart('create-zz-unproven'), false);
  });
  rejects(ordinaryHeld, () => f.db.prepare('DELETE FROM latex_private_asset_write_tracking WHERE object_id=?').run(ordinary.uploadId));
  rejects(ordinaryHeld, () => f.db.prepare('UPDATE latex_private_asset_write_tracking SET sha256=? WHERE object_id=?')
    .run(hash('other ordinary object'), retirement.uploadId));
  rejects(held, () => f.db.prepare(`INSERT INTO latex_private_assets
    (project_id,id,path,actor_id,session_digest,operation_id,base_revision,base_snapshot_id,base_history_id,bytes,sha256,expires_at)
    SELECT project_id,?,path,actor_id,session_digest,'mixed-stage-alias',base_revision,base_snapshot_id,base_history_id,?,?,expires_at
    FROM latex_private_assets WHERE id=?`).run(part.uploadId, part.bytes, part.sha256, ordinary.uploadId));
  rejects(held, () => f.db.prepare('UPDATE latex_private_asset_retirements SET object_id=?,bytes=?,sha256=? WHERE object_id=?')
    .run(part.uploadId, part.bytes, part.sha256, retirement.uploadId));

  const liveExpiry = Date.parse(ordinary.expiresAt);
  f.moveClock(liveExpiry + 1);
  f.db.exec(latexPrivateRetirementReceiptSchema);
  rejects(held, () => {
    const identity = hash('synthetic closure');
    f.db.prepare('INSERT INTO latex_private_upload_closures VALUES (?,?,?)').run(ordinary.uploadId, identity, liveExpiry);
    f.db.prepare(`INSERT INTO latex_private_upload_release_claims
      (object_id,identity_sha256,charge_sha256,namespace_sha256,attempt_id,prepared_at) VALUES (?,?,?,?,?,?)`)
      .run(ordinary.uploadId, identity, hash('synthetic charge'), hash('settlement namespace'), 'ordinary-claim', f.now());
  });
  transaction(f.db, () => prepare().verify(f.owner.ownerId, f.inspect().usage));
});
