import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import * as Y from 'yjs';
import { verifyLatexColdCopy } from '../../scripts/latex-cold-copy.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject, snapshot } from '../../src/latex/project.js';

const moduleUrl = new URL('../../scripts/latex-cloud-store.mjs', import.meta.url);
const options = { timeout: 20_000 };

const owner = { accountId: 'owner' };
const editor = { accountId: 'editor' };
const viewer = { accountId: 'viewer' };
const dayEnd = Date.parse('2026-11-24T23:59:59Z');

function input(projectId, operationId, expectedRevision, text) {
  return { projectId, operationId, expectedRevision, payload: new TextEncoder().encode(text) };
}

function storedSnapshot({ status, headRevision, ...metadata }, payload) {
  return { ...metadata, payload };
}

async function fixture(t, limits = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'strata-cloud-snapshots-'));
  const path = join(directory, 'snapshots.sqlite');
  const connections = new Set();
  let time = dayEnd;
  t.after(async () => {
    for (const connection of connections) connection.close();
    await rm(directory, { recursive: true, force: true });
  });
  function open() {
    const store = openLatexCloudStore(path, { ...limits, now: () => time });
    connections.add(store);
    return store;
  }
  function openSql() {
    const sql = new DatabaseSync(path);
    connections.add(sql);
    return sql;
  }
  function close(connection) {
    connection.close();
    connections.delete(connection);
  }
  const store = open();
  const sql = openSql();
  sql.exec(`
    INSERT INTO latex_projects (id, owner_id) VALUES ('personal', 'owner'), ('shared', 'owner'), ('independent', 'editor');
    INSERT INTO latex_project_members (project_id, account_id, role) VALUES ('shared', 'editor', 'editor'), ('shared', 'viewer', 'viewer');
  `);
  return { store, sql, path, open, openSql, close, setTime(value) { time = value; } };
}

test('checks the downloaded cold copy against the saved head before and after reading it', options, async (t) => {
  const { store, path, open, close, sql } = await fixture(t);
  const projectId = 'shared';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { main: 'main.tex', files: { 'main.tex': '% Paper introduction\n' } });
  const files = projectMaps(doc).files;
  const checkpoint = (expectedRevision) => store.commitRoomCheckpoint(owner, {
    projectId, operationId: `copy-v${expectedRevision}`, expectedRevision, roomEpoch: 'copy-room',
    generation: expectedRevision, clientGeneration: expectedRevision,
  }, () => Y.encodeStateAsUpdate(doc)).receipt;
  const verify = (expectedRevision, readCopy) => verifyLatexColdCopy({ database: path, projectId, expectedRevision, readCopy });
  const first = checkpoint(0);
  const original = store.readHead(viewer, { projectId }).snapshot.payload;

  const file = join(dirname(path), 'downloaded-snapshot.yjs');
  await writeFile(file, original, { mode: 0o600 });
  const readFile = (revision) => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL('../../scripts/latex-cold-copy.mjs', import.meta.url)), '--database', path,
      '--project', projectId, '--revision', String(revision), '--snapshot-file', file], { encoding: 'utf8' }));
  assert.deepEqual(readFile(1), { projectId, revision: 1, snapshotId: first.snapshotId, snapshotRevision: 1,
    digest: first.digest, byteLength: original.byteLength, format: 'yjs-v1' });
  await assert.rejects(verify(2, () => assert.fail('A stale revision must fail before reading the object')), {
    code: 'cold-copy-revision-conflict',
  });
  await assert.rejects(verify(1, () => [original, Uint8Array.of(1)]), { code: 'cold-copy-mismatch' });

  let second;
  await assert.rejects(verify(1, async function* () {
    yield original.subarray(0, 4);
    files.get('main.tex').insert(0, '% Peer save\n');
    second = checkpoint(1);
    yield original.subarray(4);
  }), { code: 'cold-copy-state-changed' });
  assert.equal(store.deleteSnapshot(owner, second), true);
  const fallback = readFile(3);
  assert.equal(fallback.snapshotId, first.snapshotId);
  assert.equal(fallback.snapshotRevision, 1);
  assert.equal(fallback.revision, 3);

  const pending = new Y.Doc();
  t.after(() => pending.destroy());
  Y.applyUpdate(pending, original);
  projectMaps(pending).files.get('main.tex').insert(0, '% Same revision autosave\n');
  const draft = Y.encodeStateAsUpdate(pending);
  await assert.rejects(verify(3, async function* () {
    yield original.subarray(0, 4);
    store.saveWorkingDraft(editor, projectId, { headRevision: 3, snapshotId: first.snapshotId }, null, () => draft);
    yield original.subarray(4);
  }), { code: 'cold-copy-state-changed' });
  await assert.rejects(verify(3, () => assert.fail('A working draft must fail before reading the object')), {
    code: 'cold-copy-working-draft',
  });
  close(store);
  const reopened = open();
  assert.deepEqual(reopened.readHead(viewer, { projectId }).snapshot.payload, original);
  assert.deepEqual(reopened.loadRoomState(projectId), original);
  assert.deepEqual(reopened.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }).update, draft);
  sql.prepare('UPDATE latex_working_drafts SET payload = zeroblob(byte_length) WHERE project_id = ?').run(projectId);
  assert.throws(() => reopened.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }), /integrity check/u);
  // Emulate inconsistent stored bytes after the normal write constraints ran.
  sql.exec('PRAGMA ignore_check_constraints = ON');
  try {
    sql.prepare('UPDATE latex_working_drafts SET payload = ?, byte_length = ? WHERE project_id = ?').run(draft, 1, projectId);
  } finally { sql.exec('PRAGMA ignore_check_constraints = OFF'); }
  assert.throws(() => reopened.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }), /integrity check/u);
  assert.deepEqual(reopened.loadRoomState(projectId, { includeHead: true }).update, original);
});

test('background draft storage yields to a real SQLite writer and preserves the confirmed head', options, async (t) => {
  const { store, sql, open, close } = await fixture(t);
  const projectId = 'shared';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const text = doc.getText('source');
  text.insert(0, 'Confirmed');
  const confirmed = Y.encodeStateAsUpdate(doc);
  const saved = store.commitSnapshot(owner, { projectId, operationId: 'initial', expectedRevision: 0,
    payload: confirmed, format: 'yjs-v1', requireHeadCoverage: true });
  const base = { snapshotId: saved.snapshotId, headRevision: saved.headRevision };
  text.insert(text.length, ' and working');
  const draft = Y.encodeStateAsUpdate(doc);
  const save = (capture) => store.saveWorkingDraft(editor, projectId, base, undefined, capture, undefined, { deferOnBusy: true });

  sql.exec('BEGIN IMMEDIATE');
  try {
    const started = performance.now();
    assert.throws(() => save(() => assert.fail('A refused writer must not capture a draft')), { code: 'ERR_SQLITE_ERROR', errcode: 5 });
    assert.ok(performance.now() - started < 2_000, 'Background draft storage waited on the SQLite lock');
    assert.deepEqual(store.readHead(editor, { projectId }).snapshot.payload, confirmed);
    assert.equal(sql.prepare('SELECT count(*) AS count FROM latex_working_drafts').get().count, 0);
  } finally { sql.exec('ROLLBACK'); }

  const digest = save(() => draft);
  close(store);
  const reopened = open();
  const restored = reopened.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true });
  assert.equal(restored.headRevision, saved.headRevision);
  assert.equal(restored.snapshotId, saved.snapshotId);
  assert.equal(restored.workingDigest, digest);
  assert.deepEqual(restored.update, draft);
  assert.deepEqual(reopened.readHead(editor, { projectId }).snapshot.payload, confirmed);
});

test('a checkpoint receipt still describes the saved version after the caller reuses its raw buffer', options, async t => {
  const { store, open, close } = await fixture(t);
  const projectId = 'shared';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { main: 'main.tex', files: { 'main.tex': 'Readings taken off Whitby.' } });
  const expected = Y.encodeStateAsUpdate(doc);
  const input = expected.slice();
  const location = Buffer.from(input).indexOf('Whitby');
  assert.ok(location >= 0);
  let captured = false;
  const get = StatementSync.prototype.get;
  t.mock.method(StatementSync.prototype, 'get', function (...args) {
    if (captured) {
      input.set(Buffer.from('Dorset'), location);
      captured = false;
    }
    return get.apply(this, args);
  });
  const { receipt } = store.commitRoomCheckpoint(owner, {
    projectId, operationId: 'stable-confirmation', expectedRevision: 0, roomEpoch: 'coast',
    generation: 1, clientGeneration: 1,
  }, () => {
    captured = true;
    return input.buffer;
  });
  assert.notDeepEqual(input, expected);
  assert.equal(receipt.digest, createHash('sha256').update(expected).digest('hex'));
  close(store);
  const restored = open().readHead(viewer, { projectId }).snapshot;
  assert.deepEqual(restored.payload, expected);
  assert.equal(restored.digest, receipt.digest);
});

test('a draft keeps its capture-time bytes if the caller reuses its storage before hashing', options, async t => {
  const { store, open, close, sql } = await fixture(t);
  sql.exec("INSERT INTO latex_projects (id, owner_id) VALUES ('wrapped', 'editor')");
  let pending;
  const get = StatementSync.prototype.get;
  t.mock.method(StatementSync.prototype, 'get', function (...args) {
    // Simulate reusing the caller's input on the first database read after capture.
    if (pending) {
      pending.fill(0);
      pending = undefined;
    }
    return get.apply(this, args);
  });
  const records = [];
  for (const projectId of ['personal', 'shared', 'independent', 'wrapped']) {
    const principal = projectId === 'personal' ? owner : editor;
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    const text = doc.getText('source');
    text.insert(0, 'Observations near Whitby.');
    const base = store.commitSnapshot(principal, { projectId, operationId: 'initial', expectedRevision: 0,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
    text.insert(text.length, ' Tide tables for March.');
    const expected = Y.encodeStateAsUpdate(doc);
    const padded = new Uint8Array(expected.length + 6).fill(7);
    const view = projectId === 'personal' ? padded.subarray(3, -3) :
      new Uint8Array(projectId === 'independent' ? new SharedArrayBuffer(expected.length) : new ArrayBuffer(expected.length));
    view.set(expected);
    const capture = () => {
      pending = view;
      if (projectId === 'wrapped') return { valueOf: () => view.buffer };
      return projectId === 'personal' ? view : view.buffer;
    };
    const digest = projectId === 'independent'
      ? store.saveWorkingDraftBatch([{ principal, projectId, base, capture }])[0]
      : store.saveWorkingDraft(principal, projectId, base, undefined, capture);
    assert.equal(pending, undefined);
    assert.equal(digest, createHash('sha256').update(expected).digest('hex'));
    records.push({ projectId, expected, digest });
  }
  close(store);
  const reopened = open();
  for (const { projectId, expected, digest } of records) {
    const saved = reopened.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true });
    assert.deepEqual(saved.update, expected);
    assert.equal(saved.workingDigest, digest);
  }
});

test('a timer batch skips only pre-write capacity refusals and commits the remaining owners together', options, async t => {
  const papers = ['personal', 'shared', 'independent'].map(projectId => {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    putProject(doc, { main: 'main.tex', files: { 'main.tex': projectId } });
    const head = Y.encodeStateAsUpdate(doc);
    projectMaps(doc).files.get('main.tex').insert(0, 'A measured change. ');
    const draft = Y.encodeStateAsUpdate(doc);
    return { projectId, head, draft, digest: createHash('sha256').update(draft).digest('hex') };
  });
  const limit = papers[0].draft.length + papers[1].draft.length - 1;
  const { store, sql } = await fixture(t, { maxWorkingDraftBytes: limit });
  const [first, second, third] = papers.map(({ projectId, head, draft }) => {
    const principal = projectId === 'personal' ? owner : editor;
    store.commitSnapshot(principal, { projectId, operationId: 'batch-base', expectedRevision: 0,
      format: 'yjs-v1', payload: head, requireHeadCoverage: true });
    const { snapshotId, headRevision, historyId } = store.loadRoomState(projectId, { includeHead: true });
    return { principal, projectId, base: { snapshotId, headRevision }, historyId, capture: () => draft };
  });
  const total = () => sql.prepare('SELECT retained_bytes FROM latex_working_draft_storage_total').get().retained_bytes;
  const read = entry => store.loadRoomState(entry.projectId, { includeHead: true, includeWorkingDraft: true });

  // Even a matching error code from a different stage must unwind earlier writes.
  const failure = Object.assign(new Error('Unexpected failure'), { code: 'working-draft-limit' });
  assert.throws(() => store.saveWorkingDraftBatch([first, second, { ...third, capture() { throw failure; } }]),
    error => error === failure);
  assert.equal(total(), 0);
  assert.equal(read(first).workingDigest, undefined);

  // Stop between independent papers, never halfway through a paper.
  // A quota refusal is an attempted entry, unlike an untouched tail.
  let elapsed = 0;
  const clock = t.mock.method(performance, 'now', () => elapsed);
  const slow = { ...second, capture() { elapsed += 32; return second.capture(); } };
  const untouched = { ...third, capture() { throw new Error('Captured a deferred paper'); } };
  assert.deepEqual(store.saveWorkingDraftBatch([first, slow, untouched], 32), [papers[0].digest, null]);
  assert.equal(total(), papers[0].draft.length);
  assert.deepEqual(read(first).update, papers[0].draft);
  assert.equal(read(third).workingDigest, undefined);
  // Even with no remaining time, the next turn must make progress.
  assert.deepEqual(store.saveWorkingDraftBatch([second, untouched], elapsed), [null]);
  clock.mock.restore();

  // Shared belongs to the first owner. Its editor can still save their independent project.
  assert.deepEqual(store.saveWorkingDraftBatch([first, second, third]), [papers[0].digest, null, papers[2].digest]);
  assert.equal(total(), papers[0].draft.length + papers[2].draft.length);
  assert.equal(read(second).workingDigest, undefined);
  assert.deepEqual(read(third).update, papers[2].draft);
  const saveSecond = () => store.saveWorkingDraft(editor, second.projectId, second.base, undefined, second.capture);
  assert.throws(saveSecond, { code: 'working-draft-limit' });
  store.commitSnapshot(owner, { projectId: first.projectId, operationId: 'cover-first', expectedRevision: 1,
    format: 'yjs-v1', payload: papers[0].draft, requireHeadCoverage: true });
  assert.equal(saveSecond(), papers[1].digest);
  assert.deepEqual(read(second).update, papers[1].draft);
  assert.equal(total(), papers[1].draft.length + papers[2].draft.length);
});

test('backfills and maintains the shared working-draft byte total through legacy writes and rollback', options, async t => {
  const docs = ['First manuscript.', 'Second manuscript.'].map(title => {
    const doc = new Y.Doc();
    putProject(doc, { title, main: 'main.tex', files: { 'main.tex': title } });
    t.after(() => doc.destroy());
    return doc;
  });
  const confirmed = docs.map(doc => Y.encodeStateAsUpdate(doc));
  const text = docs.map(doc => projectMaps(doc).files.get('main.tex'));
  text.forEach(source => source.insert(source.length, ' With a working draft.'));
  const drafts = docs.map(doc => Y.encodeStateAsUpdate(doc));
  const { store, sql, open, close } = await fixture(t, { maxTotalWorkingDraftBytes: drafts[0].length + drafts[1].length - 1 });
  const projects = ['shared', 'independent'];
  const writers = [owner, editor];
  const bases = projects.map((projectId, index) => {
    const { snapshotId, headRevision } = store.commitSnapshot(writers[index], { projectId, operationId: 'draft-counter-base',
      expectedRevision: 0, format: 'yjs-v1', payload: confirmed[index], requireHeadCoverage: true });
    return { snapshotId, headRevision };
  });
  const legacyWrite = sql.prepare(`INSERT INTO latex_working_drafts
    (project_id, owner_id, base_snapshot_id, digest, byte_length, payload) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET digest = excluded.digest, byte_length = excluded.byte_length, payload = excluded.payload`);
  const editLegacy = bytes => legacyWrite.run(projects[0], owner.accountId, bases[0].snapshotId,
    createHash('sha256').update(bytes).digest('hex'), bytes.length, bytes);
  const total = () => sql.prepare('SELECT retained_bytes FROM latex_working_draft_storage_total').get().retained_bytes;
  close(store);
  sql.exec(`DROP TRIGGER latex_working_draft_storage_insert;
    DROP TRIGGER latex_working_draft_storage_update;
    DROP TRIGGER latex_working_draft_storage_delete;
    DROP TABLE latex_working_draft_storage_total;`);
  editLegacy(drafts[0]);
  const upgraded = open();
  assert.equal(total(), drafts[0].length);
  const saveSecond = () => upgraded.saveWorkingDraft(editor, projects[1], bases[1], undefined, () => drafts[1]);
  assert.throws(saveSecond, { code: 'working-draft-limit' });

  text[0].insert(text[0].length, ' A longer draft.');
  const later = Y.encodeStateAsUpdate(docs[0]);
  sql.exec('BEGIN IMMEDIATE');
  try {
    editLegacy(later);
    assert.equal(total(), later.length);
  } finally { sql.exec('ROLLBACK'); }
  assert.equal(total(), drafts[0].length);
  editLegacy(later);
  assert.equal(total(), later.length);
  assert.throws(saveSecond, { code: 'working-draft-limit' });
  upgraded.commitSnapshot(owner, { projectId: projects[0], operationId: 'cover-working-draft', expectedRevision: 1,
    format: 'yjs-v1', payload: later, requireHeadCoverage: true });
  assert.equal(total(), 0);
  saveSecond();
  assert.equal(total(), drafts[1].length);

  close(upgraded);
  sql.exec('DROP TRIGGER latex_working_draft_storage_delete');
  sql.prepare('DELETE FROM latex_working_drafts WHERE project_id = ?').run(projects[1]);
  assert.equal(total(), drafts[1].length);
  open();
  assert.equal(total(), 0);
});

test('a quick reconnect requires the exact verified draft even if the project revision stays the same', options, async t => {
  const { store, sql } = await fixture(t);
  const projectId = 'shared';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { main: 'main.tex', files: { 'main.tex': 'Original' } });
  const payload = Y.encodeStateAsUpdate(doc);
  const head = store.commitSnapshot(owner, { projectId, operationId: 'initial', expectedRevision: 0,
    payload, format: 'yjs-v1', requireHeadCoverage: true });
  const read = overrides => store.loadRoomState(projectId, {
    includeHead: true, includeWorkingDraft: true, verifySavedHead: true, maxRestoreBytes: 262144, ...overrides,
  });
  assert.equal(read({ verifySavedHead: false }).stillStored, undefined);
  assert.equal(read({ maxRestoreBytes: payload.length - 1 }).stillStored, undefined);
  assert.equal(read({ includeWorkingDraft: false }).stillStored, undefined);
  const saved = read();
  assert.equal(saved.stillStored(), true);
  projectMaps(doc).files.get('main.tex').insert(0, 'Latest ');
  const draft = Y.encodeStateAsUpdate(doc);
  store.saveWorkingDraft(editor, projectId, { headRevision: head.headRevision, snapshotId: head.snapshotId },
    undefined, () => draft);
  assert.equal(saved.stillStored(), false);
  const working = read();
  assert.equal(working.headRevision, saved.headRevision);
  assert.deepEqual(working.update, draft);
  assert.equal(working.stillStored(), true);
  sql.prepare('UPDATE latex_working_drafts SET payload = zeroblob(byte_length) WHERE project_id = ?').run(projectId);
  assert.equal(working.stillStored(), false);
  assert.throws(() => read(), /integrity check/u);
});

test('an unseen working draft must be covered even when its only change is a deletion', options, async (t) => {
  const { store, open } = await fixture(t);
  const projectId = 'shared';
  const initial = new Y.Doc();
  putProject(initial, { main: 'main.tex', files: {
    'main.tex': 'Delete this. Keep this.',
    'figures/plot.png': new Uint8Array(32_768).fill(57),
    'notes.tex': 'After the figure',
  } });
  const savedBytes = Y.encodeStateAsUpdate(initial);
  const head = store.commitSnapshot(owner, { projectId, operationId: 'initial', expectedRevision: 0,
    payload: savedBytes, format: 'yjs-v1', requireHeadCoverage: true });
  const base = { headRevision: head.headRevision, snapshotId: head.snapshotId };

  const reopened = open();
  const prior = new Y.Doc();
  const draft = new Y.Doc();
  t.after(() => {
    initial.destroy();
    prior.destroy();
    draft.destroy();
  });
  Y.applyUpdate(prior, savedBytes);
  Y.applyUpdate(draft, savedBytes);
  projectMaps(prior).files.get('main.tex').delete(0, 'Delete this. '.length);
  const priorBytes = Y.encodeStateAsUpdate(prior);
  const priorDigest = store.saveWorkingDraft(editor, projectId, base, undefined, () => priorBytes);

  const text = projectMaps(draft).files.get('main.tex');
  text.insert(text.length, ' Add this.');
  const missingDeletion = Y.encodeStateAsUpdate(draft);
  const vector = Y.encodeStateVector(draft);
  Y.applyUpdate(draft, priorBytes);
  assert.deepEqual(Y.encodeStateVector(draft), vector);
  const merged = Y.encodeStateAsUpdate(draft);

  assert.throws(() => reopened.saveWorkingDraft(editor, projectId, base, undefined, () => missingDeletion), {
    code: 'snapshot-head-not-covered',
  });
  const read = (connection) => connection.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true });
  assert.equal(read(store).workingDigest, priorDigest);
  assert.deepEqual(read(store).update, priorBytes);

  const mergedDigest = reopened.saveWorkingDraft(editor, projectId, base, undefined, () => merged);
  assert.equal(text.toString(), 'Keep this. Add this.');
  assert.equal(read(open()).workingDigest, mergedDigest);
  assert.deepEqual(read(store).update, merged);
  assert.deepEqual(reopened.readHead(editor, { projectId }).snapshot.payload, savedBytes);
});

test('keeps the last reopenable head when concurrent project edits remove the selected main file', options, async (t) => {
  const { store, open, close, sql } = await fixture(t);
  const projectId = 'shared';
  const initial = new Y.Doc();
  putProject(initial, { title: 'Separate chapter edits', main: 'main.tex', files: {
    'main.tex': '% Main paper\n', 'results.tex': '% Alternate main\n',
  } });
  const starter = Y.encodeStateAsUpdate(initial);
  const replica = (bytes) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, bytes);
    t.after(() => doc.destroy());
    return doc;
  };
  t.after(() => initial.destroy());
  const ownerDoc = replica(starter);
  const editorDoc = replica(starter);
  projectMaps(ownerDoc).settings.set('main', 'results.tex');
  projectMaps(editorDoc).files.delete('results.tex');
  const merged = replica(Y.mergeUpdates([Y.encodeStateAsUpdate(ownerDoc), Y.encodeStateAsUpdate(editorDoc)]));
  assert.equal(snapshot(merged).main, 'results.tex');
  assert.deepEqual(Object.keys(snapshot(merged).files), ['main.tex']);

  const room = { projectId, roomEpoch: 'warm-room', generation: 0, clientGeneration: 0, expectedRevision: 0 };
  const { confirmedHead: _, ...first } = store.commitRoomCheckpoint(owner, { ...room, operationId: 'initial' }, () => starter);
  const save = { ...room, generation: 2, clientGeneration: 2, expectedRevision: 1, operationId: 'overlap' };
  assert.throws(() => store.commitRoomCheckpoint(viewer, save, () => assert.fail('Viewer must not capture a draft')), { code: 'access-denied' });
  assert.throws(() => store.commitRoomCheckpoint(editor, save, () => Y.encodeStateAsUpdate(merged)), { code: 'snapshot-main-missing' });
  close(store);
  const reopened = open();
  const head = reopened.loadRoomState(projectId, { includeHead: true });
  assert.equal(head.headRevision, 1);
  assert.deepEqual(head.update, starter);
  const history = { revision: 1, historyId: head.historyId };
  assert.deepEqual(reopened.describeRoomCheckpoint(editor, projectId, head), { ...history, savedDigest: first.receipt.digest });
  assert.deepEqual(reopened.describeRoomCheckpoint(editor, projectId, { ...head, snapshotId: 'another-snapshot' }), history);
  assert.throws(() => reopened.describeRoomCheckpoint(viewer, projectId, head), { code: 'access-denied' });
  assert.equal(sql.prepare('SELECT count(*) AS total FROM latex_snapshots WHERE project_id = ?').get(projectId).total, 1);
  assert.equal(reopened.readRoomCheckpoint(editor, save), null);
  assert.deepEqual(reopened.commitRoomCheckpoint(owner, { ...room, operationId: 'initial' },
    () => assert.fail('Replaying a committed receipt must not capture a draft')), first);

  projectMaps(merged).settings.set('main', 'main.tex');
  assert.equal(reopened.commitRoomCheckpoint(editor, { ...save, operationId: 'repaired', generation: 3, clientGeneration: 3 },
    () => Y.encodeStateAsUpdate(merged)).receipt.headRevision, 2);
  const repaired = snapshot(replica(reopened.loadRoomState(projectId)));
  assert.deepEqual(Object.keys(repaired.files), ['main.tex']);
  assert.equal(repaired.main, 'main.tex');
});

const workerSource = new URL('data:text/javascript,' + encodeURIComponent(`
  import { parentPort, workerData } from 'node:worker_threads';
  import { once } from 'node:events';
  const { openLatexCloudStore } = await import(workerData.moduleUrl);
  const store = openLatexCloudStore(workerData.path, { ...workerData.limits, now: () => workerData.time });
  const start = once(parentPort, 'message');
  parentPort.postMessage('ready');
  await start;
  parentPort.postMessage('attempting');
  let result;
  try {
    result = { receipt: store.commitSnapshot(workerData.principal, workerData.input) };
  } catch (error) {
    result = { error: error.code, message: error.message };
  } finally {
    store.close();
  }
  parentPort.postMessage(result);
  parentPort.close();
`));

async function race(t, { sql, path }, attempts, limits = {}) {
  const workers = attempts.map(({ principal, input }) => new Worker(workerSource, {
    workerData: { principal, input, path, limits, time: dayEnd, moduleUrl: moduleUrl.href },
  }));
  const receive = async (worker) => (await once(worker, 'message', { signal: t.signal }))[0];
  const exits = Promise.all(workers.map((worker) => once(worker, 'exit', { signal: t.signal })));
  void exits.catch(() => {});
  try {
    assert.deepEqual(await Promise.all(workers.map(receive)), ['ready', 'ready']);
    // Each worker has its own connection. Both writers must enter with the same database locked.
    sql.exec('BEGIN IMMEDIATE');
    let results;
    try {
      const starting = Promise.all(workers.map(receive));
      for (const worker of workers) worker.postMessage('start');
      assert.deepEqual(await starting, ['attempting', 'attempting']);
      results = Promise.all(workers.map(receive));
    } finally {
      sql.exec('ROLLBACK');
    }
    const receipts = await results;
    // Wait for module evaluation to finish before the test tears the workers down.
    assert.deepEqual(await exits, [[0], [0]]);
    return receipts;
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

test('counts bytes across shared saves without a default daily cutoff and can reinstate a limit after restart', options, async t => {
  const { store, path, close, open } = await fixture(t, { maxStoredBytes: 202 });
  for (let i = 0; i < 101; i++) {
    const receipt = store.commitSnapshot(editor, input('shared', 'draft-' + i, i, i % 2 ? 'ab' : 'cd'));
    assert.equal(receipt.headRevision, i + 1);
  }
  const next = input('personal', 'another', 0, 'x');
  assert.throws(() => store.commitSnapshot(owner, next), { code: 'storage-limit' });
  close(store);
  for (const maxAutoSaves of [0, 101]) {
    const capped = openLatexCloudStore(path, { now: () => dayEnd, maxAutoSaves });
    try {
      assert.throws(() => capped.commitSnapshot(owner, next), { code: 'daily-limit' });
      assert.equal(capped.commitSnapshot(editor, input('shared', 'draft-100', 100, 'cd')).headRevision, 101);
      assert.equal(capped.commitSnapshot(editor, input('shared', 'same', 101, 'cd')).status, 'unchanged');
    } finally {
      capped.close();
    }
  }
  const reopened = open();
  assert.equal(reopened.readHead(owner, { projectId: 'shared' }).revision, 101);
  assert.throws(() => reopened.commitSnapshot(owner, next), { code: 'storage-limit' });
  assert.equal(reopened.commitSnapshot(editor, input('independent', 'another', 0, 'x')).status, 'committed');
});

test('concurrent automatic saves share a configured ten UTC-day commits across the owner’s projects', options, async (t) => {
  const limits = { maxAutoSaves: 10 };
  const db = await fixture(t, limits);
  const { store } = db;
  const projects = ['personal', 'shared'];
  const principals = [owner, editor];
  const revisions = [0, 0];
  for (let i = 0; i < 9; i += 1) {
    const p = i % 2;
    const committed = store.commitSnapshot(principals[p], input(projects[p], `save-${i}`, revisions[p], `Draft ${i}`));
    revisions[p] = committed.headRevision;
  }

  const attempts = projects.map((project, i) => ({
    principal: principals[i], input: input(project, 'tenth', revisions[i], `Candidate ${i}`),
  }));
  const results = await race(t, db, attempts, limits);
  const winner = results.findIndex(({ receipt }) => receipt?.status === 'committed');
  assert.notEqual(winner, -1, JSON.stringify(results));
  assert.equal(results[1 - winner].error, 'daily-limit', JSON.stringify(results));
  assert.equal(results[winner].receipt.utcDay, '2026-11-24');

  const accepted = attempts[winner];
  const refused = attempts[1 - winner];
  assert.deepEqual(store.commitSnapshot(accepted.principal, accepted.input), results[winner].receipt);
  assert.equal(store.commitSnapshot(editor, input('independent', 'own', 0, 'Editor’s own project')).status, 'committed');
  assert.equal(db.sql.prepare('SELECT count(*) AS total FROM latex_snapshots WHERE owner_id = ?').get(owner.accountId).total, 10);

  db.setTime(dayEnd + 1000);
  assert.equal(store.commitSnapshot(refused.principal, refused.input).utcDay, '2026-11-25');
  assert.deepEqual(store.commitSnapshot(accepted.principal, accepted.input), results[winner].receipt);
});

test('competing projects cannot exceed the exact retained byte ceiling', options, async (t) => {
  const limits = { maxStoredBytes: 6 };
  const db = await fixture(t, limits);
  const { store } = db;
  const initial = store.commitSnapshot(owner, input('personal', 'initial', 0, 'é'));
  assert.equal(initial.byteLength, 2);
  const attempts = [
    { principal: owner, input: input('personal', 'take-space', 1, '校a') },
    { principal: editor, input: input('shared', 'take-space', 0, 'β12') },
  ];
  const results = await race(t, db, attempts, limits);
  const winner = results.findIndex(({ receipt }) => receipt?.status === 'committed');
  assert.notEqual(winner, -1, JSON.stringify(results));
  assert.equal(results[1 - winner].error, 'storage-limit', JSON.stringify(results));
  assert.equal(results[winner].receipt.byteLength, 4);
  assert.equal(db.sql.prepare(`
    SELECT sum(length(payload)) AS total FROM latex_snapshots WHERE owner_id = ?
  `).get(owner.accountId).total, 6);

  const refused = attempts[1 - winner];
  assert.equal(store.deleteSnapshot(owner, initial), true);
  const revision = store.readHead(refused.principal, refused.input).revision;
  assert.equal(store.commitSnapshot(refused.principal, {
    ...refused.input, expectedRevision: revision, payload: new Uint8Array([0, 255]),
  }).byteLength, 2);
});

test('separate owners share the configured daily budget without charging exact rechecks', options, async (t) => {
  const limits = { maxTotalAutoSaves: 1 };
  const db = await fixture(t, limits);
  const attempts = [
    { principal: owner, input: input('personal', 'draft', 0, 'My draft') },
    { principal: editor, input: input('independent', 'draft', 0, 'My study') },
  ];
  const results = await race(t, db, attempts, limits);
  const winner = results.findIndex(({ receipt }) => receipt?.status === 'committed');
  assert.notEqual(winner, -1, JSON.stringify(results));
  const accepted = attempts[winner];
  const refused = attempts[1 - winner];
  assert.equal(results[1 - winner].error, 'service-daily-limit');
  const { receipt } = results[winner];
  assert.deepEqual(db.store.commitSnapshot(accepted.principal, accepted.input), receipt);
  assert.deepEqual(db.store.commitSnapshot(accepted.principal, {
    ...accepted.input, operationId: 'same-state', expectedRevision: 1,
  }), { ...receipt, status: 'unchanged' });
  const dayCount = db.sql.prepare('SELECT count(*) AS total FROM latex_snapshots WHERE utc_day = ?');
  assert.equal(dayCount.get('2026-11-24').total, 1);
  assert.equal(db.store.readHead(refused.principal, refused.input).revision, 0);

  db.setTime(dayEnd + 1000);
  assert.equal(db.store.commitSnapshot(refused.principal, refused.input).utcDay, '2026-11-25');
  assert.equal(dayCount.get('2026-11-25').total, 1);
});

test('separate owners share retained capacity and release preserves write usage and receipts', options, async (t) => {
  const limits = { maxTotalAutoSaves: 4, maxTotalStoredBytes: 8 };
  const db = await fixture(t, limits);
  const initial = input('personal', 'initial', 0, 'aa');
  const original = db.store.commitSnapshot(owner, initial);
  db.store.commitSnapshot(owner, input('personal', 'second', 1, 'bbbb'));

  const attempts = [
    { principal: owner, input: input('personal', 'third', 2, 'cc') },
    { principal: editor, input: input('independent', 'first', 0, 'dd') },
  ];
  const results = await race(t, db, attempts, limits);
  const winner = results.findIndex(({ receipt }) => receipt?.status === 'committed');
  assert.notEqual(winner, -1, JSON.stringify(results));
  assert.equal(results[1 - winner].error, 'service-storage-limit');
  const refused = attempts[1 - winner];
  const usage = db.sql.prepare('SELECT count(*) AS writes, sum(length(payload)) AS bytes FROM latex_snapshots');
  const total = db.sql.prepare('SELECT retained_bytes AS bytes FROM latex_snapshot_storage_total WHERE singleton = 1');
  assert.deepEqual({ ...usage.get() }, { writes: 3, bytes: 8 });
  assert.equal(total.get().bytes, 8);
  db.store.releaseHistoricalSnapshot(owner, original);
  assert.deepEqual({ ...usage.get() }, { writes: 3, bytes: 6 });
  assert.equal(total.get().bytes, 6);
  assert.equal(db.store.readSnapshot(owner, original), null);
  assert.deepEqual(db.store.commitSnapshot(owner, initial), original);
  assert.equal(db.store.commitSnapshot(refused.principal, refused.input).status, 'committed');
  assert.deepEqual({ ...usage.get() }, { writes: 4, bytes: 8 });
  assert.equal(total.get().bytes, 8);
});

test('backfills retained bytes from earlier data and rolls back the total with a refused save', options, async (t) => {
  const { store, sql, open, close } = await fixture(t, { maxTotalStoredBytes: 8 });
  const released = store.commitSnapshot(owner, input('personal', 'first', 0, 'aa'));
  store.commitSnapshot(owner, input('personal', 'second', 1, 'bbbb'));
  store.releaseHistoricalSnapshot(owner, released);
  store.commitSnapshot(editor, input('independent', 'start', 0, 'xyz'));
  close(store);

  sql.exec(`
    DROP TRIGGER latex_snapshot_storage_insert;
    DROP TRIGGER latex_snapshot_storage_update;
    DROP TRIGGER latex_snapshot_storage_delete;
    DROP TABLE latex_snapshot_storage_total;
  `);
  const current = open();
  const total = () => sql.prepare('SELECT retained_bytes AS bytes FROM latex_snapshot_storage_total WHERE singleton = 1').get().bytes;
  const physical = () => sql.prepare('SELECT sum(length(payload)) AS bytes FROM latex_snapshots').get().bytes;
  assert.equal(total(), 7);
  assert.equal(physical(), 7);
  assert.equal(current.readSnapshot(owner, released), null);

  const changes = input('shared', 'final-byte', 0, 'z');
  sql.exec(`
    CREATE TRIGGER abort_snapshot_test
    BEFORE UPDATE OF revision ON latex_projects WHEN NEW.id = 'shared' AND NEW.revision = 1
    BEGIN
      SELECT CASE WHEN (SELECT retained_bytes FROM latex_snapshot_storage_total WHERE singleton = 1) = 8
        THEN RAISE(ABORT, 'refuse save after charging bytes')
        ELSE RAISE(ABORT, 'incorrect balance before refusal') END;
    END;
  `);
  assert.throws(() => current.commitSnapshot(owner, changes), /refuse save after charging bytes/u);
  assert.equal(total(), 7);
  assert.equal(physical(), 7);
  assert.equal(current.readHead(owner, changes).revision, 0);

  sql.exec('DROP TRIGGER abort_snapshot_test');
  const saved = current.commitSnapshot(owner, changes);
  assert.equal(saved.status, 'committed');
  assert.equal(total(), 8);
  assert.deepEqual(current.commitSnapshot(owner, changes), saved);
  assert.throws(() => current.commitSnapshot(editor, input('independent', 'overflow', 1, 'd')), {
    code: 'service-storage-limit',
  });
  assert.equal(physical(), 8);
  assert.equal(total(), 8);

  close(current);
  sql.exec('DROP TRIGGER latex_snapshot_storage_insert');
  sql.prepare(`
    INSERT INTO latex_snapshots
      (id, project_id, owner_id, actor_id, operation_id, revision, digest, byte_length, committed_at, utc_day, payload)
    SELECT 'missed', project_id, owner_id, actor_id, 'missed', revision + 1, digest, byte_length, committed_at, utc_day, payload
    FROM latex_snapshots WHERE id = ?
  `).run(saved.snapshotId);
  assert.equal(physical(), 9);
  assert.equal(total(), 8);

  const repaired = open();
  assert.equal(total(), 9);
  assert.equal(repaired.deleteSnapshot(owner, { projectId: 'shared', snapshotId: 'missed' }), true);
  assert.equal(physical(), 8);
  assert.equal(total(), 8);
});


test('retry receipts and exact bytes survive reopened and concurrent connections', options, async (t) => {
  const limits = { maxAutoSaves: 1, maxStoredBytes: 3 };
  const db = await fixture(t, limits);
  const snapshot = { ...input('shared', 'one-operation', 0, ''), payload: new Uint8Array([0, 255, 1]) };
  const results = await race(t, db, [{ principal: editor, input: snapshot }, { principal: editor, input: snapshot }], limits);
  const accepted = results[0].receipt;
  assert.equal(accepted?.status, 'committed', JSON.stringify(results));
  assert.deepEqual(results[1].receipt, accepted);
  db.close(db.store);
  db.close(db.sql);
  const reopened = db.open();
  assert.deepEqual(reopened.readSnapshot(viewer, accepted).payload, snapshot.payload);
  assert.deepEqual(reopened.commitSnapshot(editor, snapshot), accepted);
  assert.throws(() => reopened.commitSnapshot(editor, { ...snapshot, expectedRevision: 1 }), { code: 'operation-conflict' });
  assert.throws(() => reopened.commitSnapshot(editor, { ...snapshot, payload: new Uint8Array([0, 1, 255]) }), {
    code: 'operation-conflict',
  });
  assert.throws(() => reopened.commitSnapshot(editor, { ...snapshot, operationId: 'stale' }), { code: 'revision-conflict' });

  const repeat = { ...snapshot, operationId: 'same-content', expectedRevision: 1 };
  const version = db.openSql().prepare('PRAGMA data_version');
  const beforeRepeat = version.get().data_version;
  assert.deepEqual(reopened.commitSnapshot(editor, repeat), { ...accepted, status: 'unchanged' });
  assert.deepEqual(reopened.commitSnapshot(editor, repeat), { ...accepted, status: 'unchanged' });
  assert.equal(version.get().data_version, beforeRepeat);
  assert.equal(reopened.deleteSnapshot(owner, accepted), true);
  assert.equal(reopened.deleteSnapshot(owner, accepted), false);
  assert.equal(reopened.readSnapshot(viewer, accepted), null);
  assert.deepEqual(reopened.readHead(viewer, accepted), { revision: 2, snapshot: null });
  assert.throws(() => reopened.commitSnapshot(editor, repeat), { code: 'revision-conflict' });
  assert.deepEqual(reopened.commitSnapshot(editor, snapshot), accepted);
  assert.throws(() => reopened.commitSnapshot(editor, input('shared', 'after-delete', 2, 'new')), { code: 'daily-limit' });
  db.setTime(dayEnd + 1000);
  assert.equal(reopened.commitSnapshot(editor, input('shared', 'after-delete', 2, 'new')).headRevision, 3);
});

test('SQLite abort rolls back an inserted payload and its receipt, and rolls back a failed deletion', options, async (t) => {
  const db = await fixture(t, { maxAutoSaves: 1, maxStoredBytes: 2 });
  const { store, sql } = db;
  const installFailure = () => sql.exec(`
    CREATE TRIGGER stop_head_update BEFORE UPDATE OF head_snapshot_id ON latex_projects
    BEGIN SELECT RAISE(ABORT, 'fixture head update failure'); END;
  `);
  const snapshot = input('personal', 'atomic', 0, 'é');
  installFailure();
  assert.throws(() => store.commitSnapshot(owner, snapshot), /fixture head update failure/u);
  assert.equal(sql.prepare('SELECT count(*) AS total FROM latex_snapshots').get().total, 0);
  assert.deepEqual(store.readHead(owner, snapshot), { revision: 0, snapshot: null });
  sql.exec('DROP TRIGGER stop_head_update');

  const committed = store.commitSnapshot(owner, snapshot);
  assert.deepEqual(store.readSnapshot(owner, committed).payload, snapshot.payload);
  installFailure();
  assert.throws(() => store.deleteSnapshot(owner, committed), /fixture head update failure/u);
  db.close(store);
  const reopened = db.open();
  assert.deepEqual(reopened.readHead(owner, snapshot), { revision: 1, snapshot: storedSnapshot(committed, snapshot.payload) });
  assert.deepEqual(reopened.commitSnapshot(owner, snapshot), committed);
});

test('owner, editor and viewer grants apply to every read, write and retry', options, async (t) => {
  const { store, sql } = await fixture(t);
  const first = input('shared', 'editor-save', 0, 'Manuscript');
  const saved = store.commitSnapshot(editor, first);
  const next = store.commitSnapshot(owner, input('shared', 'owner-save', 1, 'Revised'));
  assert.deepEqual(store.readHead(viewer, first).snapshot.payload, new TextEncoder().encode('Revised'));
  assert.throws(() => store.commitSnapshot(viewer, first), { code: 'access-denied' });
  assert.throws(() => store.deleteSnapshot(editor, next), { code: 'access-denied' });

  sql.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?').run(first.projectId, editor.accountId);
  assert.throws(() => store.readSnapshot(editor, saved), { code: 'access-denied' });
  assert.throws(() => store.commitSnapshot(editor, first), { code: 'access-denied' });
  assert.equal(store.deleteSnapshot(owner, next), true);
  assert.deepEqual(store.readHead(viewer, first), { revision: 3, snapshot: storedSnapshot(saved, first.payload) });
  assert.deepEqual(store.commitSnapshot(owner, { ...first, operationId: 'same-head', expectedRevision: 3 }), {
    ...saved, status: 'unchanged', headRevision: 3,
  });
  assert.equal(store.readSnapshot(owner, next), null);
});

test('head coverage includes pure deletions and leaves no write for a refused or repeated snapshot', options, async (t) => {
  const { store, sql } = await fixture(t, { maxAutoSaves: 3 });
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const source = doc.getText('source');
  source.insert(0, 'Keep this. Remove this.');
  const fullState = { projectId: 'shared', format: 'yjs-v1', requireHeadCoverage: true };
  const first = { ...fullState, operationId: 'first', expectedRevision: 0, payload: Y.encodeStateAsUpdate(doc) };
  const original = store.commitSnapshot(owner, first);
  const beforeDelete = Y.encodeStateVector(doc);
  source.delete(10, 13);
  assert.deepEqual(Y.encodeStateVector(doc), beforeDelete);
  const deleted = { ...fullState, operationId: 'delete', expectedRevision: 1, payload: Y.encodeStateAsUpdate(doc) };
  assert.equal(store.commitSnapshot(owner, deleted).headRevision, 2);

  const version = sql.prepare('PRAGMA data_version');
  const beforeRefusal = version.get().data_version;
  assert.throws(() => store.commitSnapshot(owner, {
    ...first, operationId: 'older-view', expectedRevision: 2,
  }), { code: 'snapshot-head-not-covered' });
  assert.deepEqual(store.readHead(owner, fullState).snapshot.payload, deleted.payload);
  assert.deepEqual(store.commitSnapshot(owner, first), original);
  assert.throws(() => store.commitSnapshot(owner, { ...first, requireHeadCoverage: false }), { code: 'operation-conflict' });
  assert.equal(version.get().data_version, beforeRefusal);

  source.insert(source.length, ' Revised.');
  const updated = { ...fullState, operationId: 'update', expectedRevision: 2, payload: Y.encodeStateAsUpdate(doc) };
  assert.equal(store.commitSnapshot(owner, updated).headRevision, 3);
  const beforeUnchanged = version.get().data_version;
  assert.equal(store.commitSnapshot(owner, { ...updated, operationId: 'same-state', expectedRevision: 3 }).status, 'unchanged');
  assert.equal(version.get().data_version, beforeUnchanged);
  assert.equal(sql.prepare('SELECT count(*) AS total FROM latex_snapshots').get().total, 3);
});

test('room history survives covered updates and legacy compaction, but changes on a replacement and rollback', options, async (t) => {
  const { store, open } = await fixture(t);
  const original = new Y.Doc({ gc: false });
  const compacted = new Y.Doc();
  t.after(() => [original, compacted].forEach(doc => doc.destroy()));
  const projectId = 'shared';
  const save = (operationId, expectedRevision, payload, requireHeadCoverage = true) =>
    store.commitSnapshot(owner, { projectId, operationId, expectedRevision, payload, format: 'yjs-v1', requireHeadCoverage });
  const observed = (reader = store) => reader.describeRoomCheckpoint(owner, projectId).historyId;
  const initialHistory = observed();
  assert.match(initialHistory, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.notEqual(store.describeRoomCheckpoint(owner, 'personal').historyId, initialHistory);
  assert.deepEqual(store.loadRoomState(projectId, { includeHead: true }), { update: null, historyId: initialHistory });

  const source = original.getText('source');
  const removed = 'A paragraph removed in revision 2. ';
  source.insert(0, removed + 'The current manuscript.');
  const firstState = Y.encodeStateAsUpdate(original);
  const first = save('create', 0, firstState);
  const vector = Y.encodeStateVector(original);
  source.delete(0, removed.length);
  assert.deepEqual(Y.encodeStateVector(original), vector);
  const secondState = Y.encodeStateAsUpdate(original);
  save('pure-deletion', 1, secondState);
  assert.equal(observed(), initialHistory);

  Y.applyUpdate(compacted, secondState);
  const compactState = Y.encodeStateAsUpdate(compacted);
  assert.ok(compactState.byteLength < secondState.byteLength);
  const third = save('legacy-compaction', 2, compactState, false);
  assert.equal(third.status, 'committed');
  assert.equal(observed(), initialHistory);
  store.releaseHistoricalSnapshot(owner, first);
  assert.equal(observed(), initialHistory);

  assert.throws(() => save('require-deletion', 3, firstState), { code: 'snapshot-head-not-covered' });
  assert.equal(observed(), initialHistory);
  const replacement = save('legacy-replacement', 3, firstState, false);
  const replacementHistory = observed();
  assert.notEqual(replacementHistory, initialHistory);
  assert.deepEqual(save('legacy-replacement', 3, firstState, false), replacement);
  const restarted = open();
  assert.equal(observed(restarted), replacementHistory);
  assert.equal(restarted.roomHistoryIsCurrent(projectId, initialHistory), false);
  assert.equal(restarted.loadRoomState(projectId, { includeHead: true }).historyId, replacementHistory);

  assert.equal(store.deleteSnapshot(owner, replacement), true);
  const rolledBack = restarted.loadRoomState(projectId, { includeHead: true });
  assert.equal(rolledBack.snapshotId, third.snapshotId);
  assert.equal(rolledBack.headRevision, 5);
  assert.notEqual(rolledBack.historyId, replacementHistory);
  assert.notEqual(rolledBack.historyId, initialHistory);
});

test('an earlier writer rotates project history when it moves the head', options, async (t) => {
  const { store, sql, open } = await fixture(t);
  const projectId = 'shared';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const source = doc.getText('source');
  source.insert(0, 'Original manuscript');
  const save = (operationId, expectedRevision) => store.commitSnapshot(owner, {
    projectId, operationId, expectedRevision, payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true,
  });
  const first = save('first', 0);
  const original = store.describeRoomCheckpoint(owner, projectId);
  source.insert(0, 'Collaborator edit. ');
  const second = save('second', 1);
  assert.deepEqual(store.describeRoomCheckpoint(owner, projectId), { revision: 2, historyId: original.historyId });

  // The earlier server wrote the head and revision without acknowledging the current history.
  sql.exec('BEGIN IMMEDIATE');
  sql.prepare('UPDATE latex_snapshots SET payload = NULL WHERE id = ?').run(second.snapshotId);
  sql.prepare('UPDATE latex_projects SET revision = ?, head_snapshot_id = ? WHERE id = ?').run(3, first.snapshotId, projectId);
  sql.exec('COMMIT');

  assert.equal(store.roomHistoryIsCurrent(projectId, original.historyId), false);
  const reopened = open();
  const rolledBack = reopened.loadRoomState(projectId, { includeHead: true });
  assert.notEqual(rolledBack.historyId, original.historyId);
  assert.equal(rolledBack.snapshotId, first.snapshotId);
  assert.equal(rolledBack.headRevision, 3);
  assert.equal(reopened.roomHistoryIsCurrent(projectId, rolledBack.historyId), true);
  assert.equal(sql.prepare('SELECT history_revision FROM latex_projects WHERE id = ?').get(projectId).history_revision, 3);
  assert.equal(reopened.describeRoomCheckpoint(owner, projectId, rolledBack).savedDigest, first.digest);
});

test('a compact guarded save keeps retained Yjs history and a real deletion still commits', options, async (t) => {
  const original = new Y.Doc({ gc: false });
  const reopened = new Y.Doc();
  const retainingUndo = new Y.Doc({ gcFilter: (item) => item.parent !== retainedDraft });
  const retainedDraft = retainingUndo.getText('undo-draft');
  t.after(() => [original, reopened, retainingUndo].forEach((doc) => doc.destroy()));

  const kept = 'Keep this paragraph.';
  const removed = ' This full sentence will be explicitly deleted later.';
  original.getText('source').insert(0, kept + removed);
  const undoDraft = original.getText('undo-draft');
  undoDraft.insert(0, 'An earlier draft retained for undo.');
  undoDraft.delete(0, undoDraft.length);
  const oldDraft = original.getText('old-draft');
  oldDraft.insert(0, 'The author previously removed another long draft.');
  oldDraft.delete(0, oldDraft.length);
  const raw = Y.encodeStateAsUpdate(original);
  Y.applyUpdate(reopened, raw);
  Y.applyUpdate(retainingUndo, raw);
  const compact = Y.encodeStateAsUpdate(reopened);
  const partiallyCompacted = Y.encodeStateAsUpdate(retainingUndo);
  assert.ok(compact.byteLength < partiallyCompacted.byteLength && partiallyCompacted.byteLength < raw.byteLength);
  assert.ok(Buffer.from(partiallyCompacted).includes('An earlier draft retained for undo.'));
  assert.equal(Buffer.from(compact).includes('An earlier draft retained for undo.'), false);

  const beforeDeleteVector = Y.encodeStateVector(reopened);
  const source = reopened.getText('source');
  source.delete(kept.length, removed.length);
  const deleted = Y.encodeStateAsUpdate(reopened);
  assert.equal(source.toString(), kept);
  assert.deepEqual(Y.encodeStateVector(reopened), beforeDeleteVector);
  assert.ok(deleted.byteLength < compact.byteLength);

  const maxStoredBytes = raw.byteLength + partiallyCompacted.byteLength + deleted.byteLength;
  const { store, sql, setTime } = await fixture(t, { maxAutoSaves: 2, maxStoredBytes });
  const project = { projectId: 'shared', format: 'yjs-v1', requireHeadCoverage: true };
  const first = { ...project, operationId: 'retained', expectedRevision: 0, payload: raw };
  const saved = store.commitSnapshot(owner, first);
  const checkout = { ...project, operationId: 'cold-checkout', expectedRevision: 1, payload: compact };
  const dataVersion = sql.prepare('PRAGMA data_version');
  const beforeCheckout = dataVersion.get().data_version;
  assert.deepEqual(store.commitSnapshot(editor, checkout), { ...saved, status: 'unchanged' });
  assert.equal(dataVersion.get().data_version, beforeCheckout);
  assert.deepEqual(store.readHead(viewer, project), { revision: 1, snapshot: storedSnapshot(saved, raw) });

  const preservedUndo = store.commitSnapshot(editor, {
    ...checkout, operationId: 'retain-undo', payload: partiallyCompacted,
  });
  assert.equal(preservedUndo.status, 'committed');
  assert.equal(preservedUndo.headRevision, 2);
  const beforeRefusal = dataVersion.get().data_version;
  assert.throws(() => store.commitSnapshot(editor, checkout), { code: 'revision-conflict', currentRevision: 2 });
  const repeat = { ...checkout, expectedRevision: 2 };
  assert.throws(() => store.commitSnapshot(editor, repeat), { code: 'daily-limit' });
  setTime(dayEnd + 1000);
  assert.throws(() => store.commitSnapshot(editor, repeat), { code: 'storage-limit' });
  assert.equal(dataVersion.get().data_version, beforeRefusal);

  const change = store.commitSnapshot(editor, { ...repeat, operationId: 'pure-deletion', payload: deleted });
  assert.equal(change.status, 'committed');
  assert.equal(change.headRevision, 3);
  assert.deepEqual(store.readHead(viewer, project), { revision: 3, snapshot: storedSnapshot(change, deleted) });
  assert.deepEqual(store.readSnapshot(viewer, saved), storedSnapshot(saved, raw));
  assert.deepEqual(store.readSnapshot(viewer, preservedUndo), storedSnapshot(preservedUndo, partiallyCompacted));
  assert.deepEqual(store.commitSnapshot(owner, first), saved);
  assert.throws(() => store.commitSnapshot(owner, { ...first, payload: compact }), { code: 'operation-conflict' });
  const usage = sql.prepare('SELECT count(*) AS versions, sum(length(payload)) AS bytes FROM latex_snapshots').get();
  assert.equal(usage.versions, 3);
  assert.equal(usage.bytes, maxStoredBytes);
});

test('migrates an existing snapshot table while preserving opaque data and operation identity', options, async (t) => {
  const db = await fixture(t);
  const initial = input('shared', 'original-save', 0, 'Legacy bytes Ω');
  const first = db.store.commitSnapshot(owner, initial);
  db.close(db.store);
  db.sql.exec(`
    DROP TRIGGER latex_project_history_after_insert;
    DROP TRIGGER latex_project_history_after_head_update;
    ALTER TABLE latex_projects DROP COLUMN history_revision;
    ALTER TABLE latex_projects DROP COLUMN history_id;
    DROP INDEX latex_snapshot_head_metadata;
    DROP INDEX latex_snapshot_head_catalog;
    DROP TABLE latex_working_drafts;
    ALTER TABLE latex_snapshots DROP COLUMN format;
    ALTER TABLE latex_snapshots DROP COLUMN requires_head_coverage;
    ALTER TABLE latex_snapshots DROP COLUMN room_checkpoint;
    ALTER TABLE latex_snapshots DROP COLUMN project_title;
  `);

  const reopened = db.open();
  const { historyId } = reopened.describeRoomCheckpoint(owner, 'shared');
  assert.match(historyId, /^[a-f0-9-]{36}$/u);
  assert.notEqual(reopened.describeRoomCheckpoint(owner, 'personal').historyId, historyId);
  assert.equal(db.open().describeRoomCheckpoint(owner, 'shared').historyId, historyId);
  assert.deepEqual(reopened.commitSnapshot(owner, initial), first);
  assert.deepEqual(reopened.readHead(viewer, initial).snapshot, storedSnapshot(first, initial.payload));
  assert.throws(() => reopened.loadRoomState('shared'), { code: 'room-snapshot-unavailable' });
  assert.equal(reopened.loadRoomState('personal'), null);
  assert.equal(db.sql.prepare('SELECT count(*) AS total FROM latex_working_drafts').get().total, 0);

  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  doc.getText('source').insert(0, 'Fresh state');
  const payload = Y.encodeStateAsUpdate(doc);
  reopened.commitSnapshot(owner, { projectId: 'shared', operationId: 'opaque-copy', expectedRevision: 1, payload });
  assert.throws(() => reopened.commitSnapshot(owner, { projectId: 'shared', operationId: 'opaque-copy',
    expectedRevision: 1, payload, format: 'yjs-v1' }), { code: 'operation-conflict' });
  const tagged = reopened.commitSnapshot(owner, { projectId: 'shared', operationId: 'full-state',
    expectedRevision: 2, payload, format: 'yjs-v1' });
  assert.equal(tagged.status, 'committed');
  assert.deepEqual(reopened.loadRoomState('shared'), payload);
  assert.deepEqual(reopened.readSnapshot(viewer, first).payload, initial.payload);
});

test('migrates an earlier history column and replaces the old insertion trigger', options, async (t) => {
  const { store, sql, close, open } = await fixture(t);
  const history = store.describeRoomCheckpoint(owner, 'shared').historyId;
  close(store);
  sql.exec(`
    DROP TRIGGER latex_project_history_after_insert;
    DROP TRIGGER latex_project_history_after_head_update;
    ALTER TABLE latex_projects DROP COLUMN history_revision;
    CREATE TRIGGER latex_project_history_after_insert
    AFTER INSERT ON latex_projects WHEN NEW.history_id IS NULL BEGIN
      UPDATE latex_projects SET history_id = 'earlier-trigger' WHERE id = NEW.id;
    END;
  `);

  const migrated = open();
  const current = migrated.describeRoomCheckpoint(owner, 'shared').historyId;
  assert.notEqual(current, history);
  assert.equal(migrated.roomHistoryIsCurrent('shared', current), true);
  sql.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run('created-after-migration', owner.accountId);
  const created = migrated.describeRoomCheckpoint(owner, 'created-after-migration').historyId;
  assert.match(created, /^[a-f0-9-]{36}$/u);
  assert.equal(migrated.roomHistoryIsCurrent('created-after-migration', created), true);
});

test('project deletion checks the physical saved head and independently written draft under its write lock', options, async t => {
  const { store, sql, open } = await fixture(t);
  const projectId = 'shared';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  doc.getText('source').insert(0, 'Review before deleting');
  const payload = Y.encodeStateAsUpdate(doc);
  const saved = store.commitSnapshot(owner, { projectId, operationId: 'original', expectedRevision: 0, payload, format: 'yjs-v1' });
  const base = { snapshotId: saved.snapshotId, headRevision: 1 };
  const preview = () => store.previewProjectDeletion(owner, projectId);
  const remove = ({ deletionToken } = {}) => store.deleteProject(owner, { projectId, operationId: 'remove', expectedRevision: 1, deletionToken });
  for (const actor of [editor, viewer]) {
    assert.throws(() => store.previewProjectDeletion(actor, projectId), { code: 'project-delete-owner-required' });
  }
  const clean = preview();
  assert.equal(clean.hasWorkingDraft, false);
  const replaceHead = sql.prepare('UPDATE latex_snapshots SET payload = ?, digest = ? WHERE id = ?');
  const altered = Buffer.from(payload);
  altered[altered.length - 2] ^= 1;
  replaceHead.run(altered, saved.digest, saved.snapshotId);
  assert.throws(preview, { code: 'snapshot-unavailable' });
  assert.throws(() => remove(clean), { code: 'snapshot-unavailable' });
  replaceHead.run(altered, createHash('sha256').update(altered).digest('hex'), saved.snapshotId);
  assert.throws(() => remove(clean), { code: 'project-delete-changed' });
  replaceHead.run(payload, saved.digest, saved.snapshotId);
  const writer = open();
  doc.getText('source').delete(0, 2);
  const first = writer.saveWorkingDraft(editor, projectId, base, undefined, () => Y.encodeStateAsUpdate(doc));
  const draft = preview();
  assert.equal(draft.hasWorkingDraft, true);
  doc.getText('source').delete(0, 1);
  const bytes = Y.encodeStateAsUpdate(doc);
  writer.saveWorkingDraft(editor, projectId, base, first, () => bytes);
  assert.throws(() => remove(), { code: 'project-delete-changed' });
  assert.throws(() => remove(clean), { code: 'project-delete-changed' });
  assert.throws(() => remove(draft), { code: 'project-delete-changed' });
  const current = preview();
  assert.notEqual(current.deletionToken, draft.deletionToken);
  sql.prepare('UPDATE latex_working_drafts SET payload = zeroblob(byte_length) WHERE project_id = ?').run(projectId);
  assert.throws(preview, { code: 'snapshot-unavailable' });
  assert.throws(() => remove(current), { code: 'snapshot-unavailable' });
  sql.prepare('UPDATE latex_working_drafts SET payload = ? WHERE project_id = ?').run(bytes, projectId);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM latex_deleted_projects').get().n, 0);
  assert.deepEqual(writer.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }).update, bytes);
  remove(current);
  remove(current);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM latex_deleted_projects').get().n, 1);
});
