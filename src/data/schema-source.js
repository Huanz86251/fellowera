import { isLosslessNumber, LosslessNumber } from 'lossless-json';
import { StructuredIssue } from './diagnostics.js';
import { walk } from './json.js';

const batchRecords = 128;
const batchUnits = 1_000_000;
const idleLimit = 12_000;

export async function streamSchemaSource(port, source, { total, check }) {
  const iterator = source[Symbol.asyncIterator]?.() ?? source[Symbol.iterator]();
  let request = Promise.withResolvers();
  port.onmessage = ({ data }) => request.resolve(data);
  port.onmessageerror = () => request.reject(new StructuredIssue('schema-source', 'Could not receive the next schema read request.'));

  async function waitForRequest() {
    const deadline = performance.now() + idleLimit;
    const timer = setInterval(() => {
      try {
        check();
        if (performance.now() >= deadline) throw new DOMException('Schema source closed.', 'AbortError');
      } catch (error) { request.reject(error); }
    }, 80);
    try { return await request.promise; }
    finally { clearInterval(timer); }
  }

  try {
    while (await waitForRequest() === 'next') {
      request = Promise.withResolvers();
      const rows = [];
      const numbers = [];
      let units = 0;
      let done = false;
      while (rows.length < batchRecords && units < batchUnits) {
        check();
        const next = await iterator.next();
        if (next.done) { done = true; break; }
        const row = next.value;
        if (row.state !== 'valid') { rows.push(row); continue; }
        const start = units;
        for (const { value, key } of walk(row.value, false)) {
          units += 8 + (typeof key === 'string' ? key.length : 0);
          if (typeof value === 'string') units += value.length;
          if (isLosslessNumber(value)) {
            units += value.value.length;
            numbers.push(value);
          }
        }
        rows.push({ ...row, units: units - start });
      }
      check();
      // Structured clone preserves shared references, but not the numeric prototype.
      // The side list identifies precisely the number objects in the cloned values.
      port.postMessage({ rows, numbers, total, done });
      if (done) return;
    }
  } finally {
    port.close();
    await iterator.return?.();
  }
}

export async function* readSchemaSource(port) {
  let response;
  let done = false;
  port.onmessage = ({ data }) => response.resolve(data);
  port.onmessageerror = () => response.reject(new StructuredIssue('schema-source', 'Could not receive the schema input.'));
  try {
    for (;;) {
      response = Promise.withResolvers();
      port.postMessage('next');
      const { numbers, ...batch } = await response.promise;
      for (const number of numbers) Object.setPrototypeOf(number, LosslessNumber.prototype);
      done = batch.done;
      yield batch;
      if (done) return;
    }
  } finally {
    if (!done) port.postMessage('stop');
    port.close();
  }
}
