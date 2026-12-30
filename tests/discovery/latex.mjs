import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import * as Y from 'yjs';
import { projectMaps, putProject, snapshot, sourceUndoManager } from '../../src/latex/project.js';
import { captureRoomDeparture, restoreRoomDeparture, roomDepartureRecord } from '../../src/latex/roomDeparture.js';
import { approveRoomText, inspectRoomText, takeRoomApproval } from '../../src/latex/roomTextConflict.js';
import { countManuscript } from '../../src/latex/manuscript.js';
import { findProjectMatches } from '../../src/latex/projectSearch.js';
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

test('literal line breaks match the same ranges as a normalized editor view', () => {
  const text = fc.array(fc.oneof(newline, phrase), { maxLength: 18 }).map(parts => parts.join(''));
  fc.assert(fc.property(text, fc.integer({ min: 1, max: 5 }), (source, count) => {
    // Count one visible unit for CRLF. Map each boundary back to the
    // original file without interpreting any part of the query as a regex.
    const offsets = [0];
    let visible = '';
    for (let i = 0; i < source.length;) {
      const char = source[i++];
      if (char === '\r' && source[i] === '\n') i++;
      visible += char === '\r' ? '\n' : char;
      offsets.push(i);
    }
    const query = '\n'.repeat(count);
    const expected = [];
    for (let at = visible.indexOf(query); at >= 0; at = visible.indexOf(query, at + count)) {
      expected.push([offsets[at], offsets[at + count]]);
    }
    const { matches } = findProjectMatches({ files: { [path]: source }, query, replacement: 'X' });
    assert.deepEqual(matches.map(({ from, to }) => [from, to]), expected);
  }), { examples: [['A\r\nB', 2], ['\n\r\r\n\n', 2]] });
});

test('caption formatting and comment line endings leave the body estimate intact', () => {
  const title = fc.constantFrom('Daily rainfall', '測定結果', 'ملخص البيانات', 'Daily \\{rainfall\\}');
  const format = fc.array(fc.constantFrom('textbf', 'emph', 'textit'), { maxLength: 5 });
  fc.assert(fc.property(newline, newline, title, format, (breakA, breakB, text, wrappers) => {
    const nested = wrappers.reduce((value, name) => '\\' + name + '{' + value + '}', text);
    const caption = '\\caption[Brief summary]% ignore }' + breakA + '{' + nested + ' $x$}';
    const sample = 'Rain fell.' + breakB + '\\begin{figure}[htbp]' + caption + '\\end{figure}' + breakA + 'Birds sang.';
    const measure = source => countManuscript({ main: path, files: { [path]: source } }).count;
    assert.deepEqual(measure(sample), { words: 4, characters: 0, formulas: 1 });
    assert.deepEqual(measure(sample + ' Extra words.'), { words: 6, characters: 0, formulas: 1 });
  }), { examples: [['\r', '\r\n', 'Daily rainfall', ['emph']]] });
});

test('a cold room merge follows the chosen text even beside earlier deletions', () => {
  const token = fc.constantFrom('Results', '測定', 'A\r\nB', 'e\u0301', '🧪', 'تجربة');
  fc.assert(fc.property(phrase, token, token, phrase, fc.boolean(), fc.boolean(), fc.boolean(),
    (prefix, a, b, suffix, reverse, overlap, keepDeletion) => {
      // Compare two replicas with the intended plain strings, without using Yjs IDs as the oracle.
      withSource(prefix + '-' + a + '-' + b + '-' + suffix, (original, files) => {
        const start = prefix.length;
        const source = files.get(path);
        for (const position of [start + a.length + b.length + 2, start + a.length + 1, start]) source.delete(position, 1);
        const peer = new Y.Doc();
        const restored = new Y.Doc();
        try {
          captureRoomDeparture(original);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(original));
          const other = projectMaps(peer).files.get(path);
          const [deletion, replacement] = reverse ? [other, source] : [source, other];
          deletion.delete(start, overlap ? a.length + b.length : a.length);
          replacement.delete(start + a.length, b.length);
          replacement.insert(start + a.length, 'Revised');
          Y.applyUpdate(restored, Y.encodeStateAsUpdate(original));
          restoreRoomDeparture(restored, structuredClone(roomDepartureRecord(original)));
          const delta = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(restored));
          const inspect = () => inspectRoomText(restored, peer, undefined, delta, Y.snapshot(peer), takeRoomApproval(restored));
          const first = inspect();
          if (overlap) {
            const choices = ['', a + 'Revised'];
            assert.deepEqual(first?.review?.changes.map(change => [change.local.text, change.room.text]),
              [reverse ? choices.toReversed() : choices]);
            assert.ok(approveRoomText(restored, first.review, [keepDeletion === reverse ? 'room' : 'local']));
          } else assert.equal(first, undefined);
          Y.applyUpdate(restored, overlap ? inspect().update : delta);
          const update = Y.encodeStateAsUpdate(restored, Y.encodeStateVector(peer));
          Y.applyUpdate(peer, update);
          Y.applyUpdate(peer, update);
          const kept = keepDeletion ? '' : a + 'Revised';
          const expected = prefix + (overlap ? kept : 'Revised') + suffix;
          for (const doc of [restored, peer]) assert.equal(snapshot(doc).files[path], expected);
        } finally {
          peer.destroy();
          restored.destroy();
        }
      });
    }), { examples: [['', 'A', 'B', '', false, true, true], ['', 'A', 'B', '', true, false, false]] });
});
