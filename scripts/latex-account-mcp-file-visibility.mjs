import { projectPath } from '../src/latex/projectPaths.js';
import { mcpWorkspaceTextIdentityPrefix } from './latex-account-mcp-file-context.mjs';

export const latexMcpFileVisibilitySchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_file_visibility (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL CHECK (epoch > 0 AND epoch <= 9007199254740991),
    sources TEXT NOT NULL CHECK (json_valid(sources) AND json_type(sources) = 'array'
      AND length(CAST(sources AS BLOB)) <= 315000)
  );
`;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

const workspaceText = identity => typeof identity === 'string' && identity.startsWith(mcpWorkspaceTextIdentityPrefix);

function visibilitySelection(input) {
  const { path, visible, revision, epoch } = input ?? {};
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 4 ||
      typeof visible !== 'boolean' || !Number.isSafeInteger(revision) || revision < 1 ||
      !Number.isSafeInteger(epoch) || epoch < 0) {
    fail('mcp-file-visibility-input', 'Provide one saved file and the current visibility revision.');
  }
  try { projectPath(path); }
  catch { fail('mcp-file-visibility-input', 'Choose a valid saved project file.'); }
  return { path, visible, revision, epoch };
}

export function prepareLatexMcpFileVisibility(db, { transaction, ownerAccess, savedFileEntries }) {
  const read = db.prepare('SELECT epoch, sources FROM latex_mcp_file_visibility WHERE project_id = ?');
  const savedHead = db.prepare(`SELECT project.revision, project.head_snapshot_id AS snapshotId, snapshot.revision AS snapshotRevision
    FROM latex_projects AS project LEFT JOIN latex_snapshots AS snapshot
      ON snapshot.project_id = project.id AND snapshot.id = project.head_snapshot_id
    WHERE project.id = ?`);
  const savedProjections = new Map();
  const save = db.prepare(`
    INSERT INTO latex_mcp_file_visibility (project_id, epoch, sources) VALUES (?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET epoch = excluded.epoch, sources = excluded.sources
  `);

  function policyRow(projectId) {
    if (!db.isTransaction) throw new TypeError('MCP file visibility requires the current project authorization transaction.');
    return read.get(projectId);
  }

  function currentFileVisibility(projectId, { includeWorkspaceText = false } = {}) {
    const row = policyRow(projectId);
    return row && { epoch: row.epoch,
      sources: new Map(JSON.parse(row.sources).filter(([, identity]) => includeWorkspaceText || !workspaceText(identity))) };
  }

  function visibleSavedFileVisibility(projectId, { allowRestoredHead = false, includeWorkspaceText = false } = {}) {
    const row = policyRow(projectId);
    if (!row) return undefined;
    const { revision, snapshotId, snapshotRevision } = savedHead.get(projectId);
    const restoredHead = allowRestoredHead && snapshotRevision >= 1 && snapshotRevision < revision;
    // Restore-aware task listings and strict authorization can read the same head in either order.
    const projectionKey = JSON.stringify([projectId, restoredHead, includeWorkspaceText]);
    const cached = savedProjections.get(projectionKey);
    if (cached?.epoch === row.epoch && cached.revision === revision && cached.snapshotId === snapshotId) return cached;

    // Keep only path/identity pairs. Repeated authorization checks, including long polls, do not reopen the saved draft.
    const approved = new Map(JSON.parse(row.sources));
    const entries = savedFileEntries(projectId, { allowRestoredHead: restoredHead }).filter(({ path, identity }) =>
      approved.get(path) === identity && (includeWorkspaceText || !workspaceText(identity)));
    const sources = new Map(entries.map(({ path, identity }) => [path, identity]));
    const evidenceFiles = new Map(entries.filter(entry => entry.evidenceHash).map(entry => [entry.path, entry]));
    const serializedSources = JSON.stringify(entries.filter(entry => !entry.evidenceHash && !workspaceText(entry.identity))
      .map(({ path, identity }) => [path, identity]));
    const result = { epoch: row.epoch, revision, snapshotId, sources, evidenceFiles, serializedSources };
    savedProjections.delete(projectionKey);
    if (savedProjections.size >= 8) savedProjections.delete(savedProjections.keys().next().value);
    savedProjections.set(projectionKey, result);
    return result;
  }

  function projectFileVisibility(revision, entries, policy) {
    return { revision, epoch: policy?.epoch ?? 0, restricted: Boolean(policy), files: entries.map(({ path, identity }) => ({
      path, visible: !policy || policy.sources.get(path) === identity,
    })) };
  }

  return {
    currentFileVisibility,
    visibleSavedFileVisibility,
    readProjectFileVisibility({ accountId }, projectId) {
      return transaction('BEGIN', () => {
        const { revision } = ownerAccess(accountId, projectId);
        return projectFileVisibility(revision, savedFileEntries(projectId, { allowRestoredHead: true }), currentFileVisibility(projectId, { includeWorkspaceText: true }));
      });
    },
    writeProjectFileVisibility({ accountId }, projectId, input) {
      const { path, visible, revision, epoch } = visibilitySelection(input);
      return transaction('BEGIN IMMEDIATE', () => {
        const project = ownerAccess(accountId, projectId);
        const policy = currentFileVisibility(projectId, { includeWorkspaceText: true });
        if (revision !== project.revision || epoch !== (policy?.epoch ?? 0)) {
          fail('mcp-file-visibility-conflict', 'The saved files or their visibility changed. Review the current list.');
        }
        const entries = savedFileEntries(projectId, { allowRestoredHead: true });
        const selected = entries.find(entry => entry.path === path);
        if (!selected) fail('manuscript-file-unavailable', 'The file is unavailable at the current saved revision.');
        const wasVisible = !policy || policy.sources.get(path) === selected.identity;
        if (visible === wasVisible) return projectFileVisibility(revision, entries, policy);
        if (epoch >= Number.MAX_SAFE_INTEGER) fail('mcp-file-visibility-limit', 'The visibility revision limit was reached.');

        // Freeze the approved identities when the first file is hidden. A new,
        // moved or replaced file then requires the owner's explicit approval.
        const sources = new Map(entries.filter(entry => !policy || policy.sources.get(entry.path) === entry.identity)
          .map(({ path, identity }) => [path, identity]));
        if (visible) sources.set(path, selected.identity);
        else sources.delete(path);
        const next = { epoch: epoch + 1, sources };
        save.run(projectId, next.epoch, JSON.stringify([...sources]));
        return projectFileVisibility(revision, entries, next);
      });
    },
  };
}
