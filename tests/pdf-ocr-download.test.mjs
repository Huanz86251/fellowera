import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { test } from 'node:test';
import { openRecognition } from '../src/pdf/ocr.js';
import { ocrModelCodes } from '../src/pdf/ocr-languages.js';
import { ocrModelBytes } from '../src/pdf/ocr-model-sizes.js';

const root = 'https://example.test/engines/ocr/';
test('the first OCR progress event can size every bundled language before the server sends headers', async () => {
  assert.deepEqual(Object.keys(ocrModelBytes), ocrModelCodes);
  for (const code of ocrModelCodes) {
    const path = '../node_modules/@tesseract.js-data/' + code + '/4.0.0_best_int/' + code + '.traineddata.gz';
    assert.equal(ocrModelBytes[code], (await stat(new URL(path, import.meta.url))).size, code);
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

test('OCR distinguishes cached models and combines actual compressed bytes before starting Tesseract', async context => {
  const models = [], events = [], requests = [];
  installWorker(context, models);
  const previous = globalThis.caches;
  const jp = Uint8Array.of(1, 2, 3), en = Uint8Array.of(7, 8);
  globalThis.caches = { open: async () => ({
    match: async url => url.endsWith('jpn.traineddata.gz') ? new Response(jp) : undefined,
    put: async () => {},
  }) };
  context.after(() => { if (previous) globalThis.caches = previous; else delete globalThis.caches; });
  context.mock.method(globalThis, 'fetch', async url => { requests.push(url); return new Response(en); });
  const engine = await openRecognition('jpn+eng', root, new AbortController().signal, update => events.push(update));
  engine.close();
  assert.deepEqual(requests, [root + 'eng.traineddata.gz']);
  assert.deepEqual(models, [{ code: 'jpn', data: jp }, { code: 'eng', data: en }]);
  assert.equal(events[0].total, ocrModelBytes.eng + ocrModelBytes.jpn);
  assert.equal(events[0].file, 'jpn.traineddata.gz');
  assert.equal(events[0].cached, true);
  assert.equal(events.at(-3).done, 5);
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
