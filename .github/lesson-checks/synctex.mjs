import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseSyncTeX, pdfLocation, sourceCandidates } from '../../src/latex/synctex.js';

const files = {
  'guide/issue/main.tex': [
    '\\documentclass{article}',
    '\\pagestyle{empty}',
    '\\begin{document}',
    '\\noindent Departure time at the harbour.\\par',
    '\\noindent The following vessel is bound for Alexandria.\\par',
    '\\newpage',
    '\\input{chapters/stops}',
    '\\newpage',
    '\\input{../stops}',
    '\\end{document}',
  ].join('\n'),
  'guide/issue/chapters/stops.tex': [
    '\\noindent Morning departures from the eastern pier.\\par',
    '\\noindent Afternoon departures at the main terminal.\\par',
    '\\newpage',
    '\\noindent Evening departures at the western pier.\\par',
  ].join('\n'),
  'guide/stops.tex': '\\noindent Final connection to the island.\\par',
  'stops.tex': 'Archived itinerary.',
};
const root = await mkdtemp(join(tmpdir(), 'lesson-sync-'));
const work = join(root, 'guide/issue');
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
  await mkdir(join(work, 'chapters'), { recursive: true });
  for (const [path, source] of Object.entries(files)) await writeFile(join(root, path), source + '\n');
  run('pdflatex', ['-no-shell-escape', '-recorder', '-synctex=1', '-halt-on-error', '-interaction=nonstopmode', 'main.tex']);
  const data = gunzipSync(await readFile(join(work, 'main.synctex.gz'))).toString();
  // TeX's file recorder identifies the files actually read independently
  // of SyncTeX. Include a same-named inactive file at the project root.
  const log = await readFile(join(work, 'main.fls'), 'utf8');
  const paths = text => new Map([...text].map(([, name]) => [relative(root, resolve(work, name)), name])
    .filter(([path]) => Object.hasOwn(files, path)));
  const opened = paths(log.matchAll(/^INPUT (.*)$/gm));
  const tags = paths(data.matchAll(/^Input:\d+:(.*)$/gm));
  assert.deepEqual([...opened.keys()].sort(), Object.keys(files).filter(path => path !== 'stops.tex').sort());
  assert.deepEqual([...tags.keys()].sort(), [...opened.keys()].sort());
  // BusyTeX mounts the project at / rather than the host's temporary folder.
  const map = parseSyncTeX(data.replaceAll(':' + root + '/', ':/'), files, 'guide/issue/main.tex', null, null, 0, new Set(), 'pdflatex');
  assert.deepEqual([...map.lines.keys()].sort(), [...opened.keys()].sort());
  const main = 'guide/issue/main.tex';
  const local = 'guide/issue/chapters/stops.tex';
  const cases = [[main, 4, 1], [main, 5, 1], [local, 1, 2], [local, 2, 2], [local, 4, 3], ['guide/stops.tex', 1, 4]];
  for (const [path, line, page] of cases) {
    const point = synctex('view', '-i', line + ':0:' + tags.get(path));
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
    assert.equal(resolve(work, match.Input), join(root, path));
    assert.equal(Number(match.Line), line);
    const [best] = sourceCandidates(map, page, x, y);
    assert.deepEqual([best.path, best.line], [path, line]);
  }
  assert.equal(pdfLocation(map, 'stops.tex', 1, 0), null);
  assert.deepEqual(sourceCandidates(map, 5, 140, 134), []);
  assert.deepEqual(sourceCandidates(map, 1, 10, 10), []);
  console.log('Native SyncTeX verified forward and reverse navigation on six lines in three files over four pages against the TeX recorder.');
} finally {
  await rm(root, { recursive: true, force: true });
}
