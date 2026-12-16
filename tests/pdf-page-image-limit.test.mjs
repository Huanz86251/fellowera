import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';

test('wires the pinned PDF.js image limit adapter into the real display and worker modules', async () => {
  const configPath = fileURLToPath(new URL('../vite.config.js', import.meta.url));
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configPath, undefined, 'silent', undefined, 'runner');
  const name = 'pdfjs-image-limit';
  const display = config.plugins.find((plugin) => plugin.name === name);
  const worker = config.worker.plugins().find((plugin) => plugin.name === name);
  assert.ok(config.optimizeDeps.exclude.includes('pdfjs-dist/legacy/build/pdf.mjs'));
  const entry = config.resolve.alias.find(({ find }) => find instanceof RegExp && find.test('pdfjs-dist'));
  const installed = fileURLToPath(import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
  assert.ok(entry);
  assert.equal(await realpath(entry.replacement), installed);
  for (const [plugin, name, anchor] of [
    [display, 'pdf.mjs', '  markPoint(opIdx, tag) {}'],
    [worker, 'pdf.worker.mjs', 'Image exceeded maximum allowed size and was removed.'],
  ]) {
    assert.ok(plugin);
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/legacy/build/' + name));
    const source = await readFile(path, 'utf8');
    assert.equal(plugin.transform(source, path + '?worker&url'), undefined);
    assert.match(plugin.transform(source, path), /FellowEra\.ImageLimit/u);
    assert.throws(() => plugin.transform(source.replace(anchor, 'changed upstream'), path), /Recheck the pinned PDF\.js image limit adapter/u);
  }
});
