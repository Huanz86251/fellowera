import { PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { contentText, pageContentStreams, rewrittenContent, writePageContentEdits } from './content-stream.js';
import { layerContentEdits } from './layer-content.js';
import { defaultLayerVisibility, isOptionalLayer, LayerCleanupError } from './layer-state.js';
import { contentReferences, ownedPageObjects } from './page-objects.js';
import { detachPdfObjects, removePageAnnotations, walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;
const optional = name('OC');
const managedWatermark = name('StrataWatermark');
const removableTables = ['XObject', 'Shading', 'Properties'];
const streamEncodingKeys = new Set(['Length', 'Filter', 'DecodeParms', 'F', 'FFilter', 'FDecodeParms', 'DL'].map(name));

function isForm(stream) {
  return stream instanceof PDFRawStream && stream.dict.get(name('Subtype')) === name('Form');
}

function remakeStream(context, bytes, previous) {
  const next = context.flateStream(bytes);
  for (const [key, value] of previous?.dict.entries() ?? []) {
    if (!streamEncodingKeys.has(key)) next.dict.set(key, value);
  }
  return next;
}

function sameContent(bytes, prior) {
  if (bytes === prior) return true;
  return Boolean(bytes && prior && bytes.length === prior.length && bytes.every((byte, index) => byte === prior[index]));
}

function pageLayerChanges(page, analyze) {
  const streams = pageContentStreams(page);
  const owned = streams?.some(({ dict }) => dict.has(managedWatermark)) ?
    new Map(ownedPageObjects(page, managedWatermark, 'StrataWatermark').map(({ ref, form }) => [ref, form])) : null;
  const refs = owned?.size ? contentReferences(page) : [];
  const spans = [];
  const content = contentText(streams, undefined, '\n', refs.length ? (index, start, end) => {
    const ref = refs[index], form = owned.get(ref);
    if (ref instanceof PDFRef && form) spans.push({ ref, form, start, end });
  } : undefined);
  const edits = analyze(content, page.node.Resources());
  if (!edits) return null;

  // A shared stream can be visible on one page and inside a hidden group on another.
  // An edited invocation belongs to the cleaned content, without its editing record.
  let edit = 0;
  const kept = spans.filter(({ start, end }) => {
    while (edits[edit]?.[1] <= start) edit++;
    return !edits[edit] || edits[edit][0] >= end;
  });
  if (kept.length) return { content, edits, kept };
  const previous = streams.length === 1 ? streams[0] : undefined;
  return { bytes: rewrittenContent(content, edits), previous, discardWatermark: previous && owned?.size };
}

export function flattenPdfLayers(pdf) {
  const { context, catalog } = pdf;
  if (!catalog.has(name('OCProperties'))) return;
  const visible = defaultLayerVisibility(pdf);
  const tagged = catalog.has(name('StructTreeRoot'));
  const refs = new Map(context.enumerateIndirectObjects().map(([ref, object]) => [object, ref]));
  const resources = new Set();
  const genericStreams = new Map();
  const streamContexts = new Map();
  const queue = [];
  const knownAttachments = new Set();
  const hiddenAnnotations = new Set();
  const hiddenObjects = new Set();
  const removedActions = new Set();
  const pageOverrides = new Map();
  const streamOverrides = new Map();
  const uses = new Map();
  const discarded = new Set();

  function readResources(owner, fallback) {
    const value = owner.lookup(name('Resources'));
    return value instanceof PDFDict ? value : fallback;
  }

  function addStream(stream, currentResources, state = {}) {
    if (!(stream instanceof PDFRawStream)) throw new LayerCleanupError('A layered drawing stream could not be decoded.');
    const found = streamContexts.get(stream) ?? [];
    const key = [currentResources, state.font, state.size, state.wordSpace, state.charSpace, state.renderMode,
      state.strokePattern, state.fillPattern, state.softMask];
    if (found.some((other) => other.every((value, index) => value === key[index]))) return;
    if (found.length >= 64) throw new LayerCleanupError('A layered form is used in too many different drawing contexts.');
    found.push(key);
    streamContexts.set(stream, found);
    queue.push({ stream, resources: currentResources, state });
  }

  function analyze(content, currentResources, initial) {
    if (currentResources instanceof PDFDict) resources.add(currentResources);
    function table(kind) {
      const entry = currentResources?.lookup(name(kind));
      return entry instanceof PDFDict ? entry : null;
    }
    return layerContentEdits(content, {
      visible, initial, tagged,
      resolve: (kind, key) => key ? table(kind)?.lookup(key) : undefined,
      use(kind, key, hidden) {
        const owner = table(kind);
        if (!owner) return;
        if (hidden) discarded.add(owner.lookup(key));
        else {
          if (!uses.has(owner)) uses.set(owner, new Set());
          uses.get(owner).add(key);
        }
      },
      form(target, state) { addStream(target, readResources(target.dict, currentResources), state); },
    });
  }

  const pages = pdf.getPages();
  for (const page of pages) {
    for (const item of page.node.Annots()?.asArray() ?? []) {
      const annotation = context.lookup(item);
      if (!(annotation instanceof PDFDict) || !annotation.has(optional)) continue;
      knownAttachments.add(annotation);
      if (!visible(annotation.get(optional))) {
        if (annotation.get(name('Subtype')) === name('Widget')) {
          throw new LayerCleanupError('A hidden layer controls an editable form field. The layer could not be removed safely.');
        }
        hiddenAnnotations.add(annotation);
      }
    }
  }
  removePageAnnotations(pdf, (annotation) => hiddenAnnotations.has(annotation));
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFRawStream) {
      const subtype = object.dict.get(name('Subtype'));
      if (object.dict.has(optional)) {
        if (![name('Image'), name('Form')].includes(subtype)) throw new LayerCleanupError('An unfamiliar stream is controlled by a layer.');
        knownAttachments.add(object.dict);
        if (!visible(object.dict.get(optional))) {
          hiddenObjects.add(object);
          discarded.add(object);
          return;
        }
      }
      const pattern = object.dict.lookup(name('PatternType'));
      if (isForm(object) || pattern instanceof PDFNumber && pattern.asNumber() === 1) {
        genericStreams.set(object, readResources(object.dict));
      }
    } else if (object instanceof PDFDict) {
      const owned = readResources(object);
      if (owned) resources.add(owned);
      if (object.get(name('S')) === name('SetOCGState')) removedActions.add(object);
      const glyphs = object.get(name('Subtype')) === name('Type3') && object.lookup(name('CharProcs'));
      if (glyphs instanceof PDFDict) {
        for (const key of glyphs.keys()) genericStreams.set(glyphs.lookup(key), owned);
      }
    }
  });

  for (const page of pages) {
    const result = pageLayerChanges(page, analyze);
    if (result) pageOverrides.set(page, result);
  }
  function scanQueue() {
    for (let index = 0; index < queue.length; index += 1) {
      const { stream, resources, state } = queue[index];
      const content = contentText([stream]);
      const edits = analyze(content, resources, state);
      const bytes = edits && rewrittenContent(content, edits);
      if (streamOverrides.has(stream) && !sameContent(streamOverrides.get(stream), bytes)) {
        throw new LayerCleanupError('A shared form would need different layer edits in different locations.');
      }
      streamOverrides.set(stream, bytes);
    }
    queue.length = 0;
  }
  scanQueue();
  for (const [stream, currentResources] of genericStreams) {
    if (!streamContexts.has(stream) && !discarded.has(stream)) addStream(stream, currentResources);
  }
  scanQueue();

  // Resource keys can be shared by pages and forms. Preserve a use from any visible
  // context, and discard every unused alias of a resource whose drawing was cut.
  const retained = [];
  for (const owner of resources) {
    for (const kind of removableTables) {
      const table = owner.lookup(name(kind));
      if (!(table instanceof PDFDict)) continue;
      for (const key of table.keys()) {
        const object = table.lookup(key);
        if (kind === 'Properties' && isOptionalLayer(object) || discarded.has(object) && !uses.get(table)?.has(key)) table.delete(key);
        else if (uses.get(table)?.has(key)) retained.push(table.get(key));
      }
    }
  }
  for (const [page, plan] of pageOverrides) {
    const { bytes, previous, discardWatermark, kept } = plan;
    if (kept) {
      // A managed form edited by the layer cleanup must not supply the old design on reopen.
      const unchanged = kept.filter(({ form }) => !streamOverrides.get(form));
      page.node.set(name('Contents'), writePageContentEdits(context, { ...plan, kept: unchanged }));
    } else {
      const stream = remakeStream(context, bytes, previous);
      if (discardWatermark) stream.dict.delete(managedWatermark);
      page.node.set(name('Contents'), context.register(stream));
    }
  }
  for (const [stream, bytes] of streamOverrides) {
    if (!bytes) continue;
    const ref = refs.get(stream);
    if (!ref) throw new LayerCleanupError('A layered drawing stream has no stable object reference.');
    const replacement = remakeStream(context, bytes, stream);
    context.assign(ref, replacement);
    if (knownAttachments.has(stream.dict)) knownAttachments.add(replacement.dict);
  }

  catalog.delete(name('OCProperties'));
  detachPdfObjects(context, removedActions);
  const usedByVisibleContent = walkPdfObjects(context, () => {}, retained);
  walkPdfObjects(context, (object) => {
    if (hiddenObjects.has(object) || discarded.has(object) && !usedByVisibleContent.has(object) && !isOptionalLayer(object)) {
      throw new LayerCleanupError('A resource from a hidden layer is still referenced by another part of the PDF.');
    }
    if (!(object instanceof PDFDict)) return;
    if (isOptionalLayer(object)) throw new LayerCleanupError('Optional-content data is still referenced by another PDF feature.');
    if (object.has(optional)) {
      if (!knownAttachments.has(object) || !visible(object.get(optional))) {
        throw new LayerCleanupError('An optional-content reference could not be removed safely.');
      }
      object.delete(optional);
    }
  });
}

export function verifyLayerCleanup(pdf) {
  const { context, catalog } = pdf;
  if (catalog.has(name('OCProperties'))) throw new LayerCleanupError('The saved file still contains a layer configuration.');
  for (const [, object] of context.enumerateIndirectObjects()) {
    const dictionary = object instanceof PDFRawStream ? object.dict : object;
    if (dictionary instanceof PDFDict && (isOptionalLayer(dictionary) || dictionary.has(optional))) {
      throw new LayerCleanupError('The saved file still contains optional-content objects.');
    }
  }
}
