import { sharedCapacity } from './latex-account-capacity.mjs';
import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { proposalDisplayName } from '../src/latex/accountAiTasks.js';
import { accountRoomFrameBytes, maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { privateProjectAssets } from '../src/latex/privateAssetReference.js';
import { projectMaps, snapshot as projectSnapshot, projectTitle, texFile, validateFiles } from '../src/latex/project.js';
import { savedContentDigest } from '../src/latex/savedContentDigest.js';
import { aiTaskSchema, maxLatexProjectTasks, migrateLatexProposalRounds, prepareLatexAiTasks } from './latex-account-ai-tasks.mjs';
import { prepareLatexAccountClosurePreview } from './latex-account-closure-preview.mjs';
import { requireExpandedLatexCommenterRoleSchema } from './latex-account-commenter-schema.mjs';
import { prepareProjectCompilationSuccess, projectCompilationSuccessSchema } from './latex-account-compilation-success.mjs';
import { latexCloudCompileRequestSchema, latexTrustedPdfApprovalSchema, prepareLatexCloudCompileRequests } from './latex-cloud-compile-requests.mjs';
import { inlinePurgeRestoreGuard, prepareInlinePurgeRehearsal } from './latex-account-inline-purge.mjs';
import { invitationSchema, prepareLatexProjectInvitations } from './latex-account-invitations.mjs';
import { latexMcpHistoryScope, mcpProjectNotExcluded, migrateLatexMcpAuthorization } from './latex-account-mcp-authorization.mjs';
import { latexMcpSavedCompilationSchema, prepareLatexMcpSavedCompilation } from './latex-account-mcp-compilation.mjs';
import { automaticCompilationSchema, prepareAutomaticCompilation } from './latex-account-automatic-compilation.mjs';
import { latexMcpFileVisibilitySchema, prepareLatexMcpFileVisibility } from './latex-account-mcp-file-visibility.mjs';
import { latexMcpFocusSchema, prepareLatexMcpFocus } from './latex-account-mcp-focus.mjs';
import { latexMcpGrantPolicy, latexMcpGrantSchema, prepareLatexMcpGrants } from './latex-account-mcp-grants.mjs';
import { latexProjectAppSchema, prepareLatexProjectApps } from './latex-account-project-apps.mjs';
import { latexMcpPersonalSchema, prepareLatexMcpPersonalTokens } from './latex-account-mcp-personal.mjs';
import { directEditSchema, prepareDirectEdits } from './latex-account-direct-edits.mjs';
import { latexMcpProjectWriteSchema, listMcpWorkspaceDocumentFiles, mcpProjectWriteActor, parseMcpProjectFileEdit,
  parseMcpWorkspaceFileList, parseMcpWorkspaceFileRead, prepareMcpProjectWriteMetadata, readMcpWorkspaceDocumentFile,
  stageMcpProjectFileEdits, visibleMcpProjectEditChanges } from './latex-account-mcp-project-file-edits.mjs';
import { latexMcpReadActivitySchema, mcpActivityAttribution, prepareLatexMcpReadActivity } from './latex-account-mcp-read-activity.mjs';
import { latexMcpSavedChangesSchema, prepareLatexMcpSavedChanges } from './latex-account-mcp-saved-changes-store.mjs';
import { readMcpWorkingDraft } from './latex-account-mcp-working-draft.mjs';
import { captureRoomComparison, encodeRoomUpdate, readRoomCapture, roomUpdateByteLength, roomUpdateEquals } from './latex-account-room-update-size.mjs';
import { accountProjectMemberId, prepareAccountDisplayName } from './latex-account-sessions.mjs';
import { beginAccountTransaction, withoutAccountDatabaseWait } from './latex-account-db-contention.mjs';
import { closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase, privateRecoveryWriterScope, publicFontRecoveryWriterScope, recoveryComparisonClock,
  recoveryQuotaClock, requireRecoveryWriterQuotaPolicy } from './latex-account-writer-lease.mjs';
import { blankLatexAccountStarter } from './latex-account-starter.mjs';
import { prepareProjectTransfers, projectTransferSchema } from './latex-account-transfers.mjs';
import { prepareLatexProjectSharing, projectMemberLeaveId, projectShareRole, projectShareSchema } from './latex-project-share.mjs';
import { latexPrivateAssetSchema, latexPrivateConfirmedAttachmentSealSchema, prepareLatexPrivateAssets } from './latex-account-private-assets.mjs';
import { installPrivateStagePartClaimSchema, latexPrivateCreationClosedAttemptSchema, latexPrivateCreationSchema,
  preparePrivateProjectCreation, privateCreationPolicy, privateCreationRecords } from './latex-account-private-creation.mjs';
import { latexPrivateStageBalanceSchema, preparePrivateStageBalance } from './latex-account-private-stage-balance.mjs';
import {
  latexPrivateRetirementReceiptSchema, latexPrivateRetirementSchema, prepareLatexPrivateRetirement,
} from './latex-account-private-retirement.mjs';
import { latexPrivateWriteAttemptsSchema, preparePrivateWriteAttempts } from './latex-account-private-write-attempts.mjs';
import { latexProjectLifecycleSchema, prepareLatexProjectLifecycle } from './latex-account-project-lifecycle.mjs';
import { accountQuotaBytes, allowsAccountQuotaChange, keptProjectBytes } from './latex-account-quota-allocation.mjs';
import { latexQuotaSourceFootprint } from './latex-account-quota-footprint.mjs';
import { latexQuotaInlineSchema, prepareLatexQuotaInline } from './latex-account-quota-inline.mjs';
import { prepareLatexQuotaObjects } from './latex-account-quota-objects.mjs';
import { combineLatexQuotaUsage, lifecycleInventory } from './latex-account-quota-summary.mjs';
import { installWorkingDraftStorageTotal, prepareLatexWorkingDrafts, privateAssetDraftRootsSchema, workingDraftSchema }
  from './latex-account-working-drafts.mjs';
import { prepareLatexCloudReviews, reviewSchema } from './latex-cloud-reviews.mjs';
import { installReviewEventProjection } from './latex-review-archive-storage.mjs';
import { prepareLatexSnapshotRetention, snapshotRetentionSchema } from './latex-snapshot-retention.mjs';

export const defaultSnapshotBytes = 50_000_000;
export const defaultServiceWorkingDraftBytes = 250_000_000;
export { accountRoomFrameBytes, maxRoomUpdateBytes, projectTitle };
export const roomSnapshotFormat = 'yjs-v1';
const projectListLimit = 100;
const mcpVersionPageSize = 20;
const retainedDownloadPageSize = 25;
const mcpVersionCursor = /^([a-f0-9]{64})\.([1-9]\d{0,15})$/u;
const checkpointPrefix = 'room-checkpoint:';
const proposalDecisionPrefix = 'proposal-decision:';
const proposalReversalPrefix = 'proposal-reversal:';
const mcpProjectFileEditPrefix = 'mcp-project-file-edit:';
const provisioningPrefix = 'provision:';
const provisioningId = /^[A-Za-z0-9_-]{1,128}$/u;
const sourceIdentityPattern = /^[a-f0-9]{64}$/u;
const projectCreationPrefix = 'self-create:';
export const maxSelfCreatedProjects = 20;
export const maxTotalSelfCreatedProjects = 1_000;
const trustedPdfSnapshotLimit = 1024 * 1024;
const trustedPdfSourceLimit = 128 * 1024;
const trustedPdfFileLimit = 64 * 1024;
const trustedPdfFileCount = 32;
const newHistoryId = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
  substr(hex(randomblob(2)), 2) || '-' || substr('89ab', (random() & 3) + 1, 1) ||
  substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

const schema = `
  CREATE TABLE IF NOT EXISTS latex_projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    head_snapshot_id TEXT,
    history_id TEXT,
    history_revision INTEGER
  );
  CREATE TABLE IF NOT EXISTS latex_project_members (
    project_id TEXT NOT NULL REFERENCES latex_projects(id),
    account_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    PRIMARY KEY (project_id, account_id)
  );
  CREATE INDEX IF NOT EXISTS latex_projects_by_owner ON latex_projects(owner_id, id);
  CREATE INDEX IF NOT EXISTS latex_memberships_by_account ON latex_project_members(account_id, project_id);
  CREATE TABLE IF NOT EXISTS latex_project_creations (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    session_digest TEXT NOT NULL,
    title TEXT NOT NULL,
    source_digest TEXT,
    UNIQUE (owner_id, operation_id)
  );
  CREATE TABLE IF NOT EXISTS latex_deleted_projects (
    project_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    operation_id TEXT NOT NULL,
    creator_id TEXT,
    creation_operation_id TEXT,
    UNIQUE (creator_id, creation_operation_id)
  );
  -- Retired IDs and original create operations stay retired if an earlier listener opens this database.
  CREATE TRIGGER IF NOT EXISTS latex_deleted_project_id_guard
  BEFORE INSERT ON latex_projects WHEN EXISTS (SELECT 1 FROM latex_deleted_projects WHERE project_id = NEW.id)
  BEGIN
    SELECT RAISE(ABORT, 'cloud project identifier retired');
  END;
  CREATE TRIGGER IF NOT EXISTS latex_deleted_project_creation_guard
  BEFORE INSERT ON latex_project_creations WHEN EXISTS (
    SELECT 1 FROM latex_deleted_projects WHERE creator_id = NEW.owner_id AND creation_operation_id = NEW.operation_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'cloud project creation retired');
  END;
  CREATE TABLE IF NOT EXISTS latex_deleted_project_saves (
    owner_id TEXT NOT NULL,
    utc_day TEXT NOT NULL,
    used INTEGER NOT NULL CHECK (used > 0),
    PRIMARY KEY (owner_id, utc_day)
  );
  CREATE INDEX IF NOT EXISTS latex_deleted_project_saves_by_day ON latex_deleted_project_saves(utc_day);
  CREATE TABLE IF NOT EXISTS latex_snapshots (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES latex_projects(id),
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    digest TEXT NOT NULL,
    byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
    committed_at TEXT NOT NULL,
    utc_day TEXT NOT NULL,
    format TEXT NOT NULL DEFAULT 'opaque' CHECK (format IN ('opaque', 'yjs-v1')),
    requires_head_coverage INTEGER NOT NULL DEFAULT 0 CHECK (requires_head_coverage IN (0, 1)),
    room_checkpoint TEXT,
    project_title TEXT,
    payload BLOB CHECK (payload IS NULL OR length(payload) = byte_length),
    UNIQUE (project_id, revision),
    UNIQUE (project_id, actor_id, operation_id)
  );
  CREATE INDEX IF NOT EXISTS latex_snapshots_owner_day ON latex_snapshots(owner_id, utc_day);
  CREATE INDEX IF NOT EXISTS latex_snapshots_retained ON latex_snapshots(owner_id, byte_length)
    WHERE payload IS NOT NULL;
  CREATE INDEX IF NOT EXISTS latex_snapshot_retained_history ON latex_snapshots(project_id, revision, id, byte_length, committed_at)
    WHERE payload IS NOT NULL;
  CREATE TABLE IF NOT EXISTS latex_snapshot_storage_total (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    retained_bytes INTEGER NOT NULL CHECK (retained_bytes >= 0)
  ) STRICT;
  -- Keep the shared byte total current even when an earlier listener still writes snapshots.
  CREATE TRIGGER IF NOT EXISTS latex_snapshot_storage_insert
  AFTER INSERT ON latex_snapshots WHEN NEW.payload IS NOT NULL AND NEW.byte_length > 0 BEGIN
    UPDATE latex_snapshot_storage_total SET retained_bytes = retained_bytes + NEW.byte_length WHERE singleton = 1;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_snapshot_storage_update
  AFTER UPDATE OF payload, byte_length ON latex_snapshots
  WHEN (OLD.payload IS NULL) <> (NEW.payload IS NULL) OR OLD.byte_length <> NEW.byte_length BEGIN
    UPDATE latex_snapshot_storage_total SET retained_bytes =
      retained_bytes - CASE WHEN OLD.payload IS NOT NULL THEN OLD.byte_length ELSE 0 END +
      CASE WHEN NEW.payload IS NOT NULL THEN NEW.byte_length ELSE 0 END
    WHERE singleton = 1;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_snapshot_storage_delete
  AFTER DELETE ON latex_snapshots WHEN OLD.payload IS NOT NULL AND OLD.byte_length > 0 BEGIN
    UPDATE latex_snapshot_storage_total SET retained_bytes = retained_bytes - OLD.byte_length WHERE singleton = 1;
  END;
  CREATE TABLE IF NOT EXISTS latex_retained_version_labels (
    snapshot_id TEXT PRIMARY KEY REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    label TEXT,
    label_version INTEGER NOT NULL CHECK (label_version BETWEEN 1 AND 9007199254740991),
    last_operation_id TEXT NOT NULL,
    last_operation_digest TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS latex_retained_version_labels_after_release
  AFTER UPDATE OF payload ON latex_snapshots WHEN NEW.payload IS NULL BEGIN
    DELETE FROM latex_retained_version_labels WHERE snapshot_id = NEW.id;
  END;
  ${workingDraftSchema}
  ${snapshotRetentionSchema}
  ${reviewSchema}
  ${aiTaskSchema}
  ${latexMcpFileVisibilitySchema}
  ${latexMcpSavedCompilationSchema}
  ${automaticCompilationSchema}
  ${projectCompilationSuccessSchema}
  ${latexMcpFocusSchema}
  ${latexMcpProjectWriteSchema}
  ${directEditSchema}
  ${invitationSchema}
  ${projectShareSchema}
  ${projectTransferSchema}
`;

function reject(code, message, details) {
  throw Object.assign(new Error(message), { code }, details);
}

function rejectHeadCoverage() {
  reject('snapshot-head-not-covered', 'The submitted Yjs state does not include the current saved snapshot.');
}

function decodeRoomState(doc, bytes, { materializeCanonical = true, encode = encodeRoomUpdate } = {}) {
  if (bytes.byteLength > maxRoomUpdateBytes) reject('snapshot-too-large', 'The Yjs state exceeds the room message limit.');
  try { Y.applyUpdate(doc, bytes); }
  catch { reject('invalid-room-snapshot', 'Upload a complete Yjs v1 document state.'); }
  if (doc.store.pendingStructs || doc.store.pendingDs) {
    reject('invalid-room-snapshot', 'The Yjs update depends on missing document history.');
  }
  const state = materializeCanonical ? encode(doc) : null;
  if ((state?.byteLength ?? roomUpdateByteLength(doc)) > maxRoomUpdateBytes) {
    reject('snapshot-too-large', 'The restored Yjs state exceeds the room message limit.');
  }
  return state;
}

const roomContentHash = bytes => createHash('sha256').update(bytes).digest('hex');

// A working draft has its own byte digest. Only the verified saved document
// supplies the optional presentation baseline, never an exact room checkpoint.
function savedRoomContent(snapshot, revision) {
  if (snapshot?.format !== roomSnapshotFormat || snapshot.revision !== revision) return null;
  if (roomContentHash(snapshot.payload) !== snapshot.digest) return null;
  const doc = new Y.Doc();
  try {
    decodeRoomState(doc, snapshot.payload, { materializeCanonical: false });
    return savedContentDigest(doc, roomContentHash);
  } catch { return null; }
  finally { doc.destroy(); }
}

function matchesCompactedHead(headPayload, state) {
  const doc = new Y.Doc();
  try {
    return Buffer.compare(state, decodeRoomState(doc, headPayload)) === 0;
  } catch (error) {
    if (error.code === 'invalid-room-snapshot' || error.code === 'snapshot-too-large') return false;
    throw error;
  } finally { doc.destroy(); }
}

function validateRoomMain(doc, starterTitle) {
  const startingProject = starterTitle !== undefined;
  if (!startingProject && !doc.share.has('settings')) return;
  const settings = doc.getMap('settings');
  if (startingProject && settings.get('title') !== starterTitle) {
    reject('invalid-room-snapshot', 'The initial Yjs project must contain the provisioned title.');
  }
  if (!startingProject && !settings.has('main')) return;
  const main = settings.get('main');
  if (typeof main === 'string' && texFile(main)) {
    const file = projectFiles(doc).get(main);
    if (file instanceof Y.Text || typeof file === 'string') return;
  }
  reject('snapshot-main-missing', 'Select an existing .tex file as the main document before saving.');
}

function coversRoomState(doc, state, headPayload) {
  try { Y.applyUpdate(doc, headPayload); }
  catch { return false; }
  // State vectors alone do not capture Yjs deletions.
  if (doc.store.pendingStructs || doc.store.pendingDs) return false;
  return state instanceof Uint8Array ? roomUpdateEquals(doc, state) : state.matches(doc);
}

function privateReferencesIn(doc) {
  const files = Object.fromEntries([...projectMaps(doc).files].filter(([, value]) => value?.kind === 'private-asset-v1'));
  const references = privateProjectAssets({ files });
  if (references.length !== Object.keys(files).length) reject('private-asset-unavailable', 'Invalid private asset reference.');
  if (references.length) {
    const project = projectSnapshot(doc);
    try { validateFiles(project.files, project.folders); }
    catch { reject('private-asset-unavailable', 'Invalid private asset project.'); }
  }
  return references;
}

function hasNoPrivateReferences(bytes) {
  const doc = new Y.Doc();
  try {
    decodeRoomState(doc, bytes, { materializeCanonical: false });
    for (const value of projectFiles(doc).values()) {
      if (value?.kind === 'private-asset-v1') return false;
    }
    return true;
  } catch (error) {
    if (error.code === 'invalid-room-snapshot' || error.code === 'snapshot-too-large') return false;
    throw error;
  } finally { doc.destroy(); }
}

export function validateRoomSnapshot(bytes, readHeadPayload, {
  compareCompactedHead = false, starterTitle, allowReplacement = false, measureSource = false, readPreviousDraft,
} = {}) {
  const doc = new Y.Doc();
  try {
    const state = decodeRoomState(doc, bytes, {
      encode: compareCompactedHead ? encodeRoomUpdate : captureRoomComparison,
    });
    validateRoomMain(doc, starterTitle);
    const title = doc.share.has('settings') ? projectTitle(doc.getMap('settings').get('title')) : null;
    const privateReferences = privateReferencesIn(doc);
    const headPayload = readHeadPayload();
    // A cold checkout can drop retained Undo bytes. Reuse the original head only when the upload is its exact compacted state.
    if (compareCompactedHead && headPayload && bytes.byteLength < headPayload.byteLength &&
        Buffer.compare(bytes, state) === 0 && matchesCompactedHead(headPayload, state)) return { unchanged: true };

    // Measure the submitted files before a coverage check can mutate the Doc.
    const sourceUsage = measureSource ? latexQuotaSourceFootprint(doc, bytes) : undefined;
    const replacesHistory = Boolean(headPayload && !coversRoomState(doc, state, headPayload));
    if (replacesHistory && !allowReplacement) rejectHeadCoverage();

    // Working drafts cannot replace history. Once the saved head is covered, the
    // same encoded state can be used to check an unseen draft without decoding the submission again.
    const previousDraft = readPreviousDraft?.(replacesHistory);
    if (previousDraft && !coversRoomState(doc, state, previousDraft)) rejectHeadCoverage();
    if (!headPayload) return { title, privateReferences, ...(measureSource && { sourceUsage }) };
    return { title, replacesHistory, privateReferences, sourceUsage };
  } finally { doc.destroy(); }
}

function rebaseWorkingDraft(working, saved) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, working);
    Y.applyUpdate(doc, saved);
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}

function hasId(value) {
  return typeof value === 'string' && value.length > 0;
}

function hasProvisioningId(value) {
  return hasId(value) && provisioningId.test(value);
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function snapshotMetadata(snapshot) {
  return {
    projectId: snapshot.project_id,
    snapshotId: snapshot.id,
    snapshotRevision: snapshot.revision,
    digest: snapshot.digest,
    byteLength: snapshot.byte_length,
    committedAt: snapshot.committed_at,
    utcDay: snapshot.utc_day,
    format: snapshot.format,
  };
}

function receipt(snapshot, status, headRevision) {
  // Preserve the revision acknowledged by the operation when replaying a committed receipt.
  return { ...snapshotMetadata(snapshot), status, headRevision };
}

function retainedSnapshot(row) {
  return row ? { ...snapshotMetadata(row), payload: row.payload } : null;
}

// Snapshot callers supply an authenticated account ID. Host provisioning verifies the project's accounts in SQLite.
export function openLatexCloudStore(path, {
  maxAutoSaves, maxStoredBytes = defaultSnapshotBytes, maxTotalAutoSaves, maxTotalStoredBytes, now = Date.now,
  maxWorkingDraftBytes = defaultSnapshotBytes, maxTotalWorkingDraftBytes = defaultServiceWorkingDraftBytes, mcpOAuthGrants, mcpPersonalResource,
  commenterReviewEnabled = false, commenterInvitationsEnabled = false, savedChangesEnabled = false, mcpCompileRequestsEnabled = false,
  mcpReadActivityEnabled = false, trustedPdfPagesEnabled = false, privateAssetAuthority, privateCreationPilot, quotaUsagePilot,
  inlinePurgeRehearsal, writerLease, projectSharePolicy, authRates, rateNow, liveServer = false,
  maxProjectsPerOwner = maxSelfCreatedProjects, maxProjectsPerService = maxTotalSelfCreatedProjects,
} = {}) {
  if ((maxAutoSaves !== undefined && !nonnegativeInteger(maxAutoSaves)) || !nonnegativeInteger(maxStoredBytes) ||
      !nonnegativeInteger(maxWorkingDraftBytes) || !nonnegativeInteger(maxTotalWorkingDraftBytes) ||
      (maxTotalAutoSaves !== undefined && !nonnegativeInteger(maxTotalAutoSaves)) ||
      (maxTotalStoredBytes !== undefined && !nonnegativeInteger(maxTotalStoredBytes)) || typeof now !== 'function') {
    throw new TypeError('Cloud snapshot policy requires non-negative integer limits and a clock.');
  }
  if (!nonnegativeInteger(maxProjectsPerOwner) ||
      (maxProjectsPerService !== null && !nonnegativeInteger(maxProjectsPerService))) {
    throw new TypeError('Cloud project limits require non-negative integer limits or a null service limit.');
  }
  if (typeof commenterInvitationsEnabled !== 'boolean') throw new TypeError('Commenter invitations must be explicitly enabled.');

  const grantPolicy = mcpOAuthGrants === undefined ? null : latexMcpGrantPolicy(mcpOAuthGrants);
  if (typeof savedChangesEnabled !== 'boolean' || (savedChangesEnabled && (!grantPolicy?.standard || !grantPolicy.redirects))) {
    throw new TypeError('Saved changes require explicitly configured standard MCP OAuth.');
  }
  if (typeof mcpCompileRequestsEnabled !== 'boolean' || (mcpCompileRequestsEnabled && (!grantPolicy?.standard || !grantPolicy.redirects))) {
    throw new TypeError('Browser compile requests require explicitly configured standard MCP OAuth.');
  }
  if (typeof mcpReadActivityEnabled !== 'boolean' || (mcpReadActivityEnabled && (!grantPolicy?.standard || !grantPolicy.redirects))) {
    throw new TypeError('MCP read activity requires explicitly configured standard MCP OAuth.');
  }
  if (typeof trustedPdfPagesEnabled !== 'boolean' || (trustedPdfPagesEnabled && !mcpCompileRequestsEnabled)) {
    throw new TypeError('Trusted PDF pages require selected browser compile requests.');
  }
  if (quotaUsagePilot !== undefined && (!Array.isArray(quotaUsagePilot?.accountIds) || !quotaUsagePilot.accountIds.length ||
      !quotaUsagePilot.accountIds.every(hasProvisioningId) || new Set(quotaUsagePilot.accountIds).size !== quotaUsagePilot.accountIds.length ||
      (quotaUsagePilot.enforce !== undefined && typeof quotaUsagePilot.enforce !== 'boolean'))) {
    throw new TypeError('Source usage requires explicitly selected accounts.');
  }
  const retirementReceiptNamespace = quotaUsagePilot?.retirementReceiptNamespace;
  if (retirementReceiptNamespace !== undefined && (typeof retirementReceiptNamespace !== 'string' ||
      !sourceIdentityPattern.test(retirementReceiptNamespace) || quotaUsagePilot.enforce !== true ||
      privateAssetAuthority?.trackWrites !== true)) {
    throw new TypeError('Private retirement accounting requires enforced quota, write tracking and an exact provider namespace.');
  }
  const quotaOwners = new Set(quotaUsagePilot?.accountIds);
  const privateCreationOptions = privateCreationPolicy(privateCreationPilot, privateAssetAuthority);
  const detachedStageBalance = quotaUsagePilot?.detachedStageBalance;
  if (detachedStageBalance !== undefined && (typeof detachedStageBalance !== 'boolean' ||
      (detachedStageBalance && (!privateCreationOptions || !retirementReceiptNamespace)))) {
    throw new TypeError('Detached stage accounting requires staged creation and one exact retirement namespace.');
  }
  if (writerLease && inlinePurgeRehearsal !== undefined) throw new TypeError('Use a separate isolated inline purge rehearsal.');
  const purgeRestore = inlinePurgeRehearsal === undefined ? undefined : inlinePurgeRestoreGuard(path, inlinePurgeRehearsal);
  if (purgeRestore && (!inlinePurgeRehearsal.capability || quotaUsagePilot?.enforce !== true ||
      privateAssetAuthority || privateCreationOptions || grantPolicy)) {
    throw new TypeError('Inline purge rehearsal requires a fenced, enforced inline-only store.');
  }
  requireRecoveryWriterQuotaPolicy(writerLease, quotaUsagePilot);
  const publicFontRecovery = publicFontRecoveryWriterScope(writerLease);
  if (publicFontRecovery && ((publicFontRecovery.privateBindingSha256
    ? privateAssetAuthority?.recovery?.bindingSha256 !== publicFontRecovery.privateBindingSha256 : privateAssetAuthority) ||
    quotaUsagePilot || privateCreationOptions || grantPolicy || purgeRestore)) {
    throw new TypeError('Font recovery requires an isolated retained-source connection.');
  }
  now = recoveryQuotaClock(writerLease, now);
  const db = openLatexAccountWriterDatabase(path, writerLease);
  let persistObservedQuotaPhases = () => {};
  // total_changes() counts rolled-back writes too. A directory read made
  // before a rollback must never certify the state seen after it.
  let rollbackGeneration = 0;
  let reading = false;
  function transaction(mode, run) {
    if (mode === 'BEGIN IMMEDIATE') persistObservedQuotaPhases();
    beginAccountTransaction(db, mode);
    reading = mode === 'BEGIN';
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      rollbackGeneration++;
      try {
        db.exec('ROLLBACK');
      } catch {
        // SQLite can already have rolled back the transaction after a storage error.
      }
      throw error;
    }
    finally { reading = false; persistObservedQuotaPhases(); }
  }

  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    transaction('BEGIN IMMEDIATE', () => {
      migrateLatexProposalRounds(db);
      const { total: storageTriggers } = db.prepare(`
        SELECT count(*) AS total FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'latex_snapshots'
          AND name IN ('latex_snapshot_storage_insert', 'latex_snapshot_storage_update', 'latex_snapshot_storage_delete')
      `).get();
      db.exec(schema);
      installWorkingDraftStorageTotal(db);
      if (storageTriggers !== 3 || !db.prepare('SELECT 1 FROM latex_snapshot_storage_total WHERE singleton = 1').get()) {
        // If a trigger was absent, an earlier writer could have changed the retained rows.
        db.exec(`
          INSERT INTO latex_snapshot_storage_total (singleton, retained_bytes)
          SELECT 1, coalesce(sum(byte_length), 0)
          FROM latex_snapshots INDEXED BY latex_snapshots_retained WHERE payload IS NOT NULL
          ON CONFLICT(singleton) DO UPDATE SET retained_bytes = excluded.retained_bytes;
        `);
      }
      if (mcpPersonalResource) db.exec(latexMcpPersonalSchema);
      if (grantPolicy) db.exec(latexMcpGrantSchema);
      if (grantPolicy?.redirects) migrateLatexMcpAuthorization(db, grantPolicy.standard);
      if (grantPolicy?.standard || mcpPersonalResource) db.exec(latexProjectAppSchema(grantPolicy?.standard, mcpPersonalResource));
      if (savedChangesEnabled) db.exec(latexMcpSavedChangesSchema);
      if (mcpCompileRequestsEnabled) db.exec(latexCloudCompileRequestSchema);
      if (mcpReadActivityEnabled) db.exec(latexMcpReadActivitySchema);
      if (trustedPdfPagesEnabled) db.exec(latexTrustedPdfApprovalSchema);
      if (privateAssetAuthority) {
        db.exec(latexPrivateAssetSchema);
        db.exec(privateAssetDraftRootsSchema);
        db.exec(latexPrivateConfirmedAttachmentSealSchema);
        if (privateAssetAuthority.trackWrites) db.exec(latexPrivateWriteAttemptsSchema);
      }
      if (privateCreationOptions) {
        db.exec(latexPrivateCreationSchema);
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'latex_private_asset_write_attempts'").get()) {
          db.exec(latexPrivateCreationClosedAttemptSchema);
        }
        if (retirementReceiptNamespace) installPrivateStagePartClaimSchema(db);
        if (detachedStageBalance) db.exec(latexPrivateStageBalanceSchema);
      }
      db.exec(latexPrivateRetirementSchema);
      if (retirementReceiptNamespace) db.exec(latexPrivateRetirementReceiptSchema);
      if (quotaOwners.size) db.exec(latexQuotaInlineSchema);
      if (quotaUsagePilot?.enforce) db.exec(latexProjectLifecycleSchema);
      const projectColumns = db.prepare('PRAGMA table_info(latex_projects)').all().map(({ name }) => name);
      if (!projectColumns.includes('history_id')) {
        db.exec('ALTER TABLE latex_projects ADD COLUMN history_id TEXT');
      }
      if (!projectColumns.includes('history_revision')) {
        // Older histories did not prove which writer advanced them. Start a new history at the current head.
        db.exec(`
          ALTER TABLE latex_projects ADD COLUMN history_revision INTEGER;
          UPDATE latex_projects SET history_id = ${newHistoryId}, history_revision = revision;
          DROP TRIGGER IF EXISTS latex_project_history_after_insert;
        `);
      }
      const columns = new Set(db.prepare('PRAGMA table_info(latex_snapshots)').all().map(({ name }) => name));
      if (!columns.has('format')) {
        db.exec("ALTER TABLE latex_snapshots ADD COLUMN format TEXT NOT NULL DEFAULT 'opaque' CHECK (format IN ('opaque', 'yjs-v1'))");
      }
      if (!columns.has('requires_head_coverage')) {
        db.exec(`ALTER TABLE latex_snapshots ADD COLUMN requires_head_coverage INTEGER NOT NULL DEFAULT 0
          CHECK (requires_head_coverage IN (0, 1))`);
      }
      if (!columns.has('room_checkpoint')) db.exec('ALTER TABLE latex_snapshots ADD COLUMN room_checkpoint TEXT');
      // Retained storage follows the project. A save stays on the original owner's daily allowance.
      if (!columns.has('save_owner_id')) db.exec('ALTER TABLE latex_snapshots ADD COLUMN save_owner_id TEXT');
      db.exec(`CREATE INDEX IF NOT EXISTS latex_snapshots_transferred_day ON latex_snapshots(save_owner_id, utc_day)
        WHERE save_owner_id IS NOT NULL`);
      if (!columns.has('project_title')) db.exec('ALTER TABLE latex_snapshots ADD COLUMN project_title TEXT');
      const creationColumns = db.prepare('PRAGMA table_info(latex_project_creations)').all().map(({ name }) => name);
      if (!creationColumns.includes('source_digest')) db.exec('ALTER TABLE latex_project_creations ADD COLUMN source_digest TEXT');
      const mailColumns = db.prepare('PRAGMA table_info(latex_project_invitation_emails)').all().map(({ name }) => name);
      if (!mailColumns.includes('delivery_locale')) db.exec("ALTER TABLE latex_project_invitation_emails ADD COLUMN delivery_locale TEXT NOT NULL DEFAULT 'en'");
      if (!mailColumns.includes('delivery_context')) db.exec('ALTER TABLE latex_project_invitation_emails ADD COLUMN delivery_context TEXT');
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS latex_project_history_after_insert
        AFTER INSERT ON latex_projects WHEN NEW.history_id IS NULL OR NEW.history_revision IS NOT NEW.revision BEGIN
          UPDATE latex_projects SET history_id = ${newHistoryId}, history_revision = NEW.revision WHERE id = NEW.id;
        END;
        -- An earlier server can still write a head after a binary rollback.
        CREATE TRIGGER IF NOT EXISTS latex_project_history_after_head_update
        AFTER UPDATE OF revision, head_snapshot_id ON latex_projects
        WHEN NEW.history_revision IS NOT NEW.revision OR
          (NEW.revision IS OLD.revision AND NEW.head_snapshot_id IS NOT OLD.head_snapshot_id) BEGIN
          UPDATE latex_projects SET history_id = ${newHistoryId}, history_revision = NEW.revision WHERE id = NEW.id;
        END;
        CREATE INDEX IF NOT EXISTS latex_snapshot_head_metadata ON latex_snapshots(id, project_id, format, committed_at);
        CREATE INDEX IF NOT EXISTS latex_snapshot_head_catalog
          ON latex_snapshots(id, project_id, format, committed_at, project_title);
      `);
      if (maxTotalAutoSaves !== undefined) {
        db.exec('CREATE INDEX IF NOT EXISTS latex_snapshots_service_day ON latex_snapshots(utc_day)');
      }
      if (commenterInvitationsEnabled) requireExpandedLatexCommenterRoleSchema(db);
    });

    const reviewStorage = installReviewEventProjection(db);
    const firstReview = db.prepare("SELECT 1 FROM latex_review_events WHERE project_id = ? AND type = 'thread' LIMIT 1");
    const guestCommenterEnabled = commenterReviewEnabled === true && commenterInvitationsEnabled;
    const accessibleProject = `FROM latex_projects AS project
      LEFT JOIN latex_project_members AS member ON member.project_id = project.id AND member.account_id = $actor
      LEFT JOIN latex_project_share_sessions AS lease ON lease.project_id = project.id AND lease.actor_id = $actor AND lease.expires_at > $time
      LEFT JOIN latex_project_share_links AS link ON link.id = lease.link_id AND link.project_id = project.id
        AND link.issuer_id = project.owner_id AND link.revoked = 0 AND link.expires_at > $time
        ${guestCommenterEnabled ? '' : `AND ${projectShareRole} <> 'commenter'`}
      WHERE project.id = $project AND (project.owner_id = $actor OR member.role IS NOT NULL OR link.role IS NOT NULL)`;
    const effectiveRole = `COALESCE(member.role, ${projectShareRole})`;
    const projectByActor = db.prepare(`SELECT project.*, lease.link_id AS share_link_id, ${effectiveRole} AS role ${accessibleProject}`);
    const projectById = db.prepare('SELECT owner_id, revision, head_snapshot_id FROM latex_projects WHERE id = ?');
    const projectHistory = db.prepare('SELECT history_id FROM latex_projects WHERE id = ? AND history_revision = revision');
    const insertProject = db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
    const insertMember = db.prepare('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)');
    const creation = db.prepare('SELECT * FROM latex_project_creations WHERE owner_id = ? AND operation_id = ?');
    const projectCapacity = sharedCapacity('Cloud projects', maxProjectsPerService);
    const createdByOwner = db.prepare('SELECT count(*) AS total FROM latex_project_creations WHERE owner_id = ?');
    const createdByService = db.prepare('SELECT count(*) AS total FROM latex_project_creations');
    const recordCreation = db.prepare(`INSERT INTO latex_project_creations
      (project_id, owner_id, operation_id, session_digest, title, source_digest) VALUES (?, ?, ?, ?, ?, ?)`);
    const deletedProject = db.prepare('SELECT owner_id, revision, operation_id FROM latex_deleted_projects WHERE project_id = ?');
    const deletedCreation = db.prepare('SELECT 1 FROM latex_deleted_projects WHERE creator_id = ? AND creation_operation_id = ?');
    const recordDeletion = db.prepare(`
      INSERT INTO latex_deleted_projects (project_id, owner_id, revision, operation_id, creator_id, creation_operation_id)
      SELECT project.id, project.owner_id, project.revision, ?, creation.owner_id, creation.operation_id
      FROM latex_projects AS project LEFT JOIN latex_project_creations AS creation ON creation.project_id = project.id
      WHERE project.id = ?
    `);
    const retainDeletedSaveUsage = db.prepare(`
      INSERT INTO latex_deleted_project_saves (owner_id, utc_day, used)
      SELECT coalesce(save_owner_id, owner_id), utc_day, count(*) FROM latex_snapshots WHERE project_id = ? AND utc_day >= ?
      GROUP BY coalesce(save_owner_id, owner_id), utc_day
      ON CONFLICT (owner_id, utc_day) DO UPDATE SET used = used + excluded.used
    `);
    const pruneDeletedSaveUsage = db.prepare('DELETE FROM latex_deleted_project_saves WHERE utc_day < ?');
    // These existing foreign keys do not cascade. Other project data is removed by its scoped foreign keys.
    const deleteProjectRows = [
      'latex_ai_compilation_reports', 'latex_ai_proposal_decisions', 'latex_ai_task_proposals',
      'latex_ai_task_hosts', 'latex_ai_task_source_reads', 'latex_ai_task_citation_reads', 'latex_cloud_task_evidence',
      'latex_ai_project_hosts', 'latex_ai_tasks', 'latex_review_events', 'latex_project_members',
      'latex_working_drafts', 'latex_snapshots',
    ].map(table => db.prepare('DELETE FROM main.' + table + ' WHERE project_id = ?'));
    const removeProject = db.prepare('DELETE FROM latex_projects WHERE id = ?');
    const snapshotWriteByActor = db.prepare(`
      SELECT project.*, ${effectiveRole} AS role, CASE WHEN project.revision > $expected
        AND (project.owner_id = $actor OR ${effectiveRole} = 'editor') THEN EXISTS (
          SELECT 1 FROM latex_snapshots AS saved
          WHERE saved.project_id = project.id AND saved.actor_id = $actor AND saved.operation_id = $operation
        ) ELSE 0 END AS knownOperation
      ${accessibleProject}
    `);
    // The covering head index keeps listing independent of snapshot payload size.
    const projectsByActor = db.prepare(`
      WITH visible AS (
        SELECT id, 'owner' AS role, revision, head_snapshot_id
        FROM latex_projects WHERE owner_id = $actor AND id > $after
        UNION ALL
        SELECT member.project_id, member.role, project.revision, project.head_snapshot_id
        FROM latex_project_members AS member JOIN latex_projects AS project ON project.id = member.project_id
        WHERE member.account_id = $actor AND project.owner_id <> $actor AND member.project_id > $after AND NOT $ownedOnly
        ORDER BY id
        LIMIT $limit
      )
      SELECT visible.id, visible.role, visible.revision, head.format, head.committed_at AS committedAt,
        coalesce(head.project_title, created.title) AS title, grant_row.nonce AS memberNonce
      FROM visible
      LEFT JOIN latex_snapshots AS head INDEXED BY latex_snapshot_head_catalog
        ON head.id = visible.head_snapshot_id AND head.project_id = visible.id
      LEFT JOIN latex_project_creations AS created ON created.project_id = visible.id
      LEFT JOIN latex_project_member_grants AS grant_row ON $includeLeaveId AND visible.role IN ('editor', 'commenter', 'viewer')
        AND grant_row.project_id = visible.id AND grant_row.account_id = $actor
      ORDER BY visible.id
    `);
    // MCP account grants follow ownership and durable editor or viewer membership.
    const standardProjectGrants = grantPolicy?.standard && grantPolicy.redirects;
    const grantProjectIncluded = project => standardProjectGrants
      ? `($grant IS NULL OR ${mcpProjectNotExcluded('$grant', project)})` : '($grant IS NULL OR 1)';
    const excludedMcpProject = standardProjectGrants &&
      db.prepare('SELECT 1 FROM latex_mcp_oauth_project_exclusions WHERE grant_id = ? AND project_id = ?');
    function requireMcpProjectIncluded(grantId, projectId) {
      if (grantId && excludedMcpProject && excludedMcpProject.get(grantId, projectId)) {
        reject('access-denied', 'The project is not approved.');
      }
    }
    const mcpEligibleProjects = db.prepare(`WITH eligible AS (
        SELECT project.id, project.revision, project.head_snapshot_id, 'owner' AS role FROM latex_projects AS project
        WHERE project.owner_id = $actor AND project.id > $after AND ${grantProjectIncluded('project.id')}
        UNION ALL
        SELECT project.id, project.revision, project.head_snapshot_id, member.role
        FROM latex_project_members AS member JOIN latex_projects AS project ON project.id = member.project_id
        WHERE member.account_id = $actor AND project.owner_id <> $actor AND member.project_id > $after
          AND member.role IN ('editor', 'viewer') AND NOT $ownedOnly AND ${grantProjectIncluded('member.project_id')}
        ORDER BY id LIMIT $limit
      )
      SELECT eligible.id, eligible.revision, eligible.role, coalesce(head.project_title, created.title) AS title
      FROM eligible LEFT JOIN latex_snapshots AS head INDEXED BY latex_snapshot_head_catalog
        ON head.id = eligible.head_snapshot_id AND head.project_id = eligible.id
      LEFT JOIN latex_project_creations AS created ON created.project_id = eligible.id ORDER BY eligible.id`);
    const durableMemberProject = db.prepare(`SELECT project.id, project.revision, project.head_snapshot_id, project.owner_id,
        CASE WHEN project.owner_id = $actor THEN 'owner' ELSE member.role END AS role
      FROM latex_projects AS project LEFT JOIN latex_project_members AS member ON member.project_id = project.id AND member.account_id = $actor
      WHERE project.id = $project AND (project.owner_id = $actor OR member.role IS NOT NULL)`);
    const mcpAccountEditsProject = db.prepare(`SELECT EXISTS (SELECT 1 FROM latex_projects AS project
      WHERE project.owner_id = $actor AND ${grantProjectIncluded('project.id')})
      OR EXISTS (SELECT 1 FROM latex_project_members AS member WHERE member.account_id = $actor AND member.role = 'editor'
        AND ${grantProjectIncluded('member.project_id')}) AS allowed`);
    const operation = db.prepare(`
      SELECT id, project_id, owner_id, revision, digest, byte_length, committed_at, utc_day, format, requires_head_coverage, room_checkpoint
      FROM latex_snapshots WHERE project_id = ? AND actor_id = ? AND operation_id = ?
    `);
    const snapshotMeta = db.prepare(`
      SELECT id, project_id, revision, digest, byte_length, committed_at, utc_day, format
      FROM latex_snapshots WHERE project_id = ? AND id = ? AND payload IS NOT NULL
    `);
    const projectHeadCatalog = db.prepare(`SELECT head.format, head.committed_at AS committedAt,
        coalesce(head.project_title, created.title) AS title
      FROM latex_snapshots AS head LEFT JOIN latex_project_creations AS created ON created.project_id = head.project_id
      WHERE head.id = ? AND head.project_id = ?`);
    const snapshotWithBytes = db.prepare(`
      SELECT * FROM latex_snapshots WHERE project_id = ? AND id = ? AND payload IS NOT NULL
    `);
    const boundedTrustedPdfSnapshot = trustedPdfPagesEnabled && db.prepare(`
      SELECT * FROM latex_snapshots WHERE project_id = ? AND id = ? AND length(payload) BETWEEN 1 AND $limit
        AND byte_length = length(payload)
    `);
    const roomHead = db.prepare(`
      SELECT project.revision, project.head_snapshot_id, project.history_id, snapshot.format, snapshot.digest,
        CASE WHEN NOT $includePayload THEN EXISTS (
          SELECT 1 FROM latex_snapshots AS retained INDEXED BY latex_snapshot_retained_history
          WHERE retained.project_id = project.id AND retained.revision = snapshot.revision
            AND retained.id = snapshot.id AND retained.payload IS NOT NULL
        ) END AS retained,
        CASE WHEN $includePayload AND snapshot.format = 'yjs-v1' THEN snapshot.payload END AS payload
      FROM latex_projects AS project
      LEFT JOIN latex_snapshots AS snapshot ON snapshot.project_id = project.id AND snapshot.id = project.head_snapshot_id
      WHERE project.id = $projectId
    `);
    // Pin the same WAL view as the verified cold read. Other connections change
    // data_version, writes here change total_changes, and a rollback invalidates
    // any assumptions about a transaction. No payload is captured by the guard.
    const roomVersion = db.prepare('SELECT data_version, total_changes() AS local FROM pragma_data_version');
    function roomReadGuard(projectId, state) {
      const generation = rollbackGeneration;
      const version = roomVersion.get();
      return () => {
        if (generation !== rollbackGeneration || db.isTransaction) return false;
        return transaction('BEGIN', () => {
          const head = roomHead.get({ $projectId: projectId, $includePayload: 0 });
          if (!head?.retained || head.history_id !== state.history_id || head.revision !== state.revision ||
              head.head_snapshot_id !== state.head_snapshot_id || head.format !== state.format || head.digest !== state.digest) return false;
          const current = roomVersion.get();
          return current.local === version.local && current.data_version === version.data_version;
        });
      };
    }

    // The relay replaces its base object on a new save and drops it on room release.
    // Cache only the display hash, never another copy of a manuscript or its attachments.
    const roomContent = new WeakMap();
    function roomContentBaseline(head, projectId, historyId, snapshotId, revision, previous = head) {
      const known = roomContent.get(previous);
      const baseline = known?.projectId === projectId && known.historyId === historyId && known.snapshotId === snapshotId &&
        known.revision === revision ? known : { projectId, historyId, snapshotId, revision };
      if (baseline !== known || head !== previous) roomContent.set(head, baseline);
      return baseline;
    }

    function readCheckpointContent(head, projectId, historyId, previous) {
      const baseline = roomContentBaseline(head, projectId, historyId, head.snapshotId, head.headRevision, previous);
      return (roomHistoryId, doc) => {
        if (roomHistoryId !== historyId) return;
        if (baseline.digest === undefined) baseline.digest = savedContentDigest(doc, roomContentHash);
        return baseline.digest;
      };
    }

    const roomHeadPayload = db.prepare(`
      SELECT payload, revision, digest, format FROM latex_snapshots WHERE project_id = ? AND id = ?
        AND byte_length BETWEEN 1 AND ? AND byte_length = length(payload)
    `);
    // Even without a daily cap, keep the save history for explicit limits set later.
    const dayCount = maxAutoSaves === undefined ? null : db.prepare(`
      SELECT count(*) + coalesce((SELECT used FROM latex_deleted_project_saves WHERE owner_id = $owner AND utc_day = $day), 0)
        + (SELECT count(*) FROM latex_snapshots WHERE save_owner_id = $owner AND utc_day = $day) AS total
      FROM latex_snapshots WHERE owner_id = $owner AND utc_day = $day AND save_owner_id IS NULL
    `);
    const bytesUsed = db.prepare(`
      SELECT coalesce(sum(byte_length), 0) AS total FROM latex_snapshots WHERE owner_id = ? AND payload IS NOT NULL
    `);
    const totalDayCount = maxTotalAutoSaves === undefined ? null : db.prepare(`
      SELECT count(*) + coalesce((SELECT sum(used) FROM latex_deleted_project_saves WHERE utc_day = ?), 0) AS total
      FROM (SELECT 1 FROM latex_snapshots WHERE utc_day = ? LIMIT ?)
    `);
    const totalBytesUsed = maxTotalStoredBytes === undefined ? null : db.prepare(`
      SELECT retained_bytes AS total FROM latex_snapshot_storage_total WHERE singleton = 1
    `);
    const storageUsage = db.prepare(`
      SELECT count(*) AS retainedVersions, coalesce(sum(byte_length), 0) AS retainedBytes,
        coalesce((SELECT byte_length FROM latex_working_drafts WHERE project_id = $project), 0) AS workingDraftBytes
      FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
      WHERE project_id = $project AND payload IS NOT NULL
    `);
    const retainedVersions = db.prepare(`
      SELECT revision, committed_at AS committedAt, id = $head AS isHead
      FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
      WHERE project_id = $project AND payload IS NOT NULL AND revision <= $through
      ORDER BY revision DESC LIMIT $limit
    `);
    const downloadFields = 'id AS snapshotId, revision, committed_at AS committedAt, byte_length AS byteLength, digest AS sha256, id = $head AS isHead';
    const downloadable = `project_id = $project AND payload IS NOT NULL AND revision <= $through
      AND format = '${roomSnapshotFormat}' AND byte_length BETWEEN 1 AND ${maxRoomUpdateBytes}`;
    const downloadableOrder = `ORDER BY revision DESC LIMIT ${retainedDownloadPageSize + 1}`;
    const downloadableVersions = db.prepare(`SELECT ${downloadFields} FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
      WHERE ${downloadable} ${downloadableOrder}`);
    // Guest account IDs persist in snapshots after their share sessions expire. Fold them into one public history facet.
    const historyActor = "CASE WHEN substr(actor_id, 1, 14) = 'project-guest-' THEN NULL ELSE actor_id END";
    const retainedHistoryActorIds = db.prepare(`SELECT DISTINCT actor_id AS actorId
      FROM latex_snapshots INDEXED BY latex_snapshot_retained_history WHERE ${downloadable} AND ${historyActor} IS NOT NULL`);
    const versionsByAuthor = db.prepare(`SELECT ${downloadFields}, ${historyActor} AS actorId,
        labels.label, COALESCE(labels.label_version, 0) AS labelVersion
      FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
      LEFT JOIN latex_retained_version_labels AS labels ON labels.snapshot_id = latex_snapshots.id
      WHERE ${downloadable}
        AND ($actor IS NULL OR COALESCE(${historyActor}, '') = $actor)
        AND ($label IS NULL OR labels.label = $label)
      ${downloadableOrder}`);
    const retainedAuthors = db.prepare(`SELECT ${historyActor} AS actorId, max(revision) AS lastRevision
      FROM latex_snapshots INDEXED BY latex_snapshot_retained_history WHERE ${downloadable}
      GROUP BY actorId HAVING $before IS NULL OR lastRevision < $before
      ORDER BY lastRevision DESC LIMIT ${retainedDownloadPageSize + 1}`);
    const retainedLabels = db.prepare(`SELECT labels.label, max(revision) AS lastRevision
      FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
      JOIN latex_retained_version_labels AS labels ON labels.snapshot_id = latex_snapshots.id
      WHERE ${downloadable} AND labels.label IS NOT NULL
      GROUP BY labels.label HAVING $before IS NULL OR lastRevision < $before
      ORDER BY lastRevision DESC LIMIT ${retainedDownloadPageSize + 1}`);
    const retainedLabel = db.prepare(`SELECT label, label_version AS labelVersion,
        last_operation_id AS operationId, last_operation_digest AS operationDigest
      FROM latex_retained_version_labels WHERE snapshot_id = ?`);
    const writeRetainedLabel = db.prepare(`INSERT INTO latex_retained_version_labels
      (snapshot_id, label, label_version, last_operation_id, last_operation_digest) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (snapshot_id) DO UPDATE SET label = excluded.label, label_version = excluded.label_version,
        last_operation_id = excluded.last_operation_id, last_operation_digest = excluded.last_operation_digest`);
    const retainedAuthorName = prepareAccountDisplayName(db);
    const knownSnapshot = db.prepare('SELECT id FROM latex_snapshots WHERE project_id = ? AND id = ?');
    const insertSnapshot = db.prepare(`
      INSERT INTO latex_snapshots
        (id, project_id, owner_id, actor_id, operation_id, revision, digest, byte_length, committed_at, utc_day,
         format, requires_head_coverage, room_checkpoint, project_title, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateHead = db.prepare(`
      UPDATE latex_projects SET revision = ?, head_snapshot_id = ?,
        history_id = COALESCE(?, history_id), history_revision = ? WHERE id = ?
    `);
    const removePayload = db.prepare(`
      UPDATE latex_snapshots SET payload = NULL WHERE project_id = ? AND id = ? AND payload IS NOT NULL
    `);
    const retention = prepareLatexSnapshotRetention(db, { removePayload, now,
      archivedNow: recoveryComparisonClock(writerLease, now) });
    const latestRetained = db.prepare(`
      SELECT id FROM latex_snapshots WHERE project_id = ? AND payload IS NOT NULL ORDER BY revision DESC LIMIT 1
    `);
    const mcpProjectWriteMetadata = prepareMcpProjectWriteMetadata(db);
    const privateRetirement = prepareLatexPrivateRetirement(db, { now });
    const detachedRecords = privateCreationRecords(db);
    const privateAssetProjectEnabled = (projectId) => privateAssetAuthority.projectEnabled(projectId) || detachedRecords.projectEnabled(projectId);
    const quotaInline = quotaOwners.size ? prepareLatexQuotaInline(db) : null;
    const stageBalance = detachedStageBalance ? preparePrivateStageBalance(db, { namespaceSha256: retirementReceiptNamespace }) : undefined;
    const quotaObjects = quotaInline && prepareLatexQuotaObjects(db, { now, retirementReceiptNamespace, stageBalance });
    const quotaLifecycle = quotaUsagePilot?.enforce && prepareLatexProjectLifecycle(db, {
      ownerEnabled: accountId => quotaOwners.has(accountId), recoveryDays: quotaUsagePilot.recoveryDays, now,
    });
    const withoutWriterWait = (run) => withoutAccountDatabaseWait(db, run);
    const observedQuotaPhases = new Map();
    if (quotaLifecycle) persistObservedQuotaPhases = () => {
      if (!observedQuotaPhases.size || db.isTransaction) return;
      withoutWriterWait(() => {
        try {
          // This commits independently of a rejected content mutation in the previous transaction.
          db.exec('BEGIN IMMEDIATE');
          for (const [projectId, { ownerId, generation, at }] of observedQuotaPhases) {
            quotaLifecycle.persistProjectPhase(ownerId, projectId, generation, at);
          }
          db.exec('COMMIT');
          observedQuotaPhases.clear();
        } catch {
          try { if (db.isTransaction) db.exec('ROLLBACK'); }
          catch { /* SQLite may already have rolled back after a storage error. */ }
          // A temporary database failure leaves the observed fence in effect until it can be persisted.
        }
      });
    };

    function observeQuotaPhase(ownerId, projectId, at) {
      let phase = quotaLifecycle.projectPhase(ownerId, projectId, at);
      const previous = observedQuotaPhases.get(projectId);
      if (previous?.ownerId === ownerId && previous.generation === phase?.generation && previous.at > at) {
        at = previous.at;
        phase = quotaLifecycle.projectPhase(ownerId, projectId, at);
      }
      if (phase?.changed) {
        observedQuotaPhases.set(projectId, { ownerId, generation: phase.generation, at });
        persistObservedQuotaPhases();
      }
      return phase;
    }
    const isRecoveryPhase = phase => phase?.state === 'recovery' || phase?.state === 'purge-due';

    function activeProjectWriteMarker(ownerId, projectId) {
      if (!quotaLifecycle || !quotaOwners.has(ownerId)) return true;
      const at = now();
      return isRecoveryPhase(observeQuotaPhase(ownerId, projectId, at)) ? false : at;
    }

    function projectWriteMarker(projectId) {
      const project = projectById.get(projectId);
      return project ? activeProjectWriteMarker(project.owner_id, projectId) : false;
    }

    function requireReviewWrite(ownerId, projectId) {
      if (activeProjectWriteMarker(ownerId, projectId) === false) {
        reject('project-recovery-read-only', 'This project is available for recovery and export.');
      }
    }
    const workingDrafts = prepareLatexWorkingDrafts(db, {
      ownerLimit: maxWorkingDraftBytes, serviceLimit: maxTotalWorkingDraftBytes,
      ...(privateAssetAuthority && { indexesPrivateAssets: privateAssetProjectEnabled }),
      ...(quotaInline && { recordSourceUsage: quotaInline.recordWorking }),
      validateCoverage(bytes, readHead, readPreviousDraft, project) {
        return validateRoomSnapshot(bytes, readHead, {
          measureSource: quotaOwners.has(project?.owner_id), readPreviousDraft,
        });
      },
    });

    function approvedQuotaOwner(principal) {
      if (principal?.projectId !== undefined || !quotaOwners.has(principal?.accountId)) {
        reject('access-denied', 'Source usage is unavailable for this account.');
      }
      return principal.accountId;
    }

    function readQuotaAccount(ownerId, readOwnerObjects) {
      return combineLatexQuotaUsage(quotaInline.read(ownerId), readOwnerObjects ? readOwnerObjects() : quotaObjects.read(ownerId));
    }

    function quotaBefore(ownerId, projectId, acceptedRoomWriteAt, readOwnerObjects) {
      if (!quotaLifecycle || !quotaOwners.has(ownerId)) return null;
      const at = now();
      const phase = projectId && observeQuotaPhase(ownerId, projectId, at);
      const preExpiryRoomWrite = Number.isSafeInteger(acceptedRoomWriteAt) && acceptedRoomWriteAt >= 0 &&
        acceptedRoomWriteAt < phase?.temporaryCycle?.expiresAt;
      if (isRecoveryPhase(phase) && !preExpiryRoomWrite) {
        reject('project-recovery-read-only', 'This project is available for recovery and export.');
      }
      const account = readQuotaAccount(ownerId, readOwnerObjects);
      if (account.releaseCoverage !== 'complete') reject('quota-objects-unavailable', 'Private object retirement records need verification.');
      if (projectId && !preExpiryRoomWrite) {
        const current = quotaLifecycle.inspect(ownerId, lifecycleInventory(account), { at });
        if (current.kind !== 'current') reject('quota-source-unavailable', 'The project quota is unavailable.');
        const project = current.projects.find(({ id }) => id === projectId);
        if (isRecoveryPhase(project)) {
          reject('project-recovery-read-only', 'This project is available for recovery and export.');
        }
      }
      return { at, previousUnionBytes: account.totalBytes };
    }

    function admitPrivateQuota(ownerId, additionalBytes, projectId, readOwnerObjects) {
      const before = quotaBefore(ownerId, projectId, undefined, readOwnerObjects);
      if (before && !allowsAccountQuotaChange(before.previousUnionBytes, before.previousUnionBytes + additionalBytes)) {
        reject('account-quota-limit', 'The account has reached its total project storage limit.');
      }
    }

    function synchronizeQuota(ownerId, account, before, confirmedEdit) {
      const result = quotaLifecycle.synchronize(ownerId, lifecycleInventory(account), { ...before, confirmedEdit });
      if (result.kind === 'quota') reject('account-quota-limit', 'The account has reached its total project storage limit.');
      if (result.kind === 'refused') reject('project-recovery-read-only', 'This project is available for recovery and export.');
      if (result.kind !== 'applied') reject('quota-source-unavailable', 'The project quota is unavailable.');
      return result.generation;
    }

    function settleQuota(ownerId, before, confirmedEdit) {
      if (before) synchronizeQuota(ownerId, readQuotaAccount(ownerId), before, confirmedEdit);
    }

    function removeOwnedProject(project, operationId) {
      const { id: projectId, owner_id: ownerId, revision } = project;
      const previousDay = new Date(now() - 86_400_000).toISOString().slice(0, 10);
      privateRetirement.recordProjectDeletion({ projectId, ownerId, operationId, revision });
      recordDeletion.run(operationId, projectId);
      pruneDeletedSaveUsage.run(previousDay);
      retainDeletedSaveUsage.run(projectId, previousDay);
      for (const statement of deleteProjectRows) statement.run(projectId);
      return removeProject.run(projectId).changes;
    }

    function synchronizeQuotaAfterDeletion(ownerId, at) {
      if (!quotaLifecycle || !quotaOwners.has(ownerId)) return;
      try {
        const account = readQuotaAccount(ownerId);
        if (account.releaseCoverage === 'complete') {
          synchronizeQuota(ownerId, account, { at, previousUnionBytes: account.totalBytes });
        }
      } catch (error) {
        // Explicit deletion remains available while an account's quota inventory needs repair.
        if (error.code !== 'quota-source-unavailable' && error.code !== 'quota-objects-unavailable') throw error;
      }
    }

    const purgeLifecycle = purgeRestore && db.prepare(`DELETE FROM latex_project_lifecycle_projects
      WHERE owner_id = ? AND project_id = ? AND state = 'purge-due' AND generation = ?`);
    const purgeInlineDueProject = purgeRestore && prepareInlinePurgeRehearsal(db, {
      ...inlinePurgeRehearsal, database: path, now,
      quotaBefore: ownerId => quotaBefore(ownerId),
      deleteAndSettle(identity, operationId, before) {
        const { ownerId, projectId, projectGeneration } = identity;
        if (removeOwnedProject({ id: projectId, owner_id: ownerId, revision: identity.revision }, operationId) !== 1 ||
            purgeLifecycle.run(ownerId, projectId, projectGeneration).changes !== 1) {
          throw new Error('Inline purge could not remove the exact due project.');
        }
        const account = readQuotaAccount(ownerId);
        if (account.releaseCoverage !== 'complete' || account.totalBytes > before.previousUnionBytes) {
          throw new Error('Inline purge could not verify the remaining quota ledger.');
        }
        return synchronizeQuota(ownerId, account, before);
      },
    });

    function projectFor(accountId, projectId) {
      return hasId(accountId) ? projectByActor.get({ $actor: accountId, $project: projectId, $time: now() }) : null;
    }

    function access(accountId, projectId) {
      const project = projectFor(accountId, projectId);
      if (!project) reject('access-denied', 'Cloud project access is required.');
      return project;
    }

    function verifiedProjectDraft(project) {
      const unavailable = () => reject('snapshot-unavailable', 'The working draft could not be verified.');
      try {
        const draft = workingDrafts.read(project.id, project.head_snapshot_id, {
          maxBytes: maxRoomUpdateBytes, expectedOwner: project.owner_id,
        });
        if (draft?.stale) unavailable();
        return draft;
      } catch (error) {
        if (error.code !== 'working-draft-unavailable') throw error;
        unavailable();
      }
    }

    function projectDeletionState(project, checkpointOwner) {
      const unavailable = () => reject('snapshot-unavailable', 'The project contents could not be verified for deletion.');
      const head = project.head_snapshot_id && snapshotWithBytes.get(project.id, project.head_snapshot_id);
      if (project.history_revision !== project.revision || !project.history_id ||
          (!head && (project.head_snapshot_id !== null || project.revision !== 0)) ||
          (head && (head.revision > project.revision || head.payload.byteLength !== head.byte_length ||
            createHash('sha256').update(head.payload).digest('hex') !== head.digest))) unavailable();
      const working = verifiedProjectDraft(project);
      // A working write does not advance the saved revision. Confirm the physical
      // head and its independently verified working bytes in the same transaction.
      const deletionToken = createHash('sha256').update(JSON.stringify([
        'project-delete-v1', checkpointOwner, project.owner_id, project.id, project.history_id,
        project.revision, project.head_snapshot_id, head?.digest, working?.digest,
      ])).digest('hex');
      return { projectId: project.id, revision: project.revision, hasWorkingDraft: Boolean(working), deletionToken };
    }

    function editingAccess(accountId, projectId) {
      const project = access(accountId, projectId);
      if (project.owner_id !== accountId && project.role !== 'editor') {
        reject('access-denied', 'Cloud project editing access is required.');
      }
      return project;
    }

    function ownerAccess(accountId, projectId) {
      const project = access(accountId, projectId);
      if (project.owner_id !== accountId) reject('access-denied', 'Cloud project ownership is required.');
      return project;
    }

    function memberProjectFor(accountId, projectId) {
      return durableMemberProject.get({ $actor: accountId, $project: projectId });
    }

    const privateWriteAttempts = privateAssetAuthority?.trackWrites && preparePrivateWriteAttempts(db, { now, transaction });
    const writeAttempts = privateWriteAttempts || undefined;
    const privateCreation = privateCreationOptions && preparePrivateProjectCreation(db, {
      policy: privateCreationOptions, authority: privateAssetAuthority, transaction, now, projectTitle, authorizeAllocation: admitPrivateQuota,
      writeAttempts, stageBalance, requireMcpProjectIncluded,
    });
    const privateAssets = privateAssetAuthority && prepareLatexPrivateAssets(db, {
      authority: { ...privateAssetAuthority, projectEnabled: privateAssetProjectEnabled }, transaction, snapshotMeta, now, roomSnapshotFormat,
      authorizeAllocation: admitPrivateQuota, writeAttempts, referencesDraftAsset: workingDrafts.referencesAsset,
      ...(quotaObjects && {
        withProjectAllocation(ownerId, projectId, check) {
          if (!quotaOwners.has(ownerId)) return check(null);
          quotaObjects.indexLegacyWorkingDraft(ownerId, projectId, hasNoPrivateReferences);
          return retirementReceiptNamespace ? quotaObjects.withProjectAllocation(ownerId, projectId, check) : check(null);
        },
      }),
      canStartUpload(project) {
        return activeProjectWriteMarker(project.owner_id, project.id) !== false;
      },
      memberProjectFor(accountId, projectId) {
        const project = memberProjectFor(accountId, projectId);
        return project && { ...project, history_id: projectHistory.get(projectId)?.history_id };
      },
    });

    function verifyPrivateReferences(principal, project, privateReferences) {
      if (!privateReferences.length) return;
      if (!privateAssets) reject('private-asset-unavailable', 'Private attachments are unavailable.');
      privateAssets.validateSave(principal, project.id, project, privateReferences);
    }

    function mcpMemberAccess(accountId, projectId) {
      const project = memberProjectFor(accountId, projectId);
      if (!['owner', 'editor', 'viewer'].includes(project?.role)) {
        reject('access-denied', 'Current project access for this connection is required.');
      }
      return project;
    }

    function mcpWorkspaceEditor({ accountId, projectId } = {}) {
      if (!db.isTransaction) throw new TypeError('Workspace access requires the current MCP authorization transaction.');
      if (!hasId(accountId) || !hasId(projectId)) reject('access-denied', 'Current project editing access is required.');
      const project = mcpMemberAccess(accountId, projectId);
      if (project.role === 'viewer') reject('access-denied', 'Current project editing access is required.');
      return project;
    }

    function withSavedMcpWorkspaceDocument(project, read, {
      saved = snapshotWithBytes.get(project.id, project.head_snapshot_id), materializeCanonical = true,
    } = {}) {
      const unavailable = () => reject('project-file-edit-head-unavailable', 'The current saved project is unavailable for workspace access.');
      if (saved?.format !== roomSnapshotFormat || saved.revision > project.revision ||
          saved.payload.byteLength > maxRoomUpdateBytes || createHash('sha256').update(saved.payload).digest('hex') !== saved.digest) {
        unavailable();
      }
      const doc = new Y.Doc();
      try {
        let canonical;
        try { canonical = decodeRoomState(doc, saved.payload, { materializeCanonical }); }
        catch (error) {
          if (!['invalid-room-snapshot', 'snapshot-too-large'].includes(error.code)) throw error;
          unavailable();
        }
        return read(doc, saved, canonical);
      } finally { doc.destroy(); }
    }

    function readTrustedPdfSource(head) {
      const deny = () => reject('trusted-pdf-unavailable', 'The saved source is outside the trusted PDF profile.');
      const saved = boundedTrustedPdfSnapshot.get({ limit: trustedPdfSnapshotLimit }, head.projectId, head.snapshotId);
      if (!saved || saved.digest !== head.snapshotSha256) deny();
      const project = { id: head.projectId, head_snapshot_id: head.snapshotId, revision: head.revision };
      return withSavedMcpWorkspaceDocument(project, doc => {
        const { files, settings } = projectMaps(doc);
        const main = settings.get('main');
        const engine = settings.get('engine') ?? 'pdflatex';
        if (engine !== 'pdflatex' || typeof main !== 'string' || !/\.tex$/u.test(main) ||
            !files.has(main) || files.size < 1 || files.size > trustedPdfFileCount) deny();
        let total = 0;
        const inventory = [];
        for (const [path, value] of files) {
          if (!(value instanceof Y.Text) || value.length > trustedPdfFileLimit || !/\.(?:tex|bib)$/u.test(path)) deny();
          const text = value.toString();
          const bytes = Buffer.from(text, 'utf8');
          total += bytes.length;
          if (text.length !== value.length || bytes.toString('utf8') !== text ||
              bytes.length > trustedPdfFileLimit || total > trustedPdfSourceLimit) deny();
          inventory.push({ path, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), approved: true });
        }
        return { engine, main, files: inventory };
      }, { saved });
    }

    function requireCleanMcpWorkspace(project, saved, canonical, captureRoom) {
      const conflict = () => reject('project-file-edit-working-draft', 'The live room or its recoverable draft has unsaved changes.',
        { currentRevision: project.revision });
      const check = bytes => {
        if (bytes == null) return;
        if (!(bytes instanceof Uint8Array) || (Buffer.compare(bytes, saved.payload) !== 0 && !matchesCompactedHead(bytes, canonical))) {
          conflict();
        }
      };
      let working;
      try { working = workingDrafts.read(project.id, saved.id, { maxBytes: maxRoomUpdateBytes }); }
      catch (error) {
        if (error.code !== 'working-draft-unavailable') throw error;
        conflict();
      }
      if (working?.stale) conflict();
      check(working?.payload);
      check(captureRoom?.(project.id));
    }

    const mcpWorkingDraftSource = {
      fileVisibility: projectId => fileVisibility.visibleSavedFileVisibility(projectId),
      memberAccess: mcpMemberAccess,
      hasSavedSource: (projectId, headId) => snapshotMeta.get(projectId, headId)?.format === roomSnapshotFormat,
      readDraft: workingDrafts.read,
    };
    const mcpWorkspaceFileVisibility = projectId => fileVisibility.visibleSavedFileVisibility(projectId,
      { allowRestoredHead: true, includeWorkspaceText: true });

    function keepRecentOnManualRelease(project) {
      return Boolean(quotaLifecycle && quotaOwners.has(project.owner_id));
    }

    function storageFor(project) {
      const projectUsage = storageUsage.get({ $project: project.id });
      const older = retention.oldestManualVersion(project, keepRecentOnManualRelease(project));
      const saved = older && snapshotMeta.get(project.id, older.id);
      const olderVersion = saved ? { snapshotId: saved.id, revision: saved.revision,
        byteLength: saved.byte_length, committedAt: saved.committed_at } : null;
      return {
        usedBytes: bytesUsed.get(project.owner_id).total,
        limitBytes: maxStoredBytes,
        olderVersion,
        retention: retention.status(project),
        projectUsage,
        ...(projectUsage.workingDraftBytes > 0 && { draftExportRevision: project.revision }),
      };
    }

    function checkpointReceipt(previous) {
      return { ...JSON.parse(previous.room_checkpoint), receipt: receipt(previous, 'committed', previous.revision) };
    }

    function checkSharedCapacity(utcDay, byteLength, reclaimableBytes) {
      if (totalDayCount && totalDayCount.get(utcDay, utcDay, maxTotalAutoSaves).total >= maxTotalAutoSaves) {
        reject('service-daily-limit', 'The account service has reached its daily snapshot limit.', { utcDay });
      }
      if (totalBytesUsed && totalBytesUsed.get().total - reclaimableBytes + byteLength > maxTotalStoredBytes) {
        reject('service-storage-limit', 'The account service has reached its retained snapshot byte limit.');
      }
    }

    function saveSnapshot(principal, {
      projectId, operationId, expectedRevision, payload, format, requireHeadCoverage, initialize = false,
    }, { checkpoint, capture, confirmedHead, allowSharedReceipt, withinTransaction = false, starterTitle, proposal, privateCreationTicket, readLiveRoom } = {}) {
      const accountId = principal?.accountId;
      let bytes = checkpoint ? null : Buffer.from(payload);
      let digest = bytes && createHash('sha256').update(bytes).digest('hex');
      const result = (snapshot, status, revision, historyId) => {
        const saved = receipt(snapshot, status, revision);
        if (!checkpoint && !readLiveRoom) return saved;
        const head = checkpoint
          ? { roomEpoch: checkpoint.roomEpoch, generation: checkpoint.generation, headRevision: revision, snapshotId: snapshot.id }
          : saved;
        if (historyId) {
          Object.defineProperty(head, 'readContent', { value: readCheckpointContent(head, projectId, historyId, confirmedHead) });
        }
        return checkpoint ? { ...checkpoint, receipt: saved, confirmedHead: head } : saved;
      };
      const roomHeadMatches = (project, head) => checkpoint && confirmedHead && head?.format === format &&
        confirmedHead.roomEpoch === checkpoint.roomEpoch &&
        confirmedHead.headRevision === project.revision && confirmedHead.snapshotId === head.id;
      const matchesConfirmedHead = (project, head) =>
        roomHeadMatches(project, head) && confirmedHead.generation === checkpoint.generation;

      function commit() {
        const project = initialize ? ownerAccess(accountId, projectId) : editingAccess(accountId, projectId);
        // Historical receipts must not report a new confirmation of the current head.
        const previous = operation.get(projectId, accountId, operationId);
        if (previous) {
          if (checkpoint && previous.room_checkpoint && previous.revision === expectedRevision + 1) {
            const saved = checkpointReceipt(previous);
            if (saved.roomEpoch === checkpoint.roomEpoch && saved.clientGeneration === checkpoint.clientGeneration) return saved;
          } else if (!checkpoint && !previous.room_checkpoint && previous.revision === expectedRevision + 1 &&
                     previous.digest === digest && previous.format === format &&
                     Boolean(previous.requires_head_coverage) === requireHeadCoverage) {
            return receipt(previous, 'committed', previous.revision);
          }
          reject('operation-conflict', 'This snapshot operation was already used with different input.');
        }
        if (project.revision !== expectedRevision) {
          const conflict = { currentRevision: project.revision };
          if (allowSharedReceipt && confirmedHead && project.revision > expectedRevision) {
            const head = snapshotMeta.get(projectId, project.head_snapshot_id);
            if (matchesConfirmedHead(project, head)) conflict.confirmedRoomReceipt = receipt(head, 'unchanged', project.revision);
          }
          reject('revision-conflict', 'The cloud project has a different revision.', conflict);
        }
        if (initialize && project.head_snapshot_id !== null) {
          reject('project-already-initialized', 'The cloud project already has a saved head.', { currentRevision: project.revision });
        }

        const head = snapshotMeta.get(projectId, project.head_snapshot_id);
        // The room can reuse its confirmation only against the head read under this lock.
        if (matchesConfirmedHead(project, head)) {
          return result(head, 'unchanged', project.revision, project.history_id);
        }

        if (checkpoint) {
          bytes = readRoomCapture(capture);
          digest = createHash('sha256').update(bytes).digest('hex');
        }
        if (head?.digest === digest && head.format === format) return result(head, 'unchanged', project.revision, project.history_id);
        if (requireHeadCoverage && project.head_snapshot_id !== null && head?.format !== roomSnapshotFormat) {
          rejectHeadCoverage();
        }

        const committedAt = new Date(now()).toISOString();
        const utcDay = committedAt.slice(0, 10);
        if (dayCount && dayCount.get({ $owner: project.owner_id, $day: utcDay }).total >= maxAutoSaves) {
          reject('daily-limit', 'The project owner has reached the daily automatic snapshot limit.', { utcDay });
        }
        const draftExceedsLimit = bytes.byteLength > maxStoredBytes;
        const cleanup = retention.beforeSave(project);
        const reclaimableBytes = cleanup?.byteLength ?? 0;
        const usesAccountQuota = quotaLifecycle && quotaOwners.has(project.owner_id);
        if (draftExceedsLimit || (!usesAccountQuota && bytesUsed.get(project.owner_id).total - reclaimableBytes + bytes.byteLength > maxStoredBytes)) {
          reject('storage-limit', 'The project owner has reached the retained snapshot byte limit.', { draftExceedsLimit });
        }
        const roomAdvancedFromHead = roomHeadMatches(project, head) && confirmedHead.generation < checkpoint.generation;
        let title = null;
        let privateReferences = [];
        let sourceUsage;
        let replacesHistory = format !== roomSnapshotFormat ||
          (project.head_snapshot_id !== null && head?.format !== roomSnapshotFormat);
        if (format === roomSnapshotFormat) {
          const readHeadPayload = () => {
            // The room started from this head. A shared quota refusal needs no saved payload.
            if (roomAdvancedFromHead) checkSharedCapacity(utcDay, bytes.byteLength, reclaimableBytes);
            return head?.format === roomSnapshotFormat ? snapshotWithBytes.get(projectId, head.id).payload : null;
          };
          const validated = validateRoomSnapshot(bytes, readHeadPayload, {
            compareCompactedHead: requireHeadCoverage && !checkpoint,
            readPreviousDraft: readLiveRoom && (replacement =>
              readLiveRoom(project.history_id, project.head_snapshot_id, replacesHistory || replacement)),
            starterTitle, allowReplacement: !requireHeadCoverage, measureSource: quotaOwners.has(project.owner_id),
          });
          if (validated.unchanged) return result(head, 'unchanged', project.revision, project.history_id);
          title = validated.title;
          replacesHistory ||= validated.replacesHistory;
          privateReferences = validated.privateReferences;
          sourceUsage = validated.sourceUsage;
          if (privateCreationTicket) privateCreation.verifyReferences(privateCreationTicket, privateReferences);
          else verifyPrivateReferences(principal, project, privateReferences);
        } else {
          // An opaque archive cannot be merged into a live Yjs document.
          readLiveRoom?.(project.history_id, project.head_snapshot_id, true);
        }
        // Unanchored rooms still check coverage first. A compacted HTTP draft can be a no-op.
        if (!roomAdvancedFromHead) checkSharedCapacity(utcDay, bytes.byteLength, reclaimableBytes);

        const coveredPayload = format === roomSnapshotFormat ? bytes : undefined;
        const guardDigest = proposal ? createHash('sha256').update(proposal.merged).digest('hex') : digest;
        const workingCoverage = workingDrafts.requireCoverage(projectId, project.head_snapshot_id, guardDigest,
          proposal?.merged ?? coveredPayload);
        // Detached creation charges its staged objects until the parent transaction records adoption.
        const previousQuota = privateCreationTicket ? null : quotaBefore(project.owner_id, projectId);

        // Capacity is credited only for the exact older payloads released with this save.
        if (cleanup) retention.release(project, cleanup);
        const id = randomUUID();
        const revision = project.revision + 1;
        insertSnapshot.run(id, projectId, project.owner_id, accountId, operationId, revision, digest, bytes.byteLength,
          committedAt, utcDay, format, Number(requireHeadCoverage), checkpoint ? JSON.stringify(checkpoint) : null, title, bytes);
        if (sourceUsage) quotaInline.recordSnapshot(id, digest, sourceUsage);
        if (!privateCreationTicket && privateReferences.length) privateAssets.bindSnapshot(projectId, id, privateReferences);
        const replacedHistoryId = replacesHistory ? randomUUID() : null;
        updateHead.run(revision, id, replacedHistoryId, revision, projectId);
        if (privateCreationTicket) {
          privateCreation.promote(privateCreationTicket, { projectId, snapshotId: id, revision, historyId: projectHistory.get(projectId)?.history_id });
          privateAssets.bindSnapshot(projectId, id, privateReferences);
        }
        if (coveredPayload) workingDrafts.releaseCovered(projectId, digest, coveredPayload, workingCoverage);
        const newHead = snapshotMeta.get(projectId, id);
        const saved = result(newHead, 'committed', revision, replacedHistoryId ?? project.history_id);
        const confirmedEdit = { projectId, revision };
        const working = proposal && workingDrafts.read(projectId, project.head_snapshot_id);
        if (working?.payload) {
          const rebased = rebaseWorkingDraft(working.payload, bytes);
          const rebasedProject = { ...project, revision, head_snapshot_id: newHead.id, history_id: projectHistory.get(projectId)?.history_id };
          const workingDigest = workingDrafts.save(project, newHead, undefined, rebased, () => bytes,
            ({ privateReferences }) => verifyPrivateReferences(principal, rebasedProject, privateReferences));
          settleQuota(project.owner_id, previousQuota, confirmedEdit);
          return { ...saved, workingDigest, workingCaughtUp: Buffer.compare(rebased, proposal.merged) === 0 };
        }
        settleQuota(project.owner_id, previousQuota, confirmedEdit);
        return saved;
      }
      if (withinTransaction) return commit();
      try { return transaction('BEGIN IMMEDIATE', commit); }
      catch (error) {
        // An ended transaction and an absent receipt distinguish definite storage refusal from an uncertain save.
        if (!initialize && error?.code === 'ERR_SQLITE_ERROR' && (error.errcode & 0xff) === 13 /* SQLITE_FULL */ && !db.isTransaction) {
          let stored;
          try { stored = operation.get(projectId, accountId, operationId); }
          catch { throw error; }
          if (!stored) reject('snapshot-storage-unavailable', 'The database could not allocate space for this save.');
        }
        throw error;
      }
    }

    const fileVisibility = prepareLatexMcpFileVisibility(db, { transaction, ownerAccess,
      savedFileEntries: (projectId, options) => aiTasks.listProjectVisibilityFileChoices(projectId, options) });
    const { commitTaskReply, commitMcpSuggestionThread, ...reviews } = prepareLatexCloudReviews(db, {
      transaction, access, editingAccess, snapshotWithBytes, sourceFormat: roomSnapshotFormat, now, requireReviewWrite,
      memberProjectFor: commenterReviewEnabled === true ? memberProjectFor : undefined,
      fileVisibility: fileVisibility.currentFileVisibility, reviewStorage,
      readCommentLines: (head, anchors, read) => readCommentLines(head, anchors, read),
    });
    const { clearManuscriptPages, readCommentLines, ...aiTasks } = prepareLatexAiTasks(db, {
      readGeneration: () => reading ? rollbackGeneration : null,
      fileVisibility: fileVisibility.currentFileVisibility, visibleSavedFileVisibility: fileVisibility.visibleSavedFileVisibility,
      transaction, access, editingAccess, ownerAccess, memberProjectFor, snapshotWithBytes, commitTaskReply, commitMcpSuggestionThread,
      sourceFormat: roomSnapshotFormat, now, requireReviewWrite,
      canRecordReviewEvidence: projectId => !quotaLifecycle || projectWriteMarker(projectId) !== false,
      ...(mcpReadActivityEnabled && { mcpActivityAttribution,
        recordProposalAdoption: (...args) => readActivity.recordProposalAdoption(...args) }),
      saveProposalSnapshot(principal, { projectId, operationId, expectedRevision, application, reversal }) {
        const prefix = reversal ? proposalReversalPrefix : proposalDecisionPrefix;
        return saveSnapshot(principal, { projectId, operationId: prefix + operationId, expectedRevision,
          payload: application.payload, format: roomSnapshotFormat, requireHeadCoverage: true },
        { withinTransaction: true, proposal: application });
      } });
    const invitations = prepareLatexProjectInvitations(db, {
      transaction, access, projectFor, projectById, projectHeadCatalog, insertMember, now, commenterInvitationsEnabled,
    });
    const sharing = prepareLatexProjectSharing(db, { ...projectSharePolicy, transaction, ownerAccess, now, guestCommenterEnabled,
      confirmedVersion(project) {
        const head = projectHeadCatalog.get(project.head_snapshot_id, project.id);
        return head?.format === roomSnapshotFormat ? { revision: project.revision, committedAt: head.committedAt } : null;
      },
    });
    const { readPendingProjectTransfers, ...transfers } = prepareProjectTransfers(db, { transaction, withoutWriterWait, now, access,
      quotaUsagePilot, maxWorkingDraftBytes, maxStoredBytes, validateRoomSnapshot, privateAssetAuthority,
      readOnly: Boolean(publicFontRecovery || privateRecoveryWriterScope(writerLease) || privateAssetAuthority?.recovery) });
    const grants = grantPolicy && prepareLatexMcpGrants(db, {
      transaction, withoutWriterWait, ownerAccess, now, authRates, rateNow, maxOfferedTasks: maxLatexProjectTasks,
      listFileChoices: projectId => aiTasks.listManuscriptFileChoices(projectId, fileVisibility.currentFileVisibility(projectId)),
    }, grantPolicy);
    const personal = mcpPersonalResource && prepareLatexMcpPersonalTokens(db, {
      transaction, ownerAccess, memberAccess: mcpMemberAccess, now, resource: mcpPersonalResource,
    });
    const changeReports = savedChangesEnabled && prepareLatexMcpSavedChanges(db, {
      transaction, ownerAccess, currentFileVisibility: fileVisibility.currentFileVisibility,
      readEligibleConnection: grants.readEligibleSavedChangeConnection, requireReviewWrite, now,
    });
    const compileRequests = mcpCompileRequestsEnabled && prepareLatexCloudCompileRequests(db, {
      transaction, grants, resource: grantPolicy.resource, memberProjectFor, currentFileVisibility: fileVisibility.currentFileVisibility, now,
      readTrustedPdfSource: trustedPdfPagesEnabled ? readTrustedPdfSource : undefined,
    });
    const readActivity = mcpReadActivityEnabled && prepareLatexMcpReadActivity(db, {
      transaction, mcpMemberAccess, currentFileVisibility: fileVisibility.currentFileVisibility,
      workspaceFileVisibility: mcpWorkspaceFileVisibility, readManuscriptFile: aiTasks.readMcpManuscriptFile, now,
    });
    const directEdits = prepareDirectEdits(db, {
      transaction, editingAccess, requireReviewWrite, withSavedMcpWorkspaceDocument, verifiedProjectDraft, now,
      saveInverse(principal, project, id, application) {
        return saveSnapshot(principal, { projectId: project.id, operationId: 'direct-edit-rejection:' + id,
          expectedRevision: project.revision, payload: application.payload, format: roomSnapshotFormat, requireHeadCoverage: true },
        { withinTransaction: true, proposal: application });
      },
    });
    function persistDraft(principal, projectId, base, observedDigest, capture, acceptedRoomWriteAt, historyId, options) {
      const project = editingAccess(principal?.accountId, projectId);
      if (historyId !== undefined && (project.history_id !== historyId || project.history_revision !== project.revision) ||
          project.revision !== base.headRevision || project.head_snapshot_id !== base.snapshotId) {
        reject('working-draft-base-changed', 'The saved head changed after the room was opened.');
      }
      const head = snapshotMeta.get(projectId, base.snapshotId);
      if (head?.format !== roomSnapshotFormat) rejectHeadCoverage();
      const bytes = readRoomCapture(capture);
      if (bytes.byteLength > maxRoomUpdateBytes) reject('snapshot-too-large', 'The Yjs state exceeds the room message limit.');
      const previousQuota = quotaBefore(project.owner_id, projectId, acceptedRoomWriteAt);
      const digest = workingDrafts.save(project, head, observedDigest, bytes,
        () => snapshotWithBytes.get(projectId, head.id).payload,
        ({ privateReferences }) => verifyPrivateReferences(principal, project, privateReferences), options);
      if (digest === null) return null;
      settleQuota(project.owner_id, previousQuota);
      return digest;
    }

    const store = {
      readDirectEdits: directEdits.read,
      decideDirectEdit: directEdits.decide,
      readAccountClosurePreview: prepareLatexAccountClosurePreview(db, { readPendingProjectTransfers }),
      ...(purgeInlineDueProject && { purgeInlineDueProject }),
      ...((writerLease || purgeInlineDueProject) && { settleQuotaPhaseWrites() {
        if (db.isTransaction) return false;
        persistObservedQuotaPhases();
        return observedQuotaPhases.size === 0;
      } }),
      ...(privateAssets && { privateAssets, privateAssetProjectEnabled }),
      ...(writeAttempts && { finishPrivateAssetWrite: writeAttempts.finish }),
      ...(quotaInline && {
        readQuotaSourceUsage(principal) {
          const ownerId = approvedQuotaOwner(principal);
          return transaction('BEGIN', () => quotaInline.read(ownerId));
        },
        rebuildQuotaSourceUsage(principal) {
          const ownerId = approvedQuotaOwner(principal);
          return transaction('BEGIN IMMEDIATE', () => quotaInline.rebuild(ownerId, bytes =>
            validateRoomSnapshot(bytes, () => null, { measureSource: true }).sourceUsage));
        },
        hasProjectQuota(principal) {
          return principal?.projectId === undefined && quotaOwners.has(principal?.accountId);
        },
        readProjectQuota(principal) {
          const ownerId = approvedQuotaOwner(principal);
          return transaction(quotaLifecycle ? 'BEGIN IMMEDIATE' : 'BEGIN', () => {
            const account = readQuotaAccount(ownerId);
            const { ledgerDigest, projects, ...usage } = account;
            let lifecycle;
            if (quotaLifecycle && account.releaseCoverage === 'complete') {
              const at = now();
              synchronizeQuota(ownerId, account, { at, previousUnionBytes: account.totalBytes });
              lifecycle = quotaLifecycle.inspect(ownerId, lifecycleInventory(account), { at });
            }
            const phaseByProject = new Map(lifecycle?.projects?.map(project => [project.id, project]));
            return { ...usage, totalLimitBytes: accountQuotaBytes, longTermLimitBytes: keptProjectBytes, policyEnabled: Boolean(lifecycle),
              ...(lifecycle && { keptBytes: lifecycle.keptBytes, nominatedProjectId: lifecycle.nominatedProjectId }),
              projects: projects.map(({ logicalDigest, ...project }) => {
                const phase = phaseByProject.get(project.id);
                const head = projectById.get(project.id)?.head_snapshot_id;
                const catalog = head && projectHeadCatalog.get(head, project.id);
                const { title, format } = catalog || {};
                return { ...project, ...(title && { title }),
                  ...(format === roomSnapshotFormat && { savedSource: true }),
                  ...(phase && { state: phase.state, ownerPriority: phase.ownerPriority, ...phase.temporaryCycle }) };
              }) };
          });
        },
        ...(quotaLifecycle && {
          quotaRoomAccess: projectWriteMarker,
          canManageProjectQuota(principal) {
            return store.hasProjectQuota(principal);
          },
          previewProjectQuotaChange(principal, action) {
            const ownerId = approvedQuotaOwner(principal);
            return transaction('BEGIN IMMEDIATE', () => {
              const account = readQuotaAccount(ownerId);
              if (account.releaseCoverage !== 'complete') reject('quota-objects-unavailable', 'Private object retirement records need verification.');
              const at = now();
              synchronizeQuota(ownerId, account, { at, previousUnionBytes: account.totalBytes });
              return quotaLifecycle.preview(ownerId, lifecycleInventory(account), action, { at });
            });
          },
          applyProjectQuotaChange(principal, confirmation) {
            const ownerId = approvedQuotaOwner(principal);
            return transaction('BEGIN IMMEDIATE', () => quotaLifecycle.apply(ownerId, () => {
              const account = readQuotaAccount(ownerId);
              if (account.releaseCoverage !== 'complete') reject('quota-objects-unavailable', 'Private object retirement records need verification.');
              return lifecycleInventory(account);
            }, confirmation));
          },
        }),
      }),
      ...(privateCreation && { privateProjectCreation: {
        allowsBrowser: privateCreation.allowsBrowser,
        allowsManaged: privateCreation.allowsManaged,
        reserve: privateCreation.reserve,
        uploadDecision: privateCreation.uploadDecision,
        commit(credential, input, labels) { return privateCreation.commit(credential, input, labels, store.createProject); },
      } }),
      ...reviews,
      ...aiTasks,
      readProjectFileVisibility: fileVisibility.readProjectFileVisibility,
      writeProjectFileVisibility: fileVisibility.writeProjectFileVisibility,
      ...prepareLatexMcpFocus(db, { transaction, memberAccess: mcpMemberAccess, snapshotMeta, snapshotWithBytes,
        fileVisibility: fileVisibility.currentFileVisibility, sourceFormat: roomSnapshotFormat, now }),
      ...prepareLatexMcpSavedCompilation(db, { transaction, mcpMemberAccess, snapshotWithBytes,
        fileVisibility: fileVisibility.currentFileVisibility, sourceFormat: roomSnapshotFormat, now }),
      ...prepareAutomaticCompilation(db, { transaction, mcpMemberAccess, projectHistory, snapshotMeta, snapshotWithBytes,
        fileVisibility: fileVisibility.currentFileVisibility, sourceFormat: roomSnapshotFormat, now }),
      withAutomaticCompilationAudit: withoutWriterWait,
      ...prepareProjectCompilationSuccess(db, { transaction, memberProjectFor, projectHistory, snapshotMeta, sourceFormat: roomSnapshotFormat, now }),
      ...(grants && { mcpOAuthGrants: grants }),
      ...(changeReports && { savedChanges: changeReports.savedChanges }),
      ...(compileRequests && { mcpCompileRequests: compileRequests }),
      ...(readActivity && { mcpReadActivity: readActivity }),
      ...(personal && { mcpPersonalTokens: personal }),
      ...((standardProjectGrants || personal) && prepareLatexProjectApps(db, {
        transaction, memberAccess: mcpMemberAccess, now, grants, personal,
      })),
      ...invitations,
      ...sharing,
      ...transfers,
      // These projections are called under the authenticated MCP read transaction.
      canReadMcpFocus({ accountId, projectIds, allProjects, permissions, grantId }) {
        if (permissions && !permissions.includes('review')) return false;
        if (allProjects) return Boolean(mcpAccountEditsProject.get({ $actor: accountId, $grant: permissions ? null : grantId ?? null }).allowed);
        return projectIds.some(id => ['owner', 'editor'].includes(memberProjectFor(accountId, id)?.role));
      },
      readMcpWorkingDraft(scope, selection) {
        if (!db.isTransaction) throw new TypeError('A working-draft read requires the current MCP authorization transaction.');
        return readMcpWorkingDraft(mcpWorkingDraftSource, scope, selection);
      },
      listMcpWorkspaceFiles(context, input = {}) {
        const project = mcpWorkspaceEditor(context);
        const selection = parseMcpWorkspaceFileList(input);
        if (selection.expectedRevision !== undefined && project.revision !== selection.expectedRevision) {
          reject('revision-conflict', 'The cloud project has a different saved revision.', { currentRevision: project.revision });
        }
        return withSavedMcpWorkspaceDocument(project, doc => {
          const visibility = mcpWorkspaceFileVisibility(project.id);
          return { projectId: project.id, revision: project.revision, ...listMcpWorkspaceDocumentFiles(doc, selection, visibility) };
        }, { materializeCanonical: false });
      },
      readMcpWorkspaceFile(context, input) {
        const project = mcpWorkspaceEditor(context);
        const selection = parseMcpWorkspaceFileRead(input);
        if (project.revision !== selection.expectedRevision) {
          reject('revision-conflict', 'The cloud project has a different saved revision.', { currentRevision: project.revision });
        }
        return withSavedMcpWorkspaceDocument(project, doc => {
          const visibility = mcpWorkspaceFileVisibility(project.id);
          return { projectId: project.id, revision: project.revision, ...readMcpWorkspaceDocumentFile(doc, selection, visibility) };
        }, { materializeCanonical: false });
      },
      applyMcpProjectFileEdits(context, input, actor, { captureRoom } = {}) {
        const project = mcpWorkspaceEditor(context);
        const { accountId, projectId } = context;
        const { operationId, expectedRevision, edits, inputDigest } = parseMcpProjectFileEdit(input);
        const writeActor = mcpProjectWriteActor(projectId, accountId, project.role, actor);
        const snapshotOperation = mcpProjectFileEditPrefix + writeActor.mcpClient.id + ':' + operationId;
        const previous = operation.get(projectId, accountId, snapshotOperation);
        if (previous) {
          const recorded = mcpProjectWriteMetadata.read(previous.id);
          if (recorded?.kind !== 'edit' || recorded.operationId !== operationId || recorded.inputDigest !== inputDigest ||
              recorded.actor.mcpClient.id !== writeActor.mcpClient.id) {
            reject('operation-conflict', 'This workspace edit operation was already used with different input.');
          }
          const visibility = mcpWorkspaceFileVisibility(projectId);
          const changes = visibleMcpProjectEditChanges(recorded.changes, visibility);
          return { operationId, receipt: receipt(previous, 'committed', previous.revision), currentRevision: project.revision,
            replayed: true, changes, actor: recorded.actor };
        }
        if (project.revision !== expectedRevision) {
          reject('revision-conflict', 'The cloud project has a different saved revision.', { currentRevision: project.revision });
        }
        return withSavedMcpWorkspaceDocument(project, (doc, saved, canonical) => {
          requireCleanMcpWorkspace(project, saved, canonical, captureRoom);
          const visibility = mcpWorkspaceFileVisibility(projectId);
          const captureLocations = readActivity && actor.kind === 'oauth';
          const { update, changes, locations, directEdits: pending } = stageMcpProjectFileEdits(doc, edits, visibility, { captureLocations });
          if (update.byteLength > maxRoomUpdateBytes) reject('snapshot-too-large', 'The Yjs state exceeds the room message limit.');
          const committed = saveSnapshot({ accountId }, { projectId, operationId: snapshotOperation, expectedRevision,
            payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true }, { withinTransaction: true });
          if (committed.status !== 'committed') reject('project-file-edit-unchanged', 'The requested edits already match the saved files.');
          mcpProjectWriteMetadata.record(committed.snapshotId, 'edit', operationId, inputDigest, writeActor, changes);
          directEdits.record(projectId, committed.snapshotId, pending);
          if (captureLocations) readActivity.recordManuscriptWrite({ projectId, accountId, role: project.role }, actor, committed, locations);
          return { operationId, receipt: committed, currentRevision: committed.headRevision, replayed: false, changes, actor: writeActor, update };
        });
      },
      readMcpProjectWriteAttribution(projectId, revision) {
        return mcpProjectWriteMetadata.attribution(projectId, revision);
      },
      listMcpProjectChoices(principal, { ownedOnly = false } = {}) {
        const accountId = principal?.accountId;
        if (!hasId(accountId)) reject('access-denied', 'A cloud account is required.');
        return mcpEligibleProjects.all({ $actor: accountId, $after: '', $limit: projectListLimit, $ownedOnly: Number(ownedOnly), $grant: null });
      },
      listMcpProjects({ accountId, projectIds, allProjects, permissions, grantId }, { after = '' } = {}) {
        if (allProjects) {
          const rows = mcpEligibleProjects.all({ $actor: accountId, $after: after, $limit: projectListLimit + 1, $ownedOnly: 0,
            $grant: permissions ? null : grantId ?? null });
          const projects = rows.slice(0, projectListLimit).map(({ id, title, revision, role }) => ({ id, title: title ?? id, revision, role }));
          return { projects, ...(rows.length > projectListLimit && { nextAfter: projects.at(-1).id }) };
        }
        return { projects: projectIds.filter(id => id > after).map(id => {
          const project = mcpMemberAccess(accountId, id);
          const head = projectHeadCatalog.get(project.head_snapshot_id, id);
          return { id, title: head?.title ?? id, revision: project.revision, role: project.role };
        }) };
      },
      mcpProjectContext({ accountId, projectIds, permissions, grantId, allProjects, allowProposals, allowEvidence, allowEvidenceProposals,
        allowComments, allowHistory, historyProjectIds }, projectId, permission) {
        if (permissions && !permissions.includes(permission)) reject('access-denied', 'This access does not include the requested permission.');
        if (permission === 'propose' && !permissions && !allowProposals) reject('access-denied', 'Review proposals are not approved.');
        if (permission === 'evidence' && (permissions ? !permissions.includes('review') : allowEvidence !== true)) {
          reject('access-denied', 'Reading shared evidence is not approved.');
        }
        if (permission === 'propose-evidence' && (permissions ? !permissions.includes('review') : allowEvidenceProposals !== true)) {
          reject('access-denied', 'This access does not include evidence proposal permission.');
        }
        if (permission === 'review:read-comments' && (permissions ? !permissions.includes('review') : allowComments !== true)) {
          reject('access-denied', 'Reading project comments is not approved.');
        }
        if (permission === latexMcpHistoryScope && (allProjects || (!permissions && allowHistory !== true))) {
          reject('access-denied', 'Reading saved version metadata is not approved.');
        }
        const standardGrantId = permissions ? null : grantId ?? null;
        const candidates = projectId !== undefined || !allProjects ? projectIds
          : mcpEligibleProjects.all({ $actor: accountId, $after: '', $limit: 2, $ownedOnly: 0, $grant: standardGrantId }).map(({ id }) => id);
        if (projectId === undefined && candidates.length !== 1) reject('mcp-project-required', 'Choose an approved project.');
        const selected = projectId ?? candidates[0];
        if (!allProjects && !projectIds.includes(selected)) reject('access-denied', 'The project is not approved.');
        requireMcpProjectIncluded(standardGrantId, selected);
        const { role } = mcpMemberAccess(accountId, selected);
        if (permission === latexMcpHistoryScope && (role !== 'owner' ||
            ((permissions || historyProjectIds) && !historyProjectIds?.includes(selected)))) {
          reject('access-denied', 'The current project owner must approve saved version metadata for this connection.');
        }
        if ((permission === 'propose' || permission === 'propose-evidence') && role !== 'owner' && role !== 'editor') {
          reject('access-denied', 'An editor or owner can submit a proposal.', { limitedBy: 'role' });
        }
        return { accountId, projectId: selected, role, wholeProject: true,
          ...(permission === 'propose-evidence' && { allowEvidenceProposals: true }) };
      },
      listMcpVersions({ accountId, projectId }, { limit = mcpVersionPageSize, cursor }) {
        if (!db.isTransaction) throw new TypeError('A version history read requires the current MCP authorization transaction.');
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > mcpVersionPageSize) {
          reject('version-history-input', 'Choose a valid version page size.');
        }
        const { revision: headRevision, history_id: history, head_snapshot_id: head } = ownerAccess(accountId, projectId);
        const key = createHash('sha256').update(JSON.stringify([projectId, accountId, history, head, headRevision])).digest('hex');
        const decoded = cursor === undefined ? null : mcpVersionCursor.exec(cursor);
        const before = decoded ? Number(decoded[2]) : null;
        if (cursor !== undefined && (decoded?.[1] !== key || !Number.isSafeInteger(before) || before > headRevision)) {
          reject('version-history-cursor', 'The saved version history changed or the cursor is unavailable.');
        }
        const rows = retainedVersions.all({ $project: projectId, $head: head,
          $through: before === null ? headRevision : before - 1, $limit: limit + 1 });
        const versions = rows.slice(0, limit).map(({ revision, committedAt, isHead }) => ({ revision, committedAt, isHead: Boolean(isHead) }));
        return { projectId, headRevision, versions, nextCursor: rows.length > limit ? key + '.' + versions.at(-1).revision : null };
      },
      projectRole(principal, projectId) {
        const accountId = principal?.accountId;
        const project = projectFor(accountId, projectId);
        return project ? (project.owner_id === accountId ? 'owner' : project.role) : null;
      },
      projectInfo(principal, projectId, { includeLeaveId = false } = {}) {
        return transaction('BEGIN', () => {
          const accountId = principal?.accountId;
          const project = access(accountId, projectId);
          const head = projectHeadCatalog.get(project.head_snapshot_id, projectId);
          const leaveId = includeLeaveId && sharing.ownProjectMemberLeaveId(principal, projectId);
          return { id: projectId, role: project.owner_id === accountId ? 'owner' : project.role, revision: project.revision,
            format: head?.format ?? null, committedAt: head?.committedAt ?? null, ...(head?.title && { title: head.title }),
            ...(principal.projectId && { sharedAccess: true, ...(project.role === 'commenter' && { guestCommenterEnabled: true }) }),
            ...(leaveId && { leaveId }) };
        });
      },

      snapshotWriteAdmission(principal, { projectId, expectedRevision, operationId }) {
        const accountId = principal?.accountId;
        if (!hasId(accountId)) return null;
        const project = snapshotWriteByActor.get({ $actor: accountId, $project: projectId, $time: now(),
          $expected: expectedRevision, $operation: operationId });
        if (!project) return null;
        const role = project.owner_id === accountId ? 'owner' : project.role;
        const stale = (role === 'owner' || role === 'editor') && expectedRevision !== null &&
          project.revision > expectedRevision && !project.knownOperation;
        return { role, ...(stale && { currentRevision: project.revision }) };
      },

      listProjects(principal, { ownedOnly = false, after = '', includeLeaveId = false } = {}) {
        const accountId = principal?.accountId;
        if (!hasId(accountId)) reject('access-denied', 'A cloud account is required.');
        const rows = projectsByActor.all({ $actor: accountId, $ownedOnly: Number(ownedOnly), $after: after,
          $includeLeaveId: Number(includeLeaveId && principal.projectId === undefined), $limit: projectListLimit + 1 });
        const projects = rows.slice(0, projectListLimit).map(({ title, memberNonce, ...project }) => ({
          ...project, ...(title !== null && { title }), ...(memberNonce && { leaveId: projectMemberLeaveId(memberNonce) }),
        }));
        return { projects, hasMore: rows.length > projectListLimit };
      },

      createProject({ operationId, checkpointOwner, input, source, sourceIdentity, buildSource }, verifySession,
        { withinTransaction = false, actor, privateCreationTicket } = {}) {
        const detached = privateCreationTicket !== undefined && privateCreation?.admits(privateCreationTicket);
        if (privateCreationTicket !== undefined && !detached) throw new TypeError('The private creation was not prepared in this transaction.');
        const title = input && typeof input === 'object' && Object.keys(input).length === 1 &&
          Object.hasOwn(input, 'title') && projectTitle(input.title);
        if (!title || !hasProvisioningId(operationId) || (source !== undefined && !(source instanceof Uint8Array)) ||
            (buildSource !== undefined && (!withinTransaction || (!actor && !detached) || source !== undefined ||
              sourceIdentity === undefined || typeof buildSource !== 'function')) ||
            (sourceIdentity !== undefined && ((!source && !buildSource) ||
              typeof sourceIdentity !== 'string' || !sourceIdentityPattern.test(sourceIdentity))) ||
            typeof checkpointOwner !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(checkpointOwner)) {
          reject('project-create-input', 'A project creation requires a title, operation and verified session.');
        }
        if (withinTransaction ? !db.isTransaction : actor !== undefined) {
          throw new TypeError('MCP project creation requires the current authorization transaction.');
        }
        const sessionDigest = createHash('sha256').update(checkpointOwner).digest('hex');
        let sourceDigest = null;
        if (sourceIdentity !== undefined) sourceDigest = (detached ? 'private-create-v1:' : 'mcp-template-v1:') + sourceIdentity;
        else if (source) sourceDigest = createHash('sha256').update(source).digest('hex');
        const snapshotOperation = projectCreationPrefix + operationId;
        const commit = () => {
          const ownerId = verifySession()?.accountId;
          if (!hasProvisioningId(ownerId)) reject('project-create-sign-in-required', 'Current sign-in is required.');
          if (deletedCreation.get(ownerId, operationId)) reject('project-deleted', 'The project created by this operation was deleted.');
          const previous = creation.get(ownerId, operationId);
          if (previous) {
            if (actor?.kind === 'oauth') requireMcpProjectIncluded(actor.grantId, previous.project_id);
            ownerAccess(ownerId, previous.project_id);
            if (previous.session_digest !== sessionDigest) reject('review-session-changed', 'The creation belongs to another session.');
            if (previous.title !== title || previous.source_digest !== sourceDigest) {
              reject('operation-conflict', 'The operation already created a project with different input.');
            }
            const result = { projectId: previous.project_id, title: previous.title, role: 'owner', revision: 1 };
            if (actor === undefined) return result;
            const writeActor = mcpProjectWriteActor(result.projectId, ownerId, 'owner', actor);
            const original = operation.get(result.projectId, ownerId, snapshotOperation);
            const recorded = original && mcpProjectWriteMetadata.read(original.id);
            if (recorded?.kind !== 'create' || recorded.actor.mcpClient.id !== writeActor.mcpClient.id) {
              reject('operation-conflict', 'The project creation belongs to a different operation.');
            }
            return { ...result, receipt: receipt(original, 'committed', original.revision), actor: recorded.actor, replayed: true };
          }
          if (!detached && detachedRecords.operationReserved(ownerId, operationId)) {
            reject('operation-conflict', 'A private project creation already reserved this operation.');
          }
          const owned = createdByOwner.get(ownerId).total;
          if (owned >= maxProjectsPerOwner) reject('project-creation-owner-limit', 'This account has reached its project limit.');
          if (!projectCapacity(createdByService.get().total, 1, owned === 0)) {
            reject('project-creation-service-limit', 'Shared project capacity is limited. Try again later.');
          }
          const initialSource = buildSource ? buildSource() : source;
          const previousQuota = privateCreationTicket ? quotaBefore(ownerId) : null;
          const projectId = randomUUID();
          const writeActor = actor === undefined ? null : mcpProjectWriteActor(projectId, ownerId, 'owner', actor);
          insertProject.run(projectId, ownerId);
          const saved = saveSnapshot({ accountId: ownerId }, { projectId, operationId: snapshotOperation, expectedRevision: 0,
            payload: initialSource ?? blankLatexAccountStarter(title), format: roomSnapshotFormat, requireHeadCoverage: true, initialize: true },
          { withinTransaction: true, starterTitle: title, privateCreationTicket });
          recordCreation.run(projectId, ownerId, operationId, sessionDigest, title, sourceDigest);
          settleQuota(ownerId, previousQuota, { projectId, revision: saved.snapshotRevision });
          if (writeActor) mcpProjectWriteMetadata.record(saved.snapshotId, 'create', operationId, sourceDigest, writeActor);
          return { projectId, title, role: 'owner', revision: 1,
            ...(writeActor && { receipt: saved, actor: writeActor, replayed: false }) };
        };
        return withinTransaction ? commit() : transaction('BEGIN IMMEDIATE', commit);
      },

      readWorkingDraftForExport(principal, projectId, expectedRevision, { manifest = false } = {}) {
        if (!hasProvisioningId(principal?.accountId) || principal.projectId !== undefined) {
          reject('access-denied', 'A signed account is required.');
        }
        return transaction('BEGIN', () => {
          const project = ownerAccess(principal.accountId, projectId);
          if (project.revision !== expectedRevision) {
            reject('revision-conflict', 'The cloud project has a different revision.', { currentRevision: project.revision });
          }
          const working = verifiedProjectDraft(project);
          const snapshotId = project.head_snapshot_id;
          // A manifest reads the saved digest without transferring or hashing the head payload.
          const head = manifest || working ? snapshotMeta.get(project.id, snapshotId) : null;
          if (manifest && head && head.format !== roomSnapshotFormat) {
            reject('draft-export-format', 'The saved head cannot be exported as a LaTeX project.');
          }
          if ((manifest || working) && (project.history_revision !== project.revision || !project.history_id ||
              head?.format !== roomSnapshotFormat)) {
            reject('snapshot-unavailable', 'The base of the working draft could not be verified.');
          }
          if (manifest) {
            if (!sourceIdentityPattern.test(head.digest) || head.revision > project.revision) {
              reject('snapshot-unavailable', 'The saved head could not be identified.');
            }
            return { projectId, revision: project.revision, snapshotId, headDigest: head.digest, draftDigest: working?.digest ?? null };
          }
          return { revision: project.revision, snapshotId, working };
        });
      },

      previewProjectDeletion(principal, projectId, checkpointOwner) {
        if (!hasProvisioningId(principal?.accountId) || principal.projectId !== undefined) {
          reject('access-denied', 'A signed account is required.');
        }
        return transaction('BEGIN', () => {
          const project = access(principal.accountId, projectId);
          if (project.owner_id !== principal.accountId) reject('project-delete-owner-required', 'Only the project owner can delete it.');
          return projectDeletionState(project, checkpointOwner);
        });
      },

      deleteProject(principal, { projectId, operationId, expectedRevision, checkpointOwner, deletionToken }) {
        if (!hasProvisioningId(projectId) || !hasProvisioningId(operationId) || !nonnegativeInteger(expectedRevision) ||
            (deletionToken !== undefined && (typeof deletionToken !== 'string' || !/^[0-9a-f]{64}$/u.test(deletionToken)))) {
          reject('project-delete-input', 'A project deletion requires its expected saved revision and operation.');
        }
        const accountId = principal?.accountId;
        if (!hasProvisioningId(accountId) || principal.projectId !== undefined) reject('access-denied', 'A signed account is required.');
        return withoutWriterWait(() => transaction('BEGIN IMMEDIATE', () => {
          const project = projectFor(accountId, projectId);
          if (!project) {
            const previous = deletedProject.get(projectId);
            if (previous?.owner_id !== accountId || previous.operation_id !== operationId) {
              reject('access-denied', 'Cloud project access is required.');
            }
            if (previous.revision !== expectedRevision) reject('operation-conflict', 'The deletion already confirmed a different saved revision.');
            return;
          }
          if (project.owner_id !== accountId) reject('project-delete-owner-required', 'Only the project owner can delete it.');
          if (project.revision !== expectedRevision) {
            reject('revision-conflict', 'The cloud project has a different saved revision.', { currentRevision: project.revision });
          }
          const confirmed = projectDeletionState(project, checkpointOwner);
          if (deletionToken === undefined ? confirmed.hasWorkingDraft : deletionToken !== confirmed.deletionToken) {
            reject('project-delete-changed', 'Review the current saved version and working draft before deleting this project.');
          }
          const at = now();
          removeOwnedProject(project, operationId);
          synchronizeQuotaAfterDeletion(accountId, at);
        }));
      },

      commitSnapshot(principal, { projectId, operationId, expectedRevision, payload, format = 'opaque', requireHeadCoverage = false }, { readLiveRoom } = {}) {
        if (!hasId(projectId) || !hasId(operationId) || !nonnegativeInteger(expectedRevision) || !(payload instanceof Uint8Array) ||
          (format !== 'opaque' && format !== roomSnapshotFormat) || typeof requireHeadCoverage !== 'boolean' ||
          (requireHeadCoverage && format !== roomSnapshotFormat)) {
          throw new TypeError('A snapshot requires a project, operation, expected revision and bytes.');
        }
        return saveSnapshot(principal, { projectId, operationId, expectedRevision, payload, format, requireHeadCoverage }, { readLiveRoom });
      },

      initializeProject(principal, { projectId, operationId, payload }) {
        if (!hasId(projectId) || !hasId(operationId) || !(payload instanceof Uint8Array)) {
          throw new TypeError('Initialization requires a provisioned project, operation and starter bytes.');
        }
        return saveSnapshot(principal, { projectId, operationId, expectedRevision: 0, payload,
          format: roomSnapshotFormat, requireHeadCoverage: true, initialize: true });
      },

      provisionProject({ projectId, ownerId, members, title, payload }) {
        if (!hasProvisioningId(projectId) || !hasProvisioningId(ownerId) || !Array.isArray(members) ||
            typeof title !== 'string' || !title || title !== title.trim() || title.length > 120 || !title.isWellFormed() ||
            !(payload instanceof Uint8Array)) {
          throw new TypeError('Provisioning requires a project, owner, members, a trimmed title and starter bytes.');
        }
        const roles = new Map();
        for (const member of members) {
          const { accountId, role } = member ?? {};
          if (!hasProvisioningId(accountId) || accountId === ownerId || roles.has(accountId) || (role !== 'editor' && role !== 'viewer')) {
            throw new TypeError('Provisioning members must be distinct editors or viewers other than the owner.');
          }
          roles.set(accountId, role);
        }
        const orderedMembers = [...roles].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
        const spec = JSON.stringify({ projectId, ownerId, title, members: orderedMembers });
        const operationId = provisioningPrefix + createHash('sha256').update(spec).digest('hex');

        return transaction('BEGIN IMMEDIATE', () => {
          const project = projectById.get(projectId);
          if (project) {
            const previous = project.owner_id === ownerId ? operation.get(projectId, ownerId, operationId) : null;
            if (previous?.owner_id !== ownerId || previous.revision !== 1 || project.revision < previous.revision ||
                previous.format !== roomSnapshotFormat || !previous.requires_head_coverage || previous.room_checkpoint !== null) {
              reject('project-conflict', 'The cloud project already exists with different provisioning input.');
            }
            // A regenerated starter can use different Yjs IDs. Recover the original receipt by its provisioning input.
            return { receipt: receipt(previous, 'committed', previous.revision), currentRevision: project.revision, replayed: true };
          }

          if (deletedProject.get(projectId)) reject('project-conflict', 'The cloud project identifier has been retired.');

          // Standalone snapshot stores may open before the account schema exists.
          const identity = db.prepare('SELECT 1 FROM latex_account_identities WHERE account_id = ?');
          if (!identity.get(ownerId) || orderedMembers.some(([accountId]) => !identity.get(accountId))) {
            reject('unknown-account', 'Provisioning requires an existing verified account for each participant.');
          }
          insertProject.run(projectId, ownerId);
          for (const [accountId, role] of orderedMembers) insertMember.run(projectId, accountId, role);
          const saved = saveSnapshot({ accountId: ownerId }, { projectId, operationId, expectedRevision: 0, payload,
            format: roomSnapshotFormat, requireHeadCoverage: true, initialize: true }, { withinTransaction: true, starterTitle: title });
          return { receipt: saved, currentRevision: saved.headRevision, replayed: false };
        });
      },

      describeRoomCheckpoint(principal, projectId, confirmedHead, contentHead) {
        const { revision, head_snapshot_id: snapshotId, history_id: historyId } = editingAccess(principal?.accountId, projectId);
        const savedDigest = confirmedHead?.headRevision === revision && confirmedHead.snapshotId === snapshotId && confirmedHead.digest;
        const result = { revision, historyId, ...(savedDigest && { savedDigest }) };
        if (principal.projectId === undefined && firstReview.get(projectId)) result.hasReviewThreads = true;
        if (!savedDigest && principal.projectId === undefined && historyId && contentHead?.headRevision === revision &&
            contentHead.snapshotId === snapshotId) {
          const baseline = roomContentBaseline(contentHead, projectId, historyId, snapshotId, revision);
          if (baseline.digest === undefined) {
            const row = roomHeadPayload.get(projectId, snapshotId, maxRoomUpdateBytes);
            baseline.digest = savedRoomContent(row, revision);
          }
          if (baseline.digest) result.savedContentDigest = baseline.digest;
        }
        return result;
      },

      roomHistoryIsCurrent(projectId, historyId) {
        return typeof historyId === 'string' && projectHistory.get(projectId)?.history_id === historyId;
      },

      commitRoomCheckpoint(principal, {
        projectId, operationId, expectedRevision, roomEpoch, generation, clientGeneration, allowSharedReceipt = false,
      }, capture, confirmedHead) {
        if (!hasId(projectId) || !hasId(operationId) || !hasId(roomEpoch) || !nonnegativeInteger(expectedRevision) ||
            !nonnegativeInteger(generation) || !nonnegativeInteger(clientGeneration) ||
            typeof allowSharedReceipt !== 'boolean' || typeof capture !== 'function') {
          throw new TypeError('A room checkpoint requires an operation, revision, room generation and capture function.');
        }
        return saveSnapshot(principal, { projectId, operationId: checkpointPrefix + operationId, expectedRevision,
          format: roomSnapshotFormat, requireHeadCoverage: true }, {
          checkpoint: { roomEpoch, generation, clientGeneration }, capture, confirmedHead, allowSharedReceipt,
        });
      },

      readRoomCheckpoint(principal, { projectId, operationId }) {
        return transaction('BEGIN', () => {
          const accountId = principal?.accountId;
          editingAccess(accountId, projectId);
          const previous = operation.get(projectId, accountId, checkpointPrefix + operationId);
          return previous?.room_checkpoint ? checkpointReceipt(previous) : null;
        });
      },

      saveWorkingDraft(principal, projectId, base, observedDigest, capture, acceptedRoomWriteAt, { deferOnBusy = false } = {}) {
        const save = () => transaction('BEGIN IMMEDIATE', () =>
          persistDraft(principal, projectId, base, observedDigest, capture, acceptedRoomWriteAt));
        return deferOnBusy ? withoutWriterWait(save) : save();
      },

      // Only a pre-write draft capacity refusal can yield a null slot. Any exception,
      // including quota settlement after a write, must roll back the entire group.
      saveWorkingDraftBatch(entries, turnDeadline) {
        return withoutWriterWait(() => transaction('BEGIN IMMEDIATE', () => {
          const digests = [];
          for (const entry of entries) {
            // Always make progress. Commit the attempted prefix before yielding
            // to other work, without holding the writer across event-loop turns.
            if (turnDeadline !== undefined && digests.length && performance.now() >= turnDeadline) break;
            const { principal, projectId, base, observedDigest, capture, acceptedRoomWriteAt, historyId } = entry;
            digests.push(persistDraft(principal, projectId, base, observedDigest, capture, acceptedRoomWriteAt, historyId,
              { deferOnLimit: true }));
          }
          return digests;
        }));
      },

      loadRoomState(projectId, { includeHead = false, includeWorkingDraft = false, verifySavedHead = false, maxRestoreBytes = 0 } = {}) {
        const restoreWorkingDraft = includeHead && includeWorkingDraft;
        const read = () => {
          const state = roomHead.get({ $projectId: projectId, $includePayload: Number(!restoreWorkingDraft) });
          if (state?.head_snapshot_id === null) return includeHead ? { update: null, historyId: state.history_id } : null;
          if (state?.format !== roomSnapshotFormat || !(restoreWorkingDraft ? state.retained : state.payload)) {
            reject('room-snapshot-unavailable', 'The current revision cannot restore a live room.');
          }
          if (!includeHead) return state.payload;
          const working = restoreWorkingDraft && workingDrafts.read(projectId, state.head_snapshot_id, { maxBytes: maxRoomUpdateBytes });
          const update = working?.payload ?? state.payload ??
            roomHeadPayload.get(projectId, state.head_snapshot_id, maxRoomUpdateBytes)?.payload;
          // Working-draft reads already verify their digest. Check the saved fallback on cold admission.
          if (!update || verifySavedHead && !working?.digest && createHash('sha256').update(update).digest('hex') !== state.digest) {
            reject('room-snapshot-unavailable', 'The saved room state failed its integrity check.');
          }
          return { update, headRevision: state.revision, snapshotId: state.head_snapshot_id,
            digest: state.digest, historyId: state.history_id,
            ...(restoreWorkingDraft && verifySavedHead && !working?.stale && update.byteLength <= maxRestoreBytes &&
              { stillStored: roomReadGuard(projectId, state) }),
            ...(working?.digest && { workingDigest: working.digest }), ...(working?.stale && { olderWorkingDraft: true }) };
        };
        if (restoreWorkingDraft) {
          return transaction('BEGIN', read);
        }
        return read();
      },

      readHead(principal, { projectId }, { expectedRevision, metadataOnly = false } = {}) {
        if (!hasId(projectId)) throw new TypeError('A cloud project ID is required.');
        return transaction('BEGIN', () => {
          const project = access(principal?.accountId, projectId);
          if (expectedRevision !== undefined && project.revision !== expectedRevision) {
            reject('revision-conflict', 'The cloud project has a different revision.', { currentRevision: project.revision });
          }
          const row = (metadataOnly ? snapshotMeta : snapshotWithBytes).get(projectId, project.head_snapshot_id);
          const snapshot = metadataOnly && row ? snapshotMetadata(row) : retainedSnapshot(row);
          return { revision: project.revision, snapshot };
        });
      },

      readSnapshot(principal, { projectId, snapshotId }) {
        if (!hasId(projectId) || !hasId(snapshotId)) throw new TypeError('A cloud project and snapshot ID are required.');
        return transaction('BEGIN', () => {
          access(principal?.accountId, projectId);
          return retainedSnapshot(snapshotWithBytes.get(projectId, snapshotId));
        });
      },

      listRetainedDownloads(principal, { projectId, before }) {
        if (principal?.projectId !== undefined) reject('access-denied', 'A signed account is required.');
        return transaction('BEGIN', () => {
          const { revision: headRevision, head_snapshot_id: head } = ownerAccess(principal?.accountId, projectId);
          const through = before === undefined ? headRevision : Math.min(headRevision, before - 1);
          const rows = downloadableVersions.all({ $project: projectId, $head: head, $through: through });
          const versions = rows.slice(0, retainedDownloadPageSize).map(({ isHead, ...row }) => ({ ...row, isHead: Boolean(isHead) }));
          return { projectId, headRevision, versions, nextBefore: rows.length > versions.length ? versions.at(-1).revision : null };
        });
      },

      listRetainedAuthorHistory(principal, { projectId, before, savedBy, label, actors = false, labels = false }) {
        if (principal?.projectId !== undefined) reject('access-denied', 'A signed account is required.');
        return transaction('BEGIN', () => {
          const { revision: headRevision, head_snapshot_id: head } = ownerAccess(principal?.accountId, projectId);
          if (labels) {
            const rows = retainedLabels.all({ $project: projectId, $through: headRevision, $before: before ?? null });
            const labels = rows.slice(0, retainedDownloadPageSize);
            return { projectId, timelineVersion: 1, labels, nextBefore: rows.length > labels.length ? labels.at(-1).lastRevision : null };
          }
          const cached = new Map();
          const author = accountId => {
            if (accountId === null) return { id: 'guest', kind: 'guest' };
            let named = cached.get(accountId);
            if (!named) {
              const id = accountProjectMemberId(projectId, accountId);
              const member = memberProjectFor(accountId, projectId);
              const displayName = member && proposalDisplayName(retainedAuthorName?.get(accountId)?.displayName);
              named = { id, kind: member ? 'member' : 'former', ...(displayName && { displayName }) };
              cached.set(accountId, named);
            }
            return named;
          };
          if (actors) {
            const rows = retainedAuthors.all({ $project: projectId, $through: headRevision, $before: before ?? null });
            const actors = rows.slice(0, retainedDownloadPageSize).map(({ actorId, lastRevision }) => ({ ...author(actorId), lastRevision }));
            return { projectId, timelineVersion: 1, actors, nextBefore: rows.length > actors.length ? actors.at(-1).lastRevision : null };
          }
          const through = before === undefined ? headRevision : Math.min(headRevision, before - 1);
          const timeline = { projectId, headRevision, timelineVersion: 1, labelsAvailable: true };
          let selectedActor = savedBy === 'guest' ? '' : null;
          if (savedBy !== undefined && savedBy !== null && selectedActor === null) {
            // Resolve the opaque selector once per candidate author in this same retained window.
            for (const { actorId } of retainedHistoryActorIds.iterate({ $project: projectId, $through: through })) {
              if (accountProjectMemberId(projectId, actorId) === savedBy) {
                selectedActor = actorId;
                break;
              }
            }
            if (selectedActor === null) return { ...timeline, versions: [], nextBefore: null };
          }
          const rows = versionsByAuthor.all({ $project: projectId, $head: head, $through: through, $actor: selectedActor, $label: label ?? null });
          const versions = rows.slice(0, retainedDownloadPageSize).map(({ isHead, actorId, ...row }) => ({ ...row,
            isHead: Boolean(isHead), savedBy: author(actorId),
          }));
          return { ...timeline, versions,
            nextBefore: rows.length > versions.length ? versions.at(-1).revision : null };
        });
      },

      setRetainedVersionLabel(principal, { projectId, snapshotId, revision, expectedLabelVersion, label, operationId }) {
        if (principal?.projectId !== undefined) reject('access-denied', 'A signed account is required.');
        return transaction('BEGIN IMMEDIATE', () => {
          const project = ownerAccess(principal?.accountId, projectId);
          const saved = snapshotMeta.get(projectId, snapshotId);
          if (saved?.format !== roomSnapshotFormat || saved.byte_length < 1 || saved.byte_length > maxRoomUpdateBytes) return null;
          if (saved.revision !== revision) reject('revision-conflict', 'Select the exact saved version again.');

          const previous = retainedLabel.get(snapshotId);
          const current = { projectId, snapshotId, revision, label: previous?.label ?? null, labelVersion: previous?.labelVersion ?? 0 };
          const operationDigest = createHash('sha256')
            .update(JSON.stringify([projectId, snapshotId, revision, principal.accountId, expectedLabelVersion, label])).digest('hex');
          if (previous?.operationId === operationId) {
            if (previous.operationDigest !== operationDigest) reject('operation-conflict', 'This version label operation was already used with different input.');
            return current;
          }
          requireReviewWrite(project.owner_id, projectId);
          if (current.labelVersion !== expectedLabelVersion) return { error: 'saved-version-label-changed', ...current };
          const labelVersion = current.labelVersion + 1;
          writeRetainedLabel.run(snapshotId, label, labelVersion, operationId, operationDigest);
          return { ...current, label, labelVersion };
        });
      },

      readRetainedDownload(principal, { projectId, snapshotId, revision }) {
        if (principal?.projectId !== undefined) reject('access-denied', 'A signed account is required.');
        return transaction('BEGIN', () => {
          const project = ownerAccess(principal?.accountId, projectId);
          const saved = snapshotMeta.get(projectId, snapshotId);
          if (saved?.format !== roomSnapshotFormat || saved.byte_length < 1 || saved.byte_length > maxRoomUpdateBytes) return null;
          const recovery = publicFontRecovery ?? privateAssetAuthority?.recovery;
          if (recovery) {
            const record = recovery.snapshotFor(projectId, snapshotId);
            if (!record || record.ownerId !== project.owner_id || record.historyId !== project.history_id ||
                project.history_revision !== project.revision || record.snapshotSha256 !== saved.digest ||
                record.snapshotRevision !== saved.revision) return null;
          }
          if (saved.revision !== revision) reject('revision-conflict', 'Select the exact saved version again.');
          const stored = snapshotWithBytes.get(projectId, snapshotId);
          if (recovery && (stored.payload.byteLength !== saved.byte_length ||
              createHash('sha256').update(stored.payload).digest('hex') !== saved.digest)) return null;
          return retainedSnapshot(stored);
        });
      },

      readProjectStorage(principal, { projectId }) {
        if (!hasId(projectId)) throw new TypeError('A cloud project ID is required.');
        return transaction('BEGIN', () => storageFor(ownerAccess(principal?.accountId, projectId)));
      },

      setProjectSnapshotRetention(principal, { projectId, input }) {
        if (!hasId(projectId)) throw new TypeError('A cloud project ID is required.');
        if (principal?.projectId !== undefined) reject('access-denied', 'A signed account is required.');
        return transaction('BEGIN IMMEDIATE', () => {
          const project = ownerAccess(principal?.accountId, projectId);
          retention.configure(project, input);
          return storageFor(project);
        });
      },

      releaseHistoricalSnapshot(principal, { projectId, snapshotId }) {
        if (!hasId(projectId) || !hasId(snapshotId)) throw new TypeError('A cloud project and snapshot ID are required.');
        return transaction('BEGIN IMMEDIATE', () => {
          const project = ownerAccess(principal?.accountId, projectId);
          if (project.head_snapshot_id === snapshotId) {
            reject('current-snapshot', 'The current saved version cannot be released.');
          }
          if (snapshotMeta.get(projectId, snapshotId) &&
              !retention.canReleaseVersion(project, snapshotId, keepRecentOnManualRelease(project))) {
            reject('snapshot-protected', 'This version is recent or needed by an active review or working draft.');
          }
          // A released payload still has its original receipt and operation ID.
          const { changes } = removePayload.run(projectId, snapshotId);
          if (!changes && !knownSnapshot.get(projectId, snapshotId)) reject('access-denied', 'The saved version was not found.');
          return storageFor(project);
        });
      },

      deleteSnapshot(principal, { projectId, snapshotId }) {
        if (!hasId(projectId) || !hasId(snapshotId)) throw new TypeError('A cloud project and snapshot ID are required.');
        return transaction('BEGIN IMMEDIATE', () => {
          const project = ownerAccess(principal?.accountId, projectId);
          if (retention.isArchivedComparisonPinned(project.id, snapshotId)) {
            reject('snapshot-protected', 'This version is needed by a restored saved comparison.');
          }
          // Retain the receipt for UTC usage and retries while releasing the payload bytes.
          const { changes } = removePayload.run(projectId, snapshotId);
          if (changes && project.head_snapshot_id === snapshotId) {
            const revision = project.revision + 1;
            updateHead.run(revision, latestRetained.get(projectId)?.id ?? null, randomUUID(), revision, projectId);
          }
          return changes > 0;
        });
      },

      close() {
        clearManuscriptPages();
        try { if (changeReports) changeReports.close(); }
        finally { closeLatexAccountWriterDatabase(db, writerLease); }
      },
    };
    if (publicFontRecovery || privateRecoveryWriterScope(writerLease)) db.exec('PRAGMA query_only = ON');
    if (liveServer) db.exec('PRAGMA busy_timeout = 0');
    return store;
  } catch (error) {
    closeLatexAccountWriterDatabase(db, writerLease);
    throw error;
  }
}
