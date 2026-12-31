import assert from 'node:assert/strict';
import test from 'node:test';
import { stat } from 'node:fs/promises';
import { spellingDictionaries } from '../src/latex/spellingAssets.js';
import { createTransfer } from '../src/shared/download-progress.js';
import { activeAsset, reportAsset, watchAssetActivity } from '../src/shared/asset-activity.js';
import { createWorkerClient } from '../src/data/client.js';
import { readCjkFont } from '../src/pdf/font.js';
import { archives, parts } from '../src/app/office/runtime.js';
import { officeFontFiles } from '../src/app/office/office-fonts.js';

test('Office budgets the packed parts and the exact fallback font sizes before fetching', async () => {
  const partsList = archives.flatMap(parts);
  let size = 0;
  for (const part of partsList) {
    assert.ok(part.packed > 0 && part.packed < part.length);
    size += part.packed;
  }
  for (const { url, bytes } of officeFontFiles) {
    assert.equal(bytes, (await stat(new URL('../public/' + url, import.meta.url))).size);
    size += bytes;
  }
  assert.equal(Math.round(size / 5_000_000) * 5, 100, 'Keep the first download estimate in the converter and guides current.');
});

test('parallel asset reads count each byte once, preserve chunks and flag pending requests', async context => {
  const history = [];
  let clock = 0;
  context.mock.method(performance, 'now', () => clock);
  const jobs = createTransfer([{ name: 'core', bytes: 4 }, { name: 'data', bytes: 2 }], p => history.push(p));
  jobs.start('core');
  jobs.start('data');
  assert.equal(history[0].total, 6);
  const input = new TransformStream();
  const writer = input.writable.getWriter();
  const result = new Response(jobs.stream('core', new Response(input.readable))).arrayBuffer();
  await writer.write(Uint8Array.of(1, 2));
  assert.equal(history.at(-1).done, 2);
  clock = 500;
  await writer.write(Uint8Array.of(3, 4));
  await writer.close();
  assert.deepEqual(new Uint8Array(await result), Uint8Array.of(1, 2, 3, 4));
  jobs.finish('core');
  assert.equal(history.at(-1).file, 'data');
  assert.equal(history.at(-1).completed, 1);
  const data = jobs.stream('data', new Response('OK'), true);
  assert.equal(await new Response(data).text(), 'OK');
  jobs.finish('data');
  jobs.finish('data');
  assert.deepEqual(history.at(-1), { phase: 'download', file: 'data', done: 6, total: 6, cached: true, count: 2, completed: 2 });
});

test('HTTP content codings, absent sizes and invalid totals never imply a false percentage', async () => {
  for (const headers of [{ 'content-length': '5', 'content-encoding': 'gzip' }, {}, { 'content-length': '2' }]) {
    const history = [];
    const transfer = createTransfer([{ name: 'script' }], p => history.push(p));
    const body = transfer.stream('script', new Response('plain bytes', { headers }));
    assert.equal(await new Response(body).text(), 'plain bytes');
    assert.equal(history.at(-1).done, 11);
    assert.equal(history.at(-1).total, null);
    transfer.finish('script');
    assert.equal(history.at(-1).total, 11);
  }
});

test('a cancelled stream releases the upstream reader without reporting completion', async () => {
  const events = [];
  const transfer = createTransfer([{ name: 'engine' }], p => events.push(p));
  const cancelled = Promise.withResolvers();
  const response = new Response(new ReadableStream({ cancel(reason) { cancelled.resolve(reason); } }));
  const reader = transfer.stream('engine', response).getReader();
  await reader.cancel('stop');
  assert.equal(await cancelled.promise, 'stop');
  assert.equal(events.at(-1).completed, 0);
});

test('a PDF font wait uses only the public filename, and clears after errors and worker termination', async context => {
  const events = [];
  context.after(watchAssetActivity(() => events.push(activeAsset()?.progress?.file)));
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(readCjkFont(new AbortController().signal, 'https://example.test/private/path/'));
  assert.deepEqual(events, ['NotoSansCJKsc-Regular.otf', undefined]);
  const worker = { terminate() {} };
  const client = createWorkerClient(worker);
  worker.onmessage({ data: { type: 'asset-download', progress: { file: 'first.otf' } } });
  const second = {};
  reportAsset(second, { file: 'second.otf' });
  assert.equal(activeAsset().progress.file, 'first.otf');
  client.close();
  assert.equal(activeAsset().progress.file, 'second.otf');
  reportAsset(second, null);
  assert.equal(activeAsset(), undefined);
});

test('spelling packs include the installed word list and affix sizes', async () => {
  for (const { package: name, bytes } of Object.values(spellingDictionaries)) {
    for (const type of ['aff', 'dic']) {
      const file = new URL('../node_modules/' + name + '/index.' + type, import.meta.url);
      assert.equal(bytes[type], (await stat(file)).size, name + ' ' + type);
    }
  }
});

test('a dictionary retry replaces only the bytes from the rejected copy', async () => {
  const history = [];
  const transfer = createTransfer([{ name: 'aff', bytes: 2 }, { name: 'dic', bytes: 4 }], p => history.push(p));
  await new Response(transfer.stream('aff', new Response('ok'))).arrayBuffer();
  transfer.finish('aff');
  await new Response(transfer.stream('dic', new Response('bad'))).arrayBuffer();
  await new Response(transfer.stream('dic', new Response('good'))).arrayBuffer();
  transfer.finish('dic');
  assert.equal(history.at(-1).done, 6);
  assert.equal(history.at(-1).total, 6);
});
