import { PDFDict, PDFName, PDFNumber, PDFObjectParser, PDFRawStream } from 'pdf-lib';

const name = PDFName.of;
const encoder = new TextEncoder();
const decoder = new TextDecoder('latin1');
const trailerKeyword = encoder.encode('trailer');
const crossReferenceHeader = /^(xref(?=\s)|\d+\s+\d+\s+obj\b)/u;
const headerSearchLimit = 1024;

function readClassicTrailer(bytes, context) {
  const parser = PDFObjectParser.forBytes(bytes, context);
  while (!parser.bytes.done()) {
    parser.skipWhitespaceAndComments();
    if (parser.matchKeyword(trailerKeyword)) return parser.parseObject();
    parser.skipLine();
  }
  return null;
}

function readCrossReference(bytes, offset, terminal, context) {
  if (offset >= terminal) return null;
  const header = crossReferenceHeader.exec(decoder.decode(bytes.subarray(offset, offset + 48)));
  if (!header) return null;
  const stream = header[0] !== 'xref';
  const section = bytes.subarray(offset + header[0].length, terminal);
  try {
    const parsed = stream ? PDFObjectParser.forBytes(section, context).parseObject() : readClassicTrailer(section, context);
    const dictionary = stream && parsed instanceof PDFRawStream && parsed.dict.lookup(name('Type')) === name('XRef') ?
      parsed.dict : !stream && parsed instanceof PDFDict ? parsed : null;
    const size = dictionary?.lookup(name('Size'), PDFNumber)?.asNumber();
    return Number.isSafeInteger(size) && size > 0 ? { stream, size } : null;
  } catch {
    return null;
  }
}

export function readPreviousCrossReference(bytes, context) {
  const ending = bytes.subarray(-4096);
  const tail = decoder.decode(ending);
  const footer = /(?:^|[\r\n])startxref\s+(\d+)\s+%%EOF\s*$/u.exec(tail);
  const previous = Number(footer?.[1]);
  if (!Number.isSafeInteger(previous) || previous <= 0 || previous >= bytes.length) {
    throw new Error('The PDF cross-reference offset could not be read.');
  }
  const terminal = bytes.length - ending.length + footer.index;
  const prefixLength = decoder.decode(bytes.subarray(0, headerSearchLimit + 8)).search(/%PDF-\d\.\d\b/u);
  const fromHeader = prefixLength > 0 && prefixLength < headerSearchLimit ?
    readCrossReference(bytes, previous + prefixLength, terminal, context) : null;
  const reference = fromHeader ?? readCrossReference(bytes, previous, terminal, context);
  if (!reference) {
    throw new Error('The PDF cross-reference section could not be read.');
  }
  return { previous, offsetOrigin: fromHeader ? prefixLength : 0,
    stream: reference.stream, size: Math.max(reference.size, context.largestObjectNumber + 1) };
}
