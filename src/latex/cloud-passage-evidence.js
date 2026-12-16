import { readAccountEvidenceProposal, readAccountEvidenceProposals } from './accountEvidenceProposals.js';
import { isRoomHistoryId, isSavedDigest } from './accountCheckpoint.js';
import { readCloudFileEvidence } from './accountCloudFileEvidence.js';
import { readTeamSavedWorksheetEvidenceItem } from './accountCloudWorksheetEvidence.js';
import { matchesCloudTaskEvidenceAnchor } from './cloudTaskEvidence.js';
import { resolveCloudReviewAnchor, sameTypesetting, snapshot } from './project.js';
import { sha256 } from './reviewExchange.js';
import { reviewEvidenceDigest } from './review-evidence-archive.js';
import { isSavedImageEvidencePath, maxSavedImageEvidenceBytes, savedImageEvidenceMediaType } from './savedImageEvidence.js';
import { savedWorksheetProjectEditors } from './savedWorksheetEvidence.js';

function sameAnchor(a, b) {
  return a.path === b.path && a.from === b.from && a.to === b.to && a.fileDigest === b.fileDigest;
}

async function readPassageImage(scope, record, snapshotId, binary, readFiles, signal) {
  const listing = await readFiles(scope, { includeImages: true, signal });
  const { savedHead } = listing;
  if (!savedHead || savedHead.snapshotId !== snapshotId || savedHead.revision !== record.revision || signal.aborted) return null;
  const confirmed = listing.imageAttachments?.find(({ id }) => id === record.id);
  if (!confirmed || confirmed.threadId !== record.threadId || confirmed.revision !== record.revision || confirmed.path !== record.path ||
      confirmed.sha256 !== record.sha256 || confirmed.byteLength !== binary.byteLength) return null;
  const approvedBytes = new Uint8Array(binary);
  if (await sha256(approvedBytes) !== confirmed.sha256) return null;
  return { ...confirmed, title: confirmed.path, binary: approvedBytes };
}

function matchesWorksheetPassage(record, receipt, head) {
  return receipt.kind === 'worksheet_range' && receipt.audience === savedWorksheetProjectEditors &&
    receipt.id === record.id && receipt.projectId === record.projectId && receipt.taskId === record.taskId &&
    receipt.threadId === record.threadId && receipt.path === record.path && receipt.revision === record.revision &&
    receipt.sha256 === record.sha256 && receipt.projectionSha256 === record.projectionSha256 &&
    receipt.snapshotId === record.snapshotId && head?.snapshotId === record.snapshotId && head.revision === record.revision;
}

export function beginPassageEvidencePlacement({ room, doc, build, capability, scope, record, thread, imageSnapshotId, locate, isActive },
  requestSignal, onClose, { read = readAccountEvidenceProposal, readList = readAccountEvidenceProposals, readFiles = readCloudFileEvidence,
    readWorksheet = readTeamSavedWorksheetEvidenceItem } = {}) {
  const image = record.mediaType === savedImageEvidenceMediaType;
  const worksheet = record.kind === 'worksheet_range';
  const threadAnchored = image || worksheet;
  if (room?.project.id !== scope.projectId || room.project.sharedAccess || room.project.format !== 'yjs-v1' ||
      !['owner', 'editor'].includes(room.project.role) ||
      (image ? !imageSnapshotId || !isSavedImageEvidencePath(record.path) :
        (worksheet ? record.audience !== savedWorksheetProjectEditors || !record.snapshotId : record.state !== 'approved') ||
        record.projectId !== scope.projectId || record.taskId !== scope.task.id) ||
      thread?.id !== record.threadId || !scope.task.threadIds.includes(thread.id) ||
      !isRoomHistoryId(capability?.historyId) || capability.checkpointOwner !== scope.checkpointOwner) return null;
  const { connection, saver } = room;
  const { checkpoint } = connection;
  const { revision } = record;
  const path = thread.anchor?.path;
  if (typeof checkpoint.subscribeAiTaskChange !== 'function' || !/\.tex$/iu.test(path) || !threadAnchored && path !== record.anchor?.path) return null;
  const binary = image ? build.project.files[record.path] : null;
  if (image && (!(binary instanceof Uint8Array) || binary.byteLength !== record.byteLength ||
      binary.byteLength > maxSavedImageEvidenceBytes)) return null;

  const controller = new AbortController();
  const { signal } = controller;
  const savedDigest = worksheet ? saver.getConfirmedSavedDigest?.() : undefined;
  function isCurrent() {
    if (signal.aborted || !isActive() || doc.isDestroyed || doc.store.pendingStructs || doc.store.pendingDs ||
        connection.getStatus() !== 'synced' || checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue() ||
        checkpoint.getCapability() !== capability || capability.revision > revision) return false;
    const saved = saver.getState();
    return saved.status === 'saved' && saved.available !== false && saved.revision === revision &&
      (!worksheet || isSavedDigest(savedDigest) && saver.getConfirmedSavedDigest() === savedDigest);
  }

  if (requestSignal.aborted || !isCurrent() || !sameTypesetting(build.project, snapshot(doc))) return null;
  const span = resolveCloudReviewAnchor(doc, thread.anchor);
  if (!span || span.source !== build.project.files[path] ||
      !threadAnchored && (span.from !== record.anchor.from || span.to !== record.anchor.to)) return null;
  const range = { path, from: span.from, to: span.to, raw: span.source.slice(span.from, span.to) };

  const dispose = [];
  function close() {
    if (signal.aborted) return;
    controller.abort();
    for (const stop of dispose) stop();
    onClose();
  }
  function check() { if (!isCurrent()) close(); }
  dispose.push(connection.subscribe(check), checkpoint.subscribe(check), saver.subscribe(check),
    checkpoint.subscribeAiTaskChange((id) => { if (id === scope.task.id) close(); }));
  doc.on('update', close);
  dispose.push(() => doc.off('update', close));

  async function verifyWorksheet(readSignal) {
    if (!isCurrent() || readSignal.aborted) return null;
    const detail = await readWorksheet(scope, record.id, { signal: readSignal });
    return isCurrent() && !readSignal.aborted && matchesWorksheetPassage(record, detail.receipt, detail.savedHead) ? detail : null;
  }

  const workSignal = AbortSignal.any([signal, requestSignal]);
  const placement = (async () => {
    const digest = await reviewEvidenceDigest(span.source);
    const anchor = threadAnchored ? { path, from: span.from, to: span.to, fileDigest: digest } : record.anchor;
    if (!matchesCloudTaskEvidenceAnchor(anchor, span.source, digest) || !isCurrent() || workSignal.aborted) return null;
    const target = await locate({ build, range }, workSignal);
    if (!target || !isCurrent() || workSignal.aborted) return null;
    const readSignal = AbortSignal.any([workSignal, AbortSignal.timeout(15_000)]);
    if (worksheet) {
      const approved = await verifyWorksheet(readSignal);
      return approved && { selectedId: record.id, records: [{ ...approved.receipt, title: approved.receipt.path }], target };
    }
    const attached = image && await readPassageImage(scope, record, imageSnapshotId, binary, readFiles, readSignal);
    if (image && (!attached || !isCurrent() || readSignal.aborted)) return null;
    const list = await readList(scope, { signal: readSignal });
    if (list.currentRevision !== revision || !isCurrent() || readSignal.aborted) return null;
    const matches = (entry) => entry.state === 'approved' && entry.threadId === thread.id && entry.revision === revision;
    const entries = list.attachments.filter(matches);
    if (!image && !entries.some((entry) => entry.id === record.id && entry.kind === record.kind)) return null;
    const records = (await Promise.all(entries.map(async (entry) => {
      let detail;
      try { detail = await read(scope, entry.id, { signal: readSignal }); }
      catch (error) {
        if (entry.id !== record.id && error.status === 404 && error.code === 'cloud-evidence-missing') return null;
        throw error;
      }
      return matches(detail) && detail.id === entry.id && detail.kind === entry.kind &&
        sameAnchor(anchor, detail.anchor) ? detail : null;
    }))).filter(Boolean);
    if (!isCurrent() || readSignal.aborted || !image && !records.some(({ id }) => id === record.id)) return null;
    if (attached) records.unshift(attached);
    return { selectedId: record.id, records, target };
  })();
  return { signal, isCurrent, close, placement, ...(worksheet && {
    readWorksheet: () => verifyWorksheet(AbortSignal.any([signal, AbortSignal.timeout(15_000)])),
  }) };
}
