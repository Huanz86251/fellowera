import { bibliographySources } from './bibliographyControl.js';
import { sha256 } from './reviewExchange.js';

const encoder = new TextEncoder();
const outputLimit = 512 * 1024;

export async function biberDraftKey({ base, control, main, files }) {
  const { sources } = bibliographySources(control, main, files);
  if (!sources.size || !control.isWellFormed()) return null;
  const inputs = [];
  for (const [path, data] of sources) {
    // Emscripten's string encoding differs from TextEncoder for lone surrogates.
    if (typeof data === 'string' && !data.isWellFormed()) return null;
    inputs.push([path, await sha256(typeof data === 'string' ? encoder.encode(data) : data)]);
  }
  return sha256(encoder.encode(JSON.stringify([base, main, await sha256(encoder.encode(control)), inputs])));
}

export async function biberOutputHash(output) {
  if (typeof output?.bibliography !== 'string' || !output.bibliography.length || typeof output.log !== 'string' ||
      output.bibliography.length + output.log.length > outputLimit) return null;
  const bibliography = encoder.encode(output.bibliography);
  if (bibliography.length + encoder.encode(output.log).length > outputLimit) return null;
  return sha256(bibliography);
}
