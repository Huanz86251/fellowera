import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { prepareCloudDraftRestore } from '../../src/latex/cloudDraftRestore.js';
import { anchorSourceRange, projectMaps, putProject, resolveSourceRange, snapshot, sourceUndoManager } from '../../src/latex/project.js';
import { restorationChoices, restorationPlan, restoreRevision, versionFileDiff } from '../../src/latex/versionRecovery.js';

const signal = () => new AbortController().signal;

function fixture(t, main = 'Current wording.\n') {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Current project', main: 'main.tex', files: { 'main.tex': main, 'refs.bib': 'Current bibliography.\n',
    'figures/figure.png': Uint8Array.of(10, 20) }, folders: ['results'] });
  t.after(() => doc.destroy());
  const { files, settings } = projectMaps(doc);
  const calls = [];
  const options = {
    readCurrent: () => 2,
    async recheck() { calls.push('recheck'); return { headRevision: 2 }; },
    async synchronize() { calls.push('sync'); return true; },
    async checkpoint(current) {
      assert.deepEqual(snapshot(doc), current);
      calls.push('checkpoint');
      return true;
    },
    apply(plan, _signal, canApply) {
      calls.push('apply');
      return canApply() && restoreRevision(doc, plan);
    },
    signal: signal(),
  };
  const prepare = (overrides = {}) => prepareCloudDraftRestore(doc, { ...options, ...overrides });
  const historical = (source) => ({ ...snapshot(doc), title: 'Historical project',
    files: { 'main.tex': source, 'refs.bib': 'Older bibliography.\n', 'figures/figure.png': Uint8Array.of(30, 40) } });
  const plan = (current, source) => restorationPlan(historical(source), current, [{ path: 'main.tex' }]);
  return { doc, files, settings, calls, options, prepare, historical, plan };
}

test('restores only selected existing source after creating a recovery point and rechecking signed history', async t => {
  const f = fixture(t);
  const text = f.files.get('main.tex');
  const preview = await f.prepare();
  const saved = f.historical('Historical wording.\n');
  for (const choice of [{ path: 'figures/figure.png' }, { setting: 'title' }]) {
    const invalid = restorationPlan(saved, preview.current, [choice]);
    assert.equal(await preview.restore(invalid, signal()), false);
  }
  assert.deepEqual(f.calls, ['recheck']);
  const plan = f.plan(preview.current, 'Historical wording.\n');
  assert.equal(await preview.restore(plan, signal()), true);
  assert.deepEqual(f.calls, ['recheck', 'checkpoint', 'recheck', 'sync', 'apply']);
  assert.equal(f.files.get('main.tex'), text);
  assert.deepEqual(snapshot(f.doc), { ...preview.current, files: { ...preview.current.files, 'main.tex': 'Historical wording.\n' } });
  assert.equal(await preview.restore(plan, signal()), false);
  assert.equal(f.calls.length, 5);
});

test('retains a concurrent deletion even when both source projection and Yjs state vector are equal', async t => {
  const f = fixture(t);
  const other = f.doc.getMap('anotherAuthoredMap');
  other.set('keep-only-if-current', 'existing');
  const preview = await f.prepare();
  const vector = Y.encodeStateVector(f.doc);
  other.delete('keep-only-if-current');
  assert.deepEqual(Y.encodeStateVector(f.doc), vector);
  assert.deepEqual(snapshot(f.doc), preview.current);
  assert.equal(await preview.restore(f.plan(preview.current, 'Historical wording.\n'), signal()), false);
  assert.deepEqual(f.calls, ['recheck']);
  assert.equal(other.has('keep-only-if-current'), false);
});

test('holds a stale preview when source is released or the saved head moves during an asynchronous check', async t => {
  const f = fixture(t);
  let revision = 2;
  let retained = true;
  const begin = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let checked = 0;
  const preview = await f.prepare({ readCurrent: () => revision,
    async recheck() {
      if (++checked === 1) return { headRevision: 2 };
      begin.resolve();
      await finish.promise;
      return retained ? { headRevision: revision } : null;
    },
  });
  const pending = preview.restore(f.plan(preview.current, 'Historical wording.\n'), signal());
  await begin.promise;
  revision = 3;
  finish.resolve();
  assert.equal(await pending, false);
  assert.deepEqual(snapshot(f.doc), preview.current);
  assert.deepEqual(f.calls, ['checkpoint']);

  revision = 2;
  const released = await f.prepare({ async recheck() { return retained ? { headRevision: 2 } : null; } });
  retained = false;
  assert.equal(await released.restore(f.plan(released.current, 'Historical wording.\n'), signal()), false);
  assert.deepEqual(f.calls, ['checkpoint', 'checkpoint']);
});

test('keeps the draft intact when the recovery point fails or confirmation is cancelled during it', async t => {
  const f = fixture(t);
  const failed = await f.prepare({ async checkpoint() { throw new Error('Synthetic local journal failure'); } });
  await assert.rejects(failed.restore(f.plan(failed.current, 'Historical wording.\n'), signal()),
    { code: 'saved-version-restore-recovery-point' });
  assert.deepEqual(snapshot(f.doc), failed.current);
  assert.deepEqual(f.calls, ['recheck']);

  const prepare = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const controller = new AbortController();
  const cancelled = await f.prepare({ async checkpoint() { prepare.resolve(); return finish.promise; } });
  const pending = cancelled.restore(f.plan(cancelled.current, 'Historical wording.\n'), controller.signal);
  await prepare.promise;
  controller.abort();
  finish.resolve(true);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(snapshot(f.doc), cancelled.current);
  assert.deepEqual(f.calls, ['recheck', 'recheck']);
});

test('allows a disjoint same-file hunk and holds any linked worksheet block replacement', async t => {
  const marker = '% FellowEra worksheet-id 12345678901234567890123456789012';
  const table = `${marker}\n\\begin{tabular}{l}\nCurrent observations\\\\\n\\end{tabular}\n`;
  const before = 'Current wording.\n\nMaterials\n\n' + table;
  const old = before.replace('Current wording.', 'Historical wording.').replace('Current observations', 'Historical observations');
  const f = fixture(t, before);
  const preview = await f.prepare();
  const saved = f.historical(old);
  const hunks = versionFileDiff(old, before);
  const worksheet = hunks.find(({ saved }) => saved.includes('Historical observations'));
  const disjoint = hunks.find(({ saved }) => saved.includes('Historical wording.'));
  const choose = group => restorationPlan(saved, preview.current, [{ path: 'main.tex', group }]);
  await assert.rejects(preview.restore(choose(worksheet), signal()), { code: 'saved-version-restore-worksheet' });
  assert.deepEqual(f.calls, ['recheck']);
  assert.equal(await preview.restore(choose(disjoint), signal()), true);
  assert.equal(f.files.get('main.tex').toString(), before.replace('Current wording.', 'Historical wording.'));
  assert.ok(f.files.get('main.tex').toString().includes(table));
});

test('choosing one change after refresh preserves nearby edits in the same live paragraph', async t => {
  for (const [saved, preview, latest, expected] of [
    ['First 12 students, next group 34.', 'First 57 students, next group 34.',
      'First 57 students, next group 86.', 'First 12 students, next group 86.'],
    ['讨论开始。\r\n下一段。', '讨论开始。 A\r\n下一段。', '讨论开始。 A\r\n下一段。 B', '讨论开始。\r\n下一段。 B'],
    ['Discussion.', 'Discussion. Author', 'Discussion. Author Peer', 'Discussion. Peer'],
    ['Discussion.', 'Discussion. Author', 'Discussion. Peer Author', 'Discussion. Peer'],
  ]) {
    const f = fixture(t, latest);
    const target = await f.prepare();
    const before = restorationChoices(versionFileDiff(saved, preview));
    const groups = versionFileDiff(saved, latest);
    const { fragments } = restorationChoices(groups, before.insertions);
    const parts = fragments.get(groups[0]);
    assert.equal(parts?.length, 2);
    const group = parts.find(part => !part.current.includes('Peer') && !part.current.includes(' B') && !part.current.includes('86'));
    const plan = restorationPlan(f.historical(saved), target.current, [{ path: 'main.tex', group }]);
    assert.equal(await target.restore(plan, signal()), true);
    assert.equal(f.files.get('main.tex').toString(), expected);
  }
});

test('an edit delivered after the saved-head check invalidates a restore without polluting undo', async t => {
  const f = fixture(t);
  const text = f.files.get('main.tex');
  const history = new Y.UndoManager(text, { trackedOrigins: new Set([null]) });
  t.after(() => history.destroy());
  const preview = await f.prepare({ synchronize() {
    f.doc.transact(() => text.delete(0, text.length), 'collaborator');
    return true;
  } });
  const plan = f.plan(preview.current, 'Historical wording.\n');
  assert.equal(await preview.restore(plan, signal()), false);
  assert.equal(text.toString(), '');
  assert.equal(history.canUndo(), false);
  assert.deepEqual(f.calls, ['recheck', 'checkpoint', 'recheck']);
});

test('a missing room receipt leaves the draft untouched', async t => {
  const f = fixture(t);
  const preview = await f.prepare({ synchronize: () => false });
  assert.equal(await preview.restore(f.plan(preview.current, 'Historical wording.\n'), signal()), false);
  assert.deepEqual(snapshot(f.doc), preview.current);
  assert.deepEqual(f.calls, ['recheck', 'checkpoint', 'recheck']);
});

test('a refresh does not infer a word boundary inside a number or repeated insertion', () => {
  const before = restorationChoices(versionFileDiff('Count', 'Count 15'));
  for (const latest of ['Count 150', 'Count 15 15', 'Count 91']) {
    assert.equal(restorationChoices(versionFileDiff('Count', latest), before.insertions).fragments.size, 0);
  }
});

test('a whole manuscript and a selected bibliography line keep their shared evidence through restore and undo', async t => {
  const table = '% FellowEra worksheet-id 12345678901234567890123456789012\n\\begin{tabular}{l}\nObservations\\\\\n\\end{tabular}\n';
  const cite = '\\cite{prior}';
  const author = 'Ada Lovelace';
  const current = 'Findings.\r\nFirst 57, see ' + cite + ', last 86.\r\n' + table + 'Sample 86.\n';
  const bib = 'year = 2025, author = {' + author + '}, volume = 57\n';
  const f = fixture(t, current);
  f.files.set('refs.bib', new Y.Text(bib));
  const manager = sourceUndoManager(f.files.get('main.tex'));
  const peer = new Y.Doc();
  t.after(() => { manager.destroy(); peer.destroy(); });
  const anchors = [cite, author].map((raw, i) => anchorSourceRange(f.files, {
    path: i ? 'refs.bib' : 'main.tex', raw, from: (i ? bib : current).indexOf(raw),
  }));
  function checkBoth(files) {
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(f.doc, Y.encodeStateVector(peer)));
    for (const doc of [f.doc, peer]) {
      for (const anchor of anchors) {
        const { path, raw } = anchor;
        assert.equal(snapshot(doc).files[path], files[path]);
        assert.equal(resolveSourceRange(doc, projectMaps(doc).files, anchor)?.from, files[path].indexOf(raw));
      }
    }
  }
  const target = await f.prepare({ apply: plan => restoreRevision(f.doc, plan, manager) });
  const saved = f.historical(current.replace('57', '12').replaceAll('86', '34'));
  saved.files['refs.bib'] = bib.replace('2025', '2018').replace('57', '12');
  checkBoth(target.current.files);
  const group = versionFileDiff(saved.files['refs.bib'], bib)[0];
  const plan = restorationPlan(saved, target.current, [{ path: 'main.tex' }, { path: 'refs.bib', group }]);
  assert.equal(plan.changes[0].groups[0].newLine, 2);
  assert.equal(await target.restore(plan, signal()), true);
  checkBoth(saved.files);
  assert.ok(manager.undo());
  checkBoth(target.current.files);
});

test('whole restores beyond preview budgets keep anchored citations in their original contexts', t => {
  const cite = '\\cite{evidence}';
  const line = '11 ' + 'a'.repeat(18000) + ' ' + cite + ' ' + 'b'.repeat(18000) + ' 22\r\n';
  const paragraphs = label => Array.from({ length: 410 }, (_, i) => label + ' ' + i).join('\n');
  const section = 'Stable introduction.\n' + cite + '\nStable conclusion.';
  for (const [current, saved] of [
    [line, line.replace('11', '31').replace('22', '42')],
    [[paragraphs('Before'), cite, section, paragraphs('Now')].join('\n'),
      [paragraphs('Earlier'), section, paragraphs('Then')].join('\n')],
  ]) {
    const f = fixture(t, current);
    const anchor = anchorSourceRange(f.files, { path: 'main.tex', raw: cite, from: current.lastIndexOf(cite) });
    const manager = sourceUndoManager(f.files.get('main.tex'));
    t.after(() => manager.destroy());
    assert.equal(restoreRevision(f.doc, f.plan(snapshot(f.doc), saved), manager), true);
    assert.equal(snapshot(f.doc).files['main.tex'], saved);
    assert.equal(resolveSourceRange(f.doc, f.files, anchor)?.from, saved.indexOf(cite));
    assert.ok(manager.undo());
    assert.equal(snapshot(f.doc).files['main.tex'], current);
    assert.equal(resolveSourceRange(f.doc, f.files, anchor)?.from, current.lastIndexOf(cite));
  }
});
