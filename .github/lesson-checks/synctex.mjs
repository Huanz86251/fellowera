import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseSyncTeX, pdfLocation, sourceCandidates } from '../../src/latex/synctex.js';

const files = {
  'main.tex': [
    '\\documentclass{article}',
    '\\pagestyle{empty}',
    '\\begin{document}',
    '\\noindent Departure time at the harbour.\\par',
    '\\noindent The following vessel is bound for Alexandria.\\par',
    '\\newpage',
    '\\input{chapters/stops}',
    '\\end{document}',
  ].join('\n'),
  'chapters/stops.tex': [
    '\\noindent Morning departures from the eastern pier.\\par',
    '\\noindent Afternoon departures at the main terminal.\\par',
    '\\newpage',
    '\\noindent Evening departures at the western pier.\\par',
  ].join('\n'),
};
const work = await mkdtemp(join(tmpdir(), 'lesson-sync-'));
function run(command, args) {
  return execFileSync(command, args, { cwd: work, encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: work } });
}

function synctex(direction, flag, position) {
  const output = run('synctex', [direction, flag, position, ...(direction === 'view' ? ['-o', 'main.pdf'] : [])]);
  const first = output.split('SyncTeX result begin')[1]?.split('SyncTeX result end')[0].trim();
  assert.ok(first, 'Missing SyncTeX result for ' + position);
  return Object.fromEntries([...first.matchAll(/^(\w+):(.+)$/gm)].map(([, key, value]) => [key, value]));
}

try {
  await mkdir(join(work, 'chapters'));
  for (const [path, source] of Object.entries(files)) await writeFile(join(work, path), source + '\n');
  run('pdflatex', ['-no-shell-escape', '-synctex=1', '-halt-on-error', '-interaction=nonstopmode', 'main.tex']);
  const data = gunzipSync(await readFile(join(work, 'main.synctex.gz'))).toString();
  const map = parseSyncTeX(data, files, 'main.tex');
  const cases = [['main.tex', 4, 1], ['main.tex', 5, 1], ['chapters/stops.tex', 1, 2],
    ['chapters/stops.tex', 2, 2], ['chapters/stops.tex', 4, 3]];
  for (const [path, line, page] of cases) {
    const point = synctex('view', '-i', line + ':0:' + path);
    assert.equal(Number(point.Page), page);
    const loc = pdfLocation(map, path, line, 0);
    assert.equal(loc.page, page);
    assert.ok(Math.abs(loc.left - Number(point.x)) < 1, 'Line start moved horizontally');
    assert.ok(loc.top <= Number(point.y) && Number(point.y) <= loc.bottom, 'Baseline outside the selected row');

    // Query inside the first word. Keep reverse lookup independent of the
    // line selected by the app and of page offsets in different TeX releases.
    const x = Number(point.x) + 10;
    const y = Number(point.y);
    const match = synctex('edit', '-o', [page, x, y, 'main.pdf'].join(':'));
    assert.equal(resolve(work, match.Input), join(work, path));
    assert.equal(Number(match.Line), line);
    const [best] = sourceCandidates(map, page, x, y);
    assert.deepEqual([best.path, best.line], [path, line]);
  }
  assert.equal(pdfLocation(map, 'stops.tex', 1, 0), null);
  assert.deepEqual(sourceCandidates(map, 4, 140, 134), []);
  assert.deepEqual(sourceCandidates(map, 1, 10, 10), []);
  console.log('Native SyncTeX verified forward and reverse navigation on five lines in two files over three pages.');
} finally {
  await rm(work, { recursive: true, force: true });
}
