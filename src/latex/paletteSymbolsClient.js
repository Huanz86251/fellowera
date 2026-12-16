import { createWorkerClient } from '../data/client.js';
import { isPaletteSource } from './paletteSymbols.js';
import workerUrl from './palette-symbols.worker.js?worker&url';

export const paletteSymbolsWorkerUrl = workerUrl;
const prepared = new WeakMap();

export function cachedPaletteSymbols(files) {
  return prepared.get(files);
}

export async function scanPaletteSymbols(files, signal) {
  signal.throwIfAborted();
  const cached = cachedPaletteSymbols(files);
  if (cached) return cached;
  const sources = Object.fromEntries(Object.entries(files).filter(([path, source]) =>
    typeof source === 'string' && isPaletteSource(path)));
  if (!Object.keys(sources).length) {
    const symbols = { section: [], label: [] };
    prepared.set(files, symbols);
    return symbols;
  }

  const client = createWorkerClient(new Worker(paletteSymbolsWorkerUrl, { type: 'module' }));
  const close = () => client.close();
  let expired = false;
  const deadline = setTimeout(() => { expired = true; close(); }, 15_000);
  signal.addEventListener('abort', close, { once: true });
  try {
    const symbols = await client.call('index', sources);
    signal.throwIfAborted();
    prepared.set(files, symbols);
    return symbols;
  } catch (error) {
    if (expired) throw new DOMException('The source index took too long.', 'TimeoutError');
    throw error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', close);
    close();
  }
}
