import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { officePages } from '../src/app/office-pages.js';
import { toolPages } from '../src/app/tool-pages.js';
import { webLocales } from '../src/app/web-locales.js';
import { cleanupFeedback, handleFeedback, readPublicRating, withFeedback } from '../tools/feedback.mjs';
import { minimumRatings } from '../tools/rating-policy.mjs';

const schema = readFileSync(new URL('../tools/feedback.sql', import.meta.url), 'utf8');
const origin = 'https://fellowera.com';
const example = { rating: 4, locale: 'en', tool: 'home' };
const shared = { ...example, tool: 'compress-pdf', shareRating: true };
const client = '192.0.2.5';

function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  let now = Date.parse('2026-12-19T23:59:30Z') / 1000;
  sql.function('unixepoch', () => BigInt(now));
  sql.exec(schema);
  sql.exec(schema);
  const edgeKeys = [];
  const submitted = [];
  // Run the real SQL inside serial, atomic batches as D1 does.
  const env = {
    FEEDBACK_DB: {
      prepare(text) {
        const statement = sql.prepare(text);
        return {
          bind(...args) {
            submitted.push(...args);
            const run = () => statement.all(...args);
            return { run, first: async () => statement.get(...args) ?? null };
          },
          run: () => statement.all(),
        };
      },
      async batch(statements) {
        sql.exec('BEGIN');
        try {
          const result = statements.map(statement => ({ results: statement.run(), success: true }));
          sql.exec('COMMIT');
          return result;
        } catch (error) {
          sql.exec('ROLLBACK');
          throw error;
        }
      },
    },
    FEEDBACK_RATE_LIMIT: { async limit({ key }) { edgeKeys.push(key); return { success: true }; } },
    FEEDBACK_BURST_LIMIT: { async limit({ key }) { assert.equal(key, 'feedback'); return { success: true }; } },
  };
  const post = (data = example, address = client, { url, body, headers = {} } = {}) => handleFeedback(
    new Request(url ?? origin + '/api/feedback', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': address, ...headers },
      duplex: 'half', body: body ?? JSON.stringify(data),
    }), env,
  );
  const count = (table = 'feedback') => sql.prepare('SELECT count(*) AS n FROM ' + table).get().n;
  return { sql, env, edgeKeys, submitted, post, count, advance(seconds) { now += seconds; } };
}

test('feedback stores the four submitted fields and coarse UTC time, with no client information or public read', async t => {
  const { sql, env, post, edgeKeys, submitted } = fixture(t);
  const feedback = { ...example, message: 'Useful! ありがとうございます 😊', tool: 'compress-pdf', locale: 'ja' };
  const result = await post(feedback, client, { headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Sec-Fetch-Site': 'same-origin',
    'User-Agent': 'ExampleAgent', Referer: origin + '/not-a-public-page', 'X-Forwarded-For': '192.0.2.3',
  } });
  assert.equal(result.status, 201);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal(result.headers.has('Access-Control-Allow-Origin'), false);
  assert.equal(await result.text(), '');
  assert.deepEqual({ ...sql.prepare('SELECT * FROM feedback').get() },
    { id: 1, created_at: Date.parse('2026-12-19T23:00:00Z') / 1000, ...feedback });
  assert.match(edgeKeys[0], /^[0-9a-f]{64}$/u);
  assert.doesNotMatch(JSON.stringify(submitted), /192\.0\.2|ExampleAgent|not-a-public-page/u);
  assert.deepEqual(Object.keys(sql.prepare('SELECT * FROM feedback_limits').get()), ['tag', 'expires_at', 'reservation']);
  assert.equal((await post(example, '2001:db8::1')).status, 201);
  assert.equal(sql.prepare('SELECT message FROM feedback WHERE id = 2').get().message, '');
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']) {
    const response = await handleFeedback(new Request(origin + '/api/feedback', { method }), env);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'POST');
    assert.equal(await response.text(), '');
  }
});

test('all public tool labels and all interface locales work, with a 500 Unicode code point message', async t => {
  const { post, count } = fixture(t);
  const items = ['home', 'pdf', 'latex', 'latex-editor', ...Object.keys(toolPages), ...Object.keys(officePages)];
  const message = '😁'.repeat(500);
  for (const [index, tool] of items.entries()) {
    const locale = webLocales[index % webLocales.length].id;
    const record = { rating: index % 5 + 1, tool, locale, message };
    assert.equal((await post(record, '198.51.100.' + (index + 1))).status, 201, tool + ' ' + locale);
  }
  assert.equal(count(), items.length);
});

test('invalid request metadata and malformed or excess data never reach D1', async t => {
  const { post, submitted } = fixture(t);
  for (const headers of [{ Origin: 'null' }, { Origin: origin + '.invalid' }, { Origin: '' },
    { 'Content-Type': 'text/plain' }, { 'Content-Type': 'application/json; charset=latin1' },
    { 'Content-Encoding': 'gzip' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Content-Length': '8192' }]) {
    assert.equal((await post(example, client, { headers })).status, 400);
  }
  for (const url of [origin + '/api/feedback?file=a', 'https://example.org/api/feedback']) {
    assert.equal((await post(example, client, { url })).status, 400);
  }
  for (const extra of [{ rating: 0 }, { rating: 6 }, { rating: '3' }, { rating: 1.5 }, { message: null },
    { message: '😁'.repeat(501) }, { message: 'unpaired \ud800' }, { message: 'null\0byte' }, { locale: 'unsupported' },
    { tool: 'file.pdf' }, { tool: 'unlisted-user-label' }, { stack: 'diagnostic' }, { href: origin }]) {
    assert.equal((await post({ ...example, ...extra })).status, 400);
  }
  for (const body of ['{', 'null', '[]', '', new Uint8Array([0xff, 0xfe])]) {
    assert.equal((await post(example, client, { body })).status, 400);
  }
  let canceled = false;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1500)); },
    cancel() { canceled = true; },
  });
  assert.equal((await post(example, client, { body, headers: { 'Content-Length': '1' } })).status, 400);
  assert.equal(canceled, true);
  assert.equal(submitted.length, 0);
});

test('both edge limits precede D1 and failures never expose details', async t => {
  const { env, post, submitted } = fixture(t);
  for (const binding of ['FEEDBACK_RATE_LIMIT', 'FEEDBACK_BURST_LIMIT']) {
    const active = env[binding];
    env[binding] = { limit: () => ({ success: false }) };
    const limited = await post();
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('Retry-After'), '60');
    env[binding] = { limit() { throw new Error('private'); } };
    assert.equal((await post()).status, 503);
    env[binding] = active;
  }
  assert.equal((await post(example, '', { headers: { 'X-Forwarded-For': client } })).status, 503);
  assert.equal(submitted.length, 0);
  env.FEEDBACK_DB.batch = () => { throw new Error('private'); };
  const unavailable = await post();
  assert.equal(unavailable.status, 503);
  assert.equal(await unavailable.text(), '');
});

test('concurrent submissions receive one admission per rolling day, even over UTC midnight', async t => {
  const { sql, post, advance, count } = fixture(t);
  const responses = await Promise.all(Array.from({ length: 8 }, () => post()));
  assert.equal(responses.filter(r => r.status === 201).length, 1);
  assert.equal(responses.filter(r => r.status === 429).length, 7);
  const first = sql.prepare('SELECT tag FROM feedback_limits').get().tag;
  advance(60);
  const blocked = await post({ ...example, tool: 'pdf', locale: 'ar' }, client, { headers: { 'X-Forwarded-For': '192.0.2.99' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Retry-After'), '86340');
  advance(86340);
  assert.equal((await post()).status, 201);
  assert.notEqual(sql.prepare('SELECT tag FROM feedback_limits').get().tag, first);
  assert.equal(count('feedback_limits'), 1);
  assert.equal(count(), 2);
});

test('the 100th hourly and 500th daily slots cannot be double booked', async t => {
  const { post, count, advance, sql } = fixture(t);
  const send = i => post({ ...shared, message: 'An observation' }, '2001:db8:' + (i + 1).toString(16) + '::1');
  for (let hour = 0; hour < 5; hour++) {
    if (hour) advance(3600);
    const rows = await Promise.all(Array.from({ length: 101 }, (_, i) => send(hour * 110 + i)));
    assert.equal(rows.filter(row => row.status === 201).length, 100);
    assert.equal(rows.filter(row => row.status === 429).length, 1);
    assert.equal(rows.find(row => row.status === 429).headers.get('Retry-After'), hour === 4 ? '72000' : '3600');
  }
  advance(3600);
  const full = await send(1000);
  assert.equal(full.status, 429);
  assert.equal(full.headers.get('Retry-After'), '68400');
  assert.equal(count(), 500);
  assert.equal(count('feedback_limits'), 500);
  assert.equal(sql.prepare('SELECT sum(votes) AS accepted FROM app_rating_days').get().accepted, 500);
  assert.equal(sql.prepare('SELECT sum(stars) AS total FROM app_rating_days').get().total, 500 * shared.rating);
  advance(68400);
  assert.equal((await send(1000)).status, 201);
});

test('failed inserts release the quota and scheduled cleanup expires tags, old salts and feedback independently', async t => {
  const { sql, env, post, count, advance } = fixture(t);
  sql.exec("CREATE TRIGGER rejection BEFORE INSERT ON feedback BEGIN SELECT RAISE(ABORT, 'unavailable'); END");
  assert.equal((await post()).status, 503);
  assert.equal(count('feedback_limits'), 0);
  sql.exec('DROP TRIGGER rejection');
  assert.equal((await post()).status, 201);
  advance(86400);
  await cleanupFeedback(env);
  assert.equal(count('feedback_limits'), 0);
  assert.equal(count(), 1);
  advance(86400);
  await cleanupFeedback(env);
  assert.equal(count('feedback_keys'), 0);
  assert.equal((await post()).status, 201);
  advance(88 * 86400);
  await cleanupFeedback(env);
  assert.equal(count(), 1);
  advance(2 * 86400);
  await cleanupFeedback(env);
  assert.equal(count(), 0);
});

test('the wrapper handles only the exact API path and runs scheduled maintenance', async t => {
  const { env, count, advance } = fixture(t);
  const context = {};
  const site = withFeedback({
    fetch(request, bindings, ctx) {
      assert.equal(bindings, env);
      assert.equal(ctx, context);
      return new Response(new URL(request.url).pathname);
    },
  });
  for (const path of ['/', '/latex/', '/api/feedback-extra', '/api/feedback/']) {
    assert.equal(await (await site.fetch(new Request(origin + path), env, context)).text(), path);
  }
  const makeRequest = () => new Request(origin + '/api/feedback', {
    method: 'POST', headers: { Origin: origin, 'CF-Connecting-IP': client, 'Content-Type': 'application/json' },
    body: JSON.stringify(example),
  });
  assert.equal((await site.fetch(makeRequest(), env, context)).status, 503);
  env.FEEDBACK_TURNSTILE = JSON.stringify({ sitekey: 'test-site', secret: 'test-only' });
  const required = await site.fetch(makeRequest(), env, context);
  assert.equal(required.status, 428);
  assert.equal(required.headers.get('X-Feedback-Site-Key'), 'test-site');
  assert.equal(count('feedback_limits'), 0);
  const verified = async (result, expected) => {
    const request = makeRequest();
    request.headers.set('X-Feedback-Verification', 'example-token');
    const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
      assert.deepEqual([...init.body.keys()], ['secret', 'response']);
      assert.equal(init.body.get('response'), 'example-token');
      return Response.json(result);
    });
    const response = await site.fetch(request, env, context);
    assert.equal(response.status, expected);
    mock.mock.restore();
    return response;
  };
  const proof = { success: true, action: 'feedback', hostname: 'fellowera.com' };
  await verified({ ...proof, action: 'sign_in' }, 403);
  await verified({ ...proof, hostname: 'other.example' }, 403);
  await verified({ ...proof, success: false }, 403);
  assert.equal(count('feedback_limits'), 0);
  const saved = await verified(proof, 201);
  assert.equal(saved.status, 201);
  advance(91 * 86400);
  await site.scheduled({}, env);
  assert.equal(count('feedback_limits'), 0);
  assert.equal(count('feedback_keys'), 0);
  assert.equal(count(), 0);
});

test('sharing requires a literal true and never backfills existing private feedback', async t => {
  const { post, count, env, sql, advance } = fixture(t);
  for (const flag of [0, 1, 'yes', 'false', 'true', null, [], {}]) {
    assert.equal((await post({ ...shared, shareRating: flag })).status, 400);
  }
  for (const tool of ['not-a-tool', 'private.document']) {
    assert.equal((await post({ ...shared, tool })).status, 400);
  }
  assert.equal(count(), 0);
  assert.equal(count('feedback_limits'), 0);
  const privateRating = { ...example, tool: shared.tool, message: 'Keep this private' };
  for (let i = 0; i < minimumRatings; i++) {
    const record = i % 2 ? privateRating : { ...privateRating, shareRating: false };
    assert.equal((await post(record, '192.0.2.' + (i + 1))).status, 201);
  }
  sql.exec(schema);
  advance(86400);
  assert.equal(count(), minimumRatings);
  assert.equal(count('app_rating_days'), 0);
  assert.equal(await readPublicRating(env.FEEDBACK_DB), null);
});

test('a shared score increments once, without comment, locale or an identifying field', async t => {
  const { post, count, sql, advance } = fixture(t);
  const record = { ...shared, rating: 1, message: 'Private comment', locale: 'ar' };
  const results = await Promise.all(Array.from({ length: 6 }, () => post(record)));
  assert.equal(results.filter(response => response.status === 201).length, 1);
  assert.equal(results.filter(response => response.status === 429).length, 5);
  assert.equal((await post({ ...shared, rating: 5 }, '2001:db8::123')).status, 201);
  const day = sql.prepare('SELECT unixepoch() / 86400 AS day').get().day;
  assert.deepEqual({ ...sql.prepare('SELECT * FROM app_rating_days').get() },
    { day, votes: 2, stars: 6 });
  advance(31);
  assert.equal((await post(record)).status, 429);
  assert.equal(count('app_rating_days'), 1);
  assert.equal(count(), 2);
});

test('both inserts and the quota reservation roll back together on database errors', async t => {
  const { post, sql, count } = fixture(t);
  for (const table of ['feedback', 'app_rating_days']) {
    sql.exec(`CREATE TRIGGER reject BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    assert.equal((await post(shared)).status, 503);
    sql.exec('DROP TRIGGER reject');
    for (const name of ['feedback', 'app_rating_days', 'feedback_limits']) assert.equal(count(name), 0);
  }
  assert.equal((await post(shared)).status, 201);
  assert.equal(count('app_rating_days'), 1);
});

test('all entry points and languages contribute to one overall FellowEra score after ten shared ratings', async t => {
  const { post, env, advance, sql } = fixture(t);
  assert.equal(minimumRatings, 10);
  const toolIds = ['home', 'latex-editor', 'word-to-pdf', 'pdf', 'office-to-pdf', 'compress-pdf', 'latex',
    'latex-editor', 'home', 'word-to-pdf'];
  const stars = [4, 1, 2, 5, 1, 5, 3, 4, 2, 5];
  for (const [i, tool] of toolIds.entries()) {
    const locale = webLocales[i].id;
    const response = await post({ ...shared, tool, locale, rating: stars[i] }, '192.0.2.' + (i + 1));
    assert.equal(response.status, 201, tool);
    if (i === 8) {
      advance(86400);
      assert.equal(await readPublicRating(env.FEEDBACK_DB), null);
    }
  }
  assert.deepEqual(sql.prepare('SELECT tool FROM feedback ORDER BY id').all().map(row => row.tool), toolIds);
  assert.equal(await readPublicRating(env.FEEDBACK_DB), null);
  advance(30);
  assert.deepEqual(await readPublicRating(env.FEEDBACK_DB), { count: 10, value: 3.2 });
  assert.equal((await post({ ...shared, locale: 'ja', rating: 1 }, '198.51.100.1')).status, 201);
  assert.equal((await post({ ...shared, locale: 'ar', rating: 5 }, '198.51.100.2')).status, 201);
  assert.equal((await post({ ...shared, shareRating: false }, '198.51.100.3')).status, 201);
  advance(86400);
  // Public reads still work even if every private table is unavailable.
  sql.exec('DROP TABLE feedback; DROP TABLE feedback_limits; DROP TABLE feedback_keys');
  assert.deepEqual(await readPublicRating(env.FEEDBACK_DB), { count: 12, value: 3.2 });
});

test('the 90-day window and cleanup agree on the oldest day and ignore invalid and future records', async t => {
  const { env, sql } = fixture(t);
  const add = sql.prepare('INSERT INTO app_rating_days VALUES (unixepoch() / 86400 + ?, ?, ?)');
  add.run(-91, 100, 500);
  add.run(-90, 2, 2);
  add.run(-1, 8, 40);
  add.run(0, 300, 1500);
  add.run(1, 400, 2000);
  assert.throws(() => add.run(-3, 100, 501));
  assert.throws(() => add.run(-3, 501, 1000));
  const expected = { count: 10, value: 4.2 };
  assert.deepEqual(await readPublicRating(env.FEEDBACK_DB), expected);
  await cleanupFeedback(env);
  assert.equal(sql.prepare('SELECT min(day) = unixepoch() / 86400 - 90 AS oldest FROM app_rating_days').get().oldest, 1);
  assert.deepEqual(await readPublicRating(env.FEEDBACK_DB), expected);
  sql.exec('PRAGMA ignore_check_constraints = ON');
  add.run(-3, 30, 151);
  assert.equal(await readPublicRating(env.FEEDBACK_DB), null);
});

const quick = { ...shared, quick: true };
const receiptHeader = 'X-Feedback-Receipt';

test('a quick star submits once and its receipt can attach one private comment without another vote', async t => {
  const { post, sql, submitted, count, advance } = fixture(t);
  const reactions = await Promise.all(Array.from({ length: 5 }, () => post(quick)));
  assert.equal(reactions.filter(r => r.status === 201).length, 1);
  assert.equal(reactions.filter(r => r.status === 429 && !r.headers.has(receiptHeader)).length, 4);
  const accepted = reactions.find(r => r.status === 201);
  assert.equal(accepted.headers.get('Cache-Control'), 'no-store');
  assert.equal(await accepted.text(), '');
  const receipt = accepted.headers.get(receiptHeader);
  assert.match(receipt, /^[0-9a-f-]{36}$/u);
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(receipt))).toString('hex');
  const receiptRow = sql.prepare('SELECT * FROM feedback_followups').get();
  assert.deepEqual({ ...receiptRow }, {
    digest: hash, feedback_id: 1, expires_at: Date.parse('2026-12-20T23:59:30Z') / 1000,
  });
  assert.equal(count('feedback_limits'), 1);
  advance(3600);
  const comments = await Promise.all(['First message', 'Second message'].map(message => post({ receipt, message })));
  assert.deepEqual(comments.map(r => r.status).sort(), [201, 400]);
  const winner = comments[0].status === 201 ? 'First message' : 'Second message';
  assert.equal((await post({ receipt, message: 'Replacement' })).status, 400);
  assert.equal((await post(quick)).status, 429);
  assert.equal(sql.prepare('SELECT message FROM feedback').get().message, winner);
  assert.equal(count(), 1);
  assert.equal(count('feedback_limits'), 1);
  assert.equal(count('feedback_followups'), 0);
  assert.equal(submitted.includes(receipt), false);
  assert.deepEqual({ ...sql.prepare('SELECT votes, stars FROM app_rating_days').get() }, { votes: 1, stars: quick.rating });
});

test('only quick ratings issue receipts and follow-ups accept only a valid receipt and a comment', async t => {
  const { post, submitted, count, sql, env } = fixture(t);
  for (const extra of [{ quick: 'true' }, { quick: false }, { quick: null }, { shareRating: false }, { message: 'text' }]) {
    assert.equal((await post({ ...quick, ...extra })).status, 400);
  }
  assert.equal((await post({ ...example, quick: true })).status, 400);
  assert.equal(submitted.length, 0);
  const ordinary = await post(shared);
  assert.equal(ordinary.status, 201);
  assert.equal(ordinary.headers.has(receiptHeader), false);
  assert.equal(count('feedback_followups'), 0);
  const first = await post(quick, '192.0.2.1');
  const second = await post({ ...quick, message: '', rating: 1 }, '192.0.2.2');
  const receipt = first.headers.get(receiptHeader);
  assert.notEqual(receipt, second.headers.get(receiptHeader));
  const record = { receipt, message: 'A comment' };
  for (const extra of [{ receipt: 1 }, { receipt: 'invalid' }, { receipt: '' }, { rating: 2 }, { quick: true },
    { shareRating: true }, { tool: 'home' }, { message: null }, { message: '  ' }, { message: '😁'.repeat(501) },
    { message: 'null\0byte' }, { message: 'unpaired \ud800' }]) {
    assert.equal((await post({ ...record, ...extra })).status, 400);
  }
  assert.equal((await post({ receipt })).status, 400);
  assert.equal((await post({ ...record, receipt: crypto.randomUUID() })).status, 400);
  assert.equal((await post(record, client, { headers: { Origin: 'null' } })).status, 400);
  const burst = env.FEEDBACK_BURST_LIMIT;
  env.FEEDBACK_BURST_LIMIT = { limit: () => ({ success: false }) };
  assert.equal((await post(record)).status, 429);
  env.FEEDBACK_BURST_LIMIT = burst;
  assert.equal(count('feedback_followups'), 2);
  const message = '😁'.repeat(500);
  const response = await post({ receipt, message });
  assert.equal(response.status, 201);
  assert.equal(response.headers.has(receiptHeader), false);
  assert.equal(await response.text(), '');
  assert.deepEqual(sql.prepare('SELECT message FROM feedback ORDER BY id').all().map(r => r.message), ['', message, '']);
  assert.equal(count('feedback_followups'), 1);
  assert.deepEqual({ ...sql.prepare('SELECT votes, stars FROM app_rating_days').get() }, { votes: 3, stars: 9 });
});

test('receipts expire after 24 hours even before cleanup and are removed by the hourly job', async t => {
  const { post, count, sql, env, advance } = fixture(t);
  const first = (await post(quick)).headers.get(receiptHeader);
  const second = (await post(quick, '192.0.2.1')).headers.get(receiptHeader);
  advance(86399);
  await cleanupFeedback(env);
  assert.equal(count('feedback_followups'), 2);
  assert.equal((await post({ receipt: first, message: '  Late but valid  ' })).status, 201);
  advance(1);
  assert.equal((await post({ receipt: second, message: 'Too late' })).status, 400);
  await cleanupFeedback(env);
  assert.equal(count('feedback_followups'), 0);
  assert.deepEqual(sql.prepare('SELECT message FROM feedback ORDER BY id').all().map(r => r.message), ['Late but valid', '']);
});

test('feedback, receipts and public totals commit atomically and a failed follow-up is retryable', async t => {
  const { post, count, sql } = fixture(t);
  for (const table of ['feedback_followups', 'app_rating_days']) {
    sql.exec(`CREATE TRIGGER reject BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    const failed = await post(quick);
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.has(receiptHeader), false);
    sql.exec('DROP TRIGGER reject');
    for (const name of ['feedback', 'feedback_limits', 'feedback_followups', 'app_rating_days']) assert.equal(count(name), 0);
  }
  const receipt = (await post(quick)).headers.get(receiptHeader);
  sql.exec("CREATE TRIGGER reject BEFORE DELETE ON feedback_followups BEGIN SELECT RAISE(ABORT, 'unavailable'); END");
  const record = { receipt, message: 'Retry' };
  assert.equal((await post(record)).status, 503);
  assert.equal(sql.prepare('SELECT message FROM feedback').get().message, '');
  assert.equal(count('feedback_followups'), 1);
  sql.exec('DROP TRIGGER reject');
  assert.equal((await post(record)).status, 201);
  assert.equal(count('feedback_followups'), 0);
});

test('addresses in one IPv6 /64 and IPv4-mapped forms share network limits', async t => {
  const { post, count } = fixture(t);
  assert.equal((await post(shared, '2001:db8:8:1::3')).status, 201);
  const duplicate = await post(shared, '2001:0db8:8:1:1111::8');
  assert.equal(duplicate.status, 429);
  assert.equal(duplicate.headers.get('X-Feedback-Limit'), 'network');
  assert.equal((await post(shared, '2001:db8:8:2::3')).status, 201);
  assert.equal((await post(shared, '::ffff:192.0.2.5')).status, 201);
  assert.equal((await post(shared, client)).status, 429);
  assert.equal(count(), 3);
});

test('a full star-only queue preserves room for genuine written feedback', async t => {
  const { post, count } = fixture(t);
  for (let i = 1; i <= 80; i++) assert.equal((await post(shared, '192.0.2.' + i)).status, 201);
  const response = await post(shared, '192.0.2.81');
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('X-Feedback-Limit'), 'capacity');
  assert.equal((await post({ ...shared, message: 'The preview is clipped.' }, '192.0.2.81')).status, 201);
  assert.equal(count(), 81);
});

const runtimeManifest = process.env.FELLOWERA_TEST_WRANGLER_MANIFEST;
// The isolated Workerd job requires this test by name. Ordinary unit runs need no native runtime.
if (runtimeManifest) test('Workerd D1 commits feedback atomically', { timeout: 20_000 }, async t => {
  assert.ok(Object.values(networkInterfaces()).flat().every(entry => entry.internal));
  const { Miniflare } = createRequire(runtimeManifest)('miniflare');
  const runtime = new Miniflare({
    host: '127.0.0.1', port: 0, cf: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name: 'feedback-fixture', compatibilityDate: '2026-11-23',
      manifest: { mainModule: 'main.mjs', modules: { 'main.mjs': { type: 'esm',
        contents: 'export default { fetch() { return new Response(null, { status: 404 }); } };' } } },
      env: { FEEDBACK_DB: { type: 'd1', name: 'feedback-fixture' } },
    } }],
  });
  t.after(() => runtime.dispose());
  assert.equal((await runtime.ready).hostname, '127.0.0.1');
  const db = await runtime.getD1Database('FEEDBACK_DB');
  // D1 exec splits on newlines. Preserve multiline statements in the deployed schema.
  await db.batch(schema.trim().split(/;\s*$/mu).filter(Boolean).map(sql => db.prepare(sql)));
  const allow = { limit: async () => ({ success: true }) };
  const env = { FEEDBACK_DB: db, FEEDBACK_RATE_LIMIT: allow, FEEDBACK_BURST_LIMIT: allow };
  const submit = (body, address) => handleFeedback(new Request(origin + '/api/feedback', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': address },
    body: JSON.stringify(body),
  }), env);
  const post = async (body, address = client) => {
    const response = await submit(body, address);
    // Retry once only if the UTC day changed between key lookup and admission.
    return response.status === 503 && response.headers.get('Retry-After') === '1' ? submit(body, address) : response;
  };
  const snapshot = () => db.prepare(`SELECT (SELECT count(*) FROM feedback) AS feedback,
    (SELECT count(*) FROM feedback_limits) AS reservations, (SELECT count(*) FROM feedback_followups) AS receipts,
    (SELECT sum(stars) FROM app_rating_days) AS stars, (SELECT sum(votes) FROM app_rating_days) AS votes`).first();

  const votes = await Promise.all([post(quick), post(quick)]);
  assert.deepEqual(votes.map(r => r.status).sort(), [201, 429]);
  const receipt = votes.find(r => r.status === 201).headers.get(receiptHeader);
  assert.ok(receipt);
  const messages = ['First comment', 'Second comment'];
  const responses = await Promise.all(messages.map(message => post({ receipt, message })));
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 400]);
  const accepted = responses.findIndex(r => r.status === 201);
  assert.equal(await db.prepare('SELECT message FROM feedback').first('message'), messages[accepted]);
  const before = await snapshot();
  assert.deepEqual(before, { feedback: 1, reservations: 1, receipts: 0, stars: quick.rating, votes: 1 });

  // A failure on the final statement must also roll back the receipt and network reservation.
  await db.prepare("CREATE TRIGGER fail_vote BEFORE INSERT ON app_rating_days BEGIN SELECT RAISE(ABORT, 'fixture'); END").run();
  const other = '192.0.2.17';
  assert.equal((await post(quick, other)).status, 503);
  assert.deepEqual(await snapshot(), before);
  await db.prepare('DROP TRIGGER fail_vote').run();
  assert.equal((await post(quick, other)).status, 201);
  assert.deepEqual(await snapshot(), { feedback: 2, reservations: 2, receipts: 1, stars: 2 * quick.rating, votes: 2 });
});
