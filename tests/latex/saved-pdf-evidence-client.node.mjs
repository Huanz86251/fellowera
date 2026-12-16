import assert from 'node:assert/strict';
import test from 'node:test';
import { previewSavedPdfEvidence, readSavedPdfEvidence, readSavedPdfEvidenceQuote, revokeSavedPdfEvidence,
  savedPdfEvidenceAction, shareSavedPdfEvidence } from '../../src/latex/accountCloudPdfEvidence.js';
import { isSavedPdfEvidencePath, isSavedPdfExcerptQuote, maxSavedPdfEvidencePage } from '../../src/latex/savedPdfEvidence.js';

const scope = { projectId: 'field-notes', task: { id: 70, threadIds: [6, 8] }, checkpointOwner: 'A'.repeat(43) };
const endpoint = '/api/latex/projects/field-notes/ai-tasks/70/shared-pdf-evidence';
const previewTarget = { threadId: 8, snapshotId: 'saved-head', revision: 12, epoch: 3, path: 'notes/Échantillon.PDF',
  page: 2, quote: 'Échantillon 005, 12 participants, 測定值 0.007' };
const { threadId, snapshotId, revision, epoch, path, page, quote } = previewTarget;
const sha256 = 'a'.repeat(64);
const projectionSha256 = 'b'.repeat(64);
const source = 'pdf-text-layer';
const preview = { ...previewTarget, source, sha256, projectionSha256 };
const receipt = { id: 'pdf-receipt', projectId: scope.projectId, taskId: scope.task.id, threadId, revision, path, page,
  kind: 'pdf_excerpt', source, sha256, projectionSha256, sharedAt: '2026-12-04T12:00:00Z',
  actor: { id: 'actor-7', role: 'owner', displayName: 'Synthetic owner' } };
const revokedAt = '2026-12-04T12:05:00Z';
const listing = { projectId: scope.projectId, taskId: scope.task.id, savedHead: { snapshotId, revision }, epoch, attachments: [receipt] };
const operation = { id: 'share-operation', body: JSON.stringify(savedPdfEvidenceAction(preview)) };
const respond = (value, status = 200) => async () => new Response(JSON.stringify(value), { status });
const unexpected = () => assert.fail('An invalid selection cannot send a request.');

test('pins one exact saved PDF quote and uses a checkpoint, consent POST and individual DELETE', async () => {
  const calls = [];
  const { signal } = new AbortController();
  const request = async (path, options) => {
    calls.push({ path, ...options });
    if (options.method === 'GET') return respond(listing)();
    if (path.endsWith('/preview')) return respond(preview)();
    if (options.method === 'DELETE') return respond({ id: receipt.id, revokedAt })();
    return respond({ receipt }, 201)();
  };
  assert.deepEqual(await readSavedPdfEvidence(scope, { request, signal }), listing);
  assert.deepEqual(await previewSavedPdfEvidence(scope, { ...previewTarget, localDraft: 'do not send' }, { request, signal }), preview);
  assert.deepEqual(await shareSavedPdfEvidence(scope, operation, preview, { request, signal }), receipt);
  assert.deepEqual(await revokeSavedPdfEvidence(scope, receipt.id, { request, signal }), { id: receipt.id, revokedAt });
  assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
    [endpoint, 'GET'], [endpoint + '/preview', 'POST'], [endpoint, 'POST'], [endpoint + '/' + receipt.id, 'DELETE'],
  ]);
  for (const call of calls) {
    assert.equal(call.headers['X-Strata-Checkpoint-Owner'], scope.checkpointOwner);
    assert.equal(call.signal, signal);
    assert.equal(call.cache, 'no-store');
    assert.equal(call.redirect, 'error');
  }
  assert.equal(calls[1].headers['Idempotency-Key'], undefined);
  assert.equal(calls[2].headers['Idempotency-Key'], operation.id);
  assert.equal(calls[2].headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[1].body), previewTarget);
  assert.deepEqual(JSON.parse(calls[2].body), { ...previewTarget, sha256, projectionSha256 });
});

test('checks saved path, physical page and byte limits without trimming or changing the exact submitted quote', async () => {
  assert.ok(isSavedPdfEvidencePath(path));
  for (const wrong of ['../notes.pdf', '/notes.pdf', 'notes\\e.pdf', 'notes.tsv', 'notes%2Fe.pdf', 'c\u202ee.pdf']) {
    assert.equal(isSavedPdfEvidencePath(wrong), false);
    await assert.rejects(previewSavedPdfEvidence(scope, { ...previewTarget, path: wrong }, { request: unexpected }), TypeError);
  }
  assert.ok(isSavedPdfExcerptQuote('測'.repeat(170) + 'xx'));
  assert.ok(isSavedPdfExcerptQuote('x'.repeat(512)));
  for (const wrong of ['x'.repeat(513), '測'.repeat(171), ' ' + quote, quote + ' ', '\uD800', 'Line one\nLine two', 'control\u202eText']) {
    assert.equal(isSavedPdfExcerptQuote(wrong), false);
    await assert.rejects(previewSavedPdfEvidence(scope, { ...previewTarget, quote: wrong }, { request: unexpected }), TypeError);
  }
  for (const wrong of [0, 1.5, '2', maxSavedPdfEvidencePage + 1]) {
    await assert.rejects(previewSavedPdfEvidence(scope, { ...previewTarget, page: wrong }, { request: unexpected }), TypeError);
  }
  await assert.rejects(previewSavedPdfEvidence(scope, { ...previewTarget, threadId: 15 }, { request: unexpected }), TypeError);
  await assert.rejects(readSavedPdfEvidence({ ...scope, checkpointOwner: 'wrong' }, { request: unexpected }), TypeError);
});

test('rejects stale or broader preview payloads and protects the exact share and revoke receipt', async () => {
  for (const result of [null, { ...preview, page: 3 }, { ...preview, epoch: 2 }, { ...preview, snapshotId: 'old-head' },
    { ...preview, revision: 13 }, { ...preview, path: 'different.pdf' }, { ...preview, threadId: 6 }, { ...preview, source: 'pdf-ocr' },
    { ...preview, quote: quote + ' extra text' }, { ...preview, pageText: quote + ' private neighbor' }, { ...preview, sha256: 4 }]) {
    await assert.rejects(previewSavedPdfEvidence(scope, previewTarget, { request: respond(result) }), /could not be verified/);
  }
  for (const why of [{ ...receipt, projectId: 'other' }, { ...receipt, taskId: 99 }, { ...receipt, threadId: 6 },
    { ...receipt, page: 3 }, { ...receipt, projectionSha256: sha256 }, { ...receipt, quote }]) {
    await assert.rejects(shareSavedPdfEvidence(scope, operation, preview, { request: respond({ receipt: why }) }), /could not be verified/);
  }
  await assert.rejects(shareSavedPdfEvidence(scope, { ...operation, body: JSON.stringify({ ...previewTarget, sha256, projectionSha256, source }) },
    preview, { request: unexpected }), TypeError);
  await assert.rejects(shareSavedPdfEvidence(scope, operation, { ...preview, threadId: 6 }, { request: unexpected }), TypeError);
  await assert.rejects(shareSavedPdfEvidence(scope, operation, { ...preview, quote: 'x'.repeat(513) }, { request: unexpected }), TypeError);
  await assert.rejects(revokeSavedPdfEvidence(scope, receipt.id, { request: respond({ id: 'another', revokedAt }) }), /could not be verified/);
  await assert.rejects(revokeSavedPdfEvidence(scope, 'sub/path', { request: unexpected }), TypeError);
});

test('preserves unavailable and conflict errors, canceled tasks, and idempotent revoked share receipts', async () => {
  await assert.rejects(readSavedPdfEvidence(scope, { request: respond({ error: 'not-found' }, 404) }), { status: 404, code: 'not-found' });
  await assert.rejects(previewSavedPdfEvidence(scope, previewTarget, { request: respond({ error: 'pdf-excerpt-unavailable' }, 422) }),
    { status: 422, code: 'pdf-excerpt-unavailable' });
  await assert.rejects(shareSavedPdfEvidence(scope, operation, preview, { request: respond({ error: 'mcp-file-visibility-conflict' }, 409) }),
    { status: 409, code: 'mcp-file-visibility-conflict' });
  assert.deepEqual(await shareSavedPdfEvidence(scope, operation, preview, { request: respond({ receipt: { ...receipt, revokedAt } }) }),
    { ...receipt, revokedAt });
  const { savedHead, ...closed } = listing;
  assert.deepEqual(await readSavedPdfEvidence(scope, { request: respond(closed) }), closed);
  for (const wrong of [{ ...listing, attachments: [receipt, receipt] }, { ...listing, attachments: [{ ...receipt, quote }] },
    { ...listing, attachments: [{ ...receipt, actor: { ...receipt.actor, role: 'editor' } }] }, { ...listing, epoch: -1 },
    { ...listing, attachments: [{ ...receipt, revokedAt }] }, { ...listing, taskId: 71 }, { ...listing, savedHead: { snapshotId, revision: 0 } }]) {
    await assert.rejects(readSavedPdfEvidence(scope, { request: respond(wrong) }), /could not be verified/);
  }
});

test('reopens only the exact listed PDF quote through credentialed receipt detail', async () => {
  const { signal } = new AbortController();
  const request = async (path, options) => {
    assert.equal(path, endpoint + '/pdf-receipt');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], scope.checkpointOwner);
    assert.equal(options.signal, signal);
    assert.equal(options.cache, 'no-store');
    assert.equal(options.body, undefined);
    return respond({ receipt, quote })();
  };
  assert.equal(await readSavedPdfEvidenceQuote(scope, receipt, { request, signal }), quote);
  for (const wrong of [ { ...receipt, id: 'different' }, { ...receipt, page: 3 },
    { ...receipt, projectionSha256: sha256 }, { ...receipt, actor: { ...receipt.actor, id: 'other' } },
    { ...receipt, revokedAt } ]) {
    await assert.rejects(readSavedPdfEvidenceQuote(scope, receipt, { request: respond({ receipt: wrong, quote }) }), /could not be verified/);
  }
  for (const wrong of [{ receipt, quote: 'x'.repeat(513) }, { receipt, quote: ' ' + quote }, { receipt, quote, pageText: 'private' }]) {
    await assert.rejects(readSavedPdfEvidenceQuote(scope, receipt, { request: respond(wrong) }), /could not be verified/);
  }
  await assert.rejects(readSavedPdfEvidenceQuote(scope, { ...receipt, taskId: 3 }, { request: unexpected }), TypeError);
  await assert.rejects(readSavedPdfEvidenceQuote(scope, receipt, { request: respond({ error: 'cloud-evidence-missing' }, 404) }),
    { status: 404, code: 'cloud-evidence-missing' });
  await assert.rejects(readSavedPdfEvidenceQuote(scope, receipt, { request: respond({ error: 'method' }, 405) }), { status: 405 });
});
