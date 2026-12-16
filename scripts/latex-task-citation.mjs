import { snapshot } from '../src/latex/project.js';
import { readTaskCitationEntry, requireScopedCitation } from '../src/latex/scopedBibliography.js';
import { savedManuscriptFileEntries } from './latex-account-mcp-file-context.mjs';

export function resolveLatexTaskCitation(doc, { source, path }, excerpt, key, visibility) {
  const { to } = requireScopedCitation(source, path, excerpt, key);
  const project = snapshot(doc);
  if (visibility) {
    project.files = Object.fromEntries(savedManuscriptFileEntries(doc, visibility)
      .map(({ path: savedPath }) => [savedPath, project.files[savedPath]]));
  }
  return readTaskCitationEntry(project, { path, to }, key);
}
