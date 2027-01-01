import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { attachLatexAccountRooms } from '../../scripts/latex-account-rooms.mjs';
import { announceWorkspaceAccount, watchWorkspaceAccountChanges, workspaceAccountChangeKey,
  workspaceEmailVerificationCode } from '../../src/app/workspaceAccount.js';
import { workspaceAccountMessages, workspaceAccountProjectMessages } from '../../src/app/workspace-account-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { postAccountAiTask, postAccountAiTaskProposalReconsideration, readAccountAiTask, readAccountAiTaskProposal,
  readAccountAiTaskProposalEvidence, readAccountAiTasks } from '../../src/latex/accountAiTasks.js';
import { commenterReviewAccept, reviewQueueAccept } from '../../src/latex/accountEndpoint.js';
import { allowsLocalDraft, localDraftAccountGeneration, offlineLocalDraftAccount, readLocalDraftAccount,
  rememberLocalDraftAccount, verifyLocalDraftRoom } from '../../src/latex/accountLocalDrafts.js';
import { mergeCapacityResolutions, postAccountReview, readAccountReviewFeed, readAccountReviews, readCompileActivity,
  readReviewedThreadLocations } from '../../src/latex/accountReview.js';
import { connectAccountRoom, readAccountRoomAccess, readAccountRoomRefusal } from '../../src/latex/accountRoom.js';
import { accountRoomBinding, clearAccountRoomReloadFor, readAccountRoomDraftTarget, rememberAccountRoomReload } from '../../src/latex/accountRoomDraft.js';
import { accountRoomChunkBytes, accountRoomChunkType, accountRoomStateRequest } from '../../src/latex/accountRoomDelivery.js';
import { accountRoomPresenceProbe } from '../../src/latex/accountRoomLimits.js';
import { accountRoomConnectionLabel, pausedRoomMessages, roomAccessPendingSave, roomDraftLabel, roomEditingAccessEnded, roomHistoryChanged } from '../../src/latex/accountRoomCopy.js';
import { createAccountSnapshotSaver } from '../../src/latex/accountSave.js';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { reviewCapacityResolutionAccept, reviewEventLimit } from '../../src/latex/cloudReviewAudience.js';
import { reviewDecisionReasonLimit } from '../../src/latex/cloudReviewDecision.js';
import { compileReportDiagnosticsAccept } from '../../src/latex/compileReportDiagnostics.js';
import { projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { openReviewDraftStorage } from '../../src/latex/reviewDraftStorage.js';
import { overlappingRoomDraft, sameRevision } from '../../src/latex/versionRecovery.js';

const projectId = 'room-project';
const siteOrigin = 'https://account.example.test';
const options = { timeout: 5000 };
const probe = Buffer.from('Strata/checkpoint-v1');
const markedCheckpoint = {
  describe: () => ({ revision: 1, checkpointOwner: 'A'.repeat(43) }),
  save: () => assert.fail('Expected synchronization without a save.'),
};
const historyId = '3fce3b44-b643-451c-8027-979ca795d73d';
const replacementHistory = 'fe872c0a-409b-40b7-a19a-ad51488205aa';
const historyCheckpoint = { ...markedCheckpoint, describe: () => ({ ...markedCheckpoint.describe(), historyId }) };
const resumeProof = { expectedCheckpointOwner: markedCheckpoint.describe().checkpointOwner, expectedHistoryId: historyId };
const saved = {
  main: 'article.tex', title: 'Account manuscript', engine: 'pdflatex', regenerateBibliography: false,
  files: {
    'article.tex': '\\documentclass{article}\nSaved account manuscript.',
    'sections/results.tex': 'Nested result.',
    'figure.bin': new Uint8Array([0, 129, 255]),
  },
};

function draftStorage(t) {
  function storage() {
    const values = new Map();
    return {
      get length() { return values.size; },
      key: index => [...values.keys()][index] ?? null,
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    };
  }
  for (const [key, value] of Object.entries({ localStorage: storage(), sessionStorage: storage(), location: new URL(siteOrigin) })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  localStorage.setItem(workspaceAccountChangeKey, 'before-read');
}

test('normalizes eight local email-code digits without shortening or stripping pasted text', () => {
  for (const code of ['00123456', '٠٠١٢٣٤٥٦', '۰۰۱۲۳۴۵۶', '০০১২৩৪৫৬', '００１２３４５６', '٠0１۲৩4५๖']) {
    assert.equal(workspaceEmailVerificationCode(code), '00123456', code);
  }
  for (const code of ['0012345', '001234567', '٠٠١٢٣٤٥٦٧', '0012 3456', '0012-3456', '0012l456', '0012345⑥', '00123456\n', null]) {
    assert.equal(workspaceEmailVerificationCode(code), null, String(code));
  }
});

test('account changes reach each open listener once and still reach other tabs', async (t) => {
  draftStorage(t);
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  const peer = new BroadcastChannel('fellowera-account-session');
  const received = [];
  const observed = [];
  const reply = Promise.withResolvers();
  const stop = watchWorkspaceAccountChanges(event => received.push(event.detail ?? event.data));
  const keep = watchWorkspaceAccountChanges(event => {
    observed.push(event.detail ?? event.data);
    if (event.data === 'ack') reply.resolve();
  });
  t.after(() => {
    stop();
    keep();
    peer.close();
    if (prior) Object.defineProperty(globalThis, 'window', prior);
    else delete globalThis.window;
  });
  const announced = once(peer, 'message', { signal: AbortSignal.timeout(2_000) });
  announceWorkspaceAccount('changed');
  assert.deepEqual(received, ['changed']);
  assert.equal((await announced)[0].data, 'changed');
  stop();
  stop();
  peer.postMessage('ack');
  await Promise.race([reply.promise, delay(2_000, undefined, { ref: false, signal: t.signal })]);
  assert.deepEqual(received, ['changed']);
  assert.deepEqual(observed, ['changed', 'ack']);
});

test('draft watchers pair storage and broadcast in either order without suppressing later account changes', t => {
  draftStorage(t);
  const target = new EventTarget();
  let port;
  class Port extends EventTarget {
    constructor() { super(); port = this; }
    close() {}
  }
  for (const [name, value] of Object.entries({ window: target, BroadcastChannel: Port })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    });
  }
  const deliveries = [];
  const stop = watchWorkspaceAccountChanges(e => deliveries.push(e.type), { watchStorage: true });
  t.after(stop);
  const storage = newValue => target.dispatchEvent(Object.assign(new Event('storage'), { key: workspaceAccountChangeKey, newValue }));
  const broadcast = data => port.dispatchEvent(new MessageEvent('message', { data }));
  storage('first');
  broadcast({ accountChange: 'first' });
  broadcast({ accountChange: 'second' });
  storage('second');
  assert.deepEqual(deliveries, ['storage', 'message']);
  storage('third');
  storage('fourth');
  broadcast({ accountChange: 'third' });
  broadcast({ accountChange: 'fourth' });
  assert.deepEqual(deliveries.slice(2), ['storage', 'storage']);
  storage('owner-change');
  storage(null);
  broadcast(null);
  broadcast(null);
  assert.deepEqual(deliveries.slice(4), ['storage', 'storage', 'message', 'message']);
  stop();
  storage('later');
  broadcast({ accountChange: 'later' });
  assert.equal(deliveries.length, 8);
});

// Each case exercises several independent backoffs. Bound the test as a
// whole without giving a later request an almost-expired caller deadline.
test('the initial local draft account read retries one unavailable response with signed current scope', { timeout: 8_000 }, async (t) => {
  draftStorage(t);
  const signal = t.signal;
  const draft = { id: 'a'.repeat(48), accountDraftOwner: 'A'.repeat(43) };
  const checkpointOwner = 'S'.repeat(43);
  let reads = 0;
  const request = async (path, options) => {
    assert.equal(path, '/api/latex/auth/session?include=checkpoint-owner&draft-scope=1');
    assert.deepEqual(options, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
    if (++reads === 1) return new Response(null, { status: 503 });
    return Response.json({ signedIn: true, checkpointOwner, localDraftOwner: draft.accountDraftOwner });
  };
  const verified = await readLocalDraftAccount(signal, { retryUnavailable: true, request });
  assert.deepEqual(verified, { owner: draft.accountDraftOwner, checkpointOwner, generation: 'before-read' });
  assert.equal(reads, 2);
  assert.equal(allowsLocalDraft(draft, verified), true);
  rememberLocalDraftAccount(verified, draft.id);
  assert.deepEqual(offlineLocalDraftAccount(draft.id), { owner: draft.accountDraftOwner });
  assert.equal(offlineLocalDraftAccount('b'.repeat(48)), null);

  let bodyReads = 0;
  const afterInterruptedBody = await readLocalDraftAccount(signal, { retryUnavailable: true, async request() {
    if (++bodyReads === 1) return new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('The fixture response body stopped.')); },
    }));
    return Response.json({ signedIn: true, checkpointOwner, localDraftOwner: draft.accountDraftOwner });
  } });
  assert.deepEqual(afterInterruptedBody, verified);
  assert.equal(bodyReads, 2);

  const wrongOwner = 'B'.repeat(43);
  let wrongReads = 0;
  const changed = await readLocalDraftAccount(signal, {
    retryUnavailable: true,
    async request() {
      if (++wrongReads === 1) throw new TypeError('The fixture transport stopped.');
      return Response.json({ signedIn: true, checkpointOwner: 'T'.repeat(43), localDraftOwner: wrongOwner });
    },
  });
  assert.equal(wrongReads, 2);
  assert.equal(changed.owner, wrongOwner);
  assert.equal(changed.generation, localDraftAccountGeneration());
  assert.notEqual(changed.generation, verified.generation);
  assert.equal(allowsLocalDraft(draft, changed), false);
  assert.equal(offlineLocalDraftAccount(draft.id), null);
});

test('the local draft account read never derives online access from a cached or malformed scope', { timeout: 8_000 }, async (t) => {
  draftStorage(t);
  const signal = t.signal;
  const owner = 'A'.repeat(43);
  const draftId = 'a'.repeat(48);
  const verified = await readLocalDraftAccount(signal, {
    request: async () => Response.json({ signedIn: true, checkpointOwner: 'S'.repeat(43), localDraftOwner: owner }),
  });
  rememberLocalDraftAccount(verified, draftId);

  for (const [status, retryUnavailable, count] of [[503, true, 2], [503, false, 1], [401, true, 1], [403, true, 1], [429, true, 1]]) {
    let calls = 0;
    await assert.rejects(readLocalDraftAccount(signal, { retryUnavailable, async request() {
      calls++;
      return new Response(null, { status });
    } }), status === 503 ? { code: 'draft-account-unavailable' } : { message: 'Could not confirm the account for this draft.' });
    assert.equal(calls, count);
  }
  assert.deepEqual(offlineLocalDraftAccount(draftId), { owner });

  let malformedReads = 0;
  await assert.rejects(readLocalDraftAccount(signal, { retryUnavailable: true, async request() {
    malformedReads++;
    return Response.json({ signedIn: true, checkpointOwner: 'wrong-proof', localDraftOwner: owner });
  } }), { message: 'Could not confirm the account for this draft.' });
  assert.equal(malformedReads, 1);

  let invalidJsonReads = 0;
  await assert.rejects(readLocalDraftAccount(signal, { retryUnavailable: true, async request() {
    invalidJsonReads++;
    return new Response('{unclosed');
  } }), { name: 'SyntaxError' });
  assert.equal(invalidJsonReads, 1);

  let signOutReads = 0;
  assert.equal(await readLocalDraftAccount(signal, { retryUnavailable: true, async request() {
    return ++signOutReads === 1 ? new Response(null, { status: 503 }) : Response.json({ signedIn: false });
  } }), null);
  assert.equal(signOutReads, 2);
  assert.equal(offlineLocalDraftAccount(draftId), null);
});

test('the local draft account read rejects a stale account generation or an aborted late retry', async (t) => {
  draftStorage(t);
  for (const invalidation of ['account generation', 'caller signal']) {
    const entered = Promise.withResolvers();
    const held = Promise.withResolvers();
    const controller = new AbortController();
    let reads = 0;
    const reading = readLocalDraftAccount(controller.signal, { retryUnavailable: true, async request() {
      if (++reads === 1) return new Response(null, { status: 503 });
      entered.resolve();
      return held.promise;
    } });
    await entered.promise;
    if (invalidation === 'account generation') localStorage.setItem(workspaceAccountChangeKey, 'new-generation');
    else controller.abort();
    held.resolve(Response.json({ signedIn: true, checkpointOwner: 'S'.repeat(43), localDraftOwner: 'A'.repeat(43) }));
    await assert.rejects(reading, { name: 'AbortError' });
    assert.equal(reads, 2);
    assert.equal(localStorage.getItem('fellowera-latex-observed-draft-owner-v1'), null);
  }
});

test('consumes only an ordinary account entry when a persisted room is ready for reload', (t) => {
  const draftId = 'a'.repeat(48);
  const incoming = { scroll: { source: 12 }, other: ['preserved'] };
  const propertyNames = ['location', 'history'];
  const original = propertyNames.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  let address;
  let state;
  let writes = 0;
  const locationStub = { get href() { return address.href; } };
  const historyStub = {
    get state() { return state; },
    replaceState(next, _title, url) {
      const nextAddress = url === undefined ? address : new URL(url);
      assert.equal(nextAddress.origin, siteOrigin);
      state = next;
      address = nextAddress;
      writes++;
    },
  };
  Object.defineProperty(globalThis, 'location', { configurable: true, value: locationStub });
  Object.defineProperty(globalThis, 'history', { configurable: true, value: historyStub });
  t.after(() => propertyNames.forEach((name, index) => {
    if (original[index]) Object.defineProperty(globalThis, name, original[index]);
    else delete globalThis[name];
  }));

  address = new URL('/latex/?view=account&lang=fr&extra=source&extra=pdf', siteOrigin);
  state = incoming;
  rememberAccountRoomReload(draftId, { consumeAccountEntry: true });
  assert.equal(address.href, siteOrigin + '/latex/?lang=fr&extra=source&extra=pdf');
  assert.deepEqual(state, { ...incoming, strataLatexLiveDraft: draftId });
  assert.deepEqual(incoming, { scroll: { source: 12 }, other: ['preserved'] });
  assert.equal(writes, 1);
  clearAccountRoomReloadFor('b'.repeat(48));
  assert.equal(writes, 1);
  clearAccountRoomReloadFor(draftId);
  assert.deepEqual(state, incoming);
  assert.equal(address.search, '?lang=fr&extra=source&extra=pdf');
  assert.equal(writes, 2);

  const replacement = 'b'.repeat(48);
  rememberAccountRoomReload(replacement);
  clearAccountRoomReloadFor(draftId);
  assert.deepEqual(state, { ...incoming, strataLatexLiveDraft: replacement });
  const pauseMarker = { mode: 'idle-pause', version: 1, id: draftId, projectId, roomEpoch: historyId,
    offerId: replacementHistory, generation: 1, revision: 3 };
  state = { ...incoming, strataLatexLiveDraft: pauseMarker };
  clearAccountRoomReloadFor(draftId);
  assert.equal(state.strataLatexLiveDraft, pauseMarker);

  for (const path of [
    '/latex/?lang=en',
    '/latex/?view=invite&lang=en',
    '/latex/?view=shared&project=remote&lang=en',
    '/latex/?view=account&lang=zh#project-invitation=link',
    '/latex/?view=account&lang=ar#project-share=link',
    '/latex/?view=account&view=invite&lang=en',
    '/latex/?view=account&view=account&lang=en',
  ]) {
    address = new URL(path, siteOrigin);
    state = incoming;
    rememberAccountRoomReload(draftId, { consumeAccountEntry: true });
    assert.equal(address.href, siteOrigin + path);
    assert.deepEqual(state, { ...incoming, strataLatexLiveDraft: draftId });
  }

  address = new URL('/latex/?view=account&lang=en', siteOrigin);
  state = incoming;
  rememberAccountRoomReload(draftId);
  assert.equal(address.search, '?view=account&lang=en');
  rememberAccountRoomReload(draftId, { consumeAccountEntry: true });
  assert.equal(address.search, '?lang=en');
  assert.deepEqual(state, { ...incoming, strataLatexLiveDraft: draftId });
});

const reloadSessionPath = '/api/latex/auth/session?include=checkpoint-owner';
const reloadProjectPath = '/api/latex/projects/' + projectId;

async function roomDraftTarget(t) {
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('/latex/', siteOrigin) });
  t.after(() => {
    if (location) Object.defineProperty(globalThis, 'location', location);
    else delete globalThis.location;
  });
  const checkpointOwner = resumeProof.expectedCheckpointOwner;
  const binding = await accountRoomBinding(projectId, { checkpointOwner, historyId });
  const draft = { readAccountRoom: async () => binding };
  const project = { id: projectId, role: 'editor', format: 'yjs-v1', revision: 7, committedAt: null };
  const session = (owner = checkpointOwner) => Response.json({ signedIn: true, checkpointOwner: owner });
  return { draft, project, checkpointOwner, session };
}

function roomTargetResponses(...responses) {
  const calls = [];
  const request = async (path, options) => {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.method ?? 'GET', 'GET');
    calls.push(path);
    assert.ok(responses.length, 'Unexpected additional account read.');
    return responses.shift();
  };
  return { calls, request };
}

test('retries a transient room draft preflight once and revalidates the original signed target', async (t) => {
  const { draft, project, checkpointOwner, session } = await roomDraftTarget(t);
  const unavailable = () => Response.json({ error: 'temporarily-unavailable' }, { status: 503 });
  const initialSession = roomTargetResponses(unavailable(), session(), Response.json(project));
  const initialProject = roomTargetResponses(session(), unavailable(), session(), Response.json(project));
  for (const [service, expectedPaths] of [
    [initialSession, [reloadSessionPath, reloadSessionPath, reloadProjectPath]],
    [initialProject, [reloadSessionPath, reloadProjectPath, reloadSessionPath, reloadProjectPath]],
  ]) {
    const target = await readAccountRoomDraftTarget(draft, t.signal, {
      request: service.request, retryTransient: true, minimumRevision: project.revision - 1,
    });
    assert.deepEqual(target, { project, checkpointOwner, historyId });
    assert.deepEqual(service.calls, expectedPaths);
  }
  const exhausted = roomTargetResponses(session(), unavailable(), session(), unavailable());
  await assert.rejects(readAccountRoomDraftTarget(draft, t.signal, { request: exhausted.request, retryTransient: true }), {
    code: 'room-resume-unavailable',
  });
  assert.deepEqual(exhausted.calls, [reloadSessionPath, reloadProjectPath, reloadSessionPath, reloadProjectPath]);

  const oneRead = roomTargetResponses(unavailable());
  await assert.rejects(readAccountRoomDraftTarget(draft, t.signal, { request: oneRead.request }), {
    code: 'room-resume-unavailable',
  });
  assert.deepEqual(oneRead.calls, [reloadSessionPath]);
});

test('restarts the signed draft preflight once when a project body is interrupted after headers', async t => {
  const { draft, project, session } = await roomDraftTarget(t);
  const interrupted = (status = 200) => new Response(new ReadableStream({
    pull(stream) { stream.error(new TypeError('Connection dropped during the project read.')); },
  }), { status });
  const read = service => readAccountRoomDraftTarget(draft, t.signal, { request: service.request, retryTransient: true });
  const twice = [reloadSessionPath, reloadProjectPath, reloadSessionPath, reloadProjectPath];
  const recovered = roomTargetResponses(session(), interrupted(), session(), Response.json(project));
  assert.deepEqual((await read(recovered)).project, project);
  assert.deepEqual(recovered.calls, twice);
  const exhausted = roomTargetResponses(session(), interrupted(), session(), interrupted());
  await assert.rejects(read(exhausted), { code: 'room-resume-unavailable' });
  assert.deepEqual(exhausted.calls, twice);

  const switched = roomTargetResponses(session(), interrupted(), session('B'.repeat(43)));
  assert.equal(await read(switched), null);
  assert.deepEqual(switched.calls, twice.slice(0, 3));
  for (const response of [interrupted(403), new Response('malformed')]) {
    const terminal = roomTargetResponses(session(), response);
    await assert.rejects(read(terminal), { code: 'share-unavailable', status: response.status });
    assert.deepEqual(terminal.calls, twice.slice(0, 2));
  }
});

test('draft reads honor a short busy interval and recheck the session before the project', async t => {
  const { draft, project, session } = await roomDraftTarget(t);
  const busy = Response.json({ error: 'account-storage-busy' }, { status: 503, headers: { 'Retry-After': '1' } });
  const service = roomTargetResponses(session(), busy, session(), Response.json(project));
  const times = [];
  const result = await readAccountRoomDraftTarget(draft, t.signal, { retryTransient: true, request(...args) {
    times.push(performance.now());
    return service.request(...args);
  } });
  assert.deepEqual(result.project, project);
  assert.deepEqual(service.calls, [reloadSessionPath, reloadProjectPath, reloadSessionPath, reloadProjectPath]);
  assert.ok(times[2] - times[1] >= 980);
});

test('a long Retry-After does not cause a second admission attempt from any draft read', async t => {
  draftStorage(t);
  const { draft, session } = await roomDraftTarget(t);
  const busy = () => new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
  const local = roomTargetResponses(busy());
  await assert.rejects(readLocalDraftAccount(t.signal, { request: local.request, retryUnavailable: true }),
    { code: 'draft-account-unavailable' });
  assert.equal(local.calls.length, 1);
  for (const responses of [[busy()], [session(), busy()]]) {
    const service = roomTargetResponses(...responses);
    await assert.rejects(readAccountRoomDraftTarget(draft, t.signal, { request: service.request, retryTransient: true }),
      { code: 'room-resume-unavailable' });
    assert.equal(service.calls.length, responses.length);
  }
});

test('leaving a draft during server backoff cancels the retry and preserves the reason', async t => {
  const { draft } = await roomDraftTarget(t);
  const controller = new AbortController();
  const reason = new DOMException('Changed projects.', 'AbortError');
  let calls = 0;
  const target = readAccountRoomDraftTarget(draft, controller.signal, { retryTransient: true, request() {
    if (++calls === 1) setTimeout(() => controller.abort(reason), 30);
    return new Response(null, { status: 503, headers: { 'Retry-After': '1' } });
  } });
  await assert.rejects(target, error => error === reason);
  assert.equal(calls, 1);
});

test('a denied or changed signed account or project yields no room draft target', async (t) => {
  const { draft, project, session } = await roomDraftTarget(t);
  const unauthorized = roomTargetResponses(Response.json({}, { status: 401 }));
  const accountChanged = roomTargetResponses(session(), Response.json({}, { status: 503 }), session('B'.repeat(43)));
  const projectChanged = roomTargetResponses(session(), Response.json({ ...project, id: 'another-room' }));
  for (const [service, expectedPaths] of [
    [unauthorized, [reloadSessionPath]],
    [accountChanged, [reloadSessionPath, reloadProjectPath, reloadSessionPath]],
    [projectChanged, [reloadSessionPath, reloadProjectPath]],
  ]) {
    const result = await readAccountRoomDraftTarget(draft, t.signal, { request: service.request, retryTransient: true });
    assert.equal(result, null);
    assert.deepEqual(service.calls, expectedPaths);
  }

  const forbidden = roomTargetResponses(session(), Response.json({ error: 'forbidden' }, { status: 403 }));
  await assert.rejects(readAccountRoomDraftTarget(draft, t.signal, { request: forbidden.request, retryTransient: true }), {
    code: 'forbidden', status: 403,
  });
  assert.deepEqual(forbidden.calls, [reloadSessionPath, reloadProjectPath]);
});

test('aborted or expired room draft preflight cannot use a late project response', options, async (t) => {
  const { draft, project, session } = await roomDraftTarget(t);
  for (const [name, lateResponse] of [
    ['AbortError', Response.json(project)],
    ['TimeoutError', Response.json({}, { status: 503 })],
  ]) {
    const controller = new AbortController();
    const requested = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const calls = [];
    const request = async (path, { signal }) => {
      assert.equal(signal, controller.signal);
      calls.push(path);
      if (path === reloadSessionPath) return session();
      assert.equal(path, reloadProjectPath);
      requested.resolve();
      return reply.promise;
    };
    const pending = readAccountRoomDraftTarget(draft, controller.signal, { request, retryTransient: true });
    await requested.promise;
    const reason = new DOMException('Interrupted room draft preflight.', name);
    controller.abort(reason);
    reply.resolve(lateResponse);
    await assert.rejects(pending, error => error === reason);
    assert.deepEqual(calls, [reloadSessionPath, reloadProjectPath]);
  }
});

test('room draft preflight preserves an abort while matching the signed owner', options, async (t) => {
  const { draft, session } = await roomDraftTarget(t);
  const hashing = Promise.withResolvers();
  const digest = Promise.withResolvers();
  t.mock.method(crypto.subtle, 'digest', () => {
    hashing.resolve();
    return digest.promise;
  });
  const service = roomTargetResponses(session('B'.repeat(43)));
  const controller = new AbortController();
  const pending = readAccountRoomDraftTarget(draft, controller.signal, { request: service.request, retryTransient: true });
  await hashing.promise;
  controller.abort();
  digest.resolve(new ArrayBuffer(32));
  await assert.rejects(pending, error => error === controller.signal.reason);
  assert.deepEqual(service.calls, [reloadSessionPath]);
});

test('provides account, invitation and direct sharing messages in all external workspace languages', () => {
  const external = webLocales.filter(({ id }) => id !== 'en' && id !== 'zh');
  const referenceKeys = Object.keys(workspaceAccountMessages('fr')).sort();
  const roomFull = 'The live room is full. Try again later or open a local copy.';
  const verificationRecovery = [
    'A browser extension or a work or school network may be blocking verification. Try a different browser or network.',
    'You can also sign in with Google.',
  ];
  const coreKeys = [
    'Verified email', 'Send verification code', 'Verification code', 'Resend code', 'Change sign-in email',
    'Connect Google', 'Sign in with password', 'Sign in with an email code', 'Create an account', 'Forgot password?', 'Reset password',
    'Retry human verification', 'The human verification could not be completed.',
    ...verificationRecovery,
    'Online projects', 'Open online', 'Continue online', 'Open a local copy', 'You can edit this project online.',
    'Continue with the draft open in this browser.', 'Only the owner can invite people.',
    'Project link revoked.', 'Confirm removal', 'Copy project token', 'Copy project prompt', 'AI assistant access has expired.', 'Snapshot format',
    'Online room members ({count})', 'You', 'Showing {shown} of {count}', 'Commenter', roomFull,
  ];
  for (const key of coreKeys) assert.ok(referenceKeys.includes(key), key);
  const slots = message => [...message.matchAll(/\{([a-z]+)\}/gu)].map(match => match[1]).sort();
  assert.equal(external.length, 28);
  for (const { id } of external) {
    const copy = workspaceAccountMessages(id);
    assert.deepEqual(Object.keys(copy).sort(), referenceKeys, id);
    for (const [key, value] of Object.entries(copy)) {
      assert.ok(typeof value === 'string' && value.trim() && value.isWellFormed(), `${id}: ${key}`);
      assert.deepEqual(slots(value), slots(key), `${id}: ${key}`);
      if (key.includes('invite@fellowera.com')) assert.ok(value.includes('invite@fellowera.com'), id);
      if (/^[0-9]+ (?:hours?|days)$/u.test(key)) {
        const [amount, unit] = key.split(' ');
        assert.equal(value, new Intl.NumberFormat(id, { style: 'unit', unit: unit.replace(/s$/u, ''), unitDisplay: 'long' }).format(Number(amount)), id);
      }
    }
    assert.notEqual(copy['Resend code'], 'Resend code', id);
    assert.notEqual(copy['Online room members ({count})'], 'Online room members ({count})', id);
    assert.notEqual(copy.Commenter, 'Commenter', id);
    assert.notEqual(copy[roomFull], roomFull, id);
    for (const key of verificationRecovery) assert.notEqual(copy[key], key, id);
  }
  const german = workspaceAccountMessages('de');
  assert.equal(german['Open online'], 'Online öffnen');
  assert.equal(german['Continue online'], 'Online fortfahren');
  assert.equal(workspaceAccountMessages('fr')['Verified email'], 'Adresse e-mail vérifiée');
  assert.equal(workspaceAccountMessages('fr')['Change sign-in email'], 'Modifier l’adresse e-mail de connexion');
  assert.equal(workspaceAccountMessages('fr')['Confirm removal'], 'Confirmer le retrait');
  assert.equal(workspaceAccountMessages('ar')['Verification code'], 'رمز التحقق');
  assert.equal(workspaceAccountMessages('ar')['Check the password and try again.'], 'تحقق من كلمة المرور وحاول مرة أخرى.');
  assert.equal(workspaceAccountMessages('ja')['Project link revoked.'], 'プロジェクトのリンクを無効にしました。');
  assert.deepEqual(workspaceAccountMessages('en'), {});
  assert.deepEqual(workspaceAccountMessages('zh'), {});
  assert.deepEqual(workspaceAccountMessages('unknown'), {});
  assert.deepEqual(workspaceAccountMessages('toString'), {});
});

test('localizes cloud project creation and retry messages throughout the account catalog', () => {
  const creation = [
    'New cloud project', 'Cloud project created.', 'Project name', 'Checking your last creation request…',
    'Creating cloud project…', 'The last creation is unconfirmed. Retry to check the result.',
    'Keep this tab open to retain the creation request.', 'Retry project creation', 'Enter a valid project name.',
    'The daily cloud save limit has been reached.', 'The shared daily cloud save limit has been reached.',
    'Cloud storage is full.', 'The earlier request used a different name. Start a new project.',
    'Your sign-in changed. Open online projects again.', 'Project creation is unconfirmed. Retry to check the same request.',
  ];
  for (const { id } of webLocales) {
    if (id === 'en' || id === 'zh') continue;
    const copy = workspaceAccountProjectMessages(id);
    for (const key of creation) {
      const label = copy[key];
      assert.ok(typeof label === 'string' && label.trim() && label.isWellFormed(), id + ': ' + key);
      assert.notEqual(label, key, id);
    }
  }
});

test('labels editing access loss, retained room drafts and paused collaboration in each workbench language', () => {
  const englishPause = {
    retryAt: 'Server busy. Reconnecting at {time}.',
    paused: 'Collaboration paused',
    waking: 'Continuing collaboration…',
    resume: 'Continue collaboration',
    waiting: 'Live editing is full. Retrying…',
    busy: 'No live editing slots are available. Try again shortly.',
    serviceBusy: 'Live editing is busy. Try again shortly.',
    serviceWaiting: 'Live editing is busy. Retrying…',
    localDraft: 'You can keep editing the local draft in this browser.',
    saveLocalDraft: 'Save your local draft before continuing collaboration.',
    checkAccess: 'Could not continue collaboration. Check the original account and project access, then try again.',
  };
  assert.equal(webLocales.length, 30);
  for (const { id, tag, dir } of webLocales) {
    for (const message of [roomDraftLabel, roomEditingAccessEnded, roomHistoryChanged, roomAccessPendingSave]) {
      const value = message(tag);
      assert.ok(value?.trim() && value.isWellFormed(), id);
      if (id !== 'en') assert.notEqual(value, message('en'), id);
    }
    const pause = pausedRoomMessages(tag);
    assert.deepEqual(Object.keys(pause), Object.keys(englishPause), id);
    for (const [key, value] of Object.entries(pause)) {
      assert.ok(typeof value === 'string' && value.length > 0 && value.trim() === value && value.isWellFormed(), `${id}: ${key}`);
      if (id !== 'en') assert.notEqual(value, englishPause[key], `${id}: ${key}`);
      if (dir === 'rtl') {
        assert.match(value, id === 'he' ? /\p{Script=Hebrew}/u : /\p{Script=Arabic}/u, `${id}: ${key}`);
        assert.doesNotMatch(value, /[\u202a-\u202e\u2066-\u2069]/u, `${id}: ${key}`);
      }
    }
    assert.equal(accountRoomConnectionLabel({ status: 'offline', issue: 'room-full' }, null, tag), pause.waiting);
    assert.equal(accountRoomConnectionLabel({ status: 'offline', issue: 'room-busy' }, null, tag), pause.serviceWaiting);
    assert.notEqual(pause.serviceBusy, pause.busy);
    assert.notEqual(pause.serviceWaiting, pause.waiting);
    const retryState = Date.now() + 48 * 3600_000;
    const retry = accountRoomConnectionLabel({ status: 'offline', retryState }, null, tag);
    const time = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium' }).format(retryState);
    assert.equal(pause.retryAt.split('{time}').length, 2, id);
    assert.equal(retry, pause.retryAt.replace('{time}', time), id);
    assert.notEqual(accountRoomConnectionLabel({ status: 'offline', retryState, compact: true }, null, tag), pause.waiting);
    assert.ok(pause.waking.endsWith('…'), id);
    for (const status of ['paused', 'waking']) {
      const translate = () => assert.fail('The idle-room labels use the resolved workbench locale.');
      assert.equal(accountRoomConnectionLabel({ status, issue: 'local-draft-unavailable' }, translate, tag), pause[status], id);
    }
  }
  assert.deepEqual(pausedRoomMessages('en-US'), englishPause);
  assert.deepEqual(pausedRoomMessages('xx-XX'), englishPause);
  assert.equal(roomAccessPendingSave('xx-XX'), roomAccessPendingSave('en'));
  assert.deepEqual(pausedRoomMessages('zh-TW'), pausedRoomMessages('zh-Hant'));
  assert.deepEqual(pausedRoomMessages('tl-PH'), pausedRoomMessages('fil-PH'));
  assert.equal(roomDraftLabel('zh-CN'), '协作草稿');
  assert.equal(roomEditingAccessEnded('zh-Hant'), '你對此專案的編輯權限已失效。');
  assert.equal(roomEditingAccessEnded('ar'), 'لم يعد لديك إذن بتعديل هذا المشروع.');
});

test('labels a confirmed account room recovery as read only', () => {
  const translate = (_, english) => english;
  for (const compact of [false, true]) {
    assert.equal(accountRoomConnectionLabel({ status: 'offline', issue: 'project-recovery-read-only', compact }, translate, 'en'), 'Read only');
  }
  const chinese = value => value;
  assert.equal(accountRoomConnectionLabel({ status: 'offline', issue: 'project-recovery-read-only' }, chinese, 'zh'), '只读');
  assert.equal(accountRoomConnectionLabel({ status: 'offline', compact: true }, translate, 'en'), 'Room offline');
});

test('the build policy scopes account access to the selected public and private entries', async (t) => {
  const names = ['STRATA_PUBLIC_RELEASE', 'STRATA_LATEX_ACCOUNT_PREVIEW', 'STRATA_LATEX_ACCOUNT_API_ORIGIN', 'FELLOWERA_PUBLIC_ACCOUNT'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  process.env.STRATA_LATEX_ACCOUNT_PREVIEW = '1';
  delete process.env.FELLOWERA_PUBLIC_ACCOUNT;
  process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN = 'https://api.example.test:4971/';
  const { loadConfigFromFile } = await import('vite');
  const path = fileURLToPath(new URL('../../vite.config.js', import.meta.url));
  async function preset(release) {
    process.env.STRATA_PUBLIC_RELEASE = release;
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, path, undefined, 'silent', undefined, 'runner');
    return loaded.config;
  }

  async function tags(config, path) {
    const plugin = config.plugins.find((entry) => entry.name === 'document-content-policy');
    const entries = await plugin.transformIndexHtml.handler('', { path });
    return Object.fromEntries(entries.map(({ attrs }) => [attrs.name ?? attrs['http-equiv'], attrs.content]));
  }
  const connectSources = (policy) => policy['Content-Security-Policy'].match(/connect-src ([^;]+);/u)[1].split(' ');
  const challenge = 'https://challenges.cloudflare.com';
  const challengeSources = (policy, latex = false) => {
    const csp = policy['Content-Security-Policy'];
    const script = csp.match(/script-src ([^;]+);/u)[1].split(' ');
    const frame = csp.match(/frame-src ([^;]+);/u)?.[1].split(' ') ?? [];
    const bootstrap = /^'sha256-[A-Za-z0-9+/]{43}='$/u;
    assert.equal(script.filter(source => bootstrap.test(source)).length, Number(latex));
    return { script: script.filter(source => !bootstrap.test(source)), frame };
  };
  const localScripts = ["'self'", "'wasm-unsafe-eval'"];

  const preview = await preset('0');
  const previewLatex = await tags(preview, '/latex/index.html');
  const previewSite = await tags(preview, '/index.html');
  assert.equal(preview.define.__STRATA_LATEX_ACCOUNT_API_ORIGIN__, '"https://api.example.test:4971"');
  assert.equal(previewLatex['strata-collaboration'], 'account-preview');
  assert.deepEqual(connectSources(previewLatex), ["'self'", 'http://127.0.0.1:*', 'data:',
    'https://packages.siglum.org', 'https://api.example.test:4971', 'wss://api.example.test:4971', 'https://raw.githubusercontent.com']);
  assert.deepEqual(connectSources(previewSite), ["'self'", 'http://127.0.0.1:*']);
  assert.deepEqual(challengeSources(previewLatex, true), { script: [...localScripts, challenge], frame: [challenge] });
  assert.deepEqual(challengeSources(previewSite), { script: localScripts, frame: ['blob:'] });

  const released = await preset('1');
  const releasedLatex = await tags(released, '/latex/index.html');
  assert.equal(released.define.__STRATA_LATEX_ACCOUNT_PREVIEW__, 'false');
  assert.equal(released.define.__STRATA_LATEX_ACCOUNT_API_ORIGIN__, 'null');
  assert.equal(releasedLatex['strata-collaboration'], 'local-only');
  assert.deepEqual(connectSources(releasedLatex), ["'self'", 'http://127.0.0.1:*', 'data:', 'https://packages.siglum.org']);
  assert.deepEqual(challengeSources(releasedLatex, true), { script: localScripts, frame: [] });

  process.env.FELLOWERA_PUBLIC_ACCOUNT = '1';
  const publicAccount = await preset('1');
  const accountLatex = await tags(publicAccount, '/latex/index.html');
  const accountSite = await tags(publicAccount, '/index.html');
  assert.equal(publicAccount.define.__STRATA_LATEX_ACCOUNT_PREVIEW__, 'false');
  assert.equal(publicAccount.define.__STRATA_FELLOWERA_PUBLIC_ACCOUNT__, 'true');
  assert.equal(accountLatex['strata-collaboration'], 'account-enabled');
  assert.deepEqual(challengeSources(accountLatex, true), { script: [...localScripts, challenge], frame: [challenge] });
  assert.deepEqual(challengeSources(accountSite), { script: [...localScripts, challenge], frame: ['blob:', challenge] });
  assert.deepEqual(connectSources(accountSite), ["'self'", 'http://127.0.0.1:*', 'https://api.example.test:4971']);
  assert.deepEqual(connectSources(accountLatex), ["'self'", 'http://127.0.0.1:*', 'data:',
    'https://packages.siglum.org', 'https://api.example.test:4971', 'wss://api.example.test:4971', 'https://raw.githubusercontent.com']);
});

function frameKind(data) {
  if (typeof data === 'string') return JSON.parse(data).type;
  const bytes = Buffer.from(data);
  if (bytes.equals(probe)) return 'discovery';
  if (bytes.equals(Buffer.from(accountRoomPresenceProbe))) return 'presence-discovery';
  if (bytes[0] === accountRoomChunkType) return 'delivery-chunk';
  if (bytes.length === 1 && bytes[0] === accountRoomStateRequest) return 'request-state-vector';
  return bytes[0] === 0 ? ['state-vector', 'state-update', 'edit'][bytes[1]] : 'other';
}

async function fixture(t, { stall = false, checkpoint, maxClientsPerRoom, maxMessageBytes, presenceMember, readRoomAdmission,
  readRoomAccess, quotaRoomAccess, gateUpgrade, discoveryDelay, projectContents = saved } = {}) {
  const server = createServer();
  const attempts = [];
  const membershipReads = [];
  const membership = Promise.withResolvers();
  const membershipStarted = Promise.withResolvers();
  const discoveryStarted = Promise.withResolvers();
  const pending = new Set();
  const documents = [];
  const connections = [];
  const source = new Y.Doc();
  putProject(source, projectContents);
  source.getMap('comments').set('review', 'Shared review');
  const stored = Y.encodeStateAsUpdate(source);
  source.destroy();

  let memberRole = 'editor';
  let unavailable = false;
  let withholdDiscovery = false;
  let heldMembership;
  server.on('request', (request, response) => {
    if (readRoomAdmission && request.method === 'GET' && request.url === `/api/latex/projects/${projectId}/membership?include=room-admission`) {
      return readRoomAdmission(request, response, rooms);
    }
    if (readRoomAccess && request.method === 'GET' && request.url === `/api/latex/projects/${projectId}/membership?include=room-access`) {
      return readRoomAccess(request, response);
    }
    if (request.method !== 'GET' || request.url !== '/api/latex/projects/' + projectId + '/membership') {
      return response.writeHead(404).end();
    }
    membershipStarted.resolve();
    void Promise.resolve(heldMembership?.promise).then(() => {
      const status = unavailable ? 503 : memberRole ? 200 : 404;
      membershipReads.push(status);
      membership.resolve(status);
      if (!response.destroyed) response.writeHead(status, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(status === 200 ? { id: 'M'.repeat(43), role: memberRole, displayName: null }
          : { error: status === 404 ? 'not-found' : 'unavailable' }));
    });
  });
  const rooms = stall ? null : attachLatexAccountRooms(server, {
    siteOrigin, checkpoint, maxClientsPerRoom, maxMessageBytes, presenceMember, quotaRoomAccess, loadRoom: () => stored,
    authorize: (request, id) => !unavailable && memberRole === 'editor' && id === projectId && request.headers.cookie === 'fixture-session=signed-in',
  });
  if (stall) server.on('upgrade', (_request, socket) => {
    pending.add(socket);
    socket.once('close', () => pending.delete(socket));
  });
  if (gateUpgrade) {
    const upgradeRoom = server.listeners('upgrade')[0];
    server.off('upgrade', upgradeRoom);
    server.on('upgrade', (request, socket, head) => {
      pending.add(socket);
      socket.once('close', () => pending.delete(socket));
      gateUpgrade(socket, () => {
        if (pending.delete(socket)) upgradeRoom(request, socket, head);
      });
    });
  }
  const listening = once(server, 'listening', { signal: t.signal });
  server.listen(0, '127.0.0.1');
  await listening;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  Object.defineProperty(globalThis, 'location', { value: { origin }, configurable: true });
  Object.defineProperty(globalThis, 'WebSocket', {
    value: class extends WebSocket {
      constructor(url, protocols) {
        super(url, protocols, { headers: { Origin: siteOrigin, Cookie: 'fixture-session=signed-in' } });
        this.trace = [];
        const attempt = { url, socket: this, trace: this.trace };
        attempts.push(attempt);
        this.on('upgrade', () => { attempt.httpStatus = 101; });
        this.on('error', (error) => {
          const rejected = /^Unexpected server response: (\d{3})$/u.exec(error.message);
          if (rejected) attempt.httpStatus = Number(rejected[1]);
        });
        this.addEventListener('message', (event) => this.trace.push(['received', frameKind(event.data)]));
      }
      send(data, ...options) {
        const kind = frameKind(data);
        this.trace.push(['sent', kind]);
        if (kind === 'discovery') discoveryStarted.resolve(this);
        if (withholdDiscovery && kind === 'discovery') return;
        const holdFor = kind === 'discovery' && discoveryDelay?.(attempts.length);
        if (holdFor) {
          const timer = setTimeout(() => {
            if (this.readyState === WebSocket.OPEN) super.send(data, ...options);
          }, holdFor);
          this.once('close', () => clearTimeout(timer));
          return;
        }
        return super.send(data, ...options);
      }
      close(...args) {
        if (this.readyState === WebSocket.OPEN) {
          this.releasedBeforeClose = this.onopen === null && this.onmessage === null;
        }
        return super.close(...args);
      }
    },
    configurable: true,
  });
  t.after(async () => {
    heldMembership?.resolve();
    for (const connection of connections) connection.close();
    for (const doc of documents) doc.destroy();
    for (const socket of pending) socket.destroy();
    rooms?.close();
    if (readRoomAdmission || readRoomAccess) server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
    Object.defineProperty(globalThis, 'WebSocket', originalWebSocket);
  });

  function document() {
    const doc = new Y.Doc();
    projectMaps(doc);
    documents.push(doc);
    return doc;
  }
  function connect(doc, report, settings) {
    const connection = connectAccountRoom(doc, projectId, report, settings);
    connections.push(connection);
    return connection;
  }
  return { origin, attempts, document, connect, rooms, membership: membership.promise, membershipStarted: membershipStarted.promise,
    discoveryStarted: discoveryStarted.promise, membershipReads,
    holdMembership() { heldMembership = Promise.withResolvers(); return heldMembership.resolve; },
    setEditor(value) { memberRole = value ? 'editor' : null; },
    setMemberRole(role) { memberRole = role; },
    setUnavailable(value) { unavailable = value; },
    notifyReview(eventId) { rooms?.notifyReview(projectId, eventId); },
    notifyAiTask(taskId) { rooms?.notifyAiTask(projectId, taskId); },
    withholdDiscovery(value = true) { withholdDiscovery = value; } };
}

function whenStatus(connection, expected) {
  if (connection.getStatus() === expected) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = connection.subscribe((status) => {
      if (status !== expected) return;
      unsubscribe();
      resolve();
    });
  });
}

function recoveryRecorder(doc) {
  const saved = [];
  const errors = [];
  const recovery = {
    captureDraft(base) {
      const before = snapshot(doc);
      return () => {
        const after = snapshot(doc);
        if (sameRevision(before, after)) return;
        const overlaps = base && overlappingRoomDraft(base.files, before.files, after.files);
        return Promise.resolve({ kind: 'incoming', base, before, after, overlaps });
      };
    },
    saveDraft: () => Promise.resolve({ kind: 'offline', before: snapshot(doc) }),
    restored: (entry) => saved.push(entry),
    failed: (error) => errors.push(error),
  };
  return { recovery, saved, errors };
}

function checkpointReady({ checkpoint }, signal) {
  return checkpoint.getCapability() ?? new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const unsubscribe = checkpoint.subscribe(() => {
      if (checkpoint.getCapability() === undefined) return;
      unsubscribe();
      signal.removeEventListener('abort', abort);
      resolve(checkpoint.getCapability());
    });
  });
}

function restoreRoom(t) {
  return fixture(t, {
    checkpoint: { ...historyCheckpoint, describe: () => ({ ...historyCheckpoint.describe(), retainedDownloads: true }) },
    presenceMember: () => ({ id: 'M'.repeat(43), role: 'owner', displayName: 'Named owner' }),
  });
}

test('a restore waits for the live room delta even when the saved revision and state vector did not change', options, async t => {
  const service = await restoreRoom(t);
  const author = service.document(), peer = service.document();
  const owner = service.connect(author);
  await owner.ready;
  await checkpointReady(owner, t.signal);
  await service.connect(peer).ready;
  const vector = Y.encodeStateVector(author);
  const socket = service.attempts[0].socket;
  const emit = socket.emit.bind(socket);
  const edit = Promise.withResolvers();
  t.mock.method(socket, 'emit', (event, ...args) => {
    if (event === 'message' && args[1] && frameKind(args[0]) === 'edit') {
      // Model a coalesced update. Only the next differential sync can deliver it.
      edit.resolve();
      return true;
    }
    return emit(event, ...args);
  });
  const shared = projectMaps(peer).files.get('sections/results.tex');
  shared.delete(0, shared.length);
  await edit.promise;
  assert.equal(snapshot(author).files['sections/results.tex'], 'Nested result.');
  assert.equal(await owner.checkpoint.syncBeforeRestore(t.signal), true);
  assert.equal(snapshot(author).files['sections/results.tex'], '');
  assert.deepEqual(Y.encodeStateVector(author), vector);
  assert.equal(owner.checkpoint.getCapability().revision, 1);
});

test('a cancelled restore cannot lend its in-flight reply to a new confirmation', options, async t => {
  const service = await restoreRoom(t);
  const owner = service.connect(service.document());
  await owner.ready;
  await checkpointReady(owner, t.signal);
  const socket = service.attempts[0].socket;
  const emit = socket.emit.bind(socket);
  const replies = [];
  const intercept = t.mock.method(socket, 'emit', (event, ...args) => {
    if (event === 'message' && !args[1] && JSON.parse(args[0].toString()).type === 'restore-sync-result') {
      replies.push(() => emit(event, ...args));
      return true;
    }
    return emit(event, ...args);
  });
  const controller = new AbortController();
  const pending = owner.checkpoint.syncBeforeRestore(controller.signal);
  while (!replies.length) await delay(2, undefined, { signal: t.signal });
  controller.abort();
  assert.equal(await pending, false);
  const next = owner.checkpoint.syncBeforeRestore(t.signal);
  while (replies.length < 2) await delay(2, undefined, { signal: t.signal });
  replies[0]();
  const result = await Promise.race([next, delay(20, 'pending')]);
  assert.equal(result, 'pending');
  replies[1]();
  assert.equal(await next, true);
  intercept.mock.restore();
  const closing = owner.checkpoint.syncBeforeRestore(t.signal);
  owner.close();
  assert.equal(await closing, false);
});

test('a negotiated review cursor reaches its subscriber without changing the source replica', options, async (t) => {
  const service = await fixture(t, { checkpoint: markedCheckpoint });
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  await checkpointReady(connection, t.signal);

  const received = Promise.withResolvers();
  const ids = [];
  const unsubscribe = connection.subscribeReviewChange((id) => { ids.push(id); received.resolve(); });
  service.notifyReview(4);
  await received.promise;
  unsubscribe();

  const socket = service.attempts[0].socket;
  const second = new Promise((resolve) => socket.addEventListener('message', function observe(event) {
    if (typeof event.data !== 'string' || JSON.parse(event.data).eventId !== 5) return;
    socket.removeEventListener('message', observe);
    resolve();
  }));
  service.notifyReview(5);
  await second;
  assert.deepEqual(ids, [4]);
  assert.deepEqual(snapshot(doc), saved);
  assert.equal(connection.getStatus(), 'synced');
});

test('AI task notices require the verified epoch and a positive task ID', options, async (t) => {
  let marked = true;
  const service = await fixture(t, { checkpoint: { ...markedCheckpoint,
    describe: () => marked ? markedCheckpoint.describe() : { revision: 1 },
  } });
  const doc = service.document();
  const current = service.connect(doc);
  await current.ready;
  const capability = await checkpointReady(current, t.signal);
  const socket = service.attempts[0].socket;
  const ids = [];
  const delivered = Promise.withResolvers();
  const unsubscribe = current.checkpoint.subscribeAiTaskChange((id) => { ids.push(id); delivered.resolve(); });
  const notice = { type: 'ai-task-updated', version: 1, roomEpoch: capability.roomEpoch, taskId: 7 };
  const inject = (socket, message) => socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  for (const overrides of [{ roomEpoch: 'obsolete-epoch' }, { version: 2 }, { taskId: 0 }, { taskId: -1 }, { taskId: 1.5 },
    { taskId: '7' }, { taskId: Number.MAX_SAFE_INTEGER + 1 }]) {
    inject(socket, { ...notice, ...overrides });
  }
  assert.deepEqual(ids, []);
  service.notifyAiTask(7);
  await delivered.promise;
  assert.deepEqual(ids, [7]);
  unsubscribe();
  inject(socket, { ...notice, taskId: 8 });
  assert.deepEqual(ids, [7]);

  marked = false;
  const legacyDoc = service.document();
  const legacy = service.connect(legacyDoc);
  await legacy.ready;
  const legacyCapability = await checkpointReady(legacy, t.signal);
  assert.equal(legacyCapability.roomEpoch, capability.roomEpoch);
  assert.equal(legacyCapability.checkpointOwner, undefined);
  const legacyIds = [];
  const unlistenLegacy = legacy.checkpoint.subscribeAiTaskChange((id) => legacyIds.push(id));
  t.after(unlistenLegacy);
  inject(service.attempts[1].socket, notice);
  assert.deepEqual(legacyIds, []);

  const review = Promise.withResolvers();
  const unlistenReview = current.subscribeReviewChange(review.resolve);
  t.after(unlistenReview);
  service.notifyReview(12);
  assert.equal(await review.promise, 12);
  assert.deepEqual(snapshot(doc), saved);
  const text = projectMaps(doc).files.get('article.tex');
  const synced = once(legacyDoc, 'update', { signal: t.signal });
  text.insert(text.length, '\nBoth peers can still edit.');
  await synced;
  assert.equal(snapshot(legacyDoc).files['article.tex'], text.toString());
  assert.equal(current.getStatus(), 'synced');
  assert.equal(legacy.getStatus(), 'synced');
});

test('project access notices refresh only the verified room epoch without changing the manuscript', options, async (t) => {
  let verified = true;
  const service = await fixture(t, { checkpoint: { ...markedCheckpoint,
    describe: () => verified ? markedCheckpoint.describe() : { revision: 1 },
  } });
  const doc = service.document();
  const current = service.connect(doc);
  await current.ready;
  const capability = await checkpointReady(current, t.signal);
  const socket = service.attempts[0].socket;
  let refreshes = 0;
  const unsubscribe = current.checkpoint.subscribeProjectAccessChange(() => refreshes++);
  const notice = { type: 'project-access-updated', version: 1, roomEpoch: capability.roomEpoch };
  let appRefreshes = 0;
  const unsubscribeApps = current.checkpoint.subscribeProjectAppChange(() => appRefreshes++);
  const appNotice = { ...notice, type: 'project-apps-updated' };
  const inject = (peer, message) => peer.emit('message', Buffer.from(JSON.stringify(message)), false);
  inject(socket, { ...appNotice, roomEpoch: 'previous-epoch' });
  inject(socket, { ...appNotice, version: 2 });
  assert.equal(appRefreshes, 0);
  inject(socket, appNotice);
  assert.equal(appRefreshes, 1);
  unsubscribeApps();
  inject(socket, appNotice);
  assert.equal(appRefreshes, 1);
  inject(socket, { ...notice, roomEpoch: 'previous-epoch' });
  inject(socket, { ...notice, version: 2 });
  assert.equal(refreshes, 0);
  inject(socket, notice);
  assert.equal(refreshes, 1);
  unsubscribe();
  inject(socket, notice);
  assert.equal(refreshes, 1);
  assert.deepEqual(snapshot(doc), saved);
  assert.equal(current.getStatus(), 'synced');

  verified = false;
  const legacy = service.connect(service.document());
  await legacy.ready;
  const legacyCapability = await checkpointReady(legacy, t.signal);
  assert.equal(legacyCapability.checkpointOwner, undefined);
  t.after(legacy.checkpoint.subscribeProjectAccessChange(() => refreshes++));
  inject(service.attempts[1].socket, notice);
  assert.equal(refreshes, 1);
});

test('shares a compilation notice only within the verified named room without advancing its saved head', options, async (t) => {
  let named = true;
  const service = await fixture(t, { checkpoint: { ...historyCheckpoint,
    describe: () => ({ ...historyCheckpoint.describe(), compilationSuccess: true }),
  },
    presenceMember: () => named ? { id: 'M'.repeat(43), role: 'editor', displayName: 'Compile member' } : null,
  });
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  const capability = await checkpointReady(connection, t.signal);
  assert.equal(capability.compilationSuccess, true);
  const { checkpointOwner, roomEpoch } = capability;
  assert.equal(service.rooms.hasVerifiedRoomMember(projectId, checkpointOwner), true);
  assert.equal(service.rooms.hasVerifiedRoomMember(projectId, checkpointOwner, roomEpoch), true);
  assert.equal(service.rooms.hasVerifiedRoomMember(projectId, checkpointOwner, 'older-epoch'), false);
  assert.equal(service.rooms.hasVerifiedRoomMember(projectId, 'X'.repeat(43)), false);

  const delivered = Promise.withResolvers();
  let namedNotices = 0;
  let savedHeadNotices = 0;
  connection.checkpoint.subscribeSavedHead(() => savedHeadNotices++);
  const stop = connection.checkpoint.subscribeCompilationSuccess((revision, checked) => {
    namedNotices++;
    delivered.resolve({ revision, checked });
  });
  const frame = { type: 'compilation-success-updated', version: 1, roomEpoch, revision: 2 };
  const socket = service.attempts[0].socket;
  const inject = (notice) => socket.emit('message', Buffer.from(JSON.stringify(notice)), false);
  inject({ ...frame, roomEpoch: 'older-epoch' });
  inject({ ...frame, savedDigest: 'a'.repeat(64) });
  inject({ ...frame, revision: 0 });
  assert.equal(namedNotices, 0);

  const raw = Promise.withResolvers();
  socket.on('message', (message, binary) => {
    if (!binary && JSON.parse(message).type === frame.type) raw.resolve(JSON.parse(message));
  });
  service.rooms.notifyCompilationSuccess(projectId, 2);
  assert.deepEqual(await raw.promise, frame);
  assert.deepEqual(await delivered.promise, { revision: 2, checked: capability });
  assert.equal(savedHeadNotices, 0);
  assert.deepEqual(snapshot(doc), saved);

  named = false;
  assert.equal(service.rooms.hasVerifiedRoomMember(projectId, checkpointOwner), false);
  service.rooms.notifyCompilationSuccess(projectId, 2);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(namedNotices, 1);
  stop();
});

test('room presence uses a separate verified probe and current epoch, and clears with the socket', options, async (t) => {
  let canRead = true;
  const member = { id: 'M'.repeat(43), role: 'editor', displayName: 'מיכל Aoki' };
  const service = await fixture(t, { checkpoint: historyCheckpoint, presenceMember: () => canRead ? member : null });
  const doc = service.document();
  const current = service.connect(doc);
  const entered = Promise.withResolvers();
  current.checkpoint.subscribePresence(() => {
    if (current.checkpoint.getPresence()) entered.resolve(current.checkpoint.getPresence());
  });
  await current.ready;
  const first = await entered.promise;
  const { roomEpoch } = await checkpointReady(current, t.signal);
  assert.deepEqual(first, { roomEpoch, selfId: member.id, count: 1, members: [member] });
  assert.equal(service.attempts[0].trace.filter(([flow, kind]) => flow === 'sent' && kind === 'presence-discovery').length, 1);
  const inject = (socket, frame) => socket.emit('message', Buffer.from(JSON.stringify(frame)), false);
  const socket = service.attempts[0].socket;
  const frame = { type: 'room-presence', version: 1, ...first };
  for (const patch of [{ roomEpoch: 'prior-room' }, { version: 2 }, { count: 2 },
    { count: 2, members: [member, member] }, { selfId: 'X'.repeat(43) },
    { members: [{ ...member, role: 'viewer' }] }, { members: [{ ...member, displayName: 'x'.repeat(121) }] }]) {
    inject(socket, { ...frame, ...patch });
  }
  assert.strictEqual(current.checkpoint.getPresence(), first);
  inject(socket, { type: 'room-presence', version: 1, roomEpoch, count: 0 });
  assert.equal(current.checkpoint.getPresence(), null);
  inject(socket, frame);
  assert.deepEqual(current.checkpoint.getPresence(), first);

  const refreshed = Promise.withResolvers();
  const unsubscribe = current.checkpoint.subscribePresence(() => {
    const roster = current.checkpoint.getPresence();
    if (roster?.members[0].displayName === member.displayName) refreshed.resolve(roster);
  });
  member.displayName = 'מיכל Aoki — editor';
  assert.equal(service.rooms.recheckAccess(projectId), true);
  assert.deepEqual(await refreshed.promise, { ...first, members: [member] });
  unsubscribe();

  current.close();
  assert.equal(current.checkpoint.getPresence(), null);
  inject(socket, frame);
  assert.equal(current.checkpoint.getPresence(), null);
  assert.deepEqual(snapshot(doc), saved);

  canRead = false;
  const older = service.connect(service.document());
  await older.ready;
  await checkpointReady(older, t.signal);
  assert.equal(older.checkpoint.getPresence(), null);
  assert.equal(service.attempts[1].trace.filter(([flow, kind]) => flow === 'sent' && kind === 'presence-discovery').length, 1);
  assert.equal(older.getStatus(), 'synced');
});

test('accepts peer checkpoint and older proposal proofs only on the verified room epoch', options, async (t) => {
  let marked = true;
  const service = await fixture(t, { checkpoint: { ...markedCheckpoint,
    describe: () => marked ? markedCheckpoint.describe() : { revision: 1 },
  } });
  const current = service.connect(service.document());
  await current.ready;
  const capability = await checkpointReady(current, t.signal);
  const socket = service.attempts[0].socket;
  const accepted = [];
  const unsubscribe = current.checkpoint.subscribeSavedHead((proof, scoped) => accepted.push({ proof, scoped }));
  t.after(unsubscribe);
  const digest = '7'.repeat(64);
  const notice = { type: 'checkpoint-saved', version: 1, roomEpoch: capability.roomEpoch, revision: 2, digest };
  const actor = { id: 'm'.repeat(43), role: 'owner', kind: 'ai', displayName: 'River', mcpClient: { kind: 'oauth', name: 'Codex' } };
  const inject = (client, message) => client.emit('message', Buffer.from(JSON.stringify(message)), false);
  for (const overrides of [{ roomEpoch: 'old-epoch' }, { version: 2 }, { revision: 0 }, { revision: 1.5 }, { revision: '2' },
    { digest: 'unexpected' }, { digest: 'A'.repeat(64) }, { type: 'working-draft' }]) {
    inject(socket, { ...notice, ...overrides });
  }
  assert.deepEqual(accepted, []);
  inject(socket, { ...notice, actor });
  inject(socket, { ...notice, type: 'proposal-saved', revision: 3, actor: { ...actor, mcpClient: { ...actor.mcpClient, id: 'not-for-display' } } });
  inject(socket, { ...notice, type: 'proposal-saved', revision: 4, actor: { ...actor, role: 'viewer' } });
  assert.deepEqual(accepted, [
    { proof: { revision: 2, digest }, scoped: capability },
    { proof: { revision: 3, digest, actor }, scoped: capability },
    { proof: { revision: 4, digest }, scoped: capability },
  ]);
  unsubscribe();
  inject(socket, { ...notice, revision: 5 });
  assert.equal(accepted.length, 3);

  marked = false;
  const legacy = service.connect(service.document());
  await legacy.ready;
  assert.equal((await checkpointReady(legacy, t.signal)).checkpointOwner, undefined);
  t.after(legacy.checkpoint.subscribeSavedHead(() => assert.fail('An unverified room cannot receive a saved-head proof.')));
  inject(service.attempts[1].socket, notice);
});

test('recognizes the stored room draft while the browser retains source undo content', options, async (t) => {
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  const doc = service.document();
  const client = service.connect(doc);
  await client.ready;
  const capability = await checkpointReady(client, t.signal);
  const room = service.rooms.mcpWorkspaceRoom(projectId);
  const source = projectMaps(doc).files.get('article.tex');
  const undo = new Y.UndoManager(source);
  t.after(() => undo.destroy());
  const draft = 'A whole-file replacement.\n';
  doc.transact(() => {
    source.delete(0, source.length);
    source.insert(0, draft);
  });
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const local = Y.encodeStateAsUpdate(doc);
  const collected = service.document();
  Y.applyUpdate(collected, local);
  const digest = hash(Y.encodeStateAsUpdate(collected));
  assert.notEqual(hash(local), digest);
  for (let attempt = 0; attempt < 80 && hash(room.capture()) !== digest; attempt++) await delay(5);
  assert.equal(hash(room.capture()), digest, 'The signed server received the collected encoding.');

  const stored = Promise.withResolvers();
  t.after(client.subscribeWorkingDraft(() => {
    if (client.getWorkingStatus() === 'stored') stored.resolve();
  }));
  service.attempts[0].socket.emit('message', Buffer.from(JSON.stringify({
    type: 'working-draft', version: 1, roomEpoch: capability.roomEpoch, baseRevision: 1, status: 'stored', digest,
  })), false);
  await stored.promise;
  assert.equal(client.getWorkingStatus(), 'stored');
  assert.equal(source.toString(), draft);
  undo.undo();
  assert.equal(source.toString(), saved.files['article.tex']);
  assert.equal(client.getWorkingStatus(), 'pending');
});

test('delivers attributed MCP write notices and readiness over the named account room socket', options, async (t) => {
  let named = true;
  let described = historyCheckpoint.describe();
  const service = await fixture(t, { checkpoint: { ...historyCheckpoint, describe: () => described },
    presenceMember: () => named && { id: 'm'.repeat(43), role: 'editor', displayName: 'Paper editor' } });
  const doc = service.document();
  const client = service.connect(doc);
  await client.ready;
  const admitted = await checkpointReady(client, t.signal);
  const actor = { id: 'n'.repeat(43), role: 'owner', displayName: 'River', kind: 'ai', mcpClient: { kind: 'oauth', name: 'Claude' } };
  const notice = Promise.withResolvers();
  t.after(client.checkpoint.subscribeSavedHead((head, scope) => notice.resolve({ head, scope })));

  const room = service.rooms.mcpWorkspaceRoom(projectId);
  const remote = service.document();
  Y.applyUpdate(remote, room.capture());
  const before = Y.encodeStateVector(remote);
  projectMaps(remote).files.get('article.tex').insert(0, 'MCP saved this edit.\n');
  const digest = createHash('sha256').update(Y.encodeStateAsUpdate(remote)).digest('hex');
  described = { ...described, revision: 2, savedDigest: digest, actor };
  room.publish({ update: Y.encodeStateAsUpdate(remote, before), roomMatchesSaved: true }, { headRevision: 2, snapshotId: 2, digest, actor });
  const expected = { revision: 2, digest, actor };
  assert.deepEqual(await notice.promise, { head: expected, scope: admitted });
  assert.match(snapshot(doc).files['article.tex'], /^MCP saved this edit\./u);

  const returned = service.connect(service.document());
  await returned.ready;
  assert.deepEqual((await checkpointReady(returned, t.signal)).confirmedHead, expected);

  named = false;
  const guest = service.connect(service.document());
  await guest.ready;
  assert.deepEqual((await checkpointReady(guest, t.signal)).confirmedHead, { revision: 2, digest });
});

test('the review client follows contiguous pages and checks exact receipts', async () => {
  const actor = { id: 'M'.repeat(43), role: 'editor', displayName: 'Editor' };
  const checkpointOwner = 'S'.repeat(43);
  const reply = (id, body = 'A reply') => ({ id, threadId: 1, type: 'reply', actor, revision: 3, committedAt: '2026-11-26T00:00:00.000Z', body });
  const calls = [];
  const loaded = await readAccountReviews(projectId, 1, { checkpointOwner, async request(path, options) {
    calls.push(path);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    return Response.json(path.endsWith('=1')
      ? { events: Array.from({ length: 100 }, (_, index) => reply(index + 2)), hasMore: true }
      : { events: [reply(102)], hasMore: false });
  } });
  assert.deepEqual(calls, [`/api/latex/projects/${projectId}/review?after=1`, `/api/latex/projects/${projectId}/review?after=101`]);
  assert.equal(loaded.length, 101);
  const assistant = { ...reply(2), actor: { ...actor, kind: 'ai' },
    submittingGrant: { kind: 'task', grantId: 'T'.repeat(43) }, hostConnectionNumber: 1,
    reportedHostClient: { name: 'Manuscript reviewer', version: '1.0' } };
  const readReply = (event) => readAccountReviews(projectId, 1, { checkpointOwner,
    request: async () => Response.json({ events: [event], hasMore: false }) });
  assert.deepEqual(await readReply(assistant), [assistant]);
  for (const variant of [{ actor }, { submittingGrant: undefined }, { hostConnectionNumber: 0 },
    { reportedHostClient: { ...assistant.reportedHostClient, model: 'unconfirmed' } }]) {
    await assert.rejects(readReply({ ...assistant, ...variant }), { code: 'review-invalid-response' });
  }
  await assert.rejects(readAccountReviews(projectId, 1, { request: async () => Response.json({ events: [reply(3)], hasMore: false }) }),
    { code: 'review-invalid-response' });

  const action = { type: 'reply', threadId: 1, body: 'A reply' };
  const result = await postAccountReview(projectId, 'reply-id', action, { checkpointOwner, async request(_path, options) {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Idempotency-Key'], 'reply-id');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.deepEqual(JSON.parse(options.body), action);
    return Response.json(reply(2), { status: 201 });
  } });
  assert.deepEqual(result, reply(2));
  await assert.rejects(postAccountReview(projectId, 'reply-id', action, {
    request: async () => Response.json(reply(2, 'A different reply'), { status: 200 }),
  }), { code: 'review-invalid-response' });
});

test('keeps commenter threads and replies in order across a review page boundary', async () => {
  const commenter = { id: 'C'.repeat(43), role: 'commenter', displayName: 'Ada' };
  const editor = { id: 'E'.repeat(43), role: 'editor', displayName: 'Lin' };
  const committedAt = '2026-12-05T00:00:00.000Z';
  const anchor = { path: 'paper.tex', from: 0, to: 4, quote: 'Text', start: { tname: 'body' }, end: { tname: 'body' } };
  const thread = { id: 1, type: 'thread', threadId: 1, revision: 7, actor: commenter, body: 'Check the claim.', committedAt, anchor };
  const reply = { id: 101, type: 'reply', threadId: 1, revision: 8, actor: commenter, body: 'Please cite the source.', committedAt };
  const firstPage = [thread, ...Array.from({ length: 99 }, (_, index) => ({ ...reply, id: index + 2, actor: editor }))];
  const calls = [];
  const events = await readAccountReviews(projectId, 0, { async request(path, { headers }) {
    assert.equal(headers.Accept, commenterReviewAccept);
    calls.push(path);
    return Response.json(path.endsWith('=0') ? { events: firstPage, hasMore: true } : { events: [reply], hasMore: false });
  } });
  assert.deepEqual(calls, [`/api/latex/projects/${projectId}/review?after=0`, `/api/latex/projects/${projectId}/review?after=100`]);
  assert.deepEqual(events, [...firstPage, reply]);

  const send = (event) => postAccountReview(projectId, 'commenter-reply', { type: 'reply', threadId: 1, body: reply.body }, {
    request: async (_path, { headers }) => {
      assert.equal(headers.Accept, commenterReviewAccept);
      return Response.json(event, { status: 201 });
    },
  });
  assert.deepEqual(await send(reply), reply);
  for (const invalid of [
    { ...reply, type: 'resolve' },
    { ...reply, type: 'reopen' },
    { ...reply, actor: { ...commenter, kind: 'ai' } },
    { ...reply, actor: { ...commenter, role: 'viewer' } },
  ]) {
    await assert.rejects(readAccountReviews(projectId, 100, {
      request: async () => Response.json({ events: [invalid], hasMore: false }),
    }), { code: 'review-invalid-response' });
  }
  await assert.rejects(send({ ...reply, actor: { ...commenter, kind: 'ai' } }), { code: 'review-invalid-response' });
});

test('takes saved comment permission from the latest verified review page only', async () => {
  const checkpointOwner = 'H'.repeat(43);
  const actor = { id: 'E'.repeat(43), role: 'editor', displayName: 'Lin' };
  const replies = Array.from({ length: 100 }, (_, i) => ({
    id: i + 2, type: 'reply', threadId: 1, revision: 7, body: 'A review reply.', actor, committedAt: '2026-12-05T00:00:00.000Z',
  }));
  const page = (flags) => readAccountReviewFeed(projectId, 1, { checkpointOwner, request: async (path) => Response.json(path.endsWith('=1')
    ? { events: replies, hasMore: true, ...flags[0] } : { events: [], hasMore: false, ...flags[1] }) });
  const capability = { commenterReviewEnabled: true };
  assert.deepEqual(await page([{}, capability]), { events: replies, commenterReviewEnabled: true });
  assert.deepEqual(await page([capability, {}]), { events: replies, commenterReviewEnabled: false });
  await assert.rejects(page([{}, { commenterReviewEnabled: 'true' }]), { code: 'review-invalid-response' });
  await assert.rejects(readAccountReviewFeed(projectId, 1, {
    request: async () => Response.json({ events: [], hasMore: false, ...capability }),
  }), { code: 'review-invalid-response' });
});

test('retries one signed review continuation without replaying prior pages or duplicating replies', async () => {
  const owner = 'H'.repeat(43);
  const actor = { id: 'E'.repeat(43), role: 'editor', displayName: 'Lin' };
  const reply = id => ({
    id, actor, type: 'reply', threadId: 1, revision: 7, body: 'A review reply.', committedAt: '2026-12-05T00:00:00.000Z',
  });
  const first = Array.from({ length: 100 }, (_, index) => reply(index + 2));
  const final = reply(102);
  const requests = [];
  let retries = 0;
  const { events } = await readAccountReviewFeed(projectId, 1, {
    checkpointOwner: owner, onRetry: () => { retries++; },
    async request(path, options) {
      assert.equal(options.method, 'GET');
      assert.equal(options.headers['X-Strata-Checkpoint-Owner'], owner);
      assert.equal(options.headers.Accept, commenterReviewAccept);
      requests.push(new URL(path, siteOrigin).search);
      if (requests.length === 1) return Response.json({ events: first, hasMore: true });
      if (requests.length === 2) return new Response(null, { status: 503 });
      return Response.json({ events: [final], hasMore: false });
    },
  });
  assert.deepEqual(requests, ['?after=1', '?after=101', '?after=101']);
  assert.deepEqual(events, [...first, final]);
  assert.equal(retries, 1);
});

test('negotiates terminal closures only on a complete signed review journal', async () => {
  const checkpointOwner = 'S'.repeat(43);
  const actor = { id: 'E'.repeat(43), role: 'editor', displayName: 'Lin' };
  const committedAt = '2026-12-08T06:20:00.000Z';
  const closure = { type: 'resolve-at-capacity', threadId: 1, revision: 2, actor, committedAt };
  const reply = id => ({ id, threadId: 1, revision: 2, actor, committedAt, type: 'reply', body: 'An ordinary reply.' });
  const firstAfter = reviewEventLimit - 101;
  const first = Array.from({ length: 100 }, (_, index) => reply(firstAfter + index + 1));
  const last = reply(reviewEventLimit);
  const calls = [];
  const options = { checkpointOwner, includeCapacityResolutions: true };
  const profile = commenterReviewAccept + ', ' + reviewCapacityResolutionAccept;
  const loaded = await readAccountReviewFeed(projectId, firstAfter, { ...options, async request(path, { headers }) {
    const after = Number(new URL(path, siteOrigin).searchParams.get('after'));
    calls.push(after);
    assert.equal(headers.Accept, profile);
    assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    return Response.json(after === firstAfter ? { events: first, hasMore: true }
      : { events: [last], hasMore: false, capacityResolutions: [closure] });
  } });
  assert.deepEqual(calls, [firstAfter, reviewEventLimit - 1]);
  assert.deepEqual(loaded.events, [...first, last]);
  assert.deepEqual(loaded.capacityResolutions, [closure]);

  const record = body => async () => Response.json({ events: [], hasMore: false, ...body });
  for (const discussionSlots of [0, 1]) {
    const request = record({ discussionSlots });
    const near = await readAccountReviewFeed(projectId, reviewEventLimit - 2, { ...options, request });
    assert.equal(near.discussionSlots, discussionSlots);
    for (const [after, selected] of [[0, options], [reviewEventLimit, options], [reviewEventLimit - 2, { checkpointOwner }]]) {
      await assert.rejects(readAccountReviewFeed(projectId, after, { ...selected, request }), { code: 'review-invalid-response' });
    }
  }
  for (const discussionSlots of [-1, 2, true, '0']) {
    await assert.rejects(readAccountReviewFeed(projectId, reviewEventLimit - 2,
      { ...options, request: record({ discussionSlots }) }), { code: 'review-invalid-response' });
  }
  const readFull = payload => readAccountReviewFeed(projectId, reviewEventLimit, { ...options, request: record(payload) });
  assert.deepEqual((await readFull({ capacityResolutions: [] })).capacityResolutions, []);
  assert.equal(Object.hasOwn(await readFull({}), 'capacityResolutions'), false);
  for (const entries of [null, [closure, closure], [{ ...closure, id: reviewEventLimit }],
    [{ ...closure, revision: -1 }], [{ ...closure, threadId: reviewEventLimit + 1 }],
    [{ ...closure, committedAt: 'tomorrow' }], [{ ...closure, actor: { ...actor, role: 'commenter' } }],
    [{ ...closure, actor: { ...actor, kind: 'ai' } }]]) {
    await assert.rejects(readFull({ capacityResolutions: entries }), { code: 'review-invalid-response' });
  }
  for (const [after, requestOptions] of [[reviewEventLimit, { ...options, checkpointOwner: undefined }],
    [reviewEventLimit, { checkpointOwner }], [reviewEventLimit - 1, options]]) {
    await assert.rejects(readAccountReviewFeed(projectId, after,
      { ...requestOptions, request: record({ capacityResolutions: [closure] }) }), { code: 'review-invalid-response' });
  }
});

test('replays the exact terminal closure and keeps its confirmation across stale feed reads', async () => {
  const checkpointOwner = 'K'.repeat(43);
  const key = 'capacity-resolution-contract';
  const action = { type: 'resolve-at-capacity', threadId: 2 };
  const id = 'a'.repeat(48);
  const receipt = { ...action, revision: 3, actor: { id: 'M'.repeat(43), role: 'owner', displayName: null },
    committedAt: '2026-12-08T06:20:00.000Z' };
  const draft = await openReviewDraftStorage(key, checkpointOwner);
  const state = { entries: [['new', 'An unrelated review draft.']], replyTo: null, pending: { id, action } };
  draft.save(state);
  const send = (body, status = 201) => postAccountReview(projectId, id, action, { checkpointOwner, async request(_path, options) {
    assert.equal(options.headers.Accept, commenterReviewAccept + ', ' + reviewCapacityResolutionAccept);
    assert.equal(options.headers['Idempotency-Key'], id);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.deepEqual(JSON.parse(options.body), action);
    return Response.json(body, { status });
  } });
  await assert.rejects(send({ error: 'review-input' }, 400), { code: 'review-input' });
  assert.deepEqual((await openReviewDraftStorage(key, checkpointOwner)).record, state);
  assert.equal((await openReviewDraftStorage(key, 'L'.repeat(43))).record, null);
  await assert.rejects(send({ ...receipt, threadId: 1 }), { code: 'review-invalid-response' });
  await assert.rejects(postAccountReview(projectId, id, action, { request: () => assert.fail('Missing checkpoint owner') }), TypeError);
  const confirmed = mergeCapacityResolutions(undefined, [await send(receipt, 200)]);
  assert.strictEqual(mergeCapacityResolutions(confirmed, []), confirmed);
  assert.strictEqual(mergeCapacityResolutions(confirmed, undefined), confirmed);
  assert.strictEqual(mergeCapacityResolutions(confirmed, [receipt]), confirmed);
  const otherClosure = { ...receipt, threadId: 3 };
  assert.deepEqual(mergeCapacityResolutions(confirmed, [otherClosure]), [receipt, otherClosure]);
  draft.save({ entries: [], replyTo: null, pending: null });
});

test('only advertises compile activity on a signed review feed', async () => {
  const response = async () => Response.json({ events: [], hasMore: false, aiCompileActivity: true });
  const loaded = await readAccountReviewFeed(projectId, 0, { checkpointOwner: 'H'.repeat(43), request: response });
  assert.equal(loaded.aiCompileActivity, true);
  await assert.rejects(readAccountReviewFeed(projectId, 0, { request: response }), { code: 'review-invalid-response' });
});

test('only accepts bounded, attributed compile activity for the requested project', async () => {
  const marker = 'H'.repeat(43);
  const requestedAt = '2026-12-06T00:00:00.000Z';
  const row = { id: '18685b42-f649-4ff1-a2a4-f19ca79cbd58', revision: 3, requestedAt, status: 'queued',
    actor: { id: 'A'.repeat(43), kind: 'ai', role: 'editor', displayName: 'Lin', mcpClient: { kind: 'oauth', name: 'Compile client' } } };
  const response = { version: 1, projectId, activity: [row] };
  const read = body => readCompileActivity(projectId, { checkpointOwner: marker, async request(path, { headers }) {
    assert.match(path, /\/projects\/room-project\/review\?view=ai-activity$/u);
    assert.equal(headers['X-Strata-Checkpoint-Owner'], marker);
    return Response.json(body);
  } });
  assert.deepEqual(await read(response), [row]);
  const completed = { ...row, status: 'compiled', completedAt: '2026-12-06T00:01:00.000Z' };
  assert.deepEqual(await read({ ...response, activity: [completed] }), [completed]);
  for (const payload of [
    { events: [], hasMore: false }, { ...response, projectId: 'another-project' },
    { ...response, activity: [row, row] }, { ...response, activity: Array(21).fill(row) },
    { ...response, activity: [{ ...row, status: 'failed' }] },
    { ...response, activity: [{ ...completed, completedAt: 'unknown' }] },
    { ...response, activity: [{ ...row, actor: { ...row.actor, accountId: 'private-account' } }] },
    { ...response, activity: [{ ...row, diagnostics: [{ path: 'private.tex' }] }] },
  ]) await assert.rejects(read(payload), { code: 'review-invalid-response' });
});

test('admits AI visibility with a stable signed project member across review pages', async () => {
  const checkpointOwner = 'H'.repeat(43);
  const viewerMemberId = 'M'.repeat(43);
  const actor = { id: viewerMemberId, role: 'editor', displayName: 'Lin' };
  const replies = Array.from({ length: 100 }, (_, i) => ({
    id: i + 2, type: 'reply', threadId: 1, revision: 7, body: 'A review reply.', actor, committedAt: '2026-12-05T00:00:00.000Z',
  }));
  const latest = { ...replies.at(-1), id: 102, body: 'Comment visibility was changed.', aiAccess: false };
  const feature = { aiAccessSupported: true, viewerMemberId };
  const read = (flags) => readAccountReviewFeed(projectId, 1, {
    checkpointOwner, request: async (path) => Response.json(path.endsWith('=1')
      ? { events: replies, hasMore: true, ...flags[0] } : { events: [latest], hasMore: false, ...flags[1] }),
  });
  assert.deepEqual(await read([feature, feature]), { events: [...replies, latest], commenterReviewEnabled: false, ...feature });
  for (const flags of [[feature, {}], [{}, feature], [feature, { ...feature, viewerMemberId: 'R'.repeat(43) }],
    [{ aiAccessSupported: true }, feature]]) await assert.rejects(read(flags), { code: 'review-invalid-response' });
  await assert.rejects(readAccountReviewFeed(projectId, 1, {
    request: async () => Response.json({ events: [], hasMore: false, ...feature }),
  }), { code: 'review-invalid-response' });
});

test('requires a signed exact AI access receipt for both changes and new comments', async () => {
  const checkpointOwner = 'D'.repeat(43);
  const actor = { id: 'M'.repeat(43), role: 'commenter', displayName: 'Lin' };
  const threadId = 1;
  const committedAt = '2026-12-05T00:00:00.000Z';
  const action = { type: 'ai-access', threadId, expectedAiAccessEventId: 2, aiAccess: false };
  const receipt = { id: 3, type: 'reply', threadId, revision: 7, body: 'Comment visibility was changed.', actor, committedAt, aiAccess: false };
  const request = (reply) => async (_path, { headers, body }) => {
    assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.equal(headers['Idempotency-Key'], 'same-visibility-operation');
    assert.deepEqual(JSON.parse(body), action);
    return Response.json(reply, { status: 201 });
  };
  assert.deepEqual(await postAccountReview(projectId, 'same-visibility-operation', action, { checkpointOwner, request: request(receipt) }), receipt);
  for (const invalid of [{ ...receipt, id: 2 }, { ...receipt, aiAccess: true }, { ...receipt, aiAccess: undefined },
    { ...receipt, actor: { ...actor, role: 'editor', kind: 'ai' } }]) {
    await assert.rejects(postAccountReview(projectId, 'same-visibility-operation', action, { checkpointOwner, request: request(invalid) }),
      { code: 'review-invalid-response' });
  }
  await assert.rejects(postAccountReview(projectId, 'same-visibility-operation', action, { request: () => assert.fail('No marker') }), TypeError);
  const anchor = { path: 'paper.tex', from: 0, to: 4, quote: 'Text' };
  const newAction = { type: 'thread', revision: 7, anchor, body: 'Private comment', aiAccess: false };
  const newReceipt = { ...newAction, actor, committedAt, id: threadId, threadId,
    anchor: { ...anchor, start: { tname: 'root' }, end: { tname: 'root' } } };
  assert.deepEqual(await postAccountReview(projectId, 'new-thread', newAction, { checkpointOwner,
    request: async () => Response.json(newReceipt, { status: 201 }) }), newReceipt);
  await assert.rejects(postAccountReview(projectId, 'new-thread', newAction, { checkpointOwner,
    request: async () => Response.json({ ...newReceipt, aiAccess: undefined }) }), { code: 'review-invalid-response' });
});

test('restores the same AI access operation and keeps unrelated review draft text', async () => {
  const owner = 'Q'.repeat(43);
  const key = 'review-ai-visibility';
  const saved = await openReviewDraftStorage(key, owner, { saved: true });
  const pending = { id: 'f'.repeat(48), action: { type: 'ai-access', threadId: 1, expectedAiAccessEventId: 3, aiAccess: true } };
  const entries = [['new', 'An unrelated cloud comment.'], [2, 'An unsent reply.']];
  saved.save({ entries, replyTo: 2, pending });
  assert.deepEqual((await openReviewDraftStorage(key, owner, { saved: true })).record, { entries, replyTo: 2, pending });
  assert.equal((await openReviewDraftStorage(key, 'Y'.repeat(43), { saved: true })).record, null);
  const newPending = { id: 'e'.repeat(48), action: { type: 'thread', revision: 7, body: 'Private comment', aiAccess: false,
    anchor: { path: 'paper.tex', from: 0, to: 4, quote: 'Text' } }, draftKey: 'new' };
  saved.save({ entries, replyTo: null, pending: newPending });
  assert.deepEqual((await openReviewDraftStorage(key, owner, { saved: true })).record, { entries, replyTo: null, pending: newPending });
  saved.save({ entries: [], replyTo: null, pending: null });
});

test('retries a human reply against the same guarded audience and preserves its original draft', async () => {
  const checkpointOwner = 'K'.repeat(43);
  const action = { type: 'reply', threadId: 2, expectedAiAccessEventId: 5, body: 'Reply for its confirmed audience.' };
  const id = 'a'.repeat(48);
  const actor = { id: 'M'.repeat(43), role: 'editor', displayName: 'Lin' };
  const receipt = { id: 8, type: 'reply', threadId: 2, revision: 3, body: action.body, actor, committedAt: '2026-12-05T00:00:00.000Z' };
  const key = 'reply-audience-contract';
  const draft = await openReviewDraftStorage(key, checkpointOwner);
  const state = { entries: [[2, action.body]], replyTo: 2, replyAiAccessEventId: 5, pending: { id, action, draftKey: 2 } };
  draft.save(state);
  assert.deepEqual((await openReviewDraftStorage(key, checkpointOwner)).record, state);
  const send = (reply, status = 201) => postAccountReview(projectId, id, action, { checkpointOwner, async request(_path, options) {
    assert.equal(options.headers['Idempotency-Key'], id);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.deepEqual(JSON.parse(options.body), action);
    return Response.json(reply, { status });
  } });
  await assert.rejects(send({ error: 'review-ai-access-conflict', aiAccess: true, aiAccessEventId: 7 }, 409),
    { code: 'review-ai-access-conflict' });
  assert.deepEqual((await openReviewDraftStorage(key, checkpointOwner)).record, state);
  await assert.rejects(send({ ...receipt, id: 5 }), { code: 'review-invalid-response' });
  assert.deepEqual(await send(receipt, 200), receipt);
  draft.save({ entries: [], replyTo: null, pending: null });
});

const decisionDraft = { threadId: 2, taskId: 7, expectedRevision: 3, topic: 'field note', throughEventId: 9,
  previousDecisionId: 0, reason: '  Check the new sample.\r\n第二条  ' };
const noDrafts = { entries: [], replyTo: null, pending: null };

test('decision drafts keep their scope and original spacing beside replies and an exact pending decision', async t => {
  draftStorage(t);
  const owner = 'Q'.repeat(43);
  const project = 'mixed-decision-drafts';
  const scope = await openReviewDraftStorage(project, owner);
  const decisionDrafts = [decisionDraft, { ...decisionDraft, threadId: 3 }, { ...decisionDraft, expectedRevision: 4 },
    { ...decisionDraft, taskId: 8 }, { ...decisionDraft, topic: 'other' }];
  const action = { type: 'decide', outcome: 'custom', ...decisionDraft, reason: decisionDraft.reason.trim() };
  const replies = { entries: [['new', 'A new comment.'], [2, 'A separate reply.']], replyTo: 2, replyAiAccessEventId: 5,
    pending: { id: 'a'.repeat(48), action } };
  const state = { ...replies, decisionDrafts };
  assert.equal(scope.save(state), true);
  const restored = await openReviewDraftStorage(project, owner);
  assert.equal(restored.retainedOnReload, true);
  assert.deepEqual(restored.record, state);
  assert.equal((await openReviewDraftStorage(project, owner, { saved: true })).record, null);
  assert.equal((await openReviewDraftStorage(project, 'R'.repeat(43))).record, null);
  assert.equal((await openReviewDraftStorage('other-project', owner)).record, null);
  assert.equal(scope.save({ ...replies, decisionDrafts: [] }), true);
  assert.deepEqual((await openReviewDraftStorage(project, owner)).record, replies);
  assert.equal(scope.save({ ...noDrafts, decisionDrafts }), true);
  assert.deepEqual((await openReviewDraftStorage(project, owner)).record, { ...noDrafts, decisionDrafts });
  assert.equal(scope.save(noDrafts), true);
  assert.equal((await openReviewDraftStorage(project, owner)).record, null);
});

test('damaged decision data cannot replace a pending reply or inject an invalid topic or duplicate', async t => {
  draftStorage(t);
  const reply = { type: 'reply', threadId: 2, body: 'Keep me.', expectedAiAccessEventId: 5 };
  const state = { entries: [[2, reply.body]], replyTo: 2, replyAiAccessEventId: 5,
    pending: { id: 'b'.repeat(48), action: reply, draftKey: 2 } };
  const open = () => openReviewDraftStorage('damaged-decisions', 'G'.repeat(43));
  const invalid = [{ topic: 'Field  note' }, { reason: '  \n' }, { reason: 'x'.repeat(reviewDecisionReasonLimit + 1) },
    { reason: 'hidden\u202e' }, { taskId: 0 }, { previousDecisionId: -1 }, { throughEventId: null }, { selectedReplyId: 9 }];
  for (const decisionDrafts of [null, {}, [null], [{ reason: 'missing scope' }],
    [decisionDraft, { ...decisionDraft, throughEventId: 10, previousDecisionId: 4 }],
    ...invalid.map(patch => [{ ...decisionDraft, ...patch }])]) {
    sessionStorage.getItem = () => JSON.stringify({ ...state, decisionDrafts });
    const slot = await open();
    assert.deepEqual(slot.record, state);
    assert.equal(slot.save({ ...state, decisionDrafts }), false);
  }
});

test('an invalid decision note cannot block a separate reply retry or revive it after confirmation', async t => {
  draftStorage(t);
  const project = 'editing-another-decision';
  const owner = 'K'.repeat(43);
  const slot = await openReviewDraftStorage(project, owner);
  const reply = { type: 'reply', threadId: 4, body: 'Check the table.', expectedAiAccessEventId: 7 };
  const pending = { id: 'd'.repeat(48), action: reply, draftKey: 4 };
  const composing = { entries: [[4, reply.body]], replyTo: 4, replyAiAccessEventId: 7 };
  const valid = { ...decisionDraft, topic: 'sample size' };
  const editing = { ...decisionDraft, reason: 'Pasted note with a direction mark.\u200f' };
  const decisionDrafts = [valid, editing];
  assert.equal(slot.save({ ...composing, pending: null, decisionDrafts: [valid, decisionDraft] }), true);
  assert.equal(slot.save({ ...composing, pending, decisionDrafts }), false);

  // Read the persisted bytes through a new module instance without the in-memory fallback.
  const cold = await import('../../src/latex/reviewDraftStorage.js?retry');
  assert.deepEqual((await cold.openReviewDraftStorage(project, owner)).record,
    { ...composing, pending, decisionDrafts: [valid] });
  assert.equal(slot.save({ ...noDrafts, decisionDrafts }), false);
  const confirmed = await import('../../src/latex/reviewDraftStorage.js?confirmed');
  assert.deepEqual((await confirmed.openReviewDraftStorage(project, owner)).record,
    { ...noDrafts, decisionDrafts: [valid] });
});

test('decision drafts survive a same-tab remount when session storage is disabled', async t => {
  draftStorage(t);
  sessionStorage.getItem = () => { throw new Error('Disabled'); };
  const open = () => openReviewDraftStorage('memory-only-decisions', 'T'.repeat(43));
  const state = { ...noDrafts, decisionDrafts: [decisionDraft] };
  assert.equal((await open()).save(state), false);
  const restored = await open();
  assert.deepEqual(restored.record, state);
  assert.equal(restored.retainedOnReload, false);
  restored.save(noDrafts);
  assert.equal((await open()).record, null);
});

test('overflow keeps every decision in memory and never restores old decisions over current reply data', async t => {
  draftStorage(t);
  const open = () => openReviewDraftStorage('overflow-decisions', 'U'.repeat(43));
  const slot = await open();
  const reply = { ...noDrafts, entries: [[2, 'Current reply.']], replyTo: 2 };
  const old = { ...noDrafts, decisionDrafts: [decisionDraft] };
  assert.equal(slot.save(old), true);
  const key = sessionStorage.key(0);
  const decisionDrafts = Array.from({ length: 250 }, (_, index) =>
    ({ ...decisionDraft, topic: 'topic ' + index, reason: 'x'.repeat(reviewDecisionReasonLimit) }));
  assert.equal(slot.save({ ...reply, decisionDrafts: decisionDrafts.slice(0, 20) }), true);
  assert.equal(slot.save({ ...reply, decisionDrafts }), false);
  assert.deepEqual(JSON.parse(sessionStorage.getItem(key)), { ...reply, decisionDrafts: decisionDrafts.slice(0, 20) });
  const restored = await open();
  assert.equal(restored.retainedOnReload, false);
  assert.deepEqual(restored.record, { ...reply, decisionDrafts });
  const remaining = { ...noDrafts, decisionDrafts: decisionDrafts.slice(20) };
  assert.equal(slot.save(remaining), false);
  assert.equal(sessionStorage.getItem(key), null);
  assert.deepEqual((await open()).record, remaining);
  assert.equal(slot.save(old), true);
  sessionStorage.setItem = () => { throw new Error('Storage quota exceeded'); };
  assert.equal(slot.save(reply), false);
  assert.equal(sessionStorage.getItem(key), null);
  assert.deepEqual((await open()).record, reply);
});

test('a browser quota failure keeps the current retry, replies and unchanged decisions without reviving a removed topic', async t => {
  draftStorage(t);
  const open = () => openReviewDraftStorage('quota-decisions', 'D'.repeat(43));
  const slot = await open();
  const action = { type: 'decide', ...decisionDraft, outcome: 'custom', reason: decisionDraft.reason.trim() };
  const base = { entries: [[2, 'Another reply.']], replyTo: 2, replyAiAccessEventId: 5,
    pending: { id: 'c'.repeat(48), action } };
  const retained = { ...decisionDraft, topic: 'keep' };
  const old = { ...base, decisionDrafts: [decisionDraft, retained] };
  assert.equal(slot.save(old), true);
  const key = sessionStorage.key(0);
  const write = sessionStorage.setItem;
  let quota = JSON.stringify(old).length;
  sessionStorage.setItem = (key, value) => {
    if (value.length > quota) throw new Error('Full');
    write(key, value);
  };
  const current = { ...base, entries: [...base.entries, ['new', 'New note.']] };
  const updated = { ...current, decisionDrafts: [retained, { ...decisionDraft, topic: 'new', reason: 'x'.repeat(900) }] };
  assert.equal(slot.save(updated), false);
  assert.deepEqual(JSON.parse(sessionStorage.getItem(key)), { ...current, decisionDrafts: [retained] });
  quota = JSON.stringify(current).length;
  assert.equal(slot.save(updated), false);
  assert.deepEqual(JSON.parse(sessionStorage.getItem(key)), current);
  quota = 0;
  assert.equal(slot.save(updated), false);
  assert.deepEqual(JSON.parse(sessionStorage.getItem(key)), current);
  const restored = await open();
  assert.deepEqual(restored.record, updated);
  assert.equal(restored.retainedOnReload, false);
});

test('keeps a saved review draft apart from an unconfirmed live editing operation', async () => {
  const owner = 'J'.repeat(43);
  const live = await openReviewDraftStorage(projectId, owner);
  const saved = await openReviewDraftStorage(projectId, owner, { saved: true });
  const pending = { id: 'f'.repeat(48), action: { type: 'resolve', threadId: 1 } };
  live.save({ entries: [], replyTo: null, pending });
  saved.save({ entries: [['new', 'A saved-review draft.']], replyTo: null, pending: null });
  const restoredLive = await openReviewDraftStorage(projectId, owner);
  const restoredSaved = await openReviewDraftStorage(projectId, owner, { saved: true });
  assert.deepEqual(restoredLive.record, { entries: [], replyTo: null, pending });
  assert.deepEqual(restoredSaved.record, { entries: [['new', 'A saved-review draft.']], replyTo: null, pending: null });
  const differentAccount = await openReviewDraftStorage(projectId, 'K'.repeat(43), { saved: true });
  assert.equal(differentAccount.record, null);
  live.save({ entries: [], replyTo: null, pending: null });
  saved.save({ entries: [], replyTo: null, pending: null });
});

test('accepts legacy replacement navigation and requires an exact positive source mark proof', async () => {
  const checkpointOwner = 'S'.repeat(43);
  const replacement = { path: 'paper.tex', quote: 'Gauge', from: 6, to: 11, sourceId: '1:1',
    start: { item: { client: 2, clock: 6 } }, end: { item: { client: 2, clock: 10 }, assoc: -1 } };
  const receipt = { threadId: 3, revision: 8, acceptedRevision: 7, replacements: [replacement] };
  const read = (response) => readReviewedThreadLocations(projectId, {
    threadId: 3, expectedRevision: 8, checkpointOwner, async request(path, { headers }) {
      assert.equal(path, `/api/latex/projects/${projectId}/review?threadId=3&expectedRevision=8`);
      assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
      return Response.json(response);
    },
  });
  assert.deepEqual(await read(receipt), receipt);
  const markReceipt = { ...receipt, sourceMarksVerified: true };
  assert.deepEqual(await read(markReceipt), markReceipt);
  const invalid = { code: 'review-invalid-response' };
  await assert.rejects(read({ ...receipt, sourceMarksVerified: 'true' }), invalid);
  await assert.rejects(read({ threadId: 3, revision: 8, replacements: [], sourceMarksVerified: true }), invalid);
});

const taskReceiptFixture = () => {
  const checkpointOwner = 'S'.repeat(43);
  const actor = { id: 'M'.repeat(43), role: 'editor', displayName: 'Editor' };
  const submittedAt = '2026-12-02T12:00:00.000Z';
  const source = { threadId: 3, path: 'paper.tex', revision: 5, fromLine: 2, toLine: 3, recordedAt: '2026-12-02T11:00:00.000Z' };
  const citation = { ...source, path: 'refs/library.bib', key: 'Garcia2025' };
  const task = { id: 2, revision: 4, threadIds: [3, 5, 7], instructions: 'Check the method and bibliography.', status: 'review', actor,
    createdAt: '2026-12-02T10:00:00.000Z', proposalRound: 2, proposalSubmittedAt: submittedAt,
    sourceReads: [{ ...source, revision: 9 }, { ...source, threadId: 5, revision: 9 }], citationReads: [{ ...citation, revision: 9 }] };
  const taskGrant = { kind: 'task', grantId: 'T'.repeat(43) };
  const projectGrant = { kind: 'project', grantId: 'P'.repeat(43) };
  return { checkpointOwner, actor, submittedAt, source, citation, task, taskGrant, projectGrant };
};

test('keeps single-task diagnostics compatible until the server confirms review queue support', async () => {
  const { actor, checkpointOwner, submittedAt, task } = taskReceiptFixture();
  const diagnostics = [{ severity: 'error', message: 'Undefined control sequence.', path: 'paper.tex', line: 2 }];
  const report = { projectId, taskId: task.id, operationId: 'report-failed', decisionOperationId: 'accept-method',
    revision: 5, outcome: 'failed', round: task.proposalRound, reportedAt: submittedAt, actor };
  const oldService = await readAccountAiTask(projectId, task.id, { checkpointOwner, async request(path, { headers }) {
    assert.equal(path, '/api/latex/projects/' + projectId + '/ai-tasks?taskId=' + task.id);
    const selectedReport = headers.Accept === compileReportDiagnosticsAccept ? { ...report, diagnostics } : report;
    return Response.json({ tasks: [{ ...task, status: 'reviewed', proposalDecidedAt: submittedAt, compilation: selectedReport }],
      member: actor, hasMore: false });
  } });
  assert.deepEqual(oldService.tasks[0].compilation.diagnostics, diagnostics);

  const newService = await readAccountAiTask(projectId, task.id, { checkpointOwner, supportsReviewQueue: true,
    async request(_path, { headers }) {
      assert.equal(headers.Accept, compileReportDiagnosticsAccept + ', ' + reviewQueueAccept);
      return Response.json({ tasks: [{ ...task, awaitingMyDecision: true }], member: actor, hasMore: false });
    } });
  assert.equal(newService.tasks[0].awaitingMyDecision, true);
});

test('retries AI task lists and detail under the same approval and protects terminal responses', async () => {
  const { actor, checkpointOwner, task } = taskReceiptFixture();
  let retries = 0;
  for (const [read, query] of [
    [options => readAccountAiTasks(projectId, 1, { ...options, reviewFilter: 'pending' }), '?after=1&reviewFilter=pending'],
    [options => readAccountAiTask(projectId, task.id, options), '?taskId=' + task.id],
  ]) {
    let attempts = 0;
    const result = await read({
      checkpointOwner, supportsReviewQueue: true, onRetry: () => { retries++; },
      async request(path, options) {
        assert.equal(path, '/api/latex/projects/' + projectId + '/ai-tasks' + query);
        assert.deepEqual(options.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner,
          Accept: compileReportDiagnosticsAccept + ', ' + reviewQueueAccept });
        assert.equal(options.method, 'GET');
        if (++attempts === 1) return new Response(null, { status: 504 });
        return Response.json({ tasks: [task], member: actor, hasMore: false });
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(result.tasks, [task]);
  }
  assert.equal(retries, 2);
  const options = { checkpointOwner, onRetry: () => assert.fail('This read cannot be automatically retried.') };
  let terminalRequests = 0;
  await assert.rejects(readAccountAiTask(projectId, task.id, {
    ...options, request: async () => {
      terminalRequests++;
      return Response.json({ error: 'review-session-changed' }, { status: 409 });
    },
  }), { status: 409, code: 'review-session-changed' });
  await assert.rejects(readAccountAiTask(projectId, task.id, {
    ...options, retryRead: false, request: async () => {
      terminalRequests++;
      return Response.json({ error: 'ai-task-unavailable' }, { status: 503, headers: { 'Retry-After': '2' } });
    },
  }), { status: 503, retryAfterMs: 2_000 });
  assert.equal(terminalRequests, 2);
});

test('keeps cloud review and AI task writes on their explicit receipt retry paths', async () => {
  const { checkpointOwner, task } = taskReceiptFixture();
  const action = { type: 'reply', threadId: 1, body: 'A reply to confirm.' };
  const cancellation = { type: 'cancel', taskId: task.id };
  const writes = [];
  const request = async (path, options) => {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    writes.push([path, options.headers['Idempotency-Key'], JSON.parse(options.body)]);
    return Response.json({ error: 'unavailable' }, { status: 503 });
  };
  await assert.rejects(postAccountReview(projectId, 'review-receipt', action, { checkpointOwner, request }), { status: 503 });
  await assert.rejects(postAccountAiTask(projectId, 'task-receipt', cancellation, { checkpointOwner, request }), { status: 503 });
  assert.deepEqual(writes, [
    ['/api/latex/projects/' + projectId + '/review', 'review-receipt', action],
    ['/api/latex/projects/' + projectId + '/ai-tasks', 'task-receipt', cancellation],
  ]);
});

test('binds incoming reversal receipts to the project, task and proposal round in lists and notices', async () => {
  const { checkpointOwner, actor, submittedAt, task } = taskReceiptFixture();
  const reviewed = { ...task, status: 'reviewed', proposalDecidedAt: submittedAt };
  const receipt = { projectId, taskId: task.id, round: task.proposalRound, actor, reversedAt: submittedAt,
    operationId: 'reversal-12', decisionOperationId: 'decision-11', fromRevision: 11, revision: 12,
    snapshotId: 'source-v12', reversedChangeIds: [2, 4] };
  for (const read of [options => readAccountAiTask(projectId, task.id, options), options => readAccountAiTasks(projectId, 0, options)]) {
    const receive = row => read({ checkpointOwner, request: async () => Response.json({ member: actor, tasks: [row], hasMore: false }) });
    assert.deepEqual((await receive({ ...reviewed, reversal: receipt })).tasks[0].reversal, receipt);
    const invalid = { code: 'ai-task-invalid-response' };
    await assert.rejects(receive({ ...task, reversal: receipt }), invalid);
    for (const patch of [{ projectId: 'other' }, { taskId: 8 }, { round: 1 }, { fromRevision: 10 }, { reversedChangeIds: [] },
      { reversedChangeIds: [2, 2] }, { actor: { ...actor, role: 'viewer' } }, { operationId: receipt.decisionOperationId }]) {
      await assert.rejects(receive({ ...reviewed, reversal: { ...receipt, ...patch } }), invalid);
    }
  }
});

test('validates task grant origins against the matching source or reference receipts', async () => {
  const { checkpointOwner, actor, task, taskGrant, projectGrant } = taskReceiptFixture();
  const manyGrants = Array.from({ length: 8 }, (_, index) => ({ kind: 'task', grantId: String(index).repeat(43) }));
  const origin = { kind: 'source', threadId: 3, grants: manyGrants };
  const reference = { kind: 'citation', threadId: 3, grants: [manyGrants[0], projectGrant] };
  const response = (row, query = '?taskId=2') => ({ checkpointOwner, async request(path, { headers }) {
    assert.equal(path, '/api/latex/projects/' + projectId + '/ai-tasks' + query);
    assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    return Response.json({ tasks: [row], member: actor, hasMore: false });
  } });
  for (const row of [task, { ...task, evidenceOrigins: [] }, { ...task, evidenceOrigins: [origin, reference] }]) {
    assert.deepEqual((await readAccountAiTask(projectId, task.id, response(row))).tasks, [row]);
    assert.deepEqual((await readAccountAiTasks(projectId, 0, response(row, '?after=0'))).tasks, [row]);
  }
  const malformed = { code: 'ai-task-invalid-response' };
  for (const [label, origins] of Object.entries({
    'non-array': null,
    'unknown read kind': [{ ...origin, kind: 'thread' }],
    'non-numeric thread': [{ ...origin, threadId: '3' }],
    'different receipt kind': [{ ...origin, kind: 'citation', threadId: 5 }],
    'task thread without a receipt': [{ ...origin, threadId: 7 }],
    'duplicate receipt': [origin, { ...origin, grants: [projectGrant] }],
    'extra receipt field': [{ ...origin, revision: 9 }],
    'empty grant list': [{ ...origin, grants: [] }],
    'ninth distinct grant': [{ ...origin, grants: [...manyGrants, taskGrant] }],
    'duplicate grant across kinds': [{ ...origin, grants: [taskGrant, { ...taskGrant, kind: 'project' }] }],
    'malformed opaque ID': [{ ...origin, grants: [{ ...taskGrant, grantId: 'T'.repeat(42) }] }],
    'unknown grant kind': [{ ...origin, grants: [{ ...taskGrant, kind: 'account' }] }],
    'extra grant field': [{ ...origin, grants: [{ ...taskGrant, expiresAt: '2026-12-03T00:00:00.000Z' }] }],
  })) {
    const row = { ...task, evidenceOrigins: origins };
    await assert.rejects(readAccountAiTask(projectId, task.id, response(row)), malformed, label);
    await assert.rejects(readAccountAiTasks(projectId, 0, response(row, '?after=0')), malformed, label);
  }
  await assert.rejects(readAccountAiTask(projectId, task.id, response({
    ...task, sourceReads: [{ ...task.sourceReads[0], grantId: taskGrant.grantId }],
  })), malformed);
});

test('anchors proposal grant origins to frozen receipts and keeps exact historical readback compatible', async () => {
  const { checkpointOwner, submittedAt, source, citation, task, taskGrant, projectGrant } = taskReceiptFixture();
  const excerpt = 'Evidence Ω';
  const entry = '@article{Garcia2025, title={Solar calibration Ω}}';
  const preparedEvidence = { sourceReads: [source], citationReads: [citation],
    sourceReadSpans: [{ threadId: 3, from: 14, to: 14 + excerpt.length }],
    citationReadSpans: [{ threadId: 3, from: 56, to: 56 + entry.length }] };
  const legacy = { taskId: task.id, round: 2, baseRevision: 5, submittedAt, rationale: 'Preserve the manuscript.',
    changes: [], questions: [] };
  const origins = [{ kind: 'source', threadId: 3, grants: [taskGrant, projectGrant] },
    { kind: 'citation', threadId: 3, grants: [projectGrant] }];
  const proposal = { ...legacy, preparedEvidence, evidenceOrigins: origins, submittingGrant: projectGrant,
    hostConnectionNumber: 2, reportedHostClient: { name: 'Manuscript reviewer', version: '1.0' } };
  const route = '/api/latex/projects/' + projectId + '/ai-tasks/' + task.id + '/proposal';
  const load = (candidate) => readAccountAiTaskProposal(projectId, task, { checkpointOwner, async request(path, { headers }) {
    assert.equal(path, route + '?round=2');
    assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    return Response.json({ currentRevision: 9, proposal: candidate, historicalEvidenceReadback: true });
  } });
  for (const candidate of [legacy, { ...legacy, preparedEvidence }, { ...legacy, submittingGrant: taskGrant }, proposal]) {
    assert.deepEqual((await load(candidate)).proposal, candidate);
  }
  const malformed = { code: 'ai-task-invalid-response' };
  for (const [label, candidate] of Object.entries({
    'proposal has no frozen reads': { ...legacy, evidenceOrigins: origins },
    'origin matches only a current task read': { ...proposal, evidenceOrigins: [{ ...origins[0], threadId: 5 }] },
    'origin points to the wrong saved version': { ...proposal, preparedEvidence: {
      ...preparedEvidence, sourceReads: [{ ...source, revision: 9 }],
    } },
    'receipt was recorded later': { ...proposal, preparedEvidence: {
      ...preparedEvidence, sourceReads: [{ ...source, recordedAt: '2026-12-02T13:00:00.000Z' }],
    } },
    'attribution nested in frozen evidence': { ...proposal, preparedEvidence: { ...preparedEvidence, evidenceOrigins: origins } },
    'attribution nested in a reference receipt': { ...proposal, preparedEvidence: {
      ...preparedEvidence, citationReads: [{ ...citation, grantId: projectGrant.grantId }],
    } },
    'invalid submitting grant ID': { ...proposal, submittingGrant: { ...projectGrant, grantId: '!'.repeat(43) } },
    'unexpected submitting grant field': { ...proposal, submittingGrant: { ...taskGrant, threadId: 3 } },
    'identity number without a submitting grant': { ...proposal, submittingGrant: undefined },
    'identity number is fractional': { ...proposal, hostConnectionNumber: 1.5 },
  })) await assert.rejects(load(candidate), malformed, label);

  for (const [kind, read, text] of [['source', source, excerpt], ['citation', citation, entry]]) {
    const receipt = { projectId, taskId: task.id, kind, read, text };
    const historical = (candidate) => readAccountAiTaskProposalEvidence(projectId, task, proposal, kind, read.threadId, {
      checkpointOwner, async request(path, { headers }) {
        assert.equal(path, route + '/evidence?kind=' + kind + '&threadId=3&round=2');
        assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
        return Response.json(candidate);
      },
    });
    assert.equal(await historical(receipt), text);
    await assert.rejects(historical({ ...receipt, evidenceOrigins: origins }), malformed);
    await assert.rejects(historical({ ...receipt, read: { ...read, grantId: taskGrant.grantId } }), malformed);
    await assert.rejects(historical({ ...receipt, read: { ...read, recordedAt: submittedAt } }), malformed);
  }
});

test('reads an open first proposal and its evidence by round and preserves single-round service compatibility', async () => {
  const { task, source, submittedAt, checkpointOwner } = taskReceiptFixture();
  const { proposalRound, ...firstTask } = task;
  const text = 'April result';
  const proposal = { taskId: firstTask.id, baseRevision: source.revision, submittedAt, rationale: 'Check April.', questions: [], changes: [],
    preparedEvidence: { sourceReads: [source], sourceReadSpans: [{ threadId: source.threadId, from: 4, to: 4 + text.length }] } };
  const path = `/api/latex/projects/${projectId}/ai-tasks/${firstTask.id}/proposal`;
  const route = path + '/evidence?kind=source&threadId=' + source.threadId;
  const expected = { projectId, taskId: firstTask.id, kind: 'source', read: source, text };
  const calls = [];
  function options(responses, signal) {
    calls.length = 0;
    return { checkpointOwner, signal, async request(url, { headers, method = 'GET' }) {
      assert.equal(method, 'GET');
      assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
      calls.push(url);
      assert.ok(responses.length, 'Unexpected additional proposal request');
      return responses.shift()();
    } };
  }
  const ok = (body) => () => Response.json(body);
  const refused = (status, error) => () => Response.json({ error }, { status });
  const selected = await readAccountAiTaskProposal(projectId, firstTask, options([ok({ currentRevision: 7, proposal })]));
  assert.deepEqual(selected.proposal, proposal);
  assert.deepEqual(calls, [path + '?round=1']);
  const evidence = (taskRow, stored, request) => readAccountAiTaskProposalEvidence(projectId, taskRow, stored, 'source', source.threadId, request);
  assert.equal(await evidence(firstTask, proposal, options([ok(expected)])), text);
  assert.deepEqual(calls, [route + '&round=1']);
  assert.equal(await evidence(firstTask, proposal, options([refused(400, 'ai-task-input'), ok(expected)])), text);
  assert.deepEqual(calls, [route + '&round=1', route]);
  for (const [status, code] of [[400, 'another-input-error'], [401, 'sign-in-required'], [403, 'access-denied'],
    [404, 'proposal-evidence-unavailable'], [409, 'review-session-changed'], [503, 'ai-task-input']]) {
    await assert.rejects(evidence(firstTask, proposal, options([refused(status, code)])), { status, code });
    assert.deepEqual(calls, [route + '&round=1']);
  }
  for (const round of [1, proposalRound]) {
    await assert.rejects(evidence({ ...firstTask, proposalRound: round }, { ...proposal, round }, options([refused(400, 'ai-task-input')])),
      { status: 400, code: 'ai-task-input' });
    assert.deepEqual(calls, [route + '&round=' + round]);
  }
  const abort = new AbortController();
  const canceled = options([() => { abort.abort(); return refused(400, 'ai-task-input')(); }], abort.signal);
  await assert.rejects(evidence(firstTask, proposal, canceled), { name: 'AbortError' });
  assert.deepEqual(calls, [route + '&round=1']);
});

test('binds a reopened proposal to the original full decline and its next review round', async () => {
  const { task, actor, checkpointOwner, submittedAt } = taskReceiptFixture();
  const original = { ...task, status: 'reviewed', proposalDecidedAt: submittedAt };
  const proposal = { taskId: task.id, round: 2, baseRevision: 7, submittedAt, rationale: 'Check April.', questions: [],
    changes: [{ id: 1, threadId: 3, path: 'paper.tex', from: 4, to: 7, before: 'old', after: 'new' }] };
  const decision = { projectId, taskId: task.id, operationId: 'declined', round: 2, revision: 7, actor,
    decidedAt: submittedAt, acceptedChangeIds: [], declinedChangeIds: [1] };
  const receipt = { projectId, taskId: task.id, operationId: 'reopen-early', decisionOperationId: 'declined',
    round: 2, reopenedRound: 3, revision: 7, actor, reconsideredAt: submittedAt };
  const originalRead = { currentRevision: 7, proposal, decision };
  const read = (row, response) => readAccountAiTaskProposal(projectId, row,
    { checkpointOwner, request: async () => Response.json(response) });
  assert.equal((await read(original, { ...originalRead, mayReconsider: true })).mayReconsider, true);
  assert.deepEqual((await read(original, { ...originalRead, reconsideration: receipt })).reconsideration, receipt);
  const reopened = { ...task, proposalRound: 3 };
  const newRead = { currentRevision: 7, proposal: { ...proposal, round: 3 }, reopenedFrom: receipt };
  assert.deepEqual((await read(reopened, newRead)).reopenedFrom, receipt);
  const badResponse = { code: 'ai-task-invalid-response' };
  await assert.rejects(read(reopened, { ...newRead, reopenedFrom: { ...receipt, reopenedRound: 4 } }), badResponse);
  await assert.rejects(read(original, { ...originalRead, reconsideration: { ...receipt, decisionOperationId: 'different' } }), badResponse);
  await assert.rejects(read(original, { ...originalRead, currentRevision: 8, mayReconsider: true }), badResponse);
  await assert.rejects(read(original, { ...originalRead, reconsideration: receipt, mayReconsider: true }), badResponse);
  const action = { type: 'reconsider', round: 2, decisionOperationId: 'declined', expectedRevision: 7, roomEpoch: 'current-room' };
  const send = (response) => postAccountAiTaskProposalReconsideration(projectId, original, decision,
    { id: receipt.operationId, action }, { checkpointOwner, async request(path, { method, headers, body }) {
      assert.equal(path, `/api/latex/projects/${projectId}/ai-tasks/${task.id}/proposal`);
      assert.equal(method, 'POST');
      assert.equal(headers['Idempotency-Key'], receipt.operationId);
      assert.equal(headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
      assert.deepEqual(JSON.parse(body), action);
      return Response.json({ reconsideration: response });
    } });
  assert.deepEqual(await send(receipt), receipt);
  await assert.rejects(send({ ...receipt, revision: 8 }), badResponse);
});

test('the exact same-origin room exchanges the complete document before resolving readiness', options, async (t) => {
  const service = await fixture(t);
  const doc = service.document();
  const statuses = [];
  const connection = service.connect(doc, (status) => statuses.push(status));
  assert.equal(connection.getStatus(), 'connecting');
  await connection.ready;
  assert.deepEqual(snapshot(doc), saved);
  assert.equal(projectMaps(doc).comments.get('review'), 'Shared review');
  assert.deepEqual(statuses, ['connecting', 'synced']);
  assert.deepEqual(service.attempts.map(({ url }) => url), [
    service.origin.replace(/^http:/u, 'ws:') + '/api/latex/rooms/' + projectId,
  ]);

  const second = service.document();
  await service.connect(second).ready;
  const update = new Promise((resolve) => second.once('update', resolve));
  const live = projectMaps(doc).files.get('article.tex');
  live.insert(live.length, '\nAnother editor added a result.');
  await update;
  assert.match(snapshot(second).files['article.tex'], /Another editor added a result\./u);

  const subscribed = [];
  const unsubscribe = connection.subscribe((status) => subscribed.push(status));
  unsubscribe();
  connection.close();
  connection.close();
  assert.equal(connection.getStatus(), 'offline');
  assert.deepEqual(subscribed, []);
  assert.deepEqual(snapshot(doc).files['article.tex'], live.toString());
});

test('the client negotiates a checkpoint and sends it after its previous Yjs edit', options, async (t) => {
  const stored = [];
  const service = await fixture(t, { checkpoint: {
    describe() { return { revision: 1, checkpointOwner: 'A'.repeat(43) }; },
    save(_request, id, operation, encode) {
      assert.equal(id, projectId);
      assert.equal(operation.expectedRevision, 1);
      const doc = new Y.Doc();
      try { Y.applyUpdate(doc, encode()); stored.push(snapshot(doc).files['article.tex']); }
      finally { doc.destroy(); }
      return { status: 200, receipt: { projectId: id, status: 'committed', headRevision: 2, snapshotRevision: 2 } };
    },
  } });
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  const { checkpoint } = connection;
  const capability = await checkpointReady(connection, t.signal);
  assert.ok(capability?.roomEpoch);
  assert.deepEqual(capability, { roomEpoch: capability.roomEpoch, revision: 1, checkpointOwner: 'A'.repeat(43) });

  const text = projectMaps(doc).files.get('article.tex');
  text.insert(text.length, '\nBefore save');
  const operation = { id: 'checkpoint-1', roomEpoch: capability.roomEpoch, expectedRevision: 1, generation: 17,
    checkpointOwner: capability.checkpointOwner, capability };
  await assert.rejects(checkpoint.send({ ...operation, capability: { ...capability } }, t.signal), /interrupted/u);
  let sent = false;
  const savedResult = checkpoint.send(operation, t.signal, () => { sent = true; });
  assert.equal(sent, true);
  text.insert(text.length, '\nAfter save');
  const result = await savedResult;
  assert.equal(result.type, 'checkpoint-result');
  assert.equal(result.clientGeneration, 17);
  assert.equal(result.generation, 1);
  assert.deepEqual(stored, [saved.files['article.tex'] + '\nBefore save']);
  assert.match(text.toString(), /After save/u);
});

test('fresh named discovery holds the original socket and the save until a delayed checkpoint proves the room', options, async (t) => {
  const marker = resumeProof.expectedCheckpointOwner;
  const account = { checkpointOwner: marker, owner: 'K'.repeat(43) };
  const heldFor = 1_600;
  const stored = [];
  const http = [];
  const service = await fixture(t, { discoveryDelay: () => heldFor, checkpoint: {
    ...historyCheckpoint,
    save(_request, id, operation, encode) {
      assert.equal(id, projectId);
      const savedDoc = new Y.Doc();
      try {
        Y.applyUpdate(savedDoc, encode());
        stored.push({ expectedRevision: operation.expectedRevision, project: snapshot(savedDoc) });
      } finally { savedDoc.destroy(); }
      return { status: 200, receipt: { projectId: id, status: 'committed', headRevision: 2, snapshotRevision: 2 } };
    },
  } });
  const doc = service.document();
  const joined = service.connect(doc, undefined, { namedAccount: true, admissionCheckpointOwner: marker });
  let ready = false;
  void joined.ready.then(() => { ready = true; }, () => {});
  await service.discoveryStarted;
  const began = performance.now();
  const checkOwner = verifyLocalDraftRoom(joined.checkpoint, account, t.signal).then(owner => ({ owner }), error => ({ error: error.message }));
  const saver = createAccountSnapshotSaver(doc, { id: projectId, revision: 1 }, { checkpoint: joined.checkpoint, request(path, request) {
    http.push([path, request.method, request.body.byteLength]);
    return Response.json({ projectId, status: 'unchanged', headRevision: 1, snapshotRevision: 1 });
  } });
  t.after(() => saver.close());
  await delay(950, undefined, { signal: t.signal });
  await saver.save();
  assert.deepEqual(http, [], 'A delayed current proof must not select the covered PUT fallback.');
  assert.equal(ready, false);
  assert.equal(saver.getState().available, false);
  assert.deepEqual(snapshot(doc), saved);

  await joined.ready;
  assert.ok(performance.now() - began >= heldFor - 50);
  assert.deepEqual(await checkOwner, { owner: account.owner });
  assert.equal(joined.checkpoint.getCapability()?.checkpointOwner, marker);
  assert.equal(joined.checkpoint.getCapability()?.historyId, historyId);
  assert.notEqual(saver.getState().available, false);
  projectMaps(doc).files.get('article.tex').insert(0, 'A saved room edit.\n');
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 2 });
  assert.deepEqual(stored, [{ expectedRevision: 1, project: snapshot(doc) }]);
  assert.deepEqual(http, []);
  assert.equal(service.attempts.length, 1);
  assert.equal(service.attempts[0].httpStatus, 101);
  assert.equal(service.attempts[0].trace.filter(([direction, frame]) => direction === 'sent' && frame === 'checkpoint').length, 1);
});

test('a different signed checkpoint owner cannot complete an initial named room admission', options, async (t) => {
  const service = await fixture(t, { discoveryDelay: () => 900, checkpoint: { ...historyCheckpoint,
    describe: () => ({ ...historyCheckpoint.describe(), checkpointOwner: 'B'.repeat(43) }),
  } });
  const connection = service.connect(service.document(), undefined, { namedAccount: true, admissionCheckpointOwner: resumeProof.expectedCheckpointOwner });
  await assert.rejects(connection.ready, { code: 'session-changed' });
  assert.equal(connection.checkpoint.canStartSave(), false);
  assert.equal(connection.checkpoint.getCapability(), null);
  assert.equal(connection.getStatus(), 'offline');
  assert.equal(service.attempts.length, 1);
});

test('closing a fresh named discovery cannot admit a later stale proof', options, async (t) => {
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  service.withholdDiscovery();
  const connection = service.connect(service.document(), undefined, { namedAccount: true, admissionCheckpointOwner: resumeProof.expectedCheckpointOwner });
  const socket = await service.discoveryStarted;
  const closed = once(socket, 'close', { signal: t.signal });
  connection.close();
  await assert.rejects(connection.ready, { name: 'AbortError' });
  await closed;
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'checkpoint-ready', version: 1, roomEpoch: 'old-epoch', ...historyCheckpoint.describe() })), false);
  assert.equal(connection.checkpoint.getCapability(), null);
  assert.equal(connection.checkpoint.canStartSave(), false);
  assert.equal(service.attempts.length, 1);
});

test('anonymous discovery and older named peers keep a bounded legacy save path', { timeout: 7_000 }, async (t) => {
  const service = await fixture(t);
  const began = performance.now();
  const namedDocument = service.document();
  const named = service.connect(namedDocument, undefined, { namedAccount: true, admissionCheckpointOwner: resumeProof.expectedCheckpointOwner });
  const anonymous = service.connect(service.document(), undefined, { admissionCheckpointOwner: resumeProof.expectedCheckpointOwner });
  const unmarked = service.connect(service.document(), undefined, { namedAccount: true });
  await Promise.all([anonymous.ready, unmarked.ready]);
  assert.equal(named.checkpoint.getCapability(), undefined);
  service.attempts[0].socket.emit('message', Buffer.from(JSON.stringify({ type: 'checkpoint-ready', version: 0,
    roomEpoch: 'older-socket', ...historyCheckpoint.describe() })), false);
  assert.equal(await checkpointReady(anonymous, t.signal), null);
  assert.equal(await checkpointReady(unmarked, t.signal), null);
  assert.equal(anonymous.checkpoint.canStartSave(), true);
  assert.equal(unmarked.checkpoint.canStartSave(), true);
  assert.equal(named.checkpoint.getCapability(), undefined);
  assert.equal(named.checkpoint.canStartSave(), false);
  await named.ready;
  assert.ok(performance.now() - began >= 4_900);
  assert.equal(named.checkpoint.getCapability(), null);
  assert.equal(named.checkpoint.canStartSave(), true);
  let pendingSignal;
  const saver = createAccountSnapshotSaver(namedDocument, { id: projectId, revision: 1 }, { checkpoint: named.checkpoint,
    request(_path, options) {
      assert.equal(options.method, 'PUT');
      pendingSignal = options.signal;
      return new Promise((_resolve, reject) => pendingSignal.addEventListener('abort', () => reject(pendingSignal.reason), { once: true }));
    },
  });
  t.after(() => saver.close());
  const waiting = saver.save();
  assert.equal(pendingSignal.aborted, false);
  service.attempts[0].socket.emit('message', Buffer.from(JSON.stringify({ type: 'checkpoint-ready', version: 1,
    roomEpoch: 'older-socket', ...historyCheckpoint.describe(), checkpointOwner: 'B'.repeat(43) })), false);
  await waiting;
  await whenStatus(named, 'offline');
  assert.equal(pendingSignal.aborted, true);
  assert.equal(saver.getState().status, 'session-changed');
  assert.equal(named.getIssue(), 'session-changed');
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [101, 101, 101]);
});

test('a cold account connection requires a valid path segment and an empty Yjs document', options, async (t) => {
  const service = await fixture(t);
  const doc = service.document();
  assert.throws(() => connectAccountRoom(doc, 'nested/id'), TypeError);
  assert.throws(() => connectAccountRoom(doc, 'project?local=yes'), TypeError);
  putProject(doc, saved);
  assert.throws(() => connectAccountRoom(doc, projectId), /new, empty document/u);
  assert.throws(() => connectAccountRoom(doc, projectId, undefined, { expectedCheckpointOwner: 'unreadable' }), /expected checkpoint owner/u);
  assert.throws(() => connectAccountRoom(doc, projectId, undefined, { expectedCheckpointOwner: resumeProof.expectedCheckpointOwner }), /session and history/u);
  assert.deepEqual(service.attempts, []);
});

test('exposes retained downloads from a named checkpoint without requiring private assets', options, async t => {
  const marked = markedCheckpoint.describe();
  for (const [name, descriptor, named, eligible] of [
    ['eligible signed account', { ...marked, retainedDownloads: true }, true, true],
    ['older signed checkpoint', marked, true, false],
    ['unsigned checkpoint', { revision: 1, retainedDownloads: true }, false, false],
  ]) await t.test(name, async t => {
    const service = await fixture(t, { checkpoint: { ...markedCheckpoint, describe: () => descriptor },
      presenceMember: (_request, _project, owner) => named && owner === marked.checkpointOwner
        ? { id: 'M'.repeat(43), role: 'owner', displayName: 'Named fixture' } : null });
    const connection = service.connect(service.document());
    await connection.ready;
    const capability = await checkpointReady(connection, t.signal);
    assert.equal(capability.checkpointOwner, named ? marked.checkpointOwner : undefined);
    assert.equal(Object.hasOwn(capability, 'retainedDownloads'), eligible);
    assert.equal(capability.restoreSyncVersion, eligible ? 1 : undefined);
    if (eligible) assert.equal(capability.retainedDownloads, true);
    assert.equal(Object.hasOwn(capability, 'privateAssets'), false);
  });
});

test('an explicitly resumed local replica verifies its first socket and synchronizes with the current room', { timeout: 7_000 }, async (t) => {
  const heldFor = 3_350;
  const service = await fixture(t, { checkpoint: historyCheckpoint, discoveryDelay: attempts => attempts === 2 ? heldFor : 0 });
  const keeper = service.document();
  const keeperConnection = service.connect(keeper);
  await keeperConnection.ready;
  const { checkpointOwner } = await checkpointReady(keeperConnection, t.signal);
  const retained = service.document();
  Y.applyUpdate(retained, Y.encodeStateAsUpdate(keeper));
  const local = 'A retained local edit.\n';
  const remote = '\nA shared edit after the local capture.';
  const keeperText = projectMaps(keeper).files.get('article.tex');
  const retainedText = projectMaps(retained).files.get('article.tex');
  keeperText.insert(keeperText.length, remote);
  retainedText.insert(0, local);
  const received = new Promise(resolve => keeper.once('update', resolve));

  const recovery = recoveryRecorder(retained);
  const began = performance.now();
  const connection = service.connect(retained, undefined, { ...resumeProof, recovery: recovery.recovery });
  assert.equal(connection.checkpoint.canResume(), false);
  assert.equal(connection.checkpoint.canStartSave(), false);
  await connection.ready;
  assert.ok(performance.now() - began >= heldFor);
  assert.equal(connection.checkpoint.getCapability()?.checkpointOwner, checkpointOwner);
  assert.equal(connection.checkpoint.getCapability()?.historyId, historyId);
  assert.equal(connection.checkpoint.canResume(), true);
  assert.equal(connection.checkpoint.canStartSave(), true);
  await received;

  const expected = local + saved.files['article.tex'] + remote;
  assert.equal(retainedText.toString(), expected);
  assert.equal(keeperText.toString(), expected);
  assert.equal(recovery.saved.length, 1);
  const backup = await recovery.saved[0];
  assert.equal(backup.kind, 'incoming');
  assert.equal(backup.base, undefined);
  assert.equal(backup.before.files['article.tex'], local + saved.files['article.tex']);
  assert.equal(backup.after.files['article.tex'], expected);
  assert.deepEqual(recovery.errors, []);
  const { trace } = service.attempts[1];
  const proof = trace.findIndex(([direction, kind]) => direction === 'received' && kind === 'checkpoint-ready');
  assert.ok(proof > 0);
  assert.deepEqual(trace.slice(0, proof).filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
  assert.ok(trace.slice(proof + 1).some(([direction, kind]) => direction === 'sent' && kind === 'state-update'));
});

test('backs up both offline drafts when collaborators reconnect in separate exchanges', options, async (t) => {
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  const first = service.document();
  const second = service.document();
  first.clientID = 77;
  second.clientID = 123;
  const beforeFirst = recoveryRecorder(first);
  const beforeSecond = recoveryRecorder(second);
  let firstSocket;
  let secondSocket;
  const firstRoom = service.connect(first, (status) => {
    if (status === 'connecting') firstSocket = service.attempts.at(-1).socket;
  }, { recovery: beforeFirst.recovery });
  const secondRoom = service.connect(second, (status) => {
    if (status === 'connecting') secondSocket = service.attempts.at(-1).socket;
  }, { recovery: beforeSecond.recovery });
  const keeper = service.document();
  const keeperRoom = service.connect(keeper);
  await Promise.all([firstRoom.ready, secondRoom.ready, keeperRoom.ready]);
  await Promise.all([checkpointReady(firstRoom, t.signal), checkpointReady(secondRoom, t.signal)]);

  const paper = (doc) => projectMaps(doc).files.get('article.tex');
  const online = ' A change while everyone is online.';
  const baseline = saved.files['article.tex'] + online;
  const receivedOnline = [first, second].map(doc => once(doc, 'update', { signal: t.signal }));
  paper(keeper).insert(paper(keeper).length, online);
  await Promise.all(receivedOnline);
  assert.deepEqual(beforeFirst.saved, []);
  assert.deepEqual(beforeSecond.saved, []);

  service.withholdDiscovery();
  const offline = [firstRoom, secondRoom].map(room => whenStatus(room, 'offline'));
  firstSocket.terminate();
  secondSocket.terminate();
  await Promise.all(offline);
  function replaceSaved(doc, label) {
    const text = paper(doc);
    const offset = text.toString().indexOf('Saved');
    assert.ok(offset >= 0);
    doc.transact(() => {
      text.delete(offset, 'Saved'.length);
      text.insert(offset, label);
    });
  }
  replaceSaved(first, 'Local');
  replaceSaved(second, 'Peer');
  const waiting = [firstRoom, secondRoom].map(room => whenStatus(room, 'connecting'));
  firstRoom.retry();
  secondRoom.retry();
  await Promise.all(waiting);
  const parked = [firstSocket, secondSocket];
  await Promise.all(parked.map(socket => socket.readyState === WebSocket.OPEN ? undefined : once(socket, 'open', { signal: t.signal })));
  assert.deepEqual(parked.map(socket => socket.trace.filter(([direction]) => direction === 'sent')),
    [[['sent', 'discovery']], [['sent', 'discovery']]]);

  const firstOffline = whenStatus(firstRoom, 'offline');
  parked[0].terminate();
  await firstOffline;
  service.withholdDiscovery(false);
  const firstReceived = once(keeper, 'update', { signal: t.signal });
  firstRoom.retry();
  await Promise.all([whenStatus(firstRoom, 'synced'), firstReceived]);
  assert.equal(paper(keeper).toString(), baseline.replace('Saved', 'Local'));
  assert.equal(beforeFirst.saved.length, 1);
  const firstOfflineCopy = await beforeFirst.saved[0];
  assert.equal(firstOfflineCopy.kind, 'offline');
  assert.equal(firstOfflineCopy.before.files['article.tex'], baseline.replace('Saved', 'Local'));
  assert.deepEqual(beforeSecond.saved, []);

  const secondOffline = whenStatus(secondRoom, 'offline');
  parked[1].terminate();
  await secondOffline;
  const latePeer = once(first, 'update', { signal: t.signal });
  secondRoom.retry();
  await Promise.all([whenStatus(secondRoom, 'synced'), latePeer]);
  const merged = baseline.replace('Saved', 'LocalPeer');
  assert.equal(paper(first).toString(), merged);
  assert.equal(paper(second).toString(), merged);
  assert.equal(beforeFirst.saved.length, 2);
  assert.equal(beforeSecond.saved.length, 1);
  for (const [record, text] of [[beforeFirst.saved[1], 'Local'], [beforeSecond.saved[0], 'Peer']]) {
    const entry = await record;
    assert.equal(entry.kind, 'incoming');
    assert.deepEqual(entry.base, { files: { 'article.tex': baseline, 'sections/results.tex': saved.files['sections/results.tex'] } });
    assert.equal(entry.before.files['article.tex'], baseline.replace('Saved', text));
    assert.equal(entry.after.files['article.tex'], merged);
    assert.deepEqual(entry.overlaps.overlapFiles, ['article.tex']);
  }
  assert.deepEqual(beforeFirst.errors, []);
  assert.deepEqual(beforeSecond.errors, []);
});

test('keeps its offline backup and stops waiting for a late peer after the next local edit', options, async (t) => {
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  const doc = service.document();
  const journal = recoveryRecorder(doc);
  let socket;
  const client = service.connect(doc, (status) => {
    if (status === 'connecting') socket = service.attempts.at(-1).socket;
  }, { recovery: journal.recovery });
  await client.ready;
  await checkpointReady(client, t.signal);
  const peer = service.document();
  await service.connect(peer).ready;

  async function disconnect() {
    const offline = whenStatus(client, 'offline');
    socket.terminate();
    await offline;
  }
  const text = projectMaps(doc).files.get('article.tex');
  const peerText = projectMaps(peer).files.get('article.tex');
  await disconnect();
  const firstUpdate = once(doc, 'update', { signal: t.signal });
  client.retry();
  await whenStatus(client, 'synced');
  peerText.insert(peerText.length, '\nEdit after reconnect without local changes.');
  await firstUpdate;
  assert.deepEqual(journal.saved, []);

  await disconnect();
  const local = '\nOffline locally.';
  text.insert(text.length, local);
  client.retry();
  await whenStatus(client, 'synced');
  assert.equal(journal.saved.length, 1);
  const retained = await journal.saved[0];
  assert.equal(retained.kind, 'offline');
  assert.ok(retained.before.files['article.tex'].endsWith(local));

  text.insert(0, '% Back online\n');
  const later = once(doc, 'update', { signal: t.signal });
  peerText.insert(0, '% A later peer edit\n');
  await later;
  assert.equal(journal.saved.length, 1);
  assert.deepEqual(journal.errors, []);
});

for (const [name, fields, reason] of [
  ['another session', { checkpointOwner: 'B'.repeat(43), historyId }, 'session-changed'],
  ['a missing session', {}, 'session-unverified'],
  ['a missing history', markedCheckpoint.describe(), 'session-unverified'],
  ['a replaced history', { ...markedCheckpoint.describe(), historyId: replacementHistory }, 'history-changed'],
]) {
  test(`a retained first connection sends no Yjs for ${name}`, options, async (t) => {
    const service = await fixture(t, { checkpoint: { ...markedCheckpoint, describe: () => ({ revision: 1, ...fields }) } });
    const keeper = service.document();
    await service.connect(keeper).ready;
    const retained = service.document();
    Y.applyUpdate(retained, Y.encodeStateAsUpdate(keeper));
    projectMaps(retained).files.get('article.tex').insert(0, 'Private local change.\n');
    const before = Y.encodeStateAsUpdate(retained);
    const connection = service.connect(retained, undefined, resumeProof);
    await assert.rejects(connection.ready, { code: reason });
    assert.equal(connection.getStatus(), 'offline');
    assert.equal(connection.getIssue(), reason);
    assert.equal(connection.checkpoint.canResume(), false);
    assert.equal(connection.checkpoint.canStartSave(), false);
    assert.deepEqual(Y.encodeStateAsUpdate(retained), before);
    assert.equal(snapshot(keeper).files['article.tex'], saved.files['article.tex']);
    assert.deepEqual(service.attempts[1].trace.filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
  });
}

test('an open replica stops reconnecting when its project history changes', options, async (t) => {
  let currentHistory = historyId;
  const service = await fixture(t, { checkpoint: { ...markedCheckpoint,
    describe: () => ({ ...markedCheckpoint.describe(), historyId: currentHistory }),
  } });
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  assert.equal((await checkpointReady(connection, t.signal)).historyId, historyId);
  currentHistory = replacementHistory;
  const stopped = new Promise(resolve => {
    const unsubscribe = connection.subscribe(() => {
      if (connection.getIssue() !== 'history-changed') return;
      unsubscribe();
      resolve();
    });
  });
  service.attempts[0].socket.terminate();
  await whenStatus(connection, 'offline');
  const edit = 'This edit stays local. ';
  projectMaps(doc).files.get('article.tex').insert(0, edit);
  await stopped;
  assert.equal(connection.canRetry(), false);
  assert.equal(connection.checkpoint.canStartSave(), false);
  assert.equal(snapshot(doc).files['article.tex'], edit + saved.files['article.tex']);
  assert.deepEqual(service.attempts[1].trace.filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
});

test('canceling a parked first connection during discovery keeps its edits local', options, async (t) => {
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  const doc = service.document();
  putProject(doc, saved);
  service.withholdDiscovery();
  const connection = service.connect(doc, undefined, resumeProof);
  const { socket, trace } = service.attempts[0];
  await once(socket, 'message', { signal: t.signal });
  assert.equal(connection.getStatus(), 'connecting');
  assert.equal(connection.checkpoint.canStartSave(), false);
  const closed = once(socket, 'close', { signal: t.signal });
  connection.close();
  await assert.rejects(connection.ready, { name: 'AbortError' });
  await closed;
  assert.deepEqual(trace, [['sent', 'discovery'], ['received', 'state-vector']]);
  assert.deepEqual(snapshot(doc), saved);
});

test('a refused first connection stays offline until a new explicit attempt', options, async (t) => {
  const service = await fixture(t);
  service.setEditor(false);
  const statuses = [];
  const connection = service.connect(service.document(), (status) => statuses.push(status));
  await assert.rejects(connection.ready, { code: 'offline', beforeSocketOpen: true });
  await delay(300);
  assert.equal(service.attempts.length, 1);
  assert.deepEqual(statuses, ['connecting', 'offline']);
  service.setEditor(true);
  const editor = service.document();
  await service.connect(editor).ready;
  assert.deepEqual(snapshot(editor), saved);
});

test('transfers a large room snapshot and coalesces edits for a backed-up peer', options, async (t) => {
  const projectContents = { ...saved, files: { ...saved.files, 'payload.bin': new Uint8Array(9 * accountRoomChunkBytes).fill(253) } };
  const backend = await fixture(t, { checkpoint: markedCheckpoint, projectContents });
  const originalSend = WebSocket.prototype.send;
  const buffer = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'bufferedAmount');
  let slowRelay;
  let congested = false;
  t.mock.method(WebSocket.prototype, 'send', function recordFirstRelay(...args) {
    if (this._isServer) slowRelay ??= this;
    return originalSend.apply(this, args);
  });
  Object.defineProperty(WebSocket.prototype, 'bufferedAmount', { ...buffer, get() {
    return this === slowRelay && congested ? 5 * accountRoomChunkBytes : buffer.get.call(this);
  } });
  t.after(() => Object.defineProperty(WebSocket.prototype, 'bufferedAmount', buffer));

  const slowDocument = backend.document();
  const slow = backend.connect(slowDocument);
  await slow.ready;
  const [joining] = backend.attempts;
  const messages = () => joining.trace.filter(([direction]) => direction === 'received').map(([, kind]) => kind);
  assert.equal(messages().filter(kind => kind === 'delivery-chunk').length, 10);
  assert.deepEqual(snapshot(slowDocument).files['payload.bin'], projectContents.files['payload.bin']);
  const writerDocument = backend.document();
  const fastDocument = backend.document();
  await Promise.all([backend.connect(writerDocument).ready, backend.connect(fastDocument).ready]);
  const text = document => document.getMap('files').get(saved.main);
  const initial = text(slowDocument).toString();
  const expected = 'Two edits: ' + initial;
  congested = true;
  text(writerDocument).insert(0, 'edits: ');
  text(writerDocument).insert(0, 'Two ');
  while (text(fastDocument).toString() !== expected) await delay(10, undefined, { signal: t.signal });
  assert.equal(text(slowDocument).toString(), initial);
  assert.equal(slow.getStatus(), 'synced');
  congested = false;
  while (text(slowDocument).toString() !== expected) await delay(10, undefined, { signal: t.signal });
  assert.equal(messages().filter(kind => kind === 'request-state-vector').length, 1);
  assert.equal(messages().includes('edit'), false);
  assert.equal(backend.attempts.length, 3);
  assert.equal(slow.getStatus(), 'synced');
});

test('finishes a near-limit sync after a second state request while the first reply is draining', options, async t => {
  const binary = new Uint8Array(7 * 1024 * 1024).fill(57);
  const projectContents = { ...saved, files: { ...saved.files, 'payload.bin': binary } };
  const backend = await fixture(t, { checkpoint: markedCheckpoint, projectContents });
  const writerDocument = backend.document();
  await backend.connect(writerDocument).ready;

  const capture = Promise.withResolvers();
  const originalSend = WebSocket.prototype.send;
  let joiningSocket, joiningRelay;
  t.mock.method(WebSocket.prototype, 'send', function recordProgress(message, ...args) {
    if (!joiningSocket && this === backend.attempts[1]?.socket && frameKind(message) === 'state-vector') {
      joiningSocket = this;
      this.pause();
      capture.resolve(Uint8Array.from(message));
    }
    if (joiningSocket && this._isServer && !joiningRelay && frameKind(message) === 'delivery-chunk') {
      joiningRelay = this;
    }
    return originalSend.call(this, message, ...args);
  });
  t.after(() => joiningSocket?.resume());

  const joiningDocument = backend.document();
  const joining = backend.connect(joiningDocument);
  const initialStateRequest = await capture.promise;
  while (!joiningRelay || joiningRelay.bufferedAmount < 1024 * 1024) await delay(5, undefined, { signal: t.signal });

  const repeatedRequest = once(joiningRelay, 'message', { signal: t.signal });
  joiningSocket.send(initialStateRequest);
  await repeatedRequest;
  assert.equal(joiningRelay.readyState, WebSocket.OPEN, 'A duplicate state request must not drop the draining socket.');

  const main = writerDocument.getMap('files').get(saved.main);
  main.insert(0, 'Edit while the reader is catching up. ');
  joiningSocket.resume();
  await joining.ready;
  while (joiningDocument.getMap('files').get(saved.main).toString() !== main.toString()) {
    await delay(5, undefined, { signal: t.signal });
  }
  assert.deepEqual(snapshot(joiningDocument).files['payload.bin'], binary);
  const receivedFrames = backend.attempts[1].trace.filter(([direction]) => direction === 'received').map(([, frame]) => frame);
  assert.equal(receivedFrames.filter(frame => frame === 'request-state-vector').length, 1);
  assert.equal(receivedFrames.filter(frame => frame === 'delivery-chunk').length, 57);
  assert.equal(backend.attempts.length, 2);
});

test('times out a partial room snapshot once incoming chunk progress stops', options, async (t) => {
  const projectContents = { ...saved, files: { ...saved.files, 'payload.bin': new Uint8Array(2 * accountRoomChunkBytes) } };
  const backend = await fixture(t, { checkpoint: markedCheckpoint, projectContents });
  const originalSend = WebSocket.prototype.send;
  let chunks = 0;
  t.mock.method(WebSocket.prototype, 'send', function stallIncompleteMessage(data, ...args) {
    if (this._isServer && typeof data !== 'string' && data[0] === accountRoomChunkType && ++chunks > 1) return;
    return originalSend.call(this, data, ...args);
  });
  const replica = backend.document();
  const pending = backend.connect(replica, null, { timeoutMs: 180 });
  await assert.rejects(pending.ready, { code: 'timeout' });
  assert.ok(chunks > 1);
  assert.equal(backend.attempts[0].trace.filter(([, kind]) => kind === 'delivery-chunk').length, 1);
  assert.equal(replica.getMap('files').has('payload.bin'), false);
  assert.equal(pending.getStatus(), 'offline');
});

test('a real first handshake can take more than ten seconds and synchronize without an admission query', { timeout: 17_000 }, async (t) => {
  const heldFor = 11_000;
  const marker = markedCheckpoint.describe().checkpointOwner;
  let reads = 0;
  const service = await fixture(t, { checkpoint: historyCheckpoint,
    gateUpgrade(socket, upgrade) {
      const timer = setTimeout(upgrade, heldFor);
      socket.once('close', () => clearTimeout(timer));
    },
    readRoomAdmission(_request, response) {
      reads++;
      response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ version: 1, roomAdmission: 'unknown' }));
    },
  });
  const began = performance.now();
  const doc = service.document();
  const connection = service.connect(doc, undefined, { namedAccount: true, admissionCheckpointOwner: marker });
  await connection.ready;
  assert.ok(performance.now() - began >= heldFor);
  const proof = await checkpointReady(connection, t.signal);
  assert.equal(proof.historyId, historyId);
  assert.equal(proof.checkpointOwner, marker);
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [101]);
  assert.equal(reads, 0);
  assert.deepEqual(snapshot(doc), saved);
});

test('a temporary first upgrade refusal retries after signed admission and a current denial stops', { timeout: 7_000 }, async (t) => {
  const marker = markedCheckpoint.describe().checkpointOwner;
  const reads = [];
  let firstUpgrade = true;
  let allow = true;
  const service = await fixture(t, { checkpoint: historyCheckpoint,
    gateUpgrade(socket, upgrade) {
      if (!firstUpgrade) return upgrade();
      firstUpgrade = false;
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    },
    readRoomAdmission(request, response) {
      const status = allow ? 200 : 403;
      reads.push({ checkpointOwner: request.headers['x-strata-checkpoint-owner'], status, at: performance.now() });
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(allow
        ? { version: 1, roomAdmission: 'unknown' } : { error: 'edit-access-required' }));
    },
  });
  const settings = { namedAccount: true, admissionCheckpointOwner: marker };
  const states = [];
  const doc = service.document();
  const connection = service.connect(doc, status => states.push(status), settings);
  await connection.ready;
  assert.ok(performance.now() - reads[0].at >= 1_950, 'the retry must wait for the first backoff');
  assert.equal((await checkpointReady(connection, t.signal)).checkpointOwner, marker);
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [503, 101]);
  assert.deepEqual(service.attempts[0].trace, []);
  assert.deepEqual(states, ['connecting', 'synced']);
  assert.deepEqual(snapshot(doc), saved);

  allow = false;
  service.setMemberRole('viewer');
  const refusedDraft = service.document();
  const refused = service.connect(refusedDraft, undefined, settings);
  const failure = await refused.ready.catch(error => error);
  assert.equal(failure.code, 'offline');
  assert.equal(failure.beforeSocketOpen, true);
  assert.equal(await readAccountRoomRefusal(failure, projectId, marker, t.signal), null);
  refused.retry();
  assert.equal(refused.canRetry(), false);
  assert.equal(Y.encodeStateVector(refusedDraft).byteLength, 1);
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [503, 101, 403]);
  assert.deepEqual(reads.map(({ checkpointOwner, status }) => [checkpointOwner, status]), [[marker, 200], [marker, 403]]);
});

for (const [initial, result] of [
  ['full', 'unknown'], ['full', 'full'], ['full', 'recovery-read-only'], ['full', 'revoked'], ['full', 'cancelled'],
  ['busy', 'unknown'], ['busy', 'busy'], ['busy', 'cancelled'], ['busy', 'revoked'],
]) {
  const name = initial === 'full' ? 'an initially full room checks for a free slot once before joining'
    : 'a busy service waits for a signed capacity check before opening an empty room';
  test(name + ': ' + result, { timeout: 8_000 }, async (t) => {
    const marker = markedCheckpoint.describe().checkpointOwner;
    const checks = [];
    let attempts = 0;
    const firstCheck = Promise.withResolvers();
    const service = await fixture(t, { checkpoint: historyCheckpoint,
      gateUpgrade(socket, upgrade) {
        if (++attempts > 1) return upgrade();
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      },
      readRoomAdmission(request, response) {
        assert.equal(request.headers['x-strata-checkpoint-owner'], marker);
        checks.push(performance.now());
        const admission = checks.length === 1 || (initial === 'busy' && checks.length === 2) ? initial : result;
        response.writeHead(admission === 'revoked' ? 403 : 200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ version: 1, roomAdmission: admission }));
        firstCheck.resolve();
      },
    });
    const doc = service.document();
    const connection = service.connect(doc, undefined, { namedAccount: true, admissionCheckpointOwner: marker });
    const ready = connection.ready.catch(error => error);
    await firstCheck.promise;
    if (result === 'cancelled') {
      await delay(60);
      connection.close();
      assert.equal((await ready).name, 'AbortError');
      await delay(1_200);
      assert.equal(checks.length, 1);
    } else {
      const failure = await ready;
      assert.equal(checks.length, initial === 'busy' ? 3 : 2);
      if (initial === 'busy') assert.ok(checks[2] - checks[1] >= 1_990);
      assert.ok(checks[1] - checks[0] >= 990);
      if (result === 'unknown') {
        assert.equal((await checkpointReady(connection, t.signal)).checkpointOwner, marker);
        assert.deepEqual(snapshot(doc), saved);
      } else {
        assert.equal(failure.code, { busy: 'room-busy', full: 'room-full', 'recovery-read-only': 'project-recovery-read-only', revoked: 'offline' }[result]);
      }
    }
    assert.equal(attempts, result === 'unknown' ? 2 : 1);
    if (attempts === 1) assert.equal(Y.encodeStateVector(doc).byteLength, 1);
  });
}

test('signed edit eligibility tolerates a temporary response and a slow body, and stops on mismatch or cancel', { timeout: 7_000 }, async (t) => {
  const marker = markedCheckpoint.describe().checkpointOwner;
  const received = [];
  const held = Promise.withResolvers();
  const released = Promise.withResolvers();
  let hold = false;
  const service = await fixture(t, { readRoomAccess(request, response) {
    const checkpointOwner = request.headers['x-strata-checkpoint-owner'];
    const status = checkpointOwner !== marker ? 409 : received.length === 0 ? 503 : 200;
    received.push({ checkpointOwner, status, at: performance.now() });
    if (status !== 200) {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        error: status === 409 ? 'review-session-changed' : 'snapshot-unavailable',
      }));
      return;
    }
    response.writeHead(status, { 'Content-Type': 'application/json' }).flushHeaders();
    if (hold) {
      response.once('close', released.resolve);
      held.resolve();
      return;
    }
    const timer = setTimeout(() => response.end(JSON.stringify({ version: 1, recoveryReadOnly: false })), 1_800);
    response.once('close', () => clearTimeout(timer));
  } });
  assert.equal(await readAccountRoomAccess(projectId, marker, t.signal), true);
  assert.ok(performance.now() - received[1].at >= 1_750);
  assert.equal(await readAccountRoomAccess(projectId, 'B'.repeat(43), t.signal), null);
  hold = true;
  const controller = new AbortController();
  const pending = readAccountRoomAccess(projectId, marker, controller.signal);
  await held.promise;
  controller.abort();
  assert.equal(await pending, null);
  await released.promise;
  assert.deepEqual(received.map(({ checkpointOwner, status }) => [checkpointOwner, status]), [
    [marker, 503], [marker, 200], ['B'.repeat(43), 409], [marker, 200],
  ]);
  assert.deepEqual(service.attempts, []);
});

test('only an explicit failed first upgrade looks up a signed room refusal', options, async (t) => {
  const lookedUp = [];
  const started = Promise.withResolvers();
  let reply = 'current';
  const service = await fixture(t, { checkpoint: markedCheckpoint, maxClientsPerRoom: 1,
    readRoomAdmission(request, response, rooms) {
      lookedUp.push(request.headers['x-strata-checkpoint-owner']);
      if (reply === 'held') { started.resolve(); return; }
      const status = reply === 'gateway' ? 503 : 200;
      const roomAdmission = reply === 'recovery' || reply === 'gateway' ? 'recovery-read-only'
        : rooms.roomIsFull(projectId) ? 'full' : 'unknown';
      const result = reply === 'legacy' ? { id: 'M'.repeat(43), role: 'editor', displayName: null } : { version: 1, roomAdmission };
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    },
  });
  const keeper = service.connect(service.document());
  await keeper.ready;
  const waiting = service.document();
  const refused = service.connect(waiting);
  const failure = await refused.ready.catch(error => error);
  assert.equal(failure.code, 'offline');
  assert.equal(failure.beforeSocketOpen, true);
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [101, 503]);
  assert.deepEqual(service.attempts[1].trace, []);
  assert.deepEqual(lookedUp, []);
  const marker = markedCheckpoint.describe().checkpointOwner;
  const lookup = (error = failure, signal = new AbortController().signal) => readAccountRoomRefusal(error, projectId, marker, signal);
  assert.equal(await lookup({ code: 'offline', beforeSocketOpen: false }), null);
  assert.equal(await lookup({ code: 'timeout' }), null);
  assert.equal(await readAccountRoomRefusal(failure, projectId, undefined, t.signal), null);
  assert.deepEqual(lookedUp, []);
  assert.equal(await lookup(), 'room-full');
  assert.deepEqual(lookedUp, [marker]);
  assert.deepEqual(service.membershipReads, []);

  reply = 'recovery';
  assert.equal(await lookup(), 'project-recovery-read-only');
  reply = 'gateway';
  assert.equal(await lookup(), null);
  reply = 'legacy';
  assert.equal(await lookup(), null);
  reply = 'held';
  const controller = new AbortController();
  const pending = lookup(failure, controller.signal);
  await started.promise;
  controller.abort();
  assert.equal(await pending, null);
  const beforeAbortedRead = lookedUp.length;
  assert.equal(await lookup(failure, controller.signal), null);
  assert.equal(lookedUp.length, beforeAbortedRead);
  reply = 'current';

  const released = once(service.attempts[0].socket, 'close', { signal: t.signal });
  keeper.close();
  await released;
  assert.equal(await lookup(), null);
  const beforeJoin = lookedUp.length;
  await service.connect(waiting).ready;
  assert.equal(lookedUp.length, beforeJoin);
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [101, 503, 101]);
  assert.deepEqual(snapshot(waiting), saved);
});

test('an unfinished first sync times out and explicit close aborts readiness', options, async (t) => {
  const service = await fixture(t, { stall: true });
  const timed = service.connect(service.document(), undefined, { timeoutMs: 45 });
  await assert.rejects(timed.ready, { code: 'timeout' });
  assert.equal(timed.getStatus(), 'offline');
  const cancelled = service.connect(service.document());
  cancelled.close();
  cancelled.close();
  await assert.rejects(cancelled.ready, { name: 'AbortError' });
  assert.equal(cancelled.getStatus(), 'offline');
  await delay(275);
  assert.equal(service.attempts.length, 2);
});

test('a local draft never sends Yjs frames before a current saved room revision is proved', options, async (t) => {
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  const doc = service.document();
  const original = service.connect(doc);
  await original.ready;
  await checkpointReady(original, t.signal);
  original.close();
  const text = projectMaps(doc).files.get('article.tex');
  const addition = 'Keep this locally edited survey.\n';
  text.insert(0, addition);

  const stale = service.connect(doc, undefined, { ...resumeProof, minimumRevision: 2 });
  await assert.rejects(stale.ready, { code: 'session-unverified' });
  const refused = service.attempts[1].trace;
  assert.equal(refused.some(([direction, type]) => direction === 'received' && type === 'checkpoint-ready'), true);
  assert.deepEqual(refused.filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
  assert.equal(text.toString(), addition + saved.files['article.tex']);

  const current = service.connect(doc, undefined, { ...resumeProof, minimumRevision: 1 });
  await current.ready;
  assert.equal(current.checkpoint.getCapability().revision, 1);
  assert.equal(text.toString(), addition + saved.files['article.tex']);
  assert.equal(current.getStatus(), 'synced');
});

test('a marked reconnect confirms its existing session before synchronizing queued edits', { timeout: 10_000 }, async (t) => {
  const savedDigest = 'c'.repeat(64);
  const heldFor = 4_250;
  const service = await fixture(t, {
    checkpoint: { ...markedCheckpoint, describe: () => ({ ...markedCheckpoint.describe(), savedDigest }) },
    discoveryDelay: attempts => attempts === 3 ? heldFor : 0,
  });
  const keeper = service.document();
  const keeperConnection = service.connect(keeper);
  await keeperConnection.ready;
  const doc = service.document();
  const statuses = [];
  const connection = service.connect(doc, (status) => statuses.push(status));
  await connection.ready;
  const original = await checkpointReady(connection, t.signal);
  const readyAfterSync = [];
  const unsubscribe = connection.checkpoint.subscribe(() => {
    if (connection.checkpoint.getCapability()) {
      readyAfterSync.push(service.attempts[2]?.trace.some(([direction, kind]) => direction === 'received' && kind === 'state-update'));
    }
  });
  service.attempts[1].socket.terminate();
  await whenStatus(connection, 'offline');
  const edit = '\nAn ordinary offline addition.';
  const received = once(keeper, 'update', { signal: t.signal });
  projectMaps(doc).files.get('article.tex').insert(0, edit);
  await whenStatus(connection, 'synced');
  await received;
  assert.equal(service.attempts.length, 3, 'the delayed proof must complete on the first reconnect socket');
  const restored = connection.checkpoint.getCapability();
  assert.deepEqual(original.confirmedHead, { revision: original.revision, digest: savedDigest });
  assert.deepEqual(restored, original);
  assert.notEqual(restored, original);
  unsubscribe();
  assert.deepEqual(readyAfterSync, [true]);
  const { trace } = service.attempts[2];
  const ready = trace.findIndex(([direction, kind]) => direction === 'received' && kind === 'checkpoint-ready');
  assert.ok(ready >= 0);
  assert.deepEqual(trace.slice(0, ready).filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
  assert.equal(trace.filter(([direction, kind]) => direction === 'sent' && kind === 'discovery').length, 1);
  assert.equal(snapshot(keeper).files['article.tex'], edit + saved.files['article.tex']);

  keeperConnection.close();
  service.setEditor(false);
  const trying = whenStatus(connection, 'connecting');
  service.attempts[2].socket.terminate();
  await trying;
  await whenStatus(connection, 'offline');
  assert.equal(await service.membership, 404);
  await delay(450);
  assert.equal(service.attempts.length, 4);
  assert.equal(connection.getIssue(), 'access-lost');
  assert.equal(connection.canRetry(), false);
  assert.equal(snapshot(doc).files['article.tex'], edit + saved.files['article.tex']);
  assert.deepEqual(statuses, ['connecting', 'synced', 'offline', 'connecting', 'synced', 'offline', 'connecting', 'offline']);
});

test('a room stops reconnecting after confirmed read-only membership and keeps the local draft', options, async (t) => {
  for (const role of ['viewer', 'commenter']) await t.test(role, async (t) => {
    const service = await fixture(t, { checkpoint: markedCheckpoint });
    const doc = service.document();
    const connection = service.connect(doc);
    await connection.ready;
    await checkpointReady(connection, t.signal);
    const stopped = new Promise(resolve => {
      const unsubscribe = connection.subscribe(() => {
        if (connection.getIssue() !== 'access-lost') return;
        unsubscribe();
        resolve();
      });
    });
    // An unknown role is an inconclusive read, even though it cannot authorize a join.
    service.setMemberRole('future-role');
    service.attempts[0].socket.terminate();
    await whenStatus(connection, 'offline');
    const edit = 'Keep this unsent change. ';
    projectMaps(doc).files.get('article.tex').insert(0, edit);
    assert.equal(await service.membership, 200);
    await Promise.race([stopped, delay(100, undefined, { signal: t.signal })]);
    assert.equal(connection.canRetry(), true);

    service.setMemberRole(role);
    await Promise.race([stopped, delay(1500, undefined, { ref: false, signal: t.signal })]);
    assert.equal(connection.getIssue(), 'access-lost', `confirmed ${role} must end edit access`);
    assert.equal(connection.canRetry(), false);
    assert.deepEqual(service.attempts.slice(1).map(({ trace }) => trace), [[]]);
    assert.equal(snapshot(doc).files['article.tex'], edit + saved.files['article.tex']);
  });
});

for (const [status, error, issue] of [
  [403, 'edit-access-required', 'access-lost'],
  [409, 'review-session-changed', 'session-changed'],
  [401, 'sign-in-required', 'access-lost'],
  [404, 'not-found', 'access-lost'],
]) {
  test('honours a signed reconnect refusal without using an unbound role: ' + error, options, async t => {
    const checked = [];
    let drop = false;
    const service = await fixture(t, {
      checkpoint: historyCheckpoint,
      gateUpgrade(socket, allow) {
        if (!drop) return allow();
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      },
      readRoomAdmission(request, response) {
        checked.push(request.headers['x-strata-checkpoint-owner']);
        response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
      },
    });
    const peer = service.document();
    const author = service.connect(peer);
    await author.ready;
    const local = service.document();
    const editor = service.connect(local, undefined, { namedAccount: true });
    await editor.ready;
    const proof = await checkpointReady(editor, t.signal);
    const notifications = [];
    editor.checkpoint.subscribe(() => {
      if (editor.checkpoint.hasSessionChanged()) notifications.push('changed');
    });
    const stopped = Promise.withResolvers();
    editor.subscribe(() => { if (!editor.canRetry()) stopped.resolve(); });
    drop = true;
    service.attempts[1].socket.terminate();
    await whenStatus(editor, 'offline');
    const here = 'Unsent local correction. ';
    const there = 'Change from the active editor. ';
    projectMaps(local).files.get('article.tex').insert(0, here);
    projectMaps(peer).files.get('article.tex').insert(0, there);
    // A plain membership lookup would report "editor", possibly for another sign-in.
    await Promise.race([stopped.promise, service.membership, delay(2_000, undefined, { ref: false, signal: t.signal })]);
    editor.retry();
    await delay(100, undefined, { signal: t.signal });
    assert.deepEqual(service.membershipReads, []);
    assert.deepEqual(checked, [proof.checkpointOwner]);
    assert.equal(editor.getIssue(), issue);
    assert.equal(editor.getRetryState(), null);
    assert.equal(editor.canRetry(), false);
    assert.equal(editor.checkpoint.canStartSave(), false);
    assert.deepEqual(notifications, issue === 'session-changed' ? ['changed'] : []);
    assert.deepEqual(service.attempts.map(a => a.httpStatus), [101, 101, 503]);
    assert.equal(author.getStatus(), 'synced');
    assert.equal(snapshot(local).files['article.tex'], here + saved.files['article.tex']);
    assert.equal(snapshot(peer).files['article.tex'], there + saved.files['article.tex']);
  });
}

test('a signed reconnect refusal needs the exact status and service reason', { timeout: 8_000 }, async t => {
  const replies = [[403, '<html>Temporary gateway issue</html>'], [409, '{"error":"edit-access-required"}'],
    [401, '{"error":"review-session-changed"}'], [404, '{"error":"route-missing"}']];
  let blocked = false;
  const service = await fixture(t, {
    checkpoint: historyCheckpoint,
    gateUpgrade(socket, allow) {
      if (!blocked) return allow();
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    },
    readRoomAdmission(_request, response) {
      blocked = false;
      const [status, body] = replies.shift();
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
    },
  });
  const peer = service.document();
  await service.connect(peer).ready;
  const doc = service.document();
  const editor = service.connect(doc, undefined, { namedAccount: true });
  await editor.ready;
  await checkpointReady(editor, t.signal);
  let expected = saved.files['article.tex'];
  for (const marker of ['A', 'B', 'C', 'D']) {
    blocked = true;
    service.attempts.at(-1).socket.terminate();
    await whenStatus(editor, 'offline');
    const received = once(peer, 'update', { signal: t.signal });
    projectMaps(doc).files.get('article.tex').insert(0, marker);
    expected = marker + expected;
    await Promise.all([whenStatus(editor, 'synced'), received]);
    assert.equal(editor.getIssue(), null);
    assert.equal(snapshot(peer).files['article.tex'], expected);
  }
  assert.deepEqual(replies, []);
  assert.deepEqual(service.membershipReads, [200, 200, 200, 200]);
});

for (const trigger of ['online event', 'manual retry']) {
  test('an offline hint slows automatic retries but preserves edits until ' + trigger, options, async t => {
    const browser = new EventTarget();
    const tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const network = { onLine: true };
    for (const [key, value] of Object.entries({ window: browser, document: tab, navigator: network })) {
      const prior = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { value, configurable: true });
      t.after(() => {
        if (prior) Object.defineProperty(globalThis, key, prior);
        else delete globalThis[key];
      });
    }

    const service = await fixture(t, { checkpoint: historyCheckpoint });
    const peer = service.document();
    await service.connect(peer).ready;
    const doc = service.document();
    const editor = service.connect(doc, undefined, { namedAccount: true });
    await editor.ready;
    await checkpointReady(editor, t.signal);
    // Cover the browser reporting offline both before and after the first retry is scheduled.
    if (trigger === 'online event') network.onLine = false;
    service.attempts.at(-1).socket.terminate();
    await whenStatus(editor, 'offline');
    network.onLine = false;
    const text = projectMaps(doc).files.get('article.tex');
    text.insert(0, 'Local. ');
    const other = projectMaps(peer).files.get('article.tex');
    other.insert(other.length, ' Peer.');
    for (let i = 0; i < 3; i++) {
      if (trigger === 'online event') tab.dispatchEvent(new Event('visibilitychange'));
      await delay(100, undefined, { signal: t.signal });
    }
    assert.equal(service.attempts.length, 2);
    assert.equal(editor.getStatus(), 'offline');
    assert.equal(editor.canRetry(), true);
    assert.equal(text.toString(), 'Local. ' + saved.files['article.tex']);

    const received = once(peer, 'update', { signal: t.signal });
    if (trigger === 'online event') {
      network.onLine = true;
      browser.dispatchEvent(new Event('online'));
    } else editor.retry();
    await Promise.all([whenStatus(editor, 'synced'), received]);
    const expected = 'Local. ' + saved.files['article.tex'] + ' Peer.';
    assert.equal(snapshot(peer).files['article.tex'], expected);
    assert.equal(snapshot(doc).files['article.tex'], expected);
    assert.equal(service.attempts.length, 3);
  });
}

test('a busy signed room respects Retry-After across online events and retains offline typing', options, async t => {
  const online = new EventTarget();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: online, configurable: true });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'window', prior);
    else delete globalThis.window;
  });
  const busy = Promise.withResolvers();
  const checks = [];
  let refused = false;
  const service = await fixture(t, {
    checkpoint: markedCheckpoint,
    gateUpgrade(socket, allow) {
      if (refused) socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      else allow();
    },
    readRoomAdmission(_request, response) {
      checks.push(performance.now());
      if (checks.length === 1) {
        response.writeHead(503, { 'Retry-After': '1' }).end();
        busy.resolve();
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ version: 1, roomAdmission: 'unknown' }));
      }
    },
  });
  const peer = service.document();
  await service.connect(peer).ready;
  const doc = service.document();
  const connection = service.connect(doc, undefined, { namedAccount: true });
  await connection.ready;
  await checkpointReady(connection, t.signal);
  const states = [];
  connection.subscribe(() => states.push(connection.getRetryState()));
  refused = true;
  service.attempts[1].socket.terminate();
  await whenStatus(connection, 'offline');
  const edit = '% Typed while the server was busy.\n';
  projectMaps(doc).files.get('article.tex').insert(0, edit);
  await busy.promise;
  for (let i = 0; !Number.isFinite(connection.getRetryState()) && i < 30; i++) await delay(10, undefined, { signal: t.signal });
  assert.ok(states.includes('checking'));
  const retryAt = connection.getRetryState();
  assert.ok(Number.isFinite(retryAt) && retryAt > Date.now());
  refused = false;
  const received = once(peer, 'update', { signal: t.signal });
  online.dispatchEvent(new Event('online'));
  connection.retry();
  await delay(160, undefined, { signal: t.signal });
  assert.deepEqual(service.membershipReads, []);
  assert.equal(checks.length, 1);
  assert.equal(connection.getRetryState(), retryAt);
  assert.equal(connection.getStatus(), 'offline');
  assert.equal(connection.checkpoint.canStartSave(), false);
  await Promise.all([whenStatus(connection, 'synced'), received]);
  assert.equal(checks.length, 2);
  assert.equal(connection.getRetryState(), null);
  assert.ok(checks[1] - checks[0] >= 995);
  assert.deepEqual(service.attempts.map(a => a.httpStatus), [101, 101, 503, 101]);
  assert.equal(snapshot(peer).files['article.tex'], edit + saved.files['article.tex']);
});

for (const admission of ['full', 'busy']) {
  test('a ' + admission + ' admission waits for a vacancy without reopening sockets or losing offline edits', options, async t => {
    let occupied = false;
    const checked = [];
    const service = await fixture(t, {
      checkpoint: markedCheckpoint,
      gateUpgrade(socket, allow) {
        if (occupied) socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        else allow();
      },
      readRoomAdmission(request, response) {
        checked.push(request.headers['x-strata-checkpoint-owner']);
        response.writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ version: 1, roomAdmission: occupied ? admission : 'unknown' }));
      },
    });
    const other = service.document();
    await service.connect(other).ready;
    const doc = service.document();
    const connection = service.connect(doc, undefined, { namedAccount: true });
    await connection.ready;
    const { checkpointOwner } = await checkpointReady(connection, t.signal);
    occupied = true;
    service.attempts[1].socket.terminate();
    await whenStatus(connection, 'offline');
    const edit = '% Please keep the device edit while waiting.\n';
    projectMaps(doc).files.get('article.tex').insert(0, edit);
    for (let i = 0; checked.length < 2 && i < 80; i++) await delay(30, undefined, { signal: t.signal });
    assert.equal(connection.getIssue(), 'room-' + admission);
    assert.equal(connection.getStatus(), 'offline');
    assert.equal(connection.canRetry(), true);
    assert.equal(connection.checkpoint.canStartSave(), false);
    assert.deepEqual(checked, [checkpointOwner, checkpointOwner]);
    assert.deepEqual(service.attempts.map(a => a.httpStatus), [101, 101, 503]);
    assert.equal(snapshot(other).files['article.tex'], saved.files['article.tex']);
    occupied = false;
    const received = once(other, 'update', { signal: t.signal });
    connection.retry();
    await whenStatus(connection, 'synced');
    await received;
    assert.equal(connection.getIssue(), null);
    assert.equal(snapshot(other).files['article.tex'], edit + saved.files['article.tex']);
    assert.deepEqual(service.attempts.map(a => a.httpStatus), [101, 101, 503, 101]);
  });
}

test('a signed recovery admission ends reconnect and keeps the edit on this device', options, async (t) => {
  const marker = markedCheckpoint.describe().checkpointOwner;
  const admissionReads = [];
  let recovery = false;
  const service = await fixture(t, { checkpoint: markedCheckpoint, quotaRoomAccess: () => !recovery,
    readRoomAdmission(request, response) {
      admissionReads.push(request.headers['x-strata-checkpoint-owner']);
      response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ version: 1, roomAdmission: recovery ? 'recovery-read-only' : 'unknown' }));
    },
  });
  const doc = service.document();
  const connection = service.connect(doc, undefined, { namedAccount: true });
  await connection.ready;
  await checkpointReady(connection, t.signal);
  const stopped = new Promise(resolve => {
    const unsubscribe = connection.subscribe(() => {
      if (connection.getIssue() !== 'project-recovery-read-only') return;
      unsubscribe();
      resolve();
    });
  });
  recovery = true;
  const edit = '% Keep this post-cutoff text on this device.\n';
  projectMaps(doc).files.get('article.tex').insert(0, edit);
  await Promise.race([stopped, delay(1_700, undefined, { ref: false, signal: t.signal })]);
  assert.equal(connection.getIssue(), 'project-recovery-read-only');
  assert.equal(connection.getStatus(), 'offline');
  assert.equal(connection.canRetry(), false);
  assert.equal(connection.checkpoint.canStartSave(), false);
  assert.deepEqual(admissionReads, [marker]);
  assert.deepEqual(service.membershipReads, []);
  assert.deepEqual(service.attempts.map(({ httpStatus }) => httpStatus), [101, 403]);
  connection.retry();
  await delay(270, undefined, { signal: t.signal });
  assert.equal(service.attempts.length, 2);
  assert.equal(snapshot(doc).files['article.tex'], edit + saved.files['article.tex']);
});

test('a signed room transfer limit stops reconnecting and leaves an editable, exportable local draft', options, async (t) => {
  const maxMessageBytes = 512;
  const service = await fixture(t, { checkpoint: historyCheckpoint, maxMessageBytes });
  const editing = service.document();
  const observing = service.document();
  const connection = service.connect(editing);
  const peer = service.connect(observing);
  await Promise.all([connection.ready, peer.ready]);
  await checkpointReady(connection, t.signal);
  assert.equal(connection.canRetry(), true);

  const ended = whenStatus(connection, 'offline');
  const closed = once(service.attempts[0].socket, 'close', { signal: t.signal });
  const before = Y.encodeStateVector(editing);
  const text = projectMaps(editing).files.get('article.tex');
  const edit = '\n% ' + 'x'.repeat(360);
  text.insert(text.length, edit);
  assert.ok(Y.encodeStateAsUpdate(editing, before).byteLength + 6 <= maxMessageBytes);
  assert.ok(Y.encodeStateAsUpdate(editing).byteLength > maxMessageBytes);
  const [code, reason] = await closed;
  assert.deepEqual([code, reason.toString()], [4409, 'frame-too-large']);
  await ended;
  assert.equal(connection.getIssue(), 'frame-too-large');
  assert.equal(connection.canRetry(), false);
  assert.equal(connection.checkpoint.canStartSave(), false);
  assert.equal(peer.getStatus(), 'synced');
  assert.equal(snapshot(observing).files['article.tex'], saved.files['article.tex']);

  const localOnly = '\n% Continued editing on this device.\n';
  text.insert(text.length, localOnly);
  const archive = await exportProject(snapshot(editing));
  const reopened = await openProjectArchive(new File([archive], 'room-draft.zip'));
  assert.equal(reopened.files['article.tex'], saved.files['article.tex'] + edit + localOnly);
  assert.equal(reopened.files['sections/results.tex'], saved.files['sections/results.tex']);

  connection.retry();
  await delay(270, undefined, { signal: t.signal });
  assert.equal(service.attempts.length, 2);
  assert.deepEqual(service.membershipReads, []);
  const cold = service.document();
  await service.connect(cold).ready;
  assert.equal(snapshot(cold).files['article.tex'], saved.files['article.tex']);
});

test('keeps retrying after temporary membership failures and synchronizes both retained drafts', { timeout: 8_000 }, async (t) => {
  const service = await fixture(t, { checkpoint: markedCheckpoint });
  const first = service.document();
  const second = service.document();
  const firstRoom = service.connect(first, undefined, { timeoutMs: 1_000 });
  const secondRoom = service.connect(second, undefined, { timeoutMs: 1_000 });
  await Promise.all([firstRoom.ready, secondRoom.ready]);
  await Promise.all([checkpointReady(firstRoom, t.signal), checkpointReady(secondRoom, t.signal)]);
  service.setUnavailable(true);
  for (const { socket } of service.attempts) socket.terminate();
  await Promise.all([whenStatus(firstRoom, 'offline'), whenStatus(secondRoom, 'offline')]);
  const firstText = projectMaps(first).files.get('article.tex');
  const secondText = projectMaps(second).files.get('article.tex');
  firstText.insert(0, 'First offline edit.\n');
  secondText.insert(secondText.length, '\nSecond offline edit.');

  // Backoff includes jitter and the read timeout. Wait for both clients to
  // recheck access, rather than assuming their timers fired in a fixed window.
  const deadline = performance.now() + 4_000;
  while (service.membershipReads.length < 4 && performance.now() < deadline) {
    await delay(20, undefined, { signal: t.signal });
  }
  assert.equal(firstRoom.getStatus(), 'offline');
  assert.equal(secondRoom.getStatus(), 'offline');
  assert.equal(firstRoom.canRetry(), true);
  assert.equal(secondRoom.canRetry(), true);
  assert.ok(service.membershipReads.length >= 4);
  assert.ok(service.membershipReads.every((status) => status === 503));
  assert.deepEqual(service.attempts.slice(2).map(({ trace }) => trace), [[], []]);

  const received = [first, second].map((doc) => once(doc, 'update', { signal: t.signal }));
  service.setUnavailable(false);
  await Promise.all([whenStatus(firstRoom, 'synced'), whenStatus(secondRoom, 'synced'), ...received]);
  const expected = 'First offline edit.\n' + saved.files['article.tex'] + '\nSecond offline edit.';
  assert.equal(firstText.toString(), expected);
  assert.equal(secondText.toString(), expected);
  assert.equal(service.attempts.length, 6);
});

test('a verified editor resumes the same local document after a full room rejects its first reconnect', options, async (t) => {
  const service = await fixture(t, { checkpoint: markedCheckpoint, maxClientsPerRoom: 2 });
  const keeper = service.connect(service.document());
  await keeper.ready;
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  const original = await checkpointReady(connection, t.signal);
  service.attempts[1].socket.terminate();
  await whenStatus(connection, 'offline');
  const edit = 'An offline addition while the room is full. ';
  projectMaps(doc).files.get('article.tex').insert(0, edit);
  const nextAttempt = whenStatus(connection, 'connecting');
  const waiting = service.document();
  await service.connect(waiting).ready;
  await nextAttempt;
  await whenStatus(connection, 'offline');
  assert.equal(service.attempts[3].httpStatus, 503);
  assert.equal(snapshot(waiting).files['article.tex'], saved.files['article.tex']);
  const converged = once(waiting, 'update', { signal: t.signal });
  keeper.close();
  assert.equal(await service.membership, 200);
  await whenStatus(connection, 'synced');
  await converged;
  assert.equal(service.attempts.length, 5);
  assert.equal(service.attempts[4].httpStatus, 101);
  assert.deepEqual(connection.checkpoint.getCapability(), original);
  const resumed = service.attempts[4].trace;
  const confirmed = resumed.findIndex(([direction, frame]) => direction === 'received' && frame === 'checkpoint-ready');
  assert.ok(confirmed > 0);
  assert.deepEqual(resumed.slice(0, confirmed).filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
  assert.equal(snapshot(waiting).files['article.tex'], edit + saved.files['article.tex']);
});

test('revocation while a capacity recheck is held leaves the local edits offline', options, async (t) => {
  const service = await fixture(t, { checkpoint: markedCheckpoint, maxClientsPerRoom: 2 });
  const releaseMembership = service.holdMembership();
  const keeper = service.connect(service.document());
  await keeper.ready;
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  await checkpointReady(connection, t.signal);
  service.attempts[1].socket.terminate();
  await whenStatus(connection, 'offline');
  const edit = 'Keep this unsent addition. ';
  projectMaps(doc).files.get('article.tex').insert(0, edit);
  const waiting = service.connect(service.document());
  await waiting.ready;
  await service.membershipStarted;
  assert.equal(service.attempts[3].httpStatus, 503);
  assert.equal(service.attempts.length, 4);
  assert.equal(connection.checkpoint.canStartSave(), false);
  keeper.close();
  waiting.close();
  service.setEditor(false);
  releaseMembership();
  assert.equal(await service.membership, 404);
  await delay(450);
  assert.equal(service.attempts.length, 4);
  assert.equal(connection.getStatus(), 'offline');
  assert.equal(connection.checkpoint.canResume(), false);
  assert.equal(connection.getIssue(), 'access-lost');
  assert.equal(snapshot(doc).files['article.tex'], edit + saved.files['article.tex']);
});

test('a digest from a different session cannot unlock a resumed replica', options, async (t) => {
  let owner = 'A'.repeat(43);
  const savedDigest = 'b'.repeat(64);
  const service = await fixture(t, { checkpoint: { ...markedCheckpoint,
    describe: () => ({ revision: 1, checkpointOwner: owner, savedDigest }),
  } });
  const doc = service.document();
  const connection = service.connect(doc);
  await connection.ready;
  await checkpointReady(connection, t.signal);
  const saver = createAccountSnapshotSaver(doc, { id: projectId, revision: 1 }, {
    checkpoint: connection.checkpoint, request: () => assert.fail('A different session cannot recheck the draft.'),
  });
  t.after(() => saver.close());
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 1 });

  owner = 'B'.repeat(43);
  const connecting = whenStatus(connection, 'connecting');
  const interrupted = whenStatus(connection, 'offline');
  service.attempts[0].socket.terminate();
  await interrupted;
  const local = projectMaps(doc).files.get('article.tex');
  local.insert(0, 'Local changes. ');
  await connecting;
  await whenStatus(connection, 'offline');
  assert.equal(connection.checkpoint.hasSessionChanged(), true);
  assert.equal(connection.checkpoint.getCapability(), null);
  assert.equal(connection.getIssue(), 'session-changed');
  assert.deepEqual(saver.getState(), { status: 'session-changed', revision: 1 });
  const trace = service.attempts[1].trace;
  assert.equal(trace.some(([direction, kind]) => direction === 'received' && kind === 'checkpoint-ready'), true);
  assert.deepEqual(trace.filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
  assert.equal(local.toString(), 'Local changes. ' + saved.files['article.tex']);
});

for (const expires of [true, false]) {
  const interruption = expires ? 'resume discovery timeout' : 'early close during resume discovery';
  test(`${interruption} holds the draft until a new attempt verifies the same session`, options, async (t) => {
    const service = await fixture(t, { checkpoint: markedCheckpoint });
    const doc = service.document();
    const connection = service.connect(doc, undefined, { timeoutMs: 1_000 });
    await connection.ready;
    await checkpointReady(connection, t.signal);
    let snapshotRequests = 0;
    const saver = createAccountSnapshotSaver(doc, { id: projectId, revision: 1 }, {
      checkpoint: connection.checkpoint, request: () => { snapshotRequests++; },
    });
    t.after(() => saver.close());
    service.withholdDiscovery();
    const connecting = whenStatus(connection, 'connecting');
    service.attempts[0].socket.terminate();
    await connecting;
    const { socket, trace } = service.attempts[1];
    const closed = once(socket, 'close', { signal: t.signal });
    await once(socket, 'message', { signal: t.signal });
    assert.equal(connection.getStatus(), 'connecting');
    assert.equal(connection.checkpoint.getCapability(), undefined);
    assert.equal(connection.checkpoint.canStartSave(), false);
    assert.equal(saver.getState().available, false);
    const text = projectMaps(doc).files.get('article.tex');
    text.insert(0, 'Still local.\n');
    await saver.save();
    if (!expires) socket.terminate();
    await whenStatus(connection, 'offline');
    assert.equal(connection.checkpoint.canStartSave(), false);
    await closed;
    assert.equal(socket.onopen, null);
    assert.equal(socket.onmessage, null);
    if (expires) assert.equal(socket.releasedBeforeClose, true);
    assert.equal(connection.checkpoint.hasSessionChanged(), false);
    assert.equal(connection.checkpoint.getCapability(), null);
    assert.equal(connection.checkpoint.canResume(), true);
    await saver.save();
    assert.equal(snapshotRequests, 0);
    assert.equal(service.attempts.length, 2);
    assert.deepEqual(trace, [['sent', 'discovery'], ['received', 'state-vector']]);
    assert.equal(snapshot(doc).files['article.tex'], 'Still local.\n' + saved.files['article.tex']);
    service.withholdDiscovery(false);
    await whenStatus(connection, 'synced');
    const resumed = service.attempts[2].trace;
    const verified = resumed.findIndex(([direction, frame]) => direction === 'received' && frame === 'checkpoint-ready');
    assert.ok(verified > 0);
    assert.deepEqual(resumed.slice(0, verified).filter(([direction]) => direction === 'sent'), [['sent', 'discovery']]);
    assert.equal(snapshot(doc).files['article.tex'], 'Still local.\n' + saved.files['article.tex']);
  });
}

test('a legacy checkpoint peer synchronizes and manually saves an explicitly joined fresh replica', options, async (t) => {
  let captured;
  const service = await fixture(t, { checkpoint: { revision: () => 1, save(_request, id, operation, capture) {
    assert.equal(id, projectId);
    assert.equal(operation.expectedRevision, 1);
    const doc = new Y.Doc();
    try { Y.applyUpdate(doc, capture()); captured = snapshot(doc); }
    finally { doc.destroy(); }
    return { status: 200, receipt: { status: 'committed', projectId: id, headRevision: 2, snapshotRevision: 2 } };
  } } });
  const previous = service.document();
  const connection = service.connect(previous);
  await connection.ready;
  const legacy = await checkpointReady(connection, t.signal);
  assert.equal(legacy.checkpointOwner, undefined);
  assert.equal(connection.checkpoint.canStartSave(), true);
  service.attempts[0].socket.terminate();
  await whenStatus(connection, 'offline');
  await delay(275);
  assert.equal(service.attempts.length, 1);
  assert.deepEqual(snapshot(previous), saved);

  const fresh = service.document();
  const manual = service.connect(fresh, undefined, { namedAccount: true, admissionCheckpointOwner: resumeProof.expectedCheckpointOwner });
  await manual.ready;
  assert.equal((await checkpointReady(manual, t.signal)).checkpointOwner, undefined);
  assert.equal(service.attempts.length, 2);
  assert.deepEqual(snapshot(fresh), saved);
  const saver = createAccountSnapshotSaver(fresh, { id: projectId, revision: 1 }, {
    checkpoint: manual.checkpoint, request: () => assert.fail('An active v1 peer saves on its room socket.'),
  });
  t.after(() => saver.close());
  projectMaps(fresh).files.get('article.tex').insert(0, 'A manual save.\n');
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 2 });
  assert.deepEqual(captured, snapshot(fresh));
});

test('two room clients send only a reviewed replacement, never the intermediate splice', { timeout: 20_000 }, async t => {
  const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
  const { approveRoomText } = await import('../../src/latex/roomTextConflict.js');
  const service = await fixture(t, { checkpoint: historyCheckpoint });
  const room = service.document();
  const live = service.connect(room);
  await live.ready;
  await checkpointReady(live, t.signal);
  const detached = service.document();
  const connection = service.connect(detached, undefined, { namedAccount: true });
  await connection.ready;
  await checkpointReady(connection, t.signal);
  connection.close();
  const draft = projectMaps(detached).files.get('article.tex');
  const peer = projectMaps(room).files.get('article.tex');
  const start = draft.toString().indexOf('account');
  for (const [text, word] of [[draft, 'local'], [peer, 'remote']]) {
    text.doc.transact(() => {
      text.delete(start, 7);
      text.insert(start, word);
    });
  }
  const observed = [];
  room.on('update', () => observed.push(peer.toString()));
  const captured = recoveryRecorder(detached);
  const settings = { ...resumeProof, namedAccount: true, recovery: captured.recovery };
  const first = service.connect(detached, undefined, settings);
  await assert.rejects(first.ready, { code: 'room-source-conflict' });
  assert.deepEqual(observed, []);
  const notice = roomSourceConflicts(detached).getSnapshot();
  assert.equal(notice.changes[0].local.text, 'local');
  assert.equal(notice.changes[0].room.text, 'remote');
  assert.equal(approveRoomText(detached, notice, ['local']), true);
  const received = new Promise(resolve => room.once('update', resolve));
  await service.connect(detached, undefined, settings).ready;
  await received;
  assert.deepEqual(observed, [saved.files['article.tex'].replace('account', 'local')]);
  assert.equal(peer.toString(), draft.toString());
  assert.equal(captured.saved.length, 1);
  assert.equal((await captured.saved[0]).before.files['article.tex'], draft.toString());
  assert.deepEqual(captured.errors, []);
});
