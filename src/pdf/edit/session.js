import { annotationKey, BrowserImageEncoder, localEngine, pageRefsEqual } from '@embedpdf/engine';
import { boundaryTextOffset, encodeFieldRefKey, EngineError, EngineErrorCode } from '@embedpdf/engine-core';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import workerUrl from '@embedpdf/engine/worker-entry?worker&url';
import encoderUrl from '@embedpdf/engine/workers/encoder-worker.js?url&no-inline';
import { fetchEditorRuntime, editorRuntimeBytes } from '../editor-runtime.js';
import { readBlobBytes } from '../../shared/io.js';
import { cjkLanguage, preparePdfFont, readPdfFont } from '../font.js';
import { pdfFontPlan, unsupportedPdfGlyphs } from '../pdf-script-fonts.js';
import { normalizePdfText } from '../pdf-text-layout.js';
import { multilineAppearanceSize } from '../form-text-fit.js';
import { uprightBox } from '../viewport.js';
import { copyRectsEqual, copyWidgetStyle, isFormToggle, linkedPlacement, matchCopiedWidgets, toggleCopyDrafts } from './form-copy.js';
import { appearanceValuesEqual } from './form-appearance.js';
import { editHistoryLimit, formLayerArtifactBytes, formLayerWorkingCopyBytes, formWorkingCopyBytes, smallFormSnapshotBytes } from './form-history-budget.js';
import { fieldAppearanceText, fieldKey, fieldValue, formValueDraft, fieldLabel, valueEquals } from './form-values.js';
import { canFitFreeText, createFreeTextSizer, FreeTextFitError, SharedFreeTextAppearanceError } from './free-text.js';
import { mayHaveHybridIndex, prepareHybridWorkingCopy } from '../hybrid-working-copy.js';

export { uprightBox } from '../viewport.js';
export { SharedFreeTextAppearanceError } from './free-text.js';

export const editBytes = 128 * 1024 * 1024;
const rewriteHistoryLimit = 4;
const freeTextWorkingCopyBytes = 3 * 1024 * 1024;
const savedSourcePartBytes = 4 * 1024 * 1024;
const preservedPdfSources = new WeakSet();
const asciiFormHistoryText = /^[\x20-\x7e]{0,128}$/u;
// These scripts can be painted with individual glyphs in an ordinary form appearance.
const unicodeFormHistoryText = /^[\x20-\x7e\u00a0-\u00ff\u2010-\u2026\u20ac\u3000\uac00-\ud7a3\uff01-\uff5e\p{Script=Latin}\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]{0,128}$/u;
const formAppearanceText = (draft) => [draft.defaultValue ?? '', ...(draft.options ?? []).map((option) => option.label),
  ...(draft.widgets ?? []).map((widget) => widget.caption ?? '')].flat().join('');

export function sameLayout(previous, next) {
  return next.pages.length === previous.pages.length && previous.pages.every((page, index) => {
    const candidate = next.pages[index];
    return samePage(page.ref, candidate.ref) && page.rotation === candidate.rotation && page.userUnit === candidate.userUnit &&
      ['left', 'bottom', 'right', 'top'].every((edge) => page.pdfCropBox[edge] === candidate.pdfCropBox[edge]);
  });
}

function sameEncryptedFormAccess(original, candidate) {
  const { encryption, permissions } = original.security.state;
  const next = candidate.security.state;
  return next.encryption.state === 'encrypted' && encryption.requiresPassword === next.encryption.requiresPassword &&
    permissions.known && next.permissions.known && permissions.flags && next.permissions.flags &&
    permissions.openedAs === next.permissions.openedAs &&
    permissions.securityHandlerRevision === next.permissions.securityHandlerRevision &&
    JSON.stringify(permissions.flags) === JSON.stringify(next.permissions.flags);
}

function appearanceTextForFields(fields) {
  return [...fields].flatMap((field) => [fieldValue(field), fieldAppearanceText(field, fieldValue(field)),
    ...(field.kind === 'listbox' ? (field.options ?? []).map(({ label }) => label) : [])]).join('');
}

function changedChoiceAppearances(fields, changed) {
  return fields.filter((field) => field.kind === 'combobox' && fieldAppearanceText(field, fieldValue(field)) !== fieldValue(field))
    .map((field) => ({ ...field, widgets: field.widgets.filter(({ ref }) => changed.has(annotationKey(ref))) }))
    .filter((field) => field.widgets.length);
}

export async function preservePdfSource(source, signal) {
  signal.throwIfAborted();
  const { file } = source;
  if (preservedPdfSources.has(file)) return file;

  // A chosen destination can invalidate a disk-backed File, including a Blob wrapping it.
  const parts = [];
  for (let offset = 0; offset < file.size; offset += savedSourcePartBytes) {
    const bytes = await file.slice(offset, offset + savedSourcePartBytes).arrayBuffer();
    signal.throwIfAborted();
    parts.push(new Blob([bytes]));
  }
  const copy = new File(parts, file.name, { type: file.type, lastModified: file.lastModified });
  preservedPdfSources.add(copy);
  source.file = copy;
  return copy;
}

export function createLocalPdfEngine(wasmLoader, worker = workerUrl) {
  return localEngine({ worker, wasmLoader: wasmLoader ?? editorRuntimeBytes,
    // Pages are painted on demand. One background encoder handles the
    // thumbnails without starting a second pool member for every document.
    imageEncoder: new BrowserImageEncoder({ worker: encoderUrl, workerCount: 1 }), defaultFallbackFonts: false });
}

async function readEditorRuntime(signal, report, runtime) {
  const phase = 'pdf-runtime';
  report({ phase });
  const response = await (runtime ?? fetchEditorRuntime(signal));
  signal.throwIfAborted();
  if (!response?.ok) throw new Error('The local PDF editing engine could not be loaded.');
  // The stream is already decoded by Fetch, so a compressed length cannot measure it.
  const total = response.headers.has('content-encoding') ? 0 : Number(response.headers.get('content-length'));
  let bytes;
  if (response.body && Number.isSafeInteger(total) && total > 0) {
    bytes = await readBlobBytes({ size: total, stream: () => response.body }, (read) => report({ phase, read, total }), signal);
  } else if (response.body) {
    let read = 0;
    let reported = 0;
    let reportedAt = -Infinity;
    const measured = response.body.pipeThrough(new TransformStream({ transform(chunk, stream) {
      read += chunk.byteLength;
      const now = performance.now();
      if (read > reported && now - reportedAt >= 75) {
        reported = read;
        reportedAt = now;
        report({ phase, read });
      }
      stream.enqueue(chunk);
    } }), { signal });
    bytes = await new Response(measured).arrayBuffer();
    if (read > reported) report({ phase, read });
  } else {
    bytes = await response.arrayBuffer();
  }
  signal.throwIfAborted();
  report({ phase: 'pdf-open' });
  return bytes;
}

export async function cancellable(job, signal) {
  if (!signal) return job;
  if (signal.aborted) {
    job.abort?.();
    signal.throwIfAborted();
  }
  const stop = () => job.abort?.();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await job;
    signal.throwIfAborted();
    return result;
  } finally { signal.removeEventListener('abort', stop); }
}

export async function reversePdfChanges(doc, operations, signal) {
  const completed = [];
  try {
    for (const id of [...operations].reverse()) {
      const { meta } = await cancellable(doc.apply({ undoOf: id }), signal);
      completed.push(meta.opId);
    }
    return completed;
  } catch (error) {
    if (!signal.aborted) {
      for (const id of completed.reverse()) await cancellable(doc.apply({ undoOf: id }), signal);
    }
    throw error;
  }
}

function boxQuad({ x, y, width, height }) {
  return {
    upperLeft: { x, y }, upperRight: { x: x + width, y },
    lowerLeft: { x, y: y + height }, lowerRight: { x: x + width, y: y + height },
  };
}

export async function erasePageAreas(doc, page, areas, { color = '#ffffff', signal } = {}) {
  const annotations = doc.page(page.ref).annotations;
  const [first] = areas;
  const placement = areas.length === 1
    ? { rect: first.box, ...(first.quad && { quadPoints: [first.quad] }) }
    : { quadPoints: areas.map(({ box, quad }) => quad ?? boxQuad(box)) };
  const mark = await cancellable(annotations.create({ subtype: 'redact', ...placement, interiorColor: color }), signal);
  const result = await cancellable(doc.redaction.apply({ annotations: [mark.annotation.ref] }), signal);
  if (!result.results.some(({ status }) => status === 'applied')) throw new Error('The selected area could not be cleared.');
}

export function erasePageArea(doc, page, box, { quad, ...options } = {}) {
  return erasePageAreas(doc, page, [{ box, quad }], options);
}

export function textWithoutRanges(snapshot, ranges) {
  const offsets = ranges.map(({ start, count }) =>
    [boundaryTextOffset(snapshot, start), boundaryTextOffset(snapshot, start + count)]);
  let cursor = 0;
  let kept = '';
  for (const [from, to] of offsets.sort((a, b) => a[0] - b[0])) {
    if (from > cursor) kept += snapshot.text.slice(cursor, from);
    cursor = Math.max(cursor, to);
  }
  return kept + snapshot.text.slice(cursor);
}

export const withoutTextSpacing = (text) => text.replace(/\s/gu, '');

export function createFormValueWriter(engine, signal) {
  const registered = new Map();

  let cjkBytes;
  function register(file, text) {
    const cjk = file === 'NotoSansCJKsc-Regular.otf';
    const language = cjk ? cjkLanguage(text) : file === 'NotoEmoji.ttf' ? 'emoji' : undefined;
    // Distinct fields can use different regional glyphs for the same code
    // point. A fallback may only be reused for the matching character set.
    const sample = cjk ? [...new Set(text.normalize('NFC') + ' ')].sort().join('') : '';
    const key = cjk ? 'strata-cjk-' + language + '-' + bytesToHex(sha256(new TextEncoder().encode(sample))) :
      'strata-' + file.split('.')[0];
    if (!registered.has(key)) {
      const source = cjk ? (cjkBytes ??= readPdfFont(file, signal).catch((error) => { cjkBytes = undefined; throw error; })) :
        readPdfFont(file, signal);
      registered.set(key, source.then(async (bytes) => {
        const prepared = language ? await preparePdfFont(bytes, sample, language, signal) : bytes;
        signal.throwIfAborted();
        const data = cjk && prepared === bytes ? bytes.slice() : prepared;
        const byteLength = data.byteLength;
        await cancellable(engine.fonts.register({ key, data }), signal);
        return { key, cjkBytes: cjk && prepared !== bytes ? byteLength : 0 };
      }).catch((error) => { registered.delete(key); throw error; }));
    }
    return registered.get(key);
  }

  // With the same fallback chain active for resolution, fitting and writing,
  // PDFium can shape each run and keep its logical /ActualText.
  async function withFormFont(doc, text, action) {
    const { files, missing } = pdfFontPlan(text);
    if (missing.length) throw new FreeTextFitError('glyphs', missing.slice(0, 8).join(' '));
    if (!files.length) return cancellable(action(), signal);
    const registrations = await Promise.all(files.map((file) => register(file, text)));
    await cancellable(doc.fonts.setEmbeddingPolicy('subset'), signal);
    try {
      for (const { key } of registrations) await cancellable(engine.fonts.addFallback(key), signal);
      return await cancellable(action(registrations.find(({ cjkBytes }) => cjkBytes)?.cjkBytes), signal);
    } finally { if (!signal.aborted) await cancellable(engine.fonts.clearFallbacks(), signal); }
  }

  async function writeValues(doc, entries, values, { allowColor = true } = {}) {
    const samples = entries.map(({ appearance, fallbackSample }) => fallbackSample ?? appearance ?? '');
    const text = samples.join('\n');
    const unsupported = unsupportedPdfGlyphs(text);
    if (unsupported.length) {
      const index = samples.findIndex((sample) => unsupportedPdfGlyphs(sample).length);
      const field = await cancellable(doc.forms.get(entries[index].ref), signal);
      const error = new FreeTextFitError('glyphs', unsupportedPdfGlyphs(samples[index]).slice(0, 8).join(' '));
      error.field = fieldLabel(field);
      throw error;
    }
    const colorAllowed = allowColor && doc.security.allows('doc.forms.modify');
    const widgetEntries = entries.filter((entry) => entry.multiline && entry.value.value || colorAllowed && entry.numberAppearance?.fontColor);
    const styles = [];
    const colored = new Set();
    if (widgetEntries.length) {
      const snapshot = await cancellable(doc.forms.list(), signal);
      const fields = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
      const widgets = new Map(snapshot.widgets.map((widget) => [annotationKey(widget.ref), widget]));
      for (const entry of widgetEntries) {
        const key = fieldKey(entry);
        const placements = fields.get(key)?.widgets ?? [];
        const fontColor = colorAllowed ? entry.numberAppearance?.fontColor : undefined;
        if (fontColor && placements.length && placements.every(({ ref }) => widgets.has(annotationKey(ref)))) colored.add(key);
        for (const { ref } of placements) {
          const widget = widgets.get(annotationKey(ref));
          if (!widget) continue;
          const patch = {};
          if (entry.multiline && entry.value.value) {
            const fontSize = multilineAppearanceSize(widget, entry.value.value);
            if (fontSize != null) patch.fontSize = fontSize;
          }
          if (colored.has(key) && widget.fontColor?.toLowerCase() !== fontColor) patch.fontColor = fontColor;
          if (Object.keys(patch).length) styles.push({ type: 'forms.updateWidget', widget: ref, patch });
        }
      }
    }
    const appearances = (withColor) => entries.flatMap((entry) => {
      const appearance = entry.numberAppearance;
      if (!appearance) {
        const text = entry.value?.value;
        return typeof text === 'string' && text === entry.appearance && text.normalize('NFC') !== text ?
          [{ type: 'forms.setAppearanceText', field: entry.ref, text: text.normalize('NFC') }] : [];
      }
      return [{ type: 'forms.setAppearanceText', field: entry.ref,
        text: withColor && colored.has(fieldKey(entry)) ? appearance.text : appearance.fallbackText }];
    });
    return withFormFont(doc, text, async () => {
      if (styles.length) {
        try {
          return await cancellable(doc.apply({ ops: [...styles, ...values, ...appearances(true)] }), signal);
        } catch (error) {
          const styleDenied = EngineError.is(error, EngineErrorCode.Forbidden) && error.details?.required === 'doc.forms.modify';
          if (!styleDenied && !EngineError.is(error, EngineErrorCode.ProtectedDocument)) throw error;
        }
      }
      return cancellable(doc.apply({ ops: [...values, ...appearances(!styles.length)] }), signal);
    });
  }

  function setValues(doc, entries, options) {
    const values = options?.appearanceOnly ? [] : entries.map(({ ref, value }) => ({ type: 'forms.setValue', field: ref, value }));
    return writeValues(doc, entries, values, options);
  }

  function resetValues(doc, entries, options) {
    const derived = options?.calculated ?? [];
    const operations = [{ type: 'forms.reset', fields: entries.map(({ ref }) => ref) }];
    for (const { ref, value } of derived) operations.push({ type: 'forms.setValue', field: ref, value });
    return writeValues(doc, [...entries, ...derived], operations, options);
  }

  return { withFormFont, setValues, resetValues };
}

export async function startEditor(file, { password, signal, onProgress, prepareHybrid = false, runtime }) {
  if (file.size > editBytes) throw new Error('PDF editing supports files up to 128 MiB.');
  signal.throwIfAborted();
  let openingWorker;
  const engine = createLocalPdfEngine(onProgress && (() => readEditorRuntime(signal, onProgress, runtime)), () => {
    signal.throwIfAborted();
    openingWorker = new Worker(workerUrl, { type: 'module' });
    return openingWorker;
  });
  let doc;
  let originalRevision;
  let originalDigest;
  let documentSize = file.size;
  const rewrites = new Map();
  const formLayerBases = new WeakMap();
  let nextFormLayerBase = 0;
  let ending;
  const { withFormFont, setValues, resetValues } = createFormValueWriter(engine, signal);
  const close = () => {
    if (!ending) {
      signal.removeEventListener('abort', close);
      const copies = [...rewrites.values()];
      rewrites.clear();
      formLayerBases.delete(doc);
      for (const copy of copies) formLayerBases.delete(copy.doc);
      if (signal.aborted && openingWorker) {
        // Settle a pending EmbedPDF handshake so its cleanup can terminate the worker.
        openingWorker.dispatchEvent(new ErrorEvent('error', { message: 'PDF editor startup was canceled.' }));
      }
      openingWorker = null;
      // Engine shutdown bypasses document closes queued behind an unresponsive job.
      ending = Promise.allSettled([doc?.close(), ...copies.map((copy) => copy.doc.close()), engine.destroy()]).then(() => {});
    }
    return ending;
  };
  signal.addEventListener('abort', close, { once: true });
  async function open(input, expectedPages, operationSignal = signal) {
    operationSignal.throwIfAborted();
    const next = await cancellable(engine.open(input, password ? { password } : undefined), operationSignal);
    try {
      const layout = await cancellable(next.pages.list(), operationSignal);
      if (expectedPages != null && layout.pages.length !== expectedPages) throw new Error('The prepared PDF has a different page count.');
      return { document: next, layout };
    } catch (error) {
      await next.close().catch(() => {});
      throw error;
    }
  }
  try {
    const bytes = new Uint8Array(await readBlobBytes(file, onProgress && ((read, total) => onProgress({ phase: 'pdf-read', read, total })), signal));
    if (!password && bytes.byteLength <= freeTextWorkingCopyBytes) originalDigest = sha256(bytes);
    onProgress?.({ phase: 'pdf-open' });
    const hybrid = prepareHybrid && !password && mayHaveHybridIndex(bytes);
    const initial = await open({ kind: 'bytes', bytes });
    openingWorker = null;
    doc = initial.document;
    if (hybrid) {
      const snapshot = await cancellable(doc.signatures.list(), signal);
      const prepared = await prepareHybridWorkingCopy(bytes, snapshot, signal);
      if (prepared) {
        const next = await open({ kind: 'bytes', bytes: prepared });
        if (sameLayout(initial.layout, next.layout)) {
          const original = doc;
          doc = next.document;
          documentSize = prepared.length;
          originalRevision = snapshot;
          await original.close();
        } else await next.document.close();
      }
    }
  } catch (error) {
    await close();
    signal.throwIfAborted();
    throw error;
  }
  function removeRewrites(tokens) {
    const obsolete = [];
    for (const token of tokens) {
      const copy = rewrites.get(token);
      if (!copy) continue;
      rewrites.delete(token);
      formLayerBases.delete(copy.doc);
      obsolete.push(copy.doc);
    }
    return obsolete;
  }
  async function adopt(next, size, undoable = false, priorSize = documentSize, { small = false, discard = [] } = {}) {
    if (signal.aborted) { await next.close().catch(() => {}); signal.throwIfAborted(); }
    const previous = doc;
    const token = undoable ? Symbol('PDF rewrite') : null;
    doc = next;
    documentSize = size;
    const obsolete = removeRewrites(discard);
    if (token) {
      rewrites.set(token, { doc: previous, size: priorSize, small });
      const snapshots = [...rewrites.values()];
      let retained = snapshots.reduce((sum, copy) => sum + copy.size, 0);
      let full = snapshots.filter((copy) => !copy.small).length;
      while (rewrites.size > 1 && (rewrites.size > editHistoryLimit || full > rewriteHistoryLimit || retained > editBytes)) {
        const [id, copy] = rewrites.entries().next().value;
        rewrites.delete(id);
        retained -= copy.size;
        if (!copy.small) full--;
        obsolete.push(copy.doc);
      }
    } else {
      obsolete.push(previous, ...[...rewrites.values()].map((copy) => copy.doc));
      rewrites.clear();
    }
    await Promise.allSettled(obsolete.map((copy) => {
      formLayerBases.delete(copy);
      return copy.close();
    }));
    return token;
  }
  async function withDocument(bytes, task, operationSignal = signal) {
    const { document: copy, layout } = await open({ kind: 'bytes', bytes }, undefined, operationSignal);
    try {
      operationSignal.throwIfAborted();
      return await task(copy, layout);
    } finally {
      if (copy !== doc) await copy.close().catch(() => {});
    }
  }
  async function withWorkingCopy(task, operationSignal = signal, mode = 'rewrite') {
    const bytes = await cancellable(doc.download({ mode }), operationSignal);
    const priorSize = bytes.byteLength;
    return withDocument(bytes, (copy) => task(copy, priorSize, bytes), operationSignal);
  }
  async function setStagedFormValue(entries, prepare, discard, operationSignal) {
    if (password || originalRevision || documentSize > formLayerWorkingCopyBytes || entries.length !== 1) return null;
    const [entry] = entries;
    if (entry.multiline || typeof entry.display !== 'string') return null;
    const useLayer = asciiFormHistoryText.test(entry.display);
    if (!useLayer && (!unicodeFormHistoryText.test(entry.display) || /[\p{C}\p{M}]/u.test(entry.display))) return null;
    const incumbent = doc;
    const findField = async (target, activeSignal) => {
      const { fields } = await cancellable(target.forms.list(), activeSignal);
      return fields.find((field) => fieldKey(field) === fieldKey(entry));
    };
    const field = await findField(incumbent, operationSignal);
    if (field?.kind !== 'text' || field.readOnly || field.password || field.comb || field.richText || !field.widgets.length) return null;
    const outputOptions = { mode: 'rewrite', snapshotByteLimit: formLayerWorkingCopyBytes };
    const artifactOptions = { snapshotByteLimit: formLayerArtifactBytes };
    const prior = await cancellable(incumbent.download(outputOptions), operationSignal);
    if (!prior.byteLength) return null;
    const priorSize = Math.max(documentSize, prior.byteLength);
    try {
      if (await prepare(prior, [entry.ref], operationSignal, formLayerWorkingCopyBytes) !== prior) return null;
    } catch (error) {
      if (error.name === 'SharedFormAppearanceError') return null;
      throw error;
    }
    const previousLayout = await cancellable(incumbent.pages.list(), operationSignal);
    const existingBase = useLayer && formLayerBases.get(incumbent);
    const previousArtifact = existingBase && await cancellable(incumbent.downloadLayer(artifactOptions), operationSignal);
    const base = useLayer && (previousArtifact?.byteLength ? existingBase :
      { key: 'form-layer-' + ++nextFormLayerBase, bytes: prior });
    const layerInput = (artifact) => ({ kind: 'layerBytes', baseKey: base.key, baseBytes: base.bytes.slice(),
      ...(artifact?.byteLength && { layer: { kind: 'artifact', bytes: artifact.slice() } }) });
    const stageSignal = AbortSignal.any([operationSignal, AbortSignal.timeout(15_000)]);
    stageSignal.throwIfAborted();
    const worker = new Worker(workerUrl, { type: 'module' });
    let stage;
    try { stage = createLocalPdfEngine(undefined, worker); }
    catch (error) { worker.terminate(); throw error; }
    let closing;
    const closeStage = () => closing ??= Promise.resolve(stage.destroy()).catch(() => {});
    const stopStage = () => {
      worker.terminate();
      void closeStage();
    };
    stageSignal.addEventListener('abort', stopStage, { once: true });
    let artifact, mutation, saved;
    try {
      const input = base ? layerInput(previousArtifact) : { kind: 'bytes', bytes: prior };
      const copy = await cancellable(stage.open(input), stageSignal);
      const writer = createFormValueWriter(stage, stageSignal);
      mutation = await writer.setValues(copy, entries);
      if (base) {
        artifact = await cancellable(copy.downloadLayer(artifactOptions), stageSignal);
        if (!artifact.byteLength) throw new Error('The PDF form history exceeds the layer size limit.');
      } else if (mutation.meta?.missingCharacters?.length) {
        throw new Error('The selected appearance could not display every character.');
      }
      // A CJK font subset may exceed the layer budget. Its complete rewrite has a separate bound.
      saved = await cancellable(copy.download(outputOptions), stageSignal);
      if (!saved.byteLength || await prepare(saved, [entry.ref], stageSignal, formLayerWorkingCopyBytes) !== saved) {
        throw new Error('The filled PDF form could not be verified for undo.');
      }
    } catch (error) {
      stageSignal.throwIfAborted();
      throw error;
    } finally {
      stageSignal.removeEventListener('abort', stopStage);
      if (!stageSignal.aborted) await closeStage();
    }

    stageSignal.throwIfAborted();
    const savedSize = saved.byteLength;
    const input = base ? layerInput(artifact) : { kind: 'bytes', bytes: saved };
    const { document: next, layout } = await open(input, previousLayout.pages.length, operationSignal);
    try {
      const result = await findField(next, operationSignal);
      const validWidgets = result?.widgets.map(({ ref }) => annotationKey(ref)).join(',') ===
        field.widgets.map(({ ref }) => annotationKey(ref)).join(',');
      if (doc !== incumbent || !result || fieldValue(result) !== entry.display || !validWidgets || !sameLayout(previousLayout, layout)) {
        throw new Error('The filled PDF form could not be reopened for undo.');
      }
      operationSignal.throwIfAborted();
      if (base) formLayerBases.set(next, base);
      const nextSize = base ? Math.max(base.bytes.byteLength, savedSize) : savedSize;
      const rewrite = await adopt(next, nextSize, true, priorSize, { discard });
      return { ...mutation, rewrite, layout };
    } finally {
      if (next !== doc) await next.close().catch(() => {});
    }
  }
  async function setFormValuesWithSnapshot(entries, prepare, discard, operationSignal = signal) {
    const incumbent = doc;
    const encrypted = incumbent.security.state.encryption.state === 'encrypted';
    if (documentSize > formWorkingCopyBytes) return encrypted ? null : setStagedFormValue(entries, prepare, discard, operationSignal);
    const options = { mode: 'rewrite', snapshotByteLimit: formWorkingCopyBytes };
    try {
      const prior = await cancellable(incumbent.download(options), operationSignal);
      if (!prior.byteLength || prior.byteLength > formWorkingCopyBytes) return null;
      const priorSize = Math.max(documentSize, prior.byteLength);
      const before = encrypted ? await cancellable(incumbent.pages.list(), operationSignal) : null;
      const prepared = encrypted ? prior : await prepare(prior, entries.map(({ ref }) => ref), operationSignal, formWorkingCopyBytes);
      if (prepared.byteLength > formWorkingCopyBytes) throw new Error('The prepared PDF form exceeds the working copy size limit.');
      return await withDocument(prepared, async (copy, layout) => {
        if (encrypted && (!sameEncryptedFormAccess(incumbent, copy) || !sameLayout(before, layout))) return null;
        const mutation = await setValues(copy, entries);
        const saved = await cancellable(copy.download(options), operationSignal);
        if (!saved.byteLength || saved.byteLength > formWorkingCopyBytes) {
          if (prepared !== prior) throw new Error('The filled PDF is too large to preserve its shared form appearances.');
          return null;
        }
        const nextSize = Math.max(prepared.byteLength, saved.byteLength);
        const small = Math.max(priorSize, nextSize) <= smallFormSnapshotBytes;
        const commit = async (next, verifiedLayout) => {
          operationSignal.throwIfAborted();
          const rewrite = await adopt(next, nextSize, true, priorSize, { small, discard });
          return { ...mutation, rewrite, layout: verifiedLayout };
        };
        if (!encrypted) return commit(copy, layout);
        // Reopen the exact bounded output before placing a protected copy into history.
        return withDocument(saved, (reopened, verifiedLayout) => {
          if (!sameEncryptedFormAccess(incumbent, reopened) || !sameLayout(before, verifiedLayout)) return null;
          return commit(reopened, verifiedLayout);
        }, operationSignal);
      }, operationSignal);
    } catch (error) {
      // A private protected snapshot is optional until it is adopted.
      if (!encrypted || doc !== incumbent) throw error;
      operationSignal.throwIfAborted();
      signal.throwIfAborted();
      return null;
    }
  }
  const fitText = createFreeTextSizer((job) => cancellable(job, signal));
  const initialDocument = doc;

  async function editFreeText(page, note, { prepareSharedAppearance, appearanceSource, discard } = {}, contents, makePatch) {
    const incumbent = doc;
    async function mutate(current, target, annotation) {
      return withFormFont(current, contents ?? '', async () => {
        const patch = await makePatch(current, target, annotation);
        return cancellable(current.page(target.ref).annotations.update(annotation.ref, patch), signal);
      });
    }
    // The staged note deliberately acquires a direct AP; match its visible record separately.
    const noteShape = ({ ref, appearanceBinding, ...value }) => JSON.stringify(value);
    const shape = noteShape(note);
    const matchingNotes = async (current, target) => {
      const { annotations } = await cancellable(current.page(target.ref).annotations.list(), signal);
      return annotations.filter((item) => samePage(item.ref.page, note.ref.page) && noteShape(item) === shape);
    };
    const findNote = async (current, target, reference) => {
      const owners = (await matchingNotes(current, target)).filter(({ ref }) => annotationKey(ref) === annotationKey(reference));
      if (owners.length !== 1) throw new SharedFreeTextAppearanceError();
      return owners[0];
    };
    async function mutateVerifiedNative({ snapshotProvesOwnership = false, workingCopyLimit } = {}) {
      const active = await findNote(incumbent, page, note.ref);
      const binding = active.appearanceBinding;
      if (doc !== incumbent) throw new SharedFreeTextAppearanceError();
      if (binding === 'direct' || binding === 'absent' || snapshotProvesOwnership && binding === undefined) {
        return mutate(incumbent, page, active);
      }
      throw new SharedFreeTextAppearanceError(binding === 'indirect' ? workingCopyLimit : undefined);
    }
    // Without a private working copy, a native edit must leave every other annotation's appearance intact.
    if (!prepareSharedAppearance || password || originalRevision) return mutateVerifiedNative();
    if (documentSize > freeTextWorkingCopyBytes) return mutateVerifiedNative({ workingCopyLimit: freeTextWorkingCopyBytes });

    const output = { mode: 'rewrite', snapshotByteLimit: freeTextWorkingCopyBytes };
    const original = originalDigest && doc === initialDocument && appearanceSource === file ?
      await readBlobBytes(file, null, signal).catch(() => null) : null;
    signal.throwIfAborted();
    const pristine = Boolean(original && sha256(new Uint8Array(original)).every((value, index) => value === originalDigest[index]));
    const prior = pristine ? new Uint8Array(original) : await cancellable(incumbent.download(output), signal);
    if (!prior.byteLength || prior.byteLength > freeTextWorkingCopyBytes) {
      return mutateVerifiedNative({ workingCopyLimit: freeTextWorkingCopyBytes });
    }
    const priorSize = Math.max(documentSize, prior.byteLength);
    const verifiedInline = note.ref.kind === 'baseIndex' && !pristine;
    let layoutBefore;
    let sourceRef = note.ref;
    if (verifiedInline) {
      const live = await matchingNotes(incumbent, page);
      if (live.length !== 1 || annotationKey(live[0].ref) !== annotationKey(note.ref)) throw new SharedFreeTextAppearanceError();
      layoutBefore = await cancellable(incumbent.pages.list(), signal);
      // A birth index belongs to one handle. Read the exact snapshot to obtain its current slot.
      sourceRef = await withDocument(prior.slice(), async (copy, layout) => {
        const target = layout.pages.find(({ ref }) => samePage(ref, page.ref));
        if (!target || !sameLayout(layoutBefore, layout)) throw new SharedFreeTextAppearanceError();
        const matches = await matchingNotes(copy, target);
        if (matches.length !== 1 || matches[0].appearanceBinding !== live[0].appearanceBinding) {
          throw new SharedFreeTextAppearanceError();
        }
        return matches[0].ref;
      });
    }
    const plan = await prepareSharedAppearance(prior, sourceRef, signal, freeTextWorkingCopyBytes, { pristine, verifiedInline });
    if (!plan) return mutateVerifiedNative({ snapshotProvesOwnership: true });

    const preparedSize = plan.bytes.byteLength;
    if (!preparedSize || doc !== incumbent) throw new SharedFreeTextAppearanceError();
    if (preparedSize > freeTextWorkingCopyBytes) throw new SharedFreeTextAppearanceError(freeTextWorkingCopyBytes);
    layoutBefore ??= await cancellable(incumbent.pages.list(), signal);
    await findNote(incumbent, page, note.ref);
    return withDocument(plan.bytes, async (copy, layout) => {
      const target = layout.pages.find(({ ref }) => samePage(ref, page.ref));
      if (!target || !sameLayout(layoutBefore, layout)) throw new SharedFreeTextAppearanceError();
      const active = await findNote(copy, target, plan.annotationRef ?? sourceRef);
      const mutation = await mutate(copy, target, active);
      const updated = mutation?.annotation;
      if (!updated || updated.subtype !== 'free-text' || !samePage(updated.ref.page, target.ref) ||
          annotationKey(updated.ref) !== annotationKey(active.ref) || mutation.meta?.missingCharacters?.length) {
        throw new SharedFreeTextAppearanceError();
      }
      const saved = await cancellable(copy.download(output), signal);
      if (!saved.byteLength || saved.byteLength > freeTextWorkingCopyBytes) throw new SharedFreeTextAppearanceError(freeTextWorkingCopyBytes);
      await plan.verifyOutput(saved, updated, target);
      if (doc !== incumbent || !sameLayout(layout, await cancellable(copy.pages.list(), signal))) {
        throw new SharedFreeTextAppearanceError();
      }
      const nextSize = Math.max(preparedSize, saved.byteLength);
      const small = Math.max(priorSize, nextSize) <= smallFormSnapshotBytes;
      const rewrite = await adopt(copy, nextSize, true, priorSize, { small, discard });
      const annotationIdentity = annotationKey(note.ref) !== annotationKey(updated.ref) ? { before: note.ref, after: updated.ref } : undefined;
      return { ...mutation, rewrite, layout, ...(annotationIdentity && { annotationIdentity }) };
    });
  }

  return {
    get document() { return doc; },
    originalRevision,
    close,
    async replace(bytes, { undoable = false, priorSize, expectedPages, operationSignal = signal, prepare } = {}) {
      operationSignal.throwIfAborted();
      const size = bytes.byteLength;
      const { document: next, layout } = await open({ kind: 'bytes', bytes }, expectedPages, operationSignal);
      let prepared;
      try {
        operationSignal.throwIfAborted();
        prepared = prepare ? await prepare(next, layout) : layout;
        operationSignal.throwIfAborted();
      } catch (error) {
        await next.close().catch(() => {});
        throw error;
      }
      return { rewrite: await adopt(next, size, undoable, priorSize), layout: prepared };
    },
    hasRewrite: (token) => rewrites.has(token),
    discardRewrites: (tokens) => Promise.allSettled(removeRewrites(tokens).map((copy) => copy.close())),
    swapRewrite(token) {
      signal.throwIfAborted();
      const copy = rewrites.get(token);
      if (!copy) throw new Error('This edit is no longer in the undo history.');
      rewrites.set(token, { ...copy, doc, size: documentSize });
      doc = copy.doc;
      documentSize = copy.size;
    },
    withWorkingCopy,
    setFormValuesWithSnapshot,
    withDocument,
    transform(mutate) {
      return withWorkingCopy(async (copy) => {
        const value = await mutate(copy);
        await adopt(copy, documentSize);
        return value;
      });
    },
    async addFreeText(page, rect, draft, automatic = false) {
      const contents = normalizePdfText(draft.contents);
      return withFormFont(doc, contents, async (cjkBytes) => {
        const box = await fitText(doc, page, rect, { ...draft, contents, automatic });
        const placement = { ...draft, color: draft.fontColor, contents, box };
        const result = await cancellable(doc.page(page.ref).annotations.create(placement), signal);
        return { ...result, freeTextPlacement: { page: page.ref, contents, cjkBytes } };
      });
    },
    changeFreeText(page, note, { contents, fontSize, fontColor, textAlign, family }, options) {
      contents = normalizePdfText(contents);
      return editFreeText(page, note, options, contents, async (current, target, active) => {
        const contentChanged = contents !== active.contents;
        const patch = { fontSize, fontColor, textAlign, fontFamily: family,
          ...(!active.strokeWidth && { color: fontColor }), ...(contentChanged && { contents }) };
        if (canFitFreeText(active)) {
          const richText = contentChanged ? undefined : active.richText;
          patch.box = await fitText(current, target, active.rect, { ...active, ...patch, contents, richText, annotation: active.ref });
        }
        return patch;
      });
    },
    resizeFreeText(page, note, rect, options) {
      return editFreeText(page, note, options, note.contents, async (current, target, active) => ({
        box: await fitText(current, target, rect, { ...active, annotation: active.ref }),
      }));
    },
    setFormValues: (entries, target = doc, options) => setValues(target, entries, options),
    resetFormValues: (entries, target = doc, options) => resetValues(target, entries, options),
    updateFormChoices(field, { patch, value, appearance }, target = doc) {
      const ops = [
        ...(patch ? [{ type: 'forms.update', field, patch }] : []),
        ...(value ? [{ type: 'forms.setValue', field, value }] : []),
      ];
      return withFormFont(target, appearance, () => target.apply({ ops }));
    },
    updateFormText(field, patch) {
      return withFormFont(doc, fieldValue(field), () => doc.forms.update(field.ref, patch));
    },
    createFormField(draft) {
      return withFormFont(doc, formAppearanceText(draft), () => doc.forms.create(draft));
    },
    updateFormButton(widget, patch) {
      return withFormFont(doc, patch.caption ?? '', () => doc.forms.updateWidget(widget, patch));
    },
    async styleFormWidgets(target, changes, operationSignal = signal) {
      const fields = new Set(changes.map(({ widget }) => widget.fieldInfo));
      const text = appearanceTextForFields(fields) + changes.map(({ widget }) => widget.caption ?? '').join('');
      const ops = changes.map(({ widget, patch }) => ({ type: 'forms.updateWidget', widget: widget.ref, patch }));
      const result = await withFormFont(target, text, () => cancellable(target.apply({ ops }), operationSignal));
      if (result?.meta?.missingCharacters?.length) throw new Error('The selected appearance could not display every character.');
      const snapshot = await cancellable(target.forms.list(), operationSignal);
      const widgets = new Map(snapshot.widgets.map((widget) => [annotationKey(widget.ref), widget]));
      const fieldsByKey = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
      const styled = new Set();
      for (const { widget, patch } of changes) {
        const key = annotationKey(widget.ref);
        const actual = widgets.get(key);
        const field = fieldsByKey.get(fieldKey(widget.fieldInfo));
        if (!actual || !field || !samePage(actual.page, widget.page) || !copyRectsEqual(actual.rect, widget.rect) ||
            (actual.rotation ?? 0) !== (widget.rotation ?? 0) ||
            !valueEquals(fieldValue(field), fieldValue(widget.fieldInfo)) || !valueEquals(field.defaultValue, widget.fieldInfo.defaultValue) ||
            Object.entries(patch).some(([name, value]) => !appearanceValuesEqual(actual[name], value))) {
          throw new Error('A form field did not match the reviewed appearance.');
        }
        styled.add(key);
      }
      return changedChoiceAppearances(snapshot.fields, styled);
    },
    async arrangeFormWidgets(target, changes) {
      const resized = new Set(changes.filter((entry) => entry.resized).map(({ widget }) => annotationKey(widget.ref)));
      const fields = new Set(changes.filter((entry) => entry.resized).map(({ widget }) => widget.fieldInfo));
      const text = appearanceTextForFields(fields);
      const ops = changes.map(({ widget, rect }) => ({ type: 'forms.updateWidget', widget: widget.ref, patch: { rect } }));
      await withFormFont(target, text, () => target.apply({ ops }));
      const snapshot = await cancellable(target.forms.list(), signal);
      const byWidget = new Map(snapshot.widgets.map((widget) => [annotationKey(widget.ref), widget]));
      for (const { widget, rect } of changes) {
        const current = byWidget.get(annotationKey(widget.ref));
        if (!current || !samePage(current.page, widget.page) || !copyRectsEqual(current.rect, rect) ||
            (current.rotation ?? 0) !== (widget.rotation ?? 0)) {
          throw new Error('A form field did not match its reviewed box.');
        }
      }
      return changedChoiceAppearances(snapshot.fields, resized);
    },
    async copyFormField(target, { field, groups, link, values, draft }) {
      const fieldRef = field.ref;
      const radio = field.kind === 'radio';
      const newToggle = !link && isFormToggle(field);
      const placements = groups.flatMap((group) => group.move.map((move) => ({ group, move })));
      const offsets = groups.map(({ move: [first] }) =>
        ({ x: first.rect.x - first.widget.rect.x, y: first.rect.y - first.widget.rect.y }));
      const ops = link ? [
        ...(radio && !field.radiosInUnison ? [{ type: 'forms.update', field: fieldRef, patch: { radiosInUnison: true } }] : []),
        ...placements.map(({ group, move }) => ({ type: 'forms.addWidget', field: fieldRef, placement: linkedPlacement(group, move) })),
      ] : newToggle ? toggleCopyDrafts(field, groups, (await cancellable(target.forms.list(), signal)).fields)
        .map((entry) => ({ type: 'forms.create', draft: entry })) :
        groups.map((group, index) => ({ type: 'forms.copy', fields: [fieldRef],
        widgets: group.move.map(({ widget }) => widget.ref), page: group.page.ref, offset: offsets[index], values }));
      const text = link || values ? fieldAppearanceText(field, draft ?? fieldValue(field)) : '';
      return withFormFont(target, text, async () => {
        const first = await cancellable(target.apply({ ops }), signal);
        const items = first.items.filter(({ type }) => type === (link ? 'forms.addWidget' : newToggle ? 'forms.create' : 'forms.copy'));
        if (items.length !== (link ? placements.length : groups.length)) throw new Error('Some placements were not added.');
        const changes = items.flatMap((item, index) => {
          const group = link ? placements[index].group : groups[index];
          if (link || newToggle) return (link ? [placements[index].move] : group.move).map((move) => {
            const created = item.widgets.find(({ page, rect }) => samePage(page, group.page.ref) && copyRectsEqual(rect, move.rect));
            if (!created) throw new Error('The new placement could not be located on its page.');
            return { ...move, created, ref: created.ref, group };
          });
          if (item.dropped.length || item.fields.length !== 1 || item.widgets.length !== group.move.length) {
            throw new Error('The PDF engine could not copy the whole field.');
          }
          return matchCopiedWidgets(item, group, offsets[index]).map((change) => ({ ...change, group }));
        });
        const fixes = changes.flatMap(({ ref, rect, box, rotation, widget, created, group }) => {
          const patch = {};
          if ((created.rotation ?? 0) !== rotation) Object.assign(patch, { box, rotation });
          else if (!copyRectsEqual(created.rect, rect)) patch.rect = rect;
          if (!link && !newToggle && group.scale !== 1) Object.assign(patch, copyWidgetStyle(widget, group.scale));
          for (const flag of ['print', 'noRotate', 'noZoom']) if (widget[flag] !== created[flag]) patch[flag] = widget[flag];
          return Object.keys(patch).length ? [{ type: 'forms.updateWidget', widget: ref, patch }] : [];
        });
        if (fixes.length) await cancellable(target.apply({ ops: fixes }), signal);
        const fields = link ? [items.at(-1).field] : newToggle ? items.map((item) => item.field) : items.flatMap((item) => item.fields);
        if (!link && !newToggle && values && draft !== undefined) await setValues(target, fields.map((copy) => formValueDraft(copy, draft)));
        const snapshot = await cancellable(target.forms.list(), signal);
        const byWidget = new Map(snapshot.widgets.map((widget) => [annotationKey(widget.ref), widget]));
        for (const change of changes) {
          const current = byWidget.get(annotationKey(change.ref));
          if (!current || !samePage(current.page, change.group.page.ref) || !copyRectsEqual(current.rect, change.rect) ||
              (current.rotation ?? 0) !== change.rotation) throw new Error('A copied field did not match the reviewed placement.');
        }
        const newFieldKeys = new Set(fields.map((entry) => encodeFieldRefKey(entry.ref)));
        const copied = snapshot.fields.filter((entry) => newFieldKeys.has(encodeFieldRefKey(entry.ref)));
        if (copied.length !== fields.length) throw new Error('The copied fields could not be verified.');
        let copiedWidgetRefs;
        if (newToggle && radio && values && !field.radiosInUnison) {
          copiedWidgetRefs = changes.map(({ widget, ref }) => ({ source: widget.ref, target: ref }));
          if (new Set(copiedWidgetRefs.map(({ target }) => annotationKey(target))).size !== changes.length) {
            throw new Error('The copied radio placements could not be uniquely identified.');
          }
        }
        const merged = link && field.ref.kind === 'objectNumber' &&
          field.widgets.find(({ ref }) => ref.objectNumber === field.ref.objectNumber);
        let splitWidget;
        if (merged) {
          const added = new Set(changes.map(({ ref }) => annotationKey(ref)));
          const retained = copied[0].widgets.filter(({ ref }) => !added.has(annotationKey(ref)));
          if (retained.length !== 1 || !samePage(retained[0].page, merged.page)) {
            throw new Error('The original form placement could not be identified after linking.');
          }
          splitWidget = { fieldNumber: field.ref.objectNumber, widgetNumber: retained[0].ref.objectNumber };
        }
        return { first: changes[0].ref, fields: copied, splitWidget, copiedWidgetRefs };
      });
    },
    createFormFields(drafts) {
      return withFormFont(doc, drafts.map(formAppearanceText).join(''),
        () => doc.apply({ ops: drafts.map((draft) => ({ type: 'forms.create', draft })) }));
    },
  };
}

export const pageKey = (ref) => ref?.kind === 'objectNumber' ? String(ref.objectNumber) : JSON.stringify(ref);
export const samePage = (a, b) => Boolean(a && b && pageRefsEqual(a, b));

export function fitRenderScale(page, width, pixelRatio = 1) {
  const turned = page.rotation % 180 !== 0;
  const displayWidth = turned ? page.size.height : page.size.width;
  const small = Math.max(.08, width / Math.max(1, displayWidth));
  return Math.min(small * Math.min(pixelRatio, 1.8), Math.sqrt(8_000_000 / (page.size.width * page.size.height)), 4);
}

export const uprightRotation = (rotation) => (360 - rotation) % 360;

export function formPlacement(page, pixels, transform, appearance) {
  return { page: page.ref, box: uprightBox(pixels, transform, page.rotation), rotation: uprightRotation(page.rotation), ...appearance };
}
