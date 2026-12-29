import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import * as Y from 'yjs';
import { projectMaps, putProject, snapshot, sourceUndoManager } from '../../src/latex/project.js';
import { anchorSection, sectionSource } from '../../src/latex/sectionNavigation.js';
import { restorationPlan, restoreRevision } from '../../src/latex/versionRecovery.js';

const path = 'main.tex';
const newline = fc.constantFrom('\r', '\r\n', '\n');
const phrase = fc.array(fc.constantFrom('sample', '測定', 'تجربة', 'e\u0301', '🧪', '🧀', ' ', '  ', '\t', '\\cite{ref}'),
  { maxLength: 10 }).map(tokens => tokens.join(''));
const prose = fc.array(fc.tuple(phrase, newline), { maxLength: 5 }).map(lines => lines.flat().join(''));

function withSource(source, check) {
  const doc = new Y.Doc();
  try {
    putProject(doc, { title: 'Study', main: path, engine: 'xelatex', files: { [path]: source } });
    check(doc, projectMaps(doc).files);
  } finally {
    doc.destroy();
  }
}

test('restoring a LaTeX revision and undoing it preserves exact Unicode and line endings', () => {
  fc.assert(fc.property(prose, prose, phrase, (saved, draft, common) => {
    withSource(common + draft, (doc, files) => {
      const current = snapshot(doc);
      const previous = { ...current, files: { [path]: common + saved } };
      const plan = restorationPlan(previous, current, [{ path }]);
      const undo = sourceUndoManager(files.get(path));
      assert.equal(restoreRevision(doc, plan, undo), true);
      assert.deepEqual(snapshot(doc), previous);
      undo.undo();
      assert.deepEqual(snapshot(doc), current);
      undo.redo();
      assert.deepEqual(snapshot(doc), previous);
    });
  }));
});

test('Write section body follows the original heading after an earlier heading is inserted', () => {
  fc.assert(fc.property(newline, phrase, newline, (afterHeading, note, otherBreak) => {
    const raw = '\\section{Results}';
    withSource(raw + afterHeading + 'Body' + otherBreak + 'Next', (doc, files) => {
      const anchor = anchorSection(files, { path, from: 0, raw, title: 'Results' });
      const prefix = raw + otherBreak + '% ' + note + otherBreak;
      files.get(path).insert(0, prefix);
      const section = sectionSource(doc, files, anchor);
      assert.equal(section.from, prefix.length);
      assert.deepEqual(section.body, { path, line: 4, column: 1 });
    });
  }), { examples: [['\r', '', '\r'], ['\r', '', '\n']] });
});
