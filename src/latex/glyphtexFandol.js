import { pinnedTexLiveArchives } from './texlive-packages.js';

export const glyphtexFandolArchiveBytes = 21_582_588;
const tarBytes = 34_918_400;
// Exact content ranges in the SHA-256-pinned TeX Live Fandol archive.
const faces = new Map([
  ['FandolFang-Regular.otf', [40_448, 6_961_384]],
  ['FandolHei-Bold.otf', [7_002_624, 3_581_972]],
  ['FandolHei-Regular.otf', [10_585_600, 5_808_908]],
  ['FandolKai-Regular.otf', [16_395_264, 7_790_552]],
  ['FandolSong-Bold.otf', [24_186_368, 5_777_588]],
  ['FandolSong-Regular.otf', [29_964_800, 4_947_904]],
]);

export function missingGlyphtexFandol({ status, missingFiles }, log) {
  if (status !== 'failed') return;
  const message = log.replace(/^[ \t]*\(fontspec\)[ \t]*/gmu, ' ');
  const match = /^!\s*Package fontspec Error:\s*The font\s+"([^"\r\n]+)"\s+cannot be found\b/mu.exec(message);
  if (!match) return;
  const name = match[1].endsWith('.otf') ? match[1] : match[1] + '.otf';
  if (!faces.has(name)) return;
  // CTeX supplies Extension=.otf even when fontspec prints only the face name.
  if (missingFiles.includes(name) || /\((?:[^\s()]*\/)?ctex-fontset-fandol\.def(?=[\s)])/u.test(log)) {
    return name;
  }
}

const archiveError = () => new Error('Could not verify the local Fandol font archive.');

async function verifiedArchive(response) {
  if (response.status !== 200 || response.headers.has('Content-Range') || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw archiveError();
  }
  const bytes = new Uint8Array(glyphtexFandolArchiveBytes);
  const reader = response.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) throw archiveError();
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (length !== bytes.length) throw archiveError();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== pinnedTexLiveArchives.fandol) {
    throw archiveError();
  }
  return bytes;
}

export async function unpackGlyphtexFandol(response, decoderUrl) {
  const archive = await verifiedArchive(response);
  await import(/* @vite-ignore */ decoderUrl.href);
  const XzStream = globalThis.xzwasm?.XzReadableStream;
  if (!XzStream) throw new Error('Could not load the local Fandol archive decoder.');
  const input = new ReadableStream({
    start(controller) { controller.enqueue(archive); controller.close(); },
  });
  const reader = new XzStream(input).getReader();
  const ranges = Array.from(faces, ([name, [offset, size]]) => ({ name, offset, bytes: new Uint8Array(size) }));
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const end = offset + value.length;
      if (end > tarBytes) throw archiveError();
      // The decoder reuses output views. Copy only the pinned OpenType ranges.
      for (const face of ranges) {
        const from = Math.max(offset, face.offset);
        const to = Math.min(end, face.offset + face.bytes.length);
        if (from < to) face.bytes.set(value.subarray(from - offset, to - offset), from - face.offset);
      }
      offset = end;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (offset !== tarBytes) throw archiveError();
  return new Map(ranges.map(({ name, bytes }) => [name, bytes]));
}
