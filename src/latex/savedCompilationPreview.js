import { materializeSavedPrivateAssets } from './accountPrivateAssets.js';
import { privateProjectAssets } from './privateAssetReference.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { readSharedProject, validAccountProject } from './accountProjectSharing.js';
import { readSavedAccountDocument, verifySavedAccountSession } from './accountSave.js';

function previewError(code) {
  return Object.assign(new Error('Saved compilation preview is unavailable.'), { code });
}

const editor = project => project?.sharedAccess !== true && (project?.role === 'owner' || project?.role === 'editor');

export async function verifySavedCompilationProject(projectId, revision, signal, request = fetch) {
  const latest = await readSharedProject(projectId, signal, request).catch(error => {
    if ([401, 403, 404].includes(error.status)) throw previewError('not-authorized');
    throw error;
  });
  if (!validAccountProject(latest) || latest.id !== projectId || !editor(latest)) throw previewError('not-authorized');
  if (latest.revision !== revision || latest.format !== 'yjs-v1') throw previewError('revision-changed');
}

// Rejoining a room can preserve the visible source but change the Yjs byte
// history. A report for such a build must compare the actual saved inputs
// before it can be shared. It cannot serve as a live checkpoint or receipt.
export function currentSummaryCapture(room) {
  const exact = currentManualCompilationProof(room);
  if (exact) return exact;
  if (!editor(room?.project)) return null;
  const { connection, saver } = room;
  const { checkpoint } = connection;
  const capability = checkpoint.getCapability();
  const saved = saver.getState();
  const revision = saved.revision ?? capability?.revision;
  if (!capability?.automaticCompilation || !isCheckpointOwner(capability.checkpointOwner) ||
      connection.getStatus() !== 'synced' || checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue?.() ||
      saved.available === false || !Number.isSafeInteger(revision) || revision < Math.max(1, capability.revision) ||
      !(['idle', 'saved'].includes(saved.status) || saved.status === 'changed' && saver.hasMatchingSavedContent?.(revision))) return null;
  return { projectId: room.project.id, revision, capability, summaryOnly: true };
}

export function currentManualCompilationProof(room) {
  if (!editor(room?.project)) return null;
  const { connection, saver } = room;
  const { checkpoint } = connection;
  const capability = checkpoint.getCapability();
  const saved = saver.getState();
  const savedDigest = saver.getConfirmedSavedDigest?.();
  if (connection.getStatus() !== 'synced' || checkpoint.hasSessionChanged() || !isCheckpointOwner(capability?.checkpointOwner) ||
      !Number.isSafeInteger(saved.revision) || saved.revision < Math.max(1, capability.revision) ||
      saved.status !== 'saved' || saved.available === false || !isSavedDigest(savedDigest)) return null;
  return { projectId: room.project.id, revision: saved.revision, savedDigest, capability };
}

export async function compileSharedSavedPreview({ project, connection, checkpoint, saver, capability, compile, onCompile, onReadProgress, expectedDigest }, revision, signal, request = fetch) {
  const checkpointOwner = capability?.checkpointOwner;
  if (!editor(project) || !isCheckpointOwner(checkpointOwner)) throw previewError('not-authorized');

  const retired = new AbortController();
  const current = signal ? AbortSignal.any([signal, retired.signal]) : retired.signal;
  function check() {
    if (checkpoint.hasSessionChanged() || checkpoint.getCapability()?.checkpointOwner !== checkpointOwner) {
      retired.abort(previewError('review-session-changed'));
      return;
    }
    const saved = saver.getState();
    if (connection.getStatus() !== 'synced' || checkpoint.getCapability() !== capability ||
        !Number.isSafeInteger(revision) || revision < 1 || capability.revision > revision ||
        !['saved', 'changed'].includes(saved.status) || saved.available === false || saved.revision !== revision) {
      retired.abort(previewError('revision-changed'));
    }
  }

  check();
  current.throwIfAborted();
  const listeners = [connection.subscribe(check), checkpoint.subscribe(check), saver.subscribe(check)];
  try {
    const { doc, draft } = await readSavedAccountDocument({ id: project.id, revision }, { signal: current, checkpointOwner, expectedDigest, onProgress: onReadProgress, request });
    doc.destroy();
    check();
    current.throwIfAborted();

    // Opening this preview explicitly permits retrying packages that previously failed to download.
    const options = { retryPackages: true };
    if (privateProjectAssets(draft).length) {
      options.materializeProject = async (source, { signal }) => {
        const complete = await materializeSavedPrivateAssets(
          { id: project.id, revision }, source, { checkpointOwner, signal, request, onProgress: onReadProgress });
        onCompile?.(true);
        return complete;
      };
    } else onCompile?.(true);
    const build = await compile(draft, current, true, options);
    check();
    current.throwIfAborted();
    if (!build) return;
    onCompile?.(false);

    const verifySignal = AbortSignal.any([current, AbortSignal.timeout(15_000)]);
    await verifySavedCompilationProject(project.id, revision, verifySignal, request);
    await verifySavedAccountSession(project.id, checkpointOwner, { signal: verifySignal, request });
    check();
    current.throwIfAborted();
    return build;
  } finally {
    for (const unsubscribe of listeners) unsubscribe();
  }
}
