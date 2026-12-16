import { PDFArray, PDFDict, PDFName, PDFStream } from 'pdf-lib';
import { detachPdfObjects, removePageAnnotations, walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;
const attachmentKeys = ['AF', 'EF', 'RF'].map(name);

export function isEmbeddedFile(object) {
  return object instanceof PDFStream && object.dict.get(name('Type')) === name('EmbeddedFile');
}

export function* embeddedFileStreams(dictionary) {
  const embedded = dictionary.lookup(name('EF'));
  if (embedded instanceof PDFDict) {
    for (const key of embedded.keys()) {
      const stream = embedded.lookup(key);
      if (stream instanceof PDFStream) yield stream;
    }
  }
  const related = dictionary.lookup(name('RF'));
  if (related instanceof PDFDict) {
    for (const key of related.keys()) {
      const list = related.lookup(key);
      if (!(list instanceof PDFArray)) continue;
      for (let index = 1; index < list.size(); index += 2) {
        const stream = list.lookup(index);
        if (stream instanceof PDFStream) yield stream;
      }
    }
  }
}

export function removePdfAttachments(pdf) {
  const { context, catalog } = pdf;
  const removed = new Set();
  const relationships = [];
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFDict) {
      for (const key of attachmentKeys) {
        if (object.has(key)) relationships.push([object, key]);
      }
      for (const stream of embeddedFileStreams(object)) removed.add(stream);
      if (object.has(name('EF')) || object.has(name('RF')) || object.get(name('S')) === name('GoToE') ||
        object.get(name('Subtype')) === name('FileAttachment')) removed.add(object);
    } else if (isEmbeddedFile(object)) removed.add(object);
  });
  removePageAnnotations(pdf, (annotation) => annotation.get(name('Subtype')) === name('FileAttachment'));
  catalog.lookupMaybe(name('Names'), PDFDict)?.delete(name('EmbeddedFiles'));
  catalog.delete(name('Collection'));
  for (const [owner, key] of relationships) owner.delete(key);
  detachPdfObjects(context, removed);
}

export function removeAlternateXfa(pdf) {
  return pdf.catalog.lookupMaybe(name('AcroForm'), PDFDict)?.delete(name('XFA')) ?? false;
}
