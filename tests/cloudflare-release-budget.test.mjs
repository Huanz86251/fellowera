import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudflareReleaseBudget } from '../tools/cloudflare-release-budget.mjs';

const now = new Date('2026-03-09T02:30:00Z');
const latest = '2026-03-09T01:00:00Z';
const previous = '2026-03-08T07:59:59.999Z';

function history(entries, total = entries.length, apexEntries = []) {
  return async (url, options) => {
    assert.equal(url.hostname, 'api.cloudflare.com');
    assert.match(url.pathname, /^\/client\/v4\/accounts\/test-account\/workers\/scripts\/(?:strata-tools|strata-public-apex)\/deployments$/u);
    assert.equal(url.searchParams.get('per_page'), '100');
    assert.equal(options.method, undefined);
    assert.ok(options.headers.Authorization.startsWith('Bearer '));
    const apex = url.pathname.includes('/strata-public-apex/');
    const deploys = (apex ? apexEntries : entries).map((created_on) => ({ created_on }));
    return Response.json({ success: true, result: { deployments: deploys }, result_info: { total_count: apex ? apexEntries.length : total } });
  };
}

test('counts successful production deployments in the Pacific day, including a DST change', async () => {
  const budget = await cloudflareReleaseBudget({ account: 'test-account', token: 'test-token', now,
    request: history([latest, '2026-03-08T08:00:00Z', previous], 120, [latest, previous]) });
  assert.deepEqual(budget, { workers: { 'strata-tools': 2, 'strata-public-apex': 1 }, date: '2026-03-08', timeZone: 'America/Los_Angeles',
    limit: 15, used: 3, remaining: 12, allowed: true, rollbackAllowed: true });
});

test('reserves the last Pacific-day slot for rollback and blocks all deployments at the cap', async () => {
  const options = { account: 'test-account', token: 'test-token', now };
  const available = await cloudflareReleaseBudget({ ...options, request: history(Array(13).fill(latest)) });
  const reserved = await cloudflareReleaseBudget({ ...options, request: history(Array(13).fill(latest), 13, [latest]) });
  const exhausted = await cloudflareReleaseBudget({ ...options, request: history(Array(15).fill(latest), 100) });
  assert.equal(available.remaining, 2);
  assert.equal(available.allowed, true);
  assert.equal(reserved.remaining, 1);
  assert.equal(reserved.allowed, false);
  assert.equal(reserved.rollbackAllowed, true);
  assert.equal(exhausted.remaining, 0);
  assert.equal(exhausted.allowed, false);
  assert.equal(exhausted.rollbackAllowed, false);
});

test('refuses missing credentials, unavailable or incomplete history, and invalid timestamps', async () => {
  const options = { account: 'test-account', token: 'test-token', now };
  await assert.rejects(cloudflareReleaseBudget({ ...options, token: '', request: history([]) }), /Set CLOUDFLARE/);
  await assert.rejects(cloudflareReleaseBudget({ ...options, request: async () => new Response(null, { status: 503 }) }), /HTTP 503/);
  await assert.rejects(cloudflareReleaseBudget({ ...options, request: history([latest], 22) }), /entire release day/);
  await assert.rejects(cloudflareReleaseBudget({ ...options, request: history(['missing']) }), /invalid deployment timestamp/);
});
