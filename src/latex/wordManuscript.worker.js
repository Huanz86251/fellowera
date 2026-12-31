import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { createPandocInstance } from 'strata-pandoc-core';
import { readWordRuntime } from './runtimeBundleIntegrity.js';
import { observeRuntimeTransfer } from './runtimeTransfer.js';
import { isImageAsset } from './authoring.js';
import { wordManuscriptLimit } from './wordManuscriptFormat.js';
import { applyWordTableMetadata, readWordTableMetadata } from './wordTableMetadata.js';

const documentMember = 'word/document.xml';
const archiveLimit = 96 * 1024 * 1024;
const outputLimit = 8 * 1024 * 1024;

async function inspectWordArchive(file) {
  const zip = new ZipReader(new BlobReader(file));
  try {
    const names = new Set();
    let size = 0;
    let documentEntry;
    for await (const entry of zip.getEntriesGenerator()) {
      if (entry.directory) continue;
      const name = entry.filename.toLowerCase();
      if (entry.encrypted || names.size >= 1000 || names.has(name) ||
          !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
        throw new Error('Use an unprotected Word document with unique package parts.');
      }
      names.add(name);
      size += entry.uncompressedSize;
      if (size > archiveLimit) throw new Error('The expanded Word document exceeds 96 MiB.');
      if (name === documentMember) documentEntry = entry;
    }
    if (!names.has('[content_types].xml') || !documentEntry) {
      throw new Error('This file does not contain a readable Word manuscript.');
    }
    const xml = await documentEntry.getData(new Uint8ArrayWriter(), { checkCrc32: true });
    const encoding = xml[0] === 0xff && xml[1] === 0xfe ? 'utf-16le' :
      xml[0] === 0xfe && xml[1] === 0xff ? 'utf-16be' : 'utf-8';
    return readWordTableMetadata(new TextDecoder(encoding, { fatal: true }).decode(xml));
  } finally { await zip.close(); }
}

async function startWordReader(response, progress) {
  const transfer = observeRuntimeTransfer(response, (detail, complete) => {
    progress('reader', complete ? undefined : detail);
  });
  const { bytes, binary, compressed } = await readWordRuntime(transfer);
  return { converter: await createPandocInstance(bytes), binary, compressed };
}

async function wordConverter(address, cacheName, reload, progress) {
  let cache;
  try {
    cache = await globalThis.caches?.open(cacheName);
    const saved = !reload && await cache?.match(address, { ignoreVary: true });
    if (saved) return (await startWordReader(saved, progress)).converter;
  } catch {
    // Storage can be unavailable, or an older worker may have saved a partial download.
  }
  try {
    const response = await fetch(address, {
      cache: 'no-store', headers: { 'X-FellowEra-Runtime-Bundle': 'pandoc' },
    });
    const { converter, binary, compressed } = await startWordReader(response, progress);
    // Store only the working runtime, never the document or headers for a different encoding.
    if (cache) {
      const headers = {
        'Content-Type': compressed ? 'application/gzip' : 'application/wasm',
        'Content-Length': String(binary.size),
      };
      await cache.put(address, new Response(binary, { headers })).catch(() => {});
    }
    return converter;
  } catch {
    throw new DOMException('The local Word reader is not ready. Reconnect and try again.', 'RuntimeUnavailable');
  }
}

async function readWord({ bytes, runtime, cacheName, reload }, progress) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > wordManuscriptLimit) {
    throw new Error('Choose a Word manuscript up to 24 MiB.');
  }
  const file = new Blob([bytes]);
  const tableMetadata = await inspectWordArchive(file);
  progress('reader', { value: 0 });
  const { convert } = await wordConverter(runtime, cacheName, reload, progress);
  progress('structure');
  const media = Object.create(null);
  const reports = new Set();
  let mediaSize = 0;
  const read = async (changes) => {
    const result = await convert({
      from: 'docx+styles', to: 'json', 'input-files': ['manuscript.docx'],
      'track-changes': changes, 'extract-media': 'import-media',
    }, null, { 'manuscript.docx': file });
    if (!result.stdout || result.stdout.length > outputLimit) {
      throw new Error('The reader could not convert this Word manuscript. Try a smaller .docx file.');
    }
    const document = JSON.parse(result.stdout);
    if (!Array.isArray(document.blocks)) throw new Error('The Word manuscript has no readable content.');
    for (const warning of result.warnings) {
      if (warning.type !== 'Extracting' && typeof warning.type === 'string') reports.add(warning.type);
    }
    for (const [name, image] of Object.entries(result.mediaFiles)) {
      if (!name.startsWith('import-media/') || !isImageAsset(name) || Object.hasOwn(media, name)) continue;
      mediaSize += image.size;
      if (image.size > wordManuscriptLimit || mediaSize > archiveLimit) throw new Error('Choose a Word manuscript with smaller images.');
      media[name] = new Uint8Array(await image.arrayBuffer());
    }
    return document.blocks;
  };
  const review = await read('all');
  // Pandoc resolves paragraph boundaries, numbering and table revisions in each document version.
  const accepted = await read('accept');
  const original = await read('reject');
  applyWordTableMetadata(accepted, tableMetadata);
  applyWordTableMetadata(original, tableMetadata);
  const different = JSON.stringify(accepted) !== JSON.stringify(original);
  const versions = different || wordReviewNeedsVersions(review) ? { accepted, original } : { accepted };
  return { review, versions, media, reports: [...reports] };
}

function wordReviewNeedsVersions(value) {
  if (Array.isArray(value)) return value.some(wordReviewNeedsVersions);
  if (!value || typeof value !== 'object') return false;
  if (value.t === 'Span' && value.c[0][1].some((type) => /^(?:paragraph-)?(?:insertion|deletion)$/.test(type))) return true;
  return wordReviewNeedsVersions(value.c);
}

self.addEventListener('message', async ({ data: { id, action, payload } }) => {
  try {
    if (action !== 'read') throw new Error('Unknown Word manuscript operation.');
    const value = await readWord(payload, (phase, transfer) => self.postMessage({ id, progress: { phase, transfer } }));
    self.postMessage({ id, value }, Object.values(value.media).map((image) => image.buffer));
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
