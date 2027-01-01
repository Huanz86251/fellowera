import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { accountApiRead } from '../shared/account-retry.js';
import { readAccountBackupReviews } from './accountBackupReviews.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { materializeSavedPrivateAssets } from './accountPrivateAssets.js';
import { readAccountBackupCatalog } from './accountProjectCatalog.js';
import { readSavedAccountDocument } from './accountSave.js';
import { prepareSavedVersionZip, prepareWorkingDraftZip, readAccountSavedVersions } from './accountSavedVersions.js';
import { exportProject } from './archive.js';
import { snapshotDigestHex } from './roomSnapshotDigest.js';

function changed() {
  return Object.assign(new Error('The project or account changed during export.'), { code: 'backup-changed' });
}

async function readJson(path, { request, signal }, headers) {
  const { response, result } = await accountApiRead(request, path, { headers, signal });
  if ([401, 403, 404, 409].includes(response.status)) throw changed();
  if (response.status !== 200 || !result) throw new Error('Backup data unavailable.');
  return result;
}

function profileText(value, limit) {
  return value === null || (typeof value === 'string' && value.length <= limit && value.isWellFormed());
}

export async function readAccountBackupPlan(checkpointOwner, { request = fetch, signal } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) throw changed();
  const profile = await readJson('/api/latex/auth/session?include=account-profile', { request, signal });
  if (profile.signedIn !== true || profile.checkpointOwner !== checkpointOwner || !profile.account) throw changed();
  const { displayName, verifiedEmail } = profile.account;
  if (!profileText(displayName, 120) || !profileText(verifiedEmail, 254)) throw changed();
  const owned = [];
  const shared = [];
  for (const { id, title = null, role, revision, format, committedAt } of await readAccountBackupCatalog(checkpointOwner, { request, signal })) {
    if (role === 'owner') owned.push({ id, title, revision, committedAt, source: format === 'yjs-v1' && revision > 0 });
    else shared.push({ id, title, role });
  }
  return { account: { displayName, verifiedEmail }, owned, shared };
}

async function retainedHistory(project, manifest, options) {
  const versions = [];
  const ids = new Set();
  let before;
  do {
    const page = await readAccountSavedVersions(project.id, options.checkpointOwner, { ...options, before, timeline: true });
    for (const version of page.versions) {
      if (ids.has(version.snapshotId)) throw changed();
      ids.add(version.snapshotId);
      // Older history responses have no validated label field.
      versions.push(page.labelsAvailable ? version : { ...version, label: undefined });
    }
    before = page.nextBefore;
  } while (before !== null);
  // A restore can advance the logical revision while reusing an older physical snapshot.
  const heads = versions.filter(version => version.isHead);
  if (heads.length !== 1 || heads[0].snapshotId !== manifest.snapshotId || heads[0].sha256 !== manifest.headDigest) throw changed();
  return versions;
}

async function readManifest(project, options) {
  const { checkpointOwner } = options;
  const manifest = await readJson('/api/latex/projects/' + project.id + '?exportDraft=manifest', options, {
    'X-Strata-Checkpoint-Owner': checkpointOwner, 'X-Strata-Expected-Revision': String(project.revision),
  });
  if (manifest.projectId !== project.id || manifest.revision !== project.revision || !isSavedDigest(manifest.headDigest) ||
      typeof manifest.snapshotId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(manifest.snapshotId) ||
      typeof manifest.retainedDownloads !== 'boolean' ||
      (manifest.draftDigest !== null && !isSavedDigest(manifest.draftDigest))) throw changed();
  return manifest;
}

async function readProjectState(project, options) {
  const { checkpointOwner, history, reviews } = options;
  const scoped = { ...options, expectedRevision: project.revision };
  const manifest = await readManifest(project, options);
  return {
    manifest,
    versions: history && manifest.retainedDownloads ? await retainedHistory(project, manifest, scoped) : null,
    discussions: reviews ? await readAccountBackupReviews(project.id, checkpointOwner, scoped) : null,
  };
}

async function fingerprint(state) {
  const bytes = new TextEncoder().encode(JSON.stringify(state));
  return snapshotDigestHex(await crypto.subtle.digest('SHA-256', bytes));
}

async function savedArchive(project, manifest, options) {
  const { doc, draft } = await readSavedAccountDocument(project, { ...options, expectedDigest: manifest.headDigest });
  doc.destroy();
  const source = await materializeSavedPrivateAssets(project, draft, { ...options, backupManifest: manifest });
  return exportProject(source, null, null, { signal: options.signal, backup: true });
}

async function addProject(project, index, record, state, add, options) {
  const { manifest, versions, discussions } = state;
  const { checkpointOwner } = options;
  const name = Array.from(project.title ?? '').slice(0, 36).join('').replace(/[^\p{L}\p{N}_-]+/gu, '-');
  const directory = 'projects/' + String(index + 1).padStart(3, '0') + (name ? '-' + name : '') + '/';
  record.saved = directory + 'saved-v' + project.revision + '.zip';
  await add(record.saved, await savedArchive(project, manifest, options));
  if (manifest.draftDigest !== null) {
    const draft = await prepareWorkingDraftZip(project.id, checkpointOwner, project.revision, options);
    if (draft?.draftDigest !== manifest.draftDigest || draft.snapshotId !== manifest.snapshotId) throw changed();
    record.workingDraft = directory + 'working-draft.zip';
    await add(record.workingDraft, draft.archive);
  }
  if (discussions) {
    record.reviews = directory + 'reviews.json';
    await add(record.reviews, discussions);
  }
  if (!options.history) return;
  if (!versions) {
    record.history = 'unavailable';
    return;
  }
  record.history = [];
  for (const version of versions) {
    const { revision, committedAt, label, isHead } = version;
    const path = isHead ? record.saved : directory + 'history/v' + revision + '.zip';
    if (!isHead) {
      const { archive } = await prepareSavedVersionZip(project.id, checkpointOwner, version, {
        ...options, backup: true, expectedRevision: project.revision,
      });
      await add(path, archive);
    }
    record.history.push({ revision, committedAt, label, path });
  }
}

// Assemble locally, one nested source ZIP at a time. Never offer a partial download
// if a working copy, review, retained version or membership changes along the way.
export async function prepareAccountBackup(checkpointOwner, plan, { request = fetch, signal = new AbortController().signal,
  history = false, reviews = false, onProgress } = {}) {
  const options = { request, signal, checkpointOwner, history, reviews };
  const verifyPlan = async () => {
    const current = await readAccountBackupPlan(checkpointOwner, options);
    if (JSON.stringify(plan) !== JSON.stringify(current)) throw changed();
  };
  await verifyPlan();
  // Streaming readers need the size and CRC in each stored member's local header.
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false, dataDescriptor: false });
  const add = (name, data) => writer.add(name, data instanceof Blob ? new BlobReader(data) :
    new TextReader(JSON.stringify(data, null, 2)), { level: 0, signal });
  const proofs = new Map();
  const projects = [];
  for (const [index, project] of plan.owned.entries()) {
    signal.throwIfAborted();
    const progress = { current: index + 1, total: plan.owned.length };
    onProgress?.(progress);
    const { title, revision, committedAt } = project;
    const record = { title, revision, committedAt };
    projects.push(record);
    if (!project.source) {
      record.source = 'unavailable';
      continue;
    }
    const state = await readProjectState(project, options);
    proofs.set(project, await fingerprint(state));
    try {
      await addProject(project, index, record, state, add, { ...options, onProgress: ({ phase, value, max }) => {
        if (phase === 'attachments') onProgress?.(value === max ? progress : { ...progress, attachment: { value, max } });
      } });
    } catch (error) {
      signal.throwIfAborted();
      // The private object service can decline a read if a collaborator edited
      // the draft in flight. Distinguish that case from a transport failure.
      if (JSON.stringify(await readManifest(project, options)) !== JSON.stringify(state.manifest)) throw changed();
      throw error;
    }
  }
  onProgress?.({ checking: true });
  await add('index.json', { format: 1, account: plan.account, included: { history, reviews }, projects,
    sharedWithYou: plan.shared.map(({ title, role }) => ({ title, role })) });
  const archive = await writer.close();
  for (const [project, proof] of proofs) {
    if (await fingerprint(await readProjectState(project, options)) !== proof) throw changed();
  }
  await verifyPlan();
  signal.throwIfAborted();
  return { archive, incompleteHistory: projects.some(project => project.history === 'unavailable') };
}
