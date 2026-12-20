import { localTransferKey, takeLocalTransfer } from './local-file-transfer.js';

export const latexToolFiles = {
  'latex-word-import': { accept: '.docx' },
  'latex-zip-to-pdf': { accept: '.zip,.tex' },
  'latex-citations': { accept: '.bib,.ris,.bibtex,.json' },
  'latex-pdf-appendix': { accept: '.pdf' },
};

export function isLatexFileEntry({ hash, searchParams }) {
  return !!localTransferKey(hash, 'file') && !searchParams.has('view') && !searchParams.has('project');
}

export function takeLatexFile(hash) {
  return takeLocalTransfer('file', hash);
}
