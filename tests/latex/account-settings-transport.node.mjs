import assert from 'node:assert/strict';
import test from 'node:test';
import { readAutomaticCompilationActivity, readAutomaticCompilationSettings,
  setAutomaticCompilationSettings } from '../../src/latex/accountAutomaticCompilation.js';
import { confirmAccountMcpFileVisibility, readAccountMcpFileVisibility,
  setAccountMcpFileVisibility } from '../../src/latex/accountMcpFileVisibility.js';

const projectId = 'paper';
const checkpointOwner = 'A'.repeat(43);
const scope = { projectId, checkpointOwner };
const owner = { id: projectId, role: 'owner', mcpFileVisibility: true };
const visibility = { revision: 3, epoch: 1, restricted: true, files: [{ path: 'main.tex', visible: false }] };
const settings = { enabled: false, available: true, generation: 2 };
const capability = { checkpointOwner, roomEpoch: '3fce3b44-b643-451c-8027-979ca795d73d' };
const endpoints = [
  ['owner probe', 'GET', options => confirmAccountMcpFileVisibility(scope, options), owner, true],
  ['file access', 'GET', options => readAccountMcpFileVisibility(scope, options), visibility, visibility],
  ['file access change', 'POST', options => setAccountMcpFileVisibility(scope,
    { path: 'main.tex', visible: false, revision: 3, epoch: 0 }, options), visibility, visibility],
  ['summary settings', 'GET', options => readAutomaticCompilationSettings(projectId, checkpointOwner, options), { settings }, settings],
  ['summary settings change', 'POST', options => setAutomaticCompilationSettings(projectId, capability, false, 1, options),
    { settings }, settings],
  ['summary activity', 'GET', options => readAutomaticCompilationActivity(projectId, { checkpointOwner, ...options }),
    { projectId, activity: [] }, []],
];

function interrupted(status = 200) {
  return new Response(new ReadableStream({
    pull(stream) { stream.error(new TypeError('Connection interrupted')); },
  }), { status });
}

test('a brief owner lookup interruption rechecks the same project once and requires fresh confirmation', async () => {
  for (const [last, expected] of [[owner, true], [{ ...owner, role: 'editor' }, false],
    [{ ...owner, sharedAccess: true }, false], [{ ...owner, id: 'other' }, false]]) {
    const calls = [];
    const result = await confirmAccountMcpFileVisibility(scope, { request(path, options) {
      calls.push([path, options.method, options.headers['X-Strata-Checkpoint-Owner']]);
      return calls.length === 1 ? interrupted() : Response.json(last);
    } });
    assert.equal(result, expected);
    const probe = ['/api/latex/projects/paper', 'GET', checkpointOwner];
    assert.deepEqual(calls, [probe, probe]);
  }
  let calls = 0;
  await assert.rejects(confirmAccountMcpFileVisibility(scope, { request() {
    calls++;
    return interrupted();
  } }), TypeError);
  assert.equal(calls, 2);
});

for (const [name, method, run, payload, expected] of endpoints) {
  test(name + ' discards obsolete responses and preserves cancellation through the body', async t => {
    const deadline = new AbortController();
    t.mock.method(AbortSignal, 'timeout', ms => ms === 12_000 ? deadline.signal : new AbortController().signal);
    assert.deepEqual(await run({ request: () => Response.json(payload) }), expected);
    for (const phase of ['before', 'headers', 'body', 'timeout']) {
      const caller = new AbortController();
      const reason = new DOMException('Interrupted ' + phase, phase === 'timeout' ? 'TimeoutError' : 'AbortError');
      if (phase === 'before') caller.abort(reason);
      let calls = 0;
      const result = run({ signal: caller.signal, request(path, options) {
        calls++;
        assert.equal(options.method ?? 'GET', method);
        if (phase === 'headers') caller.abort(reason);
        if (phase === 'timeout') deadline.abort(reason);
        if (phase !== 'body') return Response.json(payload);
        return new Response(new ReadableStream({
          pull(stream) {
            caller.abort(reason);
            stream.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
            stream.close();
          },
        }, { highWaterMark: 0 }));
      } });
      await assert.rejects(result, error => error === reason, phase);
      assert.equal(calls, phase === 'before' ? 0 : 1, phase);
    }
  });

  test(name + ' distinguishes denial, malformed data and interrupted transfers without replaying writes', async () => {
    const probe = name === 'owner probe';
    const cases = [
      [Response.json({ error: 'forbidden' }, { status: 403 }), 403],
      [interrupted(403), 403],
      [new Response(null, { status: 429 }), 429],
      [new Response('malformed'), 200],
    ];
    if (!probe) cases.push([interrupted(), undefined]);
    for (const [response, status] of cases) {
      let calls = 0;
      const pending = run({ request() { calls++; return response; } });
      if (probe) assert.equal(await pending, false);
      else if (status !== undefined) await assert.rejects(pending, { status });
      else await assert.rejects(pending, error => error instanceof TypeError && error.status === undefined);
      assert.equal(calls, 1);
    }
  });
}
