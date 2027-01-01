import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import { forwardPdfSnapshotLimit, handlePdfSnapshotLimit } from '../tools/embedpdf-bounded-save.mjs';
import { guardFreeTextOwner } from '../tools/embedpdf-free-text-owner.mjs';
import { preserveTextSpacing } from '../tools/embedpdf-text-spacing.mjs';
import { allowRadioWidgetReference } from '../tools/embedpdf-radio-widget.mjs';
import { allowListSelectionIndices } from '../tools/embedpdf-list-indices.mjs';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { freeTextAppearancePdf, freeTextAppearancePhotoPdf, sharedFreeTextOriginal, sharedFreeTextUpdate } from './pdf-free-text-appearance-fixture.mjs';

const config = await readFile(new URL('../vite.config.js', import.meta.url), 'utf8');
const plugin = config.slice(config.indexOf('function fixedPageLabelsAfterMove('), config.indexOf('function postgresWasmUrl('));
const transform = runInNewContext(plugin + '\nembedPdfCompatibility().transform', {
  forwardPdfSnapshotLimit, handlePdfSnapshotLimit, guardFreeTextOwner, preserveTextSpacing, allowRadioWidgetReference, allowListSelectionIndices,
});
const engineKey = 'pdf-free-text-appearance-test';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@embedpdf/') && /(?:\?|&)url(?:&|$)/u.test(specifier)) {
      return { shortCircuit: true, url: 'data:text/javascript,export%20default%20undefined' };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const result = next(url, context);
    if (url.endsWith('/src/pdf/edit/session.js')) {
      const source = result.source.toString();
      const original = 'return localEngine({ worker,';
      assert.equal(source.split(original).length, 2);
      return { ...result, source: source.replace(original, `return globalThis[Symbol.for('${engineKey}')]({ worker,`) };
    }
    if (!url.includes('/node_modules/@embedpdf/') || !url.endsWith('.js')) return result;
    const source = transform(result.source.toString(), fileURLToPath(url));
    return source === undefined ? result : { ...result, source };
  },
});
const { LocalEngine } = await import('@embedpdf/engine');
const { WorkerHost } = await import('@embedpdf/engine-services');
const { createPdfRuntime } = await import('@embedpdf/engine-runtime');
const { SharedFreeTextAppearanceError, startEditor } = await import('../src/pdf/edit/session.js');
const { isSharedFreeTextAppearanceError } = await import('../src/pdf/edit/free-text.js');
const { prepareSharedFreeTextAppearance } = await import('../src/pdf/edit/free-text-appearance.js');
hooks.deregister();

const name = PDFName.of;
const options = { prepareSharedAppearance: prepareSharedFreeTextAppearance };
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
const getNote = async (doc, page) => (await doc.page(page.ref).annotations.list()).annotations.find(({ subtype }) => subtype === 'free-text');
const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
const draft = (note) => ({ contents: sharedFreeTextUpdate, fontSize: note.fontSize, fontColor: note.fontColor,
  textAlign: note.textAlign, family: note.fontFamily });

async function useFixture(mode, callback, noteCount, photo) {
  const settings = { noteCount, ...(typeof mode === 'string' ? { mode } : mode) };
  const source = photo ? await freeTextAppearancePhotoPdf({ ...settings, ...photo }) : await freeTextAppearancePdf(settings);
  const file = new File([source], 'Inspection.pdf', { type: 'application/pdf' });
  const signal = new AbortController().signal;
  const runtime = await createPdfRuntime({ prefer: 'wasm' });
  const listeners = new Set();
  const snapshots = [];
  const host = new WorkerHost(runtime, ({ payload, transfer }) => {
    const message = structuredClone(payload, { transfer });
    queueMicrotask(() => { for (const listener of listeners) listener(message); });
  });
  const engine = LocalEngine.fromTransport({ transport: {
    send({ payload, transfer }) {
      const message = structuredClone(payload, { transfer });
      if (message.kind === 'document.saveBuffer' && message.snapshotByteLimit !== undefined) snapshots.push(message.snapshotByteLimit);
      queueMicrotask(() => host.receive(message));
    },
    onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async terminate() { assert.ok(host.destroyed); },
  } });
  globalThis[Symbol.for(engineKey)] = () => engine;
  let editor;
  try {
    editor = await startEditor(file, { signal });
    const doc = editor.document;
    const { pages } = await doc.pages.list();
    await callback({ editor, doc, pages, signal, file, source, snapshots, host });
  } finally {
    delete globalThis[Symbol.for(engineKey)];
    try {
      if (editor) await editor.close();
      else await engine.destroy();
      assert.equal(host.sessions.size, 0);
      assert.equal(host.baseDocuments.entries.size, 0);
    } finally { await runtime.destroy(); }
  }
}

async function readNotes(bytes) {
  qpdf.FS.writeFile('/appearance.pdf', bytes);
  try {
    assert.deepEqual(qpdf.withDiagnostics(['/appearance.pdf', '--suppress-recovery', '--check']), { status: 0, stderr: '' });
  } finally { qpdf.FS.unlink('/appearance.pdf'); }
  const pdf = await open(bytes);
  const pages = pdf.getPages();
  const images = pages.at(-1).node.Resources()?.lookupMaybe(name('XObject'), PDFDict);
  const image = images?.values().map((ref) => pdf.context.lookup(ref)).find((obj) => obj.dict?.lookup(name('Subtype')) === name('Image'));
  return {
    rotation: pages[2].getRotation().angle,
    photo: image && createHash('sha256').update(decodePDFRawStream(image).decode()).digest('hex'),
    notes: pages.slice(0, 2).map((page) => {
      const [owner, ...other] = page.node.Annots().asArray().filter((ref) => pdf.context.lookup(ref).lookup(name('Subtype')) === name('FreeText'));
      assert.equal(other.length, 0);
      const note = pdf.context.lookup(owner);
      assert.equal(note.get(name('P')), page.ref);
      const appearance = note.get(name('AP'));
      const normal = pdf.context.lookupMaybe(appearance, PDFDict)?.get(name('N'));
      return {
        appearanceRef: appearance instanceof PDFRef ? String(appearance) : null,
        owner: String(owner),
        normal: normal ? String(normal) : null,
        program: normal ? new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(normal)).decode()) : null,
        contents: note.lookup(name('Contents')).decodeText(),
        rect: note.lookup(name('Rect')).asArray().map((value) => value.asNumber()),
      };
    }),
  };
}

const readCurrent = async (editor) => readNotes(await editor.document.download({ mode: 'rewrite' }));

test('isolates the selected shared FreeText appearance and keeps the earlier native rotation in undo history', async () => {
  await useFixture('shared-dictionary', async ({ editor, doc, pages }) => {
    const rotation = await doc.pages.rotate([pages[2].ref], 90);
    const before = await readCurrent(editor);
    const note = await getNote(doc, pages[0]);
    assert.equal(before.notes[0].appearanceRef, before.notes[1].appearanceRef);
    const result = await editor.changeFreeText(pages[0], note, draft(note), options);
    assert.ok(result.rewrite);
    assert.deepEqual(result.annotation.ref, note.ref);
    const after = await readCurrent(editor);
    assert.equal(after.notes[0].contents, sharedFreeTextUpdate);
    assert.equal(after.notes[0].owner, before.notes[0].owner);
    assert.equal(after.notes[0].appearanceRef, null);
    assert.notEqual(after.notes[0].program, before.notes[0].program);
    assert.deepEqual(after.notes[1], before.notes[1]);
    assert.equal(after.rotation, 90);

    editor.swapRewrite(result.rewrite);
    assert.equal(editor.document, doc);
    assert.deepEqual(await readCurrent(editor), before);
    editor.swapRewrite(result.rewrite);
    assert.deepEqual(await readCurrent(editor), after);
    editor.swapRewrite(result.rewrite);
    await doc.apply({ undoOf: rotation.meta.opId });
    assert.equal((await readCurrent(editor)).rotation, 0);
  });
});

test('stages distinct or private indirect dictionaries and verifies the exact original view for a pristine edit', async () => {
  for (const mode of ['distinct', 'private']) await useFixture(mode, async ({ editor, doc, pages, file, source }) => {
    const before = await readNotes(source);
    const note = await getNote(doc, pages[0]);
    const prepare = (...args) => {
      assert.equal(args[4].pristine, true);
      assert.deepEqual(args[0], source);
      return prepareSharedFreeTextAppearance(...args);
    };
    assert.notEqual(before.notes[0].appearanceRef, before.notes[1].appearanceRef);
    assert.equal(before.notes[0].normal === before.notes[1].normal, mode === 'distinct');
    const result = await editor.changeFreeText(pages[0], note, draft(note), { prepareSharedAppearance: prepare, appearanceSource: file });
    assert.ok(result.rewrite);
    const current = await readCurrent(editor);
    assert.deepEqual(current.notes[1], before.notes[1]);
    assert.equal(current.notes[0].contents, sharedFreeTextUpdate);
    editor.swapRewrite(result.rewrite);
    assert.deepEqual(await readCurrent(editor), before);
  });
});

test('keeps direct appearance dictionaries on native undo even when they share a normal stream', async () => {
  await useFixture('direct', async ({ editor, doc, pages, file }) => {
    const before = await readCurrent(editor);
    assert.equal(before.notes[0].normal, before.notes[1].normal);
    const note = await getNote(doc, pages[0]);
    const result = await editor.changeFreeText(pages[0], note, draft(note), { ...options, appearanceSource: file });
    assert.equal(result.rewrite, undefined);
    assert.equal(editor.document, doc);
    assert.deepEqual((await readCurrent(editor)).notes[1], before.notes[1]);
    await doc.apply({ undoOf: result.meta.opId });
    assert.deepEqual(await readCurrent(editor), before);
  });
});

test('refuses a text box with two page owners before updating, resizing, or moving it', async () => {
  for (const mode of ['direct', 'absent', 'inline-direct']) await useFixture({ mode, repeatOwner: true }, async ({ editor, doc, pages, file, host }) => {
    const rotation = await doc.pages.rotate([pages[2].ref], 90);
    const objects = async () => (await open(await doc.download({ mode: 'rewrite' }))).context.enumerateIndirectObjects()
      .map(([ref, object]) => [ref.tag, String(object)]);
    const before = await objects();
    const [page, peer] = pages;
    const note = await getNote(doc, page);
    const other = await getNote(doc, peer);
    const generation = [...host.sessions.values()][0].editsSeq();
    for (const appearance of [{ ...options, appearanceSource: file }, {}]) {
      await assert.rejects(editor.changeFreeText(page, note, draft(note), appearance), isSharedFreeTextAppearanceError);
      await assert.rejects(editor.resizeFreeText(page, note, { ...note.rect, width: 144 }, appearance), isSharedFreeTextAppearanceError);
    }
    await assert.rejects(doc.page(page.ref).annotations.update(note.ref, { rect: { ...note.rect, x: note.rect.x + 12 } }),
      isSharedFreeTextAppearanceError);
    assert.equal(host.sessions.size, 1);
    assert.equal([...host.sessions.values()][0].editsSeq(), generation);
    assert.equal(editor.document, doc);
    assert.deepEqual(await getNote(doc, page), note);
    assert.deepEqual(await getNote(doc, peer), other);
    assert.deepEqual(await objects(), before);
    await doc.apply({ undoOf: rotation.meta.opId });
    assert.equal((await doc.pages.list()).pages[2].rotation, 0);
  });
});

test('isolates a native FreeText resize and preserves the other owner and requested geometry', async () => {
  await useFixture('shared-dictionary', async ({ editor, doc, pages }) => {
    const before = await readCurrent(editor);
    const note = await getNote(doc, pages[0]);
    const result = await editor.resizeFreeText(pages[0], note, { ...note.rect, width: 144 }, options);
    assert.ok(result.rewrite);
    assert.equal(result.annotation.rect.width, 144);
    assert.deepEqual(result.annotation.ref, note.ref);
    const after = await readCurrent(editor);
    const [left, , right] = after.notes[0].rect;
    assert.equal(right - left, 144);
    assert.equal(after.notes[0].contents, sharedFreeTextOriginal);
    assert.deepEqual(after.notes[1], before.notes[1]);
    editor.swapRewrite(result.rewrite);
    assert.deepEqual(await readCurrent(editor), before);
  });
});

test('keeps the native handle unchanged for unsupported alternate appearance states', async () => {
  for (const mode of ['alternate', 'inline-alternate']) await useFixture(mode, async ({ editor, doc, pages, file, source }) => {
    const note = await getNote(doc, pages[0]);
    const before = mode === 'alternate' ? await readNotes(source) : null;
    if (mode === 'inline-alternate') assert.equal(note.ref.kind, 'baseIndex');
    await assert.rejects(editor.changeFreeText(pages[0], note, draft(note), { ...options, appearanceSource: file }),
      SharedFreeTextAppearanceError);
    assert.equal(editor.document, doc);
    assert.deepEqual(await getNote(doc, pages[0]), note);
    if (before) assert.deepEqual(await readCurrent(editor), before);
  });
});

test('gives a verified pristine inline FreeText its own appearance and restores the original birth ref on undo', async () => {
  await useFixture('inline', async ({ editor, doc, pages, file }) => {
    const page = pages[0];
    const before = await readCurrent(editor);
    const note = await getNote(doc, page);
    assert.equal(note.ref.kind, 'baseIndex');
    assert.ok(before.notes[0].appearanceRef);
    const change = await editor.changeFreeText(page, note, draft(note), { ...options, appearanceSource: file });
    assert.ok(change.rewrite);
    assert.deepEqual(change.annotationIdentity, { before: note.ref, after: change.annotation.ref });
    assert.equal(change.annotation.ref.kind, 'objectNumber');
    const after = await readCurrent(editor);
    assert.equal(after.notes[0].owner, `${change.annotation.ref.objectNumber} 0 R`);
    assert.equal(after.notes[0].contents, sharedFreeTextUpdate);
    assert.equal(after.notes[0].appearanceRef, null);
    assert.deepEqual(after.notes[1], before.notes[1]);
    editor.swapRewrite(change.rewrite);
    assert.equal(editor.document, doc);
    assert.deepEqual((await getNote(doc, page)).ref, note.ref);
    assert.deepEqual(await readCurrent(editor), before);
  });
});

test('isolates an inline resize after rotation and after deleting its earlier annotation slot', async () => {
  await useFixture('inline-link', async ({ editor, doc, pages }) => {
    const [page, , witness] = pages;
    const rotation = await doc.pages.rotate([witness.ref], 90);
    const note = await getNote(doc, page);
    assert.equal(note.ref.baseIndex, 1);
    const readPageLink = async (active) => (await active.page(page.ref).annotations.list()).annotations.find(({ subtype }) => subtype === 'link');
    const link = await readPageLink(doc);
    assert.ok(link);
    const before = await readCurrent(editor);
    const resize = await editor.resizeFreeText(page, note, { ...note.rect, width: 144 }, options);
    assert.ok(resize.rewrite);
    assert.deepEqual(resize.annotationIdentity, { before: note.ref, after: resize.annotation.ref });
    assert.equal(resize.annotation.rect.width, 144);
    assert.deepEqual(await readPageLink(editor.document), link);
    assert.deepEqual((await readCurrent(editor)).notes[1], before.notes[1]);
    editor.swapRewrite(resize.rewrite);
    assert.deepEqual((await getNote(doc, page)).ref, note.ref);
    assert.deepEqual(await readCurrent(editor), before);
    editor.swapRewrite(resize.rewrite);
    assert.deepEqual((await getNote(editor.document, page)).ref, resize.annotation.ref);
    editor.swapRewrite(resize.rewrite);
    await editor.discardRewrites([resize.rewrite]);
    await doc.page(page.ref).annotations.delete(link.ref);
    const moved = await getNote(doc, page);
    assert.equal(moved.ref.baseIndex, 1);
    const latest = await open(await doc.download({ mode: 'rewrite' }));
    assert.equal(latest.getPage(0).node.Annots().size(), 1);
    const edit = await editor.changeFreeText(page, moved, draft(moved), options);
    assert.ok(edit.rewrite);
    assert.deepEqual(edit.annotationIdentity.before, moved.ref);
    assert.equal((await readCurrent(editor)).notes[0].contents, sharedFreeTextUpdate);
    assert.deepEqual((await readCurrent(editor)).notes[1], before.notes[1]);
    editor.swapRewrite(edit.rewrite);
    assert.equal(await readPageLink(doc), undefined);
    await doc.apply({ undoOf: rotation.meta.opId });
    assert.equal((await readCurrent(editor)).rotation, 0);
  });
});

test('keeps an ambiguous current inline selection unchanged and uses native history for verified direct appearances', async () => {
  await useFixture('inline-ambiguous', async ({ editor, doc, pages }) => {
    await doc.pages.rotate([pages.at(-1).ref], 90);
    const { annotations: before } = await doc.page(pages[0].ref).annotations.list();
    assert.equal(before.length, 2);
    await assert.rejects(editor.changeFreeText(pages[0], before[0], draft(before[0]), options), SharedFreeTextAppearanceError);
    assert.equal(editor.document, doc);
    assert.deepEqual((await doc.page(pages[0].ref).annotations.list()).annotations, before);
  });
  await useFixture('inline-direct', async ({ editor, doc, pages }) => {
    await doc.pages.rotate([pages.at(-1).ref], 90);
    const before = await readCurrent(editor);
    const note = await getNote(doc, pages[0]);
    assert.equal(note.ref.kind, 'baseIndex');
    const edit = await editor.changeFreeText(pages[0], note, draft(note), options);
    assert.equal(edit.rewrite, undefined);
    assert.equal(edit.annotationIdentity, undefined);
    assert.deepEqual((await readCurrent(editor)).notes[1], before.notes[1]);
    await doc.apply({ undoOf: edit.meta.opId });
    const { notes, rotation } = await readCurrent(editor);
    assert.equal(rotation, 90);
    assert.equal(notes[0].contents, sharedFreeTextOriginal);
    assert.equal(notes[0].program, before.notes[0].program);
    assert.deepEqual(notes[1], before.notes[1]);
  });
});

test('refuses a known indirect-state rewrite when the prepared revision cannot fit', async () => {
  await useFixture('shared-dictionary', async ({ doc, pages, source, signal }) => {
    const { ref } = await getNote(doc, pages[0]);
    await assert.rejects(prepareSharedFreeTextAppearance(source, ref, signal, source.byteLength, { pristine: true }),
      SharedFreeTextAppearanceError);
  });
});

test('preserves the current working annotation when its selected preflight snapshot is stale', async () => {
  await useFixture('shared-dictionary', async ({ editor, doc, pages }) => {
    const page = pages[0];
    const selected = await getNote(doc, page);
    const moved = await doc.page(page.ref).annotations.update(selected.ref, { rect: { ...selected.rect, x: selected.rect.x + 12 } });
    const before = await readCurrent(editor);
    await assert.rejects(editor.changeFreeText(page, selected, draft(selected), options), SharedFreeTextAppearanceError);
    assert.equal(editor.document, doc);
    assert.deepEqual(await getNote(doc, page), moved.annotation);
    assert.deepEqual(await readCurrent(editor), before);
  });
});

test('charges small FreeText copies to the existing edit history and drops superseded redo handles', async () => {
  await useFixture('shared-dictionary', async ({ editor, pages }) => {
    async function edit(page, discard) {
      const note = await getNote(editor.document, page);
      const change = await editor.changeFreeText(page, note, draft(note), { ...options, discard });
      assert.ok(change.rewrite);
      return change.rewrite;
    }
    const tokens = [];
    const targets = pages.slice(0, -1);
    for (const page of targets) tokens.push(await edit(page));
    assert.equal(tokens.length, 6);
    assert.ok(tokens.every((token) => editor.hasRewrite(token)));
    const abandoned = tokens.pop();
    editor.swapRewrite(abandoned);
    tokens.push(await edit(targets.at(-1), [abandoned]));
    assert.equal(editor.hasRewrite(abandoned), false);
    for (const token of tokens.reverse()) editor.swapRewrite(token);
    const notes = await Promise.all(targets.map((page) => getNote(editor.document, page)));
    assert.ok(notes.every(({ contents }) => contents === sharedFreeTextOriginal));
  }, 6);
});

const freeTextSnapshotLimit = 3 * 1024 * 1024;

test('isolates a 2.31 MB photo PDF after rotation and preserves the image and full-copy history', async () => {
  await useFixture('shared-dictionary', async ({ editor, doc, pages, source, snapshots, host }) => {
    assert.equal(source.length, 2311424);
    const rotation = await doc.pages.rotate([pages[2].ref], 90);
    const before = await readCurrent(editor);
    assert.ok(before.photo);
    const note = await getNote(doc, pages[0]);
    assert.equal(note.appearanceBinding, 'indirect');
    const edit = await editor.changeFreeText(pages[0], note, draft(note), options);
    assert.ok(edit.rewrite);
    assert.deepEqual(snapshots, [freeTextSnapshotLimit, freeTextSnapshotLimit]);
    assert.equal(host.sessions.size, 2);
    assert.equal((await getNote(editor.document, pages[0])).appearanceBinding, 'direct');
    const after = await readCurrent(editor);
    assert.equal(after.notes[0].contents, sharedFreeTextUpdate);
    assert.notEqual(after.notes[0].program, before.notes[0].program);
    assert.deepEqual(after.notes[1], before.notes[1]);
    assert.equal(after.photo, before.photo);
    assert.equal(after.rotation, 90);
    editor.swapRewrite(edit.rewrite);
    assert.equal(editor.document, doc);
    assert.deepEqual(await readCurrent(editor), before);
    editor.swapRewrite(edit.rewrite);
    assert.deepEqual(await readCurrent(editor), after);
    editor.swapRewrite(edit.rewrite);
    await doc.apply({ undoOf: rotation.meta.opId });
    assert.deepEqual(await readCurrent(editor), { ...before, rotation: 0 });
  }, undefined, {});

  await useFixture('shared-dictionary', async ({ editor, pages, host }) => {
    const tokens = [];
    for (const page of pages.slice(0, -1)) {
      const note = await getNote(editor.document, page);
      const result = await editor.changeFreeText(page, note, draft(note), options);
      assert.ok(result.rewrite);
      tokens.push(result.rewrite);
    }
    assert.equal(tokens.length, 5);
    assert.equal(editor.hasRewrite(tokens[0]), false);
    assert.ok(tokens.slice(1).every((token) => editor.hasRewrite(token)));
    assert.equal(host.sessions.size, 5);
  }, 5, {});
});

test('refuses above-budget indirect FreeText with no snapshot and still edits exact direct or absent appearances', async () => {
  const oversized = { width: 1160, height: 920 };
  for (const [mode, binding] of [['shared-dictionary', 'indirect'], ['direct', 'direct'], ['absent', 'absent']]) {
    await useFixture(mode, async ({ editor, doc, pages, source, snapshots }) => {
      assert.ok(source.length > freeTextSnapshotLimit);
      const page = pages[0];
      const note = await getNote(doc, page);
      assert.equal(note.appearanceBinding, binding);
      const before = await readCurrent(editor);
      if (binding === 'indirect') {
        const error = { name: 'SharedFreeTextAppearanceError', workingCopyLimit: freeTextSnapshotLimit };
        await assert.rejects(editor.changeFreeText(page, note, draft(note), options), error);
        await assert.rejects(editor.resizeFreeText(page, note, { ...note.rect, width: 144 }, options), error);
      } else {
        const result = await editor.changeFreeText(page, note, draft(note), options);
        assert.equal(result.rewrite, undefined);
        const after = await readCurrent(editor);
        assert.equal(after.notes[0].contents, sharedFreeTextUpdate);
        assert.deepEqual(after.notes[1], before.notes[1]);
        assert.equal(after.photo, before.photo);
        await doc.apply({ undoOf: result.meta.opId });
      }
      assert.deepEqual(snapshots, []);
      assert.equal(editor.document, doc);
      assert.deepEqual(await readCurrent(editor), before);
    }, undefined, oversized);
  }
});

test('keeps the live FreeText and prior history when the real native snapshot or staged save exceeds 3 MiB', async () => {
  await useFixture('shared-dictionary', async ({ editor, doc, pages, source, snapshots, host }) => {
    assert.ok(source.length < freeTextSnapshotLimit);
    const rotation = await doc.pages.rotate([pages[2].ref], 90);
    const before = await readCurrent(editor);
    const note = await getNote(doc, pages[0]);
    const prepare = () => assert.fail('The over-limit snapshot must not reach the parser.');
    await assert.rejects(editor.changeFreeText(pages[0], note, draft(note), { prepareSharedAppearance: prepare }),
      SharedFreeTextAppearanceError);
    assert.deepEqual(snapshots, [freeTextSnapshotLimit]);
    assert.equal(host.sessions.size, 1);
    assert.equal(editor.document, doc);
    assert.deepEqual(await readCurrent(editor), before);
    await doc.apply({ undoOf: rotation.meta.opId });
    assert.equal((await readCurrent(editor)).rotation, 0);
  }, undefined, { width: 838, height: 1250 });

  await useFixture('shared-dictionary', async ({ editor, doc, pages, file, snapshots, host }) => {
    const before = await readCurrent(editor);
    const note = await getNote(doc, pages[0]);
    let prepared;
    const prepare = async (...args) => {
      const plan = await prepareSharedFreeTextAppearance(...args);
      prepared = plan.bytes.byteLength;
      return { ...plan, verifyOutput: () => assert.fail('The over-limit staged output must not reach verification.') };
    };
    await assert.rejects(editor.changeFreeText(pages[0], note, draft(note), { prepareSharedAppearance: prepare, appearanceSource: file }),
      SharedFreeTextAppearanceError);
    assert.ok(prepared < freeTextSnapshotLimit);
    assert.deepEqual(snapshots, [freeTextSnapshotLimit]);
    assert.equal(host.sessions.size, 1);
    assert.equal(editor.document, doc);
    assert.deepEqual(await readCurrent(editor), before);
  }, undefined, { width: 1001, height: 1046 });
});

test('fits and saves normalized accents and shaped scripts without inserting LastResort', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://local-font.test.invalid/' }, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile('public' + url.pathname)));
  await useFixture('direct', async ({ editor, doc, pages }) => {
    const draft = { subtype: 'free-text', rotation: 0, fontFamily: 'helvetica', fontSize: 16,
      fontColor: '#203329', strokeWidth: 0, textAlign: 'left', print: true };
    const samples = ['cafe\u0301 A\u030a n\u0303 — Vie\u0323\u0302t', 'الإيرادات لا', 'राजस्व क्ष र्य', 'รายได้', '✅ 🚀'];
    for (const [i, contents] of samples.entries()) {
      const rect = { x: 20, y: 80 + i * 44, width: 320, height: 45 };
      const result = await editor.addFreeText(pages[0], rect, { ...draft, contents }, true);
      assert.equal(result.annotation.contents, contents.normalize('NFC'));
      assert.deepEqual(result.meta.missingCharacters ?? [], []);
    }
    const pdf = await open(await doc.download({ mode: 'rewrite' }));
    const notes = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
    for (const value of samples) {
      const note = notes.find((entry) => entry.lookup(name('Contents'))?.decodeText() === value.normalize('NFC'));
      assert.ok(note, value);
      const stream = note.lookup(name('AP')).lookup(name('N'));
      const fonts = stream.dict.lookup(name('Resources')).lookup(name('Font'));
      const faces = fonts.values().map((ref) => String(pdf.context.lookup(ref).lookup(name('BaseFont')))).join(' ');
      assert.doesNotMatch(faces, /LastResort/u);
      const text = new TextDecoder().decode(decodePDFRawStream(stream).decode());
      if (value.startsWith('الإيرادات')) assert.match(text, /\/ActualText <FEFF06440627>/u);
      assert.match(text, /\bT[jJ]\b/u);
    }
  });
});

test('fits whole words, shapes emoji, synchronises colour and preserves original bytes for added text', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://local-font.test.invalid/' }, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile('public' + url.pathname)));
  await useFixture('direct', async ({ editor, doc, pages, file, source, signal }) => {
    const draft = { subtype: 'free-text', rotation: 0, fontFamily: 'helvetica', fontSize: 18,
      fontColor: '#ff0000', strokeWidth: 0, textAlign: 'left', print: true };
    const samples = [
      ['Եռամսյակային հաշվետվություն. եկամուտը 2026', 72, 92],
      ['التقرير الفصلي: نمت الإيرادات', 20, 49],
      ['Total ₹1,250 / €99 / ₺40 / ₴12 / ₫5', 20, 40],
      ['Done ✅ 👩🏽‍💻 🇨🇳 ❤️', 20, 40],
      ['季度報告：2026 年收入增長了', 20, 40],
    ];
    const placements = [];
    for (const [i, [contents, min, max]] of samples.entries()) {
      const rect = { x: 20, y: 80 + i * 55, width: 273.827, height: 24 };
      const result = await editor.addFreeText(pages[0], rect, { ...draft, contents }, true);
      const height = result.annotation.rect.height;
      assert.ok(height >= min && height <= max, contents + ' ' + height);
      placements.push(result.freeTextPlacement);
    }
    assert.ok(placements.at(-1).cjkBytes > 0 && placements.at(-1).cjkBytes < 30000);
    const pdf = await open(await doc.download({ mode: 'rewrite' }));
    const notes = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
    const note = notes.find((entry) => entry.lookup(name('Contents'))?.decodeText() === samples[3][0]);
    const stream = note.lookup(name('AP')).lookup(name('N'));
    const text = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    assert.match(note.lookup(name('DA')).decodeText(), /1 0 0 rg/u);
    assert.match(note.lookup(name('RC')).decodeText(), /color:\s*#ff0000/iu);
    assert.match(text, /1 0 0 rg/u);
    assert.equal([...text.matchAll(/ActualText [^\n]+\n[^\n]+ Td\n<[0-9A-F]{4}> Tj/gu)].length, 2);
    const { prepareTextRevision } = await import('../src/pdf/edit/revision-copy-client.js');
    const { writeTextRevision } = await import('../src/pdf/edit/revision-copy.js');
    const blob = await prepareTextRevision(editor, file, placements, signal,
      (_action, { revised, plan }) => writeTextRevision(qpdf, source, revised, plan));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    assert.deepEqual(bytes.subarray(0, source.length), source);
    const saved = await open(bytes);
    assert.equal(saved.getPage(0).node.Annots().size(), notes.length);
  });
});
