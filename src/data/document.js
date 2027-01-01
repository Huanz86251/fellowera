import { EditHistory, atPath, boundedEditText, boundedText, byteLength, canonicalPath, jsonSyntaxLocation, kindOf, limits, listChildren, members, moveBranch, mutation, parseDocumentJson, pathLabel, readPath, summarize } from './json.js';
import { LinesDocument, NumberPages, detectJsonLines, indexLines, yieldToWorker } from './lines.js';
import { prepareSearch } from './search.js';
import { branchRows, discoverExportColumns, exportColumnLimit, sampleColumns, tableCell, valueColumn } from './table.js';
import { conversation, readingSummary, transcriptPage } from './reading.js';
import { batchEditLimit, editBudget, exportRecords, planValue, prepareBatchRule } from './operations.js';
import { compareLineDocuments, compareValues } from './compare.js';
import { boundedDiagnostic, StructuredIssue } from './diagnostics.js';
import { detectJsonEditLayout, formatEditedJson } from './edit-layout.js';
import { looksLikeJsonArray, looksLikeMultilineJson, readStructuredText } from './json-text.js';
import { orderRecordArray, prepareRecordOrder, recordOrderValue, relativeRecordOrder, scanRecordArray } from './record-array.js';
import { streamSchemaSource } from './schema-source.js';
import { readBlobBytes } from '../shared/io.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const refAt = (path, row) => row === undefined ? { path } : { row, path };
const recoveryVersion = 1;
const rebasedRecoveryVersion = 2;
const recoveryOperationLimit = 4096;
const originalSourceCopyBytes = limits.editChars * 4;
const invalidRecovery = () => new StructuredIssue('recovery-invalid', 'The saved document changes could not be restored.');
const historyOperations = new Set(['undo', 'redo', 'markSaved']);
const editOperations = new Set(['set', 'add', 'remove', 'rename', 'move', 'append']);
const validRef = (ref) => Array.isArray(ref?.path) && !ref.path.includes(undefined) &&
  ref.path.every((key) => typeof key === 'string' || Number.isSafeInteger(key) && key >= 0) &&
  (ref.row === undefined || Number.isSafeInteger(ref.row) && ref.row >= 0);

function validRecoveryOperation(operation, mode) {
  if (!Array.isArray(operation)) return false;
  const [action, payload] = operation;
  if (historyOperations.has(action)) return operation.length === 1;
  if (operation.length !== 2 || !payload || typeof payload !== 'object') return false;
  if (action === 'edit') {
    const { ref, edit } = payload;
    return validRef(ref) && editOperations.has(edit?.action) &&
      (!['set', 'add', 'append'].includes(edit.action) || typeof edit.text === 'string') &&
      (edit.action !== 'move' || validRef(edit.target));
  }
  if (action !== 'batch') return false;
  const { draft, rows, changed, records } = payload;
  if (!['file', 'results', 'selection'].includes(draft?.scope) || !['field', 'replace'].includes(draft.action) ||
      draft.scope === 'selection' && !validRef(draft.ref) ||
      !Number.isSafeInteger(changed) || changed < 1 || changed > batchEditLimit) return false;
  if (mode === 'json') return rows === undefined && records === 0;
  return Array.isArray(rows) && rows.length === records && records > 0 && records <= changed && !rows.includes(undefined) &&
    rows.every((id, index) => Number.isSafeInteger(id) && id >= 0 && (index === 0 || rows[index - 1] < id));
}

function readLinesIndex(file, onProgress, recognizePaste = false, check) {
  onProgress?.({ phase: 'records', read: 0, total: file.size });
  return indexLines(file, onProgress && ((progress) => onProgress({ phase: 'records', ...progress })), check, recognizePaste);
}

function linesDocument(file, index) {
  return new StructuredDocument(file, 'lines', new LinesDocument(file, index));
}

export async function openPastedDocument(file, hint, alternateName, onProgress) {
  const index = await readLinesIndex(file, onProgress, true);
  const alternate = () => new File([file], alternateName, { type: file.type });
  if (index?.validRecords >= 2) {
    return { document: linesDocument(hint === 'lines' ? file : alternate(), index), detectedLines: true };
  }
  if (hint === 'json') return { document: await openDocument(file, hint, onProgress) };
  if (file.size <= limits.jsonBytes) {
    try { return { document: await openDocument(alternate(), 'json', onProgress) }; }
    catch (error) { if (error.name !== 'SyntaxError') throw error; }
  }
  return { document: linesDocument(file, index ?? await readLinesIndex(file, onProgress)) };
}

export async function openDocument(file, hint, onProgress, { encoding = 'auto', exactLines = false, check } = {}) {
  let mode = hint;
  if (mode === 'auto') {
    if (/\.(jsonl|ndjson|ldjson|jsonlines)$/i.test(file.name)) mode = 'lines';
    else if (/\.json$/i.test(file.name)) mode = 'json';
  }
  if (mode === 'lines' && !exactLines && file.size <= limits.jsonBytes && await looksLikeMultilineJson(file, encoding)) {
    let standaloneJson = false;
    try {
      const { text } = await readStructuredText(file, { encoding,
        onProgress: (read, total) => onProgress?.({ phase: 'json-read', read, total }) });
      check?.();
      onProgress?.({ phase: 'json-parse' });
      parseDocumentJson(text);
      standaloneJson = true;
    } catch (error) { if (error.name === 'AbortError') throw error; }
    if (standaloneJson) throw new StructuredIssue('json-intake-expected-lines', 'This file contains one multiline JSON value. Open it as JSON.');
  }
  let jsonFailure;
  if (mode === 'json' || (mode === 'auto' && file.size <= limits.jsonBytes)) {
    if (file.size > limits.jsonBytes) {
      if (await looksLikeJsonArray(file, encoding)) {
        throw new StructuredIssue('json-intake-array-size', 'This JSON array exceeds 48 MiB. Convert its items into JSONL to open them.', { encoding });
      }
      throw new StructuredIssue('json-intake-size', 'A single JSON document can be up to 48 MiB. Open newline-delimited records as JSONL.');
    }
    const { text: source, encoding: selectedEncoding } = await readStructuredText(file, { encoding,
      onProgress: (read, total) => onProgress?.({ phase: 'json-read', read, total }) });
    onProgress?.({ phase: 'json-parse' });
    let parsed;
    try { parsed = parseDocumentJson(source); }
    catch (error) {
      if (error.issue === 'json-depth') throw error;
      if (mode === 'json') {
        const failure = new SyntaxError('Invalid JSON. ' + error.message);
        if (error instanceof SyntaxError) failure.issue = 'json-intake-syntax';
        failure.details = jsonSyntaxLocation(source, error);
        throw failure;
      }
      jsonFailure = error;
      if (!/\n\s*\S/.test(source.trim())) throw new SyntaxError('Invalid JSON. ' + error.message);
    }
    if (parsed) {
      const prefix = selectedEncoding === 'utf-8' && new Uint8Array(await file.slice(0, 3).arrayBuffer());
      const bom = prefix && prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf;
      return new StructuredDocument(file, 'json', { ...parsed, encoding: selectedEncoding,
        preferredEncoding: encoding === 'auto' ? undefined : encoding, layout: detectJsonEditLayout(source, bom) });
    }
  }
  if (mode === 'auto' && !await detectJsonLines(file, check)) {
    if (jsonFailure) {
      const lead = 'Could not detect the format.';
      const guide = 'Select JSONL to inspect malformed lines.';
      throw new SyntaxError(boundedDiagnostic(`${lead} ${jsonFailure.message} ${guide}`, `${lead} ${guide}`));
    }
    throw new StructuredIssue('structured-detect', 'Could not detect JSON Lines. Choose the file format to open it explicitly.');
  }
  return linesDocument(file, await readLinesIndex(file, onProgress, false, check));
}

export class StructuredDocument {
  #file;
  #body;
  #history = new EditHistory();
  #search = null;
  #filterPending = false;
  #columnOrder = null;
  #orderSequence = 0;
  #serial = 0;
  #revision = 0;
  #catalog = null;
  #rowCache = new Map();
  #operation = 0;
  #comparisonRead = null;
  #batch = null;
  #recovery = [];
  #recoveryBase = null;
  #recoverySize = 0;
  mode;
  constructor(file, mode, body) {
    this.#file = file;
    this.mode = mode;
    this.#body = body;
  }
  get info() {
    return {
      name: this.#file.name, size: this.#file.size, mode: this.mode,
      total: this.mode === 'lines' ? this.#body.count : members(this.#body.value).count,
      physicalCount: this.mode === 'lines' ? this.#body.physicalCount : undefined,
      root: this.mode === 'json' ? summarize(this.#body.value) : undefined,
      duplicateKeys: this.mode === 'json' ? this.#body.duplicateKeys : undefined,
      encoding: this.mode === 'json' ? this.#body.encoding : undefined,
      revision: this.#revision,
      ...this.#history.state,
    };
  }
  #recordRecovery(action, payload) {
    if (!this.#recovery) return;
    const operation = payload === undefined ? [action] : [action, payload];
    this.#recoverySize += byteLength(JSON.stringify(operation));
    if (this.#recovery.length === recoveryOperationLimit || this.#recoverySize > limits.historyBytes) {
      this.#recovery = null;
      return;
    }
    this.#recovery.push(operation);
  }
  #recoveryFromOriginal() {
    if (this.#recovery || !this.#history.original) return null;
    return { revision: this.#revision, dirty: this.#history.state.dirty };
  }
  #commitEdit(change) {
    const base = this.#recoveryFromOriginal();
    this.#history.commit(change);
    if (base) {
      // Committing a different edit discards the old redo branch.
      this.#recoveryBase = base;
      this.#recovery = [];
      this.#recoverySize = 0;
    }
  }
  recovery() {
    const original = this.#recoveryFromOriginal();
    if (!this.#recovery && !original) {
      throw new StructuredIssue('recovery-size', 'The document has too many changes to keep a recovery copy.');
    }
    const base = original ?? this.#recoveryBase;
    const operations = this.#recovery?.slice() ?? [];
    const encoding = this.#body.preferredEncoding;
    return {
      revision: this.#revision,
      checkpoint: base || operations.length || encoding ? { version: base ? rebasedRecoveryVersion : recoveryVersion, mode: this.mode,
        revision: this.#revision, operations, ...(base && { base: { ...base } }), ...(encoding && { encoding }) } : null,
    };
  }
  async restoreRecovery(checkpoint, progress = () => {}) {
    const rebased = checkpoint?.version === rebasedRecoveryVersion;
    if (this.#revision || (!rebased && checkpoint?.version !== recoveryVersion) || checkpoint.mode !== this.mode) throw invalidRecovery();
    const base = rebased ? checkpoint.base : null;
    if (rebased && (!Number.isSafeInteger(base?.revision) || base.revision < 1 || typeof base.dirty !== 'boolean')) throw invalidRecovery();
    const { operations } = checkpoint;
    if (!Array.isArray(operations) || (!operations.length && !base && !this.#body.preferredEncoding) || operations.length > recoveryOperationLimit ||
        checkpoint.encoding !== this.#body.preferredEncoding || checkpoint.revision === 0 && operations.length > 0 ||
        operations.includes(undefined) ||
        !operations.every((operation) => validRecoveryOperation(operation, this.mode)) ||
        !Number.isSafeInteger(checkpoint.revision) ||
        checkpoint.revision !== operations.reduce((count, [action]) => count + Number(action !== 'markSaved'), base?.revision ?? 0)) {
      throw invalidRecovery();
    }
    if (base) {
      this.#revision = base.revision;
      this.#recoveryBase = { revision: base.revision, dirty: base.dirty };
      this.#history = new EditHistory({ originalSaved: !base.dirty });
    }
    const total = operations.length;
    let read = 0;
    progress({ phase: 'structured-recovery', read, total });
    try {
      for (const [action, payload] of operations) {
        if (action === 'edit') await this.edit(payload);
        else if (action === 'undo') this.undo();
        else if (action === 'redo') this.redo();
        else if (action === 'markSaved') this.markSaved({ revision: this.#revision });
        else if (action === 'batch') {
          const { draft, rows, changed, records } = payload;
          if (rows?.some((id) => !this.#body.isVisible(id))) throw invalidRecovery();
          const plan = await this.#prepareBatch(draft, undefined, rows);
          if (plan.changed !== changed || plan.records !== records) throw invalidRecovery();
          this.applyBatch({ token: plan.token });
        }
        if (!this.#recovery) throw invalidRecovery();
        if (++read % 32 === 0) {
          progress({ phase: 'structured-recovery', read, total });
          await yieldToWorker();
        }
      }
    } catch { throw invalidRecovery(); }
    if (this.#revision !== checkpoint.revision) throw invalidRecovery();
    progress({ phase: 'structured-recovery', read, total });
  }
  #check(revision, serial) {
    if (revision !== this.#revision || (serial !== undefined && serial !== this.#serial)) {
      throw new DOMException('Operation cancelled.', 'AbortError');
    }
  }
  #change() {
    this.#revision++;
    this.cancelOperation();
    this.#search = null;
    this.cancelOrder();
    this.#catalog = null;
    this.#rowCache.clear();
    return this.info;
  }
  cancelSearch({ clear = false } = {}) {
    this.#serial++;
    this.#filterPending = false;
    if (clear) { this.#search = null; this.cancelOrder(); }
  }
  cancelOrder() {
    this.#orderSequence++;
    this.#columnOrder = null;
  }
  async #row(id) {
    if (this.#rowCache.has(id)) return this.#rowCache.get(id);
    const revision = this.#revision;
    const line = await this.#body.row(id, true);
    if (line.text?.length <= 24_000 && revision === this.#revision) {
      if (this.#rowCache.size >= 96) this.#rowCache.delete(this.#rowCache.keys().next().value);
      this.#rowCache.set(id, line);
    }
    return line;
  }
  async #target(ref) {
    if (this.mode === 'json') return { state: 'valid', value: this.#body.value };
    return this.#row(ref.row);
  }
  #originalSourceSize(ref) {
    if (!validRef(ref) || ref.path.length) return;
    if (this.mode === 'lines') return this.#body.originalRecordSize(ref.row);
    if (ref.row === undefined && this.#history.original && typeof this.#body.layout?.source === 'string') return this.#file.size;
  }
  async copyOriginalSource({ ref, expectedRevision }) {
    this.#check(expectedRevision);
    const size = this.#originalSourceSize(ref);
    const unavailable = () => new StructuredIssue('source-original-unavailable', 'Original text is unavailable for this selection.');
    if (size === undefined || size > originalSourceCopyBytes) throw unavailable();
    const text = this.mode === 'lines' ? await this.#body.originalRecordText(ref.row) : this.#body.layout?.source;
    this.#check(expectedRevision);
    if (typeof text !== 'string') throw unavailable();
    return text;
  }
  async describe({ ref, offset = 0, limit = 80, source = false, original = false, editDraft = false, expanded = false, reveal }) {
    const sourceView = source && original && !editDraft;
    const revision = this.#revision;
    const line = await this.#target(ref);
    if (sourceView) this.#check(revision);
    if (line.state !== 'valid') {
      return { ref: refAt([], ref.row), node: { kind: line.state }, children: [], message: line.message,
        issue: line.issue, ...(line.syntax && { syntax: line.syntax }), raw: line.excerpt ?? line.text ?? '', truncated: Boolean(line.truncated),
        ...(sourceView && { sourceKind: line.truncated || line.issue === 'record-encoding' ? 'record-preview' : 'original' }) };
    }
    const path = canonicalPath(line.value, ref.path);
    const value = atPath(line.value, path);
    const node = summarize(value, expanded ? 8192 : 256);
    let raw, sourceKind, originalCopy;
    if (sourceView && !path.length) {
      const size = this.#originalSourceSize(refAt(path, ref.row));
      if (size !== undefined) originalCopy = size <= originalSourceCopyBytes ? 'available' : 'too-large';
      const current = this.mode === 'lines' ? line.text : originalCopy === 'available' ? this.#body.layout?.source : undefined;
      if (typeof current === 'string' && current.length <= limits.editChars) {
        raw = current;
        sourceKind = originalCopy ? 'original' : 'generated';
      }
    }
    if (source && raw === undefined) raw = editDraft ? boundedEditText(value) : boundedText(value, limits.editChars, 2);
    if (sourceView && sourceKind === undefined) sourceKind = raw === null ? 'unavailable' : 'generated';
    if (reveal !== undefined && Object.hasOwn(value ?? {}, reveal) && node.count && limit) {
      const member = members(value);
      let i = Array.isArray(value) ? Number(reveal) : 0;
      if (!Array.isArray(value)) while (i < member.count && member.key(i) !== reveal) i++;
      if (i < member.count) offset = Math.floor(i / limit) * limit;
    }
    return {
      ref: refAt(path, ref.row), node, children: listChildren(value, offset, limit), offset,
      reading: readingSummary(value),
      parentKind: path.length ? kindOf(atPath(line.value, path.slice(0, -1))) : undefined,
      raw, fullString: expanded && typeof value === 'string' && value.length <= limits.editChars ? value : undefined,
      ...(sourceView && { sourceKind, originalCopy }),
    };
  }
  async locate({ ref, path }) {
    const line = await this.#target(ref);
    if (line.state !== 'valid') throw new StructuredIssue('record-unreadable', 'This line has no JSON fields.');
    return refAt(canonicalPath(line.value, readPath(path)), ref.row);
  }
  async catalog({ ref = { path: [] } } = {}) {
    if (this.mode === 'json' || ref.row !== undefined) {
      const source = await this.#target(ref);
      const value = atPath(source.value, ref.path);
      if (value === undefined) throw new Error('Select an available branch.');
      if (kindOf(value) === 'object' && !summarize(value).table) {
        return { kind: 'object', columns: [valueColumn], defaults: [valueColumn], sampled: members(value).count };
      }
      return sampleColumns(branchRows(value, 0, 80));
    }
    if (this.#catalog) return this.#catalog;
    const revision = this.#revision;
    const catalog = await this.#sampleLineColumns(null, () => this.#check(revision));
    this.#check(revision);
    this.#catalog = catalog;
    return catalog;
  }
  async #sampleLineColumns(ids, check) {
    const rows = [];
    const count = Math.min(ids?.length ?? this.#body.count, 160);
    let budget = 0;
    for (let i = 0; i < count && rows.length < 48 && budget < 2_000_000; i++) {
      const row = await this.#row(ids ? ids.get(i) : this.#body.rowAt(i));
      check();
      if (row.state === 'valid') rows.push(row);
      budget += row.text?.length ?? 2048;
    }
    return sampleColumns(rows);
  }
  async transcript({ ref, offset, limit, role }) {
    const line = await this.#target(ref);
    const source = atPath(line.value, ref.path);
    return transcriptPage(conversation(source), offset, limit, role);
  }
  #recordArray(ref) {
    const path = canonicalPath(this.#body.value, ref?.path ?? []);
    const value = atPath(this.#body.value, path);
    if (!Array.isArray(value)) throw new StructuredIssue('sort-records', 'Choose a JSON array or a JSONL file to sort records.');
    return { value, path, recordPath: pathLabel(path) };
  }
  async order({ path, desc, filtered, token = crypto.getRandomValues(new Uint32Array(4)).join('-'), ref }, progress = () => {}) {
    const revision = this.#revision;
    if (filtered && this.#filterPending) throw new DOMException('Operation cancelled.', 'AbortError');
    const sequence = ++this.#orderSequence;
    const key = Array.isArray(path) ? path : readPath(path);
    const check = () => {
      this.#check(revision);
      if (this.#orderSequence !== sequence) throw new DOMException('Operation cancelled.', 'AbortError');
    };
    if (this.mode === 'json') {
      const { value, recordPath } = this.#recordArray(ref);
      const matches = filtered && this.#search?.recordPath === recordPath ? this.#search.ids : null;
      const ids = await orderRecordArray(value, matches, key, desc, check, progress);
      check();
      this.#columnOrder = { token, ids, path: key, recordPath, matches, sequence };
      return { count: ids.length, token };
    }
    const matches = filtered ? this.#search?.ids ?? null : null;
    const count = matches?.length ?? this.#body.count;
    const { add, update, finish } = prepareRecordOrder(count, key, desc, check, progress);
    if (matches && count <= 10_000) {
      for (let start = 0; start < count; start += 12) {
        check();
        await Promise.all(matches.slice(start, start + 12).map(async (id) => {
          const row = await this.#row(id);
          check();
          add(row, id);
        }));
        update();
      }
    } else {
      let matchIndex = 0;
      for await (const rows of this.#body.batches(check)) {
        for (const row of rows) {
          if (matches && row.id !== matches.get(matchIndex)) continue;
          matchIndex++;
          add(row, row.id);
        }
        update();
      }
    }
    const ids = await finish();
    check();
    this.#columnOrder = { token, ids, path: key, matches, sequence };
    return { count, token };
  }
  #recordView(filtered, orderToken, recordPath) {
    if (filtered && this.#filterPending) throw new DOMException('Operation cancelled.', 'AbortError');
    const search = filtered && this.#search?.recordPath === recordPath ? this.#search : null;
    const order = this.#columnOrder;
    const ordered = orderToken && order?.token === orderToken && order.recordPath === recordPath &&
      order.sequence === this.#orderSequence && order.matches === (search?.ids ?? null) ? order : null;
    return { search, ordered };
  }
  async page({ ref, offset, limit, columns = [], filtered = false, sort, orderToken, summaries = false, records = false }) {
    const revision = this.#revision;
    if (this.mode === 'lines' && ref.row === undefined) {
      const { search, ordered } = this.#recordView(filtered, orderToken);
      const order = ordered?.ids;
      const ids = search?.ids;
      const count = order?.length ?? ids?.length ?? this.#body.count;
      let rows = [];
      const end = Math.min(count, offset + limit);
      for (let index = offset; index < end; index += 4) {
        const pending = [];
        for (let i = index; i < Math.min(index + 4, end); i++) {
          const id = order ? order[i] : ids ? ids.get(i) : this.#body.rowAt(i);
          pending.push(this.#row(id).then((line) => ({ ...line, key: id })));
        }
        const batch = await Promise.all(pending);
        this.#check(revision);
        if (search) this.#checkResults(search);
        rows.push(...(sort ? batch.map((row) => prepareLineSort(row, columns, sort)) : batch.map((row) => ({
          ...packRow(row, refAt([], row.key), columns, summaries),
          match: summaries && search ? search.filter.matchLine(row) : undefined,
          sortValue: summaries && ordered ? tableCell(row.value, ordered.path) : undefined,
        }))));
      }
      if (sort) rows = sortByCell(rows, sort).map(({ packed }) => packed);
      return { count, rows };
    }
    if (this.mode === 'json' && records) {
      const { value, path, recordPath } = this.#recordArray(ref);
      const { search, ordered: order } = this.#recordView(filtered, orderToken, recordPath);
      const count = order?.ids.length ?? search?.ids.length ?? value.length;
      const rows = [];
      for (let position = offset; position < Math.min(count, offset + limit); position++) {
        const key = order ? order.ids[position] : search ? search.ids.get(position) : position;
        const row = { key, value: value[key], state: 'valid' };
        rows.push({ ...packRow(row, refAt([...path, key]), columns, summaries),
          match: summaries && search ? search.filter.matchLine(row) : undefined,
          sortValue: summaries && order ? tableCell(row.value, order.path) : undefined });
      }
      return { count, rows };
    }
    const source = await this.#target(ref);
    this.#check(revision);
    const value = atPath(source.value, ref.path);
    if (value === undefined) throw new Error('Select an available branch.');
    const collection = ['object', 'array'].includes(kindOf(value));
    const count = collection ? members(value).count : 1;
    const canSortAll = count <= 15_000;
    let rows = branchRows(value, sort && canSortAll ? 0 : offset, sort && canSortAll ? count : limit);
    if (sort) rows = sortByCell(rows.map((row) => ({ row, cell: atPath(row.value, sort.path) })), sort).map(({ row }) => row);
    if (sort && canSortAll) rows = rows.slice(offset, offset + limit);
    return { count, rows: rows.map((row) => packRow(row, refAt(row.key === null ? ref.path : [...ref.path, row.key], ref.row), columns)) };
  }
  async scan(query, progress = () => {}) {
    const filter = prepareSearch(query);
    const recordArray = this.mode === 'json' && query.recordRef ? this.#recordArray(query.recordRef) : null;
    const serial = ++this.#serial;
    // Keep the last confirmed IDs for cancellation, but don't use them while replacing the filter.
    this.#filterPending = this.mode !== 'lines' || !query.validationOnly;
    try {
      return await this.#scan({ query, filter, recordArray, serial }, progress);
    } finally {
      if (serial === this.#serial) this.#filterPending = false;
    }
  }
  async #scan({ query, filter, recordArray, serial }, progress) {
    const revision = this.#revision;
    const check = () => this.#check(revision, serial);
    if (this.mode === 'lines') {
      const ids = new NumberPages();
      const counts = { valid: 0, invalid: 0, blank: 0, oversize: 0 };
      let scanned = 0;
      let last = -1;
      for await (const rows of this.#body.batches(check, Boolean(query.term))) {
        for (const line of rows) {
          counts[line.state]++;
          if (!query.validationOnly && filter.matchLine(line)) ids.push(line.id);
        }
        scanned += rows.length;
        if (performance.now() - last > 100) {
          last = performance.now();
          progress({ scanned, total: this.#body.count, matched: ids.length });
        }
      }
      check();
      if (!query.validationOnly) { this.cancelOrder(); this.#search = { ids, filter, counts }; }
      return { total: ids.length, available: ids.length, counts };
    }
    if (recordArray) {
      const { value, path, recordPath } = recordArray;
      const ids = await scanRecordArray(value, filter, check, progress);
      check();
      this.cancelOrder();
      this.#search = { ids, filter, path, recordPath, serial };
      return { total: ids.length, available: ids.length };
    }
    let total = 0;
    let scanned = 0;
    const matches = [];
    for (const match of filter.matches(this.#body.value)) {
      if (match) {
        total++;
        if (matches.length < limits.searchMatches) matches.push({ ...match, ref: refAt(match.path) });
      }
      if (++scanned % 2000 === 0) {
        progress({ scanned, matched: total });
        await yieldToWorker();
        check();
      }
    }
    check();
    this.#search = { matches };
    return { total, available: matches.length };
  }
  #checkResults(search) {
    if (this.#filterPending || search !== this.#search) throw new DOMException('Operation cancelled.', 'AbortError');
  }
  async results({ offset, limit }) {
    const result = this.#search;
    if (!result) return [];
    this.#checkResults(result);
    if (this.mode === 'json') return result.matches?.slice(offset, offset + limit) ?? [];
    const matches = [];
    for (const id of result.ids.slice(offset, offset + limit)) {
      const line = await this.#row(id);
      this.#checkResults(result);
      const hit = result.filter.matchLine(line);
      matches.push({ ...hit, ref: refAt(hit?.path ?? [], id) });
    }
    return matches;
  }
  linePosition({ id, ref, filtered, orderToken }) {
    if (this.mode === 'json') {
      const { value, recordPath } = this.#recordArray(ref);
      if (!Number.isSafeInteger(id) || id < 0 || id >= value.length) {
        throw new StructuredIssue('record-missing', 'That record is outside the file or has been removed.');
      }
      const { search, ordered } = this.#recordView(filtered, orderToken, recordPath);
      return (ordered ?? search)?.ids.indexOf(id) ?? id;
    }
    if (!this.#body.isVisible(id)) throw new StructuredIssue('record-missing', 'That line is outside the file or has been removed.');
    const { search, ordered } = this.#recordView(filtered, orderToken);
    return (ordered ?? search)?.ids.indexOf(id) ?? this.#physicalLinePosition(id);
  }
  #physicalLinePosition(id) {
    let lo = 0;
    let hi = this.#body.count;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.#body.rowAt(mid) < id) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  cancelOperation() {
    this.#operation++;
    this.#batch = null;
    this.#comparisonRead?.abort();
    this.#comparisonRead = null;
  }
  #startOperation(scope) {
    this.cancelOperation();
    const search = scope === 'results' ? this.#search : null;
    if (scope === 'results' && (this.#filterPending || !search?.ids)) throw new StructuredIssue('batch-filter', 'Run a filter before using its results.');
    const revision = this.#revision;
    const token = this.#operation;
    return { token, check: () => {
      this.#check(revision);
      if (search) this.#checkResults(search);
      if (this.#operation !== token) throw new DOMException('Operation cancelled.', 'AbortError');
    } };
  }
  async *#recordScope(scope, ref, check, order, ids = scope === 'results' ? this.#search?.ids : null) {
    if (scope === 'selection') {
      yield { id: ref.row, ...await this.#body.row(ref.row) };
      return;
    }
    if (scope === 'results' && !ids) throw new StructuredIssue('batch-filter', 'Run a filter before using its results.');
    if (order || ids && ids.length <= 10_000) {
      const count = order?.length ?? ids.length;
      for (let index = 0; index < count; index++) {
        check();
        const id = order ? order[index] : ids.get(index);
        yield { id, ...await this.#body.row(id) };
        if ((index + 1) % 64 === 0) await yieldToWorker();
      }
      return;
    }
    let position = 0;
    for await (const rows of this.#body.batches(check)) {
      for (const row of rows) {
        if (ids && row.id !== ids.get(position)) continue;
        position++;
        yield row;
      }
      if (ids && position === ids.length) return;
    }
  }
  async schemaSource({ ref, scope, port }) {
    const { check } = this.#startOperation();
    if (this.mode === 'json') {
      const path = canonicalPath(this.#body.value, ref.path);
      const value = atPath(this.#body.value, path);
      if (value === undefined) throw new StructuredIssue('record-unreadable', 'Choose a readable value to check.');
      return streamSchemaSource(port, [{ state: 'valid', value }], { total: 1, check });
    }
    const whole = scope !== 'record';
    const records = this.#recordScope(whole ? 'document' : 'selection', { row: ref?.row, path: [] }, check);
    async function* rows() {
      for await (const { id, value, state, issue, message } of records) yield { row: id, value, state, issue, message };
    }
    return streamSchemaSource(port, rows(), { total: whole ? this.#body.count : 1, check });
  }
  prepareBatch(draft, progress) {
    return this.#prepareBatch(draft, progress);
  }
  async #prepareBatch({ scope, ref, action, field, find, replacement }, progress = () => {}, recoveredRows) {
    const { token, check } = this.#startOperation(recoveredRows ? undefined : scope);
    if (this.mode === 'json' && scope === 'results') {
      throw new StructuredIssue('batch-filter', 'Choose a selection or the entire JSON file to edit.');
    }
    const draft = { action, field, find, replacement };
    const rule = prepareBatchRule(draft);
    const charge = editBudget();
    const summary = { token, changed: 0, records: 0, samples: [] };
    let change;
    let affectedRows;
    if (this.mode === 'json') {
      const result = await planValue(this.#body, scope === 'selection' ? canonicalPath(this.#body.value, ref.path) : [],
        rule, check, charge, yieldToWorker);
      summary.changed = result.count;
      summary.samples = result.samples;
      change = result.change;
    } else {
      const edits = this.#body.recordBatch(editBudget());
      affectedRows = [];
      const ids = recoveredRows && { length: recoveredRows.length, get: (index) => recoveredRows[index] };
      let scanned = 0;
      const total = ids?.length ?? (scope === 'selection' ? 1 : scope === 'results' ? this.#search?.ids?.length : this.#body.count);
      progress({ scanned, total });
      for await (const row of this.#recordScope(ids ? 'results' : scope, ref, check, undefined, ids)) {
        if (row.state === 'valid') {
          const box = { value: row.value };
          const result = await planValue(box, scope === 'selection' ? canonicalPath(row.value, ref.path) : [],
            rule, check, charge, yieldToWorker, summary.samples.length);
          if (result.count) {
            result.change.redo();
            await edits.add(row.id, box.value);
            check();
            affectedRows.push(row.id);
            summary.records++;
            summary.changed += result.count;
            for (const sample of result.samples) {
              summary.samples.push({ ...sample, row: row.id });
            }
          }
        }
        if (++scanned % 256 === 0) progress({ scanned, total });
      }
      change = edits.change();
    }
    check();
    if (summary.changed) this.#batch = { token, change, recovery: { draft: { scope, ref: ref && refAt(ref.path, ref.row), ...draft },
      rows: affectedRows, changed: summary.changed, records: summary.records } };
    return summary;
  }
  applyBatch({ token }) {
    if (!this.#batch || token !== this.#batch.token) throw new StructuredIssue('batch-preview', 'Preview these changes again before applying them.');
    this.#commitEdit(this.#batch.change);
    this.#recordRecovery('batch', this.#batch.recovery);
    this.cancelSearch();
    return this.#change();
  }
  async diff({ left, right, file, whole = false, alignment }, progress) {
    const { check } = this.#startOperation();
    if (whole) {
      if (this.mode !== 'lines' || !file) throw new StructuredIssue('diff-format', 'Choose two JSONL files to compare their records.');
      const other = await openDocument(file, 'lines', progress, { check });
      check();
      return compareLineDocuments(this.#body, other.#body, check, yieldToWorker, progress, { alignment });
    }
    const before = await this.#target(left);
    if (before.state !== 'valid') throw new StructuredIssue('diff-record', 'Choose a readable record to compare.');
    const beforeDuplicates = this.mode === 'json' ? this.#body.duplicateKeys : undefined;
    let after;
    let afterDuplicates;
    if (file) {
      if (file.size > limits.jsonBytes) throw new StructuredIssue('diff-size', 'Comparison files can be up to 48 MiB of JSON.');
      check();
      const reader = new AbortController();
      this.#comparisonRead = reader;
      let buffer;
      try {
        buffer = await readBlobBytes(file, (read, total) => progress?.({ phase: 'json-read', read, total }), reader.signal);
      } finally {
        if (this.#comparisonRead === reader) this.#comparisonRead = null;
      }
      check();
      progress?.({ phase: 'compare' });
      let text;
      try { text = utf8.decode(buffer); }
      catch (error) { throw new StructuredIssue('diff-encoding', error.message); }
      try {
        const parsed = parseDocumentJson(text);
        after = parsed.value;
        afterDuplicates = parsed.duplicateKeys;
      } catch (error) {
        if (error.issue === 'json-depth') throw error;
        throw new StructuredIssue('diff-syntax', error.message);
      }
    } else {
      const other = await this.#target(right);
      if (other.state !== 'valid') throw new StructuredIssue('diff-record', 'Choose a readable record to compare.');
      after = atPath(other.value, right.path);
    }
    check();
    const result = await compareValues(atPath(before.value, left.path), after, check, yieldToWorker, progress, { alignment });
    if (beforeDuplicates || afterDuplicates) result.duplicateKeys = { before: beforeDuplicates, after: afterDuplicates };
    return result;
  }
  #matchingArray(ref, orderToken) {
    const search = this.#search;
    const order = orderToken === undefined ? null : this.#columnOrder;
    const scoped = search?.ids && search.serial === this.#serial && validRef(ref) && ref.row === undefined &&
      search.path.length === ref.path.length && search.path.every((key, index) => String(key) === String(ref.path[index]));
    const ordered = orderToken === undefined || order?.token === orderToken &&
      order.sequence === this.#orderSequence && order.matches === search?.ids;
    if (!scoped || !ordered) throw new StructuredIssue('batch-filter', 'Run a filter before using its results.');
    return { branch: atPath(this.#body.value, search.path), ref: refAt(search.path), count: search.ids.length,
      key: order ? (index) => order.ids[index] : (index) => search.ids.get(index) };
  }
  #exportOrder(token, { recordPath, matches, count }) {
    const order = this.#columnOrder;
    if (!order || order.token !== token || order.sequence !== this.#orderSequence || order.recordPath !== recordPath ||
        order.matches !== matches || order.ids.length !== count) {
      throw new StructuredIssue('export-order-stale', 'Choose a record order.');
    }
    return order.ids;
  }
  async convert({ format, scope, ref = refAt([]), recordRef, fields, orderToken, indent }, progress) {
    const { check } = this.#startOperation(scope);
    const results = this.mode === 'json' && scope === 'results' ? this.#matchingArray(recordRef, orderToken) : null;
    const ids = this.mode === 'lines' && scope === 'results' ? this.#search?.ids ?? null : null;
    let lineOrder;
    if (this.mode === 'lines' && (scope === 'file' || scope === 'results') && orderToken !== undefined) {
      lineOrder = this.#exportOrder(orderToken, { matches: ids, count: scope === 'results' ? ids?.length : this.#body.count });
    }
    let branch = results?.branch;
    let exportRef = results?.ref ?? refAt([]);
    if (scope === 'selection') {
      const { value } = await this.#target(ref);
      check();
      exportRef = refAt(canonicalPath(value, ref.path), ref.row);
      branch = atPath(value, exportRef.path);
    } else if (this.mode === 'json' && !results) branch = this.#body.value;
    if (format === 'pretty' || format === 'compact' || format === 'yaml') {
      if (format !== 'yaml' && branch === undefined && this.mode === 'lines' && scope === 'file') {
        return this.#body.formatBlob({ spaced: format === 'pretty', check, progress });
      }
      if (branch === undefined) throw new StructuredIssue('export-selection', 'Select valid JSON before formatting it.');
      const space = indent === 'tab' ? '\t' : indent === 4 ? 4 : 2;
      const value = results ? Array.from({ length: results.count }, (_, index) => branch[results.key(index)]) : branch;
      if (format === 'yaml') {
        const { yamlFromValue } = await import('./yaml-conversion.js');
        check();
        const blob = new Blob([yamlFromValue(value)], { type: 'application/yaml' });
        return { blob, written: results?.count ?? 1, skipped: 0 };
      }
      const text = boundedText(value, 96 * 1024 * 1024, format === 'pretty' ? space : undefined);
      if (text === null) throw new StructuredIssue('export-size', 'This formatted copy is too large. Choose a smaller branch.');
      check();
      return { blob: new Blob([text, '\n'], { type: 'application/json' }), written: results?.count ?? 1, skipped: 0 };
    }
    const tabular = ['csv', 'xlsx'].includes(format);
    let projection = results;
    if (this.mode === 'json' && scope === 'file' && tabular && orderToken !== undefined) {
      const count = Array.isArray(branch) && summarize(branch).table ? branch.length : undefined;
      const order = this.#exportOrder(orderToken, { recordPath: pathLabel([]), matches: null, count });
      projection = { count, key: (index) => order[index] };
    }
    const keyedTable = tabular && kindOf(branch) === 'object' && summarize(branch).table;
    const wholeRecord = this.mode === 'lines' && scope === 'selection' && ref.path.length === 0;
    const expand = keyedTable || (Array.isArray(branch) && (tabular || !wholeRecord));
    const allCount = branch !== undefined ? expand ? members(branch).count : 1 : this.#body.count;
    const total = projection?.count ?? ids?.length ?? allCount;
    const rows = () => branch !== undefined ? branchRecords(branch, expand, check, projection) : this.#recordScope(scope, ref, check, lineOrder, ids);
    let columns = tabular && Array.isArray(fields) ? fields.map((field) => ({ path: readPath(field), label: field })) : [];
    if (tabular && !columns.length) {
      const emptyResults = results?.count === 0 || branch === undefined && ids?.length === 0;
      let discoveryRows = rows();
      if (emptyResults) discoveryRows = results ? branchRecords(branch, expand, check) : this.#recordScope('document', ref, check);
      const columnTotal = emptyResults ? allCount : total;
      progress?.({ phase: 'discover-columns', scanned: 0, total: columnTotal });
      columns = await discoverExportColumns(discoveryRows, { keyedTable, check, progress: ({ scanned }) =>
        progress?.({ phase: 'discover-columns', scanned, total: columnTotal }) });
    }
    if (columns.length > exportColumnLimit) throw new StructuredIssue('export-columns-limit', 'Select up to 32 columns.');
    progress?.({ phase: 'export', scanned: 0, total });
    return exportRecords(rows(), format, columns, check, ({ scanned }) => progress?.({ phase: 'export', scanned, total }), exportRef);
  }
  #checkEditRevision(expectedRevision) {
    if (expectedRevision !== this.#revision) {
      throw new StructuredIssue('stale-target', 'The file version changed. Read the selected value again.');
    }
  }
  #prepareEdit(ref, edit) {
    if (edit.text?.length > limits.editChars) throw new StructuredIssue('draft-size', 'The draft exceeds the 1 million character edit limit.');
    if (this.mode === 'lines') return this.#body.edit(ref, edit);
    if (edit.action === 'move') {
      const { source, path, change } = moveBranch(this.#body, ref.path, this.#body, edit.target.path, edit.placement, edit.name);
      const movedBranch = { from: refAt(source), to: refAt(path) };
      return { target: movedBranch.to, change: { ...change, movedBranch } };
    }
    const path = canonicalPath(this.#body.value, ref.path);
    const change = mutation(this.#body, path, edit);
    return { change: edit.action === 'remove' ? { ...change, removedBranch: refAt(path) } : change };
  }
  async previewStringEdit({ ref, expectedRevision, value }) {
    this.#checkEditRevision(expectedRevision);
    if (typeof value !== 'string') throw new StructuredIssue('draft-type', 'Enter a JSON string.');
    const line = await this.#target(ref);
    this.#checkEditRevision(expectedRevision);
    if (line.state !== 'valid') throw new StructuredIssue('record-edit-unreadable', 'Replace the full line with valid JSON before editing fields.');
    const before = atPath(line.value, canonicalPath(line.value, ref.path));
    if (typeof before !== 'string') throw new StructuredIssue('draft-type', 'The selected value is not a JSON string.');
    await this.#prepareEdit(ref, { action: 'set', text: JSON.stringify(value) });
    this.#checkEditRevision(expectedRevision);
    return { before, after: value };
  }
  async edit({ ref, edit, expectedRevision }) {
    const guarded = expectedRevision !== undefined;
    if (guarded) this.#checkEditRevision(expectedRevision);
    const preparation = this.#prepareEdit(ref, edit);
    const plan = this.mode === 'lines' ? await preparation : preparation;
    if (guarded) this.#checkEditRevision(expectedRevision);
    let { target } = plan;
    const before = refAt(ref.path, ref.row);
    const renamed = edit.action === 'rename' ?
      { before, after: refAt([...ref.path.slice(0, -1), edit.name], ref.row) } : null;
    this.#commitEdit(renamed ? { ...plan.change, renamed } : plan.change);
    this.cancelSearch();
    const deleting = edit.action === 'remove';
    const rowRemoved = deleting && this.mode === 'lines' && !ref.path.length;
    if (rowRemoved && this.#body.count) {
      const near = this.#body.isVisible(ref.row + 1) ? ref.row + 1 :
        this.#body.rowAt(Math.min(this.#physicalLinePosition(ref.row), this.#body.count - 1));
      target = refAt([], near);
    }
    if (!target && !rowRemoved) {
      target = deleting ? refAt(ref.path.slice(0, -1), ref.row) : renamed?.after ?? before;
    }
    const { action, name, text, placement, target: destination } = edit;
    this.#recordRecovery('edit', { ref: before, edit: {
      action, name, text, placement, target: destination && refAt(destination.path, destination.row),
    } });
    const info = this.#change();
    const { removedBranch, movedBranch } = plan.change;
    if (movedBranch) return { info: { ...info, movedBranch }, target };
    return { info: removedBranch ? { ...info, removedBranch } : info, target };
  }
  #stepHistory(action) {
    this.cancelSearch();
    const change = this.#history[action]();
    this.#recordRecovery(action);
    const info = this.#change();
    const removed = change?.removedBranch;
    if (removed && action === 'redo') return { ...info, removedBranch: removed };
    if (removed && Number.isSafeInteger(removed.path.at(-1))) return { ...info, restoredBranch: removed };
    if (change?.movedBranch) {
      const { from, to } = change.movedBranch;
      return { ...info, movedBranch: action === 'undo' ? { from: to, to: from } : { from, to } };
    }
    const renamed = change?.renamed;
    if (!renamed) return info;
    const { before, after } = renamed;
    return { ...info, renamedBranch: action === 'undo' ? { from: after, to: before } : { from: before, to: after } };
  }
  undo() { return this.#stepHistory('undo'); }
  redo() { return this.#stepHistory('redo'); }
  export(_options, progress) {
    if (this.mode === 'lines') return this.#body.exportBlob(progress);
    if (this.#history.original) return this.#file;
    return new Blob([formatEditedJson(this.#body.value, this.#body.layout)], { type: 'application/json' });
  }
  markSaved({ revision }) {
    if (revision === this.#revision && this.#history.state.dirty) {
      this.#history.markSaved();
      this.#recordRecovery('markSaved');
    }
    return this.info;
  }
}

async function* branchRecords(value, expand, check, projection) {
  if (!expand) { yield { value, state: 'valid' }; return; }
  const { count, key } = projection ?? members(value);
  for (let offset = 0; offset < count; offset += 256) {
    check();
    const end = Math.min(count, offset + 256);
    for (let position = offset; position < end; position++) {
      const name = key(position);
      yield { key: name, value: value[name], state: 'valid' };
    }
    await yieldToWorker();
  }
}

function packRow(row, ref, columns, summaries = false) {
  return { ref, key: row.key, state: row.state, message: row.message, issue: row.issue, ...(row.syntax && { syntax: row.syntax }),
    reading: summaries && row.state === 'valid' ? readingSummary(row.value) : undefined,
    cells: row.state === 'valid' ? columns.map((column) => tableCell(row.value, column.path)) : [] };
}

function prepareLineSort(row, columns, sort) {
  const cell = row.state === 'valid' ? atPath(row.value, sort.path) : undefined;
  return { cell: recordOrderValue(cell), packed: packRow(row, refAt([], row.key), columns) };
}

function sortByCell(rows, sort) {
  const compare = relativeRecordOrder(sort.desc);
  return rows.sort((a, b) => compare(a.cell, b.cell));
}
