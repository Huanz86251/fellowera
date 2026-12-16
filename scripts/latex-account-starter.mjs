import * as Y from 'yjs';
import { putProject } from '../src/latex/project.js';
import { templateProject } from '../src/latex/templates.js';

export function blankLatexAccountStarter(title) {
  const doc = new Y.Doc();
  try {
    putProject(doc, templateProject('blank', title));
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}
