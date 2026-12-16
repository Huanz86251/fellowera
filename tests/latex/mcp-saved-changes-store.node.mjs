import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { projectSavedLineChanges } from '../../scripts/latex-account-mcp-saved-changes.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { installArchivedComparisonProtection, prepareLatexProjectRetentionHolds,
  readArchivedComparisonProtection } from '../../scripts/latex-snapshot-retention.mjs';
import { fileType, projectMaps, putProject } from '../../src/latex/project.js';

const resource = 'https://api.saved-report.test/mcp';
const clientIds = ['saved-report-alpha', 'saved-report-beta'];
const redirect = clientId => 'https://' + clientId + '.saved-report.test/callback';
const clientRedirects = clientIds.map(clientId => ({ clientId, redirectUris: [redirect(clientId)] }));
const verifier = 'saved-report-worker-fixture'.padEnd(43, 'x');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const projectId = 'synthetic-saved-report';
const otherProject = 'synthetic-other-report';
const path = 'main.tex';
const hidden = 'private.tex';
const before = 'Opening\r\nOld source sentence\r\nBridge 😀\r\nDelete me\r\nShared paragraph\r\nClosing';
const after = 'Opening\r\nCurrent source sentence\r\nBridge 😀\r\nShared paragraph\r\nNew sentence\r\nClosing';
const unavailable = { code: 'saved-changes-unavailable' };
const aborted = { code: 'saved-changes-aborted' };
const busy = { code: 'saved-changes-busy' };
const denied = { code: 'access-denied' };
const range = line => ({ fromLine: line, toLine: line });
const changes = [{ before: range(2), after: range(2) }, { before: range(4), after: null }, { before: null, after: range(5) }];

function readProtection(db, capturedAt) {
  db.exec('BEGIN');
  try { return readArchivedComparisonProtection(db, capturedAt); }
  finally { db.exec('ROLLBACK'); }
}

async function fixture(t, setup = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fellow-get-changes-'));
  const databasePath = join(directory, 'account.sqlite');
  const stores = new Set();
  let time = 1_800_000_000_000;
  const now = () => time;
  const options = { now, mcpPersonalResource: resource, mcpOAuthGrants: { resource, clientIds, clientRedirects } };
  const sessions = openLatexAccountSessions(databasePath, now);
  const owner = login('synthetic-owner');
  const editor = login('synthetic-editor');
  if (setup.quota) options.quotaUsagePilot = { accountIds: [owner.principal.accountId], enforce: true };
  function open(savedChangesEnabled = true) {
    const store = openLatexCloudStore(databasePath, { ...options, savedChangesEnabled });
    stores.add(store);
    return store;
  }
  let store = open(setup.enabled ?? true);
  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
  const doc = new Y.Doc();
  t.after(async () => {
    doc.destroy();
    db.close();
    for (const other of stores) other.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  function login(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://login.saved-report.test', subject }, { state: flow.state });
    const principal = sessions.principal(token);
    const confirmation = accountCheckpointOwner(token, principal);
    return { token, principal, confirmation, current: () => ({ ...sessions.principal(token), checkpointOwner: confirmation }) };
  }

  const insertProject = db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  insertProject.run(projectId, owner.principal.accountId);
  insertProject.run(otherProject, owner.principal.accountId);
  db.prepare("INSERT INTO latex_project_members VALUES (?, ?, 'editor')").run(projectId, editor.principal.accountId);
  const selectedPath = setup.path ?? path;
  const assets = setup.attachmentBytes ? { 'supplement.bin': new Uint8Array(setup.attachmentBytes).fill(0x5a) } : {};
  putProject(doc, { title: 'Synthetic paper', main: selectedPath,
    files: { [selectedPath]: setup.before ?? before, [hidden]: 'Undisclosed sibling sentinel.', ...assets } });

  function save(id, expectedRevision, operationId) {
    return store.commitSnapshot(owner.principal, { projectId: id, expectedRevision, operationId,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
  }
  function edit(text) {
    const file = projectMaps(doc).files.get(selectedPath);
    doc.transact(() => {
      file.delete(0, file.length);
      file.insert(0, text);
    });
  }
  const oldSave = save(projectId, 0, 'saved-1');
  save(otherProject, 0, 'other-1');
  if (setup.recreate) projectMaps(doc).files.set(selectedPath, fileType(setup.after ?? after));
  else edit(setup.after ?? after);
  const newSave = save(projectId, 1, 'saved-2');
  save(otherProject, 1, 'other-2');

  const auth = () => store.mcpOAuthGrants.authorization;
  function connect({ clientId = clientIds[0], account = owner, projects = [projectId], history = true, allProjects = false } = {}) {
    const redirectUri = redirect(clientId);
    const intent = auth().start({ clientId, redirectUri, resource, scope: 'review:read offline_access',
      responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' });
    const offer = auth().open(intent.requestId, account.token, { projectIds: projects, allowAllProjects: true, allowHistory: history });
    const { code } = auth().decide(intent.requestId, account.token, { confirmation: offer.confirmation, decision: 'approve',
      projectIds: projects, allProjects, allowHistory: history });
    const tokens = auth().exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier });
    const { grantId } = auth().authenticate(tokens.access_token, resource);
    return { ...tokens, grantId, clientId };
  }

  const app = connect();
  const selection = { projectId, path: selectedPath, fromSave: 1, toSave: 2, expectedRevision: 2 };
  const request = { ...selection, grantId: app.grantId };
  const key = { projectId, grantId: app.grantId };
  function page(extra = {}, connection = app) {
    return auth().authenticate(connection.access_token, resource, scope => store.savedChanges.page(scope, { ...selection, ...extra }));
  }
  const rows = () => db.prepare('SELECT * FROM latex_mcp_saved_change_reports ORDER BY project_id, grant_id, state').all();
  function close(current) {
    stores.delete(current);
    current.close();
  }
  return { owner, editor, app, key, oldSave, newSave, request, selection, db, connect, auth, page, rows, now, open, close, options,
    get store() { return store; },
    restart(enabled = true) { close(store); store = open(enabled); },
    advance(ms) { time += ms; },
    approve(extra = {}, signal, account = owner) { return store.savedChanges.approve(account, { ...request, ...extra }, signal); },
    choices(fields = key, account = owner) { return store.savedChanges.options(account, fields); },
    refresh(connection = app) {
      return auth().refresh({ clientId: connection.clientId, resource, refreshToken: connection.refresh_token, scope: null });
    },
    saveAgain({ replace = false } = {}) {
      if (replace) projectMaps(doc).files.set(selectedPath, fileType('A different file at the same path.'));
      else edit('Another confirmed revision.');
      return save(projectId, 2, 'saved-3');
    },
    hide(file = hidden, epoch = 0, visible = false) {
      return store.writeProjectFileVisibility(owner.principal, projectId, { path: file, visible, revision: 2, epoch });
    },
  };
}

test('keeps storage disabled by default and requires a configured standard OAuth resource', async t => {
  const f = await fixture(t, { enabled: false });
  assert.throws(() => openLatexCloudStore(':memory:', { savedChangesEnabled: true }), /standard MCP OAuth/u);
  assert.equal(f.store.savedChanges, undefined);
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'latex_mcp_saved_change_reports'").get(), undefined);
  f.restart();
  assert.ok(f.store.savedChanges);
  await f.approve();
  f.restart(false);
  assert.equal(f.store.savedChanges, undefined);
  assert.equal(f.rows().length, 1);
  f.restart();
  assert.deepEqual(f.page().changes, changes);
});

test('lists only eligible options and projects real worker output through the current OAuth transaction', async t => {
  const f = await fixture(t);
  f.hide();
  const options = await f.choices();
  const previous = { save: 1, savedAt: f.oldSave.committedAt };
  assert.deepEqual(options, { headRevision: 2, toSave: 2, fromSaves: [previous],
    toSaves: [{ save: 2, savedAt: f.newSave.committedAt }, previous], files: [path] });
  await assert.rejects(f.choices(f.key, f.editor), denied);
  await assert.rejects(f.choices(f.key, { ...f.owner, confirmation: 'x'.repeat(43) }), { code: 'review-session-changed' });
  await assert.rejects(f.choices({ ...f.key, projectId: otherProject }), unavailable);
  assert.throws(() => f.store.savedChanges.page({}, f.selection), /authorization transaction/u);
  assert.throws(() => f.page(), unavailable);
  await assert.rejects(f.approve({ path: hidden }), unavailable);
  const starting = f.approve();
  const [pending] = f.rows();
  assert.equal(pending.state, 'pending');
  assert.equal(pending.report, null);
  const pins = JSON.parse(pending.pins);
  assert.ok(!Object.hasOwn(pins, 'head'));
  assert.deepEqual([pins.from.id, pins.to.id], [f.oldSave.snapshotId, f.newSave.snapshotId]);
  assert.deepEqual([pins.from.digest, pins.to.digest], [f.oldSave.digest, f.newSave.digest]);
  assert.equal(pins.visibilityEpoch, 1);
  assert.throws(() => f.store.releaseHistoricalSnapshot(f.owner.principal, f.oldSave), { code: 'snapshot-protected' });
  const receipt = await starting;
  assert.deepEqual(receipt, { path, fromSave: 1, toSave: 2, expiresAt: new Date(f.now() + 30 * 60_000).toISOString() });
  assert.deepEqual((await f.choices()).report, receipt);
  const [stored] = f.rows();
  assert.equal(stored.state, 'ready');
  assert.equal(stored.nonce, pending.nonce);
  assert.equal(stored.session_hash, null);
  assert.deepEqual(JSON.parse(stored.report), { changed: true, changes });
  assert.doesNotMatch(JSON.stringify(stored), /Old source sentence|Undisclosed sibling sentinel/u);

  const first = f.page({ limit: 1 });
  assert.deepEqual(Object.keys(first), ['projectId', 'path', 'fromSave', 'toSave', 'headRevision', 'changed', 'changes', 'nextCursor']);
  assert.deepEqual(first.changes, changes.slice(0, 1));
  f.restart();
  const second = f.page({ limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second.changes, changes.slice(1, 2));
  assert.deepEqual(f.page({ limit: 1, cursor: first.nextCursor }), second);
  const last = f.page({ limit: 1, cursor: second.nextCursor });
  assert.deepEqual(last.changes, changes.slice(2));
  assert.equal(last.nextCursor, null);
  assert.equal(f.store.readHead(f.owner.principal, { projectId }).snapshot.digest, f.newSave.digest);
});

test('compares two retained saves while an independent current head is pinned', async t => {
  const f = await fixture(t);
  const head = f.saveAgain();
  const selection = { expectedRevision: 3 };
  const approved = await f.approve(selection);
  assert.deepEqual(approved, { path, fromSave: 1, toSave: 2, expiresAt: new Date(f.now() + 30 * 60_000).toISOString() });
  const pins = JSON.parse(f.rows()[0].pins);
  assert.equal(pins.head.id, head.snapshotId);
  assert.equal(pins.head.digest, head.digest);
  const options = await f.choices();
  assert.equal(options.toSave, 3);
  assert.deepEqual(options.toSaves.map(({ save }) => save), [3, 2, 1]);
  assert.deepEqual(options.report, approved);
  const first = f.page({ ...selection, limit: 1 });
  assert.equal(first.headRevision, 3);
  assert.deepEqual(first.changes, changes.slice(0, 1));
  assert.ok(first.nextCursor);
  f.restart();
  const next = f.page({ ...selection, limit: 1, cursor: first.nextCursor });
  assert.deepEqual(next.changes, changes.slice(1, 2));
  assert.deepEqual(f.page({ ...selection, cursor: next.nextCursor }).changes, changes.slice(2));
  assert.equal(f.store.readHead(f.owner.principal, { projectId }).snapshot.digest, head.digest);
  assert.equal(f.store.savedChanges.withdraw(f.owner, f.key), true);
  assert.throws(() => f.page({ ...selection, cursor: first.nextCursor }), unavailable);
});

test('recovery installs only approved physical comparison roots with their longest existing deadline', async t => {
  const f = await fixture(t);
  const first = await f.approve({ includeDiffText: true });
  const other = f.connect({ clientId: clientIds[1] });
  f.advance(100);
  const inFlight = f.approve({ grantId: other.grantId });
  assert.deepEqual(f.rows().map(({ state }) => state).sort(), ['pending', 'ready']);
  assert.deepEqual(readProtection(f.db, f.now()), { hold: 'pending-comparison-capture' });
  const second = await inFlight;
  const firstExpiry = Date.parse(first.expiresAt);
  const lastExpiry = Date.parse(second.expiresAt);
  assert.ok(firstExpiry < lastExpiry);
  const expected = [f.oldSave.snapshotId, f.newSave.snapshotId].sort().map(snapshotId => ({ snapshotId, expiresAt: lastExpiry }));
  f.saveAgain();
  assert.throws(() => f.page(), { code: 'revision-conflict', currentRevision: 3 });
  for (const capturedAt of [f.now(), firstExpiry, lastExpiry - 1]) {
    assert.deepEqual(readProtection(f.db, capturedAt), { pins: expected });
  }
  assert.deepEqual(readProtection(f.db, lastExpiry), { pins: [] });

  const { pins } = readProtection(f.db, f.now());
  const conflict = { code: 'account-recovery-comparison-ledger-conflict' };
  assert.throws(() => installArchivedComparisonProtection(f.db, pins), conflict);
  f.db.exec('BEGIN IMMEDIATE');
  let fingerprint;
  try {
    f.db.exec('DELETE FROM main.latex_mcp_oauth_project_grants');
    fingerprint = installArchivedComparisonProtection(f.db, pins);
    assert.throws(() => installArchivedComparisonProtection(f.db, pins), conflict);
    const holds = prepareLatexProjectRetentionHolds(f.db);
    assert.deepEqual(holds(projectId, lastExpiry - 1), ['saved-comparison-pinned']);
    assert.deepEqual(holds(projectId, lastExpiry), []);
    assert.deepEqual(holds(otherProject, lastExpiry - 1), []);
    f.db.exec('COMMIT');
  } finally {
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
  }
  assert.equal(fingerprint, createHash('sha256')
    .update(JSON.stringify(['fellowera-recovery-comparison-pins-v1', expected])).digest('hex'));
  const stored = f.db.prepare(`SELECT snapshot_id AS snapshotId, expires_ms AS expiresAt
    FROM main.latex_snapshot_recovery_comparison_pins ORDER BY snapshot_id`).all();
  assert.deepEqual(stored.map(row => ({ ...row })), expected);
  assert.deepEqual(f.db.prepare("PRAGMA main.table_info('latex_snapshot_recovery_comparison_pins')").all().map(({ name }) => name),
    ['snapshot_id', 'expires_ms']);
  assert.deepEqual(f.rows(), []);
  for (const { access_token } of [f.app, other]) assert.equal(f.auth().authenticate(access_token, resource), null);
  await assert.rejects(f.approve({ expectedRevision: 3 }), unavailable);
  assert.deepEqual(readProtection(f.db, f.now()), { pins: [] });
});

test('recovery holds malformed, cross-project and released comparison roots before their original expiry', async t => {
  const f = await fixture(t);
  const receipt = await f.approve();
  const [ready] = f.rows();
  const pins = JSON.parse(ready.pins);
  const crossProject = f.db.prepare('SELECT id, digest FROM main.latex_snapshots WHERE project_id = ? AND revision = ?')
    .get(otherProject, pins.from.save);
  assert.equal(crossProject.digest, pins.from.digest);
  assert.notEqual(crossProject.id, pins.from.id);
  const held = { hold: 'invalid-comparison-pins' };
  const replace = f.db.prepare("UPDATE main.latex_mcp_saved_change_reports SET pins=? WHERE grant_id=? AND state='ready'");
  for (const malformed of [
    {},
    { ...pins, from: { ...pins.from, digest: '0'.repeat(64) } },
    { ...pins, from: { ...pins.from, id: crossProject.id } },
    { ...pins, to: { ...pins.to, bytes: pins.to.bytes + 1 } },
  ]) {
    assert.equal(replace.run(JSON.stringify(malformed), f.app.grantId).changes, 1);
    assert.deepEqual(readProtection(f.db, f.now()), held);
  }
  replace.run(ready.pins, f.app.grantId);
  const deadline = f.db.prepare("UPDATE main.latex_mcp_saved_change_reports SET expires_ms=? WHERE grant_id=? AND state='ready'");
  for (const invalid of [ready.expires_ms + 1, 9_223_372_036_854_775_807n]) {
    deadline.run(invalid, f.app.grantId);
    assert.deepEqual(readProtection(f.db, f.now()), held);
  }
  deadline.run(ready.expires_ms, f.app.grantId);
  assert.throws(() => f.store.releaseHistoricalSnapshot(f.owner.principal, f.oldSave), { code: 'snapshot-protected' });
  assert.deepEqual(f.page().changes, changes);
  // Model history that an older writer already removed before recovery.
  assert.equal(f.store.deleteSnapshot(f.owner.principal, f.oldSave), true);
  assert.deepEqual(readProtection(f.db, f.now()), held);
  assert.deepEqual(readProtection(f.db, Date.parse(receipt.expiresAt)), { pins: [] });
});

test('requires the same file at the current saved path before approving two past versions', async t => {
  const f = await fixture(t);
  f.saveAgain({ replace: true });
  await assert.rejects(f.approve({ expectedRevision: 3 }), unavailable);
  assert.throws(() => f.page({ expectedRevision: 3 }), unavailable);
  assert.equal(f.rows().length, 0);
});

test('rebuilds approved historical diff text without storing it and rechecks withdrawal before delivery', async t => {
  const f = await fixture(t);
  f.saveAgain();
  const selection = { ...f.selection, expectedRevision: 3 };
  const authorize = read => f.auth().authenticate(f.app.access_token, resource, read);
  const diff = extra => f.store.savedChanges.diff({ ...selection, ...extra }, authorize);
  await f.approve({ expectedRevision: 3 });
  await assert.rejects(diff(), { code: 'saved-diff-approval-required' });
  const receipt = await f.approve({ expectedRevision: 3, includeDiffText: true });
  assert.equal(receipt.includeDiffText, true);
  const [stored] = f.rows();
  assert.equal(JSON.parse(stored.pins).includeDiffText, true);
  assert.deepEqual(JSON.parse(stored.report), { changed: true, changes });
  assert.doesNotMatch(JSON.stringify(stored), /Old source sentence|Current source sentence|Delete me|New sentence/u);
  const first = await diff({ limit: 2, path: undefined, expectedRevision: undefined });
  assert.match(first.diff, /-Old source sentence\r\n\+Current source sentence\r\n/u);
  assert.doesNotMatch(first.diff, /Opening|Shared paragraph|Another confirmed revision/u);
  assert.equal(first.lineCount, 2);
  assert.ok(first.nextCursor);
  const rangePage = f.page({ expectedRevision: 3, limit: 2 });
  await assert.rejects(diff({ cursor: rangePage.nextCursor }), { code: 'saved-changes-cursor' });
  assert.throws(() => f.page({ expectedRevision: 3, cursor: first.nextCursor }), { code: 'saved-changes-cursor' });
  const readInProgress = diff({ cursor: first.nextCursor });
  assert.equal(f.store.savedChanges.withdraw(f.owner, f.key), true);
  await assert.rejects(readInProgress, unavailable);
  assert.equal(f.rows().length, 0);
});

test('compares a supported multibyte manuscript above the previous saved source limit', async t => {
  const context = Array.from({ length: 3000 }, (_, index) => '% Context ' + index + ' 科学论文的数据与方法'.repeat(4));
  const line = 1501;
  const manuscript = replacement => [...context.slice(0, line - 1), replacement, ...context.slice(line), ''].join('\r\n');
  const before = manuscript('Previous analysis result.');
  const after = manuscript('Revised analysis result.');
  assert.ok(Buffer.byteLength(before) > 128 * 1024 && Buffer.byteLength(after) > 128 * 1024);
  const f = await fixture(t, { before, after });
  const diff = () => f.store.savedChanges.diff(f.selection,
    read => f.auth().authenticate(f.app.access_token, resource, read));
  await f.approve();
  assert.deepEqual(f.page().changes, [{ before: range(line), after: range(line) }]);
  await assert.rejects(diff(), { code: 'saved-diff-approval-required' });
  await f.approve({ includeDiffText: true });
  const page = await diff();
  assert.equal(page.lineCount, 2);
  assert.equal(page.nextCursor, null);
  assert.ok(page.diff.endsWith('-Previous analysis result.\r\n+Revised analysis result.\r\n'));
  assert.ok(!page.diff.includes('% Context'));
  assert.equal(f.store.savedChanges.withdraw(f.owner, f.key), true);
  await assert.rejects(diff(), unavailable);
});

test('keeps the approved line ranges when one changed line cannot fit a unified diff page', async t => {
  const f = await fixture(t, { before: 'A'.repeat(25 * 1024) + '\n', after: 'Short replacement\n' });
  const authorize = read => f.auth().authenticate(f.app.access_token, resource, read);
  await f.approve({ includeDiffText: true });
  await assert.rejects(f.store.savedChanges.diff(f.selection, authorize), { code: 'saved-diff-too-large' });
  assert.deepEqual(f.page().changes, [{ before: range(1), after: range(1) }]);
});

test('withholds an unsupported-format continuation when approval is withdrawn during the worker read', async t => {
  const f = await fixture(t, { before: 'Opening\rEarlier result\rClosing\r', after: 'Opening\rRevised result\rClosing\r' });
  const diff = () => f.store.savedChanges.diff(f.selection, read => f.auth().authenticate(f.app.access_token, resource, read));
  await f.approve({ includeDiffText: true });
  await assert.rejects(diff(), { code: 'saved-diff-unsupported-line-endings', rangeSelection: f.selection });
  const pending = diff();
  assert.equal(f.store.savedChanges.withdraw(f.owner, f.key), true);
  await assert.rejects(pending, error => error.code === 'saved-changes-unavailable' && error.rangeSelection === undefined);
});

test('counts patch headers in the 400-line limit for one paged insertion', async t => {
  const lines = Array.from({ length: 405 }, (_, index) => 'Inserted line ' + (index + 1));
  const f = await fixture(t, { before: 'Opening\nClosing\n', after: ['Opening', ...lines, 'Closing', ''].join('\n') });
  const authorize = read => f.auth().authenticate(f.app.access_token, resource, read);
  await f.approve({ includeDiffText: true });
  const first = await f.store.savedChanges.diff({ ...f.selection, limit: 400 }, authorize);
  assert.equal(first.lineCount, 397);
  assert.equal((first.diff.match(/\n/gu) ?? []).length, 400);
  assert.match(first.diff, /@@ -1,0 \+2,397 @@/u);
  const last = await f.store.savedChanges.diff({ ...f.selection, limit: 400, cursor: first.nextCursor }, authorize);
  assert.equal(last.lineCount, 8);
  assert.equal(last.nextCursor, null);
  assert.match(last.diff, /@@ -1,0 \+399,8 @@/u);
  const added = (first.diff + last.diff).split('\n').filter(line => line.startsWith('+Inserted')).map(line => line.slice(1));
  assert.deepEqual(added, lines);
});

test('checks the exact grant, source path, save tuple, and cursor and keeps PAT and all-project credentials outside the report', async t => {
  const f = await fixture(t);
  await f.approve();
  const first = f.page({ limit: 1 });
  const cursor = first.nextCursor;
  const tampered = cursor.slice(0, -1) + (cursor.endsWith('A') ? 'B' : 'A');
  for (const invalidCursor of [tampered, '2' + cursor.slice(1), 'Z'.repeat(69)]) {
    assert.throws(() => f.page({ cursor: invalidCursor }), { code: 'saved-changes-cursor' });
  }
  assert.throws(() => f.page({ cursor, path: hidden }), unavailable);
  assert.throws(() => f.page({ cursor, fromSave: 2, toSave: 1 }), unavailable);
  const app2 = f.connect({ clientId: clientIds[1] });
  assert.throws(() => f.page({ cursor }, app2), unavailable);
  await f.approve({ grantId: app2.grantId });
  assert.throws(() => f.page({ cursor }, app2), { code: 'saved-changes-cursor' });

  const all = f.connect({ projects: [], allProjects: true, history: false });
  const sourceOnly = f.connect({ history: false });
  const editor = f.connect({ account: f.editor, history: false });
  for (const connection of [all, sourceOnly, editor]) {
    assert.throws(() => f.page({}, connection), unavailable);
    await assert.rejects(f.approve({ grantId: connection.grantId }), unavailable);
  }
  const personal = f.store.mcpPersonalTokens.create(f.owner.principal, {
    name: 'Fixture personal history', projectIds: [projectId], days: 7, permissions: ['source', 'history:read'],
  });
  assert.throws(() => f.store.mcpPersonalTokens.authenticate(personal.token, scope => f.store.savedChanges.page(scope, f.selection)), unavailable);
  f.store.mcpOAuthGrants.updateProjects(f.app.grantId, [projectId], f.owner.confirmation, f.owner.current, { allowHistory: false });
  assert.throws(() => f.page({ cursor }), unavailable);
  assert.equal(f.store.savedChanges.withdraw(f.owner, f.key), true);
  assert.equal(f.rows().length, 1);
});

test('queues unrelated comparisons in order with no waiting snapshot payloads, even near the byte limit', async t => {
  const a = await fixture(t);
  const b = await fixture(t, { attachmentBytes: 4 * 1024 * 1024 - 12 * 1024 });
  const c = await fixture(t);
  let payloadReads = 0;
  const get = StatementSync.prototype.get;
  t.mock.method(StatementSync.prototype, 'get', function (...args) {
    if (this.sourceSQL.includes('SELECT payload FROM latex_snapshots')) payloadReads++;
    return get.apply(this, args);
  });
  const order = [];
  const first = a.choices().then(() => order.push('files'));
  assert.equal(payloadReads, 1);
  const second = b.approve({ includeDiffText: true }).then(() => order.push('approval'));
  const third = c.choices().then(() => order.push('other'));
  assert.equal(payloadReads, 1);
  assert.deepEqual(b.rows().map(row => row.state), ['pending']);
  assert.throws(() => b.page(), unavailable);
  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['files', 'approval', 'other']);
  assert.equal(payloadReads, 4);
  assert.deepEqual(b.page().changes, changes);
  const another = c.approve();
  const diff = await b.store.savedChanges.diff(b.selection, read => b.auth().authenticate(b.app.access_token, resource, read));
  await another;
  assert.match(diff.diff, /Current source sentence/u);
});

test('withdrawal, disconnection and store closure remove just the waiting approvals and let the next owner through', async t => {
  const [a, b, c, d, e] = await Promise.all(Array.from({ length: 5 }, () => fixture(t)));
  const controller = new AbortController();
  const live = a.approve();
  const canceled = assert.rejects(b.approve(), aborted);
  const disconnected = assert.rejects(c.approve({}, controller.signal), aborted);
  const closed = assert.rejects(d.approve(), aborted);
  const last = e.approve();
  assert.deepEqual(await b.choices(), { preparing: true });
  assert.equal(b.store.savedChanges.withdraw(b.owner, b.key), true);
  controller.abort();
  d.restart();
  await Promise.all([live, canceled, disconnected, closed, last]);
  for (const f of [b, c, d]) assert.deepEqual(f.rows(), []);
  for (const f of [a, e]) assert.deepEqual(f.page().changes, changes);
  await b.approve();
  assert.deepEqual(b.page().changes, changes);
});

test('rechecks queued approvals and diff text before loading historical sources', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  const c = await fixture(t);
  await c.approve({ includeDiffText: true });
  const first = a.choices();
  const stale = assert.rejects(b.approve(), { code: 'revision-conflict', currentRevision: 3 });
  const diff = c.store.savedChanges.diff(c.selection, read => c.auth().authenticate(c.app.access_token, resource, read));
  const withdrawn = assert.rejects(diff, unavailable);
  b.saveAgain();
  assert.equal(c.store.savedChanges.withdraw(c.owner, c.key), true);
  await Promise.all([first, stale, withdrawn]);
  assert.deepEqual(b.rows(), []);
  assert.deepEqual(c.rows(), []);
});

test('a full comparison queue rejects overflow and releases all aborted reads without losing approval', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  await b.approve({ includeDiffText: true });
  const leader = a.choices();
  const diff = signal => b.store.savedChanges.diff(b.selection,
    read => b.auth().authenticate(b.app.access_token, resource, read), signal);
  const callers = Array.from({ length: 32 }, () => new AbortController());
  const waiting = callers.map(controller => assert.rejects(diff(controller.signal), aborted));
  await assert.rejects(diff(), busy);
  for (const controller of callers) controller.abort();
  await Promise.all(waiting);
  await leader;
  assert.match((await diff()).diff, /Current source sentence/u);
});

test('a timed-out waiting approval frees its slot without touching the running comparison', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  const first = a.approve();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const waiting = assert.rejects(b.approve(), busy);
    assert.deepEqual(b.rows().map(row => row.state), ['pending']);
    t.mock.timers.tick(5000);
    await waiting;
    assert.deepEqual(b.rows(), []);
  } finally { t.mock.timers.reset(); }
  await first;
  assert.deepEqual(a.page().changes, changes);
  await b.approve();
  assert.deepEqual(b.page().changes, changes);
});

test('uses one global worker, cancels and withdraws pending approvals and preserves a ready report on interruption', async t => {
  const f = await fixture(t);
  await f.approve();
  const [old] = f.rows();
  const other = f.open();
  const controller = new AbortController();
  const pending = f.approve({}, controller.signal);
  assert.deepEqual(f.rows().map(row => row.state), ['pending', 'ready']);
  await assert.rejects(other.savedChanges.approve(f.owner, f.request), busy);
  assert.deepEqual(await other.savedChanges.options(f.owner, f.key), { preparing: true });
  await assert.rejects(other.savedChanges.options(f.editor, f.key), denied);
  controller.abort();
  await assert.rejects(pending, aborted);
  assert.deepEqual(f.rows().map(row => row.nonce), [old.nonce]);
  const restarted = f.approve();
  assert.equal(other.savedChanges.withdraw(f.owner, f.key), true);
  await assert.rejects(restarted, aborted);
  assert.deepEqual(f.rows(), []);
  await f.approve();
  assert.deepEqual(f.page().changes, changes);
});

test('refuses new saved comparisons at recovery while preserving the exact prior approval and its withdrawal', async t => {
  const f = await fixture(t, { quota: true });
  const receipt = await f.approve({ includeDiffText: true });
  const [ready] = f.rows();
  const refusal = { code: 'project-recovery-read-only' };
  const anotherGrant = f.connect({ clientId: clientIds[1] });
  const temporarySince = f.now() - 30 * 86_400_000 + 1;
  const update = f.db.prepare(`UPDATE latex_project_lifecycle_projects
    SET state = 'temporary', temporary_since = ?, recovery_days = 7 WHERE project_id = ?`).run(temporarySince, projectId);
  assert.equal(update.changes, 1);

  const inFlight = f.approve();
  assert.deepEqual(f.rows().map(row => row.state), ['pending', 'ready']);
  f.advance(1);
  await assert.rejects(inFlight, refusal);
  assert.deepEqual(f.rows(), [ready]);

  await assert.rejects(f.approve({ grantId: anotherGrant.grantId }), refusal);
  await assert.rejects(f.approve(), refusal);
  assert.deepEqual(await f.approve({ includeDiffText: true }), receipt);
  assert.deepEqual(f.rows(), [ready]);
  assert.deepEqual((await f.choices()).report, receipt);
  assert.deepEqual(f.page().changes, changes);
  const diff = await f.store.savedChanges.diff(f.selection,
    use => f.auth().authenticate(f.app.access_token, resource, use));
  assert.match(diff.diff, /Current source sentence/u);

  assert.equal(f.store.savedChanges.withdraw(f.owner, f.key), true);
  assert.deepEqual(f.rows(), []);
  assert.throws(() => f.page(), unavailable);
  await assert.rejects(f.approve({ includeDiffText: true }), refusal);
  assert.deepEqual(f.rows(), []);
});

test('lists files in the bounded worker and checks current state after its read transaction ends', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  const canceled = f.store.savedChanges.options(f.owner, f.key, controller.signal);
  controller.abort();
  await assert.rejects(canceled, aborted);
  assert.deepEqual(f.rows(), []);
  const stale = f.choices();
  await assert.rejects(f.approve(), busy);
  f.saveAgain();
  await assert.rejects(stale, { code: 'revision-conflict', currentRevision: 3 });
  const fresh = await f.choices();
  assert.equal(fresh.headRevision, 3);
  assert.deepEqual(fresh.files, [path, hidden]);
});

test('enforces the monotonic outer deadline and cleans pending state when the store closes mid-job', async t => {
  const f = await fixture(t);
  const waiting = f.approve();
  assert.equal(f.rows()[0].state, 'pending');
  const lifetime = f.rows()[0].expires_ms - f.now();
  assert.equal(lifetime, 3000);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, lifetime + 60);
  await assert.rejects(waiting, busy);
  assert.deepEqual(f.rows(), []);
  await f.approve();
  const pending = f.approve();
  f.restart();
  await assert.rejects(pending, aborted);
  assert.deepEqual(f.rows().map(row => row.state), ['ready']);
});

test('rechecks source and connection pins on completion and on every read', async t => {
  const cases = [
    ['administratively released base', f => assert.equal(f.store.deleteSnapshot(f.owner.principal, f.oldSave), true), unavailable],
    ['different saved head', f => f.saveAgain(), { code: 'revision-conflict', currentRevision: 3 },
      { code: 'revision-conflict', currentRevision: 3 }],
    ['new visibility epoch for other file', f => f.hide(), unavailable],
    ['different history ID', f => f.db.prepare('UPDATE latex_projects SET history_id = ? WHERE id = ?').run(randomUUID(), projectId), unavailable],
    ['changed target digest', f => f.db.prepare('UPDATE latex_snapshots SET digest = ? WHERE id = ?').run('0'.repeat(64), f.newSave.snapshotId), unavailable],
    ['revoked history permission', f => f.store.mcpOAuthGrants.updateProjects(f.app.grantId, [projectId], f.owner.confirmation,
      f.owner.current, { allowHistory: false }), unavailable],
    ['transferred owner', f => f.db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?')
      .run(f.editor.principal.accountId, projectId), null, denied],
  ];
  for (const [label, mutate, pageError, commitError = unavailable] of cases) {
    await t.test(label, async s => {
      const f = await fixture(s);
      await f.approve();
      const first = f.page({ limit: 1 });
      const pending = f.approve();
      mutate(f);
      await assert.rejects(pending, commitError);
      assert.deepEqual(f.rows().map(row => row.state), ['ready']);
      if (pageError) assert.throws(() => f.page({ cursor: first.nextCursor }), pageError);
      else assert.equal(f.page({ cursor: first.nextCursor }), null);
    });
  }
});

test('supports a restored earlier physical head and expires the report across OAuth refresh', async t => {
  const f = await fixture(t);
  f.db.prepare('UPDATE latex_projects SET revision = 4, history_revision = 4, head_snapshot_id = ?, history_id = ? WHERE id = ?')
    .run(f.oldSave.snapshotId, randomUUID(), projectId);
  const previous = { save: 2, savedAt: f.newSave.committedAt };
  assert.deepEqual(await f.choices(), { headRevision: 4, toSave: 1, fromSaves: [previous],
    toSaves: [{ save: 1, savedAt: f.oldSave.committedAt }, previous], files: [path, hidden] });
  const restored = { expectedRevision: 4, fromSave: 2, toSave: 1 };
  await f.approve(restored);
  assert.deepEqual(f.page(restored).changes, changes.map(({ before, after }) => ({ before: after, after: before })));
  f.advance(30 * 60_000 - 1);
  const refreshed = f.refresh();
  assert.deepEqual(f.page(restored, refreshed).changes.length, 3);
  f.advance(1);
  assert.throws(() => f.page(restored, refreshed), unavailable);
  assert.equal((await f.choices()).report, undefined);
});

test('checks encoded size before worker admission and refuses a replaced file identity', async t => {
  const f = await fixture(t, { recreate: true });
  await assert.rejects(f.approve(), unavailable);
  assert.deepEqual(f.rows(), []);
  const over = 4 * 1024 * 1024 + 1;
  f.db.prepare('UPDATE latex_snapshots SET byte_length = ?, payload = zeroblob(?) WHERE id = ?')
    .run(over, over, f.oldSave.snapshotId);
  await assert.rejects(f.approve(), unavailable);
  assert.deepEqual(f.rows(), []);
  assert.deepEqual((await f.choices()).fromSaves, []);
});

test('handles a bounded near-4-MiB saved head off the listener and ignores the binary attachment', async t => {
  const f = await fixture(t, { attachmentBytes: 4 * 1024 * 1024 - 12 * 1024 });
  assert.ok(f.oldSave.byteLength > 4_170_000 && f.newSave.byteLength <= 4 * 1024 * 1024);
  const reading = f.choices();
  await assert.rejects(f.approve(), busy);
  assert.deepEqual((await reading).files, [path, hidden]);
  await f.approve();
  assert.deepEqual(f.page().changes, changes);
});

test('keeps the live notice bounded while background reports use the worker deadline', t => {
  const clock = Date.now();
  let calls = 0;
  t.mock.method(Date, 'now', () => clock + (calls++ === 0 ? 0 : 250));
  assert.equal(projectSavedLineChanges('before\n', 'after\n'), null);
  calls = 0;
  const worker = { workerDeadline: true };
  assert.deepEqual(projectSavedLineChanges('before\n', 'after\n', worker), {
    changed: true, changes: [{ before: range(1), after: range(1) }],
  });
  assert.equal(projectSavedLineChanges('a\n'.repeat(4097), 'b\n'.repeat(4097), worker), null);
});

test('pages large, positioned reports under the serialized cap without losing a group', async t => {
  const longPath = '稿'.repeat(236) + '.tex';
  const context = 'held\n'.repeat(3600);
  const input = text => context + Array.from({ length: 160 }, (_, i) => text + i + '\nanchor' + i + '\n').join('');
  const f = await fixture(t, { path: longPath, before: input('old'), after: input('new') });
  await f.approve();
  const reported = [];
  let cursor;
  do {
    const page = f.page({ limit: 40, cursor });
    assert.ok(page.changes.length > 0 && page.changes.length <= 40);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    reported.push(...page.changes);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  assert.deepEqual(reported, Array.from({ length: 160 }, (_, i) => ({ before: range(3601 + i * 2), after: range(3601 + i * 2) })));
});
