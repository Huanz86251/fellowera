import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest, accountApiUrl } from './accountEndpoint.js';
import { accountUploadResponseMs, maxRoomUpdateBytes } from './accountRoomLimits.js';
import { validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';

const slotPrefix = 'strata.latex.cloud-project-creation.v1/';
const privateCopyPrefix = 'strata.latex.private-copy-resume.v1/';
const encoder = new TextEncoder();
const memory = new Map();
const scopeLimit = 4;
const projectIdentifier = /^[A-Za-z0-9_-]{1,128}$/u;

export function validCloudProjectTitle(title) {
  return typeof title === 'string' && title.length > 0 && title.length <= 120 &&
    title === title.trim() && title.isWellFormed() && !/[\u0000-\u001F\u007F-\u009F]/u.test(title);
}

export function validCloudProjectOperation(value) {
  return value && validLocalId(value.id) && validCloudProjectTitle(value.title);
}

function parseOperation(value) {
  if (typeof value !== 'string' || !value.length || value.length > 900) return null;
  try {
    const operation = JSON.parse(value);
    return validCloudProjectOperation(operation) ? { id: operation.id, title: operation.title } : null;
  } catch { return null; }
}

export async function openCloudProjectCreation(checkpointOwner) {
  if (!isCheckpointOwner(checkpointOwner)) return null;
  let key;
  try { key = slotPrefix + await sha256(encoder.encode(checkpointOwner)); }
  catch { return null; }
  let storage;
  let saved = null;
  try { storage = sessionStorage; saved = storage.getItem(key); }
  catch { storage = null; }
  const current = memory.has(key) ? memory.get(key) : saved;

  function save(operation) {
    const value = operation && validCloudProjectOperation(operation)
      ? JSON.stringify({ id: operation.id, title: operation.title }) : null;
    memory.delete(key);
    memory.set(key, value);
    if (memory.size > scopeLimit) memory.delete(memory.keys().next().value);
    if (!storage) return false;
    try {
      if (value === null) {
        storage.removeItem(key);
        memory.delete(key);
      } else {
        if (storage.getItem(key) === null) {
          let scopes = 0;
          for (let index = 0; index < storage.length; index++) {
            if (storage.key(index)?.startsWith(slotPrefix)) scopes++;
          }
          if (scopes >= scopeLimit) return false;
        }
        storage.setItem(key, value);
      }
      return true;
    } catch { return false; }
  }

  return { record: parseOperation(current), retainedOnReload: Boolean(storage) && current === saved, save };
}

function cloudCopyRecord(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3 || !validLocalId(value.operationId)) return null;
  const { operationId, updateDigest, clientId, manifestDigest, resumable } = value;
  if (typeof updateDigest === 'string' && /^[a-f0-9]{64}$/u.test(updateDigest) &&
      Number.isInteger(clientId) && clientId >= 0 && clientId <= 0xffffffff) {
    return { operationId, updateDigest, clientId };
  }
  if (typeof manifestDigest === 'string' && /^[a-f0-9]{64}$/u.test(manifestDigest) && typeof resumable === 'boolean') {
    return { operationId, manifestDigest, resumable };
  }
  return null;
}

export async function openPrivateCloudCopyStorage(draftId, checkpointOwner, options = {}) {
  if (!validLocalId(draftId) || !isCheckpointOwner(checkpointOwner)) return null;
  let key;
  let storage;
  try {
    storage = options.storage ?? sessionStorage;
    const origin = options.origin ?? new URL(accountApiUrl('/api/latex/projects'), location.origin).origin;
    key = privateCopyPrefix + await sha256(encoder.encode(JSON.stringify([origin, checkpointOwner, draftId])));
  } catch { return null; }

  function read() {
    try {
      const text = storage.getItem(key);
      return text && text.length <= 200 ? cloudCopyRecord(JSON.parse(text)) : null;
    } catch { return null; }
  }

  return {
    read,
    save(record) {
      const value = cloudCopyRecord(record);
      if (!value) return false;
      try { storage.setItem(key, JSON.stringify(value)); return true; }
      catch { return false; }
    },
    clear(operationId) {
      if (read()?.operationId !== operationId) return;
      try { storage.removeItem(key); } catch { /* Keep the exact retry if the slot can still be read. */ }
    },
  };
}

export function cloudProjectCreationError(code, status) {
  return Object.assign(new Error(code), { code, status });
}

export async function createCloudProject(operation, checkpointOwner, signal, snapshot) {
  if (!isCheckpointOwner(checkpointOwner) || !validCloudProjectOperation(operation)) throw cloudProjectCreationError('project-create-input');
  if (snapshot && (!(snapshot instanceof Uint8Array) || snapshot.byteLength > maxRoomUpdateBytes)) throw cloudProjectCreationError('snapshot-too-large');
  const current = snapshot ? AbortSignal.any([signal, AbortSignal.timeout(accountUploadResponseMs)]) : signal;
  const response = await accountApiRequest(fetch, '/api/latex/projects' + (snapshot ? '/copy' : ''), {
    method: 'POST', signal: current,
    headers: { 'Content-Type': snapshot ? 'application/vnd.strata.yjs-update' : 'application/json',
      'X-Strata-Checkpoint-Owner': checkpointOwner, 'Idempotency-Key': operation.id,
      ...(snapshot && { 'X-FellowEra-Project-Title': encodeURIComponent(operation.title) }) },
    body: snapshot ?? JSON.stringify({ title: operation.title }),
  });
  return readCloudProjectCreationReceipt(response, operation);
}

export async function readCloudProjectCreationReceipt(response, operation) {
  const result = await response.json().catch(() => null);
  if (response.status !== 201 || !result || typeof result.projectId !== 'string' || !projectIdentifier.test(result.projectId) ||
      result.title !== operation.title || result.role !== 'owner' || result.revision !== 1) {
    throw cloudProjectCreationError(response.ok ? 'project-create-unconfirmed' : result?.error ?? 'project-create-unconfirmed', response.status);
  }
  return result;
}
