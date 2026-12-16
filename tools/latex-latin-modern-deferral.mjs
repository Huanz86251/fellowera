import { latinModernType1Pin } from '../src/latex/runtime-config.js';

class LatinModernRequired extends Error {
  constructor() {
    super('The native pass needs the Latin Modern Type 1 font bundle.');
  }
}

export function runWithLatinModernGuard(fs, vfs, invoke) {
  const originals = new Map(['lookupPath', 'open', 'read', 'write', 'mmap'].map(name => [name, fs[name]]));
  let needed = false;
  function inspect(node) {
    const marker = node?.contents;
    if (vfs.isDeferredMarker(marker) && marker.bundleName === latinModernType1Pin.name) needed = true;
  }
  for (const [name, original] of originals) {
    fs[name] = function (...args) {
      // The pinned MEMFS mmap reads the node directly, bypassing lazy stream reads.
      if (name === 'read' || name === 'write' || name === 'mmap') inspect(args[0]?.node);
      const value = Reflect.apply(original, this, args);
      if (name === 'open' || (name === 'lookupPath' && !args[1]?.parent)) inspect(value?.node);
      return value;
    };
  }

  let result, failure;
  let failed = false;
  try {
    result = invoke();
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    for (const [name, original] of originals) fs[name] = original;
  }
  if (needed || vfs.pendingDeferredFiles?.some(file => file.bundleName === latinModernType1Pin.name)) {
    throw new LatinModernRequired();
  }
  if (failed) throw failure;
  return result;
}

export function addLatinModernDeferral(source) {
  function patch(text, before, after) {
    if (text.split(before).length !== 2) {
      throw new Error('Recheck Latin Modern deferral against the pinned BusyTeX worker: ' + before.split('\n')[0]);
    }
    return text.replace(before, () => after);
  }

  source = patch(source, 'async function loadBundleInWorker(bundleName, bundlesUrl) {',
    'async function loadBundleInWorker(bundleName, bundlesUrl, cacheOnly = false) {');
  source = patch(source, '    try {\n        // The host can use IndexedDB when the worker cannot persist the verified font.',
    '    if (cacheOnly) return null;\n\n    try {\n        // The host can use IndexedDB when the worker cannot persist the verified font.');
  source = patch(source, 'node.contents = this._createDeferredMarker(bundleName, start, end);\n            node.usedBytes = end - start;',
    `node.contents = this._createDeferredMarker(bundleName, start, end);
            node.usedBytes = end - start;
            if (bundleName === latinModernType1Pin.name && path.endsWith('.pfb')) {
                this.fontFileLocations ||= new Map();
                this.fontFileLocations.set(fileName, path);
            }`);

  const start = source.indexOf('async function handleCompile(request) {');
  const end = source.indexOf('async function handleFormatGenerate(request) {');
  if (start < 0 || end <= start) throw new Error('Could not locate the pinned BusyTeX compile handler.');
  let compile = source.slice(start, end);
  const bundlePlan = '    // Load bundles from OPFS/network if names provided (worker-direct loading)';
  compile = patch(compile, bundlePlan,
    `    const latinModern = latinModernType1Pin.name;
    const canDeferLatinModern = engine === 'pdflatex' && options.enableLazyFS &&
        !options.diagnosticMode && !cachedFormat && bundleNames?.includes(latinModern);

` + bundlePlan);
  compile = patch(compile, '                const data = await loadBundleInWorker(name, effectiveUrl);',
    '                const data = await loadBundleInWorker(name, effectiveUrl, canDeferLatinModern && name === latinModern);');
  const deferred = '    const deferredBundles = new Set(effectiveDeferredBundles);';
  compile = patch(compile, deferred, deferred + '\n    if (canDeferLatinModern && !bundleDataMap.has(latinModern)) deferredBundles.add(latinModern);');
  compile = patch(compile, '            let result;\n\n            if (engine === \'pdflatex\') {\n                result = Module.callMainWithRedirects([',
    `            let result;

            const runPdfTeX = (args) => {
                const invoke = () => Module.callMainWithRedirects(args);
                return canDeferLatinModern && deferredBundles.has(latinModern)
                    ? runWithLatinModernGuard(FS, vfs, invoke)
                    : invoke();
            };
            if (engine === 'pdflatex') {
                result = runPdfTeX([`);
  compile = patch(compile, "rerunResult = Module.callMainWithRedirects([\n                                'pdflatex',",
    "rerunResult = runPdfTeX([\n                                'pdflatex',");
  compile = patch(compile, '                } catch (e) {\n                    compileSuccess = false;\n                    pdfData = null;',
    '                } catch (e) {\n                    if (e instanceof LatinModernRequired) throw e;\n                    compileSuccess = false;\n                    pdfData = null;');
  compile = patch(compile, `        } catch (e) {
            compileError = e.message;
            workerLog(`, `        } catch (e) {
            if (e instanceof LatinModernRequired) {
                // Discard everything from the interrupted typeset, including output from earlier passes of this job.
                compileSuccess = false;
                pdfData = syncTexData = bibtexLog = indexContext = null;
                texLog = compileError = '';
                lastExitCode = -1;
                rerunPass = 0;
                maxRerunPasses = predictedPasses - 1;
                workerLog(e.message);
                try {
                    const data = await loadBundleInWorker(latinModern, bundlesUrl || workerBundlesUrl);
                    bundleDataMap.set(latinModern, data);
                    deferredBundles.delete(latinModern);
                } catch (failure) {
                    compileError = failure.message;
                    break;
                }
                // The next iteration creates a fresh native module using the original accepted inputs.
                continue;
            }
            compileError = e.message;
            workerLog(`);
  return source.slice(0, start) + compile + source.slice(end) + '\n' +
    LatinModernRequired.toString() + '\n' + runWithLatinModernGuard.toString() + '\n';
}
