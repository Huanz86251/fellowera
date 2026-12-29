import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { prepareEvidenceCompile } from './latex-evidence-compile-profile.mjs';
import { validateSavedImagePng } from './latex-saved-image-png.mjs';
import {
  isSavedPdfExcerptQuote, maxSavedPdfEvidenceBytes, maxSavedPdfEvidencePage,
} from '../src/latex/savedPdfEvidence.js';
import { maxSavedImageEvidenceBytes } from '../src/latex/savedImageEvidence.js';
import {
  canvasBinary, compilerRelease, compilerWorkerName, digest, digestValue, exactBytes, isDigest,
  maxPageRuns, maxPngEdge, maxPositionedTextBytes, maxWireBytes,
  runtimeManifestSha256, runtimePaths, wasmSha256, workerSha256,
} from './latex-trusted-pdf-contract.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const safeId = /^[A-Za-z0-9_-]{1,128}$/u;
const messages = {
  unavailable: 'Trusted evidence is unavailable for this saved PDF.',
  busy: 'The trusted PDF executor is busy.',
  timeout: 'The trusted PDF executor reached its time limit.',
  aborted: 'The trusted PDF request was canceled.',
};
const profiles = {
  compile: { wallMs: 30_000, cpu: 20, heap: 192, memory: 640 * 1024 * 1024 },
  page: { wallMs: 5_000, cpu: 4, heap: 128, memory: 256 * 1024 * 1024 },
};
const childFiles = [
  'package.json', 'src/latex/projectPaths.js', 'src/latex/savedPdfEvidence.js',
  'scripts/latex-trusted-pdf-contract.mjs', 'scripts/latex-trusted-pdf-cli.mjs',
];
const compileFiles = ['scripts/latex-evidence-compile-profile.mjs', 'scripts/latex-evidence-compile-observer.mjs'];
const pageFiles = [
  'scripts/latex-trusted-pdf-page.mjs', 'scripts/latex-saved-image-png.mjs',
  'scripts/latex-saved-pdf-excerpt.mjs', 'scripts/latex-saved-pdf-container.mjs', 'scripts/latex-saved-pdf-type1.mjs',
  'scripts/latex-saved-pdf-cmr10.json', 'scripts/latex-saved-pdf-cmmi10.json', 'scripts/latex-saved-pdf-cmbx10.json',
  'src/latex/savedImageEvidence.js',
  'src/pdf/embedded-image-png.js', 'src/pdf/compression-images.js', 'src/pdf/jpeg-geometry.js', 'src/pdf/compression-detail.js',
  'src/pdf/compression-palette.js', 'src/pdf/compression-jpeg.js', 'src/pdf/stream-predictors.js',
  'src/pdf/content-stream.js', 'src/pdf/viewport.js',
];
const pagePackages = [
  'pdfjs-dist', '@napi-rs/canvas', '@napi-rs/canvas-linux-x64-gnu',
  'pdf-lib', '@pdf-lib/standard-fonts', '@pdf-lib/upng', 'pako', 'tslib',
];

// The launcher and the packaging test must agree on the exact files visible under /app.
export function trustedPdfAppFiles(kind, dependencyDirectory = join(root, 'node_modules')) {
  requireValue(kind === 'compile' || kind === 'page');
  const files = [...childFiles, ...(kind === 'compile' ? compileFiles : pageFiles)];
  const entries = files.map(path => [join(root, path), path]);
  if (kind === 'page') {
    for (const name of pagePackages) entries.push([join(dependencyDirectory, name), 'node_modules/' + name]);
  }
  return entries;
}

function failure(reason = 'unavailable') {
  return Object.assign(new Error(messages[reason]), { code: 'trusted-pdf-' + reason });
}
function requireValue(value) {
  if (!value) throw failure();
}
function requireActive(signal) {
  if (signal?.aborted) throw failure('aborted');
}

async function libraries(binary) {
  const { stdout } = await exec('/usr/bin/ldd', [binary], { env: {}, timeout: 3_000, maxBuffer: 32_768 });
  requireValue(!stdout.includes('not found'));
  const paths = stdout.split('\n').flatMap(line => line.match(/^\s*(?:\S+ => )?(\/\S+) \(/u)?.[1] ?? []);
  requireValue(paths.length > 0);
  return paths;
}

async function cgroupFor(directory, maximum, fixtureOnlyAllowMissingCgroup) {
  if (directory === undefined && fixtureOnlyAllowMissingCgroup === true) return null;
  requireValue(typeof directory === 'string' && isAbsolute(directory));
  const path = await realpath(directory);
  requireValue(path.startsWith('/sys/fs/cgroup/'));
  const procs = join(path, 'cgroup.procs');
  const [memory, pids, active] = await Promise.all(['memory.max', 'pids.max', 'cgroup.procs']
    .map(file => readFile(join(path, file), 'utf8')));
  requireValue(Number(memory) > 0 && Number(memory) <= maximum && Number(pids) > 0 && Number(pids) <= 64 && !active.trim());
  return procs;
}

function runChild(args, payload, { signal, wallMs, cgroupProcs }) {
  requireActive(signal);
  requireValue(Buffer.byteLength(payload) <= maxWireBytes);
  return new Promise((accept, deny) => {
    // Wait on a separate descriptor so the launcher can join its budget group before forking.
    const child = spawn('/bin/sh', ['-c', 'IFS= read -r go <&3 && [ "$go" = go ] || exit 1\nexec 3<&-\nexec "$@"',
      'trusted-pdf', ...args], { env: {}, detached: true, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] });
    const chunks = [];
    let size = 0;
    let canceled;
    const kill = reason => {
      if (canceled) return;
      canceled = failure(reason);
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch { child.kill('SIGKILL'); }
      }
    };
    const abort = () => kill('aborted');
    const timeout = setTimeout(() => kill('timeout'), wallMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => kill('unavailable'));
    child.stdin.on('error', () => kill('unavailable'));
    child.stdio[3].on('error', () => kill('unavailable'));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > maxWireBytes) kill('unavailable');
      else chunks.push(chunk);
    });
    child.once('close', code => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (canceled || code !== 0 || !size) deny(canceled ?? failure());
      else accept(Buffer.concat(chunks, size));
    });
    void (async () => {
      try {
        requireValue(child.pid);
        if (cgroupProcs) await writeFile(cgroupProcs, String(child.pid) + '\n');
        if (signal?.aborted) abort();
        if (canceled) return;
        child.stdio[3].end('go\n');
        child.stdin.end(payload);
      } catch {
        kill('unavailable');
      }
    })();
  });
}

function intakeBinding(input) {
  const { requestId, projectId, revision, snapshotId, snapshotSha256, engine, main } = input;
  requireValue([requestId, projectId, snapshotId].every(value => typeof value === 'string' && safeId.test(value)) &&
    Number.isSafeInteger(revision) && revision > 0 && isDigest(snapshotSha256));
  return { requestId, projectId, revision, snapshotId, snapshotSha256, engine, main };
}

// This factory accepts only server-verified inputs. The account service owns all scope and revocation checks.
export function createTrustedPdfRunner({
  runtimeDirectory, compilerWorkerPath, dependencyDirectory = join(root, 'node_modules'),
  cgroups = {}, fixtureOnlyAllowMissingCgroup = false,
} = {}) {
  requireValue(process.platform === 'linux' && process.arch === 'x64' &&
    typeof runtimeDirectory === 'string' && isAbsolute(runtimeDirectory) &&
    typeof compilerWorkerPath === 'string' && isAbsolute(compilerWorkerPath) &&
    typeof dependencyDirectory === 'string' && isAbsolute(dependencyDirectory));
  const retained = new WeakMap();
  let active = false;
  let nodeLibraries;
  let pdfLibraries;

  async function inSlot(signal, execute) {
    requireActive(signal);
    if (active) throw failure('busy');
    active = true;
    try {
      return await execute();
    } catch (error) {
      const code = error?.code;
      if (typeof code === 'string' && code.startsWith('trusted-pdf-') &&
          Object.hasOwn(messages, code.slice('trusted-pdf-'.length))) throw error;
      throw failure();
    } finally {
      active = false;
    }
  }

  async function launch(mode, input, signal) {
    const kind = mode === 'compile' ? 'compile' : 'page';
    const budget = profiles[kind];
    const cgroupProcs = await cgroupFor(cgroups[kind], budget.memory, fixtureOnlyAllowMissingCgroup);
    const node = await realpath(process.execPath);
    nodeLibraries ??= libraries(node);
    if (kind === 'page') {
      pdfLibraries ??= libraries(join(dependencyDirectory, canvasBinary));
    }
    const systemLibraries = new Set([...(await nodeLibraries), ...(kind === 'page' ? await pdfLibraries : [])]);
    const sandbox = [
      '--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--clearenv',
      '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'TZ', 'UTC', '--setenv', 'DISABLE_SYSTEM_FONTS_LOAD', '1',
      '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
      '--ro-bind', node, '/node',
    ];
    const bind = (host, path) => sandbox.push('--ro-bind', host, path);
    for (const library of systemLibraries) bind(library, library);
    for (const [host, path] of trustedPdfAppFiles(kind, dependencyDirectory)) bind(host, '/app/' + path);
    if (kind === 'compile') {
      for (const path of runtimePaths) bind(join(runtimeDirectory, path), '/runtime/' + path);
      bind(compilerWorkerPath, '/runtime/' + compilerWorkerName);
    }
    const command = [
      '/usr/bin/prlimit', '--core=0:0', '--nofile=64:64', '--cpu=' + budget.cpu + ':' + budget.cpu,
      '--fsize=1048576:1048576', '--', '/usr/bin/bwrap', ...sandbox, '--chdir', '/app',
      '/node', '--max-old-space-size=' + budget.heap, '--wasm-max-mem-pages=4096', '/app/scripts/latex-trusted-pdf-cli.mjs',
    ];
    const nonce = randomBytes(32).toString('hex');
    const wire = await runChild(command, JSON.stringify({ ...input, mode, nonce }),
      { signal, wallMs: budget.wallMs, cgroupProcs });
    requireActive(signal);
    const { nonce: returned, value } = JSON.parse(wire.toString('utf8'));
    requireValue(returned === nonce && value && typeof value === 'object');
    return value;
  }

  async function compile(input, { signal } = {}) {
    return inSlot(signal, async () => {
      const binding = intakeBinding(input);
      const profile = prepareEvidenceCompile(input);
      const manifestSha256 = digestValue(profile.inputs);
      const files = input.files.map(file => ({ path: file.path, approved: true, sha256: file.sha256,
        bytes: Buffer.from(file.bytes).toString('base64') }));
      const output = await launch('compile', { engine: binding.engine, main: binding.main, files, manifestSha256 }, signal);
      const pdf = exactBytes(output.pdf, maxSavedPdfEvidenceBytes);
      const pdfSha256 = digest(pdf);
      requireValue(pdf.length > 0 && output.pdfSha256 === pdfSha256 && output.manifestSha256 === manifestSha256 &&
        output.runtimeRelease === compilerRelease && output.runtimeManifestSha256 === runtimeManifestSha256 &&
        output.workerSha256 === workerSha256 && output.wasmSha256 === wasmSha256 && isDigest(output.passLedgerSha256));
      const { pageCount, pdfSha256: inspected } = await launch('inspect', { pdf: output.pdf, pdfSha256 }, signal);
      requireValue(inspected === pdfSha256 && Number.isSafeInteger(pageCount) && pageCount > 0 && pageCount <= maxSavedPdfEvidencePage);
      const attestation = Object.freeze({ ...binding, manifestSha256, pdfSha256, runtimeRelease: compilerRelease,
        runtimeManifestSha256, workerSha256, wasmSha256, passLedgerSha256: output.passLedgerSha256 });
      const artifact = Object.freeze({ byteLength: pdf.length, pdfSha256, pageCount, attestation });
      retained.set(artifact, pdf);
      return artifact;
    });
  }

  async function projectPage(artifact, { page, signal } = {}) {
    return inSlot(signal, async () => {
      const pdf = retained.get(artifact);
      requireValue(pdf && Number.isSafeInteger(page) && page > 0 && page <= artifact.pageCount &&
        digest(pdf) === artifact.pdfSha256);
      const result = await launch('project', { pdf: pdf.toString('base64'), pdfSha256: artifact.pdfSha256, page }, signal);
      const png = exactBytes(result.png, maxSavedImageEvidenceBytes);
      const { width, height } = validateSavedImagePng(png);
      const pngSha256 = digest(png);
      requireValue(result.pngSha256 === pngSha256 && width === result.width && height === result.height &&
        Math.max(width, height) <= maxPngEdge && result.page === page && result.pageCount === artifact.pageCount &&
        result.pdfSha256 === artifact.pdfSha256 && result.source === 'pdf-text-layer' &&
        Array.isArray(result.runs) && result.runs.length > 0 && result.runs.length <= maxPageRuns);
      const runs = result.runs.map(({ text, box }) => {
        requireValue(isSavedPdfExcerptQuote(text) && box && [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
          box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 && box.x + box.width <= 1 && box.y + box.height <= 1);
        return { text, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
      });
      requireValue(Buffer.byteLength(JSON.stringify(runs)) <= maxPositionedTextBytes);
      return { page, pageCount: artifact.pageCount, width, height, runs, png,
        pdfSha256: artifact.pdfSha256, pngSha256, source: 'pdf-text-layer' };
    });
  }

  return Object.freeze({ compile, projectPage });
}
