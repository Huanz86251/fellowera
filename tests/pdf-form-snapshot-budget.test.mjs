import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createPdfRuntime } from '@embedpdf/engine-runtime';
import { PDFDocument } from 'pdf-lib';
import { forwardPdfSnapshotLimit, handlePdfSnapshotLimit, writeBoundedPdfSnapshot } from '../tools/embedpdf-bounded-save.mjs';

test('caps a prepared native rewrite and leaves the same live document open', async () => {
  const source = await readFile(new URL('./fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  const runtime = await createPdfRuntime({ prefer: 'wasm' });
  const { fn, mem } = runtime;
  fn.FPDF_InitLibrary();
  const input = mem.alloc(source.byteLength);
  let base = 0n;
  let doc = 0n;
  try {
    mem.writeBytes(input, source);
    base = fn.EPDF_LoadMemBaseDocument64(input, source.byteLength, '');
    assert.ok(base);
    doc = fn.EPDFLayer_OpenLayer(base, 0n, '', 0n);
    assert.ok(doc);
    assert.ok(fn.EPDFLayer_BeginTransaction(doc));
    const page = fn.FPDF_LoadPage(doc, 1);
    assert.ok(page);
    try { fn.FPDFPage_SetRotation(page, 1); }
    finally { fn.FPDF_ClosePage(page); }
    assert.ok(fn.EPDFLayer_CommitTransaction(doc));

    const first = writeBoundedPdfSnapshot(runtime, doc, 1024 * 1024);
    const promoted = fn.EPDFLayer_GetPromotedObjectCount(doc);
    assert.equal(writeBoundedPdfSnapshot(runtime, doc, first.byteLength - 1).byteLength, 0);
    const exact = writeBoundedPdfSnapshot(runtime, doc, first.byteLength);
    assert.equal(exact.byteLength, first.byteLength);
    assert.equal(fn.EPDFLayer_GetPromotedObjectCount(doc), promoted);
    const verified = await PDFDocument.load(exact);
    assert.equal(verified.getPages()[1].getRotation().angle, 90);
    assert.equal(verified.getForm().getTextField('Project name').getText(), 'Old value');
  } finally {
    if (doc) fn.FPDF_CloseDocument(doc);
    if (base) fn.FPDF_CloseDocument(base);
    mem.free(input);
    fn.FPDF_DestroyLibrary();
    await runtime.destroy();
  }
});

test('bounds the native layer artifact over the SDK wire and keeps both handles usable', async () => {
  const hooks = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (/\/node_modules\/@embedpdf\/engine\/dist\/src-[^/]+\.js$/u.test(url) &&
        result.source.toString().includes('kind: "document.saveBuffer"')) {
      return { ...result, source: forwardPdfSnapshotLimit(result.source.toString()) };
    }
    if (url.endsWith('/node_modules/@embedpdf/engine-services/dist/index.js')) {
      return { ...result, source: handlePdfSnapshotLimit(result.source.toString()) };
    }
    return result;
  } });
  let engineModule, servicesModule;
  try {
    [engineModule, servicesModule] = await Promise.all([import('@embedpdf/engine'), import('@embedpdf/engine-services')]);
  } finally { hooks.deregister(); }

  const { LocalEngine } = engineModule;
  const { WorkerHost } = servicesModule;
  const source = await readFile(new URL('./fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  const runtime = await createPdfRuntime({ prefer: 'wasm' });
  const { fn, mem } = runtime;
  const listeners = new Set();
  let falseSuccess = false, refusedWrite = false;
  const nativeSave = fn.EPDFLayer_SaveLayerArtifactEx;
  fn.EPDFLayer_SaveLayerArtifactEx = (doc, writer, status, changed) => {
    const saved = nativeSave(doc, writer, status, changed);
    if (!falseSuccess) return saved;
    refusedWrite = !saved || Number(mem.peek(status, 'i32')) !== 0;
    // Simulate a saver acknowledging a final buffered write the callback rejected.
    mem.poke(status, 'i32', 0);
    return true;
  };
  const host = new WorkerHost(runtime, ({ payload, transfer }) => {
    const message = structuredClone(payload, { transfer });
    queueMicrotask(() => { for (const listener of listeners) listener(message); });
  });
  const engine = LocalEngine.fromTransport({ transport: {
    send({ payload, transfer }) {
      const message = structuredClone(payload, { transfer });
      queueMicrotask(() => host.receive(message));
    },
    onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async terminate() { assert.ok(host.destroyed); },
  } });
  const open = (id, bytes) => engine.open({ kind: 'layerBytes', id, baseKey: 'form-budget',
    baseBytes: new Uint8Array(source), ...(bytes && { layer: { kind: 'artifact', bytes } }) });
  const field = async (doc) => (await doc.forms.list()).fields.find(({ name }) => name === 'Project name');
  const rotation = async (doc) => (await doc.pages.list()).pages[1].rotation;
  try {
    const incumbent = await open('incumbent');
    const pages = await incumbent.pages.list();
    const rotated = await incumbent.pages.rotate([pages.pages[1].ref], 90);
    const stage = await open('stage', await incumbent.downloadLayer());
    await stage.apply({ ops: [{ type: 'forms.setValue', field: (await field(stage)).ref,
      value: { kind: 'text', value: 'Staged answer 473' } }] });
    const expected = await stage.downloadLayer();
    assert.ok(expected.byteLength > 256);
    await assert.rejects(() => stage.downloadLayer({ snapshotByteLimit: 0 }), /invalid PDF layer snapshot limit/u);

    assert.equal((await stage.downloadLayer({ snapshotByteLimit: 256 })).byteLength, 0);
    falseSuccess = true;
    assert.equal((await stage.downloadLayer({ snapshotByteLimit: expected.byteLength - 1 })).byteLength, 0);
    assert.equal(refusedWrite, true);
    falseSuccess = false;

    const aborted = stage.downloadLayer({ snapshotByteLimit: expected.byteLength });
    aborted.abort();
    await assert.rejects(aborted, { name: 'AbortError' });
    const exact = await stage.downloadLayer({ snapshotByteLimit: expected.byteLength });
    assert.equal(exact.byteLength, expected.byteLength);
    const reopened = await open('reopened', exact);
    assert.equal(await rotation(reopened), 90);
    assert.equal((await field(reopened)).value, 'Staged answer 473');

    const unchanged = await reopened.downloadLayer();
    assert.ok(unchanged.byteLength);
    assert.equal((await reopened.downloadLayer({ snapshotByteLimit: unchanged.byteLength - 1 })).byteLength, 0);
    const exactUnchanged = await reopened.downloadLayer({ snapshotByteLimit: unchanged.byteLength });
    assert.equal(exactUnchanged.byteLength, unchanged.byteLength);
    const reopenedUnchanged = await open('same-state', exactUnchanged);
    assert.equal(await rotation(reopenedUnchanged), 90);
    assert.equal((await field(reopenedUnchanged)).value, 'Staged answer 473');
    await reopenedUnchanged.close();
    await reopened.close();
    await stage.close();

    assert.equal((await field(incumbent)).value, 'Old value');
    assert.equal(await rotation(incumbent), 90);
    await incumbent.apply({ undoOf: rotated.meta.opId });
    assert.equal(await rotation(incumbent), 0);
    await incumbent.close();
    assert.equal(host.sessions.size, 0);
    assert.equal(host.baseDocuments.entries.size, 0);
  } finally {
    try { await engine.destroy(); }
    finally { await runtime.destroy(); }
  }
});
