import { gitHubRepositorySource } from './repositoryEvidence.js';
import { compareRepositoryQuote, maxRepositoryQuoteFileBytes } from './repositoryQuoteComparison.js';

const rawOrigin = 'https://raw.githubusercontent.com';
const deadlineMs = 10_000;
const lfsPointer = /^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\/v\d+[ \t]*(?:\r?\n|$)/u;

function rawQuoteSource(locator) {
  const { host, owner, repository, commit, path, fromLine, toLine } = locator ?? {};
  if (host !== 'github.com' || ![owner, repository, commit, path].every(value => typeof value === 'string') ||
      !Number.isSafeInteger(fromLine) || !Number.isSafeInteger(toLine)) return null;

  let encodedPath;
  let pin;
  try {
    encodedPath = path.split('/').map(segment => encodeURIComponent(segment)).join('/');
    const lines = fromLine === toLine ? '#L' + fromLine : '#L' + fromLine + '-L' + toLine;
    pin = gitHubRepositorySource('https://github.com/' + encodeURIComponent(owner) + '/' +
      encodeURIComponent(repository) + '/blob/' + encodeURIComponent(commit) + '/' + encodedPath + lines);
  } catch {
    return null;
  }
  if (!pin) return null;
  const url = rawOrigin + '/' + pin.owner + '/' + pin.repository + '/' + pin.commit + '/' + encodedPath;
  return { url, range: { fromLine: pin.fromLine, toLine: pin.toLine } };
}

async function readBounded(stream, signal) {
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const bytes = new Uint8Array(maxRepositoryQuoteFileBytes);
  let length = 0;
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return bytes.subarray(0, length);
      if (value.byteLength > bytes.length - length) return null;
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

// Call only from the reviewer's explicit check action. The result stays in that view.
export async function comparePublicRepositoryQuote(locator, quote, { signal, request = fetch } = {}) {
  const source = rawQuoteSource(locator);
  if (!source || typeof quote !== 'string' || !quote.trim()) return { status: 'unsupported' };
  const { url, range } = source;
  const deadline = AbortSignal.timeout(deadlineMs);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    operation.throwIfAborted();
    const response = await request(url, {
      method: 'GET', mode: 'cors', credentials: 'omit', referrer: '', referrerPolicy: 'no-referrer',
      redirect: 'error', cache: 'no-store', signal: operation,
    });
    const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (operation.aborted || response.status !== 200 || response.url !== url || response.redirected || !response.body ||
        (type !== 'text/plain' && type !== 'application/octet-stream')) {
      void response.body?.cancel().catch(() => {});
      operation.throwIfAborted();
      return { status: 'unavailable' };
    }
    if (Number(response.headers.get('content-length')) > maxRepositoryQuoteFileBytes) {
      void response.body.cancel().catch(() => {});
      return { status: 'size' };
    }
    const bytes = await readBounded(response.body, operation);
    if (!bytes) return { status: 'size' };
    if (lfsPointer.test(new TextDecoder().decode(bytes.subarray(0, 128)))) return { status: 'lfs' };
    const result = await compareRepositoryQuote(new Blob([bytes]), range, quote);
    operation.throwIfAborted();
    return result;
  } catch {
    if (signal?.aborted) return { status: 'aborted' };
    return { status: deadline.aborted ? 'timeout' : 'unavailable' };
  }
}
