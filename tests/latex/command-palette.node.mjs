import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocale, webLocales } from '../../src/app/web-locales.js';
import paletteCopy from '../../src/latex/command-palette-copy.json' with { type: 'json' };
import assistantCopy from '../../src/latex/assistant-review-copy.json' with { type: 'json' };
import { outline } from '../../src/latex/authoring.js';
import { findPaletteGroups, rememberPaletteItem } from '../../src/latex/commandPalette.js';
import { readCommandRecents, saveCommandRecents } from '../../src/latex/library.js';
import { buildPaletteSymbols, isPaletteSource } from '../../src/latex/paletteSymbols.js';

const files = {
  'main.tex': [
    '\\section{Fjord Map}', '  \\label{fig-lake}', '  \\label{fig:lake}', '% \\label{not-a-target}',
    '\\begin{verbatim}', '\\section{Example only}', '\\label{verbatim-only}', '\\end{verbatim}',
  ].join('\r\n'),
  'chapters/islands.tex': '\\section{Fjord Map}\r  \\label{fig:lake}\r',
  'refs.bib': '@article{fig:lake, title={Fjord Map}}',
  'figures/fjord.png': new Uint8Array(),
};
const commands = {
  equations: { run() {} },
  'edit-pdf': { reason: 'Compile the draft first.', run() {} },
  'find-pdf': { run() {} },
};
const translate = (_chinese, english) => english;

function copyFor(locale) {
  const messages = paletteCopy[webLocale(locale).id];
  return (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (placeholder, name) => values[name] ?? placeholder);
}

function find(query, values = {}) {
  return findPaletteGroups({ commands, files, active: 'main.tex', recent: [], query, t: translate, copy: copyFor('en'), ...values });
}

const items = (response) => response.groups.flatMap(group => group.items);

test('opens a source column in this file or a named chapter without consulting the symbol worker', () => {
  const docs = {
    'main.tex': 'abc\r\n中文正文\n',
    'notes/chapter１.tex': '一行\r\nSecond line\n',
    'notes/chapter1.tex': 'other',
    'sections/river.tex': 'Field work',
    'appendix/river.tex': 'Flow rates',
    'chart.png': new Uint8Array(6),
  };
  const options = { files: docs, symbols: null };
  for (const term of [':2,3', ':2:3', '：２，３', ':٢،٣', ':२, ३']) {
    const [target] = items(find(term, options));
    assert.deepEqual([target.path, target.line, target.column], ['main.tex', 2, 3]);
  }
  for (const term of ['chapter１.tex:2,2', 'notes/chapter１.tex:2:2', 'chapter１.tex：２，２']) {
    const [target] = items(find(term, options));
    assert.deepEqual([target.path, target.line, target.column], ['notes/chapter１.tex', 2, 2]);
    assert.equal(target.description, 'Second line');
  }
  assert.deepEqual(items(find('river.tex:1,4', options)).map(item => item.path), ['sections/river.tex', 'appendix/river.tex']);
  assert.deepEqual(items(find('sections/river.tex:1', options)).map(item => item.column), [1]);
  assert.equal(items(find('river:1:2', options)).length, 2);
  assert.equal(items(find('chart.png:2', options)).length, 0);
  assert.equal(items(find('#fig:42', { files: { 'fig.tex': '\\label{fig:42}' } }))[0].kind, 'label');
  assert.equal(items(find('fig:42', { files: { 'fig.tex': '\\label{fig:42}' } }))[0].kind, 'label');
});

test('validates jumps before navigating and only recalls unchanged line and column targets', () => {
  const docs = { 'main.tex': 'first\nsecond', 'part.tex': 'A🌊B\n' };
  const options = { files: docs };
  for (const term of ['part.tex:1,0', 'part.tex:1:6', 'part.tex:1,3', 'part.tex:1,', 'part.tex:1,9999999999999999999999']) {
    assert.deepEqual(find(term, options), { groups: [], notice: 'Enter a column from 1 to 5.' });
  }
  assert.equal(find('part.tex:3:1', options).notice, 'Enter a line from 1 to 2.');
  assert.equal(items(find('part.tex:1,5', options))[0].column, 5);
  assert.equal(items(find('part.tex:2,1', options))[0].column, 1);
  const [target] = items(find('part.tex:1,4', options));
  const recent = rememberPaletteItem([], target);
  assert.ok(!recent[0].includes('🌊'));
  assert.deepEqual(find('', { ...options, recent }).groups[0], { kind: 'recent', items: [target] });
  docs['part.tex'] = 'new text';
  assert.ok(!find('', { ...options, recent }).groups.some(group => group.kind === 'recent'));
});

test('groups commands and files and keeps the exact command and its forwarded query', () => {
  assert.deepEqual(find('').groups.map(({ kind }) => kind), ['command', 'file', 'section', 'label']);
  const [command] = items(find('>求导'));
  assert.equal(command.kind, 'command');
  assert.equal(command.id, 'equations');
  assert.equal(command.query, '求导');
  assert.equal(command.run, commands.equations.run);

  const disabled = find('>edit pdf text');
  assert.deepEqual(disabled.groups.map(({ kind }) => kind), ['command']);
  assert.equal(items(disabled)[0].id, 'edit-pdf');
  assert.equal(items(disabled)[0].reason, 'Compile the draft first.');

  const [asset] = items(find('fjord.png'));
  assert.equal(asset.kind, 'file');
  assert.equal(asset.path, 'figures/fjord.png');
  assert.deepEqual(find('', { files: undefined }).groups.map(({ kind }) => kind), ['command']);
});

test('searches parsed chapters and exact labels, retaining duplicate label locations', () => {
  const sections = find('@fjord map');
  assert.deepEqual(sections.groups.map(({ kind }) => kind), ['section']);
  assert.deepEqual(items(sections).map(({ path, line, column }) => [path, line, column]), [
    ['main.tex', 1, 1], ['chapters/islands.tex', 1, 1],
  ]);
  assert.deepEqual(items(find('@example')), []);

  const labels = find('#fig:lake');
  assert.deepEqual(labels.groups.map(({ kind }) => kind), ['label']);
  const matches = items(labels);
  assert.deepEqual(matches.map(({ displayLabel, path, line, column }) => [displayLabel, path, line, column]), [
    ['fig:lake', 'main.tex', 3, 3], ['fig:lake', 'chapters/islands.tex', 2, 3], ['fig-lake', 'main.tex', 2, 3],
  ]);
  assert.equal(new Set(matches.map(({ id }) => id)).size, matches.length);
  const differentCase = { 'case.tex': '\\label{Fig:lake}', ...files };
  assert.deepEqual(items(find('#fig:lake', { files: differentCase })).map(({ displayLabel }) => displayLabel),
    ['fig:lake', 'fig:lake', 'Fig:lake', 'fig-lake']);
  assert.deepEqual(items(find('#not-a-target')), []);
  assert.deepEqual(items(find('#verbatim-only')), []);
});

test('keeps declared headings out of navigation and distinguishes real headings on the same line', () => {
  const first = String.raw`\section{Repeated}`;
  const source = [String.raw`\newcommand{\fake}{\section{Macro decoy}}`, first + first].join('\r\n');
  const documents = { 'main.tex': source };
  assert.deepEqual(items(find('@macro decoy', { files: documents })), []);
  const positions = [{ line: 2, column: 1 }, { line: 2, column: first.length + 1 }];
  assert.deepEqual(items(find('@repeated', { files: documents })).map(({ line, column }) => ({ line, column })), positions);
  assert.deepEqual(outline(source, { positions: true }).map(({ line, column }) => ({ line, column })), positions);
  assert.deepEqual(outline(source), positions.map(({ line }) => ({ line, type: 'section', title: 'Repeated' })));
});

test('uses worker-provided symbols and keeps files and commands available while symbols load', () => {
  assert.equal(isPaletteSource('appendix.TEX'), true);
  assert.equal(isPaletteSource('project.sty'), true);
  assert.equal(isPaletteSource('refs.bib'), false);
  assert.equal(isPaletteSource('figures/fjord.png'), false);
  assert.deepEqual(find('', { symbols: null }).groups.map(({ kind }) => kind), ['command', 'file']);
  assert.deepEqual(find('@fjord', { symbols: null }), { groups: [] });
  assert.equal(items(find(':2', { symbols: null }))[0].line, 2);
  const symbols = structuredClone(buildPaletteSymbols(files));
  for (const query of ['', '@fjord', '#fig:lake']) assert.deepEqual(find(query, { symbols }), find(query));
});

test('jumps to a logical line, recognizes localized digits, and rejects invalid locations', () => {
  const drafts = { 'paper.tex': 'Solo\rTwo\r\nThree\n' };
  const options = { files: drafts, active: 'paper.tex' };
  for (const input of [':2', ':٢', '：２']) {
    const result = find(input, options);
    assert.deepEqual(result.groups.map(({ kind }) => kind), ['file']);
    const [{ kind, displayLabel, path, line, column }] = items(result);
    assert.deepEqual({ kind, displayLabel, path, line, column }, {
      kind: 'line', displayLabel: 'Jump to line 2', path: 'paper.tex', line: 2, column: 1,
    });
  }
  assert.equal(items(find(':4', options))[0].line, 4);
  for (const input of [':0', ':-1', ':foo', ':5', ':1.5', ':9007199254740992']) {
    assert.deepEqual(find(input, options), { groups: [], notice: 'Enter a line from 1 to 4.' });
  }
  assert.deepEqual(find(':', options), { groups: [] });
  assert.deepEqual(find(':1', { active: 'figures/fjord.png' }), { groups: [] });
  assert.deepEqual(find(':1', { active: 'missing.tex' }), { groups: [] });
});

test('keeps only valid current project rows in the recent group on an empty query', () => {
  const drafts = { ...files };
  const [label] = items(find('#fig:lake', { files: drafts }));
  const [section] = items(find('@fjord map', { files: drafts }));
  const [jump] = items(find(':3', { files: drafts }));
  const [asset] = items(find('fjord.png', { files: drafts }));
  const [command] = items(find('>求导', { files: drafts }));
  const [disabled] = items(find('>edit pdf text'));
  let recent = [null, 'deleted-command', 'line:{', 'x'.repeat(1025)];
  for (const item of [label, section, jump, asset, command, disabled, label]) recent = rememberPaletteItem(recent, item);
  assert.deepEqual(recent, [label.id, command.id, asset.id, jump.id, section.id]);
  assert.ok(recent.every(id => typeof id === 'string' && !/Fjord Map|fig:lake|求导/u.test(id)));

  // A new rendering of the same project can match the stored IDs without retaining old row objects.
  const reopened = find('', { files: { ...drafts }, active: 'chapters/islands.tex', recent: JSON.parse(JSON.stringify(recent)) });
  assert.equal(reopened.groups[0].kind, 'recent');
  assert.deepEqual(reopened.groups[0].items.map(({ id }) => id), recent);
  assert.equal(new Set(items(reopened).map(({ id }) => id)).size, items(reopened).length);
  assert.deepEqual(find('#fig:lake', { recent }).groups.map(({ kind }) => kind), ['label']);

  drafts['main.tex'] = drafts['main.tex'].replace('Fjord Map', 'Tidal Bay').replace('fig:lake', 'fig:shore');
  delete drafts['figures/fjord.png'];
  const changed = find('', { files: drafts, recent });
  assert.deepEqual(changed.groups[0].items.map(({ id }) => id), [command.id]);
});

test('keeps recents reachable beyond the display cap and within their project storage', (t) => {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const drafts = Object.fromEntries(Array.from({ length: 48 }, (_, index) => ['chapter-' + index + '.tex', '']));
  const longPath = '论文/'.padEnd(236, '稿') + '.tex';
  drafts[longPath] = 'Collected data';
  const options = { files: drafts, active: longPath };
  const [longJump] = items(find(':1', options));
  const [lastFile] = items(find('chapter-47.tex', options));
  assert.equal(find('', options).groups.find(({ kind }) => kind === 'file').items.length, 32);
  const projectA = 'a'.repeat(48);
  const projectB = 'b'.repeat(48);
  saveCommandRecents(projectA, rememberPaletteItem([lastFile.id], longJump));
  assert.deepEqual(readCommandRecents(projectA), [longJump.id, lastFile.id]);
  assert.equal(readCommandRecents(projectB), null);
  const reopened = find('', { ...options, recent: readCommandRecents(projectA) });
  assert.deepEqual(reopened.groups[0].items.map(({ id }) => id), [longJump.id, lastFile.id]);
});

test('all 30 palette locales preserve the keys, interpolation and literal prefix syntax', () => {
  const prefixHint = 'Use : for a line, @ for sections, # for labels, and > for commands.';
  const labels = [
    'Commands', 'Sections', 'Labels', 'Recently used', 'Jump to line {line}', 'Open a file, section, label or command',
    prefixHint, 'No matching commands or locations.', 'Enter a line from 1 to {count}.', 'Enter a column from 1 to {count}.',
  ];
  assert.deepEqual(Object.keys(paletteCopy).sort(), webLocales.map(({ id }) => id).sort());
  for (const key of labels) assert.equal(paletteCopy.en[key], key);
  for (const { id, tag } of webLocales) {
    const messages = paletteCopy[id];
    assert.deepEqual(Object.keys(messages).sort(), labels.toSorted(), id);
    for (const key of labels) {
      assert.ok(messages[key].trim(), `${id}: ${key}`);
      assert.deepEqual(messages[key].match(/\{[a-z]+\}/gu), key.match(/\{[a-z]+\}/gu), `${id}: ${key} placeholders`);
    }
    for (const prefix of [':', '@', '#', '>']) assert.ok(messages[prefixHint].includes(prefix), `${id}: ${prefix}`);
    assert.ok(items(find(':2', { copy: copyFor(tag) }))[0].displayLabel.includes('2'), id);
    assert.ok(find(':40', { copy: copyFor(tag) }).notice.includes('8'), id);
  }
  assert.equal(copyFor('unsupported')('Jump to line {line}', { line: 40 }), 'Jump to line 40');
});

test('finds assistant setup in a local draft and imports Overleaf archives instead of exporting a ZIP', () => {
  for (const { id } of webLocales) {
    const strings = assistantCopy[id];
    assert.deepEqual(Object.keys(strings), Object.keys(assistantCopy.en), id);
    assert.ok(Object.values(strings).every(value => value.trim()), id);
    assert.match(strings.review, /Claude.+ChatGPT.*MCP/u);
    const commands = {
      'assistant-review': { displayLabel: strings.review }, overleaf: {}, word: {}, 'download-source': {},
    };
    for (const query of ['Claude', 'ChatGPT', 'MCP', 'AI assistant', strings.review]) {
      assert.equal(items(find(query, { commands }))[0]?.id, 'assistant-review', id + ' · ' + query);
    }
    for (const query of ['Overleaf', 'overleaf zip', 'Overleaf导入', 'import overleaf project']) {
      assert.equal(items(find(query, { commands }))[0]?.id, 'overleaf', id + ' · ' + query);
    }
    const t = (zh, en) => en === 'AI assistant' ? 'KI-Assistent' : en;
    assert.equal(items(find('KI-Assistent', { commands, t }))[0]?.id, 'assistant-review');
    assert.equal(items(find('download source zip', { commands }))[0]?.id, 'download-source');
    assert.equal(items(find('docx', { commands }))[0]?.id, 'word');
  }
});

test('directory tasks retain the current locale and never pass a search string to a tool', async () => {
  const { directoryTools } = await import('../../src/latex/directoryTools.js');
  const { baseToolCopy } = await import('../../src/app/tool-copy.js');
  const { toolHref } = await import('../../src/app/web-locales.js');
  const { default: delivery } = await import('../../src/latex/review-delivery-copy.json', { with: { type: 'json' } });
  assert.deepEqual(Object.keys(delivery).sort(), webLocales.map(({ id }) => id).sort());
  const commands = { collaboration: {}, word: {}, 'assistant-review': {}, overleaf: {} };
  for (const { id } of webLocales) {
    const copy = ['zh', 'en'].includes(id) ? baseToolCopy(id)
      : (await import('../../src/app/locales/' + id + '.json', { with: { type: 'json' } })).default;
    assert.deepEqual(Object.keys(delivery[id]), Object.keys(delivery.en));
    assert.ok(Object.values(delivery[id]).every(value => value.trim()));
    for (const [query, tool] of [['rotate', 'rotate-pdf'], ['remove pages', 'delete-pdf-pages'],
      ['图片转pdf', 'jpg-to-pdf'], ['pdf合并', 'merge-pdf'], ['pdf加水印', 'add-watermark-to-pdf']]) {
      const [first] = directoryTools(query, copy, id);
      assert.equal(first?.id, tool, id + ' · ' + query);
      assert.equal(first.href, '.' + toolHref(tool, id));
    }
    assert.ok(directoryTools('latex to word', copy, id)[0]?.description);
    assert.equal(items(find('latex to word', { commands })).length, 0);
  }
  for (const [query, command] of [['collaborate', 'collaboration'], ['share latex project', 'collaboration'],
    ['latex review', 'assistant-review'], ['Overleaf import', 'overleaf'], ['Word to LaTeX', 'word']]) {
    assert.equal(items(find(query, { commands }))[0]?.id, command);
  }
});
