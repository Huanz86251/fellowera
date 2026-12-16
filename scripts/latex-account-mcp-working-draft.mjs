import * as Y from 'yjs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { projectMaps } from '../src/latex/project.js';
import { manuscriptPage, openProjectManuscriptFile } from './latex-account-mcp-file-context.mjs';

export function mcpWorkingDraftGranted(scope) {
  return typeof scope?.accountId === 'string' && scope.allProjects !== true &&
    Array.isArray(scope.projectIds) && scope.projectIds.length > 0 &&
    (Array.isArray(scope.permissions) ? scope.permissions.includes('working-draft') : scope.allowWorkingDraft === true);
}

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code }, details);
}

export function readMcpWorkingDraft({ memberAccess, hasSavedSource, readDraft, fileVisibility }, scope,
  { projectId, path, expectedRevision, expectedDraftGeneration, offset = 0, fromLine }) {
  if (!mcpWorkingDraftGranted(scope) || typeof projectId !== 'string' || !scope.projectIds.includes(projectId)) {
    fail('access-denied', 'This connection is not approved to read the selected working draft.');
  }
  const project = memberAccess(scope.accountId, projectId);
  if (project.role !== 'owner' && project.role !== 'editor') {
    fail('access-denied', 'Current editing access is required to read a working draft.');
  }
  const { revision, head_snapshot_id: headId } = project;
  if (expectedRevision !== undefined && expectedRevision !== revision) {
    fail('revision-conflict', 'The saved project revision changed.', { currentRevision: revision });
  }
  if (!Number.isSafeInteger(offset) || offset < 0 ||
      (fromLine !== undefined && (!Number.isSafeInteger(fromLine) || fromLine < 1 || offset !== 0))) {
    fail('manuscript-range-unavailable', 'Choose one valid working-draft position.');
  }
  if (offset !== 0 && (expectedRevision === undefined || expectedDraftGeneration === undefined)) {
    fail('working-draft-cursor-required', 'Continue with the revision and draft generation from the previous page.');
  }
  if (!hasSavedSource(projectId, headId)) {
    fail('working-draft-unavailable', 'The project has no compatible saved base for a working draft.');
  }
  const draft = readDraft(projectId, headId, { maxBytes: maxRoomUpdateBytes, expectedDigest: expectedDraftGeneration });
  const result = { projectId, revision, source: 'working-draft' };
  if (draft?.stale) fail('working-draft-base-changed', 'The durable working draft belongs to an older saved version.');
  if (draft?.changed || (!draft && expectedDraftGeneration !== undefined)) {
    fail('working-draft-generation-conflict', 'The durable working draft changed. Start reading it again.');
  }
  if (!draft) return { ...result, state: 'not-autosaved', draftGeneration: null };

  const doc = new Y.Doc();
  try {
    try { Y.applyUpdate(doc, draft.payload); }
    catch { fail('working-draft-unavailable', 'The stored working draft could not be read.'); }
    if (doc.store.pendingStructs || doc.store.pendingDs) {
      fail('working-draft-unavailable', 'The stored working draft is missing part of its history.');
    }
    const selectedPath = path ?? projectMaps(doc).settings.get('main');
    const file = openProjectManuscriptFile(doc, selectedPath, fileVisibility?.(projectId));
    if (!file) fail('working-draft-file-unavailable', 'The working draft has no readable manuscript file at that path.');
    return { ...result, state: 'available', draftGeneration: draft.digest, unsaved_changes: true,
      path: selectedPath, ...manuscriptPage(file.toString(), { offset, fromLine }) };
  } finally { doc.destroy(); }
}
