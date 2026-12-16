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
let latest;

function normalizeOperation(value) {
  if (!validLocalId(value?.id) || typeof value.projectId !== 'string' || !projectIdPattern.test(value.projectId) ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.deletionToken !== undefined && !validToken(value.deletionToken)) ||
      (value.title !== undefined && !validCloudProjectTitle(value.title))) return null;
  const { id, projectId, revision, title, deletionToken } = value;
  return { id, projectId, revision, ...(title !== undefined && { title }), ...(deletionToken && { deletionToken }) };
}

function readTabRecord() {
  const raw = sessionStorage.getItem(storageKey);
  return raw && raw.length <= 1100 ? JSON.parse(raw) : null;
}

// The tab retains the exact confirmed operation even when the project disappears from the list.
export async function openCloudProjectDeletion(checkpointOwner) {
  if (!isCheckpointOwner(checkpointOwner)) return null;
  let scope;
  let saved;
  try {
    scope = await sha256(encoder.encode(checkpointOwner));
    saved = readTabRecord();
  } catch { /* The operation can still be kept in this page. */ }
  const record = latest?.checkpointOwner === checkpointOwner ? latest.operation :
    scope && saved?.scope === scope ? normalizeOperation(saved.operation) : null;

  return {
    record,
    save(operation) {
      latest = { checkpointOwner, operation: normalizeOperation(operation) };
      if (!scope) return;
      try {
        if (latest.operation) sessionStorage.setItem(storageKey, JSON.stringify({ scope, operation: latest.operation }));
        else if (readTabRecord()?.scope === scope) sessionStorage.removeItem(storageKey);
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
