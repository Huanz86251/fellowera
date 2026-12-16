import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { diagnosticCount, lintGutter, setDiagnostics } from '@codemirror/lint';
import { EditorView, keymap, lineNumberMarkers, lineNumbers } from '@codemirror/view';
import { sourcePoint } from '../../src/latex/authoring.js';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import { currentReviewPath, indexCloudReviewThreads, locateReviewSelection, projectMaps, putProject, resolveCloudReviewAnchor, textReviewSourceId } from '../../src/latex/project.js';
import { sourceEditorCollaboration } from '../../src/latex/sourceEditorCollaboration.js';
import { projectSourceReviewMarks, sourceReviewMarks, sourceReviewMarkState, sourceReviewRanges, sourceReviewThreadAt } from '../../src/latex/sourceReviewMarks.js';

const path = 'chapters/observations.tex';
const quote = 'Gauge 🌊 reading\r\nThe water level rose.';
const source = `\\begin{document}\r\n${quote}\r\nOther results remain visible.\r\n\\end{document}\r\n`;

function setup(t, input = source) {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Estuary results', main: path, files: { [path]: input, 'appendix.tex': 'Separate file.' } });
  const text = projectMaps(doc).files.get(path);
  t.after(() => doc.destroy());
  return { doc, text };
}

function mark(text, id, from, to, file = path) {
  return { id, anchor: { path: file, sourceId: textReviewSourceId(text), quote: text.toString().slice(from, to),
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, to, -1)) } };
}

test('projects exact CRLF and Unicode anchors through the active binding, and never carries an old range through an edit', t => {
  const { doc, text } = setup(t);
  const { binding, extensions } = sourceEditorCollaboration(text, null, false);
  let state = EditorState.create({ doc: source, selection: { anchor: 2 }, extensions: [extensions, sourceReviewMarks(() => true)] });
  const from = source.indexOf(quote);
  const first = mark(text, 3, from, from + quote.length);
  const otherFile = projectMaps(doc).files.get('appendix.tex');
  const sameType = mark(otherFile, 4, 0, otherFile.length, 'appendix.tex');
  const before = state.doc.toString();

  state = state.update({ effects: projectSourceReviewMarks(state, path, text, [first, sameType], 'Comment') }).state;
  const [outline] = state.field(sourceReviewMarkState).ranges;
  assert.equal(state.field(sourceReviewMarkState).ranges.length, 1);
  assert.equal(outline.id, 3);
  assert.equal(state.sliceDoc(outline.from, outline.to), quote.replaceAll('\r\n', '\n'));
  assert.equal(state.doc.toString(), before);
  assert.equal(state.selection.main.head, 2);

  state = state.update({ changes: { from: 0, insert: 'Added\n' } }).state;
  assert.deepEqual(state.field(sourceReviewMarkState).ranges, []);
  assert.deepEqual(sourceReviewRanges(state, path, text, [first]), []);
  text.insert(0, 'Added\r\n');
  binding.refresh();
  const [moved] = sourceReviewRanges(state, path, text, [first]);
  assert.equal(moved.id, first.id);
  assert.equal(moved.from, outline.from + 'Added\n'.length);
  assert.equal(resolveCloudReviewAnchor(doc, first.anchor)?.source.slice(from + 'Added\r\n'.length, from + 'Added\r\n'.length + quote.length), quote);
  state = state.update({ effects: projectSourceReviewMarks(state, path, text, [first], 'Comment') }).state;
  assert.deepEqual(state.field(sourceReviewMarkState).ranges, [moved]);

  state = state.update({ effects: projectSourceReviewMarks(state, path, text, [], 'Comment') }).state;
  assert.deepEqual(state.field(sourceReviewMarkState).ranges, []);
});

test('marks each verified starting line once, keeping numbers and same-line diagnostics intact', t => {
  const { text } = setup(t);
  const { extensions } = sourceEditorCollaboration(text, null, false);
  let state = EditorState.create({ doc: source, extensions: [extensions, lineNumbers(), lintGutter(), sourceReviewMarks(() => true)] });
  const from = source.indexOf(quote);
  const first = mark(text, 1, from, from + quote.length);
  const nested = mark(text, 2, from + 1, from + 3);
  const later = mark(text, 3, source.indexOf('Other'), source.indexOf('Other') + 5);
  const stale = mark(text, 4, 0, 3);
  stale.anchor.quote = 'old';
  function lines() {
    const result = [];
    for (const markers of state.facet(lineNumberMarkers)) {
      markers.between(0, state.doc.length, (start, end, marker) => {
        assert.equal(start, end);
        assert.equal(start, state.doc.lineAt(start).from);
        assert.equal(marker.elementClass, 'cm-latex-review-line');
        assert.equal(marker.toDOM, undefined);
        result.push(state.doc.lineAt(start).number);
      });
    }
    return result;
  }
  const at = state.doc.line(2).from;
  state = state.update(setDiagnostics(state, [{ from: at, to: at + 5, severity: 'error', message: 'Check this command.' }])).state;
  const project = threads => state.update({ effects: projectSourceReviewMarks(state, path, text, threads, 'Comment') }).state;
  state = project([later, nested, stale, first]);
  assert.deepEqual(lines(), [2, 4]);
  assert.equal(diagnosticCount(state), 1);
  state = project([stale]);
  assert.deepEqual(lines(), []);
  assert.equal(diagnosticCount(state), 1);
  state = project([first]);
  state = state.update({ changes: { from: 0, insert: 'New line\n' } }).state;
  assert.deepEqual(lines(), []);
});

test('rejects boundary splits, changed quotes, same-path replacement, and CRLF without a capable projection', t => {
  const { doc, text } = setup(t);
  const { binding, extensions } = sourceEditorCollaboration(text, null, false);
  const from = source.indexOf(quote);
  const first = mark(text, 1, from, from + quote.length);
  const halfBreak = source.indexOf('\r\n') + 1;
  const beforeGlyph = source.indexOf('🌊');
  const bad = [mark(text, 3, halfBreak, halfBreak + 2), mark(text, 4, beforeGlyph, beforeGlyph + 1)];
  const state = EditorState.create({ doc: source, extensions });
  assert.deepEqual(sourceReviewRanges(state, path, text, bad), []);
  const legacy = EditorState.create({ doc: source, extensions: yCollab(text, null, { undoManager: false }) });
  assert.deepEqual(sourceReviewRanges(legacy, path, text, [first]), []);

  text.delete(from, 5);
  text.insert(from, 'Gauge?');
  binding.refresh();
  const changed = EditorState.create({ doc: text.toString(), extensions });
  assert.deepEqual(sourceReviewRanges(changed, path, text, [first]), []);
  const newText = new Y.Text(source);
  projectMaps(doc).files.set(path, newText);
  const newState = EditorState.create({ doc: source, extensions: sourceEditorCollaboration(newText, null, false).extensions });
  assert.deepEqual(sourceReviewRanges(newState, path, newText, [first]), []);
});

test('retains ordinary LF support and chooses a precise original thread inside overlapping marks', t => {
  const lf = source.replaceAll('\r\n', '\n');
  const { text } = setup(t, lf);
  const state = EditorState.create({ doc: lf, extensions: yCollab(text, null, { undoManager: false }) });
  const from = lf.indexOf('Gauge');
  const first = mark(text, 1, from, from + 5);
  assert.deepEqual(sourceReviewRanges(state, path, text, [first]), [{ id: 1, from, to: from + 5 }]);
  const ranges = [{ id: 7, from: 3, to: 15 }, { id: 1, from: 4, to: 10 }, { id: 4, from: 4, to: 10 }];
  assert.equal(sourceReviewThreadAt(ranges, 9), 4);
  assert.equal(sourceReviewThreadAt(ranges, 10), 7);
  assert.equal(sourceReviewThreadAt(ranges, 15), undefined);
});

test('activates the exact selected replacement when one discussion has multiple accepted ranges', t => {
  const { text } = setup(t, quote + '\r\n' + quote);
  const secondFrom = quote.length + '\r\n'.length;
  const first = { ...mark(text, 3, 0, quote.length), revision: 4 };
  const second = { ...mark(text, 3, secondFrom, text.length), revision: 4 };
  const { extensions } = sourceEditorCollaboration(text, null, false);
  const opened = [];
  let state = EditorState.create({ doc: text.toString(),
    extensions: [extensions, sourceReviewMarks((id, replacement) => { opened.push({ id, replacement }); return true; })] });
  state = state.update({ effects: projectSourceReviewMarks(state, path, text, [first, second], 'Comment') }).state;
  const [earlier, later] = state.field(sourceReviewMarkState).ranges;
  const run = state.facet(keymap).flat().find(({ key }) => key === 'Alt-Shift-Enter').run;
  for (const { from } of [later, earlier]) {
    state = state.update({ selection: { anchor: from + 1 } }).state;
    assert.equal(run({ state }), true);
  }
  assert.deepEqual(opened, [{ id: 3, replacement: second.anchor }, { id: 3, replacement: first.anchor }]);
});

test('paints and announces only the winning author on overlapping verified source marks', t => {
  const { text } = setup(t, '0123456789abcdefghijklmnopqrstuvwxyz');
  const human = { label: 'Mira', color: '#B48CFF' };
  const firstHost = { label: 'Mira’s Review client · AI #1', color: '#F07A7A', assistant: true };
  const secondHost = { label: 'Salim’s Review client · AI #2', color: '#6FA8FF', assistant: true };
  const threads = [
    { ...mark(text, 7, 0, 20), attribution: human },
    { ...mark(text, 2, 3, 12), attribution: firstHost },
    { ...mark(text, 3, 5, 14), attribution: secondHost },
    { ...mark(text, 4, 22, 26), attribution: firstHost },
  ];
  const { extensions } = sourceEditorCollaboration(text, null, false);
  const opened = [];
  let state = EditorState.create({ doc: text.toString(), selection: { anchor: 21 },
    extensions: [extensions, sourceReviewMarks((id) => { opened.push(id); return true; })] });
  state = state.update({ effects: projectSourceReviewMarks(state, path, text, threads, 'Open cloud comment') }).state;
  const painted = [];
  state.field(sourceReviewMarkState).marks.between(0, state.doc.length, (from, to, { spec }) => {
    painted.push([from, to, spec.attributes.title, spec.attributes.style, spec.class.includes('cm-latex-review-assistant')]);
  });
  const expected = [[0, 3, human], [3, 5, firstHost], [5, 14, secondHost], [14, 20, human], [22, 26, firstHost]];
  assert.deepEqual(painted, expected.map(([from, to, { label, color, assistant }]) =>
    [from, to, `${label}\nOpen cloud comment`, `--latex-review-comment-color: ${color}`, Boolean(assistant)]));

  const run = state.facet(keymap).flat().find(({ key }) => key === 'Alt-Shift-Enter').run;
  for (const [head, label, activated] of [[3, firstHost.label, true], [5, secondHost.label, true], [6, undefined, true],
    [14, human.label, true], [20, undefined, false], [22, firstHost.label, true]]) {
    const transaction = state.update({ selection: { anchor: head }, userEvent: 'select' });
    assert.equal(transaction.effects.find(effect => effect.is(EditorView.announce))?.value, label);
    state = transaction.state;
    assert.equal(run({ state }), activated);
  }
  assert.deepEqual(opened, [2, 3, 3, 7, 4]);
  state = state.update({ effects: projectSourceReviewMarks(state, path, text, [], 'Open cloud comment') }).state;
  assert.equal(state.field(sourceReviewMarkState).marks.size, 0);
  assert.equal(run({ state }), false);
});

test('keeps source-mark accent and verified author name stable across approvals and separates members and named tokens', async () => {
  const { authoredReviewColor, reviewDisplayActor, sourceReviewAttribution } = await import('../../src/latex/reviewIdentity.js');
  const { proposalAuthorship } = await import('../../src/latex/accountAiTasks.js');
  const t = (_, english) => english;
  const first = { id: 'f'.repeat(43), role: 'editor', kind: 'ai', displayName: 'مريم',
    mcpClient: { kind: 'oauth', name: 'Review client' }, hostConnectionNumber: 2 };
  const root = { id: 'r'.repeat(43), role: 'editor', kind: 'ai', displayName: 'FellowEra AI' };
  assert.equal(reviewDisplayActor(root, first), first);
  assert.equal(reviewDisplayActor(root, undefined), root);
  assert.equal(reviewDisplayActor(root, { ...first, kind: 'human' }), root);
  assert.equal(reviewDisplayActor(first, root), first);
  const firstMark = sourceReviewAttribution(root, first, t);
  assert.deepEqual(firstMark, { label: '\u2068مريم\u2069’s \u2068Review client\u2069',
    color: authoredReviewColor(proposalAuthorship({ submittedBy: first, mcpClient: first.mcpClient })), assistant: true });
  assert.deepEqual(sourceReviewAttribution(root, { ...first, hostConnectionNumber: 19 }, t), firstMark);
  assert.deepEqual(sourceReviewAttribution(first, undefined, t), firstMark);
  const renamed = sourceReviewAttribution(root, { ...first, displayName: 'private@example.invalid' }, t);
  assert.match(renamed.label, /Project member/u);
  assert.doesNotMatch(renamed.label, /example\.invalid/u);
  assert.equal(renamed.color, firstMark.color);
  const second = { ...first, id: 'g'.repeat(43), displayName: 'Sam', hostConnectionNumber: 3 };
  const secondMark = sourceReviewAttribution(root, second, t);
  assert.match(secondMark.label, /Sam/u);
  assert.notEqual(secondMark.color, firstMark.color);
  const token = sourceReviewAttribution(root, { ...first, mcpClient: { kind: 'personal', name: 'Review client' } }, t);
  assert.match(token.label, /personal access token/u);
  assert.notEqual(token.color, firstMark.color);
  const otherToken = sourceReviewAttribution(root, { ...first, mcpClient: { kind: 'personal', name: 'Math editor' } }, t);
  assert.notEqual(otherToken.color, token.color);
  const legacy = sourceReviewAttribution(root, undefined, t);
  assert.deepEqual(legacy, { label: '\u2068FellowEra AI\u2069', assistant: true, color: undefined });

  const member = { id: 'm'.repeat(43), role: 'commenter', displayName: 'AI <مريم>' };
  assert.equal(reviewDisplayActor(member, first), member);
  const memberMark = sourceReviewAttribution(member, first, t);
  assert.equal(memberMark.label, '\u2068AI <مريم>\u2069');
  assert.equal(memberMark.assistant, undefined);
  const anonymous = sourceReviewAttribution({ ...member, displayName: 'hidden\u202e' }, undefined, t);
  assert.equal(anonymous.label, '\u2068Project member\u2069');
  assert.equal(anonymous.color, memberMark.color);
});

test('previews a narrow legacy app greeting while retaining the authoritative reply body', async () => {
  const { legacyReviewReplyPreview } = await import('../../src/latex/reviewIdentity.js');
  const actor = { kind: 'ai', mcpClient: { kind: 'oauth', name: 'ChatGPT' } };
  const event = Object.freeze({ body: 'Codex 第一轮｜保存版 6，main.tex 有一项修改。', actor });
  assert.equal(legacyReviewReplyPreview(event.body, event.actor), '保存版 6，main.tex 有一项修改。');
  assert.equal(event.body, 'Codex 第一轮｜保存版 6，main.tex 有一项修改。');
  assert.equal(legacyReviewReplyPreview('ChatGPT Round 4 | Read the paragraph.', actor), 'Read the paragraph.');
  for (const body of ['Codex 第二轮｜Meaningful comment', 'I quoted Codex 第一轮｜above', 'Codex 第一轮｜', 'ChatGPT: Discuss the results']) {
    assert.equal(legacyReviewReplyPreview(body, actor), body);
  }
  assert.equal(legacyReviewReplyPreview(event.body, { ...actor, mcpClient: { kind: 'personal', name: 'ChatGPT' } }), event.body);
  assert.equal(legacyReviewReplyPreview(event.body, { ...actor, kind: undefined }), event.body);
});

test('an edit of either half of CRLF is displayed on the complete break while ordinary split anchors stay hidden', t => {
  const input = 'west\r\neast';
  const { text } = setup(t, input);
  const { extensions } = sourceEditorCollaboration(text, null, false);
  const state = EditorState.create({ doc: input, extensions: [extensions, sourceReviewMarks(() => true)] });
  for (const at of [4, 5]) {
    const thread = mark(text, at, at, at + 1);
    const direct = { path, anchor: thread.anchor, after: input[at] };
    assert.deepEqual(sourceReviewRanges(state, path, text, [thread]), []);
    const [shown] = sourceReviewRanges(state, path, text, [{ ...thread, direct }]);
    assert.deepEqual([shown.from, shown.to], [4, 5]);
    assert.equal(thread.anchor.quote, input[at]);
  }
  assert.deepEqual(sourcePoint('west\reast', 5), { line: 2, column: 1 });
  assert.deepEqual(sourcePoint(input, 7), { line: 2, column: 2 });
});

test('a moved comment follows the original text across reload, even after identical content reuses its old name', t => {
  const { doc, text } = setup(t);
  const start = source.indexOf(quote);
  const thread = mark(text, 17, start, start + quote.length);
  const old = structuredClone(thread.anchor);
  const destination = 'archive/measurements.tex';
  const { files } = projectMaps(doc);
  doc.transact(() => {
    files.moveText(text, destination, true);
    files.set(path, new Y.Text(source));
  });
  const saved = new Y.Doc();
  t.after(() => saved.destroy());
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(doc));
  for (const manuscript of [saved, doc]) {
    assert.equal(currentReviewPath(manuscript, thread.anchor), destination);
    const location = locateReviewSelection(manuscript, thread.anchor);
    assert.equal(location.path, destination);
    assert.equal(location.from, start);
    assert.equal(location.source.slice(location.from, location.to), quote);
    // Path-scoped reads still require a new grant for a different path.
    assert.equal(resolveCloudReviewAnchor(manuscript, thread.anchor), null);
    for (const name of [path, destination]) {
      const file = projectMaps(manuscript).files.get(name);
      const { extensions } = sourceEditorCollaboration(file, null, false);
      const state = EditorState.create({ doc: file.toString(), extensions });
      const ranges = sourceReviewRanges(state, name, file, [thread]);
      assert.deepEqual(ranges.map(item => item.id), name === path ? [] : [17]);
      if (ranges.length) assert.equal(state.sliceDoc(ranges[0].from, ranges[0].to), quote.replaceAll('\r\n', '\n'));
    }
  }
  text.insert(start + 1, 'x');
  assert.equal(locateReviewSelection(doc, thread.anchor), null);
  files.set(destination, new Y.Text(source));
  assert.equal(currentReviewPath(doc, thread.anchor), null);
  assert.equal(locateReviewSelection(doc, thread.anchor), null);
  assert.equal(locateReviewSelection(saved, thread.anchor).path, destination);
  assert.deepEqual(structuredClone(thread.anchor), old);
});

test('cloud discussion index scans exact lines once and keeps orphaned or stale quotes out of source navigation', t => {
  const { doc, text } = setup(t);
  const start = source.indexOf(quote);
  const first = mark(text, 42, start, start + quote.length);
  const later = mark(text, 4, source.indexOf('Other'), source.indexOf('Other') + 5);
  const stale = mark(text, 3, start, start + 5);
  stale.anchor.quote = 'Meter';
  const split = mark(text, 9, start - 1, start + 1);
  const { files } = projectMaps(doc);
  const lost = mark(files.get('appendix.tex'), 10, 0, 8, 'appendix.tex');
  const destination = 'archive/observations.tex';
  files.moveText(text, destination, true);
  files.set(path, new Y.Text(source));
  files.set('appendix.tex', new Y.Text('Separate file.'));
  const copy = mark(files.get(path), 7, start, start + 5);
  const sources = Object.fromEntries([...files].map(([name, file]) => [name, file.toString()]));
  const index = indexCloudReviewThreads(doc, [stale, lost, split, later, copy, first], sources);
  assert.deepEqual(index.files.map(file => [file.path, file.threads.map(row => row.id)]), [
    [destination, [42, 4, 3, 9]], [path, [7]], [null, [10]],
  ]);
  assert.deepEqual(index.locations.get(42), { path: destination, line: 2 });
  assert.deepEqual(index.locations.get(4), { path: destination, line: 4 });
  assert.deepEqual(index.locations.get(7), { path, line: 2 });
  for (const id of [3, 9, 10]) assert.equal(index.locations.get(id), null);
});
