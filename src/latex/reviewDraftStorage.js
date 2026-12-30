import { isRoomHistoryId } from './accountCheckpoint.js';
import { projectPath, validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';
import { isReviewAudienceId, isReviewEventId } from './cloudReviewAudience.js';
import { normalizeReviewDecision } from './cloudReviewDecision.js';

const prefix = 'strata.latex.cloud-review-draft.v1/';
const projectLimit = 4;
const draftLimit = 8;
const textLimit = 4_000;
const storedLimit = 240_000;
const encoder = new TextEncoder();
const memory = new Map();

const threadId = isReviewEventId;
const draftKey = (value) => value === 'new' || threadId(value);
const visibilityEvent = isReviewAudienceId;
const draftText = (value) => typeof value === 'string' && value.length <= textLimit;
const sentText = (value) => draftText(value) && Boolean(value.trim()) && value.isWellFormed();

function exactKeys(value, fields) {
  return Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

const decisionFields = ['threadId', 'taskId', 'expectedRevision', 'topic', 'throughEventId', 'previousDecisionId', 'reason'];

function restorableDecisionDrafts(drafts) {
  if (!Array.isArray(drafts)) return null;
  const retained = [];
  const seen = new Set();
  for (const draft of drafts) {
    if (!draft || !exactKeys(draft, decisionFields)) return null;
    // An unfinished note must not block a separate reply's retry or acknowledgement.
    // Keep the author's original spacing for each note that passes submission checks.
    const decision = normalizeReviewDecision({ ...draft, type: 'decide', outcome: 'custom' });
    if (!decision || decision.topic !== draft.topic) continue;
    const key = JSON.stringify([draft.threadId, draft.taskId, draft.expectedRevision, draft.topic]);
    if (seen.has(key)) return null;
    seen.add(key);
    retained.push(draft);
  }
  return retained;
}

function validAnchor(anchor) {
  if (!anchor || !exactKeys(anchor, anchor.sourceId === undefined ? ['path', 'from', 'to', 'quote'] : ['path', 'from', 'to', 'quote', 'sourceId'])) return false;
  const { path, from, to, quote, sourceId } = anchor;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from ||
      typeof quote !== 'string' || quote.length !== to - from || quote.length > 2_048 || !quote.isWellFormed() ||
      (sourceId !== undefined && (typeof sourceId !== 'string' || !/^\d{1,16}:\d{1,16}$/u.test(sourceId)))) return false;
  try { return projectPath(path) === path; } catch { return false; }
}

function restoreOperation(value) {
  const action = value?.action;
  if (!validLocalId(value?.id) || !action || typeof action !== 'object') return null;
  const { type, revision, anchor, body } = action;
  const visibility = typeof action.aiAccess === 'boolean' ? ['aiAccess'] : [];
  if (type === 'thread' && exactKeys(action, ['type', 'revision', 'anchor', 'body', ...visibility]) &&
      Number.isSafeInteger(revision) && revision > 0 && validAnchor(anchor) && sentText(body)) {
    const compileHistoryId = action.anchor.sourceId && isRoomHistoryId(value.compileHistoryId) ? value.compileHistoryId : undefined;
    return { id: value.id, action, draftKey: 'new', ...(compileHistoryId && { compileHistoryId }) };
  }
  if (!threadId(action.threadId)) return null;
  if (type === 'decide') return normalizeReviewDecision(action) ? { id: value.id, action } : null;
  if (type === 'ai-access' && visibility.length && visibilityEvent(action.expectedAiAccessEventId, action.threadId) &&
      exactKeys(action, ['type', 'threadId', 'expectedAiAccessEventId', 'aiAccess'])) return { id: value.id, action };
  const replyScope = visibilityEvent(action.expectedAiAccessEventId, action.threadId) ? ['expectedAiAccessEventId'] : [];
  if (type === 'reply' && exactKeys(action, ['type', 'threadId', 'body', ...replyScope]) && sentText(body)) {
    return { id: value.id, action, draftKey: action.threadId };
  }
  return ['resolve', 'reopen', 'resolve-at-capacity'].includes(type) && exactKeys(action, ['type', 'threadId'])
    ? { id: value.id, action } : null;
}

function restoreRecord(raw) {
  if (!raw) return null;
  try {
    const record = JSON.parse(raw);
    if (!Array.isArray(record?.entries) || record.entries.length > draftLimit ||
        !record.entries.every((entry) => Array.isArray(entry) && entry.length === 2 && draftKey(entry[0]) && draftText(entry[1])) ||
        (record.replyTo !== null && !threadId(record.replyTo))) return null;
    const pending = restoreOperation(record.pending);
    if (record.pending && !pending) return null;
    const decisionDrafts = restorableDecisionDrafts(record.decisionDrafts);
    return { entries: record.entries, replyTo: record.replyTo, pending,
      ...(decisionDrafts?.length && { decisionDrafts }),
      ...(visibilityEvent(record.replyAiAccessEventId, record.replyTo) && { replyAiAccessEventId: record.replyAiAccessEventId }) };
  } catch { return null; }
}

// The saved review keeps its own pending operations apart from the live room in this tab.
export async function openReviewDraftStorage(projectId, checkpointOwner, { saved = false } = {}) {
  let key;
  try {
    const scope = [checkpointOwner, projectId, ...(saved ? ['saved'] : [])];
    key = prefix + await sha256(encoder.encode(JSON.stringify(scope)));
  } catch { return null; }
  let storage;
  let raw = null;
  try {
    storage = sessionStorage;
    raw = storage.getItem(key);
  } catch { storage = null; }
  function persist(value) {
    if (value?.length > storedLimit) return false;
    try {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      raw = value;
      return true;
    } catch { return false; }
  }

  function save({ entries, replyTo, pending, replyAiAccessEventId, decisionDrafts: notes = [] }) {
    const decisionDrafts = restorableDecisionDrafts(notes);
    if (!decisionDrafts) return false;
    const base = { entries: entries.slice(-draftLimit), replyTo,
      ...(visibilityEvent(replyAiAccessEventId, replyTo) && { replyAiAccessEventId }),
      pending: pending && { id: pending.id, action: pending.action,
        ...(isRoomHistoryId(pending.compileHistoryId) && { compileHistoryId: pending.compileHistoryId }) } };
    const serialize = drafts => pending || entries.length || drafts.length
      ? JSON.stringify({ ...base, ...(drafts.length && { decisionDrafts: drafts }) }) : null;
    const value = serialize(decisionDrafts);
    // A room can remount in this document even when sessionStorage is unavailable.
    memory.delete(key);
    memory.set(key, value);
    if (memory.size > projectLimit) memory.delete(memory.keys().next().value);
    if (!storage) return false;
    if (value && raw === null) {
      try {
        let count = 0;
        for (let index = 0; index < storage.length; index++) {
          if (storage.key(index)?.startsWith(prefix)) count++;
        }
        if (count >= projectLimit) return false;
      } catch { return false; }
    }
    if (persist(value)) {
      if (value === null) memory.delete(key);
      return entries.length <= draftLimit && decisionDrafts.length === notes.length;
    }

    // On quota failure keep the latest retry and replies, plus unchanged decisions if they still fit.
    const previous = raw?.length <= storedLimit && restoreRecord(raw);
    const signature = draft => JSON.stringify(draft, decisionFields);
    const current = new Set(decisionDrafts.map(signature));
    const retained = previous?.decisionDrafts?.filter(draft => current.has(signature(draft))) ?? [];
    if (retained.length && persist(serialize(retained))) return false;
    if (decisionDrafts.length && (pending || entries.length || !retained.length) && persist(serialize([]))) return false;
    // Even a small write may be blocked. Never erase a recoverable retry or reply to make space.
    if (!retained.length && !previous?.entries?.length && !previous?.pending) persist(null);
    return false;
  }

  const recovered = memory.has(key) ? memory.get(key) : raw?.length > storedLimit ? null : raw;
  return { record: restoreRecord(recovered), retainedOnReload: recovered === raw, save };
}
