import { EnginePoisonedError, parsePackIndex, resolveMissing, unpackTarGz } from 'glyphtex-engine';
import { figureDestinationManifest, instrumentFigureProject } from './figureMapping.js';
import { instrumentReferenceProject } from './compiledReferences.js';
import { createWorkerClient } from '../data/client.js';
import { createIndexSession, indexSyncInputs } from './indexing.js';
import { loadGlyphtexBundle, loadGlyphtexWasm } from './glyphtexBundle.js';
import { missingGlyphtexFandol, unpackGlyphtexFandol } from './glyphtexFandol.js';
import { busyTexTransfer, observeRuntimeTransfer } from './runtimeTransfer.js';
import { loadRuntimeWasm } from './runtimeWasm.js';
import { compilerInputs, compilerSourcePath, glyphtexInputPath, relativeProjectPath, resolveProjectPath, supplyMissingCompilerPaths } from './projectPaths.js';
import { materializeChineseTemplateFontSubset, materializePublicFont } from './publicFont.js';
import { glyphtexBundleSha256, glyphtexLatinModernMath, glyphtexLatinModernRoman, glyphtexOptionalPackages } from './runtime-config.js';
import { canTypesetWithTemplateFonts } from './templates.js';

const templateCoverage = typeof __STRATA_CHINESE_TEMPLATE_COVERAGE__ === 'string'
  ? atob(__STRATA_CHINESE_TEMPLATE_COVERAGE__) : '';

let ready;
let indexWasm;
const indexEncoder = new TextEncoder();
const indexDecoder = new TextDecoder();
const optionalPackages = new Map(Object.entries(glyphtexOptionalPackages));

async function asset(url, options) {
  const response = await fetch(url, options);
  const name = url.pathname.split('/').at(-1);
  if (!response.ok) throw new Error('Could not load the local XeLaTeX resource ' + name + ' (HTTP ' + response.status + ').');
  if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('Content-Type') ?? '')) {
    throw new Error('The local XeLaTeX resource ' + name + ' returned a web page.');
  }
  return response;
}

const failedPackageArchives = new Map();
const publicFontCache = new Map();

async function packageFiles(url, name, progress, retryPackages, unpack) {
  const failure = failedPackageArchives.get(url.href);
  if (failure && !retryPackages) throw failure;
  const report = (transfer, downloadComplete) => progress({ stage: 'packages',
    detail: { name, ...transfer, ...(downloadComplete && { downloadComplete }) } });
  report({ value: 0 });
  const cache = failure && { cache: 'reload' };
  const response = await asset(url, unpack ? { ...cache, redirect: 'error' } : cache);
  try {
    const transfer = observeRuntimeTransfer(response, report);
    const files = unpack ? await unpack(transfer) : await unpackTarGz(new Uint8Array(await transfer.arrayBuffer()));
    if (!files.size) throw new Error('The local XeLaTeX package ' + url.pathname.split('/').at(-1) + ' has no files.');
    failedPackageArchives.delete(url.href);
    return files;
  } catch (error) {
    failedPackageArchives.set(url.href, error);
    throw error;
  }
}

async function initialize(base, wasm, progress) {
  progress({ stage: 'init' });
  const scope = import.meta.env.PROD ? new URL('../../', self.location.href) : null;
  const binary = new URL(wasm);
  const archive = { url: new URL('tectonic-bundle.tar.gz', base), sha256: glyphtexBundleSha256 };
  const transfers = new Map();
  function reportTransfer(url, transfer, complete) {
    transfers.set(url.href, { ...transfer, complete, asset: url.pathname.split('/').at(-1) });
    const metrics = [...transfers.values()];
    if (metrics.every((item) => item.complete)) {
      progress({ stage: 'init' });
      return;
    }
    const value = metrics.reduce((sum, item) => sum + item.value, 0);
    const max = metrics.length === 2 && metrics.every((item) => item.max !== undefined)
      ? metrics.reduce((sum, item) => sum + item.max, 0) : undefined;
    const assetNames = metrics.filter(item => !item.complete).map(item => item.asset);
    progress({ stage: 'runtime-download', detail: { value, max, assetNames } });
  }
  async function download(url, options) {
    reportTransfer(url, { value: 0 }, false);
    const response = await asset(url, options);
    return observeRuntimeTransfer(response, (transfer, complete) => reportTransfer(url, transfer, complete));
  }
  async function trackCacheHit(url, loaded) {
    const value = await loaded;
    if (!transfers.has(url.href)) reportTransfer(url, { value: 0, max: 0 }, true);
    return value;
  }
  const [runtime, bundle, index] = await Promise.all([
    trackCacheHit(binary, loadGlyphtexWasm(binary, scope, download)),
    trackCacheHit(archive.url, loadGlyphtexBundle(archive, scope, download)).then(unpackTarGz),
    asset(new URL('packs/packs-index.json', base)).then((response) => response.json()).then(parsePackIndex),
  ]);
  return { ...runtime, bundle, index, installed: new Map(), optionalPacks: new Map(), indexOutputs: new Set() };
}

async function optionalPack(state, addons, name, progress, retryPackages) {
  if (!state.optionalPacks.has(name)) {
    state.optionalPacks.set(name, await packageFiles(new URL(name + '.tar.gz', addons), name, progress, retryPackages));
  }
  return state.optionalPacks.get(name);
}

function mountPack({ engine, bundle, installed }, working, name, files) {
  const installedPacks = [...installed.values()];
  const provided = key => bundle.has(key) || Object.hasOwn(working.files, key) ||
    installedPacks.some(({ files }) => files.has(key));
  for (const [key, content] of files) {
    if (!provided(key)) engine.addFile(key, content);
  }
  const { archive, original, alias, path, source } = glyphtexLatinModernMath;
  if (name === archive) {
    const font = files.get(original);
    // Keep the filename alias and fontspec configuration together. Other providers may override either.
    if (font?.byteLength && ![original, alias, path].some(provided) && !files.has(alias) && !files.has(path)) {
      engine.addFile(alias, font);
      engine.addFile(path, source);
    }
  }
  working.optionalPacks.add(name);
}

function mountInputs(state, working) {
  const { engine, bundle, installed } = state;
  engine.clearFiles();
  engine.addFiles(bundle);
  for (const { files } of installed.values()) engine.addFiles(files);
  engine.addFiles(working.files);
  // Fontspec's per-family configuration uses the exact faces in the base archive.
  if (!Object.hasOwn(working.files, glyphtexLatinModernRoman.path)) {
    engine.addFile(glyphtexLatinModernRoman.path, glyphtexLatinModernRoman.source);
  }
  for (const [name, files] of state.optionalPacks) mountPack(state, working, name, files);
  if (working.fandol) mountPack(state, working, 'fandol', working.fandol);
  engine.addFiles(working.generated);
}

async function typeset(state, working, { options, base, addons, indexWorker, progress, observe, retryPackages }) {
  const { index, installed } = state;
  progress({ stage: 'compiling' });
  let outcome = state.engine.compile(options);
  observe(outcome);
  options.discardOutputs = [];
  for (let pass = 0; pass < 6; ++pass) {
    const missing = new Set(outcome.missingFiles.map((name) => optionalPackages.get(name)).filter(Boolean));
    if ([...missing].some((name) => name.startsWith('index-'))) missing.add('index-basics');
    const pending = [...missing].filter((name) => !working.optionalPacks.has(name));
    const { packs } = resolveMissing(index, outcome.missingFiles, [...installed.values()].map(({ id, hash }) => ({ id, hash })));
    const face = !working.fandol && outcome.status === 'failed'
      && missingGlyphtexFandol(outcome, state.engine.log() || '');
    const needFandol = face && !Object.hasOwn(working.files, face) && !state.bundle.has(face)
      && ![...installed.values()].some(({ files }) => files.has(face));
    const supplied = supplyMissingCompilerPaths(working, outcome.missingFiles);
    if (!supplied && !packs.length && !pending.length && !needFandol) break;
    for (const pack of packs) {
      const files = await packageFiles(new URL('packs/pack-' + pack.id + '.tar.gz', base), pack.id, progress, retryPackages);
      installed.set(pack.id, { id: pack.id, hash: pack.hash, files });
    }
    for (const name of pending) await optionalPack(state, addons, name, progress, retryPackages);
    if (needFandol) {
      const archive = new URL('api/texlive/fandol', indexWorker);
      const decoder = new URL('xzwasm.js', indexWorker);
      state.fandol ??= await packageFiles(archive, 'fandol', progress, retryPackages,
        (response) => unpackGlyphtexFandol(response, decoder));
      working.fandol = state.fandol;
    }
    // A failed native pass can retain hundreds of MiB of linear memory. Start the dependency retry
    // with the same compiled module, verified packs and source inputs in a fresh instance.
    state.engine = null;
    state.engine = await state.openEngine();
    mountInputs(state, working);
    progress({ stage: 'compiling' });
    outcome = state.engine.compile(options);
    observe(outcome);
  }
  return outcome;
}

function indexFiles(state, outcome, project, indexBase, styles) {
  const { engine, indexOutputs, optionalPacks } = state;
  const written = new Map();
  for (const name of outcome.writtenOutputs || []) {
    const path = resolveProjectPath(project.main, name);
    if (!path) continue;
    const absolute = '/' + path;
    written.set(absolute, name);
    if (/\.(?:idx|ist|nlo|glo|acn)$/i.test(name)) indexOutputs.add(name);
    if (/\.ist$/i.test(name)) styles.set(absolute, engine.output(name));
  }
  return {
    base: indexBase, outputs: [...written.keys()], log: engine.log() || '',
    auxiliary: indexDecoder.decode(engine.output(indexBase.split('/').at(-1) + '.aux')),
    read(path) {
      if (!path) return undefined;
      const native = written.get(path);
      if (native) return engine.output(native);
      if (styles.has(path)) return styles.get(path);
      if (path === '/texlive/texmf-dist/tex/latex/nomencl/nomencl.ist') return optionalPacks.get('index-symbols')?.get('nomencl.ist');
      const content = project.files[path.slice(1)];
      return typeof content === 'string' ? indexEncoder.encode(content) : content;
    },
  };
}

async function syncData(engine, outcome) {
  const file = outcome?.outputs.find(({ kind }) => kind === 'synctex');
  const gzip = file && engine.output(file.name);
  if (!gzip?.byteLength) return undefined;
  try {
    return await new Response(new Blob([gzip]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  } catch { return undefined; }
}

async function indexFailureSources(problem, engine, outcome, project) {
  if (!problem?.problems.length) return problem;
  const source = await syncData(engine, outcome);
  const paths = Object.keys(project.files);
  const sourcePaths = indexSyncInputs(source || '', (name) => compilerSourcePath(glyphtexInputPath(project.main, name), paths))
    .filter((path) => typeof project.files[path] === 'string');
  return { ...problem, sourcePaths };
}

function crashedEngine(error) {
  return error instanceof EnginePoisonedError || error instanceof WebAssembly.RuntimeError;
}

async function compileDocument({ base, wasm, indexWorker, publicAssetRoot, project, auxiliary, freshOutputs, retryPackages }, progress) {
  const fontOptions = { root: publicAssetRoot, cache: publicFontCache,
    onProgress: (detail) => progress({ stage: 'font-assets', detail }) };
  const inputs = { base, wasm, indexWorker, auxiliary, freshOutputs, retryPackages };
  if (!Object.keys(auxiliary ?? {}).length && canTypesetWithTemplateFonts(project, templateCoverage)) {
    let subset;
    try { subset = await materializeChineseTemplateFontSubset(project, fontOptions); }
    catch (error) {
      if (error.code !== 'public-font-unavailable' && error.code !== 'public-font-integrity') throw error;
    }
    if (subset) {
      const result = await compileWithFonts(subset, inputs, progress);
      const missingGlyph = /\bMissing character:/iu;
      if (!missingGlyph.test(result.log) && !result.diagnostics?.some(({ message }) => missingGlyph.test(message))) return result;
      inputs.freshOutputs = true;
    }
  }
  return compileWithFonts(await materializePublicFont(project, fontOptions), inputs, progress);
}

async function compileWithFonts(project, { base, wasm, indexWorker, auxiliary, freshOutputs, retryPackages }, progress) {
  ready ??= initialize(base, wasm, progress).catch((error) => { ready = null; throw error; });
  const state = await ready;
  state.engine ??= await state.openEngine();
  const { indexOutputs } = state;
  const references = instrumentReferenceProject(project);
  // This WASM engine uses UTC. Match the browser-local calendar used by
  // pdfTeX and LuaHBTeX without changing the author's own date assignments.
  const now = new Date();
  const calendar = '\\year=' + now.getFullYear() + '\\month=' + (now.getMonth() + 1) + '\\day=' + now.getDate() +
    '\\time=' + (now.getHours() * 60 + now.getMinutes()) + '\\relax';
  references.files[project.main] = references.files[project.main].replace(/^\uFEFF?/u, bom => bom + calendar);
  references.prefixLength += calendar.length;
  if (freshOutputs || state.referenceRecord && (state.referenceRecord !== references.record || state.main !== project.main)) state.engine.clearOutputs();
  state.referenceRecord = references.record;
  state.main = project.main;
  const prepared = instrumentFigureProject({ ...project, files: references.files });
  const working = { ...compilerInputs(project, { ...prepared.files, ...auxiliary }), optionalPacks: new Set(), generated: new Map() };
  mountInputs(state, working);
  const stem = working.main.replace(/\.tex$/i, '');
  const options = {
    entry: working.main, synctex: true, keepIntermediates: true, haltOnError: true, shellEscape: false,
    discardOutputs: [...indexOutputs],
  };
  indexOutputs.clear();

  const addons = new URL('./', wasm);
  const indexBase = '/' + working.directory + stem;
  const styles = new Map();
  const { generated } = working;
  let indexer;
  const indexes = createIndexSession(async (job, input, style, stylePath) => {
    if (!indexWasm) {
      progress({ stage: 'runtime-preparing' });
      const url = new URL('wasm/busytex.wasm', indexWorker).href;
      // Stopping the compile terminates this worker and its pending runtime load.
      indexWasm = await loadRuntimeWasm(url, new AbortController().signal, (detail, complete) => {
        if (complete) progress({ stage: 'init' });
        else progress({ stage: 'runtime-download', detail: busyTexTransfer(detail) });
      }, () => progress({ stage: 'runtime-download', detail: busyTexTransfer() }));
      progress({ stage: 'runtime-ready' });
      progress({ stage: 'index', detail: job.input });
    }
    indexer ??= createWorkerClient(new Worker(indexWorker), 'The local MakeIndex worker stopped. Try compiling again.');
    const result = await indexer.call('make-index', { job, input, style, stylePath, wasmModule: indexWasm });
    if (result.error) {
      const failure = new Error(result.error);
      failure.indexLog = result.indexLog;
      failure.indexFailure = result.indexFailure;
      throw failure;
    }
    return result;
  }, (name) => progress({ stage: 'index', detail: name }));
  let outcome, plan;
  const inputs = { options, base, addons, indexWorker, progress, retryPackages,
    observe: (result) => { plan = indexFiles(state, result, project, indexBase, styles); } };
  try {
    for (let pass = 0; pass <= 5; ++pass) {
      outcome = await typeset(state, working, inputs);
      if (!['spotless', 'warnings'].includes(outcome.status)) break;
      if (plan.outputs.includes(indexBase + '.nlo') && !plan.read('/' + working.directory + 'nomencl.ist')) {
        await optionalPack(state, addons, 'index-symbols', progress, retryPackages);
      }
      if (!await indexes.update(plan)) break;
      if (pass === 5) throw new Error('The index page numbers did not settle across repeated TeX passes.');
      for (const name of generated.keys()) {
        if (Object.hasOwn(working.files, name)) state.engine.addFile(name, working.files[name]);
        else state.engine.removeFile(name);
      }
      generated.clear();
      indexes.restore((path, bytes) => {
        const name = relativeProjectPath(project.main, path.slice(1));
        state.engine.addFile(name, bytes);
        generated.set(name, bytes);
      });
    }
  } catch (error) {
    if (crashedEngine(error)) throw error;
    const { engine } = state;
    return { success: false, error: error.message, diagnostics: outcome?.diagnostics, referenceEpoch: references.epoch,
      indexFailure: await indexFailureSources(error.indexFailure, engine, outcome, project),
      log: [engine.log(), '! ' + error.message, error.indexLog].filter(Boolean).join('\n\n') };
  } finally {
    indexer?.close();
  }

  const { engine } = state;
  const pdf = engine.pdf();
  const success = Boolean(pdf?.byteLength) && ['spotless', 'warnings'].includes(outcome.status);
  const mapping = figureDestinationManifest(engine.log() || '', prepared);
  const result = { success, diagnostics: outcome.diagnostics, log: mapping.log, error: outcome.message, referenceEpoch: references.epoch };
  if (!success) return { ...result, nativeErrors: outcome.nativeErrors,
    generatedTexInputs: outcome.outputs.filter(({ name }) => /\.tex$/i.test(name)).map(({ name }) => name) };
  result.indexContext = indexes.result();
  if (result.indexContext?.log) result.log = [mapping.log, result.indexContext.log].join('\n\n');
  // GlyphTeX output() already slices the PDF out of the WASM heap.
  result.pdf = pdf;
  result.figureDestinations = mapping.destinations;
  const files = {};
  let bytes = 0, truncated = false;
  for (const file of outcome.outputs.filter(({ name }) => name.endsWith('.aux'))) {
    const data = engine.output(file.name);
    bytes += data?.byteLength || 0;
    if (bytes > 8 * 1024 * 1024) { truncated = true; break; }
    files[file.name] = new TextDecoder().decode(data);
  }
  const fullAux = stem + '.aux';
  const rootAux = fullAux.split('/').at(-1);
  result.referencesAux = { main: Object.hasOwn(files, fullAux) ? fullAux : rootAux, files, directory: working.directory, truncated, epoch: references.epoch };
  result.referenceCommand = references.record;
  result.sourcePrefixLength = references.prefixLength + prepared.prefixLength;
  result.syncTexData = await syncData(engine, outcome);
  return result;
}

async function discardEngine() {
  const state = await ready;
  if (state) state.engine = null;
}

let queue = Promise.resolve();
self.addEventListener('message', ({ data: { id, payload } }) => {
  queue = queue.then(async () => {
    const progress = (detail) => self.postMessage({ id, progress: detail });
    let value;
    try {
      value = await compileDocument(payload, progress);
    } catch (error) {
      if (!crashedEngine(error)) throw error;
      // A native trap leaves the instance permanently borrowed. Verified font and runtime caches are reusable.
      await discardEngine();
      try { value = await compileDocument({ ...payload, freshOutputs: true }, progress); }
      catch (retryError) {
        if (crashedEngine(retryError)) await discardEngine();
        throw retryError;
      }
    }
    self.postMessage({ id, value }, value.pdf ? [value.pdf.buffer] : []);
  }).catch((error) => self.postMessage({ id, error: {
    name: error.name, message: error.message,
    ...(typeof error.code === 'string' && error.code.startsWith('public-font-') && { issue: error.code }),
  } }));
});
