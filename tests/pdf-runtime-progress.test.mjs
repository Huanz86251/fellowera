import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { editorRuntimeLoader, editorRuntimeSize } from '../src/pdf/editor-runtime-loader.js';

const url = '/assets/embedpdf-build.wasm';
// Minimal valid WASM with one custom section named "id".
const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 0, 3, 2, 105, 100);
const zipped = gzipSync(wasm);
const headers = { 'Content-Length': String(zipped.byteLength) };

test('the expected editor size matches the installed WASM', async () => {
  const path = new URL(import.meta.resolve('@embedpdf/engine-runtime-wasm32/embedpdf.wasm'));
  assert.equal((await stat(path)).size, editorRuntimeSize);
});

test('the editor joins its cold preload, counting packed bytes once before decompression', async context => {
  let now = 0;
  context.mock.method(performance, 'now', () => now += 300);
  const input = new TransformStream();
  const writer = input.writable.getWriter();
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(input.readable, { headers }));
  const loader = editorRuntimeLoader(url, true, wasm.length);
  const idle = new AbortController();
  loader.preloadEditorRuntime(idle.signal);
  await writer.write(zipped.subarray(0, 8));
  await new Promise(resolve => setImmediate(resolve));
  const updates = [];
  const request = loader.fetchEditorRuntime(new AbortController().signal, state => updates.push(state));
  idle.abort();
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, false);
  assert.equal(updates[0].file, 'embedpdf-build.wasm.gz');
  assert.equal(updates[0].done, 8);
  assert.equal(updates[0].total, zipped.byteLength);
  await writer.write(zipped.subarray(8));
  await writer.close();
  assert.deepEqual(new Uint8Array(await (await request).arrayBuffer()), wasm);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(updates.at(-1).done, zipped.byteLength);
  assert.equal(updates.at(-1).completed, 1);
});

test('a completed preload opens without replaying its old download', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(zipped, { headers }));
  const loader = editorRuntimeLoader(url, true, wasm.length);
  loader.preloadEditorRuntime(new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  const updates = [];
  const response = await loader.fetchEditorRuntime(new AbortController().signal, state => updates.push(state));
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wasm);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(updates, []);
});

test('a missing gzip sibling resets the filename and measures the original WASM', async context => {
  context.mock.method(globalThis, 'fetch', async path => path.endsWith('.gz') ?
    new Response('unavailable', { status: 404 }) : new Response(wasm, { headers: { 'Content-Length': String(wasm.length) } }));
  const updates = [];
  const response = await editorRuntimeLoader(url, true, wasm.length).fetchEditorRuntime(undefined, state => updates.push(state));
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wasm);
  assert.equal(updates[0].file, 'embedpdf-build.wasm.gz');
  assert.equal(updates.at(-1).file, 'embedpdf-build.wasm');
  assert.equal(updates.at(-1).done, wasm.length);
  assert.equal(updates.at(-1).total, wasm.length);
});

test('canceling a pending editor download stops the shared preload without starting a fallback', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const loader = editorRuntimeLoader(url, true, wasm.length);
  loader.preloadEditorRuntime(new AbortController().signal);
  const controller = new AbortController();
  const request = loader.fetchEditorRuntime(controller.signal, () => {});
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
});

const badChecksum = Uint8Array.from(zipped);
badChecksum[badChecksum.length - 8] ^= 1;

for (const preload of [false, true]) {
  const start = preload ? 'preloaded' : 'cold';
  for (const [reason, packed] of [
    ['truncated gzip', () => new Response(zipped.subarray(0, -3))],
    ['bad checksum', () => new Response(badChecksum)],
    ['incomplete decoded module', () => new Response(wasm.subarray(0, -2), { headers: { 'Content-Encoding': 'gzip' } })],
    ['interrupted stream', () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('Download interrupted')); },
    }))],
  ]) {
    test(start + ' editor retries a 200 response once for ' + reason, async context => {
      const fetch = context.mock.method(globalThis, 'fetch', async path => path === url ? new Response(wasm) : packed());
      const loader = editorRuntimeLoader(url, true, wasm.length);
      if (preload) loader.preloadEditorRuntime(new AbortController().signal);
      const updates = [];
      const response = await loader.fetchEditorRuntime(undefined, state => updates.push(state));
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wasm);
      assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [url + '.gz', url]);
      assert.equal(updates.at(-1).file, 'embedpdf-build.wasm');
      assert.equal(updates.at(-1).done, wasm.length);
      assert.equal(updates.at(-1).completed, 1);
    });
  }
}

test('an HTTP-decoded WASM sibling loads without another request', async context => {
  assert.ok(WebAssembly.validate(wasm));
  const fetch = context.mock.method(globalThis, 'fetch', async () =>
    new Response(wasm, { headers: { 'Content-Encoding': 'gzip' } }));
  const response = await editorRuntimeLoader(url, true, wasm.length).fetchEditorRuntime();
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wasm);
  assert.equal(fetch.mock.callCount(), 1);
});

test('canceling a body transfer does not fetch the raw editor', async context => {
  const controller = new AbortController();
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(input) {
      controller.abort();
      input.error(new TypeError('Download interrupted'));
    },
  }, { highWaterMark: 0 })));
  const loader = editorRuntimeLoader(url, true, wasm.length);
  await assert.rejects(async () => (await loader.fetchEditorRuntime(controller.signal)).arrayBuffer(), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('an unavailable raw editor ends recovery without another attempt', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async path => path === url ?
    new Response(null, { status: 503 }) : new Response(badChecksum));
  const response = await editorRuntimeLoader(url, true, wasm.length).fetchEditorRuntime();
  assert.equal(response.status, 503);
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [url + '.gz', url]);
});
