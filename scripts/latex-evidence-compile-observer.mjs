import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { maxSavedPdfEvidenceBytes } from '../src/latex/savedPdfEvidence.js';

const format = '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt';
const texArguments = [
  'pdflatex', '--no-shell-escape', '-8bit', '--recorder', '--interaction=nonstopmode',
  '--file-line-error', '--halt-on-error', '--synctex=-1', '--fmt=' + format,
];
const outputs = ['.aux', '.bbl', '.blg', '.fls', '.log', '.out', '.pdf', '.synctex', '.synctex.gz', '.synctex(busy)', '.toc'];
const devices = new Set(['/dev/null', '/dev/stdin', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/tty1']);
const runtimeGenerated = new Set([
  '/texlive/texmf-dist/ls-R',
  '/texlive/texmf-dist/texmf-var/fonts/map/pdftex/updmap/pdftex.map',
  '/texlive/fonts.conf',
]);
const modes = { r: 0, 'r+': 2, w: 577, 'w+': 578, a: 1089, 'a+': 1090 };
const maxWrittenBytes = 8 * 1024 * 1024;
const maxProbes = 60_000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const equalArgs = (value, expected) =>
  Array.isArray(value) && value.length === expected.length && value.every((argument, index) => argument === expected[index]);

// The trusted launcher supplies pinned runtime files and a fresh MEMFS process.
// This observer establishes a read/write ledger inside that process.
export function observeEvidenceCompiler({ workRoot, entry, sourcePins, directories, runtimePins, preparedMain }) {
  if (typeof preparedMain !== 'string') throw new TypeError('The trusted launcher must supply the transformed main source.');
  const mainDigest = hash(preparedMain);
  const base = entry.slice(0, -4);
  const bibliography = base + '.bbl';
  const pdfPath = base + '.pdf';
  const writable = new Set([format + '42.fls', ...outputs.map(extension => base + extension)]);
  const readable = new Set([base + '.aux', bibliography]);
  const texCommand = [...texArguments, entry];
  const bibCommand = ['bibtex8', '--8bit', posix.basename(base)];
  const pinned = new Map(runtimePins);
  const generated = new Map();
  const ledger = new Map();
  const passes = [];
  let writtenBytes = 0;
  let probes = 0;
  let stopped;
  let finished = false;

  function reject(reason) {
    stopped ??= Object.assign(new Error('The compiler output could not be admitted as saved page evidence.'), {
      code: 'evidence-compile-unavailable', reason,
    });
    throw stopped;
  }

  function runPass(fs, argv, invoke) {
    if (stopped || finished) reject('closed');
    const number = passes.length + 1;
    const tex = equalArgs(argv, texCommand);
    const bib = equalArgs(argv, bibCommand);
    if (number > 4 || (!tex && !bib) || (bib && number !== 2) ||
        (number === 4 && passes[1]?.tool !== 'bibtex8')) reject('pass');
    const pass = { number, tool: tex ? 'pdflatex' : 'bibtex8', reads: [], writes: [] };
    passes.push(pass);

    const changed = new Set();
    const reads = new Map();
    const stable = new WeakMap();
    const methods = new Map();
    const memfs = fs.filesystems.MEMFS;
    const canonical = path => typeof path === 'string' ? posix.resolve(fs.cwd(), path) : fs.getPath(path);
    const authoredDigest = path => path === entry ? mainDigest : sourcePins.get(path);

    function identity(node) {
      if (!fs.isFile(node.mode) || node.mount.type !== memfs) reject('filesystem');
      if (writable.has(fs.getPath(node)) && node.usedBytes > maxSavedPdfEvidenceBytes) reject('capacity');
      const bytes = memfs.getFileDataAsTypedArray(node);
      return { bytes: bytes.byteLength, sha256: hash(bytes) };
    }

    function verifyMount() {
      const expected = new Set(sourcePins.keys());
      // The pinned worker rebuilds its filesystem before BibTeX without mounting the main.
      if (bib) expected.delete(entry);
      const remaining = [workRoot];
      while (remaining.length) {
        const directory = remaining.pop();
        const listing = fs.readdir(directory);
        if (listing.length > sourcePins.size + writable.size + 2) reject('mount');
        for (const name of listing) {
          if (name === '.' || name === '..') continue;
          const path = directory + '/' + name;
          const { node } = fs.lookupPath(path, { follow: false });
          if (node.mount.type !== memfs || fs.getPath(node) !== path) reject('mount');
          if (fs.isDir(node.mode) && directories.has(path)) {
            remaining.push(path);
          } else {
            const digest = expected.delete(path) ? authoredDigest(path) : ledger.get(path)?.sha256;
            if (!digest || identity(node).sha256 !== digest) reject('mount');
          }
        }
      }
      if (expected.size) reject('mount');
    }

    function observe(node, operation) {
      const path = fs.getPath(node);
      if (devices.has(path)) {
        if (!fs.isChrdev(node.mode)) reject('filesystem');
        return;
      }
      if (fs.isDir(node.mode)) return;
      const mutable = writable.has(path);
      const record = (!mutable && stable.get(node)) || identity(node);
      if (!mutable) stable.set(node, record);
      let origin;
      let fromPass;
      if (sourcePins.has(path)) {
        if (record.sha256 !== authoredDigest(path)) reject('source');
        origin = 'approved-source';
      } else if (changed.has(path) || ledger.has(path)) {
        if (!readable.has(path)) reject('output-input');
        const prior = ledger.get(path);
        if (!changed.has(path) && record.sha256 !== prior.sha256) reject('auxiliary');
        fromPass = changed.has(path) ? number : prior.fromPass;
        origin = 'current-auxiliary';
      } else if (runtimeGenerated.has(path)) {
        if (generated.has(path) && generated.get(path) !== record.sha256) reject('runtime');
        generated.set(path, record.sha256);
        origin = 'runtime-configuration';
      } else {
        if (pinned.get(path) !== record.sha256) reject('runtime');
        origin = 'runtime-file';
      }
      const key = path + ':' + record.sha256;
      if (!reads.has(key)) reads.set(key, { path, ...record, origin, fromPass, opens: 0, bytesRead: 0, mappings: 0 });
      const item = reads.get(key);
      if (operation) item[operation]++;
      return item;
    }

    function allowWrite(path) {
      if (!writable.has(path) || (path === bibliography && !bib)) reject('output');
    }

    function hook(name, handler) {
      const original = fs[name];
      if (typeof original !== 'function') reject('filesystem');
      methods.set(name, original);
      fs[name] = (...args) => handler(original, ...args);
    }

    try {
      verifyMount();
      hook('lookupPath', (lookup, ...args) => {
        if (++probes > maxProbes) reject('capacity');
        return lookup(...args);
      });
      hook('open', (open, name, flags, ...args) => {
        const mode = typeof flags === 'number' ? flags : modes[flags];
        if (!Number.isInteger(mode)) reject('filesystem');
        const writing = mode & (3 | 64 | 512 | 1024);
        const path = canonical(name);
        if (writing && !devices.has(path)) allowWrite(path);
        const stream = open(name, flags, ...args);
        if (writing) {
          const resolved = fs.getPath(stream.node);
          if (!devices.has(resolved)) allowWrite(resolved);
          else if (!fs.isChrdev(stream.node.mode)) reject('filesystem');
        }
        if ((mode & 3) !== 1) observe(stream.node, 'opens');
        return stream;
      });
      hook('read', (read, stream, ...args) => {
        const item = observe(stream.node);
        const result = read(stream, ...args);
        if (item) item.bytesRead += result;
        return result;
      });
      hook('mmap', (map, stream, length, offset, protection, ...args) => {
        if (protection & 2) reject('filesystem');
        observe(stream.node, 'mappings');
        return map(stream, length, offset, protection, ...args);
      });
      hook('write', (write, stream, buffer, offset, length, position, ...args) => {
        const path = fs.getPath(stream.node);
        if (devices.has(path)) {
          if (!fs.isChrdev(stream.node.mode)) reject('filesystem');
        } else {
          allowWrite(path);
          if (!Number.isSafeInteger(length) || length < 0 ||
              Math.max(position ?? stream.position, stream.node.usedBytes) + length > maxSavedPdfEvidenceBytes ||
              (writtenBytes += length) > maxWrittenBytes) reject('capacity');
        }
        const result = write(stream, buffer, offset, length, position, ...args);
        if (result > 0 && !devices.has(path)) changed.add(path);
        return result;
      });
      hook('truncate', (truncate, target, length) => {
        const path = canonical(target);
        allowWrite(path);
        if (!Number.isSafeInteger(length) || length < 0 || length > maxSavedPdfEvidenceBytes) reject('capacity');
        const result = truncate(target, length);
        changed.add(path);
        return result;
      });
      for (const name of ['unlink', 'mknod']) {
        hook(name, (operation, target, ...args) => {
          const path = canonical(target);
          allowWrite(path);
          if (name === 'mknod' && !fs.isFile(args[0])) reject('filesystem');
          const result = operation(target, ...args);
          changed.add(path);
          return result;
        });
      }
      hook('rename', (rename, from, to) => {
        const prior = canonical(from);
        const next = canonical(to);
        allowWrite(prior);
        allowWrite(next);
        const recorder = prior === format + '42.fls' && next === base + '.fls';
        const sync = prior === base + '.synctex(busy)' && next === base + '.synctex';
        if (!recorder && !sync) reject('output');
        const result = rename(from, to);
        changed.add(prior);
        changed.add(next);
        return result;
      });
      for (const name of ['symlink', 'mount', 'unmount', 'chmod', 'chown', 'utime', 'fchmod', 'fchown', 'msync', 'rmdir']) {
        hook(name, () => reject('filesystem'));
      }
      pass.exit = invoke();
      if (pass.exit !== 0) reject('native-exit');
      return pass.exit;
    } catch {
      reject('native-error');
    } finally {
      for (const [name, original] of methods) fs[name] = original;
      pass.reads = [...reads.values()];
      for (const path of changed) {
        if (!fs.analyzePath(path).exists) {
          ledger.delete(path);
          continue;
        }
        const { node } = fs.lookupPath(path, { follow: true });
        const output = { ...identity(node), fromPass: number };
        ledger.set(path, output);
        pass.writes.push({ path, ...output });
      }
    }
  }

  function finish(result, bytes) {
    if (stopped || finished || !result || result.success !== true || result.exitCode !== 0 ||
        passes[0]?.tool !== 'pdflatex' || passes.at(-1)?.exit !== 0 ||
        (passes[1]?.tool === 'bibtex8' && passes.length !== 4) ||
        !(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > maxSavedPdfEvidenceBytes) reject('result');
    finished = true;
    const output = ledger.get(pdfPath);
    if (output?.fromPass !== passes.length || output.bytes !== bytes.length || output.sha256 !== hash(bytes) ||
        Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-') reject('result-bytes');
    return { bytes: Uint8Array.from(bytes), sha256: output.sha256 };
  }

  // The internal ledger stays in the executor. Result/status endpoints use bounded error codes.
  return Object.freeze({ runPass, finish, audit: () => structuredClone(passes) });
}
