import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { accountApiRead, accountReadRetryMessage } from '../../src/shared/account-retry.js';
import { accountProjects, pinAccountCatalogProject, readAccountProjectPage } from '../../src/latex/accountProjectCatalog.js';
import { deleteCloudProject, openCloudProjectDeletion, previewCloudProjectDeletion } from '../../src/latex/accountProjectDeletion.js';

const owner = 'D'.repeat(43);
const operation = { id: 'd'.repeat(48), projectId: 'old-project_1', revision: 7, title: 'Unused project' };

test('submits one exact signed delete command and recognizes only definitive service receipts', async (t) => {
  const replies = [
    [204, null, 'deleted'],
    [204, null, 'deleted'],
    [409, 'revision-conflict', 'revision-changed'],
    [409, 'review-session-changed', 'session-changed'],
    [401, 'sign-in-required', 'session-changed'],
    [403, 'project-delete-owner-required', 'unavailable'],
    [404, 'not-found', 'unavailable'],
    [200, null, 'unconfirmed'],
    [403, null, 'unconfirmed'],
    [429, 'busy', 'unconfirmed'],
    [503, 'unavailable', 'unconfirmed'],
  ];
  let requests = 0;
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/latex/projects/old-project_1');
    assert.equal(options.method, 'DELETE');
    assert.equal(options.redirect, 'error');
    assert.ok(!Object.hasOwn(options, 'body'));
    assert.deepEqual(options.headers, {
      'X-Strata-Checkpoint-Owner': owner,
      'X-Strata-Expected-Revision': '7',
      'Idempotency-Key': operation.id,
    });
    if (requests === replies.length) {
      controller.abort();
      assert.ok(options.signal.aborted);
      return Promise.reject(options.signal.reason);
    }
    const [status, error] = replies[requests++];
    return error ? Response.json({ error }, { status }) : new Response(null, { status });
  });
  for (const [, , expected] of replies) {
    assert.equal(await deleteCloudProject(operation, owner, controller.signal), expected);
  }
  for (const invalid of [{ ...operation, projectId: '../other' }, { ...operation, id: '' },
    { ...operation, revision: -1 }, { ...operation, revision: 1.1 }]) {
    await assert.rejects(deleteCloudProject(invalid, owner, controller.signal), TypeError);
  }
  await assert.rejects(deleteCloudProject(operation, 'old', controller.signal), TypeError);
  assert.equal(requests, replies.length);
  await assert.rejects(deleteCloudProject(operation, owner, controller.signal), { name: 'AbortError' });
});

test('binds confirmation to a checked draft and requires a new decision when that draft changes', async t => {
  const deletionToken = 'a'.repeat(64);
  const current = { projectId: operation.projectId, revision: 7, hasWorkingDraft: true, deletionToken };
  let preview = current;
  let deletes = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], owner);
    if (options.method === 'DELETE') {
      deletes++;
      assert.equal(options.headers['X-Strata-Deletion-Token'], deletionToken);
      return Response.json({ error: 'project-delete-changed' }, { status: 409 });
    }
    assert.equal(url, '/api/latex/projects/old-project_1?deletePreview=1');
    return Response.json(preview);
  });
  const { signal } = new AbortController();
  assert.deepEqual(await previewCloudProjectDeletion(operation, owner, signal), { hasWorkingDraft: true, deletionToken });
  preview = { ...current, revision: 8 };
  assert.deepEqual(await previewCloudProjectDeletion(operation, owner, signal), { changed: true });
  for (const invalid of [{ projectId: 'other' }, { hasWorkingDraft: null }, { deletionToken: undefined },
    { deletionToken: 'bad' }, { revision: '7' }]) {
    preview = { ...current, ...invalid };
    await assert.rejects(previewCloudProjectDeletion(operation, owner, signal));
  }
  await assert.rejects(deleteCloudProject({ ...operation, deletionToken: 'bad' }, owner, signal), TypeError);
  assert.equal(await deleteCloudProject({ ...operation, deletionToken }, owner, signal), 'draft-changed');
  assert.equal(deletes, 1);
});

function deletionStorage(t) {
  const entries = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  });
  return entries;
}

test('recovers a bounded operation only in the same verified session', async (t) => {
  const entries = deletionStorage(t);
  const other = 'E'.repeat(43);
  const slot = await openCloudProjectDeletion(owner);
  assert.equal(slot.record, null);
  slot.save(operation);
  assert.equal(entries.size, 1);
  assert.ok(![...entries.values()][0].includes(owner));
  assert.deepEqual((await openCloudProjectDeletion(owner)).record, operation);
  const unrelated = await openCloudProjectDeletion(other);
  assert.equal(unrelated.record, null);
  unrelated.save(null);
  assert.deepEqual((await openCloudProjectDeletion(owner)).record, operation);
  const confirmed = { ...operation, deletionToken: 'f'.repeat(64) };
  slot.save(confirmed);
  assert.deepEqual((await openCloudProjectDeletion(owner)).record, confirmed);
  (await openCloudProjectDeletion(owner)).save(null);
  assert.equal(entries.size, 0);
  assert.equal((await openCloudProjectDeletion(owner)).record, null);
  assert.equal(await openCloudProjectDeletion('legacy'), null);
});

test('one session completing its deletion cannot discard another session’s pending receipt after reload', async (t) => {
  const tab = deletionStorage(t);
  const first = { ...operation, deletionToken: '1'.repeat(64) };
  const second = { ...operation, id: 'a'.repeat(48), projectId: 'another-project', deletionToken: '2'.repeat(64) };
  const other = 'B'.repeat(43);
  const key = 'strata.latex.cloud-project-deletion.v1';
  // A request saved by the previous client must survive a second user's request.
  const scope = createHash('sha256').update(owner).digest('hex');
  tab.set(key, JSON.stringify({ scope, operation: first }));
  const cold = await import('../../src/latex/accountProjectDeletion.js?original');
  assert.deepEqual((await cold.openCloudProjectDeletion(owner)).record, first);
  const otherSlot = await cold.openCloudProjectDeletion(other);
  assert.equal(otherSlot.record, null);
  otherSlot.save(second);
  const reload = await import('../../src/latex/accountProjectDeletion.js?reload');
  assert.deepEqual((await reload.openCloudProjectDeletion(owner)).record, first);
  assert.deepEqual((await reload.openCloudProjectDeletion(other)).record, second);
  assert.equal((await reload.openCloudProjectDeletion('Z'.repeat(43))).record, null);
  assert.ok(!JSON.stringify([...tab]).includes(owner) && !JSON.stringify([...tab]).includes(other));
  (await reload.openCloudProjectDeletion(other)).save(null);
  const after = await import('../../src/latex/accountProjectDeletion.js?cleared');
  assert.equal((await after.openCloudProjectDeletion(other)).record, null);
  const original = await after.openCloudProjectDeletion(owner);
  assert.deepEqual(original.record, first);
  original.save(null);
  assert.equal(tab.size, 0);
});

test('retains at most four recent deletion scopes and isolates retries when tab storage is unavailable', async (t) => {
  const tab = deletionStorage(t);
  const sessions = Array.from('ABCDE', letter => letter.repeat(43));
  const client = await import('../../src/latex/accountProjectDeletion.js?bounded');
  for (const [i, session] of sessions.entries()) {
    (await client.openCloudProjectDeletion(session)).save({ ...operation, revision: i });
  }
  const cold = await import('../../src/latex/accountProjectDeletion.js?bounded-reload');
  assert.equal((await cold.openCloudProjectDeletion(sessions[0])).record, null);
  for (const [i, session] of sessions.entries()) {
    if (i > 0) assert.equal((await cold.openCloudProjectDeletion(session)).record.revision, i);
  }
  assert.equal(tab.size, 1);
  tab.clear();
  globalThis.sessionStorage.setItem = () => { throw new Error('Storage refused'); };
  const a = await cold.openCloudProjectDeletion(sessions[0]);
  const b = await cold.openCloudProjectDeletion(sessions[1]);
  a.save(operation);
  b.save({ ...operation, revision: 3 });
  assert.deepEqual((await cold.openCloudProjectDeletion(sessions[0])).record, operation);
  b.save(null);
  assert.equal((await cold.openCloudProjectDeletion(sessions[1])).record, null);
  assert.deepEqual((await cold.openCloudProjectDeletion(sessions[0])).record, operation);
});

test('refreshes the capable catalog and suppresses deletion when there is no verified session', async (t) => {
  const controller = new AbortController();
  let session = { signedIn: true, checkpointOwner: owner };
  let capability = true;
  let lists = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('/auth/session')) return Response.json(session);
    assert.equal(url, '/api/latex/projects');
    lists++;
    return Response.json({ projects: [], hasMore: false, deletionEnabled: capability });
  });
  const view = await accountProjects(controller.signal);
  assert.equal(view.deletionEnabled, true);
  assert.equal(Object.hasOwn(view, 'nextCursor'), false);
  assert.equal((await accountProjects(controller.signal, view)).deletionEnabled, true);
  assert.equal(lists, 2);
  for (const value of ['true', 1, false, undefined]) {
    capability = value;
    assert.equal((await accountProjects(controller.signal)).deletionEnabled, undefined);
  }
  capability = true;
  session = { signedIn: true };
  assert.equal((await accountProjects(controller.signal)).deletionEnabled, undefined);
  session = { signedIn: false, checkpointOwner: owner };
  assert.equal((await accountProjects(controller.signal)).deletionEnabled, undefined);
});

test('validates signed catalog pages and retries the same cursor after a temporary failure', async (t) => {
  const controller = new AbortController();
  const expectedHeaders = {
    Accept: 'application/vnd.fellowera.account-project-catalog.v1+json',
    'X-Strata-Checkpoint-Owner': owner,
  };
  const project = (index, role = 'owner') => ({
    id: 'project-' + String(index).padStart(3, '0'), role, revision: 1, format: 'yjs-v1', committedAt: null,
  });
  const firstPage = Array.from({ length: 100 }, (_, i) => project(i));
  const first = { projects: firstPage, hasMore: true, nextCursor: 'project-099', creationEnabled: true, deletionEnabled: true };
  const final = { projects: [project(100, 'editor'), project(101)], hasMore: false, nextCursor: null };
  const listResponses = [
    [503, { error: 'unavailable' }],
    [503, { error: 'unavailable' }],
    [503, { error: 'unavailable' }],
    [200, final],
    [200, { ...final, projects: [project(99)] }],
    [200, { ...final, projects: [project(100), project(100)] }],
    [200, { ...final, projects: [...final.projects].reverse() }],
    [200, { ...final, nextCursor: 'project-101' }],
    [200, { ...final, hasMore: true }],
    [200, { projects: final.projects, hasMore: false }],
    [409, { error: 'review-session-changed' }],
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/auth/session')) return Response.json({ signedIn: true, checkpointOwner: owner });
    assert.deepEqual(options.headers, expectedHeaders);
    if (url === '/api/latex/projects') return Response.json(first);
    assert.equal(url, '/api/latex/projects?after=project-099');
    const [status, body] = listResponses.shift();
    return Response.json(body, { status });
  });
  const view = await accountProjects(controller.signal);
  assert.deepEqual(view.projects, firstPage);
  assert.equal(view.nextCursor, 'project-099');
  assert.equal(view.deletionEnabled, true);
  let retries = 0;
  const read = () => readAccountProjectPage(owner, view.nextCursor, controller.signal, () => { retries++; });
  await assert.rejects(read, { status: 503 });
  assert.equal(retries, 1);
  assert.deepEqual(view.projects, firstPage);
  const later = await read();
  assert.deepEqual(later, final);
  assert.equal(retries, 2);
  const pinned = project(102, 'editor');
  assert.deepEqual(pinAccountCatalogProject(view, pinned), [pinned, ...firstPage]);
  assert.deepEqual(pinAccountCatalogProject({ ...later, projects: [...firstPage, ...later.projects] }, project(100, 'viewer')),
    [project(100, 'viewer'), ...firstPage, project(101)]);
  assert.equal(pinAccountCatalogProject({ projects: firstPage }, pinned).length, 100);
  for (let invalid = 0; invalid < 6; invalid++) await assert.rejects(read, { message: 'unavailable' });
  await assert.rejects(read, { status: 409, code: 'review-session-changed' });
  controller.abort();
  await assert.rejects(read, { name: 'AbortError' });
  await assert.rejects(readAccountProjectPage(owner, '../../project', controller.signal), TypeError);
  assert.deepEqual(listResponses, []);
});

test('retries a signed read when the response body stalls and gives the second attempt its own deadline', async (t) => {
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    const controller = new AbortController();
    deadlines.push({ milliseconds, controller });
    return controller.signal;
  });
  const caller = new AbortController();
  const path = '/api/latex/ai-connections?locale=en&after=same-cursor';
  const headers = { 'X-Strata-Checkpoint-Owner': owner };
  const reads = [];
  const timeout = new DOMException('Timed out', 'TimeoutError');
  let retrying = 0;
  const { response, result } = await accountApiRead(async (url, options) => {
    assert.equal(url, path);
    assert.equal(options.headers, headers);
    assert.equal(options.credentials, 'include');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    reads.push(options.signal);
    if (reads.length > 1) return Response.json({ grants: [], next: null });
    return new Response(new ReadableStream({
      start(stream) {
        options.signal.addEventListener('abort', () => stream.error(options.signal.reason), { once: true });
        queueMicrotask(() => deadlines[0].controller.abort(timeout));
      },
    }));
  }, path, { headers, signal: caller.signal, credentials: 'include', onRetry: () => { retrying++; } });
  assert.equal(response.status, 200);
  assert.deepEqual(result, { grants: [], next: null });
  assert.deepEqual(deadlines.map(({ milliseconds }) => milliseconds), [15_000, 30_000]);
  assert.equal(retrying, 1);
  assert.equal(reads[0].reason, timeout);
  assert.equal(reads[1].aborted, false);
  assert.equal(caller.signal.aborted, false);
});

test('leaves authorization, explicit rate limits, malformed data and long retry hints to the caller', async () => {
  const path = '/api/latex/projects';
  const terminal = [[401], [403], [409], [429, '1'], [503, '10']];
  let calls = 0;
  for (const [status, hint] of terminal) {
    const { response, result } = await accountApiRead(async () => {
      calls++;
      const headers = hint ? { 'Retry-After': hint } : undefined;
      return Response.json({ error: 'terminal' }, { status, headers });
    }, path, { onRetry: () => assert.fail('Unexpected retry') });
    assert.equal(response.status, status);
    assert.deepEqual(result, { error: 'terminal' });
  }
  assert.equal(calls, terminal.length);
  await assert.rejects(accountApiRead(async () => new Response('invalid JSON'), path,
    { onRetry: () => assert.fail('Unexpected retry for an invalid response') }), SyntaxError);
  const caller = new AbortController();
  let waiting = 0;
  await assert.rejects(accountApiRead(async () => {
    waiting++;
    return new Response(null, { status: 503, headers: { 'Retry-After': '1' } });
  }, path, { signal: caller.signal, onRetry: () => caller.abort() }), { name: 'AbortError' });
  assert.equal(waiting, 1);
});

test('recovers a brief fetch outage and supplies retry copy for every workbench locale', async () => {
  let calls = 0;
  const { result } = await accountApiRead(async () => {
    if (++calls === 1) throw new TypeError('Failed to fetch');
    return Response.json({ ready: true });
  }, '/api/latex/projects');
  assert.deepEqual(result, { ready: true });
  assert.equal(calls, 2);
  const english = accountReadRetryMessage('en');
  assert.equal(accountReadRetryMessage('unknown'), english);
  assert.ok(webLocales.filter(({ id }) => id !== 'en').every(({ id }) => accountReadRetryMessage(id) !== english));
});

test('cancels a pending retry and discards a successful response that arrives after the caller leaves', async () => {
  const path = '/api/latex/projects';
  const caller = new AbortController();
  let calls = 0;
  await assert.rejects(accountApiRead(async () => {
    calls++;
    return new Response(null, { status: 503, headers: { 'Retry-After': '1' } });
  }, path, { signal: caller.signal, onRetry: () => queueMicrotask(() => caller.abort()) }), { name: 'AbortError' });
  assert.equal(calls, 1);

  const obsolete = new AbortController();
  const delivered = Promise.withResolvers();
  const read = accountApiRead(() => delivered.promise, path, {
    signal: obsolete.signal, onRetry: () => assert.fail('A stale read must not be retried'),
  });
  obsolete.abort();
  delivered.resolve(Response.json({ obsolete: true }));
  await assert.rejects(read, { name: 'AbortError' });
});

test('loads the deletion labels through the workbench locale merge', async () => {
  const keys = [
    'Delete cloud project',
    'Permanently delete cloud project',
    'This permanently deletes the cloud draft and all saved versions and removes collaborators’ access. Drafts in this browser are kept.',
    'The saved version changed. Refresh projects before deleting.',
    'Could not delete this cloud project. Refresh projects to check your access.',
    'Checking for recent edits…',
    'Could not check the latest draft. Try again.',
    'There are edits outside the latest saved version. Deleting this project will also erase them.',
    'Review draft',
    'The project changed. Nothing was deleted. Review the latest draft before trying again.',
    'Deleting cloud project…',
    'Cloud project deleted.',
    'Cloud project deletion is unconfirmed. Retry to check the same request.',
    'Retry deletion',
    'Show more',
    'Online projects could not load.',
    'Loading…',
  ];
  const source = (await Promise.all(['AccountProjectDialog', 'ProjectCatalog'].map(name =>
    readFile(new URL('../../src/latex/' + name + '.jsx', import.meta.url), 'utf8')))).join('\n');
  const inline = new Map(source.matchAll(/\bt\('([^']*)',\s*'([^']*)'/gu).map(([, zh, en]) => [en, zh]));
  for (const key of keys) assert.match(inline.get(key) ?? '', /\p{Script=Han}/u, key);
  const locales = webLocales.filter(({ id }) => id !== 'zh' && id !== 'en');
  assert.equal(locales.length, 28);
  for (const { id } of locales) {
    const json = JSON.parse(await readFile(new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const { messages } = await webCopyWithMessages(id, json);
    for (const key of keys) {
      const value = messages[key];
      assert.ok(typeof value === 'string' && value.trim() && value !== key, id + ' ' + key);
      assert.doesNotMatch(value, /[{}\u2066-\u2069]/u);
    }
    if (id === 'ar') assert.match(messages[keys[2]], /\p{Script=Arabic}/u);
    if (id === 'he') assert.match(messages[keys[2]], /\p{Script=Hebrew}/u);
  }
});
