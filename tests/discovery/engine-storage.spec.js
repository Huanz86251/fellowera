import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Exercise the real storage modules with a fresh origin and no app-level autosaves.
  await page.route('**/storage-check', route => route.fulfill({ contentType: 'text/html', body: '<title>Local storage</title>' }));
  await page.goto('/storage-check');
});

test('keeps restored documents readable after clearing temporary copies and saving again', async ({ page }) => {
  await page.evaluate(async () => {
    const { createDocumentRefresh } = await import('/src/app/document-refresh.js');
    const refresh = createDocumentRefresh(window, 'storage-check');
    refresh.select('retained', ['retained']);
    const other = new File(['Background'], 'other.txt');
    await refresh.save({ id: 'retained', source: other }, refresh.mark('retained'));
    refresh.select('note', ['retained', 'note']);
    const source = new File(['Before'], 'note.txt', { type: 'text/plain', lastModified: 123456789 });
    const working = new Blob(['Revised'], { type: 'text/plain' });
    await refresh.save({ id: 'note', source, working }, refresh.mark('note'));
  });
  await page.reload();
  const first = await page.evaluate(async () => {
    const { createDocumentRefresh } = await import('/src/app/document-refresh.js');
    const refresh = createDocumentRefresh(window, 'storage-check');
    const record = await refresh.read();
    await refresh.forgetSnapshots();
    const { source, working, retained, id } = record;
    const content = [await source.text(), await working.text(), await retained[0].source.text()];
    const saved = await refresh.save({ id, source, working }, refresh.mark(id));
    return { content, saved };
  });
  expect(first).toEqual({ content: ['Before', 'Revised', 'Background'], saved: true });
  await page.reload();
  const second = await page.evaluate(async () => {
    const { createDocumentRefresh } = await import('/src/app/document-refresh.js');
    const refresh = createDocumentRefresh(window, 'storage-check');
    const { source, working } = await refresh.read();
    return [source.name, source.lastModified, source.type, await source.text(), working.type, await working.text()];
  });
  expect(second).toEqual(['note.txt', 123456789, 'text/plain', 'Before', 'text/plain', 'Revised']);
});

test('reads a local transfer after consuming its single-use key', async ({ page }) => {
  const content = await page.evaluate(async () => {
    const { stageLocalTransfer, takeLocalTransfer } = await import('/src/shared/local-file-transfer.js');
    const file = new File(['name: Example'], 'example.yaml', { type: 'application/yaml' });
    const target = await stageLocalTransfer('yaml', [file], '/');
    const { hash } = new URL(target, location.href);
    const [received] = await takeLocalTransfer('yaml', hash);
    return [received.name, await received.text(), Boolean(await takeLocalTransfer('yaml', hash))];
  });
  expect(content).toEqual(['example.yaml', 'name: Example', false]);
});

async function secondTab(context) {
  const other = await context.newPage();
  await other.route('**/storage-check', route => route.fulfill({ contentType: 'text/html', body: '<title>Other tab</title>' }));
  await other.goto('/storage-check');
  return other;
}

test('only one tab can claim a transfer, including at the five-minute boundary', async ({ page, context }) => {
  const other = await secondTab(context);
  const start = Date.UTC(2026, 1, 28, 23, 59, 59, 500);
  for (const kind of ['file', 'office', 'yaml']) {
    const source = kind === 'office' ? other : page;
    for (const age of [299_999, 300_000]) {
      const hash = await source.evaluate(async ({ kind, start }) => {
        const { stageLocalTransfer } = await import('/src/shared/local-file-transfer.js');
        Date.now = () => start;
        const file = new File([Uint8Array.of(0, 255, 13, 10)], 'Café-資料', { type: 'application/octet-stream', lastModified: 123456 });
        const path = await stageLocalTransfer(kind, kind === 'file' ? file : [file], '/open?lang=fr');
        return new URL(path, location.href).hash;
      }, { kind, start });
      const claims = await Promise.all([page, other].map(tab => tab.evaluate(async ({ hash, kind, now }) => {
        const { takeLocalTransfer } = await import('/src/shared/local-file-transfer.js');
        Date.now = () => now;
        const item = await takeLocalTransfer(kind, hash);
        const file = Array.isArray(item) ? item[0] : item;
        return file && [file.name, file.type, file.lastModified, ...new Uint8Array(await file.arrayBuffer())];
      }, { hash, kind, now: start + age })));
      expect(claims.filter(Boolean)).toEqual(age < 300_000 ? [['Café-資料', 'application/octet-stream', 123456, 0, 255, 13, 10]] : []);
    }
  }
});

test('clearing transfers from another tab prevents an unfinished buffered write from returning', async ({ page, context }) => {
  const other = await secondTab(context);
  await page.evaluate(async () => {
    const { stageLocalTransfer } = await import('/src/shared/local-file-transfer.js');
    // Force the private-storage fallback even in engines that allow Blob writes.
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (value instanceof Blob) throw new DOMException('Unsupported Blob', 'DataCloneError');
      return original.call(this, value, ...args);
    };
    try {
      const started = Promise.withResolvers();
      const gate = Promise.withResolvers();
      const file = new File(['before'], 'before.yaml');
      file.arrayBuffer = async () => {
        started.resolve();
        await gate.promise;
        return Blob.prototype.arrayBuffer.call(file);
      };
      window.resumeTransfer = gate.resolve;
      window.stagingResult = stageLocalTransfer('yaml', [file], '/')
        .then(() => 'stored', error => error.name);
      await started.promise;
    } finally { IDBObjectStore.prototype.put = original; }
  });
  await other.evaluate(async () => {
    const { cleanLocalTransfers } = await import('/src/shared/local-file-transfer.js');
    await cleanLocalTransfers(true);
  });
  const result = await page.evaluate(async () => {
    const { stageLocalTransfer, takeLocalTransfer } = await import('/src/shared/local-file-transfer.js');
    window.resumeTransfer();
    const old = await window.stagingResult;
    const path = await stageLocalTransfer('yaml', [new File(['after'], 'after.yaml')], '/');
    const [received] = await takeLocalTransfer('yaml', new URL(path, location.href).hash);
    return [old, received.name, await received.text()];
  });
  expect(result).toEqual(['AbortError', 'after.yaml', 'after']);
});

test('a late activation cannot replace the last drawing with a deleted one', async ({ page }) => {
  const resumed = await page.evaluate(async () => {
    const { openDrawingStore, saveLocalDrawings, loadLocalDrawing, removeLocalDrawing, changePreferences, listLocalDrawings } =
      await import('/src/diagram/local-store.js');
    const db = await openDrawingStore();
    const other = await openDrawingStore();
    try {
      const projects = ['keep', 'remove'].map(id => ({ id, kind: 'project', name: id, objects: [] }));
      const { headers } = await saveLocalDrawings(db, projects, new Map(), { last: true });
      const opening = loadLocalDrawing(db, 'remove');
      const deleting = removeLocalDrawing(other, 'remove', headers[1].revision);
      const opened = await opening;
      await Promise.all([deleting, changePreferences(db, { lastProject: opened.id })]);
      const { records, preferences } = await listLocalDrawings(other);
      return [records.map(item => item.id), preferences.lastProject];
    } finally {
      db.close();
      other.close();
    }
  });
  expect(resumed).toEqual([['keep'], 'keep']);
});

test('keeps drawing attachments available across a local save and reopen', async ({ page }) => {
  await page.evaluate(async () => {
    const { openDrawingStore, saveLocalDrawings } = await import('/src/diagram/local-store.js');
    const db = await openDrawingStore();
    const drawing = { id: 'plan', name: 'Plan', kind: 'project', objects: [{ id: 1, asset: 'stamp' }] };
    const blob = new Blob(['Drawing attachment'], { type: 'text/plain' });
    try {
      await saveLocalDrawings(db, [drawing], new Map([['stamp', { id: 'stamp', blob }]]));
    } finally { db.close(); }
  });
  await page.reload();
  const content = await page.evaluate(async () => {
    const { openDrawingStore, loadLocalDrawing, saveLocalDrawings } = await import('/src/diagram/local-store.js');
    const db = await openDrawingStore();
    try {
      const drawing = await loadLocalDrawing(db, 'plan');
      await saveLocalDrawings(db, [{ ...drawing, name: 'Revised' }], drawing.assets);
      const { assets, name } = await loadLocalDrawing(db, 'plan');
      const { blob } = assets.get('stamp');
      return [name, blob.type, await blob.text()];
    } finally { db.close(); }
  });
  expect(content).toEqual(['Revised', 'text/plain', 'Drawing attachment']);
});

// WebKit exposes the origin-private filesystem only in a regular session.
// An empty userDataDir creates a fresh temporary profile for this one test.
const nativeFileTest = test.extend({
  page: async ({ page, browserName, playwright, baseURL, launchOptions }, use) => {
    if (browserName !== 'webkit') return use(page);
    const profile = await playwright.webkit.launchPersistentContext('', {
      ...launchOptions, baseURL, serviceWorkers: 'block',
    });
    try { await use(await profile.newPage()); }
    finally { await profile.close(); }
  },
});

nativeFileTest('keeps a previous native file intact after a short stream and commits a retry', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { writeBlobToFile } = await import('/src/shared/io.js');
    const { successEvent } = await import('/src/shared/tool-success.js');
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle('field-notes.txt', { create: true });
    const contents = async () => (await handle.getFile()).text();
    await writeBlobToFile(handle, new Blob(['original']));
    let completed = 0;
    document.addEventListener(successEvent, () => completed++);
    const source = new Blob(['revised']);
    const short = { size: source.size, stream: () => source.slice(0, 2).stream() };
    const error = await writeBlobToFile(handle, short).then(() => null, cause => cause.message);
    const before = [await contents(), completed];
    const progress = [];
    await writeBlobToFile(handle, source, undefined, bytes => progress.push(bytes));
    return { error, before, after: [await contents(), completed], bytes: progress.at(-1) };
  });
  expect(result.error).toMatch(/declared size/u);
  expect(result.before).toEqual(['original', 0]);
  expect(result.after).toEqual(['revised', 1]);
  expect(result.bytes).toBe(7);
});
