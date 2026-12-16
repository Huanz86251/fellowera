import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as Y from 'yjs';
import { latexQuotaFootprint } from '../../scripts/latex-account-quota-footprint.mjs';
import { projectFileLimit, projectMaps, putProject } from '../../src/latex/project.js';
import { chineseAcademicFontReference, publicFontVersion } from '../../src/latex/publicFont.js';
import { templateProject } from '../../src/latex/templates.js';

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function row(kind, value) {
  const bytes = Buffer.from(value);
  return { kind, key: digest(bytes), bytes: bytes.length };
}

function room(t, files, settings = {}) {
  const doc = new Y.Doc({ gc: false });
  t.after(() => doc.destroy());
  putProject(doc, { main: 'main.tex', files, ...settings });
  return doc;
}

function readVersion(t, doc) {
  const saved = new Y.Doc();
  t.after(() => saved.destroy());
  const bytes = Y.encodeStateAsUpdate(doc);
  Y.applyUpdate(saved, bytes);
  return { bytes, footprint: latexQuotaFootprint(saved) };
}

function attachment(id, bytes) {
  return { kind: 'private-asset-v1', assetId: id, sha256: digest(bytes), bytes: bytes.length };
}

test('measures a union of exact text bytes and binary ranges across physical saved versions', (t) => {
  const original = 'Paper 東京\r\n';
  const revised = 'Paper 東京都 😀\n';
  const picture = Uint8Array.of(42, 0, 255, 9, 78).subarray(1, 4);
  const files = { 'main.tex': original, 'backup.tex': original, 'figures/chart.png': picture, 'image-copy.png': picture };
  const doc = room(t, files);
  const first = readVersion(t, doc);
  assert.deepEqual(first.footprint.inline, [row('binary', picture), row('text', original)]);
  assert.match(first.footprint.logicalDigest, /^[0-9a-f]{64}$/u);

  const source = projectMaps(doc).files.get('main.tex');
  doc.transact(() => {
    source.insert(source.length, 'discarded undo history');
    source.delete(original.length, source.length - original.length);
  });
  const second = readVersion(t, doc);
  assert.notDeepEqual(second.bytes, first.bytes);
  assert.deepEqual(second.footprint, first.footprint);

  doc.transact(() => {
    source.delete(0, source.length);
    source.insert(0, revised);
  });
  const third = readVersion(t, doc);
  assert.notEqual(third.footprint.logicalDigest, first.footprint.logicalDigest);
  const actual = new Map([first, second, third].flatMap(({ footprint }) =>
    footprint.inline.map((item) => [`${item.kind}:${item.key}:${item.bytes}`, item])));
  assert.deepEqual(new Set(actual.values()), new Set([row('binary', picture), row('text', original), row('text', revised)]));
  assert.equal([...actual.values()].reduce((sum, item) => sum + item.bytes, 0),
    picture.length + Buffer.byteLength(original) + Buffer.byteLength(revised));
});

test('keeps private asset commitments deduplicated by immutable ID and uses exact bytes for logical identity', (t) => {
  const picture = Uint8Array.of(1, 2, 3, 4);
  const current = attachment('unverified-test-asset', picture);
  const other = attachment('different-test-asset', picture);
  const source = 'Source';
  const rooms = {
    private: room(t, { 'main.tex': source, 'image.png': current, 'copy.png': current, 'other.png': other }),
    inline: room(t, { 'other.png': picture, 'copy.png': picture, 'image.png': picture, 'main.tex': source }),
  };
  const before = readVersion(t, rooms.private).footprint;
  const inline = readVersion(t, rooms.inline).footprint;
  assert.deepEqual(before.inline, [row('text', source)]);
  assert.deepEqual(before.privateAssets, [
    { id: other.assetId, bytes: picture.length, sha256: digest(picture) },
    { id: current.assetId, bytes: picture.length, sha256: digest(picture) },
  ]);
  assert.deepEqual(inline.inline, [row('binary', picture), row('text', source)]);
  assert.equal(before.logicalDigest, inline.logicalDigest);

  const files = projectMaps(rooms.private).files;
  files.set('copy.png', attachment(current.assetId, Uint8Array.of(1, 2, 3, 5)));
  assert.throws(() => latexQuotaFootprint(rooms.private), { code: 'quota-source-unavailable' });
});

test('separates logical source settings and paths from bounded document metadata', (t) => {
  const raw = 'Distinct authors';
  const files = { 'main.tex': raw, 'appendix.tex': raw, 'note.txt': '', 'picture.png': new TextEncoder().encode(raw) };
  const doc = room(t, files, { engine: 'pdflatex', folders: ['examples', 'backmatter'] });
  const baseline = latexQuotaFootprint(doc);
  const other = room(t, { ...files }, { engine: 'pdflatex', folders: ['backmatter', 'examples'] });
  assert.deepEqual(latexQuotaFootprint(other), baseline);
  assert.deepEqual(baseline.inline, [row('binary', Buffer.from(raw)), row('text', raw)]);

  const { files: visible, settings, comments, commentReplies } = projectMaps(doc);
  settings.set('title', 'Renamed project title');
  settings.set('reviewExchange', { kind: 'request', reviewer: 'Synthetic reviewer' });
  comments.set('synthetic-comment', { path: 'main.tex', body: 'A review observation.' });
  commentReplies.set('synthetic-reply', { body: 'A review reply.' });
  assert.deepEqual(latexQuotaFootprint(doc), baseline);

  function changed(change) {
    const before = latexQuotaFootprint(doc);
    change();
    const after = latexQuotaFootprint(doc);
    assert.deepEqual(after.inline, before.inline);
    assert.notEqual(after.logicalDigest, before.logicalDigest);
  }
  changed(() => doc.transact(() => {
    visible.set('renamed.tex', visible.get('appendix.tex').toString());
    visible.delete('appendix.tex');
  }));
  changed(() => settings.set('main', 'renamed.tex'));
  changed(() => settings.set('engine', 'lualatex'));
  changed(() => settings.set('regenerateBibliography', true));
  changed(() => doc.getMap('folders').set('supplement', true));
  changed(() => visible.delete('note.txt'));
});

test('measures both Chinese templates without materializing the shared font and charges actual uploaded files', (t) => {
  const fontPath = publicFontVersion(chineseAcademicFontReference).assets[0].path;
  const simulatedUpload = Uint8Array.of(1, 7, 6, 9);
  for (const id of ['zh', 'zh-indexed-report']) {
    const template = templateProject(id);
    assert.equal(template.publicFont, chineseAcademicFontReference);
    assert.equal(template.engine, 'xelatex');
    assert.match(template.files['main.tex'], /\p{Script=Han}/u);
    const doc = room(t, template.files, template);
    const first = readVersion(t, doc).footprint;
    const expected = new Map(Object.values(template.files).filter(Boolean).map((source) => {
      const item = row('text', source);
      return [item.key, item];
    }));
    assert.deepEqual(new Set(first.inline), new Set(expected.values()));
    assert.ok(first.inline.reduce((sum, item) => sum + item.bytes, 0) >
      Object.values(template.files).reduce((sum, source) => sum + source.length, 0));
    assert.deepEqual(first.privateAssets, []);

    const { files, settings } = projectMaps(doc);
    settings.delete('publicFont');
    const noFont = latexQuotaFootprint(doc);
    assert.deepEqual(noFont.inline, first.inline);
    assert.notEqual(noFont.logicalDigest, first.logicalDigest);
    files.set(fontPath, simulatedUpload);
    assert.deepEqual(latexQuotaFootprint(doc).inline, [row('binary', simulatedUpload), ...first.inline]);
  }
});

test('flags old opaque Yjs roots after map materialization and measures an empty TeX file as a present path', (t) => {
  const old = new Y.Doc();
  t.after(() => old.destroy());
  old.getText('source').insert(0, 'Synthetic historical paper');
  const decoded = new Y.Doc();
  t.after(() => decoded.destroy());
  Y.applyUpdate(decoded, Y.encodeStateAsUpdate(old));
  assert.equal(projectMaps(decoded).files.size, 0);
  assert.equal(latexQuotaFootprint(decoded).legacyRoot, true);
  assert.deepEqual(latexQuotaFootprint(decoded).inline, []);

  const empty = room(t, { 'main.tex': '' });
  const footprint = readVersion(t, empty).footprint;
  assert.equal(footprint.legacyRoot, undefined);
  assert.deepEqual(footprint.inline, []);
  assert.notEqual(footprint.logicalDigest, latexQuotaFootprint(decoded).logicalDigest);
});

test('preserves legacy string content and charges deliberately stored auxiliary files', (t) => {
  const doc = room(t, { 'main.tex': 'Initial' });
  const { files } = projectMaps(doc);
  const text = 'Échantillon\r\n';
  const bibliography = '\\bibitem{x} Source';
  const aux = Uint8Array.of(5, 1, 8);
  files.set('main.tex', text);
  files.set('main.bbl', bibliography);
  files.set('main.aux', aux);
  assert.deepEqual(new Set(readVersion(t, doc).footprint.inline),
    new Set([row('text', text), row('text', bibliography), row('binary', aux)]));
});

test('rejects malformed file values, path collisions, invalid main and incomplete Yjs history', (t) => {
  const bad = { code: 'quota-source-unavailable' };
  const malformed = room(t, { 'main.tex': 'Draft' });
  const { files, settings } = projectMaps(malformed);
  assert.throws(() => latexQuotaFootprint(new Uint8Array()), bad);
  files.set('broken.png', { ...attachment('fake', Uint8Array.of(1)), extra: true });
  assert.throws(() => latexQuotaFootprint(malformed), bad);
  files.set('broken.png', new Y.Array());
  assert.throws(() => latexQuotaFootprint(malformed), bad);
  files.delete('broken.png');
  files.set('main.tex', '\ud800');
  assert.throws(() => latexQuotaFootprint(malformed), bad);
  files.set('main.tex', 'Draft');
  files.set('MAIN.tex', 'Case collision');
  assert.throws(() => latexQuotaFootprint(malformed), bad);
  files.delete('MAIN.tex');
  settings.set('main', 'missing.tex');
  assert.throws(() => latexQuotaFootprint(malformed), bad);
  settings.set('main', 'main.tex');

  const partial = new Y.Doc();
  t.after(() => partial.destroy());
  const state = Y.encodeStateVector(malformed);
  files.set('extra.tex', 'This edit depends on the existing document.');
  Y.applyUpdate(partial, Y.encodeStateAsUpdate(malformed, state));
  assert.ok(partial.store.pendingStructs);
  assert.throws(() => latexQuotaFootprint(partial), bad);
});

test('enforces active file and folder limits before projecting their contents', (t) => {
  const bad = { code: 'quota-source-unavailable' };
  const doc = room(t, { 'main.tex': '' });
  const files = projectMaps(doc).files;
  doc.transact(() => {
    for (let index = 0; index < projectFileLimit; index++) files.set(`archive/${index}.tex`, '');
  });
  assert.throws(() => latexQuotaFootprint(doc), bad);

  const folders = room(t, { 'main.tex': '' });
  const names = folders.getMap('folders');
  folders.transact(() => {
    for (let index = 0; index <= projectFileLimit; index++) names.set(`folder-${index}`, true);
  });
  assert.throws(() => latexQuotaFootprint(folders), bad);
});
