import { projectPath } from './projectPaths.js';

export const maxSavedTextEvidenceBytes = 4096;

export function isSavedTextEvidencePath(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || path.trim() !== path || !/\.txt$/iu.test(path) ||
      /\p{Cf}|%[a-f0-9]{2}/iu.test(path)) return false;
  try { projectPath(path); return true; } catch { return false; }
}
