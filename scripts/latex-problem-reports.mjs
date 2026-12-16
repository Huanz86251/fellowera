import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { authRateMinute, minuteRateBudget } from './latex-account-auth-rate.mjs';
import { createAccountRequestLane } from './latex-account-request-admission.mjs';

export const latexProblemReportPath = '/api/latex/problem-reports';
const retentionMs = 30 * 24 * 60 * 60_000;
const sweepMs = 60 * 60_000;
const maxBodyBytes = 16 * 1024;
const maxRetainedReports = 10_000;
const applicationId = 0x46455250;
const receiptPattern = /^FE-[A-F0-9]{16}$/u;
const context = Object.freeze({ workbench: ['LTX-000'], compile: ['LTX-001', 'LTX-101'], runtime: ['LTX-102'] });
const reportFields = ['build', 'browser', 'stage', 'code', 'description'];
const schema = `
  CREATE TABLE latex_problem_reports (
    report_id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL UNIQUE,
    received_ms INTEGER NOT NULL,
    build TEXT NOT NULL,
    browser TEXT NOT NULL,
    stage TEXT NOT NULL,
    code TEXT NOT NULL,
    description TEXT
  ) STRICT;
  CREATE INDEX latex_problem_reports_received ON latex_problem_reports(received_ms);
`;

function readReportInput(payload) {
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)); }
  catch { return; }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => key !== 'operationId' && !reportFields.includes(key))) return;
  const { operationId, build, browser, stage, code, description } = value;
  if (typeof operationId !== 'string' || !/^[a-f0-9]{32}$/u.test(operationId) ||
      typeof build !== 'string' || !/^(?:development|[A-Za-z0-9_-]{1,72}-[A-Za-z0-9_-]{8})$/u.test(build) ||
      typeof browser !== 'string' || !/^(?:unknown|(?:Edge|Opera|Firefox|Chromium|Safari) \d{1,4})$/u.test(browser) ||
      typeof stage !== 'string' || !Object.hasOwn(context, stage) || !context[stage].includes(code) ||
      (description !== undefined && (typeof description !== 'string' || description.length < 1 || description.length > 2000 ||
        !description.isWellFormed() || description.includes('\0')))) return;
  return { operationId, build, browser, stage, code, description: description ?? null };
}

function privateDatabasePath(path, accountDatabasePath) {
  if (typeof path !== 'string' || !path.trim() || path === ':memory:' || path.startsWith('file:')) {
    throw new TypeError('Supply a separate private SQLite file for problem reports.');
  }
  const reportPath = resolve(path);
  if (reportPath === resolve(accountDatabasePath)) throw new TypeError('Use a separate SQLite file for problem reports.');
  try { closeSync(openSync(reportPath, 'wx', 0o600)); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const report = lstatSync(reportPath);
  const account = statSync(accountDatabasePath);
  if (!report.isFile() || (report.mode & 0o077) !== 0 || report.dev === account.dev && report.ino === account.ino) {
    throw new TypeError('The problem report database must be a separate regular file with private permissions.');
  }
  return reportPath;
}

function openStore(path, now) {
  const db = new DatabaseSync(path);
  try {
    const { application_id: id } = db.prepare('PRAGMA application_id').get();
    if (id !== applicationId) {
      if (id || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        throw new TypeError('The selected database is not a FellowEra problem report inbox.');
      }
      db.exec(`BEGIN IMMEDIATE; ${schema} PRAGMA application_id = ${applicationId}; COMMIT;`);
    }
    if (db.prepare('PRAGMA journal_mode = DELETE').get().journal_mode !== 'delete') {
      throw new TypeError('The problem report inbox requires a standalone rollback journal.');
    }
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 0; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON');
    const purge = db.prepare('DELETE FROM latex_problem_reports WHERE received_ms <= ?');
    const existing = db.prepare('SELECT report_id AS reportId, build, browser, stage, code, description FROM latex_problem_reports WHERE operation_id = ?');
    const capacity = db.prepare('SELECT min(received_ms) AS oldest, count(*) AS total FROM latex_problem_reports');
    const insert = db.prepare(`INSERT INTO latex_problem_reports
      (report_id, operation_id, received_ms, build, browser, stage, code, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    purge.run(now() - retentionMs);
    const sweep = setInterval(() => {
      try { purge.run(now() - retentionMs); }
      catch { console.warn('FellowEra problem report retention sweep could not finish.'); }
    }, sweepMs).unref();

    function commit(report) {
      const time = now();
      purge.run(time - retentionMs);
      const previous = existing.get(report.operationId);
      if (previous) return reportFields.every(key => previous[key] === report[key])
        ? { status: 200, reportId: previous.reportId } : { status: 409 };
      const { oldest, total } = capacity.get();
      if (total >= maxRetainedReports) return { status: 429, retryAfter: Math.ceil((oldest + retentionMs - time) / 1000) };
      const reportId = 'FE-' + randomBytes(8).toString('hex').toUpperCase();
      insert.run(reportId, report.operationId, time, ...reportFields.map(key => report[key]));
      return { status: 201, reportId };
    }

    return {
      submit(report) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = commit(report);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
      },
      close() { clearInterval(sweep); db.close(); },
    };
  } catch (error) { db.close(); throw error; }
}

export function openLatexProblemReports({ databasePath, accountDatabasePath, origin, now, rateNow, clientAddress, send, readBody }) {
  const store = openStore(privateDatabasePath(databasePath, accountDatabasePath), now);
  const admit = createAccountRequestLane({ limit: 8, perPrincipal: 2, waitMs: 0 });
  const sources = new Map();
  let total;

  function rate(source) {
    const time = rateNow();
    const budget = minuteRateBudget(total, time, 60);
    if (total?.minute !== budget.minute) {
      sources.clear();
      total = { minute: budget.minute, starts: 0 };
    }
    const starts = sources.get(source) ?? 0;
    if (budget.retryAfterSeconds || starts >= 8) return Math.ceil(((budget.minute + 1) * authRateMinute - time) / 1000);
    total.starts++;
    sources.set(source, starts + 1);
  }

  async function serve(request, response, url) {
    const preflight = request.method === 'OPTIONS';
    response.setHeader('Vary', preflight ? 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' : 'Origin');
    const reject = (status, error, headers = {}) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return reject(403, 'request-origin');
    response.setHeader('Access-Control-Allow-Origin', origin);
    if (url.search) return reject(400, 'problem-report-input');
    if (preflight) {
      const headers = request.headers['access-control-request-headers'];
      if (request.headers['access-control-request-method'] !== 'POST' ||
          (headers !== undefined && headers.trim().toLowerCase() !== 'content-type')) return reject(403, 'request-preflight');
      return send(response, 204, null, {
        'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type',
      });
    }
    if (request.method !== 'POST') return reject(405, 'method-not-allowed', { Allow: 'POST, OPTIONS' });
    response.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return reject(415, 'problem-report-input');
    }
    if (Number(request.headers['content-length']) > maxBodyBytes) return reject(413, 'problem-report-input');

    const source = clientAddress(request) ?? request.socket.remoteAddress ?? 'unknown';
    const limited = seconds => reject(429, 'problem-report-rate-limited', { 'Retry-After': String(seconds) });
    const retry = rate(source);
    if (retry) return limited(retry);
    const release = admit(source, response);
    if (!release) return limited(1);
    try {
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBody(request, maxBodyBytes, { idleMs: 2_000, totalMs: 5_000 });
      if (!payload) return reject(413, 'problem-report-input');
      const report = readReportInput(payload);
      if (!report) return reject(400, 'problem-report-input');
      if (response.destroyed) return;
      let result;
      try { result = store.submit(report); }
      catch { return reject(503, 'problem-report-unavailable', { 'Retry-After': '1' }); }
      if (result.status === 409) return reject(409, 'problem-report-conflict');
      if (result.status === 429) return limited(result.retryAfter);
      return send(response, result.status, { reportId: result.reportId });
    } finally { release(); }
  }

  return { serve, close: store.close };
}

export function readLatexProblemReport(databasePath, reportId, now = Date.now) {
  if (typeof reportId !== 'string' || !receiptPattern.test(reportId)) throw new TypeError('Supply a valid FellowEra report number.');
  const db = new DatabaseSync(resolve(databasePath), { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000');
    if (db.prepare('PRAGMA application_id').get().application_id !== applicationId) {
      throw new TypeError('The selected database is not a FellowEra problem report inbox.');
    }
    const row = db.prepare(`SELECT report_id AS reportId, received_ms AS receivedMs, build, browser, stage, code, description
      FROM latex_problem_reports WHERE report_id = ? AND received_ms > ?`).get(reportId, now() - retentionMs);
    if (!row) return null;
    const { receivedMs, description, ...report } = row;
    return { ...report, receivedAt: new Date(receivedMs).toISOString(), ...(description !== null && { description }) };
  } finally { db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , databasePath, reportId, ...extras] = process.argv;
  if (!databasePath || !reportId || extras.length) {
    console.error('Usage: node scripts/latex-problem-reports.mjs <database> <FE-report-number>');
    process.exitCode = 2;
  } else {
    try {
      const report = readLatexProblemReport(databasePath, reportId);
      if (report) console.log(JSON.stringify(report));
      else {
        console.error('Problem report not found.');
        process.exitCode = 1;
      }
    } catch {
      console.error('The problem report could not be read.');
      process.exitCode = 2;
    }
  }
}
