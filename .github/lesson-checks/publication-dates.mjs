// Classic BibTeX ignores the BibLaTeX date field. Verify what a printed citation actually retains.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { parseBibliographyInput } from '../../src/latex/bibliographyImport.js';

const ris = ['TY  - JOUR', 'ID  - tide', 'TI  - Tide tables', 'AU  - Lee, Mia',
  'JO  - Coastal Letters', 'Y1  - 2024/02/29/', 'Y2  - 2025/06/03/', 'ER  -', ''].join('\n');
const [entry] = parseBibliographyInput('tides.ris', new TextEncoder().encode(ris)).entries;
const cwd = await mkdtemp(join(tmpdir(), 'publication-dates-'));
try {
  await writeFile(join(cwd, 'library.bib'), entry.prefix + entry.key + entry.suffix);
  await writeFile(join(cwd, 'paper.aux'), '\\relax\n\\citation{tide}\n\\bibstyle{plain}\n\\bibdata{library}\n');
  const log = execFileSync('bibtex8', ['-8', 'paper'], { cwd, encoding: 'utf8', env: { ...env, HOME: cwd }, timeout: 15000 });
  assert.doesNotMatch(log, /Warning--/u);
  const bbl = await readFile(join(cwd, 'paper.bbl'), 'utf8');
  assert.match(bbl, /February 2024/u);
  assert.doesNotMatch(bbl, /2025/u);
  console.log('BibTeX8 printed the publication month and year with plain.bst.');
} finally {
  await rm(cwd, { recursive: true, force: true });
}
