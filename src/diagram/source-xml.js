import { SaxesParser } from 'saxes';

export function sourceIssue(code, line, details) {
  return Object.assign(new Error(code), { sourceIssue: { code, ...(line && { line }), ...details } });
}

export function decodeSourceBase64(value) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

export function readSourceXml(source, { limit, headerOnly = false, orderedText = false } = {}) {
  if (source.length > limit) throw sourceIssue('size');
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  const stop = {};
  let root;
  let count = 0;
  parser.on('doctype', () => { if (!headerOnly) throw sourceIssue('dtd', parser.line); });
  parser.on('error', () => { throw sourceIssue('xml', parser.line); });
  parser.on('opentag', (tag) => {
    if (++count > 50_000 || stack.length >= 64) throw sourceIssue('complex', parser.line);
    const attrs = Object.create(null);
    for (const { local, value } of Object.values(tag.attributes)) attrs[local.toLowerCase()] = value;
    const entry = { name: tag.local, namespace: tag.uri, attrs, children: [], body: '', line: parser.line,
      ...(orderedText && { content: [] }) };
    const xmlSpace = tag.attributes['xml:space']?.value;
    if (orderedText && (xmlSpace === 'preserve' || xmlSpace === 'default')) entry.xmlSpace = xmlSpace;
    const parent = stack.at(-1);
    if (parent) {
      parent.children.push(entry);
      parent.content?.push(entry);
    } else root = entry;
    if (headerOnly) throw stop;
    stack.push(entry);
  });
  const text = (value) => {
    const parent = stack.at(-1);
    if (!parent) return;
    parent.body += value;
    parent.content?.push(value);
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => stack.pop());
  try { parser.write(source).close(); }
  catch (error) { if (error !== stop) throw error; }
  return root;
}

export function decodeSourceXml(bytes) {
  const [one, two] = bytes;
  const start = new TextDecoder().decode(bytes.subarray(0, 160));
  const declaration = start.match(/^<\?xml[^>]*\bencoding\s*=\s*['"]([^'"]+)['"]/i)?.[1];
  const encoding = one === 0xff && two === 0xfe || one === 0x3c && two === 0 ? 'utf-16le' :
    one === 0xfe && two === 0xff || one === 0 && two === 0x3c ? 'utf-16be' : declaration ?? 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

export async function inflateSource(blob, format, limit, signal) {
  signal?.throwIfAborted();
  const reader = blob.stream().pipeThrough(new DecompressionStream(format)).getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    signal?.throwIfAborted();
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  } finally {
    signal?.removeEventListener('abort', stop);
    reader.releaseLock();
  }
}
