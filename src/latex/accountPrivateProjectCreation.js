import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { uploadReservedPrivateAsset } from './accountPrivateAssets.js';
import { cloudProjectCreationError, readCloudProjectCreationReceipt, validCloudProjectOperation } from './accountProjectCreation.js';
import { accountUploadResponseMs, maxRoomUpdateBytes } from './accountRoomLimits.js';
import { accountQuotaRefusal } from './accountStorageQuota.js';
import { engineFor, engines, texFile, textFile, validateFiles } from './project.js';
import { publicFontVersion } from './publicFont.js';
import { sha256 } from './reviewExchange.js';

const route = '/api/latex/projects/private-creation/';
const metadataLimit = 768 * 1024;
const commitLimit = maxRoomUpdateBytes + metadataLimit;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const emptyStage = '00000000-0000-0000-0000-000000000000';
const encoder = new TextEncoder();
const plans = new WeakMap();

const invalidInput = () => cloudProjectCreationError('private-creation-input');
const invalidReservation = () => cloudProjectCreationError('project-create-unconfirmed');
const byteLength = (text) => encoder.encode(text).byteLength;
const commitBody = (stageId, texts) => '{"stageId":"' + stageId + '","texts":' + texts + '}';

export async function preparePrivateCloudProject(operation, project, { signal } = {}) {
  signal?.throwIfAborted();
  if (!validCloudProjectOperation(operation)) throw cloudProjectCreationError('project-create-input');
  const identity = { id: operation.id, title: operation.title };
  const { main, files, folders = [], publicFont, regenerateBibliography, comments, exchange, manuscriptEvidence,
    reviewEvidenceUnavailable } = project ?? {};
  const chosenEngine = project?.engine;
  if (!files || typeof files !== 'object' || Array.isArray(files) ||
      typeof main !== 'string' || !texFile(main) || !Object.hasOwn(files, main) || typeof files[main] !== 'string' ||
      chosenEngine !== undefined && !engines.includes(chosenEngine) ||
      publicFont !== undefined && !publicFontVersion(publicFont) ||
      regenerateBibliography !== undefined && typeof regenerateBibliography !== 'boolean' ||
      comments?.length || exchange || manuscriptEvidence || reviewEvidenceUnavailable) throw invalidInput();
  try { validateFiles(files, folders); }
  catch { throw invalidInput(); }
  if (folders.some((path) => !path.isWellFormed())) throw invalidInput();

  const manifest = { title: identity.title, main, engine: chosenEngine ?? engineFor(files[main]), folders: [...folders].sort(),
    ...(publicFont && { publicFont }), regenerateBibliography: regenerateBibliography === true, files: [] };
  const inputs = Object.keys(files).sort().map((path) => [path, files[path]]);
  const assets = new Map();
  const texts = [];
  let assetBytes = 0;
  let textBytes = 0;
  for (const [path, value] of inputs) {
    signal?.throwIfAborted();
    if (!path.isWellFormed() || (typeof value === 'string' ? !value.isWellFormed()
      : !(value instanceof Uint8Array) || !value.byteLength || textFile(path))) throw invalidInput();
    const text = typeof value === 'string';
    const buffer = text ? encoder.encode(value) : value;
    const bytes = buffer.byteLength;
    if (text) {
      textBytes += bytes;
      if (textBytes > maxRoomUpdateBytes) throw cloudProjectCreationError('snapshot-too-large');
      texts.push({ path, text: value });
    } else assetBytes += bytes;
    const digest = await sha256(buffer);
    const entry = { path, kind: text ? 'text' : 'asset', bytes, sha256: digest };
    manifest.files.push(entry);
    if (!text) assets.set(path, { ...entry, data: value });
  }
  signal?.throwIfAborted();
  if (!assets.size) throw invalidInput();
  const reserve = JSON.stringify({ manifest });
  const serializedTexts = JSON.stringify(texts);
  if (byteLength(reserve) > metadataLimit || byteLength(serializedTexts) + commitBody(emptyStage, '').length > commitLimit) {
    throw cloudProjectCreationError('snapshot-too-large');
  }
  const manifestDigest = await sha256(encoder.encode(reserve));
  signal?.throwIfAborted();
  const plan = Object.freeze({ assetCount: assets.size, assetBytes, textBytes, manifestDigest });
  plans.set(plan, { identity, reserve, texts: serializedTexts, assets, attemptedUploads: new Set(),
    active: false, checkpointOwner: null, reservation: null });
  return plan;
}

function validateReservation(result, state) {
  if (!result || typeof result.stageId !== 'string' || !uuid.test(result.stageId) ||
      state.reservation && result.stageId !== state.reservation.stageId ||
      typeof result.expiresAt !== 'string' || !Array.isArray(result.uploads)) throw invalidReservation();
  const expiresAt = Date.parse(result.expiresAt);
  if (!Number.isFinite(expiresAt)) throw invalidReservation();
  if (result.status === 'committed') {
    if (result.uploads.length) throw invalidReservation();
    return { stageId: result.stageId, committed: true };
  }
  if (result.status !== 'reserved' || result.uploads.length !== state.assets.size) throw invalidReservation();
  if (expiresAt <= Date.now()) throw cloudProjectCreationError('private-creation-expired');

  const uploads = new Map();
  const ids = new Set();
  for (const row of result.uploads) {
    const expected = state.assets.get(row?.path);
    if (!expected || row.bytes !== expected.bytes || row.sha256 !== expected.sha256 || uploads.has(row.path) ||
        typeof row.uploadId !== 'string' || !row.uploadId.startsWith('create-') || !uuid.test(row.uploadId.slice(7)) ||
        ids.has(row.uploadId) || row.ready !== undefined && row.ready !== true ||
        state.reservation && state.reservation.uploads.get(row.path) !== row.uploadId) throw invalidReservation();
    uploads.set(row.path, { uploadId: row.uploadId, ready: row.ready === true });
    ids.add(row.uploadId);
  }
  state.reservation = { stageId: result.stageId, uploads: new Map([...uploads].map(([path, upload]) => [path, upload.uploadId])) };
  return { stageId: result.stageId, expiresAt, uploads };
}

async function reserveCreation(state, headers, signal, request) {
  const response = await accountApiRequest(request, route + 'reserve', {
    method: 'POST', signal, headers, body: state.reserve,
  });
  const result = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (response.status !== 200) {
    const error = cloudProjectCreationError(response.ok ? 'project-create-unconfirmed' : result?.error ?? 'project-create-unconfirmed', response.status);
    if (!state.reservation && accountQuotaRefusal(response.status, result?.error) === 'account-quota-limit') {
      error.reservationRefused = true;
    }
    throw error;
  }
  return validateReservation(result, state);
}

export async function createPrivateCloudProject(operation, checkpointOwner, signal, plan,
  { onProgress, request = fetch, resumed = false, resumable = false, onResumable } = {}) {
  signal?.throwIfAborted();
  const state = plans.get(plan);
  if (!state || !validCloudProjectOperation(operation) || operation.id !== state.identity.id ||
      operation.title !== state.identity.title || !isCheckpointOwner(checkpointOwner)) throw invalidInput();
  if (state.checkpointOwner !== null && state.checkpointOwner !== checkpointOwner) {
    throw cloudProjectCreationError('review-session-changed');
  }
  if (state.active) throw cloudProjectCreationError('snapshot-writes-busy');
  state.active = true;
  state.checkpointOwner = checkpointOwner;
  state.resumable ||= resumable;
  function rememberResumable() {
    if (state.resumable) return;
    state.resumable = true;
    onResumable?.();
  }

  const signed = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  const headers = { ...signed, 'Content-Type': 'application/json', 'Idempotency-Key': state.identity.id };
  try {
    onProgress?.({ phase: 'reserve' });
    signal?.throwIfAborted();
    const stage = await reserveCreation(state, headers, signal, request);
    const verify = () => {
      signal?.throwIfAborted();
      if (!stage.committed && stage.expiresAt <= Date.now()) throw cloudProjectCreationError('private-creation-expired');
    };
    if (!stage.committed) {
      let value = 0;
      for (const [path, asset] of state.assets) {
        verify();
        const upload = stage.uploads.get(path);
        const progress = (received = 0, transferring = false) => onProgress?.({
          phase: 'upload', path, value: value + received, max: plan.assetBytes, transferring,
        });
        if (!upload.ready) {
          progress(0, true);
          verify();
          if (asset.data.byteLength !== asset.bytes || await sha256(asset.data) !== asset.sha256) {
            throw cloudProjectCreationError('operation-conflict');
          }
          verify();
          try {
            const previousAttempt = state.attemptedUploads.has(upload.uploadId);
            const partTransport = { resumable: state.resumable, onResumable: rememberResumable };
            state.attemptedUploads.add(upload.uploadId);
            await uploadReservedPrivateAsset({ headers: signed, verify }, { ...upload, data: asset.data, digest: asset.sha256 },
              { signal, request, confirmFirst: resumed || previousAttempt, partTransport,
                onProgress: onProgress && (bytes => progress(bytes, true)) });
          } catch (error) {
            verify();
            if (accountQuotaRefusal(error?.status, error?.code)) throw error;
            throw Object.assign(cloudProjectCreationError('private-asset-upload'), { path, cause: error });
          }
        }
        value += asset.bytes;
        progress();
      }
    }
    onProgress?.({ phase: 'commit' });
    verify();
    const expiry = AbortSignal.timeout(accountUploadResponseMs);
    const response = await accountApiRequest(request, route + 'commit', {
      method: 'POST', signal: signal ? AbortSignal.any([signal, expiry]) : expiry, headers, body: commitBody(stage.stageId, state.texts),
    });
    const created = await readCloudProjectCreationReceipt(response, state.identity);
    signal?.throwIfAborted();
    return created;
  } finally {
    state.active = false;
  }
}
