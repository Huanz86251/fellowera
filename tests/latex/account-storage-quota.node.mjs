import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountQuotaRefusal, changeAccountStorageQuota, quotaUsageByPhase, readAccountStorageQuota } from '../../src/latex/accountStorageQuota.js';

const owner = 'y'.repeat(43);
const cycle = { temporarySince: 1_800_000_000_000, expiresAt: 1_802_592_000_000, recoveryUntil: 1_803_196_800_000, recoveryDays: 7 };
const account = {
  currentBytes: 93_000_000, historyBytes: 3_000_000, workingBytes: 1_000_000, unrootedBytes: 600_000,
  detachedPendingBytes: 1_400_000, detachedExpiredBytes: 750_000, pendingReleaseBytes: 250_000, totalBytes: 100_000_000,
  totalLimitBytes: 100_000_000, longTermLimitBytes: 50_000_000, policyEnabled: true, releaseCoverage: 'complete',
  keptBytes: 45_000_000, nominatedProjectId: null,
  projects: [
    { id: 'manuscript', title: 'Test title', state: 'kept', revision: 4, ownerPriority: null,
      currentBytes: 45_000_000, historyBytes: 3_000_000, workingBytes: 1_000_000, unrootedBytes: 0, totalBytes: 49_000_000 },
    { id: 'overflow', state: 'temporary', revision: 1, ownerPriority: 0, ...cycle,
      currentBytes: 35_000_000, historyBytes: 0, workingBytes: 0, unrootedBytes: 600_000, totalBytes: 35_600_000 },
    { id: 'in-recovery', state: 'recovery', revision: 2, ownerPriority: null, ...cycle,
      currentBytes: 12_000_000, historyBytes: 0, workingBytes: 0, unrootedBytes: 0, totalBytes: 12_000_000 },
    { id: 'after-recovery', state: 'purge-due', revision: 1, ownerPriority: null, ...cycle,
      currentBytes: 1_000_000, historyBytes: 0, workingBytes: 0, unrootedBytes: 0, totalBytes: 1_000_000 },
  ],
};
const expectedPhases = { kept: 45_000_000, temporary: 35_000_000, recovery: 12_000_000, 'purge-due': 1_000_000, unclassified: 0 };
const reply = (value, status = 200) => async () => Response.json(value, { status });

test('quota reads require a verified owner marker and keep legacy usage-only responses', async () => {
  assert.equal(await readAccountStorageQuota('', { request: () => assert.fail('unsigned request') }), null);
  for (const httpStatus of [401, 403, 404, 405, 409]) {
    assert.equal(await readAccountStorageQuota(owner, { request: reply({}, httpStatus) }), null);
  }
  let requested;
  const result = await readAccountStorageQuota(owner, { request: async (path, options) => {
    requested = { path, options };
    return Response.json(account);
  } });
  assert.equal(requested.path, '/api/latex/project-quota');
  assert.equal(requested.options.headers['X-Strata-Checkpoint-Owner'], owner);
  assert.equal(requested.options.cache, 'no-store');
  assert.deepEqual(result, account);
  assert.deepEqual(quotaUsageByPhase(result.projects), expectedPhases);
  const old = structuredClone(account);
  delete old.policyEnabled;
  assert.deepEqual(await readAccountStorageQuota(owner, { request: reply(old) }), old);
});

test('quota reads reject conflicting amount, dates, capability and project rows', async () => {
  for (const bad of [
    { ...account, totalBytes: 0 },
    { ...account, keptBytes: 0 },
    { ...account, releaseCoverage: 'legacy-unverified' },
    { ...account, policyEnabled: 'true' },
    { ...account, projects: [...account.projects, account.projects[0]] },
    { ...account, projects: account.projects.map(row => row.state === 'temporary' ? { ...row, recoveryUntil: row.expiresAt } : row) },
  ]) {
    await assert.rejects(readAccountStorageQuota(owner, { request: reply(bad) }), /Invalid project quota response/);
  }
});

test('an unavailable quota inventory fails a refresh without impersonating a changed session', async () => {
  for (const error of ['quota-source-unavailable', 'quota-objects-unavailable']) {
    await assert.rejects(readAccountStorageQuota(owner, { request: reply({ error }, 409) }), /Invalid project quota response/);
  }
  assert.equal(await readAccountStorageQuota(owner, { request: reply({ error: 'review-session-changed' }, 409) }), null);
  assert.equal(accountQuotaRefusal(500, 'account-quota-limit'), null);
  assert.equal(accountQuotaRefusal(undefined, 'unknown-refusal'), null);
});

test('signed quota previews and confirmations preserve the exact action and verification context', async () => {
  const action = { type: 'restore', projectId: 'in-recovery', priority: 0 };
  const preview = { kind: 'preview', token: 'e'.repeat(64), generation: 9, nominatedProjectId: null, projects: [
    { id: 'manuscript', state: 'temporary', headBytes: 45_000_000, temporaryCycle: cycle },
    { id: 'in-recovery', state: 'kept', headBytes: 12_000_000, temporaryCycle: null },
  ] };
  let input;
  const result = await changeAccountStorageQuota(owner, { intent: 'preview', action }, { request: async (path, options) => {
    assert.equal(path, '/api/latex/project-quota');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], owner);
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.method, 'POST');
    input = JSON.parse(options.body);
    return Response.json(preview);
  } });
  assert.deepEqual(input, { intent: 'preview', action });
  assert.deepEqual(result, preview);
  const before = { nominatedProjectId: null, projects: [
    { id: 'manuscript', state: 'kept', temporaryCycle: null },
    { id: 'in-recovery', state: 'recovery', temporaryCycle: cycle },
  ] };
  const withBefore = { ...preview, before };
  assert.deepEqual(await changeAccountStorageQuota(owner, { intent: 'preview', action }, { request: reply(withBefore) }), withBefore);
  for (const invalid of [null, { ...before, nominatedProjectId: 'different-project' },
    { ...before, projects: before.projects.slice(0, 1) }, { ...before, projects: [before.projects[0], before.projects[0]] },
    { ...before, projects: [before.projects[0], { ...before.projects[1], id: 'different-project' }] },
    { ...before, projects: [before.projects[0], { ...before.projects[1], temporaryCycle: null }] },
  ]) {
    await assert.rejects(changeAccountStorageQuota(owner, { intent: 'preview', action }, { request: reply({ ...preview, before: invalid }) }),
      /Invalid project quota response/);
  }
  await assert.rejects(changeAccountStorageQuota(owner, { intent: 'preview', action }, { request: reply({
    ...preview, projects: preview.projects.slice(0, 1),
  }) }), /Invalid project quota response/);
  const confirmation = { intent: 'confirm', action, operationId: 'unique-123', expectedGeneration: result.generation, previewToken: result.token };
  const applied = { kind: 'applied', generation: 10, replayed: true };
  const receipt = await changeAccountStorageQuota(owner, confirmation, { request: async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), confirmation);
    return Response.json(applied);
  } });
  assert.deepEqual(receipt, applied);
});

test('quota refusal, stale preview, and a changed signed identity stay distinct', async () => {
  const preview = { intent: 'preview', action: { type: 'restore', projectId: 'in-recovery' } };
  const refusal = { kind: 'refused', reason: 'restore-needs-kept-space' };
  assert.deepEqual(await changeAccountStorageQuota(owner, preview, { request: reply(refusal) }), refusal);
  const conflict = { kind: 'preview-stale' };
  assert.deepEqual(await changeAccountStorageQuota(owner, { ...preview, intent: 'confirm' }, { request: reply(conflict, 409) }), conflict);
  assert.deepEqual(await changeAccountStorageQuota(owner, preview, { request: reply({ error: 'review-session-changed' }, 409) }),
    { kind: 'session-changed' });
});
