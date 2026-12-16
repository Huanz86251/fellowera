import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { newProjectFileExtensions, planNewProjectFile, typedProjectFileExtension } from '../src/latex/newProjectFile.js';
import { addFiles, putProject, snapshot } from '../src/latex/project.js';
import { templateProject } from '../src/latex/templates.js';

const project = { files: { 'main.tex': 'Existing main', 'sections/METHOD.tex': 'Existing method' }, main: 'main.tex' };

test('uses the chosen extension for a new filename without one', () => {
  const path = 'release.2/results';
  assert.equal(typedProjectFileExtension(path), '');
  assert.deepEqual(planNewProjectFile(project, path), { path: path + '.tex', content: '', line: 1 });
  for (const extension of newProjectFileExtensions) {
    assert.equal(planNewProjectFile(project, path, { extension }).path, path + extension);
  }
});

test('preserves explicit supported extensions, spelling and nested paths', () => {
  for (const path of ['refs/library.BIB', 'code/format.STY', 'plain/project notes.txt', 'notes/readme.md', '附录/预处理.lua', 'classes/report.cls']) {
    assert.deepEqual(planNewProjectFile(project, path, { extension: '.tex', startDocument: true }), { path, content: '', line: 1 });
  }
  assert.equal(typedProjectFileExtension('paper.CONTENT.TEX'), '.tex');
});

test('rejects unsupported extensions, dotfiles, the reserved name and duplicates after extension resolution', () => {
  for (const path of ['cover.pdf', 'report.', 'results.yaml']) {
    assert.throws(() => planNewProjectFile(project, path), { code: 'new-file-type' });
  }
  assert.throws(() => planNewProjectFile(project, 'test', { extension: '.pdf' }), { code: 'new-file-type' });
  assert.throws(() => planNewProjectFile(project, 'appendix/.hidden.tex'), { code: 'new-file-dotfile' });
  assert.throws(() => planNewProjectFile(project, '.STRATA-REVIEW.JSON'), { code: 'new-file-reserved' });
  for (const path of ['sections/method', 'sections/METHOD.TEX']) {
    assert.throws(() => planNewProjectFile(project, path), { code: 'new-file-duplicate' });
  }
  for (const path of ['parts/../new.tex', 'parts//new.tex', 'n'.repeat(237)]) {
    assert.throws(() => planNewProjectFile(project, path), /relative project path/);
  }
  assert.equal(planNewProjectFile(project, 'n'.repeat(236)).path.length, 240);
});

test('starts an optional standalone .tex at the body of the existing blank template without changing main', () => {
  const doc = new Y.Doc();
  try {
    putProject(doc, project);
    const initial = snapshot(doc);
    const empty = planNewProjectFile(initial, 'sections/addendum');
    const starter = planNewProjectFile(initial, 'standalone/Supplement.TeX', { extension: '.bib', startDocument: true });
    const blank = templateProject('blank').files['main.tex'];
    assert.equal(starter.content, blank);
    assert.equal(blank.split('\n')[starter.line - 2], '\\begin{document}');
    addFiles(doc, { [empty.path]: empty.content, [starter.path]: starter.content });
    const next = snapshot(doc);
    assert.equal(next.main, project.main);
    assert.deepEqual(next.files, { ...project.files, 'sections/addendum.tex': '', 'standalone/Supplement.TeX': blank });
  } finally { doc.destroy(); }
});
