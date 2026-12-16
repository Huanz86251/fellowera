import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { publicationEvidenceRecord } from '../src/evidence/evidence-archive.js';
import { exportProject, openProjectArchive } from '../src/latex/archive.js';
import { planVersionEvidence, versionEvidenceFields } from '../src/latex/local-version-evidence.js';
import { projectMaps, putProject, resolveSourceRange, snapshot } from '../src/latex/project.js';
import { makeReviewEvidence, readReviewEvidence, restoreReviewEvidence, reviewEvidenceDigest } from '../src/latex/review-evidence-archive.js';
import { addRecoveryPoint, retainSnapshots, versionEvidenceBytes } from '../src/latex/versionRecovery.js';

const chapter = 'chapters/claim.tex';
const text = 'The signed quote.';
const files = { 'main.tex': '\\input{chapters/claim}', [chapter]: text, 'chapters/appendix.tex': text };
const project = { title: 'Local evidence review', main: 'main.tex', engine: 'pdflatex', files };
const manuscript = { main: project.main, engine: project.engine, name: 'main.pdf', revision: 'sha256:' + '1'.repeat(64), pages: 3 };
const comments = [{ path: chapter, line: 1, body: 'Verify citation.', author: 'Editor' }];
const source = { name: 'Study.pdf', page: 5, kind: 'pdf', revision: 'sha256:' + '2'.repeat(64), quote: 'Direct excerpt.',
  embeddedFile: new Uint8Array([4, 8, 15]) };
const paper = [10, 60, 90, 80];
const note = publicationEvidenceRecord({ id: 'retained-review', label: 'Study', text: 'Originally reviewed by Editor',
  target: { page: 2, quote: text, ref: {number: 3, generation: 0}, bounds: paper, rectangles: [paper] },
  evidence: { author: 'reviewer', assessment: 'supports', recordedAt: '2026-11-20T14:00:00Z',
    citation: { key: 'study', page: 3 }, source } });
const binding = { id: note.id, path: chapter, from: 0, to: text.length,
  fileDigest: await reviewEvidenceDigest(text), referenceDigest: '1'.repeat(64) };

test('review ZIP carries source comments and only declared typed evidence, with a distinct local anchor', async () => {
  const manuscriptEvidence = makeReviewEvidence(manuscript, [note], [binding]);
  const zip = await exportProject(project, comments, null, { manuscriptEvidence });
  const uploaded = await openProjectArchive(new File([zip], 'coauthor.review.zip'));
  assert.deepEqual({ ...uploaded.files }, files);
  assert.deepEqual(uploaded.manuscriptEvidence, manuscriptEvidence);
  assert.equal(uploaded.manuscriptEvidence.records[0].evidence.source.embeddedFile, undefined);
  assert.equal(uploaded.comments[0].body, 'Verify citation.');

  const doc = new Y.Doc();
  try {
    putProject(doc, uploaded);
    const { files: shared } = projectMaps(doc);
    const [received] = await restoreReviewEvidence(uploaded.manuscriptEvidence, doc, shared);
    assert.equal(received.manuscript.imported, true);
    assert.equal(received.target.documentId, doc.guid);
    shared.get(chapter).insert(0, 'New title.\n');
    assert.deepEqual(resolveSourceRange(doc, shared, received.manuscript.anchor),
      { path: chapter, from: 11, to: 11 + text.length, raw: text });
    assert.equal(received.manuscript.referenceDigest, binding.referenceDigest);
  } finally { doc.destroy(); }
});

test('review ZIP source binding fails closed after a file changes and refuses duplicate, unsafe and unproved ranges', async () => {
  const evidence = makeReviewEvidence(manuscript, [note], [binding]);
  assert.throws(() => readReviewEvidence({ ...evidence, bindings: [] }), /needs a TeX source range/u);
  assert.throws(() => readReviewEvidence({ ...evidence, bindings: [binding, binding] }), /invalid TeX evidence range/u);
  assert.throws(() => readReviewEvidence({ ...evidence, bindings: [{ ...binding, referenceDigest: undefined }] }), /invalid TeX evidence range/u);
  assert.throws(() => readReviewEvidence({ ...evidence, bindings: [{ ...binding, path: '../claim.tex' }] }), /relative project path/u);
  const doc = new Y.Doc();
  try {
    putProject(doc, { ...project, files: { ...files, [chapter]: 'The changed quote.' } });
    const [received] = await restoreReviewEvidence(evidence, doc, projectMaps(doc).files);
    assert.equal(received.manuscript.anchor, undefined);
    assert.equal(received.target.quote, text);
  } finally { doc.destroy(); }
});

test('an unreadable evidence annex leaves source files and review comments available', async () => {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  await writer.add('main.tex', new TextReader('Unmodified source.'));
  await writer.add('.strata-review.json', new TextReader(JSON.stringify({
    version: 1, main: 'main.tex', engine: project.engine, comments: [{...comments[0], path: 'main.tex'}],
    manuscriptEvidence: { format: 'strata-latex-review-evidence', version: 1, manuscript, records: [note], bindings: [] },
  })));
  const data = await openProjectArchive(new File([await writer.close()], 'received.review.zip'));
  assert.equal(data.files['main.tex'], 'Unmodified source.');
  assert.equal(data.comments[0].body, 'Verify citation.');
  assert.equal(data.reviewEvidenceUnavailable, true);
  assert.equal(data.manuscriptEvidence, undefined);
});

test('a local version freezes the evidence range before shared text changes and carries historical evidence after it changes', async () => {
  const doc = new Y.Doc();
  try {
    putProject(doc, project);
    const shared = projectMaps(doc).files;
    const notes = await restoreReviewEvidence(makeReviewEvidence(manuscript, [note], [binding]), doc, shared);
    const draft = snapshot(doc);
    const captured = planVersionEvidence(draft, doc, shared, notes);
    const chapterText = shared.get(chapter);
    doc.transact(() => {
      chapterText.delete(0, chapterText.length);
      chapterText.insert(0, 'A different claim.');
    });
    const { manuscriptEvidence } = await versionEvidenceFields(captured);
    assert.deepEqual(manuscriptEvidence.bindings, [binding]);
    assert.equal(manuscriptEvidence.records[0].historical, undefined);
    const exported = await exportProject(draft, comments, null, { manuscriptEvidence });
    const reopened = await openProjectArchive(new File([exported], 'previous.evidence.review.zip'));
    assert.equal(reopened.files[chapter], text);
    assert.deepEqual(reopened.manuscriptEvidence, manuscriptEvidence);

    const changed = await versionEvidenceFields(planVersionEvidence(snapshot(doc), doc, shared, notes));
    assert.equal(changed.manuscriptEvidence.records[0].historical, true);
    assert.equal(changed.manuscriptEvidence.records[0].origin.location.quote, text);
    assert.deepEqual(changed.manuscriptEvidence.bindings, []);

    const old = { ...draft, id: 'old', reason: 'before-room-sync', comments };
    const saved = { ...old, id: 'saved', manuscriptEvidence };
    assert.equal(addRecoveryPoint([old], saved)[0].id, saved.id);
    assert.equal(addRecoveryPoint([saved], { ...saved, id: 'repeated' }).length, 1);
    assert.deepEqual(retainSnapshots([saved], 1, versionEvidenceBytes(saved) - 1), []);
  } finally { doc.destroy(); }
});
