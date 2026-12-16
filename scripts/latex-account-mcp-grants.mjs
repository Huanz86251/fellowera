import { createHash, randomUUID } from 'node:crypto';
import { latexMcpConnectionPath, latexMcpReadScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope, maxMcpOAuthProjects,
  maxOfferedMcpOAuthProjects, mcpConsentLifetimeMs, mcpOAuthOfflineLifetimeMs, mcpProjectNotExcluded, prepareLatexMcpAuthorization, registeredMcpRedirects,
  latexMcpProjectWriterReference, latexMcpReadActivityConnectionId, validMcpOAuthProjects } from './latex-account-mcp-authorization.mjs';
import { mcpTaskThreadsAllowAi } from './latex-cloud-reviews.mjs';
import { maxProjectHostTasks } from './latex-project-hosts.mjs';

const grantLifetimeMs = 15 * 60_000;
const approvalKey = /^[A-Za-z0-9_-]{43}$/u;
const managementKey = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const managementPageSize = 20;
const activityConnectionIdsLimit = 20;
const activityGrantCandidatesLimit = 4_096;
const activityConnectionId = (projectId, grantId) => latexMcpReadActivityConnectionId(projectId, latexMcpProjectWriterReference('oauth', grantId));

export const latexMcpConnectionGroup = clientId => createHash('sha256').update(clientId).digest('base64url');

export function latexMcpGrantPolicy({ resource, clientIds, clientRedirects, cimd = false } = {}) {
  const target = typeof resource === 'string' && URL.canParse(resource) && new URL(resource);
  const standard = target?.pathname === latexMcpConnectionPath;
  if (!target || target.protocol !== 'https:' || ![latexMcpConnectionPath, '/api/latex/mcp'].includes(target.pathname) ||
      resource !== target.origin + target.pathname ||
      typeof cimd !== 'boolean' || (cimd && !standard) ||
      !Array.isArray(clientIds) || (!clientIds.length && !cimd) || clientIds.some(id => typeof id !== 'string' || !/^[!-~]{1,512}$/u.test(id)) ||
      new Set(clientIds).size !== clientIds.length) {
    throw new TypeError('MCP grant storage requires the canonical HTTPS resource and registered client IDs.');
  }
  const clients = new Set(clientIds);
  const redirects = registeredMcpRedirects(clients, clientRedirects, standard);
  if (standard && redirects?.size !== clients.size) throw new TypeError('Each MCP connection client requires a registered callback.');
  return { resource, clients, redirects, standard, cimd, scope: standard ? latexMcpReadScope : 'review:task-list' };
}

export const latexMcpGrantSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_grants (
    approval_id TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL UNIQUE,
    approval_digest TEXT NOT NULL,
    client_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    grantor_id TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
    UNIQUE (grant_id, project_id)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_grants_project ON latex_mcp_oauth_grants(project_id);
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_grants_expiry ON latex_mcp_oauth_grants(expires_ms);
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_granted_tasks (
    grant_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    PRIMARY KEY (grant_id, task_id),
    FOREIGN KEY (grant_id, project_id) REFERENCES latex_mcp_oauth_grants(grant_id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_tasks_project ON latex_mcp_oauth_granted_tasks(project_id, task_id);
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_transfer AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN
    UPDATE latex_mcp_oauth_grants SET revoked = 1 WHERE project_id = OLD.id AND revoked = 0;
    DELETE FROM latex_mcp_oauth_granted_tasks WHERE project_id = OLD.id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_task_canceled AFTER UPDATE OF canceled_at ON latex_ai_tasks
  WHEN OLD.canceled_at IS NULL AND NEW.canceled_at IS NOT NULL BEGIN
    DELETE FROM latex_mcp_oauth_granted_tasks WHERE project_id = OLD.project_id AND task_id = OLD.task_id;
  END;
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

const digest = value => createHash('sha256').update(value).digest('hex');

function accountFor(expected, verifySession) {
  const current = verifySession();
  if (!current?.accountId) fail('sign-in-required');
  if (typeof expected !== 'string' || !approvalKey.test(expected) || expected !== current.checkpointOwner) {
    fail('review-session-changed');
  }
  return current.accountId;
}

function memberAccess(project, account) {
  return `(${project}.owner_id = ${account} OR EXISTS (
    SELECT 1 FROM latex_project_members AS pm WHERE pm.project_id = ${project}.id AND pm.account_id = ${account}
      AND pm.role IN ('editor', 'viewer')
  ))`;
}

function validModeOptions(projectIds, { allProjects, allowProposals, allowEvidence, allowWorkingDraft, allowEvidenceProposals, allowComments,
  allowHistory, allowProjectCreate, allowProjectWrite, allowReviewReplies, allowCreateComment }) {
  return typeof allProjects === 'boolean' && (allowProposals === undefined || typeof allowProposals === 'boolean') &&
    (allowEvidence === undefined || typeof allowEvidence === 'boolean') &&
    (allowEvidenceProposals === undefined || typeof allowEvidenceProposals === 'boolean') &&
    (allowComments === undefined || typeof allowComments === 'boolean') &&
    (allowReviewReplies === undefined || typeof allowReviewReplies === 'boolean') &&
    (allowCreateComment === undefined || typeof allowCreateComment === 'boolean') &&
    (allowHistory === undefined || (typeof allowHistory === 'boolean' && (!allowHistory || !allProjects))) &&
    (allowProjectCreate === undefined || (typeof allowProjectCreate === 'boolean' && (!allowProjectCreate || allProjects))) &&
    (allowProjectWrite === undefined || typeof allowProjectWrite === 'boolean') &&
    (allowWorkingDraft === undefined || (typeof allowWorkingDraft === 'boolean' && (!allowWorkingDraft || !allProjects))) &&
    validMcpOAuthProjects(projectIds, allProjects ? 0 : 1, allProjects ? 0 : maxMcpOAuthProjects);
}

// An issuer supplies a verified pending request and a session resolver. A grant ID is a record reference.
export function prepareLatexMcpGrants(db, { transaction, withoutWriterWait, ownerAccess, now, authRates, rateNow, maxOfferedTasks, listFileChoices },
  { resource, clients, redirects, standard, cimd, scope }) {
  const clientColumns = standard ? ', g.client_metadata_name, g.client_auth_method' : '';
  const clientInsert = standard ? ', client_metadata_name, client_auth_method' : '';
  const clientValues = standard ? ', ?, ?' : '';
  const legacy = {
    existing: db.prepare('SELECT grant_id, approval_digest FROM latex_mcp_oauth_grants WHERE approval_id = ?'),
    insert: db.prepare(`INSERT INTO latex_mcp_oauth_grants
      (approval_id, grant_id, approval_digest, client_id, resource, project_id, grantor_id, expires_ms${clientInsert})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?${clientValues})`),
    addTask: db.prepare(`INSERT INTO latex_mcp_oauth_granted_tasks (grant_id, project_id, task_id)
      SELECT ?, project_id, task_id FROM latex_ai_tasks AS t
      WHERE project_id = ? AND task_id = ? AND canceled_at IS NULL AND ${mcpTaskThreadsAllowAi('t')}`),
    active: db.prepare(`SELECT g.grant_id, g.project_id, g.grantor_id, g.expires_ms${clientColumns} FROM latex_mcp_oauth_grants AS g
      JOIN latex_projects AS p ON p.id = g.project_id AND p.owner_id = g.grantor_id
      WHERE g.grant_id = ? AND g.client_id = ? AND g.resource = ? AND g.revoked = 0 AND g.expires_ms > ?`),
    tasks: db.prepare(`SELECT t.task_id FROM latex_mcp_oauth_granted_tasks AS s JOIN latex_ai_tasks AS t
      ON (t.project_id, t.task_id) = (s.project_id, s.task_id)
      WHERE s.grant_id = ? AND t.canceled_at IS NULL AND ${mcpTaskThreadsAllowAi('t')} ORDER BY t.task_id`),
    list: db.prepare(`SELECT g.grant_id, g.client_id, g.project_id, g.expires_ms${clientColumns} FROM latex_mcp_oauth_grants AS g
      WHERE g.resource = ? AND g.project_id = ? AND g.grantor_id = ? AND g.revoked = 0 AND g.expires_ms > ? AND g.grant_id > ?
      ORDER BY g.grant_id LIMIT ?`),
    revoke: db.prepare(`UPDATE latex_mcp_oauth_grants SET revoked = 1 WHERE resource = ? AND grant_id = ? AND grantor_id = ?`),
    retire: db.prepare('UPDATE latex_mcp_oauth_grants SET revoked = 1 WHERE grant_id = ?'),
    forget: db.prepare('DELETE FROM latex_mcp_oauth_granted_tasks WHERE grant_id = ?'),
    purge: db.prepare('DELETE FROM latex_mcp_oauth_grants WHERE expires_ms <= ?'),
  };
  const sources = standard && {
    add: db.prepare('INSERT INTO latex_mcp_oauth_granted_files (grant_id, project_id, path, source_identity) VALUES (?, ?, ?, ?)'),
    list: db.prepare('SELECT path, source_identity AS identity FROM latex_mcp_oauth_granted_files WHERE grant_id = ? ORDER BY path'),
    forget: db.prepare('DELETE FROM latex_mcp_oauth_granted_files WHERE grant_id = ?'),
  };
  const activeProjectSelection = `(g.all_projects = 1 OR EXISTS (
    SELECT 1 FROM latex_mcp_oauth_granted_projects AS chosen JOIN latex_projects AS p ON p.id = chosen.project_id
    WHERE chosen.grant_id = g.grant_id AND ${memberAccess('p', 'g.grantor_id')} AND ${mcpProjectNotExcluded('g.grant_id', 'p.id')}
  ))`;
  const projectEvidencePermission = `EXISTS (SELECT 1 FROM latex_mcp_oauth_project_evidence_permissions AS e
    WHERE e.grant_id = g.grant_id) AS allow_evidence`;
  const projectWorkingDraftPermission = `EXISTS (SELECT 1 FROM latex_mcp_oauth_project_working_draft_permissions AS w
    WHERE w.grant_id = g.grant_id) AS allow_working_draft`;
  const projectEvidenceProposalEpoch = `(SELECT e.epoch FROM latex_mcp_oauth_project_evidence_proposal_permissions AS e
    WHERE e.grant_id = g.grant_id) AS evidence_proposal_epoch`;
  const projectCommentsEpoch = `(SELECT c.epoch FROM latex_mcp_oauth_project_comment_permissions AS c
    WHERE c.grant_id = g.grant_id) AS comments_epoch`;
  const projectReplyEpoch = `(SELECT r.epoch FROM latex_mcp_oauth_project_reply_permissions AS r
    WHERE r.grant_id = g.grant_id) AS reply_epoch`;
  const projectCommentCreateEpoch = `(SELECT c.epoch FROM latex_mcp_oauth_project_comment_create_permissions AS c
    WHERE c.grant_id = g.grant_id) AS comment_create_epoch`;
  const projectHistoryEpoch = `(SELECT h.epoch FROM latex_mcp_oauth_project_history_permissions AS h
    WHERE h.grant_id = g.grant_id) AS history_epoch`;
  const projectMutationEpoch = permission => `(SELECT m.epoch FROM latex_mcp_oauth_project_mutation_permissions AS m
    WHERE m.grant_id = g.grant_id AND m.scope = '${permission}')`;
  const projectMutationEpochs = `${projectMutationEpoch(latexMcpProjectCreateScope)} AS project_create_epoch,
    ${projectMutationEpoch(latexMcpProjectWriteScope)} AS project_write_epoch`;
  const activeProjectGrant = 'g.resource = ? AND g.revoked = 0 AND g.expires_ms > ?';
  const projectActivity = `(SELECT verified_ms FROM latex_mcp_oauth_project_verifications WHERE grant_id = g.grant_id) AS verified_ms,
    (SELECT used_ms FROM latex_mcp_oauth_project_usage WHERE grant_id = g.grant_id) AS used_ms`;
  const projectGrantFields = 'g.grant_id, g.client_id, g.grantor_id, g.expires_ms, g.all_projects, g.allow_proposals, ' +
    `${projectEvidencePermission}, ${projectWorkingDraftPermission}, ${projectEvidenceProposalEpoch}, ${projectCommentsEpoch}, ${projectHistoryEpoch},
    ${projectMutationEpochs}, ${projectReplyEpoch}, ${projectCommentCreateEpoch}, g.client_metadata_name, g.client_auth_method, 1 AS project_scope`;
  const requestedProjectSelected = `(g.all_projects = 1 OR EXISTS (
    SELECT 1 FROM latex_mcp_oauth_granted_projects AS chosen
    WHERE chosen.grant_id = g.grant_id AND chosen.project_id = $project
  ))`;
  const requestedProjectIncluded = mcpProjectNotExcluded('g.grant_id', '$project');
  const projects = standard ? {
    access: db.prepare(`SELECT (p.owner_id = $actor OR pm.role = 'editor') AS editable FROM latex_projects AS p
      LEFT JOIN latex_project_members AS pm ON pm.project_id = p.id AND pm.account_id = $actor
      WHERE p.id = $project AND (p.owner_id = $actor OR pm.role IN ('editor', 'viewer'))`),
    selected: db.prepare(`SELECT p.id AS project_id FROM latex_mcp_oauth_granted_projects AS chosen JOIN latex_projects AS p ON p.id = chosen.project_id
      WHERE chosen.grant_id = $grant AND ${memberAccess('p', '$actor')} AND ${mcpProjectNotExcluded('$grant', 'p.id')} ORDER BY p.id`),
    excluded: db.prepare('SELECT 1 FROM latex_mcp_oauth_project_exclusions WHERE grant_id = ? AND project_id = ?'),
    exclude: db.prepare(`INSERT INTO latex_mcp_oauth_project_exclusions (grant_id, project_id)
      VALUES (?, ?) ON CONFLICT (grant_id, project_id) DO NOTHING`),
    restore: db.prepare('DELETE FROM latex_mcp_oauth_project_exclusions WHERE grant_id = ? AND project_id = ?'),
    existing: db.prepare('SELECT grant_id, approval_digest FROM latex_mcp_oauth_project_grants WHERE approval_id = ?'),
    insert: db.prepare(`INSERT INTO latex_mcp_oauth_project_grants
      (approval_id, grant_id, approval_digest, client_id, resource, grantor_id, expires_ms, all_projects, allow_proposals, client_metadata_name, client_auth_method)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    active: db.prepare(`SELECT ${projectGrantFields} FROM latex_mcp_oauth_project_grants AS g
      WHERE g.grant_id = ? AND g.client_id = ? AND ${activeProjectGrant} AND ${activeProjectSelection}`),
    owned: db.prepare(`SELECT ${projectGrantFields} FROM latex_mcp_oauth_project_grants AS g
      WHERE g.grant_id = ? AND g.grantor_id = ? AND ${activeProjectGrant} AND ${activeProjectSelection}`),
    cleanup: db.prepare(`SELECT g.grant_id, g.client_id, g.client_metadata_name, 1 AS project_scope, ${projectActivity}
      FROM json_each(?) AS requested JOIN latex_mcp_oauth_project_grants AS g ON g.grant_id = requested.value
      WHERE g.grantor_id = ? AND ${activeProjectGrant} AND ${activeProjectSelection}`),
    projectApps: db.prepare(`SELECT g.grant_id, g.client_id, g.client_metadata_name, g.allow_proposals,
        ${projectCommentsEpoch}, ${projectReplyEpoch}, ${projectCommentCreateEpoch},
        ${projectMutationEpoch(latexMcpProjectWriteScope)} AS project_write_epoch
      FROM latex_mcp_oauth_project_grants AS g
      WHERE g.grantor_id = $account AND g.resource = $resource AND g.expires_ms > $time AND g.revoked = 0
        AND ${requestedProjectSelected} AND ${requestedProjectIncluded}
      ORDER BY g.grant_id`),
    activityCandidates: db.prepare(`SELECT g.grant_id, g.client_id, g.client_metadata_name,
      NOT (${requestedProjectIncluded}) AS project_excluded,
      (SELECT verified_ms FROM latex_mcp_oauth_project_verifications WHERE grant_id = g.grant_id) AS verified_ms
      FROM latex_mcp_oauth_project_grants AS g
      WHERE g.resource = $resource AND g.grantor_id = $owner AND g.expires_ms > $time AND g.revoked = 0
        AND ${requestedProjectSelected} AND (${requestedProjectIncluded} OR ($showExcluded AND g.all_projects = 1))
      ORDER BY g.grant_id LIMIT ${activityGrantCandidatesLimit + 1}`),
    savedChangeConnection: db.prepare(`SELECT g.client_id, g.client_metadata_name, h.epoch AS history_epoch
      FROM latex_mcp_oauth_project_grants AS g
      JOIN latex_mcp_oauth_granted_projects AS chosen ON chosen.grant_id = g.grant_id
      JOIN latex_projects AS p ON p.id = chosen.project_id AND p.owner_id = g.grantor_id
      JOIN latex_mcp_oauth_project_history_permissions AS h ON h.grant_id = g.grant_id
      WHERE g.grant_id = ? AND g.grantor_id = ? AND p.id = ? AND ${activeProjectGrant} AND g.all_projects = 0
        AND ${mcpProjectNotExcluded('g.grant_id', 'p.id')}`),
    update: db.prepare('UPDATE latex_mcp_oauth_project_grants SET all_projects = ?, allow_proposals = ? WHERE grant_id = ?'),
    add: db.prepare('INSERT INTO latex_mcp_oauth_granted_projects (grant_id, project_id) VALUES (?, ?)'),
    forget: db.prepare('DELETE FROM latex_mcp_oauth_granted_projects WHERE grant_id = ?'),
    allowEvidence: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_evidence_permissions (grant_id) VALUES (?)'),
    withdrawEvidence: db.prepare('DELETE FROM latex_mcp_oauth_project_evidence_permissions WHERE grant_id = ?'),
    allowWorkingDraft: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_working_draft_permissions (grant_id) VALUES (?)'),
    withdrawWorkingDraft: db.prepare('DELETE FROM latex_mcp_oauth_project_working_draft_permissions WHERE grant_id = ?'),
    allowEvidenceProposals: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_evidence_proposal_permissions (grant_id, epoch) VALUES (?, ?)'),
    withdrawEvidenceProposals: db.prepare('DELETE FROM latex_mcp_oauth_project_evidence_proposal_permissions WHERE grant_id = ?'),
    allowComments: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_comment_permissions (grant_id, epoch) VALUES (?, ?)'),
    withdrawComments: db.prepare('DELETE FROM latex_mcp_oauth_project_comment_permissions WHERE grant_id = ?'),
    allowReplies: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_reply_permissions (grant_id, epoch) VALUES (?, ?)'),
    withdrawReplies: db.prepare('DELETE FROM latex_mcp_oauth_project_reply_permissions WHERE grant_id = ?'),
    allowCommentCreation: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_comment_create_permissions (grant_id, epoch) VALUES (?, ?)'),
    withdrawCommentCreation: db.prepare('DELETE FROM latex_mcp_oauth_project_comment_create_permissions WHERE grant_id = ?'),
    allowHistory: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_history_permissions (grant_id, epoch) VALUES (?, ?)'),
    withdrawHistory: db.prepare('DELETE FROM latex_mcp_oauth_project_history_permissions WHERE grant_id = ?'),
    allowMutation: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_project_mutation_permissions (grant_id, scope, epoch) VALUES (?, ?, ?)'),
    withdrawMutation: db.prepare('DELETE FROM latex_mcp_oauth_project_mutation_permissions WHERE grant_id = ? AND scope = ?'),
    revoke: db.prepare('UPDATE latex_mcp_oauth_project_grants SET revoked = 1 WHERE resource = ? AND grant_id = ? AND grantor_id = ?'),
    retire: db.prepare('UPDATE latex_mcp_oauth_project_grants SET revoked = 1 WHERE grant_id = ?'),
    renew: db.prepare(`UPDATE latex_mcp_oauth_project_grants SET expires_ms = max(expires_ms, ?)
      WHERE grant_id = ? AND revoked = 0 AND expires_ms > ? RETURNING expires_ms`),
    purge: db.prepare('DELETE FROM latex_mcp_oauth_project_grants WHERE expires_ms <= ?'),
  } : null;
  const matchingClient = standard ? `AND ($client IS NULL OR (g.client_id = $client AND
    (g.client_auth_method IS $authMethod OR instr(' ' || $authMethod || ' ', ' ' || g.client_auth_method || ' ') > 0)))` : '';
  const managementProjects = standard ? `
    UNION ALL
    SELECT g.grant_id, g.client_id, NULL AS project_id, g.grantor_id, g.expires_ms, g.all_projects, g.allow_proposals,
      ${projectEvidencePermission}, ${projectWorkingDraftPermission}, ${projectEvidenceProposalEpoch}, ${projectCommentsEpoch},
      ${projectHistoryEpoch}, ${projectMutationEpochs}, ${projectReplyEpoch}, ${projectCommentCreateEpoch}${clientColumns}, 1 AS project_scope,
      ${projectActivity},
      (SELECT r.redirect_uri FROM latex_mcp_oauth_project_refresh AS r
        WHERE r.grant_id = g.grant_id AND r.client_id = g.client_id AND r.resource = g.resource AND r.used = 0) AS refresh_redirect,
      (g.all_projects = 1 AND NOT (${requestedProjectIncluded})) AS project_excluded
    FROM latex_mcp_oauth_project_grants AS g
    WHERE g.resource = $resource AND g.grantor_id = $owner AND g.expires_ms > $time AND g.grant_id > $after
      AND g.revoked = 0 AND ${activeProjectSelection} ${matchingClient}
      AND ($project IS NULL OR ${requestedProjectSelected})
      AND (${requestedProjectIncluded} OR ($showExcluded AND g.all_projects = 1))` : '';
  const accountGrants = db.prepare(`
    SELECT g.grant_id, g.client_id, g.project_id, g.grantor_id, g.expires_ms, 0 AS all_projects, 0 AS allow_proposals,
      0 AS allow_evidence, 0 AS allow_working_draft, NULL AS evidence_proposal_epoch, NULL AS comments_epoch,
      NULL AS history_epoch, NULL AS project_create_epoch, NULL AS project_write_epoch, NULL AS reply_epoch,
      NULL AS comment_create_epoch${clientColumns}, 0 AS project_scope,
      NULL AS verified_ms, NULL AS used_ms, NULL AS refresh_redirect, 0 AS project_excluded
    FROM latex_mcp_oauth_grants AS g JOIN latex_projects AS p ON p.id = g.project_id AND p.owner_id = g.grantor_id
    WHERE g.resource = $resource AND g.grantor_id = $owner AND g.expires_ms > $time AND g.grant_id > $after AND g.revoked = 0 ${matchingClient}
      AND ($project IS NULL OR g.project_id = $project)
    ${managementProjects}
    ORDER BY grant_id LIMIT $limit`);

  function projectAccess(accountId, projectId, requireEditing = false) {
    const project = projects.access.get({ $project: projectId, $actor: accountId });
    if (!project || (requireEditing && !project.editable)) fail('access-denied');
  }

  function receipt(row) {
    const expiresAt = new Date(row.expires_ms).toISOString();
    if (row.project_scope) {
      const selected = row.all_projects ? []
        : projects.selected.all({ $grant: row.grant_id, $actor: row.grantor_id });
      return { grantId: row.grant_id, accountId: row.grantor_id, projectIds: selected.map(({ project_id }) => project_id), expiresAt, scope,
        ...(row.all_projects && { allProjects: true }), ...(row.allow_proposals && { allowProposals: true }),
        ...(row.allow_evidence && { allowEvidence: true }),
        ...(!row.all_projects && row.allow_working_draft && { allowWorkingDraft: true }),
        ...(row.evidence_proposal_epoch && { allowEvidenceProposals: true }),
        ...(row.comments_epoch && { allowComments: true }),
        ...(row.reply_epoch && { allowReviewReplies: true }),
        ...(row.comment_create_epoch && { allowCreateComment: true }),
        ...(!row.all_projects && row.history_epoch && { allowHistory: true }),
        ...(row.all_projects && row.project_create_epoch && { allowProjectCreate: true }),
        ...(row.project_write_epoch && { allowProjectWrite: true }),
        ...(row.client_metadata_name && { clientMetadataName: row.client_metadata_name }) };
    }
    const sourceFiles = sources ? sources.list.all(row.grant_id).map(({ path, identity }) => ({ path, identity })) : [];
    return { grantId: row.grant_id, projectId: row.project_id, taskIds: legacy.tasks.all(row.grant_id).map(t => t.task_id),
      ...(sourceFiles.length > 0 && { sourceFiles }), expiresAt, scope };
  }

  const displayReceipt = row => ({ ...receipt(row), clientId: row.client_id,
    ...(row.client_metadata_name && { clientMetadataName: row.client_metadata_name }),
    ...(row.project_excluded && { projectExcluded: true }),
    ...(cleanupEligible(row) && { cleanupEligible: true }),
    ...(row.project_scope && typeof row.refresh_redirect === 'string' && grantClientAllowed(row.client_id, row.client_metadata_name) &&
      (redirects.get(row.client_id)?.has(row.refresh_redirect) ?? cimd) && { renewable: true }),
    ...(Number.isSafeInteger(row.verified_ms) && grantClientAllowed(row.client_id, row.client_metadata_name) &&
      { lastVerifiedAt: new Date(row.verified_ms).toISOString() }),
    ...(Number.isSafeInteger(row.used_ms) && grantClientAllowed(row.client_id, row.client_metadata_name) &&
      { lastUsedAt: new Date(row.used_ms).toISOString() }) });

  function managementPage(rows) {
    const grants = rows.slice(0, managementPageSize).map(displayReceipt);
    return { grants, next: rows.length > managementPageSize ? grants.at(-1).grantId : null };
  }

  function grantClientAllowed(clientId, metadataName) {
    return metadataName ? cimd && !clients.has(clientId) : clients.has(clientId);
  }

  function cleanupEligible(row) {
    return row.project_scope === 1 && row.used_ms === null && row.verified_ms === null &&
      grantClientAllowed(row.client_id, row.client_metadata_name);
  }

  function grantRow(clientId, grantId, time) {
    if (typeof grantId !== 'string' || (!clients.has(clientId) && !cimd)) return null;
    const row = legacy.active.get(grantId, clientId, resource, time) ?? projects?.active.get(grantId, clientId, resource, time);
    if (!row || !grantClientAllowed(clientId, row.client_metadata_name)) return null;
    return row;
  }

  function read(clientId, grantId, time) {
    const row = grantRow(clientId, grantId, time);
    return row ? receipt(row) : null;
  }

  function readClientMetadata(clientId, grantId, time) {
    if (!cimd || clients.has(clientId)) return null;
    const row = grantRow(clientId, grantId, time);
    return row?.client_metadata_name ? { authMethod: row.client_auth_method } : null;
  }

  function renewProjects(allowed, time) {
    const row = projects.renew.get(time + mcpOAuthOfflineLifetimeMs, allowed.grantId, time);
    if (!row) fail('mcp-invalid-grant');
    return { ...allowed, expiresAt: new Date(row.expires_ms).toISOString() };
  }

  function retire(grantId) {
    legacy.retire.run(grantId);
    if (projects?.retire.run(grantId).changes) projects.forget.run(grantId);
  }

  function revokeGrant(records, grantId, accountId) {
    if (!records?.revoke.run(resource, grantId, accountId).changes) return false;
    records.forget.run(grantId);
    if (records === legacy && sources) sources.forget.run(grantId);
    return true;
  }

  function replacementOffers(accountId, clientId, authMethod, time) {
    return accountGrants.all({ $resource: resource, $owner: accountId, $time: time, $after: '', $project: null, $limit: maxOfferedMcpOAuthProjects,
      $client: clientId, $authMethod: authMethod, $showExcluded: 0 }).filter(row => grantClientAllowed(clientId, row.client_metadata_name))
      .map(displayReceipt).filter(grant => grant.allProjects || grant.projectIds?.length || grant.taskIds?.length || grant.sourceFiles?.length);
  }

  function replacementTarget(accountId, clientId, authMethod, time, grantId) {
    if (!standard || typeof grantId !== 'string' || !managementKey.test(grantId)) return null;
    const row = grantRow(clientId, grantId, time);
    if (!row || row.grantor_id !== accountId ||
        !(row.client_auth_method === authMethod || authMethod?.split(' ').includes(row.client_auth_method)) ||
        (!row.project_scope && !legacy.tasks.get(grantId) && !sources.list.get(grantId))) return null;
    return row;
  }

  function completeReplacement(record, selection, time) {
    const previous = replacementTarget(record.account_id, record.client_id, record.client_auth_method, time, record.replaces_grant_id);
    if (!previous) fail('mcp-invalid-grant');
    const clientMetadata = record.client_metadata_name && { name: record.client_metadata_name, authMethod: record.client_auth_method };
    let grant;
    try {
      grant = approve({ ...selection, requestId: record.digest, requestExpiresAt: record.request_expires_ms,
        checkpointOwner: record.session_hash, clientId: record.client_id }, () => previous.grantor_id, Boolean(record.offline_access), clientMetadata);
    } catch (error) {
      if (['access-denied', 'mcp-grant-input', 'mcp-grant-expired', 'mcp-grant-unavailable'].includes(error.code)) fail('mcp-invalid-grant');
      throw error;
    }
    // An explicit replacement continues this app's existing limits. Independent approvals stay separate.
    if (previous.project_scope) db.prepare(`INSERT INTO latex_mcp_oauth_project_limits (grant_id, project_id, owner_mode, member_mode)
      SELECT ?, project_id, owner_mode, member_mode FROM latex_mcp_oauth_project_limits WHERE grant_id = ?`)
      .run(grant.grantId, previous.grant_id);
    if (!revokeGrant(previous.project_scope ? projects : legacy, previous.grant_id, previous.grantor_id)) fail('mcp-invalid-grant');
    return grant;
  }

  function approve({ requestId, requestExpiresAt, checkpointOwner, clientId, projectId, projectIds, taskIds, sourceFiles = [],
    allProjects = false, allowProposals = false, allowEvidence = false, allowWorkingDraft = false, allowEvidenceProposals = false,
    allowComments = false, allowHistory = false, allowProjectCreate = false, allowProjectWrite = false, allowReviewReplies = false,
    allowCreateComment = false }, resolveAccount, offlineAccess = false, clientMetadata = null) {
    const registered = clientMetadata ? cimd && !clients.has(clientId) : clients.has(clientId);
    const projectMode = projectIds !== undefined;
    const invalidGranular = () => allProjects || allowProposals || allowEvidence !== false || allowWorkingDraft !== false ||
      allowEvidenceProposals !== false || allowComments !== false || allowHistory !== false ||
      allowProjectCreate !== false || allowProjectWrite !== false || allowReviewReplies !== false || allowCreateComment !== false ||
      typeof projectId !== 'string' || !projectId ||
      !Array.isArray(taskIds) || !Array.isArray(sourceFiles) || (!taskIds.length && !sourceFiles.length) ||
      (!standard && sourceFiles.length > 0) || taskIds.length > maxProjectHostTasks ||
      !taskIds.every(id => Number.isSafeInteger(id) && id > 0) || new Set(taskIds).size !== taskIds.length ||
      sourceFiles.some(file => typeof file?.path !== 'string' || typeof file?.identity !== 'string') ||
      new Set(sourceFiles.map(file => file.path)).size !== sourceFiles.length;
    if (!registered || typeof requestId !== 'string' || !approvalKey.test(requestId) || !Number.isSafeInteger(requestExpiresAt) ||
        (projectMode ? !standard || !validModeOptions(projectIds, { allProjects, allowProposals, allowEvidence, allowWorkingDraft,
          allowEvidenceProposals, allowComments, allowHistory, allowProjectCreate, allowProjectWrite, allowReviewReplies, allowCreateComment })
          : invalidGranular())) fail('mcp-grant-input');

    const selectedProjects = projectMode ? [...projectIds].sort() : [];
    const ids = projectMode ? [] : [...taskIds].sort((a, b) => a - b);
    const time = now();
    const accountId = resolveAccount(checkpointOwner);
    if (projectMode) {
      for (const id of selectedProjects) {
        if (allowHistory) ownerAccess(accountId, id);
        else projectAccess(accountId, id, allowWorkingDraft);
      }
    } else ownerAccess(accountId, projectId);
    if (requestExpiresAt <= time || requestExpiresAt > time + mcpConsentLifetimeMs(standard)) fail('mcp-grant-expired');

    const approvalId = digest(requestId);
    const selection = projectMode ? { projectIds: selectedProjects, allProjects, allowProposals,
      ...(allowEvidence && { allowEvidence }), ...(allowWorkingDraft && { allowWorkingDraft }),
      ...(allowEvidenceProposals && { allowEvidenceProposals }), ...(allowComments && { allowComments }), ...(allowHistory && { allowHistory }),
      ...(allowProjectCreate && { allowProjectCreate }), ...(allowProjectWrite && { allowProjectWrite }),
      ...(allowReviewReplies && { allowReviewReplies }), ...(allowCreateComment && { allowCreateComment }) } : projectId;
    const details = [resource, clientId, selection, ids, accountId, checkpointOwner, requestExpiresAt];
    if (standard) details.push(offlineAccess);
    if (clientMetadata) details.push(clientMetadata);
    if (sourceFiles.length) details.push(sourceFiles.map(({ path, identity }) => [path, identity]).sort());
    const fingerprint = digest(JSON.stringify(details));
    const previous = legacy.existing.get(approvalId) ?? projects?.existing.get(approvalId);
    if (previous) {
      if (previous.approval_digest !== fingerprint) fail('operation-conflict');
      const active = read(clientId, previous.grant_id, time);
      if (!active) fail('mcp-grant-unavailable');
      return active;
    }
    if (sourceFiles.length) {
      const available = new Map(listFileChoices(projectId).map(({ path, identity }) => [path, identity]));
      if (sourceFiles.some(({ path, identity }) => available.get(path) !== identity)) fail('mcp-grant-file-unavailable');
    }
    legacy.purge.run(time);
    projects?.purge.run(time);
    const grantId = randomUUID();
    const base = [approvalId, grantId, fingerprint, clientId, resource];
    const expires = time + (offlineAccess ? mcpOAuthOfflineLifetimeMs : grantLifetimeMs);
    const metadata = standard ? [clientMetadata?.name ?? null, clientMetadata?.authMethod ?? null] : [];
    if (projectMode) {
      projects.insert.run(...base, accountId, expires, Number(allProjects), Number(allowProposals), ...metadata);
      for (const id of selectedProjects) projects.add.run(grantId, id);
      if (allowEvidence) projects.allowEvidence.run(grantId);
      if (allowWorkingDraft) projects.allowWorkingDraft.run(grantId);
      if (allowEvidenceProposals) projects.allowEvidenceProposals.run(grantId, randomUUID());
      if (allowComments) projects.allowComments.run(grantId, randomUUID());
      if (allowReviewReplies) projects.allowReplies.run(grantId, randomUUID());
      if (allowCreateComment) projects.allowCommentCreation.run(grantId, randomUUID());
      if (allowHistory) projects.allowHistory.run(grantId, randomUUID());
      if (allowProjectCreate) projects.allowMutation.run(grantId, latexMcpProjectCreateScope, randomUUID());
      if (allowProjectWrite) projects.allowMutation.run(grantId, latexMcpProjectWriteScope, randomUUID());
    } else {
      legacy.insert.run(...base, projectId, accountId, expires, ...metadata);
      for (const id of ids) {
        if (!legacy.addTask.run(grantId, projectId, id).changes) fail('mcp-grant-task-unavailable');
      }
      for (const { path, identity } of sourceFiles) sources.add.run(grantId, projectId, path, identity);
    }
    return read(clientId, grantId, time);
  }

  const approveFromBrowser = (input, verifySession, offlineAccess, clientMetadata) =>
    approve(input, expected => accountFor(expected, verifySession), offlineAccess, clientMetadata);

  return {
    ...(redirects && { authorization: prepareLatexMcpAuthorization(db, { transaction, withoutWriterWait, ownerAccess, projectAccess, now, authRates, rateNow, approve: approveFromBrowser,
      read, readClientMetadata, retire, renewProjects, replacementOffers, canReplace: replacementTarget, completeReplacement,
      resource, redirects, standard, cimd, scope, listFileChoices,
      maxOfferedTasks: standard ? maxOfferedTasks : maxProjectHostTasks }) }),
    approve(input, verifySession) {
      if (input.projectIds !== undefined) fail('mcp-grant-input');
      return transaction('BEGIN IMMEDIATE', () => approveFromBrowser(input, verifySession));
    },
    read(clientId, grantId) {
      return transaction('BEGIN', () => read(clientId, grantId, now()));
    },
    ...(projects && {
      projectAppsFor(accountId, projectId, time) {
        if (!db.isTransaction) throw new TypeError('Project approvals require the current membership transaction.');
        const rows = projects.projectApps.all({ $account: accountId, $project: projectId, $resource: resource, $time: time });
        return rows.filter(row => grantClientAllowed(row.client_id, row.client_metadata_name)).map(row => ({
          grantId: row.grant_id, clientId: row.client_id, clientMetadataName: row.client_metadata_name,
          canEditFiles: Boolean(row.project_write_epoch), canSubmitProposal: Boolean(row.allow_proposals),
          canCreateComment: Boolean(row.comment_create_epoch), canReplyToComment: Boolean(row.comment_create_epoch && row.comments_epoch),
          canReplyToReview: Boolean(row.reply_epoch),
        }));
      },
    }),
    allowsSelectedCompileConnection(projectId, grantId, accountId) {
      if (!db.isTransaction) throw new TypeError('Compile eligibility requires the current authorization transaction.');
      if (!projects || typeof grantId !== 'string' || !managementKey.test(grantId) ||
          !validMcpOAuthProjects([projectId], 1, 1) || typeof accountId !== 'string') return false;
      const authority = projects.owned.get(grantId, accountId, resource, now());
      return Boolean(authority && !authority.all_projects && grantClientAllowed(authority.client_id, authority.client_metadata_name) &&
        projects.selected.all({ $grant: grantId, $actor: accountId }).some(({ project_id }) => project_id === projectId));
    },
    readEligibleSavedChangeConnection(selection) {
      if (!db.isTransaction) throw new TypeError('Saved change eligibility requires the current authorization transaction.');
      const { projectId, grantId, ownerId, time } = selection ?? {};
      // Standard project OAuth grants include saved source access. The history epoch binds the separate owner approval.
      if (!projects || scope !== latexMcpReadScope || typeof grantId !== 'string' || !managementKey.test(grantId) ||
          !validMcpOAuthProjects([projectId], 1, 1) || typeof ownerId !== 'string' || !ownerId ||
          !Number.isSafeInteger(time) || time < 0) return null;
      const row = projects.savedChangeConnection.get(grantId, ownerId, projectId, resource, time);
      if (!row?.history_epoch || !grantClientAllowed(row.client_id, row.client_metadata_name)) return null;
      return { clientId: row.client_id, historyEpoch: row.history_epoch };
    },
    list(projectId, checkpointOwner, verifySession, after = '') {
      if (typeof after !== 'string' || (after && !managementKey.test(after))) fail('mcp-grant-input');
      return transaction('BEGIN', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        ownerAccess(accountId, projectId);
        return managementPage(legacy.list.all(resource, projectId, accountId, now(), after, managementPageSize + 1));
      });
    },
    listOwned(checkpointOwner, verifySession, after = '', projectId = null, { showExcluded = false } = {}) {
      if (typeof after !== 'string' || (after && !managementKey.test(after)) ||
          (projectId !== null && !validMcpOAuthProjects([projectId], 1, 1))) fail('mcp-grant-input');
      return transaction('BEGIN', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        if (projectId !== null) {
          if (projects) projectAccess(accountId, projectId);
          else ownerAccess(accountId, projectId);
        }
        return managementPage(accountGrants.all({ $resource: resource, $owner: accountId, $time: now(), $after: after, $project: projectId,
          $limit: managementPageSize + 1, ...(standard && { $client: null, $authMethod: null, $showExcluded: Number(showExcluded) }) }));
      });
    },
    ownedActivityConnections(checkpointOwner, verifySession, projectId, connectionIds, { showExcluded = false } = {}) {
      if (!validMcpOAuthProjects([projectId], 1, 1) || !Array.isArray(connectionIds) || connectionIds.length > activityConnectionIdsLimit ||
          connectionIds.some(id => typeof id !== 'string' || !approvalKey.test(id)) || typeof showExcluded !== 'boolean') fail('mcp-grant-input');
      return transaction('BEGIN', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        const matches = new Map();
        if (!projects || !connectionIds.length || !projects.access.get({ $project: projectId, $actor: accountId })) return matches;
        const time = now();
        const candidates = projects.activityCandidates.all({ $resource: resource, $owner: accountId, $time: time,
          $project: projectId, $showExcluded: Number(showExcluded) });
        if (candidates.length > activityGrantCandidatesLimit) return matches;
        const requested = new Set(connectionIds);
        const ambiguous = new Set();
        for (const candidate of candidates) {
          if (!grantClientAllowed(candidate.client_id, candidate.client_metadata_name)) continue;
          const id = activityConnectionId(projectId, candidate.grant_id);
          if (!requested.has(id) || ambiguous.has(id)) continue;
          if (matches.has(id)) {
            matches.delete(id);
            ambiguous.add(id);
            continue;
          }
          const row = projects.owned.get(candidate.grant_id, accountId, resource, time);
          if (row) matches.set(id, displayReceipt({ ...row, ...candidate }));
        }
        return matches;
      });
    },
    setProjectExcluded(grantId, projectId, checkpointOwner, verifySession, excluded, activityConnection = null) {
      if (!projects || typeof grantId !== 'string' || !managementKey.test(grantId) ||
          !validMcpOAuthProjects([projectId], 1, 1) || typeof excluded !== 'boolean' ||
          (activityConnection !== null && (typeof activityConnection !== 'string' || !approvalKey.test(activityConnection)))) fail('mcp-grant-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        const grant = projects.owned.get(grantId, accountId, resource, now());
        if (!grant?.all_projects || !grantClientAllowed(grant.client_id, grant.client_metadata_name) ||
            !projects.access.get({ $project: projectId, $actor: accountId }) ||
            (activityConnection !== null && activityConnectionId(projectId, grantId) !== activityConnection)) return false;
        if (excluded) projects.exclude.run(grantId, projectId);
        else projects.restore.run(grantId, projectId);
        return true;
      });
    },
    updateProjects(grantId, projectIds, checkpointOwner, verifySession, { allProjects = false, allowProposals, allowEvidence,
      allowWorkingDraft, allowEvidenceProposals, allowComments, allowHistory, allowProjectCreate, allowProjectWrite, allowReviewReplies,
      allowCreateComment } = {}) {
      if (!projects || typeof grantId !== 'string' || !managementKey.test(grantId) ||
          !validModeOptions(projectIds, { allProjects, allowProposals, allowEvidence, allowWorkingDraft, allowEvidenceProposals, allowComments,
            allowHistory, allowProjectCreate, allowProjectWrite, allowReviewReplies, allowCreateComment })) {
        fail('mcp-grant-input');
      }
      return transaction('BEGIN IMMEDIATE', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        const row = projects.owned.get(grantId, accountId, resource, now());
        if (!row) return null;
        for (const id of projectIds) {
          if (projects.excluded.get(grantId, id)) fail('mcp-grant-input');
          projectAccess(accountId, id, allowWorkingDraft);
        }
        const writing = allowProposals ?? Boolean(row.allow_proposals);
        const selected = projects.selected.all({ $grant: grantId, $actor: accountId }).map(({ project_id }) => project_id);
        const sameSelection = allProjects === Boolean(row.all_projects) && projectIds.length === selected.length &&
          projectIds.every(id => selected.includes(id));
        const readingEvidence = allowEvidence ?? (sameSelection && Boolean(row.allow_evidence));
        const readingWorkingDraft = allowWorkingDraft ?? (!allProjects && sameSelection && Boolean(row.allow_working_draft));
        // Only OAuth consent can enable these permissions for a project selection.
        const evidenceProposalEpoch = sameSelection && allowEvidenceProposals !== false ? row.evidence_proposal_epoch : null;
        const commentsEpoch = sameSelection && allowComments !== false ? row.comments_epoch : null;
        const replyEpoch = sameSelection && allowReviewReplies !== false ? row.reply_epoch : null;
        const commentCreateEpoch = sameSelection && allowCreateComment !== false ? row.comment_create_epoch : null;
        const historyEpoch = !allProjects && sameSelection && allowHistory !== false ? row.history_epoch : null;
        const projectCreateEpoch = allProjects && sameSelection && allowProjectCreate !== false ? row.project_create_epoch : null;
        const projectWriteEpoch = sameSelection && allowProjectWrite !== false ? row.project_write_epoch : null;
        if (allowHistory && !historyEpoch) fail('mcp-history-selection');
        projects.update.run(Number(allProjects), Number(writing), grantId);
        projects.forget.run(grantId);
        for (const id of projectIds) projects.add.run(grantId, id);
        if (readingEvidence) projects.allowEvidence.run(grantId);
        else projects.withdrawEvidence.run(grantId);
        if (readingWorkingDraft) projects.allowWorkingDraft.run(grantId);
        else projects.withdrawWorkingDraft.run(grantId);
        if (evidenceProposalEpoch) projects.allowEvidenceProposals.run(grantId, evidenceProposalEpoch);
        else projects.withdrawEvidenceProposals.run(grantId);
        if (commentsEpoch) projects.allowComments.run(grantId, commentsEpoch);
        else projects.withdrawComments.run(grantId);
        if (replyEpoch) projects.allowReplies.run(grantId, replyEpoch);
        else projects.withdrawReplies.run(grantId);
        if (commentCreateEpoch) projects.allowCommentCreation.run(grantId, commentCreateEpoch);
        else projects.withdrawCommentCreation.run(grantId);
        if (historyEpoch) projects.allowHistory.run(grantId, historyEpoch);
        else projects.withdrawHistory.run(grantId);
        if (projectCreateEpoch) projects.allowMutation.run(grantId, latexMcpProjectCreateScope, projectCreateEpoch);
        else projects.withdrawMutation.run(grantId, latexMcpProjectCreateScope);
        if (projectWriteEpoch) projects.allowMutation.run(grantId, latexMcpProjectWriteScope, projectWriteEpoch);
        else projects.withdrawMutation.run(grantId, latexMcpProjectWriteScope);
        return displayReceipt({ ...row, all_projects: Number(allProjects), allow_proposals: Number(writing),
          allow_evidence: Number(readingEvidence), allow_working_draft: Number(readingWorkingDraft),
          evidence_proposal_epoch: evidenceProposalEpoch, comments_epoch: commentsEpoch, history_epoch: historyEpoch, reply_epoch: replyEpoch,
          comment_create_epoch: commentCreateEpoch,
          project_create_epoch: projectCreateEpoch, project_write_epoch: projectWriteEpoch });
      });
    },
    revoke(grantId, checkpointOwner, verifySession) {
      return transaction('BEGIN IMMEDIATE', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        if (typeof grantId !== 'string') return false;
        return revokeGrant(projects, grantId, accountId) || revokeGrant(legacy, grantId, accountId);
      });
    },
    revokeUnused(grantIds, group, checkpointOwner, verifySession) {
      if (!Array.isArray(grantIds) || grantIds.length < 1 || grantIds.length > managementPageSize ||
          new Set(grantIds).size !== grantIds.length || grantIds.some(id => typeof id !== 'string' || !managementKey.test(id)) ||
          typeof group !== 'string' || (!approvalKey.test(group) && !managementKey.test(group))) fail('mcp-grant-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const accountId = accountFor(checkpointOwner, verifySession);
        const rows = projects?.cleanup.all(JSON.stringify(grantIds), accountId, resource, now());
        const clientId = rows?.[0]?.client_id;
        if (!rows || rows.length !== grantIds.length || latexMcpConnectionGroup(clientId) !== group ||
            rows.some(row => row.client_id !== clientId || !cleanupEligible(row))) fail('connection-cleanup-changed');
        for (const { grant_id } of rows) {
          if (!revokeGrant(projects, grant_id, accountId)) fail('connection-cleanup-changed');
        }
      });
    },
  };
}
