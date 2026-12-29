import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { visualTarget } from '../src/latex/authoring.js';
import { formulaBoxesAt, formulaTarget } from '../src/latex/mathEditing.js';
import { glyphtexWasm } from '../src/latex/runtime-config.js';
import { mapProjectPath, parseSyncTeX, pdfLineLocation, pdfLocation, sourceCandidates } from '../src/latex/synctex.js';
import { localTexCompiler } from './fixtures/latex-engine.mjs';
import { nativeSyncProject } from './fixtures/latex-sync-project.mjs';

const output = '.local/latex-native-sync';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const run = (command, args) => execFileSync(command, args, { maxBuffer: 32 * 1024 * 1024 });

function wordCenter(page, word) {
  const box = [...page.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .find((match) => match[5] === word);
  assert(box, 'Missing rendered word ' + word);
  const [left, top, right, bottom] = box.slice(1, 5).map(Number);
  return [(left + right) / 2, (top + bottom) / 2];
}

test('XeLaTeX preserves exact input identities and document geometry', async (t) => {
  const font = new Uint8Array(await readFile('public/engines/pdf-edit/NotoSansCJKsc-Regular.otf'));
  const { main, files } = nativeSyncProject(font);
  const baseline = await localTexCompiler({ upstream: true });
  const delivered = await localTexCompiler();
  const original = await baseline(files, main);
  const revised = await delivered(files, main);
  const raw = revised.syncTexData;
  assert.match(raw, /^Input:1:\/glyphtex-vfs\/main\.tex$/m);
  assert.match(raw, /^Input:\d+:\/glyphtex-vfs\/chapters\/data\.tex$/m);
  assert.match(raw, /^Input:\d+:\/glyphtex-vfs\/\.\.\/chapters\/data\.tex$/m);
  assert.equal(parseSyncTeX(original.syncTexData, files, main).lines.size, 0);
  assert.deepEqual(revised.referencesAux, original.referencesAux);

  await mkdir(output, { recursive: true });
  const pdfs = [output + '/upstream.pdf', output + '/delivered.pdf'];
  await Promise.all([
    writeFile(pdfs[0], original.pdf), writeFile(pdfs[1], revised.pdf),
    writeFile(output + '/upstream.synctex', original.syncTexData), writeFile(output + '/delivered.synctex', raw),
  ]);
  const pages = pdfs.map((path) => run('pdftotext', ['-bbox', '-enc', 'UTF-8', path, '-']).toString('utf8')
    .match(/<page\b[^>]*>[\s\S]*?<\/page>/g));
  assert.equal(pages[1].length, 3);
  assert.deepEqual(pages[1], pages[0]);
  assert.match(pages[1][2], /参见第<\/word>\s*<word[^>]+>2<\/word>/);
  for (let page = 1; page <= 3; page++) {
    const rasters = pdfs.map((path) => run('pdftoppm', ['-r', '144', '-f', String(page), '-l', String(page), '-singlefile', path]));
    assert(rasters[1].equals(rasters[0]), 'RGB pixels changed on page ' + page);
  }

  const map = parseSyncTeX(raw, files, main);
  const chapters = ['report/chapters/data.tex', 'chapters/data.tex'];
  assert.deepEqual([...map.lines.keys()].sort(), [main, ...chapters].sort());
  assert.equal(pdfLocation(map, main, 7).page, 1);
  for (const [index, path] of chapters.entries()) {
    const page = index + 2;
    const sheet = pages[1][page - 1];
    const formulaPoint = wordCenter(sheet, '142');
    const formula = formulaTarget(files, sourceCandidates(map, page, ...formulaPoint));
    assert.equal(formula?.path, path);
    assert.equal(formula?.line, 3);
    assert.match(formula.text, /^\\\[[\s\S]*149[\s\S]*\\\]$/);
    for (const line of [formula.line, formula.line + 1, formula.last]) {
      const mark = pdfLineLocation(formulaBoxesAt(files[path], line, 1, map.lines.get(path)));
      assert.equal(mark.page, page);
      assert(mark.left <= formulaPoint[0] && mark.right >= formulaPoint[0] &&
        mark.top <= formulaPoint[1] && mark.bottom >= formulaPoint[1]);
    }
    const prose = index ? '外层同名文件中的中文句子。' : '本地章节保留了中文正文和字词。';
    const text = visualTarget(files, sourceCandidates(map, page, ...wordCenter(sheet, prose)), prose);
    assert.deepEqual([text?.path, text?.line], [path, 2]);
    assert.equal(formulaTarget(files, sourceCandidates(map, page, ...wordCenter(sheet, prose))), null);
    const repeated = '重复的校准记录。';
    const repeatedTarget = visualTarget(files, sourceCandidates(map, page, ...wordCenter(sheet, repeated)), repeated);
    assert.deepEqual([repeatedTarget?.path, repeatedTarget?.line], [path, 6]);
  }
  const result = { pages: 3, paths: [...map.lines.keys()], wordGeometryEqual: true, rgb144DpiEqual: true,
    upstreamWasmSha256: hash(await readFile('node_modules/glyphtex-engine/wasm/tectonic_wasm.wasm')),
    deliveredWasmSha256: hash(await readFile('public/' + glyphtexWasm)) };
  await writeFile(output + '/comparison.json', JSON.stringify(result, null, 2) + '\n');
  t.diagnostic(JSON.stringify(result));
});

test('virtual source keys resolve relative to the entry and never fall back to the same basename', () => {
  const main = 'report/main.tex';
  const paths = [main, 'report/chapters/data.tex', 'chapters/data.tex', 'data.tex'];
  assert.equal(mapProjectPath('/glyphtex-vfs/main.tex', paths, main), main);
  assert.equal(mapProjectPath('/glyphtex-vfs/chapters/data.tex', paths, main), paths[1]);
  assert.equal(mapProjectPath('/glyphtex-vfs/../chapters/data.tex', paths, main), paths[2]);
  assert.equal(mapProjectPath('/glyphtex-vfs/../../data.tex', paths, main), undefined);
  assert.equal(mapProjectPath('/glyphtex-vfs/missing/data.tex', paths, main), undefined);
});

test('BusyTeX navigation follows the real input across parent folders and never borrows another source', () => {
  const main = 'guide/issue/main.tex';
  const parent = 'guide/stops.tex';
  const local = 'guide/issue/stops.tex';
  const paths = [main, parent, local, 'stops.tex', 'article.cls', 'guide/cafe\u0301.tex'];
  const files = Object.fromEntries(paths.map(path => [path, 'Same line.']));
  const inputs = [
    ['/guide/issue/./stops.tex', local],
    ['/guide/issue/../stops.tex', parent],
    ['../stops.tex', parent],
    ['./stops.tex', local],
    ['/guide/issue/../café.tex', paths[5]],
    ['/texlive/texmf-dist/tex/latex/base/article.cls', undefined],
    ['/guide/issue/../../../stops.tex', undefined],
    ['../missing/stops.tex', undefined],
    ['/stops.tex', 'stops.tex'],
  ];
  for (const engine of ['pdflatex', 'lualatex']) {
    for (const [path, expected] of inputs) {
      const raw = ['Input:1:' + path, '{1', 'h1,1:6578176,13156352:6578176,657817,0', '}1'].join('\n');
      const map = parseSyncTeX(raw, files, main, null, null, 0, new Set(), engine);
      assert.deepEqual([...map.lines.keys()], expected ? [expected] : [], engine + ' ' + path);
    }
  }
});

test('a generated TeX input cannot acquire the identity of a shadowed project file', async () => {
  const compiled = await localTexCompiler();
  const files = { 'main.tex': [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\newwrite\\content',
    '\\immediate\\openout\\content=chapter.tex',
    '\\immediate\\write\\content{Printed expansion only.}',
    '\\immediate\\closeout\\content',
    '\\input{chapter}',
    '\\end{document}',
  ].join('\n'), 'chapter.tex': 'This is the saved source.' };
  const result = await compiled(files);
  assert.doesNotMatch(result.syncTexData, /^Input:\d+:\/glyphtex-vfs\/chapter\.tex$/m);
  assert(!parseSyncTeX(result.syncTexData, files, 'main.tex').lines.has('chapter.tex'));
  await mkdir(output, { recursive: true });
  const pdf = output + '/generated.pdf';
  await writeFile(pdf, result.pdf);
  const text = run('pdftotext', [pdf, '-']).toString('utf8');
  assert.match(text, /Printed expansion only/);
  assert.doesNotMatch(text, /saved source/);
});

test('XeLaTeX shared display tags exclude printed prose and ambiguous source commands', async () => {
  const examples = [
    { name: 'quoted-macro', code: '\\begin{quote}\n\\before\\[23+15=38\\]\\after\\par\n\\end{quote}', editable: false },
    { name: 'closing-macro', code: '\\before\n\\[\n23+15=38\n\\] \\after\\par', editable: false },
    { name: 'numbered-macro', code: '\\before\n\\begin{equation}\n23+15=38\n\\end{equation} \\after\\par', editable: false },
    { name: 'quoted-words', code: '\\begin{quote}\nUpstream\\[23+15=38\\]Downstream\\par\n\\end{quote}', editable: true },
    { name: 'closing-words', code: 'Upstream\n\\[\n23+15=38\n\\] Downstream\\par', editable: true },
  ];
  const main = 'paper/main.tex';
  const files = Object.fromEntries(examples.map(({ name, code }) => ['paper/' + name + '.tex', code + '\n']));
  files[main] = [
    '\\documentclass{article}',
    '\\usepackage{amsmath}',
    '\\newcommand{\\before}{Upstream}',
    '\\newcommand{\\after}{Downstream}',
    '\\begin{document}',
    examples.map(({ name }) => '\\input{' + name + '}').join('\n\\newpage\n'),
    '\\end{document}',
  ].join('\n');
  const compile = await localTexCompiler();
  const result = await compile(files, main);
  const map = parseSyncTeX(result.syncTexData, files, main);
  await mkdir(output, { recursive: true });
  const pdf = output + '/shared-display-tags.pdf';
  await writeFile(pdf, result.pdf);
  await writeFile(output + '/shared-display-tags.synctex', result.syncTexData);
  const pages = run('pdftotext', ['-bbox', '-enc', 'UTF-8', pdf, '-']).toString('utf8').match(/<page\b[^>]*>[\s\S]*?<\/page>/g);
  assert.equal(pages.length, examples.length);
  for (const [index, { name, editable }] of examples.entries()) {
    const sheet = pages[index], page = index + 1;
    for (const prose of ['Upstream', 'Downstream']) {
      assert.equal(formulaTarget(files, sourceCandidates(map, page, ...wordCenter(sheet, prose))), null, name + ' ' + prose);
    }
    const glyph = wordCenter(sheet, '23');
    const target = formulaTarget(files, sourceCandidates(map, page, ...glyph));
    const path = 'paper/' + name + '.tex';
    if (!editable) { assert.equal(target, null, name); continue; }
    assert.equal(target?.path, path, name);
    const mark = pdfLineLocation(formulaBoxesAt(files[path], target.line, target.column, map.lines.get(path)));
    assert(mark?.page === page && mark.top <= glyph[1] && mark.bottom >= glyph[1]
      && mark.left <= glyph[0] && mark.right >= glyph[0], name);
  }
});

test('XeLaTeX distinguishes current virtual writes from retained indexes and selectively evicts the old input', async () => {
  const compile = await localTexCompiler();
  const main = 'paper/main.tex';
  const preamble = '\\documentclass{article}\n';
  const chapter = 'paper/chapters/check.tex';
  const body = '\\section{Calibration}\\label{sec:reference}\nPhysical measurement.\n';
  const initial = {
    [main]: preamble + [
      '\\begin{document}', '\\newwrite\\jobindex', '\\immediate\\openout\\jobindex=main.idx',
      '\\immediate\\write\\jobindex{\\string\\indexentry{working source}{1}}',
      '\\immediate\\closeout\\jobindex', '\\include{chapters/check}', '\\end{document}',
    ].join('\n'),
    [chapter]: body,
    'paper/unused.idx': '\\indexentry{arbitrary original input}{84}\n',
  };
  const before = await compile(initial, main);
  assert(before.written.includes('main.idx'));
  assert(!before.written.includes('unused.idx'));
  assert(!before.outputs.some(({ name }) => name === 'unused.idx'));
  assert(before.referencesAux.files['chapters/check.aux'].includes('sec:reference'));
  const revised = {
    ...initial,
    [main]: preamble + '\\includeonly{}\n\\begin{document}\nReviewed reference \\ref{sec:reference}.\n\\include{chapters/check}\n\\end{document}\n',
  };
  const retained = await compile(revised, main, { retainOutputs: true });
  assert(retained.outputs.some(({ name }) => name === 'main.idx'));
  assert(!retained.written.includes('main.idx'));
  const after = await compile(revised, main, { retainOutputs: true, discardOutputs: ['main.idx'] });
  assert(!after.outputs.some(({ name }) => name === 'main.idx'));
  assert.equal(after.referencesAux.files['chapters/check.aux'], before.referencesAux.files['chapters/check.aux']);
  assert(!after.written.includes('chapters/check.aux'));
});
