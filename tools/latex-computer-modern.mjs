import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { computerModernCommonPin, computerModernFullPin } from '../src/latex/runtime-config.js';
import { computerModernPin, fetchComputerModernBundle } from '../src/latex/runtimeBundleIntegrity.js';

const commonOutlines = new Set([
  'cmr5', 'cmr7', 'cmr9', 'cmr10', 'cmr12', 'cmr17',
  'cmbx5', 'cmbx7', 'cmbx9', 'cmbx10', 'cmbx12',
  'cmmi5', 'cmmi7', 'cmmi10', 'cmsy5', 'cmsy7', 'cmsy10', 'cmex10',
  'cmti10', 'cmti12', 'cmtt10', 'cmtt12', 'cmsl10', 'cmss10', 'cmss12',
  'msam10', 'msbm10', 'lasy10',
]);
const layoutSha256 = '20693a84bb752a41f72e98a0ab34100ffd70676cbd1e870dab2cb6e32e140879';
const compressedSha256 = '722ee45ee06862622d7cca1737941fda547461b95110777c0cfae0c64748df41';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function buildComputerModernTier(runtime) {
  const [archive, layout] = await Promise.all([
    readFile(path.join(runtime, computerModernFullPin.name + '.raw')),
    readFile(path.join(runtime, computerModernFullPin.name + '.meta.json')),
  ]);
  if (archive.byteLength !== computerModernFullPin.bytes || digest(archive) !== computerModernFullPin.sha256 ||
      digest(layout) !== layoutSha256) {
    throw new Error('The source Computer Modern bundle did not match the pinned version.');
  }
  const { files } = JSON.parse(layout);
  const selected = files.filter(({ name }) => name.endsWith('.tfm') ||
    (name.endsWith('.pfb') && commonOutlines.has(name.slice(0, -4))));
  const slices = [];
  const tierFiles = [];
  let end = 0;
  for (const file of selected) {
    const bytes = archive.subarray(file.start, file.end);
    slices.push(bytes);
    const start = end;
    end += bytes.byteLength;
    tierFiles.push({ path: file.path, name: file.name, start, end });
  }
  const data = Buffer.concat(slices);
  if (data.byteLength !== computerModernCommonPin.bytes || digest(data) !== computerModernCommonPin.sha256) {
    throw new Error('The generated common Computer Modern tier changed contents.');
  }
  const compressed = gzipSync(data, { level: 6 });
  if (digest(compressed) !== compressedSha256) {
    throw new Error('The immutable common Computer Modern archive changed bytes.');
  }
  return { archive: compressed, meta: { name: computerModernCommonPin.name, files: tierFiles, totalSize: end } };
}

export function addComputerModernTier(source, meta) {
  function patch(before, after) {
    if (source.split(before).length !== 2) {
      throw new Error('Recheck Computer Modern tier support against the pinned BusyTeX worker: ' + before.trim().split('\n')[0]);
    }
    source = source.replace(before, () => after);
  }

  patch("bundleName === latinModernType1Pin.name && path.endsWith('.pfb')",
    "(bundleName === latinModernType1Pin.name || bundleName === computerModernFullPin.name) && path.endsWith('.pfb')");
  patch("        if (data?.byteLength > 0 && (bundleName !== latinModernType1Pin.name || await matchesLatinModernType1(data))) {",
    `        const cmPin = computerModernPin(bundleName);
        if (data?.byteLength > 0 &&
            (bundleName !== latinModernType1Pin.name || await matchesLatinModernType1(data)) &&
            (!cmPin || await matchesLatinModernType1(data, cmPin))) {`);
  patch("    if (bundleName === latinModernType1Pin.name) {\n        const verified = await fetchLatinModernType1(url);",
    `    const cmPin = computerModernPin(bundleName);
    if (cmPin) {
        const verified = await fetchComputerModernBundle(url, cmPin);
        if (canUseWorkerOPFS) saveBundleToOPFS(bundleName, verified, bundlesUrl).catch(() => {});
        return verified;
    }
    if (bundleName === latinModernType1Pin.name) {
        const verified = await fetchLatinModernType1(url);`);
  patch("    if (result.success && (bundleName !== latinModernType1Pin.name || await matchesLatinModernType1(result.bundleData))) {",
    `    const cmPin = computerModernPin(bundleName);
    if (result.success &&
        (bundleName !== latinModernType1Pin.name || await matchesLatinModernType1(result.bundleData)) &&
        (!cmPin || await matchesLatinModernType1(result.bundleData, cmPin))) {`);
  patch('        if (bundleName !== latinModernType1Pin.name || canUseWorkerOPFS) {',
    '        if (canUseWorkerOPFS || (bundleName !== latinModernType1Pin.name && !computerModernPin(bundleName))) {');
  patch("        if (e.name === 'RuntimeBundleIntegrityError') throw e;",
    "        if (e.name === 'RuntimeBundleIntegrityError' || bundleName === computerModernCommonPin.name) throw e;");

  patch("    // Load bundles from OPFS/network if names provided (worker-direct loading)",
    `    const useCommonComputerModern = engine === 'pdflatex' && options.enableLazyFS &&
        !options.diagnosticMode && !cachedFormat && canUseWorkerOPFS;

    // Load bundles from OPFS/network if names provided (worker-direct loading)`);
  patch("                const data = await loadBundleInWorker(name, effectiveUrl, canDeferLatinModern && name === latinModern);",
    `                if (useCommonComputerModern && name === computerModernFullPin.name) {
                    const cached = await loadBundleInWorker(name, effectiveUrl, true);
                    if (cached) {
                        bundleDataMap.set(name, cached);
                        return;
                    }
                    try {
                        const common = await loadBundleInWorker(computerModernCommonPin.name, effectiveUrl);
                        bundleDataMap.set(computerModernCommonPin.name, common);
                        bundleMetaMap.set(computerModernCommonPin.name, computerModernMeta);
                        return;
                    } catch (error) {
                        workerLog('Common Computer Modern fonts unavailable: ' + error.message);
                    }
                }
                const data = await loadBundleInWorker(name, effectiveUrl, canDeferLatinModern && name === latinModern);`);
  const initialBundleFailure = [
    '            } catch (e) {',
    '                workerLog(`Failed to load ${name}: ${e.message}`);',
    '            }',
    '        }));',
    '        workerLog(`Loaded ${bundleDataMap.size}/${bundleNames.length} bundles`);',
    '    }',
    '    // Backward compat - bundles sent directly in message (legacy path)',
  ].join('\n');
  patch(initialBundleFailure, initialBundleFailure.replace('                workerLog',
    '                if (name === computerModernFullPin.name) throw e;\n                workerLog'));
  patch("    if (canDeferLatinModern && !bundleDataMap.has(latinModern)) deferredBundles.add(latinModern);",
    "    if (canDeferLatinModern && !bundleDataMap.has(latinModern)) deferredBundles.add(latinModern);\n" +
    "    if (bundleDataMap.has(computerModernCommonPin.name)) deferredBundles.add(computerModernFullPin.name);");
  patch(`                return canDeferLatinModern && deferredBundles.has(latinModern)
                    ? runWithLatinModernGuard(FS, vfs, invoke)
                    : invoke();`,
    `                const monitoredFonts = [];
                if (canDeferLatinModern && deferredBundles.has(latinModern)) monitoredFonts.push(latinModern);
                if (bundleDataMap.has(computerModernCommonPin.name)) monitoredFonts.push(computerModernFullPin.name);
                return monitoredFonts.length ? runWithLatinModernGuard(FS, vfs, invoke, monitoredFonts) : invoke();`);
  patch(`                    const data = await loadBundleInWorker(latinModern, bundlesUrl || workerBundlesUrl);
                    bundleDataMap.set(latinModern, data);
                    deferredBundles.delete(latinModern);`,
    `                    for (const name of e.bundles) {
                        const data = await loadBundleInWorker(name, bundlesUrl || workerBundlesUrl);
                        if (name === computerModernFullPin.name) {
                            bundleDataMap.delete(computerModernCommonPin.name);
                            bundleMetaMap.delete(computerModernCommonPin.name);
                        }
                        bundleDataMap.set(name, data);
                        deferredBundles.delete(name);
                    }`);

  patch(`  constructor() {
    super('The native pass needs the Latin Modern Type 1 font bundle.');
  }`,
    `  constructor(bundles) {
    super('Native font demand: ' + bundles.join(', '));
    this.bundles = bundles;
  }`);
  patch('function runWithLatinModernGuard(fs, vfs, invoke) {', 'function runWithLatinModernGuard(fs, vfs, invoke, names) {');
  patch('  let needed = false;', '  const needed = new Set();');
  patch('    if (vfs.isDeferredMarker(marker) && marker.bundleName === latinModernType1Pin.name) needed = true;',
    '    if (vfs.isDeferredMarker(marker) && names.includes(marker.bundleName)) needed.add(marker.bundleName);');
  patch(`  if (needed || vfs.pendingDeferredFiles?.some(file => file.bundleName === latinModernType1Pin.name)) {
    throw new LatinModernRequired();
  }`,
    `  for (const file of vfs.pendingDeferredFiles || []) {
    if (names.includes(file.bundleName)) needed.add(file.bundleName);
  }
  if (needed.size) throw new LatinModernRequired([...needed]);`);

  return source + '\nconst computerModernFullPin = ' + JSON.stringify(computerModernFullPin) + ';\n' +
    'const computerModernCommonPin = ' + JSON.stringify(computerModernCommonPin) + ';\n' +
    'const computerModernMeta = ' + JSON.stringify(meta) + ';\n' +
    computerModernPin.toString() + '\n' + fetchComputerModernBundle.toString() + '\n';
}
