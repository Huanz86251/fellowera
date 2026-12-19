import assert from 'node:assert/strict';
import test from 'node:test';
import { runDrawingLayout } from '../src/diagram/source-layout.js';

function layout() {
  const controller = new AbortController();
  const phases = [];
  const worker = {
    postMessage({ id }) { this.id = id; },
    terminate() { this.stopped = true; },
    report(phase) { this.onmessage({ data: { id: this.id, progress: { phase } } }); },
  };
  const result = runDrawingLayout(worker, {}, controller.signal, {
    milliseconds: 15_000, timeout: 'layout-timeout', unavailable: 'engine-unavailable',
    progress: ({ phase }) => phases.push(phase),
  });
  return { worker, phases, result, controller };
}

test('drawing setup gets a separate deadline, then shares one layout budget across processing phases', async ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { worker, phases, result } = layout();
  mock.timers.tick(45_000);
  assert.deepEqual(phases, ['loading']);
  assert.ok(!worker.stopped);
  worker.report('layout');
  mock.timers.tick(14_000);
  worker.report('objects');
  assert.deepEqual(phases, ['loading', 'layout', 'objects']);
  assert.ok(!worker.stopped);
  mock.timers.tick(1000);
  assert.deepEqual(await result, { issue: { code: 'layout-timeout' } });
  assert.ok(worker.stopped);
});

test('a missing drawing engine reports an engine error and cancellation stops a pending load', async ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const loading = layout();
  mock.timers.tick(120_000);
  assert.deepEqual(await loading.result, { issue: { code: 'engine-unavailable' } });
  assert.ok(loading.worker.stopped);
  const cancelled = layout();
  cancelled.controller.abort();
  await assert.rejects(cancelled.result, { name: 'AbortError' });
  assert.ok(cancelled.worker.stopped);
});
