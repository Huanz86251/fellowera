// Shared by the workspace dialog and the public guide. Paths start at the
// site's root so the same chapters also work under a preview base path.
import { mcpGuidePath } from './web-locales.js';

export const guideChapters = [
  ['files', 'Edit and export PDFs'],
  ['spreadsheets', 'Excel and CSV'],
  ['data', 'JSON, JSONL and YAML'],
  ['convert', 'Convert files'],
  ['diagrams', 'Drawings and slides'],
  ['latex', 'Start a LaTeX project'],
  ['compile', 'Compile and sync'],
  ['collaboration', 'Invite and review'],
  ['connect', 'Connect an AI app (MCP)'],
  ['disconnect', 'Revoke access'],
  ['login', 'Sign-in and invitations'],
  ['local-processing', 'Check local processing'],
].map(([id, label]) => ({ id, label, path: (id === 'connect' ? mcpGuidePath : 'support/') + '#' + id }));

export const mcpShortcuts = ['Claude', 'ChatGPT'].map(label => {
  const id = label.toLowerCase();
  return { id, label, path: mcpGuidePath + '#' + id };
});
