import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
import { inflateBounded } from './stream-predictors.js';
import { walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;
const fontKeys = ['FontFile', 'FontFile2', 'FontFile3'].map(name);
const unsupported = ['F', 'FFilter', 'FDecodeParms', 'DecodeParms', 'DP'].map(name);
const privateKeys = ['StructParent', 'StructParents', 'OPI', 'OC', 'Metadata', 'PieceInfo', 'Alternates', 'ID', 'Name'].map(name);
const decodeLimit = 16 * 1024 * 1024;

// Only unpack an ordinary low-compression zlib stream. Native inflate checks
// the end marker and checksum. Leave corrupt or oversized inputs unchanged.
async function unpack(bytes, budget) {
  if (typeof DecompressionStream !== 'function' || (bytes[1] >> 6) >= 2) return;
  const limit = Math.min(decodeLimit, budget.remaining);
  try {
    const inflated = await inflateBounded(bytes, limit, false);
    budget.remaining -= inflated.length;
    return inflated;
  } catch {
    budget.remaining -= limit;
  }
}

// Limit sharing to identical, self-contained image and font programs. Font
// dictionaries and text mappings stay independent. A hash is only a bucket
// key; the complete bytes and dictionaries must also compare equal.
function shareIdenticalPrograms(context, entries) {
  const buckets = new Map(), replacements = new Map();
  for (const [ref, stream, role] of entries) {
    const { dict } = stream;
    if (privateKeys.some((key) => dict.has(key)) || unsupported.some((key) => dict.has(key))) continue;
    const bytes = stream.getContents();
    if (bytes.length < 256) continue;
    const keys = dict.keys().filter((key) => key !== name('Length')).sort();
    const dictionary = keys.map((key) => [key.toString(), dict.get(key).toString()]);
    let hash = 0;
    for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
    const key = JSON.stringify([role, bytes.length, hash, dictionary]);
    const match = buckets.get(key);
    if (!match) buckets.set(key, { ref, bytes });
    else if (bytes.every((byte, i) => byte === match.bytes[i])) replacements.set(ref, match.ref);
  }
  if (!replacements.size) return 0;
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFDict) {
      for (const [key, value] of object.entries()) {
        if (replacements.has(value)) object.set(key, replacements.get(value));
      }
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) {
        if (replacements.has(object.get(i))) object.set(i, replacements.get(object.get(i)));
      }
    }
  }, context.enumerateIndirectObjects().map(([, object]) => object));
  for (const ref of replacements.keys()) context.delete(ref);
  return replacements.size;
}

export async function packPdfStreams(pdf, stats) {
  const { context } = pdf;
  const content = new Set(), fonts = new Set();
  // Some generators wrap an existing /Contents array in another array.
  // Preserve the graph while packing each reachable drawing stream once.
  const pending = pdf.getPages().map(({ node }) => node.Contents());
  while (pending.length) {
    const value = context.lookup(pending.pop());
    if (!value || content.has(value)) continue;
    content.add(value);
    if (value instanceof PDFArray) for (const child of value.asArray()) pending.push(child);
  }
  const reachable = walkPdfObjects(context, (object) => {
    if (!(object instanceof PDFDict)) return;
    for (const key of fontKeys) {
      const ref = object.get(key);
      if (ref instanceof PDFRef) fonts.add(ref);
    }
  });
  const programs = [];
  const budget = { remaining: 64 * 1024 * 1024 };
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || !reachable.has(ref)) continue;
    const { dict } = object;
    const kind = dict.lookup(name('Subtype'));
    if (kind === name('Image')) {
      programs.push([ref, object, 'image']);
      continue;
    }
    const font = fonts.has(ref);
    if (!font && !content.has(object) && kind !== name('Form')) continue;
    if (unsupported.some((key) => dict.has(key))) continue;
    const filter = dict.lookup(name('Filter'));
    if (filter && filter !== name('FlateDecode')) continue;
    const bytes = object.getContents();
    if (bytes.length >= 128 && bytes.length <= budget.remaining) {
      try {
        const raw = filter ? await unpack(bytes, budget) : bytes;
        if (raw && !filter) budget.remaining -= raw.length;
        if (raw) {
          const packed = context.flateStream(raw).getContents();
          if (packed.length + (filter ? 0 : 32) < bytes.length) {
            const copy = dict.clone(context);
            copy.set(name('Filter'), name('FlateDecode'));
            context.assign(ref, PDFRawStream.of(copy, packed));
            stats.packedStreams = (stats.packedStreams ?? 0) + 1;
          }
        }
      } catch { /* Keep the original on unsupported data or runtime limits. */ }
    }
    if (font) programs.push([ref, context.lookup(ref), 'font']);
  }
  const shared = shareIdenticalPrograms(context, programs);
  if (shared) stats.sharedPrograms = shared;
}
