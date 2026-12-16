import { limits } from './json.js';
import { jsonTextDecoder, jsonTextEncoding } from './json-text.js';

export async function readFormatterPreview(blob, encoding = 'auto') {
  const bytes = new Uint8Array(await blob.slice(0, limits.linePreviewBytes).arrayBuffer());
  const truncated = bytes.length < blob.size;
  const decoder = jsonTextDecoder(jsonTextEncoding(bytes, encoding));
  return { text: decoder.decode(bytes, { stream: truncated }), truncated };
}
