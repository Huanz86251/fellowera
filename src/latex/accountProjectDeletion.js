import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRead } from '../shared/account-retry.js';
import { accountApiRequest } from './accountEndpoint.js';
import { validCloudProjectTitle } from './accountProjectCreation.js';
import { validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';

const storageKey = 'strata.latex.cloud-project-deletion.v1';
const projectIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const validToken = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
const encoder = new TextEncoder();
const pending = new Map();
const scopeLimit = 4;

function normalizeOperation(value) {
  if (!validLocalId(value?.id) || typeof value.projectId !== 'string' || !projectIdPattern.test(value.projectId) ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.deletionToken !== undefined && !validToken(value.deletionToken)) ||
      (value.title !== undefined && !validCloudProjectTitle(value.title))) return null;
  const { id, projectId, revision, title, deletionToken } = value;
  return { id, projectId, revision, ...(title !== undefined && { title }), ...(deletionToken && { deletionToken }) };
}

function remember(records, scope, operation) {
  records.delete(scope);
  records.set(scope, operation);
  if (records.size > scopeLimit) records.delete(records.keys().next().value);
}

function readTabRecords() {
  const records = new Map();
  const raw = sessionStorage.getItem(storageKey);
  if (!raw || raw.length > scopeLimit * 1100) return records;
  let value;
  try { value = JSON.parse(raw); } catch { return records; }
  // Older tabs kept one { scope, operation } entry in this slot.
  const entries = Array.isArray(value) ? value : [value];
  if (entries.length > scopeLimit) return records;
  for (const entry of entries) {
    const operation = normalizeOperation(entry?.operation);
    if (validToken(entry?.scope) && operation) records.set(entry.scope, operation);
  }
  return records;
}

// A deletion may outlive the catalog entry and a change of sign-in in this tab.
export async function openCloudProjectDeletion(checkpointOwner) {
  if (!isCheckpointOwner(checkpointOwner)) return null;
  let scope;
  let saved;
  try {
    scope = await sha256(encoder.encode(checkpointOwner));
    saved = readTabRecords().get(scope);
  } catch { /* The operation can still be kept in this page. */ }

  return {
    record: pending.has(checkpointOwner) ? pending.get(checkpointOwner) : saved ?? null,
    save(operation) {
      const next = normalizeOperation(operation);
      remember(pending, checkpointOwner, next);
      if (!scope) return;
      try {
        // Other sessions can finish between opening this slot and saving it.
        const records = readTabRecords();
        if (next) remember(records, scope, next);
        else records.delete(scope);
        const entries = Array.from(records, ([scope, operation]) => ({ scope, operation }));
        if (entries.length) sessionStorage.setItem(storageKey, JSON.stringify(entries.length === 1 ? entries[0] : entries));
        else sessionStorage.removeItem(storageKey);
        if (!next) pending.delete(checkpointOwner);
      } catch { /* A retry in this page can use the same operation. */ }
    },
  };
}

const rejections = {
  401: { 'sign-in-required': 'session-changed' },
  403: { 'project-delete-owner-required': 'unavailable' },
  404: { 'not-found': 'unavailable' },
  409: { 'revision-conflict': 'revision-changed', 'review-session-changed': 'session-changed',
    'project-delete-changed': 'draft-changed', 'operation-conflict': 'unavailable' },
};

export async function previewCloudProjectDeletion({ projectId, revision }, checkpointOwner, signal) {
  if (!isCheckpointOwner(checkpointOwner) || typeof projectId !== 'string' || !projectIdPattern.test(projectId) ||
      !Number.isSafeInteger(revision) || revision < 0) throw new TypeError('A verified project is required.');
  const { response, result } = await accountApiRead(fetch, '/api/latex/projects/' + projectId + '?deletePreview=1', {
    headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner }, signal,
  });
  if (response.status !== 200 || result?.projectId !== projectId || !validToken(result.deletionToken) ||
      typeof result.hasWorkingDraft !== 'boolean' || !Number.isSafeInteger(result.revision)) {
    throw new Error('Could not check the current project for deletion.');
  }
  if (result.revision !== revision) return { changed: true };
  return { hasWorkingDraft: result.hasWorkingDraft, deletionToken: result.deletionToken };
}

export async function deleteCloudProject(operation, checkpointOwner, signal) {
  const target = normalizeOperation(operation);
  if (!target || !isCheckpointOwner(checkpointOwner)) throw new TypeError('A verified project deletion is required.');
  const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
  const response = await accountApiRequest(fetch, '/api/latex/projects/' + encodeURIComponent(target.projectId), {
    method: 'DELETE', signal: requestSignal,
    headers: {
      'X-Strata-Checkpoint-Owner': checkpointOwner,
      'X-Strata-Expected-Revision': String(target.revision),
      'Idempotency-Key': target.id,
      ...(target.deletionToken && { 'X-Strata-Deletion-Token': target.deletionToken }),
    },
  });
  if (response.status === 204) return 'deleted';
  const result = await response.json().catch(() => null);
  const codes = rejections[response.status];
  return typeof result?.error === 'string' && codes && Object.hasOwn(codes, result.error) ? codes[result.error] : 'unconfirmed';
}
