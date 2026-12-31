import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { create } from 'fontkit';
import { loadOfficeFonts } from '../src/app/office/office-fonts.js';

test('Office uses the same verified, first-party font set for every document', async (context) => {
  const { signal } = new AbortController();
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('FellowEraSymbols-Regular.ttf')) {
      assert.equal(url, './engines/office-fonts/FellowEraSymbols-Regular.ttf');
    } else assert.match(url, /^\.\/engines\/pdf-edit\/NotoSans[A-Za-z]+-Regular\.(?:otf|ttf)$/u);
    const bytes = await readFile(new URL('../public/' + url, import.meta.url));
    assert.deepEqual(options, {
      mode: 'same-origin', credentials: 'omit', redirect: 'error', signal,
      integrity: 'sha256-' + createHash('sha256').update(bytes).digest('base64'),
    });
    return new Response(bytes);
  });
  const fonts = await loadOfficeFonts({ signal });
  const faces = fonts.map(({ data }) => create(data));
  assert.equal(new Set(fonts.map(({ filename }) => filename)).size, fonts.length);
  for (const char of '汉字東京あア한글हिन्दीবাংলাไทยதமிழ்📝📅👋🌐⌭⎓⏻␤') {
    assert.ok(faces.some(face => face.hasGlyphForCodePoint(char.codePointAt(0))), char);
  }
});

test('Office stops before loading fonts when cancelled and rejects missing assets', async (context) => {
  const request = context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(loadOfficeFonts({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(request.mock.callCount(), 0);
  await assert.rejects(loadOfficeFonts(), /local Office fonts/u);
});
