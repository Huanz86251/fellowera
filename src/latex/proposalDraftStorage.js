import { isCheckpointOwner } from './accountCheckpoint.js';
import { maxCompileReportDiagnosticBytes, validCompileReportDiagnostics } from './compileReportDiagnostics.js';
import { validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';

const prefix = 'strata.latex.proposal-draft.v1/';
const draftLimit = 64;
const lengthLimit = 1_024 + maxCompileReportDiagnosticBytes;
const encoder = new TextEncoder();
const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const changeIds = (ids) => Array.isArray(ids) && ids.length <= 8 && ids.every((id) => positive(id) && id <= 8) &&
  new Set(ids).size === ids.length;

function exactKeys(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function validOperation(operation, fields) {
  return exactKeys(operation, ['id', 'action']) && validLocalId(operation.id) &&
    exactKeys(operation.action, fields) && identifier(operation.action.roomEpoch);
}

function validDecision(operation, selected, round) {
  const action = operation?.action;
  const fields = ['acceptedChangeIds', 'expectedRevision', 'roomEpoch'];
  if (action?.round !== undefined) fields.push('round');
  return validOperation(operation, fields) && (action.round === undefined ? round === 1 : action.round === round) && positive(action.expectedRevision) &&
    changeIds(action.acceptedChangeIds) && action.acceptedChangeIds.length === selected.length &&
    action.acceptedChangeIds.every((id, index) => selected.includes(id) && (index === 0 || id > action.acceptedChangeIds[index - 1]));
}

function validCompilation(operation) {
  const fields = ['roomEpoch', 'decisionOperationId', 'revision', 'outcome'];
  if (operation?.action?.diagnostics !== undefined) fields.push('diagnostics');
  if (!validOperation(operation, fields)) return false;
  const { decisionOperationId, revision, outcome, diagnostics } = operation.action;
  return identifier(decisionOperationId) && positive(revision) && (outcome === 'compiled' || outcome === 'failed') &&
    (diagnostics === undefined || outcome === 'failed' && validCompileReportDiagnostics(diagnostics));
}

function draftRecord(value, round) {
  if (!changeIds(value?.acceptedChangeIds)) return null;
  const { acceptedChangeIds, autoUnchecked = [], pending = null, compilationPending = null } = value;
  if (!changeIds(autoUnchecked) || autoUnchecked.some(id => acceptedChangeIds.includes(id))) return null;
  if (pending !== null && !validDecision(pending, acceptedChangeIds, round) ||
      compilationPending !== null && (pending !== null || acceptedChangeIds.length || !validCompilation(compilationPending))) return null;
  // Keep each exact action object so retry uses the original JSON field order and optional round.
  return { acceptedChangeIds, ...(autoUnchecked.length && { autoUnchecked }), pending, compilationPending };
}

// Open only for a proposal already read in a verified editing session.
export async function openProposalDraftStorage(projectId, checkpointOwner, task, signal) {
  const round = task.proposalRound ?? 1;
  if (!identifier(projectId) || !isCheckpointOwner(checkpointOwner) || !positive(task.id) || !positive(round) || round > 4 ||
      typeof task.proposalSubmittedAt !== 'string' || task.proposalSubmittedAt.length > 64 ||
      !Number.isFinite(Date.parse(task.proposalSubmittedAt))) return null;
  let key, storage, raw;
  try {
    key = prefix + await sha256(encoder.encode(JSON.stringify([checkpointOwner, projectId, task.id, round, task.proposalSubmittedAt])));
    if (signal?.aborted) return null;
    storage = sessionStorage;
    raw = storage.getItem(key);
  } catch { return null; }

  let record = null;
  if (raw && raw.length <= lengthLimit) {
    try { record = draftRecord(JSON.parse(raw), round); }
    catch { /* The current proposal can still be reviewed. */ }
  }

  function save(draft) {
    try {
      if (draft === null) { storage.removeItem(key); return; }
      const checked = draftRecord(draft, round);
      if (!checked) return;
      const serialized = JSON.stringify(checked);
      if (serialized.length > lengthLimit) return;
      if (storage.getItem(key) === null) {
        let count = 0;
        for (let index = 0; index < storage.length; index++) {
          if (storage.key(index)?.startsWith(prefix)) count++;
        }
        if (count >= draftLimit) return;
      }
      storage.setItem(key, serialized);
    } catch { /* The current page still keeps the draft. */ }
  }

  return { record, save };
}
