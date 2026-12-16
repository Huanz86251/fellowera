// The caller holds BEGIN IMMEDIATE across session retirement and the closure request.
// Check the stored tables because a disabled MCP module can still have earlier grants.
export function retireAccountMcpAccess(db, accountId, at) {
  if (!db.isTransaction || db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 1 ||
      typeof accountId !== 'string' || !accountId || !Number.isSafeInteger(at) || at < 0) {
    throw new TypeError('MCP retirement requires an account, a timestamp and a transaction with foreign keys enabled.');
  }

  const exists = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?");
  // Pending replacements have no issued grant yet. Both OAuth grant families
  // cascade to codes, access and refresh tokens, scopes and grant-specific approvals.
  // Host deletion also clears client observations through the existing triggers.
  for (const [table, actor] of [
    ['latex_mcp_oauth_intents', 'account_id'],
    ['latex_mcp_oauth_project_replacement_codes', 'account_id'],
    ['latex_mcp_oauth_grants', 'grantor_id'],
    ['latex_mcp_oauth_project_grants', 'grantor_id'],
    ['latex_mcp_personal_tokens', 'owner_id'],
    ['latex_ai_task_hosts', 'grantor_id'],
    ['latex_ai_project_hosts', 'grantor_id'],
    ['latex_mcp_compile_devices', 'account_id'],
  ]) {
    if (exists.get(table)) db.prepare(`DELETE FROM main.${table} WHERE ${actor} = ?`).run(accountId);
  }

  // Keep focus generations for replay detection and completed work for project history.
  if (exists.get('latex_mcp_focus')) {
    db.prepare('UPDATE main.latex_mcp_focus SET selection = NULL WHERE account_id = ? AND selection IS NOT NULL').run(accountId);
  }
  if (exists.get('latex_mcp_compile_requests')) {
    db.prepare('DELETE FROM main.latex_mcp_compile_requests WHERE requester_id = ? AND outcome IS NULL').run(accountId);
  }
}
