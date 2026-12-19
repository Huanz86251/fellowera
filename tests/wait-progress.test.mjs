import assert from 'node:assert/strict';
import test from 'node:test';
import { readBlobBytes } from '../src/shared/io.js';
import { formatWaitDuration, remainingWait, sampleWait, waitFraction } from '../src/shared/wait-progress.js';

test('estimates remaining time only after measured movement and stops after a stall', () => {
  let sample = sampleWait(null, undefined, undefined, 0);
  assert.equal(remainingWait(sample, 1000), null);
  sample = sampleWait(sample, 0, 200, 1100);
  sample = sampleWait(sample, 20, 200, 1200);
  assert.equal(remainingWait(sample, 1200), null);
  sample = sampleWait(sample, 50, 200, 2100);
  assert.equal(remainingWait(sample, 2100), 3000);
  assert.equal(remainingWait(sample, 2750), 2350);
  assert.equal(remainingWait(sampleWait(sample, 50, 200, 4000), 6200), null);
  assert.equal(remainingWait(sampleWait(sample, 200, 200, 2800), 2800), 0);
});

test('clears estimates when progress resets or switches to an unknown total', () => {
  const initial = sampleWait(null, 0, 100, 0);
  const measured = sampleWait(initial, 10, 100, 500);
  assert.equal(remainingWait(measured, 500), 4500);
  assert.equal(remainingWait(sampleWait(measured, 0, 100, 600), 600), null);
  assert.equal(remainingWait(sampleWait(measured, 10, 500, 600), 600), null);
  assert.equal(remainingWait(sampleWait(measured, undefined, undefined, 600), 600), null);
  assert.equal(waitFraction(42, 0), null);
  assert.equal(waitFraction(42, 100), 0.42);
});

test('shows an early expiring estimate and prefers measured progress when it arrives', () => {
  const unknown = sampleWait(null, undefined, undefined, 100);
  assert.equal(remainingWait(unknown, 100, 3000), 3000);
  assert.equal(remainingWait(unknown, 1100, 3000), 2000);
  assert.equal(remainingWait(unknown, 3100, 3000), null);
  assert.equal(remainingWait(unknown, 100, Infinity), null);
  assert.equal(waitFraction(undefined, undefined), null);

  const measured = sampleWait(sampleWait(null, 0, 100, 100), 20, 100, 600);
  assert.equal(remainingWait(measured, 600, 3000), 2000);
  assert.equal(remainingWait(measured, 5000, 10_000), null);
});

test('renders rounded durations in the requested locale', () => {
  assert.match(formatWaitDuration(6640, 'en', true), /7/);
  assert.match(formatWaitDuration(6640, 'en'), /6/);
  assert.notEqual(formatWaitDuration(64000, 'en', true), formatWaitDuration(64000, 'zh-Hans', true));
  assert.notEqual(formatWaitDuration(6640, 'en', true), formatWaitDuration(6640, 'ar', true));
});

test('streams file bytes with the actual declared total and releases an interrupted read', async () => {
  const data = Uint8Array.from({ length: 160000 }, (_, index) => index % 239);
  const file = new Blob([data]);
  const updates = [];
  assert.deepEqual(new Uint8Array(await readBlobBytes(file, (...update) => updates.push(update))), data);
  assert.deepEqual(updates.at(0), [0, data.length]);
  assert.deepEqual(updates.at(-1), [data.length, data.length]);
  assert.ok(updates.every(([read, total], index) => total === data.length && (index === 0 || read > updates[index - 1][0])));
  const controller = new AbortController();
  let canceled = false;
  const stream = new ReadableStream({ cancel() { canceled = true; } });
  const pending = readBlobBytes({ size: 16, stream: () => stream }, () => {}, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(canceled, true);
  assert.equal(stream.locked, false);
});

test('download ETA waits for two seconds and a meaningful sample, with no multi-day projections', () => {
  const start = sampleWait(null, 0, 10000000, 0);
  const eta = (done, now) => remainingWait(sampleWait(start, done, start.max, now), now, undefined, 'download');
  assert.equal(eta(500000, 1999), null);
  assert.equal(eta(1000, 3000), null);
  assert.equal(eta(1000000, 2000), 18000);
  assert.equal(eta(100000, 100000), null);
  assert.equal(eta(start.max, 1000), 0);
});
