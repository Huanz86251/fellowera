import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { docs, getPersistence, getYDoc, setPersistence, setupWSConnection } from '@y/websocket-server/utils';

const host = process.env.STRATA_LATEX_RELAY_HOST || '127.0.0.1';
const port = Number(process.env.STRATA_LATEX_RELAY_PORT || 4189);
const configuredOrigins = process.env.STRATA_LATEX_ORIGIN;
const allowedOrigins = configuredOrigins && new Set(configuredOrigins.split(',').map((origin) => origin.trim()));
const roomsLimit = 32;
const roomClientsLimit = 12;
const roomIdleTime = 60 * 60 * 1000;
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
  }, roomIdleTime);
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
const relay = new WebSocketServer({
  noServer: true, maxPayload: 128 * 1024 * 1024,
  verifyClient: persistence ? verifyStoredRoom : undefined,
});

server.on('upgrade', (request, socket, head) => {
  const room = /^\/([0-9a-f]{48})$/.exec(request.url)?.[1];
  if (!room || allowedOrigins && !allowedOrigins.has(request.headers.origin)) { socket.destroy(); return; }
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
