import { createWorkerClient } from '../data/client.js';
import { textByteLimit } from './project.js';
import { bibliographyKeyBindings } from './bibtexEntries.js';

const projectBibliographies = (files) => Object.fromEntries(Object.entries(files)
  .filter(([path, source]) => /\.bib$/i.test(path) && typeof source === 'string'));

function sameSources(left, right) {
  return Object.keys(left).length === Object.keys(right).length && Object.entries(left).every(([path, source]) => right[path] === source);
}

function citationKeys(files) {
  const counts = new Map(), entries = [];
  for (const [path, source] of Object.entries(files)) {
    for (const { key, citable } of bibliographyKeyBindings(source)) {
      const id = key.toLowerCase();
      counts.set(id, (counts.get(id) || 0) + 1);
      if (citable) entries.push({ name: key, path });
    }
  }
  return entries.filter(({ name }) => counts.get(name.toLowerCase()) === 1);
}

async function bibliographyTask(action, projectFiles, signal, file) {
  if (file?.size > textByteLimit) throw new Error('The reference file exceeds 2 MiB.');
  const bytes = file ? await file.arrayBuffer() : undefined;
  signal.throwIfAborted();
  const files = projectBibliographies(projectFiles);
  const client = createWorkerClient(new Worker(new URL('./bibliographyImport.worker.js', import.meta.url), { type: 'module' }),
    'The reference reader could not start. Open it once while connected to load the local reader, then try again.');
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await client.call(action, { file: file?.name, bytes, files }, undefined, bytes ? [bytes] : []);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export const reviewBibliography = (file, project, signal) => bibliographyTask('review', project.files, signal, file);

// The picker and the source editor share one lazy result per bibliography snapshot.
export function createBibliographyReader() {
  let current;
  function clear() {
    current?.controller.abort();
    current = undefined;
  }
  function invalidate(files) {
    if (current && !sameSources(current.files, projectBibliographies(files))) clear();
  }
  function forFiles(files) {
    const sources = projectBibliographies(files);
    if (current && sameSources(current.files, sources)) return current;
    clear();
    const controller = new AbortController();
    let keys, request, retryAt = 0;
    current = {
      files: sources, controller,
      get keys() { return keys ??= citationKeys(sources); },
      matches: (next) => !controller.signal.aborted && sameSources(sources, projectBibliographies(next)),
      read() {
        if (!request || (retryAt && Date.now() >= retryAt)) {
          retryAt = 0;
          request = bibliographyTask('metadata', sources, controller.signal).catch(() => {
            retryAt = Date.now() + 1500;
            return { details: new Map(), partial: true };
          });
        }
        return request;
      },
    };
    return current;
  }
  return { forFiles, invalidate, clear };
}
