import { annotationKey, buildCommentThreads } from '@embedpdf/engine-core/public';
import { PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { annotationAppearance, annotationFlags, annotationInventory, annotationPrintFlag, appearanceViewFlags,
  assertAnnotationOrder, isPrintOnlyAnnotation, pageFingerprint, paintAnnotation, placementForAppearance } from './annotation-appearance.js';
import { appendPageObjects } from './page-objects.js';
import { defaultLayerVisibility } from './layer-state.js';
import { decodePdfTextString, pdfHexString, prunePdfObjects, removePageAnnotations } from './pdf-object-graph.js';
import { rebuildReviewAppearance, materializeReviewAppearance } from './review-appearance.js';
import { appendReviewSummary, prepareReviewSummary } from './review-summary.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const marks = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'FreeText', 'Ink', 'Stamp', 'Square',
  'Circle', 'Line', 'Polygon', 'PolyLine']);
const commentKind = new Set([...marks, 'Text']);
const ignored = new Set(['Widget', 'Link', 'Popup']);
const kindOf = (dict) => dict.lookup(name('Subtype'))?.decodeText?.() ?? '';
const decodedName = (value) => value instanceof PDFName ? value.decodeText().toLowerCase() : '';

function timestamp(dict, key) {
  const value = dict.lookup(name(key));
  const date = value instanceof PDFHexString ? pdfHexString(value.asString()) : value;
  try { return date?.decodeDate?.().toISOString() ?? null; }
  catch { return null; }
}

function annotationNode(entry, utf8) {
  const plain = (value) => decodePdfTextString(value, utf8) ?? '';
  const { dict, ref, page } = entry;
  const kind = kindOf(dict);
  const pageRef = { kind: 'objectNumber', objectNumber: page.ref.objectNumber };
  return { entry, kind, ref: { kind: 'objectNumber', page: pageRef, objectNumber: ref.objectNumber }, page: pageRef,
    subtype: kind === 'FreeText' ? 'free-text' : kind.toLowerCase(), contents: plain(dict.lookup(name('Contents'))),
    subject: plain(dict.lookup(name('Subj'))), author: plain(dict.lookup(name('T'))) || null,
    state: decodedName(dict.lookup(name('State'))) || plain(dict.lookup(name('State'))).toLowerCase() || null,
    stateModel: decodedName(dict.lookup(name('StateModel'))) || plain(dict.lookup(name('StateModel'))).toLowerCase() || null,
    createdAt: timestamp(dict, 'CreationDate'), modifiedAt: timestamp(dict, 'M'), reply: undefined };
}

function placement(entry, tags, kind) {
  const { dict, rectangle, hidden } = entry;
  const tag = tags.get(dict);
  const parent = dict.lookup(name('StructParent'));
  if (parent || tags.has(dict)) {
    if (!(parent instanceof PDFNumber) || !tag || hidden) return { reason: 'structure' };
  }
  if (dict.has(name('A')) || dict.has(name('AA'))) return { reason: 'action' };
  if (hidden) return isPrintOnlyAnnotation(dict) ? { reason: 'print-only' } : {};
  if (!rectangle || rectangle[2] <= rectangle[0] || rectangle[3] <= rectangle[1] || annotationFlags(dict) & appearanceViewFlags) {
    return { reason: 'placement' };
  }
  const appearance = annotationAppearance(dict);
  const matrix = placementForAppearance(appearance, rectangle);
  const recipe = matrix ? null : rebuildReviewAppearance(dict, kind);
  if (!matrix && !recipe) return { reason: 'appearance' };
  return { ...entry, appearance, matrix, recipe, tag, parent };
}

function summaryData(thread, states) {
  const root = thread.root;
  const messages = [];
  for (const item of [root, ...thread.groupedParts, ...thread.replies, ...states]) {
    const contents = item.contents.trim();
    const visualText = item.kind === 'FreeText' && !item.reply && !thread.replies.length && !states.length;
    if ((!contents && !item.state) || !item.layerVisible || visualText) continue;
    messages.push({ text: contents, author: item.author, state: item.state,
      reply: item.reply?.type === 'reply', date: (item.createdAt ?? item.modifiedAt)?.slice(0, 10) });
  }
  return { page: root.entry.page, number: root.entry.number, kind: root.kind, messages };
}

function reviewInventory(pdf) {
  const acro = pdf.catalog.lookup(name('AcroForm'));
  if (acro instanceof PDFDict && acro.has(name('XFA'))) return { status: 'xfa' };
  const inventory = annotationInventory(pdf, (dict) => !ignored.has(kindOf(dict)));
  if (inventory.tracked.size > 30_000) return { status: 'too-large' };
  const nodes = new Map();
  const utf8 = pdfVersion(pdf) >= 2;
  let visibility;
  const visibleLayer = (dict) => {
    const layer = dict.get(name('OC'));
    if (!layer) return true;
    try {
      visibility ??= defaultLayerVisibility(pdf);
      return visibility(layer);
    } catch { return false; }
  };
  for (const entry of inventory.tracked.values()) {
    if (entry?.ref instanceof PDFRef) nodes.set(entry.dict, { ...annotationNode(entry, utf8), layerVisible: visibleLayer(entry.dict) });
  }
  const byKey = new Map([...nodes.values()].map((node) => [annotationKey(node.ref), node]));
  for (const node of nodes.values()) {
    const parent = nodes.get(node.entry.dict.lookup(name('IRT')));
    if (parent) node.reply = { to: parent.ref, type: node.entry.dict.lookup(name('RT')) === name('Group') ? 'group' : 'reply' };
  }
  const threads = buildCommentThreads([...nodes.values()]);
  const candidates = [];
  const summaries = [];
  for (const thread of threads) {
    const { root } = thread;
    const states = thread.review.statusRefs.map((ref) => byKey.get(annotationKey(ref))).filter(Boolean);
    const summary = summaryData(thread, states);
    const id = root.entry.ref.tag;
    if (!root.entry.hidden && root.layerVisible && commentKind.has(root.kind) && summary.messages.length) summaries.push({ id, ...summary });
    if (!marks.has(root.kind) || root.entry.hidden) continue;
    const members = [root, ...thread.groupedParts, ...thread.replies, ...states];
    const assigned = new Set(members.map((node) => node.entry.dict));
    let reason;
    if (root.entry.dict.has(name('IRT'))) reason = 'relationship';
    const previews = [];
    for (const member of members) {
      const entry = member.entry;
      if (!member.layerVisible) reason ??= 'layer';
      if (!commentKind.has(member.kind) || !member.contents && entry.dict.has(name('RC'))) reason ??= 'relationship';
      const planned = placement(entry, inventory.tags, member.kind);
      reason ??= planned.reason;
      if (planned.appearance || planned.recipe) previews.push(planned);
    }
    const label = root.subject || (root.kind === 'FreeText' ? root.contents : '');
    candidates.push({ assigned, previews, data: { id, kind: root.kind, page: root.entry.number,
      label: label.slice(0, 220), snippet: root.contents.slice(0, 300), author: root.author,
      notes: summary.messages.length, screenOnly: previews.some(({ dict }) => !(annotationFlags(dict) & annotationPrintFlag)),
      rebuilt: previews.some(({ recipe }) => recipe), parts: previews.length, reason } });
  }
  // An unsupported annotation can point into a thread without appearing in the reader's comment model.
  const dependent = new Set();
  for (const { entries } of inventory.pages) {
    for (const { dict } of entries) {
      if (!(dict instanceof PDFDict) || nodes.has(dict)) continue;
      const parent = dict.lookup(name('IRT'));
      if (parent) dependent.add(parent);
    }
  }
  for (const row of candidates) if ([...row.assigned].some((dict) => dependent.has(dict))) row.data.reason = 'relationship';
  candidates.sort((a, b) => a.data.page - b.data.page || a.previews[0]?.order - b.previews[0]?.order);
  summaries.sort((a, b) => a.number - b.number);
  return { status: 'ready', inventory, candidates, summaries };
}

export async function inspectReviewCopy(bytes) {
  const loaded = await loadRewritablePdf(bytes);
  if (loaded.status !== 'ready') return { status: loaded.status };
  const result = reviewInventory(loaded.pdf);
  return { status: result.status, ...(result.status === 'ready' && {
    marks: result.candidates.map(({ data }) => data), threads: result.summaries.length,
  }) };
}

function formFingerprint(pdf) {
  const form = pdf.catalog.lookup(name('AcroForm'));
  if (!(form instanceof PDFDict)) return '';
  const fields = pdf.getForm().acroForm.getAllFields();
  return JSON.stringify([form.toString(), ...fields.map(([field]) => field.dict.toString())]);
}

export async function makeReviewCopy(bytes, { selected, allDiscussions, language, summaryCopy, retainUnsupported }, { signal = new AbortController().signal, base } = {}) {
  const loaded = await loadRewritablePdf(bytes);
  if (loaded.status !== 'ready') return { status: loaded.status };
  const { pdf } = loaded;
  const result = reviewInventory(pdf);
  if (result.status !== 'ready') return { status: result.status };
  const ids = new Set(selected);
  const chosen = result.candidates.filter(({ data }) => ids.has(data.id));
  if (ids.size !== chosen.length || chosen.some(({ data }) => data.reason)) throw new Error('Only marks with verified page appearances can be fixed.');
  const summaries = result.summaries.filter(({ id }) => allDiscussions || ids.has(id));
  if (!chosen.length && !summaries.length) throw new Error('Choose a mark or include discussions to prepare a review copy.');
  const summary = await prepareReviewSummary(pdf, summaries, { signal, base, language, summaryCopy });
  const blocked = new Set(summary.blocked);
  const affected = chosen.filter(({ data }) => blocked.has(data.id)).map(({ data }) => data.id);
  const included = chosen.filter(({ data }) => !blocked.has(data.id));
  const canContinue = Boolean(included.length || summary.drafts.length);
  if (blocked.size && (retainUnsupported !== true || !canContinue)) {
    return { status: 'summary-unsupported', affected, discussions: blocked.size, canContinue };
  }
  const { inventory } = result;
  const removed = new Set(included.flatMap(({ assigned }) => [...assigned]));
  const layers = new Map(included.flatMap(({ previews }) => previews.map((entry) => [entry.dict, entry])));
  const expectedPages = JSON.stringify(pageFingerprint(inventory, removed));
  const expectedForm = formFingerprint(pdf);
  assertAnnotationOrder(inventory.pages, removed, 'A selected mark overlaps an earlier annotation. Keep it interactive or select the overlapping mark as well.');
  for (const { page, entries } of inventory.pages) {
    signal.throwIfAborted();
    const objects = [];
    for (const { dict } of entries) {
      const entry = layers.get(dict);
      if (!entry) continue;
      const appearance = entry.recipe ? materializeReviewAppearance(pdf.context, entry.rectangle, entry.recipe) : entry.appearance;
      const matrix = entry.recipe ? placementForAppearance(appearance, entry.rectangle) : entry.matrix;
      objects.push(paintAnnotation(pdf.context, entry, appearance, matrix, 'FixedMarkup'));
    }
    if (objects.length) appendPageObjects(page, objects);
  }
  if (removed.size) removePageAnnotations(pdf, (dict) => removed.has(dict));
  const summaryPages = appendReviewSummary(pdf, summary, signal);
  prunePdfObjects(pdf.context);
  const output = await saveRewritablePdf(pdf);
  signal.throwIfAborted();
  const reopened = await loadRewritablePdf(output);
  const pages = result.inventory.pages.length;
  if (reopened.status !== 'ready' || reopened.pdf.getPageCount() !== pages + summaryPages) throw new Error('The review copy could not be checked after saving.');
  const checked = annotationInventory(reopened.pdf, () => false);
  if (JSON.stringify(pageFingerprint({ pages: checked.pages.slice(0, pages) })) !== expectedPages || formFingerprint(reopened.pdf) !== expectedForm) {
    throw new Error('The review copy did not preserve the expected pages, links and form fields.');
  }
  return { status: 'ready', bytes: output, fixed: included.length, summaryPages, threads: summary.drafts.length, painted: layers.size,
    retainedDiscussions: blocked.size, retainedMarks: affected };
}
