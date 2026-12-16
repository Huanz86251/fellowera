import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { reusablePdfProcessor, runPdfTask } from '../src/pdf/pdf-task-client.js';

function pool() {
  const workers = [];
  const processor = reusablePdfProcessor(() => {
    const worker = {
      terminate() { this.stopped = true; },
      postMessage({ id, action, payload }) {
        if (action === 'wait') return;
        this.onmessage({ data: { id, value: payload, error: action === 'fail' ? { message: 'Failed.' } : null } });
      },
    };
    workers.push(worker);
    return worker;
  }, 15);
  const run = (action, value, signal = new AbortController().signal) => runPdfTask(processor, '', action, value, signal);
  return { workers, run };
}

test('a finished PDF processor is reused, then disposed after a short idle period', async () => {
  const { workers, run } = pool();
  assert.equal(await run('inspect', 'one'), 'one');
  assert.equal(await run('preview', 'two'), 'two');
  assert.equal(workers.length, 1);
  assert.ok(!workers[0].stopped);
  await sleep(30);
  assert.ok(workers[0].stopped);
  await run('inspect');
  assert.equal(workers.length, 2);
});

test('overlapping PDF tasks keep separate workers and stop cancelled or failed work immediately', async () => {
  const { workers, run } = pool();
  const controller = new AbortController();
  const slow = run('wait', null, controller.signal);
  assert.equal(await run('inspect', 'ready'), 'ready');
  assert.equal(workers.length, 2);
  controller.abort();
  await assert.rejects(slow, { name: 'AbortError' });
  assert.ok(workers[0].stopped);
  assert.ok(!workers[1].stopped);
  await assert.rejects(run('fail'), /Failed/);
  assert.ok(workers[1].stopped);
  await run('inspect');
  assert.equal(workers.length, 3);
});
