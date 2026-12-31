import { byteLength, canonicalPath, formatJson, jsonSyntaxLocation, limits, moveBranch, mutation, parseDraftJson, parseJson } from './json.js';
import { boundedDiagnostic, StructuredIssue } from './diagnostics.js';
import { detectJsonEditLayout, formatCopyCharacters, formatEditedJson, formatJsonLine } from './edit-layout.js';

export const readChunkBytes = 4 * 1024 * 1024;
export const yieldToWorker = () => new Promise((resolve) => setTimeout(resolve, 0));
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const utf8Bom = [239, 187, 191];
const hasUtf8Bom = (bytes) => utf8Bom.every((byte, index) => bytes[index] === byte);
const largestBlock = 65536;
const bitsPerWord = 32;
const detectionSampleBytes = 64 * 1024;
const detectionRecordLimit = 12;

function checkEditedLineSize(bytes) {
  if (bytes > limits.lineBytes) throw new StructuredIssue('record-edit-size', 'The edited line exceeds the 8 MiB limit.');
}

function checkEditedTextSize(text, extraBytes) {
  if (text.length * 3 + extraBytes > limits.lineBytes) checkEditedLineSize(byteLength(text) + extraBytes);
}

export class NumberPages {
  #pages = [];
  #type;
  length = 0;
  constructor(type = Uint32Array) { this.#type = type; }
  push(value) {
    const index = this.length++;
    const slot = index % largestBlock;
    if (!slot) this.#pages.push(new this.#type(largestBlock));
    this.#pages[Math.floor(index / largestBlock)][slot] = value;
  }
  get(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.length) return undefined;
    return this.#pages[Math.floor(index / largestBlock)][index % largestBlock];
  }
  slice(start, end) {
    const values = [];
    for (let i = start; i < Math.min(this.length, end); i++) values.push(this.get(i));
    return values;
  }
  indexOf(value) {
    let first = 0;
    let last = this.length - 1;
    while (first <= last) {
      const middle = Math.floor((first + last) / 2);
      const current = this.get(middle);
      if (current === value) return middle;
      if (current < value) first = middle + 1;
      else last = middle - 1;
    }
    return -1;
  }
}

export async function indexLines(file, progress = () => {}, check = () => {}, recognizePaste = false) {
  const starts = new NumberPages(file.size <= 0xFFFFFFFF ? Uint32Array : Float64Array);
  const alternateEndings = [];
  let bom = false;
  let ending = '\n';
  let newlineSeen = false;
  let lastByte;
  let validRecords = 0;
  let partialLine;
  // A UTF-8 record can span byte chunks, even in the middle of a character.
  function inspectPart(part, complete) {
    let bytes = part;
    if ((partialLine?.length ?? 0) + part.length > limits.lineBytes) return false;
    if (partialLine) {
      bytes = new Uint8Array(partialLine.length + part.length);
      bytes.set(partialLine);
      bytes.set(part, partialLine.length);
    }
    partialLine = complete ? undefined : bytes;
    if (!complete) return true;
    const { state } = inspectBytes(bytes, starts.length - 1);
    if (state === 'valid') validRecords++;
    return state === 'valid' || state === 'blank';
  }
  for (let offset = 0; offset < file.size; offset += readChunkBytes) {
    check();
    const bytes = new Uint8Array(await file.slice(offset, offset + readChunkBytes).arrayBuffer());
    let lineStart = 0;
    if (offset === 0) {
      bom = hasUtf8Bom(bytes);
      if (!bom || file.size > utf8Bom.length) starts.push(0);
    }
    for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) {
      const lineEnding = (i ? bytes[i - 1] : lastByte) === 13 ? '\r\n' : '\n';
      if (!newlineSeen) {
        ending = lineEnding;
        newlineSeen = true;
      } else if (lineEnding !== ending) {
        // Allocate a bit page only for rows with a different source terminator.
        const id = starts.length - 1;
        const slot = id % largestBlock;
        const page = alternateEndings[Math.floor(id / largestBlock)] ??= new Uint32Array(largestBlock / bitsPerWord);
        page[Math.floor(slot / bitsPerWord)] |= 1 << (slot % bitsPerWord);
      }
      if (recognizePaste) {
        if (!inspectPart(bytes.subarray(lineStart, i + 1), true)) return null;
        lineStart = i + 1;
      }
      if (offset + i + 1 < file.size) starts.push(offset + i + 1);
      if (starts.length > limits.lineCount) {
        if (recognizePaste) return null;
        throw new StructuredIssue('record-index-limit', 'This file exceeds the 20 million line index limit.');
      }
    }
    if (recognizePaste && lineStart < bytes.length &&
      !inspectPart(bytes.subarray(lineStart), offset + bytes.length === file.size)) return null;
    lastByte = bytes.at(-1);
    progress({ read: offset + bytes.length, total: file.size, count: starts.length });
  }
  check();
  return { starts, bom, ending, alternateEndings, finalNewline: lastByte === 10, ...(recognizePaste && { validRecords }) };
}

function inspectBytes(bytes, line, allowPreview = false) {
  let end = bytes.length;
  if (bytes[end - 1] === 10) end--;
  if (bytes[end - 1] === 13) end--;
  const start = line === 0 && hasUtf8Bom(bytes) ? utf8Bom.length : 0;
  let text;
  try { text = decoder.decode(bytes.subarray(start, end)); }
  catch {
    return { state: 'invalid', issue: 'record-encoding', message: 'Invalid UTF-8 bytes.', text: '',
      ...(allowPreview && linePreview(bytes, start, end)) };
  }
  if (/^[\t ]*$/.test(text)) return { state: 'blank', issue: 'record-blank', message: 'Empty or whitespace-only line.', text,
    ...(allowPreview && linePreview(bytes, start, end, text)) };
  if (text.startsWith('\uFEFF')) return { state: 'invalid', issue: 'record-bom', message: 'A UTF-8 BOM is only allowed at the start of the file.',
    ...(allowPreview && linePreview(bytes, start, end, text)) };
  try {
    return { state: 'valid', value: parseJson(text), text: allowPreview ? text : undefined };
  } catch (error) {
    if (error.issue === 'json-depth') return { state: 'oversize', issue: error.issue, message: error.message,
      ...(allowPreview && linePreview(bytes, start, end, text)) };
    const syntax = allowPreview && jsonSyntaxLocation(text, error);
    if (syntax) {
      syntax.line = line + 1;
      if (syntax.kind === 'end') syntax.kind = 'line-end';
      if (syntax.kind === 'quoted-key') {
        const key = /^([\p{L}\p{N}_$.-]+)\s*:/u.exec(text.slice(syntax.offset, syntax.offset + 72));
        if (key) syntax.key = key[1];
      }
    }
    return { state: 'invalid', issue: 'record-syntax', message: boundedDiagnostic(error.message),
      ...(syntax && { syntax }), ...(allowPreview && linePreview(bytes, start, end, text)) };
  }
}

function decodePreview(bytes, truncated) {
  // Leave a partial UTF-8 character out of a bounded preview. A fresh
  // decoder prevents those trailing bytes from carrying into another row.
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: truncated });
}

function linePreview(bytes, start, end, decoded) {
  const truncated = end - start > limits.linePreviewBytes;
  if (!truncated && decoded !== undefined) return { text: decoded };
  const excerpt = decodePreview(bytes.subarray(start, Math.min(end, start + limits.linePreviewBytes)), truncated);
  return { text: decoded ?? excerpt, excerpt, truncated };
}

export async function detectJsonLines(file, check = () => {}) {
  check();
  const sample = new Uint8Array(await file.slice(0, detectionSampleBytes).arrayBuffer());
  check();
  let start = 0;
  let row = 0;
  let nonblank = 0;
  for (let end = sample.indexOf(10); end !== -1; end = sample.indexOf(10, start)) {
    const { state } = inspectBytes(sample.subarray(start, end + 1), row++);
    if (state === 'valid') return true;
    if (state !== 'blank' && ++nonblank === detectionRecordLimit) return false;
    start = end + 1;
  }
  if (start === sample.length) return false;
  if (sample.length === file.size) return inspectBytes(sample.subarray(start), row).state === 'valid';

  // The last sampled record may continue past the prefix. Check it only through LF or true EOF.
  const bytes = new Uint8Array(await file.slice(start, start + limits.lineBytes).arrayBuffer());
  check();
  const ending = bytes.indexOf(10);
  if (ending === -1 && start + bytes.length < file.size) return false;
  return inspectBytes(ending === -1 ? bytes : bytes.subarray(0, ending + 1), row).state === 'valid';
}

export class LinesDocument {
  #file;
  #index;
  #changes = new Map();
  #removed = 0;
  #sortedRemovals = null;
  #added = 0;
  constructor(file, index) {
    this.#file = file;
    this.#index = index;
  }
  get count() { return this.slots - this.#removed; }
  get slots() { return this.#index.starts.length + this.#added; }
  get physicalCount() { return this.#index.starts.length; }
  isVisible(id) { return Number.isInteger(id) && id >= 0 && id < this.slots && this.#changes.get(id) !== null; }
  rowAt(position) {
    if (!this.#removed) return position;
    this.#sortedRemovals ??= [...this.#changes].filter(([, value]) => value === null).map(([id]) => id).sort((a, b) => a - b);
    let lo = 0;
    let hi = this.#sortedRemovals.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.#sortedRemovals[mid] - mid <= position) lo = mid + 1;
      else hi = mid;
    }
    return position + lo;
  }
  range(id) {
    if (id < 0 || id >= this.physicalCount) return undefined;
    return { start: this.#index.starts.get(id), end: this.#index.starts.get(id + 1) ?? this.#file.size };
  }
  originalRecordSize(id) {
    if (!Number.isInteger(id) || this.#changes.has(id)) return;
    const range = this.range(id);
    if (range) return range.end - range.start;
  }
  async originalRecordText(id) {
    if (this.originalRecordSize(id) === undefined) return;
    const text = await this.#readOriginalRecordText(id);
    // Match the selected line preview for a final record ending with a bare CR.
    return !this.#sourceEnding(id) && text.endsWith('\r') ? text.slice(0, -1) : text;
  }
  #override(id, text) {
    if (this.#changes.get(id) === null) this.#removed--;
    if (text === undefined) this.#changes.delete(id);
    else this.#changes.set(id, text);
    if (text === null) this.#removed++;
    this.#sortedRemovals = null;
  }
  async row(id, preview = false) {
    if (!this.isVisible(id)) throw new Error('That line is not in the current document.');
    const change = this.#changes.get(id);
    if (change !== undefined) return { state: 'valid', value: parseJson(change), text: preview ? change : undefined };
    const { start, end } = this.range(id);
    if (end - start > limits.lineBytes) {
      const bodyStart = id === 0 && this.#index.bom ? start + utf8Bom.length : start;
      const text = preview ? decodePreview(await this.#file.slice(bodyStart, bodyStart + limits.linePreviewBytes).arrayBuffer(), true) : undefined;
      return { state: 'oversize', issue: 'record-size', message: 'This line exceeds the 8 MiB per-line parse limit.', text, truncated: true };
    }
    const bytes = new Uint8Array(await this.#file.slice(start, end).arrayBuffer());
    return inspectBytes(bytes, id, preview);
  }
  async *batches(check = () => {}, previewInvalid = false) {
    let id = 0;
    while (id < this.slots) {
      check();
      const start = id;
      const spec = this.range(id);
      let end = id + 1;
      // Cap both byte reads and synchronous parse work per turn. Oversize lines
      // advance the iterator without copying their full contents.
      let contents;
      if (spec && spec.end - spec.start <= limits.lineBytes) {
        while (end < Math.min(this.physicalCount, start + 2048) && this.range(end).end - spec.start <= readChunkBytes) end++;
        contents = new Uint8Array(await this.#file.slice(spec.start, this.range(end - 1).end).arrayBuffer());
      } else if (!spec) {
        end = Math.min(id + 2048, this.slots);
      }
      check();
      const rows = [];
      for (; id < end; id++) {
        if (!this.isVisible(id)) continue;
        const edited = this.#changes.get(id);
        if (edited !== undefined) {
          rows.push({ id, state: 'valid', value: parseJson(edited) });
        } else if (contents) {
          const range = this.range(id);
          const line = inspectBytes(contents.subarray(range.start - spec.start, range.end - spec.start), id, previewInvalid);
          if (line.state === 'valid') delete line.text;
          rows.push({ id, ...line });
        } else {
          rows.push({ id, state: 'oversize' });
        }
      }
      yield rows;
      await yieldToWorker();
    }
  }
  async edit(ref, edit) {
    if (edit.action === 'move') return this.#move(ref, edit);
    if (edit.action === 'append') {
      if (this.slots >= limits.lineCount) throw new StructuredIssue('record-index-limit', 'The line index is full.');
      const id = this.slots;
      const text = this.#editedText(id, parseDraftJson(edit.text));
      return {
        target: { row: id, path: [] },
        change: {
          redo: () => { this.#added++; this.#override(id, text); },
          undo: () => { this.#override(id, undefined); this.#added--; },
          retained: text.length,
        },
      };
    }
    const id = ref.row;
    if (!this.isVisible(id)) throw new StructuredIssue('record-missing', 'That line is not in the current document.');
    const previous = this.#changes.get(id);
    let next, removedBranch;
    if (edit.action === 'remove' && !ref.path.length) {
      next = null;
    } else if (edit.action === 'set' && !ref.path.length) {
      const value = parseDraftJson(edit.text);
      const line = await this.row(id, true);
      next = this.#editedText(id, value, line.state === 'valid' ? line.text : undefined);
    } else {
      const line = await this.row(id, true);
      if (line.state !== 'valid') throw new StructuredIssue('record-edit-unreadable', 'Replace the full line with valid JSON before editing fields.');
      const box = { value: line.value };
      const path = canonicalPath(box.value, ref.path);
      if (edit.action === 'remove') removedBranch = { row: id, path };
      mutation(box, path, edit).redo();
      next = this.#editedText(id, box.value, line.text);
    }
    return {
      change: {
        removedBranch,
        redo: () => this.#override(id, next),
        undo: () => this.#override(id, previous),
        retained: (previous?.length ?? 0) + (next?.length ?? 0),
      },
    };
  }
  async #move(ref, { target, placement, name }) {
    const ids = [...new Set([ref.row, target.row])];
    const rows = await Promise.all(ids.map((id) => this.row(id, true)));
    if (rows.some(({ state }) => state !== 'valid')) throw new StructuredIssue('record-edit-unreadable', 'Both records need valid JSON before moving a branch.');
    const boxes = rows.map(({ value }) => ({ value }));
    const { source, path, change } = moveBranch(boxes[0], ref.path, boxes.at(-1), target.path, placement, name);
    change.redo();
    const previous = ids.map((id) => this.#changes.get(id));
    const next = boxes.map(({ value }, index) => this.#editedText(ids[index], value, rows[index].text));
    const apply = (values) => ids.forEach((id, index) => this.#override(id, values[index]));
    const movedBranch = { from: { row: ref.row, path: source }, to: { row: target.row, path } };
    return {
      target: movedBranch.to,
      change: {
        movedBranch,
        redo: () => apply(next),
        undo: () => apply(previous),
        retained: next.reduce((sum, value, index) => sum + value.length + (previous[index]?.length ?? 0), 0),
      },
    };
  }
  recordBatch(charge) {
    const rows = [];
    let retained = 0;
    const apply = (key) => rows.forEach((row) => this.#override(row.id, row[key]));
    return {
      add: async (id, value) => {
        const previous = this.#changes.get(id);
        const source = previous ?? await this.#readOriginalRecordText(id);
        const next = this.#editedText(id, value, source);
        const size = (previous?.length ?? 0) + next.length;
        charge(size);
        retained += size;
        rows.push({ id, previous, next });
      },
      change: () => ({ redo: () => apply('next'), undo: () => apply('previous'), retained }),
    };
  }
  #sourceEnding(id) {
    const { ending, alternateEndings, finalNewline } = this.#index;
    if (id >= this.physicalCount || (id === this.physicalCount - 1 && !finalNewline)) return '';
    const slot = id % largestBlock;
    const page = alternateEndings[Math.floor(id / largestBlock)];
    if (page?.[Math.floor(slot / bitsPerWord)] & (1 << (slot % bitsPerWord))) return ending === '\n' ? '\r\n' : '\n';
    return ending;
  }
  #outputEnding(id, lastVisible) {
    const { ending, finalNewline } = this.#index;
    return this.#sourceEnding(id) || (id < lastVisible || finalNewline ? ending : '');
  }
  async #readOriginalRecordText(id) {
    const { start, end } = this.range(id);
    const bodyStart = id === 0 && this.#index.bom ? start + utf8Bom.length : start;
    const bodyEnd = end - this.#sourceEnding(id).length;
    return decoder.decode(await this.#file.slice(bodyStart, bodyEnd).arrayBuffer());
  }
  #editedText(id, value, source) {
    const text = source === undefined ? formatJson(value) : formatEditedJson(value, detectJsonEditLayout(source));
    const firstBom = this.#index.bom && (!this.count || id === this.rowAt(0)) ? utf8Bom.length : 0;
    const lastVisible = this.count ? this.rowAt(this.count - 1) : -1;
    const suffix = this.#outputEnding(id, lastVisible);
    checkEditedTextSize(text, suffix.length + firstBom);
    return text;
  }
  async formatBlob({ spaced, check, progress }) {
    const { bom } = this.#index;
    const pieces = bom ? [this.#file.slice(0, utf8Bom.length)] : [];
    const last = this.count ? this.rowAt(this.count - 1) : -1;
    let scanned = 0;
    let written = 0;
    let size = bom ? utf8Bom.length : 0;
    let pending = '';
    const report = () => progress?.({ scanned, total: this.count });
    function flush() {
      size += byteLength(pending);
      if (size > formatCopyCharacters) throw new StructuredIssue('export-size', 'This formatted copy is too large.');
      if (pending) pieces.push(pending);
      pending = '';
    }
    report();
    for await (const rows of this.batches(check)) {
      for (const row of rows) {
        check();
        if (row.state !== 'valid' && row.state !== 'blank') {
          throw new StructuredIssue('format-jsonl-record', `Repair the JSONL record on line ${row.id + 1} before formatting.`, { row: row.id });
        }
        const content = row.state === 'blank' ? row.text : formatJsonLine(row.value, spaced);
        const suffix = this.#outputEnding(row.id, last);
        const firstBom = bom && scanned === 0 ? utf8Bom.length : 0;
        checkEditedTextSize(content, suffix.length + firstBom);
        pending += content + suffix;
        if (pending.length >= 262_144) flush();
        if (row.state === 'valid') written++;
        scanned++;
      }
      report();
    }
    check();
    flush();
    return { blob: new Blob(pieces, { type: 'application/x-ndjson' }), written, skipped: 0 };
  }
  exportBlob(progress) {
    if (!this.#changes.size) return this.#file;
    const pieces = [];
    const ids = [...this.#changes.keys()].sort((a, b) => a - b);
    const sourceCount = this.physicalCount;
    const { bom, ending, finalNewline } = this.#index;
    const firstVisible = this.count ? this.rowAt(0) : -1;
    const lastVisible = this.count ? this.rowAt(this.count - 1) : -1;
    const lastSource = sourceCount - 1;
    const bomBytes = bom ? utf8Bom.length : 0;
    let appendNeedsSeparator = lastSource >= 0 && lastVisible >= sourceCount && !finalNewline && !this.#changes.has(lastSource);
    // An untouched record can gain a BOM, a separator, or both as other records change.
    for (const id of new Set([firstVisible, lastSource])) {
      const range = this.range(id);
      if (!range || this.#changes.has(id)) continue;
      const size = range.end - range.start;
      const extraPrefix = id === firstVisible && id > 0 ? bomBytes : 0;
      const extraSuffix = id === lastSource && appendNeedsSeparator ? ending.length : 0;
      if (size <= limits.lineBytes) checkEditedLineSize(size + extraPrefix + extraSuffix);
    }
    let cursor = 0;
    // Keep the BOM attached to the file, even when its first record is edited.
    if (bom) { pieces.push(this.#file.slice(0, utf8Bom.length)); cursor = utf8Bom.length; }
    const phase = 'jsonl-copy-rows';
    let scanned = 0;
    progress?.({ scanned, total: ids.length, phase });
    for (const id of ids) {
      const range = this.range(id);
      const start = range?.start ?? this.#file.size;
      const end = range?.end ?? this.#file.size;
      if (start > cursor) pieces.push(this.#file.slice(cursor, start));
      const text = this.#changes.get(id);
      if (text !== null) {
        if (id >= sourceCount && appendNeedsSeparator) {
          pieces.push(ending);
          appendNeedsSeparator = false;
        }
        const suffix = this.#outputEnding(id, lastVisible);
        checkEditedTextSize(text, suffix.length + (id === firstVisible ? bomBytes : 0));
        pieces.push(text + suffix);
      }
      cursor = end;
      if (++scanned % 256 === 0) progress?.({ scanned, total: ids.length, phase });
    }
    progress?.({ phase: 'jsonl-copy-file' });
    if (cursor < this.#file.size) pieces.push(this.#file.slice(cursor));
    return new Blob(pieces, { type: 'application/x-ndjson' });
  }
}
