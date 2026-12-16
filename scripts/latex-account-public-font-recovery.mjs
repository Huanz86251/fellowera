import { createHash } from 'node:crypto';
import { accountHttpsOrigin } from '../src/shared/account-api.js';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { privateProjectAssets } from '../src/latex/privateAssetReference.js';
import { projectMaps, requireRecoveryFontArchiveCapacity } from '../src/latex/project.js';
import { publicFontVersion, requireRecoveryPublicFont } from '../src/latex/publicFont.js';
import { inlineArchivedSourceHold } from './latex-account-inline-sources.mjs';

const selectionFields = ['projectId', 'ownerId', 'snapshotId', 'snapshotRevision', 'snapshotSha256'];
const id = /^[A-Za-z0-9_-]{1,128}$/u;
const digest = /^[a-f0-9]{64}$/u;

function held(reason) {
  throw Object.assign(new Error('account-recovery-copy-held: ' + reason), { code: 'account-recovery-copy-held', reason });
}

export function normalizePublicFontRecovery({ selectedSnapshot, siteOrigin, apiOrigin }) {
  if (!selectedSnapshot || typeof selectedSnapshot !== 'object' || Reflect.ownKeys(selectedSnapshot).length !== selectionFields.length ||
      !selectionFields.every(key => Object.hasOwn(selectedSnapshot, key))) held('invalid-public-font-selection');
  const { projectId, ownerId, snapshotId, snapshotRevision, snapshotSha256 } = selectedSnapshot;
  if (![projectId, ownerId, snapshotId].every(value => typeof value === 'string' && id.test(value)) ||
      !Number.isSafeInteger(snapshotRevision) || snapshotRevision < 1 ||
      typeof snapshotSha256 !== 'string' || !digest.test(snapshotSha256)) held('invalid-public-font-selection');
  const site = accountHttpsOrigin(siteOrigin);
  const api = accountHttpsOrigin(apiOrigin);
  const hosts = [site, api].map(origin => new URL(origin).hostname);
  if (!hosts.every(host => host.endsWith('.test')) || hosts[0] === hosts[1]) held('public-font-recovery-origins');
  return Object.freeze({ projectId, ownerId, snapshotId, snapshotRevision, snapshotSha256, siteOrigin: site, apiOrigin: api });
}

export function matchesPublicFontRecoverySlot(selected, records) {
  return Array.isArray(records) && records.length > 0 && records.every(record =>
    record && selectionFields.every(field => record[field] === selected[field]));
}

export function archivedPublicFontHold(doc, source, required = false) {
  const settings = projectMaps(doc).settings;
  if (!required && !settings.has('publicFont')) return null;
  const reference = settings.get('publicFont');
  if (!publicFontVersion(reference) || source.publicFont !== reference) return 'unverified-public-font-reference';
  try { requireRecoveryPublicFont(source); }
  catch { return 'invalid-public-font-layout'; }
  return null;
}

export function readVerifiedPublicFontSource(db, selected, allowPrivate = false) {
  if (!db.isTransaction) throw new TypeError('Recovered source verification requires the writer transaction.');
  const { projectId, ownerId, snapshotId, snapshotRevision, snapshotSha256 } = selected;
  const stored = db.prepare(`SELECT p.history_id AS historyId, s.payload
    FROM main.latex_snapshots AS s JOIN main.latex_projects AS p ON p.id = s.project_id
    WHERE p.id = ? AND p.owner_id = ? AND s.owner_id = p.owner_id AND s.id = ? AND s.revision = ? AND s.digest = ?
      AND p.history_revision = p.revision AND p.history_id IS NOT NULL AND s.format = 'yjs-v1'
      AND s.byte_length BETWEEN 1 AND ? AND typeof(s.payload) = 'blob' AND length(s.payload) = s.byte_length`)
    .get(projectId, ownerId, snapshotId, snapshotRevision, snapshotSha256, maxRoomUpdateBytes);
  if (!stored || createHash('sha256').update(stored.payload).digest('hex') !== snapshotSha256) held('unverified-public-font-snapshot');
  let publicFont, privateAssetCount;
  const reason = inlineArchivedSourceHold(stored.payload, (doc, source) => {
    const font = archivedPublicFontHold(doc, source, true);
    if (font) return font;
    try { requireRecoveryFontArchiveCapacity(source); }
    catch { return 'public-font-archive-limit'; }
    publicFont = source.publicFont;
    privateAssetCount = privateProjectAssets(source).length;
    return null;
  }, { allowPublicFont: true, allowPrivate });
  if (reason) held(reason);
  return { historyId: stored.historyId, publicFont, privateAssetCount };
}

// The restored coverage was compared against the authenticated archive under this same transaction.
export function verifyPublicFontRecovery(db, selected, archiveSha256, privateBinding) {
  const { projectId, ownerId, snapshotId } = selected;
  const { historyId, publicFont, privateAssetCount } = readVerifiedPublicFontSource(db, selected, Boolean(privateBinding));
  if (privateBinding && (privateBinding.records.some(record => record.historyId !== historyId) ||
      privateAssetCount !== privateBinding.records.length)) held('public-font-private-selection-mismatch');
  const source = Object.freeze({ ...selected, historyId, publicFont,
    ...(privateBinding && { privateBindingSha256: privateBinding.bindingSha256 }) });
  const bindingSha256 = createHash('sha256').update(JSON.stringify([
    'fellowera-managed-public-font-v1', archiveSha256, source, publicFontVersion(publicFont).assets,
  ])).digest('hex');
  return Object.freeze({ siteOrigin: source.siteOrigin, apiOrigin: source.apiOrigin, bindingSha256,
    profile: privateBinding ? publicFont + '; private' : publicFont,
    privateBindingSha256: source.privateBindingSha256,
    ownerFor: project => project === projectId ? ownerId : undefined,
    snapshotFor: (project, snapshot) => project === projectId && snapshot === snapshotId ? source : undefined });
}
