import { maxGraphmlBytes } from './graphml-format.js';
import { planGraphmlDrawing } from './graphml-drawing.js';
import { decodeSourceXml, inflateSource } from './source-xml.js';

function issue(code) {
  return { issue: { code } };
}

export async function readGraphmlFile(file, available, signal) {
  signal?.throwIfAborted();
  if (file.size > maxGraphmlBytes) return issue('size');
  const prefix = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const archive = prefix[0] === 0x1f && prefix[1] === 0x8b;
  if (!archive && /\.graphmlz$/i.test(file.name)) return issue('archive');
  let bytes;
  try {
    bytes = archive ? await inflateSource(file, 'gzip', maxGraphmlBytes, signal) : new Uint8Array(await file.arrayBuffer());
  } catch {
    signal?.throwIfAborted();
    return issue(archive ? 'archive' : 'read');
  }
  signal?.throwIfAborted();
  if (!bytes) return issue('size');
  let source;
  try { source = decodeSourceXml(bytes); }
  catch { return issue('encoding'); }
  return planGraphmlDrawing(source, available);
}
