// Inject the browser's unreadable-message event without a network or a real file.
// The receiver is a native MessagePort, including its event dispatch behavior.
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import test from 'node:test';
import { ESLint } from 'eslint';
import { importArchive } from '../../src/latex/importArchive.js';
import { compressPdf } from '../../src/pdf/compression-client.js';
import { openRecognition } from '../../src/pdf/ocr.js';
import { createWorkerClient } from '../../src/data/client.js';

const root = 'https://example.invalid/engines/';
const unreadable = port => port.dispatchEvent(new MessageEvent('messageerror'));
const deliver = (port, data) => port.dispatchEvent(new MessageEvent('message', { data }));

function replace(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

function endpoint(t, send) {
  const { port1, port2 } = new MessageChannel();
  t.after(() => { port1.close(); port2.close(); });
  let stopped = 0;
  port1.terminate = () => { stopped++; port1.close(); };
  port1.postMessage = message => queueMicrotask(() => send(port1, message));
  replace(t, 'Worker', function Worker() { return port1; });
  return { port: port1, stops: () => stopped };
}

test('one unreadable reply releases every pending request on a shared document worker', { timeout: 3000 }, async t => {
  const { port, stops } = endpoint(t, () => {});
  const client = createWorkerClient(port);
  const requests = [client.call('read'), client.call('save')];
  unreadable(port);
  for (const request of requests) await assert.rejects(request, /receive/);
  client.close();
  assert.equal(stops(), 1);
});

test('an unreadable ZIP result after progress rejects without replaying the import', { timeout: 3000 }, async t => {
  replace(t, 'document', { baseURI: root });
  const { stops } = endpoint(t, port => {
    deliver(port, { progress: { done: 1 } });
    unreadable(port);
  });
  await assert.rejects(importArchive(new Blob()), /receive/);
  assert.equal(stops(), 1);
});

for (const stage of ['load', 'recognize']) {
  test('OCR releases a failed ' + stage + ' request and ends its worker once', { timeout: 3000 }, async t => {
    const { stops } = endpoint(t, (port, { action, jobId }) => {
      if (stage === action) unreadable(port);
      else deliver(port, { jobId, status: 'resolve', data: {} });
    });
    const models = new Map([[root + 'eng.traineddata.gz', new Uint8Array([1])]]);
    const engine = openRecognition('eng', root, new AbortController().signal, undefined, models);
    if (stage === 'load') await assert.rejects(engine, /receive/);
    else {
      const ready = await engine;
      await assert.rejects(ready.read(new ArrayBuffer(1)), /receive/);
      await assert.rejects(ready.read(new ArrayBuffer(1)), /unavailable/);
      ready.close();
    }
    assert.equal(stops(), 1);
  });
}

test('a rejected image request keeps the original PDF stream', { timeout: 3000 }, async t => {
  let host;
  replace(t, 'MessageChannel', class extends MessageChannel {
    constructor() {
      super();
      host = this.port1;
      const peer = this.port2;
      t.after(() => { host.close(); peer.close(); });
    }
  });
  const { stops } = endpoint(t, (port, { id, payload: { rasterPort } }) => {
    rasterPort.onmessage = ({ data }) => deliver(port, { id, value: { bytes: null, image: data } });
    unreadable(host);
  });
  const result = await compressPdf(new Blob(), {}, new AbortController().signal);
  assert.deepEqual(result, { compressed: null, image: null });
  assert.equal(stops(), 1);
});

test('a failed synchronous OCR transfer releases the worker', async t => {
  const { port, stops } = endpoint(t, (receiver, { jobId }) => deliver(receiver, { jobId, status: 'resolve', data: {} }));
  const models = new Map([[root + 'eng.traineddata.gz', new Uint8Array([1])]]);
  const ready = await openRecognition('eng', root, new AbortController().signal, undefined, models);
  port.postMessage = () => { throw new DOMException('Cannot transfer buffer.', 'DataCloneError'); };
  await assert.rejects(ready.read(new ArrayBuffer(1)), { name: 'DataCloneError' });
  assert.equal(stops(), 1);
});

test('reply rule pairs live handlers on the same receiver in the same scope', async () => {
  const lint = new ESLint({ overrideConfigFile: '.github/quality/eslint.config.mjs' });
  const [report] = await lint.lintText(`
    function complete(worker) {
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = finish;
    }
    function incomplete(worker) {
      worker.onmessage = finish;
      worker.onerror = worker.onmessageerror = null;
      port.onmessageerror = fail;
    }
    channel.port1.onmessage = finish;
    channel.port2.onmessageerror = fail;
    self.onmessage = receive;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  `, { filePath: 'src/fixture.js' });
  assert.deepEqual(report.messages.filter(issue => issue.ruleId === 'replies/require-error-handler').map(issue => issue.line), [7, 11]);
});
