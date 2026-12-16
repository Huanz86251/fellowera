import { proposalDisplayName } from '../src/latex/accountAiTasks.js';
import { beginAccountTransaction } from './latex-account-db-contention.mjs';
import { prepareAccountDisplayName } from './latex-account-sessions.mjs';

export function prepareLatexAccountClosurePreview(db, { readPendingProjectTransfers }) {
  const projectsByAccount = db.prepare(`
    WITH visible AS (
      SELECT id, 'owner' AS role, revision, head_snapshot_id
      FROM latex_projects WHERE owner_id = $actor
      UNION ALL
      SELECT member.project_id, member.role, project.revision, project.head_snapshot_id
      FROM latex_project_members AS member JOIN latex_projects AS project ON project.id = member.project_id
      WHERE member.account_id = $actor AND project.owner_id <> $actor
    )
    SELECT visible.id, visible.role, visible.revision, coalesce(head.project_title, created.title, visible.id) AS title,
      CASE WHEN visible.role IN ('owner', 'editor') THEN draft.project_id IS NOT NULL ELSE NULL END AS hasWorkingDraft
    FROM visible
    LEFT JOIN latex_snapshots AS head INDEXED BY latex_snapshot_head_catalog
      ON head.id = visible.head_snapshot_id AND head.project_id = visible.id
    LEFT JOIN latex_project_creations AS created ON created.project_id = visible.id
    LEFT JOIN latex_working_drafts AS draft ON draft.project_id = visible.id AND visible.role IN ('owner', 'editor')
    ORDER BY visible.id
  `);
  const ownedCollaborators = db.prepare(`
    SELECT member.project_id AS projectId, member.account_id AS accountId, member.role
    FROM latex_projects AS project JOIN latex_project_members AS member ON member.project_id = project.id
    WHERE project.owner_id = ? AND member.account_id <> project.owner_id
    ORDER BY member.project_id, member.account_id
  `);
  const profileName = prepareAccountDisplayName(db);

  return function readAccountClosurePreview(accountId) {
    // One SQLite snapshot covers every row. This path deliberately skips quota phase settlement.
    beginAccountTransaction(db, 'BEGIN');
    try {
      const owned = new Map();
      const joinedProjects = [];
      for (const { role, hasWorkingDraft, ...project } of projectsByAccount.iterate({ $actor: accountId })) {
        const row = { ...project, hasWorkingDraft: hasWorkingDraft === null ? null : Boolean(hasWorkingDraft) };
        if (role === 'owner') owned.set(project.id, { ...row, collaborators: [] });
        else joinedProjects.push({ ...row, role });
      }
      const names = new Map();
      for (const { projectId, accountId: collaborator, role } of ownedCollaborators.iterate(accountId)) {
        if (!names.has(collaborator)) {
          const name = proposalDisplayName(profileName?.get(collaborator)?.displayName);
          // A profile label can have been set to an email address. Leave it out of the impact list.
          names.set(collaborator, name && !/[^\s@]+@[^\s@]+/u.test(name) ? name : undefined);
        }
        const displayName = names.get(collaborator);
        owned.get(projectId).collaborators.push({ role, ...(displayName && { displayName }) });
      }
      const ownedProjects = [...owned.values()];
      const pendingTransfers = readPendingProjectTransfers(accountId, [...owned.keys(),
        ...joinedProjects.filter(({ role }) => role === 'editor').map(({ id }) => id)]);
      return { version: 1, ownedProjects, joinedProjects, pendingTransfers, blockers: ownedProjects.length ? ['owned-projects'] : [] };
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
    }
  };
}
