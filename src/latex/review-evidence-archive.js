import { decodeEvidenceRecords, evidenceArchiveBytes, fitSourceCrops, publicationEvidenceRecord } from '../evidence/evidence-archive.js';
import { anchorSourceRange, engines, projectPath, textByteLimit, textFile, texFile } from './project.js';
import { sha256 } from './reviewExchange.js';

const format = 'strata-latex-review-evidence';
const encoder = new TextEncoder();
const digest = /^[a-f\d]{64}$/u;
const revision = /^sha256:[a-f\d]{64}$/u;

export function reviewEvidenceDigest(value) {
  return sha256(encoder.encode(value));
}

export function reviewReferenceDigest(reference, rendered) {
  return reference && rendered ? reviewEvidenceDigest(JSON.stringify([reference, rendered])) : null;
}

export function originalReview(note) {
  const { name, pages } = note.manuscript;
  return note.origin ?? { name, pages, revision: note.target.revision, location: note.target };
}

export function readReviewEvidence(data) {
  if (data?.format !== format || data.version !== 1 || !Array.isArray(data.bindings) ||
      encoder.encode(JSON.stringify(data)).byteLength > evidenceArchiveBytes) {
    throw new Error('This review ZIP has an invalid or oversized manuscript evidence record.');
  }
  const { main, engine, name, pages, revision: compiled } = data.manuscript ?? {};
  if (!texFile(main) || projectPath(main) !== main || !engines.includes(engine) || typeof name !== 'string' ||
      !name || name.length > 500 || !Number.isSafeInteger(pages) || pages < 1 ||
      typeof compiled !== 'string' || !revision.test(compiled)) {
    throw new Error('This review ZIP has an invalid manuscript version.');
  }
  const records = decodeEvidenceRecords(data.records, 2, pages);
  const current = new Map(records.filter(({ historical }) => !historical).map((record) => [record.id, record]));
  const bindings = data.bindings.map((binding) => {
    const { id, path, fileDigest, from, to, referenceDigest } = binding ?? {};
    const record = current.get(id);
    if (!record || !textFile(path) || projectPath(path) !== path || typeof fileDigest !== 'string' || !digest.test(fileDigest) ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to > textByteLimit ||
        (record.evidence.citation ? typeof referenceDigest !== 'string' || !digest.test(referenceDigest) : referenceDigest !== undefined)) {
      throw new Error('This review ZIP has an invalid TeX evidence range.');
    }
    current.delete(id);
    return { id, path, fileDigest, from, to, ...(referenceDigest && { referenceDigest }) };
  });
  if (current.size) throw new Error('A current evidence record needs a TeX source range.');
  return { format, version: 1, manuscript: { main, engine, name, pages, revision: compiled }, records, bindings };
}

export function makeReviewEvidence(manuscript, records, bindings) {
  return readReviewEvidence(fitSourceCrops({ format, version: 1, manuscript, records, bindings }));
}

export async function sealReviewEvidence({ manuscript, project, entries }, signal) {
  const digests = new Map();
  const records = [];
  const bindings = [];
  for (const { note, range } of entries) {
    signal?.throwIfAborted();
    if (!range) {
      const origin = originalReview(note);
      records.push(publicationEvidenceRecord({ ...note, origin, target: origin.location, historical: true }));
      continue;
    }
    const { reference, renderedReference } = note.manuscript;
    const referenceDigest = note.evidence.citation && (note.manuscript.referenceDigest ??
      await reviewReferenceDigest(reference, renderedReference));
    if (!digests.has(range.path)) digests.set(range.path, await reviewEvidenceDigest(project.files[range.path]));
    const { path, from, to } = range;
    bindings.push({ id: note.id, path, from, to, fileDigest: digests.get(path), ...(referenceDigest && { referenceDigest }) });
    records.push(publicationEvidenceRecord(note));
  }
  signal?.throwIfAborted();
  return makeReviewEvidence(manuscript, records, bindings);
}

export async function restoreReviewEvidence(data, doc, files) {
  const { manuscript, records, bindings } = data;
  const sources = new Map();
  const ranges = new Map(bindings.map((binding) => [binding.id, binding]));
  return Promise.all(records.map(async ({ id, label, text, location, evidence, origin, historical }) => {
    const binding = ranges.get(id);
    let anchor;
    if (binding && files.has(binding.path)) {
      if (!sources.has(binding.path)) {
        const source = files.get(binding.path).toString();
        sources.set(binding.path, reviewEvidenceDigest(source).catch(() => null).then((hash) => ({ source, hash })));
      }
      const { source, hash } = await sources.get(binding.path);
      if (hash === binding.fileDigest && binding.to <= source.length) {
        anchor = anchorSourceRange(files, { path: binding.path, from: binding.from, raw: source.slice(binding.from, binding.to) });
      }
    }
    const target = { kind: 'pdf', documentId: doc.guid, revision: historical ? origin.revision : manuscript.revision, ...location };
    return { id, label, text, target, evidence, origin, manuscript: { ...manuscript, anchor,
      referenceDigest: binding?.referenceDigest, imported: true } };
  }));
}
