import { CTANFetcher, SiglumCompiler } from '@siglum/engine';
import { validPackageName } from '@siglum/engine/texlive';
import { createWorkerClient } from '../data/client.js';
import { bibliographyAvailability, bibtexSourcesAvailable } from './bibliographyControl.js';
import { biberDraftKey, biberOutputHash } from './biberDraftOutput.js';
import { bibliographyResourceLocation } from './bibtexLink.js';
import { diagnostics, importedBibliographyIssue } from './diagnostics.js';
import { bibliographyFile, validateFiles } from './project.js';
import { supplyBusytexPaths } from './projectPaths.js';
import { materializePublicFont } from './publicFont.js';
import { biberRuntime, busytexDiagnosticMode, glyphtexAssets, glyphtexWasm, luaLatexBundles, runtimeRelease, runtimeTexLiveYear, runtimeWorker } from './runtime-config.js';
import { migrateTexBundles } from './compilerStorage.js';
import { loadRuntimeWasm } from './runtimeWasm.js';
import { busyTexTransfer, observeRuntimeTransfer } from './runtimeTransfer.js';
import { instrumentReferenceProject } from './compiledReferences.js';
import { compileCompanionReferences, externalReferenceRequests } from './companionReferences.js';
import { observeExternalReferences } from './externalReferenceProof.js';
import { fetchPinnedTexLiveArchive, siglumPackageRoot } from './texlive-archive-delivery.js';
import { pinnedTexLiveArchives } from './texlive-packages.js';
import { previousIndexes, regeneratedIndexesMatch } from './compiledOutput.js';
import { localLanguageFont } from './languageFonts.js';
import { prepareLanguageResources, prepareLanguageSources } from './texLanguageSupport.js';
import { textForPackagePrescan, withArchiveDependencies } from './texPackagePrescan.js';

// Upstream persists both missing packages and transient download failures.
class RetryablePackageFetcher extends CTANFetcher {
  constructor(options) {
    super(options);
    this.reportPackage = options.reportPackage;
  }

  readPackageResponse(response, name, signal) {
    return observeRuntimeTransfer(response, (transfer, downloadComplete) => {
      if (!signal?.aborted) this.reportPackage({ name, ...transfer, ...(downloadComplete && { downloadComplete }) });
    });
  }

  async loadPackageFromCache(name) {
    if (typeof name !== 'string' || !validPackageName(name)) return null;
    const cached = await super.loadPackageFromCache(name);
    return cached?.files?.size ? cached : null;
  }
}

class BundledPackageFetcher extends RetryablePackageFetcher {
  #canUseExternal;
  #unavailable;

  constructor(options, canUseExternal, unavailable) {
    super(options);
    this.#canUseExternal = canUseExternal;
    this.#unavailable = unavailable;
  }

  async fetchPackageResponse(url, signal) {
    const prefix = this.proxyUrl + '/api/texlive/';
    const name = url.startsWith(prefix) ? url.slice(prefix.length) : '';
    const external = this.#canUseExternal();
    const response = await fetchPinnedTexLiveArchive(this.proxyUrl, name, { external, signal,
      onProgress: transfer => this.reportPackage({ name, ...transfer }) });
    signal?.throwIfAborted();
    if (!response && external && Object.hasOwn(pinnedTexLiveArchives, name)) this.#unavailable(name);
    return response;
  }

  // This fetcher receives the selected release archive name from the caller.
  readPackageResponse(response) { return response; }
  async lookupPackageForFile() { return null; }
  async lookupTexLivePackageName(name) { return name; }
  async fetchCtanPackage() { return null; }
}

class LocalPackageFetcher extends RetryablePackageFetcher {
  #bundled;
  #mirror;
  #currentAttempt;
  #retryAfter = new Map();
  #indexes = new Map();
  #failedIndexes = new Set();

  constructor(options, localUrl, mirror, currentAttempt) {
    super(options);
    this.#mirror = mirror;
    this.#currentAttempt = currentAttempt;
    this.#bundled = new BundledPackageFetcher({ ...options, proxyUrl: localUrl }, () => this.#onlineMirror,
      name => this.#currentAttempt()?.unavailablePackages.add(name));
    this.#bundled.loadedPackages = this.loadedPackages;
    this.#bundled.mountedFiles = this.mountedFiles;
    this.#bundled.fileCache = this.fileCache;
  }

  clearFailedLookups() { this.#retryAfter.clear(); }

  get #onlineMirror() { return this.#mirror && globalThis.navigator?.onLine !== false; }

  loadFileToPackageIndex() { return this.#packageIndex('file-to-package'); }
  loadFontNameIndex() { return this.#packageIndex('font-name-to-package'); }

  resolveFontPackages(names) {
    // Use the site's individual OFL faces rather than fetching TeX Live's
    // combined Noto archive for one family.
    const external = names.filter(name => !localLanguageFont(name));
    return external.length ? super.resolveFontPackages(external) : { packages: [], unresolved: [] };
  }

  #packageIndex(name) {
    const attempt = this.#currentAttempt();
    attempt?.signal.throwIfAborted();
    if (this.#indexes.has(name)) return this.#indexes.get(name);
    if (!attempt) return Object.create(null);
    // Both the pre-scan and native recovery can look up many filenames in one compile.
    if (!attempt.packageIndexes.has(name)) attempt.packageIndexes.set(name, this.#readPackageIndex(name, attempt.signal));
    return attempt.packageIndexes.get(name);
  }

  async #readPackageIndex(name, signal) {
    const source = new AbortController();
    const transferSignal = AbortSignal.any([signal, source.signal]);
    const cache = this.#failedIndexes.has(name) && globalThis.navigator?.onLine !== false ? 'reload' : 'default';
    let idle;
    let value = 0;
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => source.abort(), 8_000);
    };
    resetIdle();
    const report = detail => this.reportPackage({ name, ...detail, catalogIndex: true, assetNames: [name + '.json'] });
    try {
      report({ value });
      const response = await fetch(this.bundlesUrl + '/' + name + '.json', { cache, signal: transferSignal });
      if (response.status !== 200 || response.headers.has('Content-Range')) {
        void response.body?.cancel().catch(() => {});
        throw new Error('The TeX package index is unavailable.');
      }
      const index = await observeRuntimeTransfer(response, (transfer) => {
        if (transferSignal.aborted) return;
        if (transfer.value > value) {
          value = transfer.value;
          resetIdle();
        }
        report(transfer);
      }).json();
      transferSignal.throwIfAborted();
      const entries = index && typeof index === 'object' && !Array.isArray(index) ? Object.values(index) : [];
      if (!entries.length || entries.some(name => typeof name !== 'string' || !validPackageName(name))) {
        throw new Error('The TeX package index is invalid.');
      }
      Object.setPrototypeOf(index, null);
      this.#indexes.set(name, index);
      this.#failedIndexes.delete(name);
      return index;
    } catch {
      signal.throwIfAborted();
      this.#failedIndexes.add(name);
      return Object.create(null);
    } finally {
      clearTimeout(idle);
      if (!signal.aborted) report({ value, downloadComplete: true });
    }
  }

  fetchPackage(name, options) {
    if (typeof name !== 'string' || !validPackageName(name)) return Promise.resolve(null);
    const attempt = this.#currentAttempt();
    const signal = options?.signal ?? attempt?.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!attempt) return Promise.resolve(null);
    const year = options?.tlYear;
    const tlYear = year === runtimeTexLiveYear && Object.hasOwn(pinnedTexLiveArchives, name) ? undefined : year;
    const key = name + ':' + (tlYear ?? '');
    // Pre-scan and worker recovery may request the same package in one attempt.
    if (!attempt.packages.has(key)) {
      attempt.packages.set(key, this.#recover(name, { tlYear, signal }, key, attempt.retryPackages));
    }
    return attempt.packages.get(key);
  }

  async #recover(name, options, key, retryPackages) {
    const { tlYear: year, signal } = options;
    if (year == null) {
      const cached = await this.loadPackageFromCache(name);
      signal.throwIfAborted();
      if (cached) {
        this.loadedPackages.add(name);
        return cached;
      }
    }
    const previousFailure = this.#retryAfter.get(key);
    if (!retryPackages && previousFailure?.until > Date.now()) {
      if (previousFailure.sources) this.#currentAttempt()?.unavailablePackages.add(name);
      return null;
    }
    const bundled = (year == null || year === runtimeTexLiveYear) && Object.hasOwn(pinnedTexLiveArchives, name);
    if (!bundled && !this.#onlineMirror) return null;
    const result = await (bundled ? this.#bundled.fetchPackage(name, options) : super.fetchPackage(name, options));
    signal.throwIfAborted();
    this.#retryAfter.delete(key);
    if (!result) {
      // Back off briefly for automatic recompiles. A manual compile or new
      // mirror setting retries immediately. No failed lookup survives a reload.
      if (this.#retryAfter.size >= 128) this.#retryAfter.delete(this.#retryAfter.keys().next().value);
      this.#retryAfter.set(key, { until: Date.now() + 60_000,
        sources: this.#currentAttempt()?.unavailablePackages.has(name) });
    }
    return result;
  }
}

class LocalSiglumCompiler extends SiglumCompiler {
  #closed = false;
  #runtimeLoad = new AbortController();

  constructor(options, root, mirror, currentAttempt, reportPackage) {
    super(options);
    this.ctanFetcher = new LocalPackageFetcher({
      proxyUrl: this.ctanProxyUrl, bundlesUrl: root + 'bundles', xzwasmUrl: this.xzwasmUrl,
      onLog: (message) => this._log(message), reportPackage,
    }, root.slice(0, -1), mirror, currentAttempt);
  }

  async _doInit() {
    this.runtimeSignal.throwIfAborted();
    this._log('Initializing Siglum compiler...');
    await Promise.all([this._loadManifests(), this._loadWasm()]);
    this.bundleManager.packageDeps = withArchiveDependencies(this.bundleManager.packageDeps);
    this.runtimeSignal.throwIfAborted();
    // The worker loads the bundles for the selected engine through its own cache.
    await this._initWorker();
    this.runtimeSignal.throwIfAborted();
    this._log('Compiler initialized');
  }

  async _doInitWorker() {
    // The pinned engine replaces the globally active worker at this point.
    // A closed instance can arrive here after an in-flight WASM load.
    if (this.#closed) throw new DOMException('The local compiler was closed.', 'AbortError');
    return super._doInitWorker();
  }

  async _loadWasm() {
    this.wasmModule = await loadRuntimeWasm(this.wasmUrl, this.runtimeSignal, (transfer, complete) => {
      if (complete) this.onProgress('init', '');
      else this.onProgress('runtime-download', busyTexTransfer(transfer));
    }, () => this.onProgress('runtime-download', busyTexTransfer()));
  }

  get runtimeSignal() { return this.#runtimeLoad.signal; }

  unload() {
    this.#closed = true;
    this.#runtimeLoad.abort();
    super.unload();
  }

  async generateFormat(source, options) {
    // LuaLaTeX uses the pinned format. The supplied format builder targets pdfTeX.
    if (options?.engine === 'lualatex') return null;
    return super.generateFormat(source, options);
  }
}

// BusyTeX can generate lists without requesting a rerun. Compare the actual
// list files, including ones produced by an included file or a custom class.
// A second pass can shift the start of a chapter and change its page number.
const listFiles = ['.toc', '.lof', '.lot', '.out', '.nav', '.snm'];
function listsChanged(previous, current) {
  return listFiles.some(name => (current?.[name] ?? '') !== (previous?.[name] ?? ''));
}

export function createCompiler(progress, packages) {
  const root = new URL('./runtime/releases/' + runtimeRelease + '/', document.baseURI).href;
  const unicodeRoot = new URL('../' + glyphtexAssets, document.baseURI).href;
  const unicodeWasm = new URL('../' + glyphtexWasm, document.baseURI).href;
  const publicAssetRoot = new URL('../', document.baseURI).href;
  let biberControl = null;
  let bibliographyContext = null;
  let referenceContext = null;
  let indexContext = null;
  let indexFailure = null;
  let biberWorker;
  let companionMain;
  let compileAttempt;
  let runtimeReady = false;
  function report(stage, detail, activity) {
    if (companionMain && (stage === 'init' || stage === 'compiling')) progress('companion', companionMain, activity ?? stage);
    else progress(stage, detail, activity);
  }

  const maxRetries = 32;
  const runner = new LocalSiglumCompiler({
    workerUrl: root + runtimeWorker,
    wasmUrl: root + 'wasm/busytex.wasm',
    bundlesUrl: root.slice(0, -1),
    ctanProxyUrl: packages ? siglumPackageRoot : root.slice(0, -1),
    xzwasmUrl: root + 'xzwasm.js',
    enableCtan: true,
    enableDocCache: false,
    // Packages such as qrcode load xcolor transitively. TeX checks color.cfg
    // with an optional input, so missing-file recovery never sees that request.
    eagerBundles: { pdflatex: ['graphics'], lualatex: [...luaLatexBundles, 'graphics'] },
    // Publisher classes may uncover a dependency chain one file at a time.
    // Keep a bounded retry count in addition to the workbench compile deadline.
    maxRetries,
    onProgress: (stage, detail) => {
      if (compileAttempt?.diagnostics && ['biber-control', 'bibliography-context', 'reference-context',
        'index-context', 'index-failure'].includes(stage)) return;
      if (stage === 'biber-control') biberControl = detail;
      else if (stage === 'bibliography-context') bibliographyContext = detail;
      else if (stage === 'reference-context') referenceContext = detail;
      else if (stage === 'index-context') indexContext = detail;
      else if (stage === 'index-failure') indexFailure = detail;
      else report(stage, detail);
    },
    onLog: (detail) => {
      // Worker bundles include fonts fetched mid-pass. Unlike CTAN archives,
      // the worker reports their names but no byte counts.
      const bundle = /^  Fetching: ([\w.-]+)$/u.exec(detail)?.[1];
      if (bundle) report('packages', bundle);
      else if (/\[(?:TEXLIVE|CTAN)\] Fetching /.test(detail)) report('packages', detail.replace(/^.*?Fetching /, '').split(' from ')[0]);
    },
  }, root, packages, () => compileAttempt, (detail) => report('packages', detail));
  const loadBundle = runner.bundleManager.loadBundle.bind(runner.bundleManager);
  runner.bundleManager.loadBundle = (name) => {
    if (name !== 'cm-super' || !compileAttempt) return loadBundle(name, runner.runtimeSignal);
    // The deferred-file and deferred-bundle recovery can ask for the same archive in one compile.
    return compileAttempt.cmSuper ??= loadBundle(name, runner.runtimeSignal);
  };
  let unicode, companionUnicode;
  const openUnicode = () => createWorkerClient(
    new Worker(new URL('./tectonic.worker.js', import.meta.url), { type: 'module' }), 'The XeLaTeX worker stopped. Try compiling again.');

  async function typeset(source, options) {
    const packageSignal = compileAttempt?.signal;
    let working;
    for (let pass = 0; ; pass++) {
      packageSignal?.throwIfAborted();
      biberControl = null;
      bibliographyContext = null;
      referenceContext = null;
      indexContext = null;
      indexFailure = null;
      const result = await runner.compile(source, { ...options, packageSignal,
        ...(working && { additionalFiles: working.files, freshAuxiliary: true }) });
      packageSignal?.throwIfAborted();
      if (!result.success && pass < maxRetries) {
        // Keep temporary mounts out of the draft and any subsequent bibliography probe.
        working ??= { files: { ...options.additionalFiles }, originalPaths: Object.keys(options.additionalFiles) };
        if (supplyBusytexPaths(working, options.mainFile, result)) continue;
      }
      if (options.diagnosticMode) return result;
      return { ...result, biberControl, bibliographyContext, referencesAux: referenceContext, indexContext, indexFailure };
    }
  }

  async function checkImportedBibliography(output, project, source, options, path, signal) {
    const issue = importedBibliographyIssue(output, path);
    if (!issue) return null;
    let control = output.bibliographyContext?.control;
    if (!control) {
      signal?.throwIfAborted();
      const remaining = { ...options.additionalFiles };
      delete remaining[path];
      try {
        // An incompatible input can stop TeX before it writes a complete control file.
        const probe = await typeset(source, { ...options, additionalFiles: remaining });
        if (probe.success && probe.bibliographyContext?.generated) return { ...issue, canRebuild: true };
        control = probe.biberControl || probe.bibliographyContext?.control;
      } catch { signal?.throwIfAborted(); }
    }
    return { ...issue, ...bibliographyAvailability(control, project) };
  }

  async function prepareBusytex(signal) {
    if (!runtimeReady) {
      progress('runtime-preparing', '');
      await migrateTexBundles();
      signal?.throwIfAborted();
    }
    await runner.init();
    signal?.throwIfAborted();
    if (!runtimeReady) {
      runtimeReady = true;
      progress('runtime-ready', '');
    }
  }

  async function runBiber(input) {
    const worker = createWorkerClient(new Worker(new URL('./biber.worker.js', import.meta.url), { type: 'module' }),
      'The Biber worker stopped. Try compiling again.');
    biberWorker = worker;
    try {
      return await worker.call('compile', input, ({ stage, detail }) => report(stage, detail));
    } finally {
      if (biberWorker === worker) {
        worker.close();
        biberWorker = null;
      }
    }
  }

  function materializeFonts(project, signal) {
    return materializePublicFont(project, { root: publicAssetRoot, signal, onProgress: detail => report('font-assets', detail) });
  }

  async function compileDocument(project, signal, auxiliary, companion) {
    if (project.engine === 'xelatex') {
      const worker = companion ? (companionUnicode ??= openUnicode()) : (unicode ??= openUnicode());
      const outcome = await worker.call('compile', { base: unicodeRoot, wasm: unicodeWasm, indexWorker: root + runtimeWorker,
        publicAssetRoot, project, auxiliary, freshOutputs: companion || compileAttempt?.freshAuxiliary, retryPackages: compileAttempt?.retryPackages },
      ({ stage, detail }) => report(stage, detail, stage === 'compiling' ? 'execution' : undefined));
      return observeExternalReferences(outcome, outcome.referenceEpoch, project.main);
    }
    project = await materializeFonts(project, signal);
    const prepared = instrumentReferenceProject(project);
    await prepareBusytex(signal);
    const { probeBundles, excludedProbeFiles } = await prepareLanguageResources(project, prepared, runner, publicAssetRoot, signal);
    const { [project.main]: source, ...additionalFiles } = { ...prepared.files, ...auxiliary };
    const bibliography = bibliographyFile(project.main);
    if (project.regenerateBibliography) delete additionalFiles[bibliography];
    const engine = project.engine === 'lualatex' ? 'lualatex' : 'pdflatex';
    const packageScanFiles = await textForPackagePrescan(project);
    signal.throwIfAborted();
    const options = { engine, mainFile: project.main, additionalFiles, packageScanSource: project.files[project.main],
      // Scope the auxiliary files to this compile. Two unrelated drafts can
      // share the same main filename and preamble.
      packageScanFiles, probeBundles, excludedProbeFiles, useCache: false, rebuildAuxCache: new Map() };
    const suppliedControl = Object.hasOwn(additionalFiles, project.main.replace(/\.tex$/i, '.bcf'));
    const draftCache = !companion && !Object.keys(auxiliary).length && !suppliedControl &&
      !Object.hasOwn(additionalFiles, bibliography) ? compileAttempt?.biberDraft : null;
    const biberInput = control => ({
      base: new URL(biberRuntime + '/', root).href, control, main: project.main,
      files: Object.fromEntries(Object.entries(additionalFiles).filter(([name]) => /\.bib$/i.test(name))),
    });
    let biberLog;
    let generated;
    let biberDraftOutput;
    let output;
    // Only a BBL from this tab's last successful build of this draft may start a warm pass.
    // Recheck the *new* control file and all referenced sources before accepting its PDF.
    const warm = draftCache?.previous;
    if (warm && draftCache.isCurrent()) {
      const indexes = previousIndexes(draftCache.indexes, additionalFiles);
      const warmOptions = { ...options, additionalFiles: { ...additionalFiles, ...indexes, [bibliography]: warm.bibliography } };
      const attempt = await typeset(source, warmOptions);
      const control = attempt.success && attempt.bibliographyContext?.control;
      const key = control && await biberDraftKey(biberInput(control)).catch(() => null);
      signal.throwIfAborted();
      if (key && key === warm.key && draftCache.isCurrent() && regeneratedIndexesMatch(indexes, attempt.indexContext?.files)) {
        output = attempt;
        generated = warm.bibliography;
        biberLog = warm.log;
        biberDraftOutput = warm;
        options.additionalFiles = warmOptions.additionalFiles;
      } else {
        // A removed citation or changed style must not inherit stale auxiliary data.
        options.rebuildAuxCache = new Map();
      }
    }
    output ??= await typeset(source, options);
    if (!output.success) {
      const errors = diagnostics(output, project).filter(({ severity }) => severity === 'error');
      // A generic TeX input or a class-selected font may be absent without
      // emitting the missing LaTeX package message. Recover only known pins.
      let dependency = errors.some(({ message }) => /^I can't find file [`'‘]simplekv\.tex['’]\.?$/u.test(message)) ? 'simplekv' : undefined;
      if (!dependency && engine === 'lualatex') {
        const missingFont = errors
          .map(({ message }) => /fontspec Error:\s+The font "([^"\r\n]{1,128})" cannot be found/i.exec(message)?.[1])
          .find(Boolean);
        dependency = missingFont && await runner.ctanFetcher.lookupPackageForFontName(missingFont);
      }
      if (dependency && Object.hasOwn(pinnedTexLiveArchives, dependency) && !runner.ctanFetcher.loadedPackages.has(dependency) &&
          await runner.ctanFetcher.fetchPackage(dependency)) {
        signal?.throwIfAborted();
        output = await typeset(source, { ...options, freshAuxiliary: true });
      }
      if (!output.success && compileAttempt?.unavailablePackages.size) {
        const unavailable = compileAttempt.unavailablePackages;
        const missing = errors.map(({ message }) => /^(?:LaTeX Error:\s*)?File [`'“‘]([a-z0-9._+-]+)\.(?:sty|cls)['’”]\s+not found\b/i.exec(message)?.[1]);
        const name = [dependency, ...missing].find(candidate => unavailable.has(candidate));
        if (name) throw Object.assign(new Error('TeX package servers are temporarily unavailable. Previously downloaded packages remain available offline. Try Compile again.',
          { cause: new Error(output.log || '') }), { compileFailure: { code: 'package-sources-unavailable', stage: 'packages', name } });
      }
    }
    if (output.biberControl && !output.success) {
      signal?.throwIfAborted();
      const input = biberInput(output.biberControl);
      const key = draftCache && await biberDraftKey(input).catch(() => null);
      const cached = draftCache?.output;
      const cachedHash = key && cached?.key === key && await biberOutputHash(cached).catch(() => null);
      signal?.throwIfAborted();
      if (cachedHash && cachedHash === cached.hash && draftCache.isCurrent()) {
        options.additionalFiles = { ...additionalFiles, [bibliography]: cached.bibliography };
        output = await typeset(source, options);
        if (output.success) {
          biberDraftOutput = cached;
          generated = cached.bibliography;
          biberLog = cached.log;
        }
      }
      if (!generated) {
        signal?.throwIfAborted();
        const result = await runBiber(input);
        biberLog = result.log;
        if (result.bibliography === null) {
          const error = 'Biber: ' + result.error;
          const location = result.externalBibliographySource && bibliographyResourceLocation(project, result.externalBibliographySource);
          return { success: false, error, log: biberLog, bibliographyLog: biberLog,
            ...(location && { diagnostics: [{ severity: 'error', message: error, file: location.path, line: location.line }] }) };
        }
        generated = result.bibliography;
        const hash = key && await biberOutputHash(result).catch(() => null);
        if (hash) biberDraftOutput = { key, hash, bibliography: generated, log: biberLog };
        options.additionalFiles = { ...additionalFiles, [bibliography]: generated };
        signal?.throwIfAborted();
        output = await typeset(source, options);
      }
    }
    let previous;
    for (let pass = 1; pass < 4 && output.success; ++pass) {
      if (externalReferenceRequests(output.log, project.main).some(({ missing }) => missing)) break;
      const current = options.rebuildAuxCache.values().next().value?.files;
      const requested = /Rerun to get (?:cross-references right|citations correct|outlines right)|There were undefined references|has changed\.\s*(?:\(rerunfilecheck\)\s*)?Rerun/iu.test(output.log || '');
      if (!listsChanged(previous, current) && !(requested && pass < 3)) break;
      previous = current;
      signal?.throwIfAborted();
      output = await typeset(source, options);
    }
    output.bibliographyLog = biberLog || output.bibliographyContext?.bibtexLog;
    if (output.success && biberDraftOutput && !externalReferenceRequests(output.log, project.main).length) {
      output.biberDraftOutput = biberDraftOutput;
      output.reusedBiberOutput = biberDraftOutput === warm || biberDraftOutput === draftCache?.output;
    }
    const supplementalLogs = [biberLog, output.indexContext?.log].filter(Boolean);
    if (supplementalLogs.length) output.log = [output.log || '', ...supplementalLogs].join('\n\n');
    output.generatedBibliography = generated || output.bibliographyContext?.generated;
    output.bibliographyCanRebuild = Boolean(generated) ||
      bibliographyAvailability(output.bibliographyContext?.control, project).canRebuild ||
      bibtexSourcesAvailable(output.bibliographyContext?.bibtexLog, project);
    if (!output.generatedBibliography && Object.hasOwn(additionalFiles, bibliography)) {
      output.bibliographyRecovery = await checkImportedBibliography(output, project, source, options, bibliography, signal);
    }
    return observeExternalReferences({ ...output, referencesAux: output.referencesAux && { ...output.referencesAux, epoch: prepared.epoch },
      referenceCommand: prepared.record, sourcePrefixLength: prepared.prefixLength }, prepared.epoch, project.main);
  }

  function startAttempt(signal, options) {
    signal?.throwIfAborted();
    runner.runtimeSignal.throwIfAborted();
    compileAttempt?.controller.abort();
    const controller = new AbortController();
    const attempt = { ...options, packages: new Map(), packageIndexes: new Map(), unavailablePackages: new Set(), controller,
      signal: AbortSignal.any([controller.signal, runner.runtimeSignal, ...(signal ? [signal] : [])]) };
    compileAttempt = attempt;
    return attempt;
  }

  return {
    async compile(project, signal, { retryPackages = false, freshAuxiliary = false, bibliographyCache } = {}) {
      if (compileAttempt?.diagnostics) throw new Error('A diagnostic pass is running.');
      validateFiles(project.files);
      if (typeof project.files[project.main] !== 'string') throw new Error('Choose a main .tex document.');
      const attempt = startAttempt(signal, { retryPackages, freshAuxiliary });
      if (freshAuxiliary) runner.ctanFetcher.clearFailedLookups();
      if (bibliographyCache) {
        const draft = attempt.biberDraft = { output: null, isCurrent: bibliographyCache.isCurrent,
          previous: !freshAuxiliary && bibliographyCache.previous, indexes: bibliographyCache.indexes };
        // Let the native TeX pass run while browser storage opens. A late read cannot hold up Biber.
        if (!freshAuxiliary) void bibliographyCache.read().then((output) => { draft.output = output; }).catch(() => {});
      }
      try {
        return await compileCompanionReferences(project, async (document, auxiliary, companion) => {
          companionMain = companion ? document.main : null;
          if (companionMain) progress('companion', companionMain);
          try { return await compileDocument(document, attempt.signal, auxiliary, companion); }
          finally { if (compileAttempt === attempt) companionMain = null; }
        }, attempt.signal);
      } finally {
        if (compileAttempt === attempt) compileAttempt = null;
      }
    },
    async collectDiagnostics(project, signal) {
      signal?.throwIfAborted();
      if (compileAttempt) throw new Error('A compile is running.');
      if (runner.diagnosticMode !== busytexDiagnosticMode) throw new Error('This compiler does not support the requested diagnostic pass.');
      const { engine, main } = project;
      if (engine !== 'pdflatex' && engine !== 'lualatex') throw new Error('This engine does not support collecting source errors.');
      validateFiles(project.files);
      if (typeof project.files[main] !== 'string') throw new Error('Choose a main .tex document.');
      const attempt = startAttempt(signal, { diagnostics: true, retryPackages: false });
      try {
        const input = await materializeFonts(project, attempt.signal);
        const prepared = { files: { ...input.files }, prefixLength: 0 };
        await prepareLanguageSources(input, prepared, publicAssetRoot, attempt.signal);
        const { [main]: source, ...additionalFiles } = prepared.files;
        if (project.regenerateBibliography) delete additionalFiles[bibliographyFile(main)];
        await prepareBusytex(attempt.signal);
        return await typeset(source, { engine, mainFile: main, additionalFiles, useCache: false,
          diagnosticMode: busytexDiagnosticMode });
      } finally {
        if (compileAttempt === attempt) compileAttempt = null;
      }
    },
    close() {
      compileAttempt = null;
      runner.unload();
      unicode?.close();
      unicode = null;
      companionUnicode?.close();
      companionUnicode = null;
      biberWorker?.close();
      biberWorker = null;
    },
  };
}
