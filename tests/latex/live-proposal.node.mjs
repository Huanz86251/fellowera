import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { projectMaps, putProject } from '../../src/latex/project.js';
import { liveProposalConflict } from '../../src/latex/liveProposal.js';
import { proposalExcerpt } from '../../src/latex/proposalExcerpt.js';
import { proposalChangeAnchors } from '../../scripts/latex-proposal-application.mjs';
import { projectManuscriptFileIdentity } from '../../scripts/latex-account-mcp-file-context.mjs';

const path = 'main.tex';
function fixture(t) {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const before = 'Identical text.';
  const source = ['% 🧪', before, before, ''].join('\r\n');
  putProject(doc, { main: path, files: { [path]: source, 'refs.bib': '' } });
  const from = source.lastIndexOf(before);
  const change = { path, before, from, to: from + before.length };
  const [anchor] = proposalChangeAnchors(doc, [change]);
  const files = projectMaps(doc).files;
  return { doc, files, change, anchor, file: files.get(path) };
}

test('repeated quotes follow their actual ranges through insertions, edits and a Yjs reload', t => {
  const { doc, file, change, anchor } = fixture(t);
  file.insert(0, 'Earlier paragraph.\n');
  assert.equal(liveProposalConflict(doc, change, anchor), null);
  file.insert(file.toString().lastIndexOf(change.before) + 3, 'X');
  const conflict = liveProposalConflict(doc, change, anchor);
  assert.equal(conflict.line, 4);
  assert.match(conflict.text, /IdeXntical text/);
  const other = new Y.Doc();
  t.after(() => other.destroy());
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  assert.deepEqual(liveProposalConflict(other, change, JSON.parse(JSON.stringify(anchor))), conflict);
});

test('removed and replaced files are not relocated by their names or old offsets', t => {
  const { doc, files, change, anchor } = fixture(t);
  files.delete(path);
  assert.deepEqual(liveProposalConflict(doc, change, anchor), { missing: true });
  files.set(path, new Y.Text(change.before));
  assert.deepEqual(liveProposalConflict(doc, change, anchor), { unlocated: true });
});

test('an older proposal without anchors does not present an unrelated line as evidence', t => {
  const { doc, change } = fixture(t);
  assert.equal(liveProposalConflict(doc, change), null);
  assert.deepEqual(liveProposalConflict(doc, { ...change, before: 'not present' }), {});
});

test('first reference needs the original empty file, including after same-path recreation', t => {
  const { doc, files } = fixture(t);
  const path = 'refs.bib';
  const change = { kind: 'first-bibliography-entry', path, from: 0, to: 0, before: '', after: '@book{ref}' };
  const anchor = { emptyFileIdentity: projectManuscriptFileIdentity(doc, path) };
  assert.equal(liveProposalConflict(doc, change, anchor), null);
  files.get(path).insert(0, '@article{other}');
  assert.equal(liveProposalConflict(doc, change, anchor).text, '@article{other}');
  files.set(path, new Y.Text());
  assert.deepEqual(liveProposalConflict(doc, change, anchor), { unlocated: true });
  files.get(path).insert(0, '@book{other}');
  assert.deepEqual(liveProposalConflict(doc, change, anchor), { unlocated: true });
});

test('a collapsed passage does not report the next untouched line as the current wording', t => {
  const { doc, file, change, anchor } = fixture(t);
  file.insert(file.length, 'A separate finding.');
  file.delete(change.from, change.before.length + 2);
  assert.deepEqual(liveProposalConflict(doc, change, anchor), {});
});

test('matching words around a shortened position cannot certify the original passage', t => {
  const { doc, file, change, anchor } = fixture(t);
  const original = file.toString();
  file.delete(change.to - 1, 1);
  file.insert(change.to - 1, original[change.to - 1]);
  assert.equal(file.toString(), original);
  assert.deepEqual(liveProposalConflict(doc, change, anchor), { unlocated: true });
});

test('a multiline conflict reports the first affected editor line without its line ending', t => {
  for (const eol of ['\r', '\n', '\r\n']) {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    const before = 'Three samples.' + eol + 'Four controls.';
    const source = 'Findings.' + eol + before + eol;
    putProject(doc, { main: path, files: { [path]: source } });
    const from = source.indexOf(before);
    const change = { path, before, from, to: from + before.length };
    const [anchor] = proposalChangeAnchors(doc, [change]);
    const file = projectMaps(doc).files.get(path);
    file.insert(from + 6, 'field ');
    file.insert(0, 'Study notes.\r\n');
    assert.deepEqual(liveProposalConflict(doc, change, anchor), { line: 3, text: 'Three field samples.' });
  }
});

test('a conflict at the end of a file excludes the final carriage return', t => {
  const { doc, file, change, anchor } = fixture(t);
  file.delete(file.length - 1, 1);
  file.insert(change.from + 10, 'short ');
  assert.deepEqual(liveProposalConflict(doc, change, anchor), { line: 3, text: 'Identical short text.' });
});

test('proposal excerpts keep whole graphemes beside the exact edit and distinguish insertions and deletions', () => {
  const left = '🧑🏽‍🔬'.repeat(45);
  const right = 'e\u0301'.repeat(50);
  const quote = left + right;
  const updated = left + '测点' + right;
  const context = '…' + '🧑🏽‍🔬'.repeat(20);
  const suffix = 'e\u0301'.repeat(20) + '…';
  const before = context + suffix;
  const after = context + '测点' + suffix;
  assert.deepEqual(proposalExcerpt(quote, updated), { before, after });
  assert.deepEqual(proposalExcerpt(updated, quote), { before: after, after: before });
  assert.equal(proposalExcerpt(quote, quote), null);
  assert.equal(proposalExcerpt('😀'.repeat(65), ''), null);
});

test('a short edit stays intact and multiline excerpts retain the first and last lines', () => {
  assert.equal(proposalExcerpt('15 min', '30 min'), null);
  const text = 'first\r\nsecond\rthird\nfourth\nlast';
  const sample = 'first\nsecond…last';
  assert.deepEqual(proposalExcerpt('', text), { before: '', after: sample });
  assert.deepEqual(proposalExcerpt(text, ''), { before: sample, after: '' });
});

test('conflict excerpts preserve complete characters around a changed passage on its own line', t => {
  const { doc, file } = fixture(t);
  const prefix = 'p'.repeat(89);
  const suffix = 's'.repeat(155);
  const before = 'Goal';
  const line = '🇦🇧' + prefix + before + suffix + '👩‍🔬';
  file.insert(0, line + '\r\n');
  const from = line.indexOf(before);
  const change = { path, before, from, to: from + before.length };
  const [anchor] = proposalChangeAnchors(doc, [change]);
  file.insert(from + 1, 'X');
  assert.deepEqual(liveProposalConflict(doc, change, anchor),
    { line: 1, text: '…' + prefix + 'GXoal' + suffix + '…' });
});
