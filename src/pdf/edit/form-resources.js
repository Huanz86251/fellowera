import { OBJECT_NUMBER_CEILING } from '@embedpdf/engine-core';
import { PDFArray, PDFDict, PDFName, PDFRef } from 'pdf-lib';
import { decodePdfTextString, walkPdfObjects } from '../pdf-object-graph.js';
import { qpdfObjectEdits, qpdfObjectKey } from '../qpdf-json.js';
import { loadRewritablePdf } from '../rewritable-pdf.js';
import { appendPdfRevision, nextPdfRevisionObjectNumber } from './incremental-revision.js';

const name = PDFName.of;
const acroFormKey = name('AcroForm');
const fieldsKey = name('Fields');
const helvKey = name('Helv');
const isResourceDictionary = (keys) => keys.length === 2 && keys.includes('/DA') && keys.includes('/DR');

function ownsEmptyForm({ context, catalog }, entry) {
  let owned = !(entry instanceof PDFRef) || !Object.values(context.trailerInfo).includes(entry);
  walkPdfObjects(context, (object) => {
    if (!owned) return;
    if (object instanceof PDFDict) {
      if (object.lookup(name('Subtype')) === name('Widget') || entry instanceof PDFRef &&
          object.entries().some(([key, value]) => value === entry && (object !== catalog || key !== acroFormKey))) owned = false;
    } else if (entry instanceof PDFRef) {
      if (object instanceof PDFArray && object.asArray().includes(entry) ||
          object instanceof PDFRef && context.lookup(object) === entry) owned = false;
    }
  });
  return owned;
}

function emptyNativeFontSlot(pdf, form, entry, addFields) {
  const fields = form.get(fieldsKey);
  if (!addFields && (form.keys().length !== 3 || !(fields instanceof PDFArray) || fields.size())) return;
  if (decodePdfTextString(form.lookup(name('DA'))) !== '/Helv 12 Tf 0 g') return;
  const resources = form.get(name('DR'));
  const fonts = resources instanceof PDFDict && resources.keys().length === 1 && resources.get(name('Font'));
  if (!(fonts instanceof PDFDict) || fonts.keys().length !== 1) return;
  const font = fonts.get(helvKey);
  if (!(font instanceof PDFRef) || font.objectNumber !== 0 || font.generationNumber !== 0 || !ownsEmptyForm(pdf, entry)) return;
  return fonts;
}

function availableFontRef(bytes, context) {
  try {
    const number = nextPdfRevisionObjectNumber(bytes, context);
    if (number < OBJECT_NUMBER_CEILING) return PDFRef.of(number);
  } catch {
    // Adding an object requires a verified cross-reference boundary.
  }
}

export async function completePlainFormResources(bytes) {
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (status === 'signed') return bytes;
  if (!pdf) throw new Error('The PDF form resources could not be read.');
  const { context, catalog } = pdf;
  const entry = catalog.get(acroFormKey);
  const form = context.lookup(entry);
  if (!(form instanceof PDFDict)) return bytes;
  const addFields = isResourceDictionary(form.keys().map(String));
  const fonts = emptyNativeFontSlot(pdf, form, entry, addFields);
  const fontRef = fonts && availableFontRef(bytes, context);
  if (!addFields && !fontRef) return bytes;
  const ref = entry instanceof PDFRef ? entry : context.trailerInfo.Root;
  if (!(ref instanceof PDFRef)) throw new Error('The PDF form resources have no object reference.');
  const objects = [[ref, context.lookup(ref, PDFDict)]];
  if (addFields) form.set(fieldsKey, context.obj([]));
  if (fontRef) {
    const font = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' });
    context.assign(fontRef, font);
    fonts.set(helvKey, fontRef);
    objects.push([fontRef, font]);
  }
  // Keep page, annotation and tag identities available to tools that use this working copy.
  return appendPdfRevision(bytes, context, objects);
}

export function completeProtectedFormResources(qpdf, bytes, password) {
  const edits = qpdfObjectEdits(qpdf, bytes, { password });
  const trailer = edits.read('trailer')[1].trailer.value;
  if (!trailer['/Encrypt']) throw new Error('The protected PDF could not be saved.');
  const rootRef = trailer['/Root'];
  const rootKey = qpdfObjectKey(rootRef);
  const root = edits.read(rootRef)[1][rootKey].value;
  const entry = root['/AcroForm'];
  const indirect = typeof entry === 'string';
  const key = indirect ? qpdfObjectKey(entry) : rootKey;
  const form = indirect ? edits.read(entry)[1][key].value : entry;

  if (!form || !isResourceDictionary(Object.keys(form))) return bytes;

  const complete = { ...form, '/Fields': [] };
  const updated = edits.apply({ [key]: { value: indirect ? complete : { ...root, '/AcroForm': complete } } });
  if (!qpdfObjectEdits(qpdf, updated, { password }).read('trailer')[1].trailer.value['/Encrypt']) {
    throw new Error('The protected PDF could not be saved.');
  }
  return updated;
}
