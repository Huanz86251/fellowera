import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { accountRoomFrameBytes } from '../src/latex/accountRoomLimits.js';

const host = process.env.STRATA_LATEX_RELAY_HOST || '127.0.0.1';
const port = Number(process.env.STRATA_LATEX_RELAY_PORT || 4189);
const origins = (process.env.STRATA_LATEX_ORIGIN ?? '').split(',').map(origin => origin.trim());
if (origins.some(origin => !URL.canParse(origin) || !['http:', 'https:'].includes(new URL(origin).protocol) ||
    new URL(origin).origin !== origin)) {
  throw new TypeError('Set STRATA_LATEX_ORIGIN to a comma-separated list of exact HTTP(S) origins.');
}
const allowedOrigins = new Set(origins);
const idleSeconds = Number(process.env.STRATA_LATEX_RELAY_IDLE_SECONDS ?? 3600);
if (!Number.isInteger(idleSeconds) || idleSeconds < 1 || idleSeconds > 3600) {
  throw new TypeError('Set STRATA_LATEX_RELAY_IDLE_SECONDS to a whole number from 1 to 3600.');
}
// Open persistent storage only after validating the relay configuration.
const { docs, getPersistence, getYDoc, setPersistence, setupWSConnection } = await import('@y/websocket-server/utils');
const roomsLimit = 32;
const roomClientsLimit = 12;
const idleRooms = new Map();
const persistence = getPersistence();
const roomRestores = new WeakMap();

if (persistence) {
  setPersistence({
    ...persistence,
    bindState(room, document) {
      roomRestores.set(document, { ready: persistence.bindState(room, document), waiting: 0 });
    },
  });
}

function expireIdleRoom(room) {
  const document = docs.get(room);
  if (!document || document.conns.size || idleRooms.has(room)) return;
  const timer = setTimeout(() => {
    if (docs.get(room) === document && !document.conns.size) {
      docs.delete(room);
      document.destroy();
    }
    idleRooms.delete(room);
  }, idleSeconds * 1000);
  timer.unref();
  idleRooms.set(room, timer);
}

async function verifyStoredRoom({ req }, accept) {
  const room = req.url.slice(1);
  // getYDoc starts LevelDB restoration. Complete it before the first state-vector exchange.
  const document = getYDoc(room);
  const restore = roomRestores.get(document);
  if (document.conns.size + restore.waiting >= roomClientsLimit) { accept(false, 503); return; }
  restore.waiting++;
  try { await restore.ready; }
  catch (error) {
    if (docs.get(room) === document) {
      docs.delete(room);
      document.destroy();
      console.error('FellowEra LaTeX relay could not restore a stored room.', error);
    }
    accept(false, 503);
    return;
  } finally { restore.waiting--; }
  const current = docs.get(room) === document;
  if (current) expireIdleRoom(room);
  accept(current, 503);
}

const server = createServer((request, response) => {
  const healthy = request.url === '/healthz' && ['GET', 'HEAD'].includes(request.method);
  response.writeHead(healthy ? 200 : 404, { 'Content-Type': 'text/plain' });
  response.end(healthy ? 'OK' : 'FellowEra LaTeX collaboration uses a room WebSocket.');
});
server.maxConnections = 512;
const relay = new WebSocketServer({
  noServer: true, maxPayload: accountRoomFrameBytes,
  verifyClient: persistence ? verifyStoredRoom : undefined,
});

server.on('upgrade', (request, socket, head) => {
  const room = /^\/([0-9a-f]{48})$/.exec(request.url)?.[1];
  if (!room || !allowedOrigins.has(request.headers.origin)) { socket.destroy(); return; }
  const document = docs.get(room);
  if (!document && docs.size >= roomsLimit || (document?.conns.size || 0) >= roomClientsLimit) {
    socket.destroy();
    return;
  }
  relay.handleUpgrade(request, socket, head, (client) => {
    clearTimeout(idleRooms.get(room));
    idleRooms.delete(room);
    setupWSConnection(client, request, { docName: room });
    client.once('close', () => expireIdleRoom(room));
  });
});
server.listen(port, host, () => process.stdout.write('FellowEra LaTeX relay on ' + host + ':' + server.address().port + '\n'));
