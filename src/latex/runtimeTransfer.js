export function busyTexTransfer(detail = { value: 0 }) {
  return { ...detail, assetNames: [detail.name === 'BusyTeX' ? 'busytex.wasm.gz' : 'busytex.wasm'] };
}

export function observeRuntimeTransfer(response, onProgress) {
  if (!onProgress || !response.body) return response;
  const encoding = response.headers.get('Content-Encoding')?.trim().toLowerCase();
  const length = response.headers.get(!encoding || encoding === 'identity' ?
    'Content-Length' : 'X-Strata-Decoded-Length');
  const complete = response.status === 200 && !response.headers.has('Content-Range');
  const size = complete && /^\d+$/.test(length ?? '') ? Number(length) : 0;
  let max = Number.isSafeInteger(size) && size > 0 ? size : undefined;
  let value = 0;
  let previous = performance.now();
  onProgress({ value, max });
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      value += chunk.byteLength;
      if (value > max) max = undefined;
      const now = performance.now();
      if (value !== max && now - previous >= 100) {
        onProgress({ value, max });
        previous = now;
      }
      controller.enqueue(chunk);
    },
    flush() { onProgress({ value, max: value === max ? max : undefined }, true); },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
