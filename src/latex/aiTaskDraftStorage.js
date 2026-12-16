import { validReviewTaskMode } from './structuredReviewReply.js';
import { maxAiTaskInstructions, maxAiTaskThreads, validAiTaskDecisionDelegate, validAiTaskSourcePath, validAiTaskSourceRange } from './accountAiTasks.js';
import { maxCloudTaskEvidenceBytes, normalizeCloudTaskEvidence } from './cloudTaskEvidence.js';
import { isCompileTaskAction, validCompileThread } from './compilationTaskDraft.js';
import { validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';

const prefix = 'strata.latex.ai-task-draft.v1/';
const scopeLimit = 4;
const lengthLimit = 50_000;
const evidenceRequestLimit = maxCloudTaskEvidenceBytes + 128;
const encoder = new TextEncoder();
const memory = new Map();
const positiveId = (id) => Number.isSafeInteger(id) && id > 0;
const threadIds = (ids) => Array.isArray(ids) && ids.length <= maxAiTaskThreads &&
  ids.every(positiveId) && new Set(ids).size === ids.length;
const instructionText = (value) => typeof value === 'string' && value.length <= maxAiTaskInstructions;
const lineInput = (value) => typeof value === 'string' && value.length <= 16;

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validRangeDraft(value) {
  return value && Object.keys(value).length === 4 && positiveId(value.revision) &&
    (value.threadId === null || positiveId(value.threadId)) && lineInput(value.fromLine) && lineInput(value.toLine);
}

function operation(value) {
  const action = value?.action;
  if (!validLocalId(value?.id) || !action || typeof action !== 'object' || Array.isArray(action)) return null;
  const { sourceRange: range, decisionDelegateThreadId, useLatestIfUnchanged } = action;
  const createKeys = 4 + Number(action.mode !== undefined) + Number(range !== undefined) + Number(decisionDelegateThreadId !== undefined) + Number(useLatestIfUnchanged === true);
  if (action.type === 'create' && Object.keys(action).length === createKeys && validReviewTaskMode(action.mode) &&
      positiveId(action.revision) && threadIds(action.threadIds) && action.threadIds.length > 0 &&
      (useLatestIfUnchanged === undefined || useLatestIfUnchanged === true && range === undefined && decisionDelegateThreadId === undefined) &&
      (decisionDelegateThreadId === undefined || validAiTaskDecisionDelegate(decisionDelegateThreadId, action.threadIds)) &&
      (range === undefined || validAiTaskSourceRange(range, action.threadIds) &&
        Object.keys(range).length === 3 && validAiTaskSourcePath(value.sourcePath)) && instructionText(action.instructions) &&
      action.instructions.trim() === action.instructions && action.instructions.length > 0 && action.instructions.isWellFormed()) {
    return { id: value.id, action, ...(range !== undefined && { sourcePath: value.sourcePath }) };
  }
  if (action.type === 'cancel' && Object.keys(action).length === 2 && positiveId(action.taskId) &&
      typeof value.creatorId === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value.creatorId)) {
    return { id: value.id, action, creatorId: value.creatorId };
  }
  return null;
}

function evidenceOperation(value) {
  const { taskId, id, body, lines } = value ?? {};
  if (!positiveId(taskId) || !validLocalId(id) || typeof body !== 'string' || body.length > evidenceRequestLimit ||
      !body.isWellFormed() || encoder.encode(body).byteLength > evidenceRequestLimit) return null;
  if (lines !== undefined && (!exactKeys(lines, ['fromLine', 'toLine']) ||
      !positiveId(lines.fromLine) || !positiveId(lines.toLine) || lines.fromLine > lines.toLine)) return null;
  try {
    const action = JSON.parse(body);
    if (!exactKeys(action, ['type', 'threadId', 'revision', 'evidence']) ||
        action.type !== 'share' || !positiveId(action.threadId) || !positiveId(action.revision)) return null;
    normalizeCloudTaskEvidence(action.evidence);
    return { taskId, id, body, ...(lines !== undefined && { lines: { fromLine: lines.fromLine, toLine: lines.toLine } }) };
  } catch { return null; }
}

function evidenceOperations(value) {
  if (!Array.isArray(value)) return null;
  const operations = new Map();
  let characters = 0;
  for (const entry of value) {
    const operation = evidenceOperation(entry);
    if (!operation || operations.has(operation.taskId)) return null;
    characters += operation.body.length;
    if (characters > lengthLimit) return null;
    operations.set(operation.taskId, operation);
  }
  return [...operations.values()];
}

function restore(raw) {
  if (!raw || raw.length > lengthLimit) return null;
  try {
    const value = JSON.parse(raw);
    if (!validReviewTaskMode(value?.mode) || !instructionText(value?.instructions) || !threadIds(value.threadIds) || value.sourceRange != null && !validRangeDraft(value.sourceRange)) return null;
    const pending = operation(value.pending);
    if (value.pending && !pending) return null;
    const { decisionDelegateThreadId, compileThread } = value;
    const pinned = validCompileThread(compileThread) && !value.threadIds.length && value.sourceRange == null &&
      decisionDelegateThreadId === undefined && (pending?.action.type !== 'create' || isCompileTaskAction(compileThread, pending.action));
    return { instructions: value.instructions, ...(value.mode && { mode: value.mode }), threadIds: pinned ? [compileThread.threadId] : value.threadIds,
      sourceRange: value.sourceRange ?? null, pending, ...(pinned && { compileThread }),
      evidenceOperations: evidenceOperations(value.evidenceOperations) ?? [],
      ...(validAiTaskDecisionDelegate(decisionDelegateThreadId, value.threadIds) && { decisionDelegateThreadId }) };
  } catch { return null; }
}

// The caller opens a slot only after the server has verified the same room session.
export async function openAiTaskDraftStorage(projectId, checkpointOwner) {
  let key;
  try { key = prefix + await sha256(encoder.encode(JSON.stringify([checkpointOwner, projectId]))); }
  catch { return null; }
  let storage;
  let stored = null;
  try { storage = sessionStorage; stored = storage.getItem(key); }
  catch { storage = null; }
  let exists = stored !== null;
  const current = memory.has(key) ? memory.get(key) : stored;

  function save({ instructions, mode, threadIds, sourceRange, decisionDelegateThreadId, pending, compileThread, evidenceOperations: evidence = [] }) {
    const operations = evidenceOperations(evidence);
    if (!operations) return false;
    if (compileThread && (!validCompileThread(compileThread) || threadIds.length !== 1 || threadIds[0] !== compileThread.threadId ||
        sourceRange || decisionDelegateThreadId !== undefined ||
        pending?.action.type === 'create' && !isCompileTaskAction(compileThread, pending.action))) return false;
    const value = instructions || mode || threadIds.length || sourceRange || pending || operations.length
      // An older client can recover the instructions or original sent operation, without reselecting the pinned thread.
      ? JSON.stringify({ instructions, ...(mode && { mode }), threadIds: compileThread ? [] : threadIds, sourceRange, pending: operation(pending),
        ...(compileThread && { compileThread }), ...(operations.length > 0 && { evidenceOperations: operations }),
        ...(validAiTaskDecisionDelegate(decisionDelegateThreadId, threadIds) && { decisionDelegateThreadId }) }) : null;
    if (value?.length > lengthLimit) return false;
    memory.delete(key);
    memory.set(key, value);
    if (memory.size > scopeLimit) memory.delete(memory.keys().next().value);
    if (!storage) return false;
    try {
      if (value === null) {
        if (exists) storage.removeItem(key);
        exists = false;
        memory.delete(key);
      } else {
        if (!exists) {
          let scopes = 0;
          for (let index = 0; index < storage.length; index++) {
            if (storage.key(index)?.startsWith(prefix)) scopes++;
          }
          if (scopes >= scopeLimit) return false;
        }
        storage.setItem(key, value);
        exists = true;
      }
      return true;
    } catch { return false; }
  }

  return { record: restore(current), retainedOnReload: current === stored, save };
}
