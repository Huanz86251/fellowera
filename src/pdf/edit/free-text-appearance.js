import { pdfRectOf } from '@embedpdf/engine';
import { OBJECT_NUMBER_CEILING } from '@embedpdf/engine-core';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { decodePdfTextString, walkPdfObjects } from '../pdf-object-graph.js';
import { loadRewritablePdf } from '../rewritable-pdf.js';
import { SharedFreeTextAppearanceError } from './free-text.js';
import { appendPdfRevision, nextPdfRevisionObjectNumber } from './incremental-revision.js';

const name = PDFName.of;
const AP = name('AP');
const Annots = name('Annots');
const N = name('N');
const appearanceError = () => new SharedFreeTextAppearanceError();

function annotationSlots(page) {
  const entries = page.node.lookup(Annots);
  return entries instanceof PDFArray ? entries.asArray() : [];
}

function selectedAnnotation(pdf, ref, knownSlot) {
  if (ref.page.kind !== 'objectNumber') return;
  const pages = pdf.getPages().filter(({ ref: card }) => card.objectNumber === ref.page.objectNumber);
  if (pages.length !== 1) return;
  const [page] = pages;
  const entries = annotationSlots(page);
  const index = ref.kind === 'objectNumber' ?
    entries.findIndex((entry) => entry instanceof PDFRef && entry.objectNumber === ref.objectNumber) :
    knownSlot ? ref.baseIndex : -1;
  const raw = entries[index];
  const note = raw && pdf.context.lookup(raw);
  if (note instanceof PDFDict && note.lookup(name('Subtype')) === name('FreeText')) return { page: page.ref, node: page.node, index, raw, note };
}

function referenceUses(context, refs) {
  const uses = new Map(refs.map((ref) => [ref, []]));
  function record(raw, owner, key) {
    uses.get(raw)?.push({ owner, key });
  }
  for (const raw of Object.values(context.trailerInfo)) record(raw);
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFDict) for (const [key, raw] of object.entries()) record(raw, object, key);
    else if (object instanceof PDFArray) for (const raw of object.asArray()) record(raw, object);
    else if (object instanceof PDFRef) record(context.lookup(object), object);
  });
  return uses;
}

function pageOwners(pdf, normal, selectedInline) {
  const { context } = pdf;
  const normalUses = referenceUses(context, [normal]).get(normal);
  if (normalUses.some(({ owner, key }) => !(owner instanceof PDFDict) || key !== N)) throw appearanceError();
  const appearances = new Map(normalUses.map(({ owner }) => [owner, []]));
  const owners = [];
  const noteRefs = new Set();
  for (const page of pdf.getPages()) for (const [index, raw] of annotationSlots(page).entries()) {
    const note = context.lookup(raw);
    if (!(note instanceof PDFDict)) continue;
    const ref = note.get(AP);
    const appearance = context.lookup(ref);
    const slots = appearances.get(appearance);
    if (!slots) continue;
    const inline = page.ref === selectedInline?.page && index === selectedInline.index && raw === selectedInline.note;
    if (!(raw instanceof PDFRef) && !inline || noteRefs.has(raw) || note.lookup(name('Subtype')) !== name('FreeText') ||
        note.has(name('P')) && note.get(name('P')) !== page.ref) throw appearanceError();
    noteRefs.add(raw);
    const owner = { id: `${page.ref}/${raw}`, ref, note, appearance };
    slots.push(owner);
    owners.push(owner);
  }
  const indirect = [...new Set(owners.map(({ ref }) => ref).filter((ref) => ref instanceof PDFRef))];
  const uses = indirect.length ? referenceUses(context, indirect) : new Map();
  for (const slots of appearances.values()) {
    if (!slots.length) throw appearanceError();
    const { ref } = slots[0];
    if (!(ref instanceof PDFRef)) continue;
    const referring = uses.get(ref);
    const expected = new Set(slots.map(({ note }) => note));
    if (referring.length !== expected.size || referring.some(({ owner, key }) => key !== AP || !expected.has(owner))) {
      throw appearanceError();
    }
  }
  return owners;
}

function objectShape(object) {
  if (object instanceof PDFDict) return object.entries()
    .map(([key, value]) => [String(key), objectShape(value)]).sort(([key], [other]) => key.localeCompare(other, 'en'));
  if (object instanceof PDFArray) return object.asArray().map(objectShape);
  if (object instanceof PDFRawStream) return [objectShape(object.dict), bytesToHex(sha256(object.getContents()))];
  return object?.toString();
}

function appearanceGraph(context, root) {
  const objects = new Map();
  walkPdfObjects(context, (object) => {
    if (!(object instanceof PDFRef)) return;
    const value = context.lookup(object);
    if (!value) throw appearanceError();
    objects.set(String(object), objectShape(value));
  }, [root]);
  return JSON.stringify([...objects.entries()].sort(([key], [other]) => key.localeCompare(other, 'en')));
}

function bindNormalAppearance(context, appearance) {
  if (!(appearance instanceof PDFDict) || appearance.keys().length !== 1) return;
  const raw = appearance.get(N);
  const stream = context.lookup(raw);
  if (raw instanceof PDFRef && stream instanceof PDFRawStream && stream.dict.lookup(name('Subtype')) === name('Form')) {
    return raw;
  }
}

function resultMatches(note, annotation, page) {
  const normalize = (text) => text?.replace(/\r\n?/gu, '\n') ?? '';
  if (normalize(decodePdfTextString(note.lookup(name('Contents')))) !== normalize(annotation.contents)) return false;
  const raw = note.lookup(name('Rect'));
  if (!(raw instanceof PDFArray) || raw.size() !== 4) return false;
  const { left, bottom, right, top } = pdfRectOf(annotation.rect, page.pdfCropBox);
  return [left, bottom, right, top].every((coordinate, index) => {
    const value = raw.lookup(index);
    return value instanceof PDFNumber && Math.abs(coordinate - value.asNumber()) <= .001;
  });
}

const peerShape = ({ note, appearance }) => JSON.stringify([objectShape(note), objectShape(appearance)]);

function retainedAnnotationSlots(context, target) {
  return JSON.stringify(annotationSlots(target).map((entry, index) => {
    if (index === target.index) return null;
    return entry instanceof PDFRef ? [String(entry), objectShape(context.lookup(entry))] : objectShape(entry);
  }));
}

function placeInlineNote(source, { context }, target, replacement) {
  if (['StructParent', 'Popup', 'IRT', 'A', 'AA'].some((key) => target.note.has(name(key)))) throw appearanceError();
  const number = nextPdfRevisionObjectNumber(source, context);
  if (number >= OBJECT_NUMBER_CEILING) throw appearanceError();
  const ref = PDFRef.of(number);
  const owner = target.node.get(Annots);
  const slots = target.node.lookup(Annots, PDFArray).clone(context);
  if (slots.get(target.index) !== target.note) throw appearanceError();
  slots.set(target.index, ref);
  context.assign(ref, replacement);
  if (owner instanceof PDFRef) {
    const holders = referenceUses(context, [owner]).get(owner);
    if (holders.length !== 1 || holders[0].owner !== target.node || holders[0].key !== Annots) throw appearanceError();
    return { ref, objects: [[owner, slots], [ref, replacement]] };
  }
  const page = target.node.clone(context);
  page.set(Annots, slots);
  return { ref, objects: [[target.page, page], [ref, replacement]] };
}

export async function prepareSharedFreeTextAppearance(source, ref, signal, maxBytes, { pristine = false, verifiedInline = false } = {}) {
  signal.throwIfAborted();
  const knownSlot = pristine || verifiedInline;
  if (!source.byteLength || source.byteLength > maxBytes || ref.kind !== 'objectNumber' && !knownSlot) throw appearanceError();
  const loaded = await loadRewritablePdf(source).catch(() => null);
  signal.throwIfAborted();
  if (loaded?.status !== 'ready') throw appearanceError();
  const { pdf } = loaded;
  const target = selectedAnnotation(pdf, ref, knownSlot);
  if (!target) throw appearanceError();
  const appearanceRef = target.note.get(AP);
  if (!appearanceRef || appearanceRef instanceof PDFDict) return null;
  if (!(appearanceRef instanceof PDFRef)) throw appearanceError();

  try {
    const appearance = pdf.context.lookup(appearanceRef);
    const normal = bindNormalAppearance(pdf.context, appearance);
    const promoting = ref.kind === 'baseIndex' && target.raw instanceof PDFDict;
    if (!normal || !promoting && !(target.raw instanceof PDFRef)) throw appearanceError();
    const owners = pageOwners(pdf, normal, promoting ? target : undefined);
    if (owners.filter(({ note }) => note === target.note).length !== 1) throw appearanceError();
    const peers = new Map(owners.filter(({ note }) => note !== target.note).map((owner) => [owner.id, peerShape(owner)]));
    const graph = peers.size && appearanceGraph(pdf.context, normal);
    const replacement = target.note.clone(pdf.context);
    replacement.set(AP, appearance.clone(pdf.context));
    const slots = promoting ? retainedAnnotationSlots(pdf.context, target) : null;
    const output = promoting ? placeInlineNote(source, pdf, target, replacement) :
      { ref: target.raw, objects: [[target.raw, replacement]] };
    const annotationRef = { kind: 'objectNumber', page: ref.page, objectNumber: output.ref.objectNumber };
    const targetId = `${target.page}/${output.ref}`;
    const bytes = appendPdfRevision(source, pdf.context, output.objects);
    if (bytes.byteLength > maxBytes) throw new SharedFreeTextAppearanceError(maxBytes);

    return { bytes, annotationRef, async verifyOutput(saved, annotation, page) {
      signal.throwIfAborted();
      try {
        if (!saved.byteLength || saved.byteLength > maxBytes) throw appearanceError();
        const output = await loadRewritablePdf(saved);
        if (output.status !== 'ready') throw appearanceError();
        const after = selectedAnnotation(output.pdf, annotationRef, false);
        if (!after || `${after.page}/${after.raw}` !== targetId ||
            !(after.note.get(AP) instanceof PDFDict) || !bindNormalAppearance(output.pdf.context, after.note.get(AP)) ||
            !resultMatches(after.note, annotation, page)) throw appearanceError();
        if (promoting && (after.index !== target.index || retainedAnnotationSlots(output.pdf.context, after) !== slots)) {
          throw appearanceError();
        }
        const retained = pageOwners(output.pdf, normal).filter(({ id }) => id !== targetId);
        if (retained.length !== peers.size || retained.some((owner) => peers.get(owner.id) !== peerShape(owner)) ||
            peers.size && appearanceGraph(output.pdf.context, normal) !== graph) throw appearanceError();
      } catch {
        signal.throwIfAborted();
        throw appearanceError();
      }
      signal.throwIfAborted();
    } };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SharedFreeTextAppearanceError) throw error;
    throw appearanceError();
  }
}
