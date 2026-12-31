import assert from 'node:assert/strict';
import { glob, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate, setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { build, loadConfigFromFile } from 'vite';
import { serialWorkerBuilds } from '../tools/serial-worker-builds.mjs';

test('scans both app entries and worker dependencies before opening local documents', async () => {
  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' });
  const expected = new Set(['index.html', 'latex/index.html']);
  for await (const file of glob('src/**/*.worker.js')) expected.add(file);
  const entries = config.optimizeDeps.entries || [];
  for await (const file of glob(entries)) expected.delete(file);
  assert.deepEqual([...expected], [], 'A late worker dependency can reload the page during import or validation');
});

const fixtureFiles = {
  'index.html': '<!doctype html><script type="module" src="/reader.js"></script>',
  'latex/index.html': '<!doctype html><script type="module" src="/latex.js"></script>',
  'reader.js': `import sharedUrl from './shared.worker.js?worker&url';
    globalThis.readerWorkers = [new Worker(sharedUrl, { type: 'module' }),
      new Worker(new URL('./parent.worker.js', import.meta.url), { type: 'module' })];`,
  'latex.js': `globalThis.latexWorkers = [new Worker(new URL('./shared.worker.js', import.meta.url), { type: 'module' }),
    new Worker(new URL('./other.worker.js', import.meta.url), { type: 'module' })];`,
  'shared.worker.js': "self.onmessage = (event) => self.postMessage('shared:' + event.data);",
  'other.worker.js': "self.onmessage = (event) => self.postMessage('other:' + event.data);",
  'parent.worker.js': `const child = new Worker(new URL('./child.worker.js', import.meta.url), { type: 'module' });
    self.onmessage = (event) => child.postMessage(event.data);`,
  'child.worker.js': "self.onmessage = (event) => self.postMessage('child:' + event.data);",
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'strata-vite-workers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(fixtureFiles)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return root;
}

test('keeps the parser export for PDF.js without exposing other worker internals', async t => {
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' });
  const root = await fixture(t);
  const folder = join(root, 'src/pdf');
  await mkdir(folder, { recursive: true });
  for (const name of ['pdf', 'other']) {
    await writeFile(join(folder, name + '.worker.js'), 'export class WorkerMessageHandler {}');
  }
  await writeFile(join(root, 'reader.js'), `
    import parser from './src/pdf/pdf.worker.js?worker&url';
    import other from './src/pdf/other.worker.js?worker&url';
    globalThis.workers = [parser, other];`);
  const { output } = await build({ configFile: false, root, logLevel: 'silent', worker: config.worker,
    build: { write: false, rollupOptions: { input: join(root, 'reader.js') } } });
  for (const name of ['pdf', 'other']) {
    const worker = output.find(item => item.fileName.startsWith('assets/' + name + '.worker-'));
    assert.ok(worker);
    const module = await import('data:text/javascript,' + encodeURIComponent(worker.source));
    assert.deepEqual(Object.keys(module), name === 'pdf' ? ['WorkerMessageHandler'] : []);
  }
});

async function builtWorkers(root, folder, serial) {
  const observation = { active: 0, maxTopLevel: 0, nested: 0 };
  function workerPlugins() {
    let depth;
    return [{
      name: 'test-worker-overlap',
      configResolved(config) {
        depth = config.bundleChain.length;
      },
      async buildStart() {
        if (depth === 1) {
          observation.active++;
          observation.maxTopLevel = Math.max(observation.maxTopLevel, observation.active);
        } else observation.nested++;
        await setTimeout(15);
      },
      closeBundle() {
        if (depth === 1) observation.active--;
      },
    }];
  }
  const outDir = join(root, folder);
  await build({
    configFile: false,
    root,
    base: './',
    logLevel: 'silent',
    build: { outDir, reportCompressedSize: false, rollupOptions: {
      input: { reader: join(root, 'index.html'), latex: join(root, 'latex/index.html') },
    } },
    worker: { format: 'es', plugins: serial ? serialWorkerBuilds(workerPlugins) : workerPlugins },
  });
  const paths = (await readdir(outDir, { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile()).map((item) => join(item.parentPath, item.name).slice(outDir.length + 1)).sort();
  const output = await Promise.all(paths.map(async (path) => [path, await readFile(join(outDir, path))]));
  return { output, ...observation };
}

test('serial Vite worker graphs preserve byte-identical outputs for two entries with shared and nested workers', { timeout: 10_000 }, async (t) => {
  const root = await fixture(t);
  const baseline = await builtWorkers(root, 'baseline', false);
  const queued = await builtWorkers(root, 'queued', true);
  assert(baseline.maxTopLevel > 1);
  assert.equal(queued.maxTopLevel, 1);
  assert.equal(queued.nested, baseline.nested);
  assert(queued.nested > 0);
  assert.equal(baseline.active, 0);
  assert.equal(queued.active, 0);
  assert.deepEqual(queued.output, baseline.output);
  assert(queued.output.some(([path]) => /assets\/child\.worker-[\w-]+\.js$/u.test(path)));
  t.diagnostic(`Peak top-level graphs ${baseline.maxTopLevel} to ${queued.maxTopLevel}. Compared ${queued.output.length} generated files.`);
});

test('a failed top-level worker releases the queue for the same build', { timeout: 5_000 }, async () => {
  const plugins = serialWorkerBuilds(() => []);
  const mainConfig = {};
  const first = plugins()[0];
  const second = plugins()[0];
  first.configResolved({ isWorker: true, mainConfig, bundleChain: ['first'] });
  second.configResolved({ isWorker: true, mainConfig, bundleChain: ['second'] });
  await first.buildStart.handler();
  let started = false;
  const waiting = second.buildStart.handler().then(() => { started = true; });
  await setImmediate();
  assert.equal(started, false);
  first.buildEnd(new Error('An imported worker module could not load.'));
  await waiting;
  assert.equal(started, true);
  first.closeBundle();
  second.closeBundle();
});
