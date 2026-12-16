import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProjectRecents, rememberProjectOpened } from '../../src/latex/projectCatalogRecents.js';

const account = 'A'.repeat(43);
const otherAccount = 'C'.repeat(43);
const origin = 'https://recents.example.test';
const namedProject = 'shared-research-project';
const openingTime = Date.UTC(2026, 11, 12);

function globalProperty(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

function fixture(t, locks) {
  const data = new Map();
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  const location = { origin };
  globalProperty(t, 'location', location);
  globalProperty(t, 'localStorage', storage);
  globalProperty(t, 'navigator', { locks });
  let now = openingTime;
  t.mock.method(Date, 'now', () => now);
  return { data, storage, location, advance(ms = 1) { now += ms; } };
}

test('stores scoped project digests and timestamps and reads only requested project IDs', async t => {
  const f = fixture(t);
  assert.equal(await rememberProjectOpened(account, namedProject), true);
  f.advance();
  assert.equal(await rememberProjectOpened(account, 'another-manuscript'), true);
  f.advance();
  assert.equal(await rememberProjectOpened(otherAccount, namedProject), true);
  assert.deepEqual(await readProjectRecents(account, [namedProject, 'missing', 'another-manuscript', namedProject]),
    new Map([[namedProject, openingTime], ['another-manuscript', openingTime + 1]]));
  assert.deepEqual(await readProjectRecents(otherAccount, [namedProject, 'another-manuscript']), new Map([[namedProject, openingTime + 2]]));

  for (const [key, value] of f.data) {
    assert.match(key, /^fellowera-latex-project-recents-v1:[0-9a-f]{64}$/u);
    const entries = JSON.parse(value);
    for (const [projectHash, timestamp] of entries) {
      assert.match(projectHash, /^[0-9a-f]{64}$/u);
      assert.ok(Number.isSafeInteger(timestamp) && timestamp > 0);
    }
    for (const raw of [origin, account, otherAccount, namedProject, 'another-manuscript']) {
      assert.equal((key + value).includes(raw), false);
    }
  }
  const [first, second] = [...f.data.values()].map(value => JSON.parse(value));
  assert.notEqual(first.find(([, time]) => time === openingTime)[0], second[0][0]);

  f.location.origin = 'https://alternate.example.test';
  assert.deepEqual(await readProjectRecents(account, [namedProject]), new Map());
  assert.equal(await rememberProjectOpened(account, namedProject), true);
  assert.equal(f.data.size, 3);
  f.location.origin = origin;
  assert.deepEqual(await readProjectRecents(account, [namedProject]), new Map([[namedProject, openingTime]]));
});

test('keeps the most recently opened 200 projects and refreshes a repeated opening', async t => {
  const f = fixture(t);
  const projects = Array.from({ length: 204 }, (_, index) => 'project-' + index);
  for (const id of projects.slice(0, 199)) {
    await rememberProjectOpened(account, id);
    f.advance();
  }
  await rememberProjectOpened(account, projects[0]);
  for (const id of projects.slice(199)) {
    f.advance();
    await rememberProjectOpened(account, id);
  }

  const recents = await readProjectRecents(account, projects);
  assert.equal(recents.size, 200);
  assert.equal(recents.get(projects[0]), openingTime + 199);
  assert.deepEqual(projects.filter(id => !recents.has(id)), projects.slice(1, 5));
  assert.equal(JSON.parse([...f.data.values()][0]).length, 200);
  f.advance(-1_000);
  await rememberProjectOpened(account, projects[0]);
  assert.equal((await readProjectRecents(account, [projects[0]])).get(projects[0]), openingTime + 199);
});

test('serializes concurrent updates to one scope with the browser lock', async t => {
  const requests = [];
  let available = Promise.withResolvers();
  const locks = {
    request(key, commit) {
      requests.push(key);
      const result = available.promise.then(commit);
      available = { promise: result };
      return result;
    },
  };
  const initial = available;
  const f = fixture(t, locks);
  const first = rememberProjectOpened(account, namedProject);
  f.advance();
  const second = rememberProjectOpened(account, 'other-manuscript');
  assert.equal(f.data.size, 0);
  initial.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.deepEqual(await readProjectRecents(account, [namedProject, 'other-manuscript']),
    new Map([[namedProject, openingTime], ['other-manuscript', openingTime + 1]]));
});

test('invalid records, blocked storage and absent browser APIs keep the catalog readable', async t => {
  const f = fixture(t);
  await rememberProjectOpened(account, namedProject);
  const [key, encoded] = [...f.data][0];
  const [[hash]] = JSON.parse(encoded);
  const invalidEntries = [null, {}, ['raw-id', openingTime], [hash, -1], [hash, '139'], [hash, 8_640_000_000_000_001]];
  f.storage.setItem(key, JSON.stringify(invalidEntries));
  assert.deepEqual(await readProjectRecents(account, [namedProject]), new Map());
  for (const malformed of ['{', 'null', '[]'.repeat(12_000)]) {
    f.storage.setItem(key, malformed);
    assert.deepEqual(await readProjectRecents(account, [namedProject]), new Map());
  }
  assert.equal(await rememberProjectOpened(account, namedProject), true);
  assert.equal((await readProjectRecents(account, ['unknown', namedProject])).get(namedProject), openingTime);
  assert.equal(await rememberProjectOpened(account, 'invalid project/id'), false);
  assert.equal(await rememberProjectOpened(undefined, namedProject), false);
  assert.deepEqual(await readProjectRecents('invalid-account', [namedProject]), new Map());

  const committed = f.data.get(key);
  f.storage.getItem = () => { throw new Error('Storage blocked'); };
  f.advance();
  assert.equal(await rememberProjectOpened(account, namedProject), false);
  assert.deepEqual(await readProjectRecents(account, [namedProject]), new Map());
  assert.equal(f.data.get(key), committed);
  f.storage.getItem = () => committed;
  f.storage.setItem = () => { throw new Error('Storage full'); };
  assert.equal(await rememberProjectOpened(account, namedProject), false);
  assert.equal((await readProjectRecents(account, [namedProject])).get(namedProject), openingTime);
  globalThis.localStorage = undefined;
  assert.equal(await rememberProjectOpened(account, namedProject), false);
  assert.deepEqual(await readProjectRecents(account, [namedProject]), new Map());
});
