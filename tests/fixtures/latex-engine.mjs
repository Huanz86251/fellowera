import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { TexEngine, parsePackIndex, resolveMissing, unpackTarGz } from 'glyphtex-engine';
import { compilerInputs } from '../../src/latex/projectPaths.js';
import { glyphtexWasm } from '../../src/latex/runtime-config.js';

export async function localTexCompiler({ upstream = false } = {}) {
  const runtime = 'node_modules/glyphtex-engine/wasm/';
  const wasm = upstream ? runtime + 'tectonic_wasm.wasm' : 'public/' + glyphtexWasm;
  const engine = await TexEngine.load(await readFile(wasm));
  const bundle = await unpackTarGz(await readFile(runtime + 'tectonic-bundle.tar.gz'));
  const index = parsePackIndex(JSON.parse(await readFile(runtime + 'packs/packs-index.json', 'utf8')));
  const installed = new Map();
  return async function compile(files, main = 'main.tex', { retainOutputs = false, discardOutputs = [] } = {}) {
    engine.clearFiles(); if (!retainOutputs) engine.clearOutputs(); engine.addFiles(bundle);
    for (const pack of installed.values()) engine.addFiles(pack.data);
    const working = compilerInputs({ main, files });
    engine.addFiles(working.files);
    const options = { entry: working.main, synctex: true, keepIntermediates: true, haltOnError: true, shellEscape: false, discardOutputs };
    let outcome = engine.compile(options);
    for (let pass = 0; pass < 6 && outcome.missingFiles.length; pass++) {
      const { packs } = resolveMissing(index, outcome.missingFiles, [...installed.values()].map(({ id, hash }) => ({ id, hash })));
      if (!packs.length) break;
      for (const pack of packs) {
        const data = await unpackTarGz(await readFile(runtime + 'packs/pack-' + pack.id + '.tar.gz'));
        installed.set(pack.id, { ...pack, data }); engine.addFiles(data);
      }
      outcome = engine.compile(options);
    }
    assert(['spotless', 'warnings'].includes(outcome.status), outcome.message + '\n' + engine.log());
    const auxiliary = {};
    for (const file of outcome.outputs.filter(({ name }) => name.endsWith('.aux'))) {
      auxiliary[file.name] = new TextDecoder().decode(engine.output(file.name));
    }
    const fullAux = working.main.replace(/\.[^.]+$/, '') + '.aux', rootAux = fullAux.split('/').at(-1);
    const syncFile = outcome.outputs.find(({ kind }) => kind === 'synctex');
    const syncTexData = syncFile ? gunzipSync(engine.output(syncFile.name)).toString('utf8') : '';
    return { pdf: Uint8Array.from(engine.pdf()), log: engine.log(), written: outcome.writtenOutputs, outputs: outcome.outputs,
      referencesAux: { main: Object.hasOwn(auxiliary, fullAux) ? fullAux : rootAux, files: auxiliary, directory: working.directory }, syncTexData };
  };
}
