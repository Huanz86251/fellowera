import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { validateToolCopy, webCopyWithMessages } from '../src/app/tool-copy.js';
import { webLocales } from '../src/app/web-locales.js';
import { webLocaleAssets } from '../tools/web-locale-vite.mjs';

test('keeps the localized entry compact and the complete workspace identical to the audited catalog', async () => {
  const plugin = webLocaleAssets();
  const load = plugin.load.bind({ addWatchFile() {} });
  for (const { id, base } of webLocales) {
    if (id === base) continue;
    const file = fileURLToPath(new URL('../src/app/locales/' + id + '.json', import.meta.url));
    const full = await webCopyWithMessages(id, JSON.parse(await readFile(file, 'utf8')));
    assert.deepEqual(JSON.parse(await load(file + '?workspace')), full, id);
    const source = await load(file + '?entry');
    const entry = validateToolCopy(id, JSON.parse(source));
    assert.ok(gzipSync(source).length < 60_000, id + ' entry exceeds 60 KB');
    for (const key of ['Account', 'Account: {name}', 'Sign in', 'Sign in with Google', 'Online projects']) {
      assert.equal(entry.messages[key], full.messages[key], id + ' ' + key);
    }
    for (const [key, value] of Object.entries(entry.messages)) assert.equal(value, full.messages[key], id + ' ' + key);
    assert.deepEqual({ ...entry, messages: full.messages }, full, id);
  }
});

test('the release config runner can still load entry and workspace chunks after resolving the config', async () => {
  const { loadConfigFromFile } = await import('vite');
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, 'vite.config.js',
    undefined, 'silent', undefined, 'runner');
  const plugin = config.plugins.flat().find(item => item?.name === 'web-locale-assets');
  const load = plugin.load.bind({ addWatchFile() {} });
  const file = fileURLToPath(new URL('../src/app/locales/es-ar.json', import.meta.url));
  const [entry, full] = await Promise.all(['entry', 'workspace'].map(slice => load(file + '?' + slice)));
  assert.ok(entry.length < full.length);
  assert.deepEqual(JSON.parse(entry).tools, JSON.parse(full).tools);
});
