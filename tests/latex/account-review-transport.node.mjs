import assert from 'node:assert/strict';
import test from 'node:test';
import { readAccountAiReviewInbox, readAccountAiReviewQueue } from '../../src/latex/accountAiTasks.js';
import { postAccountReview, readCompileActivity, readMcpActivity, readMcpReadActivity,
  readReviewedThreadLocations } from '../../src/latex/accountReview.js';

const projectId = 'estuary';
const checkpointOwner = 'A'.repeat(43);
const options = { checkpointOwner, threadId: 3, expectedRevision: 5 };

function interrupted(status = 200) {
  return new Response(new ReadableStream({
    pull(controller) { controller.error(new TypeError('Response stream stopped')); },
  }), { status });
}

for (const [read, body] of [
  [readCompileActivity, { projectId, version: 1, activity: [] }],
  [readMcpReadActivity, { projectId, version: 1, activity: [] }],
  [readMcpActivity, { projectId, version: 2, activity: [] }],
  [readReviewedThreadLocations, { threadId: 3, revision: 5, replacements: [] }],
]) {
  test(read.name + ' distinguishes a dropped body from bad data and denied access', async () => {
    let calls = 0;
    const attempt = response => read(projectId, { ...options, request: async () => { calls++; return response; } });
    assert.deepEqual(await attempt(Response.json(body)), body.activity ?? body);
    await assert.rejects(attempt(interrupted()), TypeError);
    await assert.rejects(attempt(new Response('{')), { code: 'review-invalid-response' });
    for (const status of [401, 403, 404, 429]) {
      await assert.rejects(attempt(interrupted(status)), { status, code: 'review-unavailable' });
    }
    assert.equal(calls, 7);
  });

  test(read.name + ' discards a late response and does not start a cancelled request', async () => {
    const controller = new AbortController();
    const reason = new Error('Closed the review');
    let requests = 0;
    const load = () => read(projectId, { ...options, signal: controller.signal, request: async () => {
      requests++;
      controller.abort(reason);
      return Response.json(body);
    } });
    await assert.rejects(load(), error => error === reason);
    await assert.rejects(load(), error => error === reason);
    assert.equal(requests, 1);
  });
}

test('a lost review write receipt does not replay a comment', async () => {
  let calls = 0;
  await assert.rejects(postAccountReview(projectId, 'comment-7', { type: 'reply', threadId: 3, body: 'Check Table 2.' },
    { checkpointOwner, request: async (_, init) => {
      calls++;
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Idempotency-Key'], 'comment-7');
      return interrupted(201);
    } }), { code: 'review-invalid-response' });
  assert.equal(calls, 1);
});

for (const [read, expected] of [
  [readAccountAiReviewInbox, [{ id: 4, round: 2 }]],
  [readAccountAiReviewQueue, [4]],
]) {
  test(read.name + ' recovers the initial review badge without a second task notification', async () => {
    for (const transient of [interrupted(), new Response(null, { status: 503 })]) {
      let reads = 0;
      const items = await read(projectId, { checkpointOwner, request: async (url, init) => {
        assert.equal(url, '/api/latex/projects/estuary/review-inbox');
        assert.equal(init.method ?? 'GET', 'GET');
        assert.equal(init.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
        return ++reads === 1 ? transient : Response.json({ taskIds: [4], proposalRounds: [2] });
      } });
      assert.deepEqual(items, expected);
      assert.equal(reads, 2);
    }
  });
}

test('review inbox respects terminal responses, the retry budget and cancellation', async () => {
  for (const [failure, expected, attempts] of [
    [() => new Response('{'), { code: 'ai-task-invalid-response' }, 1],
    [() => Response.json({ taskIds: [] }, { status: 201 }), { code: 'ai-task-invalid-response' }, 1],
    ...[401, 403, 404, 429].map(status => [() => interrupted(status), { status }, 1]),
    [() => new Response(null, { status: 503, headers: { 'Retry-After': '60' } }), { status: 503 }, 1],
    [() => interrupted(502), { status: 502 }, 2],
    [() => interrupted(), TypeError, 2],
  ]) {
    let calls = 0;
    await assert.rejects(readAccountAiReviewInbox(projectId, {
      checkpointOwner, request: async () => { calls++; return failure(); },
    }), expected);
    assert.equal(calls, attempts);
  }
  let started = 0;
  const controller = new AbortController();
  const read = () => readAccountAiReviewInbox(projectId, { checkpointOwner, signal: controller.signal, request: async () => {
    started++;
    controller.abort();
    return Response.json({ taskIds: [4] });
  } });
  await assert.rejects(read(), { name: 'AbortError' });
  await assert.rejects(read(), { name: 'AbortError' });
  assert.equal(started, 1);
});
