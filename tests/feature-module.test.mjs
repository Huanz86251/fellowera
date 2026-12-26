import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createFeatureLoader, FeatureLoadError } from '../src/shared/feature-module.js';

const featureSource = new URL('../src/shared/feature-module.js', import.meta.url);
const asset = name => new URL(name, featureSource).href;
const nextTask = () => new Promise(setImmediate);

function stylesheetDocument(t) {
  const previous = { document: globalThis.document, window: globalThis.window };
  const links = [];
  class Link extends EventTarget {
    constructor(href) {
      super();
      this.href = href;
      this.isConnected = true;
      this.nonce = 'fixture-nonce';
    }
    cloneNode() { return new Link(this.href); }
    after(link) { links.push(link); }
    remove() { this.isConnected = false; }
  }
  globalThis.document = { head: { querySelectorAll: () => links.filter(link => link.isConnected) } };
  globalThis.window = new EventTarget();
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  });
  return { links, add(href) { links.push(new Link(href)); return links.at(-1); } };
}

test('a canceled caller can rejoin while a slow feature and stylesheet keep loading', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { links, add } = stylesheetDocument(t);
  const parent = new AbortController();
  const release = Promise.withResolvers();
  const tool = { render() {} };
  let starts = 0;
  const load = createFeatureLoader('SlowFeature', ['render'], () => {
    starts++;
    add(asset('SlowFeature-AbCdEfGH.css'));
    return release.promise;
  });
  const canceled = assert.rejects(load(parent.signal), { name: 'AbortError' });
  let settled = false;
  const waiting = load(new AbortController().signal).then(value => { settled = true; return value; });
  await nextTask();
  assert.equal(links.length, 1);
  parent.abort();
  await canceled;
  t.mock.timers.tick(35_000);
  assert.equal(settled, false);

  const resumed = load(new AbortController().signal);
  void resumed.catch(() => {});
  await nextTask();
  assert.equal(starts, 1);
  assert.equal(links.length, 1);
  assert.equal(new URL(links[0].href).search, '');
  links[0].dispatchEvent(new Event('load'));
  release.resolve(tool);
  assert.equal(await waiting, tool);
  assert.equal(await resumed, tool);
  assert.equal(await load(new AbortController().signal), tool);
  assert.equal(starts, 1);
});

test('retries genuinely failed CSS and lets a concurrent replacement finish', async t => {
  const { links, add } = stylesheetDocument(t);
  const original = Promise.withResolvers();
  const addresses = ['Example-FirstAbC.css', 'Example.theme.dark-SecondAB.css'].map(asset);
  const tool = { render() {} };
  let starts = 0;
  const load = createFeatureLoader('Example', ['render'], () => {
    if (++starts !== 1) return Promise.resolve(tool);
    addresses.forEach(add);
    return original.promise;
  });
  const first = assert.rejects(load(new AbortController().signal), error => error instanceof FeatureLoadError &&
    error.cause.message === 'Unable to preload CSS for ' + addresses[0]);
  await nextTask();
  for (const link of links) link.dispatchEvent(new Event('error'));
  original.reject(new Error('Unable to preload CSS for ' + addresses[0]));
  await first;
  const repair = load(new AbortController().signal);
  const refused = assert.rejects(repair, error => error instanceof FeatureLoadError && /stylesheet/.test(error.cause.message));
  let settled = false;
  void repair.catch(() => { settled = true; });
  await nextTask();
  assert.equal(links.length, 4);
  const [firstReplacement, secondReplacement] = links.slice(2);
  for (const [index, link] of [firstReplacement, secondReplacement].entries()) {
    assert.equal(new URL(link.href).pathname, new URL(addresses[index]).pathname);
    assert.ok(new URL(link.href).searchParams.has('strata-retry'));
    assert.equal(link.nonce, links[index].nonce);
  }

  firstReplacement.dispatchEvent(new Event('error'));
  await nextTask();
  assert.equal(settled, false);
  secondReplacement.dispatchEvent(new Event('load'));
  await refused;
  assert.equal(secondReplacement.isConnected, true);
  assert.equal(links[1].isConnected, false);
  const last = load(new AbortController().signal);
  await nextTask();
  assert.equal(links.length, 5);
  const finalReplacement = links.at(-1);
  assert.equal(new URL(finalReplacement.href).pathname, new URL(addresses[0]).pathname);
  assert.notEqual(finalReplacement.href, firstReplacement.href);
  finalReplacement.dispatchEvent(new Event('load'));
  assert.equal(await last, tool);
  assert.equal(starts, 2);
  assert.equal(links[0].isConnected, false);
});

test('a failed dotted entry can use a fresh URL, then returns the cached module', async t => {
  stylesheetDocument(t);
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-feature-module-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile(featureSource, join(directory, 'feature-module.js'));
  await copyFile(new URL('../src/shared/site-recovery.js', import.meta.url), join(directory, 'site-recovery.js'));
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  const entry = join(directory, 'zip.js-DtWJXHM1.js');
  await writeFile(entry, 'export default function render() { return import.meta.url; }\n');
  const { createFeatureLoader: create, FeatureLoadError: Failure } = await import(pathToFileURL(join(directory, 'feature-module.js')));
  const error = new TypeError('Failed to fetch dynamically imported module: ' + pathToFileURL(entry).href);
  let starts = 0;
  const load = create('zip.js', ['default'], () => {
    starts++;
    return Promise.reject(error);
  });
  await assert.rejects(load(new AbortController().signal), failure => failure instanceof Failure && failure.cause === error);
  const module = await load(new AbortController().signal);
  const loaded = new URL(module.default());
  assert.equal(loaded.pathname, pathToFileURL(entry).pathname);
  assert.ok(loaded.searchParams.has('strata-retry'));
  assert.equal(await load(new AbortController().signal), module);
  assert.equal(starts, 1);
});

test('malformed chunk names never replace the original importer on retry', async t => {
  stylesheetDocument(t);
  const signal = new AbortController().signal;
  const tool = { render() {} };
  for (const file of [
    '.zip.js-DtWJXHM1.js', 'zip..js-DtWJXHM1.js', 'zip.js.-DtWJXHM1.js',
    'zip.js-DtWJXHM.js', 'zip.js-DtWJXHM12.js', 'zip.js-DtWJXHM1.css',
  ]) {
    const error = new TypeError('Failed to fetch dynamically imported module: ' + asset(file));
    let starts = 0;
    const load = createFeatureLoader(file.split('-')[0], ['render'], () =>
      ++starts === 1 ? Promise.reject(error) : Promise.resolve(tool));
    await assert.rejects(load(signal), failure => failure instanceof FeatureLoadError && failure.cause === error);
    assert.equal(await load(signal), tool, file);
  }
});
