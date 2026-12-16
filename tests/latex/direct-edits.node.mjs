import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { latexMcpProjectWriteScope } from '../../scripts/latex-account-mcp-authorization.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { directEditDisplayRange } from '../../src/latex/directEditAnchor.js';
import { addFiles, projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from '../../src/latex/projectTreeOperations.js';
import { decideDirectEdit, readDirectEdits } from '../../src/latex/directEdits.js';

const project = 'joint-paper';
const checkpointOwner = 'o'.repeat(43);
const firstId = 'd3634c53-08d8-47cd-ad91-ae85088741a4';
const secondId = 'b327c3b2-3793-4a59-b6ef-e573d2288b98';
const thirdId = '818305ba-44fc-4417-85aa-dfc512ec1c67';
const endpoint = '/api/latex/projects/joint-paper/direct-edits';
const type = { client: 7654564, clock: 1 };
const edit = {
  id: firstId, revision: 7, createdAt: 1_796_987_543_000, path: 'sections/analysis.tex', before: '', after: '均值',
  actor: { id: 'm'.repeat(43), role: 'editor', displayName: '林', kind: 'ai',
    mcpClient: { id: 'a'.repeat(43), kind: 'oauth', name: 'Test host' } },
  anchor: { sourceId: '7654564:1', start: { type, item: { client: 7654564, clock: 81 }, assoc: 0 },
    end: { type, item: { client: 7654564, clock: 82 }, assoc: -1 } },
  from: 23, to: 25, conflict: false,
};
const deletion = {
  ...edit, id: secondId, revision: 6, before: 'check this', after: '', from: 23, to: 23,
  anchor: { ...edit.anchor, start: { type, item: { client: 7654564, clock: 80 }, assoc: -1 }, end: { type, assoc: 0 } },
};
const conflict = { ...edit, id: thirdId, revision: 5, from: null, to: null, conflict: true };
const feed = (changes = [], revision = 7) => ({ projectId: project, revision, changes });
const answer = (body, status = 200) => async () => Response.json(body, { status });
const invalid = { code: 'direct-edit-invalid-response' };

test('reads the newest changes with verified client and exact saved-source ranges', async () => {
  const body = feed([edit, deletion, conflict]);
  const result = await readDirectEdits(project, checkpointOwner, { request: async (path, options) => {
    assert.equal(path, endpoint);
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    return Response.json(body);
  } });
  assert.deepEqual(result, body);
  assert.deepEqual(await readDirectEdits(project, checkpointOwner, { request: answer(feed([], 0)) }), feed([], 0));
});

test('rejects feed records with wrong scope, order, identity, ranges or attribution', async () => {
  const invalidBodies = [
    { ...feed([edit]), projectId: 'other-room' },
    feed([edit], 6),
    feed([deletion, edit]),
    feed([edit, edit]),
    feed([{ ...edit, path: 'sections/../analysis.tex' }]),
    feed([{ ...edit, actor: { ...edit.actor, mcpClient: { ...edit.actor.mcpClient, id: 'unverified' } } }]),
    feed([{ ...edit, actor: { ...edit.actor, kind: 'human' } }]),
    feed([{ ...edit, anchor: { ...edit.anchor, end: { type: { client: -1, clock: 0 } } } }]),
    feed([{ ...edit, to: 26 }]),
    feed([{ ...edit, from: null, to: null }]),
    feed([{ ...conflict, to: 10 }]),
  ];
  for (const body of invalidBodies) {
    await assert.rejects(readDirectEdits(project, checkpointOwner, { request: answer(body) }), invalid);
  }
  await assert.rejects(readDirectEdits(project, checkpointOwner, { request: async () => new Response('malformed JSON') }), invalid);
});

test('reuses the bounded safe read retry and preserves authorization errors', async () => {
  let count = 0;
  const result = await readDirectEdits(project, checkpointOwner, { request: async () => {
    count++;
    return count === 1 ? new Response('temporarily unavailable', { status: 503 }) : Response.json(feed([edit]));
  } });
  assert.equal(count, 2);
  assert.deepEqual(result, feed([edit]));
  await assert.rejects(readDirectEdits(project, checkpointOwner, { request: answer({ error: 'review-session-changed' }, 409) }),
    { status: 409, code: 'review-session-changed' });
});

test('writes the selected decision once and confirms the matching replay receipt', async () => {
  const receipt = { projectId: project, id: secondId, decision: 'reject', revision: 8, replayed: true };
  let count = 0;
  const result = await decideDirectEdit(project, checkpointOwner, secondId, 'reject', { request: async (path, options) => {
    count++;
    assert.equal(path, endpoint);
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(options.body), { id: secondId, decision: 'reject' });
    return Response.json(receipt);
  } });
  assert.equal(count, 1);
  assert.deepEqual(result, receipt);
  for (const patch of [{ projectId: 'wrong' }, { id: firstId }, { decision: 'keep' }, { revision: 0 }, { replayed: 1 }]) {
    await assert.rejects(decideDirectEdit(project, checkpointOwner, secondId, 'reject', { request: answer({ ...receipt, ...patch }) }), invalid);
  }
});

test('exposes overlap and gateway errors without repeating a decision', async () => {
  await assert.rejects(decideDirectEdit(project, checkpointOwner, firstId, 'reject', {
    request: answer({ error: 'direct-edit-conflict' }, 409),
  }), { status: 409, code: 'direct-edit-conflict' });
  let count = 0;
  await assert.rejects(decideDirectEdit(project, checkpointOwner, firstId, 'keep', { request: async () => {
    count++;
    return new Response('gateway timeout', { status: 504 });
  } }), { status: 504, code: 'direct-edit-unavailable' });
  assert.equal(count, 1);
});

test('validates scope before sending and discards responses after cancellation', async () => {
  const request = () => assert.fail('No request should be sent');
  await assert.rejects(readDirectEdits('project/other', checkpointOwner, { request }), TypeError);
  await assert.rejects(readDirectEdits(project, '', { request }), TypeError);
  await assert.rejects(decideDirectEdit(project, checkpointOwner, 'wrong', 'reject', { request }), TypeError);
  await assert.rejects(decideDirectEdit(project, checkpointOwner, firstId, 'apply', { request }), TypeError);
  for (const start of [
    options => readDirectEdits(project, checkpointOwner, options),
    options => decideDirectEdit(project, checkpointOwner, firstId, 'keep', options),
  ]) {
    const controller = new AbortController();
    const pending = Promise.withResolvers();
    const received = start({ signal: controller.signal, request: () => pending.promise });
    controller.abort();
    pending.resolve(Response.json(feed([edit])));
    await assert.rejects(received, { name: 'AbortError' });
  }
});

test('an inverse follows the same text at different saved and live paths, ignoring identical replacements', t => {
  const directory = mkdtempSync(join(tmpdir(), 'direct-edit-'));
  const database = join(directory, 'paper.sqlite');
  const store = openLatexCloudStore(database, { mcpPersonalResource: 'https://direct.example.test/mcp' });
  const db = new DatabaseSync(database, { readOnly: true });
  t.after(() => { db.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  function open(payload) {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    if (payload) Y.applyUpdate(doc, payload);
    return doc;
  }
  function moveAndReuse(doc, path, destination) {
    const before = snapshot(doc);
    applyProjectTreePlan(doc, before, planProjectTreeOperation(before,
      { kind: 'rename', entry: { kind: 'file', path }, destination }));
    addFiles(doc, { [path]: before.files[path] });
  }
  const original = 'body.tex';
  const savedPath = 'saved/body.tex';
  const livePath = 'draft/current.tex';
  const owner = { accountId: 'paper-author' };
  const seed = open();
  const title = 'Continuity';
  putProject(seed, { title, main: 'main.tex', files: { 'main.tex': 'M', [original]: 'alpha beta gamma' } });
  const { projectId } = store.createProject({ operationId: 'start', checkpointOwner, input: { title },
    source: Y.encodeStateAsUpdate(seed) }, () => owner);
  const tokens = store.mcpPersonalTokens;
  const writer = tokens.create(owner, { name: 'Editor', projectIds: [projectId], days: 7,
    permissions: ['source', latexMcpProjectWriteScope] });
  tokens.authenticate(writer.token, ({ accountId, grantId, name }) =>
    store.applyMcpProjectFileEdits({ accountId, projectId }, { expectedRevision: 1, operationId: 'replace',
      operations: [{ kind: 'replaceText', path: original, oldText: 'alpha', newText: 'omega' },
        { kind: 'replaceText', path: original, oldText: 'beta', newText: 'delta' },
        { kind: 'replaceText', path: original, oldText: 'gamma', newText: 'sigma' }] },
    { kind: 'personal', grantId, name }), latexMcpProjectWriteScope);
  const head = () => open(store.readHead(owner, { projectId }).snapshot.payload);
  const pending = () => store.readDirectEdits(owner, projectId).changes;
  const detail = db.prepare('SELECT detail FROM latex_direct_edits WHERE id = ?');
  const id = pending().find(change => change.after === 'omega').id;
  const stored = detail.get(id).detail;
  const saved = head();
  moveAndReuse(saved, original, savedPath);
  store.commitSnapshot(owner, { projectId, operationId: 'move', expectedRevision: 2,
    payload: Y.encodeStateAsUpdate(saved), format: 'yjs-v1', requireHeadCoverage: true });
  const change = pending().find(entry => entry.id === id);
  assert.equal(change.path, savedPath);
  assert.equal(change.conflict, false);
  assert.equal(detail.get(id).detail, stored);
  const live = head();
  moveAndReuse(live, savedPath, livePath);
  projectMaps(live).files.get(livePath).insert(0, 'draft ');
  const range = directEditDisplayRange(live, change);
  assert.equal(range.path, livePath);
  assert.equal(range.from, 6);
  const decide = (doc, selection = id, decision = 'reject') =>
    store.decideDirectEdit(owner, projectId, { id: selection, decision }, () => ({
      capture: () => Y.encodeStateAsUpdate(doc),
      publish: application => Y.applyUpdate(doc, application.update),
    }));
  const recreated = open(Y.encodeStateAsUpdate(live));
  projectMaps(recreated).files.delete(livePath);
  addFiles(recreated, { [livePath]: range.source });
  assert.throws(() => decide(recreated), { code: 'direct-edit-conflict' });
  assert.equal(detail.get(id).detail, stored);
  const receipt = decide(live);
  receipt.publish();
  assert.equal(receipt.revision, 4);
  assert.equal(decide(live).replayed, true);
  assert.deepEqual(snapshot(head()).files, { 'main.tex': 'M', [original]: 'omega delta sigma', [savedPath]: 'alpha delta sigma' });
  assert.deepEqual(snapshot(live).files, { 'main.tex': 'M', [original]: 'omega delta sigma',
    [savedPath]: 'omega delta sigma', [livePath]: 'draft alpha delta sigma' });
  const kept = pending().find(entry => entry.after === 'sigma');
  assert.equal(directEditDisplayRange(live, kept).path, livePath);
  assert.equal(decide(live, kept.id, 'keep').revision, 4);
  const keepId = pending()[0].id;
  const replaced = head();
  projectMaps(replaced).files.delete(savedPath);
  addFiles(replaced, { [savedPath]: 'alpha delta sigma' });
  store.commitSnapshot(owner, { projectId, operationId: 'replace-file', expectedRevision: 4,
    payload: Y.encodeStateAsUpdate(replaced), format: 'yjs-v1', requireHeadCoverage: true });
  assert.equal(pending()[0].conflict, true);
  assert.throws(() => decide(live, keepId), { code: 'direct-edit-conflict' });
  assert.equal(decide(live, keepId, 'keep').revision, 5);
  assert.deepEqual(snapshot(head()).files, snapshot(replaced).files);
  assert.deepEqual(pending(), []);
});
