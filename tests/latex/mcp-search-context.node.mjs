import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { manuscriptBundle, manuscriptOutline, manuscriptPage, manuscriptSearch, savedManuscriptFileEntries } from '../../scripts/latex-account-mcp-file-context.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

function project(t, files) {
  const doc = new Y.Doc();
  const main = Object.keys(files).find(path => /\.tex$/iu.test(path) && typeof files[path] === 'string');
  putProject(doc, { title: 'Harbor search fixture', main: main ?? 'empty.tex', files: main ? files : { ...files, 'empty.tex': '' } });
  const maps = projectMaps(doc);
  if (!main) maps.files.delete('empty.tex');
  maps.settings.delete('main');
  t.after(() => doc.destroy());
  return doc;
}

function collect(doc, options) {
  const matches = [];
  let cursor;
  do {
    const page = manuscriptSearch(doc, { ...options, cursor });
    matches.push(...page.matches);
    if (page.next === null) return matches;
    assert.notDeepEqual(page.next, cursor);
    cursor = page.next;
  } while (true);
}

test('follows nested literal inputs across mixed line endings without rewriting source or crossing visibility', t => {
  const main = '% Header\r\\input{methods}\r\\input notes.tex\n\\input{omitted}\n';
  const methods = '% Intro\r\n% Second line\r\\include{results}\n\\input{main}\r';
  const results = '😀'.repeat(9_000);
  const notes = [
    '% \\input ignored', '\\\\input ignored', '\\input ignored\\macro', '\\verb|\\input ignored|',
    '\\begin{verbatim}', '\\input ignored', '\\end{verbatim}', '\\input chapters/方法',
  ].join('\r');
  const files = { 'main.tex': main, 'methods.tex': methods, 'results.tex': results, 'notes.tex': notes,
    'chapters/方法.tex': '測定', 'omitted.tex': 'Not shared', 'ignored.tex': 'Not included' };
  const doc = project(t, files);
  projectMaps(doc).settings.set('main', 'main.tex');
  const sources = new Map(savedManuscriptFileEntries(doc).map(({ path, identity }) => [path, identity]));
  sources.delete('omitted.tex');
  const visibility = { epoch: 1, sources };
  const first = manuscriptBundle(doc, undefined, visibility);
  assert.equal(first.next?.path, 'results.tex');
  const last = manuscriptBundle(doc, first.next, visibility);
  assert.equal(last.next, null);
  const read = new Map();
  for (const { path, text, offset } of [...first.sections, ...last.sections]) {
    const earlier = read.get(path) ?? '';
    assert.equal(offset, earlier.length);
    assert.ok(text.isWellFormed());
    read.set(path, earlier + text);
  }
  const expected = ['main.tex', 'methods.tex', 'results.tex', 'notes.tex', 'chapters/方法.tex'];
  assert.deepEqual([...read], expected.map(path => [path, files[path]]));
});

test('saved manuscript pages agree by line and offset at mixed breaks and EOF', () => {
  const prefix = 'first\r\n😀 line\r';
  const source = prefix + 'next\nlast\r\n';
  const page = { text: '3 next\n4 last\r\n', fromLine: 3, toLine: 4, offset: prefix.length, nextOffset: null };
  const final = { text: '', fromLine: 5, toLine: 5, offset: source.length, nextOffset: null };
  assert.deepEqual(manuscriptPage(source, { fromLine: 1 }), manuscriptPage(source, { offset: 0 }));
  assert.deepEqual(manuscriptPage(source, { fromLine: 3 }), page);
  assert.deepEqual(manuscriptPage(source, { offset: prefix.length }), page);
  assert.deepEqual(manuscriptPage(source, { fromLine: 5 }), final);
  assert.deepEqual(manuscriptPage(source, { offset: source.length }), final);
  for (const selection of [{ offset: 6 }, { offset: 8 }, { fromLine: 6 }]) {
    assert.throws(() => manuscriptPage(source, selection), { code: 'manuscript-range-unavailable' });
  }
});

test('returns exact literal source ranges in saved TeX and BibTeX paths even without a main file', t => {
  const raw = 'before\r\n😀 FLOOD [A]\r\nsecond\rline\nlast';
  const files = { 'z-study.bib': 'Flood [a]', 'map.svg': 'FLOOD [A]', 'b-binary.tex': Uint8Array.of(70, 76, 79, 79, 68), 'a.TEX': raw };
  const doc = project(t, files);
  const selected = 'FLOOD [A]\r\nsecond\rline';
  const query = 'flood [a]\nSECOND\r\nline';
  const from = raw.indexOf(selected);
  const fromLine = 2;
  const toLine = 4;
  const excerptOffset = 'before\r\n'.length;
  assert.deepEqual(manuscriptSearch(doc, { query, path: 'a.TEX', context: 0 }), {
    matches: [{ path: 'a.TEX', from, to: from + selected.length, fromLine, toLine,
      excerpt: '😀 ' + selected, excerptOffset }], next: null,
  });
  const withContext = manuscriptSearch(doc, { query }).matches[0];
  assert.equal(withContext.excerptOffset, 0);
  assert.equal(withContext.excerpt, raw);
  assert.deepEqual(manuscriptSearch(doc, { query, caseSensitive: true }).matches, []);
  assert.deepEqual(collect(doc, { query: 'flood [a]', limit: 1 }).map(({ path }) => path), ['a.TEX', 'z-study.bib']);
  const bibliographicOnly = project(t, { 'references.bib': '@misc{one, title = {Flood [a]}}' });
  assert.equal(manuscriptSearch(bibliographicOnly, { query: 'flood [a]' }).matches[0].path, 'references.bib');
  assert.deepEqual(manuscriptSearch(doc, { query: 'FLOOD .*' }).matches, []);
  assert.throws(() => manuscriptSearch(doc, { query, path: 'a.tex' }), { code: 'manuscript-file-unavailable' });
  for (const path of ['map.svg', 'b-binary.tex']) {
    assert.throws(() => manuscriptSearch(doc, { query, path }), { code: 'manuscript-file-unavailable' });
  }
});

test('matches one logical line break per token and preserves Unicode and physical offsets across pages', t => {
  const source = 'Σ\r\n📐\r\nΣ\r\n\r\n📐\rΣ\n\n📐';
  const doc = project(t, { 'a.TEX': source });
  const phrase = 'ς\n\n📐';
  const matches = collect(doc, { query: phrase, limit: 1, context: 0 });
  assert.deepEqual(matches.map(({ from, to, fromLine, toLine }) => [source.slice(from, to), fromLine, toLine]),
    [['Σ\r\n\r\n📐', 3, 5], ['Σ\n\n📐', 6, 8]]);
  assert.deepEqual(matches.map(({ excerpt }) => excerpt), ['Σ\r\n\r\n📐', 'Σ\n\n📐']);
  assert.deepEqual(manuscriptSearch(doc, { query: phrase, caseSensitive: true }).matches, []);
  const trailingBreak = manuscriptSearch(doc, { query: 'Σ\n', context: 0, limit: 1 }).matches[0];
  assert.equal(trailingBreak.excerpt, 'Σ\r\n');
  assert.equal(trailingBreak.toLine, 1);
  const physical = '\r\n'.repeat(256);
  const maximum = project(t, { 'a.TEX': 'lead' + physical + 'tail' });
  const exact = manuscriptSearch(maximum, { query: '\n'.repeat(256), context: 0 }).matches[0];
  assert.equal(exact.to - exact.from, physical.length);
  assert.equal(exact.excerpt, 'lead' + physical);
  assert.equal(exact.toLine, 256);
  const overlapping = project(t, { 'a.TEX': 'aaaaaaa' });
  assert.deepEqual(collect(overlapping, { query: 'aaa', limit: 1 }).map(({ from }) => from), [0, 3]);
});

test('allows 256 Unicode code points per search and reports UTF-16 source offsets', t => {
  const query = '🌳'.repeat(256);
  const raw = 'Study\r\n' + query + ' weather';
  const doc = project(t, { 'main.tex': raw });
  const { matches } = manuscriptSearch(doc, { query });
  assert.equal(matches.length, 1);
  assert.deepEqual([matches[0].from, matches[0].to], [7, 519]);
  assert.equal(raw.slice(matches[0].from, matches[0].to), query);
  assert.throws(() => manuscriptSearch(doc, { query: query + 'a' }), { code: 'manuscript-search-input' });
});

test('continues through empty scan pages, boundary matches, CRLF and surrogate pairs', t => {
  const units = 256 * 1024;
  const literal = 'Claim\r\nmeasured';
  const source = 'x'.repeat(units * 2 - 2) + literal + ' ' + literal;
  const doc = project(t, { 'a.TEX': source });
  const query = 'claim\nmeasured';
  const empty = manuscriptSearch(doc, { query });
  assert.deepEqual(empty, { matches: [], next: { path: 'a.TEX', offset: units } });
  const crossing = manuscriptSearch(doc, { query, cursor: empty.next });
  const from = units * 2 - 2;
  assert.deepEqual(crossing.next, { path: 'a.TEX', offset: from + literal.length });
  assert.deepEqual(crossing.matches.map(hit => [hit.from, hit.to, hit.fromLine, hit.toLine, hit.startsMidLine]),
    [[from, from + literal.length, 1, 2, true]]);
  const end = manuscriptSearch(doc, { query, cursor: crossing.next });
  assert.deepEqual(end.matches.map(hit => [hit.from, hit.to, hit.fromLine, hit.toLine]),
    [[from + literal.length + 1, source.length, 2, 3]]);
  assert.equal(end.next, null);
  for (const token of ['\r\n', '😀']) {
    const clipped = project(t, { 'a.TEX': 'x'.repeat(units - 1) + token + 'needle' });
    const head = manuscriptSearch(clipped, { query: 'needle' });
    assert.deepEqual(head, { matches: [], next: { path: 'a.TEX', offset: units - 1 } });
    const result = manuscriptSearch(clipped, { query: 'needle', cursor: head.next });
    assert.equal(result.matches[0].from, units + 1);
    assert.equal(result.matches[0].fromLine, token === '\r\n' ? 2 : 1);
    assert.equal(result.matches[0].excerpt.isWellFormed(), true);
    assert.throws(() => manuscriptSearch(clipped, { query: 'needle', cursor: { ...head.next, offset: units } }),
      { code: 'manuscript-search-cursor' });
  }
  const manyFiles = project(t, Object.fromEntries(Array.from({ length: 20 }, (_, index) =>
    [String(index).padStart(2, '0') + '.tex', index === 16 ? 'needle' : 'unrelated'])));
  const first = manuscriptSearch(manyFiles, { query: 'needle' });
  assert.deepEqual(first, { matches: [], next: { path: '16.tex', offset: 0 } });
  assert.equal(manuscriptSearch(manyFiles, { query: 'needle', cursor: first.next }).matches[0].path, '16.tex');
});

test('bounds encoded response copies and keeps context and cursor fragments valid', t => {
  const repeated = '\u0001'.repeat(510) + 'PORT' + '\u0001'.repeat(510);
  const source = Array.from({ length: 6 }, () => repeated).join('\r\n');
  const doc = project(t, { 'a.TEX': source });
  const options = { query: 'PORT', limit: 100, context: 5 };
  let cursor;
  const matches = [];
  do {
    const page = manuscriptSearch(doc, { ...options, cursor });
    assert.ok(page.matches.length > 0 && page.matches.length < 6);
    for (const match of page.matches) {
      assert.ok(match.excerpt.length <= 768 && match.startsMidLine && match.endsMidLine);
      assert.equal(match.excerpt.slice(match.from - match.excerptOffset, match.to - match.excerptOffset), 'PORT');
      assert.equal(match.excerpt, source.slice(match.excerptOffset, match.excerptOffset + match.excerpt.length));
    }
    const result = { projectId: 'x'.repeat(128), revision: Number.MAX_SAFE_INTEGER, matches: page.matches, nextCursor: 'x'.repeat(1024) };
    const wire = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
    assert.ok(Buffer.byteLength(wire) < 20_000);
    matches.push(...page.matches);
    cursor = page.next ?? undefined;
  } while (cursor);
  assert.equal(matches.length, 6);
  assert.equal(new Set(matches.map(hit => hit.from)).size, matches.length);
  for (const input of [{ query: '' }, { query: '\ud800' }, { query: 'x'.repeat(257) }, { limit: 101 }, { context: -1 }, { caseSensitive: 1 }]) {
    assert.throws(() => manuscriptSearch(doc, { ...options, ...input }), { code: 'manuscript-search-input' });
  }
  for (const cursor of [{ path: 'missing.tex', offset: 0 }, { path: 'a.TEX', offset: source.length + 1 }, { path: 'a.TEX', offset: -1 }]) {
    assert.throws(() => manuscriptSearch(doc, { ...options, cursor }), { code: 'manuscript-search-cursor' });
  }
});

test('bare input paths cannot be inferred from partial tokens or masked code', t => {
  const source = [
    '\\input% comment', '  survey', 'Done\\\\\\input river.tex', '\\input notes\\relax', '\\input hidden%joined',
    'suffix', '\\input', '', 'hidden', '\\include hidden', '\\input \\verb|token| hidden', '\\input hidden\\macro',
    '\\input ../../hidden', '\\\\input hidden', '\\input hidden+other', '\\input hidden{other}', '\\input hidden#1',
  ].join('\r');
  const doc = project(t, { 'main.tex': source, 'hidden.tex': 'No', 'river.tex': 'B', 'survey.tex': 'A', 'notes.tex': 'C' });
  projectMaps(doc).settings.set('main', 'main.tex');
  assert.deepEqual(manuscriptBundle(doc).sections.map(({ path }) => path), ['main.tex', 'survey.tex', 'river.tex', 'notes.tex']);
});

test('saved outline titles end at a grapheme boundary inside the UTF-16 budget', () => {
  const prefix = 'A'.repeat(239);
  const titles = ['🌐', 'e\u0301', 'ن\u0651', '🇨🇦', '👩‍🔬'].map(cluster => prefix + cluster + ' report');
  titles.push('B'.repeat(238) + '🌐');
  const source = titles.map(title => '\\section{' + title + '}').join('\r\n');
  const { headings } = manuscriptOutline(source, 0);
  assert.deepEqual(headings.map(item => item.title), [...titles.slice(0, -1).map(() => prefix), titles.at(-1)]);
});

test('MCP outlines and saved bundles ignore commands printed in fancyvrb examples', t => {
  for (const example of [
    '\\Verb|\\section{Hidden} \\input{ghost}|',
    '\\SaveVerb*[fontsize=\\small]{saved}!\\section{Hidden} \\input{ghost}!',
    '\\begin{Verbatim}\r\\section{Hidden}\r\\input{ghost}\r\\end{Verbatim}',
    '\\begin{BVerbatim*}\n\\section{Hidden}\n\\input{ghost}\n\\end{BVerbatim*}',
  ]) {
    const source = '\\section{First}\r\n' + example + '\r\n\\section{Last}\n\\input{visible}';
    const doc = project(t, { 'main.tex': source, 'ghost.tex': 'Example only.', 'visible.tex': 'Included.' });
    projectMaps(doc).settings.set('main', 'main.tex');
    assert.deepEqual(manuscriptBundle(doc).sections.map(({ path }) => path), ['main.tex', 'visible.tex']);
    assert.deepEqual(manuscriptOutline(source, 0).headings.map(row => row.title), ['First', 'Last']);
    assert.deepEqual(manuscriptOutline(source, source.indexOf('Hidden')).headings.map(row => row.title), ['Last']);
  }
});
