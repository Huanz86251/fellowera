import { latexMcpOAuthApprovalReference, latexMcpProjectWriterReference, latexMcpReadActivityConnectionId, validMcpOAuthProjects } from './latex-account-mcp-authorization.mjs';
import { accountProjectMemberId, prepareAccountDisplayName } from './latex-account-sessions.mjs';
import { proposalDisplayName } from '../src/latex/accountAiTasks.js';

const tables = {
  oauth: 'latex_mcp_oauth_project_limits',
  personal: 'latex_mcp_personal_project_limits',
};

// Limits survive refresh and changes to project selection. They never grant access to a project.
function limitsSchema(table, parent) {
  return `
    CREATE TABLE IF NOT EXISTS ${table} (
      grant_id TEXT NOT NULL REFERENCES ${parent} ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
      owner_mode TEXT NOT NULL CHECK (owner_mode IN ('edit', 'comment')),
      member_mode TEXT NOT NULL CHECK (member_mode IN ('edit', 'comment')),
      PRIMARY KEY (grant_id, project_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ${table}_project ON ${table}(project_id);
  `;
}

export function latexProjectAppSchema(oauth, personal) {
  return (oauth ? limitsSchema(tables.oauth, 'latex_mcp_oauth_project_grants(grant_id)') + `
    CREATE TRIGGER IF NOT EXISTS latex_mcp_clear_project_limits AFTER UPDATE OF revoked ON latex_mcp_oauth_project_grants
    WHEN NEW.revoked = 1 BEGIN DELETE FROM ${tables.oauth} WHERE grant_id = NEW.grant_id; END;
  ` : '') + (personal ? limitsSchema(tables.personal, 'latex_mcp_personal_tokens(id)') : '');
}

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

const validMode = mode => mode === 'comment' || mode === 'edit';

function modes({ owner_mode: ownerMode = 'edit', member_mode: memberMode = 'edit' } = {}, ownsProject) {
  if (!validMode(ownerMode) || !validMode(memberMode)) fail('access-denied');
  const mode = ownerMode === 'comment' || memberMode === 'comment' ? 'comment' : 'edit';
  // A member taking ownership can manage both of the limits already on their own connection.
  return ownsProject ? { ownerMode: mode, memberMode: 'edit', mode } : { ownerMode, memberMode, mode };
}

function limits(db, table) {
  const read = db.prepare(`SELECT owner_mode, member_mode FROM ${table} WHERE grant_id = ? AND project_id = ?`);
  const remove = db.prepare(`DELETE FROM ${table} WHERE grant_id = ? AND project_id = ?`);
  const write = db.prepare(`INSERT INTO ${table} (grant_id, project_id, owner_mode, member_mode) VALUES (?, ?, ?, ?)
    ON CONFLICT(grant_id, project_id) DO UPDATE SET owner_mode = excluded.owner_mode, member_mode = excluded.member_mode`);
  return {
    read: (grantId, projectId, ownsProject) => modes(read.get(grantId, projectId), ownsProject),
    save(grantId, projectId, { ownerMode, memberMode }) {
      if (ownerMode === 'edit' && memberMode === 'edit') remove.run(grantId, projectId);
      else write.run(grantId, projectId, ownerMode, memberMode);
    },
  };
}

export function prepareLatexProjectApps(db, { transaction, memberAccess, now, grants, personal }) {
  const stores = {
    oauth: grants?.projectAppsFor && limits(db, tables.oauth),
    personal: personal && limits(db, tables.personal),
  };
  const names = prepareAccountDisplayName(db);
  const participants = db.prepare(`SELECT account_id, role FROM latex_project_members
    WHERE project_id = ? AND account_id <> ? AND role IN ('editor', 'viewer') ORDER BY account_id`);

  // Called only after resolving the approved project in this credential's current transaction.
  function mcpProjectAppModes(current, projectId) {
    if (!db.isTransaction) throw new TypeError('App limits require the current authorization transaction.');
    const store = stores[Array.isArray(current?.permissions) ? 'personal' : 'oauth'];
    if (!store || !current?.grantId || !current.accountId || !projectId) fail('access-denied');
    const { role } = memberAccess(current.accountId, projectId);
    return store.read(current.grantId, projectId, role === 'owner');
  }

  function projectApps(principal, projectId, clientName, change) {
    if (!principal?.accountId || principal.projectId !== undefined) fail('access-denied');
    if (!validMcpOAuthProjects([projectId], 1, 1)) fail('project-app-input');
    const { accountId } = principal;
    const { role } = memberAccess(accountId, projectId);
    const owner = role === 'owner';
    const people = [{ account_id: accountId, role }, ...(owner ? participants.all(projectId, accountId) : [])];
    const time = now();
    const apps = [];
    let matched = false;
    for (const { account_id: member, role: memberRole } of people) {
      const mine = member === accountId;
      const editable = memberRole === 'owner' || memberRole === 'editor';
      const memberId = accountProjectMemberId(projectId, member);
      const displayName = proposalDisplayName(names?.get(member)?.displayName);
      for (const [kind, source] of [['oauth', grants], ['personal', personal]]) {
        if (!stores[kind]) continue;
        for (const approval of source.projectAppsFor(member, projectId, time)) {
          const { grantId } = approval;
          const name = proposalDisplayName(kind === 'oauth' ? clientName?.(approval) : approval.name) || 'FellowEra client';
          const id = latexMcpReadActivityConnectionId(projectId, latexMcpProjectWriterReference(kind, grantId));
          const store = stores[kind];
          let current = store.read(grantId, projectId, memberRole === 'owner');
          if (change?.id === id) {
            if (matched || (!owner && !mine)) fail('access-denied');
            matched = true;
            const field = owner ? 'ownerMode' : 'memberMode';
            if (change.expectedMode !== current[field]) fail('project-app-conflict', current);
            store.save(grantId, projectId, { ...current, [field]: change.mode });
            current = store.read(grantId, projectId, memberRole === 'owner');
          }
          // Return only this project's public identity and capabilities before applying the two limits.
          apps.push({ id, kind, name, memberId, displayName, role: memberRole, mine, ...current,
            ...(kind === 'oauth' && { approvalReference: latexMcpOAuthApprovalReference(grantId) }),
            canEditFiles: editable && approval.canEditFiles, canSubmitProposal: editable && approval.canSubmitProposal,
            canCreateComment: editable && approval.canCreateComment, canReplyToComment: editable && approval.canReplyToComment,
            canReplyToReview: editable && approval.canReplyToReview });
        }
      }
    }
    if (change && !matched) fail('access-denied');
    return { projectId, role, apps };
  }

  return {
    mcpProjectAppModes,
    mcpProjectAppMode: (current, projectId) => mcpProjectAppModes(current, projectId).mode,
    listProjectApps(principal, projectId, clientName) {
      return transaction('BEGIN', () => projectApps(principal, projectId, clientName));
    },
    setProjectAppMode(principal, projectId, input, clientName) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
          typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(input.id) ||
          !validMode(input.mode) || !validMode(input.expectedMode)) fail('project-app-input');
      return transaction('BEGIN IMMEDIATE', () => projectApps(principal, projectId, clientName, input));
    },
  };
}
