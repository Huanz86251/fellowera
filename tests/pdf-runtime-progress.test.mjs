import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { editorRuntimeLoader } from '../src/pdf/editor-runtime-loader.js';

const url = '/assets/embedpdf-build.wasm';
const wasm = new TextEncoder().encode('browser engine'.repeat(512));
const zipped = gzipSync(wasm);
const headers = { 'Content-Length': String(zipped.byteLength) };

test('the editor joins its cold preload, counting packed bytes once before decompression', async context => {
  let now = 0;
  context.mock.method(performance, 'now', () => now += 300);
  const input = new TransformStream();
  const writer = input.writable.getWriter();
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(input.readable, { headers }));
  const loader = editorRuntimeLoader(url, true);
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
  const loader = editorRuntimeLoader(url, true);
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
  const response = await editorRuntimeLoader(url, true).fetchEditorRuntime(undefined, state => updates.push(state));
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
  const loader = editorRuntimeLoader(url, true);
  loader.preloadEditorRuntime(new AbortController().signal);
  const controller = new AbortController();
  const request = loader.fetchEditorRuntime(controller.signal, () => {});
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
});
