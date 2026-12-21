import { fitSuggestedFilename } from '../shared/io.js';
import { StructuredIssue } from './diagnostics.js';
import { byteLength, formatJsonlRecord, limits, parseJson } from './json.js';
import { jsonTextDecoder, jsonTextEncoding } from './json-text.js';
import { readChunkBytes, yieldToWorker } from './lines.js';

const fileLimit = 512 * 1024 * 1024;
const itemSourceLimit = limits.arrayItemSourceBytes;
const writeChunkChars = 256 * 1024;
const whitespace = (character) => character === ' ' || character === '\n' || character === '\r' || character === '\t';

export async function convertJsonArrayToLines(file, onProgress = () => {}, { encoding = 'auto', signal } = {}) {
  if (file.size > fileLimit) throw new StructuredIssue('json-array-size', 'Open an array of up to 512 MiB to convert it to records.');
  let decoder;
  let encodingName;
  let opened = false;
  let closed = false;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let records = 0;
  let itemChars = 0;
  let itemBytes;
  let item = [];
  let output = [];
  let outputChars = 0;
  let outputBytes = 0;
  const chunks = [];
  const syntax = () => new StructuredIssue('json-array-syntax', 'The array contains invalid JSON.', { record: records + 1 });
  const sourceSize = () => new StructuredIssue('json-array-item-size', 'An array item exceeds 16 MiB of UTF-8 source text.',
    { record: records + 1, limit: itemSourceLimit });

  function append(text) {
    if (!text) return;
    itemChars += text.length;
    if (itemChars > itemSourceLimit) throw sourceSize();
    item.push(text);
    // Most records fit even at the UTF-8 upper bound. Measure exact bytes near the limit.
    if (itemBytes !== undefined) itemBytes += byteLength(text);
    else if (itemChars * 3 > itemSourceLimit) itemBytes = item.reduce((sum, part) => sum + byteLength(part), 0);
    if (itemBytes !== undefined && itemBytes > itemSourceLimit) throw sourceSize();
  }
  function flush() {
    if (!output.length) return;
    const chunk = new Blob(output);
    outputBytes += chunk.size;
    if (outputBytes > fileLimit) throw new StructuredIssue('json-array-size', 'The converted records exceed 512 MiB.');
    chunks.push(chunk);
    output = [];
    outputChars = 0;
  }
  function finishRecord(separator) {
    const source = item.join('');
    let first = 0;
    while (whitespace(source[first])) first++;
    const text = source.slice(first);
    if (!text) {
      if (separator === ']' && !records) return;
      throw syntax();
    }
    if (text.startsWith('\uFEFF')) throw syntax();
    if (records >= limits.lineCount) throw new StructuredIssue('record-index-limit', 'This array exceeds the 20 million record limit.');
    let value;
    try { value = parseJson(text); }
    catch (error) {
      if (error.issue === 'json-depth') throw error;
      throw syntax();
    }
    const line = formatJsonlRecord(value, records + 1);
    output.push(line);
    outputChars += line.length;
    if (outputChars >= writeChunkChars) flush();
    records++;
    item = [];
    itemChars = 0;
    itemBytes = undefined;
  }

  onProgress({ phase: 'json-array-convert', read: 0, total: file.size, count: 0 });
  for (let offset = 0; offset < file.size; offset += readChunkBytes) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(await file.slice(offset, offset + readChunkBytes).arrayBuffer());
    signal?.throwIfAborted();
    encodingName ??= jsonTextEncoding(bytes, encoding);
    let text;
    try {
      decoder ??= jsonTextDecoder(encodingName);
      text = decoder.decode(bytes, { stream: offset + bytes.length < file.size });
    } catch { throw new StructuredIssue('json-intake-encoding', 'This file cannot be read with the selected text encoding.', { encoding: encodingName }); }
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (!opened) {
        if (whitespace(character)) continue;
        if (character !== '[') throw syntax();
        opened = true;
        start = index + 1;
      } else if (closed) {
        if (!whitespace(character)) throw syntax();
      } else if (quoted) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') quoted = false;
      } else if (depth === 0 && (character === ',' || character === ']')) {
        append(text.slice(start, index));
        finishRecord(character);
        closed = character === ']';
        start = index + 1;
      } else if (character === '"') quoted = true;
      else if (character === '{' || character === '[') depth++;
      else if (character === '}' || character === ']') depth--;
    }
    if (opened && !closed) append(text.slice(start));
    onProgress({ phase: 'json-array-convert', read: offset + bytes.length, total: file.size, count: records });
    await yieldToWorker();
  }
  signal?.throwIfAborted();
  if (!closed) throw syntax();
  flush();
  const name = fitSuggestedFilename(file.name.replace(/\.json$/iu, ''), '.jsonl');
  return { file: new File(chunks, name, { type: 'application/x-ndjson' }), records };
}
