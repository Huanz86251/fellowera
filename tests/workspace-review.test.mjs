import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, get, request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startWorkspaceReview } from '../scripts/workspace-review.mjs';
import { connectWorkspaceReview, reviewConnectionIssue } from '../src/app/assistant-connection.js';

const origin = 'http://127.0.0.1:4187';
const input = { runId: 'worksheet-evidence' };

async function open(t, port = 0) {
  const relay = await startWorkspaceReview({ origin, port });
  t.after(() => relay.close());
  async function post(path, body, { headers: overrides, ...options } = {}) {
    const browser = path.startsWith('/browser/');
    const response = await fetch(relay.endpoint + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + (browser ? relay.browserKey : relay.clientKey),
        ...(browser && { Origin: origin }), ...overrides }, body: JSON.stringify(body), ...options,
    });
    return { status: response.status, body: await response.json() };
  }
  async function poll(sessionId) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const output = await post('/browser/poll', { sessionId });
      if (output.body.requests?.length) return output.body.requests;
      await delay(25);
    }
    throw new Error('The connector did not deliver the queued tool call.');
  }
  return { relay, post, poll };
}

test('explains the first pairing deadline while preserving reader cancellation and relay refusals', async (t) => {
  const endpoint = 'http://127.0.0.1:41000';
  const timeout = new AbortController();
  const stop = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const paths = [];
  let scenario = 'deadline';
  t.mock.method(AbortSignal, 'timeout', (ms) => scenario === 'deadline' && ms === 5000 ? timeout.signal : nativeTimeout(ms));
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path === '/browser/cancel') return Response.json({}, { status: 404 });
    assert.equal(path, '/browser/connect');
    if (scenario === 'refused') return Response.json({ error: { message: 'Disconnect the current workspace review first.' } }, { status: 409 });
    if (scenario === 'deadline') timeout.abort(new DOMException('Request timed out', 'TimeoutError'));
    else stop.abort();
    signal.throwIfAborted();
  });
  const pair = (signal = new AbortController().signal) => connectWorkspaceReview({ endpoint, code: 'a'.repeat(32), runId: 'setup', signal });
  await assert.rejects(pair(), { name: 'TimeoutError', message: 'The pairing attempt expired. Grant access and connect again.' });
  scenario = 'stopped';
  await assert.rejects(pair(stop.signal), (error) => error === stop.signal.reason);
  scenario = 'refused';
  await assert.rejects(pair(), { status: 409, message: 'Disconnect the current workspace review first.' });
  assert.deepEqual(paths, ['/browser/connect', '/browser/cancel', '/browser/connect', '/browser/cancel', '/browser/connect']);
});

test('classifies malformed and unsupported relay addresses before contacting the relay', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Reject the address before contacting the relay'));
  for (const endpoint of ['http://[invalid', 'http://127.0.0.1:41000/browser/connect']) {
    await assert.rejects(connectWorkspaceReview({ endpoint, code: 'a'.repeat(32), runId: 'setup', signal: new AbortController().signal }), {
      code: reviewConnectionIssue.address, message: 'Use the loopback address printed by the review relay.',
    });
  }
});

test('waits for this relay to finish disconnecting before pairing the next question', async (t) => {
  const endpoint = 'http://127.0.0.1:41000';
  const received = [];
  const release = Promise.withResolvers();
  let polls = 0;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const { pathname, port } = new URL(url);
    const data = JSON.parse(body);
    if (pathname === '/browser/connect') {
      received.push([port, data.runId]);
      return Response.json({ sessionId: data.runId });
    }
    if (pathname === '/browser/disconnect' && data.sessionId === 'first') await release.promise;
    if (pathname === '/browser/poll' && data.sessionId === 'first') polls++;
    return Response.json({ requests: [] });
  });
  const pair = (runId, signal = new AbortController().signal, address = endpoint) =>
    connectWorkspaceReview({ endpoint: address, code: 'a'.repeat(32), runId, signal });
  const first = await pair('first');
  const closing = first.close();
  assert.equal(first.signal.aborted, true);
  const stopped = new AbortController();
  const cancelled = pair('cancelled', stopped.signal);
  stopped.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  const next = pair('next');
  const other = await pair('other', undefined, 'http://127.0.0.1:41001');
  await other.close();
  assert.deepEqual(received, [['41000', 'first'], ['41001', 'other']]);
  release.resolve();
  await closing;
  const second = await next;
  assert.deepEqual(received.at(-1), ['41000', 'next']);
  assert.equal(polls, 1);
  await second.close();
});

test('retains the relay pairing guard when the old question disconnect times out', async (t) => {
  const endpoint = 'http://127.0.0.1:41002';
  let paired = false;
  let oldPolls = 0;
  const attempts = [];
  let cleanupTimedOut = false;
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    const { pathname } = new URL(url);
    const data = JSON.parse(body);
    if (pathname === '/browser/connect') {
      attempts.push(data.runId);
      if (paired) return Response.json({ error: { message: 'Disconnect the current workspace review first.' } }, { status: 409 });
      paired = true;
      return Response.json({ sessionId: data.runId });
    }
    if (pathname === '/browser/disconnect' && data.sessionId === 'first') {
      await new Promise((_, reject) => signal.addEventListener('abort', () => {
        cleanupTimedOut = true;
        reject(signal.reason);
      }, { once: true }));
    }
    if (pathname === '/browser/poll' && data.sessionId === 'first') oldPolls++;
    return Response.json({ requests: [] });
  });
  const pair = (runId) => connectWorkspaceReview({ endpoint, code: 'a'.repeat(32), runId, signal: new AbortController().signal });
  const first = await pair('first');
  const closing = first.close();
  assert.equal(first.signal.aborted, true);
  const keepAlive = setTimeout(() => {}, 3500);
  try {
    await assert.rejects(pair('second'), { status: 409 });
    assert.equal(cleanupTimedOut, true);
    assert.deepEqual(attempts, ['first', 'second']);
    assert.equal(oldPolls, 1);
    await closing;
    paired = false;
    const retry = await pair('second');
    assert.deepEqual(attempts, ['first', 'second', 'second']);
    await retry.close();
  } finally { clearTimeout(keepAlive); }
});

test('ends a browser review if the relay never confirms the result', async (t) => {
  const endpoint = 'http://127.0.0.1:41003';
  const reader = new AbortController();
  const expired = new AbortController();
  const receiveResult = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const paths = [];
  const reported = [];
  let sending = false;
  t.mock.method(AbortSignal, 'timeout', (duration) => sending && duration === 5000 ? expired.signal : nativeTimeout(duration));
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    const { pathname } = new URL(url);
    paths.push(pathname);
    if (pathname === '/browser/connect') return Response.json({ sessionId: 'review' });
    if (pathname === '/browser/poll') return Response.json({ requests: [{ id: 'brief', tool: 'read_evidence_brief' }] });
    if (pathname === '/browser/result') {
      assert.deepEqual(JSON.parse(body), { sessionId: 'review', id: 'brief', value: { receipt: 'synthetic' } });
      return new Response(new ReadableStream({ start(controller) {
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        receiveResult.resolve(signal);
      } }));
    }
    assert.equal(pathname, '/browser/disconnect');
    return Response.json({ closed: true });
  });
  const review = await connectWorkspaceReview({ endpoint, code: 'a'.repeat(32), runId: 'review', signal: reader.signal,
    dispatch() {
      sending = true;
      return { receipt: 'synthetic' };
    },
    delivered: (event) => reported.push(event), disconnected: (message, code) => disconnected.resolve({ message, code }),
  });
  try {
    const signal = await receiveResult.promise;
    expired.abort(new DOMException('Local response expired', 'TimeoutError'));
    assert.equal(signal.aborted, true, 'The stalled response body must use the relay deadline');
    assert.deepEqual(await Promise.race([disconnected.promise, delay(800, 'The review stayed connected')]), {
      message: 'The local relay did not confirm the result. Grant access and connect again.', code: reviewConnectionIssue.receipt,
    });
    assert.equal(review.signal.aborted, true);
    assert.deepEqual(paths, ['/browser/connect', '/browser/poll', '/browser/result', '/browser/disconnect']);
    assert.deepEqual(reported, []);
  } finally { await review.close(); }
});

test('pins browser pairing to the loopback host, specific origin and distinct role keys', async (t) => {
  const { relay, post } = await open(t);
  const address = new URL(relay.endpoint);
  assert.equal(address.hostname, '127.0.0.1');
  const preflight = await fetch(relay.endpoint + '/browser/connect', { method: 'OPTIONS', headers: {
    Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal((await post('/browser/connect', input, { headers: { Origin: 'http://untrusted.example' } })).status, 403);
  assert.equal((await post('/browser/connect', input, { headers: { Authorization: 'Bearer ' + relay.clientKey } })).status, 401);
  assert.equal((await post('/client/info', {}, { headers: { Origin: origin } })).status, 401);
  const wrongHost = await new Promise((resolve, reject) => {
    get(relay.endpoint + '/healthz', { headers: { Host: 'untrusted.example' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(wrongHost, 403);
  const connected = await post('/browser/connect', input);
  assert.equal(connected.status, 200);
  assert.ok(connected.body.sessionId);
  assert.deepEqual(connected.body.features, { pause: true, instructions: true });
  assert.equal((await post('/browser/connect', { runId: 'other' })).body.error.code, 'paired');
  assert.deepEqual((await post('/client/info', {})).body, input);
});

test('cancels an installed pairing with an unreceived reply and preserves the later run', async (t) => {
  const start = Date.UTC(2026, 10, 24);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { post } = await open(t);
  const abandoned = { ...input, expiresAt: start + 5000 };
  const accepted = await post('/browser/connect', abandoned);
  assert.equal(accepted.status, 200);
  assert.ok(accepted.body.sessionId);

  t.mock.timers.setTime(start + 5020);
  assert.deepEqual((await post('/client/info', {})).body, input);
  const cancelled = await post('/browser/cancel', abandoned);
  assert.deepEqual(cancelled, { status: 200, body: { cancelled: true } });
  assert.deepEqual((await post('/client/info', {})).body, { runId: null });
  const renewed = { runId: 'explicit-retry', expiresAt: Date.now() + 5000 };
  const { status, body: { sessionId } } = await post('/browser/connect', renewed);
  assert.equal(status, 200);
  assert.ok(sessionId);
  assert.deepEqual(await post('/browser/cancel', abandoned), cancelled);
  assert.deepEqual((await post('/client/info', {})).body, { runId: renewed.runId });
  assert.deepEqual((await post('/browser/disconnect', { sessionId })).body, { closed: true });
});

test('cancels a future arrival and rejects that connect on both sides of its deadline', async (t) => {
  const start = Date.UTC(2026, 10, 24);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { post } = await open(t);
  const delayed = { ...input, expiresAt: start + 5000 };
  assert.equal((await post('/browser/cancel', input)).status, 400);
  const cancelled = await post('/browser/cancel', delayed);
  assert.deepEqual(cancelled, { status: 200, body: { cancelled: true } });
  t.mock.timers.setTime(delayed.expiresAt - 1);
  const during = await post('/browser/connect', delayed);
  assert.equal(during.status, 409);
  assert.equal(during.body.error.code, 'pairing-cancelled');
  t.mock.timers.setTime(delayed.expiresAt);
  const expired = await post('/browser/connect', delayed);
  assert.equal(expired.status, 409);
  assert.equal(expired.body.error.code, 'pairing-expired');
  assert.deepEqual((await post('/client/info', {})).body, { runId: null });
  const renewed = { runId: 'explicit-retry', expiresAt: Date.now() + 5000 };
  assert.equal((await post('/browser/connect', { ...renewed, expiresAt: renewed.expiresAt + 1 })).status, 400);
  assert.equal((await post('/browser/connect', renewed)).status, 200);
});

test('relays only the paired run and finishes pending calls when it disconnects', async (t) => {
  const { post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const request = { client: 'codex', name: 'read_evidence_selection', input };
  assert.equal((await post('/client/call', { ...request, input: { runId: 'old-run' } })).body.error.code, 'out-of-scope');
  assert.equal((await post('/client/call', { ...request, client: 'unregistered-client' })).body.error.code, 'out-of-scope');
  const initial = post('/client/call', request);
  const [call] = await poll(sessionId);
  assert.equal(call.tool, request.name);
  assert.equal(call.client, 'codex');
  assert.deepEqual(call.input, input);
  assert.equal((await post('/browser/result', { sessionId: 'old-session', id: call.id, value: {} })).status, 409);
  assert.deepEqual((await post('/browser/result', { sessionId, id: call.id, value: { text: 'One exact selection' } })).body,
    { accepted: true });
  assert.deepEqual((await initial).body, { value: { text: 'One exact selection' } });
  const pending = post('/client/call', request);
  await poll(sessionId);
  await post('/browser/disconnect', { sessionId });
  assert.deepEqual((await pending).body.error, { code: 'disconnected', message: 'The browser disconnected from this review.' });
  assert.deepEqual(await post('/client/call', request), {
    status: 409, body: { error: { code: 'disconnected', message: 'Pair an open workspace review.' } },
  });
  const anonymous = () => post('/client/call', request, { headers: { Authorization: '' } });
  const rejectedAnonymous = await anonymous();
  assert.deepEqual(rejectedAnonymous, {
    status: 401, body: { error: { code: 'client-auth', message: 'Use the local MCP launcher with its client key.' } },
  });

  const regrant = await post('/browser/connect', { runId: 'new-review-run' });
  assert.equal(regrant.status, 200);
  const currentSession = regrant.body.sessionId;
  assert.deepEqual(await anonymous(), rejectedAnonymous);
  const genericScope = {
    status: 403, body: { error: { code: 'out-of-scope', message: 'Choose a registered tool for this open review run.' } },
  };
  assert.deepEqual(await post('/client/call', { ...request, client: 'unregistered-client' }), genericScope);
  assert.deepEqual(await post('/client/call', { ...request, input: {} }), genericScope);
  assert.deepEqual(await post('/client/call', request), {
    status: 403, body: { error: { code: 'out-of-scope',
      message: 'Use Copy review request in the paired FellowEra browser to get the current review ID.' } },
  });
  assert.deepEqual((await post('/browser/poll', { sessionId: currentSession })).body, { requests: [] });
  assert.equal((await post('/browser/state', { sessionId: currentSession, paused: true })).status, 200);
  assert.deepEqual(await post('/client/call', request), genericScope);
});

test('explains how to reconnect when a pending call outlives the paired browser heartbeat', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const { post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const pending = post('/client/call', { client: 'gemini-cli', name: 'read_evidence_brief', input });
  await poll(sessionId);
  t.mock.timers.setTime(now + 15_000);
  assert.equal((await post('/client/info', {})).body.runId, null);
  const { body: { error } } = await pending;
  assert.equal(error.code, 'disconnected');
  assert.match(error.message, /pairing code.+Grant access and connect.+Copy review request/u);
});

test('stops the service when one request is still arriving and retires the paired work', async (t) => {
  const { relay, post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const pending = post('/client/call', { client: 'codex', name: 'read_evidence_selection', input });
  await poll(sessionId);
  const incomplete = httpRequest(relay.endpoint + '/client/info', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + relay.clientKey, 'Content-Type': 'application/json', 'Content-Length': 12, Expect: '100-continue' },
  });
  const released = new Promise((resolve) => incomplete.once('close', resolve));
  incomplete.on('error', () => {});
  const receiving = once(incomplete, 'continue');
  incomplete.flushHeaders();
  await receiving;
  await new Promise((resolve) => incomplete.write('{', resolve));
  const shutdown = relay.close();
  try {
    assert.equal((await pending).body.error.code, 'disconnected');
    const stopped = await Promise.race([shutdown.then(() => true), delay(3000, false, { ref: false })]);
    assert.equal(stopped, true, 'The relay should close without waiting for the unfinished request');
    await released;
    assert.equal(relay.close(), shutdown);
    const address = new URL(relay.endpoint);
    const replacement = await startWorkspaceReview({ origin, port: Number(address.port) });
    try {
      assert.equal((await post('/browser/connect', input)).status, 401);
      assert.equal((await post('/browser/connect', input, { headers: { Authorization: 'Bearer ' + replacement.browserKey } })).status, 200);
    } finally { await replacement.close(); }
  } finally {
    incomplete.destroy();
    await shutdown;
  }
});

test('pauses the same run, retires dispatched calls and denies late results until access resumes', async (t) => {
  const { relay, post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const request = { client: 'codex', name: 'read_evidence_brief', input };
  const pending = post('/client/call', request);
  const [working] = await poll(sessionId);
  assert.equal((await post('/browser/state', { sessionId, paused: true }, {
    headers: { Authorization: 'Bearer ' + relay.clientKey },
  })).status, 401);
  assert.equal((await post('/browser/state', { sessionId: 'different', paused: true })).status, 409);
  assert.deepEqual((await post('/browser/state', { sessionId, paused: true })).body, { paused: true });
  assert.equal((await pending).body.error.code, 'review-paused');
  assert.equal((await post('/client/call', request)).body.error.code, 'review-paused');
  assert.deepEqual((await post('/client/info', {})).body, { ...input, paused: true });
  const refused = await post('/client/info', {}, { headers: { Authorization: '' } });
  assert.deepEqual(refused, { status: 401, body: { error: { code: 'client-auth', message: 'Use the local MCP launcher with its client key.' } } });
  const stdio = openStdio(t, relay);
  stdio.send('initialize', { protocolVersion: '2025-11-25' }, 1);
  const initialized = await stdio.receive();
  assert.match(initialized.result.instructions, /reader.*Resume access.*same connection/u);
  assert.ok(initialized.result.instructions.includes(input.runId));
  assert.deepEqual((await post('/browser/result', { sessionId, id: working.id, value: 'late' })).body, { accepted: false });
  assert.deepEqual((await post('/browser/poll', { sessionId })).body, { requests: [] });
  assert.deepEqual((await post('/browser/state', { sessionId, paused: false })).body, { paused: false });
  assert.deepEqual((await post('/client/info', {})).body, input);
  stdio.send('tools/call', { name: request.name, arguments: input }, 2);
  const [resumed] = await poll(sessionId);
  assert.notEqual(resumed.id, working.id);
  await post('/browser/result', { sessionId, id: resumed.id, value: { instructionVersion: 1 } });
  assert.deepEqual(JSON.parse((await stdio.receive()).result.content[0].text), { instructionVersion: 1 });
});

function openStdio(t, { endpoint, clientKey }, client = 'codex', env = {}) {
  const script = fileURLToPath(new URL('../scripts/workspace-review.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, 'mcp', endpoint, client], {
    env: { ...process.env, ...env, STRATA_REVIEW_CLIENT_KEY: clientKey }, windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  t.after(async () => {
    if (!child.stdin.writableEnded) child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
  });
  return {
    send: (method, params, id) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'),
    closeInput: () => child.stdin.end(),
    receive: async () => JSON.parse((await lines.next()).value),
  };
}

test('adds structured object results only to MCP revisions that support them', async (t) => {
  const { relay, post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const value = { ...input, question: 'Check the selected worksheet row.', target: { cell: 'B3', value: '00017' } };
  const call = { name: 'read_evidence_brief', arguments: input };
  for (const protocolVersion of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) {
    const stdio = openStdio(t, relay);
    stdio.send('initialize', { protocolVersion }, 1);
    assert.equal((await stdio.receive()).result.protocolVersion, protocolVersion);
    stdio.send('notifications/initialized', {});
    stdio.send('tools/call', call, 2);
    const [request] = await poll(sessionId);
    await post('/browser/result', { sessionId, id: request.id, value });
    const { id, result } = await stdio.receive();
    assert.equal(id, 2);
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(value) }]);
    assert.deepEqual(result.structuredContent, protocolVersion >= '2025-06-18' ? value : undefined);

    if (protocolVersion === '2025-11-25') {
      for (const [body, expected] of [
        [{ value: ['row', '00017'] }, { content: [{ type: 'text', text: '["row","00017"]' }] }],
        [{ error: { code: 'stale-target', message: 'The selected row changed.' } },
          { isError: true, content: [{ type: 'text', text: '{"code":"stale-target","message":"The selected row changed."}' }] }],
      ]) {
        stdio.send('tools/call', call, 3);
        const [pending] = await poll(sessionId);
        await post('/browser/result', { sessionId, id: pending.id, ...body });
        assert.deepEqual((await stdio.receive()).result, expected);
      }
    }
  }
});

test('advertises proposal, source inventory and PDF search schemas to clients that can read structured results', async (t) => {
  const { relay, post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const name = 'list_evidence_proposals';
  const value = { targetId: 'monthly-sheet', revision: 'worksheet-v1', instructionVersion: 1, nextOffset: null,
    proposals: [{ proposalId: 'proposed-value', changeType: 'replace-text', status: 'awaiting-user' }] };
  for (const protocolVersion of ['2025-03-26', '2025-06-18']) {
    const { send, receive } = openStdio(t, relay);
    send('initialize', { protocolVersion }, 1);
    assert.equal((await receive()).result.protocolVersion, protocolVersion);
    send('tools/list', {}, 2);
    const tools = new Map((await receive()).result.tools.map((tool) => [tool.name, tool]));
    const tool = tools.get(name);
    const search = tools.get('search_evidence_pdf');
    const inventory = tools.get('list_evidence_sources');
    const modern = protocolVersion === '2025-06-18';
    if (modern) {
      assert.equal(tool.outputSchema?.type, 'object');
      assert.deepEqual(tool.outputSchema.required, ['targetId', 'revision', 'instructionVersion', 'proposals', 'nextOffset']);
      assert.deepEqual(tool.outputSchema.properties.proposals.items.properties.status.enum,
        ['awaiting-user', 'applying', 'applied', 'declined', 'withdrawn']);
      const { candidates, inspected, nextPage, nextWithinPage } = search.outputSchema.properties;
      assert.equal(candidates.maxItems, 24);
      assert.equal(inspected.maxItems, 12);
      assert.deepEqual(nextWithinPage.anyOf[0].required, ['fromPage', 'matchOffset']);
      assert.equal(nextWithinPage.anyOf[1].type, 'null');
      assert.equal(nextPage.anyOf[1].type, 'null');
      assert.deepEqual(inventory.outputSchema.required, ['runId', 'sources']);
      const source = inventory.outputSchema.properties.sources.items;
      assert.deepEqual(source.properties.kind.enum, ['pdf', 'workbook', 'web']);
      const scope = source.properties.scopes.items;
      assert.deepEqual(scope.required, ['id', 'label']);
      assert.equal(scope.properties.page.minimum, 1);
      assert.deepEqual(scope.properties.searchable.enum, [true]);
    } else {
      assert.equal(tool.outputSchema, undefined);
      assert.equal(search.outputSchema, undefined);
      assert.equal(inventory.outputSchema, undefined);
    }
    send('tools/call', { name, arguments: input }, 3);
    const [request] = await poll(sessionId);
    assert.equal(request.tool, name);
    await post('/browser/result', { sessionId, id: request.id, value });
    const { result } = await receive();
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(value) }]);
    assert.deepEqual(result.structuredContent, modern ? value : undefined);
  }
});

test('discovers tools before the authenticated relay has a paired browser', async (t) => {
  const { relay, post, poll } = await open(t);
  const { send, receive } = openStdio(t, relay);
  send('initialize', { protocolVersion: '2025-03-26' }, 1);
  assert.match((await receive()).result.instructions, /^Pair a FellowEra browser review/u);
  send('tools/list', {}, 2);
  assert.ok((await receive()).result.tools.some(({ name }) => name === 'read_evidence_brief'));

  const { body: { sessionId } } = await post('/browser/connect', input);
  send('tools/call', { name: 'read_evidence_brief', arguments: input }, 3);
  const [request] = await poll(sessionId);
  const value = { question: 'Check the selected worksheet row.' };
  assert.equal(request.client, 'codex');
  assert.equal((await post('/browser/result', { sessionId, id: request.id, value })).body.accepted, true);
  const reply = await receive();
  assert.equal(reply.id, 3);
  assert.deepEqual(JSON.parse(reply.result.content[0].text), value);
});

test('keeps stdio relay calls on loopback when Node inherits an HTTP proxy', async (t) => {
  const { relay, post, poll } = await open(t);
  let proxyRequests = 0;
  const proxy = createServer((_, response) => {
    proxyRequests++;
    response.writeHead(503).end();
  });
  proxy.on('connect', (_, socket) => {
    proxyRequests++;
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const address = 'http://127.0.0.1:' + proxy.address().port;
  const { send, receive } = openStdio(t, relay, 'codex', {
    NODE_USE_ENV_PROXY: '1', HTTP_PROXY: address, http_proxy: address, NO_PROXY: '', no_proxy: '',
  });
  send('initialize', { protocolVersion: '2025-11-25' }, 1);
  const initialized = await receive();
  assert.equal(proxyRequests, 0);
  assert.equal(initialized.result?.protocolVersion, '2025-11-25');

  const { body: { sessionId } } = await post('/browser/connect', input);
  send('tools/call', { name: 'read_evidence_brief', arguments: input }, 2);
  const [request] = await poll(sessionId);
  const value = { question: 'Check the selected worksheet row.' };
  assert.equal((await post('/browser/result', { sessionId, id: request.id, value })).body.accepted, true);
  const reply = await receive();
  assert.equal(reply.id, 2);
  assert.deepEqual(JSON.parse(reply.result.content[0].text), value);
  assert.equal(proxyRequests, 0);
});

test('finishes a pending initialization when the stdio input closes', async (t) => {
  const { relay } = await open(t);
  const { send, closeInput, receive } = openStdio(t, relay);
  send('initialize', { protocolVersion: '2025-11-25' }, 1);
  closeInput();
  const reply = await receive();
  assert.equal(reply.id, 1);
  assert.equal(reply.result?.protocolVersion, '2025-11-25');
});

test('reports the expired MCP client key at startup and during a tool call after a relay restart', async (t) => {
  const { relay: previous } = await open(t);
  const waiting = openStdio(t, previous);
  waiting.send('initialize', { protocolVersion: '2025-03-26' }, 1);
  assert.match((await waiting.receive()).result.instructions, /^Pair a FellowEra browser review/u);

  const port = Number(new URL(previous.endpoint).port);
  await previous.close();
  const { relay, post } = await open(t, port);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const { send, receive } = openStdio(t, { endpoint: relay.endpoint, clientKey: previous.clientKey }, 'gemini-cli');
  send('initialize', { protocolVersion: '2025-03-26' }, 1);
  const reply = await receive();
  assert.equal(reply.id, 1);
  assert.equal(reply.error?.code, -32010);
  assert.match(reply.error.message, /STRATA_REVIEW_CLIENT_KEY/u);
  assert.equal(JSON.stringify(reply).includes(previous.clientKey), false);
  assert.equal(JSON.stringify(reply).includes(relay.clientKey), false);

  waiting.send('tools/call', { name: 'read_evidence_brief', arguments: input }, 2);
  const call = await waiting.receive();
  assert.equal(call.id, 2);
  assert.equal(call.result.isError, true);
  assert.deepEqual(JSON.parse(call.result.content[0].text), { code: 'client-auth', message: reply.error.message });
  for (const credential of [previous.clientKey, previous.browserKey, relay.clientKey, relay.browserKey]) {
    assert.equal(JSON.stringify(call).includes(credential), false);
  }
  assert.deepEqual((await post('/browser/poll', { sessionId })).body, { requests: [] });
});

test('reports an unavailable MCP relay during initialization', async (t) => {
  const { relay } = await open(t);
  await relay.close();
  const { send, receive } = openStdio(t, relay, 'claude-code');
  send('initialize', { protocolVersion: '2025-03-26' }, 1);
  const reply = await receive();
  assert.equal(reply.id, 1);
  assert.equal(reply.error?.code, -32011);
  assert.match(reply.error.message, /Start it and check the configured HTTP address/u);
  assert.equal(JSON.stringify(reply).includes(relay.clientKey), false);
});

async function verifyStdioReview(t, client) {
  const { relay, post, poll } = await open(t);
  const { body: { sessionId } } = await post('/browser/connect', input);
  const { send, receive } = openStdio(t, relay, client);
  send('initialize', { protocolVersion: '2025-03-26' }, 1);
  assert.match((await receive()).result.instructions, /worksheet-evidence/u);
  send('tools/list', {}, 2);
  const tools = new Map((await receive()).result.tools.map((tool) => [tool.name, tool]));
  for (const name of ['calculate_evidence', 'read_evidence_brief', 'inspect_evidence_range', 'report_evidence_progress']) {
    assert.ok(tools.has(name));
  }
  assert.deepEqual(tools.get('search_evidence_pdf').inputSchema.required, ['runId', 'sourceId', 'quote']);
  assert.equal(tools.get('read_evidence_source').inputSchema.properties.passageId.type, 'string');
  assert.match(tools.get('read_evidence_selection').description, /one selected JSON or JSONL string with its exact JSON Pointer/u);
  assert.ok(tools.get('list_workspace_actions').inputSchema.properties.format.enum.includes('structured'));
  const changes = tools.get('preview_evidence_change').inputSchema.properties.change.oneOf;
  const replace = changes.find((change) => change.properties.type.enum[0] === 'replace-text');
  assert.match(replace.properties.text.description, /13\.2% without TeX escaping/u);
  assert.match(replace.properties.text.description, /LaTeX math delimiters/u);
  const replaceString = changes.find((change) => change.properties.type.enum[0] === 'replace-string');
  assert.equal(replaceString.properties.value.maxLength, 256);
  assert.equal(replaceString.properties.value.minLength, undefined);
  send('tools/call', { name: 'read_evidence_selection', arguments: input }, 3);
  const [request] = await poll(sessionId);
  assert.equal(request.client, client);
  send('tools/call', { name: 'read_evidence_brief', arguments: input }, 4);
  const [continuing] = await poll(sessionId);
  send('notifications/cancelled', { requestId: 3 });
  assert.deepEqual(await poll(sessionId), [{ id: request.id, cancel: true }]);
  assert.deepEqual((await post('/browser/result', { sessionId, id: request.id, value: {} })).body, { accepted: false });
  const value = { question: 'Check the selected worksheet row.' };
  assert.deepEqual((await post('/browser/result', { sessionId, id: continuing.id, value })).body, { accepted: true });
  assert.deepEqual(await receive(), { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } });
  send('ping', {}, 5);
  assert.deepEqual(await receive(), { jsonrpc: '2.0', id: 5, result: {} });
}

test('discovers the shared MCP tools with Claude Code and cancels a browser call', (t) => verifyStdioReview(t, 'claude-code'));
test('discovers the shared MCP tools with Gemini CLI and cancels a browser call', (t) => verifyStdioReview(t, 'gemini-cli'));

test('queries the browser loopback permission without asking for broader network access', async () => {
  const { localReviewPermission } = await import('../src/app/assistant-connection.js');
  const calls = [];
  const permission = await localReviewPermission({ query: async ({ name }) => {
    calls.push(name);
    if (name === 'loopback-network') throw new TypeError();
    return { state: 'denied' };
  } });
  assert.equal(permission.state, 'denied');
  assert.deepEqual(calls, ['loopback-network', 'local-network-access']);
  assert.equal((await localReviewPermission({ query: async () => ({ state: 'granted' }) })).state, 'granted');
  assert.equal(await localReviewPermission({}), undefined);
  assert.equal(await localReviewPermission({ query: async () => { throw new TypeError(); } }), undefined);
});
