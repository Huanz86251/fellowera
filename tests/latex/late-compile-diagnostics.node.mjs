import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { webLocales } from '../../src/app/web-locales.js';
import { busytexDiagnosticLogWorkerSource, readBusytexDiagnosticLog } from '../../tools/busytex-diagnostic-log.mjs';
import { compilerWorkerSource, runtimeFiles } from '../../tools/latex-runtime.mjs';
import { collectedCompileDiagnostics, diagnostics } from '../../src/latex/diagnostics.js';
import { selectSavedCompileReportDiagnostics } from '../../src/latex/compileReportDiagnostics.js';
import { busytexDiagnosticLogBytes, busytexDiagnosticProjectionBytes, runtimeRelease, runtimeWorkers } from '../../src/latex/runtime-config.js';

const fontWarning = "pdfTeX warning: /bin/busytex (file /texlive/texmf-dist/texmf-var/fonts/map/pdftex/updmap/pdftex.map): fontmap entry for `cmr10' already exists, duplicates ignored";
const first = '/main.tex:23: Missing $ inserted.\n<inserted text>\n                $\nl.23 \\par\n';
const later = '/main.tex:41: Undefined control sequence.\nl.41 \\citep\n           {sample2026}\n';

const source = ['\\documentclass{article}', '\\begin{document}', ...Array(19).fill('% Independent source line'),
  'Measured value $n', '\\par', ...Array(17).fill('% Independent source line'), '\\citep{sample2026}', '\\end{document}', ''].join('\n');
const project = { engine: 'pdflatex', main: 'main.tex', files: { 'main.tex': source } };
const issues = diagnostics({ success: false, log: first }, project);
const failure = { project, anchor: issues[0], issues };

function readLog(raw, { engine = 'pdflatex', clock = () => 0, read } = {}, reader = readBusytexDiagnosticLog) {
  const bytes = Buffer.from(raw);
  const requests = [];
  const fs = {
    stat: () => ({ size: bytes.length }),
    open: () => 1,
    close() {},
    read(stream, output, start, count, from) {
      requests.push({ count, from });
      read?.();
      return bytes.copy(output, start, from, from + count);
    },
  };
  return { result: reader(fs, 'main.log', {}, engine, clock), requests, bytes };
}

test('keeps the raw prefix and recovers the authored line 41 between native font-map warning blocks', async () => {
  assert.equal(source.trimEnd().split('\n').length, 42);
  const warning = fontWarning + '\n\n\n';
  // Inputs mirror the two real native authored records and the pinned browser runtime's warning signature.
  const transcript = first + warning.repeat(4_800) + later + warning.repeat(4_900);
  const workerRead = runInNewContext(busytexDiagnosticLogWorkerSource + '\nreadBusytexDiagnosticLog', { TextDecoder, TextEncoder, Uint8Array });
  const { result, requests, bytes } = readLog(transcript, {}, workerRead);
  const raw = bytes.subarray(0, busytexDiagnosticLogBytes).toString('utf8');
  assert.equal(result.log, raw);
  assert.equal(result.logTruncated, true);
  assert.equal(result.projection.truncated, false);
  assert.ok(requests.slice(1).every(({ count }) => count <= 16 * 1024));
  assert.ok(!raw.includes(later) && !transcript.slice(-64 * 1024).includes(later));
  assert.ok(result.projection.log.includes(later));

  const readback = collectedCompileDiagnostics(failure, { ...result, exitCode: 1 });
  assert.equal(readback.limited, false);
  assert.equal(readback.log, raw);
  assert.equal(readback.logTruncated, true);
  assert.deepEqual(selectSavedCompileReportDiagnostics(readback.issues, project), [
    { severity: 'error', message: 'Missing $ inserted.', path: 'main.tex', line: 23,
      possibleCause: { kind: 'unclosed-inline-math', line: 22 } },
    { severity: 'error', message: 'Undefined control sequence.', path: 'main.tex', line: 41,
      commandLocation: { command: '\\citep', offset: source.indexOf('\\citep') } },
  ]);

  const older = collectedCompileDiagnostics(failure, { exitCode: 1, log: raw, logTruncated: true });
  assert.equal(older.limited, true);
  assert.deepEqual(older.issues.map(({ line }) => line), [23]);
});

test('uses raw-only fallback when capped warning noise is absent or belongs to another engine', () => {
  const nowrap = fontWarning.replace('/bin/busytex', 'unrelated');
  for (const [transcript, engine] of [[first + nowrap.repeat(6_000), 'pdflatex'],
    [first + (fontWarning + '\n').repeat(6_000), 'lualatex'], [first + fontWarning, 'pdflatex']]) {
    const { result, requests } = readLog(transcript, { engine });
    assert.equal(result.projection, undefined);
    assert.equal(requests.length, 1);
  }

  let reads = 0;
  const { result } = readLog(first + (fontWarning + '\n').repeat(6_000), {
    read() { if (++reads > 1) throw new Error('Supplemental read failed'); },
  });
  assert.equal(result.logTruncated, true);
  assert.ok(result.log.startsWith(first));
  assert.equal(result.projection, undefined);
});

test('bounds supplemental bytes, physical lines and clock work with explicit partial results', () => {
  const warning = fontWarning + '\n';
  const scannerLimit = 2 * 1024 * 1024;
  const inputs = [
    [first + warning.repeat(20_000), () => 0, 0],
    [first + warning.repeat(4_000) + '\n'.repeat(70_000), () => 0, 0],
    [first + warning.repeat(4_000) + ('Technical nonmatching record.\n').repeat(12_000), () => 0, 0],
    [first + warning.repeat(8_000), (() => { let t = 0; return () => (t += 18); })(), 2],
    [first + warning.repeat(4_000) + 'x'.repeat(80_000), () => 0, 0],
  ];
  for (const [transcript, clock, maxReads] of inputs) {
    const { result, requests } = readLog(transcript, { clock });
    assert.equal(result.projection.truncated, true);
    assert.ok(Buffer.byteLength(result.projection.log) <= busytexDiagnosticProjectionBytes);
    const additional = requests.slice(1);
    assert.ok(additional.reduce((sum, { count }) => sum + count, 0) <= scannerLimit);
    assert.ok(additional.length <= (maxReads || scannerLimit / (16 * 1024)));
    assert.ok(result.projection.log.split('\n').length <= 65_537);
    assert.ok(result.projection.log.endsWith('\n'));
    assert.equal(collectedCompileDiagnostics(failure, { ...result, exitCode: 1 }).limited, true);
  }
});

test('keeps UTF-8, exact physical boundaries, and unrelated font messages', () => {
  const fill = 'z'.repeat((16 * 1024) - Buffer.byteLength(first) - 2) + '\n';
  const unknown = '/main.tex:20: 边界字符 token\n';
  const author = 'Output from the source\r' + fontWarning + '\n';
  const ordinary = fontWarning.replace('/texlive/texmf-dist/texmf-var/fonts/map/pdftex/updmap/pdftex.map', '/project/own.map') + '\r\n';
  const transcript = first + fill + unknown + author + ordinary + (fontWarning + '\r\n').repeat(4_000) + later;
  const { result } = readLog(transcript);
  assert.ok(result.projection.log.includes(unknown + author + ordinary + '\r\n'));
  assert.ok(result.projection.log.includes(later));
  assert.ok(!result.projection.log.includes('\ufffd'));
});

test('keeps only in-file, directly located projected errors and requires the original failure anchor', () => {
  const raw = first + '/main.tex:39: Captured earlier.\n';
  const projection = { log: first + later + '/runtime/main.tex:40: Outside project.\n' +
    '/main.tex:999: Outside file.\n! Guessed source.\nl.40 % source\n', truncated: false };
  const result = collectedCompileDiagnostics(failure, { exitCode: 1, log: raw, logTruncated: true, projection });
  assert.deepEqual(result.issues.map(({ line }) => line), [23, 39, 41]);
  const unrelated = collectedCompileDiagnostics(failure, { exitCode: 1, log: raw, logTruncated: true,
    projection: { log: later, truncated: false } });
  assert.equal(unrelated.limited, true);
  assert.deepEqual(unrelated.issues.map(({ line }) => line), [23, 39]);
});

test('recovers a verified first error beyond a truncated font warning prefix', () => {
  const { result } = readLog((fontWarning + '\n').repeat(4_900) + first + later);
  assert.equal(result.log.includes(first), false);
  const reviewed = collectedCompileDiagnostics(failure, { ...result, exitCode: 1 });
  assert.deepEqual(reviewed.issues.map(({ line }) => line), [23, 41]);
  for (const changed of [{ logTruncated: false }, { projection: { log: later } }]) {
    assert.equal(collectedCompileDiagnostics(failure, { ...result, ...changed, exitCode: 1 }).status, 'unavailable');
  }
});

test('emits a standalone classic worker reader through the Vite module runner', async (t) => {
  const { createServer } = await import('vite');
  const cacheDir = await mkdtemp(join(tmpdir(), 'fellowera-classic-worker-test-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    root: fileURLToPath(new URL('../..', import.meta.url)), configFile: false, cacheDir,
    server: { middlewareMode: true, watch: null },
  });
  try {
    const { busytexDiagnosticLogWorkerSource: generated } = await server.ssrLoadModule('/tools/busytex-diagnostic-log.mjs');
    const workerRead = runInNewContext(generated + '\nreadBusytexDiagnosticLog', { TextDecoder, TextEncoder, Uint8Array });
    const transcript = first + (fontWarning + '\n').repeat(4_900) + later;
    const { result, bytes } = readLog(transcript, {}, workerRead);
    assert.equal(result.log, bytes.subarray(0, busytexDiagnosticLogBytes).toString('utf8'));
    assert.ok(result.projection?.log.includes(later));
  } finally { await server.close(); }
});

test('preserves published worker bytes across the Vite config loaders', async (t) => {
  if (!await runtimeFiles()) return t.skip('Prepare the pinned runtime with npm run latex:assets to compare full worker artifacts.');
  const { loadConfigFromFile } = await import('vite');
  const folder = await mkdtemp(join(tmpdir(), 'fellowera-compile-identity-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const plugin = new URL('../../tools/latex-runtime-vite.mjs', import.meta.url);
  const shadow = new URL('../../tools/busytex-diagnostic-log.mjs', import.meta.url);
  const dictionaries = webLocales.map(locale => locale.id).filter(id => id !== 'en' && id !== 'zh');
  const sourceChunks = [...dictionaries, 'latex', 'review-evidence-archive', 'LatexEvidence', 'EvidenceRevisionDelivery', 'EvidenceWorkbench',
    'workbook', 'compiler', 'MathPalette', 'FormulaPreview', 'VisualMathEditor'];
  const chunkFiles = Object.fromEntries(sourceChunks.map((name) => {
    const fileName = 'assets/' + name + '.js';
    return [fileName, { name, fileName, type: 'chunk', isDynamicEntry: name !== 'latex', imports: [],
      viteMetadata: { importedCss: [] }, code: 'latex/runtime/workers/' + (name === 'compiler' ? 'tectonic' : name) + '.worker-XyZ12345.js' }];
  }));
  chunkFiles['assets/compiler.js'].code += ' latex/runtime/workers/biber.worker-XyZ12345.js';
  const published = {
    'strata-compiler-v26.js': '5c0459a9e42664c8aa2fd01697885a1564c7762d15ed1763f6793f0b2d3e408b',
    'strata-compiler-v24.js': 'b4def61e53813055b47588fad54e720e69062b1b2324f2e59206dd38d993e28d',
    'strata-compiler-v18.js': '17a4f1a9597f65493b497901203dfb1e6070349c3bf8dd34c3930e31cc486a23',
    'strata-compiler-v19.js': 'f66ed7cf5b631fe12c726a41ba28d07b91462d8e0bceed826bf0a56381567480',
  };
  const sources = new Map();
  for (const name of runtimeWorkers) sources.set(name, await compilerWorkerSource(name));
  for (const loader of ['bundle', 'runner', 'native']) {
    await t.test(loader, async () => {
      const file = join(folder, `vite.${loader}.config.mjs`);
      const specifier = (url) => JSON.stringify(loader === 'native' ? url.href : fileURLToPath(url));
      await writeFile(file, `import { latexRuntimeAssets } from ${specifier(plugin)};
import { readBusytexDiagnosticLog } from ${specifier(shadow)};
const log = 'config probe';
export default { probe: [log, readBusytexDiagnosticLog.name], plugins: [latexRuntimeAssets()] };\n`);
      const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, file, folder, undefined, undefined, loader);
      assert.deepEqual(config.probe, ['config probe', 'readBusytexDiagnosticLog']);
      const [runtime] = config.plugins;
      runtime.configResolved({ root: folder, base: '/', build: { outDir: 'dist' } });
      const tags = await runtime.transformIndexHtml.handler('<head></head>', {
        path: '/latex/index.html', chunk: chunkFiles['assets/latex.js'], bundle: chunkFiles,
      });
      const dictionaryTags = tags.filter(({ attrs }) => attrs.name.startsWith('strata-latex-offline-locale-'));
      assert.equal(dictionaryTags.length, dictionaries.length);
      for (const id of dictionaries) {
        const tag = dictionaryTags.find(({ attrs }) => attrs.name === 'strata-latex-offline-locale-' + id);
        assert.equal(tag.attrs.content, '../assets/' + id + '.js');
      }
      const shared = tags.find(({ attrs }) => attrs.name === 'strata-latex-offline-translation');
      assert.equal(shared, undefined);
      const offlineCompiler = tags.find(({ attrs }) => attrs.name === 'strata-latex-offline-compiler');
      assert.ok(offlineCompiler.attrs.content.includes('../latex/runtime/releases/' + runtimeRelease + '/' + runtimeWorkers[0]));
      assert.ok(offlineCompiler.attrs.content.split(' ').includes('../latex/runtime/workers/biber.worker-XyZ12345.js'));
      const routes = new Map();
      await runtime.configureServer({ middlewares: { use: (route, handler) => routes.set(route, handler) } });
      const handle = routes.get('/latex/runtime/releases/' + runtimeRelease);
      assert.equal(typeof handle, 'function');
      for (const [name, source] of sources) {
        let served;
        await handle({ url: '/' + name }, { setHeader() {}, end: (data) => { served = data; } }, assert.ifError);
        assert.ok(served === source, name + ' differs from the independently generated worker');
        if (published[name]) assert.equal(createHash('sha256').update(served).digest('hex'), published[name], name);
      }
    });
  }
});

test('the first BusyTeX compile waits for worker storage detection before selecting offline fonts', async () => {
  const source = await compilerWorkerSource();
  const start = source.indexOf("case 'init':");
  const end = source.indexOf("case 'generate-format':", start);
  assert.ok(start >= 0 && end > start);
  const handler = source.slice(start, end);
  for (const available of [true, false]) {
    const probe = Promise.withResolvers();
    const events = [];
    const state = {
      operationQueue: Promise.resolve(), canUseWorkerOPFS: false, globalModuleUsed: false,
      detectWorkerOPFS: () => probe.promise, initBusyTeX: async () => ({}), workerLog() {},
      self: { postMessage(message) { events.push(message.type); } },
      handleCompile() { events.push(state.canUseWorkerOPFS ? 'worker-cache' : 'host-fallback'); },
    };
    runInNewContext('for (const msg of [{type:"init"},{type:"compile"}]) { switch (msg.type) {' + handler + '} }', state);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['ready']);
    probe.resolve(available);
    await state.operationQueue;
    assert.deepEqual(events, ['ready', available ? 'worker-cache' : 'host-fallback']);
  }
});

test('the BusyTeX queue releases only spent instances before the next job, including after early termination', async () => {
  const source = await compilerWorkerSource();
  const start = source.indexOf("case 'compile':");
  const end = source.indexOf("case 'generate-format':", start);
  assert.ok(start >= 0 && end > start);
  const queue = source.slice(start, end);
  const history = [];
  const state = {
    operationQueue: Promise.resolve(), globalModule: 'prewarmed', globalModuleUsed: false,
    destroyModule(instance) { history.push(['destroy', instance]); },
    workerLog() {},
    self: { postMessage({ id, success }) { history.push(['failed', id, success]); } },
    async handleCompile({ id }) {
      history.push(['start', id, state.globalModule]);
      if (id === 1) return;
      state.globalModule = 'used-' + id;
      state.globalModuleUsed = true;
      if (id === 2) throw new Error('compile failed');
      await Promise.resolve();
      history.push(['output', id]);
    },
  };
  runInNewContext('for (const msg of [{id:1},{id:2},{id:3}]) { switch ("compile") {' + queue + '} }', state);
  await state.operationQueue;
  assert.deepEqual(history, [
    ['start', 1, 'prewarmed'], ['start', 2, 'prewarmed'], ['destroy', 'used-2'], ['failed', 2, false],
    ['start', 3, null], ['output', 3], ['destroy', 'used-3'],
  ]);
  assert.equal(state.globalModule, null);
  assert.equal(state.globalModuleUsed, false);
});
