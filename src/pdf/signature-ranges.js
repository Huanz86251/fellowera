export const signatureLimit = 32;
const signedByteLimit = 128 * 1024 * 1024;
const contentsLimit = 2 * 1024 * 1024;
const latin = new TextDecoder('latin1');
const pdfSpace = /[\0\t\n\f\r ]/g;

export function signedRange(ranges, size) {
  if (!Array.isArray(ranges) || ranges.length !== 4 || !ranges.every(Number.isSafeInteger)) return { issue: 'range' };
  const [first, gapStart, gapEnd, remaining] = ranges;
  if (first !== 0 || gapStart <= 0 || gapEnd <= gapStart || remaining <= 0 || gapEnd > size - remaining) return { issue: 'range' };
  if (gapEnd - gapStart > contentsLimit || gapStart + remaining > signedByteLimit) return { issue: 'size' };
  return { gapStart, gapEnd, remaining, end: gapEnd + remaining };
}

export async function retainsSignedPrefix(file, bytes, signal) {
  if (bytes.length < file.size) return false;
  const chunkSize = 2 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    signal.throwIfAborted();
    const original = new Uint8Array(await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer());
    if (!original.every((byte, index) => byte === bytes[offset + index])) return false;
  }
  signal.throwIfAborted();
  return true;
}

export function appendedRevisionPath(snapshot, base, prefixSize, size) {
  if (!snapshot.chainValid) return null;
  const [original, ...appended] = snapshot.revisions.slice(base.index);
  if (original?.index !== base.index || original.xrefOffset !== base.xrefOffset || original.end !== base.end || !appended.length) {
    return null;
  }
  let prior = original;
  for (const next of appended) {
    if (![next.index, next.xrefOffset, next.end].every(Number.isSafeInteger) || next.index !== prior.index + 1 ||
        next.xrefOffset < Math.max(prefixSize, prior.end) || next.end <= next.xrefOffset || next.end > size) return null;
    prior = next;
  }
  return appended;
}

function hexMatches(text, contents) {
  if (!/^<[\da-fA-F\0\t\n\f\r ]+>$/.test(text)) return false;
  const hex = text.slice(1, -1).replace(pdfSpace, '');
  if (hex.length !== contents.length * 2) return false;
  for (let index = 0; index < contents.length; index++) {
    if (contents[index] !== Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)) return false;
  }
  return true;
}

export async function verifiedByteSpans(file, range, payload) {
  if (!payload || payload.data?.length !== 2 || !(payload.pkcs7 instanceof Uint8Array)) return null;
  const { gapStart, gapEnd, remaining, end } = range;
  const [first, last] = payload.data;
  if (!(first instanceof Uint8Array) || !(last instanceof Uint8Array) || first.length !== gapStart || last.length !== remaining) return null;

  // The sole excluded range must be the PDF signature value, in this revision's original bytes.
  const preceding = latin.decode(first.subarray(Math.max(0, first.length - 1024)));
  const match = /\/([\w#]+)(?:[\0\t\n\f\r ]|%[^\r\n]*(?:\r\n?|\n))*$/.exec(preceding);
  if (!match || match[1].replace(/#([\da-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))) !== 'Contents') return null;
  const gap = latin.decode(await file.slice(gapStart, gapEnd).arrayBuffer());
  if (!hexMatches(gap, payload.pkcs7)) return null;

  const tail = latin.decode(last.subarray(Math.max(0, last.length - 64 * 1024)));
  const trailer = /(?:^|[\r\n])startxref[\t ]*(?:\r\n?|\n)[\t ]*(\d+)[\t ]*(?:\r\n?|\n)%%EOF[\0\t\n\f\r ]*$/.exec(tail);
  if (!trailer || +trailer[1] < 1 || +trailer[1] >= end) return null;
  const offset = Number(trailer[1]);
  const xref = latin.decode(await file.slice(offset, Math.min(end, offset + 2048)).arrayBuffer());
  if (!/^xref[\0\t\n\f\r ]/.test(xref) && !/^\d+\s+\d+\s+obj\s*<<[\s\S]*?\/Type\s*\/XRef\b/.test(xref)) return null;

  const bytes = new Uint8Array(first.length + last.length);
  bytes.set(first);
  bytes.set(last, first.length);
  return bytes.buffer;
}
export function matchSignedRevisions(snapshot, verified) {
  if (!snapshot.chainValid) return new Map();
  const ranges = new Map();
  for (const native of snapshot.signatures) {
    if (!native.signed || native.coverage !== 'whole-revision' || !native.byteRange) continue;
    const end = snapshot.revisions[native.revisionIndex]?.end;
    if (!Number.isSafeInteger(end)) continue;
    const key = native.byteRange.join(':') + ':' + end;
    ranges.set(key, ranges.has(key) ? null : native);
  }
  const seen = new Set();
  const matched = new Map();
  for (const { signature, integrity, signedEnd } of verified) {
    if (integrity !== 'verified' || !signature.byteRange) continue;
    const native = ranges.get(signature.byteRange.join(':') + ':' + signedEnd);
    if (!native) continue;
    if (seen.has(native)) {
      matched.delete(native);
    } else {
      seen.add(native);
      matched.set(native, signature.id);
    }
  }
  return new Map([...matched].map(([native, id]) => [id, native]));
}
