import { PDFString } from 'pdf-lib';
import { boundedXmlText, createXfdfParser, escapeXfdf, readXfdfText, xfdfDeclaration, xfdfMime, xfdfNamespace } from './xfdf-xml.js';

export const reviewFileLimit = 8 * 1024 * 1024;
export const reviewItemLimit = 2_000;
export const reviewKinds = new Set(['text', 'caret', 'highlight', 'underline', 'strikeout', 'squiggly', 'ink', 'square', 'circle', 'line']);
export const reviewMarkKinds = new Set(['highlight', 'underline', 'strikeout', 'squiggly']);
export const reviewFlags = {
  invisible: 'invisible', hidden: 'hidden', print: 'print', nozoom: 'noZoom', norotate: 'noRotate',
  noview: 'noView', readonly: 'readOnly', locked: 'locked', togglenoview: 'toggleNoView', lockedcontents: 'lockedContents',
};
const sizeError = 'Comment files can be up to 8 MiB.';
const placementInstruction = 'fellowera-review-placement';
const xml = (value) => escapeXfdf(value, 'A comment contains characters this XFDF file cannot represent.');
const plain = new Set(['contents', 'gesture']);
const richElements = new Set(['body', 'p', 'span', 'div', 'br', 'b', 'strong', 'em', 'i', 'u', 'sub', 'sup']);
const pageIndex = (value) => /^\d{1,7}$/u.test(value ?? '') ? Number(value) : null;
export const reviewDocumentId = (value) => /^(?:[0-9a-f]{2}){8,64}$/iu.test(value ?? '') ? value.toLowerCase() : null;
const attribute = (tag, name) => tag.attributes[name]?.value;

export function reviewSourceDiffers(incoming, documentId, revisionId) {
  const original = reviewDocumentId(documentId);
  if (!incoming?.documentId || !original) return false;
  // PDF.js returns a null second fingerprint when the two trailer IDs match.
  const updated = reviewDocumentId(revisionId) ?? original;
  return incoming.documentId !== original || Boolean(incoming.revisionId && incoming.revisionId !== updated);
}

export function reviewDate(value) {
  if (!value || value.length > 40) return null;
  if (/^\d{4}-\d{2}-\d{2}T/u.test(value)) {
    const instant = new Date(value);
    return Number.isNaN(+instant) ? null : instant.toISOString();
  }
  try { return PDFString.of(value).decodeDate().toISOString(); }
  catch { return null; }
}

function xmlName(value) {
  const name = (value ?? '').split(/[\\/]/u).at(-1);
  return name ? name.slice(-240) : '';
}

export function parseReviewXfdf(input) {
  const source = boundedXmlText(input, reviewFileLimit, sizeError);
  const parser = createXfdfParser();
  const stack = [];
  const rows = [];
  let file = '';
  let documentId = null;
  let revisionId = null;
  let placementNeedsReview = false;
  let sawRoot = false;
  let sawAnnotations = false;
  parser.on('processinginstruction', ({ target, body }) => {
    if (!sawRoot && target === placementInstruction && body.trim() === 'check') placementNeedsReview = true;
  });
  parser.on('opentag', (tag) => {
    const local = tag.uri === xfdfNamespace ? tag.local.toLowerCase() : null;
    const parent = stack.at(-1);
    if (stack.length >= 48) throw new Error('The comment XML is nested too deeply.');
    let frame = {};
    if (!parent) {
      if (local !== 'xfdf') throw new Error('Open a standard XFDF comments file.');
      sawRoot = true;
      frame = { type: 'root' };
    } else if (parent.type === 'root' && local === 'annots') {
      if (sawAnnotations) throw new Error('The XFDF contains multiple annotation sections.');
      sawAnnotations = true;
      frame = { type: 'annots' };
    } else if (parent.type === 'root' && local === 'f') {
      file = xmlName(attribute(tag, 'href'));
    } else if (parent.type === 'root' && local === 'ids') {
      documentId = reviewDocumentId(attribute(tag, 'original'));
      revisionId = reviewDocumentId(attribute(tag, 'modified'));
    } else if (parent.type === 'annots') {
      if (rows.length >= reviewItemLimit) throw new Error('Review up to 2,000 items in one comments file.');
      const properties = Object.fromEntries(Object.values(tag.attributes).filter(({ uri }) => !uri)
        .map(({ local, value }) => [local.toLowerCase(), value]));
      const row = { key: rows.length, kind: local ?? tag.name, page: pageIndex(properties.page), properties, strokes: [] };
      rows.push(row);
      frame = { type: 'annotation', row };
    } else if (parent.type === 'annotation' && (local === 'contents' || local === 'contents-richtext' || local === 'inklist')) {
      frame = { type: local, row: parent.row, text: '' };
    } else if (parent.type === 'inklist' && local === 'gesture') {
      frame = { type: local, row: parent.row, text: '' };
    } else if (parent.type === 'contents-richtext' || parent.type === 'rich-child') {
      const rich = tag.local.toLowerCase();
      if (richElements.has(rich) && (tag.uri === xfdfNamespace || !tag.uri || tag.uri === 'http://www.w3.org/1999/xhtml')) {
        const root = parent.root ?? parent;
        if (rich === 'br' || ((rich === 'div' || rich === 'p') && root.text && !root.text.endsWith('\n'))) root.text += '\n';
        frame = { type: 'rich-child', root };
      }
    }
    stack.push(frame);
  });
  const append = (part) => {
    const frame = stack.at(-1);
    const field = frame?.root ?? frame;
    if (field?.type === 'contents-richtext' || plain.has(field?.type)) field.text += part;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const frame = stack.pop();
    if (frame.type === 'contents') frame.row.contents = frame.text;
    if (frame.type === 'contents-richtext') frame.row.rich = frame.text.trim();
    if (frame.type === 'gesture') frame.row.strokes.push(frame.text);
  });
  parser.write(source).close();
  if (!sawAnnotations || !rows.length) throw new Error('This XFDF does not contain comments or drawing marks.');
  return { file, documentId, revisionId, placementNeedsReview, rows };
}

export async function readReviewXfdf(file) {
  return parseReviewXfdf(await readXfdfText(file, reviewFileLimit, sizeError));
}

function dateAttribute(value) {
  const date = reviewDate(value);
  return date ? 'D:' + date.slice(0, 19).replace(/\D/gu, '') + 'Z' : '';
}

function attrs(properties) {
  return Object.entries(properties).filter(([, value]) => value != null && value !== '')
    .map(([key, value]) => ' ' + key + '="' + xml(String(value)) + '"').join('');
}

export function createReviewXfdf({ filename, documentId, revisionId, placementNeedsReview, rows }) {
  if (!rows.length || rows.length > reviewItemLimit) throw new Error('Choose between 1 and 2,000 comment items.');
  // An unsaved layout has no matching PDF revision ID. Keep a review instruction outside the XFDF elements.
  const placement = placementNeedsReview ? '<?' + placementInstruction + ' check?>\n' : '';
  const header = xfdfDeclaration + placement + '<xfdf xmlns="' + xfdfNamespace + '" xml:space="preserve">\n';
  const annots = rows.map((row) => {
    const { kind, contents, modifiedAt, createdAt, strokes, ...properties } = row;
    if (!reviewKinds.has(kind)) throw new Error('The selected comment type cannot be represented.');
    const fields = attrs({ ...properties, date: dateAttribute(modifiedAt), creationdate: dateAttribute(createdAt) });
    const text = contents ? '<contents>' + xml(contents) + '</contents>' : '';
    const ink = strokes?.length ? '<inklist>' + strokes.map((value) => '<gesture>' + xml(value) + '</gesture>').join('') + '</inklist>' : '';
    return '<' + kind + fields + '>' + text + ink + '</' + kind + '>';
  }).join('\n');
  const file = '<f' + attrs({ href: xmlName(filename) }) + '/>\n';
  const id = placementNeedsReview ? null : reviewDocumentId(documentId);
  const revised = reviewDocumentId(revisionId) ?? id;
  const ids = id ? '<ids original="' + id + '" modified="' + revised + '"/>\n' : '';
  const blob = new Blob([header, file, ids, '<annots>\n', annots, '\n</annots>\n</xfdf>\n'], { type: xfdfMime });
  if (blob.size > reviewFileLimit) throw new Error(sizeError);
  return blob;
}
