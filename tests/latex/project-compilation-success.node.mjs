import assert from 'node:assert/strict';
import test from 'node:test';
import { postProjectCompilationSuccess, readProjectCompilationSuccess } from '../../src/latex/accountCompilationSuccess.js';
import { canShareProjectCompilation, createProjectCompilationSuccess } from '../../src/latex/useProjectCompilationSuccess.js';

const currentDigest = 'a'.repeat(64);
const laterDigest = 'b'.repeat(64);
const projectId = 'origin-project';
const openingCapability = { checkpointOwner: 'X'.repeat(43), roomEpoch: 'epoch_1', revision: 7, compilationSuccess: true };
const actor = { id: 'Z'.repeat(43), role: 'editor', displayName: 'Renée' };
const path = '/api/latex/projects/origin-project/compilation-success';
const requestBody = (value, status) => Response.json(value, { status });
const envelope = (receipt = null, status) => requestBody({ version: 1, receipt }, status);
const receipt = (revision = 7, savedDigest = currentDigest) => ({
  projectId, id: '6bd2a9de-911b-438d-90d2-906a63c0387a', revision, savedDigest, reportedAt: '2026-12-05T00:00:00.000Z', actor,
});

function subscription() {
  const listeners = new Set();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    trigger(...args) { for (const listener of listeners) listener(...args); },
    size: () => listeners.size,
  };
}

function fixture({ role = 'editor', sharedAccess = false, dirty = false, synced = true, supported = true } = {}) {
  const checkpointEvents = subscription();
  const connectionEvents = subscription();
  const saverEvents = subscription();
  const notices = subscription();
  const oldCapability = { checkpointOwner: openingCapability.checkpointOwner, roomEpoch: openingCapability.roomEpoch, revision: 7 };
  let capability = supported ? openingCapability : oldCapability;
  let save = { status: dirty ? 'changed' : 'saved', revision: 7 };
  let digest = dirty ? undefined : currentDigest;
  let connectionStatus = synced ? 'synced' : 'disconnected';
  let sessionChanged = false;
  const project = { id: projectId, role, sharedAccess };
  const room = {
    project,
    connection: {
      getStatus: () => connectionStatus,
      subscribe: connectionEvents.subscribe,
      checkpoint: {
        getCapability: () => capability,
        hasSessionChanged: () => sessionChanged,
        subscribe: checkpointEvents.subscribe,
        subscribeCompilationSuccess: notices.subscribe,
      },
    },
    saver: {
      getState: () => save,
      getConfirmedSavedDigest: () => digest,
      subscribe: saverEvents.subscribe,
    },
  };
  const requests = [];
  const request = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  const flow = createProjectCompilationSuccess(room, { request });
  return {
    flow, requests, project,
    state: flow.snapshot,
    build: () => ({ capability, projectId: project.id, revision: save.revision, savedDigest: digest }),
    saved(revision, nextDigest, status = 'saved') {
      save = { status, revision };
      digest = nextDigest;
      saverEvents.trigger();
    },
    reconnect(nextCapability, changed = false) {
      capability = nextCapability;
      sessionChanged = changed;
      checkpointEvents.trigger();
    },
    connect() { connectionStatus = 'synced'; connectionEvents.trigger(); },
    notice(revision, current = capability) { notices.trigger(revision, current); },
    subscriptions: () => checkpointEvents.size() + connectionEvents.size() + saverEvents.size() + notices.size(),
  };
}

const afterResponse = () => new Promise(resolve => setImmediate(resolve));

test('reads only an exact versioned receipt with the named signed session header', async () => {
  const expected = receipt();
  assert.deepEqual(await readProjectCompilationSuccess(projectId, openingCapability, { request(url, options) {
    assert.equal(url, path);
    assert.equal(options.cache, 'no-store');
    assert.deepEqual(options.headers, { 'X-Strata-Checkpoint-Owner': openingCapability.checkpointOwner });
    assert.equal(options.method, undefined);
    return envelope(expected);
  } }), expected);

  for (const malformed of [
    { version: 2, receipt: expected },
    { version: 1, receipt: { ...expected, projectId: 'different' } },
    { version: 1, receipt: { ...expected, actor: { ...actor, role: 'viewer' } } },
    { version: 1, receipt: { ...expected, actor: { ...actor, email: 'member@example.test' } } },
    { version: 1, receipt: { ...expected, reportedAt: 'today' } },
  ]) {
    await assert.rejects(readProjectCompilationSuccess(projectId, openingCapability, { request: () => requestBody(malformed) }),
      { code: 'compilation-success-response' });
  }
});

test('posts the exact saved proof and accepts first or existing attribution', async () => {
  const proof = { id: 'explicit-operation', revision: 7, savedDigest: currentDigest };
  for (const status of [200, 201]) {
    assert.deepEqual(await postProjectCompilationSuccess(projectId, openingCapability, proof, { request(url, options) {
      assert.equal(url, path);
      assert.equal(options.method, 'POST');
      assert.equal(options.headers['Idempotency-Key'], proof.id);
      assert.equal(options.headers['X-Strata-Checkpoint-Owner'], openingCapability.checkpointOwner);
      assert.deepEqual(JSON.parse(options.body), { revision: 7, savedDigest: currentDigest, roomEpoch: openingCapability.roomEpoch });
      return envelope(receipt(), status);
    } }), receipt());
  }
  await assert.rejects(postProjectCompilationSuccess(projectId, openingCapability, proof, {
    request: () => envelope(receipt(7, laterDigest), 200),
  }), { code: 'compilation-success-response' });
  await assert.rejects(postProjectCompilationSuccess(projectId, openingCapability), TypeError);
});

test('named dirty draft reads once and coalesces a hint racing the initial read', async (t) => {
  const browser = fixture({ dirty: true });
  t.after(browser.flow.start());
  assert.equal(browser.requests.length, 1);
  assert.equal(browser.state().status, 'checking');
  browser.notice(7, { ...openingCapability });
  assert.equal(browser.requests.length, 1);
  browser.notice(7);
  browser.notice(7);
  assert.equal(browser.requests.length, 1);
  browser.requests[0].resolve(envelope());
  await afterResponse();
  assert.equal(browser.requests.length, 2);
  browser.requests[1].resolve(envelope(receipt()));
  await afterResponse();
  assert.deepEqual(browser.state().receipt, receipt());
  assert.equal(canShareProjectCompilation(browser.state(), browser.build()), false);
  browser.notice(7);
  assert.equal(browser.requests.length, 2);
  assert.ok(browser.requests.every(({ options }) => options.method === undefined));
});

test('retains the signed receipt when a same-version working draft becomes dirty', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(envelope(receipt()));
  await afterResponse();
  browser.saved(7, undefined, 'changed');
  assert.deepEqual(browser.state().receipt, receipt());
  assert.equal(browser.requests.length, 1);
  browser.saved(7, laterDigest);
  assert.equal(browser.state().receipt, null);
  assert.equal(browser.state().error.code, 'compilation-success-version');
});

test('ignores future hints until saver advancement and retires an older response and action', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  const originalBuild = browser.build();
  browser.notice(8);
  assert.equal(browser.requests.length, 1);
  browser.saved(8, laterDigest);
  assert.equal(browser.requests.length, 2);
  assert.equal(browser.requests[0].options.signal.aborted, true);
  browser.requests[1].resolve(envelope(receipt(8, laterDigest)));
  await afterResponse();
  browser.requests[0].resolve(envelope(receipt()));
  await afterResponse();
  assert.equal(browser.state().receipt.revision, 8);
  browser.flow.share(originalBuild);
  assert.equal(browser.requests.length, 2);
});

test('authorizes no anonymous link clients, read-only roles or disconnected rooms', async (t) => {
  for (const scope of [{ role: 'viewer' }, { role: 'commenter' }, { sharedAccess: true }]) {
    const browser = fixture(scope);
    t.after(browser.flow.start());
    browser.notice(7);
    browser.flow.share(browser.build());
    assert.equal(browser.state().status, 'idle');
    assert.equal(browser.requests.length, 0);
  }
  const waiting = fixture({ synced: false });
  t.after(waiting.flow.start());
  assert.equal(waiting.requests.length, 0);
  waiting.connect();
  assert.equal(waiting.requests.length, 1);
  waiting.reconnect({ ...openingCapability, checkpointOwner: 'Y'.repeat(43) }, true);
  waiting.requests[0].resolve(envelope(receipt()));
  await afterResponse();
  assert.equal(waiting.state().status, 'idle');
  assert.equal(waiting.state().receipt, null);
});

test('scope reconnect re-reads and old response cannot reappear after a role loss', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(envelope(receipt()));
  await afterResponse();
  browser.reconnect({ ...openingCapability, roomEpoch: 'epoch_2' });
  assert.equal(browser.state().receipt, null);
  assert.equal(browser.requests.length, 2);
  browser.project.role = 'viewer';
  browser.reconnect({ ...openingCapability, roomEpoch: 'epoch_3' });
  browser.requests[1].resolve(envelope(receipt()));
  await afterResponse();
  assert.equal(browser.state().status, 'idle');
  assert.equal(browser.state().receipt, null);
});

test('old-server 404 suppresses follow-up reads and writes for the current scope', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(requestBody({ error: 'not-found' }, 404));
  await afterResponse();
  assert.equal(browser.state().status, 'unavailable');
  browser.notice(7);
  browser.flow.share(browser.build());
  browser.flow.retry(browser.build());
  assert.equal(browser.requests.length, 1);
});

test('only an explicit current ordinary build submits, and a recoverable loss preserves its key', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(envelope());
  await afterResponse();
  const build = browser.build();
  assert.equal(canShareProjectCompilation(browser.state(), build), true);
  browser.flow.share({ ...build, savedDigest: laterDigest });
  assert.equal(browser.requests.length, 1);
  const first = browser.flow.share(build);
  browser.flow.share(build);
  assert.equal(browser.requests.length, 2);
  browser.requests[1].reject(new TypeError('lost response'));
  await first;
  assert.equal(browser.state().status, 'retry');
  assert.equal(browser.state().retryingShare, true);

  const retry = browser.flow.retry(build);
  assert.equal(browser.requests[2].options.method, undefined);
  browser.requests[2].resolve(envelope());
  await afterResponse();
  assert.equal(browser.requests.length, 4);
  assert.equal(browser.requests[1].options.headers['Idempotency-Key'], browser.requests[3].options.headers['Idempotency-Key']);
  assert.equal(browser.requests[1].options.body, browser.requests[3].options.body);
  browser.requests[3].resolve(envelope(receipt(), 200));
  await retry;
  assert.equal(browser.state().status, 'shared');
  assert.deepEqual(browser.state().receipt, receipt());
});

test('explicit retry reads an already committed result even after editing, with no second submission', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(envelope());
  await afterResponse();
  const first = browser.flow.share(browser.build());
  browser.requests[1].resolve(requestBody({ error: 'snapshot-writes-busy' }, 503));
  await first;
  browser.saved(7, undefined, 'changed');
  const retry = browser.flow.retry(undefined);
  browser.requests[2].resolve(envelope(receipt()));
  await retry;
  assert.equal(browser.requests.length, 3);
  assert.equal(browser.state().status, 'shared');
});

test('obsolete revision errors clear pending work and disposal aborts without stale UI', async () => {
  const browser = fixture();
  const dispose = browser.flow.start();
  browser.requests[0].resolve(envelope());
  await afterResponse();
  const pending = browser.flow.share(browser.build());
  browser.requests[1].resolve(requestBody({ error: 'compilation-success-version' }, 409));
  await pending;
  assert.equal(browser.state().status, 'error');
  browser.flow.retry(browser.build());
  assert.equal(browser.requests.length, 2);

  browser.saved(8, laterDigest);
  dispose();
  assert.equal(browser.requests[2].options.signal.aborted, true);
  assert.equal(browser.subscriptions(), 0);
  const release = browser.flow.start();
  browser.requests[2].resolve(envelope(receipt(8, laterDigest)));
  await afterResponse();
  assert.equal(browser.state().receipt, null);
  browser.requests[3].resolve(envelope(receipt(8, laterDigest)));
  await afterResponse();
  assert.equal(browser.state().receipt.revision, 8);
  release();
});

test('a passive peer hint never replaces or submits a lost operation', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(envelope());
  await afterResponse();
  const build = browser.build();
  const first = browser.flow.share(build);
  browser.notice(7);
  assert.equal(browser.requests.length, 2);
  browser.requests[1].reject(new TypeError('lost response'));
  await first;
  assert.equal(browser.requests.length, 3);
  assert.equal(browser.requests[2].options.method, undefined);
  browser.requests[2].resolve(envelope());
  await afterResponse();
  assert.equal(browser.state().status, 'retry');
  assert.equal(browser.state().error.message, 'lost response');
  assert.equal(browser.requests.length, 3);
  const retry = browser.flow.retry(build);
  assert.equal(browser.requests[3].options.method, undefined);
  browser.requests[3].resolve(envelope());
  await afterResponse();
  assert.equal(browser.requests[1].options.headers['Idempotency-Key'], browser.requests[4].options.headers['Idempotency-Key']);
  browser.requests[4].resolve(envelope(receipt(), 200));
  await retry;
  assert.equal(browser.state().status, 'shared');
});


test('an older room without the capability never reads or writes and the new handshake opts in', async (t) => {
  const browser = fixture({ supported: false });
  t.after(browser.flow.start());
  browser.notice(7);
  browser.flow.share(browser.build());
  browser.flow.retry(browser.build());
  assert.equal(browser.requests.length, 0);
  assert.equal(browser.state().status, 'idle');

  browser.reconnect({ ...openingCapability, roomEpoch: 'supported_epoch' });
  assert.equal(browser.requests.length, 1);
  browser.requests[0].resolve(envelope());
  await afterResponse();
  assert.equal(browser.state().status, 'ready');
});

test('a failed initial GET offers a refresh retry and never creates a sharing operation', async (t) => {
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].reject(new TypeError('failed to read'));
  await afterResponse();
  assert.equal(browser.state().status, 'retry');
  assert.equal(browser.state().retryingShare, false);
  const refresh = browser.flow.retry(browser.build());
  assert.equal(browser.requests.length, 2);
  assert.equal(browser.requests[1].options.method, undefined);
  browser.requests[1].resolve(envelope());
  await refresh;
  assert.equal(browser.requests.length, 2);
  assert.equal(browser.state().status, 'ready');
  assert.equal(browser.state().retryingShare, false);
});

test('opt-in applies to future manual successes in this room and sends only one notice per saved version', async t => {
  const browser = fixture();
  t.after(browser.flow.start());
  const { flow, requests, state } = browser;
  assert.equal(flow.captureNotification(), undefined);
  assert.equal(state().notify, false);
  flow.setNotify(true);
  assert.equal(state().notify, true);
  const success = flow.captureNotification();
  const build = browser.build();
  success(build);
  assert.equal(requests.length, 1);
  requests[0].resolve(envelope());
  await afterResponse();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(requests[1].options.body), { revision: 7, roomEpoch: openingCapability.roomEpoch, savedDigest: currentDigest });
  requests[1].resolve(envelope(receipt(), 201));
  await afterResponse();
  assert.equal(flow.captureNotification(), undefined);
  success(build);
  assert.equal(requests.length, 2);
  browser.saved(8, laterDigest);
  requests[2].resolve(envelope());
  await afterResponse();
  assert.equal(state().notify, true);
  success(build);
  assert.equal(requests.length, 3);
  const posted = flow.captureNotification()(browser.build());
  assert.equal(requests[3].options.method, 'POST');
  requests[3].resolve(envelope(receipt(8, laterDigest), 201));
  await posted;
  assert.equal(state().receipt.revision, 8);
  browser.reconnect({ ...openingCapability, roomEpoch: 'new_epoch' });
  assert.equal(state().notify, false);
  assert.equal(flow.captureNotification(), undefined);
});

test('a peer report, changed draft or withdrawn choice retires a pending success during the initial read', async t => {
  for (const reason of ['peer', 'edit', 'opt-out', 'lost-read']) {
    const browser = fixture();
    t.after(browser.flow.start());
    const { flow, requests } = browser;
    flow.setNotify(true);
    flow.captureNotification()(browser.build());
    if (reason === 'edit') browser.saved(7, undefined, 'changed');
    if (reason === 'opt-out') flow.setNotify(false);
    requests[0].resolve(reason === 'lost-read' ? new Response(null, { status: 503 }) : envelope(reason === 'peer' ? receipt() : null));
    await afterResponse();
    assert.equal(requests.length, 1);
    if (reason === 'lost-read') {
      const retry = flow.retry(browser.build());
      assert.equal(requests[1].options.method, undefined);
      requests[1].resolve(envelope());
      await retry;
      assert.equal(requests.length, 2);
    }
  }
});

test('changing the notification choice cannot publish a past build or bypass room privileges', async t => {
  for (const scope of [{ role: 'viewer' }, { role: 'commenter' }, { sharedAccess: true }, { synced: false }, { supported: false }]) {
    const browser = fixture(scope);
    t.after(browser.flow.start());
    browser.flow.setNotify(true);
    assert.equal(browser.flow.captureNotification(), undefined);
    assert.equal(browser.state().notify, false);
  }
  const browser = fixture();
  t.after(browser.flow.start());
  browser.requests[0].resolve(envelope());
  await afterResponse();
  const build = browser.build();
  browser.flow.setNotify(true);
  const stale = browser.flow.captureNotification();
  browser.flow.setNotify(false);
  browser.flow.setNotify(true);
  stale(build);
  const latest = browser.flow.captureNotification();
  browser.saved(7, undefined, 'changed');
  latest(build);
  assert.equal(browser.flow.captureNotification(), undefined);
  assert.equal(browser.requests.length, 1);
});
