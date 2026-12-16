import { textFile } from './project.js';
import { projectPath } from './projectPaths.js';
import { isSavedTextEvidencePath } from './savedTextEvidence.js';

const manuscriptPath = /\.(?:tex|bib)$/iu;
export const mcpWorkspaceTextVisibilityAccept = 'application/vnd.fellowera.mcp-workspace-text-visibility+json';

export function isMcpWorkspaceTextVisibilityPath(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || !textFile(path) || manuscriptPath.test(path) ||
      isSavedTextEvidencePath(path)) return false;
  try { projectPath(path); return true; } catch { return false; }
}
