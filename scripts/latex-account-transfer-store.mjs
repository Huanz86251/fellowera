import { createHash } from 'node:crypto';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { ownerProposalBytes, ownerTaskBytes, ownerTaskLimit, taskUsageSql } from './latex-account-ai-tasks.mjs';
import { preparePrivateStageBalance } from './latex-account-private-stage-balance.mjs';
import { prepareLatexProjectLifecycle } from './latex-account-project-lifecycle.mjs';
import { allowsAccountQuotaChange, defaultRecoveryDays } from './latex-account-quota-allocation.mjs';
import { prepareLatexQuotaInline } from './latex-account-quota-inline.mjs';
import { prepareLatexQuotaObjects } from './latex-account-quota-objects.mjs';
import { combineLatexQuotaUsage, lifecycleInventory } from './latex-account-quota-summary.mjs';
import { ownerByteLimit, ownerEventLimit } from './latex-cloud-reviews.mjs';
import { cloudEvidenceTables, evidenceUsageSql, maxOwnerEvidenceBytes } from './latex-cloud-task-evidence.mjs';
import { reviewArchiveLayout } from './latex-review-archive-storage.mjs';

const discussionTables = ['latex_review_events', 'latex_ai_tasks', ...cloudEvidenceTables];
const discussionLimits = { reviews: ownerEventLimit, reviewBytes: ownerByteLimit, tasks: ownerTaskLimit,
  taskBytes: ownerTaskBytes, proposalBytes: ownerProposalBytes, evidenceBytes: maxOwnerEvidenceBytes };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = value => sha256(JSON.stringify(value));

function refuse(code = 'transfer-storage-unavailable') {
  throw Object.assign(new Error(code), { code });
}

function readProject(db, { ownerId, recipientId, projectId }) {
  if (ownerId === recipientId || [ownerId, recipientId].some(id => !id || id.startsWith('project-guest-'))) {
    refuse('transfer-unavailable');
  }
  const project = db.prepare(`SELECT p.id AS projectId, p.owner_id AS ownerId, m.account_id AS recipientId,
      p.revision, p.head_snapshot_id AS snapshotId, p.history_id AS historyId, p.history_revision AS historyRevision
    FROM latex_projects AS p JOIN latex_project_members AS m ON m.project_id = p.id
    JOIN latex_account_identities AS a ON a.account_id = p.owner_id
    JOIN latex_account_identities AS b ON b.account_id = m.account_id
    WHERE p.id = ? AND p.owner_id = ? AND m.account_id = ? AND m.role = 'editor'`).get(projectId, ownerId, recipientId);
  if (!project) refuse('transfer-unavailable');
  if (!project.historyId || !project.snapshotId || project.historyRevision !== project.revision) refuse('transfer-unsupported');
  return project;
}

function checkSpecialRecords(db, projectId, hasTable) {
  const unsupported = () => refuse('transfer-unsupported');
  for (const table of ['latex_private_creation_projects', 'latex_private_asset_retirement_projects',
    'latex_private_asset_retirements', 'latex_inline_purge_receipts', 'latex_deleted_projects']) {
    if (hasTable(table) && db.prepare(`SELECT 1 FROM ${table} WHERE project_id = ? LIMIT 1`).get(projectId)) unsupported();
  }
  if (hasTable('latex_private_creation_stages') &&
      db.prepare('SELECT 1 FROM latex_private_creation_stages WHERE promoted_project_id = ?').get(projectId)) unsupported();
  if (reviewArchiveLayout(db).active && db.prepare(`SELECT 1 FROM latex_review_events
      WHERE project_id = ? AND archive_event_sha256 IS NOT NULL LIMIT 1`).get(projectId)) unsupported();
  if (!hasTable('latex_private_assets')) return;
  for (const table of ['latex_private_asset_write_attempts', 'latex_private_confirmed_attachment_seals',
    'latex_private_upload_closures', 'latex_private_asset_retirement_preparations', 'latex_private_asset_retirement_receipts',
    'latex_private_upload_release_claims', 'latex_private_confirmed_attachment_release_claims']) {
    if (hasTable(table) && db.prepare(`SELECT 1 FROM latex_private_assets AS a
      JOIN ${table} AS claim ON claim.object_id = a.id WHERE a.project_id = ? LIMIT 1`).get(projectId)) unsupported();
  }
}

// Bind all physical identities, including previously pruned receipts. Stream retained
// roots one at a time so a full history never needs to fit in one JS allocation.
function verifySources(db, project, inline, objects, validateRoomSnapshot) {
  const { projectId, ownerId, revision, snapshotId } = project;
  const history = createHash('sha256');
  let head;
  let retainedBytes = 0;
  let retainedVersions = 0;
  let last = 0;
  function verify(kind, id, row) {
    if (!row.payload || row.payload.byteLength !== row.byte_length || sha256(row.payload) !== row.digest) refuse();
    const { sourceUsage, privateReferences } = validateRoomSnapshot(row.payload,
      () => kind === 'working' ? head.payload : null, { measureSource: Boolean(inline) });
    if (inline && !inline.matchesRetainedFootprint(kind, id, sourceUsage)) refuse();
    if (!objects.matchesRetainedFootprint(kind, projectId, id, privateReferences)) refuse();
  }
  const snapshots = db.prepare(`SELECT id, owner_id, actor_id, coalesce(save_owner_id, owner_id) AS saveOwnerId,
      utc_day, revision, digest, byte_length, format, payload IS NOT NULL AS retained,
      CASE WHEN byte_length BETWEEN 1 AND ? THEN payload END AS payload
    FROM latex_snapshots WHERE project_id = ? ORDER BY revision`);
  for (const { payload, ...row } of snapshots.iterate(maxRoomUpdateBytes, projectId)) {
    if (row.owner_id !== ownerId || row.revision <= last || row.revision > revision) refuse();
    last = row.revision;
    history.update(JSON.stringify(row));
    if (!row.retained) continue;
    if (row.format !== 'yjs-v1') refuse('transfer-unsupported');
    verify('snapshot', row.id, { ...row, payload });
    retainedBytes += row.byte_length;
    retainedVersions++;
    // Rolling back a head increments the project revision without adding a
    // snapshot. In that case the latest retained snapshot is an older version.
    head = { ...row, payload };
  }
  if (head?.id !== snapshotId) refuse();
  const draft = db.prepare(`SELECT owner_id, base_snapshot_id, digest, byte_length,
    CASE WHEN byte_length BETWEEN 1 AND ? THEN payload END AS payload
    FROM latex_working_drafts WHERE project_id = ?`).get(maxRoomUpdateBytes, projectId);
  if (draft) {
    if (draft.owner_id !== ownerId || draft.base_snapshot_id !== snapshotId) refuse();
    verify('working', projectId, draft);
  }
  return { snapshotRevision: head.revision, digest: head.digest, historyDigest: history.digest('hex'), retainedVersions, retainedBytes,
    headBytes: head.byte_length, draftDigest: draft?.digest ?? null, workingDraftBytes: draft?.byte_length ?? 0 };
}

function discussionUsage(db, byProject, id) {
  const key = byProject ? 'project_id' : 'owner_id';
  const { reviews, reviewBytes } = db.prepare(`SELECT count(*) AS reviews, coalesce(sum(byte_length), 0) AS reviewBytes
    FROM latex_review_events WHERE ${key} = ? ${reviewArchiveLayout(db).active ? 'AND archive_event_sha256 IS NULL' : ''}`).get(id);
  const { entries: tasks, bytes: taskBytes } = db.prepare(taskUsageSql + ` WHERE t.${key} = ?`).get(id);
  const { proposalBytes } = db.prepare(`SELECT coalesce(sum(s.byte_length), 0) AS proposalBytes FROM latex_ai_tasks AS t
    JOIN latex_ai_task_proposals AS s USING (project_id, task_id) WHERE t.${key} = ?`).get(id);
  const { bytes: evidenceBytes } = db.prepare(evidenceUsageSql(byProject ? 'project' : 'owner'))
    .get(byProject ? { $project: id } : { $owner: id });
  return { reviews, reviewBytes, tasks, taskBytes, proposalBytes, evidenceBytes };
}

function prepareTransfer(db, opts) {
  if (!db.isTransaction) throw new Error('A project transfer requires a caller-owned transaction.');
  const { projectId, ownerId, recipientId, quotaUsagePilot: policy, validateRoomSnapshot, maxStoredBytes, maxWorkingDraftBytes } = opts;
  const at = typeof opts.now === 'function' ? opts.now() : opts.now;
  const project = readProject(db, opts);
  if (opts.readOnly || opts.privateAssetAuthority?.recovery) refuse('transfer-unsupported');
  if (![maxStoredBytes, maxWorkingDraftBytes].every(limit => Number.isSafeInteger(limit) && limit >= 0)) refuse();
  const table = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?");
  const hasTable = name => Boolean(table.get(name));
  checkSpecialRecords(db, projectId, hasTable);
  const measured = policy?.accountIds.includes(ownerId);
  if (measured !== policy?.accountIds.includes(recipientId)) refuse('transfer-unsupported');
  const enforced = measured && policy.enforce;
  const metering = enforced ? 'enforced' : measured ? 'measured' : 'legacy';
  const inline = measured && prepareLatexQuotaInline(db);
  const { retirementReceiptNamespace, recoveryDays = defaultRecoveryDays } = policy ?? {};
  const stageBalance = policy?.detachedStageBalance ? preparePrivateStageBalance(db, { namespaceSha256: retirementReceiptNamespace }) : undefined;
  const now = () => at;
  const objects = prepareLatexQuotaObjects(db, { now, retirementReceiptNamespace, stageBalance });
  const lifecycle = enforced && prepareLatexProjectLifecycle(db, { now, recoveryDays, ownerEnabled: id => policy.accountIds.includes(id) });
  if (hasTable('latex_project_lifecycle_projects') && db.prepare(`SELECT 1 FROM latex_project_lifecycle_projects
    WHERE project_id = ? AND (owner_id <> ? OR ? = 0)`).get(projectId, ownerId, Number(Boolean(enforced)))) refuse('transfer-unsupported');

  const source = verifySources(db, project, inline, objects, validateRoomSnapshot);
  const discussion = discussionUsage(db, true, projectId);
  for (const table of discussionTables) {
    if (db.prepare(`SELECT 1 FROM ${table} WHERE project_id = ? AND owner_id <> ? LIMIT 1`).get(projectId, ownerId)) refuse();
  }
  function readOwner(id) {
    const objectUsage = objects.read(id);
    if (measured && objectUsage.releaseCoverage !== 'complete') refuse('transfer-unsupported');
    const account = measured ? combineLatexQuotaUsage(inline.read(id), objectUsage) : null;
    const { retainedBytes } = db.prepare(`SELECT coalesce(sum(byte_length), 0) AS retainedBytes
      FROM latex_snapshots WHERE owner_id = ? AND payload IS NOT NULL`).get(id);
    const { draftBytes } = db.prepare(`SELECT coalesce(sum(byte_length), 0) AS draftBytes
      FROM latex_working_drafts WHERE owner_id = ?`).get(id);
    return { account, objectUsage, retainedBytes, draftBytes, totalBytes: account?.totalBytes ?? retainedBytes,
      discussion: discussionUsage(db, false, id) };
  }
  const from = readOwner(ownerId);
  const to = readOwner(recipientId);
  const objectProject = from.objectUsage.projects.find(row => row.projectId === projectId);
  if (objectProject.unrootedBytes || (objectProject.totalBytes && !opts.privateAssetAuthority?.projectEnabled(projectId))) {
    refuse('transfer-unsupported');
  }
  const { currentBytes, historyBytes, workingBytes, totalBytes } = measured
    ? from.account.projects.find(row => row.id === projectId)
    : { currentBytes: source.headBytes, historyBytes: source.retainedBytes - source.headBytes,
        workingBytes: 0, totalBytes: source.retainedBytes };
  if (source.workingDraftBytes && to.draftBytes + source.workingDraftBytes > maxWorkingDraftBytes) refuse('working-draft-limit');
  if (!enforced && to.retainedBytes + source.retainedBytes > maxStoredBytes) refuse('account-quota-limit');
  if (enforced && !allowsAccountQuotaChange(to.totalBytes, to.totalBytes + totalBytes)) refuse('account-quota-limit');
  for (const [key, limit] of Object.entries(discussionLimits)) {
    if (discussion[key] && discussion[key] + to.discussion[key] > limit) refuse('account-quota-limit');
  }

  const persisted = enforced && db.prepare(`SELECT generation, temporary_since AS since, recovery_days AS days
    FROM latex_project_lifecycle_projects WHERE owner_id = ? AND project_id = ?`).get(ownerId, projectId);
  let state = null;
  let previousState = null;
  function preview(id, before, direction) {
    const afterBytes = before.totalBytes + direction * totalBytes;
    let current, next;
    if (enforced) {
      const inventory = lifecycleInventory(before.account);
      current = lifecycle.inspect(id, inventory, { at });
      if (current.kind !== 'current') refuse();
      // Only the confirmed heads are needed for allocation. The real ledger
      // digest is always computed again after the ownership change.
      const incoming = lifecycleInventory(from.account).projects.find(row => row.id === projectId);
      const projects = direction < 0 ? inventory.projects.filter(row => row.id !== projectId) : [...inventory.projects, incoming];
      next = lifecycle.inspect(id, { ...inventory, projects, unionBytes: afterBytes }, { at });
      if (next.kind !== 'current') refuse();
      if (direction < 0) {
        previousState = current.projects.find(row => row.id === projectId).state;
        if (!['kept', 'temporary'].includes(previousState)) refuse('transfer-unsupported');
      } else state = next.projects.find(row => row.id === projectId).state;
    }
    const kept = new Set(current?.projects.filter(row => row.state === 'kept').map(row => row.id));
    const temporaryChange = next?.projects.some(row => row.state === 'temporary' && kept.has(row.id)) ?? false;
    return { beforeBytes: before.totalBytes, afterBytes, temporaryChange, beforeRetainedBytes: before.retainedBytes,
      afterRetainedBytes: before.retainedBytes + direction * source.retainedBytes, beforeDraftBytes: before.draftBytes,
      afterDraftBytes: before.draftBytes + direction * source.workingDraftBytes,
      beforeKeptBytes: current?.keptBytes ?? null, afterKeptBytes: next?.keptBytes ?? null, generation: current?.generation ?? null,
      ledgerDigest: before.account?.ledgerDigest ?? before.objectUsage.ledgerDigest, discussion: before.discussion,
      phaseDigest: current ? fingerprint([current, next].map(view => view.projects.map(row => [row.id, row.state, row.generation]))) : null };
  }
  const owner = preview(ownerId, from, -1);
  const recipient = preview(recipientId, to, 1);
  const result = { ...project, ...source, currentBytes, historyBytes, workingBytes, totalBytes, privateBytes: objectProject.totalBytes,
    discussion, metering, owner, recipient, state, previousState, persisted: persisted || null, recoveryDays: enforced ? recoveryDays : null };

  function settle(id, plan, direction) {
    const after = readOwner(id);
    if (after.totalBytes !== plan.afterBytes || after.draftBytes !== plan.afterDraftBytes ||
        after.retainedBytes !== plan.afterRetainedBytes) refuse();
    for (const key of Object.keys(discussionLimits)) {
      if (after.discussion[key] !== plan.discussion[key] + direction * discussion[key]) refuse();
    }
    if (!enforced) return;
    const inventory = lifecycleInventory(after.account);
    const sync = lifecycle.synchronize(id, inventory, { previousUnionBytes: plan.beforeBytes, at });
    if (sync.kind !== 'applied') refuse();
    const check = lifecycle.inspect(id, inventory, { at });
    if (check.kind !== 'current' || check.keptBytes !== plan.afterKeptBytes ||
        (direction > 0 && check.projects.find(row => row.id === projectId)?.state !== state)) refuse();
  }

  function move() {
    // Maintain continuous named access on both sides while membership triggers
    // revoke the grants whose scope depends on the old ownership.
    db.prepare(`INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, 'editor')
      ON CONFLICT(project_id, account_id) DO UPDATE SET role = 'editor'`).run(projectId, ownerId);
    if (db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ? AND owner_id = ?')
      .run(recipientId, projectId, ownerId).changes !== 1) refuse();
    if (db.prepare("DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ? AND role = 'editor'")
      .run(projectId, recipientId).changes !== 1) refuse();

    // Creation receipts, save-day debits and historical actors are immutable.
    db.prepare(`UPDATE latex_snapshots SET save_owner_id = coalesce(save_owner_id, owner_id), owner_id = ?
      WHERE project_id = ? AND owner_id = ?`).run(recipientId, projectId, ownerId);
    for (const table of ['latex_working_drafts', ...discussionTables]) {
      db.prepare(`UPDATE ${table} SET owner_id = ? WHERE project_id = ? AND owner_id = ?`).run(recipientId, projectId, ownerId);
    }
    if (enforced) {
      db.prepare('DELETE FROM latex_project_lifecycle_projects WHERE owner_id = ? AND project_id = ?').run(ownerId, projectId);
    }
    settle(ownerId, owner, -1);
    settle(recipientId, recipient, 1);
    if (persisted) {
      // An account change must not restart a running cleanup clock or let an
      // observation made before a round trip match the new project generation.
      const keepCycle = state === 'temporary' && previousState === 'temporary';
      const next = persisted.generation + 1;
      if (!Number.isSafeInteger(next) || db.prepare(`UPDATE latex_project_lifecycle_projects
        SET generation = max(generation, ?), temporary_since = coalesce(?, temporary_since),
          recovery_days = coalesce(?, recovery_days) WHERE owner_id = ? AND project_id = ?`)
        .run(next, keepCycle ? persisted.since : null, keepCycle ? persisted.days : null, recipientId, projectId).changes !== 1) refuse();
    }
  }
  return { result, move };
}

function checkedTransfer(db, opts, apply) {
  try {
    const { result, move } = prepareTransfer(db, opts);
    if (apply) {
      if (opts.verifyPlan?.(result)?.then) throw new TypeError('Transfer verification must be synchronous.');
      move();
    }
    return result;
  } catch (error) {
    if (error.code?.startsWith('transfer-') || ['account-quota-limit', 'working-draft-limit'].includes(error.code) ||
        !db.isTransaction || error.code === 'ERR_SQLITE_ERROR') throw error;
    throw Object.assign(new Error('Project transfer storage verification failed.', { cause: error }), { code: 'transfer-storage-unavailable' });
  }
}

export function inspectTransferStore(db, opts) {
  return checkedTransfer(db, opts, false);
}

export function transferProjectStore(db, opts) {
  return checkedTransfer(db, opts, true);
}
