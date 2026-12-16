import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { latexProjectLifecycleSchema, prepareLatexProjectLifecycle } from '../../scripts/latex-account-project-lifecycle.mjs';

const owner = 'owner';
const day = 86_400_000;
const mb = 1_000_000;
const then = Date.parse('2026-03-07T19:00:00Z');
const digest = value => createHash('sha256').update(value).digest('hex');
const head = (id, headBytes, revision = 1, contents = `${id}/${revision}`) => ({ id, headBytes, revision, logicalDigest: digest(contents) });
const inventory = (projects, unionBytes = projects.reduce((sum, project) => sum + project.headBytes, 0)) => ({
  projects, unionBytes, ledgerDigest: digest(JSON.stringify([unionBytes, projects])),
});
const states = result => Object.fromEntries(result.projects.map(entry => [entry.id, entry.state]));
const project = (result, id) => result.projects.find(entry => entry.id === id);

function begin(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function fixture(t, configured = true) {
  const directory = mkdtempSync(join(tmpdir(), 'latex-owner-quota-'));
  const path = join(directory, 'fixture.sqlite');
  const active = new Set();
  t.after(() => {
    for (const storage of active) storage.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const open = (recoveryDays = 7, ownerEnabled = id => id === owner) => {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=500;');
    if (configured) db.exec(latexProjectLifecycleSchema);
    const lifecycle = configured ? prepareLatexProjectLifecycle(db, { ownerEnabled, recoveryDays }) : undefined;
    const live = { db, lifecycle, close() { active.delete(live); db.close(); } };
    active.add(live);
    return live;
  };
  return { open, path };
}

function sync({ db, lifecycle }, data, at = then, confirmedEdit, previousUnionBytes = data.unionBytes, billingOwner = owner) {
  return begin(db, () => lifecycle.synchronize(billingOwner, data, { previousUnionBytes, confirmedEdit, at }));
}
function apply(input, data, proposal, action, operationId, at = then, billingOwner = owner) {
  const { db, lifecycle } = input;
  return begin(db, () => lifecycle.apply(billingOwner, () => data, {
    action, expectedGeneration: proposal.generation, previewToken: proposal.token, operationId, at,
  }));
}
function preview({ lifecycle }, data, action, at = then, billingOwner = owner) {
  return lifecycle.preview(billingOwner, data, action, { at });
}
function inspect({ lifecycle }, data, at = then, billingOwner = owner) {
  return lifecycle.inspect(billingOwner, data, { at });
}
const count = (db, table) => db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count;

function inspectAfterRestart(path, data, at) {
  const module = new URL('../../scripts/latex-account-project-lifecycle.mjs', import.meta.url).href;
  const read = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    import { prepareLatexProjectLifecycle } from ${JSON.stringify(module)};
    const [path, data, at] = process.argv.slice(1);
    const db = new DatabaseSync(path);
    try {
      const lifecycle = prepareLatexProjectLifecycle(db, { ownerEnabled: id => id === 'owner' });
      process.stdout.write(JSON.stringify(lifecycle.inspect('owner', JSON.parse(data), { at: Number(at) })));
    } finally { db.close(); }
  `, path, JSON.stringify(data), String(at)], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(read.status, 0, read.stderr);
  return JSON.parse(read.stdout);
}

test('schema setup is opt-in and disabled accounts perform no lifecycle writes', t => {
  const original = fixture(t, false).open();
  original.db.exec('CREATE TABLE previous_snapshots(id INTEGER PRIMARY KEY); INSERT INTO previous_snapshots VALUES (1);');
  assert.deepEqual(original.db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all('table').map(row => row.name), ['previous_snapshots']);
  const app = fixture(t).open();
  assert.deepEqual(inspect(app, null, then, 'disabled'), { kind: 'disabled' });
  assert.deepEqual(preview(app, null, null, then, 'disabled'), { kind: 'disabled' });
  assert.deepEqual(sync(app, inventory([]), then, undefined, 0, 'disabled'), { kind: 'disabled' });
  const safe = { generation: 0, token: digest('irrelevant') };
  assert.deepEqual(apply(app, inventory([]), safe, {}, 'disabled', then, 'disabled'), { kind: 'disabled' });
  for (const table of ['owners', 'projects', 'operations']) assert.equal(count(app.db, 'latex_project_lifecycle_' + table), 0);
});

test('40 + 11 follows newest logical confirmed edit, persists and does not reorder on identical content or replay', t => {
  const dbfile = fixture(t);
  const app = dbfile.open();
  const earlier = head('earlier', 40 * mb);
  const newer = head('newer', 11 * mb);
  assert.equal(sync(app, inventory([earlier]), then, { projectId: 'earlier', revision: 1 }, 0).generation, 1);
  const baseline = inventory([earlier, newer]);
  assert.equal(sync(app, baseline, then + day, { projectId: 'newer', revision: 1 }, 40 * mb).generation, 2);
  assert.deepEqual(states(inspect(app, baseline, then + day)), { earlier: 'temporary', newer: 'kept' });
  const edited = inventory([head('earlier', 40 * mb, 2), newer]);
  assert.equal(sync(app, edited, then + 2 * day, { projectId: 'earlier', revision: 2 }).generation, 3);
  const replay = sync(app, edited, then + 3 * day, { projectId: 'earlier', revision: 2 });
  assert.equal(replay.generation, 3);
  const equivalent = inventory([edited.projects[0], head('newer', 11 * mb, 2, 'newer/1')]);
  assert.equal(sync(app, equivalent, then + 4 * day, { projectId: 'newer', revision: 2 }).generation, 4);
  app.close();
  const cold = inspectAfterRestart(dbfile.path, equivalent, then + 5 * day);
  const reopened = dbfile.open();
  const result = inspect(reopened, equivalent, then + 5 * day);
  assert.deepEqual(cold, result);
  assert.deepEqual(states(result), { earlier: 'kept', newer: 'temporary' });
  assert.equal(result.unionBytes, 51 * mb);
  assert.equal(project(result, 'earlier').lastEditedOrdinal, 3);
  assert.equal(project(result, 'newer').lastEditedOrdinal, 2);
  assert.equal(project(result, 'newer').temporaryCycle.temporarySince, then + 2 * day);
  assert.deepEqual(inspect(reopened, edited, then + 5 * day), { kind: 'inventory-stale' });
});

test('a storage preview reports the current allocation after another tab prioritizes a project', t => {
  const dbfile = fixture(t);
  const firstTab = dbfile.open();
  const secondTab = dbfile.open();
  const large = head('field-study', 40 * mb);
  const small = head('calibration', 11 * mb);
  const data = inventory([large, small]);
  sync(firstTab, inventory([small]), then, { projectId: small.id, revision: 1 }, 0);
  sync(firstTab, data, then + day, { projectId: large.id, revision: 1 }, small.headBytes);
  const outdated = inspect(firstTab, data, then + day);
  assert.equal(project(outdated, small.id).state, 'temporary');

  const favorSmall = { type: 'priority', projectId: small.id, priority: 0 };
  const change = preview(secondTab, data, favorSmall, then + 2 * day);
  assert.equal(apply(secondTab, data, change, favorSmall, 'favor-calibration', then + 2 * day).kind, 'applied');

  const favorLarge = { type: 'priority', projectId: large.id, priority: 0 };
  const proposal = preview(firstTab, data, favorLarge, then + 3 * day);
  assert.equal(proposal.kind, 'preview');
  assert.equal(proposal.before.nominatedProjectId, null);
  assert.equal(project(proposal.before, large.id).state, 'temporary');
  assert.deepEqual(project(proposal.before, small.id), { id: small.id, state: 'kept', temporaryCycle: null });
  assert.deepEqual(states(proposal), states(outdated));
  assert.equal(project(proposal, small.id).temporaryCycle.expiresAt, then + 33 * day);
  assert.notEqual(project(proposal, small.id).temporaryCycle.expiresAt, project(outdated, small.id).temporaryCycle.expiresAt);
  assert.equal(project(inspect(secondTab, data, then + 3 * day), small.id).state, 'kept');

  const resetSmall = { ...favorSmall, priority: null };
  const refreshed = preview(secondTab, data, resetSmall, then + 4 * day);
  assert.equal(apply(secondTab, data, refreshed, resetSmall, 'reset-calibration', then + 4 * day).kind, 'applied');
  assert.deepEqual(apply(firstTab, data, proposal, favorLarge, 'favor-field-study', then + 4 * day + 1), { kind: 'preview-stale' });
  assert.equal(count(firstTab.db, 'latex_project_lifecycle_operations'), 2);
});

test('an established 70 MB nomination retains its owner choice after a 20 MB project and a newer 5 MB commit', t => {
  const dbfile = fixture(t);
  const app = dbfile.open();
  const first = inventory([head('large', 70 * mb), head('small', 20 * mb)]);
  sync(app, first);
  const action = { type: 'nominate', projectId: 'large' };
  const proposal = preview(app, first, action, then + day);
  assert.equal(proposal.kind, 'preview');
  assert.equal(proposal.before.nominatedProjectId, null);
  assert.equal(proposal.nominatedProjectId, 'large');
  assert.equal(project(proposal.before, 'small').state, 'kept');
  assert.equal(count(app.db, 'latex_project_lifecycle_operations'), 0);
  assert.deepEqual(apply(app, first, proposal, action, 'nominate-large', then + day + 10), { kind: 'applied', generation: 2, replayed: false });
  const later = inventory([...first.projects, head('new', 5 * mb)]);
  sync(app, later, then + 2 * day, { projectId: 'new', revision: 1 }, 90 * mb);
  app.close();
  const reopened = dbfile.open();
  const state = inspect(reopened, later, then + 3 * day);
  assert.equal(state.keptBytes, 70 * mb);
  assert.equal(state.unionBytes, 95 * mb);
  assert.equal(state.nominatedProjectId, 'large');
  assert.deepEqual(states(state), { large: 'kept', new: 'temporary', small: 'temporary' });
  assert.equal(project(state, 'small').temporaryCycle.temporarySince, then + day + 10);
  assert.deepEqual(apply(reopened, later, proposal, action, 'nominate-large', then + 3 * day), { kind: 'applied', generation: 2, replayed: true });
  assert.deepEqual(apply(reopened, later, proposal, { type: 'nominate', projectId: null }, 'nominate-large', then + 3 * day), { kind: 'operation-conflict' });
  assert.equal(count(reopened.db, 'latex_project_lifecycle_operations'), 1);
});

test('hard charge admits exactly 100 MB, denies the next byte and permits restoring retained bytes within the same charge', t => {
  const dbfile = fixture(t);
  const app = dbfile.open(9);
  const data = inventory([head('current', 50 * mb), head('retained', 30 * mb)], 100 * mb);
  assert.equal(sync(app, data, then, undefined, 99 * mb).kind, 'applied');
  const denied = inventory([...data.projects, head('excess', 1)], 100 * mb + 1);
  assert.deepEqual(sync(app, denied, then + 1, { projectId: 'excess', revision: 1 }, 100 * mb), { kind: 'quota' });
  assert.equal(count(app.db, 'latex_project_lifecycle_projects'), 2);
  const elapsed = then + 30 * day;
  assert.equal(sync(app, data, elapsed).generation, 2);
  app.close();
  const reopened = dbfile.open(3);
  const recovered = inspect(reopened, data, elapsed + day);
  assert.equal(project(recovered, 'retained').state, 'recovery');
  assert.equal(project(recovered, 'retained').temporaryCycle.recoveryUntil, elapsed + 9 * day);
  const action = { type: 'restore', projectId: 'retained', priority: 0 };
  const beforeLedgerChange = preview(reopened, data, action, elapsed + day);
  assert.deepEqual(states(beforeLedgerChange), { current: 'temporary', retained: 'kept' });
  assert.equal(project(beforeLedgerChange.before, 'retained').temporaryCycle.recoveryUntil, elapsed + 9 * day);
  reopened.close();
  const swapped = dbfile.open(3);
  const equalCharge = { ...data, ledgerDigest: digest('different retained obligations with same owner totals') };
  assert.equal(sync(swapped, equalCharge, elapsed + day + 1).generation, beforeLedgerChange.generation + 1);
  assert.deepEqual(apply(swapped, equalCharge, beforeLedgerChange, action, 'old-restore', elapsed + day + 2), { kind: 'preview-stale' });
  const proposal = preview(swapped, equalCharge, action, elapsed + day + 2);
  const applied = apply(swapped, equalCharge, proposal, action, 'restore-retained', elapsed + day + 3);
  assert.equal(applied.kind, 'applied');
  const restored = inspect(swapped, equalCharge, elapsed + day + 4);
  assert.equal(restored.unionBytes, 100 * mb);
  assert.equal(project(restored, 'retained').temporaryCycle, null);
  assert.equal(project(restored, 'current').temporaryCycle.recoveryDays, 3);
  assert.equal(project(restored, 'current').temporaryCycle.temporarySince, elapsed + day + 3);
  assert.deepEqual(apply(swapped, undefined, proposal, action, 'restore-retained', elapsed + 9 * day), { ...applied, replayed: true });
});

test('deleting the nominated manuscript clears the nomination and makes ordinary retention available again', t => {
  const app = fixture(t).open();
  const thesis = head('thesis', 70 * mb);
  const draft = head('draft', 20 * mb);
  const full = inventory([thesis, draft]);
  sync(app, full);
  const choice = { type: 'nominate', projectId: 'thesis' };
  const confirmed = preview(app, full, choice, then + day);
  assert.equal(apply(app, full, confirmed, choice, 'nominate-before-delete', then + day).kind, 'applied');
  assert.equal(project(inspect(app, full, then + day), 'draft').state, 'temporary');
  const deleted = inventory([draft], 90 * mb);
  assert.equal(sync(app, deleted, then + 2 * day).kind, 'applied');
  const result = inspect(app, deleted, then + 2 * day);
  assert.equal(result.nominatedProjectId, null);
  assert.equal(result.keptBytes, 20 * mb);
  assert.equal(result.unionBytes, 90 * mb); // Pending object release still uses the hard quota.
  assert.equal(project(result, 'draft').temporaryCycle, null);
});

test('stored phases and project generations stay monotone across clock rollback and process reopen', t => {
  const dbfile = fixture(t);
  const app = dbfile.open();
  const data = inventory([head('earlier', 40 * mb), head('later', 11 * mb)]);
  sync(app, data);
  const expiry = then + 30 * day;
  const observed = inspect(app, data, expiry);
  assert.equal(observed.requiresSynchronization, true);
  assert.equal(project(observed, 'later').state, 'recovery');
  assert.equal(app.db.prepare('SELECT state FROM latex_project_lifecycle_projects WHERE project_id=?').get('later').state, 'temporary');
  sync(app, data, expiry);
  assert.equal(inspect(app, data, expiry).requiresSynchronization, false);
  const before = project(inspect(app, data, expiry), 'later');
  assert.equal(before.state, 'recovery');
  app.close();
  const reopened = dbfile.open();
  const smaller = inventory([head('earlier', 39 * mb, 2), data.projects[1]]);
  assert.equal(sync(reopened, smaller, expiry - 1, { projectId: 'earlier', revision: 2 }, data.unionBytes).kind, 'applied');
  const retained = project(inspect(reopened, smaller, expiry - 1), 'later');
  assert.deepEqual(retained, before);
  const cut = expiry + 7 * day;
  sync(reopened, smaller, cut);
  const purge = project(inspect(reopened, smaller, cut - 1), 'later');
  assert.equal(purge.state, 'purge-due');
  assert.equal(purge.generation, before.generation + 1);
  const action = { type: 'restore', projectId: 'later', priority: 0 };
  assert.deepEqual(preview(reopened, smaller, action, cut - 1), { kind: 'refused', reason: 'restore-unavailable' });
  assert.equal(count(reopened.db, 'latex_project_lifecycle_projects'), 2);
});

test('an expired restore confirmation holds the recovery draft after restart and a clock correction', t => {
  const dbfile = fixture(t);
  const app = dbfile.open();
  const data = inventory([head('current', 40 * mb), head('draft', 11 * mb, 2)], 100 * mb);
  sync(app, data);
  const cutoff = then + 37 * day;
  sync(app, data, cutoff - 1);

  const action = { type: 'restore', projectId: 'draft', priority: 0 };
  const operation = 'restore-at-cutoff';
  const proposal = preview(app, data, action, cutoff - 1);
  assert.equal(proposal.kind, 'preview');
  assert.equal(project(proposal.before, 'draft').state, 'recovery');
  assert.equal(project(proposal, 'draft').state, 'kept');

  const row = (storage, projectId) => storage.db.prepare('SELECT * FROM latex_project_lifecycle_projects WHERE owner_id=? AND project_id=?')
    .get(owner, projectId);
  const originalDraft = row(app, 'draft');
  const originalCurrent = row(app, 'current');
  assert.deepEqual(apply(app, data, proposal, action, operation, cutoff), { kind: 'preview-stale' });
  app.close();

  const reopened = dbfile.open();
  assert.deepEqual(apply(reopened, data, proposal, action, operation, cutoff - 1), { kind: 'preview-stale' });
  assert.deepEqual(apply(reopened, data, proposal, action, operation, cutoff), { kind: 'preview-stale' });
  assert.deepEqual({ ...row(reopened, 'draft') }, { ...originalDraft, state: 'purge-due', generation: originalDraft.generation + 1 });
  assert.deepEqual(row(reopened, 'current'), originalCurrent);
  assert.equal(count(reopened.db, 'latex_project_lifecycle_operations'), 0);
  reopened.close();

  const cold = inspectAfterRestart(dbfile.path, data, cutoff - 1);
  assert.equal(cold.unionBytes, 100 * mb);
  assert.equal(cold.generation, proposal.generation + 1);
  assert.deepEqual(states(cold), { current: 'kept', draft: 'purge-due' });
});

test('two SQLite connections reject overtaken confirmations, changed ledger usage and elapsed previews', t => {
  const dbfile = fixture(t);
  const first = dbfile.open();
  const second = dbfile.open();
  const data = inventory([head('alpha', 40 * mb), head('beta', 11 * mb)]);
  sync(first, data);
  const firstAction = { type: 'priority', projectId: 'beta', priority: 0 };
  const secondAction = { type: 'priority', projectId: 'alpha', priority: 0 };
  const openA = preview(first, data, firstAction, then + day);
  const openB = preview(second, data, secondAction, then + day);
  assert.equal(openA.generation, openB.generation);
  second.db.exec('PRAGMA busy_timeout=1');
  begin(first.db, () => {
    assert.throws(() => second.db.exec('BEGIN IMMEDIATE'), error => error.errcode === 5);
    const won = first.lifecycle.apply(owner, () => data, { action: firstAction, expectedGeneration: openA.generation,
      previewToken: openA.token, operationId: 'first-click', at: then + day + 10 });
    assert.equal(won.kind, 'applied');
  });
  assert.deepEqual(apply(second, data, openB, secondAction, 'outdated-click', then + day + 10), { kind: 'preview-stale' });
  const newer = preview(second, data, secondAction, then + day + 100);
  assert.deepEqual(apply(second, { ...data, unionBytes: data.unionBytes + 1 }, newer, secondAction, 'movement', then + day + 100), { kind: 'preview-stale' });
  const rememberedLedger = { ...data, ledgerDigest: digest('reservation-a') };
  const ledgerChange = preview(second, rememberedLedger, secondAction, then + day + 100);
  assert.deepEqual(apply(second, { ...data, ledgerDigest: digest('replacement-with-same-charge') },
    ledgerChange, secondAction, 'ledger-replaced', then + day + 100), { kind: 'preview-stale' });
  const reconfigured = dbfile.open(3);
  assert.deepEqual(apply(reconfigured, data, newer, secondAction, 'reconfigured', then + day + 100), { kind: 'preview-stale' });
  const alphaCycle = project(inspect(second, data, then + day + 100), 'alpha').temporaryCycle;
  const near = preview(second, data, secondAction, alphaCycle.expiresAt - 1);
  assert.deepEqual(apply(first, data, near, secondAction, 'expired-click', alphaCycle.expiresAt), { kind: 'preview-stale' });
  assert.equal(count(first.db, 'latex_project_lifecycle_operations'), 1);
});

test('account data and lifecycle receipts roll back together with a caller failure', t => {
  const app = fixture(t).open();
  app.db.exec('CREATE TABLE fixture_manuscript(revision INTEGER PRIMARY KEY)');
  const data = inventory([head('alpha', 51 * mb)]);
  assert.throws(() => begin(app.db, () => {
    app.db.exec('INSERT INTO fixture_manuscript VALUES (1)');
    assert.equal(app.lifecycle.synchronize(owner, data, { previousUnionBytes: 0, confirmedEdit: { projectId: 'alpha', revision: 1 }, at: then }).kind, 'applied');
    throw new Error('fixture aborted write');
  }), /aborted write/u);
  assert.equal(count(app.db, 'fixture_manuscript'), 0);
  assert.equal(count(app.db, 'latex_project_lifecycle_owners'), 0);
  assert.equal(count(app.db, 'latex_project_lifecycle_projects'), 0);
  sync(app, data);
  const action = { type: 'nominate', projectId: 'alpha' };
  const proposal = preview(app, data, action);
  assert.throws(() => begin(app.db, () => {
    assert.equal(app.lifecycle.apply(owner, () => data, { action, operationId: 'rollback-choice', expectedGeneration: proposal.generation, previewToken: proposal.token, at: then }).kind, 'applied');
    throw new Error('fixture aborted decision');
  }), /aborted decision/u);
  assert.equal(count(app.db, 'latex_project_lifecycle_operations'), 0);
  assert.equal(inspect(app, data).nominatedProjectId, null);
  assert.equal(apply(app, data, proposal, action, 'rollback-choice').replayed, false);
  assert.throws(() => app.lifecycle.synchronize(owner, data, { previousUnionBytes: 0, at: then }), /caller-owned/u);
  assert.throws(() => inspect(app, { ...data, unionBytes: data.unionBytes - 1 }), /union must cover/u);
  assert.throws(() => inspect(app, { ...data, ledgerDigest: undefined }), /verified owner quota inventory/u);
});
