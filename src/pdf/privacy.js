import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFStream, PDFString } from 'pdf-lib';
import { flattenPdfLayers, verifyLayerCleanup } from './layer-cleanup.js';
import { optionalLayerNames } from './layer-state.js';
import { decodePdfTextString, detachPdfObjects, prunePdfObjects, removePageAnnotations, walkPdfObjects } from './pdf-object-graph.js';
import { embeddedFileStreams, isEmbeddedFile, removeAlternateXfa, removePdfAttachments } from './privacy-structure.js';
import { inspectDocumentText, removeDocumentText } from './privacy-text.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const categoryKeys = ['properties', 'attachments', 'actions', 'notes', 'hiddenAnnotations', 'applicationData', 'thumbnails', 'xfa', 'tags', 'layers', 'bookmarks', 'links', 'forms'];
const metadataName = name('Metadata');
const pieceInfoName = name('PieceInfo');
const reviewMarkup = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].map(name));
const reviewKeys = ['Contents', 'RC', 'T', 'Subj', 'M', 'CreationDate', 'State', 'StateModel'].map(name);
const hiddenAnnotationFlags = 2 | 32;
const tagKeys = ['Alt', 'ActualText', 'E', 'T'].map(name);
const ordinaryActions = new Set(['GoTo', 'GoToR', 'URI', 'Named', 'SetOCGState'].map(name));
const activeKinds = new Set(['JavaScript', 'Launch', 'SubmitForm', 'ImportData', 'GoToE', 'GoTo3DView', 'RichMediaExecute',
  'Rendition', 'Sound', 'Movie', 'Hide', 'ResetForm', 'Thread', 'Trans'].map(name));

function textValue(value) {
  return value instanceof PDFString || value instanceof PDFHexString
    ? value.decodeText() : '';
}

function sampleText(value) {
  return value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim().slice(0, 180);
}

function isReviewNote(dictionary) {
  const subtype = dictionary.get(name('Subtype'));
  return subtype === name('Text') || subtype !== name('Widget') &&
    dictionary.has(name('IRT')) && dictionary.get(name('RT')) !== name('Group');
}

function isHiddenAnnotation(dictionary) {
  const subtype = dictionary.get(name('Subtype'));
  const flags = dictionary.lookup(name('F'));
  return subtype instanceof PDFName && subtype !== name('Widget') && flags instanceof PDFNumber &&
    Boolean(flags.asNumber() & hiddenAnnotationFlags);
}

function isActiveAction(dictionary) {
  const action = dictionary.lookup(name('S'));
  if (!(action instanceof PDFName) || dictionary.get(name('Type')) === name('StructElem')) return false;
  // The explicit Type is optional on a PDF action. Recognize known action dictionaries
  // without confusing a structure element's role or a transparency style for an action.
  if (action === name('URI')) {
    const uri = textValue(dictionary.lookup(name('URI')));
    return /^javascript:|^data:/i.test(uri.replace(/\s+/gu, ''));
  }
  if (ordinaryActions.has(action)) return false;
  return dictionary.get(name('Type')) === name('Action') || dictionary.has(name('JS')) || activeKinds.has(action);
}

function collectFileIndicators(object, files, activeActions) {
  if (isEmbeddedFile(object)) files.add(object);
  if (!(object instanceof PDFDict)) return;
  if (isActiveAction(object)) activeActions.add(object);
  if (object.has(name('EF')) || object.has(name('RF'))) {
    for (const stream of embeddedFileStreams(object)) files.add(stream);
  }
}

function collectTagDescriptions(pdf, pdfText) {
  const { context, catalog } = pdf;
  const root = context.lookup(catalog.get(name('StructTreeRoot')));
  const pointers = [root];
  const visited = new Set();
  const entries = [];
  while (pointers.length) {
    const object = context.lookup(pointers.pop());
    if (!object || visited.has(object)) continue;
    visited.add(object);
    if (object instanceof PDFArray) {
      for (const value of object.asArray()) pointers.push(value);
    } else if (object instanceof PDFDict) {
      for (const key of tagKeys) {
        if (object.has(key)) entries.push([object, key, pdfText(object.lookup(key))]);
      }
      pointers.push(object.get(name('K')));
    }
  }
  return entries;
}

function collectPrivacy(pdf) {
  const utf8 = pdfVersion(pdf) >= 2;
  const pdfText = value => sampleText(decodePdfTextString(value, utf8) ?? '');
  const { context, catalog } = pdf;
  const rows = Object.fromEntries(categoryKeys.map((key) => [key, { count: 0, examples: [] }]));
  const example = (key, item) => {
    const entries = rows[key].examples;
    if (item && entries.length < 8 && !entries.includes(item)) entries.push(item);
  };
  const add = (key, item) => { rows[key].count++; example(key, item); };
  const metadata = new Set();
  const files = new Set();
  const fileSpecs = new Set();
  const actionSlots = [];
  const activeActions = new Set();
  const metadataSlots = [];
  const applicationData = [];
  const hiddenAnnotations = new Set();
  const thumbnails = [];
  const markup = [];
  const pageNodes = new Set(pdf.getPages().map(({ node }) => node));
  const pageAnnotations = new Set();
  for (const page of pageNodes) {
    for (const reference of page.Annots()?.asArray() ?? []) pageAnnotations.add(context.lookup(reference));
  }
  const info = context.lookup(context.trailerInfo.Info);
  if (info instanceof PDFDict) {
    for (const [key, value] of info.entries()) add('properties', pdfText(context.lookup(value)) || key.decodeText());
  }
  if (context.trailerInfo.ID) add('properties');
  if (catalog.lookupMaybe(name('AcroForm'), PDFDict)?.has(name('XFA'))) add('xfa');
  const names = catalog.lookupMaybe(name('Names'), PDFDict);
  const embeddedTree = names?.has(name('EmbeddedFiles'));
  if (names?.has(name('JavaScript'))) actionSlots.push([names, name('JavaScript')]);
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFStream && object.dict.get(name('Type')) === metadataName) metadata.add(object);
    collectFileIndicators(object, files, activeActions);
    if (!(object instanceof PDFDict)) return;
    if (object.has(metadataName)) {
      metadataSlots.push([object, metadataName]);
      metadata.add(context.lookup(object.get(metadataName)) ?? object);
    }
    const subtype = object.get(name('Subtype'));
    if (object.has(pieceInfoName) && (object === catalog || pageNodes.has(object) || subtype === name('Form'))) {
      applicationData.push(object);
      const data = object.lookup(pieceInfoName);
      add('applicationData');
      if (data instanceof PDFDict) {
        for (const key of data.keys()) example('applicationData', key.decodeText().slice(0, 180));
      }
    }
    if (object.has(name('AF')) || object.has(name('EF')) || object.has(name('RF')) ||
      subtype === name('FileAttachment') || object.get(name('S')) === name('GoToE')) fileSpecs.add(object);
    if (object.has(name('EF')) || object.has(name('RF'))) {
      example('attachments', pdfText(object.lookup(name('UF'))) || sampleText(textValue(object.lookup(name('F')))));
    }
    if (object.has(name('AA'))) actionSlots.push([object, name('AA')]);
    if (object === catalog && object.lookup(name('OpenAction')) instanceof PDFDict) actionSlots.push([object, name('OpenAction')]);
    if (object.has(name('Next')) && (activeActions.has(object) || ordinaryActions.has(object.lookup(name('S'))))) {
      actionSlots.push([object, name('Next')]);
    }
    if ((pageAnnotations.has(object) || object.get(name('Type')) === name('Annot')) && isHiddenAnnotation(object)) {
      hiddenAnnotations.add(object);
      add('hiddenAnnotations', pdfText(object.lookup(name('Contents'))) || subtype.decodeText());
    }
    if (subtype && isReviewNote(object)) add('notes', pdfText(object.lookup(name('Contents'))));
    else if (reviewMarkup.has(subtype) && reviewKeys.some((key) => object.has(key))) {
      markup.push(object);
      add('notes', pdfText(object.lookup(name('Contents'))));
    }
    if (pageNodes.has(object) && object.has(name('Thumb'))) {
      add('thumbnails');
      thumbnails.push(object);
    }
  });
  rows.properties.count += metadata.size;
  rows.attachments.count = files.size || Number(Boolean(embeddedTree || fileSpecs.size));
  // OpenAction, AA and Next point at action dictionaries. Counting both the
  // trigger and its target would report a single script twice.
  const automatic = new Set(activeActions);
  for (const [owner, key] of actionSlots) {
    const target = owner.lookup(key);
    if (key === name('AA') && target instanceof PDFDict) {
      for (const item of target.values()) automatic.add(context.lookup(item));
    } else if (target instanceof PDFArray) {
      for (const item of target.asArray()) automatic.add(context.lookup(item));
    } else if (key !== name('JavaScript')) automatic.add(target);
  }
  rows.actions.count = automatic.size || Number(Boolean(actionSlots.length));
  for (const action of activeActions) {
    const kind = action.lookup(name('S'));
    if (activeKinds.has(kind) || kind === name('URI')) example('actions', kind.decodeText());
  }
  const tags = collectTagDescriptions(pdf, pdfText);
  for (const [, , value] of tags) add('tags', value);
  for (const label of optionalLayerNames(pdf)) add('layers', sampleText(label));
  const documentText = inspectDocumentText(pdf);
  for (const { category, sample } of documentText.items) {
    add(category, sample?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim().slice(0, 180));
  }
  return { rows, documentText, metadata, metadataSlots, applicationData, hiddenAnnotations, thumbnails, actionSlots, activeActions, markup, tags };
}

export function pdfFileIndicators(pdf) {
  const files = new Set();
  const activeActions = new Set();
  walkPdfObjects(pdf.context, (object) => collectFileIndicators(object, files, activeActions));
  return { attachments: files.size, active: activeActions.size > 0 };
}

export function inspectPrivacy(pdf) {
  return collectPrivacy(pdf).rows;
}

export function stripPdfProperties(pdf, inventory = collectPrivacy(pdf)) {
  delete pdf.context.trailerInfo.Info;
  delete pdf.context.trailerInfo.ID;
  for (const [dictionary, key] of inventory.metadataSlots) dictionary.delete(key);
  detachPdfObjects(pdf.context, new Set([...inventory.metadata].filter((value) => value instanceof PDFStream)));
}

function stripReviewNotes(pdf, inventory) {
  removePageAnnotations(pdf, isReviewNote);
  // A review annotation can also be reachable through a tagged object or an orphaned reply.
  const residual = new Set();
  walkPdfObjects(pdf.context, (object) => {
    if (object instanceof PDFDict && object.has(name('Subtype')) && isReviewNote(object)) residual.add(object);
  });
  detachPdfObjects(pdf.context, residual);
  for (const mark of inventory.markup) {
    for (const key of reviewKeys) mark.delete(key);
  }
}

export async function verifyPdfPrivacyCopy(bytes, pageCount, selected, inspectCopy) {
  const reopened = await loadRewritablePdf(bytes);
  if (reopened.status !== 'ready' || reopened.pdf.getPageCount() !== pageCount) {
    throw new Error('The rewritten copy could not be verified.');
  }
  if (selected.has('layers')) verifyLayerCleanup(reopened.pdf);
  inspectCopy?.(reopened.pdf);
  const after = inspectPrivacy(reopened.pdf);
  if ([...selected].some((category) => after[category].count)) {
    throw new Error('The rewritten copy still contains a selected type of hidden information.');
  }
  return after;
}

export async function cleanPdfPrivacy(bytes, requested) {
  const selected = new Set(requested.filter((category) => categoryKeys.includes(category)));
  if (!selected.size) throw new Error('Choose at least one type of hidden information.');
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  const before = collectPrivacy(pdf);
  if (selected.has('properties')) stripPdfProperties(pdf, before);
  if (selected.has('attachments')) removePdfAttachments(pdf);
  if (selected.has('actions')) {
    for (const [object, key] of before.actionSlots) object.delete(key);
    detachPdfObjects(pdf.context, before.activeActions);
  }
  if (selected.has('notes')) stripReviewNotes(pdf, before);
  if (selected.has('hiddenAnnotations')) {
    removePageAnnotations(pdf, (annotation) => before.hiddenAnnotations.has(annotation));
    detachPdfObjects(pdf.context, before.hiddenAnnotations);
  }
  if (selected.has('applicationData')) for (const object of before.applicationData) object.delete(pieceInfoName);
  // Keep a thumbnail's stream if the same image is legitimately painted on another page.
  if (selected.has('thumbnails')) for (const page of before.thumbnails) page.delete(name('Thumb'));
  if (selected.has('xfa')) removeAlternateXfa(pdf);
  if (selected.has('tags')) for (const [dictionary, key] of before.tags) dictionary.delete(key);
  removeDocumentText(pdf, before.documentText, selected);
  if (selected.has('layers')) flattenPdfLayers(pdf);
  prunePdfObjects(pdf.context);
  const output = await saveRewritablePdf(pdf);
  const after = await verifyPdfPrivacyCopy(output, pdf.getPageCount(), selected);
  return { status: 'ready', before: before.rows, after, bytes: output };
}
