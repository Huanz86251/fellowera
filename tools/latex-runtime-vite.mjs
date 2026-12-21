import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { busytexDiagnosticLogBytes, busytexDiagnosticMode, busytexDiagnosticProjectionBytes, glyphtexOptionalPackages, glyphtexRuntime,
  glyphtexWasm, runtimeRelease as release, runtimeWorker, runtimeWorkers }
  from '../src/latex/runtime-config.js';
import { webLocales } from '../src/app/web-locales.js';
import { hunspellDirectory, spellingDictionaries, spellingDirectory } from '../src/latex/spellingAssets.js';
import { pinnedTexLiveArchives } from '../src/latex/texlive-packages.js';
import { bundledPublicFontSources, publicFontDirectory, publishPublicFonts, runtimePublicFontAssets, unavailablePublicFonts } from './latex-public-fonts.mjs';

// Keep the serialized function source outside every Vite config loader.
const loadRuntime = createRequire(import.meta.url)('./latex-runtime-loader.cjs');
const types = { '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip',
  '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8' };
const releasePath = '/latex/runtime/releases/' + release;
const spellingFiles = Object.fromEntries(Object.values(spellingDictionaries).flatMap(({ folder, package: name }) =>
  ['aff', 'dic', 'license'].map((kind) => [
    folder + '/' + (kind === 'license' ? 'LICENSE.txt' : 'index.' + kind),
    name + '/' + (kind === 'license' ? kind : 'index.' + kind),
  ])));

// Preserve the upstream module's relative WASM URLs. No additional engine
// files are fetched for English or for authors with spell checking disabled.
for (const file of [
  'dist/Hunspell.js', 'dist/Utilities.js', 'dist/Utf8.js', 'dist/WasmMemoryManager.js',
  'wasm/hunspell.js', 'wasm/hunspell.wasm', 'COPYING.MPL',
]) spellingFiles[hunspellDirectory + '/' + file] = 'hunspell-wasm/' + file;

async function publishSpelling(destination, dependencies) {
  await mkdir(destination, { recursive: true });
  for (const [name, source] of Object.entries(spellingFiles)) {
    const file = path.join(destination, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, await readFile(path.join(dependencies, source)));
  }
  const notices = await Promise.all(['nspell/license', 'is-buffer/LICENSE'].map(async (file) =>
    file.split('/')[0] + '\n\n' + await readFile(path.join(dependencies, file), 'utf8')));
  notices.unshift([
    'Hunspell and hunspell-wasm 0.3.0, distributed unmodified under the Mozilla Public License 1.1.',
    'The source and build instructions are available under that license at',
    'https://github.com/rotemdan/hunspell-wasm/tree/8f755ef64e8b047b77b676f9698b3dfa5cb1887d',
    'Each dictionary is distributed separately as unmodified index.aff and index.dic source files.',
    'See LICENSE.txt in its directory. The German and Italian dictionaries use GPL version 3',
    '(/licenses/GNU-GPL-3.0.txt). Spanish and European Portuguese use MPL 1.1 below.',
    ...Object.values(spellingDictionaries).map((pack) => pack.folder + '/LICENSE.txt — ' + pack.package),
    await readFile(path.join(dependencies, 'hunspell-wasm/COPYING.MPL'), 'utf8'),
  ].join('\n'));
  await writeFile(path.join(destination, 'THIRD-PARTY.txt'), notices.join('\n\n'));
}

function staticDependencies(entry, bundle) {
  const files = new Set();
  function visit(chunk) {
    if (files.has(chunk.fileName)) return;
    files.add(chunk.fileName);
    for (const name of chunk.viteMetadata.importedCss) files.add(name);
    for (const name of chunk.imports) {
      const imported = bundle[name];
      if (imported?.type === 'chunk') visit(imported);
    }
  }
  visit(entry);
  return [...files];
}

async function offlineDocumentTags(html, { chunk, bundle, path: page }) {
  if (!bundle || page !== '/latex/index.html') return;
  if (!chunk) throw new Error('The LaTeX document entry was not emitted.');
  const dynamic = new Map(Object.values(bundle).filter((file) => file.type === 'chunk' && file.isDynamicEntry &&
    !file.facadeModuleId?.includes('.json?entry'))
    .map((file) => [file.name, file]));
  const optional = (...names) => [...new Set(names.flatMap((name) => {
    const entry = dynamic.get(name);
    if (!entry) throw new Error('Missing deferred LaTeX module: ' + name);
    return staticDependencies(entry, bundle);
  }))];
  // Vite can replace an import-only entry with its own imports in the HTML.
  const entry = staticDependencies(chunk, bundle).filter((file) => file !== chunk.fileName || html.includes('../' + file));
  const review = optional('review-evidence-archive', 'LatexEvidence', 'EvidenceRevisionDelivery', 'EvidenceWorkbench');
  const shell = [...new Set([...entry, ...review])];
  // The selected workspace dictionary includes all its supplemental translations.
  const dictionaries = webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')
    .map(({ id }) => ['strata-latex-offline-locale-' + id, optional(id)]);
  const workbook = optional('workbook');
  const workbookWorker = /latex\/runtime\/workers\/workbook\.worker-[\w-]{8}\.js/.exec(bundle[workbook[0]].code)?.[0];
  if (!workbookWorker) throw new Error('Missing deferred worksheet worker.');
  const compiler = optional('compiler');
  const { runtimeFiles } = await loadRuntime();
  if (await runtimeFiles()) compiler.push('latex/runtime/releases/' + release + '/' + runtimeWorker);
  const xeWorker = /latex\/runtime\/workers\/tectonic\.worker-[\w-]{8}\.js/.exec(bundle[compiler[0]].code)?.[0];
  if (!xeWorker) throw new Error('Missing deferred XeLaTeX worker.');
  const biberWorker = /latex\/runtime\/workers\/biber\.worker-[\w-]{8}\.js/.exec(bundle[compiler[0]].code)?.[0];
  if (!biberWorker) throw new Error('Missing deferred Biber worker.');
  compiler.push(xeWorker, glyphtexWasm, biberWorker);
  const archives = [...new Set(Object.values(glyphtexOptionalPackages))].sort();
  const xeAddons = await Promise.all(archives.map(async name => {
    const file = glyphtexRuntime + name + '.tar.gz';
    const bytes = await readFile(new URL('../public/' + file, import.meta.url));
    return `${file}:${bytes.length}:${createHash('sha256').update(bytes).digest('hex')}`;
  }));
  const mathTools = optional('MathPalette', 'FormulaPreview');
  const visualMath = optional('VisualMathEditor');
  const mathStyles = [...new Set([...mathTools, ...visualMath])].filter(file => file.endsWith('.css'))
    .map(file => String(bundle[file]?.source ?? ''));
  const mathFonts = Object.keys(bundle).filter(file => /^assets\/KaTeX_[\w-]+-[\w-]{8}\.woff2$/.test(file) &&
    mathStyles.some(css => css.includes(path.posix.basename(file)))).sort();
  const tags = [
    ['strata-latex-offline-shell', shell],
    ...dictionaries,
    ['strata-latex-offline-compiler', compiler],
    ['strata-latex-offline-math-tools', mathTools],
    ['strata-latex-offline-visual-math', visualMath],
    ['strata-latex-offline-math-fonts', mathFonts],
    ['strata-latex-offline-workbook', [...workbook, workbookWorker]],
    ['strata-latex-offline-xe-addons', xeAddons],
  ].map(([name, files]) => ({
    tag: 'meta', injectTo: 'head', attrs: { name, content: files.map((file) => '../' + file).join(' ') },
  }));
  return tags;
}

async function sendAsset(req, res, next, file) {
  try {
    const { size } = await stat(file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      res.statusCode = 416;
      res.setHeader('Content-Range', 'bytes */' + size);
      res.end();
      return;
    }
    res.statusCode = range ? 206 : 200;
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Content-Length', end - start + 1);
    res.setHeader('Accept-Ranges', 'bytes');
    if (range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    if (req.method === 'HEAD') res.end();
    else createReadStream(file, { start, end }).pipe(res);
  } catch { next(); }
}

function siglumSource(source, replacements) {
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) throw new Error('Recheck the pinned Siglum runtime adapter: ' + before.trim().split('\n')[0]);
    source = source.replace(before, after);
  }
  return source;
}

export function latexRuntimeAssets({ strictPublicFonts = false } = {}) {
  let building;
  let siteOutput;
  let output;
  let spellingOutput;
  let dependencies;
  let releaseRoute;
  let spellingRoute;
  let engineRoute;
  let engineOutput;
  let fontRoute;
  let publicDir;
  let publicFontsReady;
  return {
    name: 'strata-latex-runtime',
    config: () => ({ optimizeDeps: { exclude: ['@siglum/engine'] } }),
    transform(source, id) {
      const address = id.replaceAll('\\', '/').split('?')[0];
      if (address.endsWith('/@siglum/engine/src/compiler.js')) {
        // A fresh reference proof changes the preamble each time LaTeX typesets a document.
        const eligibility = "const canUseFormat = projectFiles.length === 0 && !mainFile.includes('/');";
        const handler = '    async _handleBundleFetchRequest(msg) {';
        const packageHandler = '    async _handleCtanFetchRequest(msg) {';
        const packageFetched = '            const result = await this.ctanFetcher.fetchPackage(actualPackage, { tlYear });';
        const packageFailed = "            this._log('CTAN fetch error: ' + e.message);";
        const fetched = '            const bundleData = await this.bundleManager.loadBundle(bundleName);';
        const reply = '            const copy = bundleData.slice(0);';
        const failed = "            this._log('Bundle fetch error: ' + e.message);";
        const compileMethod = '    async compile(source, options = {}) {';
        const compileEngine = '        const engine = options.engine || detectEngine(source);';
        const cacheComment = '\n        // The existing cache key only covers main source.';
        const documentCache = 'const useCache = this.enableDocCache && options.useCache !== false';
        const documentBundles = '        const { bundles } = this.bundleManager.checkPackages(source, engine);\n\n        // Add eager bundles';
        const packagePrescan = '        if (this.enableCtan) {\n            // Resolve fontspec named fonts';
        const auxiliaryCache = '        const auxCache = await getAuxCache(auxCacheKey);';
        const saveAuxiliary = '                            await saveAuxCache(auxCacheKey, result.auxFilesToCache);';
        const pending = '            this.pendingCompile = {\n                resolve: async (result) => {\n                    clearTimeout(timeout);';
        const response = "            case 'compile-response':\n                if (this.pendingCompile) {";
        const requestOptions = '                        enableCtan: this.enableCtan,\n                        maxRetries: this.maxRetries,';
        const protocol = JSON.stringify(busytexDiagnosticMode);
        return siglumSource(source, [
          [compileMethod, `    get diagnosticMode() { return ${protocol}; }\n\n` + compileMethod],
          [compileEngine + cacheComment, compileEngine + `
        const diagnosticMode = options.diagnosticMode;
        if (diagnosticMode !== undefined && (diagnosticMode !== ${protocol} || (engine !== 'pdflatex' && engine !== 'lualatex'))) {
            throw new Error('This compiler does not support the requested diagnostic pass.');
        }` + cacheComment],
          [documentCache, documentCache + ' && !diagnosticMode'],
          // The worker transfers its private PDF buffer. Wrap it without making another full copy.
          ['const pdfData = Uint8Array.from(new Uint8Array(result.pdfData));',
            'const pdfData = new Uint8Array(result.pdfData);'],
          // Only TextEncoder's new buffer belongs to this invocation. Keep caller-owned binary inputs intact for retries.
          ['const copy = new Uint8Array(data).buffer;',
            "const copy = typeof content === 'string' ? data.buffer : new Uint8Array(data).buffer;"],
          ['const eagerBundles = this.getEagerBundles(engine);',
            'const eagerBundles = [...this.getEagerBundles(engine), ...(options.probeBundles ?? [])];'],
          ['// Copy files for transfer (original stays in cache)\n        const ctanFilesRaw = this.ctanFetcher.getCachedFiles();',
            'const ctanFilesRaw = this.ctanFetcher.getCachedFiles();\n        for (const path of options.excludedProbeFiles ?? []) delete ctanFilesRaw[path];'],
          [documentBundles, "        const packageScanSource = options.packageScanSource ?? source;\n" +
            '        const { bundles } = this.bundleManager.checkPackages(packageScanSource, engine);\n\n        // Add eager bundles'],
          [packagePrescan, packagePrescan.replace('this.enableCtan', 'this.enableCtan && !diagnosticMode')],
          ['source, engine, additionalFilesMap, mainFile, bundles);',
            'packageScanSource, engine, options.packageScanFiles ? { ...additionalFilesMap, ...options.packageScanFiles } : additionalFilesMap, mainFile, bundles);'],
          ['this.ctanFetcher.batchFetchPackages(ctanPackages);',
            'this.ctanFetcher.batchFetchPackages(ctanPackages, { signal: options.packageSignal });'],
          ["        // Send compile request\n        this.onProgress('compiling', 'Compiling...');",
            "        options.packageSignal?.throwIfAborted();\n        // Send compile request\n        this.onProgress('compiling', 'Compiling...');"],
          [eligibility, "const canUseFormat = this.enableDocCache && !diagnosticMode && projectFiles.length === 0 && !mainFile.includes('/');"],
          [auxiliaryCache, '        const auxCache = diagnosticMode || options.freshAuxiliary ? null :\n' +
            '            options.rebuildAuxCache ? options.rebuildAuxCache.get(auxCacheKey) : await getAuxCache(auxCacheKey);'],
          [saveAuxiliary, '                            if (options.rebuildAuxCache) options.rebuildAuxCache.set(auxCacheKey, { files: result.auxFilesToCache });\n' +
            '                            else ' + saveAuxiliary.trim()],
          [pending, pending.replace('            this.pendingCompile = {',
            '            this.pendingCompile = {\n                packageSignal: options.packageSignal,\n' +
            '                ...(diagnosticMode && { diagnosticRequestId: compileId }),') + `
                    if (diagnosticMode) {
                        const { projection } = result;
                        const projectionValid = projection === undefined || engine === 'pdflatex' && result.logTruncated === true &&
                            projection && typeof projection.log === 'string' && projection.log.length <= ${busytexDiagnosticProjectionBytes} &&
                            typeof projection.truncated === 'boolean';
                        if (!projectionValid || result.id !== compileId || result.engine !== engine || result.diagnosticMode !== diagnosticMode ||
                            result.success !== false || Object.hasOwn(result, 'pdfData') || Object.hasOwn(result, 'auxFilesToCache') ||
                            Object.hasOwn(result, 'syncTexData') || !Number.isSafeInteger(result.exitCode) || result.exitCode < 0 ||
                            result.exitCode > 255 || typeof result.log !== 'string' || result.log.length > ${busytexDiagnosticLogBytes} ||
                            typeof result.logTruncated !== 'boolean') {
                            reject(new Error('The compiler did not return a verified diagnostic pass.'));
                        } else {
                            const { log, logTruncated, exitCode } = result;
                            resolve({ diagnosticMode, log, logTruncated, exitCode, ...(projection !== undefined && { projection }),
                                ...(exitCode && result.partialPdf instanceof Uint8Array && { partialPdf: result.partialPdf }) });
                        }
                        return;
                    }`],
          [response, response + '\n                    if (this.pendingCompile.diagnosticRequestId && msg.id !== this.pendingCompile.diagnosticRequestId) break;'],
          ['    terminate() {', `    terminate() {
        if (this.pendingCompile?.diagnosticRequestId) {
            const pending = this.pendingCompile;
            this.pendingCompile = null;
            pending.reject(new DOMException('The diagnostic pass was stopped.', 'AbortError'));
        }`],
          [requestOptions, '                        enableCtan: this.enableCtan && !diagnosticMode,\n' +
            '                        ...(diagnosticMode && { diagnosticMode }),\n                        maxRetries: this.maxRetries,'],
          [packageHandler, packageHandler + '\n        const worker = this.worker;\n' +
            '        const signal = this.pendingCompile?.packageSignal;\n        if (!worker || signal?.aborted) return;'],
          [packageFetched, '            if (worker !== this.worker || signal?.aborted) return;\n' +
            packageFetched.replace('{ tlYear }', '{ tlYear, signal }') + '\n            if (worker !== this.worker || signal?.aborted) return;'],
          [packageFailed, '            if (worker !== this.worker || signal?.aborted) return;\n' + packageFailed],
          [handler, handler + '\n        const worker = this.worker;\n        if (!worker) return;'],
          [fetched, fetched + '\n            if (worker !== this.worker) return;'],
          [reply + '\n            this.worker.postMessage({', reply + '\n            worker.postMessage({'],
          [failed + '\n            this.worker.postMessage({', '            if (worker !== this.worker) return;\n' + failed + '\n            worker.postMessage({'],
        ]);
      }
      if (address.endsWith('/@siglum/engine/src/ctan.js')) {
        // FellowEra compile attempts keep failed lookups in their managed retry window.
        const stop = 'signal?.throwIfAborted();';
        return siglumSource(source, [
          ['const { tlYear } = options;', 'const { tlYear, signal } = options;\n        ' + stop],
          ['this.fetchTexLivePackage(packageName, tlYear);', 'this.fetchTexLivePackage(packageName, tlYear, signal);'],
          ['async lookupTexLivePackageName(packageName) {', 'async lookupTexLivePackageName(packageName, signal) {\n        ' + stop],
          ['fetch(`${this.proxyUrl}/api/ctan-pkg/${packageName}`);', 'this.fetchPackageResponse(`${this.proxyUrl}/api/ctan-pkg/${packageName}`, signal);'],
          ['const realName = data.contained_in || data.name || packageName;',
            stop + '\n            const realName = data.contained_in || data.name || packageName;'],
          ['        } catch (e) {\n            return packageName;', '        } catch (e) {\n            ' + stop + '\n            return packageName;'],
          ['async fetchTexLivePackage(packageName, tlYear = null) {', 'async fetchTexLivePackage(packageName, tlYear = null, signal) {\n        ' + stop],
          ['const cached = tlYear ? null : await this.loadPackageFromCache(packageName);',
            'const cached = tlYear ? null : await this.loadPackageFromCache(packageName);\n        ' + stop],
          ['response = await fetch(url);', 'response = await this.fetchPackageResponse(url, signal);'],
          ['response = await fetch(`${this.proxyUrl}/api/texlive/${texlivePkg}${yearSuffix}`);\n                        if',
            'response = await this.fetchPackageResponse(`${this.proxyUrl}/api/texlive/${texlivePkg}${yearSuffix}`, signal);\n                        if'],
          ['response = await fetch(`${this.proxyUrl}/api/texlive/${texlivePkg}${yearSuffix}`);\n                }',
            'response = await this.fetchPackageResponse(`${this.proxyUrl}/api/texlive/${texlivePkg}${yearSuffix}`, signal);\n                }'],
          ['this.lookupTexLivePackageName(packageName);', 'this.lookupTexLivePackageName(packageName, signal);'],
          ["        try {\n            if (!response || !response.ok) {\n                this.onLog(`[TEXLIVE] FAILED",
            "        try {\n            " + stop + "\n            if (!response || !response.ok) {\n                this.onLog(`[TEXLIVE] FAILED"],
          ['// Fall back to CTAN for packages not in TexLive 2026\n                return tlYear ? null : this.fetchCtanPackage(packageName);',
            '// Fall back to CTAN for packages not in TexLive 2026\n                return tlYear ? null : this.fetchCtanPackage(packageName, null, signal);'],
          ['let xzData = await response.arrayBuffer();',
            'let xzData = await this.readPackageResponse(response, packageName, signal).arrayBuffer();\n            ' + stop],
          ['await ensureTexliveMounted();\n\n            for (const [tarPath',
            'await ensureTexliveMounted();\n            ' + stop + '\n\n            for (const [tarPath'],
          ['if (!tlYear) await savePackageMeta(packageName, {\n                    notFound: true,',
            'if (!tlYear && !signal) await savePackageMeta(packageName, {\n                    notFound: true,'],
          ["this.onLog(`[TEXLIVE] EXTRACTION ERROR", stop + "\n            this.onLog(`[TEXLIVE] EXTRACTION ERROR"],
          ["this.onLog(`[TEXLIVE] Falling back to CTAN (WARNING: may have older version)...`);\n            return tlYear ? null : this.fetchCtanPackage(packageName);",
            "this.onLog(`[TEXLIVE] Falling back to CTAN (WARNING: may have older version)...`);\n            return tlYear ? null : this.fetchCtanPackage(packageName, null, signal);"],
          ['async fetchCtanPackage(packageName, tlYear = null) {', 'async fetchCtanPackage(packageName, tlYear = null, signal) {\n        ' + stop],
          ['fetch(`${this.proxyUrl}/api/fetch/${packageName}${yearSuffix}`);',
            'this.fetchPackageResponse(`${this.proxyUrl}/api/fetch/${packageName}${yearSuffix}`, signal);'],
          ['fetch(`${this.proxyUrl}/api/fetch/${ctanPkg}${yearSuffix}`);',
            'this.fetchPackageResponse(`${this.proxyUrl}/api/fetch/${ctanPkg}${yearSuffix}`, signal);'],
          ["        try {\n            if (!response || !response.ok) {\n                this.onLog(`CTAN package",
            "        try {\n            " + stop + "\n            if (!response || !response.ok) {\n                this.onLog(`CTAN package"],
          ["this.onLog(`CTAN package ${packageName} not found (404)`);\n                await savePackageMeta",
            "this.onLog(`CTAN package ${packageName} not found (404)`);\n                if (!signal) await savePackageMeta"],
          ["this.onLog(`CTAN fetch failed: ${data.error}`);\n                await savePackageMeta",
            "this.onLog(`CTAN fetch failed: ${data.error}`);\n                if (!signal) await savePackageMeta"],
          ['            const data = await response.json();\n            if (data.error)',
            '            const data = await this.readPackageResponse(response, packageName, signal).json();\n            ' + stop + '\n            if (data.error)'],
          // The CTAN fallback sometimes sends us back to the very archive that just failed.
          ['return this.fetchTexLivePackage(data.texlivePackage, tlYear);',
            'return data.texlivePackage === packageName ? null : this.fetchTexLivePackage(data.texlivePackage, tlYear, signal);'],
          ['await ensureTexliveMounted();\n            for (const [path, info]',
            'await ensureTexliveMounted();\n            ' + stop + '\n            for (const [path, info]'],
          ["this.onLog(`CTAN fetch error: ${e.message}`);\n            await savePackageMeta",
            stop + "\n            this.onLog(`CTAN fetch error: ${e.message}`);\n            if (!signal) await savePackageMeta"],
          ['const { concurrency = 1 } = options;', 'const { concurrency = 1, signal } = options;\n        ' + stop],
          ['const realPkg = await this.lookupPackageForFile(pkgName + ext);',
            'const realPkg = await this.lookupPackageForFile(pkgName + ext);\n                    ' + stop],
          // An exact .sty match wins over unrelated .def/.cfg names (physics.sty vs circ's physics.def).
          ['if (realPkg && realPkg !== pkgName) { container = realPkg; break; }',
            'if (realPkg) { container = realPkg; break; }'],
          ['const cached = await this.loadPackageFromCache(container);',
            'const cached = await this.loadPackageFromCache(container);\n            ' + stop],
          ['const chunk = toFetch.slice(i, i + concurrency);', stop + '\n            const chunk = toFetch.slice(i, i + concurrency);'],
          ['const result = await this.fetchPackage(container);', 'const result = await this.fetchPackage(container, { signal });'],
          ['            for (const res of results) {', '            ' + stop + '\n            for (const res of results) {'],
          ['    async loadFileToPackageIndex() {', `    readPackageResponse(response) { return response; }

    async fetchPackageResponse(url, signal) {
        ${stop}
        const response = await fetch(url, { signal });
        ${stop}
        return response;
    }

    async loadFileToPackageIndex() {`],
          ['            if (cached) {\n                if (cached.notFound)',
            '            ' + stop + '\n            if (cached) {\n                if (cached.notFound)'],
        ]);
      }
      if (address.endsWith('/@siglum/engine/src/bundles.js')) {
        const packagePath = "import { normalizeProjectPath } from './project-paths.js';";
        const directScan = "    checkPackages(source, engine = 'xelatex') {";
        const scanFile = '        const scanSource = (text) => {';
        const localPackage = "const isLocal = (pkg) => [...(extensions.get(pkg) || ['.sty'])].every(extension => {";
        const scanCommands = '            this._addSourceCommandPackages(text, packages);';
        const expandPackages = '        const expanded = new Set(packages);';
        const extraBundles = '        const additionalBundles = this.resolveBundles(externalPackages, engine)';
        const scanFonts = '    const scan = (text) => {';
        const readCache = '        const cached = await getBundleFromCache(this.cachePrefix + bundleName);';
        const decode = '        const decompressed = await decompress(compressed, format);';
        const publish = 'saveBundleToCache(this.cachePrefix + bundleName, decompressed);';
        const check = '\n        signal?.throwIfAborted();';
        const pgfplotsLuaDependency = pinnedTexLiveArchives.pgfplots === '86e6c635020970b292fecaf81d972452c0a75abecd0933db8ec27ee8f7174f9c';
        return siglumSource(source, [
          // Mask comments and printed examples only while planning package and font archives.
          [packagePath, packagePath + "\nimport { codeForPackagePrescan } from '/src/latex/texPackagePrescan.js';" +
            "\nimport { latinModernType1Pin } from '/src/latex/runtime-config.js';" +
            "\nimport { computerModernPin, fetchComputerModernBundle, fetchLatinModernType1, matchesLatinModernType1 } from '/src/latex/runtimeBundleIntegrity.js';"],
          [directScan, directScan + '\n        source = codeForPackagePrescan(source);'],
          [scanFile, scanFile + '\n            text = codeForPackagePrescan(text);'],
          [scanFonts, scanFonts + '\n        text = codeForPackagePrescan(text);'],
          [localPackage, "const isLocal = (pkg, requestedExtensions = extensions.get(pkg) || ['.sty']) => [...requestedExtensions].every(extension => {"],
          [scanCommands, scanCommands + '\n            return docclassMatch && !text.slice(0, docclassMatch.index).trim() ? docclassMatch[1] : null;'],
          ['        scanSource(source);', '        const mainClass = scanSource(source);'],
          [expandPackages, (pinnedTexLiveArchives.biblatex && pinnedTexLiveArchives.logreq ? `        // The pinned BibLaTeX style requires logreq before selecting a backend.
        if (extensions.get('biblatex')?.has('.sty') && !isLocal('biblatex', ['.sty'])) {
            addPackage('logreq', '.sty');
        }
` : '') + expandPackages],
          [extraBundles, `        // Resolve the stock class dependencies as bundles before the first pass.
        const beamerDependencies = [];
        if (mainClass === 'beamer' && !isLocal('beamer', ['.cls'])) {
            // beamerbasemodes.sty loads etoolbox. The class itself loads hyperref.
            if (!isLocal('beamerbasemodes', ['.sty']) && !isLocal('etoolbox', ['.sty'])) beamerDependencies.push('etoolbox');
            if (!isLocal('hyperref', ['.sty'])) beamerDependencies.push('hyperref');
        }
        const additionalBundles = this.resolveBundles([...externalPackages, ...beamerDependencies], engine)`],
          // natbib mentions citeref in an ordering error. It does not load it.
          ["if (!dep || dep.startsWith('#') || dep.startsWith('\\\\')) continue;",
            "if (!dep || dep.startsWith('#') || dep.startsWith('\\\\') || (pkg === 'natbib' && dep === 'citeref')) continue;\n" +
            // TeX reports either package as missing if an option really loads it.
            "                if (pkg === 'algorithm2e' && (dep === 'endfloat' || dep === 'tocbibind')) continue;" +
            (pgfplotsLuaDependency ? "\n                // The pinned PGFPlots style checks for directlua before requiring luatexbase.\n" +
              "                if (engine === 'pdflatex' && pkg === 'pgfplots' && dep === 'luatexbase') continue;" : '')],
          ['    async loadBundle(bundleName) {', '    async loadBundle(bundleName, signal) {' + check +
            '\n        const pinned = bundleName === latinModernType1Pin.name;' +
            '\n        const cmPin = computerModernPin(bundleName);'],
          [readCache + '\n        if (cached) {', readCache +
            '\n        const usable = cached && (!pinned || await matchesLatinModernType1(cached))' +
            ' && (!cmPin || await matchesLatinModernType1(cached, cmPin));' + check + '\n        if (usable) {'],
          ['        const response = await fetch(url);', `        let decompressed;
        if (pinned) {
            decompressed = await fetchLatinModernType1(url, signal, (bytes) => { this.bytesDownloaded += bytes; });
        } else if (cmPin) {
            decompressed = await fetchComputerModernBundle(url, cmPin, signal, (bytes) => { this.bytesDownloaded += bytes; });
        } else {
            const response = await fetch(url, { signal });`],
          ['        const compressed = await response.arrayBuffer();', '        const compressed = await response.arrayBuffer();' + check],
          [decode, '            decompressed = await decompress(compressed, format);\n        }' + check],
          [publish, 'saveBundleToCache(this.cachePrefix + bundleName, decompressed, signal);'],
        ]);
      }
      if (address.endsWith('/@siglum/engine/src/storage.js')) {
        const save = 'export async function saveBundleToCache(bundleName, data) {\n    try {\n        if (!await ensureBundleCacheMounted()) return false;';
        const write = "        await fs.writeBinary(\`/bundle-cache/bundles/\${bundleName}.data\`, new Uint8Array(buffer));";
        return siglumSource(source, [
          // The worker already reads OPFS at bundle-cache/bundles. Reuse that
          // namespace without changing the existing IndexedDB fallback.
          ["import { fileSystem } from '@siglum/filesystem';", "import { fileSystem, getBackend } from '@siglum/filesystem';"],
          ["            await fs.mountAuto('/bundle-cache');\n            bundleCacheMounted",
            "            const shared = (await getBackend('auto')).name === 'opfs';\n" +
            "            const options = shared ? { namespace: 'bundle-cache' } : {};\n" +
            "            await fs.mountAuto('/bundle-cache', options);\n            bundleCacheMounted"],
          ["                    await fs.mountAuto('/bundle-cache');", "                    await fs.mountAuto('/bundle-cache', options);"],
          [save, 'export async function saveBundleToCache(bundleName, data, signal) {\n    try {\n        if (signal?.aborted) return false;\n        if (!await ensureBundleCacheMounted() || signal?.aborted) return false;'],
          [write, '        if (signal?.aborted) return false;\n' + write],
        ]);
      }
    },
    configResolved(config) {
      // These handlers run before Vite removes the public base from the request.
      const base = config.base.startsWith('/') ? config.base : '/';
      releaseRoute = path.posix.join(base, releasePath);
      spellingRoute = path.posix.join(base, spellingDirectory);
      engineRoute = path.posix.join(base, 'engines/latex');
      fontRoute = path.posix.join(base, publicFontDirectory);
      publicDir = config.publicDir;
      building = config.command === 'build';
      siteOutput = path.resolve(config.root, config.build.outDir);
      output = path.join(siteOutput, 'latex/runtime/releases', release);
      spellingOutput = path.join(siteOutput, spellingDirectory);
      engineOutput = path.join(siteOutput, 'engines/latex');
      dependencies = path.resolve(config.root, 'node_modules');
    },
    async buildStart() {
      if (!building) return;
      const { runtimeDir } = await loadRuntime();
      const unavailable = await unavailablePublicFonts(runtimeDir, publicDir);
      publicFontsReady = unavailable.length === 0;
      if (publicFontsReady) return;
      const message = 'Run npm run latex:assets to prepare missing or invalid template fonts: ' + unavailable.join(', ');
      if (strictPublicFonts) this.error(message);
      else this.warn(message);
    },
    async configureServer(server) {
      server.middlewares.use(spellingRoute, (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].slice(1);
        if (!Object.hasOwn(spellingFiles, name)) return next();
        return sendAsset(req, res, next, path.join(dependencies, spellingFiles[name]));
      });
      const { biberDataSidecar, legacyBiberDataSidecar, biberModule, biberStaticModule, biberModuleSource, compressedBiberData,
        compilerWorkerSource, computerModernTierFile, preparedComputerModernTier, runtimeDir, runtimeFiles } = await loadRuntime();
      server.middlewares.use(fontRoute, (req, res, next) => {
        const source = publicFontDirectory + (req.url ?? '').split('?')[0];
        if (!runtimePublicFontAssets.has(source) || bundledPublicFontSources.has(source) ||
          (req.method !== 'GET' && req.method !== 'HEAD')) return next();
        return sendAsset(req, res, () => {
          res.statusCode = 503;
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Run npm run latex:assets to prepare the template font assets.');
        }, path.join(runtimeDir, source));
      });
      const allowed = await runtimeFiles();
      if (!allowed) return;
      server.middlewares.use(releaseRoute, async (req, res, next) => {
        const name = req.url.split('?')[0].slice(1).replace(/^bundles\/(?=(?:file-to-package|font-name-to-package|font-file-to-package)\.json$)/, '');
        if (name === biberDataSidecar || name === legacyBiberDataSidecar || name === computerModernTierFile) {
          try {
            const data = name === computerModernTierFile
              ? (await preparedComputerModernTier()).archive
              : await compressedBiberData({ legacy: name === legacyBiberDataSidecar });
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Content-Length', String(data.byteLength));
            res.end(req.method === 'HEAD' ? undefined : data);
          } catch (error) { next(error); }
          return;
        }
        if (runtimeWorkers.includes(name) || name === biberModule || name === biberStaticModule) {
          try {
            res.setHeader('Content-Type', 'text/javascript');
            res.end(await (runtimeWorkers.includes(name) ? compilerWorkerSource(name) : biberModuleSource(name === biberStaticModule)));
          } catch (error) { next(error); }
          return;
        }
        if (!Object.hasOwn(allowed, name)) { res.statusCode = 404; res.end(); return; }
        return sendAsset(req, res, next, path.join(runtimeDir, name));
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use(engineRoute, (req, res, next) => {
        const name = req.url.split('?')[0].slice(1);
        if (!/^glyphtex-\d+\.\d+\.\d+(?:-sync\d+)?\/(?:[\w-]+|packs\/pack-[\w-]+)\.tar\.gz$/u.test(name)) return next();
        // The compiler verifies and unpacks these gzip files itself.
        return sendAsset(req, res, next, path.join(engineOutput, name));
      });
      server.middlewares.use(releaseRoute, (req, res, next) => {
        const name = req.url.split('?')[0].slice(1);
        // Siglum decodes these archives and reads ranges in the compressed bytes.
        if (!/^[\w-]+\.data\.gz$/.test(name)) return next();
        return sendAsset(req, res, next, path.join(output, name));
      });
    },
    transformIndexHtml: { order: 'post', handler: offlineDocumentTags },
    async writeBundle() {
      if (spellingOutput) await publishSpelling(spellingOutput, dependencies);
      if (!output) return;
      const { publishRuntime, runtimeDir } = await loadRuntime();
      if (publicFontsReady) await publishPublicFonts(runtimeDir, siteOutput);
      if (!await publishRuntime(output)) {
        this.warn('TeX runtime is absent. Run npm run latex:assets before producing a LaTeX release.');
      }
    },
  };
}
