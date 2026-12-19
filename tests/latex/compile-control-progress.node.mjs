import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompileControlProgress } from '../../src/latex/compileControlProgress.js';
import { busyTexTransfer, observeRuntimeTransfer } from '../../src/latex/runtimeTransfer.js';

test('BusyTeX reports only observed TeX starts across bibliography and indexing', () => {
  const progress = createCompileControlProgress('pdflatex');
  assert.deepEqual(progress('loading', 'Preparing compilation...'), { stage: 'loading', pass: null });
  assert.deepEqual(progress('compiling', 'Compiling...'), { stage: 'compiling', pass: null });
  assert.deepEqual(progress('mount', 'Mounting files...'), { stage: 'mount', pass: null });
  assert.deepEqual(progress('compile', 'Running pdflatex...'), { stage: 'compile', pass: 1 });
  assert.deepEqual(progress('compile', 'Building bibliography…'), { stage: 'bibliography', pass: null });
  assert.deepEqual(progress('index', 'Building indexes…'), { stage: 'index', pass: null });
  assert.deepEqual(progress('compile', 'Rerun 1/4...'), { stage: 'compile', pass: 2 });
  assert.deepEqual(progress('compile', 'Rerun 2/6...'), { stage: 'compile', pass: 3 });
  assert.deepEqual(progress('preview'), { stage: 'preview', pass: null });
});

test('LuaLaTeX stays monotone through dependency recovery, local Biber, and a new native call', () => {
  const progress = createCompileControlProgress('lualatex');
  assert.equal(progress('compile', 'Running lualatex...').pass, 1);
  assert.deepEqual(progress('packages', 'luaotfload'), { stage: 'packages', pass: null });
  progress('mount', 'Mounting files...');
  assert.equal(progress('compile', 'Running lualatex...').pass, 2);
  assert.deepEqual(progress('bibliography-assets', { value: 400, max: 1024 }), {
    stage: 'bibliography-assets', pass: null, value: 400, max: 1024,
  });
  assert.deepEqual(progress('bibliography-preparing'), { stage: 'bibliography-preparing', pass: null });
  assert.deepEqual(progress('bibliography'), { stage: 'bibliography', pass: null });
  progress('compiling', 'Compiling...');
  assert.equal(progress('compile', 'Running lualatex...').pass, 3);
  assert.equal(progress('compile', 'Rerun 1/2...').pass, 4);
  progress('mount', 'Mounting files...');
  assert.equal(progress('compile', 'Running lualatex...').pass, 5);
  // BusyTeX can recover inside the same native call, keeping its prior rerun ordinal.
  assert.equal(progress('compile', 'Rerun 2/3...').pass, 6);
  progress('compiling', 'Compiling...');
  assert.equal(progress('compile', 'Running lualatex...').pass, 7);
  assert.equal(progress('compile', 'Rerun 1/2...').pass, 8);
  assert.equal(createCompileControlProgress('lualatex')('compile', 'Running lualatex...').pass, 1);
});

test('companion documents and GlyphTeX keep indeterminate typesetting progress', () => {
  const progress = createCompileControlProgress('pdflatex');
  assert.equal(progress('compile', 'Running pdflatex...').pass, 1);
  assert.deepEqual(progress('companion', 'article.tex'), { stage: 'companion', pass: null });
  progress('loading', 'Preparing compilation...');
  progress('companion', 'article.tex');
  progress('mount', 'Mounting files...');
  assert.equal(progress('compile', 'Running pdflatex...').pass, null);
  assert.equal(progress('compile', 'Rerun 1/2...').pass, null);
  progress('compiling', 'Compiling...');
  assert.equal(progress('compile', 'Running pdflatex...').pass, 2);

  const unicode = createCompileControlProgress('xelatex');
  assert.deepEqual(unicode('compiling'), { stage: 'compiling', pass: null });
  assert.deepEqual(unicode('compile', 'Running xelatex...'), { stage: 'compile', pass: null });
  assert.deepEqual(unicode('compile', 'Rerun 1/4...'), { stage: 'compile', pass: null });
});

test('generic, malformed, duplicate, mismatched and unbracketed pass events remain indeterminate', () => {
  const progress = createCompileControlProgress('pdflatex');
  assert.equal(progress('packages', 'Running pdflatex...').pass, null);
  assert.equal(progress('compile', 'Running lualatex...').pass, null);
  assert.equal(progress('compile', 'Rerun 1/2...').pass, null);
  assert.equal(progress('compile', 'Running pdflatex...').pass, 1);
  assert.equal(progress('compile', 'Rerun 1/2...').pass, 2);
  for (const detail of ['Rerun 1/2...', 'Rerun 3/2...', 'Rerun 2/00...', 'Rerun 2/9007199254740992...',
    'Rerun 2/3...\n', 'Compiling...', 'Building bibliography...', { value: 1, max: 2 }]) {
    assert.deepEqual(progress('compile', detail), { stage: 'compile', pass: null });
  }
  progress('compiling', 'Compiling...');
  assert.equal(progress('compile', 'Rerun 2/2...').pass, null);
  assert.equal(progress('compile', 'Running pdflatex...').pass, 3);
});

test('determinate transfer progress uses measured bytes and a trustworthy positive total', async () => {
  const progress = createCompileControlProgress('xelatex');
  const bytes = new Uint8Array([1, 2, 3]);
  const measured = [];
  const known = observeRuntimeTransfer(new Response(bytes, { headers: { 'Content-Length': '3' } }),
    (detail) => measured.push(progress('runtime-download', detail)));
  assert.deepEqual(new Uint8Array(await known.arrayBuffer()), bytes);
  assert.deepEqual(measured, [
    { stage: 'runtime-download', pass: null, value: 0, max: 3 },
    { stage: 'runtime-download', pass: null, value: 3, max: 3 },
  ]);

  const unknown = [];
  const compressed = observeRuntimeTransfer(new Response(bytes, { headers: { 'Content-Encoding': 'br', 'Content-Length': '2' } }),
    (transfer) => unknown.push(progress('packages', { name: 'graphics', ...transfer })));
  await compressed.arrayBuffer();
  assert.equal(unknown.at(-1).value, 3);
  assert.ok(unknown.every(({ max }) => max === undefined));
  assert.deepEqual(progress('packages', { name: 'graphics', value: 8, max: 7 }), {
    stage: 'packages', pass: null, value: 8, max: undefined,
  });
  assert.equal(progress('packages', { value: 0, max: 0 }).max, undefined);
  assert.deepEqual(progress('packages', { value: '3', max: 3 }), { stage: 'packages', pass: null });
  assert.deepEqual(progress('packages', { value: -1, max: 3 }), { stage: 'packages', pass: null });
  assert.deepEqual(progress('index', { value: 3, max: 3 }), { stage: 'index', pass: null });
});

test('shows only current public asset basenames and omits project attachments and completed transfers', () => {
  const progress = createCompileControlProgress('pdflatex');
  assert.deepEqual(progress('runtime-download', busyTexTransfer()).assetNames, ['busytex.wasm']);
  assert.deepEqual(progress('runtime-download', busyTexTransfer({ name: 'BusyTeX', value: 20 })).assetNames, ['busytex.wasm.gz']);
  const detail = { value: 0, max: 30, assetNames: ['tectonic_wasm.wasm', 'tectonic-bundle.tar.gz',
    '../project.tex', '/local/file.otf', 'https://example.com/private', 'private?token=abc'] };
  assert.deepEqual(progress('runtime-download', detail).assetNames, ['tectonic_wasm.wasm', 'tectonic-bundle.tar.gz']);
  assert.equal(progress('attachments', detail).assetNames, undefined);
  assert.equal(progress('font-assets', { ...detail, downloadComplete: true }).assetNames, undefined);
});
