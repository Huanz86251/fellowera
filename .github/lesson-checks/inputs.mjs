import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { env } from 'node:process';
import * as Y from 'yjs';
import { manuscriptBundle, savedManuscriptFileEntries } from '../../scripts/latex-account-mcp-file-context.mjs';
import { countManuscript } from '../../src/latex/manuscript.js';
import { putProject } from '../../src/latex/project.js';
import { documentStructure } from '../../src/latex/structure.js';

const main = 'paper/main.tex';
const files = {
  [main]: [
    '\\documentclass{article}', '\\begin{document}',
    '\\input chapters/first.tex', '\\input% continue on the next line', '  river',
    'Harbour\\\\\\input shore', '\\include{appendix}', '\\input{chapters/first}',
    '% \\input archive', '\\verb|\\input archive|', '\\end{document}',
  ].join('\r\n'),
  'paper/chapters/first.tex': '% Chapter title follows.\r\\section{Methods}\r% Skip this line only.\r\\input\r../summary\r',
  'summary.tex': 'Summary of observations.',
  'paper/river.tex': 'River samples.',
  'paper/shore.tex': 'Shore samples.',
  'paper/appendix.tex': 'Appendix.',
  'paper/archive.tex': 'Omitted.',
  'paper/chapters/river.tex': 'Wrong directory.',
};
const root = await mkdtemp(join(tmpdir(), 'lesson-inputs-'));
const doc = new Y.Doc();
try {
  await mkdir(join(root, 'paper/chapters'), { recursive: true });
  for (const [path, source] of Object.entries(files)) await writeFile(join(root, path), source);
  putProject(doc, { title: 'Field notes', main, files });
  const cwd = join(root, 'paper');
  execFileSync('pdflatex', ['-no-shell-escape', '-recorder', '-interaction=nonstopmode', '-halt-on-error', 'main.tex'],
    { cwd, timeout: 30_000, env: { ...env, HOME: root } });
  const log = await readFile(join(cwd, 'main.fls'), 'utf8');
  // Only compare project sources. TeX can record the same file more than once.
  const opened = [...new Set([...log.matchAll(/^INPUT (.*)$/gm)].map(([, file]) => relative(root, resolve(cwd, file)))
    .filter(path => Object.hasOwn(files, path)))];
  assert.deepEqual(opened, Object.keys(files).slice(0, 6));
  const bundle = manuscriptBundle(doc);
  assert.equal(bundle.next, null);
  assert.deepEqual(bundle.sections.map(({ path, text }) => [path, text]), opened.map(path => [path, files[path]]));
  const structure = documentStructure({ main, files });
  assert.deepEqual(structure.files, opened);
  assert.deepEqual(structure.headings.map(({ title, line }) => [title, line]), [['Methods', 2]]);
  assert.deepEqual(countManuscript({ main, files }).paths, opened);

  const sources = new Map(savedManuscriptFileEntries(doc).map(({ path, identity }) => [path, identity]));
  sources.delete('paper/chapters/first.tex');
  const scoped = manuscriptBundle(doc, undefined, { epoch: 2, sources });
  assert.deepEqual(scoped.sections.map(({ path }) => path), [main, ...opened.slice(3)]);
  console.log('TeX, the outline, word counts and MCP agree on six sources across CRLF and CR files. Hiding a chapter also removed its unique dependency.');
} finally {
  doc.destroy();
  await rm(root, { recursive: true, force: true });
}
