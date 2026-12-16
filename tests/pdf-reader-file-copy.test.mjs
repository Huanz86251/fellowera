import assert from 'node:assert/strict';
import test from 'node:test';
import { writeReaderPdfCopy } from '../src/pdf/reader-file-copy.js';
import { saveCopy } from '../src/shared/io.js';

const filename = 'Large report.pdf';
const contents = '%PDF-1.7\nOriginal packet\n%%EOF';
const nativeThreshold = 128 * 1024 * 1024 + 1;

class InputFile extends File {
  readable = true;

  constructor() {
    super([contents], filename, { type: 'application/pdf', lastModified: 100 });
  }

  slice(start, end) {
    assert.equal(start, 0);
    assert.equal(end, 1);
    if (this.readable) return super.slice(start, end);
    return { arrayBuffer: () => Promise.reject(new DOMException('The backing file was replaced', 'NotReadableError')) };
  }

  arrayBuffer() {
    throw new Error('Do not copy the original into one buffer.');
  }
}

function selectedFile({ close, fail, replacement } = {}) {
  let file = new File(['Existing destination'], filename);
  const events = [];
  return {
    events,
    get committed() { return file; },
    async createWritable() {
      events.push('open');
      const parts = [];
      return new WritableStream({
        write(bytes) { parts.push(bytes); },
        close() {
          events.push('close');
          if (fail) throw fail;
          file = new File(replacement ? [replacement] : parts, filename);
          close?.();
        },
        abort() { events.push('abort'); },
      });
    },
    async getFile() {
      events.push('read');
      return file;
    },
  };
}

test('recovers a reader file from the verified committed destination after the old snapshot breaks', async () => {
  const input = new InputFile();
  const handle = selectedFile({ close: () => { input.readable = false; } });
  const progress = [];
  const recovered = await writeReaderPdfCopy(handle, input, new AbortController().signal, (written, total) => {
    progress.push({ written, total, committed: handle.committed.size });
  });
  assert.notEqual(recovered, input);
  assert.equal(await recovered.text(), contents);
  assert.equal(await handle.committed.text(), contents);
  assert.equal(recovered.name, input.name);
  assert.equal(recovered.type, input.type);
  assert.equal(recovered.lastModified, input.lastModified);
  assert.deepEqual(handle.events, ['open', 'close', 'read']);
  assert.deepEqual(progress, [{ written: input.size, total: input.size, committed: 'Existing destination'.length }]);
});

test('retains readable input when a distinct destination has the same filename', async () => {
  const input = new InputFile();
  const handle = selectedFile();
  assert.equal(await writeReaderPdfCopy(handle, input, new AbortController().signal), input);
  assert.equal(await handle.committed.text(), contents);
  assert.equal(handle.committed.name, input.name);
  assert.deepEqual(handle.events, ['open', 'close']);
});

test('refuses a same-sized changed destination and leaves its bytes intact', async () => {
  const input = new InputFile();
  const replacement = contents.replace('Original', 'Modified');
  assert.equal(replacement.length, contents.length);
  const handle = selectedFile({ close: () => { input.readable = false; }, replacement });
  assert.equal(await writeReaderPdfCopy(handle, input, new AbortController().signal), null);
  assert.equal(await handle.committed.text(), replacement);
  assert.deepEqual(handle.events, ['open', 'close', 'read']);
});

test('aborts an incomplete reader stream before the destination is replaced', async () => {
  const input = new InputFile();
  input.stream = () => new Blob(['%PDF']).stream();
  const handle = selectedFile();
  await assert.rejects(writeReaderPdfCopy(handle, input, new AbortController().signal), /ended before/u);
  assert.equal(await handle.committed.text(), 'Existing destination');
  assert.deepEqual(handle.events, ['open', 'abort']);
});

test('does not inspect the source or replace the destination if the writer cannot close', async () => {
  const input = new InputFile();
  input.slice = () => assert.fail('The old source is inspected after a completed write.');
  const failure = new DOMException('The selected writer cannot close', 'QuotaExceededError');
  const handle = selectedFile({ fail: failure });
  await assert.rejects(writeReaderPdfCopy(handle, input, new AbortController().signal), error => error === failure);
  assert.equal(await handle.committed.text(), 'Existing destination');
  assert.deepEqual(handle.events, ['open', 'close']);
});

test('does not return a replacement when the session closes during readback', async () => {
  const lifetime = new AbortController();
  const input = new InputFile();
  const handle = selectedFile({ close: () => { input.readable = false; } });
  const read = handle.getFile;
  handle.getFile = async () => {
    const file = await read();
    lifetime.abort();
    return file;
  };
  await assert.rejects(writeReaderPdfCopy(handle, input, lifetime.signal), error => error === lifetime.signal.reason);
  assert.equal(await handle.committed.text(), contents);
  assert.deepEqual(handle.events, ['open', 'close', 'read']);
});

test('keeps chooser cancellation and the default selected-file writer contract', async (context) => {
  const oldWindow = globalThis.window;
  context.after(() => {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  const canceled = new DOMException('Closed the chooser', 'AbortError');
  globalThis.window = { showSaveFilePicker: async () => { throw canceled; } };
  const signal = new AbortController().signal;
  await assert.rejects(saveCopy(filename, nativeThreshold, () => assert.fail('Read after cancel'), signal,
    () => assert.fail('Write after cancel')), error => error === canceled);

  const handle = selectedFile();
  globalThis.window.showSaveFilePicker = async options => {
    assert.equal(options.suggestedName, filename);
    return handle;
  };
  assert.equal(await saveCopy(filename, nativeThreshold, () => new Blob([contents]), signal), 'written');
  assert.equal(await handle.committed.text(), contents);
  assert.deepEqual(handle.events, ['open', 'close']);
});
