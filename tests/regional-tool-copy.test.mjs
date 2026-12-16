import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { baseToolCopy, searchPublicToolPages, siteBrand, toolPageMetadata, validateToolCopy } from '../src/app/tool-copy.js';
import { webLocales } from '../src/app/web-locales.js';
import { publicLatexCopy } from '../src/latex/public-entry.js';

const copies = new Map(webLocales.map(({ id, base }) => [id, id === base ? baseToolCopy(id) :
  validateToolCopy(id, JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')))]));

test('keeps public directory, tool and LaTeX editor titles distinct across locales', () => {
  const owners = new Map();
  function check(title, page) {
    const key = title.normalize('NFC').trim().replace(/\s+/gu, ' ');
    assert.ok(!owners.has(key), page + ' repeats the title of ' + owners.get(key) + ' (' + title + ')');
    owners.set(key, page);
  }
  for (const [id, copy] of copies) {
    for (const tool of [null, ...Object.keys(copy.tools)]) {
      check(toolPageMetadata(tool, copy).title, id + '/' + (tool ?? 'home'));
    }
    check(publicLatexCopy(id).heading + ' | ' + siteBrand, id + '/latex');
  }
});

test('uses regional examples in the CSV guides and retains familiar search phrases', () => {
  for (const [id, currency, example] of [
    ['es-es', '€', '08001'], ['es-ar', '$', 'legajo'],
    ['pt-pt', '€', '1000-001'], ['pt-br', 'R$', 'CEP'],
  ]) {
    const { tools } = copies.get(id);
    assert.ok(tools['csv-viewer'].slice(2).join(' ').includes(currency), id);
    assert.ok(tools['csv-to-excel'].slice(2).join(' ').includes(example), id);
  }
  for (const [id, phrase, tool] of [
    ['es-ar', 'Visor de PDF online', 'pdf-viewer'],
    ['pt-br', 'Converter PDF para Word online', 'pdf-to-word'],
    ['pt-pt', 'Converter Excel para CSV', 'excel-to-csv'],
    ['ms-my', 'Ekstrak halaman PDF pilihan', 'extract-pdf-pages'],
  ]) {
    assert.equal(searchPublicToolPages(phrase, copies.get(id)).results[0]?.id, tool, id + ' ' + phrase);
  }
});
