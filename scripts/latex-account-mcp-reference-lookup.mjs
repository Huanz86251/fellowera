import { createHash } from 'node:crypto';
import { texEscape } from '../src/latex/authoring.js';
import { bibliographyPlainText, bibliographyTextParts } from '../src/latex/bibliographyText.js';

export const maxMcpReferenceBibtexBytes = 1_536;
const responseByteLimit = 256 * 1024;
const lookupTimeoutMs = 5_000;
const crossrefWorks = 'https://api.crossref.org/works/';
const doiPattern = /^10\.[0-9]{4,9}(?:\.[0-9]+)*\/[a-z0-9._;()/:<>\[\]+!,=@*&'~-]+$/i;
const doiUrlPattern = /^https:\/\/doi\.org\/([^?#\s\\]+)$/i;
const types = new Map([
  ['journal-article', 'article'], ['book', 'book'], ['edited-book', 'book'], ['monograph', 'book'],
  ['book-chapter', 'incollection'], ['book-section', 'incollection'], ['proceedings-article', 'inproceedings'],
  ['proceedings', 'proceedings'],
]);
const jatsTags = new Map([['italic', 'i'], ['bold', 'b'], ['sc', 'sc'], ['sup', 'sup'], ['sub', 'sub']]);
const messages = {
  'reference-doi-input': 'Enter a DOI or an HTTPS doi.org link.',
  'reference-doi-not-found': 'Crossref has no record for this DOI.',
  'reference-doi-unavailable': 'Crossref could not provide usable DOI metadata. Try again or supply a BibTeX entry.',
};

function failure(code) {
  return Object.assign(new Error(messages[code]), { code });
}

export function normalizeReferenceDoi(input) {
  if (typeof input !== 'string' || input.length > 2_048) throw failure('reference-doi-input');
  const source = input.trim();
  const url = doiUrlPattern.exec(source);
  let doi = source;
  if (url) {
    try { doi = decodeURIComponent(url[1]); }
    catch { throw failure('reference-doi-input'); }
  }
  if (doi.length > 512 || !doiPattern.test(doi) || /[\s\p{Cc}]|\/(?:\.{1,2})(?:\/|$)/u.test(doi)) {
    throw failure('reference-doi-input');
  }
  return doi.toLowerCase();
}

function plainText(value) {
  if (Array.isArray(value)) value = value.find(item => typeof item === 'string' && item.trim());
  if (typeof value !== 'string' || !value.isWellFormed()) return '';
  // Convert known inline JATS tags to the inert bibliography text representation.
  const markup = value.replace(/<(\/?)jats:(italic|bold|sc|sup|sub)(?=[\s>])/gi,
    (_, close, tag) => '<' + close + jatsTags.get(tag.toLowerCase()));
  return bibliographyPlainText(bibliographyTextParts(markup)).replace(/[\p{Cc}\s]+/gu, ' ').trim();
}

function literal(value) {
  return texEscape(value).replace(/\\[{}]/g, brace => brace === '\\{' ? '\\textbraceleft{}' : '\\textbraceright{}');
}

function people(value) {
  if (!Array.isArray(value)) return '';
  const namePart = text => /,|\band\b/i.test(text) ? '{' + literal(text) + '}' : literal(text);
  return value.map(person => {
    const family = plainText(person?.family), given = plainText(person?.given);
    if (family && given) return namePart(family) + ', ' + namePart(given);
    const label = plainText(person?.name) || family || given;
    return label ? '{' + literal(label) + '}' : '';
  }).filter(Boolean).join(' and ');
}

function yearOf(work) {
  return [work.published, work['published-print'], work['published-online'], work.issued]
    .map(date => date?.['date-parts']?.[0]?.[0]).find(year => Number.isInteger(year) && year >= 1 && year <= 9999);
}

function citationKey(work, doi, year) {
  const family = plainText(work.author?.[0]?.family || work.editor?.[0]?.family);
  const stem = family.normalize('NFKD').replace(/[^a-z0-9]/gi, '').slice(0, 24) || 'ref';
  const suffix = createHash('sha256').update(doi).digest('hex').slice(0, 12);
  return stem + (year ?? '') + '-' + suffix;
}

function formatBibtex(work, doi) {
  const title = literal(plainText(work.title));
  if (!title) throw failure('reference-doi-unavailable');
  const type = types.get(work.type) ?? 'misc';
  const year = yearOf(work);
  const author = people(work.author), editor = people(work.editor);
  const container = literal(plainText(work['container-title']) || plainText(work['short-container-title']));
  const publisher = literal(plainText(work.publisher));
  const essential = { title: '{' + title + '}', author, editor: !author || type === 'book' ? editor : '', year,
    journal: type === 'article' ? container : '',
    booktitle: type === 'inproceedings' || type === 'incollection' ? container : '',
    publisher: type === 'book' || type === 'incollection' ? publisher : '', doi };
  const pages = plainText(work.page).replace(/(\d)\s*[-–—]\s*(?=\d)/g, '$1--');
  const optional = {
    volume: literal(plainText(work.volume)), number: literal(plainText(work.issue)), pages: literal(pages),
    eid: !pages ? literal(plainText(work['article-number'])) : '',
    publisher: !essential.publisher && type !== 'article' ? publisher : '',
    editor: author && !essential.editor ? editor : '',
    isbn: literal(plainText(work.ISBN)), issn: literal(plainText(work.ISSN)),
  };
  const fieldLine = ([key, value]) => '  ' + key + ' = {' + value + '},\n';
  let entry = '@' + type + '{' + citationKey(work, doi, year) + ',\n' +
    Object.entries(essential).filter(([, value]) => value).map(fieldLine).join('');
  if (Buffer.byteLength(entry) + 2 > maxMcpReferenceBibtexBytes) throw failure('reference-doi-unavailable');
  for (const field of Object.entries(optional)) {
    if (!field[1]) continue;
    const line = fieldLine(field);
    if (Buffer.byteLength(entry + line) + 2 <= maxMcpReferenceBibtexBytes) entry += line;
  }
  return entry + '}\n';
}

async function readMetadata(body, signal) {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const bytes = new Uint8Array(responseByteLimit);
    let offset = 0;
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength === 0 || offset + value.byteLength > bytes.byteLength) {
        throw failure('reference-doi-unavailable');
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    signal.throwIfAborted();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function fetchMetadata(doi, fetcher, signal) {
  const path = encodeURIComponent(doi).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
  const response = await fetcher(crossrefWorks + path, {
    method: 'GET', redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' }, signal,
  });
  const { body } = response;
  try {
    signal.throwIfAborted();
    if (!response.redirected && response.status === 404) return undefined;
    const contentType = response.headers.get('content-type');
    const length = response.headers.get('content-length');
    if (response.redirected || response.status !== 200 || !body || !/^application\/json(?:\s*;|$)/i.test(contentType) ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) > responseByteLimit))) {
      throw failure('reference-doi-unavailable');
    }
    return await readMetadata(body, signal);
  } finally {
    if (body) void body.cancel().catch(() => {});
  }
}

export async function resolveMcpReferenceDoi(input, { fetcher = globalThis.fetch, signal } = {}) {
  const doi = normalizeReferenceDoi(input);
  const deadline = AbortSignal.timeout(lookupTimeoutMs);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  if (active.aborted) throw failure('reference-doi-unavailable');
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(failure('reference-doi-unavailable'));
    active.addEventListener('abort', abort, { once: true });
  });
  let result;
  try {
    result = await Promise.race([fetchMetadata(doi, fetcher, active), cancelled]);
  } catch {
    throw failure('reference-doi-unavailable');
  } finally {
    active.removeEventListener('abort', abort);
  }
  if (result === undefined) throw failure('reference-doi-not-found');
  try {
    if (result?.status !== 'ok' || normalizeReferenceDoi(result.message?.DOI) !== doi) throw failure('reference-doi-unavailable');
    return { bibtex: formatBibtex(result.message, doi) };
  } catch {
    throw failure('reference-doi-unavailable');
  }
}
