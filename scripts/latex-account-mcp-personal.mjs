import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { latexMcpConnectionPath, latexMcpCreateCommentScope, latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope,
  latexMcpReadCommentsScope, latexMcpReplyScope } from './latex-account-mcp-authorization.mjs';

export const maxPersonalMcpTokens = 10;
export const maxPersonalMcpProjects = 20;
const dayMs = 24 * 60 * 60_000;
const lifetimes = new Set([7, 30, 90]);
const readPermissions = ['source', 'review'];
const reviewPermissions = ['evidence', 'propose-evidence', latexMcpReadCommentsScope, latexMcpReplyScope, latexMcpCreateCommentScope];
const workspacePermissions = [latexMcpProjectCreateScope, latexMcpProjectWriteScope];
const accessPermissions = [...readPermissions, 'propose', 'evidence', 'working-draft', 'propose-evidence',
  latexMcpReadCommentsScope, latexMcpHistoryScope, latexMcpReplyScope, latexMcpCreateCommentScope, ...workspacePermissions];
const projectIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const tokenIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const personalTokenPattern = /^fe_pat_[A-Za-z0-9_-]{43}$/u;
const operationIdPattern = /^[A-Za-z0-9_-]{43}$/u;
const maxPersonalOperations = 100;
const tokenLabelControls = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

function removeProjectSelection(account, project) {
  return `DELETE FROM latex_mcp_personal_token_projects WHERE project_id = ${project} AND token_id IN (
    SELECT id FROM latex_mcp_personal_tokens WHERE owner_id = ${account}
  );`;
}

export const latexMcpPersonalSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_tokens (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    allow_source INTEGER NOT NULL CHECK (allow_source IN (0, 1)),
    allow_review INTEGER NOT NULL CHECK (allow_review IN (0, 1)),
    created_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    CHECK (allow_source + allow_review > 0),
    CHECK (expires_ms > created_ms)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_personal_by_owner
    ON latex_mcp_personal_tokens (owner_id, resource, expires_ms);
  CREATE INDEX IF NOT EXISTS latex_mcp_personal_expiry
    ON latex_mcp_personal_tokens (expires_ms);
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_token_projects (
    token_id TEXT NOT NULL REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (token_id, project_id)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_personal_by_project
    ON latex_mcp_personal_token_projects (project_id);
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_all_projects (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  -- Operator-managed directory checks have no project grant. The original
  -- permissions describe the catalogue to list, never permission to run it.
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_discovery (
    token_id TEXT NOT NULL PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_proposal_permissions (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_evidence_permissions (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_working_draft_permissions (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_evidence_proposal_permissions (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_comment_permissions (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_reply_permissions (
    token_id TEXT PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_comment_create_permissions (
    token_id TEXT NOT NULL PRIMARY KEY REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_workspace_permissions (
    token_id TEXT NOT NULL REFERENCES latex_mcp_personal_tokens(id) ON DELETE CASCADE,
    permission TEXT NOT NULL CHECK (permission IN ('project:create', 'project:write')),
    PRIMARY KEY (token_id, permission)
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_history_permissions (
    token_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    PRIMARY KEY (token_id, project_id),
    FOREIGN KEY (token_id, project_id) REFERENCES latex_mcp_personal_token_projects(token_id, project_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_personal_history_by_project
  ON latex_mcp_personal_history_permissions (project_id);
  CREATE TRIGGER IF NOT EXISTS latex_mcp_personal_history_owner_changed
  AFTER UPDATE OF owner_id ON latex_projects WHEN OLD.owner_id <> NEW.owner_id BEGIN
    DELETE FROM latex_mcp_personal_history_permissions WHERE project_id = OLD.id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_personal_operations (
    owner_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    digest TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    PRIMARY KEY (owner_id, resource, digest)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_personal_operations_expiry
    ON latex_mcp_personal_operations (expires_ms);
  DROP TRIGGER IF EXISTS latex_mcp_personal_project_transfer;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_personal_project_owner_changed
  AFTER UPDATE OF owner_id ON latex_projects WHEN OLD.owner_id <> NEW.owner_id AND NOT EXISTS (
    SELECT 1 FROM latex_project_members WHERE project_id = OLD.id AND account_id = OLD.owner_id
  ) BEGIN ${removeProjectSelection('OLD.owner_id', 'OLD.id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_personal_member_removed
  AFTER DELETE ON latex_project_members WHEN NOT EXISTS (
    SELECT 1 FROM latex_projects WHERE id = OLD.project_id AND owner_id = OLD.account_id
  ) BEGIN ${removeProjectSelection('OLD.account_id', 'OLD.project_id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_personal_member_lost_access AFTER UPDATE OF role ON latex_project_members
  WHEN OLD.role IN ('editor', 'viewer') AND NEW.role NOT IN ('editor', 'viewer')
    AND NOT EXISTS (SELECT 1 FROM latex_projects WHERE id = OLD.project_id AND owner_id = OLD.account_id)
  BEGIN ${removeProjectSelection('OLD.account_id', 'OLD.project_id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_personal_empty_scope
  AFTER DELETE ON latex_mcp_personal_token_projects WHEN NOT EXISTS (
    SELECT 1 FROM latex_mcp_personal_token_projects WHERE token_id = OLD.token_id
  ) BEGIN
    DELETE FROM latex_mcp_personal_tokens WHERE id = OLD.token_id;
  END;
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

const digest = token => createHash('sha256').update('strata/latex/mcp-personal/v1\0').update(token).digest('base64url');
const operationDigest = id => createHash('sha256').update('strata/latex/mcp-personal-operation/v1\0').update(id).digest('base64url');

function accountFor(principal) {
  if (typeof principal?.accountId !== 'string' || !principal.accountId || principal.projectId != null) fail('sign-in-required');
  return principal.accountId;
}

function projectId(value) {
  return typeof value === 'string' && projectIdPattern.test(value);
}

function validSelection(values, maximum, accepts) {
  return Array.isArray(values) && values.length > 0 && values.length <= maximum &&
    new Set(values).size === values.length && [...values].every(accepts);
}

function readCreate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('mcp-personal-input');
  const { name, projectIds, permissions, days, operationId } = input;
  const fields = Object.keys(input);
  const hasOperation = Object.hasOwn(input, 'operationId');
  const hasProjects = Object.hasOwn(input, 'projectIds');
  const hasAllProjects = Object.hasOwn(input, 'allProjects');
  const allProjects = hasAllProjects && input.allProjects === true;
  const title = typeof name === 'string' ? name.trim() : '';
  const validProjects = allProjects ? !hasProjects || (Array.isArray(projectIds) && projectIds.length === 0)
    : hasProjects && validSelection(projectIds, maxPersonalMcpProjects, projectId);
  if (fields.length !== 3 + Number(hasProjects) + Number(hasAllProjects) + Number(hasOperation) ||
      !fields.every(key => ['name', 'projectIds', 'allProjects', 'permissions', 'days', 'operationId'].includes(key)) ||
      !title || title.length > 80 || !title.isWellFormed() || tokenLabelControls.test(title) || !lifetimes.has(days) ||
      (hasAllProjects && typeof input.allProjects !== 'boolean') || !validProjects ||
      !validSelection(permissions, accessPermissions.length, permission => accessPermissions.includes(permission)) ||
      !permissions.some(permission => readPermissions.includes(permission)) ||
      (!permissions.includes('review') && reviewPermissions.some(permission => permissions.includes(permission))) ||
      (!permissions.includes('source') && (permissions.includes(latexMcpCreateCommentScope) ||
        workspacePermissions.some(permission => permissions.includes(permission)))) ||
      (!allProjects && permissions.includes(latexMcpProjectCreateScope)) ||
      (allProjects && (permissions.includes('working-draft') || permissions.includes(latexMcpHistoryScope))) ||
      (hasOperation && (typeof operationId !== 'string' || !operationIdPattern.test(operationId)))) {
    fail('mcp-personal-input');
  }
  return {
    name: title, allProjects, projectIds: allProjects ? [] : [...projectIds].sort(),
    permissions: accessPermissions.filter(value => permissions.includes(value)),
    days, operation: hasOperation ? operationDigest(operationId) : null,
  };
}

const outputPermissions = (record, scope) => [
  ...(record.allow_source ? ['source'] : []),
  ...(record.allow_review ? ['review'] : []),
  ...(record.allowPropose ? ['propose'] : []),
  ...(record.allowEvidence ? ['evidence'] : []),
  ...(!record.allProjects && record.allowWorkingDraft ? ['working-draft'] : []),
  ...(record.allow_review && record.allowEvidenceProposals ? ['propose-evidence'] : []),
  ...(record.allow_review && record.allowComments ? [latexMcpReadCommentsScope] : []),
  ...(scope.historyProjectIds?.length ? [latexMcpHistoryScope] : []),
  ...(record.allow_review && record.allowReviewReplies ? [latexMcpReplyScope] : []),
  ...(record.allow_source && record.allow_review && record.allowCreateComment ? [latexMcpCreateCommentScope] : []),
  ...(record.allow_source && scope.allProjects && record.allowCreate ? [latexMcpProjectCreateScope] : []),
  ...(record.allow_source && record.allowWrite ? [latexMcpProjectWriteScope] : []),
];
const publicRecord = (record, scope) => ({
  id: record.id, name: record.name, ...scope, permissions: outputPermissions(record, scope),
  expiresAt: new Date(record.expires_ms).toISOString(),
});

export function prepareLatexMcpPersonalTokens(db, { transaction, ownerAccess, memberAccess = ownerAccess, now, resource }) {
  const target = typeof resource === 'string' && URL.canParse(resource) && new URL(resource);
  if (!target || target.protocol !== 'https:' || target.pathname !== latexMcpConnectionPath ||
      resource !== target.origin + target.pathname) {
    throw new TypeError('Personal MCP tokens require the canonical HTTPS MCP resource.');
  }
  const insert = db.prepare(`INSERT INTO latex_mcp_personal_tokens
    (id, owner_id, resource, digest, name, allow_source, allow_review, created_ms, expires_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addProject = db.prepare('INSERT INTO latex_mcp_personal_token_projects (token_id, project_id) VALUES (?, ?)');
  const addAllProjects = db.prepare('INSERT INTO latex_mcp_personal_all_projects (token_id) VALUES (?)');
  const addPropose = db.prepare('INSERT INTO latex_mcp_personal_proposal_permissions (token_id) VALUES (?)');
  const addEvidence = db.prepare('INSERT INTO latex_mcp_personal_evidence_permissions (token_id) VALUES (?)');
  const addWorkingDraft = db.prepare('INSERT INTO latex_mcp_personal_working_draft_permissions (token_id) VALUES (?)');
  const addEvidenceProposals = db.prepare('INSERT INTO latex_mcp_personal_evidence_proposal_permissions (token_id) VALUES (?)');
  const addComments = db.prepare('INSERT INTO latex_mcp_personal_comment_permissions (token_id) VALUES (?)');
  const addReplies = db.prepare('INSERT INTO latex_mcp_personal_reply_permissions (token_id) VALUES (?)');
  const addCreateComment = db.prepare('INSERT INTO latex_mcp_personal_comment_create_permissions (token_id) VALUES (?)');
  const addHistory = db.prepare('INSERT INTO latex_mcp_personal_history_permissions (token_id, project_id) VALUES (?, ?)');
  const addWorkspace = db.prepare('INSERT INTO latex_mcp_personal_workspace_permissions (token_id, permission) VALUES (?, ?)');
  const isDiscovery = 'EXISTS (SELECT 1 FROM latex_mcp_personal_discovery WHERE token_id = t.id)';
  const scopedRecord = `SELECT t.id, t.name, t.owner_id AS accountId, t.allow_source, t.allow_review, t.expires_ms,
      ${isDiscovery} AS discoveryOnly,
      a.token_id IS NOT NULL AS allProjects, w.token_id IS NOT NULL AS allowPropose, e.token_id IS NOT NULL AS allowEvidence,
      d.token_id IS NOT NULL AS allowWorkingDraft, ep.token_id IS NOT NULL AS allowEvidenceProposals,
      c.token_id IS NOT NULL AS allowComments, r.token_id IS NOT NULL AS allowReviewReplies, cc.token_id IS NOT NULL AS allowCreateComment,
      wc.token_id IS NOT NULL AS allowCreate, ww.token_id IS NOT NULL AS allowWrite
    FROM latex_mcp_personal_tokens AS t
    LEFT JOIN latex_mcp_personal_all_projects AS a ON a.token_id = t.id
    LEFT JOIN latex_mcp_personal_proposal_permissions AS w ON w.token_id = t.id
    LEFT JOIN latex_mcp_personal_evidence_permissions AS e ON e.token_id = t.id
    LEFT JOIN latex_mcp_personal_working_draft_permissions AS d ON d.token_id = t.id
    LEFT JOIN latex_mcp_personal_evidence_proposal_permissions AS ep ON ep.token_id = t.id
    LEFT JOIN latex_mcp_personal_comment_permissions AS c ON c.token_id = t.id
    LEFT JOIN latex_mcp_personal_reply_permissions AS r ON r.token_id = t.id
    LEFT JOIN latex_mcp_personal_comment_create_permissions AS cc ON cc.token_id = t.id
    LEFT JOIN latex_mcp_personal_workspace_permissions AS wc ON wc.token_id = t.id AND wc.permission = '${latexMcpProjectCreateScope}'
    LEFT JOIN latex_mcp_personal_workspace_permissions AS ww ON ww.token_id = t.id AND ww.permission = '${latexMcpProjectWriteScope}'`;
  const owned = db.prepare(`${scopedRecord}
    WHERE t.owner_id = ? AND t.resource = ? AND (t.expires_ms > ? OR ${isDiscovery}) ORDER BY t.created_ms DESC, t.id`);
  const count = db.prepare(`SELECT COUNT(*) AS total FROM latex_mcp_personal_tokens AS t
    WHERE t.owner_id = ? AND t.resource = ? AND (t.expires_ms > ? OR ${isDiscovery})`);
  const purge = db.prepare(`DELETE FROM latex_mcp_personal_tokens AS t WHERE expires_ms <= ? AND NOT ${isDiscovery}`);
  const expireOperations = db.prepare('DELETE FROM latex_mcp_personal_operations WHERE expires_ms <= ?');
  const previousOperation = db.prepare('SELECT 1 FROM latex_mcp_personal_operations WHERE owner_id = ? AND resource = ? AND digest = ?');
  const operationCount = db.prepare('SELECT COUNT(*) AS total FROM latex_mcp_personal_operations WHERE owner_id = ? AND resource = ?');
  const rememberOperation = db.prepare('INSERT INTO latex_mcp_personal_operations (owner_id, resource, digest, expires_ms) VALUES (?, ?, ?, ?)');
  const remove = db.prepare('DELETE FROM latex_mcp_personal_tokens WHERE id = ? AND owner_id = ? AND resource = ?');
  // These lookups run again after queuing and inside the operation. A single
  // input row keeps the joins inexpensive without caching any authorization.
  const credential = 'credential(digest, resource, now) AS (VALUES (?, ?, ?))';
  const activeToken = `JOIN credential ON t.digest = credential.digest
    AND t.resource = credential.resource AND (t.expires_ms > credential.now OR ${isDiscovery})`;
  const lookup = db.prepare(`WITH ${credential} ${scopedRecord} ${activeToken}`);
  const durableMember = "p.owner_id = input.account OR m.role IN ('editor', 'viewer')";
  const selectedProjects = `FROM input JOIN latex_mcp_personal_token_projects AS s ON s.token_id = input.id
    LEFT JOIN latex_projects AS p ON p.id = s.project_id
    LEFT JOIN latex_project_members AS m ON m.project_id = p.id AND m.account_id = input.account`;
  const projects = db.prepare(`WITH input(id, account) AS (VALUES ($token, $account))
    SELECT s.project_id AS projectId, ${durableMember} AS durableMember,
      p.owner_id = input.account AND h.token_id IS NOT NULL AS historyGranted
    ${selectedProjects}
    LEFT JOIN latex_mcp_personal_history_permissions AS h ON h.token_id = s.token_id AND h.project_id = s.project_id
    ORDER BY s.project_id`);
  projects.setReturnArrays(true);
  // Only admit the account if the same selection as currentScope is still valid.
  // An empty selection yields NULL. A missing member must count as zero, not be skipped by MIN.
  const bodyAccount = db.prepare(`WITH ${credential}, input(id, account, discovery) AS MATERIALIZED (
      SELECT t.id, t.owner_id, ${isDiscovery} FROM latex_mcp_personal_tokens AS t ${activeToken}
    )
    SELECT input.account AS accountId FROM input
    WHERE CASE WHEN input.discovery THEN
      NOT EXISTS (SELECT 1 FROM latex_mcp_personal_all_projects WHERE token_id = input.id)
      AND NOT EXISTS (SELECT 1 FROM latex_mcp_personal_token_projects WHERE token_id = input.id)
    ELSE EXISTS (SELECT 1 FROM latex_mcp_personal_all_projects AS a WHERE a.token_id = input.id)
      OR (SELECT MIN(COALESCE(${durableMember}, 0)) ${selectedProjects}) = 1 END`);
  const forget = db.prepare('DELETE FROM latex_mcp_personal_token_projects WHERE project_id = ?');

  function currentScope(record) {
    if (record.discoveryOnly) {
      if (record.allProjects || projects.get({ $token: record.id, $account: record.accountId })) return null;
      return { discoveryOnly: true, projectIds: [] };
    }
    if (record.allProjects) return { allProjects: true, projectIds: [] };
    const projectIds = [];
    const historyProjectIds = [];
    for (const [id, member, history] of projects.all({ $token: record.id, $account: record.accountId })) {
      if (!member) return null;
      projectIds.push(id);
      if (history) historyProjectIds.push(id);
    }
    if (!projectIds.length) return null;
    return { projectIds, ...(historyProjectIds.length && { historyProjectIds }) };
  }

  return {
    create(principal, input) {
      const accountId = accountFor(principal);
      const { name, allProjects, projectIds, permissions, days, operation } = readCreate(input);
      const workingDraft = permissions.includes('working-draft');
      const history = permissions.includes(latexMcpHistoryScope);
      return transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        expireOperations.run(time);
        if (operation && previousOperation.get(accountId, resource, operation)) fail('mcp-personal-already-created');
        for (const selected of projectIds) {
          const project = memberAccess(accountId, selected);
          if (project === false || (workingDraft && project?.role !== 'owner' && project?.role !== 'editor')) fail('access-denied');
          if (history && project?.role !== 'owner') fail('access-denied');
        }
        purge.run(time);
        if (count.get(accountId, resource, time).total >= maxPersonalMcpTokens) fail('mcp-personal-limit');
        if (operation && operationCount.get(accountId, resource).total >= maxPersonalOperations) fail('mcp-personal-operation-limit');

        const id = randomUUID();
        const token = 'fe_pat_' + randomBytes(32).toString('base64url');
        const expires = time + days * dayMs;
        insert.run(id, accountId, resource, digest(token), name, Number(permissions.includes('source')),
          Number(permissions.includes('review')), time, expires);
        if (allProjects) addAllProjects.run(id);
        else {
          for (const selected of projectIds) {
            addProject.run(id, selected);
            if (history) addHistory.run(id, selected);
          }
          if (!currentScope({ id, accountId })) fail('access-denied');
        }
        if (permissions.includes('propose')) addPropose.run(id);
        if (permissions.includes('evidence')) addEvidence.run(id);
        if (workingDraft) addWorkingDraft.run(id);
        if (permissions.includes('propose-evidence')) addEvidenceProposals.run(id);
        if (permissions.includes(latexMcpReadCommentsScope)) addComments.run(id);
        if (permissions.includes(latexMcpReplyScope)) addReplies.run(id);
        if (permissions.includes(latexMcpCreateCommentScope)) addCreateComment.run(id);
        for (const permission of workspacePermissions) {
          if (permissions.includes(permission)) addWorkspace.run(id, permission);
        }
        if (operation) rememberOperation.run(accountId, resource, operation, time + dayMs);
        return { id, name, projectIds, ...(allProjects && { allProjects: true }), ...(history && { historyProjectIds: projectIds }), permissions,
          expiresAt: new Date(expires).toISOString(), token };
      });
    },
    projectAppsFor(accountId, projectId, time) {
      if (!db.isTransaction) throw new TypeError('Project tokens require the current membership transaction.');
      return owned.all(accountId, resource, time).flatMap(record => {
        const scope = currentScope(record);
        if (!scope || !(scope.allProjects || scope.projectIds.includes(projectId))) return [];
        const permissions = outputPermissions(record, scope);
        const canCreateComment = permissions.includes(latexMcpCreateCommentScope);
        return [{ grantId: record.id, name: record.name, canEditFiles: permissions.includes(latexMcpProjectWriteScope),
          canSubmitProposal: permissions.includes('propose'), canCreateComment,
          canReplyToComment: canCreateComment && permissions.includes(latexMcpReadCommentsScope),
          canReplyToReview: permissions.includes(latexMcpReplyScope) }];
      });
    },
    list(principal) {
      const accountId = accountFor(principal);
      return transaction('BEGIN', () => owned.all(accountId, resource, now()).flatMap(record => {
        const scope = currentScope(record);
        if (scope?.discoveryOnly) return [{ id: record.id, name: record.name, ...scope, permissions: [], expiresAt: null }];
        return scope ? [publicRecord(record, scope)] : [];
      }));
    },
    revoke(principal, id) {
      const accountId = accountFor(principal);
      if (typeof id !== 'string' || !tokenIdPattern.test(id)) return false;
      return transaction('BEGIN IMMEDIATE', () => Boolean(remove.run(id, accountId, resource).changes));
    },
    smallBodyAccount(rawToken) {
      if (typeof rawToken !== 'string' || !personalTokenPattern.test(rawToken)) return null;
      return transaction('BEGIN', () => bodyAccount.get(digest(rawToken), resource, now()) ?? null);
    },
    authenticate(rawToken, use, mutating = false) {
      if (typeof rawToken !== 'string' || !personalTokenPattern.test(rawToken)) return null;
      return transaction(mutating ? 'BEGIN IMMEDIATE' : 'BEGIN', () => {
        const record = lookup.get(digest(rawToken), resource, now());
        const scope = record && currentScope(record);
        if (!scope) return null;
        // A catalogue can only be inspected at admission. Never pass it to a
        // project operation, including a read queued before conversion.
        if (scope.discoveryOnly) {
          if (mutating || use !== undefined) return null;
          return { accountId: record.accountId, ...scope, permissions: [], expiresAt: null,
            catalogPermissions: outputPermissions(record, { allProjects: true }) };
        }
        const authorization = { accountId: record.accountId, ...scope,
          permissions: outputPermissions(record, scope) };
        if ((mutating === 'propose-evidence' || mutating === latexMcpReplyScope || mutating === latexMcpCreateCommentScope ||
            workspacePermissions.includes(mutating)) &&
            !authorization.permissions.includes(mutating)) return null;
        Object.defineProperties(authorization, {
          grantId: { value: record.id },
          name: { value: record.name },
          expiresAt: { value: new Date(record.expires_ms).toISOString() },
        });
        const result = use === undefined ? authorization : use(authorization);
        if (typeof result?.then === 'function') throw new TypeError('Personal MCP token readers must be synchronous.');
        return result;
      });
    },
    forgetProject(id) {
      if (!projectId(id)) fail('mcp-personal-input');
      return Number(forget.run(id).changes);
    },
  };
}
