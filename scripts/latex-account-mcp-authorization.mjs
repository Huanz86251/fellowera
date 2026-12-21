import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { accountAuthRatePolicy, authRateClock, authRateMinute, minuteRateBudget, prepareAuthSourceRates } from './latex-account-auth-rate.mjs';
import { activeAccountSessionTable, prepareAccountSessionRead } from './latex-account-session-credentials.mjs';
import { mcpTaskThreadsAllowAi } from './latex-cloud-reviews.mjs';
import { maxProjectHostTasks } from './latex-project-hosts.mjs';

// The browser must have time to sign in and review project permissions. The
// deadline is fixed at Connect, independent of code and access token lifetimes.
export const mcpConsentLifetimeMs = standard => (standard ? 30 : 5) * 60_000;
const codeLifetime = 60_000;
const accessLifetime = 15 * 60_000;
export const latexMcpConnectionPath = '/mcp';
export const latexMcpReadScope = 'review:read';
export const latexMcpProposeScope = 'review:propose';
export const latexMcpReplyScope = 'review:reply';
export const latexMcpCreateCommentScope = 'review:create-comment';
export const latexMcpProposeEvidenceScope = 'review:propose-evidence';
export const latexMcpReadCommentsScope = 'review:read-comments';
export const latexMcpHistoryScope = 'history:read';
export const latexMcpProjectCreateScope = 'project:create';
export const latexMcpProjectWriteScope = 'project:write';
export const latexMcpOfflineScope = 'offline_access';
// The compile ledger checks its separate, current owner approval in this transaction.
export const latexMcpCompileRequestWrite = Symbol('compile-request-write');
export const latexMcpReadActivityWrite = Symbol('read-activity-write');
export const latexMcpCompileSummaryRead = Symbol('compile-summary-read');
export const mcpOAuthOfflineLifetimeMs = 30 * 24 * 60 * 60_000;
export const maxMcpOAuthProjects = 20;
export const maxOfferedMcpOAuthProjects = 100;
const opaque = /^[A-Za-z0-9_-]{43}$/u;
const projectKey = /^[A-Za-z0-9_-]{1,128}$/u;
const verifier = /^[A-Za-z0-9._~-]{43,128}$/u;
const secret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const validOpaque = value => typeof value === 'string' && opaque.test(value);
const currentCreateApprovals = new WeakMap();

// A staged creation can use only the approval rechecked on this store connection.
export function currentMcpProjectCreateApproval(db, scope) {
  const live = currentCreateApprovals.get(scope);
  return live?.db === db && db.isTransaction ? live.approval : null;
}

export function latexMcpOAuthApprovalReference(grantId) {
  const reference = createHash('sha256').update('fellow/latex/mcp/approval-reference/v1\0').update(grantId).digest('hex');
  return reference.slice(0, 16).toUpperCase().match(/.{4}/gu).join('-');
}

export function latexMcpProjectWriterReference(kind, grantId) {
  return createHash('sha256').update('fellow/latex/mcp/project-writer/v1\0').update(kind)
    .update('\0').update(grantId).digest('base64url');
}

export function latexMcpReadActivityConnectionId(projectId, writerReference) {
  return createHash('sha256').update('fellow/latex/mcp/read-activity/v1\0').update(projectId)
    .update('\0').update(writerReference).digest('base64url');
}

export const validMcpOAuthProjects = (ids, minimum, maximum) => Array.isArray(ids) && ids.length >= minimum &&
  ids.length <= maximum && new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' && projectKey.test(id));

function fail(code, oauthStage) {
  throw Object.assign(new Error(code), { code, oauthStage });
}

export function validMcpRedirect(value, strict, canonical = true) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false;
  const target = new URL(value);
  if (target.protocol !== 'https:' || target.username || target.password || value.includes('#')) return false;
  if (canonical ? target.href !== value : !/^https:\/\/[^/?#@]+(?:[/?]|$)/iu.test(value) ||
      /[^\x21-\x7e]|[<>"{}^|\\]|%(?![\da-f]{2})/iu.test(value)) return false;
  if (!strict) return true;
  const keys = [...target.searchParams.keys()];
  return new Set(keys).size === keys.length && !keys.some(key => ['code', 'error', 'error_description', 'error_uri', 'iss', 'state'].includes(key));
}

export function registeredMcpRedirects(clients, registrations, strict) {
  if (registrations === undefined) return null;
  if (!Array.isArray(registrations) || (!registrations.length && clients.size)) throw new TypeError('Supply registered MCP redirect URIs.');
  const redirects = new Map();
  for (const app of registrations) {
    const uris = app?.redirectUris;
    if (!clients.has(app?.clientId) || redirects.has(app.clientId) || !Array.isArray(uris) || !uris.length ||
        !uris.every(uri => validMcpRedirect(uri, strict)) || new Set(uris).size !== uris.length) {
      throw new TypeError('Each MCP application requires exact registered HTTPS redirect URIs.');
    }
    redirects.set(app.clientId, new Set(uris));
  }
  return redirects;
}

const intentSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_intents (
    digest TEXT PRIMARY KEY, client_id TEXT NOT NULL, resource TEXT NOT NULL, redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL, state TEXT, expires_ms INTEGER NOT NULL, account_id TEXT, session_hash TEXT, confirmation_hash TEXT,
    project_id TEXT REFERENCES latex_projects(id) ON DELETE CASCADE, offered_tasks TEXT
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_intents_expiry ON latex_mcp_oauth_intents(expires_ms);
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_intents_project ON latex_mcp_oauth_intents(project_id);
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_intent_transfer AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN DELETE FROM latex_mcp_oauth_intents WHERE project_id = OLD.id; END;
`;

const tokenTablePrefix = 'latex_mcp_oauth_';
const projectTokenTablePrefix = 'latex_mcp_oauth_project_';
const projectPermissionEpochColumns = ['evidence_proposal_epoch', 'comments_epoch', 'history_epoch', 'project_create_epoch', 'project_write_epoch',
  'reply_epoch', 'comment_create_epoch'];
const projectPermissionEpochSchema = projectPermissionEpochColumns.map(column => `, ${column} TEXT`).join('');

function tokenSchema(prefix, project = false) {
  return `
    CREATE TABLE IF NOT EXISTS ${prefix}codes (
      digest TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES ${prefix}grants(grant_id) ON DELETE CASCADE,
      client_id TEXT NOT NULL, resource TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL,
      account_id TEXT NOT NULL, session_hash TEXT NOT NULL, expires_ms INTEGER NOT NULL, consumed_token_hash TEXT
      ${project ? ', offline_access INTEGER NOT NULL DEFAULT 0' + projectPermissionEpochSchema : ''}
    );
    CREATE INDEX IF NOT EXISTS ${prefix}codes_expiry ON ${prefix}codes(expires_ms);
    CREATE TABLE IF NOT EXISTS ${prefix}tokens (
      digest TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES ${prefix}grants(grant_id) ON DELETE CASCADE,
      client_id TEXT NOT NULL, resource TEXT NOT NULL, redirect_uri TEXT NOT NULL, expires_ms INTEGER NOT NULL
      ${project ? ', allow_proposals INTEGER NOT NULL DEFAULT 0 CHECK (allow_proposals IN (0, 1))' + projectPermissionEpochSchema : ''}
    );
    CREATE INDEX IF NOT EXISTS ${prefix}tokens_expiry ON ${prefix}tokens(expires_ms);
  `;
}

export const latexMcpAuthorizationSchema = intentSchema + tokenSchema(tokenTablePrefix);

function refreshSchema(prefix, project = false) {
  return `
    CREATE TABLE IF NOT EXISTS ${prefix}refresh (
      digest TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES ${prefix}grants(grant_id) ON DELETE CASCADE,
      client_id TEXT NOT NULL, resource TEXT NOT NULL, redirect_uri TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0
      ${project ? ', used_at_ms INTEGER' + projectPermissionEpochSchema : ''}
    );
    CREATE INDEX IF NOT EXISTS ${prefix}${project ? 'refresh_grant_history' : 'refresh_grant'}
      ON ${prefix}refresh(grant_id${project ? ', used, used_at_ms' : ''});
    ${project ? `DROP INDEX IF EXISTS ${prefix}refresh_grant;` : ''}
    CREATE UNIQUE INDEX IF NOT EXISTS ${prefix}active_refresh ON ${prefix}refresh(grant_id) WHERE used = 0;
  `;
}

const connectionSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_granted_files (
    grant_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    source_identity TEXT NOT NULL,
    PRIMARY KEY (grant_id, path),
    FOREIGN KEY (grant_id, project_id) REFERENCES latex_mcp_oauth_grants(grant_id, project_id) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_file_transfer AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN DELETE FROM latex_mcp_oauth_granted_files WHERE project_id = OLD.id; END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_start_budget (
    resource TEXT PRIMARY KEY, minute INTEGER NOT NULL, starts INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_assertion_ids (
    digest TEXT PRIMARY KEY, expires_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_assertion_expiry ON latex_mcp_oauth_assertion_ids(expires_ms);
` + refreshSchema(tokenTablePrefix);

// Separate grant and credential tables also support an explicitly account-wide connection with no current projects.
// A previous runtime cannot authenticate credentials from these tables.
const projectConnectionSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_grants (
    approval_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL UNIQUE, approval_digest TEXT NOT NULL,
    client_id TEXT NOT NULL, resource TEXT NOT NULL, grantor_id TEXT NOT NULL, expires_ms INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
    all_projects INTEGER NOT NULL DEFAULT 0 CHECK (all_projects IN (0, 1)),
    allow_proposals INTEGER NOT NULL DEFAULT 0 CHECK (allow_proposals IN (0, 1)),
    client_metadata_name TEXT, client_auth_method TEXT
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_project_grants_account ON latex_mcp_oauth_project_grants(grantor_id, resource, grant_id);
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_project_grants_expiry ON latex_mcp_oauth_project_grants(expires_ms);
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_verifications (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    verified_ms INTEGER NOT NULL CHECK (verified_ms >= 0)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_clear_project_verification
    AFTER UPDATE OF revoked ON latex_mcp_oauth_project_grants WHEN OLD.revoked = 0 AND NEW.revoked = 1 BEGIN
      DELETE FROM latex_mcp_oauth_project_verifications WHERE grant_id = NEW.grant_id;
    END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_usage (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    used_ms INTEGER NOT NULL CHECK (used_ms >= 0)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_clear_project_usage
    AFTER UPDATE OF revoked ON latex_mcp_oauth_project_grants WHEN OLD.revoked = 0 AND NEW.revoked = 1 BEGIN
      DELETE FROM latex_mcp_oauth_project_usage WHERE grant_id = NEW.grant_id;
    END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_replacement_codes (
    digest TEXT PRIMARY KEY, replaces_grant_id TEXT NOT NULL, client_id TEXT NOT NULL, resource TEXT NOT NULL, redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL, account_id TEXT NOT NULL, session_hash TEXT NOT NULL, request_expires_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL, offline_access INTEGER NOT NULL, selection TEXT NOT NULL CHECK (json_valid(selection)),
    client_metadata_name TEXT, client_auth_method TEXT,
    issued_grant_id TEXT REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE, consumed_token_hash TEXT
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_project_replacement_codes_expiry ON latex_mcp_oauth_project_replacement_codes(expires_ms);
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_granted_projects (
    grant_id TEXT NOT NULL REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (grant_id, project_id)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_selected_project ON latex_mcp_oauth_granted_projects(project_id, grant_id);
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_exclusions (
    grant_id TEXT NOT NULL REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (grant_id, project_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS latex_mcp_oauth_project_exclusions_project ON latex_mcp_oauth_project_exclusions(project_id, grant_id);
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_evidence_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_evidence_proposal_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    epoch TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_evidence_proposal_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_evidence_proposal_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_evidence_proposal_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_evidence_proposal_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_comment_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    epoch TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_comments_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_comment_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_comments_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_comment_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_reply_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    epoch TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_replies_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_reply_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_replies_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_reply_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_replies_project_removed
  AFTER DELETE ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_reply_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_comment_create_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    epoch TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_comment_create_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_comment_create_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_comment_create_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_comment_create_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_comment_create_project_removed
  AFTER DELETE ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_comment_create_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_history_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    epoch TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_history_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_history_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_history_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_history_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_history_project_removed
  AFTER DELETE ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_history_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_history_owner_changed
  AFTER UPDATE OF owner_id ON latex_projects WHEN OLD.owner_id <> NEW.owner_id BEGIN
    DELETE FROM latex_mcp_oauth_project_history_permissions WHERE grant_id IN (
      SELECT s.grant_id FROM latex_mcp_oauth_granted_projects AS s
      JOIN latex_mcp_oauth_project_grants AS g ON g.grant_id = s.grant_id
      WHERE s.project_id = OLD.id AND g.grantor_id = OLD.owner_id
    );
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_mutation_permissions (
    grant_id TEXT NOT NULL REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (scope IN ('${latexMcpProjectCreateScope}', '${latexMcpProjectWriteScope}')),
    epoch TEXT NOT NULL,
    PRIMARY KEY (grant_id, scope)
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_project_mutation_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_mutation_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_project_mutation_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_mutation_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_project_mutation_project_removed
  AFTER DELETE ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_mutation_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_evidence_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_evidence_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_evidence_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_evidence_permissions WHERE grant_id = NEW.grant_id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_oauth_project_working_draft_permissions (
    grant_id TEXT PRIMARY KEY REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_working_draft_mode_changed
  AFTER UPDATE OF all_projects ON latex_mcp_oauth_project_grants WHEN OLD.all_projects <> NEW.all_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_working_draft_permissions WHERE grant_id = OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_working_draft_project_added
  AFTER INSERT ON latex_mcp_oauth_granted_projects BEGIN
    DELETE FROM latex_mcp_oauth_project_working_draft_permissions WHERE grant_id = NEW.grant_id;
  END;
` + tokenSchema(projectTokenTablePrefix, true) + refreshSchema(projectTokenTablePrefix, true);

// Callers supply only fixed SQL aliases or bound placeholders.
export function mcpProjectNotExcluded(grant, project) {
  return `NOT EXISTS (SELECT 1 FROM latex_mcp_oauth_project_exclusions AS excluded
    WHERE excluded.grant_id = ${grant} AND excluded.project_id = ${project})`;
}

function removeProjectSelection(account, project) {
  return `
    UPDATE latex_mcp_oauth_project_grants SET revoked = 1
    WHERE all_projects = 0 AND grantor_id = ${account} AND grant_id IN (
      SELECT removed.grant_id FROM latex_mcp_oauth_granted_projects AS removed
      WHERE removed.project_id = ${project} AND NOT EXISTS (
        SELECT 1 FROM latex_mcp_oauth_granted_projects AS remaining
        WHERE remaining.grant_id = removed.grant_id AND remaining.project_id <> ${project}
      )
    );
    DELETE FROM latex_mcp_oauth_granted_projects WHERE project_id = ${project} AND grant_id IN (
      SELECT grant_id FROM latex_mcp_oauth_project_grants WHERE grantor_id = ${account}
    );
  `;
}

const projectMembershipTriggers = `
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_project_transfer AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id AND NOT EXISTS (
    SELECT 1 FROM latex_project_members WHERE project_id = OLD.id AND account_id = OLD.owner_id
  ) BEGIN ${removeProjectSelection('OLD.owner_id', 'OLD.id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_member_removed AFTER DELETE ON latex_project_members
  WHEN NOT EXISTS (SELECT 1 FROM latex_projects WHERE id = OLD.project_id AND owner_id = OLD.account_id)
  BEGIN ${removeProjectSelection('OLD.account_id', 'OLD.project_id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_member_lost_access AFTER UPDATE OF role ON latex_project_members
  WHEN OLD.role IN ('editor', 'viewer') AND NEW.role NOT IN ('editor', 'viewer')
    AND NOT EXISTS (SELECT 1 FROM latex_projects WHERE id = OLD.project_id AND owner_id = OLD.account_id)
  BEGIN ${removeProjectSelection('OLD.account_id', 'OLD.project_id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_member_moved AFTER UPDATE OF project_id, account_id ON latex_project_members
  WHEN (OLD.project_id <> NEW.project_id OR OLD.account_id <> NEW.account_id) AND NOT EXISTS (
    SELECT 1 FROM latex_projects WHERE id = OLD.project_id AND owner_id = OLD.account_id
  ) BEGIN ${removeProjectSelection('OLD.account_id', 'OLD.project_id')} END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_oauth_project_selection_deleted BEFORE DELETE ON latex_projects BEGIN
    UPDATE latex_mcp_oauth_project_grants SET revoked = 1 WHERE all_projects = 0 AND grant_id IN (
      SELECT removed.grant_id FROM latex_mcp_oauth_granted_projects AS removed
      WHERE removed.project_id = OLD.id AND NOT EXISTS (
        SELECT 1 FROM latex_mcp_oauth_granted_projects AS remaining
        WHERE remaining.grant_id = removed.grant_id AND remaining.project_id <> OLD.id
      )
    );
  END;
`;

export function migrateLatexMcpAuthorization(db, standard) {
  db.exec(latexMcpAuthorizationSchema);
  if (!standard) return;
  db.exec(connectionSchema);
  db.exec(projectConnectionSchema + projectMembershipTriggers);
  for (const table of ['latex_mcp_oauth_intents', 'latex_mcp_oauth_codes']) {
    if (!db.prepare('PRAGMA table_info(' + table + ')').all().some(({ name }) => name === 'offline_access')) {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN offline_access INTEGER NOT NULL DEFAULT 0');
    }
  }
  const intentColumns = db.prepare('PRAGMA table_info(latex_mcp_oauth_intents)').all().map(({ name }) => name);
  for (const column of ['offered_files', 'offered_projects', 'project_mutation_confirmation_hash', 'project_workflow_offer']) {
    if (!intentColumns.includes(column)) db.exec('ALTER TABLE latex_mcp_oauth_intents ADD COLUMN ' + column + ' TEXT');
  }
  for (const column of ['allow_all_projects', 'allow_project_proposals', 'allow_project_working_draft',
    'allow_project_evidence_proposals', 'allow_project_comments', 'allow_project_history', 'allow_project_create', 'allow_project_write']) {
    if (!intentColumns.includes(column)) db.exec('ALTER TABLE latex_mcp_oauth_intents ADD COLUMN ' + column + ' INTEGER NOT NULL DEFAULT 0');
  }
  for (const table of ['latex_mcp_oauth_project_codes', 'latex_mcp_oauth_project_tokens', 'latex_mcp_oauth_project_refresh']) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(({ name }) => name);
    for (const column of projectPermissionEpochColumns) {
      if (!columns.includes(column)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' TEXT');
    }
  }
  for (const table of ['latex_mcp_oauth_intents', 'latex_mcp_oauth_grants']) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(({ name }) => name);
    if (!columns.includes('client_metadata_name')) db.exec('ALTER TABLE ' + table + ' ADD COLUMN client_metadata_name TEXT');
    if (!columns.includes('client_auth_method')) db.exec('ALTER TABLE ' + table + ' ADD COLUMN client_auth_method TEXT');
  }
}

const hasApprovedScope = allowed => Boolean(allowed?.allProjects || allowed?.projectIds?.length || allowed?.taskIds?.length || allowed?.sourceFiles?.length);
const connectionObservationIntervalMs = 60_000;
const recentConnectionUsageLimit = 2_048;

function credentialStore(db, prefix, standard, project = false) {
  const offlineColumn = standard ? ', offline_access' : '';
  const offlineValue = standard ? ', ?' : '';
  const permissionColumns = project ? ', ' + projectPermissionEpochColumns.join(', ') : '';
  const permissionValues = project ? ', ?'.repeat(projectPermissionEpochColumns.length) : '';
  const kind = project ? ', 1 AS project_scope' : '';
  return {
    createCode: db.prepare(`INSERT INTO ${prefix}codes
      (digest, grant_id, client_id, resource, redirect_uri, challenge, account_id, session_hash, expires_ms${offlineColumn}${permissionColumns})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${offlineValue}${permissionValues})`),
    code: db.prepare(`SELECT *${kind} FROM ${prefix}codes WHERE digest = ? AND expires_ms > ?`),
    consumeCode: db.prepare(`UPDATE ${prefix}codes SET consumed_token_hash = ?, expires_ms = ? WHERE digest = ?`),
    withdrawReplay: db.prepare(`DELETE FROM ${prefix}tokens WHERE digest = ?`),
    createToken: db.prepare(`INSERT INTO ${prefix}tokens (digest, grant_id, client_id, resource, redirect_uri, expires_ms
      ${project ? ', allow_proposals' : ''}${permissionColumns}) VALUES (?, ?, ?, ?, ?, ?${project ? ', ?' : ''}${permissionValues})`),
    token: db.prepare(`SELECT *${kind} FROM ${prefix}tokens WHERE digest = ? AND resource = ? AND expires_ms > ?`),
    purge: ['codes', 'tokens'].map(table => db.prepare(`DELETE FROM ${prefix}${table} WHERE expires_ms <= ?`)),
    ...(standard && {
      refresh: db.prepare(`SELECT *${kind} FROM ${prefix}refresh WHERE digest = ? AND client_id = ? AND resource = ?`),
      refreshForResource: db.prepare(`SELECT *${kind} FROM ${prefix}refresh WHERE digest = ? AND resource = ?`),
      createRefresh: db.prepare(`INSERT INTO ${prefix}refresh (digest, grant_id, client_id, resource, redirect_uri${permissionColumns})
        VALUES (?, ?, ?, ?, ?${permissionValues})`),
      withdrawRefresh: db.prepare(`DELETE FROM ${prefix}refresh WHERE grant_id = ? AND client_id = ? AND resource = ?`),
      consumeRefresh: db.prepare(`UPDATE ${prefix}refresh SET used = 1${project ? ', used_at_ms = ?' : ''} WHERE digest = ?`),
    }),
    ...(project && {
      pruneRefresh: db.prepare(`DELETE FROM ${prefix}refresh WHERE grant_id = ? AND used = 1 AND used_at_ms <= ?`),
    }),
  };
}

export function prepareLatexMcpAuthorization(db, { transaction, withoutWriterWait, ownerAccess, projectAccess, now, approve, read, readClientMetadata, retire, renewProjects,
  replacementOffers, canReplace, completeReplacement, resource, redirects, standard, cimd, scope, maxOfferedTasks, listFileChoices,
  authRates, rateNow = now === Date.now ? authRateClock(now) : now }) {
  const pendingLifetime = mcpConsentLifetimeMs(standard);
  const ratePolicy = accountAuthRatePolicy(authRates);
  const sourceRate = standard && prepareAuthSourceRates(db);
  const sessions = prepareAccountSessionRead(db);
  const session = db.prepare(`SELECT account_id AS accountId FROM ${activeAccountSessionTable(db)} WHERE token_hash = ? AND expires_at > ?`);
  const intent = db.prepare('SELECT * FROM latex_mcp_oauth_intents WHERE digest = ? AND resource = ? AND expires_ms > ?');
  const offlineColumn = standard ? ', offline_access' : '';
  const offlineValue = standard ? ', ?' : '';
  const clientColumns = standard ? ', client_metadata_name, client_auth_method' : '';
  const clientValues = standard ? ', ?, ?' : '';
  const createIntent = db.prepare(`INSERT INTO latex_mcp_oauth_intents
    (digest, client_id, resource, redirect_uri, challenge, state, expires_ms${offlineColumn}${clientColumns})
    VALUES (?, ?, ?, ?, ?, ?, ?${offlineValue}${clientValues})`);
  const choiceBinding = standard ? ', offered_files = ?, offered_projects = ?, allow_all_projects = ?, ' +
    'allow_project_proposals = ?, allow_project_working_draft = ?, allow_project_evidence_proposals = ?, allow_project_comments = ?, ' +
    'allow_project_history = ?, allow_project_create = ?, allow_project_write = ?, project_mutation_confirmation_hash = ?, project_workflow_offer = ?' : '';
  const bind = db.prepare(`UPDATE latex_mcp_oauth_intents SET account_id = ?, session_hash = ?, confirmation_hash = ?, project_id = ?,
    offered_tasks = ?${choiceBinding} WHERE digest = ?`);
  const consumeIntent = db.prepare('DELETE FROM latex_mcp_oauth_intents WHERE digest = ?');
  const task = db.prepare('SELECT 1 FROM latex_ai_tasks WHERE project_id = ? AND task_id = ? AND canceled_at IS NULL');
  const taskAllowsAi = db.prepare(`SELECT 1 FROM latex_ai_tasks AS t
    WHERE project_id = ? AND task_id = ? AND ${mcpTaskThreadsAllowAi('t')}`);
  const granularCredentials = credentialStore(db, tokenTablePrefix, standard);
  const projectCredentials = standard ? credentialStore(db, projectTokenTablePrefix, true, true) : null;
  const projectConnectionStamp = (table, column) => ({
    last: db.prepare(`SELECT ${column} AS time FROM ${table} WHERE grant_id = ?`),
    mark: db.prepare(`INSERT INTO ${table} (grant_id, ${column}) VALUES (?, ?)
      ON CONFLICT(grant_id) DO UPDATE SET ${column} = excluded.${column}
      WHERE ${column} <= excluded.${column} - ?`),
  });
  const projectVerifications = standard && projectConnectionStamp('latex_mcp_oauth_project_verifications', 'verified_ms');
  const projectUsage = standard && projectConnectionStamp('latex_mcp_oauth_project_usage', 'used_ms');
  const recentUsage = new Map();
  const replacements = standard && {
    create: db.prepare(`INSERT INTO latex_mcp_oauth_project_replacement_codes
      (digest, replaces_grant_id, client_id, resource, redirect_uri, challenge, account_id, session_hash, request_expires_ms,
       expires_ms, offline_access, selection, client_metadata_name, client_auth_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    code: db.prepare(`SELECT *, coalesce(issued_grant_id, replaces_grant_id) AS grant_id, 1 AS project_scope
      FROM latex_mcp_oauth_project_replacement_codes WHERE digest = ? AND expires_ms > ?`),
    consume: db.prepare(`UPDATE latex_mcp_oauth_project_replacement_codes
      SET issued_grant_id = ?, consumed_token_hash = ?, expires_ms = ? WHERE digest = ?`),
    purge: db.prepare('DELETE FROM latex_mcp_oauth_project_replacement_codes WHERE expires_ms <= ?'),
  };
  const evidenceProposalPermission = standard ? db.prepare(
    'SELECT epoch FROM latex_mcp_oauth_project_evidence_proposal_permissions WHERE grant_id = ?') : null;
  const commentPermission = standard ? db.prepare(
    'SELECT epoch FROM latex_mcp_oauth_project_comment_permissions WHERE grant_id = ?') : null;
  const replyPermission = standard ? db.prepare(
    'SELECT epoch FROM latex_mcp_oauth_project_reply_permissions WHERE grant_id = ?') : null;
  const commentCreatePermission = standard ? db.prepare(
    'SELECT epoch FROM latex_mcp_oauth_project_comment_create_permissions WHERE grant_id = ?') : null;
  const historyPermission = standard ? db.prepare(
    'SELECT epoch FROM latex_mcp_oauth_project_history_permissions WHERE grant_id = ?') : null;
  const mutationPermission = standard ? db.prepare(
    'SELECT epoch FROM latex_mcp_oauth_project_mutation_permissions WHERE grant_id = ? AND scope = ?') : null;
  const recordsFor = record => record.project_scope ? projectCredentials : granularCredentials;
  const connection = standard && {
    startBudget: db.prepare('SELECT minute, starts FROM latex_mcp_oauth_start_budget WHERE resource = ?'),
    reserveStart: db.prepare(`INSERT INTO latex_mcp_oauth_start_budget (resource, minute, starts) VALUES (?, ?, ?)
      ON CONFLICT(resource) DO UPDATE SET minute = excluded.minute, starts = excluded.starts`),
  };
  // Freeze the common methods at consent, then pin the actual method in the
  // same transaction that issues the first token. Renewals cannot change it.
  const bindMethod = table => db.prepare(`UPDATE ${table} SET client_auth_method = ?
    WHERE grant_id = ? AND client_id = ? AND client_auth_method = ?`);
  const metadataClient = cimd && {
    granular: bindMethod('latex_mcp_oauth_grants'),
    project: bindMethod('latex_mcp_oauth_project_grants'),
    purge: db.prepare('DELETE FROM latex_mcp_oauth_assertion_ids WHERE expires_ms <= ?'),
    count: db.prepare('SELECT count(*) AS total FROM latex_mcp_oauth_assertion_ids'),
    remember: db.prepare('INSERT OR IGNORE INTO latex_mcp_oauth_assertion_ids (digest, expires_ms) VALUES (?, ?)'),
  };
  const purge = [db.prepare('DELETE FROM latex_mcp_oauth_intents WHERE expires_ms <= ?'),
    ...granularCredentials.purge, ...(standard ? [...projectCredentials.purge, replacements.purge] : [])];

  const allowRedirect = (clientId, redirectUri) => redirects.get(clientId)?.has(redirectUri) ?? cimd;

  function browserIntent(requestId, browserToken, time) {
    const current = validOpaque(requestId) && intent.get(digest(requestId), resource, time);
    if (!current || (current.client_metadata_name ? !cimd || redirects.has(current.client_id)
      : !redirects.get(current.client_id)?.has(current.redirect_uri))) fail('mcp-authorization-unavailable');
    const live = sessions.current(browserToken, time);
    if (!live) fail('sign-in-required');
    const { hash: sessionHash, checkpointOwner, accountId } = live;
    const principal = { accountId };
    if (current.session_hash !== null && (current.session_hash !== sessionHash || current.account_id !== principal.accountId)) fail('review-session-changed');
    return { current, principal, sessionHash, checkpointOwner };
  }

  function scopes(requested) {
    if (!standard) return requested === scope ? [scope] : [];
    if (requested === null) return [scope];
    const parts = typeof requested === 'string' ? requested.split(' ') : [];
    const supported = [scope, latexMcpOfflineScope, latexMcpProposeScope, latexMcpReplyScope, latexMcpCreateCommentScope,
      latexMcpProposeEvidenceScope, latexMcpReadCommentsScope, latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope];
    return parts.length <= supported.length && new Set(parts).size === parts.length && parts.includes(scope) &&
      parts.every(value => supported.includes(value)) ? parts : [];
  }

  function livePermissionEpoch(permission, grantId, epoch, ...bindings) {
    return epoch && permission?.get(grantId, ...bindings)?.epoch === epoch ? epoch : null;
  }

  function accessScope(proposes, proposesEvidence, readsComments, readsHistory, createsProjects, writesProjects, replies, createsComments) {
    let selected = scope;
    if (proposes) selected += ' ' + latexMcpProposeScope;
    if (proposesEvidence) selected += ' ' + latexMcpProposeEvidenceScope;
    if (readsComments) selected += ' ' + latexMcpReadCommentsScope;
    if (readsHistory) selected += ' ' + latexMcpHistoryScope;
    if (createsProjects) selected += ' ' + latexMcpProjectCreateScope;
    if (writesProjects) selected += ' ' + latexMcpProjectWriteScope;
    if (replies) selected += ' ' + latexMcpReplyScope;
    if (createsComments) selected += ' ' + latexMcpCreateCommentScope;
    return selected;
  }

  function issue(record, allowed, time, offline, { proposals = true, evidenceProposals = true, comments = true, history = true,
    projectCreate = true, projectWrite = true, replies = true, createComment = true } = {}) {
    const records = recordsFor(record);
    const accessToken = secret();
    const ends = Date.parse(allowed.expiresAt);
    const deadline = standard ? Math.min(ends, time + accessLifetime) : ends;
    const tokenHash = digest(accessToken);
    const binding = [record.grant_id, record.client_id, resource, record.redirect_uri];
    const tokenValues = [tokenHash, ...binding, deadline];
    const proposes = record.project_scope && allowed.allowProposals && proposals;
    const evidenceEpoch = record.project_scope && evidenceProposals
      ? livePermissionEpoch(evidenceProposalPermission, record.grant_id, record.evidence_proposal_epoch) : null;
    const commentsEpoch = record.project_scope && comments
      ? livePermissionEpoch(commentPermission, record.grant_id, record.comments_epoch) : null;
    const historyEpoch = record.project_scope && history && allowed.allowHistory
      ? livePermissionEpoch(historyPermission, record.grant_id, record.history_epoch) : null;
    const createEpoch = record.project_scope && projectCreate && allowed.allowProjectCreate
      ? livePermissionEpoch(mutationPermission, record.grant_id, record.project_create_epoch, latexMcpProjectCreateScope) : null;
    const writeEpoch = record.project_scope && projectWrite && allowed.allowProjectWrite
      ? livePermissionEpoch(mutationPermission, record.grant_id, record.project_write_epoch, latexMcpProjectWriteScope) : null;
    const replyEpoch = record.project_scope && replies && allowed.allowReviewReplies
      ? livePermissionEpoch(replyPermission, record.grant_id, record.reply_epoch) : null;
    const commentCreateEpoch = record.project_scope && createComment && allowed.allowCreateComment
      ? livePermissionEpoch(commentCreatePermission, record.grant_id, record.comment_create_epoch) : null;
    const permissionEpochs = [evidenceEpoch, commentsEpoch, historyEpoch, createEpoch, writeEpoch, replyEpoch, commentCreateEpoch];
    if (record.project_scope) tokenValues.push(Number(Boolean(proposes)), ...permissionEpochs);
    records.createToken.run(...tokenValues);
    const result = { access_token: accessToken, token_type: 'Bearer', scope: accessScope(proposes, ...permissionEpochs),
      expires_in: Math.floor((deadline - time) / 1000) };
    if (offline) {
      result.refresh_token = secret();
      result.scope += ' ' + latexMcpOfflineScope;
      const refreshValues = [digest(result.refresh_token), ...binding];
      if (record.project_scope) refreshValues.push(...permissionEpochs);
      records.createRefresh.run(...refreshValues);
    }
    return { result, tokenHash, deadline };
  }

  function codeRecord({ clientId, resource: target, redirectUri, code: authorizationCode, codeVerifier }, time) {
    if (target !== resource) fail('mcp-invalid-grant', 'resource');
    if (!validOpaque(authorizationCode)) fail('mcp-invalid-grant', 'code-format');
    if (typeof codeVerifier !== 'string' || !verifier.test(codeVerifier)) fail('mcp-invalid-grant', 'verifier-format');
    const codeHash = digest(authorizationCode);
    const record = granularCredentials.code.get(codeHash, time) ?? projectCredentials?.code.get(codeHash, time) ??
      (replacements && replacements.code.get(codeHash, time));
    if (!record) fail('mcp-invalid-grant', 'code-unavailable');
    if (clientId !== null && record.client_id !== clientId) fail('mcp-invalid-grant', 'client');
    if (record.resource !== resource) fail('mcp-invalid-grant', 'resource');
    if (record.redirect_uri !== redirectUri) fail('mcp-invalid-grant', redirectUri ? 'callback' : 'callback-omitted');
    if (!timingSafeEqual(Buffer.from(record.challenge), Buffer.from(digest(codeVerifier)))) fail('mcp-invalid-grant', 'verifier');
    return record;
  }

  function requireClient(record, time, authenticated) {
    if (!allowRedirect(record.client_id, record.redirect_uri)) fail('mcp-invalid-grant');
    if (!redirects.has(record.client_id)) {
      const current = readClientMetadata(record.client_id, record.grant_id, time);
      if (!current || authenticated?.clientId !== record.client_id || authenticated.authMethod !== current.authMethod) fail('mcp-invalid-grant');
    }
  }

  function pinClientMethod(record, authenticated) {
    if (!authenticated || !authenticated.authMethod.includes(' ')) return;
    if (!authenticated.authMethod.split(' ').includes(authenticated.selectedMethod)) fail('mcp-invalid-grant');
    const statement = record.project_scope ? metadataClient.project : metadataClient.granular;
    if (!statement.run(authenticated.selectedMethod, record.grant_id, record.client_id, authenticated.authMethod).changes) {
      fail('mcp-invalid-grant');
    }
  }

  function projectEpochs(selection, grantId) {
    return {
      evidence_proposal_epoch: selection.allowEvidenceProposals ? evidenceProposalPermission.get(grantId)?.epoch ?? null : null,
      comments_epoch: selection.allowComments ? commentPermission.get(grantId)?.epoch ?? null : null,
      history_epoch: selection.allowHistory ? historyPermission.get(grantId)?.epoch ?? null : null,
      project_create_epoch: selection.allowProjectCreate ? mutationPermission.get(grantId, latexMcpProjectCreateScope)?.epoch ?? null : null,
      project_write_epoch: selection.allowProjectWrite ? mutationPermission.get(grantId, latexMcpProjectWriteScope)?.epoch ?? null : null,
      reply_epoch: selection.allowReviewReplies ? replyPermission.get(grantId)?.epoch ?? null : null,
      comment_create_epoch: selection.allowCreateComment ? commentCreatePermission.get(grantId)?.epoch ?? null : null,
    };
  }

  function approvedSelection(current, { taskIds, projectIds, sourceFileIndexes, allProjects, allowProposals, allowEvidence, allowWorkingDraft,
    allowEvidenceProposals, allowComments, allowHistory, allowProjectCreate, allowProjectWrite, allowReviewReplies, allowCreateComment }, workflowOffer) {
    if ([allProjects, allowProposals, allowEvidence, allowWorkingDraft, allowEvidenceProposals, allowComments, allowHistory,
      allowProjectCreate, allowProjectWrite, allowReviewReplies, allowCreateComment]
        .some(flag => typeof flag !== 'boolean')) {
      fail('mcp-grant-input');
    }
    if (standard && current.offered_projects !== null) {
      const offered = JSON.parse(current.offered_projects);
      // A runtime without these permissions may rebind the browser confirmation during a rollback.
      const mutationOffered = current.project_mutation_confirmation_hash === current.confirmation_hash;
      if (!validMcpOAuthProjects(projectIds, allProjects ? 0 : 1, maxMcpOAuthProjects) ||
          (allProjects ? projectIds.length !== 0 || !current.allow_all_projects : projectIds.some(id => !offered.includes(id))) ||
          (allowProposals && !current.allow_project_proposals) ||
          (allowEvidenceProposals && !current.allow_project_evidence_proposals) ||
          (allowComments && !current.allow_project_comments) ||
          (allowHistory && (allProjects || !current.allow_project_history)) ||
          (allowProjectCreate && (!allProjects || !mutationOffered || !current.allow_project_create)) ||
          (allowProjectWrite && (!mutationOffered || !current.allow_project_write)) ||
          (allowReviewReplies && !workflowOffer?.allowReviewReplies) ||
          (allowCreateComment && workflowOffer?.allowCreateComment !== true) ||
          (allowWorkingDraft && (allProjects || !current.allow_project_working_draft)) ||
          (taskIds !== undefined && (!Array.isArray(taskIds) || taskIds.length)) ||
          !Array.isArray(sourceFileIndexes) || sourceFileIndexes.length) fail('mcp-grant-input');
      return { projectIds, allProjects, allowProposals, allowEvidence, allowWorkingDraft, allowEvidenceProposals, allowComments, allowHistory,
        allowProjectCreate, allowProjectWrite, allowReviewReplies, ...(allowCreateComment && { allowCreateComment }) };
    }
    const offered = JSON.parse(current.offered_tasks);
    const offeredFiles = standard ? JSON.parse(current.offered_files ?? '[]') : [];
    if (projectIds !== undefined || allProjects || allowProposals || allowEvidence || allowWorkingDraft || allowEvidenceProposals ||
        allowComments || allowHistory || allowProjectCreate || allowProjectWrite || allowReviewReplies || allowCreateComment || !current.project_id ||
        !Array.isArray(taskIds) || !Array.isArray(sourceFileIndexes) ||
        (!taskIds.length && !sourceFileIndexes.length) || taskIds.length > maxProjectHostTasks || !taskIds.every(id => offered.includes(id)) ||
        sourceFileIndexes.length > offeredFiles.length || new Set(sourceFileIndexes).size !== sourceFileIndexes.length ||
        sourceFileIndexes.some(index => !Number.isSafeInteger(index) || index < 0 || index >= offeredFiles.length)) fail('mcp-grant-input');
    return { projectId: current.project_id, taskIds, sourceFiles: sourceFileIndexes.map(index => offeredFiles[index]) };
  }

  function observeProjectConnection(stamp, accessToken, target, approvedGrantId) {
    if (!stamp || target !== resource || !validOpaque(accessToken)) return;
    try {
      const time = now();
      const tracksUsage = stamp === projectUsage;
      if (tracksUsage && recentUsage.get(approvedGrantId) > time - connectionObservationIntervalMs) return;
      const observed = withoutWriterWait(() => {
        const tokenHash = digest(accessToken);
        const grantId = approvedGrantId ?? projectCredentials.token.get(tokenHash, resource, time)?.grant_id;
        if (!grantId) return;
        const last = stamp.last.get(grantId)?.time;
        if (last > time - connectionObservationIntervalMs) return last;
        return transaction('BEGIN IMMEDIATE', () => {
          const currentTime = now();
          const current = projectCredentials.token.get(tokenHash, resource, currentTime);
          if (current?.grant_id !== grantId || !allowRedirect(current.client_id, current.redirect_uri) ||
              !hasApprovedScope(read(current.client_id, current.grant_id, currentTime))) return;
          if (stamp.mark.run(grantId, currentTime, connectionObservationIntervalMs).changes) return currentTime;
          return stamp.last.get(grantId)?.time;
        });
      });
      // Cache only persisted timestamps. A busy write can be retried by the next successful call.
      if (tracksUsage && observed !== undefined) {
        if (recentUsage.size >= recentConnectionUsageLimit && !recentUsage.has(approvedGrantId)) {
          recentUsage.delete(recentUsage.keys().next().value);
        }
        recentUsage.set(approvedGrantId, observed);
      }
    } catch {
      // Optional status history cannot block a tool or fail an already completed response.
    }
  }

  return {
    start({ clientId, redirectUri, resource: target, scope: requestedScope = null, responseType, codeChallenge, codeChallengeMethod, state = null }, client, { clientAddress, accountId } = {}) {
      const requested = scopes(requestedScope);
      const fromMetadata = cimd && !redirects.has(clientId) && client?.clientId === clientId && client.redirectUris.has(redirectUri);
      const offline = requested.includes(latexMcpOfflineScope);
      if ((!fromMetadata && !redirects.get(clientId)?.has(redirectUri)) || (fromMetadata && offline && !client.canRefresh) ||
          target !== resource || !requested.length ||
          responseType !== 'code' || codeChallengeMethod !== 'S256' || !validOpaque(codeChallenge) || Buffer.from(codeChallenge, 'base64url').toString('base64url') !== codeChallenge ||
          (state !== null && (typeof state !== 'string' || state.length > 2048 || /[^\x20-\x7e]/u.test(state)))) fail('mcp-authorization-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        if (standard) {
          const rateTime = rateNow();
          const budget = minuteRateBudget(connection.startBudget.get(resource), rateTime, ratePolicy.oauth);
          // A pending intent must survive sign-in, but anonymous requests cannot
          // use the final quarter of the per-resource admission budget.
          const anonymous = !accountId && sourceRate('oauth-anonymous', resource, rateTime,
            [[authRateMinute, Math.max(1, Math.floor(ratePolicy.oauth * 0.75))]]);
          const addressRate = sourceRate('oauth-ip:' + resource, clientAddress, rateTime, [[authRateMinute, ratePolicy.oauthPerIp]]);
          const accountRate = sourceRate('oauth-account:' + resource, accountId, rateTime, [[authRateMinute, ratePolicy.oauthPerAccount]]);
          const retryAfterSeconds = Math.max(budget.retryAfterSeconds, anonymous?.retryAfterSeconds ?? 0, addressRate?.retryAfterSeconds ?? 0,
            accountRate?.retryAfterSeconds ?? 0);
          if (retryAfterSeconds) throw Object.assign(new Error('mcp-oauth-start-limit'), {
            code: 'mcp-oauth-start-limit', retryAfterSeconds,
          });
          connection.reserveStart.run(resource, budget.minute, budget.starts + 1);
          if (anonymous) anonymous.record();
          addressRate?.record();
          accountRate?.record();
        }
        for (const statement of purge) statement.run(time);
        const requestId = secret();
        const parameters = [digest(requestId), clientId, resource, redirectUri, codeChallenge, state, time + pendingLifetime];
        if (standard) parameters.push(Number(offline), fromMetadata ? client.name : null, fromMetadata ? (client.authMethods ?? [client.authMethod]).join(' ') : null);
        createIntent.run(...parameters);
        return { requestId, expiresAt: new Date(time + pendingLifetime).toISOString() };
      });
    },
    open(requestId, browserToken, offer = null) {
      return transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        const { current, principal, sessionHash } = browserIntent(requestId, browserToken, time);
        const projectOffer = standard && offer !== null && Object.hasOwn(offer, 'projectIds');
        const ids = projectOffer ? [] : offer?.taskIds ?? [];
        if (projectOffer) {
          if (!validMcpOAuthProjects(offer.projectIds, 0, maxOfferedMcpOAuthProjects) ||
              (offer.allowAllProjects !== undefined && typeof offer.allowAllProjects !== 'boolean') ||
              (offer.allowProposals !== undefined && typeof offer.allowProposals !== 'boolean') ||
              (offer.allowEvidenceProposals !== undefined && typeof offer.allowEvidenceProposals !== 'boolean') ||
              (offer.allowComments !== undefined && typeof offer.allowComments !== 'boolean') ||
              (offer.allowHistory !== undefined && typeof offer.allowHistory !== 'boolean') ||
              (offer.allowProjectCreate !== undefined && typeof offer.allowProjectCreate !== 'boolean') ||
              (offer.allowProjectWrite !== undefined && typeof offer.allowProjectWrite !== 'boolean') ||
              (offer.allowReviewReplies !== undefined && typeof offer.allowReviewReplies !== 'boolean') ||
              (offer.allowCreateComment !== undefined && typeof offer.allowCreateComment !== 'boolean') ||
              (offer.allowWorkingDraft !== undefined && typeof offer.allowWorkingDraft !== 'boolean')) fail('mcp-grant-input');
          for (const projectId of offer.projectIds) projectAccess(principal.accountId, projectId);
        } else if (offer !== null) {
          if (typeof offer.projectId !== 'string' || !Array.isArray(offer.taskIds) || ids.length > maxOfferedTasks ||
              !ids.every(id => Number.isSafeInteger(id) && id > 0) || new Set(ids).size !== ids.length) fail('mcp-grant-input');
          ownerAccess(principal.accountId, offer.projectId);
          if (!ids.every(id => task.get(offer.projectId, id))) fail('mcp-grant-task-unavailable');
        }
        const projectId = projectOffer ? null : offer?.projectId ?? null;
        const offeredTaskIds = ids.filter(id => taskAllowsAi.get(projectId, id));
        const sourceFiles = standard && projectId ? listFileChoices(projectId) : [];
        const confirmation = secret();
        const confirmationHash = digest(confirmation);
        const allowProjectCreate = projectOffer && offer.allowAllProjects === true && offer.allowProjectCreate === true;
        const allowProjectWrite = projectOffer && offer.allowProjectWrite === true;
        const allowReviewReplies = projectOffer && offer.allowReviewReplies === true;
        const allowCreateComment = projectOffer && offer.allowCreateComment === true;
        const replacementGrants = projectOffer ? replacementOffers(principal.accountId, current.client_id, current.client_auth_method, time) : [];
        // The versioned workflow choices must come from the form with this confirmation.
        const workflowOffer = allowReviewReplies || allowCreateComment || replacementGrants.length
          ? JSON.stringify({ confirmationHash, allowReviewReplies, ...(allowCreateComment && { allowCreateComment }),
            replacementGrantIds: replacementGrants.map(({ grantId }) => grantId) }) : null;
        const values = [principal.accountId, sessionHash, confirmationHash, projectId, JSON.stringify(offeredTaskIds)];
        if (standard) values.push(JSON.stringify(sourceFiles), projectOffer ? JSON.stringify(offer.projectIds) : null,
          Number(projectOffer && offer.allowAllProjects === true), Number(projectOffer && offer.allowProposals === true),
          Number(projectOffer && offer.allowWorkingDraft === true), Number(projectOffer && offer.allowEvidenceProposals === true),
          Number(projectOffer && offer.allowComments === true), Number(projectOffer && offer.allowHistory === true),
          Number(allowProjectCreate), Number(allowProjectWrite), allowProjectCreate || allowProjectWrite ? confirmationHash : null, workflowOffer);
        bind.run(...values, current.digest);
        return { clientId: current.client_id, redirectUri: current.redirect_uri, resource, scope, confirmation,
          ...(projectOffer ? { projectIds: offer.projectIds } : { projectId, taskIds: offeredTaskIds }),
          ...(allowProjectCreate && { allowProjectCreate }), ...(allowProjectWrite && { allowProjectWrite }),
          ...(allowReviewReplies && { allowReviewReplies }), ...(allowCreateComment && { allowCreateComment }),
          ...(replacementGrants.length && { replacementGrants }),
          expiresAt: new Date(current.expires_ms).toISOString(),
          ...(current.client_metadata_name && { clientMetadataName: current.client_metadata_name }),
          ...(sourceFiles.length > 0 && { sourceFiles: sourceFiles.map(({ path }) => path) }),
          ...(standard && { offlineAccess: Boolean(current.offline_access) }) };
      });
    },
    decide(requestId, browserToken, { confirmation, decision, taskIds, projectIds, allProjects = false, allowProposals = false,
      allowEvidence = false, allowWorkingDraft = false, allowEvidenceProposals = false, allowComments = false, allowHistory = false,
      allowProjectCreate = false, allowProjectWrite = false, allowReviewReplies = false, allowCreateComment = false,
      replaceGrantId = null, sourceFileIndexes = [] }) {
      return transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        const { current, principal, sessionHash, checkpointOwner } = browserIntent(requestId, browserToken, time);
        if (!validOpaque(confirmation) || current.confirmation_hash !== digest(confirmation) || current.session_hash !== sessionHash) fail('mcp-confirmation-required');
        const callback = { redirectUri: current.redirect_uri, state: current.state };
        if (decision === 'deny' || decision === 'cancel') {
          consumeIntent.run(current.digest);
          return decision === 'deny' ? { ...callback, error: 'access_denied' } : { canceled: true };
        }
        if (decision !== 'approve') fail('mcp-grant-input');
        const workflow = JSON.parse(current.project_workflow_offer ?? 'null');
        const workflowOffer = workflow?.confirmationHash === current.confirmation_hash ? workflow : null;
        const selection = approvedSelection(current, { taskIds, projectIds, sourceFileIndexes, allProjects, allowProposals,
          allowEvidence, allowWorkingDraft, allowEvidenceProposals, allowComments, allowHistory, allowProjectCreate, allowProjectWrite,
          allowReviewReplies, allowCreateComment }, workflowOffer);
        const authorizationCode = secret();
        if (replaceGrantId !== null) {
          const previous = selection.projectIds && workflowOffer?.replacementGrantIds.includes(replaceGrantId) &&
            canReplace(principal.accountId, current.client_id, current.client_auth_method, time, replaceGrantId);
          if (!previous) fail('mcp-grant-input');
          for (const id of selection.projectIds) {
            if (selection.allowHistory) ownerAccess(principal.accountId, id);
            else projectAccess(principal.accountId, id, selection.allowWorkingDraft);
          }
          replacements.create.run(digest(authorizationCode), replaceGrantId, current.client_id, resource, current.redirect_uri, current.challenge,
            principal.accountId, sessionHash, current.expires_ms, Math.min(current.expires_ms, time + codeLifetime), current.offline_access,
            JSON.stringify(selection), current.client_metadata_name, previous.client_auth_method);
          consumeIntent.run(current.digest);
          return { ...callback, code: authorizationCode };
        }
        const grant = approve({ requestId, requestExpiresAt: current.expires_ms, checkpointOwner, clientId: current.client_id,
          ...selection }, () => ({ ...principal, checkpointOwner }), Boolean(current.offline_access),
          current.client_metadata_name && { name: current.client_metadata_name, authMethod: current.client_auth_method });
        const parameters = [digest(authorizationCode), grant.grantId, current.client_id, resource, current.redirect_uri, current.challenge,
          principal.accountId, sessionHash, time + codeLifetime];
        if (standard) parameters.push(current.offline_access);
        const records = selection.projectIds ? projectCredentials : granularCredentials;
        if (selection.projectIds) {
          const epochs = projectEpochs(selection, grant.grantId);
          parameters.push(...projectPermissionEpochColumns.map(column => epochs[column]));
        }
        records.createCode.run(...parameters);
        consumeIntent.run(current.digest);
        return { ...callback, code: authorizationCode };
      });
    },
    metadataForToken(input, grantType) {
      const { clientId, resource: target, refreshToken } = input;
      if (!metadataClient || target !== resource) fail('mcp-invalid-grant', 'resource');
      return transaction('BEGIN', () => {
        const time = now();
        const refreshHash = validOpaque(refreshToken) && digest(refreshToken);
        const record = grantType === 'authorization_code' ? codeRecord(input, time) : refreshHash &&
          (granularCredentials.refreshForResource.get(refreshHash, resource) ?? projectCredentials.refreshForResource.get(refreshHash, resource));
        if (!record || (clientId !== null && clientId !== record.client_id) || redirects.has(record.client_id)) fail('mcp-invalid-grant');
        const current = readClientMetadata(record.client_id, record.grant_id, time);
        if (!current) fail('mcp-invalid-grant');
        return { clientId: record.client_id, redirectUri: record.redirect_uri, authMethod: current.authMethod, grantId: record.grant_id };
      });
    },
    withdrawMetadataRefresh({ clientId, grantId }) {
      if (!metadataClient || redirects.has(clientId)) return;
      transaction('BEGIN IMMEDIATE', () => {
        granularCredentials.withdrawRefresh.run(grantId, clientId, resource);
        projectCredentials.withdrawRefresh.run(grantId, clientId, resource);
      });
    },
    consumeAssertionId({ clientId, jti, expiresAt }) {
      if (!metadataClient) return false;
      return transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        if (expiresAt <= time || expiresAt > time + 10 * 60_000) return false;
        metadataClient.purge.run(time);
        if (metadataClient.count.get().total >= 8_192) fail('mcp-client-metadata-unavailable');
        return Boolean(metadataClient.remember.run(digest(JSON.stringify([clientId, jti])), expiresAt).changes);
      });
    },
    exchange(input, authenticated) {
      const result = transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        const record = codeRecord(input, time);
        const records = recordsFor(record);
        if (input.clientId !== record.client_id) fail('mcp-invalid-grant');
        requireClient(record, time, authenticated);
        if (record.replaces_grant_id && !record.consumed_token_hash) {
          if (session.get(record.session_hash, time)?.accountId !== record.account_id) fail('mcp-invalid-grant');
          const selection = JSON.parse(record.selection);
          const allowed = completeReplacement(record, selection, time);
          const issuedRecord = { ...record, grant_id: allowed.grantId, ...projectEpochs(selection, allowed.grantId) };
          pinClientMethod(issuedRecord, authenticated);
          const { result, tokenHash, deadline } = issue(issuedRecord, allowed, time, Boolean(record.offline_access));
          replacements.consume.run(allowed.grantId, tokenHash, deadline, record.digest);
          return result;
        }
        const allowed = read(record.client_id, record.grant_id, time);
        if (!hasApprovedScope(allowed)) fail('mcp-invalid-grant');
        if (record.consumed_token_hash) {
          if (record.offline_access) retire(record.grant_id);
          else records.withdrawReplay.run(record.consumed_token_hash);
          return null;
        }
        if (session.get(record.session_hash, time)?.accountId !== record.account_id) fail('mcp-invalid-grant');
        pinClientMethod(record, authenticated);
        const { result, tokenHash, deadline } = issue(record, allowed, time, Boolean(record.offline_access));
        records.consumeCode.run(tokenHash, deadline, record.digest);
        return result;
      });
      if (!result) fail('mcp-invalid-grant');
      return result;
    },
    refresh({ clientId, resource: target, refreshToken: secretValue, scope: requestedScope = null }, authenticated) {
      const requested = scopes(requestedScope);
      if (!standard || target !== resource || !validOpaque(secretValue) ||
          (requestedScope !== null && !requested.includes(latexMcpOfflineScope))) fail('mcp-invalid-grant');
      const result = transaction('BEGIN IMMEDIATE', () => {
        const time = now();
        const refreshHash = digest(secretValue);
        const record = granularCredentials.refresh.get(refreshHash, clientId, resource) ?? projectCredentials.refresh.get(refreshHash, clientId, resource);
        if (!record) fail('mcp-invalid-grant');
        requireClient(record, time, authenticated);
        const allowed = read(clientId, record.grant_id, time);
        if (!hasApprovedScope(allowed)) fail('mcp-invalid-grant');
        if (record.used) {
          retire(record.grant_id);
          return null;
        }
        if (allowed.projectIds) {
          projectCredentials.consumeRefresh.run(time, record.digest);
          // A rolling connection retains a bounded replay history. Pruned digests never become valid again.
          projectCredentials.pruneRefresh.run(record.grant_id, time - mcpOAuthOfflineLifetimeMs);
          return issue(record, renewProjects(allowed, time), time, true, {
            proposals: requestedScope === null || requested.includes(latexMcpProposeScope),
            evidenceProposals: requestedScope === null || requested.includes(latexMcpProposeEvidenceScope),
            comments: requestedScope === null || requested.includes(latexMcpReadCommentsScope),
            history: requestedScope === null || requested.includes(latexMcpHistoryScope),
            projectCreate: requestedScope === null || requested.includes(latexMcpProjectCreateScope),
            projectWrite: requestedScope === null || requested.includes(latexMcpProjectWriteScope),
            replies: requestedScope === null || requested.includes(latexMcpReplyScope),
            createComment: requestedScope === null || requested.includes(latexMcpCreateCommentScope),
          }).result;
        }
        granularCredentials.consumeRefresh.run(record.digest);
        return issue(record, allowed, time, true).result;
      });
      if (!result) fail('mcp-invalid-grant');
      return result;
    },
    observeConnectionVerification(accessToken, target) {
      observeProjectConnection(projectVerifications, accessToken, target);
    },
    observeConnectionUse(accessToken, target, grantId) {
      if (typeof grantId === 'string' && grantId) observeProjectConnection(projectUsage, accessToken, target, grantId);
    },
    authenticate(accessToken, target, use = allowed => allowed, mutating = false) {
      if (target !== resource || !validOpaque(accessToken)) return null;
      return transaction(mutating ? 'BEGIN IMMEDIATE' : 'BEGIN', () => {
        const time = now();
        const tokenHash = digest(accessToken);
        const record = granularCredentials.token.get(tokenHash, resource, time) ?? projectCredentials?.token.get(tokenHash, resource, time);
        if (!record || !allowRedirect(record.client_id, record.redirect_uri)) return null;
        const allowed = read(record.client_id, record.grant_id, time);
        if (!allowed) return null;
        const { allowProposals, allowEvidenceProposals, allowComments, allowHistory, allowProjectCreate, allowProjectWrite,
          allowReviewReplies, allowCreateComment, ...selection } = allowed;
        const proposes = Boolean(allowProposals && record.allow_proposals);
        const proposesEvidence = Boolean(allowEvidenceProposals &&
          livePermissionEpoch(evidenceProposalPermission, record.grant_id, record.evidence_proposal_epoch));
        const readsComments = Boolean(allowComments && livePermissionEpoch(commentPermission, record.grant_id, record.comments_epoch));
        const readsHistory = Boolean(allowHistory && livePermissionEpoch(historyPermission, record.grant_id, record.history_epoch));
        const createsProjects = Boolean(allowProjectCreate &&
          livePermissionEpoch(mutationPermission, record.grant_id, record.project_create_epoch, latexMcpProjectCreateScope));
        const writesProjects = Boolean(allowProjectWrite &&
          livePermissionEpoch(mutationPermission, record.grant_id, record.project_write_epoch, latexMcpProjectWriteScope));
        const replies = Boolean(allowReviewReplies && livePermissionEpoch(replyPermission, record.grant_id, record.reply_epoch));
        const createsComments = Boolean(allowCreateComment &&
          livePermissionEpoch(commentCreatePermission, record.grant_id, record.comment_create_epoch));
        if (mutating === latexMcpCompileRequestWrite) {
          if (allowed.allProjects || !Array.isArray(allowed.projectIds)) return null;
        } else if (mutating === 'record-citation-read') {
          if (!allowed.allProjects && !Array.isArray(allowed.projectIds)) return null;
        } else if (mutating === latexMcpReadActivityWrite) {
          if (!standard || (!allowed.allProjects && !Array.isArray(allowed.projectIds))) return null;
        } else if (mutating === latexMcpCompileSummaryRead) {
          if (!allowed.allProjects && !Array.isArray(allowed.projectIds)) return null;
        } else if (mutating === latexMcpProjectCreateScope) {
          if (!createsProjects) return null;
        } else if (mutating === latexMcpProjectWriteScope) {
          if (!writesProjects) return null;
        } else if (mutating === latexMcpReplyScope) {
          if (!replies) return null;
        } else if (mutating === latexMcpCreateCommentScope) {
          if (!createsComments) return null;
        } else if (mutating === 'propose-evidence' ? !proposesEvidence : mutating && !proposes) return null;
        const current = { ...selection, clientId: record.client_id,
          ...(proposes && { allowProposals: true }), ...(proposesEvidence && { allowEvidenceProposals: true }),
          ...(readsComments && { allowComments: true }), ...(readsHistory && { allowHistory: true }),
          ...(createsProjects && { allowProjectCreate: true }), ...(writesProjects && { allowProjectWrite: true }),
          ...(replies && { allowReviewReplies: true }),
          ...(createsComments && { allowCreateComment: true }),
          scope: accessScope(proposes, proposesEvidence, readsComments, readsHistory, createsProjects, writesProjects, replies, createsComments) };
        if (mutating !== latexMcpProjectCreateScope || !standard || !current.allProjects) return use(current);
        currentCreateApprovals.set(current, { db, approval: Object.freeze({ accountId: current.accountId,
          grantId: record.grant_id, clientId: record.client_id, resource, epoch: record.project_create_epoch }) });
        try { return use(current); }
        finally { currentCreateApprovals.delete(current); }
      });
    },
  };
}
