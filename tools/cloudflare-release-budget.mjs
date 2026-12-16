import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const workers = ['strata-tools', 'strata-public-apex'];
const limit = 15;
const timeZone = 'America/Los_Angeles';
const day = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

async function dailyDeployments(worker, date, account, token, request) {
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/workers/scripts/${worker}/deployments`);
  url.search = '?page=1&per_page=100';
  const response = await request(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Cloudflare deployment history returned HTTP ${response.status}.`);
  const body = await response.json();
  const deployments = body.result?.deployments;
  const total = body.result_info?.total_count;
  if (!body.success || !Array.isArray(deployments) || !Number.isSafeInteger(total) || total < deployments.length) {
    throw new Error('Cloudflare did not return a complete deployment history response.');
  }
  const dates = deployments.map((deployment) => Date.parse(deployment?.created_on));
  if (dates.some((time) => !Number.isFinite(time))) throw new Error('Cloudflare returned an invalid deployment timestamp.');
  const used = dates.filter((time) => day.format(time) === date).length;
  if (used < limit && total > deployments.length && !dates.some((time) => day.format(time) < date)) {
    throw new Error('The deployment history does not cover the entire release day.');
  }
  return used;
}

export async function cloudflareReleaseBudget({ account, token, now = new Date(), request = fetch }) {
  if (!account || !token) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN to check production deployment history.');
  const date = day.format(now);
  const counts = await Promise.all(workers.map(async (worker) => [worker, await dailyDeployments(worker, date, account, token, request)]));
  const used = counts.reduce((total, [, count]) => total + count, 0);
  const remaining = Math.max(0, limit - used);
  return { workers: Object.fromEntries(counts), date, timeZone, limit, used, remaining, allowed: remaining > 1, rollbackAllowed: remaining > 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values: { status, rollback } } = parseArgs({
      options: { status: { type: 'boolean' }, rollback: { type: 'boolean' } },
    });
    if (status && rollback) throw new Error('Choose either --status or --rollback.');
    const budget = await cloudflareReleaseBudget({ account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
    console.log(JSON.stringify(budget, null, 2));
    if (!status && !(rollback ? budget.rollbackAllowed : budget.allowed)) {
      console.error(budget.remaining
        ? 'The last production deployment of the Pacific day is reserved for rollback.'
        : 'The project has reached its daily production deployment limit.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
