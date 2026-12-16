import { projectPath } from './projectPaths.js';

export const maxSavedWorksheetEvidenceBytes = 1_048_576;
export const savedWorksheetVisibilityAccept = 'application/vnd.fellowera.mcp-worksheet-visibility+json';
export const savedWorksheetTeamEvidenceMediaType = 'application/vnd.fellowera.worksheet-team+json';
export const savedWorksheetProjectEditors = 'project-editors';

export function isSavedWorksheetEvidencePath(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || path.trim() !== path || !/\.xlsx$/iu.test(path) ||
      /\p{Cf}|%[a-f0-9]{2}/iu.test(path)) return false;
  try { return projectPath(path) === path; } catch { return false; }
}
