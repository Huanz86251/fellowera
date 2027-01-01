import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { copyPng, copyText, downloadBlob, fitSuggestedFilename, saveCopy, writeBlobToFile } from '../src/shared/io.js';

test('a deferred clipboard denial cannot retry after cancellation, but native-only writes still work', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const item = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete navigator.clipboard;
    if (item) Object.defineProperty(globalThis, 'ClipboardItem', item);
    else delete globalThis.ClipboardItem;
  });
  const ready = Promise.withResolvers();
  const permission = Promise.withResolvers();
  const writes = [];
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class {
    constructor(data) { this.plain = data['text/plain']; }
  } });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    async write([entry]) {
      ready.resolve(await (await entry.plain).text());
      await permission.promise;
    },
    async writeText(text) { writes.push(text); },
  } });
  let active = true;
  const pending = copyText(async () => 'old', { allowFallback: () => active });
  assert.equal(await ready.promise, 'old');
  active = false;
  permission.reject(new Error('Denied'));
  await assert.rejects(pending, { name: 'AbortError' });
  await copyText('current', { allowFallback: () => false });
  assert.deepEqual(writes, ['current']);
});

test('a late clipboard denial cannot replace text or images copied by another active control', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const item = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete navigator.clipboard;
    if (item) Object.defineProperty(globalThis, 'ClipboardItem', item);
    else delete globalThis.ClipboardItem;
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class {
    constructor(data) { this.image = data['image/png']; }
  } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), {
    createElement() { assert.fail('The superseded write tried to copy via a temporary selection'); },
  }) });
  for (const kind of ['copy', 'cut', 'text', 'image']) {
    const permission = Promise.withResolvers();
    let attempts = 0;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText() { return ++attempts === 1 ? permission.promise : Promise.resolve(); },
      async write([entry]) {
        attempts++;
        assert.equal((await entry.image).type, 'image/png');
      },
    } });
    const pending = copyText('older', { allowFallback: () => true, exactText: true });
    if (kind === 'text') await copyText('newer', { allowFallback: () => true });
    else if (kind === 'image') await copyPng(() => new Blob([], { type: 'image/png' }));
    else document.dispatchEvent(new Event(kind));
    permission.reject(new Error('Denied'));
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(attempts, kind === 'copy' || kind === 'cut' ? 1 : 2);
    for (const event of ['copy', 'cut']) assert.equal(getEventListeners(document, event).length, 0);
  }
});

test('fits download suffixes without detaching marks or splitting a flag', () => {
  const prefix = 'a'.repeat(231);
  for (const group of ['🇨🇦', '🧑🏽‍🔧', '👨‍👩‍👧‍👦']) {
    const title = prefix + group + ' history';
    assert.equal(fitSuggestedFilename(title, '.json'), prefix + '.json');
    assert.equal(fitSuggestedFilename(title, '.edited.json', '.json'), prefix + '.json');
  }
  assert.equal(fitSuggestedFilename('q' + '\u0307'.repeat(125), '.jpg'), 'document.jpg');
  const mark = 'x\u0308\u0323';
  assert.equal(fitSuggestedFilename('A'.repeat(234) + mark + ' notes', '.json'), 'A'.repeat(234) + '.json');
  assert.equal(fitSuggestedFilename('b'.repeat(227) + '🇨🇦' + ' notes', '.json'), 'b'.repeat(227) + '🇨🇦.json');
  assert.equal(fitSuggestedFilename('Cafe\u0301', '.json'), 'Cafe\u0301.json');
});

test('allows a browser-managed download to open its object URL after a delayed handoff', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clicked;
  const anchor = {
    click() { clicked = { href: this.href, name: this.download }; },
    remove() {},
  };
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => anchor, body: { append() {} } };
  try {
    downloadBlob(new Blob(['Prepared download.']), 'manuscript.zip');
    assert.equal(clicked.name, 'manuscript.zip');
    t.mock.timers.tick(5_000);
    const handedOff = resolveObjectURL(clicked.href);
    assert.ok(handedOff, 'the browser needs time to resolve the requested URL');
    assert.equal(await handedOff.text(), 'Prepared download.');
    t.mock.timers.tick(55_000);
    assert.equal(resolveObjectURL(clicked.href), undefined);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (clicked) URL.revokeObjectURL(clicked.href);
  }
});

test('reports native bytes after writes and resolves after the selected file closes', async () => {
  const data = new Uint8Array(192 * 1024).fill(7);
  const blob = { size: data.byteLength, stream: () => new ReadableStream({
    start(controller) {
      const size = 64 * 1024;
      for (let offset = 0; offset < data.byteLength; offset += size) controller.enqueue(data.subarray(offset, offset + size));
      controller.close();
    },
  }) };
  const progress = [];
  const chunks = [];
  const writeStarted = Promise.withResolvers();
  const finishWrite = Promise.withResolvers();
  const closeStarted = Promise.withResolvers();
  const finishClose = Promise.withResolvers();
  const output = new WritableStream({
    async write(chunk) {
      if (!chunks.length) {
        writeStarted.resolve();
        await finishWrite.promise;
      }
      chunks.push(Buffer.from(chunk));
    },
    async close() { closeStarted.resolve(); await finishClose.promise; },
  });
  let settled = false;
  const saving = writeBlobToFile({ async createWritable() { return output; } }, blob, undefined, (value, max) => progress.push([value, max]))
    .then(() => { settled = true; });
  await writeStarted.promise;
  assert.deepEqual(progress, []);
  finishWrite.resolve();
  await closeStarted.promise;
  assert.equal(settled, false);
  assert.ok(progress.length > 1);
  assert.ok(progress.every(([value, max], index) => max === blob.size && value > (progress[index - 1]?.[0] ?? 0)));
  assert.deepEqual(progress.at(-1), [blob.size, blob.size]);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(data));
  finishClose.resolve();
  await saving;
  assert.equal(output.locked, false);
});

test('aborts a staged native write without closing the destination', async () => {
  const source = new Blob(['File copy already prepared.']);
  const control = new AbortController();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const events = [];
  const output = new WritableStream({
    async write() { events.push('write'); started.resolve(); await release.promise; },
    close() { events.push('close'); },
    abort() { events.push('abort'); },
  });
  const saving = writeBlobToFile({ async createWritable() { return output; } }, source, control.signal, () => {});
  await started.promise;
  control.abort();
  release.resolve();
  await assert.rejects(saving, { name: 'AbortError' });
  assert.deepEqual(events, ['write', 'abort']);
  assert.equal(output.locked, false);
});

test('canceling after the source ends still prevents committing the pending final write', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const events = [];
    const output = new WritableStream({
      async write() { started.resolve(); await release.promise; },
      close() { events.push('commit'); },
      abort() { events.push('abort'); },
    });
    const saving = writeBlobToFile({ createWritable: async () => output }, new Blob(['final chunk']),
      controller.signal, () => events.push('progress'));
    await started.promise;
    // Let pipeTo observe EOF and queue its close while the file write is still pending.
    await new Promise(resolve => setImmediate(resolve));
    if (cancel) controller.abort();
    release.resolve();
    if (cancel) await assert.rejects(saving, { name: 'AbortError' });
    else await saving;
    assert.deepEqual(events, cancel ? ['abort'] : ['progress', 'commit']);
    assert.equal(output.locked, false);
  }
});

test('the download link and the native picker keep the same usable archive name', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const document = globalThis.document;
  const window = globalThis.window;
  const anchor = { click() {}, remove() {} };
  const stop = new DOMException('No write needed.', 'AbortError');
  let suggested;
  globalThis.document = { createElement: () => anchor, body: { append() {} } };
  globalThis.window = { showSaveFilePicker: async ({ suggestedName }) => {
    suggested = suggestedName;
    throw stop;
  } };
  try {
    const name = '報告'.repeat(50) + '.evidence.review.zip';
    downloadBlob(new Blob(['Example']), name);
    await assert.rejects(saveCopy(name, 129 * 1024 ** 2, () => assert.fail('Unexpected read')), error => error === stop);
    assert.equal(suggested, anchor.download);
    assert.equal(suggested, fitSuggestedFilename('報告'.repeat(50), '.evidence.review.zip'));
  } finally {
    if (window === undefined) delete globalThis.window;
    else globalThis.window = window;
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
    if (anchor.href) URL.revokeObjectURL(anchor.href);
  }
});

test('aborts partial, oversized and unreadable streams before committing a native save', async () => {
  const source = new Blob(['draft']);
  for (const report of [undefined, () => {}]) {
    for (const delta of [1, -1, null, 0]) {
      const events = [];
      const output = new WritableStream({
        close() { events.push('commit'); },
        abort() { events.push('abort'); },
      });
      const file = {
        size: source.size + (delta ?? 0),
        stream() {
          if (delta === null) throw new Error('Source unavailable');
          return source.stream();
        },
      };
      const saving = writeBlobToFile({ async createWritable() { return output; } }, file, undefined, report);
      if (delta === 0) await saving;
      else await assert.rejects(saving, delta === null ? /unavailable/u : /size/u);
      assert.deepEqual(events, [delta === 0 ? 'commit' : 'abort']);
      assert.equal(output.locked, false);
    }
  }
});
