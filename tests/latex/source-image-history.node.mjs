import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { addFiles, applySourceEdit, projectMaps, putProject, snapshot, sourceUndoManager, visualOrigin, withSourceUndo } from '../../src/latex/project.js';
import { changeSourceImageHistory, isSourceImageHistoryItem, prepareSourceImageHistory } from '../../src/latex/sourceImageHistory.js';

const main = 'report/main.tex';
const path = 'report/chapters/measurements.tex';
const image = 'report/figures/pasted.png';
const companion = 'report/figures/pasted.svg';
const argument = 'figures/pasted.png';
const before = 'An observation 🐚.\r\n';
const selected = 'A draft sentence.';
const after = '\r\nThe next observation.\r\n';
const source = before + selected + after;
const figure = `\\begin{figure}[h]\r\n\\includegraphics{${argument}}\r\n\\caption{}\r\n\\end{figure}`;
const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
const bibliography = 'report/sources.bib';

function replicas(t) {
  const author = new Y.Doc();
  const peer = new Y.Doc();
  t.after(() => { author.destroy(); peer.destroy(); });
  putProject(author, { title: 'Image history', main, engine: 'pdflatex', files: { [main]: '\\input{chapters/measurements}\r\n',
    [path]: source, [bibliography]: '% bibliography\r\n' } });
  function transfer(from, to) {
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'peer');
  }
  transfer(author, peer);
  const files = projectMaps(author).files;
  const peerFiles = projectMaps(peer).files;
  const text = files.get(path);
  const peerText = peerFiles.get(path);
  const manager = sourceUndoManager(text);
  function edit(patch, additions, removals = []) {
    const raw = text.toString();
    const operation = prepareSourceImageHistory(manager, files, path, patch, { add: Object.keys(additions), remove: removals });
    withSourceUndo(manager, [files, text], origin => author.transact(() => {
      for (const removed of removals) files.delete(removed);
      addFiles(author, additions);
      applySourceEdit(author, path, raw, [patch]);
    }, origin), true);
    const receipt = operation.record();
    assert.ok(isSourceImageHistoryItem(receipt?.item));
    return receipt;
  }
  function insert({ replace = false, additions = { [image]: imageBytes.slice() } } = {}) {
    const from = text.toString().indexOf(selected);
    return edit({ from, to: from + (replace ? selected.length : 0), insert: figure }, additions);
  }
  return { author, peer, files, peerFiles, text, peerText, manager, edit, insert,
    undo: options => changeSourceImageHistory(manager, 'undo', options),
    redo: options => changeSourceImageHistory(manager, 'redo', options),
    send: () => transfer(author, peer), receive: () => transfer(peer, author) };
}

function assertBlocked(r, action) {
  const project = snapshot(r.author);
  const undo = [...r.manager.undoStack];
  const redo = [...r.manager.redoStack];
  assert.equal(action(), false);
  assert.deepEqual(snapshot(r.author), project);
  assert.deepEqual(r.manager.undoStack, undo);
  assert.deepEqual(r.manager.redoStack, redo);
}

test('preserves selection, CRLF, Unicode and disjoint peer edits through undo and redo', t => {
  const r = replicas(t);
  const localNote = '% earlier author edit\r\n';
  const peerNote = '% peer edit\r\n';
  r.author.transact(() => r.text.insert(0, localNote), visualOrigin);
  const receipt = r.insert({ replace: true });
  r.send();
  r.peerText.insert(0, peerNote);
  r.peerFiles.get(bibliography).insert(0, peerNote);
  r.receive();
  const from = peerNote.length + localNote.length + before.length;
  assert.deepEqual(receipt.currentRange(), { path, from, to: from + figure.length, raw: figure });
  assert.equal(r.undo({ item: receipt.item }), true);
  assert.equal(r.text.toString(), peerNote + localNote + source);
  assert.equal(r.files.has(image), false);
  assert.equal(r.manager.undoStack.length, 1);
  r.send();
  r.peerText.insert(r.peerText.length, peerNote);
  r.receive();
  assert.equal(r.redo(), true);
  assert.equal(r.text.toString(), peerNote + localNote + before + figure + after + peerNote);
  assert.deepEqual(r.files.get(image), imageBytes);
  assert.ok(r.files.get(bibliography).toString().startsWith(peerNote));
  r.send();
  assert.deepEqual(snapshot(r.author), snapshot(r.peer));
});

test('refuses undo after a caption edit or replacement of protected source or asset identity', async t => {
  for (const [description, edit] of [
    ['caption edit', r => r.peerText.insert(r.peerText.toString().indexOf('\\caption{') + '\\caption{'.length, 'Peer observations')],
    ['same-text source edit', r => {
      const at = r.peerText.toString().indexOf('includegraphics');
      r.peer.transact(() => { r.peerText.delete(at, 4); r.peerText.insert(at, 'incl'); });
    }],
    ['same-text source file replacement', r => r.peerFiles.set(path, new Y.Text(r.peerText.toString()))],
    ['same-bytes asset replacement', r => r.peerFiles.set(image, imageBytes.slice())],
  ]) await t.test(description, child => {
    const r = replicas(child);
    const receipt = r.insert();
    r.send();
    edit(r);
    r.receive();
    assert.equal(receipt.currentRange(), null);
    assertBlocked(r, () => r.undo({ item: receipt.item }));
  });
});

test('refuses redo after a peer claims the former asset path or inserts into the old gap', async t => {
  for (const [description, edit] of [
    ['occupied path', r => r.peerFiles.set(image, new Uint8Array([41, 42]))],
    ['occupied and then released path', r => { r.peerFiles.set(image, imageBytes.slice()); r.peerFiles.delete(image); }],
    ['case-insensitive collision', r => r.peerFiles.set(image.toUpperCase(), imageBytes.slice())],
    ['claimed source interval', r => r.peerText.insert(before.length, 'Peer-owned source. ')],
  ]) await t.test(description, child => {
    const r = replicas(child);
    r.insert();
    assert.equal(r.undo(), true);
    r.send();
    edit(r);
    r.receive();
    assertBlocked(r, r.redo);
  });
});

test('undoes and redoes an image and SVG rename and then their original insertion', t => {
  const r = replicas(t);
  const original = r.insert({ additions: { [image]: imageBytes.slice(), [companion]: svgBytes.slice() } });
  const png = 'report/figures/renamed.png';
  const svg = 'report/figures/renamed.svg';
  const replacement = 'figures/renamed.png';
  const from = r.text.toString().indexOf(argument);
  const renamed = r.edit({ from, to: from + argument.length, insert: replacement },
    { [png]: r.files.get(image), [svg]: r.files.get(companion) }, [image, companion]);
  assert.equal(renamed.currentRange()?.raw, replacement);
  assert.equal(original.currentRange(), null);
  assert.equal(r.undo(), true);
  assert.equal(original.currentRange()?.raw, figure);
  assert.deepEqual(r.files.get(image), imageBytes);
  assert.deepEqual(r.files.get(companion), svgBytes);
  assert.equal(r.undo(), true);
  assert.equal(r.text.toString(), source);
  assert.equal(r.files.has(image), false);
  assert.equal(r.files.has(companion), false);
  assert.equal(r.redo(), true);
  assert.equal(r.redo(), true);
  assert.equal(r.text.toString(), before + figure.replace(argument, replacement) + selected + after);
  assert.deepEqual(r.files.get(png), imageBytes);
  assert.deepEqual(r.files.get(svg), svgBytes);
  r.send();
  assert.deepEqual(snapshot(r.author), snapshot(r.peer));
});

test('a stale notice and a native no-op cannot jump through a protected figure', t => {
  const r = replicas(t);
  const inserted = r.insert();
  const ordinary = '% later change';
  r.author.transact(() => r.text.insert(r.text.length, ordinary), visualOrigin);
  assertBlocked(r, () => r.undo({ item: inserted.item }));
  r.send();
  r.peer.transact(() => {
    r.peerText.delete(r.peerText.length - ordinary.length, ordinary.length);
    r.peerText.insert(r.peerText.toString().indexOf('\\caption{') + '\\caption{'.length, 'Peer caption');
  });
  r.receive();
  const project = snapshot(r.author);
  assert.equal(r.undo({ ordinary: () => r.manager.undo() }), true);
  assert.deepEqual(r.manager.undoStack, [inserted.item]);
  assert.deepEqual(snapshot(r.author), project);
  assertBlocked(r, r.undo);
});

test('restores an asset-only text companion without altering the manuscript', t => {
  const r = replicas(t);
  const table = 'report/observations.csv';
  const csv = 'sample,reading\r\nA,41\r\n';
  const from = before.length;
  const receipt = r.edit({ from, to: from, insert: '' }, { [table]: csv });
  assert.deepEqual(receipt.currentRange(), { path, from, to: from, raw: '' });
  assert.equal(r.undo(), true);
  assert.equal(r.files.has(table), false);
  assert.equal(r.redo(), true);
  assert.equal(r.files.get(table).toString(), csv);
  assert.equal(r.text.toString(), source);
});

test('rejects offsets outside the live Y.Text before recording any history', t => {
  const r = replicas(t);
  const before = snapshot(r.author);
  assert.throws(() => prepareSourceImageHistory(r.manager, r.files, path,
    { from: 0, to: r.text.length + 1, insert: figure }, [image]), TypeError);
  assert.deepEqual(snapshot(r.author), before);
  assert.deepEqual(r.manager.undoStack, []);
  assert.deepEqual(r.manager.redoStack, []);
});

test('checks projected undo and redo before consuming either stack item', t => {
  const r = replicas(t);
  const receipt = r.insert({ replace: true });
  const undo = { path, patch: { from: before.length, to: before.length + figure.length, insert: selected }, additions: {}, removals: [image] };
  const redo = { path, patch: { from: before.length, to: before.length + selected.length, insert: figure },
    additions: { [image]: imageBytes }, removals: [] };
  let observed;
  assertBlocked(r, () => r.undo({ item: receipt.item, allow: change => { observed = change; return false; } }));
  assert.deepEqual(observed, undo);
  assert.equal(r.undo({ allow: change => { assert.deepEqual(change, undo); return true; } }), true);
  assertBlocked(r, () => r.redo({ allow: change => { observed = change; return false; } }));
  assert.deepEqual(observed, redo);
  assert.equal(r.redo({ allow: change => { assert.deepEqual(change, redo); return true; } }), true);
  assert.deepEqual(r.files.get(image), imageBytes);
  assert.equal(r.text.toString(), before + figure + after);
});
