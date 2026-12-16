// Called after replacing the owner and memberships in the transfer transaction.
// The owner change already revokes links, pending invitations, task hosts,
// delegation, history and compile approvals. Account grants still follow the
// live membership and keep their existing selections and exclusions.
export function retireTransferRights(db, { projectId, ownerId, recipientId }) {
  if (!db.isTransaction || ownerId === recipientId || !db.prepare(`
    SELECT 1 FROM main.latex_projects AS project
    JOIN main.latex_project_members AS member ON member.project_id = project.id
    WHERE project.id = ? AND project.owner_id = ? AND member.account_id = ? AND member.role = 'editor'
  `).get(projectId, recipientId, ownerId)) {
    throw new TypeError('Transfer rights require the new owner and the former owner as editor in the current transaction.');
  }

  // Keep revoked link receipts and historical guest identities. Release only
  // this project's guest leases, including those still inside their lifetime.
  db.prepare(`DELETE FROM main.latex_project_share_sessions WHERE link_id IN (
    SELECT id FROM main.latex_project_share_links WHERE project_id = ?
  )`).run(projectId);

  // A member action staged by a previous owner must use a fresh member list,
  // even when the same person later owns this project again.
  db.prepare('UPDATE main.latex_project_member_grants SET nonce = randomblob(32) WHERE project_id = ?').run(projectId);
}
