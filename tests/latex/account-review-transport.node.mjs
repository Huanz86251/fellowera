import assert from 'node:assert/strict';
import test from 'node:test';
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
