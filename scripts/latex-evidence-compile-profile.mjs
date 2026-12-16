import { createHash } from 'node:crypto';
import { projectPath } from '../src/latex/projectPaths.js';
import { observeEvidenceCompiler } from './latex-evidence-compile-observer.mjs';

const workRoot = '/paper';
const identifier = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;
const authoredSource = /\.(?:tex|bib)$/u;
const sourceDigest = /^[a-f0-9]{64}$/u;
const maxFiles = 32;
const maxFileBytes = 64 * 1024;
const maxSourceBytes = 128 * 1024;

function unavailable(code) {
  throw Object.assign(new Error('The saved source is outside the compiler evidence profile.'), { code });
}

function sourcePath(path) {
  try { projectPath(path); }
  catch { unavailable('evidence-source-path'); }
  if (!path.split('/').every(part => identifier.test(part)) || !authoredSource.test(path)) unavailable('evidence-source-path');
  return path;
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const isAsciiText = bytes => bytes.every(byte => byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte <= 126));

// This accepts the service's full saved-file inventory after authorization.
// A submitted dependency list is insufficient to establish that inventory.
export function prepareEvidenceCompile({ engine, main, files }) {
  if (engine !== 'pdflatex') unavailable('evidence-source-engine');
  if (!Array.isArray(files) || !files.length || files.length > maxFiles) unavailable('evidence-source-budget');
  const mainPath = sourcePath(main);
  if (!mainPath.endsWith('.tex')) unavailable('evidence-source-path');

  let totalBytes = 0;
  const paths = new Map();
  const sources = new Map();
  for (const file of files) {
    if (file?.approved !== true) unavailable('evidence-source-approval');
    const relative = sourcePath(file.path);
    const path = workRoot + '/' + relative;
    const parts = path.split('/');
    for (let count = 2; count <= parts.length; count++) {
      const name = parts.slice(0, count).join('/');
      const key = name.toLowerCase();
      const directory = count !== parts.length;
      const entry = paths.get(key);
      if (entry && (entry.name !== name || !entry.directory || !directory)) unavailable('evidence-source-collision');
      paths.set(key, { name, directory });
    }
    const bytes = file.bytes;
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFileBytes ||
        (totalBytes += bytes.byteLength) > maxSourceBytes) unavailable('evidence-source-budget');
    const stable = Uint8Array.from(bytes);
    if (!isAsciiText(stable)) unavailable('evidence-source-encoding');
    if (typeof file.sha256 !== 'string' || !sourceDigest.test(file.sha256) || hash(stable) !== file.sha256) unavailable('evidence-source-digest');
    sources.set(path, { bytes: stable, sha256: file.sha256 });
  }

  const entry = workRoot + '/' + mainPath;
  if (!sources.has(entry)) unavailable('evidence-source-main');
  const source = Buffer.from(sources.get(entry).bytes).toString('ascii');
  const inputs = Object.freeze([...sources].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
    .map(([path, file]) => Object.freeze({ path: path.slice(workRoot.length + 1), sha256: file.sha256, bytes: file.bytes.byteLength })));

  return Object.freeze({
    inputs,
    compilerInputs() {
      const ctanFiles = new Map();
      for (const [path, file] of sources) if (path !== entry) ctanFiles.set(path, Uint8Array.from(file.bytes));
      return { engine, mainFile: entry.slice(1), source, ctanFiles };
    },
    observe(runtimePins, preparedMain) {
      return observeEvidenceCompiler({
        workRoot, entry, preparedMain, runtimePins,
        sourcePins: new Map([...sources].map(([path, file]) => [path, file.sha256])),
        directories: new Set([...paths.values()].filter(item => item.directory).map(item => item.name)),
      });
    },
  });
}
