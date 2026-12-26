import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { latexMcpCreateCommentScope, latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope,
  latexMcpReadCommentsScope, latexMcpReplyScope } from '../../scripts/latex-account-mcp-authorization.mjs';
import {
  latexMcpPersonalSchema, maxPersonalMcpProjects, maxPersonalMcpTokens, prepareLatexMcpPersonalTokens,
} from '../../scripts/latex-account-mcp-personal.mjs';

const resource = 'https://api.example.test/mcp';
const owner = { accountId: 'owner' };
const secondOwner = { accountId: 'other' };
const initialTime = 1_800_000_000_000;
const dayMs = 24 * 60 * 60_000;
const input = { name: ' Manuscript reader ', projectIds: ['manuscript', 'appendix'], permissions: ['review', 'source'], days: 7 };

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'fellow-personal-mcp-'));
  const filename = join(directory, 'account.sqlite');
  const connections = [];
  let currentTime = initialTime;

  function open(audience = resource) {
    const db = new DatabaseSync(filename);
    connections.push(db);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS latex_projects (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS latex_project_members (
        project_id TEXT NOT NULL REFERENCES latex_projects(id), account_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')), PRIMARY KEY (project_id, account_id)
      );
    `);
    db.exec(latexMcpPersonalSchema);
    const canAccess = db.prepare(`SELECT CASE WHEN p.owner_id = $account THEN 'owner' ELSE m.role END AS role FROM latex_projects AS p
      LEFT JOIN latex_project_members AS m ON m.project_id = p.id AND m.account_id = $account
      WHERE p.id = $project AND (p.owner_id = $account OR m.role IN ('editor', 'viewer'))`);
    const tokens = prepareLatexMcpPersonalTokens(db, {
      resource: audience,
      now: () => currentTime,
      memberAccess(accountId, projectId) {
        assert.equal(db.isTransaction, true);
        const project = canAccess.get({ $account: accountId, $project: projectId });
        if (!project) {
          throw Object.assign(new Error('Access denied'), { code: 'access-denied' });
        }
        return project;
      },
      transaction(mode, action) {
        db.exec(mode);
        try {
          const result = action();
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    });
    return { db, tokens };
  }

  const primary = open();
  primary.db.exec("INSERT INTO latex_projects VALUES ('manuscript', 'owner'), ('appendix', 'owner'), ('private', 'other');");
  t.after(async () => {
    for (const db of connections) if (db.isOpen) db.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { ...primary, open, filename, advance: milliseconds => { currentTime += milliseconds; } };
}

test('admits fixed small bodies under the live account without materializing tool permissions', async t => {
  const { db, tokens, open, advance } = await fixture(t);
  const selected = tokens.create(owner, input);
  const all = tokens.create(owner, { ...input, projectIds: [], allProjects: true });
  const otherResource = open('https://other.example.test/mcp').tokens;
  function check(token, expected, service = tokens) {
    const admission = service.smallBodyAccount(token);
    assert.deepEqual(admission && { ...admission }, expected);
    assert.equal(service.authenticate(token)?.accountId, expected?.accountId);
  }
  check('invalid', null);
  check(selected.token, null, otherResource);
  check(selected.token, owner);
  db.exec("UPDATE latex_projects SET owner_id = 'other' WHERE id = 'appendix'");
  // The transfer trigger removes only the former owner's selection.
  check(selected.token, owner);
  assert.deepEqual(tokens.authenticate(selected.token).projectIds, ['manuscript']);
  // Even a stale selection alongside a valid one must fail closed.
  db.prepare("INSERT INTO latex_mcp_personal_token_projects VALUES (?, 'appendix')").run(selected.id);
  check(selected.token, null);
  check(all.token, owner);
  db.exec("INSERT INTO latex_project_members VALUES ('appendix', 'owner', 'viewer')");
  check(selected.token, owner);
  db.exec("DELETE FROM latex_project_members WHERE project_id = 'appendix'");
  check(selected.token, owner);
  db.prepare('DELETE FROM latex_mcp_personal_token_projects WHERE token_id = ?').run(selected.id);
  check(selected.token, null);
  assert.ok(tokens.revoke(owner, all.id));
  check(all.token, null);
  const short = tokens.create(owner, { ...input, projectIds: ['manuscript'] });
  advance(input.days * dayMs - 1);
  check(short.token, owner);
  advance(1);
  check(short.token, null);
});

test('returns the personal secret once and binds the persisted digest to its exact HTTPS MCP resource', async t => {
  const { db, tokens, open, filename } = await fixture(t);
  const minted = tokens.create(owner, input);
  const { token, ...publicRecord } = minted;
  assert.match(token, /^fe_pat_[A-Za-z0-9_-]{43}$/u);
  assert.equal(Buffer.from(token.slice(7), 'base64url').length, 32);
  assert.deepEqual(publicRecord, {
    id: minted.id, name: 'Manuscript reader', projectIds: ['appendix', 'manuscript'], permissions: ['source', 'review'],
    expiresAt: new Date(initialTime + 7 * dayMs).toISOString(),
  });
  assert.deepEqual(tokens.list(owner), [publicRecord]);
  assert.deepEqual(tokens.list(secondOwner), []);
  assert.equal(tokens.revoke(secondOwner, minted.id), false);

  const stored = db.prepare('SELECT * FROM latex_mcp_personal_tokens WHERE id = ?').get(minted.id);
  assert.equal(stored.resource, resource);
  assert.match(stored.digest, /^[A-Za-z0-9_-]{43}$/u);
  assert.ok(!Object.values(stored).includes(token));
  db.close();
  assert.equal((await readFile(filename)).includes(Buffer.from(token)), false);

  const reopened = open();
  assert.deepEqual(reopened.tokens.list(owner), [publicRecord]);
  assert.deepEqual(reopened.tokens.authenticate(token), {
    accountId: owner.accountId, projectIds: ['appendix', 'manuscript'], permissions: ['source', 'review'],
  });
  const different = open('https://other.example.test/mcp').tokens;
  assert.equal(different.authenticate(token), null);
  assert.equal(different.revoke(owner, minted.id), false);
  for (const invalid of ['x', token.slice(7), 'fe_task_' + token.slice(7), 'fe_project_' + token.slice(7)]) {
    assert.equal(reopened.tokens.authenticate(invalid), null);
  }
  assert.equal(reopened.tokens.revoke(owner, minted.id), true);
  assert.equal(reopened.tokens.revoke(owner, minted.id), false);
  assert.equal(reopened.tokens.authenticate(token), null);
  assert.equal(reopened.db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_token_projects').get().total, 0);
});

test('validates the complete requested owner scope and accepts source and review independently', async t => {
  const { db, tokens } = await fixture(t);
  const source = tokens.create(owner, { ...input, permissions: ['source'] });
  const review = tokens.create(owner, { ...input, permissions: ['review'], days: 90 });
  assert.deepEqual(tokens.authenticate(source.token).permissions, ['source']);
  assert.deepEqual(tokens.authenticate(review.token).permissions, ['review']);
  assert.equal(review.expiresAt, new Date(initialTime + 90 * dayMs).toISOString());
  assert.notEqual(source.token, review.token);
  assert.throws(() => tokens.create(owner, { ...input, projectIds: ['appendix', 'private'] }), { code: 'access-denied' });
  assert.throws(() => tokens.create({ ...owner, projectId: 'appendix' }, input), { code: 'sign-in-required' });
  assert.throws(() => tokens.list(null), { code: 'sign-in-required' });
  assert.throws(() => tokens.revoke(undefined, source.id), { code: 'sign-in-required' });

  for (const invalid of [
    { name: '' }, { name: 'first\nsecond' }, { name: 'A\u202eB' }, { name: '\ud800' }, { days: '7' }, { days: 1 },
    { projectIds: [] }, { projectIds: ['appendix', 'appendix'] }, { projectIds: ['appendix/child'] },
    { projectIds: Array.from({ length: maxPersonalMcpProjects + 1 }, (_, i) => 'p' + i) },
    { allProjects: 'true' }, { allProjects: false, projectIds: [] },
    { allProjects: true }, { allProjects: true, projectIds: null },
    { permissions: [] }, { permissions: ['source', 'source'] }, { permissions: ['edit'] },
    { permissions: ['propose'] }, { hidden: true },
  ]) {
    assert.throws(() => tokens.create(owner, { ...input, ...invalid }), { code: 'mcp-personal-input' });
  }
  assert.equal(tokens.list(owner).length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_token_projects').get().total, 4);
});

test('keeps shared evidence an explicit review permission across restart and revocation', async t => {
  const { tokens, open } = await fixture(t);
  const old = tokens.create(owner, { ...input, permissions: ['review', 'propose'] });
  const scope = { ...input, permissions: ['evidence', 'review'] };
  assert.throws(() => tokens.create(owner, { ...scope, permissions: ['evidence', 'source'] }), { code: 'mcp-personal-input' });
  assert.throws(() => tokens.create(owner, { ...scope, permissions: ['evidence'] }), { code: 'mcp-personal-input' });
  const approved = tokens.create(owner, scope);
  assert.deepEqual(approved.permissions, ['review', 'evidence']);
  assert.deepEqual(tokens.authenticate(old.token).permissions, ['review', 'propose']);
  const reopened = open();
  assert.deepEqual(reopened.tokens.authenticate(approved.token).permissions, ['review', 'evidence']);
  const listed = reopened.tokens.list(owner).find(({ id }) => id === approved.id);
  assert.deepEqual(listed.permissions, ['review', 'evidence']);
  assert.equal(Object.hasOwn(listed, 'token'), false);
  assert.equal(reopened.tokens.revoke(owner, approved.id), true);
  assert.equal(reopened.tokens.authenticate(approved.token), null);
  assert.equal(reopened.db.prepare('SELECT count(*) AS total FROM latex_mcp_personal_evidence_permissions').get().total, 0);
  assert.deepEqual(reopened.tokens.authenticate(old.token).permissions, ['review', 'propose']);
});

test('reads live workspace permissions with each personal grant and keeps project selection separate', async t => {
  const { db, tokens, open } = await fixture(t);
  const all = tokens.create(owner, { ...input, projectIds: [], allProjects: true,
    permissions: ['source', latexMcpProjectWriteScope, latexMcpProjectCreateScope] });
  const selected = tokens.create(owner, { ...input, permissions: ['source', latexMcpHistoryScope, latexMcpProjectWriteScope] });
  const other = open();
  const reads = ['get', 'all'].map(method => t.mock.method(StatementSync.prototype, method));
  function check(token, expected, count) {
    for (const read of reads) read.mock.resetCalls();
    assert.deepEqual(tokens.authenticate(token), expected);
    assert.equal(reads.reduce((total, read) => total + read.mock.callCount(), 0), count);
  }
  const full = { ...owner, allProjects: true, projectIds: [], permissions: ['source', latexMcpProjectCreateScope, latexMcpProjectWriteScope] };
  const ids = ['appendix', 'manuscript'];
  const limited = { ...owner, projectIds: ids, historyProjectIds: ids, permissions: ['source', latexMcpHistoryScope, latexMcpProjectWriteScope] };
  check(all.token, full, 1);
  check(selected.token, limited, 2);
  other.db.prepare('DELETE FROM latex_mcp_personal_workspace_permissions WHERE token_id = ? AND permission = ?')
    .run(all.id, latexMcpProjectWriteScope);
  check(all.token, { ...full, permissions: ['source', latexMcpProjectCreateScope] }, 1);
  check(selected.token, limited, 2);
  const listed = tokens.list(owner);
  assert.deepEqual(listed.find(record => record.id === all.id).permissions, ['source', latexMcpProjectCreateScope]);
  assert.deepEqual(listed.find(record => record.id === selected.id).permissions, limited.permissions);
  assert.ok(other.tokens.revoke(owner, selected.id));
  check(selected.token, null, 1);
  assert.equal(db.isTransaction, false);
});

test('issues independent personal project creation and file-write permissions and keeps old tokens read-only', async t => {
  const { tokens, open } = await fixture(t);
  const projectCreate = latexMcpProjectCreateScope;
  const projectWrite = latexMcpProjectWriteScope;
  const readOnly = tokens.create(owner, input);
  assert.throws(() => tokens.create(owner, { ...input, permissions: ['source', projectCreate] }), { code: 'mcp-personal-input' });
  assert.throws(() => tokens.create(owner, { ...input, permissions: ['review', projectWrite] }), { code: 'mcp-personal-input' });
  const createOnly = tokens.create(owner, { ...input, allProjects: true, projectIds: [], permissions: ['source', projectCreate] });
  const writer = tokens.create(owner, { ...input, permissions: ['source', projectWrite] });
  const reopened = open();
  const permission = (token, scope) => reopened.tokens.authenticate(token, authorization => {
    assert.equal(reopened.db.isTransaction, true);
    return authorization.permissions;
  }, scope);
  assert.equal(permission(readOnly.token, projectCreate), null);
  assert.equal(permission(readOnly.token, projectWrite), null);
  assert.equal(permission(createOnly.token, projectWrite), null);
  assert.equal(permission(writer.token, projectCreate), null);
  assert.deepEqual(permission(createOnly.token, projectCreate), ['source', projectCreate]);
  assert.deepEqual(permission(writer.token, projectWrite), ['source', projectWrite]);
  assert.equal(reopened.tokens.revoke(owner, writer.id), true);
  assert.equal(permission(writer.token, projectWrite), null);
  assert.deepEqual(permission(createOnly.token, projectCreate), ['source', projectCreate]);
  assert.deepEqual(reopened.tokens.list(owner).map(({ permissions }) => permissions).sort(), [['source', projectCreate], ['source', 'review']]);
});

test('requires explicit personal review reply permission after restart', async t => {
  const { tokens, open } = await fixture(t);
  const reader = tokens.create(owner, { ...input, permissions: ['review', 'propose'] });
  assert.throws(() => tokens.create(owner, { ...input, permissions: ['source', latexMcpReplyScope] }), { code: 'mcp-personal-input' });
  const replier = tokens.create(owner, { ...input, permissions: ['review', latexMcpReplyScope] });
  const reopened = open();
  const use = scope => scope.permissions;
  assert.equal(reopened.tokens.authenticate(reader.token, use, latexMcpReplyScope), null);
  assert.deepEqual(reopened.tokens.authenticate(replier.token, use, latexMcpReplyScope), ['review', latexMcpReplyScope]);
  assert.ok(reopened.tokens.revoke(owner, replier.id));
  assert.equal(reopened.tokens.authenticate(replier.token, use, latexMcpReplyScope), null);
  assert.deepEqual(reopened.tokens.authenticate(reader.token).permissions, ['review', 'propose']);
});

test('grants standalone comment creation explicitly and checks it inside the current writer transaction', async t => {
  const { db, tokens, open } = await fixture(t);
  const comment = latexMcpCreateCommentScope;
  const permissions = ['source', 'review', comment];
  for (const missing of [['source', comment], ['review', comment], [comment]]) {
    assert.throws(() => tokens.create(owner, { ...input, permissions: missing }), { code: 'mcp-personal-input' });
  }
  const ordinary = tokens.create(owner, input);
  const review = tokens.create(owner, { ...input, permissions: ['source', 'review', latexMcpReadCommentsScope, latexMcpReplyScope] });
  const selected = tokens.create(owner, { ...input, permissions: [comment, 'review', 'source'] });
  assert.deepEqual(selected.permissions, permissions);
  assert.equal(db.prepare('SELECT count(*) AS count FROM latex_mcp_personal_comment_create_permissions').get().count, 1);
  db.close();

  const reopened = open();
  const concurrent = open().db;
  concurrent.exec('PRAGMA busy_timeout = 0;');
  const unavailable = () => assert.fail('The unauthorized callback must stay closed.');
  assert.equal(reopened.tokens.authenticate(ordinary.token, unavailable, comment), null);
  assert.equal(reopened.tokens.authenticate(review.token, unavailable, comment), null);
  assert.equal(reopened.tokens.authenticate(selected.token, unavailable, latexMcpReplyScope), null);
  const writer = reopened.tokens.authenticate(selected.token, scope => {
    assert.equal(reopened.db.isTransaction, true);
    assert.throws(() => concurrent.exec('BEGIN IMMEDIATE'), /locked/u);
    assert.equal(scope.grantId, selected.id);
    return scope;
  }, comment);
  assert.deepEqual(writer, { accountId: owner.accountId, projectIds: ['appendix', 'manuscript'], permissions });
  const { token: discarded, ...listed } = selected;
  assert.deepEqual(reopened.tokens.list(owner).find(({ id }) => id === selected.id), listed);
  assert.deepEqual(reopened.tokens.authenticate(ordinary.token), {
    accountId: owner.accountId, projectIds: ['appendix', 'manuscript'], permissions: ['source', 'review'],
  });
  reopened.db.prepare('UPDATE latex_mcp_personal_tokens SET allow_review = 0 WHERE id = ?').run(selected.id);
  assert.equal(reopened.tokens.authenticate(selected.token, unavailable, comment), null);
  assert.deepEqual(reopened.tokens.authenticate(selected.token).permissions, ['source']);
  assert.equal(reopened.tokens.revoke(secondOwner, selected.id), false);
  assert.equal(reopened.tokens.revoke(owner, selected.id), true);
  assert.equal(reopened.tokens.authenticate(selected.token, unavailable, comment), null);
  assert.equal(reopened.db.prepare('SELECT count(*) AS count FROM latex_mcp_personal_comment_create_permissions').get().count, 0);
});

test('retains only existing project scope for standalone comment consent', async t => {
  const { db, tokens } = await fixture(t);
  const permissions = ['source', 'review', latexMcpCreateCommentScope];
  db.exec("INSERT INTO latex_project_members VALUES ('manuscript', 'other', 'viewer');");
  const selected = tokens.create(secondOwner, { ...input, projectIds: ['manuscript'], permissions });
  const all = tokens.create(secondOwner, { name: input.name, allProjects: true, permissions, days: input.days });
  assert.deepEqual(tokens.authenticate(selected.token), { accountId: secondOwner.accountId, projectIds: ['manuscript'], permissions });
  assert.deepEqual(tokens.authenticate(all.token), { accountId: secondOwner.accountId, allProjects: true, projectIds: [], permissions });
  db.exec("DELETE FROM latex_project_members WHERE project_id = 'manuscript' AND account_id = 'other';");
  assert.equal(tokens.authenticate(selected.token, undefined, latexMcpCreateCommentScope), null);
  assert.deepEqual(db.prepare('SELECT token_id FROM latex_mcp_personal_comment_create_permissions').all().map(row => row.token_id), [all.id]);
  assert.deepEqual(tokens.authenticate(all.token, scope => scope.permissions, latexMcpCreateCommentScope), permissions);
});

test('limits optional personal working-draft consent to explicitly selected editable projects', async t => {
  const { db, tokens, open } = await fixture(t);
  db.exec("INSERT INTO latex_project_members VALUES ('manuscript', 'other', 'viewer')");
  const scope = { ...input, projectIds: ['manuscript'], permissions: ['source', 'working-draft'] };
  const savedOnly = tokens.create(owner, { ...scope, permissions: ['source'] });
  assert.throws(() => tokens.create(owner, { ...scope, projectIds: [], allProjects: true }), { code: 'mcp-personal-input' });
  assert.throws(() => tokens.create(secondOwner, scope), { code: 'access-denied' });
  db.exec("UPDATE latex_project_members SET role = 'editor' WHERE project_id = 'manuscript' AND account_id = 'other'");
  const approved = tokens.create(secondOwner, scope);
  assert.deepEqual(approved.permissions, ['source', 'working-draft']);
  const reopened = open();
  assert.deepEqual(reopened.tokens.authenticate(savedOnly.token).permissions, ['source']);
  assert.deepEqual(reopened.tokens.authenticate(approved.token), { accountId: 'other', projectIds: ['manuscript'],
    permissions: ['source', 'working-draft'] });
  db.exec("DELETE FROM latex_project_members WHERE project_id = 'manuscript' AND account_id = 'other'");
  assert.equal(reopened.tokens.authenticate(approved.token), null);
  assert.equal(db.prepare('SELECT count(*) AS total FROM latex_mcp_personal_working_draft_permissions').get().total, 0);
});

test('checks the current scope in the same read transaction and permanently removes transferred or deleted projects', async t => {
  const { db, tokens, open } = await fixture(t);
  const writer = open().db;
  const minted = tokens.create(owner, input);
  const access = tokens.authenticate(minted.token, scope => {
    assert.equal(db.isTransaction, true);
    writer.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?').run(secondOwner.accountId, 'appendix');
    assert.equal(db.prepare('SELECT owner_id FROM latex_projects WHERE id = ?').get('appendix').owner_id, owner.accountId);
    return scope;
  });
  assert.deepEqual(access.projectIds, ['appendix', 'manuscript']);
  assert.deepEqual(tokens.authenticate(minted.token).projectIds, ['manuscript']);
  writer.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?').run(owner.accountId, 'appendix');
  assert.deepEqual(tokens.list(owner)[0].projectIds, ['manuscript']);
  assert.deepEqual(tokens.authenticate(minted.token).projectIds, ['manuscript']);
  assert.throws(() => tokens.authenticate(minted.token, async value => value), /synchronous/u);
  assert.equal(db.isTransaction, false);

  writer.prepare('DELETE FROM latex_projects WHERE id = ?').run('manuscript');
  assert.equal(tokens.authenticate(minted.token), null);
  assert.deepEqual(tokens.list(owner), []);
  const explicit = tokens.create(owner, { ...input, projectIds: ['appendix'] });
  assert.equal(tokens.forgetProject('appendix'), 1);
  assert.equal(tokens.forgetProject('appendix'), 0);
  assert.equal(tokens.authenticate(explicit.token), null);
});

test('enforces per-account active limits and expires tokens exactly at the deadline', async t => {
  const { db, tokens, advance } = await fixture(t);
  const active = Array.from({ length: maxPersonalMcpTokens }, () => tokens.create(owner, input));
  assert.throws(() => tokens.create(owner, input), { code: 'mcp-personal-limit' });
  const other = tokens.create(secondOwner, { ...input, projectIds: ['private'], days: 30 });
  assert.equal(other.expiresAt, new Date(initialTime + 30 * dayMs).toISOString());
  advance(7 * dayMs - 1);
  assert.ok(tokens.authenticate(active[0].token));
  advance(1);
  assert.equal(tokens.authenticate(active[0].token), null);
  assert.deepEqual(tokens.list(owner), []);
  const replacement = tokens.create(owner, input);
  assert.ok(tokens.authenticate(replacement.token));
  assert.ok(tokens.authenticate(other.token));
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_tokens').get().total, 2);
});

test('keeps admin-issued discovery tokens revocable after expiry cleanup without granting project access', async t => {
  const { db, tokens, open, advance } = await fixture(t);
  const form = { name: 'Tool discovery', allProjects: true, permissions: ['source'], days: 7 };
  assert.throws(() => tokens.create(owner, { ...form, discoveryOnly: true }), { code: 'mcp-personal-input' });
  const { id, name, token } = tokens.create(owner, form);
  db.prepare('DELETE FROM latex_mcp_personal_all_projects WHERE token_id = ?').run(id);
  db.prepare('INSERT INTO latex_mcp_personal_discovery (token_id) VALUES (?)').run(id);
  const scope = { discoveryOnly: true, projectIds: [], permissions: [] };
  const listed = { id, name, ...scope, expiresAt: null };
  const admission = { ...owner, ...scope, expiresAt: null, catalogPermissions: ['source'] };
  assert.deepEqual(tokens.list(owner), [listed]);
  assert.deepEqual(tokens.list(secondOwner), []);
  assert.equal(tokens.revoke(secondOwner, id), false);
  assert.deepEqual(tokens.authenticate(token), admission);
  const unavailable = () => assert.fail('Discovery must never authorize a project operation.');
  assert.equal(tokens.authenticate(token, unavailable), null);
  for (const mutation of [true, latexMcpProjectCreateScope, latexMcpProjectWriteScope]) {
    assert.equal(tokens.authenticate(token, unavailable, mutation), null);
  }

  const ordinary = tokens.create(owner, { ...form, name: 'Manuscript reader' });
  const apps = tokens.authenticate(ordinary.token, () => tokens.projectAppsFor(owner.accountId, 'manuscript', initialTime));
  assert.deepEqual(apps.map(app => app.grantId), [ordinary.id]);
  advance(form.days * dayMs);
  assert.equal(tokens.authenticate(ordinary.token), null);
  assert.equal(tokens.smallBodyAccount(ordinary.token), null);
  assert.deepEqual(tokens.list(owner), [listed]);
  advance(365 * dayMs);
  const reopened = open().tokens;
  reopened.create(owner, input);
  assert.equal(db.prepare('SELECT id FROM latex_mcp_personal_tokens WHERE id = ?').get(ordinary.id), undefined);
  assert.deepEqual(reopened.list(owner).find(record => record.id === id), listed);
  assert.deepEqual({ ...reopened.smallBodyAccount(token) }, owner);
  assert.deepEqual(reopened.authenticate(token), admission);
  const otherResource = open('https://other.example.test/mcp').tokens;
  assert.equal(otherResource.authenticate(token), null);
  assert.equal(otherResource.smallBodyAccount(token), null);
  assert.equal(reopened.revoke(owner, id), true);
  assert.equal(tokens.authenticate(token), null);
  assert.equal(tokens.smallBodyAccount(token), null);
  assert.equal(db.prepare('SELECT count(*) AS total FROM latex_mcp_personal_discovery').get().total, 0);
});

test('rejects personal tokens with conflicting or missing discovery and project scopes', async t => {
  const { db, tokens } = await fixture(t);
  const { id, token } = tokens.create(owner, { name: 'Tool discovery', allProjects: true, permissions: ['source'], days: 7 });
  const selected = tokens.create(owner, input);
  const markDiscovery = db.prepare('INSERT INTO latex_mcp_personal_discovery (token_id) VALUES (?)');
  markDiscovery.run(id);
  markDiscovery.run(selected.id);
  for (const conflicting of [token, selected.token]) {
    assert.equal(tokens.authenticate(conflicting), null);
    assert.equal(tokens.smallBodyAccount(conflicting), null);
  }
  db.prepare('DELETE FROM latex_mcp_personal_all_projects WHERE token_id = ?').run(id);
  db.prepare('DELETE FROM latex_mcp_personal_discovery WHERE token_id = ?').run(id);
  assert.equal(tokens.authenticate(token), null);
  assert.equal(tokens.smallBodyAccount(token), null);
});

test('rejects a repeated browser operation after reconnect or revocation, without recovering its raw secret', async t => {
  const { db, tokens, open, advance } = await fixture(t);
  const operationId = 'f'.repeat(43);
  const form = { ...input, operationId };
  const first = tokens.create(owner, form);
  const subsequent = open().tokens;
  assert.throws(() => subsequent.create(owner, { ...form, name: 'Second click' }), { code: 'mcp-personal-already-created' });
  assert.equal(tokens.list(owner).length, 1);
  assert.equal(tokens.revoke(owner, first.id), true);
  assert.throws(() => subsequent.create(owner, form), { code: 'mcp-personal-already-created' });
  assert.deepEqual(tokens.list(owner), []);
  assert.equal(tokens.authenticate(first.token), null);
  const saved = db.prepare('SELECT digest, expires_ms FROM latex_mcp_personal_operations').get();
  assert.match(saved.digest, /^[A-Za-z0-9_-]{43}$/u);
  assert.notEqual(saved.digest, operationId);
  assert.equal(saved.expires_ms, initialTime + dayMs);

  assert.ok(subsequent.create(secondOwner, { ...form, projectIds: ['private'] }).token);
  assert.ok(open('https://other.example.test/mcp').tokens.create(owner, form).token);
  assert.throws(() => tokens.create(owner, { ...input, operationId: 'short' }), { code: 'mcp-personal-input' });
  const retriedAfterDenial = { ...input, operationId: 'g'.repeat(43) };
  assert.throws(() => tokens.create(owner, { ...retriedAfterDenial, projectIds: ['private'] }), { code: 'access-denied' });
  assert.ok(tokens.create(owner, retriedAfterDenial).token);
  advance(dayMs - 1);
  assert.throws(() => tokens.create(owner, form), { code: 'mcp-personal-already-created' });
  advance(1);
  assert.ok(tokens.create(owner, form).token);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_operations').get().total, 1);
});

test('bounds browser operation records even when the owner immediately revokes each credential', async t => {
  const { db, tokens, advance } = await fixture(t);
  const form = { ...input, projectIds: ['manuscript'], permissions: ['source'] };
  for (let index = 0; index < 100; index++) {
    const operationId = index.toString(36).padStart(43, '0');
    const minted = tokens.create(owner, { ...form, operationId });
    assert.equal(tokens.revoke(owner, minted.id), true);
  }
  const next = { ...form, operationId: 'z'.repeat(43) };
  assert.throws(() => tokens.create(owner, next), { code: 'mcp-personal-operation-limit' });
  assert.deepEqual(tokens.list(owner), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_operations').get().total, 100);
  advance(dayMs);
  assert.ok(tokens.create(owner, next).token);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_operations').get().total, 1);
});

test('supports explicit all-project tokens for future owned projects without storing project rows', async t => {
  const previous = await fixture(t);
  const selected = previous.tokens.create(owner, { ...input, allProjects: false });
  previous.db.exec('DROP TABLE latex_mcp_personal_all_projects;');
  const { db, tokens } = previous.open();
  assert.deepEqual(tokens.authenticate(selected.token), {
    accountId: owner.accountId, projectIds: ['appendix', 'manuscript'], permissions: ['source', 'review'],
  });

  const futureOwner = { accountId: 'future-owner' };
  const minted = tokens.create(futureOwner, { name: 'Future manuscripts', permissions: ['source'], days: 30, allProjects: true });
  const { token, ...record } = minted;
  assert.deepEqual(record, {
    id: minted.id, name: 'Future manuscripts', allProjects: true, projectIds: [],
    permissions: ['source'], expiresAt: new Date(initialTime + 30 * dayMs).toISOString(),
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_token_projects WHERE token_id = ?').get(minted.id).total, 0);
  assert.deepEqual(tokens.list(futureOwner), [record]);
  assert.deepEqual(tokens.authenticate(token), {
    accountId: futureOwner.accountId, allProjects: true, projectIds: [], permissions: ['source'],
  });

  const visibleProjects = () => tokens.authenticate(token, scope => {
    assert.equal(scope.allProjects, true);
    assert.equal(db.isTransaction, true);
    return db.prepare(`SELECT p.id FROM latex_projects AS p
      LEFT JOIN latex_project_members AS m ON m.project_id = p.id AND m.account_id = $account
      WHERE p.owner_id = $account OR m.role IN ('editor', 'viewer') ORDER BY p.id`)
      .all({ $account: scope.accountId }).map(row => row.id);
  });
  assert.deepEqual(visibleProjects(), []);
  db.prepare('INSERT INTO latex_projects VALUES (?, ?)').run('later-project', futureOwner.accountId);
  assert.deepEqual(visibleProjects(), ['later-project']);
  db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?').run(secondOwner.accountId, 'later-project');
  assert.deepEqual(visibleProjects(), []);
  db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?)').run('later-project', futureOwner.accountId, 'viewer');
  assert.deepEqual(visibleProjects(), ['later-project']);
  db.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?').run('later-project', futureOwner.accountId);
  assert.deepEqual(visibleProjects(), []);
  assert.equal(tokens.forgetProject('later-project'), 0);
  assert.deepEqual(tokens.list(futureOwner), [record]);
  assert.equal(tokens.revoke(futureOwner, minted.id), true);
  assert.equal(tokens.authenticate(token), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_all_projects').get().total, 0);
  assert.equal(tokens.create(futureOwner, { name: 'New projects', permissions: ['review'],
    days: 7, allProjects: true, projectIds: [] }).allProjects, true);
});

test('uses durable member scopes and keeps opt-in writer attribution private', async t => {
  const { db, tokens, open } = await fixture(t);
  db.exec("INSERT INTO latex_project_members VALUES ('manuscript', 'other', 'viewer'), ('appendix', 'other', 'editor');");
  const other = tokens.create(secondOwner, { ...input, projectIds: ['manuscript', 'appendix', 'private'], permissions: ['propose', 'review'] });
  const originalOwner = tokens.create(owner, { ...input, projectIds: ['manuscript'] });
  const scope = tokens.authenticate(other.token);
  assert.deepEqual(scope, { accountId: secondOwner.accountId, projectIds: ['appendix', 'manuscript', 'private'], permissions: ['review', 'propose'] });
  assert.equal(scope.grantId, other.id);
  assert.equal(scope.name, other.name);
  assert.deepEqual(Object.keys(scope).sort(), ['accountId', 'permissions', 'projectIds']);
  assert.deepEqual(tokens.list(secondOwner)[0].permissions, ['review', 'propose']);
  assert.throws(() => tokens.create({ ...secondOwner, projectId: 'manuscript' }, { ...input, projectIds: ['manuscript'] }),
    { code: 'sign-in-required' });

  const writer = open().db;
  writer.exec('PRAGMA busy_timeout = 0;');
  db.exec('CREATE TABLE local_receipt (writer_id TEXT NOT NULL, project_id TEXT NOT NULL);');
  tokens.authenticate(other.token, current => {
    assert.equal(db.isTransaction, true);
    assert.throws(() => writer.exec('BEGIN IMMEDIATE'), /locked/u);
    const membership = db.prepare('SELECT role FROM latex_project_members WHERE account_id = ? AND project_id = ?')
      .get(current.accountId, 'appendix');
    assert.equal(membership.role, 'editor');
    db.prepare('INSERT INTO local_receipt VALUES (?, ?)').run(current.grantId, 'appendix');
  }, true);
  assert.equal(db.prepare('SELECT writer_id FROM local_receipt').get().writer_id, other.id);

  db.exec("INSERT INTO latex_project_members VALUES ('manuscript', 'owner', 'editor');");
  db.exec("UPDATE latex_projects SET owner_id = 'other' WHERE id = 'manuscript';");
  assert.deepEqual(tokens.authenticate(originalOwner.token).projectIds, ['manuscript']);
  db.exec("DELETE FROM latex_project_members WHERE project_id = 'manuscript' AND account_id = 'other';");
  assert.deepEqual(tokens.authenticate(other.token).projectIds, ['appendix', 'manuscript', 'private']);
  db.exec("DELETE FROM latex_project_members WHERE project_id = 'appendix' AND account_id = 'other';");
  assert.deepEqual(tokens.authenticate(other.token).projectIds, ['manuscript', 'private']);
  db.exec("INSERT INTO latex_project_members VALUES ('appendix', 'other', 'editor');");
  assert.deepEqual(tokens.authenticate(other.token).projectIds, ['manuscript', 'private']);
  db.exec("DELETE FROM latex_project_members WHERE project_id = 'manuscript' AND account_id = 'owner';");
  assert.equal(tokens.authenticate(originalOwner.token), null);
});

test('requires an explicit review token opt-in for evidence-proposal transactions', async t => {
  const { db, tokens, open } = await fixture(t);
  const proposal = { ...input, permissions: ['review', 'propose-evidence'] };
  assert.throws(() => tokens.create(owner, { ...proposal, permissions: ['source', 'propose-evidence'] }),
    { code: 'mcp-personal-input' });
  const sibling = tokens.create(owner, { ...input, permissions: ['review', 'propose', 'evidence'] });
  const unreachable = () => assert.fail('The credential lacks evidence submission permission.');
  assert.equal(tokens.authenticate(sibling.token, unreachable, 'propose-evidence'), null);

  const issued = tokens.create(owner, proposal);
  const concurrent = open().db;
  concurrent.exec('PRAGMA busy_timeout = 0');
  const result = tokens.authenticate(issued.token, current => {
    assert.equal(db.isTransaction, true);
    assert.throws(() => concurrent.exec('BEGIN IMMEDIATE'), /locked/u);
    return current;
  }, 'propose-evidence');
  assert.deepEqual(result.permissions, ['review', 'propose-evidence']);
  assert.deepEqual(result.projectIds, ['appendix', 'manuscript']);
  assert.equal(tokens.revoke(secondOwner, issued.id), false);
  assert.equal(tokens.revoke(owner, issued.id), true);
  assert.equal(tokens.authenticate(issued.token, unreachable, 'propose-evidence'), null);
  assert.deepEqual(tokens.authenticate(sibling.token).permissions, ['review', 'propose', 'evidence']);
});

test('persists history only for explicitly selected owned projects and retires it on ownership changes', async t => {
  const { db, tokens, open } = await fixture(t);
  db.exec("INSERT INTO latex_project_members VALUES ('private', 'owner', 'editor'), ('manuscript', 'other', 'viewer')," +
    "('appendix', 'owner', 'viewer'), ('manuscript', 'owner', 'editor');");
  const requested = { ...input, permissions: ['review', latexMcpHistoryScope] };
  assert.throws(() => tokens.create(owner, { ...requested, allProjects: true, projectIds: [] }), { code: 'mcp-personal-input' });
  assert.throws(() => tokens.create(owner, { ...requested, projectIds: ['private'] }), { code: 'access-denied' });
  assert.throws(() => tokens.create(secondOwner, { ...requested, projectIds: ['private', 'manuscript'] }),
    { code: 'access-denied' });

  const previous = tokens.create(owner, { ...input, projectIds: ['manuscript', 'private'] });
  const unrestricted = tokens.create(owner, { name: 'All review', permissions: ['review'], days: 7, allProjects: true });
  const { token, ...issued } = tokens.create(owner, requested);
  const projectIds = ['appendix', 'manuscript'];
  assert.deepEqual(issued.projectIds, projectIds);
  assert.deepEqual(issued.historyProjectIds, projectIds);
  assert.deepEqual(issued.permissions, ['review', latexMcpHistoryScope]);
  db.close();

  const reopened = open();
  const current = projectIds => ({
    accountId: owner.accountId, projectIds: ['appendix', 'manuscript'],
    ...(projectIds.length && { historyProjectIds: projectIds }),
    permissions: projectIds.length ? ['review', latexMcpHistoryScope] : ['review'],
  });
  assert.deepEqual(reopened.tokens.authenticate(token), current(projectIds));
  assert.deepEqual(reopened.tokens.list(owner).find(record => record.id === issued.id), issued);
  for (const other of [previous, unrestricted]) {
    const scope = reopened.tokens.authenticate(other.token);
    assert.equal(scope.historyProjectIds, undefined);
    assert.equal(scope.permissions.includes(latexMcpHistoryScope), false);
  }

  const transfer = reopened.db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?');
  transfer.run(secondOwner.accountId, 'manuscript');
  assert.deepEqual(reopened.tokens.authenticate(token), current(['appendix']));
  const reduced = reopened.tokens.list(owner).find(record => record.id === issued.id);
  assert.deepEqual(reduced.historyProjectIds, ['appendix']);
  transfer.run(owner.accountId, 'manuscript');
  assert.deepEqual(reopened.tokens.authenticate(token), current(['appendix']));
  transfer.run(secondOwner.accountId, 'appendix');
  assert.deepEqual(reopened.tokens.authenticate(token), current([]));

  const renewed = reopened.tokens.create(owner, { ...input, projectIds: ['manuscript'],
    permissions: ['source', latexMcpHistoryScope] });
  assert.deepEqual(reopened.tokens.authenticate(renewed.token), { accountId: owner.accountId, projectIds: ['manuscript'],
    historyProjectIds: ['manuscript'], permissions: ['source', latexMcpHistoryScope] });
  assert.equal(reopened.tokens.revoke(owner, renewed.id), true);
  assert.equal(reopened.tokens.authenticate(renewed.token), null);
  assert.equal(reopened.db.prepare('SELECT count(*) AS total FROM latex_mcp_personal_history_permissions').get().total, 0);
});
