// One in-memory transfer per operation. Only public asset basenames are
// supplied by the caller. Never infer a label from an arbitrary response URL.
export function createTransfer(files, onProgress) {
  const entries = new Map(files.map(({ name, bytes }) => [name, {
    name, bytes: bytes > 0 ? bytes : null, loaded: 0, finished: false,
  }]));
  let completed = 0;
  let done = 0;
  let last = -Infinity;
  let current;

  function report(item, force = false) {
    if (!onProgress) return;
    const now = performance.now();
    if (!force && now - last < 160) return;
    last = now;
    current = item;
    let total = 0;
    for (const part of entries.values()) {
      if (part.bytes === null) { total = null; break; }
      total += part.bytes;
    }
    onProgress({ phase: 'download', file: item.name, cached: item.cached,
      done, total, completed, count: entries.size });
  }

  function start(name, cached = false) {
    const item = entries.get(name);
    item.cached = cached;
    item.active = true;
    report(item, !current || current.finished);
  }

  function stream(name, response, cached = false) {
    const item = entries.get(name);
    // A dictionary integrity check can request a fresh copy of one part.
    // Discard the rejected bytes without resetting the other downloads.
    if (item.loaded && !item.finished) {
      done -= item.loaded;
      item.loaded = 0;
      item.bytes = files.find(file => file.name === name)?.bytes || null;
    }
    // A Fetch response has already had HTTP content codings removed. Its
    // Content-Length is then for different bytes than the ones we can count.
    const length = Number(response.headers?.get('content-length'));
    if (!response.headers?.get('content-encoding') && Number.isSafeInteger(length) && length > 0) {
      item.bytes = length;
    }
    start(name, cached);
    if (!response.body || !onProgress) return response.body;
    return response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        item.loaded += chunk.byteLength;
        done += chunk.byteLength;
        if (item.bytes !== null && item.loaded > item.bytes) item.bytes = null;
        report(item, done === chunk.byteLength);
        controller.enqueue(chunk);
      },
    }));
  }

  function finish(name) {
    const item = entries.get(name);
    if (item.finished) return;
    item.finished = true;
    item.bytes = item.loaded;
    completed++;
    // If the displayed part finished, keep the next pending request visible
    // even when its server has not sent the first byte yet.
    const active = [...entries.values()].find(part => part.active && !part.finished);
    report(active ?? item, current === item || completed === entries.size);
  }

  return { start, stream, finish };
}
