import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { projectFileLimit, snapshot, texFile, validateFiles } from '../src/latex/project.js';
import { isPrivateAssetReference } from '../src/latex/privateAssetReference.js';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function invalidSource(cause) {
  return Object.assign(new Error('The project source could not be measured.', { cause }), { code: 'quota-source-unavailable' });
}

function sortedValues(map) {
  return [...map.keys()].sort().map((key) => map.get(key));
}

// The caller verifies private asset commitments against the project's immutable
// storage records and charges them by physical object ID.
export function latexQuotaFootprint(doc) {
  if (!(doc instanceof Y.Doc) || doc.isDestroyed || doc.store.pendingStructs || doc.store.pendingDs) {
    throw invalidSource();
  }

  let project;
  try {
    if (doc.getMap('files').size > projectFileLimit ||
        (doc.share.has('folders') && doc.getMap('folders').size > projectFileLimit)) {
      throw invalidSource();
    }
    project = snapshot(doc);
    validateFiles(project.files, project.folders);
  } catch (error) {
    if (error.code === 'quota-source-unavailable') throw error;
    throw invalidSource(error);
  }

  const { main, engine, regenerateBibliography, files, folders = [], publicFont } = project;
  if ((doc.getMap('settings').has('main') &&
      (typeof main !== 'string' || !texFile(main) || !Object.hasOwn(files, main) || typeof files[main] !== 'string')) ||
      folders.some((folder) => !folder.isWellFormed())) {
    throw invalidSource();
  }

  const paths = Object.keys(files).sort();
  const inline = new Map();
  const privateAssets = new Map();
  const content = paths.map((path) => {
    if (!path.isWellFormed()) throw invalidSource();
    const value = files[path];
    if (isPrivateAssetReference(value)) {
      const { assetId: id, bytes, sha256: key } = value;
      const existing = privateAssets.get(id);
      if (existing && (existing.bytes !== bytes || existing.sha256 !== key)) throw invalidSource();
      privateAssets.set(id, { id, bytes, sha256: key });
      return [path, 'binary', bytes, key];
    }

    const text = typeof value === 'string';
    if (text && !value.isWellFormed()) throw invalidSource();
    const kind = text ? 'text' : 'binary';
    const bytes = text ? Buffer.byteLength(value, 'utf8') : value.byteLength;
    const key = sha256(value);
    if (bytes > 0) inline.set(`${kind}:${key}:${bytes}`, { kind, key, bytes });
    return [path, kind, bytes, key];
  });

  // Older Yjs saves can consist of an opaque root such as "source". The
  // snapshot owner charges their complete verified serialization instead.
  return {
    inline: sortedValues(inline),
    privateAssets: sortedValues(privateAssets),
    logicalDigest: sha256(JSON.stringify(['latex-source-v1', main ?? null, engine,
      regenerateBibliography, folders, publicFont ?? null, content])),
    ...(paths.length === 0 && { legacyRoot: true }),
  };
}

export function latexQuotaSourceFootprint(doc, bytes) {
  const footprint = latexQuotaFootprint(doc);
  if (!footprint.legacyRoot) return footprint;
  const digest = sha256(bytes);
  return { logicalDigest: digest, inline: [{ kind: 'metadata', key: digest, bytes: bytes.byteLength }] };
}
