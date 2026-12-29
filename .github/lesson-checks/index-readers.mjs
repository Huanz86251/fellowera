import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { indexEntryPlan, indexEntryRequest } from '../../src/latex/indexAuthoring.js';
import { matchingIndexRows } from '../../src/latex/indexNavigation.js';

const main = 'main.tex';
const source = String.raw`\documentclass{article}
\usepackage{makeidx}
\makeindex
\begin{document}
Observation
\printindex
\end{document}`;
const from = source.indexOf('Observation');
const request = indexEntryRequest({ main, files: { [main]: source } }, { path: main, from, to: from + 'Observation'.length });
function marker(term, pages, parent = '', sort = '', references = pages.join(', ')) {
  const plan = indexEntryPlan(request, { name: 'main', term, parent, sort });
  assert.ok(plan.entry, term);
  return { ...plan, pages, references };
}

const gain = 'Gain@ 10! | "50%"';
const entries = [
  marker(gain, [1, 2, 3, 6], 'Sensors', 'Gain', '1--3, 6'),
  marker(gain, [4], 'Alerts', 'Gain'),
  marker('Côte', [5], 'Études', 'Coast'),
  marker('Sensors', [7]),
  marker('Delta', [10]),
  marker('Delta, offshore', [11]),
  marker('Flow', [12], 'Sensors'),
  marker('Flow', [13], 'Sensors, west'),
  marker('Flow, tidal', [14], 'Sensors'),
  marker('Estuary, north', [15]),
  marker('Law, civil', [16]),
];
// Check absent prefixes and a real subentry under the wrong parent.
const absent = [marker('Estuary', []), marker('Law', []), marker('Flow', [], 'Sensors, east')];
const observations = entries.flatMap(({ entry, pages }) => pages.map(page => ({ entry, page })))
  .sort((a, b) => a.page - b.page);
const body = observations.map(({ entry, page }) =>
  '\\setcounter{page}{' + page + '}Observation' + entry + '.\\clearpage').join('\n');

const cwd = await mkdtemp(join(tmpdir(), 'lesson-index-'));
try {
  const options = { cwd, timeout: 30_000, encoding: 'utf8', env: { ...env, HOME: cwd } };
  // Let TeX write the actual index records, including escaped punctuation.
  await writeFile(join(cwd, main), source.replace('Observation', body));
  execFileSync('pdflatex', ['-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', main], options);
  const input = await readFile(join(cwd, 'main.idx'), 'utf8');
  assert.equal(input.match(/\\indexentry\s*\{/g)?.length, observations.length);

  // Unicode collation can change row order. Compare each label and its parent
  // against the source pages instead of comparing the two files byte for byte.
  const mismatches = [];
  for (const name of ['makeindex', 'upmendex']) {
    const result = spawnSync(name, ['-i'], { ...options, input });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /\b0 rejected\b/);
    assert.match(result.stdout, /\\begin\{theindex\}/);
    for (const { entry, printed, references } of [...entries, ...absent]) {
      const rows = matchingIndexRows(result.stdout, printed).map(row => [row.visible, row.references]);
      const expected = references ? [[printed.term + ', ' + references, references]] : [];
      if (!isDeepStrictEqual(rows, expected)) mismatches.push({ name, entry, expected, rows });
    }
  }
  assert.deepEqual(mismatches, []);
  console.log('MakeIndex and upmendex verified index terms, parent labels, punctuation, page ranges and absent entries.');
} finally {
  await rm(cwd, { recursive: true, force: true });
}
