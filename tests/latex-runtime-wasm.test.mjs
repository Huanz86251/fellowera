import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CTANFetcher, SiglumCompiler } from '@siglum/engine';
import { EnginePoisonedError, unpackTarGz } from 'glyphtex-engine';
import { compiledOutput, recordPdfPaint, reusableLocalOutput, previousIndexes, regeneratedIndexesMatch } from '../src/latex/compiledOutput.js';
import { createCompiler } from '../src/latex/compiler.js';
import { tryBiberDataSidecar } from '../src/latex/biberDataSidecar.js';
import { createCompileDeadline } from '../src/latex/compileDeadline.js';
import { compileFailureLabel, compilePackageSourceSwitchLabel } from '../src/latex/compileFailureLabel.js';
import { createCompileControlProgress } from '../src/latex/compileControlProgress.js';
import { webLocales } from '../src/app/web-locales.js';
import compileControlsCopy from '../src/latex/compile-controls-copy.json' with { type: 'json' };
import { loadGlyphtexBundle, loadGlyphtexWasm } from '../src/latex/glyphtexBundle.js';
import { compilerInputs, supplyMissingCompilerPaths } from '../src/latex/projectPaths.js';
import { missingGlyphtexFandol, unpackGlyphtexFandol } from '../src/latex/glyphtexFandol.js';
import { biberDataPin, biberRuntime, computerModernCommonPin, computerModernFullPin, glyphtexAssets, glyphtexOptionalPackages, glyphtexWasm,
  runtimeRelease, runtimeTexLiveYear, wordRuntime } from '../src/latex/runtime-config.js';
import { fetchComputerModernBundle, fetchLatinModernType1, readWordRuntime, wordWasmPin } from '../src/latex/runtimeBundleIntegrity.js';
import { observeRuntimeTransfer } from '../src/latex/runtimeTransfer.js';
import { fetchPinnedTexLiveArchive, maxTexLiveArchiveBytes, siglumPackageRoot } from '../src/latex/texlive-archive-delivery.js';
import { loadRuntimeWasm } from '../src/latex/runtimeWasm.js';
import { textForPackagePrescan } from '../src/latex/texPackagePrescan.js';
import { fileTrialDraft, useFileTrials } from '../src/latex/useFileTrials.js';
import { runWithLatinModernGuard } from '../tools/latex-latin-modern-deferral.mjs';
import { latexRuntimeAssets } from '../tools/latex-runtime-vite.mjs';

const url = 'https://runtime.example.test/latex/runtime/releases/tl2026-test/wasm/busytex.wasm';
const emptyModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const program = Uint8Array.of(...emptyModule,
  5, 3, 1, 0, 1, // one page of memory
  7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0); // export memory
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const wasm = () => new Response(program, { headers: { 'Content-Type': 'application/wasm' } });

function compilerClock(t, controller) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  t.mock.method(performance, 'now', () => Date.now());
  const deadline = createCompileDeadline(controller, undefined, {
    now: () => Date.now(), set: setTimeout, clear: clearTimeout,
  });
  t.after(deadline.close);
  return { deadline, tick: (ms) => t.mock.timers.tick(ms) };
}

test('only uses the current release and returns no bytes after invalid package responses', async (t) => {
  const root = 'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease;
  const requests = [];
  let canceled = false;
  const oversized = new ReadableStream({ cancel() { canceled = true; } });
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    requests.push(address);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    return address.startsWith(root) ? new Response(oversized, {
      headers: { 'Content-Length': String(maxTexLiveArchiveBytes + 1), 'X-Checksum': 'self-reported' },
    }) : new Response(Uint8Array.of(1, 2, 3));
  });
  assert.equal(await fetchPinnedTexLiveArchive(root, '../qrcode', { external: true }), null);
  assert.equal(await fetchPinnedTexLiveArchive(root, 'constructor', { external: true }), null);
  assert.deepEqual(requests, []);
  assert.equal(await fetchPinnedTexLiveArchive(root, 'qrcode', { external: true }), null);
  assert.equal(canceled, true);
  const route = '/api/texlive/qrcode?tlYear=' + runtimeTexLiveYear;
  assert.deepEqual(requests, [root + route, siglumPackageRoot + route]);
});

test('switches only after the package body stalls and cancels the reserve with the compile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = 'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease;
  const user = new AbortController();
  const requests = [];
  const { promise: reserveStarted, resolve: startReserve } = Promise.withResolvers();
  const { promise: firstByteRead, resolve: readFirstByte } = Promise.withResolvers();
  let body;
  let pulls = 0;
  t.mock.method(globalThis, 'fetch', async (address, { signal }) => {
    requests.push(signal);
    if (address.startsWith(root)) return new Response(new ReadableStream({
      start(controller) {
        body = controller;
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
      pull() { if (++pulls === 2) readFirstByte(); },
    }, { highWaterMark: 0 }));
    startReserve();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const transfer = fetchPinnedTexLiveArchive(root, 'qrcode', { external: true, signal: user.signal });
  const stopped = assert.rejects(transfer, { message: 'Stopped by author' });
  await Promise.resolve();
  t.mock.timers.tick(7000);
  body.enqueue(Uint8Array.of(1));
  await firstByteRead;
  t.mock.timers.tick(7999);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  await reserveStarted;
  assert.equal(requests[0].aborted, true);
  user.abort(new Error('Stopped by author'));
  await stopped;
  assert.equal(requests[1].aborted, true);
});

test('productive cold package bytes do not spend the native typesetting budget', async (t) => {
  const controller = new AbortController();
  const { deadline, tick } = compilerClock(t, controller);
  deadline.update('runtime-preparing');
  tick(23_000);
  deadline.update('runtime-ready');
  let transfer;
  const input = new Response(new ReadableStream({ start(stream) { transfer = stream; } }));
  const download = observeRuntimeTransfer(input, (sample, downloadComplete) =>
    deadline.update('packages', { name: 'qrcode', ...sample, downloadComplete })).body.getReader();
  for (let part = 1; part <= 8; ++part) {
    tick(15_000);
    transfer.enqueue(Uint8Array.of(part));
    assert.deepEqual((await download.read()).value, Uint8Array.of(part));
    assert.equal(controller.signal.aborted, false);
  }
  transfer.close();
  assert.equal((await download.read()).done, true);
  deadline.update('compiling', 'Compiling...');
  tick(10_000);
  deadline.update('mount', 'Mounting files...');
  tick(10_000);
  deadline.update('compile', 'Running pdflatex...');
  tick(45_000);
  deadline.update('companion', 'chapter.tex', 'init');
  tick(60_000);
  deadline.update('compile', 'Rerun 1/2...');
  tick(44_999);
  assert.equal(controller.signal.aborted, false);
  tick(1);
  assert.deepEqual(controller.signal.reason.compileFailure, { code: 'execution-timeout' });
});

test('stops a cold BusyTeX download after 20 seconds without response headers', async (t) => {
  const controller = new AbortController();
  const { deadline, tick } = compilerClock(t, controller);
  const requested = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', async (_address, { signal }) => {
    requested.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const compiled = loadRuntimeWasm(url, controller.signal, undefined,
    () => deadline.update('runtime-download', { value: 0 }));
  const blocked = assert.rejects(compiled, { compileFailure: { code: 'download-stalled', stage: 'runtime-download' } });
  await requested.promise;
  tick(19_000);
  deadline.update('runtime-download', { value: 0 });
  assert.equal(controller.signal.aborted, false);
  tick(1_000);
  await blocked;
  assert.equal(fetch.mock.callCount(), 1);
});

test('measures private attachment preparation independently of compiler loading and detects stalled work', (t) => {
  const controller = new AbortController();
  const { deadline, tick } = compilerClock(t, controller);
  const progress = createCompileControlProgress('pdflatex');
  for (let value = 0; value <= 30; value++) {
    deadline.update('attachments', { value, max: 40 });
    tick(15_000);
    assert.equal(controller.signal.aborted, false);
  }
  const step = { value: 30, max: 40 };
  assert.deepEqual(progress('attachments', step), { stage: 'attachments', pass: null, ...step });
  deadline.update('attachments', step);
  tick(5_000);
  assert.deepEqual(controller.signal.reason.compileFailure, { code: 'attachments-unavailable', stage: 'attachments' });
  for (const { id } of webLocales) {
    const label = compileFailureLabel(controller.signal.reason.compileFailure, id);
    assert.match(compileControlsCopy[id].preparingAttachments, /\S+…$/u, id);
    assert.ok(label, id);
    if (id !== 'en') {
      assert.notEqual(label, controller.signal.reason.message, id);
      assert.notEqual(compileControlsCopy[id].preparingAttachments, compileControlsCopy.en.preparingAttachments, id);
    }
  }
});

test('tracks managed font transfers as byte progress and stops a stalled body after its last byte', (t) => {
  const controller = new AbortController();
  const { deadline, tick } = compilerClock(t, controller);
  const progress = createCompileControlProgress('xelatex');
  deadline.update('font-assets', { name: 'fonts', value: 0, max: 41_545_328 });
  tick(19_000);
  const actual = { value: 1_000_000, max: 41_545_328 };
  deadline.update('font-assets', { ...actual, name: 'fonts' });
  assert.deepEqual(progress('font-assets', actual), { stage: 'font-assets', pass: null, ...actual });
  tick(19_000);
  deadline.update('font-assets', { name: 'fonts-2', value: 0, max: 41_545_328 });
  tick(19_999);
  assert.equal(controller.signal.aborted, false);
  tick(1);
  assert.deepEqual(controller.signal.reason.compileFailure, { code: 'download-stalled', stage: 'font-assets', name: 'fonts-2' });
});

test('supplies project-font progress and recovery instructions to all workbench locales', () => {
  assert.equal(compileControlsCopy.en.fontAssets, 'Downloading project fonts…');
  for (const { id } of webLocales) {
    assert.match(compileControlsCopy[id].fontAssets, /\S+…$/u);
    if (id !== 'en') assert.notEqual(compileControlsCopy[id].fontAssets, compileControlsCopy.en.fontAssets);
    for (const code of ['public-font-unavailable', 'public-font-integrity']) {
      const label = compileFailureLabel({ code }, id);
      assert.match(label, /\S/u, id);
      if (id !== 'en') assert.notEqual(label, compileFailureLabel({ code }, 'en'), id);
    }
  }
});

test('supplies package source switching and outage messages to all workbench locales', () => {
  const failure = { code: 'package-sources-unavailable' };
  for (const { id } of webLocales) {
    assert.match(compilePackageSourceSwitchLabel(id), /\S+…$/u);
    assert.ok(compileFailureLabel(failure, id));
    if (id !== 'en') {
      assert.notEqual(compilePackageSourceSwitchLabel(id), compilePackageSourceSwitchLabel('en'));
      assert.notEqual(compileFailureLabel(failure, id), compileFailureLabel(failure, 'en'));
    }
  }
});

test('leaves the project font reader in charge of its no-store transfer', async () => {
  const home = 'https://runtime.example.test/sub/latex/';
  let handle;
  const opened = [];
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(type, listener) { if (type === 'fetch') handle = listener; } },
    caches: { open: async name => {
      opened.push(name);
      return { match: async () => new Response('Regular offline asset') };
    } },
    URL, Response,
  });
  const dispatch = (path, cache) => {
    let intercepted;
    handle({ request: new Request(new URL('../' + path, home), { cache }), respondWith(value) { intercepted = value; } });
    return intercepted;
  };
  const managed = 'engines/latex/fonts/noto-cjk-sc-v2/NotoSerifCJKsc-Regular.otf';
  assert.equal(dispatch(managed, 'no-store'), undefined);
  assert.equal(opened.length, 0);
  assert.equal(await (await dispatch(managed, 'default')).text(), 'Regular offline asset');
  assert.equal(await (await dispatch('engines/pdf-edit/ordinary.ttf', 'no-store')).text(), 'Regular offline asset');
  assert.deepEqual(opened, ['strata-latex-offline-v2:' + home, 'strata-latex-offline-v2:' + home]);
});

test('a stalled XeLaTeX body retires its own download after the last advancing byte', async (t) => {
  const controller = new AbortController();
  const { deadline, tick } = compilerClock(t, controller);
  const worker = await readFile(new URL('../src/latex/tectonic.worker.js', import.meta.url), 'utf8');
  const source = worker.slice(worker.indexOf('async function initialize('), worker.indexOf('async function optionalPack('))
    .replace('import.meta.env.PROD', 'false');
  let binary;
  const readBinary = Promise.withResolvers();
  const readFirstByte = Promise.withResolvers();
  const engine = new Response(new ReadableStream({
    start(stream) { binary = stream; },
  }));
  const initialize = runInNewContext(source + '\ninitialize;', {
    URL, observeRuntimeTransfer, glyphtexBundleSha256: 'fixture',
    asset: async (url) => url.pathname.endsWith('fixture.wasm') ? engine : new Response('{}'),
    loadGlyphtexWasm: async (url, _scope, download) => {
      const response = await download(url);
      const reader = response.body.getReader();
      readBinary.resolve();
      await reader.read();
      readFirstByte.resolve();
      await reader.read();
    },
    loadGlyphtexBundle: async () => new Uint8Array(), unpackTarGz: () => new Map(), parsePackIndex: (index) => index,
  });
  const active = initialize('https://runtime.example.test/latex/', 'https://runtime.example.test/latex/fixture.wasm',
    ({ stage, detail }) => deadline.update(stage, detail));
  await readBinary.promise;
  tick(15_000);
  binary.enqueue(Uint8Array.of(1));
  await readFirstByte.promise;
  tick(19_999);
  assert.equal(controller.signal.aborted, false);
  tick(1);
  assert.deepEqual(controller.signal.reason.compileFailure, { code: 'download-stalled', stage: 'runtime-download' });
  binary.close();
  await active;
});

async function adaptedModule(specifier, imports = {}, adapt = source => source) {
  const address = new URL(import.meta.resolve(specifier));
  const source = await readFile(address, 'utf8');
  const resolve = name => imports[name] ?? (name.startsWith('/src/') ? new URL('..' + name, import.meta.url).href :
    (name.startsWith('.') ? new URL(name, address).href : import.meta.resolve(name)));
  const adapted = (latexRuntimeAssets().transform(source, fileURLToPath(address)) ?? source)
    .replace(/^((?:import|export)\b[^\n]*\bfrom |} from )'([^']+)'/gm, (_, prefix, name) => prefix + "'" + resolve(name) + "'")
    .replace(/\bimport\('([^']+)'\)/g, (_, name) => "import('" + resolve(name) + "')");
  return 'data:text/javascript;base64,' + Buffer.from(adapt(adapted)).toString('base64');
}

test('reuses only visibly painted byte-identical output for the same preview, independent of the new source map', async () => {
  const { signal } = new AbortController();
  const project = { main: 'paper.tex', title: 'Estuary', engine: 'pdflatex' };
  const input = new Uint8Array(512 * 1024 + 17);
  input.set([37, 80, 68, 70]);
  const pdf = await compiledOutput(input, project, null, signal);
  const previous = { pdf, project };
  assert.equal(pdf.type, 'application/pdf');
  assert.notEqual(await compiledOutput(input, project, previous, signal), pdf, 'Unpainted output is retryable');
  recordPdfPaint(pdf, true);
  const next = { ...project, files: { 'paper.tex': '% shifted source' } };
  assert.equal(await compiledOutput(input.slice(), next, previous, signal), pdf);
  for (const delta of [{ main: 'figure.tex' }, { title: 'Renamed' }, { engine: 'xelatex' }]) {
    assert.notEqual(await compiledOutput(input, { ...next, ...delta }, previous, signal), pdf);
  }
  for (const offset of [0, 64 * 1024, input.length - 1]) {
    const changed = input.slice();
    changed[offset] ^= 1;
    const result = await compiledOutput(changed, next, previous, signal);
    assert.notEqual(result, pdf);
    assert.deepEqual(new Uint8Array(await result.arrayBuffer()), changed);
  }
  assert.equal((await compiledOutput(input.subarray(1), next, previous, signal)).size, input.length - 1);
  recordPdfPaint(pdf, false);
  assert.notEqual(await compiledOutput(input, project, previous, signal), pdf, 'A paint error must allow a fresh reader');
});

test('only reuses a painted static paper on the same day, never a failed or time-dependent build', () => {
  const pdf = new Blob(['pdf']);
  const completedAt = new Date(2026, 11, 15, 23, 59).getTime();
  const project = { files: { 'main.tex': '\\today' } };
  const result = { pdf, completedAt, project, bibliography: 'current' };
  assert.equal(reusableLocalOutput(result, completedAt), false);
  recordPdfPaint(pdf, true);
  assert.equal(reusableLocalOutput(result, completedAt + 3000), true);
  for (const delay of [-1, 60000, 300001]) assert.equal(reusableLocalOutput(result, completedAt + delay), false);
  for (const command of ['time', 'directlua', 'pdfuniformdeviate', 'currenttime']) {
    project.files['parts.tex'] = '\\' + command;
    assert.equal(reusableLocalOutput(result, completedAt + 1), false);
  }
  delete project.files['parts.tex'];
  recordPdfPaint(pdf, false);
  assert.equal(reusableLocalOutput(result, completedAt), false);
});

test('a lost preview cannot swallow the new output or publish a cancelled compile', async () => {
  const ctrl = new AbortController();
  const project = { main: 'p.tex', title: 'Retest', engine: 'pdflatex' };
  const input = Uint8Array.of(37, 80, 68, 70);
  const pdf = new Blob([input], { type: 'application/pdf' });
  recordPdfPaint(pdf, true);
  pdf.stream = () => { throw new Error('Cannot re-read the prior preview'); };
  const result = await compiledOutput(input, project, { project, pdf }, ctrl.signal);
  assert.notEqual(result, pdf);
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), input);
  pdf.stream = () => new ReadableStream({ start(sink) {
    ctrl.abort();
    sink.enqueue(input);
    sink.close();
  } });
  await assert.rejects(compiledOutput(input, project, { project, pdf }, ctrl.signal), { name: 'AbortError' });
});

test('the compiler consumes the transferred PDF buffer while leaving caller attachments reusable', async () => {
  const { SiglumCompiler: LocalCompiler } = await import(await adaptedModule('@siglum/engine/compiler'));
  const runner = new LocalCompiler({ enableDocCache: false, enableCtan: false });
  const attachment = Uint8Array.of(77, 89, 10, 99);
  const additionalFiles = { 'figure.png': attachment.subarray(1, 3), 'caption.tex': '河口' };
  let transferred, mounted;
  runner.workerReady = true;
  runner.worker = { postMessage(message, transfer) {
    mounted = structuredClone(message.ctanFiles, { transfer });
    transferred = Uint8Array.of(37, 80, 68, 70).buffer;
    const current = runner.pendingCompile;
    runner.pendingCompile = null;
    void current.resolve({ success: true, pdfData: transferred });
  } };
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await runner.compile('\\documentclass{article}\\begin{document}Test\\end{document}', { additionalFiles, freshAuxiliary: true });
    assert.equal(result.pdf.buffer, transferred);
    assert.deepEqual(attachment, Uint8Array.of(77, 89, 10, 99));
    assert.deepEqual(mounted['/figure.png'], Uint8Array.of(89, 10));
    assert.equal(new TextDecoder().decode(mounted['/caption.tex']), '河口');
  }
});

test('ViTeX skips document format caching and keeps aux files across calls with the same source', async (t) => {
  const { SiglumCompiler: LocalCompiler } = await import(await adaptedModule('@siglum/engine/compiler'));
  const { fileSystem } = await import('@siglum/filesystem');
  const mount = t.mock.method(fileSystem, 'mountAuto', async () => {});
  const readFormat = t.mock.method(fileSystem, 'readBinary', async () => null);
  t.mock.method(fileSystem, 'readFile', async () => null);
  t.mock.method(fileSystem, 'writeFile', async () => {});
  const runner = new LocalCompiler({ enableDocCache: false, enableCtan: false });
  const generateFormat = t.mock.method(runner, 'generateFormat', async () => null);
  const requests = [];
  runner.workerReady = true;
  runner.worker = { postMessage(message) {
    requests.push(message);
    const current = runner.pendingCompile;
    runner.pendingCompile = null;
    void current.resolve({ success: true, pdfData: Uint8Array.of(1).buffer, auxFilesToCache: { '.aux': 'new label' } });
  } };
  for (const [proof, freshAuxiliary] of [['first proof'], ['first proof'], ['first proof', true], ['second proof']]) {
    const result = await runner.compile('% ' + proof + '\n\\documentclass{article}\n\\begin{document}\\label{calibration}\\end{document}', { freshAuxiliary });
    assert.deepEqual(result.pdf, Uint8Array.of(1));
  }
  assert.deepEqual(requests.map(({ cachedFormat }) => cachedFormat), [null, null, null, null]);
  assert.deepEqual(requests.map(({ cachedAuxFiles }) => cachedAuxFiles), [null, { '.aux': 'new label' }, null, null]);
  assert.deepEqual(mount.mock.calls.map(({ arguments: [path] }) => path), ['/aux-cache']);
  assert.equal(readFormat.mock.callCount(), 0);
  assert.equal(generateFormat.mock.callCount(), 0);
});

test('stops a host font bundle at the compiler boundary and preserves successful cache reuse', { timeout: 4000 }, async (t) => {
  const storage = await adaptedModule('@siglum/engine/storage');
  const bundles = await adaptedModule('@siglum/engine/bundles', { './storage.js': storage });
  const host = await adaptedModule('@siglum/engine/compiler', { './bundles.js': bundles, './storage.js': storage });
  const engine = await adaptedModule('@siglum/engine', { './compiler.js': host, './bundles.js': bundles, './storage.js': storage });
  const { createCompiler: openCompiler } = await import(await adaptedModule('../src/latex/compiler.js', { '@siglum/engine': engine }));
  const { SiglumCompiler: Runtime } = await import(host);
  const { saveBundleToCache } = await import(storage);
  const { fileSystem } = await import('@siglum/filesystem');
  const baseURI = 'https://runtime.example.test/latex/';
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  const cached = new Map();
  const writes = [];
  const published = Promise.withResolvers();
  let pauseWrite;
  t.mock.method(fileSystem, 'mountAuto', async () => {});
  t.mock.method(fileSystem, 'writeFile', async () => {});
  t.mock.method(fileSystem, 'mkdir', async () => pauseWrite?.());
  t.mock.method(fileSystem, 'readBinary', async (path) => cached.get(path) ?? null);
  t.mock.method(fileSystem, 'writeBinary', async (path, bytes) => {
    cached.set(path, Uint8Array.from(bytes));
    writes.push(path);
    published.resolve();
  });
  const body = Buffer.from('A small synthetic font archive.');
  const gzip = gzipSync(body);
  const pending = [Promise.withResolvers(), Promise.withResolvers()];
  const replies = [];
  const workers = [];
  let downloads = 0;
  const load = t.mock.method(globalThis, 'fetch', async (address, { signal } = {}) => {
    assert.match(String(address), /\/cm-super\.data\.gz$/);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(gzip.subarray(0, 3));
        signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        pending[downloads++].resolve({ controller, signal });
      },
    }), { headers: { 'Content-Type': 'application/gzip' } });
  });
  t.mock.method(Runtime.prototype, 'init', async () => {});
  t.mock.method(Runtime.prototype, 'compile', async function () {
    if (!this.worker) {
      this.worker = {
        stopped: false,
        terminate() { this.stopped = true; },
        postMessage(reply) { assert.equal(this.stopped, false); replies.push(reply); },
      };
      workers.push(this.worker);
    }
    await this._handleBundleFetchRequest({ requestId: 'font-request', bundleName: 'cm-super' });
    return { success: false, log: '' };
  });
  const source = '\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\pdfmapfile{+cm-super-t1.map}\n' +
    '\\begin{document}\nCrème brûlée.\n\\end{document}';
  const project = { engine: 'pdflatex', main: 'paper.tex', files: { 'paper.tex': source } };
  const stopped = new AbortController();
  const first = openCompiler(() => {}, false);
  t.after(() => first.close());
  const aborted = assert.rejects(first.compile(project, stopped.signal), { name: 'AbortError' });
  const initial = await pending[0].promise;
  assert.ok(initial.signal instanceof AbortSignal);
  stopped.abort();
  first.close();
  await aborted;
  assert.equal(initial.signal.aborted, true);
  assert.equal(workers[0].stopped, true);
  assert.deepEqual(replies, []);
  assert.deepEqual(writes, []);

  const active = openCompiler(() => {}, false);
  t.after(() => active.close());
  const retry = active.compile(project, undefined, { retryPackages: true });
  const next = await pending[1].promise;
  next.controller.enqueue(gzip.subarray(3));
  next.controller.close();
  await retry;
  await published.promise;
  assert.equal(replies[0].success, true);
  assert.deepEqual(Buffer.from(replies[0].bundleData), body);
  assert.equal(writes.length, 1);
  await active.compile(project);
  assert.equal(workers.length, 2);
  assert.equal(replies[1].success, true);
  assert.equal(load.mock.callCount(), 2);
  assert.equal(writes.length, 1);

  active.close();
  const warm = openCompiler(() => {}, false);
  t.after(() => warm.close());
  await warm.compile(project);
  assert.equal(replies[2].success, true);
  assert.deepEqual(Buffer.from(replies[2].bundleData), body);
  assert.equal(load.mock.callCount(), 2);

  const readyToWrite = Promise.withResolvers();
  const resumeWrite = Promise.withResolvers();
  pauseWrite = () => { readyToWrite.resolve(); return resumeWrite.promise; };
  const canceledWrite = new AbortController();
  const publishing = saveBundleToCache('stopped-font', Uint8Array.of(1, 2), canceledWrite.signal);
  await readyToWrite.promise;
  canceledWrite.abort();
  resumeWrite.resolve();
  assert.equal(await publishing, false);
  assert.equal(writes.length, 1);
});

test('the pre-scan keeps active publisher options and literal package requests', async t => {
  const { BundleManager } = await import(await adaptedModule('@siglum/engine/bundles'));
  const manager = new BundleManager();
  manager._initFromBundlesData({ bundles: { latex: {} }, packages: { natbib: 'latex' } });
  manager.packageDeps = { packages: { natbib: ['citeref'], explicitproof: ['citeref'] } };
  const main = 'journal.tex';
  const classPath = 'elsarticle.cls';
  const classText = String.raw`\RequirePackage{natbib}
\DeclareOption{times}{\IfFileExists{txfonts.sty}{\RequirePackage{txfonts}}{}}
\DeclareOption{endfloat}{\RequirePackage{endfloat}}
\DeclareOption{endfloats}{\RequirePackage[markers]{endfloat}}`;
  const source = (options = 'preprint,12pt') => String.raw`\documentclass[${options}]{elsarticle}
\usepackage{booktabs}
\begin{document}Package witness.\end{document}`;
  const scan = (source, additionalFiles) => manager.prescanForCtanPackages(source, 'pdflatex', additionalFiles, main).ctanPackages;
  const files = { [classPath]: classText, [main]: source() };
  assert.equal(await textForPackagePrescan({ main, files }), null);
  assert.deepEqual(scan(source(), { [classPath]: classText }), ['booktabs', 'txfonts', 'endfloat']);
  assert.deepEqual(scan(source() + String.raw`\usepackage{citeref}`, { [classPath]: classText }),
    ['booktabs', 'citeref', 'txfonts', 'endfloat']);
  assert.deepEqual(scan(source() + String.raw`\usepackage{explicitproof}`, { [classPath]: classText }),
    ['booktabs', 'explicitproof', 'txfonts', 'endfloat', 'citeref']);
  // The native publisher bytes have their own independent offline replay.
  t.mock.method(crypto.subtle, 'digest', async () =>
    Uint8Array.from(Buffer.from('40af0200a8ad6777126f93bf7be6ab3046fa7c3ef1073307f0809703602e59da', 'hex')).buffer);
  for (const [options, expected] of [
    ['preprint,12pt', ['booktabs']],
    ['preprint, times', ['booktabs', 'txfonts']],
    ['preprint,endfloat', ['booktabs', 'endfloat']],
    ['preprint,endfloats', ['booktabs', 'endfloat']],
    ['preprint,times,endfloat', ['booktabs', 'txfonts', 'endfloat']],
  ]) {
    const input = { ...files, [main]: source(options) };
    const projected = await textForPackagePrescan({ main, files: input });
    assert.deepEqual(scan(source(options), projected), expected);
    assert.equal(projected[classPath].length, classText.length);
    assert.equal(input[classPath], classText);
  }
  for (const input of [
    { ...files, [main]: String.raw`\PassOptionsToClass{times}{elsarticle}` + '\n' + source() },
    { ...files, [main]: source(String.raw`\selectedOptions`) },
    { ...files, 'archived-draft.tex': String.raw`\usepackage{chemfig}` },
  ]) assert.equal(await textForPackagePrescan({ main, files: input }), null);
});

test('package planning ignores comments and printed examples in the main file and its dependencies', async () => {
  const { BundleManager, extractFontNames } = await import(await adaptedModule('@siglum/engine/bundles'));
  const manager = new BundleManager();
  manager._initFromBundlesData({ bundles: { latex: {}, spare: {} }, packages: { article: 'latex', 'printed-only': 'spare' } });
  const source = [String.raw`\documentclass{article}`,
    String.raw`\usepackage{listings} % \usepackage{printed-only}`,
    String.raw`% \usepackage{minted} % FellowEra disabled unused minted because it requires shell escape.`,
    String.raw`\setmainfont{Active Family} % \setmainfont{Commented Family}`,
    String.raw`\newcommand{\literalpercent}{\%}\usepackage{local}`, String.raw`\input{child}`,
    String.raw`\begin{document}`, String.raw`\begin{lstlisting}`, String.raw`\usepackage{example-only}`,
    String.raw`\setmainfont{Printed Family}`,
    String.raw`\end{lstlisting}`, String.raw`\verb|\usepackage{inline-only}|`, String.raw`\end{document}`].join('\r');
  const style = Buffer.from(String.raw`\RequirePackage{hyperref} % \RequirePackage{style-example}`);
  const files = {
    'chapter/local.sty': style,
    'chapter/child.tex': String.raw`\RequirePackage{booktabs} % \RequirePackage{child-example}` + '\r\n' +
      String.raw`\newfontfamily\headingfont{Child Family} % \setmainfont{Commented Child}`,
    'chapter/options.cls': String.raw`% \LoadClass{class-example}` + '\r\n' + String.raw`\RequirePackage{caption}`,
  };
  assert.deepEqual(manager.checkPackages(source, 'pdflatex'), { packages: ['listings', 'local', 'article'], bundles: ['latex'] });
  const scan = main => manager.prescanForCtanPackages(main, 'pdflatex', files, 'chapter/paper.tex').ctanPackages;
  assert.deepEqual(scan(source), ['listings', 'hyperref', 'booktabs', 'caption']);
  assert.deepEqual(scan(String.raw`\usepackage{minted}` + '\n' + source), ['minted', 'listings', 'hyperref', 'booktabs', 'caption']);
  assert.deepEqual(extractFontNames(source, files), ['Active Family', 'Child Family']);
  assert.equal(style.toString(), String.raw`\RequirePackage{hyperref} % \RequirePackage{style-example}`);
});

const beamerBundles = {
  bundles: { core: {}, utils: {}, hyperref: { requires: ['graphics', 'tex-generic'] }, graphics: {}, 'tex-generic': {} },
  packages: { article: 'core', etoolbox: 'utils', hyperref: 'hyperref', graphicx: 'graphics' },
  engines: { pdflatex: { required: ['core'] } },
};

test('the stock Beamer class plans its local compiler bundles without new mirror packages', async () => {
  const { BundleManager } = await import(await adaptedModule('@siglum/engine/bundles'));
  const manager = new BundleManager();
  manager._initFromBundlesData(beamerBundles);
  const plan = (source, files) => manager.prescanForCtanPackages(source, 'pdflatex', files, 'chapter/slides.tex');
  const beamer = String.raw`\documentclass[noamsthm]{beamer}`;
  assert.deepEqual(plan('% !TeX program = pdflatex\n' + beamer), {
    bundledPackages: [], ctanPackages: ['beamer'], additionalBundles: ['utils', 'hyperref', 'graphics', 'tex-generic'],
  });
  assert.deepEqual(plan(beamer + '\n' + String.raw`\usepackage{graphicx}`).additionalBundles, ['utils', 'hyperref', 'tex-generic']);
  assert.deepEqual(plan(beamer, { 'chapter/etoolbox.sty': '' }).additionalBundles, ['hyperref', 'graphics', 'tex-generic']);
  assert.deepEqual(plan(beamer, { 'chapter/beamerbasemodes.sty': '' }).additionalBundles, ['hyperref', 'graphics', 'tex-generic']);
  assert.deepEqual(plan(beamer, { 'chapter/hyperref.sty': '' }).additionalBundles, ['utils']);

  const localClass = { 'chapter/./beamer.cls': String.raw`\ProvidesClass{beamer}\LoadClass{article}` };
  assert.deepEqual(plan(beamer, localClass).ctanPackages, []);
  assert.deepEqual(plan(beamer + '\n' + String.raw`\RequirePackage{beamer}`, localClass).additionalBundles, []);

  const article = String.raw`\documentclass{article}`;
  for (const source of [article, String.raw`% \documentclass{beamer}` + '\n' + article,
    article + '\n' + String.raw`\verb|\LoadClass{beamer}|`,
    String.raw`\begin{verbatim}` + '\n' + beamer + '\n' + String.raw`\end{verbatim}` + '\n' + article,
    article + '\n' + String.raw`\RequirePackage{beamer}`]) {
    assert.deepEqual(plan(source).additionalBundles, []);
  }
  assert.deepEqual(plan(article, { 'examples/deck.tex': beamer }).additionalBundles, []);
});

test('Beamer planning uses the manuscript while BusyTeX receives the reference instrumentation', async t => {
  const bundles = await adaptedModule('@siglum/engine/bundles');
  const host = await adaptedModule('@siglum/engine/compiler', { './bundles.js': bundles });
  const engine = await adaptedModule('@siglum/engine', { './bundles.js': bundles, './compiler.js': host });
  const { createCompiler: openCompiler } = await import(await adaptedModule('../src/latex/compiler.js', { '@siglum/engine': engine }));
  const { SiglumCompiler: Runtime } = await import(host);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: 'https://runtime.example.test/latex/' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });

  const requests = [];
  const prescans = [];
  t.mock.method(Runtime.prototype, 'init', async function () {
    this.bundleManager._initFromBundlesData(beamerBundles);
    t.mock.method(this.ctanFetcher, 'batchFetchPackages', async packages => {
      prescans.push(packages);
      return { fetched: [], failed: [], skipped: [] };
    });
    this.workerReady = true;
    this.worker = { terminate() {}, postMessage: message => {
      requests.push(message);
      const pending = this.pendingCompile;
      this.pendingCompile = null;
      void pending.resolve({ success: true, pdfData: Uint8Array.of(1).buffer });
    } };
  });
  const compiler = openCompiler(() => {}, false);
  t.after(() => compiler.close());
  const main = 'chapter/slides.tex';
  const source = String.raw`\documentclass{beamer}\begin{document}\begin{frame}Station.\end{frame}\end{document}`;
  const result = await compiler.compile({ main, engine: 'pdflatex', files: { [main]: source } }, undefined, { freshAuxiliary: true });
  assert.equal(result.success, true);
  assert.deepEqual(prescans, [['beamer']]);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].bundleNames, ['core', 'graphics', 'utils', 'hyperref', 'tex-generic']);
  assert.match(requests[0].source, /^\\makeatletter/u);
  assert.ok(requests[0].source.endsWith(source));
});

test('the pre-scan defers conditional algorithm2e dependencies to native recovery', async () => {
  const { BundleManager } = await import(await adaptedModule('@siglum/engine/bundles'));
  const manager = new BundleManager();
  manager._initFromBundlesData({ bundles: { latex: {} }, packages: { color: 'latex', ifthen: 'latex', xspace: 'latex' } });
  manager.packageDeps = { packages: {
    algorithm2e: ['color', 'endfloat', 'ifoddpage', 'ifthen', 'relsize', 'tocbibind', 'xspace'],
    'other-provider': ['endfloat', 'tocbibind'],
  } };
  const scan = source => manager.prescanForCtanPackages(source).ctanPackages;
  for (const source of [String.raw`\usepackage{algorithm2e}`, String.raw`\usepackage[endfloat,dotocloa]{algorithm2e}`]) {
    assert.deepEqual(scan(source), ['algorithm2e', 'ifoddpage', 'relsize']);
  }
  assert.deepEqual(scan(String.raw`\usepackage{algorithm2e,endfloat,tocbibind}`),
    ['algorithm2e', 'endfloat', 'tocbibind', 'ifoddpage', 'relsize']);
  assert.deepEqual(scan(String.raw`\usepackage{algorithm2e,other-provider}`),
    ['algorithm2e', 'other-provider', 'ifoddpage', 'relsize', 'endfloat', 'tocbibind']);
});

test('pdfLaTeX omits the stock PGFPlots Lua dependency while preserving independent requests', async () => {
  const { BundleManager } = await import(await adaptedModule('@siglum/engine/bundles'));
  const manager = new BundleManager();
  manager._initFromBundlesData({
    bundles: { core: {}, graphics: {}, 'tex-luatex': {} },
    packages: { article: 'core', graphicx: 'graphics', luatexbase: 'tex-luatex', ctablestack: 'tex-luatex' },
  });
  manager.packageDeps = { packages: {
    pgfplots: ['graphicx', 'luatexbase'], luatexbase: ['ctablestack'], 'other-provider': ['luatexbase'],
  } };
  const plot = String.raw`\documentclass{article}\usepackage{pgfplots}`;
  const plan = (source = plot, engine = 'pdflatex', files) => manager.prescanForCtanPackages(source, engine, files, 'chapter/plot.tex');
  assert.deepEqual(plan(), {
    bundledPackages: ['article', 'graphicx'], ctanPackages: ['pgfplots'], additionalBundles: ['graphics'],
  });

  const explicit = plot + String.raw`\usepackage{luatexbase}`;
  assert.ok(manager.checkPackages(explicit, 'pdflatex').bundles.includes('tex-luatex'));
  assert.ok(plan(explicit).bundledPackages.includes('luatexbase'));
  assert.deepEqual(plan(plot + String.raw`\usepackage{other-provider}`).additionalBundles, ['graphics', 'tex-luatex']);
  assert.deepEqual(plan(plot, 'lualatex').additionalBundles, ['graphics', 'tex-luatex']);
  assert.deepEqual(plan(plot, 'xelatex').additionalBundles, ['graphics', 'tex-luatex']);

  const local = plan(plot, 'pdflatex', { 'chapter/./pgfplots.sty': String.raw`\RequirePackage{luatexbase}` });
  assert.deepEqual(local.ctanPackages, []);
  assert.deepEqual(local.additionalBundles, ['tex-luatex']);
});

test('the pre-scan adds logreq for stock BibLaTeX and honors project package shadows', async () => {
  const { BundleManager } = await import(await adaptedModule('@siglum/engine/bundles'));
  const manager = new BundleManager();
  manager._initFromBundlesData({ bundles: { core: {} }, packages: { article: 'core' } });
  const article = String.raw`\documentclass{article}`;
  const biblatex = article + '\n' + String.raw`\usepackage[backend=biber]{biblatex}`;
  const useLogreq = String.raw`\RequirePackage{logreq}`;
  const plan = (source, files) => manager.prescanForCtanPackages(source, 'pdflatex', files, 'chapter/main.tex').ctanPackages;

  assert.deepEqual(plan(biblatex), ['biblatex', 'logreq']);
  assert.deepEqual(plan(article + '\n' + String.raw`\usepackage[backend=bibtex]{biblatex,logreq}`), ['biblatex', 'logreq']);
  assert.deepEqual(plan(article + '\n' + String.raw`\input{setup}`, {
    'chapter/setup.tex': String.raw`\RequirePackageWithOptions{biblatex}`,
  }), ['biblatex', 'logreq']);
  assert.deepEqual(plan(biblatex, { 'chapter/biblatex.sty': '' }), []);
  assert.deepEqual(plan(biblatex, { 'chapter/biblatex.sty': useLogreq }), ['logreq']);
  assert.deepEqual(plan(biblatex, { 'chapter/logreq.sty': '' }), ['biblatex']);
  assert.deepEqual(plan(biblatex, { 'chapter/biblatex.cls': '', 'chapter/logreq.cls': '' }), ['biblatex', 'logreq']);
  assert.deepEqual(plan(String.raw`\documentclass{biblatex}`), ['biblatex']);
  assert.deepEqual(plan(article + '\n' + String.raw`% \usepackage{biblatex}` + '\n' + String.raw`\verb|\usepackage{biblatex}|`), []);
});

test('the first BibLaTeX compile carries local logreq and preserves optional mirror access', async t => {
  const bundles = await adaptedModule('@siglum/engine/bundles');
  const ctan = await adaptedModule('@siglum/engine/ctan');
  const host = await adaptedModule('@siglum/engine/compiler', { './bundles.js': bundles, './ctan.js': ctan });
  const engine = await adaptedModule('@siglum/engine', { './bundles.js': bundles, './compiler.js': host, './ctan.js': ctan });
  const { createCompiler: openCompiler } = await import(await adaptedModule('../src/latex/compiler.js', { '@siglum/engine': engine }));
  const { SiglumCompiler: Runtime } = await import(host);
  const { CTANFetcher: ArchiveFetcher } = await import(ctan);
  const local = 'https://runtime.example.test';
  const mirror = 'https://packages.siglum.org';
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: local + '/latex/' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request'); });
  t.mock.method(ArchiveFetcher.prototype, 'lookupPackageForFile', async () => null);
  t.mock.method(ArchiveFetcher.prototype, 'loadPackageFromCache', async () => null);
  const downloads = [];
  const archiveFile = name => `/texlive/texmf-dist/tex/latex/${name}/${name}.sty`;
  t.mock.method(ArchiveFetcher.prototype, 'fetchTexLivePackage', async function (name) {
    downloads.push([name, new URL(this.proxyUrl).origin]);
    const files = new Map([[archiveFile(name), Uint8Array.of(name.length)]]);
    for (const [path, bytes] of files) this.fileCache.set(path, bytes);
    return { files, dependencies: [] };
  });
  const firstPass = [];
  t.mock.method(Runtime.prototype, 'init', async function () {
    this.bundleManager._initFromBundlesData({ bundles: { core: {} }, packages: { article: 'core' } });
    this.workerReady = true;
    this.worker = { terminate() {}, postMessage: request => {
      firstPass.push({ request, downloads: downloads.splice(0) });
      const pending = this.pendingCompile;
      this.pendingCompile = null;
      void pending.resolve({ success: true, pdfData: Uint8Array.of(1).buffer });
    } };
  });

  const source = String.raw`\documentclass{article}\usepackage{biblatex,optional-proof}`;
  const project = { main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': source } };
  for (const enabled of [false, true]) {
    const compiler = openCompiler(() => {}, enabled);
    try {
      assert.equal((await compiler.compile(project, undefined, { freshAuxiliary: true })).success, true);
    } finally { compiler.close(); }
  }
  assert.equal(firstPass.length, 2);
  assert.deepEqual(firstPass[0].downloads, [['biblatex', local], ['logreq', local]]);
  assert.deepEqual(firstPass[1].downloads, [['biblatex', local], ['optional-proof', mirror], ['logreq', local]]);
  for (const { request } of firstPass) {
    assert.equal(request.type, 'compile');
    assert.ok(request.source.endsWith(source));
    assert.deepEqual(request.ctanFiles[archiveFile('logreq')], Uint8Array.of(6));
  }
});

test('retries failed TeX catalogs and restores aliases to pinned packages on the same page', async t => {
  const bundles = await adaptedModule('@siglum/engine/bundles');
  const ctan = await adaptedModule('@siglum/engine/ctan');
  const host = await adaptedModule('@siglum/engine/compiler', { './bundles.js': bundles, './ctan.js': ctan });
  const engine = await adaptedModule('@siglum/engine', { './bundles.js': bundles, './compiler.js': host, './ctan.js': ctan });
  const { createCompiler: openCompiler } = await import(await adaptedModule('../src/latex/compiler.js', { '@siglum/engine': engine }));
  const { SiglumCompiler: Runtime } = await import(host);
  const { CTANFetcher: ArchiveFetcher } = await import(ctan);
  const local = 'https://runtime.example.test';
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: local + '/latex/' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  let restored = false;
  let invalidFontIndex = false;
  let pendingFileIndex;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    const catalog = url.pathname.split('/').at(-1);
    assert.equal(url.origin, local);
    requests.push([catalog, options?.cache ?? 'default']);
    if (catalog === 'file-to-package.json') {
      if (pendingFileIndex) {
        const start = pendingFileIndex;
        pendingFileIndex = null;
        return new Response(new ReadableStream({
          start(controller) {
            options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
            start.resolve({ controller, signal: options.signal });
          },
        }));
      }
      return restored ? Response.json({ 'algorithm.sty': 'algorithms' }) : new Response(null, { status: 503 });
    }
    assert.equal(catalog, 'font-name-to-package.json');
    if (invalidFontIndex) return Response.json({ fandolsong: [] });
    return restored ? Response.json({ fandolsong: 'fandol' }) :
      new Response('<html>Maintenance</html>', { headers: { 'Content-Type': 'text/html' } });
  });
  t.mock.method(ArchiveFetcher.prototype, 'loadPackageFromCache', async () => null);
  const downloaded = new Set();
  t.mock.method(ArchiveFetcher.prototype, 'fetchTexLivePackage', async function (name) {
    assert.equal(new URL(this.proxyUrl).origin, local);
    downloaded.add(name);
    return { files: new Map(), dependencies: [] };
  });
  t.mock.method(Runtime.prototype, 'init', async function () {
    if (this.workerReady) return;
    this.bundleManager._initFromBundlesData({ bundles: { core: {} }, packages: { article: 'core', fontspec: 'core' } });
    this.workerReady = true;
    this.worker = { terminate() {}, postMessage: request => {
      assert.equal(request.type, 'compile');
      const pending = this.pendingCompile;
      this.pendingCompile = null;
      void pending.resolve({ success: true, pdfData: Uint8Array.of(1).buffer });
    } };
  });
  let received;
  const compiler = openCompiler((stage, detail) => {
    if (stage === 'packages' && ['file-to-package', 'font-name-to-package'].includes(detail.name)) {
      assert.equal(detail.catalogIndex, true);
      if (detail.name === 'file-to-package' && detail.value > 0) received?.resolve();
    }
  }, false);
  t.after(() => compiler.close());
  const compile = (engine, preamble, signal) => compiler.compile({ engine, main: 'main.tex', files: {
    'main.tex': ['\\documentclass{article}', preamble, '\\begin{document}A catalog fixture.\\end{document}'].join('\n'),
  } }, signal, { retryPackages: true });
  await compile('pdflatex', String.raw`\usepackage{algorithm,qrcode}`);
  await compile('lualatex', String.raw`\usepackage{fontspec}\setmainfont{FandolSong}`);
  invalidFontIndex = true;
  await compile('lualatex', String.raw`\usepackage{fontspec}\setmainfont{FandolSong}`);
  invalidFontIndex = false;
  assert.deepEqual([...downloaded], ['qrcode']);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  t.mock.method(performance, 'now', () => Date.now());
  const stalledIndex = pendingFileIndex = Promise.withResolvers();
  const stalledCompile = compile('pdflatex', String.raw`\usepackage{qrcode}`);
  const stalledTransfer = await stalledIndex.promise;
  t.mock.timers.tick(7999);
  assert.equal(stalledTransfer.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(stalledTransfer.signal.aborted, true);
  await stalledCompile;

  const canceledIndex = pendingFileIndex = Promise.withResolvers();
  const author = new AbortController();
  const stopped = assert.rejects(compile('pdflatex', String.raw`\usepackage{algorithm}`, author.signal),
    { message: 'Stopped by author' });
  const canceledTransfer = await canceledIndex.promise;
  author.abort(new Error('Stopped by author'));
  await stopped;
  assert.equal(canceledTransfer.signal.aborted, true);

  restored = true;
  const slowIndex = pendingFileIndex = Promise.withResolvers();
  const slowCompile = compile('pdflatex', String.raw`\usepackage{algorithm}`);
  const slowTransfer = await slowIndex.promise;
  const encoder = new TextEncoder();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(7000);
  received = Promise.withResolvers();
  slowTransfer.controller.enqueue(encoder.encode('{"algorithm.sty"'));
  await received.promise;
  t.mock.timers.tick(7000);
  assert.equal(slowTransfer.signal.aborted, false);
  slowTransfer.controller.enqueue(encoder.encode(':"algorithms"}'));
  slowTransfer.controller.close();
  await slowCompile;
  await compile('lualatex', String.raw`\usepackage{fontspec}\setmainfont{FandolSong}`);
  assert.deepEqual([...downloaded], ['qrcode', 'algorithms', 'fandol']);
  await compile('pdflatex', String.raw`\usepackage{algorithm}`);
  await compile('lualatex', String.raw`\usepackage{fontspec}\setmainfont{FandolSong}`);
  assert.deepEqual(requests, [
    ['file-to-package.json', 'default'], ['font-name-to-package.json', 'default'],
    ['font-name-to-package.json', 'reload'],
    ['file-to-package.json', 'reload'], ['file-to-package.json', 'reload'],
    ['file-to-package.json', 'reload'], ['font-name-to-package.json', 'reload'],
  ]);
});

test('retires a held package pre-scan without blocking the next build or native recovery', { timeout: 6000 }, async t => {
  const storage = await adaptedModule('@siglum/engine/storage');
  const bundles = await adaptedModule('@siglum/engine/bundles', { './storage.js': storage });
  const ctan = await adaptedModule('@siglum/engine/ctan', { './storage.js': storage });
  const host = await adaptedModule('@siglum/engine/compiler', { './bundles.js': bundles, './ctan.js': ctan, './storage.js': storage });
  const engine = await adaptedModule('@siglum/engine', { './bundles.js': bundles, './compiler.js': host, './ctan.js': ctan });
  const { createCompiler: openCompiler } = await import(await adaptedModule('../src/latex/compiler.js', { '@siglum/engine': engine }));
  const { SiglumCompiler: Runtime } = await import(host);
  const { fileSystem } = await import('@siglum/filesystem');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: 'https://runtime.example.test/latex/' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  const metadata = new Map();
  t.mock.method(fileSystem, 'mountAuto', async () => {});
  t.mock.method(fileSystem, 'readFile', async path => metadata.get(path) ?? null);
  t.mock.method(fileSystem, 'writeFile', async (path, body) => metadata.set(path, body));
  t.mock.method(fileSystem, 'writeBinary', async () => {});
  const nativeReplies = [];
  const compiled = [];
  t.mock.method(Runtime.prototype, 'init', async function () {
    if (this.workerReady) return;
    this.bundleManager._initFromBundlesData({ bundles: { latex: {} }, packages: { article: 'latex' } });
    const runner = this;
    this.worker = {
      terminate() {},
      postMessage(request) {
        if (request.type !== 'compile') {
          nativeReplies.push(request);
          return;
        }
        compiled.push(request);
        const pending = runner.pendingCompile;
        void runner._handleCtanFetchRequest({ packageName: 'native-proof', fileName: 'native-proof.sty',
          requestId: request.id }).then(() => {
          runner.pendingCompile = null;
          return pending.resolve({ success: true, pdfData: Uint8Array.of(7).buffer });
        }, pending.reject);
      },
    };
    this.workerReady = true;
  });
  const requests = [];
  let held;
  t.mock.method(globalThis, 'fetch', async (address, { signal } = {}) => {
    const path = new URL(address).pathname;
    if (path.endsWith('/file-to-package.json')) return Response.json({});
    const [, method, name] = /\/api\/(texlive|ctan-pkg|fetch)\/([a-z-]+)$/.exec(path) ?? [];
    assert.ok(name, path);
    requests.push({ method, name, signal });
    if (held?.name === name && method === 'texlive') {
      const flight = held;
      held = null;
      flight.started.resolve(signal);
      return flight.response.promise;
    }
    if (method !== 'fetch' || name === 'abandoned-proof') return new Response(null, { status: 404 });
    return Response.json({ files: { ['/' + name + '.sty']: { content: '% Verified fixture package' } } });
  });
  const commentedMinted = String.raw`% \usepackage{minted} % FellowEra disabled unused minted because it requires shell escape.`;
  const project = (...packages) => ({ engine: 'pdflatex', main: 'paper.tex', files: {
    'paper.tex': ['\\documentclass{article}', '\\usepackage{' + packages.join(',') + '}',
      commentedMinted, '\\begin{document}A package fixture.\\end{document}'].join('\n'),
  } });
  const progressed = [];
  const current = openCompiler((stage, detail) => progressed.push({ stage, detail }), true);
  t.after(() => current.close());
  for (const mode of ['stop', 'replace', 'close']) {
    const runner = mode === 'close' ? openCompiler(() => {}, true) : current;
    const name = 'fixture-' + mode;
    const flight = held = { name, started: Promise.withResolvers(), response: Promise.withResolvers() };
    const controller = new AbortController();
    const beginning = requests.length;
    const old = assert.rejects(runner.compile(project(name, 'abandoned-proof'), controller.signal), { name: 'AbortError' });
    const retiredSignal = await flight.started.promise;
    assert.deepEqual(requests.slice(beginning).map(({ name }) => name), [name]);
    if (mode === 'stop') controller.abort();
    if (mode === 'close') runner.close();
    const continuation = mode === 'replace' ? runner.compile(project(name)) : null;
    flight.response.resolve(new Response(null, { status: 404 }));
    await old;
    if (mode !== 'replace') {
      assert.deepEqual(requests.slice(beginning).map(({ name }) => name), [name]);
      assert.ok(!metadata.has('/ctan-cache/' + name + '.json'));
    }
    assert.ok(retiredSignal instanceof AbortSignal);
    assert.equal(retiredSignal.aborted, true);
    const build = await (continuation ?? current.compile(project(name)));
    assert.deepEqual(build.pdf, Uint8Array.of(7));
    assert.deepEqual(requests.slice(beginning).filter(request => request.name === name).map(({ method }) => method),
      ['texlive', 'texlive', 'ctan-pkg', 'fetch']);
    assert.ok(!requests.slice(beginning).some(request => request.name === 'abandoned-proof'));
    assert.equal(JSON.parse(metadata.get('/ctan-cache/' + name + '.json')).notFound, undefined);
  }
  assert.equal(compiled.length, 3);
  assert.equal(nativeReplies.length, 3);
  assert.ok(nativeReplies.every(reply => reply.success && reply.packageName === 'native-proof' && reply.files['/native-proof.sty'].length));
  assert.ok(compiled.every(request => request.source.includes('\n' + commentedMinted + '\n')));
  assert.ok(!requests.some(({ name }) => name === 'minted'));
  assert.ok(progressed.some(({ stage, detail }) => stage === 'packages' && detail?.name === 'fixture-stop'));
});

function bindCache(t, cached, publish) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const history = [];
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { async open(name) {
    assert.equal(name, 'siglum-wasm-tl2026-v2');
    return {
      async match(key) { assert.equal(key, url); return cached; },
      async put(key, copy) {
        history.push({ action: 'put', key, copy });
        await publish?.(key, copy);
      },
      async delete(key) { history.push({ action: 'delete', key }); },
    };
  } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'caches', previous);
    else delete globalThis.caches;
  });
  return history;
}

async function pinnedWasmFixture(t, { production = false } = {}) {
  const origin = 'https://runtime.example.test';
  const asset = 'wasm/busytex.wasm';
  const address = (workbench, release = runtimeRelease) => `${origin}/${workbench}/runtime/releases/${release}/${asset}`;
  const sidecarPath = 'latex-runtime/test/busytex.wasm.gz';
  const compressed = gzipSync(program);
  const options = `export const runtimeRelease = ${JSON.stringify(runtimeRelease)};
export const busyTexWasmPin = ${JSON.stringify({ path: asset, bytes: program.byteLength, sha256: digest(program) })};
export const busyTexStaticPin = ${JSON.stringify({ path: sidecarPath, bytes: compressed.byteLength, sha256: digest(compressed) })};`;
  const settings = 'data:text/javascript;base64,' + Buffer.from(options).toString('base64');
  const { loadRuntimeWasm: load } = await import(await adaptedModule('../src/latex/runtimeWasm.js', { './runtime-config.js': settings },
    source => production ? source.replace('import.meta.env?.PROD', 'true') : source));
  const entries = new Map();
  const legacy = new Map();
  const response = (bytes) => new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } });
  const different = new Uint8Array(program);
  different[12] = 2; // A second valid WASM module with the same length and memory export.
  const current = {
    location: { value: { origin, href: origin + '/latex/' } },
    caches: { value: { async open(name) {
      assert.ok(['siglum-wasm-tl2026-v2', 'siglum-wasm-tl2026-v3'].includes(name));
      const bucket = name.endsWith('-v3') ? entries : legacy;
      return {
        async match(key) { return bucket.get(String(key))?.clone(); },
        async put(key, body) { bucket.set(String(key), body.clone()); },
        async delete(key) { return bucket.delete(String(key)); },
      };
    } } },
  };
  for (const [name, descriptor] of Object.entries(current)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () => response(program));
  const run = (url) => load(url, new AbortController().signal);
  return { address, compressed, different, entries, fetch, legacy, load, response, run, sidecar: origin + '/' + sidecarPath };
}

test('a rate-limited BusyTeX download recovers through one shared verified static file', async (t) => {
  const { address, compressed, entries, fetch, load, response, run, sidecar } = await pinnedWasmFixture(t, { production: true });
  const publicUrl = address('latex');
  const pilotUrl = address('latex-pilot');
  fetch.mock.mockImplementation(async (url) => url === publicUrl
    ? new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
    : new Response(compressed, { headers: { 'Content-Type': 'application/octet-stream' } }));

  let downloadComplete = false;
  const native = WebAssembly.compile;
  const compile = t.mock.method(WebAssembly, 'compile', bytes => {
    assert.equal(downloadComplete, true);
    return native(bytes);
  });
  await load(publicUrl, new AbortController().signal, (_progress, complete) => {
    if (complete) downloadComplete = true;
  });
  assert.equal(compile.mock.callCount(), 1);
  await run(pilotUrl);
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [publicUrl, sidecar]);
  assert.equal(entries.size, 1);
  assert.deepEqual(new Uint8Array(await [...entries.values()][0].arrayBuffer()), program);

  entries.clear();
  fetch.mock.resetCalls();
  fetch.mock.mockImplementation(async () => response(program));
  await run(pilotUrl);
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [pilotUrl]);
});

test('invalid static BusyTeX preserves the original retry response without caching bytes', async (t) => {
  const { address, compressed, entries, fetch, run, sidecar } = await pinnedWasmFixture(t, { production: true });
  const publicUrl = address('latex');
  const wrong = new Uint8Array(compressed);
  wrong[8] ^= 1; // This gzip header byte does not change the decoded Wasm.
  const originalNow = Date.now();
  for (const invalid of [
    new Response(null, { status: 404 }),
    new Response(compressed.subarray(0, -1), { headers: { 'Content-Type': 'application/octet-stream' } }),
    new Response(wrong, { headers: { 'Content-Type': 'application/octet-stream' } }),
  ]) {
    fetch.mock.resetCalls();
    fetch.mock.mockImplementation(async url => url === publicUrl
      ? new Response(null, { status: 503, headers: { 'Retry-After': '5' } }) : invalid);
    await assert.rejects(run(publicUrl), (error) => {
      assert.equal(error.runtimeDownload.status, 503);
      assert.ok(error.runtimeDownload.retryAt >= originalNow + 5_000);
      return true;
    });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [publicUrl, sidecar]);
    assert.equal(entries.size, 0);
  }
});

test('a stalled static BusyTeX attempt preserves Retry-After while Stop cancels it immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { address, entries, fetch, load, sidecar } = await pinnedWasmFixture(t, { production: true });
  const publicUrl = address('latex');
  for (const stopByAuthor of [false, true]) {
    const started = Promise.withResolvers();
    const controller = new AbortController();
    fetch.mock.resetCalls();
    fetch.mock.mockImplementation(async (url, settings) => {
      if (url === publicUrl) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
      assert.equal(url, sidecar);
      assert.equal(settings.cache, 'no-store');
      assert.equal(settings.credentials, 'omit');
      return new Promise((_resolve, reject) => {
        settings.signal.addEventListener('abort', () => reject(settings.signal.reason), { once: true });
        started.resolve(settings.signal);
      });
    });

    const request = load(publicUrl, controller.signal);
    const observed = assert.rejects(request, stopByAuthor ? { message: 'Stopped by author' } : (error) => {
      assert.equal(error.runtimeDownload.status, 429);
      assert.ok(Number.isSafeInteger(error.runtimeDownload.retryAt));
      return true;
    });
    const attempt = await started.promise;
    if (stopByAuthor) controller.abort(new Error('Stopped by author'));
    else {
      t.mock.timers.tick(17_999);
      assert.equal(attempt.aborted, false);
      t.mock.timers.tick(1);
    }
    await observed;
    assert.equal(attempt.aborted, true);
    assert.equal(controller.signal.aborted, stopByAuthor);
    assert.equal(entries.size, 0);
    assert.equal(fetch.mock.calls.length, 2);
  }
});

test('pinned BusyTeX routes use one verified engine entry in either order', async (t) => {
  const { address, entries, fetch, run } = await pinnedWasmFixture(t);
  for (const [cold, warm] of [['latex', 'latex-pilot'], ['latex-pilot', 'latex']]) {
    entries.clear();
    fetch.mock.resetCalls();
    assert.ok(await run(address(cold)) instanceof WebAssembly.Module);
    assert.ok(await run(address(warm)) instanceof WebAssembly.Module);
    assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [address(cold)]);
    assert.equal(entries.size, 1);
    const [[key, shared]] = entries;
    assert.ok(key.includes(digest(program)));
    assert.deepEqual(new Uint8Array(await shared.clone().arrayBuffer()), program);
  }
});

test('pinned BusyTeX keeps its legacy copy until a verified write succeeds', async t => {
  const { address, entries, legacy, response, run } = await pinnedWasmFixture(t);
  const published = address('latex');
  const preview = address('latex-pilot');
  legacy.set(published, response(program));
  legacy.set(preview, response(program));
  legacy.set('unrelated', response(program));
  const write = t.mock.method(entries, 'set', () => { throw new Error('At quota'); });
  assert.ok(await run(preview) instanceof WebAssembly.Module);
  assert.equal(legacy.size, 3);
  write.mock.restore();
  assert.ok(await run(preview) instanceof WebAssembly.Module);
  assert.deepEqual([...legacy.keys()], ['unrelated']);
  assert.equal(entries.size, 1);
});

test('compiler cache migration only retires byte-identical TeX packages', async () => {
  const { migrateTexBundles } = await import('../src/latex/compilerStorage.js');
  const same = 'tl2026-r1-base.data';
  const mismatch = 'tl2026-r1-other.data';
  const unrelated = 'private.data';
  function getFileHandle(data) {
    return { kind: 'file', getFile: async () => new Blob([data]) };
  }
  const old = new Map([same, mismatch, unrelated].map(key => [key, getFileHandle('AB')]));
  const shared = new Map([[same, getFileHandle('AB')], [mismatch, getFileHandle('BA')]]);
  const storage = { getDirectory: async () => ({
    getDirectoryHandle: async name => ({ getDirectoryHandle: async () =>
      name === 'siglum-files' ? { entries: () => old.entries(), removeEntry: key => old.delete(key) } :
        { getFileHandle: key => shared.get(key) } }),
  }) };
  await migrateTexBundles(storage);
  assert.deepEqual([...old.keys()], [mismatch, unrelated]);
  assert.deepEqual([...shared.keys()], [same, mismatch]);
});

test('pinned BusyTeX migrates a verified peer entry and rejects wrong full and partial cache bodies', async (t) => {
  const { address, different, entries, fetch, legacy, response, run } = await pinnedWasmFixture(t);
  const published = address('latex');
  const preview = address('latex-pilot');
  legacy.set(published, response(program));
  assert.ok(await run(preview) instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 0);
  const [shared] = entries.keys();
  assert.ok(shared);
  assert.equal(legacy.has(published), false);
  const partial = new Response(program.subarray(0, 8), { status: 206, headers: {
    'Content-Type': 'application/wasm', 'Content-Range': 'bytes 0-7/' + program.byteLength,
  } });
  for (const invalid of [response(different), response(program.subarray(0, 8)), partial]) {
    entries.set(shared, invalid);
    assert.ok(await run(preview) instanceof WebAssembly.Module);
    assert.deepEqual(new Uint8Array(await entries.get(shared).clone().arrayBuffer()), program);
  }
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [preview, preview, preview]);
  entries.clear();
  fetch.mock.mockImplementation(async () => response(different));
  await assert.rejects(run(published), { assetRecovery: true });
  assert.equal(entries.size, 0);
});

test('pinned BusyTeX leaves other origins, paths, releases and query URLs independent', async (t) => {
  const { address, different, entries, fetch, legacy, response, run } = await pinnedWasmFixture(t);
  const published = address('latex');
  await run(published);
  const [shared] = entries.keys();
  const unshared = [
    published.replace('runtime.example.test', 'outside.example.test'),
    address('latex-pilot', 'tl2026-0123456789abcdef'),
    address('preview'),
    published + '?local=1',
    published + '?',
    published + '#',
    shared,
  ];
  fetch.mock.mockImplementation(async () => response(different));
  for (const url of unshared) {
    assert.ok(await run(url) instanceof WebAssembly.Module);
    assert.deepEqual(new Uint8Array(await legacy.get(url).clone().arrayBuffer()), different);
  }
  assert.deepEqual(new Uint8Array(await entries.get(shared).clone().arrayBuffer()), program);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [published, ...unshared]);
});

test('a stopped pinned BusyTeX verification preserves the cache and never starts compilation', async (t) => {
  const { address, entries, fetch, load, run } = await pinnedWasmFixture(t);
  await run(address('latex'));
  const [shared] = entries.keys();
  const stop = new AbortController();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'digest', async (...args) => {
    const checked = await digest(...args);
    stop.abort();
    return checked;
  });
  const compile = t.mock.method(WebAssembly, 'compile');
  await assert.rejects(load(address('latex-pilot'), stop.signal), { name: 'AbortError' });
  assert.equal(compile.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 1);
  assert.ok(entries.has(shared));
});

test('reports reliable network byte lengths and preserves validated BusyTeX cache bytes', async (t) => {
  const cache = bindCache(t);
  const replies = [
    { 'Content-Length': String(program.byteLength) },
    { 'Content-Encoding': 'gzip', 'Content-Length': '1000' },
    { 'Content-Encoding': 'br', 'Content-Length': '10', 'X-Strata-Decoded-Length': String(program.byteLength) },
    { 'Content-Length': String(program.byteLength - 1) },
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(program, {
    headers: { 'Content-Type': 'application/wasm', ...replies.shift() },
  }));
  for (const [initial, final] of [
    [program.byteLength, program.byteLength], [undefined, undefined], [program.byteLength, program.byteLength],
    [program.byteLength - 1, undefined],
  ]) {
    const progress = [];
    const result = await loadRuntimeWasm(url, new AbortController().signal, (sample) => progress.push(sample));
    assert.ok(result instanceof WebAssembly.Module);
    assert.deepEqual(progress[0], { value: 0, max: initial });
    assert.deepEqual(progress.at(-1), { value: program.byteLength, max: final });
  }
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(cache.map(({ action }) => action), ['put', 'put', 'put', 'put']);
  for (const { copy } of cache) assert.deepEqual(new Uint8Array(await copy.arrayBuffer()), program);
});

test('does not report a completed runtime download until the response body ends', async (t) => {
  let time = 0;
  t.mock.method(performance, 'now', () => (time += 150));
  let input;
  const response = new Response(new ReadableStream({ start(controller) { input = controller; } }),
    { headers: { 'Content-Length': String(program.byteLength) } });
  const progress = [];
  const reader = observeRuntimeTransfer(response, (sample, complete = false) => progress.push({ ...sample, complete })).body.getReader();
  input.enqueue(program.subarray(0, 4));
  assert.equal((await reader.read()).value.byteLength, 4);
  input.enqueue(program.subarray(4));
  assert.equal((await reader.read()).value.byteLength, program.byteLength - 4);
  assert.deepEqual(progress.at(-1), { value: 4, max: program.byteLength, complete: false });
  input.close();
  assert.equal((await reader.read()).done, true);
  assert.deepEqual(progress.at(-1), { value: program.byteLength, max: program.byteLength, complete: true });
});

test('a native streaming failure compiles the exact first response clone without a second GET', async (t) => {
  const history = bindCache(t);
  const response = wasm();
  const fetch = t.mock.method(globalThis, 'fetch', async (address) => {
    assert.equal(address, url);
    return response;
  });
  const streamed = t.mock.method(WebAssembly, 'compileStreaming', async (attempt) => {
    assert.equal(attempt, response);
    await attempt.arrayBuffer();
    throw new TypeError('The native streaming compiler is unavailable.');
  });
  const originalCompile = WebAssembly.compile;
  const buffered = t.mock.method(WebAssembly, 'compile', (bytes) => {
    assert.equal(digest(new Uint8Array(bytes)), digest(program));
    return originalCompile(bytes);
  });
  assert.ok(await loadRuntimeWasm(url, new AbortController().signal) instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(streamed.mock.callCount(), 1);
  assert.equal(buffered.mock.callCount(), 1);
  assert.deepEqual(history.map(({ action, key }) => [action, key]), [['put', url]]);
  assert.equal(history[0].copy.headers.get('Content-Type'), 'application/wasm');
  assert.deepEqual(new Uint8Array(await history[0].copy.arrayBuffer()), program);
});

for (const outcome of ['store', 'quota denial', 'stop']) {
  test('normalizes the streamed runtime and handles cache completion through ' + outcome, { timeout: 3000 }, async (t) => {
    const started = Promise.withResolvers();
    const publication = Promise.withResolvers();
    t.after(() => publication.resolve());
    const history = bindCache(t, undefined, (_key, copy) => {
      started.resolve(copy);
      return publication.promise;
    });
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(program, { headers: {
      'Content-Type': 'application/wasm', 'Content-Encoding': 'identity', 'Content-Length': String(program.byteLength),
    } }));
    const controller = new AbortController();
    let ready = false;
    const loading = loadRuntimeWasm(url, controller.signal).then((module) => {
      ready = true;
      return module;
    });
    const copy = await started.promise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...copy.headers], [['content-type', 'application/wasm']]);
    assert.deepEqual(new Uint8Array(await copy.arrayBuffer()), program);
    assert.equal(ready, false);

    if (outcome === 'stop') {
      const stopped = assert.rejects(loading, { name: 'AbortError' });
      controller.abort();
      await stopped;
      assert.equal(ready, false);
      publication.resolve();
    } else {
      if (outcome === 'quota denial') publication.reject(new DOMException('Storage is full.', 'QuotaExceededError'));
      else publication.resolve();
      assert.ok(await loading instanceof WebAssembly.Module);
    }
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual(history.map(({ action }) => action), ['put']);
  });
}

test('keeps the native module when the spare body cannot be read for optional storage', async (t) => {
  const history = bindCache(t);
  const network = wasm();
  const backup = network.clone();
  const copy = t.mock.method(backup, 'arrayBuffer', async () => {
    throw new DOMException('The spare response could not be read.', 'NetworkError');
  });
  t.mock.method(network, 'clone', () => backup);
  const fetch = t.mock.method(globalThis, 'fetch', async () => network);
  assert.ok(await loadRuntimeWasm(url, new AbortController().signal) instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(copy.mock.callCount(), 1);
  assert.deepEqual(history, []);
});

test('stores only complete uncancelled WASM when the browser cannot stream compilation', async (t) => {
  const history = bindCache(t);
  const { compile, compileStreaming } = WebAssembly;
  WebAssembly.compileStreaming = undefined;
  t.after(() => { WebAssembly.compileStreaming = compileStreaming; });
  const stopped = new AbortController();
  let interrupt = true;
  t.mock.method(WebAssembly, 'compile', async (bytes) => {
    const module = await compile(bytes);
    if (interrupt) stopped.abort();
    return module;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => wasm());
  await assert.rejects(loadRuntimeWasm(url, stopped.signal), { name: 'AbortError' });
  assert.deepEqual(history, []);
  interrupt = false;
  assert.ok(await loadRuntimeWasm(url, new AbortController().signal) instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(history.map(({ action, key }) => [action, key]), [['put', url]]);
  assert.deepEqual(new Uint8Array(await history[0].copy.arrayBuffer()), program);
});

test('a partial WASM response cannot enter the compiler or full-file cache', async (t) => {
  const history = bindCache(t);
  // Even a prefix ending at a section boundary can be a valid standalone WASM module.
  const partial = new Response(emptyModule, { status: 206, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Range': 'bytes 0-7/' + program.length,
  } });
  const queue = [partial, wasm()];
  const fetch = t.mock.method(globalThis, 'fetch', async () => queue.shift());
  const run = () => loadRuntimeWasm(url, new AbortController().signal);

  await assert.rejects(run(), { message: /WASM fetch returned a partial response: 206/, runtimeDownload: { status: 206 } });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(partial.bodyUsed, true);
  assert.deepEqual(history, []);

  assert.ok(await run() instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(history.map(({ action }) => action), ['put']);
  assert.deepEqual(new Uint8Array(await history[0].copy.arrayBuffer()), program);
});

test('replaces a valid but incomplete WASM module from an earlier full-file cache', async (t) => {
  const old = new Response(emptyModule, { headers: { 'Content-Type': 'application/wasm' } });
  const history = bindCache(t, old);
  const fetch = t.mock.method(globalThis, 'fetch', async () => wasm());
  const result = await loadRuntimeWasm(url, new AbortController().signal);
  assert.deepEqual(WebAssembly.Module.exports(result), [{ name: 'memory', kind: 'memory' }]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(history.map(({ action }) => action), ['delete', 'put']);
  assert.deepEqual(new Uint8Array(await history[1].copy.arrayBuffer()), program);
});

test('a declined load preserves the real retry time and a later explicit call makes one new GET', async (t) => {
  const start = Date.UTC(2026, 10, 24, 10);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const history = bindCache(t);
  const queue = [
    new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
    new Response(null, { status: 503, headers: { 'Retry-After': new Date(start + 120_000).toUTCString() } }),
    new Response(null, { status: 503 }),
    wasm(),
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => queue.shift());
  const run = () => loadRuntimeWasm(url, new AbortController().signal);
  await assert.rejects(run(), { runtimeDownload: { status: 429, retryAt: start + 60_000 } });
  assert.equal(fetch.mock.callCount(), 1);
  t.mock.timers.setTime(start + 60_000);
  await assert.rejects(run(), { runtimeDownload: { status: 503, retryAt: start + 120_000 } });
  assert.equal(fetch.mock.callCount(), 2);
  t.mock.timers.setTime(start + 120_000);
  await assert.rejects(run(), { runtimeDownload: { status: 503, retryAt: undefined } });
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(history, []);
  assert.ok(await run() instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 4);
  assert.equal(history.length, 1);
  assert.equal(history[0].action, 'put');
  assert.equal(history[0].key, url);
  assert.equal(digest(new Uint8Array(await history[0].copy.arrayBuffer())), digest(program));
});

test('a working offline cache avoids the network and an unreadable old entry allows one fresh GET', async (t) => {
  const cached = wasm();
  const history = bindCache(t, cached);
  const fetch = t.mock.method(globalThis, 'fetch', async () => wasm());
  assert.ok(await loadRuntimeWasm(url, new AbortController().signal) instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(history, []);
  // The fixture deliberately returns the now-consumed response as the stale cache entry.
  assert.equal(cached.bodyUsed, true);
  assert.ok(await loadRuntimeWasm(url, new AbortController().signal) instanceof WebAssembly.Module);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(history.map(({ action }) => action), ['delete', 'put']);
});

test('a stopped network load and a stopped stream skip fallback and cache publication', async (t) => {
  const history = bindCache(t);
  const requested = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    requested.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const network = new AbortController();
  const pending = loadRuntimeWasm(url, network.signal);
  const stopped = assert.rejects(pending, { name: 'AbortError' });
  assert.equal(await requested.promise, network.signal);
  network.abort();
  await stopped;
  assert.equal(fetch.mock.callCount(), 1);

  const compiling = new AbortController();
  fetch.mock.mockImplementation(async () => wasm());
  t.mock.method(WebAssembly, 'compileStreaming', async () => {
    compiling.abort();
    throw new Error('Stream ended after Stop.');
  });
  const buffered = t.mock.method(WebAssembly, 'compile');
  await assert.rejects(loadRuntimeWasm(url, compiling.signal), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(buffered.mock.callCount(), 0);
  assert.deepEqual(history, []);
});

test('discards a native result after using a deferred Latin Modern font', () => {
  const marker = { bundleName: 'fonts-lm-type1' };
  const other = { bundleName: 'cm-super' };
  const deferred = { node: { contents: marker } };
  const unrelated = { node: { contents: other } };
  const fs = { lookupPath: () => deferred, open: () => deferred, read: () => 0,
    write: () => 0, mmap: () => ({ ptr: 17 }) };
  const original = { ...fs };
  const vfs = { isDeferredMarker: value => value === marker || value === other, pendingDeferredFiles: [other] };
  const success = { exit_code: 0 };
  for (const native of [
    () => fs.open('/alias.pfb'),
    () => fs.lookupPath('/alias.pfb'),
    () => fs.read(deferred),
    () => fs.write(deferred),
    () => fs.mmap(deferred),
  ]) {
    assert.throws(() => runWithLatinModernGuard(fs, vfs, () => { native(); return success; }), /needs the Latin Modern Type 1 font bundle/);
    assert.deepEqual(fs, original);
  }
  assert.equal(runWithLatinModernGuard(fs, vfs, () => { fs.mmap(unrelated); return success; }), success);
  assert.deepEqual(vfs.pendingDeferredFiles, [other]);
  const failure = new Error('ordinary TeX input error');
  assert.throws(() => runWithLatinModernGuard(fs, vfs, () => { throw failure; }), error => error === failure);
  assert.deepEqual(fs, original);
  assert.throws(() => runWithLatinModernGuard(fs, { ...vfs, pendingDeferredFiles: [marker] }, () => success),
    /needs the Latin Modern Type 1 font bundle/);
});

test('reports a failed Latin Modern refresh as terminal for this load', async (t) => {
  const requestModes = [];
  const origin = 'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease + '/fonts-lm-type1.data.gz';
  t.mock.method(globalThis, 'fetch', async (address, { cache }) => {
    assert.equal(address, origin);
    requestModes.push(cache);
    return cache === 'default' ? new Response('corrupt cached body') : new Response(null, { status: 503 });
  });
  await assert.rejects(fetchLatinModernType1(origin), {
    name: 'RuntimeBundleIntegrityError',
    message: /HTTP 503/,
  });
  assert.deepEqual(requestModes, ['default', 'reload']);
});

test('verifies Computer Modern font bytes and repairs a bad cached copy once', async (t) => {
  const data = Uint8Array.of(1, 2, 3);
  const pin = { ...computerModernCommonPin, bytes: data.byteLength, sha256: digest(data) };
  const url = 'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease + '/' + pin.name + '.data.gz';
  const requests = [];
  let reload = () => new Response(gzipSync(data));
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    assert.equal(address, url);
    assert.equal(options.headers['X-FellowEra-Runtime-Bundle'], pin.name);
    requests.push(options.cache);
    return options.cache === 'default' ? new Response(Uint8Array.of(3, 2, 1)) : reload();
  });
  assert.deepEqual(new Uint8Array(await fetchComputerModernBundle(url, pin)), data);
  assert.deepEqual(requests.splice(0), ['default', 'reload']);
  reload = () => new Response(null, { status: 503 });
  await assert.rejects(fetchComputerModernBundle(url, pin), {
    name: 'RuntimeBundleIntegrityError', message: /HTTP 503/,
  });
  assert.deepEqual(requests, ['default', 'reload']);
});

test('Biber reads the actual response encoding, including a split gzip header, and rejects partial frames', async (t) => {
  const url = 'https://runtime.example.test/biber.data';
  let chunks;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Uint8Array.from(chunk));
      controller.close();
    },
  }), { headers: { 'Content-Encoding': 'gzip' } }));
  for (const compressed of [false, true]) {
    // The same HTTP header can leave either frame data or a gzip file after Fetch.
    chunks = compressed ? [[0x1f], [0x8b, 0x08]] : [[0x28], [0x36, 0x0a, 0x00]];
    const events = [];
    assert.equal(await tryBiberDataSidecar(url, biberDataPin.bytes, {
      onProgress: (value, max) => events.push({ value, max }),
      onFallback: () => events.push('fallback'),
    }), null);
    assert.equal(events[0].max, compressed ? biberDataPin.compressedBytes : biberDataPin.framedBytes);
    assert.equal(events.at(-1), 'fallback');
  }
});

test('incomplete Biber sidecar resets observed transfer and older browsers skip the request', async (t) => {
  const directory = 'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease + '/' + biberRuntime + '/';
  const body = Uint8Array.of(0x1f, 0x8b, 0x08);
  const requests = t.mock.method(globalThis, 'fetch', async address => {
    assert.equal(address.href, directory + biberDataPin.file);
    return new Response(body);
  });
  const decoder = t.mock.method(globalThis, 'DecompressionStream', function (encoding) {
    assert.equal(encoding, 'gzip');
    return new TransformStream();
  });
  const events = [];
  assert.equal(await tryBiberDataSidecar(directory + 'biber.data', biberDataPin.bytes, {
    onProgress: (value, max) => events.push([value, max]),
    onFallback: () => events.push('fallback'),
  }), null);
  assert.deepEqual(events, [[body.byteLength, biberDataPin.compressedBytes], 'fallback']);
  assert.equal(requests.mock.callCount(), 1);

  decoder.mock.mockImplementation(function () { throw new TypeError('Unsupported encoding'); });
  assert.equal(await tryBiberDataSidecar(directory + 'biber.data', biberDataPin.bytes), null);
  assert.equal(requests.mock.callCount(), 1);
});

test('offline shell warming leaves compiler-owned runtime bodies to normal requests', async () => {
  const home = 'https://runtime.example.test/latex/';
  const runtime = new URL('runtime/releases/tl2026-0123456789abcdef/', home);
  const binary = new URL('wasm/busytex.wasm', runtime).href;
  const archive = new URL('cm-super.data.gz', runtime).href;
  const font = new URL('runtime/releases/' + runtimeRelease + '/fonts-lm-type1.data.gz', home).href;
  const fullCm = new URL('runtime/releases/' + runtimeRelease + '/' + computerModernFullPin.name + '.data.gz', home).href;
  const commonCm = new URL('runtime/releases/' + runtimeRelease + '/' + computerModernCommonPin.name + '.data.gz', home).href;
  const xeBinary = new URL('../' + glyphtexWasm, home).href;
  const xeArchive = new URL('../' + glyphtexAssets + 'tectonic-bundle.tar.gz', home).href;
  const sibling = new URL('core.data.gz', runtime).href;
  const handlers = new Map();
  const cached = new Map([[binary, wasm()]]);
  const calls = [];
  const networkRequests = [];
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: { open: async () => ({
      match: async (key) => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, AbortSignal,
    fetch: async (address) => {
      networkRequests.push(address);
      calls.push(typeof address === 'string' ? address : address.url);
      return address === home ? new Response(null, { status: 204 }) : new Response('fixture');
    },
  });
  await new Promise((resolve) => handlers.get('message')({
    data: { type: 'cache-shell', urls: [binary, archive, font, fullCm, commonCm, xeBinary, xeArchive, sibling] }, ports: [], waitUntil: resolve,
  }));
  assert.deepEqual(calls.filter((address) => address !== home), [sibling]);
  assert.equal(cached.has(archive), false);
  assert.equal(cached.has(font), false);
  assert.equal(cached.has(xeBinary), false);
  assert.equal(cached.has(xeArchive), false);
  calls.length = 0;
  networkRequests.length = 0;

  const read = (request) => new Promise((resolve) => handlers.get('fetch')({ request, respondWith: resolve }));
  assert.deepEqual(new Uint8Array(await (await read(new Request(binary))).arrayBuffer()), program);
  cached.delete(binary);
  const engine = new Request(binary, { signal: new AbortController().signal });
  assert.equal(await (await read(engine)).text(), 'fixture');
  assert.equal(networkRequests[0], engine);
  assert.equal(cached.has(binary), false);
  const bundle = new Request(archive, { signal: new AbortController().signal });
  assert.equal(await (await read(bundle)).text(), 'fixture');
  assert.equal(networkRequests[1], bundle);
  assert.equal(cached.has(archive), false);

  cached.set(archive, new Response('previously cached archive'));
  assert.equal(await (await read(new Request(archive))).text(), 'previously cached archive');
  assert.deepEqual(calls, [binary, archive]);

  const headers = { 'X-FellowEra-Runtime-Bundle': 'fonts-lm-type1' };
  cached.set(font, new Response('previously cached font'));
  assert.equal(await (await read(new Request(font, { headers }))).text(), 'previously cached font');
  const retry = new Request(font, { headers, cache: 'reload' });
  assert.equal(await (await read(retry)).text(), 'fixture');
  assert.equal(networkRequests.at(-1), retry);
  assert.equal(await cached.get(font).text(), 'previously cached font');
  cached.delete(font);
  assert.equal(await (await read(new Request(font, { headers }))).text(), 'fixture');
  assert.equal(cached.has(font), false);
  assert.equal(await (await read(new Request(font))).text(), 'fixture');
  assert.equal(cached.has(font), true);

  await read(new Request(fullCm));
  assert.equal(cached.has(fullCm), true);
  const pinnedCm = new Request(fullCm, { headers: { 'X-FellowEra-Runtime-Bundle': computerModernFullPin.name }, cache: 'reload' });
  await read(pinnedCm);
  assert.equal(networkRequests.at(-1), pinnedCm);
  await read(new Request(commonCm, { headers: { 'X-FellowEra-Runtime-Bundle': computerModernCommonPin.name } }));
  assert.equal(cached.has(commonCm), false);
});

test('recognizes dotted Vite chunks in offline manifests and resolves retries to the same cache key', async () => {
  const scope = 'https://runtime.example.test/notes/latex/';
  const worker = { self: { registration: { scope }, addEventListener() {} }, URL };
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), worker);
  const file = '../assets/zip.js-DtWJXHM1.js';
  const url = new URL(file, scope);
  const retry = new URL(url);
  retry.searchParams.set('strata-retry', '1');
  assert.equal(worker.assetKey(retry), url.href);
  for (const section of ['shell', 'compiler', 'math-tools', 'visual-math', 'workbook']) {
    const files = last => worker.releaseAssets(
      '<meta name="strata-latex-offline-' + section + '" content="../assets/compiler-Abc123xy.js ' + last + '">', section);
    assert.deepEqual([...files(file)], [new URL('../assets/compiler-Abc123xy.js', scope).href, url.href]);
    for (const invalid of ['../zip.js-DtWJXHM1.js', 'zip..js-DtWJXHM1.js', 'zip.js-short.js', 'zip.js-DtWJXHM1.html']) {
      assert.equal(files('../assets/' + invalid).length, 0);
    }
  }
});

test('reuses prepared release assets during shell warmup and repairs missing or invalid copies', async () => {
  const home = 'https://runtime.example.test/latex/';
  const script = new URL('../assets/latex-Abc123xy.js', home).href;
  const style = new URL('../assets/latex-123XyZ78.css', home).href;
  const other = new URL('../assets/latex-Next1234.js', home).href;
  const sample = home + 'sample.pdf';
  const response = (url, body) => new Response(body, {
    headers: { 'Content-Type': url === style ? 'text/css' : url === sample ? 'application/pdf' : 'application/javascript' },
  });
  const cache = new Map([[script, response(script, 'ready')], [style, new Response('<!DOCTYPE html>', {
    headers: { 'Content-Type': 'text/html' },
  })]]);
  const handlers = new Map();
  const reads = [];
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: { open: async () => ({
      match: async key => cache.get(key)?.clone(),
      put: async (key, res) => cache.set(key, res),
    }) },
    URL, Response, AbortSignal,
    fetch: async url => {
      if (url === home) return new Response(null, { status: 204 });
      reads.push(url);
      return response(url, 'fetched');
    },
  });
  const warm = (...urls) => new Promise(resolve => handlers.get('message')({
    data: { type: 'cache-shell', urls }, ports: [], waitUntil: resolve,
  }));
  await warm(script, style, script, other, style, sample, other);
  assert.deepEqual(reads.sort(), [other, sample, style].sort());
  assert.equal(await cache.get(script).clone().text(), 'ready');
  assert.equal(cache.get(style).headers.get('Content-Type'), 'text/css');
  cache.delete(script);
  reads.length = 0;
  await warm(script, style, other, sample);
  assert.deepEqual(reads.sort(), [sample, script].sort());
  assert.equal(await cache.get(script).clone().text(), 'fetched');
});

test('keeps the fingerprinted live syntax worker offline without warming it again or retaining an HTML response', async () => {
  const home = 'https://runtime.example.test/latex-pilot/';
  const worker = new URL('runtime/workers/liveSourceSyntax.worker-Abc123xy.js', home).href;
  const handlers = new Map();
  const cached = new Map();
  const requests = [];
  let workerType = 'text/html';
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: { open: async () => ({
      match: async key => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, AbortSignal,
    fetch: async request => {
      const url = typeof request === 'string' ? request : request.url;
      if (url === home) return new Response(null, { status: 204 });
      assert.equal(url, worker);
      requests.push(url);
      return new Response('fixture', { headers: { 'content-type': workerType } });
    },
  });
  const warm = () => new Promise(resolve => handlers.get('message')({
    data: { type: 'cache-shell', urls: [worker] }, ports: [], waitUntil: resolve,
  }));
  await warm();
  assert.equal(cached.has(worker), false);
  workerType = 'application/javascript';
  await warm();
  assert.equal(cached.get(worker).headers.get('content-type'), workerType);
  await warm();
  const request = new Request(worker + '?strata-retry=1');
  const served = await new Promise(resolve => handlers.get('fetch')({ request, respondWith: resolve }));
  assert.equal(served.headers.get('content-type'), workerType);
  assert.deepEqual(requests, [worker, worker]);
});

test('shares one PDF renderer response between offline warming and a live preview', async () => {
  const home = 'https://runtime.example.test/latex/';
  const worker = new URL('../assets/pdf.worker-Abc123xy.js', home).href;
  const handlers = new Map();
  const cached = new Map([[worker, new Response('maintenance', { headers: { 'content-type': 'text/html' } })]]);
  let resolveNetwork;
  let announceNetwork;
  let requested = new Promise(resolve => { announceNetwork = resolve; });
  let requests = 0;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: { open: async () => ({
      match: async key => cached.get(key)?.clone(),
      put: async (key, response) => {
        // Model the actual cache write finishing only after the complete body arrives.
        const bytes = await response.arrayBuffer();
        cached.set(key, new Response(bytes, { headers: response.headers }));
      },
    }) },
    URL, Response,
    fetch: (url) => {
      assert.equal(url, worker);
      requests++;
      resolveNetwork = undefined;
      const response = new Promise(resolve => { resolveNetwork = resolve; });
      announceNetwork();
      return response;
    },
  });
  const warm = () => new Promise(resolve => handlers.get('message')({
    data: { type: 'warm-pdf-preview', url: worker },
    ports: [{ postMessage: message => resolve(message.ok) }],
    waitUntil() {},
  }));
  const open = () => new Promise(resolve => handlers.get('fetch')({ request: new Request(worker), respondWith: resolve }));
  const javascript = () => new Response('renderer', { headers: { 'content-type': 'application/javascript' } });

  const ready = warm();
  await requested;
  const reader = open();
  resolveNetwork(javascript());
  assert.equal(await ready, true);
  assert.equal(await (await reader).text(), 'renderer');
  assert.equal(await (await open()).text(), 'renderer');
  assert.equal(await warm(), true);
  assert.equal(requests, 1);

  cached.delete(worker);
  requested = new Promise(resolve => { announceNetwork = resolve; });
  const failed = warm();
  await requested;
  const retry = open();
  requested = new Promise(resolve => { announceNetwork = resolve; });
  resolveNetwork(new Response(null, { status: 503 }));
  await requested;
  assert.equal(await failed, false);
  resolveNetwork(javascript());
  assert.equal(await (await retry).text(), 'renderer');
  assert.equal(requests, 3);
  assert.equal(await (await open()).text(), 'renderer');
  assert.equal(requests, 3);
});

test('confirms a prepared offline document without a fetch and rechecks its fingerprint on navigation', async () => {
  const scope = 'https://runtime.example.test/notes/latex/';
  const documentKey = new URL('?strata-offline-document=2', scope).href;
  const listeners = {};
  let html = '<title>Previously downloaded manuscript editor</title>';
  let available = true;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope }, addEventListener(name, listener) { listeners[name] = listener; } },
    caches: { has: async () => available, open: async () => ({
      async match(key) {
        assert.equal(key, documentKey);
        return new Response(html);
      },
    }) },
    URL, Response, Headers, crypto: globalThis.crypto,
  });
  async function check(digest) {
    let job;
    let result;
    listeners.message({
      data: { type: 'check-prepared-document', digest },
      ports: [{ postMessage: ({ ok }) => { result = ok; } }],
      waitUntil: value => { job = value; },
    });
    await job;
    return result;
  }
  const expected = createHash('sha256').update(html).digest('hex');
  const navigate = () => {
    const url = new URL('sample.offline.html?lang=ar&strata-prepared=' + expected, scope).href;
    let result;
    listeners.fetch({ request: { url, mode: 'navigate', method: 'GET', headers: new Headers() },
      respondWith: value => { result = value; } });
    return result;
  };
  assert.equal(await check('invalid'), false);
  assert.equal(await check(expected), true);
  assert.equal(await (await navigate()).text(), html);
  html = '<title>A later editor</title>';
  assert.equal((await navigate()).type, 'error');
  assert.equal(await check(expected), false);
  available = false;
  assert.equal(await check(createHash('sha256').update(html).digest('hex')), false);
});

test('warms a controlled LaTeX tab from its own successful navigation only once', async () => {
  const home = 'https://runtime.example.test/notes/latex/';
  const key = home + '?strata-offline-document=2';
  const html = '<meta name="strata-latex-offline-shell" content="../assets/workbench-Abc123xy.js">' +
    '<meta name="strata-latex-offline-compiler" content="../assets/compiler-Abc123xy.js">';
  const handlers = {};
  const cache = new Map();
  let documentReads = 0, failWrite = false;
  const writing = Promise.withResolvers();
  const release = Promise.withResolvers();
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, fn) { handlers[name] = fn; } },
    caches: { open: async () => ({
      keys: async () => [...cache.keys()].map(url => ({ url })),
      match: async url => cache.get(url)?.clone(),
      async put(url, response) {
        if (url === key) {
          writing.resolve();
          await release.promise;
          if (failWrite) { failWrite = false; throw new Error('Temporary failure'); }
        }
        cache.set(url, response);
      },
    }) },
    URL, Response, AbortSignal,
    async fetch(request) {
      if (request === home) documentReads++;
      if (typeof request === 'object' || request === home) return new Response(html);
      return new Response('fixture', { headers: { 'Content-Type': 'text/javascript' } });
    },
  });
  const navigate = (id, query = '?lang=fr') => new Promise(resolve => handlers.fetch({
    request: { url: home + query, method: 'GET', headers: new Headers(), mode: 'navigate' },
    resultingClientId: id, respondWith() {}, waitUntil: resolve,
  }));
  const warm = id => new Promise(resolve => handlers.message({
    data: { type: 'cache-shell', urls: [] }, source: { id }, ports: [], waitUntil: resolve,
  }));
  const navigation = navigate('first');
  await writing.promise;
  const warming = warm('first');
  release.resolve();
  await Promise.all([navigation, warming]);
  assert.equal(documentReads, 0);
  assert.equal(await cache.get(key).clone().text(), html);

  await warm('first');
  assert.equal(documentReads, 1, 'a later warm request cannot reuse the same navigation');
  await navigate('second');
  await warm('other');
  assert.equal(documentReads, 2, 'a different tab must prepare its own document');
  await navigate('third');
  cache.delete(key);
  await warm('third');
  assert.equal(documentReads, 3, 'a missing cache entry must be restored');
  failWrite = true;
  await navigate('fourth');
  await warm('fourth');
  assert.equal(documentReads, 4, 'retry a failed write even when an older cache entry remains');
  await navigate('');
  await warm('');
  assert.equal(documentReads, 5, 'missing client IDs do not match');
  await navigate('project', '?view=account');
  await warm('project');
  assert.equal(documentReads, 6, 'special entry parameters still get canonical preparation');
});

test('opens the prepared LaTeX shell during temporary navigation maintenance', async () => {
  const home = 'https://runtime.example.test/notes/latex/';
  const selected = new URL('index.html?lang=en', home).href;
  const prepared = new URL('?strata-offline-document=2', home).href;
  const previous = '<title>Prepared ViTeX workbench</title>';
  const original = new Response(previous, { headers: { 'Server-Timing': 'cached-origin', ETag: '"prepared"' } });
  let available = true;
  let disconnected = false;
  let readFails = false;
  let status = 503;
  let handle;
  const reads = [];
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, listener) { if (name === 'fetch') handle = listener; } },
    caches: { open: async () => ({
      async match(key) {
        if (readFails) throw new Error('Offline storage unavailable.');
        return available && key === prepared ? original.clone() : undefined;
      },
      async put() { assert.fail('An unsuccessful navigation must not replace the cached document.'); },
    }) },
    URL, Response, Headers, AbortSignal,
    async fetch(request) {
      assert.equal(request.url, selected);
      reads.push(status);
      if (disconnected) throw new TypeError('Offline fixture.');
      return new Response('Host status ' + status, { status, headers: { 'Retry-After': '9' } });
    },
  });
  async function navigate() {
    const request = { url: selected, mode: 'navigate', method: 'GET', headers: new Headers() };
    const waiting = [];
    let response;
    handle({ request, waitUntil: (job) => waiting.push(job), respondWith: (job) => { response = job; } });
    const result = await response;
    await Promise.all(waiting);
    return { status: result.status, body: await result.text(), retryAfter: result.headers.get('retry-after'),
      timing: result.headers.get('server-timing'), etag: result.headers.get('etag') };
  }
  const restored = { status: 200, body: previous, retryAfter: null,
    timing: 'cached-origin, fellowera-offline-document', etag: '"prepared"' };
  assert.deepEqual(await navigate(), restored);
  for (const hostStatus of [401, 403, 404]) {
    status = hostStatus;
    assert.deepEqual(await navigate(), { status: hostStatus, body: 'Host status ' + hostStatus, retryAfter: '9', timing: null, etag: null });
  }
  status = 503;
  available = false;
  const unavailable = { status, body: 'Host status 503', retryAfter: '9', timing: null, etag: null };
  assert.deepEqual(await navigate(), unavailable);
  available = true;
  readFails = true;
  assert.deepEqual(await navigate(), unavailable);
  readFails = false;
  disconnected = true;
  assert.deepEqual(await navigate(), restored);
  assert.equal(original.headers.get('server-timing'), 'cached-origin');
  assert.equal(await original.text(), previous);
  assert.deepEqual(reads, [503, 401, 403, 404, 503, 503, 503]);
  handle({
    request: { url: new URL('../../api/latex/auth/session', home).href, mode: 'navigate', method: 'GET', headers: new Headers() },
    respondWith() { assert.fail('Account endpoints must remain with their own response.'); },
    waitUntil() { assert.fail('Account endpoints must not open the offline shell.'); },
  });
});

test('retains the offline document until a previously used Biber worker can upgrade', async () => {
  const home = 'https://runtime.example.test/latex/';
  const documentKey = home + '?strata-offline-document=2';
  const shell = '../assets/workbench-Abc123xy.js';
  const compiler = '../assets/compiler-Abc123xy.js';
  const biber = '../latex/runtime/workers/biber.worker-Abc123xy.js';
  const previousBiber = new URL(biber.replace('Abc123xy', 'Xyz321ab'), home).href;
  const nextBiber = new URL(biber, home).href;
  const html = '<meta name="strata-latex-offline-shell" content="' + shell + '">' +
    '<meta name="strata-latex-offline-compiler" content="' + compiler + ' ' + biber + '">';
  const script = await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8');
  const javascript = () => new Response('fixture script', { headers: { 'Content-Type': 'text/javascript' } });
  const cache = new Map([[documentKey, new Response('earlier offline document')]]);
  const requests = [];
  let biberReady = false;

  async function install() {
    let handler;
    runInNewContext(script, {
      self: {
        registration: { scope: home },
        addEventListener(name, listener) { if (name === 'install') handler = listener; },
        skipWaiting() {},
      },
      caches: { open: async () => ({
        keys: async () => [...cache.keys()].map(url => ({ url })),
        match: async url => cache.get(url)?.clone(),
        put: async (url, response) => cache.set(url, response),
      }) },
      URL, Response, AbortSignal,
      async fetch(url) {
        requests.push(url);
        if (url === home) return new Response(html);
        if (url === nextBiber && !biberReady) return new Response('maintenance', { status: 503 });
        return javascript();
      },
    });
    await new Promise(resolve => handler({ waitUntil: resolve }));
  }

  await install();
  assert.equal(await cache.get(documentKey).clone().text(), html);
  assert.deepEqual(requests.splice(0), [home, new URL(shell, home).href]);

  cache.set(documentKey, new Response('earlier offline document'));
  cache.set(previousBiber, javascript());
  await install();
  assert.equal(await cache.get(documentKey).clone().text(), 'earlier offline document');
  assert.equal(cache.has(nextBiber), false);
  assert.ok(requests.splice(0).includes(nextBiber));

  biberReady = true;
  await install();
  assert.ok(cache.has(nextBiber));
  assert.equal(await cache.get(documentKey).clone().text(), html);
  assert.deepEqual(requests, [home, nextBiber]);
});

test('shares a verified versioned XeLaTeX bundle and recovers from invalid or unwritable cache entries', async (t) => {
  const scope = new URL('https://runtime.example.test/sub/latex/');
  const address = new URL('../' + glyphtexAssets + 'tectonic-bundle.tar.gz', scope);
  const archive = Uint8Array.of(31, 139, 8, 0);
  const bundle = { url: address, sha256: digest(archive) };
  let saved = new Response('obsolete body');
  let denied = false;
  const requests = [];
  let lock = Promise.resolve();
  const locks = { request(name, task) {
    assert.equal(name, 'strata-latex-offline-v2:' + scope.href + ':' + address.href);
    const next = lock.then(task);
    lock = next.catch(() => {});
    return next;
  } };
  const store = {
    async match(key) { assert.equal(key, address); return saved?.clone(); },
    async delete(key) { assert.equal(key, address); saved = null; },
    async put(key, response) {
      assert.equal(key, address);
      if (denied) throw new DOMException('Cache full', 'QuotaExceededError');
      saved = response;
    },
  };
  for (const [key, value] of Object.entries({ navigator: { locks }, caches: { async open(name) {
    assert.equal(name, 'strata-latex-offline-v2:' + scope.href);
    return store;
  } } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const read = () => loadGlyphtexBundle(bundle, scope, async (key, options) => {
    assert.equal(key, address);
    requests.push(options?.cache ?? 'default');
    return new Response(archive);
  });
  assert.deepEqual(await Promise.all([read(), read()]), [archive, archive]);
  assert.deepEqual(requests, ['reload']);
  assert.equal(digest(new Uint8Array(await saved.clone().arrayBuffer())), bundle.sha256);

  denied = true;
  saved = null;
  assert.deepEqual(await read(), archive);
  assert.equal(saved, null);
  t.mock.method(locks, 'request', async () => { throw new DOMException('Lock unavailable', 'SecurityError'); });
  assert.deepEqual(await read(), archive);
  assert.deepEqual(requests, ['reload', 'default', 'default']);

  denied = false;
  saved = new Response('obsolete without locks');
  t.mock.method(store, 'delete', () => assert.fail('A lockless reader must not delete another reader’s verified copy.'));
  assert.deepEqual(await read(), archive);
  assert.deepEqual(await read(), archive);
  assert.deepEqual(requests, ['reload', 'default', 'default', 'reload']);
  assert.equal(digest(new Uint8Array(await saved.clone().arrayBuffer())), bundle.sha256);
});

test('persists the XeLaTeX binary only after the pinned engine accepts it', async (t) => {
  const scope = new URL('https://runtime.example.test/sub/latex/');
  const address = new URL('../' + glyphtexWasm, scope);
  const bytes = await readFile(new URL('../public/' + glyphtexWasm, import.meta.url));
  const response = (body) => new Response(body, { headers: { 'Content-Type': 'application/wasm' } });
  let saved = response(emptyModule);
  let writes = 0;
  let offered = emptyModule;
  const requests = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async (name) => {
      assert.equal(name, 'strata-latex-offline-v2:' + scope.href);
      return {
        match: async (url) => { assert.equal(url, address); return saved?.clone(); },
        put: async (url, copy) => {
          assert.equal(url, address);
          saved = response(await copy.arrayBuffer());
          writes++;
        },
      };
    } },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'caches', previous);
    else delete globalThis.caches;
  });
  const load = () => loadGlyphtexWasm(address, scope, async (url, options) => {
    assert.equal(url, address);
    requests.push(options?.cache ?? 'default');
    return response(offered);
  });
  await assert.rejects(load(), /does not export the GlyphTeX engine ABI/u);
  assert.equal(writes, 0);
  offered = bytes;
  const { engine, openEngine } = await load();
  assert.equal(engine.fileCount, 0);
  engine.addFile('example.tex', 'Owned source');
  assert.equal(engine.fileCount, 1);
  const renewed = await openEngine();
  assert.equal(renewed.fileCount, 0);
  assert.equal(writes, 1);
  assert.deepEqual(Buffer.from(await saved.clone().arrayBuffer()), bytes);
  assert.equal((await load()).engine.fileCount, 0);
  assert.equal(writes, 1);
  assert.deepEqual(requests, ['reload', 'reload']);
});

test('the Word runtime matches the installed Pandoc build and bounds both sides of decompression', async () => {
  const shipped = await readFile(new URL('../node_modules/pandoc-wasm/src/pandoc.wasm', import.meta.url));
  assert.deepEqual(wordWasmPin, { bytes: shipped.length, sha256: digest(shipped) });
  const wasm = Buffer.alloc(1024);
  wasm.set([0, 97, 115, 109, 1, 0, 0, 0]);
  const pin = { bytes: wasm.length, sha256: digest(wasm) };
  for (const compressed of [false, true]) {
    const body = compressed ? gzipSync(wasm) : wasm;
    const loaded = await readWordRuntime(new Response(body), pin);
    assert.equal(loaded.compressed, compressed);
    assert.deepEqual(Buffer.from(loaded.bytes), wasm);
    assert.deepEqual(Buffer.from(await loaded.binary.arrayBuffer()), body);
    const altered = Buffer.from(wasm);
    altered[127] = 42;
    await assert.rejects(readWordRuntime(new Response(compressed ? gzipSync(altered) : altered), pin), /does not match/);
  }
  const oversized = gzipSync(Buffer.alloc(1025));
  assert.ok(oversized.length < pin.bytes);
  await assert.rejects(readWordRuntime(new Response(oversized), pin), /expected size/);
  for (const partial of [false, true]) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(wasm); controller.enqueue(Uint8Array.of(1)); },
      cancel() { cancelled = true; },
    });
    const headers = partial ? { 'Content-Range': 'bytes 0-1023/2048' } : { 'Content-Length': '1' };
    await assert.rejects(readWordRuntime(new Response(stream, { headers }), pin), partial ? /unavailable/ : /expected size/);
    assert.equal(cancelled, true);
  }
});

test('Word workers own streaming runtime reads while older tabs keep their offline reader', async () => {
  const home = 'https://runtime.example.test/sub/latex/';
  const url = new URL('../' + wordRuntime, home).href;
  let handler;
  const lookups = [];
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, callback) { if (name === 'fetch') handler = callback; } },
    caches: { open: async () => ({
      match: async key => {
        lookups.push(key);
        return new Response('legacy', { headers: { 'Content-Type': 'application/gzip' } });
      },
    }) },
    URL, Response, AbortSignal,
  });
  const get = (cache, headers) => {
    let result;
    handler({ request: new Request(url, { cache, headers }), respondWith(value) { result = value; } });
    return result;
  };
  assert.equal(get('no-store'), undefined);
  assert.equal(get('reload', { 'X-FellowEra-Runtime-Bundle': 'pandoc' }), undefined);
  assert.deepEqual(lookups, []);
  assert.equal(await (await get('default')).text(), 'legacy');
  assert.deepEqual(lookups, [url]);
});

test('cold XeLaTeX runtime responses stream before any cache write and can bypass old entries', async () => {
  const home = 'https://runtime.example.test/sub/latex/';
  const paths = [glyphtexAssets + 'tectonic-bundle.tar.gz', glyphtexWasm];
  const cache = new Map();
  const requests = [];
  const writes = [];
  let transfer;
  let handler;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, callback) { if (name === 'fetch') handler = callback; } },
    caches: { open: async () => ({
      match: async (key) => cache.get(key)?.clone(),
      put: async (key) => writes.push(key),
    }) },
    URL, Response, AbortSignal,
    fetch: async (request) => {
      requests.push([request.url, request.cache]);
      return new Response(new ReadableStream({
        start(controller) { transfer = controller; controller.enqueue(Uint8Array.of(42)); },
      }), { headers: {
        'Content-Type': request.url.endsWith('.wasm') ? 'application/wasm' : 'application/gzip',
        'Content-Length': '2',
      } });
    },
  });
  for (const path of paths) {
    const address = new URL('../' + path, home).href;
    const get = (mode) => new Promise((resolve) => handler({
      request: new Request(address, { cache: mode }), respondWith: resolve,
    }));
    for (const mode of ['default', 'reload']) {
      if (mode === 'reload') {
        const type = path.endsWith('.wasm') ? 'application/wasm' : 'application/gzip';
        cache.set(address, new Response('cached', { headers: { 'Content-Type': type } }));
        assert.equal(await (await get('default')).text(), 'cached');
      }
      const received = (await get(mode)).body.getReader();
      assert.deepEqual((await received.read()).value, Uint8Array.of(42));
      transfer.enqueue(Uint8Array.of(73));
      transfer.close();
      assert.deepEqual((await received.read()).value, Uint8Array.of(73));
      assert.equal((await received.read()).done, true);
      if (mode === 'reload') assert.equal(await (await get('default')).text(), 'cached');
    }
    assert.deepEqual(requests.splice(0), [[address, 'default'], [address, 'reload']]);
    assert.deepEqual(writes, []);
  }
});

test('a Siglum XZ decoder refreshes maintenance HTML and preserves its offline copy in either workbench scope', async () => {
  const script = 'self.xzwasm = { XzReadableStream: class {} };';
  const maintenancePage = '<title>Maintenance</title>';
  const js = () => new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
  const source = await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8');
  for (const scope of ['latex', 'latex-pilot']) {
    const type = scope === 'latex' ? 'text/html; charset=utf-8' : 'application/xhtml+xml';
    const html = (body = maintenancePage) => new Response(body, {
      headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' },
    });
    const home = 'https://runtime.example.test/sub/' + scope + '/';
    const decoder = new URL('runtime/releases/' + runtimeRelease + '/xzwasm.js', home).href;
    const prepared = new URL('?strata-offline-document=2', home).href;
    const cacheName = 'strata-latex-offline-v2:' + home;
    const cached = new Map([[prepared, new Response('Prepared offline document')]]);
    const httpCache = new Map();
    const handlers = new Map();
    const requests = [];
    let maintenance = true;
    let offline = false;
    let discarded = 0;
    runInNewContext(source, {
      self: { registration: { scope: home }, addEventListener(name, handler) { handlers.set(name, handler); } },
      caches: { open: async name => {
        assert.equal(name, cacheName);
        return { match: async key => cached.get(String(key))?.clone(), put: async (key, response) => cached.set(key, response) };
      } },
      URL, Response, AbortSignal,
      fetch: async (request, options) => {
        assert.equal(typeof request === 'string' ? request : request.url, decoder);
        assert.equal(offline, false);
        const policy = options?.cache ?? request.cache;
        requests.push(policy);
        if (!['no-store', 'reload'].includes(policy) && httpCache.has(decoder)) return httpCache.get(decoder).clone();
        if (maintenance && policy === 'no-store') {
          return html(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode(maintenancePage)); },
            cancel() { discarded += 1; },
          }));
        }
        const response = maintenance ? html() : js();
        if (policy !== 'no-store') httpCache.set(decoder, response.clone());
        return response;
      },
    });
    const load = () => new Promise(resolve => handlers.get('fetch')({
      request: new Request(decoder), respondWith: resolve,
    }));
    const warm = () => new Promise(resolve => handlers.get('message')({
      data: { type: 'cache-shell', urls: [decoder], preferPrepared: true }, ports: [], waitUntil: resolve,
    }));
    const rejected = await load();
    assert.equal(rejected.status, 503, scope + ' cold load status');
    assert.equal(rejected.headers.get('Cache-Control'), 'no-store');
    assert.equal(rejected.headers.get('Content-Type'), null);
    assert.equal(rejected.body, null);
    assert.equal(discarded, 1, scope + ' maintenance body canceled');
    assert.equal(cached.has(decoder), false, scope + ' cold load');
    await warm();
    assert.equal(cached.has(decoder), false, scope + ' shell warmup');

    // Profiles upgrading from the earlier worker can have HTML in both caches.
    cached.set(decoder, html());
    httpCache.set(decoder, html());
    maintenance = false;
    assert.equal(await (await load()).text(), script, scope + ' recovery');
    assert.equal(await cached.get(decoder).clone().text(), script);
    assert.equal(requests.length, 3);
    assert.ok(['no-store', 'reload'].includes(requests.at(-1)));

    maintenance = true;
    await warm();
    offline = true;
    assert.equal(await (await load()).text(), script, scope + ' offline');
    assert.equal(requests.length, 4);
  }
});

test('a local TeX Live package can replace an old cached HTML fallback and work offline', async () => {
  const home = 'https://runtime.example.test/latex/';
  const packageUrl = new URL('runtime/releases/tl2026-0123456789abcdef/api/texlive/pdfpages?tlYear=2026', home).href;
  const html = () => new Response('<title>Updating preview</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const xz = Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00);
  const replies = [html(), new Response(xz)];
  const cached = new Map();
  let handleFetch;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, handle) { if (name === 'fetch') handleFetch = handle; } },
    caches: { open: async () => ({
      match: async (key) => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, AbortSignal,
    fetch: async ({ url }) => {
      assert.equal(url, packageUrl);
      assert.ok(replies.length, 'The restored package should be available from the cache.');
      return replies.shift();
    },
  });
  const load = () => new Promise((resolve) => handleFetch({ request: new Request(packageUrl), respondWith: resolve }));
  assert.match((await load()).headers.get('Content-Type'), /^text\/html/u);
  assert.equal(cached.has(packageUrl), false);
  cached.set(packageUrl, html());
  const restored = await load();
  assert.equal(restored.headers.get('Content-Type'), null);
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), xz);
  assert.deepEqual(new Uint8Array(await (await load()).arrayBuffer()), xz);
  assert.equal(replies.length, 0);
});

test('refreshes cached HTML for XeLaTeX packages and the pinned Siglum indexes', async () => {
  const home = 'https://runtime.example.test/sub/latex/';
  const existingPage = () => new Response('<title>Updating</title>', { headers: { 'Content-Type': 'text/html' } });
  const paths = ['packs/pack-graphics.tar.gz', 'packs/packs-index.json'];
  const urls = paths.map((path) => new URL('../' + glyphtexAssets + path, home).href);
  const wasm = new URL('../' + glyphtexWasm, home);
  for (const optional of [
    'companion-references.tar.gz', 'east-asian-macros.tar.gz', 'east-asian-macros-v2.tar.gz',
    'unicode-math-local.tar.gz', 'qrcode-local.tar.gz', 'chemfig-local.tar.gz',
  ]) {
    urls.push(new URL(optional, wasm).href);
  }
  const body = new Map(urls.map((url, index) => [url, Uint8Array.of(index + 1)]));
  const siglumIndex = new URL('runtime/releases/' + runtimeRelease + '/bundles.json', home).href;
  const bundles = { bundles: { amsmath: { requires: [] } } };
  urls.push(siglumIndex);
  body.set(siglumIndex, new TextEncoder().encode(JSON.stringify(bundles)));
  const fileIndex = new URL('bundles/file-to-package.json', siglumIndex).href;
  const fontIndex = new URL('bundles/font-name-to-package.json', siglumIndex).href;
  urls.push(fileIndex, fontIndex);
  body.set(fileIndex, new TextEncoder().encode(JSON.stringify({ 'algorithm.sty': 'algorithms' })));
  body.set(fontIndex, new TextEncoder().encode(JSON.stringify({ fandolsong: 'fandol' })));
  const cached = new Map();
  const calls = [];
  let updating = true;
  let offline = false;
  let handleFetch;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, handle) { if (name === 'fetch') handleFetch = handle; } },
    caches: { open: async () => ({
      match: async (key) => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, AbortSignal,
    fetch: async ({ url, cache }, options) => {
      assert.equal(offline, false);
      calls.push([url, options?.cache ?? cache]);
      return updating ? existingPage() : new Response(body.get(url));
    },
  });
  const get = async (url, cache = 'default') => {
    let response;
    let stored;
    handleFetch({ request: new Request(url, { cache }), respondWith: (job) => { response = job; }, waitUntil: (job) => { stored = job; } });
    const result = await response;
    await stored;
    return result;
  };
  for (const url of urls) {
    assert.match((await get(url)).headers.get('Content-Type'), /^text\/html/u);
    assert.equal(cached.has(url), false);
    cached.set(url, existingPage());
  }
  const previous = '<title>Cached maintenance page</title>';
  cached.set(siglumIndex, new Response(previous, { headers: { 'Content-Type': 'text/html' } }));
  assert.match((await get(siglumIndex)).headers.get('Content-Type'), /^text\/html/u);
  assert.equal(await cached.get(siglumIndex).clone().text(), previous);
  updating = false;
  for (const url of urls) assert.deepEqual(new Uint8Array(await (await get(url)).arrayBuffer()), body.get(url));
  cached.set(fileIndex, new Response('{', { headers: { 'Content-Type': 'application/json' } }));
  assert.deepEqual(await (await get(fileIndex, 'reload')).json(), { 'algorithm.sty': 'algorithms' });
  offline = true;
  for (const url of urls) assert.deepEqual(new Uint8Array(await (await get(url)).arrayBuffer()), body.get(url));
  assert.deepEqual(await (await get(siglumIndex)).json(), bundles);
  assert.deepEqual(calls, [...urls.map((url) => [url, 'default']), [siglumIndex, 'reload'],
    ...urls.map((url) => [url, 'reload']), [fileIndex, 'reload']]);
});

test('recovers a pinned TeX index on a disconnected reload without hiding bad data or a server response', async () => {
  const scope = 'https://runtime.example.test/sub/latex/';
  const root = new URL('runtime/releases/' + runtimeRelease + '/', scope);
  const bodies = new Map();
  let handle;
  let serverResponse;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope }, addEventListener(name, listener) { if (name === 'fetch') handle = listener; } },
    caches: { open: async () => ({ match: async key => bodies.get(key)?.clone() }) },
    URL, Response,
    fetch: async request => {
      if (request.signal.aborted) throw request.signal.reason;
      if (serverResponse) return serverResponse;
      throw new TypeError('Disconnected');
    },
  });
  function refresh(url, signal) {
    let response;
    handle({ request: new Request(url, { cache: 'reload', signal }), respondWith: job => { response = job; } });
    return response;
  }
  const url = new URL('bundles.json', root).href;
  const bundles = { bundles: { core: {} } };
  for (const bad of [new Response('{'), Response.json({}), Response.json({ bundles: [] }),
    new Response(JSON.stringify(bundles), { headers: { 'Content-Type': 'text/html' } })]) {
    bodies.set(url, bad);
    await assert.rejects(refresh(url), /Disconnected/);
  }
  bodies.set(url, Response.json(bundles));
  assert.deepEqual(await (await refresh(url)).json(), bundles);
  for (const name of ['file-to-package', 'font-name-to-package']) {
    const map = new URL('bundles/' + name + '.json', root).href;
    await assert.rejects(refresh(map), /Disconnected/);
    bodies.set(map, Response.json({ item: 'core' }));
    assert.deepEqual(await (await refresh(map)).json(), { item: 'core' });
  }
  await assert.rejects(refresh(url, AbortSignal.abort()), { name: 'AbortError' });
  serverResponse = new Response(null, { status: 503 });
  assert.equal((await refresh(url)).status, 503);
});

test('loads the newer CTeX dependencies in a profile with the prior archive cached', async () => {
  const home = 'https://runtime.example.test/sub/latex/';
  const wasm = new URL('../' + glyphtexWasm, home);
  const localWasm = new URL('../public/' + glyphtexWasm, import.meta.url);
  const oldName = 'east-asian-macros.tar.gz';
  const nextName = 'east-asian-macros-v2.tar.gz';
  const oldUrl = new URL(oldName, wasm).href;
  const nextUrl = new URL(nextName, wasm).href;
  const oldBytes = new Uint8Array(await readFile(new URL(oldName, localWasm)));
  const nextBytes = new Uint8Array(await readFile(new URL(nextName, localWasm)));
  assert.equal(digest(oldBytes), 'ac3c97ad05c27b5c041d2af382690ac6a11d3a7c5617e138670223fd0d9d917c');
  assert.equal((await unpackTarGz(oldBytes)).has('indentfirst.sty'), false);

  for (const missing of ['ctexart.cls', 'ctex.sty', 'xeCJK.sty']) {
    assert.equal(glyphtexOptionalPackages[missing] + '.tar.gz', nextName);
  }

  const archive = (bytes) => new Response(bytes, { headers: { 'Content-Type': 'application/gzip' } });
  const cached = new Map([[oldUrl, archive(oldBytes)]]);
  const requests = [];
  let offline = false;
  let handleFetch;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, handle) { if (name === 'fetch') handleFetch = handle; } },
    caches: { open: async () => ({
      match: async (key) => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, AbortSignal,
    fetch: async ({ url }) => {
      assert.equal(offline, false);
      assert.equal(url, nextUrl);
      requests.push(url);
      return archive(nextBytes);
    },
  });
  async function load(url) {
    let response;
    let saved;
    handleFetch({ request: new Request(url), respondWith: (value) => { response = value; }, waitUntil: (value) => { saved = value; } });
    const bytes = new Uint8Array(await (await response).arrayBuffer());
    assert.ok(saved);
    await saved;
    return bytes;
  }
  const first = await load(nextUrl);
  assert.deepEqual(first, nextBytes);
  assert.equal((await unpackTarGz(first)).has('indentfirst.sty'), true);
  offline = true;
  assert.deepEqual(await load(nextUrl), nextBytes);
  assert.deepEqual(await load(oldUrl), oldBytes);
  assert.deepEqual(requests, [nextUrl]);
});

test('streams a XeLaTeX package before its complete offline copy is saved', async () => {
  const home = 'https://runtime.example.test/latex/';
  const archive = new URL('../' + glyphtexAssets + 'packs/pack-graphics.tar.gz', home);
  let handleFetch;
  let saved;
  let requests = 0;
  let stream;
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, handle) { if (name === 'fetch') handleFetch = handle; } },
    caches: { open: async () => ({
      match: async () => saved?.clone(),
      put: async (_, response) => { saved = new Response(await response.arrayBuffer()); },
    }) },
    URL, Response, AbortSignal,
    fetch: async ({ url }) => {
      assert.equal(url, archive.href);
      requests++;
      return new Response(new ReadableStream({
        start(controller) { stream = controller; controller.enqueue(Uint8Array.of(17)); },
      }), { headers: { 'Content-Length': '2' } });
    },
  });
  function load() {
    let response;
    let stored;
    handleFetch({
      request: new Request(archive),
      respondWith: (job) => { response = job; },
      waitUntil: (job) => { stored = job; },
    });
    return { response, stored };
  }
  const { response, stored } = load();
  assert.ok(stored);
  const reader = (await response).body.getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(17));
  assert.equal(saved, undefined);
  stream.enqueue(Uint8Array.of(23));
  stream.close();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(23));
  assert.equal((await reader.read()).done, true);
  await stored;
  assert.deepEqual(new Uint8Array(await (await load().response).arrayBuffer()), Uint8Array.of(17, 23));
  assert.equal(requests, 1);
});

test('mounts the pinned XeLaTeX math family as one alias without shadowing project or engine files', async () => {
  const name = 'unicode-math-local';
  const canonical = 'latinmodern-math.otf';
  const alias = 'Latin Modern Math.otf';
  const settings = 'LatinModernMath.fontspec';
  const archive = new URL('../public/' + glyphtexWasm.replace(/tectonic_wasm\.wasm$/u, name + '.tar.gz'), import.meta.url);
  const archiveBytes = await readFile(archive);
  assert.equal(digest(archiveBytes), '977eba1415bed3fcb2c5d95d0b4ce03f897b441fd40ad66acbde32802ab31c72');
  const files = await unpackTarGz(archiveBytes);
  assert.equal(digest(files.get(canonical)), '6075562b771f8b82f0c179e363389684f2dd09de30038269e2628e504bd7be0f');
  assert.equal(files.has(alias) || files.has(settings), false);

  const worker = await readFile(new URL('../src/latex/tectonic.worker.js', import.meta.url), 'utf8');
  const config = await import('../src/latex/runtime-config.js');
  const mountPack = runInNewContext(worker.slice(worker.indexOf('function mountPack('), worker.indexOf('async function typeset(')) +
    '\nmountPack;', { ...config });
  function mount(pack, projectFiles = {}, bundle = new Map(), installed = new Map()) {
    const added = new Map();
    const engine = { addFile(path, data) { added.set(path, data); } };
    const optionalPacks = new Set();
    mountPack({ engine, bundle, installed }, { files: projectFiles, optionalPacks }, pack, files);
    assert.deepEqual([...optionalPacks], [pack]);
    return added;
  }
  const mounted = mount(name);
  assert.ok(mounted.get(canonical) === files.get(canonical), 'Keeps the canonical font bytes');
  assert.ok(mounted.get(alias) === files.get(canonical), 'Uses the original font bytes for the family alias');
  assert.equal(mounted.get(settings), String.raw`\defaultfontfeatures[Latin Modern Math]{Extension=.otf}` + '\n');
  assert.equal(files.has(alias) || files.has(settings), false);
  const other = mount('east-asian-macros-v2');
  assert.equal(other.has(alias) || other.has(settings), false);

  const override = Uint8Array.of(1, 2);
  for (const path of [canonical, alias, settings]) {
    const present = new Map([[path, override]]);
    for (const added of [
      mount(name, { [path]: override }),
      mount(name, {}, present),
      mount(name, {}, new Map(), new Map([['prior', { files: present }]])),
    ]) {
      assert.equal(added.has(path), false);
      assert.equal(added.has(alias) || added.has(settings), false);
      assert.equal(added.has(canonical), path !== canonical);
    }
  }
  assert.ok(mount(name).get(alias) === files.get(canonical), 'Re-evaluates alias precedence for the next project');
});

test('demands pinned Fandol filenames only after an actual XeLaTeX font error', () => {
  const name = 'FandolSong-Regular.otf';
  const stem = 'FandolSong-Regular';
  const failure = { status: 'failed', missingFiles: [] };
  const error = `! Package fontspec Error:\n(fontspec)                The font "${stem}" cannot be found.`;
  const ctex = '(./ctex-fontset-fandol.def\nFile: ctex-fontset-fandol.def';
  assert.equal(missingGlyphtexFandol(failure, ctex + '\n' + error), name);
  assert.equal(missingGlyphtexFandol({ ...failure, missingFiles: [name] }, error), name);
  assert.equal(missingGlyphtexFandol(failure, error), undefined);
  assert.equal(missingGlyphtexFandol({ ...failure, missingFiles: [name] }, '! Undefined control sequence.'), undefined);
  assert.equal(missingGlyphtexFandol({ ...failure, status: 'warnings' }, ctex + '\n' + error), undefined);
  assert.equal(missingGlyphtexFandol({ ...failure, missingFiles: ['fonts/' + name] },
    error.replace(stem, 'fonts/' + name)), undefined);
  assert.equal(missingGlyphtexFandol(failure, ctex + '\n' + error.replace(stem, 'FandolSong')), undefined);
});

test('Fandol refuses partial and corrupt responses without running the decoder', async () => {
  let canceled = false;
  const incomplete = new ReadableStream({ cancel() { canceled = true; } });
  const decoder = new URL('data:text/javascript,throw new Error("Unexpected decoder load")');
  await assert.rejects(unpackGlyphtexFandol(new Response(incomplete, {
    status: 206, headers: { 'Content-Range': 'bytes 0-0/21582588' },
  }), decoder), /Could not verify the local Fandol font archive/u);
  assert.equal(canceled, true);
  await assert.rejects(unpackGlyphtexFandol(new Response(new Uint8Array(21_582_588)), decoder),
    /Could not verify the local Fandol font archive/u);
});

test('a XeLaTeX Fandol dependency retry keeps project fonts and stays local to that document', async () => {
  const worker = await readFile(new URL('../src/latex/tectonic.worker.js', import.meta.url), 'utf8');
  const config = await import('../src/latex/runtime-config.js');
  const attempts = [];
  const downloads = [];
  const song = 'FandolSong-Regular.otf';
  const kai = 'FandolKai-Regular.otf';
  const local = new Uint8Array([1]);
  const bundle = new Map([[song, new Uint8Array([2])], [kai, new Uint8Array([3])]]);
  const { mountInputs, typeset } = runInNewContext(worker.slice(worker.indexOf('function mountPack('),
    worker.indexOf('function indexFiles(')) + '\n({ mountInputs, typeset });', {
    ...config, URL, missingGlyphtexFandol, supplyMissingCompilerPaths, optionalPackages: new Map(),
    resolveMissing: () => ({ packs: [] }),
    packageFiles: async (url, name, _progress, retry, unpack) => {
      downloads.push([url.href, name, retry]);
      return unpack();
    },
    unpackGlyphtexFandol: () => bundle,
  });
  function engine() {
    const files = new Map();
    return {
      clearFiles: () => files.clear(),
      addFile: (path, data) => files.set(path, data),
      addFiles: (entries) => { for (const [path, data] of entries instanceof Map ? entries : Object.entries(entries)) {
        files.set(path, data);
      } },
      compile: ({ entry }) => {
        attempts.push([entry, files.get(song), files.get(kai)]);
        return { status: entry === 'ctex.tex' && !files.has(song) ? 'failed' : 'spotless', missingFiles: [] };
      },
      log: () => '(./ctex-fontset-fandol.def\n! Package fontspec Error: The font "FandolSong-Regular" cannot be found.',
    };
  }
  const state = { bundle: new Map(), installed: new Map(), optionalPacks: new Map(), engine: engine(), openEngine: engine };
  async function compile(entry, files) {
    const working = { ...compilerInputs({ main: entry, files }), optionalPacks: new Set(), generated: new Map() };
    mountInputs(state, working);
    return typeset(state, working, { options: { entry }, observe: () => {}, progress: () => {}, retryPackages: true,
      indexWorker: 'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease + '/strata-compiler-v25.js' });
  }
  assert.equal((await compile('ctex.tex', { [kai]: local })).status, 'spotless');
  assert.equal((await compile('other.tex', {})).status, 'spotless');
  assert.equal((await compile('ctex.tex', { [kai]: local })).status, 'spotless');
  assert.deepEqual(attempts, [
    ['ctex.tex', undefined, local],
    ['ctex.tex', bundle.get(song), local],
    ['other.tex', undefined, undefined],
    ['ctex.tex', undefined, local],
    ['ctex.tex', bundle.get(song), local],
  ]);
  assert.deepEqual(downloads, [[
    'https://runtime.example.test/latex/runtime/releases/' + runtimeRelease + '/api/texlive/fandol', 'fandol', true,
  ]]);
});

test('reloads only the failed XeLaTeX archive when a compile is explicitly requested', async () => {
  const home = 'https://runtime.example.test/latex/';
  const archive = new URL('../' + glyphtexWasm.replace(/tectonic_wasm\.wasm$/u, 'companion-references.tar.gz'), home);
  const other = new URL('../' + glyphtexAssets + 'packs/pack-math-helpers.tar.gz', home);
  const source = Buffer.from('A local package.\n');
  const tar = Buffer.alloc(2048);
  tar.write('xr.sty', 0);
  tar.write(source.byteLength.toString(8).padStart(11, '0'), 124);
  source.copy(tar, 512);
  const complete = gzipSync(tar);
  const truncated = complete.subarray(0, -8);
  const cached = new Map();
  const requests = [];
  let handleFetch;
  let status = 'broken';
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, handle) { if (name === 'fetch') handleFetch = handle; } },
    caches: { open: async () => ({
      match: async (key) => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, Request, AbortSignal,
    fetch: async ({ url, cache }) => {
      requests.push([url, cache]);
      if (status === 'offline') throw new Error('The browser is offline.');
      if (url === archive.href && status === 'maintenance') return new Response('', { status: 503 });
      return new Response(url === archive.href && status === 'broken' ? truncated : complete,
        { headers: { 'Content-Type': 'application/gzip' } });
    },
  });
  const worker = await readFile(new URL('../src/latex/tectonic.worker.js', import.meta.url), 'utf8');
  const loader = worker.slice(worker.indexOf('async function asset('), worker.indexOf('async function initialize('));
  const packageFiles = runInNewContext(loader + '\npackageFiles;', {
    unpackTarGz, Uint8Array, observeRuntimeTransfer,
    async fetch(url, options) {
      let response;
      let stored;
      handleFetch({
        request: new Request(url, options), respondWith: (job) => { response = job; }, waitUntil: (job) => { stored = job; },
      });
      const result = await response;
      await stored;
      return result;
    },
  });
  const loadPackage = (url, retry) => packageFiles(url, url.pathname.split('/').at(-1), () => {}, retry);

  await assert.rejects(loadPackage(archive), /bundle is corrupt/u);
  assert.deepEqual(Buffer.from(await cached.get(archive.href).clone().arrayBuffer()), truncated);
  await assert.rejects(loadPackage(archive, false), /bundle is corrupt/u);
  assert.deepEqual([...await loadPackage(other, true)], [['xr.sty', new Uint8Array(source)]]);
  status = 'maintenance';
  await assert.rejects(loadPackage(archive, true), /HTTP 503/u);
  await assert.rejects(loadPackage(archive, false), /bundle is corrupt/u);
  status = 'repaired';
  assert.deepEqual([...await loadPackage(archive, true)], [['xr.sty', new Uint8Array(source)]]);
  status = 'offline';
  assert.deepEqual([...await loadPackage(archive, true)], [['xr.sty', new Uint8Array(source)]]);
  assert.deepEqual(requests, [[archive.href, 'default'], [other.href, 'default'], [archive.href, 'reload'], [archive.href, 'reload']]);
});

test('retries a trapped XeLaTeX instance once and keeps ordinary TeX errors', async () => {
  const worker = await readFile(new URL('../src/latex/tectonic.worker.js', import.meta.url), 'utf8');
  const classify = worker.slice(worker.indexOf('function crashedEngine('), worker.indexOf('async function compileDocument('));
  const replies = new Map();
  const attempts = [];
  let receive;
  const { setOutcome, submit } = runInNewContext(classify + worker.slice(worker.indexOf('async function discardEngine()')) + `
    const ready = { engine: 'initial instance' };
    let outcome;
    function compileDocument(payload) {
      recordAttempt(payload.freshOutputs, ready.engine);
      ready.engine ??= 'new instance';
      return outcome();
    }
    ({ setOutcome: value => { outcome = value; },
      submit: request => { receive({ data: request }); return queue; } });
  `, {
    EnginePoisonedError, WebAssembly,
    recordAttempt: (...attempt) => attempts.push(attempt),
    self: { addEventListener(_event, listener) { receive = listener; },
      postMessage(message) { replies.set(message.id, JSON.parse(JSON.stringify(message))); } },
    receive: event => receive(event),
  });

  setOutcome(() => {
    if (attempts.length === 1) throw new WebAssembly.RuntimeError('first native trap');
    return { success: true };
  });
  await submit({ id: 1, payload: {} });
  assert.deepEqual(attempts, [[undefined, 'initial instance'], [true, null]]);
  assert.deepEqual(replies.get(1), { id: 1, value: { success: true } });

  setOutcome(() => { throw new EnginePoisonedError(); });
  await submit({ id: 2, payload: {} });
  assert.deepEqual(attempts.slice(2), [[undefined, 'new instance'], [true, null]]);
  assert.equal(replies.get(2).error.name, 'EnginePoisonedError');

  setOutcome(() => ({ success: false, error: 'Undefined control sequence' }));
  await submit({ id: 3, payload: {} });
  assert.deepEqual(attempts.slice(4), [[undefined, null]]);
  assert.deepEqual(replies.get(3), { id: 3, value: { success: false, error: 'Undefined control sequence' } });
});

test('carries an explicit archive retry to the existing XeLaTeX worker', async (t) => {
  const requests = [];
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: 'https://runtime.example.test/latex/' } });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    postMessage({ id, payload }) {
      requests.push(payload.retryPackages);
      this.onmessage({ data: { id, value: { success: false, log: '' } } });
    }
    terminate() {}
  } });
  t.after(() => {
    for (const name of ['document', 'Worker']) {
      if (descriptors[name]) Object.defineProperty(globalThis, name, descriptors[name]);
      else delete globalThis[name];
    }
  });
  const compiler = createCompiler(() => {}, false);
  t.after(() => compiler.close());
  const project = { engine: 'xelatex', main: 'paper.tex', files: { 'paper.tex': 'A small manuscript.' } };
  await compiler.compile(project);
  await compiler.compile(project, undefined, { retryPackages: true });
  assert.deepEqual(requests, [false, true]);
});

test('allows a failed package retry only for explicitly started file trials', async () => {
  const source = '\\documentclass{article}\n\\begin{document}Appendix.\\end{document}';
  const project = { main: 'paper.tex', engine: 'pdflatex', files: { 'paper.tex': source, 'appendix.tex': source } };
  const draft = fileTrialDraft(project, 'appendix.tex');
  assert.equal(draft.main, 'appendix.tex');
  const calls = [];
  let start;
  function TrialControls() {
    ({ start } = useFileTrials('trial-fixture', null, project, (input, signal, background, options) => {
      assert.equal(input, draft);
      assert.equal(signal.aborted, false);
      calls.push({ background, ...options });
      return null;
    }, false));
    return null;
  }
  renderToStaticMarkup(createElement(TrialControls));
  await start(draft, true);
  await start(draft);
  assert.deepEqual(calls, [
    { background: true, retryPackages: false },
    { background: false, retryPackages: true },
  ]);
});

test('an opted-in saved trial drops generated XeLaTeX intermediates and keeps saved inputs', { timeout: 15_000 }, async t => {
  const testModule = source => 'data:text/javascript,' + encodeURIComponent(source);
  const { useCompile } = await import(await adaptedModule('../src/latex/useCompile.js', {
    './offline.js': testModule('export const enableOffline = () => false; export const offlineReleaseRecovery = async () => null; export const resumeOfflineRelease = () => {}; export const beginOfflineCompile = () => () => {}; export const warmOfflinePdfPreview = () => {};'),
    './compiledPdf.js': testModule('export function openCompiledPdf() { throw Error("Unexpected PDF preview"); }'),
  }));
  const restore = Object.getOwnPropertyDescriptors(globalThis);
  const origin = 'https://runtime.example.test';
  const baseURI = origin + '/latex/';
  const requests = [];
  const loads = [];
  let nativeCompile;
  let worker;
  class XeWorker {
    constructor() {
      assert.equal(worker, undefined);
      worker = this;
    }
    postMessage(data) {
      requests.push(data.payload);
      nativeCompile({ data });
    }
    terminate() {}
  }
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: { baseURI, head: { querySelectorAll: () => [] } } },
    self: { configurable: true, value: {
      addEventListener(type, handler) { assert.equal(type, 'message'); nativeCompile = handler; },
      postMessage(data) { worker.onmessage({ data }); },
    } },
    Worker: { configurable: true, value: XeWorker },
  });
  t.after(() => {
    for (const name of ['document', 'self', 'Worker']) {
      if (restore[name]) Object.defineProperty(globalThis, name, restore[name]);
      else delete globalThis[name];
    }
  });
  t.mock.method(globalThis, 'fetch', async address => {
    const url = new URL(address);
    assert.equal(url.origin, origin);
    const wasm = url.pathname === '/' + glyphtexWasm;
    assert.ok(wasm || url.pathname.startsWith('/' + glyphtexAssets), url.pathname);
    loads.push(url.pathname);
    const name = url.pathname.slice(('/' + glyphtexAssets).length);
    const file = wasm ? 'public/' + glyphtexWasm : 'node_modules/glyphtex-engine/wasm/' + name;
    const contentType = wasm ? 'application/wasm' : 'application/octet-stream';
    return new Response(await readFile(file), { headers: { 'Content-Type': contentType } });
  });
  await import(await adaptedModule('../src/latex/tectonic.worker.js', {}, source => source.replace('import.meta.env.PROD', 'false')));

  const texDocument = body => ['\\documentclass{article}', '\\begin{document}', ...body, 'Saved revision.', '\\end{document}'].join('\n');
  const main = 'main.tex';
  const previous = { main, engine: 'xelatex', files: { [main]: texDocument([
    '\\newwrite\\previousoutput',
    '\\immediate\\openout\\previousoutput=older.aux',
    '\\immediate\\write\\previousoutput{\\string\\typeout{STALE-AUXILIARY}}',
    '\\immediate\\closeout\\previousoutput',
    '\\immediate\\openout\\previousoutput=older.bbl',
    '\\immediate\\write\\previousoutput{\\string\\typeout{STALE-BIBLIOGRAPHY}}',
    '\\immediate\\closeout\\previousoutput',
  ]) } };
  const saved = { ...previous, files: { [main]: texDocument([
    '\\InputIfFileExists{older.aux}{}{}',
    '\\InputIfFileExists{older.bbl}{}{}',
    '\\input{approved.aux}',
    '\\input{approved.bbl}',
  ]), 'approved.aux': '\\typeout{SAVED-AUXILIARY}', 'approved.bbl': '\\typeout{SAVED-BIBLIOGRAPHY}' } };
  let compiler;
  function Controls() {
    compiler = useCompile(saved, false, false, null, () => []);
    return null;
  }
  renderToStaticMarkup(createElement(Controls));
  t.after(() => compiler.stop(false));
  const seed = await compiler.trialCompile(previous);
  assert.ok(seed?.result?.pdf?.size, seed?.log);
  const warm = await compiler.trialCompile(saved);
  assert.ok(warm.result?.pdf?.size, warm.log);
  assert.match(warm.log, /STALE-AUXILIARY/u);
  assert.match(warm.log, /STALE-BIBLIOGRAPHY/u);

  const verifiedFiles = { ...saved.files, 'approved.bbl': saved.files['approved.bbl'] + '\n\\typeout{VERIFIED-SAVED-ASSET}' };
  const exact = await compiler.compileLocalTrial(saved, new AbortController().signal, {
    materializeProject(project) {
      assert.equal(project, saved);
      return { ...project, files: verifiedFiles };
    },
  });
  assert.ok(exact.result?.pdf?.size, exact.log);
  assert.match(exact.log, /VERIFIED-SAVED-ASSET/u);
  assert.doesNotMatch(exact.log, /STALE-(?:AUXILIARY|BIBLIOGRAPHY)/u);
  assert.match(exact.log, /SAVED-AUXILIARY/u);
  assert.match(exact.log, /SAVED-BIBLIOGRAPHY/u);
  assert.deepEqual(requests.map(({ freshOutputs }) => freshOutputs), [false, false, true]);
  assert.equal(requests.at(-1).project.files, verifiedFiles);
  assert.ok(loads.length >= 3);
  assert.equal(new Set(loads).size, loads.length);
});

test('retries a locally packaged archive once per compile and preserves other cached results', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: 'https://runtime.example.test/latex/' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  const missing = { notFound: true };
  const recovered = { files: new Map([['pdfpages.sty', Uint8Array.of(1, 2)]]), dependencies: [] };
  const retained = { files: new Map([['retained.sty', Uint8Array.of(3)]]), dependencies: [] };
  const metadata = new Map([['pdfpages', missing], ['unknown-package', missing], ['retained', retained]]);
  let available = false;
  let expected = null;
  t.mock.method(CTANFetcher.prototype, 'loadPackageFromCache', async (name) => metadata.get(name));
  t.mock.method(CTANFetcher.prototype, 'lookupPackageForFile', async () => null);
  const download = t.mock.method(CTANFetcher.prototype, 'fetchTexLivePackage', async (name) => {
    assert.equal(name, 'pdfpages');
    if (!available) return null;
    metadata.set(name, recovered);
    return recovered;
  });
  t.mock.method(SiglumCompiler.prototype, 'init', async () => {});
  t.mock.method(SiglumCompiler.prototype, 'compile', async function () {
    const request = this.ctanFetcher.fetchPackage('pdfpages');
    assert.equal(this.ctanFetcher.fetchPackage('pdfpages'), request);
    assert.equal(await request, expected);
    assert.equal(await this.ctanFetcher.fetchPackage('pdfpages'), expected);
    assert.equal(await this.ctanFetcher.fetchPackage('pdfpages', { tlYear: runtimeTexLiveYear }), expected);
    const reply = Promise.withResolvers();
    this.worker = { postMessage: reply.resolve };
    try {
      await this._handleCtanFetchRequest({ requestId: 'older', packageName: 'pdfpages', fileName: 'pdfpages.sty', tlYear: runtimeTexLiveYear - 1 });
      assert.deepEqual(await reply.promise, { type: 'ctan-fetch-response', requestId: 'older', packageName: 'pdfpages',
        success: false, error: 'Package not found' });
    } finally { this.worker = null; }
    assert.equal(await this.ctanFetcher.fetchPackage('unknown-package'), null);
    assert.equal(await this.ctanFetcher.loadPackageFromCache('unknown-package'), null);
    assert.equal(await this.ctanFetcher.fetchPackage('retained'), retained);
    return { success: false, log: '' };
  });
  const compiler = createCompiler(() => {}, false);
  t.after(() => compiler.close());
  const project = { engine: 'pdflatex', main: 'paper.tex', files: { 'paper.tex': '% Package retry fixture\n' } };
  await compiler.compile(project);
  assert.equal(download.mock.callCount(), 1);
  available = true;
  await compiler.compile(project);
  assert.equal(download.mock.callCount(), 1);
  expected = recovered;
  await compiler.compile(project, undefined, { retryPackages: true });
  assert.equal(download.mock.callCount(), 2);
  await compiler.compile(project);
  assert.equal(download.mock.callCount(), 2);
});

test('uses only regenerated draft index output and never overrides supplied files', () => {
  const bytes = new Uint8Array([1, 2]);
  const prior = { 'main.ind': bytes, 'main.gls': bytes, 'main.acr': bytes, 'main.ilg': bytes, 'main.aux': bytes };
  const seed = previousIndexes(prior, { 'main.ind': new Uint8Array() });
  assert.deepEqual(Object.keys(seed), ['main.gls', 'main.acr']);
  assert.equal(regeneratedIndexesMatch(seed, { 'main.gls': bytes.slice(), 'main.acr': bytes.slice() }), true);
  assert.equal(regeneratedIndexesMatch(seed, { ...prior, 'main.gls': new Uint8Array([1, 3]) }), false);
  assert.equal(regeneratedIndexesMatch(seed, { 'main.gls': bytes }), false);
  assert.equal(regeneratedIndexesMatch(seed, undefined), false);
  assert.equal(regeneratedIndexesMatch({}, undefined), true);
});

test('fingerprinted LaTeX workers reject cached HTML and recover for offline use', async () => {
  const home = 'https://runtime.example.test/sub/latex/';
  const cached = new Map();
  const html = () => new Response('<p>Maintenance</p>', { headers: { 'Content-Type': 'text/html' } });
  let handler;
  let maintenance;
  const requests = [];
  runInNewContext(await readFile(new URL('../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, fn) { if (name === 'fetch') handler = fn; } },
    caches: { open: async () => ({
      match: async key => cached.get(key)?.clone(),
      put: async (key, response) => cached.set(key, response),
    }) },
    URL, Response, AbortSignal,
    fetch: async request => {
      requests.push(request.url);
      return maintenance ? html() : new Response('/* worker */', { headers: { 'Content-Type': 'application/javascript' } });
    },
  });
  const get = url => new Promise(resolve => handler({ request: new Request(url), respondWith: resolve }));
  for (const name of ['wordManuscript', 'bibliographyImport', 'spelling', 'project-search', 'workbook']) {
    const worker = new URL('runtime/workers/' + name + '.worker-Abc123xy.js', home).href;
    maintenance = true;
    assert.equal((await get(worker)).headers.get('Content-Type'), 'text/html');
    assert.equal(cached.has(worker), false, name);
    cached.set(worker, html()); // An older service worker may already have saved the fallback page.
    maintenance = false;
    assert.equal(await (await get(worker)).text(), '/* worker */', name);
    assert.equal(await (await get(worker + '?strata-retry=1')).text(), '/* worker */', name);
    assert.deepEqual(requests.splice(0), [worker, worker]);
  }
});
