import { projectPath } from './projectPaths.js';

export const maxSavedPdfEvidenceBytes = 1_048_576;
export const maxSavedPdfExcerptBytes = 512;
export const maxSavedPdfEvidencePage = 40;
export const savedPdfVisibilityAccept = 'application/vnd.fellowera.mcp-pdf-visibility+json';
export const savedPdfExcerptSource = 'pdf-text-layer';

export function isSavedPdfEvidencePath(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || path.trim() !== path || !/\.pdf$/iu.test(path) ||
      /\p{Cf}|%[a-f0-9]{2}/iu.test(path)) return false;
  try { return projectPath(path) === path; } catch { return false; }
}

export function isSavedPdfExcerptQuote(quote) {
  return typeof quote === 'string' && quote.length > 0 && quote.length <= maxSavedPdfExcerptBytes &&
    quote.isWellFormed() && quote.trim() === quote && !/[\p{Cc}\p{Cf}]/u.test(quote) &&
    new TextEncoder().encode(quote).length <= maxSavedPdfExcerptBytes;
}
