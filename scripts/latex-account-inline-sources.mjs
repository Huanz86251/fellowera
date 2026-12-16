import * as Y from 'yjs';
import { isPrivateAssetReference } from '../src/latex/privateAssetReference.js';
import { projectMaps, snapshot, validateFiles } from '../src/latex/project.js';

export function inlineArchivedSourceHold(payload, inspect, { allowPrivate = false, allowPublicFont = false } = {}) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, payload);
    if (doc.store.pendingStructs || doc.store.pendingDs) return 'retained-sources-unsupported';
    const project = snapshot(doc);
    validateFiles(project.files, project.folders);
    if (!allowPrivate && Object.values(project.files).some(isPrivateAssetReference)) return 'private-provider-proof-needed';
    // Read the raw setting so unsupported font identifiers also fail closed.
    if (!allowPublicFont && projectMaps(doc).settings.has('publicFont')) return 'external-asset-proof-needed';
    return inspect?.(doc, project) ?? null;
  } catch {
    return 'retained-sources-unsupported';
  } finally { doc.destroy(); }
}
