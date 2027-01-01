import * as Y from 'yjs';
import { accountHttpsOrigin } from '../shared/account-api.js';
import { readAccountJson } from '../shared/account-retry.js';
import { fitSuggestedFilename } from '../shared/io.js';
import { proposalDisplayName } from './accountAiTasks.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { accountApiRequest, isRetainedSaveActorId, isRetainedVersionLabelOperationId, normalizeRetainedVersionLabel,
  retainedAuthorHistoryAccept, retainedRecoveryHeader, savedSnapshotBytesHeader } from './accountEndpoint.js';
import { materializeDraftExportPrivateAssets, materializeRetainedPrivateAssets, readVerifiedAccountBytes } from './accountPrivateAssets.js';
import { maxAccountSnapshotBytes, roomSnapshotMediaType, validateAccountDocument, verifySavedAccountSession } from './accountSave.js';
import { exportProject } from './archive.js';
import { createCompileControlProgress } from './compileControlProgress.js';
import { privateProjectAssets } from './privateAssetReference.js';
import { requireRecoveryFontArchiveCapacity } from './project.js';
import { parsePublicFontRecoveryProfile, publicFontRecoveryHeader, requireRecoveryPublicFont } from './publicFont.js';

const accountId = /^[A-Za-z0-9_-]{1,128}$/u;
const maxVersionsPerPage = 25;

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function historyError(code, cause) {
  return Object.assign(new Error(code, { cause }), { code });
}

async function readVersionResponse(request, path, options, { unavailable = 'saved-versions-access', draftExport = false } = {}) {
  options.signal?.throwIfAborted();
  let response;
  try {
    response = await accountApiRequest(request, path, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    throw historyError('saved-versions-temporary', error);
  }
  if (options.signal?.aborted) {
    void response.body?.cancel().catch(() => {});
    options.signal.throwIfAborted();
  }
  if (response.ok) return response;
  if (draftExport && response.status === 409) {
    const conflict = await response.json().catch(() => null);
    options.signal?.throwIfAborted();
    throw historyError(conflict?.error === 'revision-conflict' ? 'saved-version-unavailable' : 'review-session-changed');
  }
  void response.body?.cancel().catch(() => {});
  if (response.status === 409) throw historyError('review-session-changed');
  if (response.status === 408 || response.status === 429 || response.status >= 500) {
    throw historyError('saved-versions-temporary');
  }
  throw historyError([401, 403].includes(response.status) ? 'saved-versions-access' : unavailable);
}

async function readVersionJson(response, signal) {
  try { return await readAccountJson(response, signal, { invalidAsNull: true }); }
  catch (error) {
    signal?.throwIfAborted();
    throw historyError('saved-versions-temporary', error);
  }
}

function projectPath(projectId, checkpointOwner) {
  if (typeof projectId !== 'string' || !accountId.test(projectId) || !isCheckpointOwner(checkpointOwner)) {
    throw historyError('saved-versions-access');
  }
  return '/api/latex/projects/' + projectId;
}

function projectSnapshots(projectId, checkpointOwner) {
  return projectPath(projectId, checkpointOwner) + '/snapshots';
}

function versionRecord(version) {
  return version && typeof version.snapshotId === 'string' && accountId.test(version.snapshotId) &&
    positiveInteger(version.revision) && positiveInteger(version.byteLength) && version.byteLength <= maxAccountSnapshotBytes &&
    typeof version.committedAt === 'string' && Number.isFinite(Date.parse(version.committedAt)) &&
    isSavedDigest(version.sha256) && typeof version.isHead === 'boolean';
}

function retainedActor(actor) {
  if (!isRetainedSaveActorId(actor?.id)) return false;
  if (actor.id === 'guest') return actor.kind === 'guest' && actor.displayName === undefined;
  if (actor.kind === 'former') return actor.displayName === undefined;
  return actor.kind === 'member' && (actor.displayName === undefined ||
    Boolean(actor.displayName) && proposalDisplayName(actor.displayName) === actor.displayName);
}

function normalizedVersionLabel(label) {
  return typeof label === 'string' && normalizeRetainedVersionLabel(label) === label;
}

function versionLabelState(value) {
  return Number.isSafeInteger(value?.labelVersion) && value.labelVersion >= 0 &&
    (value.label === null || (value.labelVersion > 0 && normalizedVersionLabel(value.label)));
}

async function readSavedVersionPage(projectId, checkpointOwner, { before, signal, request = fetch,
  timeline = false, savedBy, label, expectedRevision } = {}) {
  const path = projectSnapshots(projectId, checkpointOwner);
  if ((before !== undefined && !positiveInteger(before)) ||
      (savedBy !== undefined && (!timeline || !isRetainedSaveActorId(savedBy))) ||
      (label !== undefined && (!timeline || !normalizedVersionLabel(label)))) {
    throw historyError('saved-versions-invalid');
  }
  const query = new URLSearchParams();
  if (before !== undefined) query.set('before', String(before));
  if (savedBy !== undefined) query.set('savedBy', savedBy);
  if (label !== undefined) query.set('label', label);
  const response = await readVersionResponse(request, path + (query.size ? '?' + query : ''), {
    signal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner, ...(timeline && { Accept: retainedAuthorHistoryAccept }) },
  });
  const page = await readVersionJson(response, signal);
  if (page?.projectId !== projectId || !Number.isSafeInteger(page.headRevision) || page.headRevision < 0 ||
      !Array.isArray(page.versions) || page.versions.length > maxVersionsPerPage) throw historyError('saved-versions-invalid');
  // Restores can reuse a snapshot. An account export must still match the
  // planned logical revision, including the recheck after each download.
  if (expectedRevision !== undefined && page.headRevision !== expectedRevision) throw historyError('saved-version-unavailable');
  const authors = timeline && page.timelineVersion === 1;
  if ((timeline && page.timelineVersion !== undefined || savedBy !== undefined) && !authors) {
    throw historyError('saved-versions-invalid');
  }
  const labels = authors && page.labelsAvailable === true;
  if (label !== undefined && !labels) throw historyError('saved-versions-invalid');

  const ids = new Set();
  let previous = before ?? Infinity;
  let sawHead = false;
  for (const version of page.versions) {
    if (!versionRecord(version) || ids.has(version.snapshotId) || version.revision >= previous || version.revision > page.headRevision ||
        (version.isHead && sawHead) || (authors && (!retainedActor(version.savedBy) ||
          (savedBy !== undefined && version.savedBy.id !== savedBy))) ||
        (labels && (!versionLabelState(version) || (label !== undefined && version.label !== label)))) {
      throw historyError('saved-versions-invalid');
    }
    ids.add(version.snapshotId);
    previous = version.revision;
    sawHead ||= version.isHead;
  }
  if (page.nextBefore !== null && (page.versions.length !== maxVersionsPerPage || page.nextBefore !== previous)) {
    throw historyError('saved-versions-invalid');
  }
  signal?.throwIfAborted();
  return { headRevision: page.headRevision, versions: page.versions, nextBefore: page.nextBefore,
    ...(authors && { timelineVersion: 1 }), ...(labels && { labelsAvailable: true }) };
}

export async function readAccountSavedVersions(projectId, checkpointOwner, options) {
  const { headRevision: _headRevision, ...page } = await readSavedVersionPage(projectId, checkpointOwner, options);
  return page;
}

async function readVersionDirectory(kind, projectId, checkpointOwner, { before, signal, request = fetch }) {
  const path = projectSnapshots(projectId, checkpointOwner);
  if (before !== undefined && !positiveInteger(before)) throw historyError('saved-versions-invalid');
  const response = await readVersionResponse(request, path + '?' + kind + '=1' + (before === undefined ? '' : '&before=' + before), {
    signal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner, Accept: retainedAuthorHistoryAccept },
  });
  const page = await readVersionJson(response, signal);
  const entries = page?.[kind];
  if (page?.projectId !== projectId || page.timelineVersion !== 1 || !Array.isArray(entries) ||
      entries.length > maxVersionsPerPage) throw historyError('saved-versions-invalid');
  const ids = new Set();
  let previous = before ?? Infinity;
  for (const entry of entries) {
    const key = kind === 'actors' ? (retainedActor(entry) && entry.id) : (normalizedVersionLabel(entry?.label) && entry.label);
    if (!key || ids.has(key) || !positiveInteger(entry.lastRevision) || entry.lastRevision >= previous) {
      throw historyError('saved-versions-invalid');
    }
    ids.add(key);
    previous = entry.lastRevision;
  }
  if (page.nextBefore !== null && (entries.length !== maxVersionsPerPage || page.nextBefore !== previous)) {
    throw historyError('saved-versions-invalid');
  }
  signal?.throwIfAborted();
  return { [kind]: entries, nextBefore: page.nextBefore };
}

export function readSavedVersionActors(projectId, checkpointOwner, options = {}) {
  return readVersionDirectory('actors', projectId, checkpointOwner, options);
}

export function readSavedVersionLabels(projectId, checkpointOwner, options = {}) {
  return readVersionDirectory('labels', projectId, checkpointOwner, options);
}

export async function saveSavedVersionLabel(projectId, checkpointOwner, version, { label, operationId, signal, request = fetch }) {
  const path = projectSnapshots(projectId, checkpointOwner);
  const normalized = normalizeRetainedVersionLabel(label);
  if (!versionRecord(version) || !versionLabelState(version) || normalized === undefined ||
      !isRetainedVersionLabelOperationId(operationId)) throw historyError('saved-version-label-invalid');
  const { snapshotId, revision, labelVersion } = version;
  let response;
  try {
    response = await accountApiRequest(request, path + '/' + snapshotId, {
      method: 'PATCH', signal, headers: {
        'X-Strata-Checkpoint-Owner': checkpointOwner, 'Idempotency-Key': operationId,
        Accept: retainedAuthorHistoryAccept, 'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision, expectedLabelVersion: labelVersion, label: normalized }),
    });
  } catch (error) {
    signal?.throwIfAborted();
    throw historyError('saved-version-label-unconfirmed', error);
  }
  const result = await response.json().catch(() => null);
  signal?.throwIfAborted();
  const state = result?.projectId === projectId && result.snapshotId === snapshotId && result.revision === revision &&
    versionLabelState(result) && { projectId, snapshotId, revision, label: result.label, labelVersion: result.labelVersion };
  if (response.status === 200 && state && state.labelVersion === labelVersion + 1 && state.label === normalized) return state;
  if (response.status === 409 && result?.error === 'saved-version-label-changed' && state) {
    throw Object.assign(historyError(result.error), { current: state });
  }
  if (response.status === 404 || (response.status === 409 && result?.error === 'revision-conflict')) {
    throw historyError('saved-version-unavailable');
  }
  if ([401, 403].includes(response.status)) throw historyError('saved-versions-access');
  if (response.status === 423) throw historyError('project-recovery-read-only');
  if (response.status === 409 && ['review-session-changed', 'operation-conflict', 'saved-version-label-operation-conflict'].includes(result?.error)) {
    throw historyError(result.error);
  }
  if ([400, 405, 413, 415].includes(response.status)) throw historyError('saved-version-label-invalid');
  throw historyError('saved-version-label-unconfirmed');
}

async function readExactSavedVersion(projectId, checkpointOwner, version, { signal, request, recoveryFontOrigin }) {
  const path = projectSnapshots(projectId, checkpointOwner);
  if (!versionRecord(version)) throw historyError('saved-version-unavailable');
  signal.throwIfAborted();
  const response = await readVersionResponse(request, path + '/' + version.snapshotId, {
    signal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner, 'X-Strata-Expected-Revision': String(version.revision) },
  }, { unavailable: 'saved-version-unavailable' });
  return readVersionPayload(response, version, signal, recoveryFontOrigin);
}

// Fetch decodes compressed bodies. Content-Length may count wire bytes or be absent.
function snapshotLength(response) {
  return response.headers.get(savedSnapshotBytesHeader) ?? response.headers.get('content-length');
}

async function readVersionPayload(response, version, signal, recoveryFontOrigin) {
  if (response.status !== 200 || response.headers.get('x-strata-project-revision') !== String(version.revision) ||
      response.headers.get('x-strata-snapshot-id') !== version.snapshotId ||
      response.headers.get('x-strata-snapshot-sha256') !== version.sha256) {
    await response.body?.cancel();
    throw historyError('saved-version-unavailable');
  }
  const recovery = recoveryFontOrigin !== undefined;
  const recoveryMarker = response.headers.get(retainedRecoveryHeader);
  const signedHeader = response.headers.get(publicFontRecoveryHeader);
  const signedFont = parsePublicFontRecoveryProfile(signedHeader);
  const mixed = signedFont?.privateAssets === true;
  if ((recoveryMarker !== null && recoveryMarker !== '1') || (recovery ? !signedFont : signedHeader !== null) ||
      response.headers.get('content-type') !== roomSnapshotMediaType || !response.body ||
      snapshotLength(response) !== String(version.byteLength)) {
    await response.body?.cancel();
    throw historyError('saved-versions-invalid');
  }
  // A Fetch stream can fail after the headers arrive. Keep transport failures
  // separate from size, digest and document validation errors.
  const bytes = await readVerifiedAccountBytes(response.body, { bytes: version.byteLength, sha256: version.sha256 }, signal)
    .catch(error => {
      signal.throwIfAborted();
      throw historyError(error instanceof TypeError ? 'saved-versions-temporary' : 'saved-versions-invalid', error);
    });
  const doc = new Y.Doc();
  let draft;
  try {
    Y.applyUpdate(doc, bytes);
    draft = validateAccountDocument(doc);
  } catch (error) {
    signal.throwIfAborted();
    throw historyError('saved-versions-invalid', error);
  } finally {
    doc.destroy();
  }
  if (recovery && (draft.publicFont !== signedFont.reference || mixed !== (privateProjectAssets(draft).length > 0))) {
    throw historyError('saved-versions-invalid');
  }
  if (mixed) {
    accountHttpsOrigin(recoveryFontOrigin);
    requireRecoveryPublicFont(draft);
    requireRecoveryFontArchiveCapacity(draft);
  }
  return { draft, recovery, mixed, restrictedRecovery: recovery || recoveryMarker === '1' };
}

export async function readSavedVersionSource(projectId, checkpointOwner, version, { signal, request = fetch }) {
  const { draft } = await readExactSavedVersion(projectId, checkpointOwner, version, { signal, request });
  await verifySavedAccountSession(projectId, checkpointOwner, { signal, request });
  return draft;
}

async function checkRetainedVersion(projectId, checkpointOwner, version, { signal, request, timeline, expectedRevision }) {
  if (!versionRecord(version)) throw historyError('saved-version-unavailable');
  const before = version.revision < Number.MAX_SAFE_INTEGER ? version.revision + 1 : undefined;
  const { versions: [retained], labelsAvailable, headRevision } = await readSavedVersionPage(projectId, checkpointOwner, {
    before, signal, request, timeline, expectedRevision,
  });
  if (retained?.snapshotId !== version.snapshotId || retained.revision !== version.revision ||
      retained.sha256 !== version.sha256 || retained.byteLength !== version.byteLength) throw historyError('saved-version-unavailable');
  return { retained, labelsAvailable, headRevision };
}

export async function recheckSavedVersion(projectId, checkpointOwner, version, { signal, request = fetch, expectedRevision }) {
  await checkRetainedVersion(projectId, checkpointOwner, version, { signal, request, timeline: false, expectedRevision });
}

export async function recheckSavedVersionHead(projectId, checkpointOwner, version, { signal, request = fetch } = {}) {
  const { headRevision } = await checkRetainedVersion(projectId, checkpointOwner, version, { signal, request, timeline: false });
  return { headRevision };
}

export async function readSavedVersionLabel(projectId, checkpointOwner, version, { signal, request = fetch }) {
  const { retained, labelsAvailable } = await checkRetainedVersion(projectId, checkpointOwner, version, {
    signal, request, timeline: true,
  });
  if (!labelsAvailable) throw historyError('saved-version-label-invalid');
  const { snapshotId, revision, label, labelVersion } = retained;
  return { projectId, snapshotId, revision, label, labelVersion };
}

async function readSavedVersionDraft(projectId, checkpointOwner, version, { signal, onProgress, request, recoveryFontOrigin }) {
  const { draft, recovery, mixed, restrictedRecovery } = await readExactSavedVersion(projectId, checkpointOwner, version,
    { signal, request, recoveryFontOrigin });
  const currentSession = { signal, request };
  await verifySavedAccountSession(projectId, checkpointOwner, currentSession);
  const complete = recovery && !mixed ? draft :
    await materializeRetainedPrivateAssets(projectId, version, draft, { checkpointOwner, signal, onProgress, request });
  if (mixed) await verifySavedAccountSession(projectId, checkpointOwner, currentSession);
  signal.throwIfAborted();
  return { complete, restrictedRecovery };
}

function savedVersionFilename(draft, revision, extension, prefix = '') {
  const title = (draft.title || 'LaTeX').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim() || 'LaTeX';
  return fitSuggestedFilename(title, ' - ' + prefix + 'v' + revision + '.' + extension);
}

export async function prepareSavedVersionZip(projectId, checkpointOwner, version, { signal, onProgress, request = fetch, expectedRevision,
  recoveryFontOrigin, publicFontRequest = fetch, backup = false }) {
  const selected = { ...version };
  const { complete, restrictedRecovery } = await readSavedVersionDraft(projectId, checkpointOwner, selected,
    { signal, onProgress, request, recoveryFontOrigin });
  onProgress?.({ phase: 'prepare' });
  const archive = await exportProject(complete, null, null, { onProgress, recoveryFontOrigin, signal, publicFontRequest, backup });
  // The restricted recovery listener exposes the exact snapshot but has no history listing route.
  if (restrictedRecovery) await verifySavedAccountSession(projectId, checkpointOwner, { signal, request });
  else await recheckSavedVersion(projectId, checkpointOwner, selected, { signal, request, expectedRevision });
  signal.throwIfAborted();
  return { archive, name: savedVersionFilename(complete, selected.revision, 'zip') };
}

export async function prepareWorkingDraftZip(projectId, checkpointOwner, revision,
  { signal = new AbortController().signal, onProgress, request = fetch } = {}) {
  const path = projectPath(projectId, checkpointOwner) + '?exportDraft=';
  if (!positiveInteger(revision)) throw historyError('saved-versions-invalid');
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner, 'X-Strata-Expected-Revision': String(revision) };
  signal.throwIfAborted();
  const read = mode => readVersionResponse(request, path + mode, { method: 'GET', signal, headers },
    { unavailable: 'saved-version-unavailable', draftExport: true });
  const response = await read('1');
  const snapshotId = response.headers.get('x-strata-snapshot-id');
  const draftDigest = response.headers.get('x-strata-snapshot-sha256');
  if (response.status === 204) {
    if (response.headers.get('x-strata-project-revision') !== String(revision) || snapshotId !== null || draftDigest !== null ||
        ![null, '0'].includes(response.headers.get('content-length')) || ![null, '0'].includes(response.headers.get(savedSnapshotBytesHeader))) {
      throw historyError('saved-versions-invalid');
    }
    signal.throwIfAborted();
    await verifySavedAccountSession(projectId, checkpointOwner, { signal, request });
    signal.throwIfAborted();
    return null;
  }
  const byteLength = Number(snapshotLength(response));
  if (!snapshotId || !accountId.test(snapshotId) || !isSavedDigest(draftDigest) || !positiveInteger(byteLength) ||
      byteLength > maxAccountSnapshotBytes || response.headers.has(retainedRecoveryHeader)) {
    void response.body?.cancel().catch(() => {});
    throw historyError('saved-versions-invalid');
  }

  // The saved snapshot identifies the base. Independent drafts on that base have distinct digests.
  const version = { snapshotId, revision, byteLength, sha256: draftDigest };
  const { draft } = await readVersionPayload(response, version, signal);
  await verifySavedAccountSession(projectId, checkpointOwner, { signal, request });
  const complete = await materializeDraftExportPrivateAssets(projectId, version, draft, { checkpointOwner, signal, onProgress, request });
  signal.throwIfAborted();
  onProgress?.({ phase: 'prepare' });
  const archive = await exportProject(complete, null, null, { onProgress, signal, backup: true });
  signal.throwIfAborted();
  const check = await read('check');
  if (check.status !== 200 || check.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    void check.body?.cancel().catch(() => {});
    throw historyError('saved-version-unavailable');
  }
  const current = await readVersionJson(check, signal);
  signal.throwIfAborted();
  if (current?.projectId !== projectId || current.revision !== revision ||
      current.snapshotId !== snapshotId || current.draftDigest !== draftDigest) throw historyError('saved-version-unavailable');
  return { archive, name: savedVersionFilename(complete, revision, 'zip', 'draft '), draftDigest, snapshotId };
}

export async function prepareSavedVersionPdf(projectId, checkpointOwner, version, { signal, onProgress, request = fetch, compile }) {
  const selected = { ...version };
  const { complete: draft } = await readSavedVersionDraft(projectId, checkpointOwner, selected, { signal, onProgress, request });
  const name = savedVersionFilename(draft, selected.revision, 'pdf');
  const compileProgress = createCompileControlProgress(draft.engine);
  onProgress?.({ phase: 'compile' });
  let pdf;
  try {
    pdf = await compile(draft, signal, (stage, detail) => {
      if (!signal.aborted) onProgress?.({ ...compileProgress(stage, detail), phase: 'compile' });
    });
  } catch (error) {
    signal.throwIfAborted();
    throw historyError('saved-version-compile-failed', error);
  }
  signal.throwIfAborted();
  if (!(pdf instanceof Blob) || pdf.type !== 'application/pdf' || pdf.size === 0) throw historyError('saved-version-compile-failed');

  // This signed owner read checks the selected physical version without transferring the source again.
  await recheckSavedVersion(projectId, checkpointOwner, selected, { signal, request });
  signal.throwIfAborted();
  return { pdf, name };
}
