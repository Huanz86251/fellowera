import { encodePageKey } from '@embedpdf/engine-core';
import { annotationKey, pdfRectOf } from '@embedpdf/engine-core/public';
import { caseFold } from '../shared/case-offset.js';
import { pdfBase, portableFilePart, writePdfBatchZip } from './compression-archive.js';

const MiB = 1024 * 1024;
export const attachmentLimits = Object.freeze({ file: 64 * MiB, batch: 160 * MiB, count: 32, preview: 8 * MiB, text: 64 * 1024 });
export const attachmentLimitNotice = ['最多 32 个文件，单个 64 MiB，合计 160 MiB。', 'Up to 32 files, 64 MiB each and 160 MiB combined.'];

export function attachmentName(value) {
  const leaf = String(value ?? '').split(/[\\/]/u).at(-1);
  const suffix = /(\.[a-z0-9_-]{1,24})$/iu.exec(leaf ?? '')?.[0] ?? '';
  const base = portableFilePart(suffix ? leaf.slice(0, -suffix.length) : leaf ?? '', 'attachment');
  return base + suffix;
}

const nameKey = (name) => name.normalize('NFKC').toLowerCase();

export function uniqueAttachmentName(value, names) {
  const filename = attachmentName(value);
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const suffix = dot > 0 ? filename.slice(dot) : '';
  let chosen = filename;
  for (let serial = 2; names.has(nameKey(chosen)); serial++) chosen = stem + ' (' + serial + ')' + suffix;
  names.add(nameKey(chosen));
  return chosen;
}

export function stagePdfAttachments(files, rows, pinned) {
  if (files.length > attachmentLimits.count || files.some(({ file }) => file.size > attachmentLimits.file) ||
      files.reduce((sum, { file }) => sum + file.size, 0) > attachmentLimits.batch) {
    throw new RangeError(attachmentLimitNotice[1]);
  }
  const names = new Set(rows.filter(({ kind }) => kind === (pinned ? 'pin' : 'document'))
    .flatMap(({ name, ref }) => [name, ref.key].filter(Boolean)).map(nameKey));
  return files.map(({ file, description }) => ({ file, description, name: uniqueAttachmentName(file.name, names) }));
}

function rowIdentity(item) {
  return item.kind === 'document' ? 'document:' + item.ref.key : 'pin:' + annotationKey(item.ref);
}

export function projectPdfAttachments(named, annotations, pages) {
  const index = new Map(pages.map((page) => [encodePageKey(page.ref), page]));
  const document = named.map((item) => ({ ...item, kind: 'document', key: rowIdentity({ ...item, kind: 'document' }) }));
  const pins = annotations.flatMap((annotation) => {
    if (annotation.subtype !== 'file-attachment' || !annotation.file) return [];
    const page = index.get(encodePageKey(annotation.page));
    if (!page) return [];
    const rect = annotation.rect;
    const raw = rect && page.pdfCropBox ? pdfRectOf(rect, page.pdfCropBox) : null;
    return [{ ...annotation.file, ref: annotation.ref, annotationName: annotation.nm, page: page.index + 1, placement: rect,
      rectangle: raw && [raw.left, raw.bottom, raw.right, raw.top], kind: 'pin',
      locked: annotation.locked || annotation.readOnly || annotation.lockedContents, key: rowIdentity({ ...annotation, kind: 'pin' }) }];
  });
  return [...document, ...pins.sort((a, b) => a.page - b.page)];
}

export function resolveDocumentAttachmentNames(rows, documentNames, pending) {
  if (!pending && !documentNames?.length) return rows;
  const confirmed = new Map(documentNames?.map(({ key, nativeName }) => [key, nativeName]));
  if (confirmed.size) {
    const seen = new Set();
    for (const row of rows) {
      if (row.kind !== 'document' || !confirmed.has(row.ref.key)) continue;
      if (seen.has(row.ref.key)) confirmed.delete(row.ref.key);
      else seen.add(row.ref.key);
    }
  }
  return rows.flatMap((row) => {
    if (row.kind !== 'document' || row.name === row.ref.key || !/^(?:\u00fe\u00ff|\u00ef\u00bb\u00bf)/u.test(row.name)) return [row];
    if (pending) return [];
    return [confirmed.get(row.ref.key) === row.name ? { ...row, name: row.ref.key } : row];
  });
}

export function filterPdfAttachments(rows, query, kind) {
  const normalize = (part) => caseFold(String(part ?? '').normalize('NFKC')).normalize('NFKC');
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  return rows.filter((row) => (!kind || row.kind === kind) && terms.every((term) =>
    [row.name, row.description, row.mimeType, row.page, row.relationship].some((field) => normalize(field).includes(term))));
}

export function canReadAttachment(row) {
  return row.sizeBytes == null || row.sizeBytes <= attachmentLimits.file;
}

export function attachmentPreviewType(filename, data) {
  const type = filename.split('.').at(-1)?.toLowerCase();
  const begins = (...signature) => signature.every((byte, index) => data[index] === byte);
  if (begins(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (begins(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)) return 'image/png';
  if (begins(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (['txt', 'csv', 'tsv', 'md', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'log'].includes(type)) return 'text/plain';
  return null;
}

export const attachmentArchiveName = (filename) => pdfBase(filename) + ' - attachments.zip';

export async function makeAttachmentArchive(rows, read, signal, progress) {
  if (rows.length > attachmentLimits.count) throw new Error('Select up to 32 attachments per ZIP.');
  const names = new Set();
  let used = 0;
  async function* files() {
    for (const row of rows) {
      signal.throwIfAborted();
      const bytes = await read(row, signal);
      used += bytes.byteLength;
      if (used > attachmentLimits.batch) throw new Error('The selected attachments exceed 160 MiB after decoding.');
      yield { name: uniqueAttachmentName(row.name, names), blob: new Blob([bytes]) };
    }
  }
  return writePdfBatchZip(files(), signal, progress);
}
