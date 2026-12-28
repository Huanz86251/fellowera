// Match the account server's empty awareness frame. A cold TeX startup or
// a long review can otherwise outlast y-websocket's 30 s inactivity timer.
export function keepRoomAlive(page, room) {
  const heartbeat = setInterval(() => room.send(Buffer.from([1, 1, 0])), 15_000);
  heartbeat.unref();
  const stop = () => clearInterval(heartbeat);
  room.onClose(() => {
    stop();
    page.off('close', stop);
    void room.close();
  });
  page.once('close', stop);
}
