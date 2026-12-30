// Compare the Office preflight with documents reopened by odfpy.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { convertOffice } from '../../src/app/office/convert-office.js';
import { inspectOffice } from '../../src/app/office/office-input.js';

globalThis.crossOriginIsolated = true;
globalThis.fetch = () => assert.fail('OpenDocument preflight attempted a download');
const cases = await json(stdin);
const errors = [];
let decks = 0, lists = 0, fitted = 0;
for (const { name, language, slides, notes, blocked, fitLanguage } of cases) {
  const file = new File([await readFile(join(argv[2], name))], name);
  if (blocked !== undefined) {
    if (blocked) await assert.rejects(inspectOffice(file), { code: 'odt-list-start' }, name);
    else assert.equal((await inspectOffice(file)).ext, 'odt', name);
    lists++;
    continue;
  }
  const info = await inspectOffice(file);
  assert.equal(info.ext, name.slice(-3), name);
  assert.equal(info.slides, slides, name);
  if ((info.language ?? null) !== language) {
    errors.push(`${name}: expected ${language ?? 'locale fallback'}, got ${info.language ?? 'locale fallback'}`);
  }
  if (fitLanguage) {
    assert.equal((await inspectOffice(file, undefined, '', true)).language, fitLanguage, name);
    fitted++;
  }
  if (!slides) continue;
  // Notes pages are generated on export and never extend the source slide range.
  const abort = new AbortController();
  let confirmations = 0;
  const run = pageRange => convertOffice({
    file, pageRange, includeNotes: notes, signal: abort.signal,
    confirmDownload() { confirmations++; abort.abort(); },
  });
  await assert.rejects(run(String(slides + 1)), { code: 'range' });
  assert.equal(confirmations, 0, name);
  await assert.rejects(run('1-' + slides), { name: 'AbortError' });
  assert.equal(confirmations, 1, name);
  decks++;
}
assert.deepEqual(errors, []);
console.log(`odfpy verified ${lists} list starts, ${cases.length - lists + fitted} document language decisions and ${decks} slide decks.`);
