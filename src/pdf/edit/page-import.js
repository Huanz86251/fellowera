import { EngineErrorCode } from '@embedpdf/engine-core';
import { degrees, PDFDocument } from 'pdf-lib';
import { normalizeDigits } from '../../shared/locale-number.js';
import { sourceBookmarkOperations } from '../bookmarks.js';
import { protectedLayerCopyByteLimit, protectedLayerCopyError } from '../protected-copy-layers.js';
import { runPageTagJob, withProtectedLayerCopy } from '../tagged-pages-client.js';
import { formCalculationNames, formCalculationRule } from './form-calculations.js';
import { cancellable, editBytes, startEditor } from './session.js';
import { pageImportFileLimit } from './page-source-preview.js';

export const pageImportBatchLimit = editBytes;

export function pageInsertPosition(pages, slot) {
  if (!Number.isInteger(slot) || slot < 1 || slot > pages.length + 1) return null;
  return slot === pages.length + 1 ? 'end' : { before: pages[slot - 1].ref };
}

function unverifiedSourcePageCount() {
  return new DOMException('The source page count changed. Reopen its preview and try again.', 'PageInsertionSourceError');
}

export async function copySelectedPagesWithRelations(editor, selected, slot, signal) {
  const repairCalculations = editor.document.security.allows('doc.forms.script');
  const prior = await cancellable(editor.document.download({ mode: 'rewrite' }), signal);
  if (prior.byteLength > editBytes) throw Object.assign(new Error('The working PDF exceeds 128 MiB.'), { code: 'pdf-working-size' });
  const source = new Blob([prior], { type: 'application/pdf' });
  const priorSize = source.size;
  const prepared = await editor.withDocument(prior, async (copy) => {
    const { pages } = await cancellable(copy.pages.list(), signal);
    const position = pageInsertPosition(pages, slot);
    if (!position || selected.some(({ index, ref }) => pages[index]?.ref.objectNumber !== ref.objectNumber)) {
      throw new Error('The selected pages or their placement could not be verified.');
    }
    const { layout, insertedPages } = await cancellable(copy.pages.copy(selected.map(({ index }) => pages[index].ref), position), signal);
    const indices = selected.map((_, index) => slot - 1 + index);
    if (insertedPages.length !== indices.length || indices.some((index, offset) =>
      layout.pages[index]?.ref.objectNumber !== insertedPages[offset].objectNumber)) {
      throw new Error('The copied page references could not be verified.');
    }
    const mapping = selected.map(({ index }, offset) => ({ from: index + 1, to: indices[offset] }));
    const bytes = await cancellable(copy.download({ mode: 'rewrite' }), signal);
    if (bytes.byteLength > editBytes) throw new Error('The copied PDF exceeds 128 MiB. Select fewer pages and try again.');
    const repaired = await runPageTagJob('copy-within-document', { bytes, source, mapping, repairCalculations }, signal);
    return { ...repaired, indices, expectedPages: layout.pages.length };
  }, signal);
  const result = await editor.replace(prepared.bytes, { undoable: true, priorSize, expectedPages: prepared.expectedPages });
  return { ...result, insertedPages: prepared.indices.map((index) => result.layout.pages[index].ref) };
}

export async function copyProtectedSelectedPages(editor, current, selected, slot, password, signal) {
  if (!current.security.allows('doc.pages.assemble')) throw new DOMException('The PDF does not permit page assembly.', 'NotAllowedError');
  const { pages } = await cancellable(current.pages.list(), signal);
  const position = pageInsertPosition(pages, slot);
  const order = (layout) => layout.map(({ ref }) => ref.kind === 'objectNumber' ? ref.objectNumber : null);
  const pageOrder = order(pages);
  if (!position || !selected.length || pageOrder.includes(null) || selected.some(({ index, ref }) =>
    ref.kind !== 'objectNumber' || pageOrder[index] !== ref.objectNumber)) throw protectedLayerCopyError();
  const options = { mode: 'rewrite', snapshotByteLimit: protectedLayerCopyByteLimit };
  const snapshot = await cancellable(current.download(options), signal).catch((error) => {
    signal.throwIfAborted();
    if (error.name === 'AbortError') throw error;
    throw protectedLayerCopyError();
  });
  if (!snapshot.byteLength || snapshot.byteLength > protectedLayerCopyByteLimit) throw protectedLayerCopyError();
  const source = new Blob([snapshot], { type: 'application/pdf' });
  const input = { source, password, pageOrder, selected: selected.map(({ index }) => index) };
  const index = slot - 1;
  const prepared = await withProtectedLayerCopy(signal, input, (repair) => repair ? editor.withDocument(snapshot, async (candidate, layout) => {
    if (!candidate.security.allows('doc.pages.assemble') || order(layout.pages).some((number, index) => number !== pageOrder[index]) ||
      layout.pages.length !== pageOrder.length) throw protectedLayerCopyError();
    const result = await cancellable(candidate.pages.copy([layout.pages[selected[0].index].ref], position), signal);
    const [copy] = result.insertedPages;
    if (result.insertedPages.length !== 1 || copy.kind !== 'objectNumber' || result.layout.pages[index]?.ref.objectNumber !== copy.objectNumber) {
      throw protectedLayerCopyError();
    }
    const bytes = await cancellable(candidate.download(options), signal);
    return repair({ bytes, index, copied: copy.objectNumber });
  }, signal) : null);
  if (editor.document !== current) throw protectedLayerCopyError();
  if (!prepared) return cancellable(current.pages.copy(selected.map(({ ref }) => ref), position), signal);
  const result = await editor.replace(prepared.bytes, { undoable: true, priorSize: source.size, expectedPages: pageOrder.length + 1, operationSignal: signal,
    prepare(copy, layout) {
      if (!copy.security.allows('doc.pages.assemble') || order(layout.pages).some((number, index) => number !== prepared.order[index])) {
        throw protectedLayerCopyError();
      }
      return layout;
    } });
  return { ...result, insertedPages: [result.layout.pages[index].ref] };
}

async function selectedPdf({ file, total, numbers, encrypted }, signal) {
  if (!encrypted && numbers.length === total && numbers.every((number, index) => number === index + 1)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    return bytes;
  }
  const editor = await startEditor(file, { signal });
  try {
    const { pages } = await cancellable(editor.document.pages.list(), signal);
    if (pages.length !== total) throw unverifiedSourcePageCount();
    return await cancellable(editor.document.pages.extract(numbers.map((number) => pages[number - 1].ref)), signal);
  } finally { await editor.close(); }
}

function reviewImportSources(sources) {
  if (!sources.length || sources.some(({ file, total, numbers, extractAllowed, photo, worksheet }) =>
    !file?.size || file.size > (photo || worksheet ? pageImportBatchLimit : pageImportFileLimit) || !extractAllowed || !numbers.length ||
    numbers.some((number) => !Number.isInteger(number) || number < 1 || number > total) || new Set(numbers).size !== numbers.length) ||
    sources.reduce((bytes, { file }) => bytes + file.size, 0) > pageImportBatchLimit) throw new Error('Review the selected source PDFs and page ranges.');
}

const generatedSource = (source) => Boolean(source.photo || source.worksheet);

export function assemblySourceOrdinals(sources, useSourceIds = false) {
  const ordinal = (source, index) => useSourceIds ? source.id : index + 1;
  const counts = new Map();
  for (const { file } of sources) counts.set(file.name, (counts.get(file.name) ?? 0) + 1);
  const names = new Set([...counts.keys()].map(normalizeDigits));
  const prefixCollision = sources.some((source, index) => counts.get(source.file.name) > 1 &&
    names.has(`${ordinal(source, index)} · ${normalizeDigits(source.file.name)}`));
  return new Map(sources.flatMap((source, index) => prefixCollision || counts.get(source.file.name) > 1 ?
    [[source.id, ordinal(source, index)]] : []));
}

export function assemblySourceLabel(name, ordinal, formatNumber) {
  return ordinal ? formatNumber(ordinal) + ' · ' + name : name;
}

export function assemblyBatchSize(value = '1') {
  const text = normalizeDigits(String(value)).trim(), size = Number(text);
  return /^\d+$/u.test(text) && Number.isSafeInteger(size) && size > 0 ? size : null;
}

export function assemblyPageOrder(sources, alternate = false) {
  const byId = new Map(sources.map((row) => [row.id, row]));
  const result = { order: [], trailing: [], unplaced: null, invalidSize: null, needsPdfs: false };
  const before = new Map();
  const stacks = [];
  for (const row of sources) {
    const generated = generatedSource(row);
    if (generated && row.placement) {
      const { source, page } = row.placement;
      const target = byId.get(source);
      const number = assemblyBatchSize(page ?? '');
      if (number === null || !target || generatedSource(target) || !target.numbers.includes(number)) {
        return { ...result, unplaced: row };
      }
      const key = `${source}:${number}`;
      const waiting = before.get(key) ?? [];
      waiting.push(row);
      before.set(key, waiting);
      continue;
    }
    const take = !alternate || generated ? row.numbers.length : assemblyBatchSize(row.pagesPerTurn);
    if (take === null) return { ...result, invalidSize: row };
    stacks.push({ row, take, reverse: alternate && !generated && row.reversePages, generated, next: 0 });
  }
  if (alternate) {
    const native = stacks.filter(({ generated }) => !generated);
    if (native.length < 2) return { ...result, needsPdfs: true };
    const sharedTurns = native.reduce((turns, { row, take }) => Math.min(turns, Math.ceil(row.numbers.length / take)), Infinity);
    result.trailing = native.flatMap(({ row, take }) => {
      const pages = row.numbers.length - sharedTurns * take;
      return pages > 0 ? [{ row, pages }] : [];
    });
  }
  for (let active = stacks; active.length;) {
    const remaining = [];
    for (const stack of active) {
      const { row: { id, numbers }, take, reverse } = stack;
      const end = Math.min(numbers.length, stack.next + take);
      for (; stack.next < end; stack.next++) {
        const page = numbers[reverse ? numbers.length - stack.next - 1 : stack.next];
        for (const source of before.get(`${id}:${page}`) ?? []) {
          for (const part of source.numbers) result.order.push({ id: source.id, page: part });
        }
        result.order.push({ id, page });
      }
      if (stack.next < numbers.length) remaining.push(stack);
    }
    active = remaining;
  }
  return result;
}

export async function insertBlankPage(doc, size, position, signal) {
  signal.throwIfAborted();
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([size.width, size.height]);
  // Native insertBlank leaves CropBox unset, inheriting an unrelated crop from the parent.
  page.setCropBox(0, 0, size.width, size.height);
  page.setRotation(degrees(0));
  const bytes = await pdf.save();
  signal.throwIfAborted();
  return cancellable(doc.pages.insert(bytes, position), signal);
}

export async function insertSelectedPages(doc, sources, position, signal, progress) {
  reviewImportSources(sources);
  const { withPageInsertion } = await import('./page-reorder-inheritance-client.js');
  return withPageInsertion(signal, (prepare) => applySelectedPages(doc, sources, position, signal, progress, prepare));
}

async function applySelectedPages(doc, sources, position, signal, progress, prepare) {
  const prepared = [];
  let preparedSize = 0;
  function checkSize(bytes) {
    if (preparedSize + bytes.byteLength > pageImportBatchLimit) throw new Error('The prepared files exceed 128 MiB. Choose fewer source pages.');
  }
  progress?.({ phase: 'sources', done: 0, total: sources.length });
  for (const source of sources) {
    signal.throwIfAborted();
    try {
      const selected = await selectedPdf(source, signal);
      checkSize(selected);
      const bytes = prepare ? await prepare(selected) : selected;
      signal.throwIfAborted();
      checkSize(bytes);
      preparedSize += bytes.byteLength;
      prepared.push({ bytes, numbers: source.numbers, bookmarks: source.bookmarks ?? [] });
      progress?.({ phase: 'sources', done: prepared.length, total: sources.length });
    } catch (error) {
      signal.throwIfAborted();
      if (error.name === 'PageInsertionSourceError') throw error;
      throw new Error(source.file.name + ': ' + error.message, { cause: error });
    }
  }
  progress?.({ phase: 'pages' });
  const reserved = prepared.reduce((total, { bookmarks, numbers }) => total + bookmarks.length + numbers.length, 0);
  const allocated = [];
  // Empty each reservation before requesting the next block to keep the engine's number pool bounded.
  for (let remaining = reserved; remaining > 0;) {
    const count = Math.min(remaining, 4096);
    await cancellable(doc.objectNumbers.reserve(count), signal);
    for (let index = 0; index < count; index++) allocated.push(doc.objectNumbers.take());
    remaining -= count;
  }
  let used = 0;
  const takeObjectNumber = () => allocated[used++];
  const ops = prepared.flatMap(({ bytes, numbers, bookmarks }) => {
    // The native editor checks the allocated page numbers against the source count before it inserts.
    const objectNumbers = numbers.map(takeObjectNumber);
    const insert = { type: 'pages.insert', source: bytes, position, objectNumbers };
    if (!bookmarks.length) return [insert];
    const pages = new Map(numbers.map((number, index) => [number, objectNumbers[index]]));
    return [insert, ...sourceBookmarkOperations(bookmarks, pages, takeObjectNumber)];
  });
  const result = await cancellable(doc.apply({ ops }), signal).catch((error) => {
    if (error.code === EngineErrorCode.InvalidArg && error.details?.field === 'objectNumbers') throw unverifiedSourcePageCount();
    throw error;
  });
  const inserted = result.items.filter((item) => item.type === 'pages.insert');
  return { ...result, layout: inserted.at(-1).layout, insertedPages: inserted.flatMap((item) => item.insertedPages) };
}

function hasCalculationInput(fields) {
  const names = new Set(fields.map(({ name }) => name));
  const resolve = formCalculationNames(fields);
  return (input) => names.has(input) || resolve(input).length > 0;
}

export async function unboundPageInsertionCalculations(document, signal) {
  const { formKind, fields } = await cancellable(document.forms.list(), signal);
  if (formKind !== 'acroform' || !fields.some(({ actions }) => actions?.calculate)) return [];
  const hasInput = hasCalculationInput(fields);
  const unbound = new Set();
  for (const field of fields) {
    for (const input of formCalculationRule(field)?.sources ?? []) {
      if (!input.includes('.') && !hasInput(input)) unbound.add(input);
    }
  }
  return [...unbound];
}

export async function insertSelectedPagesWithTags(editor, sources, slot, signal, progress, {
  links = [], formResets = [], layers = [], calculations = [], unboundInputs = [],
} = {}) {
  const calculated = new Set(editor.document.security.allows('doc.forms.script') ? calculations : []);
  const prepared = await editor.withWorkingCopy(async (copy, priorSize, snapshot) => {
    const layerReceiver = layers.length ? snapshot : undefined;
    if (layerReceiver && priorSize > editBytes) throw Object.assign(new Error('The working PDF exceeds 128 MiB.'), { code: 'pdf-working-size' });
    const { pages } = await cancellable(copy.pages.list(), signal);
    const position = pageInsertPosition(pages, slot);
    if (!position) throw new Error('The insertion position has changed.');
    const result = await insertSelectedPages(copy, sources, position, signal, progress);
    if (unboundInputs.length) {
      const { fields } = await cancellable(copy.forms.list(), signal);
      if (unboundInputs.some(hasCalculationInput(fields))) {
        throw new DOMException('An inserted field would change an existing PDF form calculation.', 'CopiedFormCalculationError');
      }
    }
    const locations = new Map(result.layout.pages.map((page) => [page.ref.objectNumber, page.index]));
    const indices = result.insertedPages.map((ref) => locations.get(ref.objectNumber));
    let offset = 0;
    const linked = new Set(links), resetActions = new Set(formResets), layered = new Set(layers);
    const taggedSources = sources.map(({ file, numbers, keepTags }, index) => ({ file, keepTags, keepLinks: linked.has(index),
      keepResetActions: resetActions.has(index), keepLayers: layered.has(index), keepCalculations: calculated.has(index),
      mapping: numbers.map((from) => ({ from, to: indices[offset++] })),
    }));
    const bytes = await cancellable(copy.download({ mode: 'rewrite' }), signal);
    const verifyRelations = links.length || formResets.length || layers.length || calculated.size || unboundInputs.length;
    if (verifyRelations && bytes.byteLength > editBytes) throw new Error('The inserted PDF exceeds 128 MiB. Select fewer pages and try again.');
    progress?.({ phase: 'tags' });
    const fixed = await runPageTagJob('transfer', { bytes, sources: taggedSources, layerReceiver }, signal);
    if (verifyRelations && fixed.bytes.byteLength > editBytes) throw new Error('The inserted PDF exceeds 128 MiB. Select fewer pages and try again.');
    return { ...fixed, indices, priorSize, expectedPages: result.layout.pages.length };
  }, signal);
  const result = await editor.replace(prepared.bytes, { undoable: true, priorSize: prepared.priorSize, expectedPages: prepared.expectedPages });
  return { ...result, insertedPages: prepared.indices.map((index) => result.layout.pages[index].ref), taggedPages: prepared.taggedPages };
}

export async function combineSelectedPages(sources, options, signal, progress) {
  reviewImportSources(sources);
  if (sources.length < 2 || sources.some(({ encrypted }) => encrypted) || !['keep', 'group', 'files', 'none'].includes(options.bookmarkMode)) {
    throw new Error('Choose pages from at least two eligible files.');
  }
  const { order, unplaced, invalidSize, needsPdfs } = assemblyPageOrder(sources, options.alternate);
  if (unplaced) throw new Error(`${unplaced.file.name}: Choose an included destination page.`);
  if (invalidSize) throw new Error(`${invalidSize.file.name}: Enter a positive page count for each turn.`);
  if (needsPdfs) throw new Error('Select pages from at least two PDFs to alternate them.');
  progress({ phase: 'pages' });
  const seed = await PDFDocument.create({ updateMetadata: false });
  seed.addPage();
  const editor = await startEditor(new Blob([await seed.save()], { type: 'application/pdf' }), { signal });
  let bytes, taggedSources;
  try {
    const doc = editor.document;
    const { pages: placeholder } = await cancellable(doc.pages.list(), signal);
    // The empty seed above has no inherited defaults that can affect the new pages.
    const result = await applySelectedPages(doc, sources.map((source) => ({ ...source, bookmarks: [] })), 'end', signal, progress);
    await cancellable(doc.pages.delete([placeholder[0].ref]), signal);
    let from = 0;
    const inserted = new Map(sources.map(({ id, numbers }) => [id,
      new Map(numbers.map((page) => [page, result.insertedPages[from++]]))]));
    const desired = order.map(({ id, page }) => inserted.get(id)?.get(page));
    if (desired.length !== result.insertedPages.length || desired.some((ref) => !ref)) throw new Error('The selected page references could not be verified.');
    if (desired.some((ref, index) => ref.objectNumber !== result.insertedPages[index].objectNumber)) {
      await cancellable(doc.pages.reorder(desired, 'end'), signal);
    }
    const { pages } = await cancellable(doc.pages.list(), signal);
    if (pages.length !== desired.length || pages.some(({ ref }, index) => ref.objectNumber !== desired[index].objectNumber)) {
      throw new Error('The assembled page order could not be verified.');
    }
    const indices = new Map(desired.map((ref, index) => [ref.objectNumber, index]));
    taggedSources = sources.map(({ id, file, numbers, keepTags }) => ({
      file, keepTags,
      mapping: numbers.map((from) => ({ from, to: indices.get(inserted.get(id).get(from).objectNumber) })).sort((a, b) => a.to - b.to),
    })).sort((a, b) => a.mapping[0].to - b.mapping[0].to);
    bytes = await cancellable(doc.download({ mode: 'rewrite' }), signal);
    if (bytes.byteLength > editBytes) throw new Error('The combined PDF would exceed 128 MiB. Choose fewer pages.');
  } finally { await editor.close(); }
  progress({ phase: 'details' });
  const combined = await runPageTagJob('assemble', { bytes, sources: taggedSources, options }, signal);
  if (combined.bytes.byteLength > editBytes) throw new Error('The combined PDF would exceed 128 MiB. Choose fewer pages.');
  const { bytes: output, ...details } = combined;
  const names = new Map(sources.map(({ id, file, photo, worksheet, sourceOrdinal }) => [id, { name: file.name, photo,
    ...(sourceOrdinal && { sourceOrdinal }),
    worksheet: worksheet && { sheet: worksheet.sheet, range: worksheet.range } }]));
  return { ...details, pages: order.length, origins: order.map(({ id, page }) => ({ ...names.get(id), page })),
    blob: new Blob([output], { type: 'application/pdf' }) };
}

export async function replaceSelectedPages(editor, sources, targets, signal) {
  reviewImportSources(sources);
  if (sources.some(({ encrypted }) => encrypted)) throw new Error('Choose unencrypted replacement sources.');
  const prepared = await editor.withWorkingCopy(async (copy, priorSize) => {
    const { pages } = await cancellable(copy.pages.list(), signal);
    const bytes = await cancellable(copy.download({ mode: 'rewrite' }), signal);
    const donors = sources.map(({ file, numbers, total, keepTags }) => ({ file, numbers, total, keepTags }));
    const result = await runPageTagJob('replace', { bytes, sources: donors, targets }, signal);
    if (result.bytes.byteLength > editBytes) throw new Error('The updated PDF would exceed 128 MiB. Use smaller source files.');
    return { ...result, priorSize, expectedPages: pages.length };
  }, signal);
  const result = await editor.replace(prepared.bytes, { undoable: true, priorSize: prepared.priorSize, expectedPages: prepared.expectedPages,
    operationSignal: signal });
  return { ...result, replacedPages: targets.map((index) => result.layout.pages[index].ref), taggedPages: prepared.taggedPages };
}
