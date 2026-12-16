import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { preparePrivateStageBalance } from '../../scripts/latex-account-private-stage-balance.mjs';
import { preparePrivateStageClosure, preparePrivateStagePartClaim } from '../../scripts/latex-account-private-stage-closure.mjs';
import { planLatexPrivateStageMaintenance, readPrivateStageMaintenancePart } from '../../scripts/latex-account-private-stage-maintenance-plan.mjs';
import { inspectExpiredPrivateStage, latexAccountPrivateReclamationReport } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { privateStagePartMarkerDigest } from '../../tools/latex-private-retirement-marker.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const author = 'synthetic-session-display';
const filename = 'figures/synthetic-private-note.png';
const namespaceSha256 = sha('synthetic namespace');
const main = '\\documentclass{article}\n\\begin{document}Source\\end{document}\n';

function read(db, run) {
  db.exec('BEGIN');
  try { return run(); }
  finally { db.exec('ROLLBACK'); }
}

function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'latex-maintenance-plan-'));
  const database = join(path, 'account.sqlite');
  let timestamp = 1_800_000_000_000;
  const now = () => timestamp;
  const sessions = openLatexAccountSessions(database, now);
  const login = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(login.token, login.state));
  const sessionToken = sessions.completeLogin(login.token, { issuer: 'https://identity.test.invalid',
    subject: author, displayName: author }, { state: login.state });
  const principal = sessions.principal(sessionToken);
  const credential = { kind: 'browser', sessionToken, checkpointOwner: accountCheckpointOwner(sessionToken, principal) };
  const authority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32),
    projectIds: ['synthetic-project'], trackWrites: true }, { now, audience: 'https://account.test.invalid' });
  const store = openLatexCloudStore(database, { now, privateAssetAuthority: authority,
    privateCreationPilot: { accountIds: [principal.accountId], maxPendingOwnerBytes: 1_000_000, maxPendingServiceBytes: 1_000_000 },
    quotaUsagePilot: { accountIds: [principal.accountId], enforce: true, retirementReceiptNamespace: namespaceSha256, detachedStageBalance: true } });
  const db = new DatabaseSync(database);
  t.after(() => { db.close(); store.close(); sessions.close(); rmSync(path, { recursive: true, force: true }); });
  db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
  const api = store.privateProjectCreation;
  const balance = preparePrivateStageBalance(db, { namespaceSha256 });
  assert.equal(balance.enroll().status, 'enrolled');
  const verifyBoundary = ({ object }) => ({ namespaceSha256, writerSha256: sha('writer scope'), backupSha256: sha('approved backups'),
    observation: { status: 'absent', key: object.key } });
  const prepare = (request, original) => preparePrivateStagePartClaim(db, { namespaceSha256, now,
    verifyBoundary: item => ({ ...verifyBoundary(item), ...(original && { observation: { status: 'present', ...original } }) }),
  })(request);
  const close = preparePrivateStageClosure(db, { now });

  function reserve(operationId, readySibling = false) {
    const files = [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(main), sha256: sha(main) },
      { path: filename, kind: 'asset', bytes: 41, sha256: sha(filename) }];
    const sibling = 'figures/ready-control.png';
    if (readySibling) files.push({ path: sibling, kind: 'asset', bytes: 61, sha256: sha(sibling) });
    const stage = api.reserve(credential, { operationId, manifest: { title: 'Synthetic envelope',
      main: 'main.tex', engine: 'pdflatex', files } });
    const part = stage.uploads.find(({ path: result }) => result === filename);
    const ready = stage.uploads.find(({ path: result }) => result === sibling);
    if (ready) {
      const { uploadId, bytes, sha256 } = ready;
      const { intent } = api.uploadDecision(credential, { action: 'authorize-confirm', uploadId });
      assert.ok(api.uploadDecision(credential, { action: 'commit-upload', uploadId, intent,
        observed: { key: 'staged/' + uploadId, bytes, sha256, r2Version: 'mock-ready-version', etag: sha256.slice(0, 32) } }));
    }
    return { ...stage, part, ready, select: { stageId: stage.stageId, objectId: part.uploadId } };
  }

  function seal(stage) {
    const item = read(db, () => inspectExpiredPrivateStage(db, stage.stageId, now()));
    const request = { ...stage.select, identitySha256: item.identitySha256 };
    assert.equal(close(request).status, 'closed');
    return request;
  }

  const count = table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const footprint = () => ['latex_private_creation_stage_closures', 'latex_private_creation_release_claims',
    'latex_private_creation_release_receipts', 'latex_private_stage_balance_receipts'].map(count);

  return { database, db, reserve, seal, footprint, prepare, balance, now, ownerId: principal.accountId,
    advance(ms) { timestamp += ms; },
    plan(options) { return planLatexPrivateStageMaintenance(database, { now, namespaceSha256, ...options }); },
    begin(part) { return api.uploadDecision(credential, { action: 'begin-upload', uploadId: part.uploadId, bytes: part.bytes }); },
    finish(part, { writeReceipt }) { store.finishPrivateAssetWrite({ uploadId: part.uploadId, writeReceipt, outcome: 'not-started' }); },
  };
}

test('continues tied expiry pages at the original cutoff and redacts public output', t => {
  const f = fixture(t);
  const first = f.reserve('private-operation-one', true);
  const second = f.reserve('private-operation-two');
  f.advance(2000);
  const later = f.reserve('not-expired-at-initial-cutoff');
  f.advance(15 * 60_000 - 2000);
  const before = f.footprint();
  const { mode, ...summary } = f.plan({ limit: 1 });
  assert.ok(['standalone', 'wal'].includes(mode));
  assert.equal(summary.scannedStages, 1);
  assert.equal(summary.hasMore, true);
  assert.equal(summary.parts.unsealed.count, 1);
  assert.equal(Object.hasOwn(summary, 'nextAfter'), false);
  assert.equal(Object.hasOwn(summary, 'intent'), false);
  const output = JSON.stringify(summary);
  for (const secret of [first.stageId, second.stageId, first.part.uploadId, later.stageId, f.ownerId, author, filename, namespaceSha256]) {
    assert.equal(output.includes(secret), false);
  }

  const head = f.plan({ limit: 1, includeMetadata: true, select: first.select });
  const legacy = latexAccountPrivateReclamationReport(f.database, { now: f.now, limit: 1,
    includeMetadata: true, includeExpiredReservations: true });
  const firstPageId = legacy.expiredReservations.detachedStages.items[0].source.stageId;
  assert.equal(Boolean(head.nextAfter), true);
  assert.equal(head.nextAfter === legacy.expiredReservations.detachedStages.nextAfter, true);
  assert.equal(Boolean(head.intent), firstPageId === first.stageId);
  f.advance(3000);
  const tail = f.plan({ limit: 1, includeMetadata: true, afterExpiredStage: head.nextAfter,
    select: firstPageId === first.stageId ? second.select : first.select });
  assert.equal(tail.cutoff, head.cutoff);
  assert.equal(tail.scannedStages, 1);
  assert.equal(tail.hasMore, false);
  assert.equal(tail.intent.status, 'unsealed');
  assert.equal(tail.intent.stageId !== firstPageId && tail.intent.stageId !== later.stageId, true);
  assert.equal(f.plan({ limit: 3 }).scannedStages, 3);
  assert.deepEqual(f.footprint(), before);
});

test('classifies held writer, exact closure, claim, receipt and applied phases without writes', async t => {
  const f = fixture(t);
  const stage = f.reserve('mixed-stage', true);
  const writer = f.begin(stage.part);
  assert.ok(writer.writeReceipt);
  f.advance(15 * 60_000 + 1);
  const selected = { includeMetadata: true, select: stage.select };
  const duringWriter = f.plan(selected);
  assert.equal(duringWriter.parts.held.count, 1);
  assert.equal(duringWriter.parts.readySibling.count, 1);
  assert.equal(duringWriter.intent, null);
  f.finish(stage.part, writer);
  const request = f.seal(stage);
  f.advance(1);
  const inspect = () => read(f.db, () => readPrivateStageMaintenancePart(f.db, request));
  assert.throws(() => readPrivateStageMaintenancePart(f.db, request), TypeError);
  assert.equal(inspect().status, 'sealed');
  assert.equal(f.plan(selected).intent.status, 'sealed');

  const attemptId = 'synthetic-stage-attempt';
  const approved = { ...request, attemptId };
  assert.equal(f.prepare(approved).status, 'prepared');
  const evidence = inspect();
  assert.equal(evidence.status, 'prepared');
  assert.deepEqual(evidence.claim, { attemptId, namespaceSha256, writerSha256: sha('writer scope'), backupSha256: sha('approved backups'),
    partSha256: evidence.claim.partSha256, originalVersion: null, originalEtag: null });
  assert.match(evidence.claim.partSha256, /^[a-f0-9]{64}$/u);
  assert.equal(f.plan(selected).intent.attemptId, attemptId);
  assert.equal(f.plan({ ...selected, namespaceSha256: sha('unrelated namespace') }).intent, null);
  assert.equal(f.plan({ includeMetadata: true, select: { stageId: stage.stageId, objectId: stage.ready.uploadId } }).intent, null);

  const marker = await privateStagePartMarkerDigest({ ...approved, partSha256: evidence.claim.partSha256, object: evidence.item.object });
  // Seed a synthetic, internally consistent receipt. This fixture has no bucket or writer adapter.
  f.db.prepare('INSERT INTO latex_private_creation_release_receipts VALUES (?, ?, ?, ?, ?)')
    .run(request.objectId, marker, 'synthetic-confirmed-version', 'b'.repeat(32), f.now());
  const before = f.footprint();
  assert.equal(inspect().status, 'confirmed');
  assert.deepEqual(f.plan().parts.confirmed, { count: 1, bytes: 41 });
  assert.deepEqual(f.footprint(), before);
  assert.equal((await f.balance.applyConfirmed(approved)).status, 'applied');
  const after = f.footprint();
  assert.equal(inspect().status, 'applied');
  assert.deepEqual(f.plan().parts.applied, { count: 1, bytes: 41 });
  assert.deepEqual(f.plan().parts.readySibling, { count: 1, bytes: 61 });
  assert.deepEqual(f.footprint(), after);

  f.db.prepare("UPDATE latex_private_stage_balance_receipts SET receipt_sha256=? WHERE object_id=?").run(sha('changed digest'), request.objectId);
  assert.equal(inspect().status, 'held');
  assert.equal(f.plan(selected).intent, null);
});

test('holds incomplete pin schemas and keeps the approved cursor private', t => {
  const f = fixture(t);
  const stage = f.reserve('mixed-schema-stage');
  f.advance(15 * 60_000 + 1);
  const request = f.seal(stage);
  f.db.exec(`DROP TRIGGER latex_private_creation_original_pin;
    ALTER TABLE latex_private_creation_release_claims DROP COLUMN original_etag;`);
  const before = f.footprint();
  const result = f.plan({ includeMetadata: true, select: stage.select });
  assert.deepEqual(result.parts.held, { count: 1, bytes: 41 });
  assert.equal(result.intent, null);
  assert.deepEqual(read(f.db, () => readPrivateStageMaintenancePart(f.db, request)),
    { status: 'held', reason: 'maintenance-schema-unavailable' });
  assert.throws(() => f.plan({ select: stage.select }), TypeError);
  assert.throws(() => f.plan({ afterExpiredStage: 'bad-cursor' }), { code: 'private-reclamation-report-input' });
  assert.deepEqual(f.footprint(), before);

  f.db.exec('ALTER TABLE latex_private_creation_release_claims DROP COLUMN original_version');
  assert.equal(read(f.db, () => readPrivateStageMaintenancePart(f.db, request)).status, 'sealed');
  assert.equal(f.plan({ includeMetadata: true, select: stage.select }).intent.status, 'sealed');
});

test('preserves the exact present pin and reads its applied v2 receipt with no provider adapter', async t => {
  const f = fixture(t);
  const stage = f.reserve('present-proof-stage');
  f.advance(15 * 60_000 + 1);
  const request = f.seal(stage);
  f.advance(1);
  const approved = { ...request, attemptId: 'synthetic-observed-stage-attempt' };
  const original = { key: 'staged/' + stage.part.uploadId, bytes: stage.part.bytes, sha256: stage.part.sha256,
    r2Version: 'known-original-version', etag: 'c'.repeat(32) };
  assert.equal(f.prepare(approved, original).status, 'prepared');
  const inspect = () => read(f.db, () => readPrivateStageMaintenancePart(f.db, request));
  const evidence = inspect();
  assert.equal(evidence.claim.originalVersion, original.r2Version);
  assert.equal(evidence.claim.originalEtag, original.etag);
  assert.equal(evidence.item.object.r2Version, null);
  const marker = await privateStagePartMarkerDigest({ ...approved, partSha256: evidence.claim.partSha256, object: evidence.item.object,
    original, namespaceSha256 });
  f.db.prepare('INSERT INTO latex_private_creation_release_receipts VALUES (?, ?, ?, ?, ?)')
    .run(request.objectId, marker, 'synthetic-v2-marker', 'b'.repeat(32), f.now());
  assert.equal(inspect().status, 'confirmed');
  assert.equal((await f.balance.applyConfirmed(approved)).status, 'applied');
  assert.equal(inspect().status, 'applied');
  assert.deepEqual(f.plan().parts.applied, { count: 1, bytes: 41 });
  f.db.exec('DROP TRIGGER latex_private_creation_original_pin');
  assert.equal(inspect().status, 'held');
});

test('the bounded CLI only returns redacted read-only output', t => {
  const f = fixture(t);
  const stage = f.reserve('private-cli-operation');
  const before = f.footprint();
  const cli = fileURLToPath(new URL('../../scripts/latex-account-private-stage-maintenance-plan.mjs', import.meta.url));
  const run = args => spawnSync(process.execPath, [cli, '--database', f.database, ...args], { encoding: 'utf8' });
  const result = run(['--limit', '1']);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.state, 'read');
  assert.equal(Object.hasOwn(parsed, 'nextAfter'), false);
  assert.equal(Object.hasOwn(parsed, 'intent'), false);
  assert.equal(result.stdout.includes(stage.stageId) || result.stdout.includes(filename) || result.stdout.includes(author), false);
  for (const args of [['--limit', '101'], ['--include-metadata']]) {
    const failed = run(args);
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    assert.deepEqual(JSON.parse(failed.stderr), { error: 'private-reclamation-report-input' });
  }
  assert.deepEqual(f.footprint(), before);
});
