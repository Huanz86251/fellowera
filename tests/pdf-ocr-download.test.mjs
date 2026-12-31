import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { openRecognition } from '../src/pdf/ocr.js';
import { ocrModelCodes } from '../src/pdf/ocr-languages.js';
import { ocrDecodedBytes, ocrModelBytes } from '../src/pdf/ocr-model-sizes.js';

const root = 'https://example.test/engines/ocr/';
function modelFile(code) {
  const path = '../node_modules/@tesseract.js-data/' + code + '/4.0.0_best_int/' + code + '.traineddata.gz';
  return readFile(new URL(path, import.meta.url));
}

test('OCR sizes match every bundled language before and after HTTP decoding', async () => {
  assert.deepEqual(Object.keys(ocrModelBytes), ocrModelCodes);
  assert.deepEqual(Object.keys(ocrDecodedBytes), ocrModelCodes);
  for (const code of ocrModelCodes) {
    const data = await modelFile(code);
    assert.equal(ocrModelBytes[code], data.length, code);
    assert.equal(ocrDecodedBytes[code], gunzipSync(data).length, code);
  }
});

function installWorker(context, models) {
  const original = globalThis.Worker;
  globalThis.Worker = class {
    postMessage({ action, payload, jobId }) {
      if (action === 'loadLanguage') models.push(...payload.langs);
      queueMicrotask(() => this.onmessage({ data: { jobId, status: 'resolve', data: {} } }));
    }
    terminate() {}
  };
  context.after(() => { if (original) globalThis.Worker = original; else delete globalThis.Worker; });
}

function installStorage(context, cache) {
  const previous = globalThis.caches;
  globalThis.caches = { open: async () => cache };
  context.after(() => { if (previous) globalThis.caches = previous; else delete globalThis.caches; });
}

test('OCR distinguishes cached models and combines actual compressed bytes before starting Tesseract', async context => {
  const models = [], events = [], requests = [];
  installWorker(context, models);
  const jp = new Uint8Array(await modelFile('jpn'));
  const en = new Uint8Array(gunzipSync(await modelFile('eng')));
  installStorage(context, {
    match: async url => url.endsWith('jpn.traineddata.gz') ? new Response(jp) : undefined,
    put: async () => {},
  });
  context.mock.method(globalThis, 'fetch', async url => { requests.push(url); return new Response(en); });
  const engine = await openRecognition('jpn+eng', root, new AbortController().signal, update => events.push(update));
  engine.close();
  assert.deepEqual(requests, [root + 'eng.traineddata.gz']);
  assert.deepEqual(models, [{ code: 'jpn', data: jp }, { code: 'eng', data: en }]);
  assert.equal(events[0].total, ocrModelBytes.eng + ocrModelBytes.jpn);
  assert.equal(events[0].file, 'jpn.traineddata.gz');
  assert.equal(events[0].cached, true);
  assert.equal(events.at(-3).done, jp.length + en.length);
  assert.equal(events.at(-3).completed, 2);
  assert.equal(events.at(-2).phase, 'start');
  assert.equal(events.at(-1), null);
});

test('cancel during a stalled model request clears the worker and sends no late progress or private paths', async context => {
  installWorker(context, []);
  const events = [], control = new AbortController();
  context.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(url, root + 'eng.traineddata.gz');
    const pending = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    control.abort();
    return pending;
  });
  await assert.rejects(openRecognition('eng+../private', root, control.signal, update => events.push(update)),
    { name: 'AbortError' });
  assert.deepEqual(events.map(event => event.file), ['eng.traineddata.gz']);
  assert.equal(events[0].done, 0);
  assert.equal(events[0].total, ocrModelBytes.eng);
  assert.equal(events[0].cached, false);
});

for (const [kind, body] of [
  ['unreadable', () => new ReadableStream({ start(controller) { controller.error(new Error('Storage read failed.')); } })],
  ['truncated gzip', () => Uint8Array.of(31, 139, 8, 0)],
  ['truncated decoded', () => Uint8Array.of(24, 0, 0, 0)],
]) {
  test('OCR replaces the ' + kind + ' cached model without reloading its healthy sibling', async context => {
    const models = [], requests = [], removed = [], stored = [], events = [];
    installWorker(context, models);
    const url = root + 'eng.traineddata.gz';
    const jp = await modelFile('jpn');
    const en = await modelFile('eng');
    installStorage(context, {
      match: async key => new Response(key === url ? body() : jp),
      delete: async key => removed.push(key),
      put: async key => stored.push(key),
    });
    context.mock.method(globalThis, 'fetch', async key => { requests.push(key); return new Response(en); });
    const engine = await openRecognition('jpn+eng', root, new AbortController().signal, update => events.push(update));
    engine.close();
    assert.deepEqual(requests, [url]);
    assert.deepEqual(removed, [url]);
    assert.deepEqual(stored, [url]);
    assert.deepEqual(models.map(model => model.data.length), [jp.length, en.length]);
    assert.equal(events.at(-3).done, jp.length + en.length);
    assert.equal(events.at(-3).completed, 2);
  });
}

test('OCR preserves a restarted scan worker error when its model came from memory', async context => {
  installWorker(context, []);
  const post = Worker.prototype.postMessage;
  context.mock.method(Worker.prototype, 'postMessage', function (message) {
    if (message.action === 'initialize') throw new Error('Worker initialization failed.');
    post.call(this, message);
  });
  const models = new Map([[root + 'eng.traineddata.gz', Uint8Array.of(1)]]);
  await assert.rejects(openRecognition('eng', root, new AbortController().signal, undefined, models),
    /Worker initialization failed/);
});

test('a failed OCR replacement is never cached or retried in a loop', async context => {
  const models = [];
  installWorker(context, models);
  let stored = 0;
  installStorage(context, {
    match: async () => new Response(null, { status: 503 }),
    delete: async () => {},
    put: async () => { stored++; },
  });
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(Uint8Array.of(31, 139, 8)));
  await assert.rejects(openRecognition('eng', root, new AbortController().signal), /incomplete/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(stored, 0);
  assert.deepEqual(models, []);
});

test('cancelling an OCR cache read does not evict a model or start a download', async context => {
  const control = new AbortController();
  installWorker(context, []);
  let removed = 0;
  installStorage(context, {
    match: async () => new Response(new ReadableStream({
      pull(controller) { control.abort(); controller.error(new Error('Read interrupted.')); },
    }, { highWaterMark: 0 })),
    delete: async () => { removed++; },
  });
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(null));
  await assert.rejects(openRecognition('eng', root, control.signal), { name: 'AbortError' });
  assert.equal(removed, 0);
  assert.equal(fetch.mock.callCount(), 0);
});
