import { randomBytes } from 'node:crypto';
import { mcpTaskThreadsAllowAi } from './latex-cloud-reviews.mjs';

const lifetimeMs = 8 * 60 * 60 * 1_000;
export const maxProjectHostTasks = 20;

export const projectHostSchema = `
  CREATE TABLE IF NOT EXISTS latex_ai_project_hosts (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id),
    grantor_id TEXT NOT NULL,
    audience TEXT NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    expires_ms INTEGER NOT NULL,
    scope_version INTEGER NOT NULL DEFAULT 1 CHECK (scope_version > 0)
  );
  CREATE TABLE IF NOT EXISTS latex_ai_project_host_tasks (
    project_id TEXT NOT NULL REFERENCES latex_ai_project_hosts(project_id) ON DELETE CASCADE,
    task_id INTEGER NOT NULL,
    claimed_at TEXT,
    claimed_revision INTEGER,
    review_cursor INTEGER,
    PRIMARY KEY (project_id, task_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS latex_ai_project_host_transfer AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN
    DELETE FROM latex_ai_project_hosts WHERE project_id = OLD.id;
  END;
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function parseAction(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('ai-task-input');
  const { type, grantId, scopeVersion, taskIds } = input;
  if (grantId !== null && (typeof grantId !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(grantId))) fail('ai-task-input');
  if (!Number.isSafeInteger(scopeVersion) || scopeVersion < 0) fail('ai-task-input');
  if (type === 'revoke' && Object.keys(input).length === 3) return { type, grantId, scopeVersion };
  if (!['issue', 'update'].includes(type) || Object.keys(input).length !== 4 || !Array.isArray(taskIds) ||
      taskIds.length > maxProjectHostTasks || (type === 'issue' && !taskIds.length) || new Set(taskIds).size !== taskIds.length ||
      !taskIds.every((id) => Number.isSafeInteger(id) && id > 0)) fail('ai-task-input');
  return { type, grantId, scopeVersion, taskIds: [...taskIds].sort((a, b) => a - b) };
}

export function prepareProjectHosts(db, { transaction, editingAccess, now, hostDigest, hostGrantId, readableTasks }) {
  const active = `h.audience = $audience AND h.expires_ms > $now AND h.grantor_id = p.owner_id`;
  const fromProject = `FROM latex_ai_project_hosts AS h JOIN latex_projects AS p ON p.id = h.project_id`;
  const fromTask = `${fromProject}
    JOIN latex_ai_project_host_tasks AS s ON s.project_id = h.project_id
    JOIN latex_ai_tasks AS t ON t.project_id = s.project_id AND t.task_id = s.task_id`;
  const browserGrant = db.prepare(`SELECT h.digest, h.expires_ms, h.scope_version ${fromProject}
    WHERE h.project_id = $project AND ${active}`);
  const credential = db.prepare(`SELECT h.project_id, h.grantor_id, h.expires_ms ${fromProject}
    WHERE h.digest = $digest AND h.audience = $audience AND h.grantor_id = p.owner_id`);
  const taskGrant = db.prepare(`SELECT t.project_id, t.task_id, t.owner_id, t.waiting_task, s.claimed_at, s.claimed_revision, s.review_cursor,
      p.owner_id AS project_owner_id, p.revision, p.head_snapshot_id
    ${fromTask} WHERE h.digest = $digest AND ${active} AND t.canceled_at IS NULL AND t.task_id = $task`);
  const visibleClaim = db.prepare(`SELECT s.claimed_at, h.expires_ms ${fromTask}
    WHERE h.project_id = $project AND t.task_id = $task AND ${active} AND t.canceled_at IS NULL`);
  const selected = db.prepare(`SELECT s.task_id FROM latex_ai_project_host_tasks AS s
    JOIN latex_ai_tasks AS t USING (project_id, task_id)
    WHERE s.project_id = ? AND t.canceled_at IS NULL ORDER BY s.task_id`);
  const validTask = db.prepare('SELECT 1 FROM latex_ai_tasks WHERE project_id = ? AND task_id = ? AND canceled_at IS NULL');
  const aiTask = db.prepare(`SELECT 1 FROM latex_ai_tasks AS t WHERE project_id = ? AND task_id = ? AND ${mcpTaskThreadsAllowAi('t')}`);
  const setHost = db.prepare('INSERT INTO latex_ai_project_hosts (project_id, grantor_id, audience, digest, expires_ms) VALUES (?, ?, ?, ?, ?)');
  const revoke = db.prepare('DELETE FROM latex_ai_project_hosts WHERE project_id = ?');
  const advance = db.prepare('UPDATE latex_ai_project_hosts SET scope_version = scope_version + 1 WHERE project_id = ?');
  const dropSelection = db.prepare('DELETE FROM latex_ai_project_host_tasks WHERE project_id = ? AND task_id = ?');
  const addSelection = db.prepare('INSERT OR IGNORE INTO latex_ai_project_host_tasks (project_id, task_id) VALUES (?, ?)');
  const claim = db.prepare(`UPDATE latex_ai_project_host_tasks SET claimed_at = ?, claimed_revision = ?, review_cursor = ?
    WHERE project_id = ? AND task_id = ?`);
  const removeMissing = db.prepare(`DELETE FROM latex_ai_project_host_tasks WHERE project_id = ?
    AND task_id NOT IN (SELECT value FROM json_each(?))`);

  function requireOwner(principal, projectId) {
    if (editingAccess(principal.accountId, projectId).owner_id !== principal.accountId) fail('ai-project-host-owner-required');
  }

  function projectAccess(projectId, audience) {
    const record = browserGrant.get({ $project: projectId, $audience: audience, $now: now() });
    if (!record) return null;
    return { grantId: hostGrantId(record.digest), scopeVersion: record.scope_version, expiresAt: new Date(record.expires_ms).toISOString(),
      taskIds: selected.all(projectId).map(({ task_id }) => task_id) };
  }

  return {
    credentialAdmission(audience, token) {
      return credential.get({ $digest: hostDigest(audience, token), $audience: audience });
    },
    grant(audience, { token, taskId }) {
      if (!Number.isSafeInteger(taskId) || taskId < 1) fail('ai-project-task-required');
      return taskGrant.get({ $digest: hostDigest(audience, token), $audience: audience, $now: now(), $task: taskId });
    },
    markClaimed: (...args) => claim.run(...args),
    claimed(projectId, taskId, audience, time) {
      return audience && visibleClaim.get({ $project: projectId, $task: taskId, $audience: audience, $now: time });
    },
    removeTask(projectId, taskId) {
      if (dropSelection.run(projectId, taskId).changes) advance.run(projectId);
    },
    list(audience, token) {
      return transaction('BEGIN', () => {
        const row = credential.get({ $digest: hostDigest(audience, token), $audience: audience });
        if (!row || row.expires_ms <= now()) fail('access-denied');
        const projectId = row.project_id;
        const taskIds = selected.all(projectId).map(({ task_id }) => task_id);
        return { projectId, taskIds: readableTasks(projectId, taskIds) };
      });
    },
    read(principal, projectId, audience) {
      return transaction('BEGIN', () => {
        requireOwner(principal, projectId);
        return { access: projectAccess(projectId, audience) };
      });
    },
    change(principal, projectId, audience, input) {
      const { type, grantId, scopeVersion, taskIds } = parseAction(input);
      return transaction('BEGIN IMMEDIATE', () => {
        requireOwner(principal, projectId);
        const current = projectAccess(projectId, audience);
        if (grantId !== (current?.grantId ?? null) || scopeVersion !== (current?.scopeVersion ?? 0) ||
            type === 'update' && !current) fail('ai-task-state-conflict');
        if (type === 'revoke') {
          revoke.run(projectId);
          return { access: null, changedTaskIds: current?.taskIds ?? [] };
        }
        if (taskIds.some((id) => !validTask.get(projectId, id))) fail('review-thread-missing');
        const previousIds = current?.taskIds ?? [];
        if (taskIds.some(id => (type === 'issue' || !previousIds.includes(id)) && !aiTask.get(projectId, id))) {
          fail('review-ai-access-required');
        }
        const changedTaskIds = type === 'issue' ? [...new Set([...previousIds, ...taskIds])] :
          [...previousIds.filter((id) => !taskIds.includes(id)), ...taskIds.filter((id) => !previousIds.includes(id))];
        let token;
        if (type === 'issue') {
          revoke.run(projectId);
          token = 'fe_project_' + randomBytes(32).toString('base64url');
          setHost.run(projectId, principal.accountId, audience, hostDigest(audience, token), now() + lifetimeMs);
        } else if (changedTaskIds.length) {
          advance.run(projectId);
        }
        removeMissing.run(projectId, JSON.stringify(taskIds));
        for (const id of taskIds) addSelection.run(projectId, id);
        return { access: projectAccess(projectId, audience), ...(token && { token }), changedTaskIds };
      });
    },
  };
}
