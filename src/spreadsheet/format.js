import {
  bomlessTsvEncoding, consistentDelimiter, delimitedCellTextLimit, delimitedSampleBytes,
  hasRepeatedColumnCount, quotedRecordDelimiter, sampledRecordWidths, sniffDelimiter,
} from '../shared/tabular.js';
import { legacyWorksheetEncodings } from './legacy-encoding.js';
import { worksheetIssue } from './diagnostics.js';

export const bookFormat = (name) => /\.(xlsx|xlsm|xls|csv|tsv)$/i.exec(name)?.[1].toLowerCase();
export const workbookInputBytes = 96 * 1024 * 1024;
export const workbookInputAccept = '.xlsx,.csv,.tsv';
export const isWorkbookInput = (file) => ['xlsx', 'csv', 'tsv'].includes(bookFormat(file.name));
export const worksheetPdfLimits = { rows: 1000, columns: 24, cells: 12000, characters: 160 };
export const worksheetCsvSampleBytes = delimitedSampleBytes;
export { worksheetSourceEncodings } from './legacy-encoding.js';
const csvSeparators = ['\t', ',', ';'];
const csvSniffOptions = { skipLeadingEmptyRows: true };
// A UTF-16 quote can occupy four bytes when doubled inside a quoted field.
const delimitedLookaheadBytes = 4 * delimitedCellTextLimit + worksheetCsvSampleBytes;
const jsonContainerStart = /^\s*[\[{]/u;

export async function workbookFileFormat(file) {
  const format = bookFormat(file.name);
  if (format || !/\.txt$/iu.test(file.name) || file.size % 2) return format;
  const bytes = new Uint8Array(await file.slice(0, worksheetCsvSampleBytes).arrayBuffer());
  const { encoding } = worksheetDelimitedEncoding(bytes, 'txt', file.size);
  if (encoding === 'utf-8') return undefined;
  let complete = bytes.length === file.size;
  let text;
  let widths;
  let extended = false;
  try {
    const decoder = new TextDecoder(encoding, { fatal: true });
    text = decoder.decode(bytes, { stream: !complete });
    widths = sampledRecordWidths(text, '\t', complete);
    // A UTF-16 field can cross the ordinary sample. Try a smaller extension first.
    let read = bytes.length;
    for (const end of [4 * worksheetCsvSampleBytes, delimitedLookaheadBytes]) {
      if (complete || widths?.length !== 0 || jsonContainerStart.test(text)) break;
      const rest = await file.slice(read, end).arrayBuffer();
      read += rest.byteLength;
      complete = read === file.size;
      text += decoder.decode(rest, { stream: !complete });
      if (jsonContainerStart.test(text)) return undefined;
      widths = sampledRecordWidths(text, '\t', complete);
      extended = true;
    }
  } catch { return undefined; }
  if (text.includes('\0') || !widths?.length || widths[0] <= 1 || widths.some((width) => width !== widths[0])) return undefined;
  if (extended || jsonContainerStart.test(text)) {
    // Keep a UTF-16 JSON or JSONL document in the normal text intake path.
    const firstLine = text.trimStart().split(/[\r\n]/u, 1)[0];
    for (const body of [firstLine, text]) {
      try { JSON.parse(body); return undefined; }
      catch { /* A tabular row can start with a bracket too. */ }
    }
  }
  return 'tsv';
}

export function worksheetDelimitedEncoding(bytes, format, fileSize, languages) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', writeBom: true };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', writeBom: true };
  const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const inferred = format === 'tsv' && !utf8Bom ? bomlessTsvEncoding(bytes, fileSize) : undefined;
  if (inferred === 'unclear') throw worksheetIssue('workbook-tsv-encoding',
    'The TSV byte order is unclear. Save a UTF-8 copy or a UTF-16 copy with a byte-order mark, then reopen it.');
  if (inferred) return { encoding: inferred, writeBom: false };
  // Never reinterpret a file with an explicit Unicode signature.
  return { encoding: 'utf-8', writeBom: true, fallback: utf8Bom ? [] : legacyWorksheetEncodings(bytes, fileSize, languages) };
}

function quotedCsvSeparator(sample, complete) {
  const line = /^"sep=([\t,;])"(?:\r\n?|\n)/u.exec(sample);
  if (!line) return undefined;
  const separator = line[1];
  // A quoted declaration is a literal cell. It may still help detect the separator.
  const body = sample.slice(line[0].length);
  const widths = sampledRecordWidths(body, separator, complete);
  if (!widths || widths.length < 2 || widths[0] <= 1 || widths.some((width) => width !== widths[0])) return undefined;
  const ambiguous = csvSeparators.some((other) => other !== separator && hasRepeatedColumnCount(sampledRecordWidths(body, other, complete)));
  return ambiguous ? undefined : separator;
}

function inspectCsvDirective(sample, complete, includeIncompleteFirstRecord = false) {
  const directive = /^sep=([\t,;])(?:\r\n?|\n)/iu.exec(sample);
  if (!directive) return undefined;
  const [line, separator] = directive;
  const body = sample.slice(line.length);
  const widths = sampledRecordWidths(body, separator, complete, {
    // The workbook keeps an inner BOM as field text, while the generic sample strips it.
    includeIncompleteFirstRecord: includeIncompleteFirstRecord && !body.startsWith('\uFEFF'),
  });
  return {
    layout: { separator, contentOffset: line.length },
    confirmed: widths?.some((width) => width > 1),
    incomplete: !complete && widths?.length === 0,
    firstWidth: widths?.[0],
  };
}

function sampledCsvLayout(prefix, encoding, fileSize, decoded) {
  const sample = new TextDecoder(encoding).decode(prefix);
  const complete = prefix.length === fileSize;
  const directive = inspectCsvDirective(sample, complete);
  if (directive?.confirmed) return directive.layout;
  // The directive can be complete while the first logical data record crosses the sample.
  if (directive?.incomplete) return undefined;
  const separator = inferredCsvSeparator(sample, complete, decoded);
  return separator ? { separator, contentOffset: 0 } : undefined;
}

function longCsvLayout(buffer, encoding, fileSize, decoded) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, delimitedLookaheadBytes));
  const complete = bytes.byteLength === fileSize;
  const sample = bytes.byteLength === buffer.byteLength && decoded !== undefined ? decoded :
    new TextDecoder(encoding).decode(bytes, { stream: !complete });
  const directive = inspectCsvDirective(sample, complete, true);
  if (directive?.firstWidth > 1) return directive.layout;
  const guess = sniffDelimiter(sample, ',', { ...csvSniffOptions, sampleLength: sample.length });
  const separator = quotedCsvSeparator(sample, complete) ??
    quotedRecordDelimiter(sample, complete, { sampleLength: sample.length }) ??
    consistentDelimiter(sample, guess, complete) ?? guess;
  return { separator, contentOffset: 0 };
}

export function worksheetCsvLayout(buffer, encoding, fileSize, decoded) {
  const prefix = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, worksheetCsvSampleBytes));
  return sampledCsvLayout(prefix, encoding, fileSize, decoded) ?? longCsvLayout(buffer, encoding, fileSize, decoded);
}

export async function worksheetCsvPreviewLayout(file, prefix, encoding) {
  const layout = sampledCsvLayout(prefix, encoding, file.size);
  if (layout) return layout;
  const bytes = await file.slice(0, delimitedLookaheadBytes).arrayBuffer();
  return longCsvLayout(bytes, encoding, file.size);
}

function inferredCsvSeparator(sample, complete, decoded) {
  const declared = quotedCsvSeparator(sample, complete);
  if (declared) return declared;
  const first = sniffDelimiter(sample, null, csvSniffOptions);
  const guess = first ?? ',';
  const records = sample.replace(/^\uFEFF?[\r\n]+/u, '');
  const quoted = quotedRecordDelimiter(records, complete, { pending: null });
  if (quoted) return quoted;
  // Embedded lines inside a clipped quote can look like a different
  // table. Count only records completed before the first unconfirmed quote.
  const whole = quoted === null ? records.slice(0, records.indexOf('"')) : records;
  const original = sampledRecordWidths(whole, guess, complete);
  if (!complete && original?.length < 3 && !hasRepeatedColumnCount(original)) return undefined;
  const previous = !complete && decoded !== undefined ? sniffDelimiter(decoded, ',', csvSniffOptions) : guess;
  if (guess !== previous) return previous;
  return consistentDelimiter(whole, guess, complete, original) ?? (quoted === null ? undefined : guess);
}

export function worksheetCsvSeparator(buffer, encoding, fileSize, decoded) {
  return worksheetCsvLayout(buffer, encoding, fileSize, decoded).separator;
}
