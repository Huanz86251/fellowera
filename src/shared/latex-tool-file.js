export const latexToolFiles = {
  'latex-word-import': { accept: '.docx' },
  'latex-zip-to-pdf': { accept: '.zip,.tex' },
  'latex-citations': { accept: '.bib,.ris,.bibtex,.json' },
  'latex-pdf-appendix': { accept: '.pdf' },
};

// The reader and the workbench are separate documents. A same-origin, one-shot
// transfer keeps file bytes and names out of requests, URLs and browser history.
const lifetime = 5 * 60_000;
const localTransfer = /^#local-file=(\d{13}-[a-f0-9-]{36})$/;

export function isLatexFileEntry({ hash, searchParams }) {
  return localTransfer.test(hash) && !searchParams.has('view') && !searchParams.has('project');
}

function transfer(key, file) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('fellowera-latex-import', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        // An interrupted navigation may have left a transfer behind.
        store.delete(IDBKeyRange.upperBound(String(Date.now() - lifetime)));
        const read = file ? null : store.get(key);
        if (file) store.add(file, key);
        else store.delete(key);
        tx.oncomplete = () => resolve(read?.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

export async function stageLatexFile(file, href) {
  const target = new URL(href, location.href);
  const key = Date.now() + '-' + crypto.randomUUID();
  await transfer(key, file);
  return target.pathname + target.search + '#local-file=' + key;
}

export function takeLatexFile(hash) {
  const match = localTransfer.exec(hash);
  if (match) return transfer(match[1]);
}
