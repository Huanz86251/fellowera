import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { attachmentLimits, attachmentName } from './pdf-attachments.js';
import { evidenceArchiveBytes, isEvidenceArchiveName } from '../evidence/evidence-archive.js';
import { decodePdfTextString, pdfHexString, pdfTreePairs, prunePdfObjects, walkPdfObjects } from './pdf-object-graph.js';
import { embeddedFileStreams } from './privacy-structure.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const text = (value, utf8) => value instanceof PDFName ? value.decodeText() : decodePdfTextString(value, utf8) ?? '';
const getText = (dictionary, key, utf8) => text(dictionary.lookup(name(key)), utf8);
const legacyFilenameDecoder = new TextDecoder('utf-16be', { fatal: true });
const utf8FilenameDecoder = new TextDecoder('utf-8', { fatal: true });
const legacyFilenameSourceLimit = 4096;
const alternativeFileNames = ['UF', 'Unix', 'Mac', 'DOS', 'FS'].map(name);
const boundedText = (value) => (value instanceof PDFString || value instanceof PDFHexString) &&
  value.asString().length <= legacyFilenameSourceLimit;

function nameSlots(pdf) {
  const names = pdf.catalog.lookup(name('Names'));
  return pdfTreePairs(names instanceof PDFDict ? names.lookup(name('EmbeddedFiles')) : null, 'Names', 24_000);
}

function fileSpecName(spec, utf8, key) {
  const unicode = getText(spec, 'UF', utf8);
  if (unicode) return unicode;
  // /F is a byte string. Only treat it as UTF-8 when the index independently confirms the name.
  const fallback = spec.lookup(name('F'));
  return utf8 && key && text(fallback, true) === key ? key : text(fallback);
}

function documentNameRecovery(pdf, slots) {
  const entries = new Map();
  const allowUtf8 = pdfVersion(pdf) >= 2;
  for (const [rawKey, ref] of slots) {
    if (!boundedText(rawKey)) continue;
    const key = decodePdfTextString(rawKey, allowUtf8);
    if (!key) continue;
    if (entries.has(key)) {
      entries.set(key, null);
      continue;
    }
    entries.set(key, null);
    const spec = pdf.context.lookup(ref);
    if (!(spec instanceof PDFDict) || spec.get(name('Type')) !== name('Filespec') ||
        alternativeFileNames.some((entry) => spec.get(entry, true) !== undefined)) continue;
    const raw = spec.get(name('F'), true);
    if (!boundedText(raw)) continue;
    const string = raw instanceof PDFHexString ? pdfHexString(raw.asString()) : raw;
    if (string instanceof PDFHexString && !/^(?:[0-9a-f]{2})+$/iu.test(string.asString())) continue;
    const bytes = string.asBytes();
    const utf8 = allowUtf8 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    if (!utf8 && (bytes.length < 4 || bytes.length % 2 || bytes[0] !== 0xfe || bytes[1] !== 0xff)) continue;
    try {
      // The author stored the same name as a PDF text string and as the native index key.
      const decoder = utf8 ? utf8FilenameDecoder : legacyFilenameDecoder;
      if (decoder.decode(bytes) !== key || /[\x00-\x1f\x7f]/u.test(key)) continue;
    } catch { continue; }
    const resources = spec.lookup(name('EF'));
    const embedded = resources instanceof PDFDict && resources.lookup(name('F'));
    if (!(embedded instanceof PDFStream) || embedded.dict.get(name('Type')) !== name('EmbeddedFile')) continue;
    const firstNul = bytes.indexOf(0);
    const nativeName = String.fromCharCode(...bytes.subarray(0, firstNul < 0 ? bytes.length : firstNul));
    if (nativeName !== key) entries.set(key, { key, nativeName });
  }
  return [...entries.values()].filter(Boolean);
}

function detachEmbeddedFiles(pdf, names) {
  const remaining = names.clone();
  remaining.delete(name('EmbeddedFiles'));
  if (remaining.keys().length) pdf.catalog.set(name('Names'), remaining);
  else pdf.catalog.delete(name('Names'));
  prunePdfObjects(pdf.context);
}

const treeKeys = new Set(['Kids', 'Names', 'Limits'].map(name));

function removeNestedEmbeddedFiles(pdf, keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 24_000) return false;
  const pendingKeys = new Set(keys);
  if (pendingKeys.size !== keys.length) return false;
  const names = pdf.catalog.lookup(name('Names'));
  const root = names instanceof PDFDict && names.lookup(name('EmbeddedFiles'));
  if (!(root instanceof PDFDict) || !root.has(name('Kids'))) return false;
  const nodes = [root];
  const seen = new Set();
  const utf8 = pdfVersion(pdf) >= 2;
  while (nodes.length) {
    const node = nodes.pop();
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size >= 24_000 ||
        node.keys().some((key) => !treeKeys.has(key))) return false;
    seen.add(node);
    const children = node.lookup(name('Kids'));
    if (node.has(name('Kids'))) {
      if (node.has(name('Names')) || !(children instanceof PDFArray) || !children.size() ||
          nodes.length + seen.size + children.size() > 24_000) return false;
      for (const child of children.asArray()) nodes.push(pdf.context.lookup(child));
      continue;
    }
    const entries = node.lookup(name('Names'));
    if (!(entries instanceof PDFArray) || !entries.size() || entries.size() % 2 ||
        entries.size() / 2 > pendingKeys.size) return false;
    for (let index = 0; index < entries.size(); index += 2) {
      const key = decodePdfTextString(entries.lookup(index), utf8);
      const spec = entries.lookup(index + 1);
      if (key === undefined || !pendingKeys.delete(key) || !(spec instanceof PDFDict) || !embeddedResource(spec)) return false;
    }
  }
  if (pendingKeys.size) return false;
  detachEmbeddedFiles(pdf, names);
  return true;
}

function clearLegacyEmptyKidsIndex(pdf) {
  const names = pdf.catalog.lookup(name('Names'));
  const tree = names instanceof PDFDict && names.lookup(name('EmbeddedFiles'));
  const kids = tree instanceof PDFDict && tree.lookup(name('Kids'));
  if (!(kids instanceof PDFArray) || kids.size() || tree.keys().length !== 1) return false;
  detachEmbeddedFiles(pdf, names);
  return true;
}

function clearEmptyEmbeddedFiles(pdf) {
  const names = pdf.catalog.lookup(name('Names'));
  const tree = names instanceof PDFDict && names.lookup(name('EmbeddedFiles'));
  if (!(tree instanceof PDFDict)) return false;
  const entries = tree.lookup(name('Names'));
  const children = tree.lookup(name('Kids'));
  if (!(entries instanceof PDFArray) || entries.size() ||
      children && (!(children instanceof PDFArray) || children.size()) ||
      tree.keys().some((key) => ![name('Names'), name('Kids'), name('Limits')].includes(key))) return false;
  detachEmbeddedFiles(pdf, names);
  return true;
}

function pageSlots(pdf) {
  return pdf.getPages().map(({ node }, index) => ({
    node, number: index + 1, annotations: node.Annots()?.asArray().flatMap((raw) => {
      const dictionary = pdf.context.lookup(raw);
      if (!(dictionary instanceof PDFDict)) return [];
      return [{ raw, dictionary }];
    }) ?? [],
  }));
}

function embeddedResource(spec) {
  const ef = spec.lookup(name('EF'));
  if (!(ef instanceof PDFDict)) return null;
  for (const key of ['UF', 'F', 'DOS', 'Mac', 'Unix']) {
    const stream = ef.lookup(name(key));
    if (stream instanceof PDFStream) return stream;
  }
  return null;
}

export function associatedAttachmentObjects(pdf, slots = nameSlots(pdf)) {
  const utf8 = pdfVersion(pdf) >= 2;
  const registered = new Set(slots.map(([, raw]) => pdf.context.lookup(raw)));
  const ownersToPage = new Map();
  for (const page of pageSlots(pdf)) {
    ownersToPage.set(page.node, page.number);
    for (const { dictionary } of page.annotations) {
      ownersToPage.set(dictionary, page.number);
      if (dictionary.get(name('Subtype')) === name('FileAttachment')) registered.add(dictionary.lookup(name('FS')));
    }
  }
  const indexed = new Map();
  let visited = 0;
  walkPdfObjects(pdf.context, (owner) => {
    if (++visited > 250_000) throw new Error('The PDF has too many objects for scanning associated files.');
    if (!(owner instanceof PDFDict)) return;
    const list = owner.lookup(name('AF'));
    if (!(list instanceof PDFArray)) return;
    for (const raw of list.asArray()) {
      const spec = pdf.context.lookup(raw);
      if (!(spec instanceof PDFDict) || registered.has(spec) || !embeddedFileStreams(spec).next().value) continue;
      const stream = embeddedResource(spec);
      if (!stream) continue;
      let entry = indexed.get(spec);
      if (!entry) {
        if (indexed.size >= 2_000) throw new Error('The PDF lists over 2,000 associated files.');
        const params = stream.dict.lookup(name('Params'));
        const length = params instanceof PDFDict ? params.lookup(name('Size')) : null;
        entry = {
          stream, contexts: new Set(), row: {
            key: 'associated:' + (raw instanceof PDFRef ? raw.tag : 'direct:' + indexed.size),
            kind: 'associated', relationship: getText(spec, 'AFRelationship'),
            name: fileSpecName(spec, utf8) || 'Associated attachment',
            description: getText(spec, 'Desc', utf8), mimeType: getText(stream.dict, 'Subtype'),
            sizeBytes: length instanceof PDFNumber ? length.asNumber() : null,
          },
        };
        indexed.set(spec, entry);
      }
      entry.contexts.add(ownersToPage.get(owner) ?? null);
    }
  });
  return [...indexed.values()].map(({ stream, row, contexts }) => {
    const pages = [...contexts].filter((value) => value != null).sort((a, b) => a - b);
    return { stream, row: { ...row, page: pages[0], pages } };
  });
}

export function setAttachmentMetadata(pdf, target, changes) {
  const utf8 = pdfVersion(pdf) >= 2;
  let spec;
  if (target.kind === 'document') {
    const matching = nameSlots(pdf).filter(([key]) => text(key, utf8) === target.ref.key);
    if (matching.length === 1) spec = pdf.context.lookup(matching[0][1]);
  } else if (target.kind === 'pin') {
    const entries = (pageSlots(pdf)[target.page - 1]?.annotations ?? [])
      .filter(({ dictionary }) => dictionary.get(name('Subtype')) === name('FileAttachment'));
    const named = target.annotationName && entries.filter(({ dictionary }) => getText(dictionary, 'NM', utf8) === target.annotationName);
    const location = named?.length === 1 ? named[0] : entries.find(({ raw }) =>
      raw instanceof PDFRef && raw.objectNumber === target.ref.objectNumber);
    spec = location?.dictionary.lookup(name('FS'));
  }
  if (!(spec instanceof PDFDict) || !embeddedResource(spec) ||
      fileSpecName(spec, utf8, target.kind === 'document' ? target.ref.key : undefined) !== target.name) {
    throw new Error('The attachment changed. Reopen the list before editing its details.');
  }
  if (changes.name !== target.name) {
    const filename = attachmentName(changes.name);
    spec.set(name('UF'), PDFHexString.fromText(filename));
    spec.set(name('F'), PDFHexString.fromText(filename));
  }
  if (changes.description) spec.set(name('Desc'), PDFHexString.fromText(changes.description));
  else spec.delete(name('Desc'));
}

export async function readAssociatedAttachment(stream, limit = attachmentLimits.file) {
  const filter = stream.dict.lookup(name('Filter'));
  const filters = filter instanceof PDFArray ? filter.asArray().map((item) => stream.dict.context.lookup(item)) : [filter].filter(Boolean);
  const compressed = stream.getContents();
  if (!filters.length) {
    if (compressed.byteLength > limit) throw new Error('The attachment exceeds 64 MiB.');
    return compressed.slice();
  }
  const decodeParams = stream.dict.lookup(name('DecodeParms'));
  const params = decodeParams instanceof PDFArray ? decodeParams.lookup(0) : decodeParams;
  const predictor = params instanceof PDFDict ? params.lookup(name('Predictor')) : null;
  if (filters.length !== 1 || filters[0] !== name('FlateDecode') || predictor instanceof PDFNumber && predictor.asNumber() !== 1) {
    throw new Error('This associated file uses an unsupported data filter.');
  }
  const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const parts = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error('The attachment exceeds 64 MiB after decoding.');
      parts.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

export async function attachmentObjectTask(action, { file, target, changes }) {
  if (file.size > 128 * 1024 * 1024) throw new Error('Scanning PDF file specifications supports PDFs up to 128 MiB.');
  const legacyEmptyIndex = action === 'clear-legacy-empty-kids';
  if (legacyEmptyIndex || action === 'remove-nested-embedded-files') {
    const source = await loadRewritablePdf(await file.arrayBuffer()).catch(() => null);
    if (source?.status !== 'ready') return {};
    const { pdf } = source;
    const changed = legacyEmptyIndex ? clearLegacyEmptyKidsIndex(pdf) : removeNestedEmbeddedFiles(pdf, target);
    return changed ? { bytes: await saveRewritablePdf(pdf) } : {};
  }
  const writing = action === 'metadata' || action === 'clear-empty-embedded-files';
  const { status, pdf } = await loadRewritablePdf(await file.arrayBuffer(), { inspectSigned: !writing });
  if (!pdf) throw new Error('This PDF does not allow rewriting its attachment details.');
  if (action === 'clear-empty-embedded-files') {
    return clearEmptyEmbeddedFiles(pdf) ? { bytes: await saveRewritablePdf(pdf) } : {};
  }
  if (action === 'read-evidence') {
    if (!isEvidenceArchiveName(target)) throw new Error('The PDF has no FellowEra evidence archive name.');
    const utf8 = pdfVersion(pdf) >= 2;
    const matches = nameSlots(pdf).filter(([key]) => text(key, utf8) === target);
    const spec = matches.length === 1 && pdf.context.lookup(matches[0][1]);
    const stream = spec instanceof PDFDict && embeddedResource(spec);
    if (!stream) throw new Error('The evidence attachment is missing or ambiguous.');
    return { bytes: await readAssociatedAttachment(stream, evidenceArchiveBytes) };
  }
  if (action === 'metadata') {
    if (status !== 'ready') throw new Error('This PDF does not allow rewriting its attachment details.');
    setAttachmentMetadata(pdf, target, changes);
    return { bytes: await saveRewritablePdf(pdf) };
  }
  const slots = nameSlots(pdf);
  const items = associatedAttachmentObjects(pdf, slots);
  if (action === 'list') return { rows: items.map(({ row }) => row), documentNames: documentNameRecovery(pdf, slots) };
  if (action !== 'read') throw new Error('Unknown attachment operation.');
  const found = items.find(({ row }) => row.key === target.key);
  if (!found) throw new Error('The associated file is no longer available.');
  return { bytes: await readAssociatedAttachment(found.stream) };
}
