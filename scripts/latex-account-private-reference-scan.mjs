import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { isPrivateAssetReference } from '../src/latex/privateAssetReference.js';
import { projectByteLimit } from '../src/latex/project.js';

export function scanPrivateAttachmentReferences(states, objectId, { byteLimit = Infinity } = {}) {
  let statesChecked = 0;
  let scannedBytes = 0;
  for (const { format, payload, digest } of states) {
    if (format !== 'yjs-v1' || !(payload instanceof Uint8Array) || !payload.byteLength ||
        payload.byteLength > maxRoomUpdateBytes || payload.byteLength > byteLimit - scannedBytes ||
        (digest !== undefined && createHash('sha256').update(payload).digest('hex') !== digest)) return { status: 'unproven' };
    scannedBytes += payload.byteLength;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, payload);
      if (doc.store.pendingStructs || doc.store.pendingDs) return { status: 'unproven' };
      for (const file of doc.getMap('files').values()) {
        if (file?.kind !== 'private-asset-v1') continue;
        if (!isPrivateAssetReference(file)) return { status: 'unproven' };
        if (file.assetId === objectId) return { status: 'referenced' };
      }
    } catch {
      return { status: 'unproven' };
    } finally {
      doc.destroy();
    }
    statesChecked++;
  }
  return { status: 'checked', statesChecked };
}

export function scanPrivateProjectAttachmentReferences(db, projectId, objectId) {
  const states = db.prepare(`SELECT format, payload, digest FROM main.latex_snapshots
    WHERE project_id = ? AND payload IS NOT NULL
    UNION ALL SELECT 'yjs-v1', payload, digest FROM main.latex_working_drafts WHERE project_id = ?`);
  return scanPrivateAttachmentReferences(states.iterate(projectId, projectId), objectId, { byteLimit: projectByteLimit });
}
