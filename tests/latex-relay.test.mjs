import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { LeveldbPersistence } from 'y-leveldb';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

const room = 'a'.repeat(48);
const saved = {
  source: 'Saved manuscript with a revised measurement of 11.65%.\n',
  comment: 'Check the measurement before delivery.',
};

const origin = 'https://relay.test';
class RelaySocket extends WebSocket {
  constructor(url, protocols) { super(url, protocols, { origin }); }
}

test('the development relay requires an explicit browser origin before opening storage', () => {
  for (const value of ['', '*', 'https://relay.test/some/path', origin + ',null']) {
    const result = spawnSync(process.execPath, ['scripts/latex-relay.mjs'], {
      cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 5000,
      env: { ...process.env, STRATA_LATEX_ORIGIN: value, STRATA_LATEX_RELAY_PORT: '0' },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Set STRATA_LATEX_ORIGIN/u);
  }
});

async function openStoredRelay(t) {
  const folder = await mkdtemp(join(tmpdir(), 'strata-relay-'));
  let relay;
  t.after(async () => {
    if (relay && relay.exitCode === null && relay.signalCode === null) {
      const exit = once(relay, 'exit');
      relay.kill();
      await exit;
    }
    await rm(folder, { recursive: true, force: true });
  });
  const source = new Y.Doc();
  source.getText('main.tex').insert(0, saved.source);
  source.getMap('comments').set('review', saved.comment);
  const persisted = new LeveldbPersistence(folder);
  try {
    assert.equal(await persisted.storeUpdate(room, Y.encodeStateAsUpdate(source)), 0);
  } finally {
    source.destroy();
    await persisted.destroy();
  }
  // Control the disk read independently of LevelDB and loopback scheduling.
  relay = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { once } from 'node:events';
    import { getPersistence } from '@y/websocket-server/utils';
    const storage = getPersistence().provider;
    const read = storage.getYDoc.bind(storage);
    storage.getYDoc = async (room) => {
      const release = once(process, 'message');
      process.send(room);
      const [result] = await release;
      if (result === 'interrupt') throw new Error('Test disk read interruption');
      return read(room);
    };
    await import('./scripts/latex-relay.mjs');
  `], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, YPERSISTENCE: folder, STRATA_LATEX_RELAY_HOST: '127.0.0.1', STRATA_LATEX_RELAY_PORT: '0', STRATA_LATEX_ORIGIN: origin },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  let diagnostics = '';
  relay.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics += chunk; });
  const output = createInterface({ input: relay.stdout, signal: t.signal });
  for await (const line of output) {
    const port = /^FellowEra LaTeX relay on 127\.0\.0\.1:(\d+)$/.exec(line)?.[1];
    if (port) return {
      endpoint: 'ws://127.0.0.1:' + port,
      async waitForRead() {
        const [requested] = await once(relay, 'message', { signal: t.signal });
        assert.equal(requested, room);
      },
      finishRead: (result) => relay.send(result),
    };
  }
  assert.fail('Relay should report its listening port.\n' + diagnostics);
}

function firstRoomSync(t, endpoint) {
  const received = new Y.Doc();
  const client = new WebsocketProvider(endpoint, room, received, {
    WebSocketPolyfill: RelaySocket, disableBc: true, connect: false,
  });
  t.after(() => {
    client.destroy();
    received.destroy();
  });
  return new Promise((resolve) => {
    client.on('sync', (synced) => {
      if (synced) resolve({ source: received.getText('main.tex').toString(), comment: received.getMap('comments').get('review') });
    });
    client.connect();
  });
}

test('the first sync includes the saved room after a cold relay start', { timeout: 10_000 }, async (t) => {
  const relay = await openStoredRelay(t);
  const reading = relay.waitForRead();
  const firstSync = firstRoomSync(t, relay.endpoint);
  await reading;
  const syncedWhileReading = await Promise.race([firstSync.then(() => true), delay(150, false)]);
  relay.finishRead('restore');
  assert.equal(syncedWhileReading, false, 'Initial sync should wait for the saved room');
  assert.deepEqual(await firstSync, saved);
});

test('retries the same saved room after a relay storage read fails', { timeout: 10_000 }, async (t) => {
  const relay = await openStoredRelay(t);
  const reading = relay.waitForRead();
  const socket = new RelaySocket(relay.endpoint + '/' + room);
  const failed = once(socket, 'error', { signal: t.signal });
  t.after(() => socket.terminate());
  await reading;
  relay.finishRead('interrupt');
  const [failure] = await failed;
  assert.match(failure.message, /Unexpected server response: 503/u);

  const retry = relay.waitForRead();
  const restored = firstRoomSync(t, relay.endpoint);
  await retry;
  relay.finishRead('restore');
  assert.deepEqual(await restored, saved);
});

test('only idle rooms release their slots when the relay reaches capacity', { timeout: 10_000 }, async (t) => {
  const env = {
    ...process.env, STRATA_LATEX_RELAY_HOST: '127.0.0.1', STRATA_LATEX_RELAY_PORT: '0',
    STRATA_LATEX_ORIGIN: origin, STRATA_LATEX_RELAY_IDLE_SECONDS: '1',
  };
  delete env.YPERSISTENCE;
  const relay = spawn(process.execPath, ['scripts/latex-relay.mjs'], {
    cwd: new URL('../', import.meta.url), env, windowsHide: true,
  });
  const clients = new Set();
  t.after(async () => {
    for (const socket of clients) socket.terminate();
    if (relay.exitCode === null && relay.signalCode === null) {
      const exit = once(relay, 'exit');
      relay.kill();
      await exit;
    }
  });
  const output = createInterface({ input: relay.stdout, signal: t.signal });
  const [ready] = await once(output, 'line', { signal: t.signal });
  const port = /127\.0\.0\.1:(\d+)/u.exec(ready)?.[1];
  assert.ok(port);
  async function joinRoom(index) {
    const client = new RelaySocket('ws://127.0.0.1:' + port + '/' + index.toString(16).padStart(48, '0'));
    clients.add(client);
    await once(client, 'open', { signal: t.signal });
    return client;
  }
  const rooms = await Promise.all(Array.from({ length: 32 }, (_, i) => joinRoom(i)));
  await assert.rejects(joinRoom(32), { code: 'ECONNRESET' });
  const duplicate = await joinRoom(0);
  rooms[0].close();
  rooms[1].close();
  await once(rooms[1], 'close');
  await t.waitFor(() => joinRoom(32), { timeout: 5000, interval: 100 });
  assert.equal(duplicate.readyState, WebSocket.OPEN);
  await assert.rejects(joinRoom(33), { code: 'ECONNRESET' });
});
