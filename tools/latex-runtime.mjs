import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { biberDataPin, biberRuntime, biberStaticLoader, legacyBiberGzipPin, busytexDiagnosticLogBytes, busytexDiagnosticMode, busyTexWasmPin, computerModernCommonPin, latinModernType1Pin, legacyRuntimeWorker, runtimeRelease, runtimeTexLiveYear, runtimeWorker, runtimeWorkers }
  from '../src/latex/runtime-config.js';
import { biberVendorLoaderSha256, encodeBiberDataFrames } from './latex-biber-data-frames.mjs';
import { busytexDiagnosticLogWorkerSource } from './busytex-diagnostic-log.mjs';
import { addLatinModernDeferral } from './latex-latin-modern-deferral.mjs';
import { addComputerModernTier, buildComputerModernTier } from './latex-computer-modern.mjs';
import { generatedBibtexInputs } from './generated-bibtex-inputs.mjs';
import { preparePublicFonts } from './latex-public-fonts.mjs';
import { fetchLatinModernType1, matchesLatinModernType1 } from '../src/latex/runtimeBundleIntegrity.js';
import { maxTexLiveArchiveBytes, siglumPackageRoot } from '../src/latex/texlive-archive-delivery.js';
import { pinnedTexLiveArchives as extraPackages } from '../src/latex/texlive-packages.js';

const root = fileURLToPath(new URL('../', import.meta.url));
export const runtimeDir = path.join(root, '.local/latex-runtime');
export const release = runtimeRelease;
const version = '0.2.2';
const archiveSha = '7d09309610344e7b89570aa22192505b4064bc3bc629e5a9c3a7952d919224b6';
const manifestSha = 'ad16c58e79097e14a148a913adadca9797f6228b7468426ad18b032193f79198';
const cmSuperBundle = 'cm-super';
const cmSuperBuildInput = cmSuperBundle + '.raw';
const texLiveMirrorArchives = [
  'https://tug.ctan.org/systems/texlive/tlnet/archive/',
  'https://mirrors.mit.edu/CTAN/systems/texlive/tlnet/archive/',
  'https://ftp.fau.de/ctan/systems/texlive/tlnet/archive/',
];
// A full 25 MiB archive takes about 210 seconds at 1 Mbps, even with steady progress.
const texLiveCurl = ['-q', '--fail', '--silent', '--show-error', '--proto', '=https',
  '--connect-timeout', '8', '--speed-time', '8', '--speed-limit', '1', '--max-time', '240',
  '--max-filesize', String(maxTexLiveArchiveBytes)];
const publishedCompilerDigests = new Map([
  ['strata-compiler-v26.js', '5c0459a9e42664c8aa2fd01697885a1564c7762d15ed1763f6793f0b2d3e408b'],
  ['strata-compiler-v25.js', '870708c5998d73188d35a7b4c0b2205a2dcfab7756a6bc911d833dc0ae79873b'],
  ['strata-compiler-v24.js', 'b4def61e53813055b47588fad54e720e69062b1b2324f2e59206dd38d993e28d'],
  [legacyRuntimeWorker, '17a4f1a9597f65493b497901203dfb1e6070349c3bf8dd34c3930e31cc486a23'],
  ['strata-compiler-v19.js', 'f66ed7cf5b631fe12c726a41ba28d07b91462d8e0bceed826bf0a56381567480'],
  ['strata-compiler-v23.js', '8dc6fe90c633f70f7bbf6f4872303cc38eb85dd127cc886b5f5f7e169d520691'],
]);

const biberSource = 'https://github.com/TeXlyre/texlyre-busytex-build';
const biberCommit = '46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86';
const biberRelease = 'build_biber_wasm_' + biberCommit + '_31801675700_21';
const biberDownloads = {
  'biber.js': biberVendorLoaderSha256,
  'biber.wasm': '6c2ddccf3b95e06b419d4aee5f88ef10ddec658ce760fabb34d7145371ff18c5',
  'biber.data': biberDataPin.sha256,
  LICENSE: '8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef',
  NOTICE: '984c51c84d462e27d93386f65a07c4e7177f18a1b2f9c8d8c4b2f343e89f0c56',
};

export const biberModule = biberRuntime + '/biber.js';
export const biberStaticModule = biberRuntime + '/' + biberStaticLoader;
export const biberDataSidecar = biberRuntime + '/' + biberDataPin.file;
export const legacyBiberDataSidecar = biberRuntime + '/' + legacyBiberGzipPin.file;
export const computerModernTierFile = computerModernCommonPin.name + '.data.gz';
let computerModernTier;

export function preparedComputerModernTier() {
  return computerModernTier ??= buildComputerModernTier(runtimeDir).catch(error => {
    computerModernTier = undefined;
    throw error;
  });
}

async function fingerprint(file) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

async function verified(file, sha) {
  try { return await fingerprint(file) === sha; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function command(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(bin + ' exited with status ' + code)));
  });
}

async function download(url, target, hash, args = ['-fL', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '20', '--max-time', '240']) {
  if (await verified(target, hash)) return;
  const partial = target + '.partial';
  await mkdir(path.dirname(target), { recursive: true });
  await command('curl', [...args, url, '--output', partial]);
  if (!await verified(partial, hash)) throw new Error('Downloaded asset hash differs: ' + target);
  await rename(partial, target);
}

export async function prepareTexLiveArchive(name, target, batch) {
  if (!Object.hasOwn(extraPackages, name)) throw new Error('No release pin for the TeX Live archive: ' + name);
  const sha = extraPackages[name];
  if (await verified(target, sha)) return;
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(path.join(directory, '.texlive-'));
  const candidate = path.join(staging, name);
  const sources = [siglumPackageRoot + '/api/texlive/' + name + '?tlYear=' + runtimeTexLiveYear,
    ...texLiveMirrorArchives.map(base => base + name + '.tar.xz')];
  // Within one preparation, start at the last source that delivered the exact archive.
  const preferred = batch && sources.findIndex(url => new URL(url).origin === batch.lastArchiveOrigin);
  if (preferred > 0) sources.unshift(...sources.splice(preferred, 1));
  const failures = [];
  try {
    for (const url of sources) {
      try { await download(url, candidate, sha, texLiveCurl); }
      catch (error) { failures.push(new Error(new URL(url).hostname, { cause: error })); continue; }
      await rename(candidate, target);
      if (batch) batch.lastArchiveOrigin = new URL(url).origin;
      return;
    }
    throw new AggregateError(failures, 'Pinned TeX Live archive unavailable: ' + name);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function preparedRuntimeFiles() {
  const manifest = path.join(runtimeDir, 'runtime.json');
  if (!await verified(manifest, manifestSha)) return null;
  const { files } = JSON.parse(await readFile(manifest, 'utf8'));
  const wasm = files[busyTexWasmPin.path];
  if (wasm?.size !== busyTexWasmPin.bytes || wasm.sha256 !== busyTexWasmPin.sha256) {
    throw new Error('The browser BusyTeX WASM pin differs from the runtime manifest.');
  }
  return { ...files, 'runtime.json': { sha256: manifestSha },
    ...Object.fromEntries(Object.entries(biberDownloads).map(([name, sha256]) => [biberRuntime + '/' + name, { sha256 }])),
    ...Object.fromEntries(Object.entries(extraPackages).map(([name, sha256]) => ['api/texlive/' + name, { sha256 }])),
  };
}

export async function runtimeFiles() {
  const files = await preparedRuntimeFiles();
  if (files) delete files[cmSuperBuildInput];
  return files;
}

async function prepare() {
  await mkdir(runtimeDir, { recursive: true });
  const asset = 'siglum-runtime-v' + version + '.tar.gz';
  if (!await preparedRuntimeFiles()) {
    const archive = path.join(runtimeDir, asset);
    await download('https://github.com/SiglumProject/siglum/releases/download/v' + version + '/' + asset, archive, archiveSha);
    await command('tar', ['-xzf', archive, '-C', runtimeDir]);
  }
  const resources = await preparedRuntimeFiles();
  if (!resources) throw new Error('Siglum runtime manifest did not match the pinned version.');
  const archiveBatch = {};
  for (const [file, { sha256 }] of Object.entries(resources)) {
    if (file.startsWith('api/texlive/')) await prepareTexLiveArchive(path.posix.basename(file), path.join(runtimeDir, file), archiveBatch);
    else if (file.startsWith(biberRuntime + '/')) {
      const name = path.posix.basename(file);
      const url = name.startsWith('biber.')
        ? biberSource + '/releases/download/' + biberRelease + '/' + name
        : 'https://raw.githubusercontent.com/TeXlyre/texlyre-busytex-build/' + biberCommit + '/' + name;
      await download(url, path.join(runtimeDir, file), sha256);
    } else if (!await verified(path.join(runtimeDir, file), sha256)) throw new Error('Runtime asset is missing or damaged: ' + file);
  }
  process.stdout.write('Prepared Siglum ' + version + ' runtime and ' + Object.keys(extraPackages).length + ' TeX packages, and Biber 2.22.\n');
  await preparePublicFonts(root, runtimeDir, download);
  process.stdout.write('Prepared the versioned LaTeX template fonts.\n');
}

async function ecFontOutlines(files, fontIndex) {
  const [manifest, data] = await Promise.all([cmSuperBundle + '.meta.json', cmSuperBuildInput].map(async (name) => {
    const bytes = await readFile(path.join(runtimeDir, name));
    if (createHash('sha256').update(bytes).digest('hex') !== files[name]?.sha256) {
      throw new Error('The pinned CM-Super bundle did not match its manifest: ' + name);
    }
    return bytes;
  }));
  const outlines = new Map();
  for (const { name, start, end } of JSON.parse(manifest).files) {
    if (name !== 'cm-super-t1.map' && name !== 'cm-super-ts1.map') continue;
    const map = data.toString('utf8', start, end);
    for (const [, metric, outline] of map.matchAll(/^([a-z0-9-]+)[ \t]+[^\r\n]*<([a-z0-9-]+\.pfb)[ \t]*\r?$/gm)) {
      if (fontIndex[metric] === 'ec') outlines.set(metric, outline);
    }
  }
  if (!outlines.size) throw new Error('The pinned CM-Super bundle did not contain the EC and TC font maps.');
  return Object.fromEntries(outlines);
}

function diagnosticWorkerSource(source, name) {
  const projection = name !== legacyRuntimeWorker;
  const protocol = JSON.stringify(busytexDiagnosticMode);
  const logReader = `
function diagnosticLog(FS, path, result) {
    const limit = ${busytexDiagnosticLogBytes};
    try {
        const size = FS.stat(path).size;
        const bytes = new Uint8Array(Math.min(size, limit));
        const stream = FS.open(path, 'r');
        let read;
        try { read = FS.read(stream, bytes, 0, bytes.length, 0); }
        finally { FS.close(stream); }
        const logTruncated = read < size;
        return { log: new TextDecoder().decode(bytes.subarray(0, read), { stream: logTruncated }), logTruncated };
    } catch {
        const stdout = result.stdout || '', stderr = result.stderr || '';
        const log = stdout.slice(0, limit) + (stderr ? '\\n' + stderr.slice(0, limit) : '');
        return { log: log.slice(0, limit), logTruncated: stdout.length + (stderr ? 1 + stderr.length : 0) > limit };
    }
}
`;
  let reader = projection ? busytexDiagnosticLogWorkerSource : logReader;
  if (name === 'strata-compiler-v19.js') {
    // Restore the formatting in the published v19 before checking its full digest.
    reader = reader.replace('    }\n    pending =', '    };\n    pending =')
      .replace('  }\n\n  if (position !== size)', '  };\n\n  if (position !== size)')
      .replace('      }\n      return output;', '      };\n      return output;');
  }
  // Partial previews were introduced in v26. Earlier worker URLs are immutable.
  const partialPreview = name === 'strata-compiler-v27.js' || name === 'strata-compiler-v26.js';
  const readDiagnostic = projection ? "readBusytexDiagnosticLog(FS, docBase + '.log', result, engine)"
    : "diagnosticLog(FS, docBase + '.log', result)";
  const changes = [
    ['async function handleCompile(request) {', reader + 'async function handleCompile(request) {'],
    ['    // The compiler validates project paths. Keep the directory so TeX can resolve ../ inputs.',
      `    const diagnosticMode = options?.diagnosticMode;
    if (diagnosticMode !== undefined && (diagnosticMode !== ${protocol} || (engine !== 'pdflatex' && engine !== 'lualatex'))) {
        throw new Error('This compiler does not support the requested diagnostic pass.');
    }

    // The compiler validates project paths. Keep the directory so TeX can resolve ../ inputs.`],
    ['const maxRetries = options.maxRetries ?? 15;', 'const maxRetries = diagnosticMode ? 1 : options.maxRetries ?? 15;'],
    ['function runLuaLatex(Module, sourcePath) {', 'function runLuaLatex(Module, sourcePath, diagnosticMode) {'],
    ["'--file-line-error', '--halt-on-error',\n        '--synctex=-1', '--fmt=' + luaLatexFormat",
      "'--file-line-error', ...(diagnosticMode ? [] : ['--halt-on-error']),\n        '--synctex=-1', '--fmt=' + luaLatexFormat"],
    ["'--file-line-error', '--halt-on-error', '--synctex=-1', '--fmt=' + fmtPath, sourcePath\n                ]);\n" +
      "            } else if (engine === 'lualatex') {\n                result = runLuaLatex(Module, sourcePath);",
    "'--file-line-error', ...(diagnosticMode ? [] : ['--halt-on-error']), '--synctex=-1', '--fmt=' + fmtPath, sourcePath\n                ]);\n" +
      "            } else if (engine === 'lualatex') {\n                result = runLuaLatex(Module, sourcePath, diagnosticMode);"],
    ...(partialPreview ? [['            const _pCallStart = performance.now();',
      "            const previewCandidate = diagnosticMode && !FS.analyzePath(docBase + '.pdf').exists;\n" +
      '            const _pCallStart = performance.now();']] : []),
    ['            lastExitCode = result.exit_code;\n            // Emscripten redirects',
      `            if (diagnosticMode) {
                const transcript = ${readDiagnostic};${partialPreview ? `
                // Do not mistake an imported file or an interrupted write for output from this pass.
                if (previewCandidate && result.exit_code !== 0) {
                    try {
                        const bytes = FS.readFile(docBase + '.pdf');
                        if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 5)) === '%PDF-' &&
                            new TextDecoder().decode(bytes.subarray(-128)).trimEnd().endsWith('%%EOF')) {
                            transcript.partialPdf = bytes;
                        }
                    } catch { /* Some errors stop TeX before it writes a PDF. */ }
                }` : ''}
                self.postMessage({ type: 'compile-response', id, engine, diagnosticMode,
                    success: false, exitCode: result.exit_code, ...transcript });
                return;
            }

            lastExitCode = result.exit_code;
            // Emscripten redirects`],
  ];
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new Error('Recheck the diagnostic pass against the pinned BusyTeX worker.');
    source = source.replace(before, () => after);
  }
  return source;
}

export async function compilerWorkerSource(name = runtimeWorker) {
  if (!runtimeWorkers.includes(name)) throw new Error('Unknown local compiler worker version.');
  const queueStorageProbe = name === 'strata-compiler-v27.js';
  const nativeClock = queueStorageProbe || name === 'strata-compiler-v26.js';
  const releaseUsedModule = nativeClock || name === 'strata-compiler-v25.js';
  const usesComputerModernTier = releaseUsedModule || name === 'strata-compiler-v24.js';
  const defersLatinModernType1 = usesComputerModernTier || name === 'strata-compiler-v23.js';
  const verifiesLatinModernType1 = defersLatinModernType1 || name === 'strata-compiler-v22.js';
  const receivesIndexModule = verifiesLatinModernType1 || name === 'strata-compiler-v21.js';
  const preservesGeneratedBibliography = receivesIndexModule || name === 'strata-compiler-v20.js';
  const files = await preparedRuntimeFiles();
  const file = path.join(runtimeDir, 'worker.js');
  if (!files || !await verified(file, files['worker.js'].sha256)) throw new Error('The pinned Siglum worker did not match its manifest.');
  let source = await readFile(file, 'utf8');
  const fonts = path.join(runtimeDir, 'font-file-to-package.json');
  if (!await verified(fonts, files['font-file-to-package.json'].sha256)) throw new Error('The pinned font index did not match its manifest.');
  const fontIndex = JSON.parse(await readFile(fonts, 'utf8'));
  const metrics = Object.fromEntries(Object.entries(fontIndex).filter(([name, pkg]) =>
    /^[a-z0-9-]+$/.test(name) && ['times', 'courier', 'helvetic'].includes(pkg)));
  const outlines = await ecFontOutlines(files, fontIndex);
  const fontPackages = 'const strataMetricPackages = new Map(Object.entries(' + JSON.stringify(metrics) + '));\n' +
    'const strataEcOutlines = new Map(Object.entries(' + JSON.stringify(outlines) + '));\n\n';
  const [indexSyntax, indexDriver] = await Promise.all(['indexSyntax.js', 'indexing.js'].map((name) =>
    readFile(new URL('../src/latex/' + name, import.meta.url), 'utf8')));
  const indexing = (indexSyntax + '\n' + indexDriver.replace(/^import .+ from '\.\/indexSyntax\.js';\r?\n/, '')).replaceAll('\r\n', '\n');
  const indexModuleSource = receivesIndexModule ? String.raw`
async function indexNativeJob({ id, payload }) {
    const wasm = payload.wasmModule;
    if (!(wasm instanceof WebAssembly.Module)) throw new Error('The local MakeIndex binary was not prepared.');
` : String.raw`
let indexWasm;
async function indexNativeJob({ id, payload }) {
    indexWasm ??= (async () => {
        const response = await fetch(new URL('wasm/busytex.wasm', self.location.href));
        if (!response.ok) throw new Error('Could not load the local MakeIndex binary (HTTP ' + response.status + ').');
        return WebAssembly.compile(await response.arrayBuffer());
    })().catch((error) => { indexWasm = null; throw error; });
    const wasm = await indexWasm;
`;
  const indexWorker = indexModuleSource + String.raw`    const script = new URL('wasm/busytex.js', self.location.href).href;
    const { job, input, style, stylePath } = payload;
    const value = await makeLocalIndex(() => initBusyTeX(wasm, script), destroyModule, job, input, style, stylePath);
    self.postMessage({ id, value }, [value.content.buffer, value.transcript.buffer]);
}
`;
  const luaPass = String.raw`
const luaLatexFormat = '/texlive/texmf-dist/texmf-var/web2c/luahbtex/luahblatex.fmt';
function runLuaLatex(Module, sourcePath) {
    return Module.callMainWithRedirects([
        'luahbtex', '--progname=lualatex', '--no-shell-escape', '--recorder',
        '--interaction=nonstopmode', '--file-line-error', '--halt-on-error',
        '--synctex=-1', '--fmt=' + luaLatexFormat, sourcePath
    ]);
}
`;
  const changes = [
    ['// ============ Message Handler ============', indexWorker + '\n// ============ Message Handler ============'],
    ['    const msg = e.data;\n\n    switch (msg.type)', '    const msg = e.data;\n' +
      "    if (msg.action === 'make-index') {\n" +
      "        operationQueue = operationQueue.then(() => indexNativeJob(msg)).catch((error) => {\n" +
      "            self.postMessage({ id: msg.id, value: { error: error.message, indexLog: error.indexLog, indexFailure: error.indexFailure } });\n" +
      "        });\n        return;\n    }\n\n    switch (msg.type)"],
    ['// ============ Pass Prediction ============',
      indexing.replace(/^export (?=(?:async )?function )/gm, '') + '\n' + luaPass + '\n// ============ Pass Prediction ============'],
    ['    const totalStart = performance.now();\n\n    // Bundles to load on-demand',
      "    if (engine === 'lualatex' && !bundleDataMap.has('fmt-lualatex')) {\n" +
      "        throw new Error('LuaLaTeX could not load the fmt-lualatex runtime bundle.');\n    }\n\n" +
      '    const totalStart = performance.now();\n\n    // Bundles to load on-demand'],
    ["            } else {\n                result = Module.callMainWithRedirects([\n                    'xelatex',",
      "            } else if (engine === 'lualatex') {\n                result = runLuaLatex(Module, sourcePath);\n" +
      "            } else {\n                result = Module.callMainWithRedirects([\n                    'xelatex',"],
    ["                        } else {\n                            // XeLaTeX: two-step process (xelatex -> xdvipdfmx)",
      "                        } else if (engine === 'lualatex') {\n                            rerunResult = runLuaLatex(Module, sourcePath);\n" +
      "                        } else {\n                            // XeLaTeX: two-step process (xelatex -> xdvipdfmx)"],
    // Keep UTF-8 bibliography filenames literal in the control file written for Biber.
    ["'pdflatex', '--no-shell-escape', '--interaction=nonstopmode',",
      "'pdflatex', '--no-shell-escape', '-8bit', '--recorder', '--interaction=nonstopmode',", 2],
    ['function getPackageFromFile(filename) {', fontPackages + 'function getPackageFromFile(filename) {\n' +
      '    if (strataMetricPackages.has(filename)) return strataMetricPackages.get(filename);'],
    ['workerLog(`Failed to load ${bundleName} bundle: ${e.message}, trying Range requests`);',
      'workerLog(`Failed to load ${bundleName} bundle: ${e.message}`);'],
    ['                        // Use parallel Range requests for files from already-loaded bundles or if full fetch failed',
      '                        // The local CM-Super runtime publishes its compressed bundle.\n' +
      `                        if (bundleName === '${cmSuperBundle}') continue;\n\n` +
      '                        // Use parallel Range requests for files from already-loaded bundles or if full fetch failed'],
    // LuaTeX reports a native module search or Type 1 outline failure in its own format.
    // Recover only files listed by the pinned runtime. Project Lua modules remain local inputs.
    [String.raw`const DOC_FILE_EXT = /\.(sty|cls|def|clo|fd|cfg|ldf)$/;`,
      String.raw`const DOC_FILE_EXT = /\.(sty|cls|def|clo|fd|cfg|ldf|lua)$/;`],
    ['function extractAllMissingFiles(logContent, alreadyFetched) {\n    const patterns = [',
      String.raw`function extractAllMissingFiles(logContent, alreadyFetched) {
    const luaModule = /^[ \t]*\[kpse lua searcher\] file not found: '([a-z][a-z0-9_-]*)'[ \t]*\r?$/gmi;
    const luaOutline = /^! error: +\(type 1\): cannot open file for reading '([a-z0-9_-]+\.pfb)'[ \t]*\r?$/gmi;
    const patterns = [
        luaModule,
        luaOutline,`],
    // pdfTeX reports the EC or TC metric name when its printable outline is absent.
    ['const missingFile = match[1];\n            const pkgName = getPackageFromFile(missingFile);',
      `const file = match[1];
            const missingFile = pattern === luaModule ? file + '.lua'
                : match[0].startsWith('!pdfTeX error:') ? strataEcOutlines.get(file) ?? file : file;
            if (pattern === luaModule && !docFileToBundle?.has(missingFile)) continue;
            if (pattern === luaOutline && !fontFileToBundle?.has(missingFile)) continue;
            const pkgName = getPackageFromFile(missingFile);`],
    // The bundle can contain a package's .sty while its Type 1 fonts still need the full archive.
    ["let bundleName = docFileToBundle?.get(basename)\n                                || (bundleRegistry?.has(pkgName) ? pkgName : packageMap?.[pkgName]);",
      "let bundleName = strataMetricPackages.has(missingFile) ? null : (docFileToBundle?.get(basename)\n                                || (bundleRegistry?.has(pkgName) ? pkgName : packageMap?.[pkgName]));"],
    ['const bundleName = packageMap?.[pkgName];\n\n                    if (bundleName',
      'const bundleName = strataMetricPackages.has(missingFile) ? null : packageMap?.[pkgName];\n\n                    if (bundleName'],
    // Keep a generated bibliography out of the cache between document revisions.
    ['const restored = restoreAuxFiles(FS, cachedAuxFiles);',
      "const otherAuxFiles = { ...cachedAuxFiles };\n                delete otherAuxFiles['.bbl'];\n                const restored = restoreAuxFiles(FS, otherAuxFiles);"],
    ["let compileSuccess = false;\n    let retryCount = 0;",
      "let compileSuccess = false;\n    let bibtexLog = null;\n    let indexContext = null;\n    let retryCount = 0;"],
    ['            const resetForPass = async (auxFiles) => {',
      "            const indexSession = createIndexSession((job, input, style, path) =>\n" +
      "                makeLocalIndex(() => initBusyTeX(cachedWasmModule, busytexJsUrl), destroyModule, job, input, style, path),\n" +
      "                (name) => workerProgress('index', name));\n" +
      "            const updateIndexes = () => indexSession.update({ base: docBase, log: texLog,\n" +
      "                outputs: indexText.decode(indexBytes(FS, docBase + '.fls') || undefined),\n" +
      "                auxiliary: indexText.decode(indexBytes(FS, docBase + '.aux') || undefined),\n" +
      "                read: (name) => indexBytes(FS, name) });\n" +
      '            const resetForPass = async (auxFiles) => {'],
    ["                restoreAuxFiles(FS, auxFiles);\n                finalizeVfsCached",
      "                restoreAuxFiles(FS, auxFiles);\n" +
      "                indexSession.restore((name, content) => {\n" +
      "                    FS.mkdirTree(name.slice(0, name.lastIndexOf('/')) || '/');\n" +
      "                    FS.writeFile(name, content);\n" +
      "                });\n                finalizeVfsCached"],
    ["                    const firstAux = collectAuxFiles(FS);",
      "                    let indexChanged = await updateIndexes();\n" +
      "                    if (indexChanged) maxRerunPasses = Math.max(maxRerunPasses, rerunPass + 5);\n" +
      "                    const firstAux = collectAuxFiles(FS);"],
    ['if (!logSaysRerun && bibliographyPasses === 0) break;',
      'if (!indexChanged && !logSaysRerun && bibliographyPasses === 0) break;'],
    ['if (currentAuxHash === prevAuxHash && bibliographyPasses === 0) {',
      'if (!indexChanged && currentAuxHash === prevAuxHash && bibliographyPasses === 0) {'],
    ['                            workerLog(`Rerun ${rerunPass} successful`);',
      '                            indexChanged = await updateIndexes();\n' +
      '                            workerLog(`Rerun ${rerunPass} successful`);'],
    ["                    texLog += '\\n! ' + e.message;",
      "                    texLog += '\\n! ' + e.message;\n" +
      "                    if (e.indexLog) texLog += '\\n\\n' + e.indexLog;\n" +
      "                    if (e.indexFailure) workerProgress('index-failure', { ...e.indexFailure,\n" +
      "                        sourcePaths: pdfIndexSources(docBase, indexText.decode(indexBytes(FS, docBase + '.synctex') || undefined)) });"],
    ['                    // Log summary if reruns occurred',
      "                    if (indexChanged) throw new Error('The index page numbers did not settle across repeated TeX passes.');\n" +
      '                    indexContext = indexSession.result();\n\n                    // Log summary if reruns occurred'],
    // BibTeX8 uses status 1 for warnings. The next check still requires a generated .bbl.
    ['if (bib.exit_code !== 0) {', 'if (bib.exit_code !== 0 && bib.exit_code !== 1) {'],
    ["                        workerLog('BibTeX completed.');",
      "                        bibtexLog = bibLog;\n                        workerLog('BibTeX completed.');"],
    ["const auxFiles = compileSuccess ? collectAuxFiles(FS) : null;",
      "const auxFiles = compileSuccess ? collectAuxFiles(FS) : null;\n" +
      "    if (auxFiles) {\n" +
      "        if (indexContext) workerProgress('index-context', indexContext);\n" +
      "        const referenceFiles = {}; let referenceBytes = 0; let referenceTruncated = false;\n" +
      "        for (const [name, text] of Object.entries(auxFiles)) {\n" +
      "            if (name !== '.aux' && !(name.startsWith('@') && name.endsWith('.aux'))) continue;\n" +
      "            referenceBytes += text.length;\n" +
      "            if (referenceBytes > 8 * 1024 * 1024) { referenceTruncated = true; break; }\n" +
      "            referenceFiles[name === '.aux' ? docBase + '.aux' : name.slice(1)] = text;\n" +
      "        }\n" +
      "        workerProgress('reference-context', { main: docBase + '.aux', files: referenceFiles, truncated: referenceTruncated });\n" +
      "        const controlPath = docBase + '.bcf';\n" +
      "        const control = FS.analyzePath(controlPath).exists ? FS.readFile(controlPath, { encoding: 'utf8' }) : null;\n" +
      "        const generated = bibtexLog !== null ? auxFiles['.bbl'] : null;\n" +
      "        if (control || generated) workerProgress('bibliography-context', { control, generated, bibtexLog });\n" +
      "        delete auxFiles['.bbl'];\n" +
      "    }"],
    // The first pass produces the local control file for the separate Biber worker.
    ["FS.stat(docBase + '.bcf') && !accumulatedCtanFiles.has(docBase + '.bbl')",
      "FS.analyzePath(docBase + '.bcf').exists && !FS.analyzePath(docBase + '.bbl').exists"],
    ["throw new Error('This document requires Biber, which is not bundled. Use biblatex with backend=bibtex, or supply a generated .bbl file.');",
      "workerProgress('biber-control', FS.readFile(docBase + '.bcf', { encoding: 'utf8' }));\n" +
      "                            self.postMessage({ type: 'compile-response', id, success: false, log: texLog, error: 'BibLaTeX requires Biber.' });\n" +
      "                            return;"],
    // Preserve diagnostic paths and missing-font names on the same log line.
    ["ENV['TFMFONTS'] = '.:/texlive/texmf-dist/fonts/tfm//';",
      "ENV['TFMFONTS'] = '.:/texlive/texmf-dist/fonts/tfm//';\n    ENV['max_print_line'] = '1024';"],
    [String.raw`/! Font [^=]+=([a-z0-9-]+) at .* not loadable: Metric \(TFM\) file/g`,
      String.raw`/(?:! |:\d+:\s*)Font [^=\n]+=([a-z0-9-]+) at .* not loadable: Metric \(TFM\) file/g`],
  ];
  if (verifiesLatinModernType1) changes.push(
    ['const workerBundleCache = new Map();', 'const workerBundleCache = new Map();\n' +
      'const latinModernType1Pin = ' + JSON.stringify(latinModernType1Pin) + ';\n' +
      matchesLatinModernType1.toString() + '\n' + fetchLatinModernType1.toString()],
    ['        if (data && data.byteLength > 0) {',
      '        if (data?.byteLength > 0 && (bundleName !== latinModernType1Pin.name || await matchesLatinModernType1(data))) {'],
    ['    workerLog(`  Fetching: ${bundleName}`);\n\n    const response = await fetch(url);',
      '    workerLog(`  Fetching: ${bundleName}`);\n' +
      `    if (bundleName === latinModernType1Pin.name) {
        const verified = await fetchLatinModernType1(url);
        if (canUseWorkerOPFS) saveBundleToOPFS(bundleName, verified, bundlesUrl).catch(() => {});
        return verified;
    }

    const response = await fetch(url);`],
    [`    // Try network fetch
    try {
        const fetched = await fetchBundleFromNetwork(bundleName, bundlesUrl);
        workerBundleCache.set(bundleName, fetched);
        return fetched;`, `    try {
        // The host can use IndexedDB when the worker cannot persist the verified font.
        if (bundleName !== latinModernType1Pin.name || canUseWorkerOPFS) {
            const fetched = await fetchBundleFromNetwork(bundleName, bundlesUrl);
            workerBundleCache.set(bundleName, fetched);
            return fetched;
        }`],
    ['    } catch (e) {\n        workerLog(`  Network failed for ${bundleName}: ${e.message}`);',
      "    } catch (e) {\n        if (e.name === 'RuntimeBundleIntegrityError') throw e;\n" +
      '        workerLog(`  Network failed for ${bundleName}: ${e.message}`);'],
    ['    if (result.success) {\n        workerBundleCache.set(bundleName, result.bundleData);',
      '    if (result.success && (bundleName !== latinModernType1Pin.name || await matchesLatinModernType1(result.bundleData))) {\n' +
      '        workerBundleCache.set(bundleName, result.bundleData);'],
  );
  // Keep the ready signal and WASM warm-up asynchronous. The first compile must
  // know whether it can read the cached Computer Modern subset before choosing a bundle.
  if (queueStorageProbe) changes.push([
    'detectWorkerOPFS().then(available => {',
    'operationQueue = operationQueue.then(detectWorkerOPFS).then(available => {',
  ]);
  if (preservesGeneratedBibliography) changes.push(
    ["result = Module.callMainWithRedirects([\n                    'xelatex', '--no-shell-escape', '--interaction=nonstopmode',",
      "result = Module.callMainWithRedirects([\n                    'xelatex', '--no-shell-escape', '--recorder', '--interaction=nonstopmode',"],
    ["                        await resetForPass(firstAux);\n                        workerProgress('compile', 'Building bibliography…');",
      "                        const generatedBib = generatedBibtexInputs(FS, docBase, firstAux, accumulatedCtanFiles, indexPath, indexText);\n" +
      "                        await resetForPass(firstAux);\n" +
      "                        for (const [path, bytes] of generatedBib) {\n" +
      "                            FS.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');\n" +
      "                            FS.writeFile(path, bytes);\n" +
      "                        }\n                        workerProgress('compile', 'Building bibliography…');"],
  );
  for (const [before, after, occurrences = 1] of changes) {
    if (source.split(before).length !== occurrences + 1) throw new Error('Recheck the FellowEra compiler patches against this Siglum release.');
    source = source.replaceAll(before, () => after);
  }
  if (preservesGeneratedBibliography) source += '\n' + generatedBibtexInputs.toString() + '\n';
  if (defersLatinModernType1) source = addLatinModernDeferral(source);
  if (usesComputerModernTier) source = addComputerModernTier(source, (await preparedComputerModernTier()).meta);
  if (releaseUsedModule) {
    // Each operation already requires a fresh instance. Release the spent heap and
    // mounted project at the end of this job, keeping the compiled WASM and bundles.
    const queue = 'operationQueue.then(() => handleCompile(msg)).catch(e => {';
    if (source.split(queue).length !== 2) throw new Error('Recheck the pinned Siglum compile queue.');
    source = source.replace(queue, `operationQueue.then(() => handleCompile(msg)).finally(() => {
                if (globalModule && globalModuleUsed) {
                    destroyModule(globalModule);
                    globalModule = null;
                    globalModuleUsed = false;
                }
            }).catch(e => {`);
  }
  if (nativeClock) {
    // LuaHBTeX also uses SOURCE_DATE_EPOCH for the document calendar. Leave it
    // unset so both the visible date and PDF metadata use the browser clock.
    const clock = /    \/\/ Reproducible PDF output:[^}]*?ENV\['SOURCE_DATE_EPOCH'\] = '1577836800';[^\n]*/u;
    if (!clock.test(source)) throw new Error('Recheck the pinned Siglum timestamp override.');
    source = source.replace(clock, '');
  }
  const worker = diagnosticWorkerSource(source, name);
  const publishedDigest = publishedCompilerDigests.get(name);
  if (publishedDigest && createHash('sha256').update(worker).digest('hex') !== publishedDigest) {
    throw new Error('An immutable compiler worker changed bytes: ' + name);
  }
  return worker;
}

export async function biberModuleSource(staticData = false) {
  const input = path.join(runtimeDir, biberModule);
  if (!await verified(input, biberDownloads['biber.js'])) {
    throw new Error('Run npm run latex:assets to prepare the pinned Biber loader.');
  }
  let source = await readFile(input, 'utf8');
  if (staticData) {
    const download = "        if (!Module['dataFileDownloads']) Module['dataFileDownloads'] = {};";
    if (source.split(download).length !== 2) throw new Error('Recheck static data loading against the pinned Biber loader.');
    // Keep this below the stock IndexedDB lookup and the native Node branch.
    source = source.replace(download, () => `        if (Module['getStaticDataPackage']) {
          const data = await Module['getStaticDataPackage'](packageName, packageSize);
          if (data) return data;
        }
` + download);
  }
  return source + '\nexport default biber;\n';
}

export async function compressedBiberData({ legacy = false } = {}) {
  const directory = path.join(runtimeDir, biberRuntime);
  const raw = await readFile(path.join(directory, 'biber.data'));
  if (!legacy) return encodeBiberDataFrames(await readFile(path.join(directory, 'biber.js')), raw);
  if (raw.byteLength !== biberDataPin.bytes || createHash('sha256').update(raw).digest('hex') !== biberDataPin.sha256) {
    throw new Error('The source for the compressed Biber data does not match the pinned version.');
  }
  const encoded = await promisify(gzip)(raw, { level: 6 });
  if (encoded.byteLength !== legacyBiberGzipPin.compressedBytes ||
      createHash('sha256').update(encoded).digest('hex') !== legacyBiberGzipPin.compressedSha256) {
    throw new Error('The compressed Biber data does not match the published file pin.');
  }
  return encoded;
}

export async function publishRuntime(target) {
  const files = await runtimeFiles();
  if (!files) return false;
  const workers = await Promise.all(runtimeWorkers.map(compilerWorkerSource));
  for (const [file, { sha256 }] of Object.entries(files)) {
    const from = path.join(runtimeDir, file);
    if (!await verified(from, sha256)) {
      throw new Error('Run npm run latex:assets to repair the runtime asset ' + file);
    }
    const to = path.join(target, file);
    await mkdir(path.dirname(to), { recursive: true });
    if (file === biberModule) await writeFile(to, await biberModuleSource());
    else await pipeline(createReadStream(from), createWriteStream(to));
  }
  await Promise.all([
    ...runtimeWorkers.map((name, index) => writeFile(path.join(target, name), workers[index])),
    biberModuleSource(true).then(source => writeFile(path.join(target, biberStaticModule), source)),
    compressedBiberData().then(bytes => writeFile(path.join(target, biberDataSidecar), bytes)),
    compressedBiberData({ legacy: true }).then(bytes => writeFile(path.join(target, legacyBiberDataSidecar), bytes)),
    preparedComputerModernTier().then(({ archive }) => writeFile(path.join(target, computerModernTierFile), archive)),
  ]);
  for (const name of ['file-to-package.json', 'font-name-to-package.json', 'font-file-to-package.json']) {
    const dest = path.join(target, 'bundles', name);
    await mkdir(path.dirname(dest), { recursive: true });
    await pipeline(createReadStream(path.join(runtimeDir, name)), createWriteStream(dest));
  }
  await rm(path.join(target, cmSuperBuildInput), { force: true });
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepare();
