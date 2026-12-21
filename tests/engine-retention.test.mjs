import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { glyphtexRuntime } from '../src/latex/runtime-config.js';

test('publish only the current GlyphTeX engine and one compatibility release', () => {
  const current = glyphtexRuntime.split('/').at(-2);
  const match = /^(.*-sync)(\d+)$/.exec(current);
  assert.ok(match, 'Review the retention policy when the release naming changes');
  const previous = match[1] + (Number(match[2]) - 1);
  const versions = readdirSync(new URL('../public/engines/latex/', import.meta.url))
    .filter(name => /^glyphtex-.*-sync/.test(name));
  assert.deepEqual(versions.sort(), [current, previous].sort());
});
