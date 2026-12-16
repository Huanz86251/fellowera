import assert from 'node:assert/strict';
import test from 'node:test';
import { previewSavedWorksheetEvidence, readSavedWorksheetEvidence, readTeamSavedWorksheetEvidence,
  readTeamSavedWorksheetEvidenceItem, revokeSavedWorksheetEvidence,
  savedWorksheetEvidenceAction, savedWorksheetRange, shareSavedWorksheetEvidence } from '../../src/latex/accountCloudWorksheetEvidence.js';
import { isSavedWorksheetEvidencePath, savedWorksheetProjectEditors, savedWorksheetTeamEvidenceMediaType } from '../../src/latex/savedWorksheetEvidence.js';

const scope = { projectId: 'delta', task: { id: 70, threadIds: [6, 8] }, checkpointOwner: 'A'.repeat(43) };
const target = { path: 'tables/Échantillon.XLSX', threadId: 8, snapshotId: 'snapshot', revision: 10, epoch: 2 };
const sha256 = 'a'.repeat(64);
const projectionSha256 = 'b'.repeat(64);
const sheet = { index: 4, name: 'Échantillon' };
const { snapshotId, revision, epoch } = target;
const selection = { ...target, sheetIndex: 4, range: 'AA4:AB5' };
const preview = { ...target, sha256, sheet, range: selection.range, projectionSha256, cells: [
  { address: 'AA4', value: '0012', type: 's' },
  { address: 'AB4', formula: 'SUM(AA4:AA5)', cacheStatus: 'missing' },
  { address: 'AA5', cacheStatus: 'withheld' },
  { address: 'AB5' },
] };
const metadata = { ...target, sha256, sheets: [sheet] };
const receipt = { id: 'receipt', projectId: 'delta', taskId: 70, threadId: 8, revision, path: target.path,
  sha256, kind: 'worksheet_range', sheet, range: selection.range, projectionSha256, cellCount: 4,
  sharedAt: '2026-12-04T12:00:00Z', actor: { id: 'owner', role: 'owner', displayName: 'Synthetic owner' } };
const revokedAt = '2026-12-04T12:05:00Z';
const url = '/api/latex/projects/delta/ai-tasks/70/shared-worksheet-evidence';
const teamReceipt = { ...receipt, id: '48faa7ee-442b-4dac-9b54-6ed464da28bd', snapshotId, audience: savedWorksheetProjectEditors };

function respond(value, status = 200) {
  return async () => new Response(JSON.stringify(value), { status });
}

test('uses an exact bounded A1 rectangle and distinguishes XLSX from other files', () => {
  assert.equal(savedWorksheetRange(' $ab$5 : aa4 '), 'AA4:AB5');
  assert.equal(savedWorksheetRange('C5:c5'), 'C5');
  assert.equal(savedWorksheetRange('A1:L2'), 'A1:L2');
  assert.equal(savedWorksheetRange('A1:M2'), null);
  assert.equal(savedWorksheetRange('A1:C3'), null);
  assert.equal(savedWorksheetRange('A1:B2:C3'), null);
  assert.ok(isSavedWorksheetEvidencePath(target.path));
  for (const path of ['tables/sample.xlsm', '../sample.xlsx', '/sample.xlsx']) assert.ok(!isSavedWorksheetEvidencePath(path));
});

test('pins the range preview, share receipt, and revocation to the saved project and thread', async () => {
  const calls = [];
  const request = async (path, { method, headers, body }) => {
    calls.push({ path, method, headers, body: body && JSON.parse(body) });
    if (method === 'GET') return respond({ projectId: 'delta', taskId: 70, savedHead: { snapshotId, revision }, epoch, attachments: [receipt] })();
    if (path.endsWith('/preview')) return respond(JSON.parse(body).range ? preview : metadata)();
    if (method === 'DELETE') return respond({ id: 'receipt', revokedAt })();
    return respond({ receipt }, 201)();
  };
  assert.deepEqual((await readSavedWorksheetEvidence(scope, { request })).attachments, [receipt]);
  assert.deepEqual(await previewSavedWorksheetEvidence(scope, target, { request }), metadata);
  assert.deepEqual(await previewSavedWorksheetEvidence(scope, selection, { request }), preview);
  const operation = { id: 'operation', body: JSON.stringify(savedWorksheetEvidenceAction(preview)) };
  assert.deepEqual(await shareSavedWorksheetEvidence(scope, operation, preview, { request }), receipt);
  assert.deepEqual(await revokeSavedWorksheetEvidence(scope, 'receipt', { request }), { id: 'receipt', revokedAt });
  assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
    [url, 'GET'], [url + '/preview', 'POST'], [url + '/preview', 'POST'], [url, 'POST'], [url + '/receipt', 'DELETE'],
  ]);
  for (const call of calls) assert.equal(call.headers['X-Strata-Checkpoint-Owner'], scope.checkpointOwner);
  assert.equal(calls[1].headers['Idempotency-Key'], undefined);
  assert.equal(calls[2].headers['Idempotency-Key'], undefined);
  assert.equal(calls[3].headers['Idempotency-Key'], operation.id);
  assert.deepEqual(calls[3].body, { ...selection, sha256, projectionSha256 });
});

test('rejects stale and over-disclosed responses, and preserves the older service status', async () => {
  await assert.rejects(readSavedWorksheetEvidence(scope, { request: respond({ error: 'not-found' }, 404) }), { status: 404, code: 'not-found' });
  assert.equal((await readSavedWorksheetEvidence(scope, { request: respond({
    projectId: 'delta', taskId: 70, epoch, attachments: [receipt],
  }) })).savedHead, undefined);
  for (const candidate of [
    { ...preview, epoch: 1 },
    { ...preview, threadId: 6 },
    { ...preview, cells: [{ address: 'AC4' }, ...preview.cells.slice(1)] },
    { ...preview, cells: [...preview.cells.slice(0, 2), { address: 'AA5', cacheStatus: 'withheld', value: 'private' }, preview.cells[3]] },
  ]) await assert.rejects(previewSavedWorksheetEvidence(scope, selection, { request: respond(candidate) }), /could not be verified/);
  const operation = { id: 'operation', body: JSON.stringify(savedWorksheetEvidenceAction(preview)) };
  await assert.rejects(shareSavedWorksheetEvidence(scope, operation, { ...preview, threadId: 6 }, { request: () => assert.fail('No POST') }), TypeError);
  await assert.rejects(shareSavedWorksheetEvidence(scope, operation, preview, {
    request: respond({ receipt: { ...receipt, projectionSha256: sha256 } }),
  }), /could not be verified/);
});

test('binds the explicit project editor audience to preview, confirmation and the owner receipt', async () => {
  const audience = savedWorksheetProjectEditors;
  const selectionForEditors = { ...selection, audience };
  const previewForEditors = { ...preview, audience };
  const receiptForEditors = { ...receipt, audience };
  const requestPreview = async (path, { method, headers, body }) => {
    assert.equal(path, url + '/preview');
    assert.equal(method, 'POST');
    assert.equal(headers.Accept, undefined);
    assert.deepEqual(JSON.parse(body), selectionForEditors);
    return respond(previewForEditors)();
  };
  assert.deepEqual(await previewSavedWorksheetEvidence(scope, selectionForEditors, { request: requestPreview }), previewForEditors);
  await assert.rejects(previewSavedWorksheetEvidence(scope, selectionForEditors, { request: respond(preview) }), /could not be verified/);
  await assert.rejects(previewSavedWorksheetEvidence(scope, selection, { request: respond(previewForEditors) }), /could not be verified/);
  await assert.rejects(previewSavedWorksheetEvidence(scope, { ...selection, audience: 'everyone' }, {
    request: () => assert.fail('No malformed audience POST'),
  }), TypeError);

  const operation = { id: 'team-operation', body: JSON.stringify(savedWorksheetEvidenceAction(previewForEditors)) };
  assert.deepEqual(JSON.parse(operation.body), { ...selectionForEditors, sha256, projectionSha256 });
  assert.deepEqual(await shareSavedWorksheetEvidence(scope, operation, previewForEditors, {
    request: async (path, { method, headers, body }) => {
      assert.equal(path, url);
      assert.equal(method, 'POST');
      assert.equal(headers['Idempotency-Key'], operation.id);
      assert.equal(body, operation.body);
      return respond({ receipt: receiptForEditors }, 201)();
    },
  }), receiptForEditors);
  await assert.rejects(shareSavedWorksheetEvidence(scope, operation, previewForEditors, { request: respond({ receipt }) }),
    /could not be verified/);
  await assert.rejects(shareSavedWorksheetEvidence(scope, operation, preview, {
    request: () => assert.fail('Changing the audience requires a new preview'),
  }), TypeError);
  const listing = await readSavedWorksheetEvidence(scope, { request: respond({ projectId: scope.projectId,
    taskId: scope.task.id, epoch, attachments: [receiptForEditors] }) });
  assert.equal(listing.attachments[0].audience, audience);
});

test('uses the signed team GET profile and returns only the approved worksheet receipt and cells', async () => {
  const disclosed = { ...teamReceipt, privateField: 'omitted', actor: { ...teamReceipt.actor, privateField: 'omitted' },
    sheet: { ...teamReceipt.sheet, privateField: 'omitted' } };
  const savedHead = { snapshotId: 'current-snapshot', revision: revision + 1 };
  const request = async (path, { method, headers, body }) => {
    assert.equal(method, 'GET');
    assert.deepEqual(headers, { 'X-Strata-Checkpoint-Owner': scope.checkpointOwner, Accept: savedWorksheetTeamEvidenceMediaType });
    assert.equal(body, undefined);
    if (path === url) return respond({ attachments: [disclosed], privateField: 'omitted' })();
    assert.equal(path, url + '/' + teamReceipt.id);
    return respond({ receipt: disclosed, cells: preview.cells.map(cell => ({ ...cell, privateField: 'omitted' })),
      savedHead: { ...savedHead, privateField: 'omitted' }, privateField: 'omitted' })();
  };
  assert.deepEqual(await readTeamSavedWorksheetEvidence(scope, { request }), { attachments: [teamReceipt] });
  assert.deepEqual(await readTeamSavedWorksheetEvidenceItem(scope, teamReceipt.id, { request }),
    { receipt: teamReceipt, cells: preview.cells, savedHead });
  assert.deepEqual(await readTeamSavedWorksheetEvidenceItem(scope, teamReceipt.id, {
    request: respond({ receipt: teamReceipt, cells: preview.cells }),
  }), { receipt: teamReceipt, cells: preview.cells });
});

test('rejects out-of-scope, app-only, revoked or over-disclosed teammate responses', async () => {
  for (const change of [{ projectId: 'other' }, { taskId: 71 }, { threadId: 7 }, { audience: undefined },
    { snapshotId: undefined }, { snapshotId: '../bad' }, { revokedAt }, { cellCount: 3 }]) {
    await assert.rejects(readTeamSavedWorksheetEvidence(scope, {
      request: respond({ attachments: [{ ...teamReceipt, ...change }] }),
    }), /could not be verified/);
  }
  await assert.rejects(readTeamSavedWorksheetEvidence(scope, { request: respond({ attachments: [teamReceipt, teamReceipt] }) }),
    /could not be verified/);
  for (const received of [{ receipt: { ...teamReceipt, id: 'different' }, cells: preview.cells },
    { receipt: teamReceipt, cells: preview.cells.slice(1) },
    { receipt: teamReceipt, cells: preview.cells, savedHead: { snapshotId } },
    { receipt: teamReceipt, cells: [...preview.cells.slice(0, 2), { address: 'AA5', cacheStatus: 'withheld', value: 'private' }, preview.cells[3]] }]) {
    await assert.rejects(readTeamSavedWorksheetEvidenceItem(scope, teamReceipt.id, { request: respond(received) }), /could not be verified/);
  }
  await assert.rejects(readTeamSavedWorksheetEvidenceItem(scope, '../invalid', {
    request: () => assert.fail('No unscoped GET'),
  }), TypeError);
  await assert.rejects(readTeamSavedWorksheetEvidenceItem(scope, teamReceipt.id, { request: respond({ error: 'not-found' }, 404) }),
    { status: 404, code: 'not-found' });
});
