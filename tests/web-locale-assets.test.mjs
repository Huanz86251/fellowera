import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { pdfActionSearchTerms, validateToolCopy, webCopyWithMessages } from '../src/app/tool-copy.js';
import { toolPages } from '../src/app/tool-pages.js';
import { latexWorkbenchHref, preferredWebLocale, requestWebLocale, toolHref, webLocale, webLocaleRequestCodes, webLocales } from '../src/app/web-locales.js';
import { webLocaleAssets } from '../tools/web-locale-vite.mjs';

test('honors legacy browser language tags without changing the English fallback or regional links', () => {
  for (const [alias, modern] of [['iw-IL', 'he'], ['IN-id', 'id'], ['tl-PH', 'fil-ph']]) {
    const expected = webLocale(modern);
    assert.equal(webLocale(alias), expected);
    assert.equal(preferredWebLocale([alias, 'de']), expected);
    assert.equal(requestWebLocale('de;q=0.7, ' + alias), expected);
    assert.equal(requestWebLocale('de', alias), expected);
    assert.equal(requestWebLocale(alias + ';q=0, fr').id, 'fr');
    assert.equal(requestWebLocale(alias, 'pt-BR').id, 'pt-br');
    assert.equal(toolHref('compress-pdf', alias), './compress-pdf-' + modern + '.html');
    assert.ok(webLocaleRequestCodes().includes(alias.slice(0, 2).toLowerCase()));
  }
  assert.equal(webLocale('iwish').id, 'en');
  assert.equal(webLocale('internal').id, 'en');
  assert.equal(preferredWebLocale(['xx', 'es-AR-u-nu-latn']).id, 'es-ar');
});

test('starts in English and preserves explicitly localized links', () => {
  for (const language of [undefined, 'und', 'zz-ZZ']) {
    assert.equal(webLocale(language).id, 'en');
    assert.equal(toolHref(null, language), './');
    assert.equal(latexWorkbenchHref(language, undefined, 'https://fellowera.com/latex/'), 'https://fellowera.com/latex/');
    for (const id of Object.keys(toolPages)) {
      assert.equal(toolHref(id, language), './' + id + '-en.html');
    }
  }
  assert.equal(toolHref('compress-pdf', 'nl-NL'), './compress-pdf-nl.html');
  assert.equal(toolHref('compress-pdf', 'zh-CN'), './compress-pdf.html');
  assert.equal(toolHref('compress-pdf', 'ar'), './compress-pdf-ar.html');
});

test('keeps the localized entry compact and the complete workspace identical to the audited catalog', async () => {
  const plugin = webLocaleAssets();
  const load = plugin.load.bind({ addWatchFile() {} });
  for (const { id, base } of webLocales) {
    if (id === base) continue;
    const file = fileURLToPath(new URL('../src/app/locales/' + id + '.json', import.meta.url));
    const full = await webCopyWithMessages(id, JSON.parse(await readFile(file, 'utf8')));
    assert.deepEqual(JSON.parse(await load(file + '?workspace')), full, id);
    for (const key of [
      'Downloading {name}…', 'Loading {name} from cache…', 'Waiting for more data…',
      'Checking project access…', 'Leave live room', 'Select change {number}',
      'Select changes to preview. Nothing is saved until you apply them.',
      '{accepted} selected · {declined} will be declined on apply',
      'Trial compile complete', 'Apply as uncompiled draft', 'Edit PDF text',
      'Click text in the PDF to edit it.', 'Extract text by page', 'Resume extraction',
      'Extract PDF text page by page. Check equations against the original. For scans, use OCR on this device.',
    ]) {
      const translated = full.messages[key];
      assert.ok(translated && translated !== key, id + ' missing ' + key);
      assert.deepEqual(translated.match(/\{\w+\}/gu)?.sort(), key.match(/\{\w+\}/gu)?.sort(), id + ' placeholders in ' + key);
    }
    const source = await load(file + '?entry');
    const entry = validateToolCopy(id, JSON.parse(source));
    assert.ok(gzipSync(source).length < 60_000, id + ' entry exceeds 60 KB');
    for (const key of ['{count} empty or oversized files were left out.', 'Find PDF text',
      'For .xls or .ods, save an .xlsx copy with a free app such as LibreOffice.', 'Combined document',
      'Account', 'Account: {name}', 'Sign in', 'Sign in with Google', 'Online projects',
      'Downloading {name}…', 'Loading {name} from cache…', 'Waiting for more data…']) {
      assert.equal(entry.messages[key], full.messages[key], id + ' ' + key);
    }
    assert.deepEqual(pdfActionSearchTerms(entry, id), pdfActionSearchTerms(full, id), id + ' entry search terms');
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
