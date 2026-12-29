import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { spellingOccurrences } from '../../src/latex/spelling.js';
import {
  checkManuscript, countManuscript, manuscriptCountBatches, manuscriptCountInput, sameManuscriptCountInput,
} from '../../src/latex/manuscript.js';

const main = 'paper/report.tex';
const chapter = 'paper/chapters/results.tex';
const unrelated = 'paper/unused.tex';
const project = {
  main,
  files: {
    [main]: [
      '\\documentclass{article}', '\\title{A preamble title}', '\\input{preamble}', '\\begin{document}',
      '观察 Introduction trial. $p = 0.01$ % These words are hidden.',
      '\\caption{This caption is excluded}', '\\ref{fig:extra} \\cite[see]{meta,shape}',
      '\\input{chapters/results}', '\\input{chapters/results}', '\\input{missing}', '\\end{document}',
      'These words follow the end of the document.',
    ].join('\r\n'),
    [chapter]: '结果 Observation notes.',
    [unrelated]: 'This detached file contributes no body words.',
    'paper/preamble.tex': 'This preamble input is not counted.',
    'paper/library.bib': '@article{meta, title={Other words}}',
    'paper/figures/chart.png': new Uint8Array([137, 80, 78, 71]),
  },
};

test('the counts-only path matches Check manuscript for reachable body text, CJK and math', () => {
  const actual = countManuscript(project);
  const checked = checkManuscript(project);
  const totals = checked.files.reduce(({ words, characters, formulas }, file) => ({
    words: words + file.words, characters: characters + file.characters, formulas: formulas + file.formulas,
  }), { words: 0, characters: 0, formulas: 0 });
  assert.deepEqual(totals, { words: 4, characters: 4, formulas: 1 });
  assert.deepEqual(actual, { count: totals, paths: [main, chapter] });
  assert.ok(checked.issues.length > 0);
});

test('preserves the existing incomplete-document and includeonly estimate', () => {
  const incomplete = { main: 'main.tex', files: { 'main.tex': 'A work in progress.\\cite{notprose}' } };
  assert.deepEqual(countManuscript(incomplete).count, { words: 4, characters: 0, formulas: 0 });
  const includeOnly = { main: 'main.tex', files: {
    'main.tex': '\\includeonly{first}\\begin{document}\\include{first}\\include{second}\\end{document}',
    'first.tex': 'First chapter.',
    'second.tex': 'Second chapter.',
  } };
  assert.deepEqual(countManuscript(includeOnly), {
    count: { words: 4, characters: 0, formulas: 0 },
    paths: ['main.tex', 'first.tex', 'second.tex'],
  });
});

test('known body paths ignore unrelated changes and reconsider newly available text inputs', () => {
  const before = manuscriptCountInput(project);
  const { paths } = countManuscript(before);
  const binary = manuscriptCountInput({ ...project, title: 'New title', engine: 'lualatex', files: {
    ...project.files, 'paper/figures/chart.png': new Uint8Array([1]), 'paper/another.pdf': new Uint8Array([2]),
  } });
  assert.equal(sameManuscriptCountInput(before, binary), true);
  assert.equal(Object.values(binary.files).every(source => typeof source === 'string'), true);

  const editedOutside = { ...before, files: { ...before.files, [unrelated]: 'Changed but still detached.' } };
  assert.equal(sameManuscriptCountInput(before, editedOutside, paths), true);
  assert.equal(sameManuscriptCountInput(before, editedOutside), false);
  const peer = { ...before, files: { ...before.files, [chapter]: before.files[chapter] + ' More peer text.' } };
  assert.equal(sameManuscriptCountInput(before, peer, paths), false);
  assert.deepEqual(countManuscript(peer).count, { words: 7, characters: 4, formulas: 1 });

  const filled = { ...before, files: { ...before.files, 'paper/missing.tex': 'Restored source.' } };
  assert.equal(sameManuscriptCountInput(before, filled, paths), false);
  assert.equal(countManuscript(filled).count.words, 6);
  assert.equal(sameManuscriptCountInput(before, { ...before, main: unrelated }, paths), false);
});

test('bounds clone batches and preserves even a single source larger than the batch target', () => {
  const files = Object.fromEntries([['a.tex', 'card'], ['b.tex', 'wave'], ['c.tex', 'oversized for the requested batch'], ['d.tex', '海']]);
  assert.deepEqual([...manuscriptCountBatches(files, 8)], [
    [['a.tex', 'card'], ['b.tex', 'wave']],
    [['c.tex', 'oversized for the requested batch']],
    [['d.tex', '海']],
  ]);
});

test('the real worker module counts a whole input or a sequence of text batches', async t => {
  const entry = new URL('../../src/latex/manuscript-count.worker.js', import.meta.url);
  const bootstrap = [
    "import { parentPort } from 'node:worker_threads';",
    "globalThis.self = { postMessage: value => parentPort.postMessage(value),",
    "  addEventListener: (name, receive) => parentPort.on(name, data => receive({ data })) };",
    'await import(' + JSON.stringify(entry.href) + ');',
  ].join('\n');
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(bootstrap)));
  t.after(() => worker.terminate());
  let id = 0;
  async function send(action, payload) {
    const reply = new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('message', data => { worker.off('error', reject); resolve(data); });
    });
    const request = ++id;
    worker.postMessage({ id: request, action, payload });
    const data = await reply;
    assert.equal(data.id, request);
    assert.equal(data.error, undefined);
    return data.value;
  }
  const input = manuscriptCountInput(project);
  const expected = countManuscript(input);
  assert.deepEqual(await send('count', input), expected);
  for (const batch of manuscriptCountBatches(input.files, 100)) assert.equal(await send('append', batch), true);
  assert.deepEqual(await send('count', { main }), expected);
});

test('checks bare input chapters while excluding filenames from the word and spelling counts', () => {
  const source = [
    '\\begin{document}', 'Foreword.\\index{Hidden entry}', '\\input% continued', '  chapters/results.tex',
    '\\input omitted', '\\input bare\\relax', 'Afterword.', '\\end{document}',
  ].join('\r\n');
  const paper = { main, files: { [main]: source, [chapter]: 'Measurement outcomes.', 'paper/bare.tex': 'Notes.' } };
  assert.deepEqual(countManuscript(paper), {
    count: { words: 5, characters: 0, formulas: 0 }, paths: [main, chapter, 'paper/bare.tex'],
  });
  assert.deepEqual([...spellingOccurrences(source)].map(item => item.word), ['Foreword', 'Afterword']);
  assert.deepEqual(checkManuscript(paper).issues, [{ type: 'include', key: 'omitted', path: main, line: 5 }]);
});
