import { sha256 } from './reviewExchange.js';

export const maxRepositoryQuoteFileBytes = 256 * 1024;

const normalizeLineEndings = (text) => text.replace(/\r\n/gu, '\n');
const nonText = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u;

export async function compareRepositoryQuote(file, { fromLine, toLine }, quote) {
  if (file.size > maxRepositoryQuoteFileBytes) return { status: 'size' };
  const expected = typeof quote === 'string' && normalizeLineEndings(quote).trim();
  if (!expected || nonText.test(expected)) return { status: 'unsupported' };
  if (!Number.isSafeInteger(fromLine) || !Number.isSafeInteger(toLine) || fromLine < 1 || toLine < fromLine) {
    return { status: 'range' };
  }

  let bytes;
  let source;
  try {
    bytes = await file.arrayBuffer();
    if (bytes.byteLength > maxRepositoryQuoteFileBytes) return { status: 'size' };
    source = normalizeLineEndings(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { status: 'unsupported' };
  }
  if (nonText.test(source)) return { status: 'unsupported' };
  const lines = source ? source.split('\n') : [];
  if (source.endsWith('\n')) lines.pop();
  if (toLine > lines.length) return { status: 'range' };

  const excerpt = lines.slice(fromLine - 1, toLine).join('\n').trim();
  return { status: excerpt === expected ? 'match' : 'mismatch', sha256: await sha256(bytes) };
}
