import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFString } from 'pdf-lib';
import { contentText, contentTokens } from '../content-stream.js';
import { decodePdfTextString, pdfHexString, walkPdfObjects } from '../pdf-object-graph.js';
import { appearanceStreams, inspectDocumentText, removeDocumentText } from '../privacy-text.js';
import { redactionMatcher } from './redaction-match.js';

const name = PDFName.of;
const utf8 = new TextDecoder();
const textKeys = new Set(['/ActualText', '/Alt', '/E']);
const visibleOperators = new Set(['Tj', 'TJ', "'", '"']);

function decodedOperand(raw) {
  const value = raw[0] === '(' ? PDFString.of(raw.slice(1, -1)) : pdfHexString(raw.slice(1, -1));
  return decodePdfTextString(value, true);
}

function audit(pdf, terms, found) {
  const { context } = pdf;
  const matches = redactionMatcher(terms, found);
  const appearance = new Map();
  const strings = (value) => {
    const pending = [value], seen = new Set();
    while (pending.length) {
      const child = context.lookup(pending.pop());
      if (!child || seen.has(child)) continue;
      seen.add(child);
      if (child instanceof PDFArray) {
        for (const item of child.asArray()) pending.push(item);
      } else if (child instanceof PDFDict) {
        // File specifications, widget captions and export values. Never
        // follow page or annotation references back to unrelated records.
        for (const key of ['F', 'UF', 'DOS', 'Mac', 'Unix', 'Desc', 'CA', 'RC', 'AC']) pending.push(child.get(name(key)));
      } else if (child instanceof PDFRawStream) {
        if (matches(contentText([child]))) return true;
      } else if (matches(child instanceof PDFName ? child.decodeText() : decodePdfTextString(child, true))) return true;
    }
    return false;
  };
  function inAppearance(stream) {
    if (!appearance.has(stream)) {
      const content = contentText([stream]);
      const runs = [];
      for (const token of contentTokens(content)) {
        if (!token.value) runs.push(decodedOperand(content.slice(token.at, token.end)));
      }
      appearance.set(stream, matches(runs.join('')));
    }
    return appearance.get(stream);
  }
  const entries = inspectDocumentText(pdf, {
    value: strings,
    annotation: (owner, keys) => keys.some((key) => strings(owner.get(name(key)))) ||
      appearanceStreams(owner).some(inAppearance),
  });
  return { entries, strings, matches };
}

function counts(items) {
  const totals = {};
  for (const { category } of items) totals[category] = (totals[category] ?? 0) + 1;
  return totals;
}

export function outsideMatches(pdf, terms) {
  if (!terms?.length) return {};
  const found = new Set();
  const { entries, strings, matches } = audit(pdf, terms, found);
  const info = pdf.context.lookup(pdf.context.trailerInfo.Info);
  if (info instanceof PDFDict) {
    for (const value of info.values()) if (strings(value)) entries.items.push({ category: 'properties' });
  }
  walkPdfObjects(pdf.context, (object) => {
    if (object instanceof PDFRawStream && object.dict.get(name('Type')) === name('Metadata') &&
      matches(utf8.decode(Uint8Array.from(contentText([object]), (ch) => ch.charCodeAt(0))))) {
      entries.items.push({ category: 'properties' });
    }
  });
  return { counts: counts(entries.items), found: [...found] };
}

export function cleanMatchingText(pdf, terms) {
  if (!terms?.length) return [];
  const { entries } = audit(pdf, terms);
  const changed = new Set();
  const byAnnotation = new Map();
  for (const [i, page] of pdf.getPages().entries()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const annotation = pdf.context.lookup(ref);
      if (!(annotation instanceof PDFDict)) continue;
      byAnnotation.set(annotation, i);
      if (annotation.has(name('A'))) byAnnotation.set(annotation.lookup(name('A')), i);
    }
  }
  for (const { owner } of entries.items) {
    if (byAnnotation.has(owner)) changed.add(byAnnotation.get(owner));
    const kids = owner.lookup(name('Kids'));
    if (kids instanceof PDFArray) {
      for (const kid of kids.asArray()) {
        const widget = pdf.context.lookup(kid);
        if (byAnnotation.has(widget)) changed.add(byAnnotation.get(widget));
      }
    }
  }
  removeDocumentText(pdf, entries);
  return [...changed];
}

// Check the serialized copy independently. Page glyphs are compared in the
// PDF reader (including intentionally unmarked occurrences). Here we check
// strings outside that text, including compressed appearances and XMP.
export function residualText(pdf, terms, rawPages) {
  if (!terms?.length) return [];
  const { entries, matches } = audit(pdf, terms);
  const locations = new Set(entries.items.map(({ category }) => category));
  const info = pdf.context.lookup(pdf.context.trailerInfo.Info);
  const pageStreams = new Map(), binary = new Set();
  const addPage = (stream, index) => {
    if (!pageStreams.has(stream)) pageStreams.set(stream, []);
    pageStreams.get(stream).push(index + 1);
  };
  for (const [index, page] of pdf.getPages().entries()) {
    const content = page.node.Contents();
    if (content instanceof PDFArray) {
      for (const ref of content.asArray()) addPage(pdf.context.lookup(ref), index);
    } else addPage(content, index);
  }
  const skip = ['FontFile', 'FontFile2', 'FontFile3', 'CIDSet', 'CIDToGIDMap', 'ToUnicode', 'DestOutputProfile'].map(name);
  walkPdfObjects(pdf.context, (object) => {
    if (!(object instanceof PDFDict)) return;
    for (const key of skip) if (object.has(key)) binary.add(object.lookup(key));
  });
  walkPdfObjects(pdf.context, (object) => {
    if (object instanceof PDFDict) {
      for (const [key, ref] of object.entries()) {
        if (matches(decodePdfTextString(pdf.context.lookup(ref), true))) {
          locations.add(object === info ? 'properties' : key.toString().slice(0, 40));
        }
      }
    } else if (object instanceof PDFArray) {
      for (const ref of object.asArray()) {
        if (matches(decodePdfTextString(pdf.context.lookup(ref), true))) locations.add('other');
      }
    } else if (object instanceof PDFRawStream) {
      const type = object.dict.get(name('Type'));
      const subtype = object.dict.get(name('Subtype'));
      if (type === name('Metadata') || type === name('EmbeddedFile') || subtype === name('XML')) {
        const raw = Uint8Array.from(contentText([object]), (ch) => ch.charCodeAt(0));
        if (matches(utf8.decode(raw))) locations.add(type === name('EmbeddedFile') ? 'attachments' : 'properties');
      } else if (pageStreams.has(object) || subtype === name('Form')) {
        const content = contentText([object]);
        const runs = [], drawn = [];
        let last;
        for (const { value, at, end } of contentTokens(content, 0, (start, stop) => {
          if (matches(content.slice(start, stop))) locations.add('other');
        })) {
          if (!value) {
            const text = decodedOperand(content.slice(at, end));
            if (textKeys.has(last) && matches(text)) locations.add('tags');
            runs.push(text);
          } else if (visibleOperators.has(value) && pageStreams.has(object)) {
            for (const run of runs) drawn.push(run);
            runs.length = 0;
          }
          last = value;
        }
        if (matches(runs.join(''))) locations.add('other');
        if (matches(drawn.join(''))) {
          for (const page of pageStreams.get(object)) rawPages.add(page);
        }
      } else if (subtype !== name('Image') && !binary.has(object) && !object.dict.has(name('N')) &&
        !object.dict.has(name('FunctionType')) && !object.dict.has(name('ShadingType'))) {
        // Scripts, XFA packets and private application data are often
        // untyped streams. Check text there too, without decoding rasters.
        const content = contentText([object]);
        if (matches(content) || /[\x80-\xff]/u.test(content) &&
          matches(utf8.decode(Uint8Array.from(content, (ch) => ch.charCodeAt(0))))) locations.add('other');
      }
    }
  });
  return [...locations];
}
