import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { maxLiveSourceSyntaxUnits } from '../../src/latex/liveSourceSyntax.js';
import { createSourceLiveSyntaxScheduler } from '../../src/latex/sourceLiveSyntax.js';

const empty = { status: 'complete', issues: [] };
const completion = ({ from = 0, to = 1 } = {}) => ({ status: 'complete', issues: [{ kind: 'unclosed-brace', from, to }] });
const project = source => EditorState.create({ doc: source }).doc;

function fixture(t, document) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const options = { document, ready: true };
  const clients = [];
  const reports = [];
  const checker = createSourceLiveSyntaxScheduler({
    readDocument: () => options.ready ? options.document : null,
    createClient() {
      const client = { requests: [], closed: 0,
        call(action, payload) {
          const control = Promise.withResolvers();
          client.requests.push({ action, payload, ...control });
          return control.promise;
        },
        close() { client.closed++; },
      };
      clients.push(client);
      return client;
    },
    publish: report => reports.push(report),
  });
  t.after(() => checker.close());
  return { options, clients, reports, checker, tick: delay => t.mock.timers.tick(delay) };
}

test('waits for a typing pause, then cancels an unsettled scan and publishes through the latest exact CodeMirror offsets', async t => {
  const f = fixture(t, project('{'));
  f.checker.schedule();
  f.tick(349);
  assert.equal(f.clients.length, 0);
  f.tick(1);
  const earlier = f.clients[0];
  assert.equal(earlier.requests[0].payload, '{');
  assert.equal(earlier.requests[0].action, 'scan');

  f.options.document = project('First line 😀\r\n😀{');
  f.checker.schedule();
  assert.equal(earlier.closed, 1);
  earlier.requests[0].resolve(completion());
  await Promise.resolve();
  assert.deepEqual(f.reports, []);
  f.tick(349);
  assert.equal(f.clients.length, 1);
  f.tick(1);
  const recent = f.clients[1];
  const scan = recent.requests[0];
  assert.equal(scan.payload, 'First line 😀\n😀{');
  const from = scan.payload.indexOf('{');
  scan.resolve(completion({ from, to: from + 1 }));
  await Promise.resolve();
  assert.equal(f.reports[0].isCurrent(), true);
  assert.deepEqual(f.reports[0].issues, [{ kind: 'unclosed-brace', from, to: from + 1, line: 2, column: 3 }]);

  f.options.document = project('Balanced {}');
  f.checker.schedule();
  assert.equal(f.reports[0].isCurrent(), false);
  assert.equal(f.reports[1], null);
  f.tick(350);
  assert.equal(f.clients.length, 2);
  assert.equal(recent.requests.length, 2);
  recent.requests[1].resolve(empty);
  await Promise.resolve();
  assert.equal(f.reports[2].status, 'complete');
  assert.deepEqual(f.reports[2].issues, []);
});

test('retires a report and any pending job across composition, rescheduling the same Text only when current', async t => {
  const f = fixture(t, project('{'));
  f.checker.schedule();
  f.tick(350);
  const worker = f.clients[0];
  worker.requests[0].resolve(completion());
  await Promise.resolve();
  const first = f.reports[0];
  assert.equal(first.isCurrent(), true);

  f.options.ready = false;
  f.checker.invalidate();
  f.checker.schedule();
  f.tick(1000);
  assert.equal(first.isCurrent(), false);
  assert.equal(f.reports[1], null);
  assert.equal(worker.requests.length, 1);

  f.options.ready = true;
  f.checker.schedule();
  f.tick(350);
  assert.equal(worker.requests.length, 2);
  worker.requests[1].resolve(completion());
  await Promise.resolve();
  assert.equal(first.isCurrent(), false);
  assert.equal(f.reports[2].isCurrent(), true);
  f.checker.schedule();
  f.tick(350);
  f.checker.close();
  assert.equal(worker.closed, 1);
  worker.requests[2].resolve(completion());
  await Promise.resolve();
  f.tick(350);
  assert.equal(f.reports.at(-1), null);
  assert.equal(f.reports.filter(Boolean).length, 2);
});

test('reports oversized files without copying source and worker failures without stale findings', async t => {
  const f = fixture(t, { length: maxLiveSourceSyntaxUnits + 1, toString() { assert.fail('oversized source was serialized'); } });
  f.checker.schedule();
  f.tick(350);
  assert.deepEqual(f.reports[0].issues, []);
  assert.equal(f.reports[0].status, 'too-large');
  assert.equal(f.clients.length, 0);

  f.options.document = project('{');
  f.checker.schedule();
  f.tick(350);
  const failed = f.clients[0];
  failed.requests[0].reject(new Error('Synthetic local worker failure'));
  await Promise.resolve();
  assert.equal(failed.closed, 1);
  assert.equal(f.reports.at(-1).status, 'limited');
  assert.deepEqual(f.reports.at(-1).issues, []);
  f.checker.schedule();
  f.tick(350);
  f.clients[1].requests[0].resolve(completion({ from: 0, to: 2 }));
  await Promise.resolve();
  assert.equal(f.reports.at(-1).status, 'limited');
  assert.deepEqual(f.reports.at(-1).issues, []);
});

test('checks a newly opened source locally if connectivity drops during debounce, then resumes using the worker', async t => {
  const network = { onLine: true };
  t.mock.getter(globalThis, 'navigator', () => network);
  const f = fixture(t, project('Line one\nalpha {'));
  f.checker.schedule();
  f.tick(349);
  network.onLine = false;
  f.tick(1);
  assert.equal(f.clients.length, 0);
  const report = f.reports.at(-1);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.issues, [{ kind: 'unclosed-brace', from: 15, to: 16, line: 2, column: 7 }]);

  network.onLine = true;
  f.options.document = project('Line one\nalpha {}');
  f.checker.schedule();
  assert.equal(report.isCurrent(), false);
  f.tick(350);
  const worker = f.clients[0];
  worker.requests[0].resolve(empty);
  await Promise.resolve();
  assert.deepEqual(f.reports.at(-1).issues, []);

  network.onLine = false;
  f.options.document = project('More text');
  f.checker.schedule();
  f.tick(350);
  assert.equal(worker.requests[1].payload, 'More text');
  assert.equal(f.clients.length, 1);
});

test('keeps the worker path when the offline editor has a service worker controller', t => {
  t.mock.getter(globalThis, 'navigator', () => ({ onLine: false, serviceWorker: { controller: {} } }));
  const f = fixture(t, project('Offline'));
  f.checker.schedule();
  f.tick(350);
  assert.equal(f.clients[0].requests[0].payload, 'Offline');
});
