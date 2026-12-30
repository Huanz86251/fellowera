import { Cite } from '@citation-js/core';
import '@citation-js/plugin-ris';
import { texEscape } from './authoring.js';
import { bibliographyEntryDetails, citationDetails, readBibliography } from './bibliographyMetadata.js';
import { bibliographyKeys, bibtexBlocks, bibtexKeyList } from './bibtexEntries.js';
import { textByteLimit } from './project.js';
import { doiValue, normalizeDoi } from './bibliographyPlan.js';
import { bibliographyPlainText, bibliographyTextParts } from './bibliographyText.js';

export const bibliographyEntryLimit = 1000;
const referenceFields = new Set(['crossref', 'xref', 'xdata', 'entryset', 'related', 'ids']);
const plain = (value) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const text = (value) => bibliographyPlainText(bibliographyTextParts(plain(value)));
const recordObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function sourceFormat(name) {
  if (/\.(?:bib|bibtex)$/i.test(name)) return 'bibtex';
  if (/\.ris$/i.test(name)) return 'ris';
  if (/\.json$/i.test(name)) return 'csl';
  throw new Error('Choose a BibTeX (.bib), RIS (.ris) or CSL JSON (.json) file.');
}

function readSource(bytes) {
  if (bytes.byteLength > textByteLimit) throw new Error('The reference file exceeds 2 MiB.');
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n'); }
  catch { throw new Error('Choose a UTF-8 reference file.'); }
  if (/[\u0000-\u0008\u000b-\u001f]/.test(source)) throw new Error('Choose a UTF-8 reference file.');
  if (!source.trim()) throw new Error('The reference file is empty.');
  return source;
}

// RIS uses YYYY/MM/DD/other with empty components. Some exporters use
// Y1 instead of PY. Do not let a missing month turn a day into a month.
function risPublication(record, fallback) {
  const raw = record.DA?.[0] || record.PY?.[0] || record.Y1?.[0];
  const match = /^(\d{4})\/(\d{0,2})(?:\/(\d{0,2})(?:\/.*)?)?$/.exec(raw ?? '')
    ?? /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(raw ?? '');
  if (!match) return fallback;
  const [year, month, day] = match.slice(1).map(Number);
  const parts = [year];
  if (month) parts.push(month);
  if (month && day) parts.push(day);
  return { 'date-parts': [parts] };
}

// Citation.js can discard an array in a scalar field, even for two identical
// titles. Authors, editors, abstracts, notes, links and keywords are lists.
const risScalars = new Set([
  'ID', 'DO', 'TI', 'T1', 'T2', 'T3', 'BT', 'JO', 'JF', 'JA', 'J2', 'C3',
  'VL', 'IS', 'SP', 'EP', 'SE', 'M1', 'SV', 'PY', 'Y1', 'DA', 'PB', 'CY', 'ET',
]);

function collapseRisScalars(record, problem) {
  for (const [key, values] of Object.entries(record)) {
    if (values.length === 1 || !risScalars.has(key)) continue;
    const distinct = [...new Set(values.filter(Boolean))];
    if (distinct.length <= 1) {
      record[key] = [distinct[0] ?? ''];
      continue;
    }
    if (key === 'DO') {
      const doi = normalizeDoi(distinct[0]);
      if (doi && distinct.every(value => normalizeDoi(value) === doi)) {
        record.DO = [distinct[0]];
        continue;
      }
    }
    if (['DO', 'ID', 'TI', 'T1'].includes(key)) throw problem('This record contains conflicting ' + key + ' fields.');
  }
}

// A proceedings volume can carry a book number and a series number. Only
// override the converter's field when the individual check digit agrees.
function serialField(value) {
  const digits = value.replace(/[ -]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(digits) && !digits.startsWith('9790')) {
    const sum = [...digits].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
    if (sum % 10 === 0) return 'ISBN';
  } else if (/^(?:\d{7}|\d{9})[\dX]$/.test(digits)) {
    const sum = [...digits].reduce((total, digit, index) =>
      total + (digit === 'X' ? 10 : Number(digit)) * (digits.length - index), 0);
    if (sum % 11 === 0) return digits.length === 8 ? 'ISSN' : 'ISBN';
  }
}

function risSerials(record, entry) {
  if (!record.SN) return;
  const fallback = entry.ISBN ? 'ISBN' : entry.ISSN ? 'ISSN' : '';
  // Reports and patents use SN for other identifiers.
  if (!fallback && record.TY[0] !== 'CPAPER') return;
  const numbers = { ISBN: [], ISSN: [] };
  for (const value of record.SN) {
    const field = serialField(value) || fallback;
    if (field) numbers[field].push(value);
  }
  Object.assign(entry, numbers);
}

function risRecords(source) {
  const records = [];
  let record, tag, lineNo = 0;
  for (const line of source.split('\n')) {
    ++lineNo;
    if (!line.trim()) continue;
    const field = /^([A-Z][A-Z0-9])\s{2}-[ \t]*(.*)$/.exec(line.trimStart());
    const problem = (reason) => new SyntaxError('RIS line ' + lineNo + ': ' + reason);
    if (field?.[1] === 'TY') {
      if (record || !field[2].trim()) throw problem('Expected the preceding record to end with ER and this record to have a type.');
      record = { TY: [field[2].trim().toUpperCase().replace(/^JOURN$/, 'JOUR')] };
      tag = 'TY';
    } else if (field?.[1] === 'ER') {
      if (!record) throw problem('Expected a TY field before ER.');
      collapseRisScalars(record, problem);
      const input = Object.fromEntries(Object.entries(record).map(([key, values]) => [key, values.length === 1 ? values[0] : values]));
      // Chapters and conference papers can use ED for editors and BT for the parent volume.
      const conference = input.TY === 'CPAPER' || input.TY === 'CONF';
      const contribution = conference || input.TY === 'CHAP' || input.TY === 'ECHAP';
      // Citation.js uses different editor tags for each book type. ED is a fallback.
      if (input.ED) {
        if ((contribution || input.TY === 'EBOOK') && !input.A2) input.A2 = input.ED;
        if (input.TY === 'BOOK' && !input.A3) input.A3 = input.ED;
        if (input.TY === 'EDBOOK' && !input.AU) input.AU = input.ED;
      }
      const [entry] = new Cite(input, { forceType: '@ris/record', generateGraph: false }).data;
      // Citation.js strips the resolver host but keeps the query and fragment.
      // Decode the original URL so DOI matching and saving use the same identifier.
      if (entry && typeof input.DO === 'string' && /^https?:\/\//i.test(input.DO)) {
        const doi = doiValue(input.DO);
        // Keep escapes if decoding would break a literal BibTeX field.
        if (normalizeDoi(doi) && !/[{}\\\p{Cc}]/u.test(doi)) entry.DOI = doi;
      }
      if (!entry || !(entry.title || entry.author?.length || entry.DOI)) throw problem('Expected a title, author or DOI in this record.');
      risSerials(record, entry);
      // Without TI or T1, BT can supply the work's own title. Citation.js maps
      // a conference's T2 to the event name, which BibTeX can use if BT is absent.
      if (contribution && (input.TI || input.T1) && !entry['container-title']) {
        entry['container-title'] = record.BT?.[0] || (conference ? record.T2?.[0] : undefined);
      }
      records.push({ ...entry, issued: risPublication(record, entry.issued), id: record.ID?.[0] || '' });
      if (records.length > bibliographyEntryLimit) throw problem('Import at most 1,000 records at a time.');
      record = null;
    } else if (!record) throw problem('Expected TY to begin a record.');
    else if (field) {
      tag = field[1];
      (record[tag] ??= []).push(field[2].trimEnd());
    } else record[tag][record[tag].length - 1] += ' ' + line.trim();
  }
  if (record) throw new SyntaxError('RIS line ' + lineNo + ': The final record has no ER field.');
  return records;
}

function cslRecords(source) {
  const value = JSON.parse(source);
  const entries = Array.isArray(value) ? value : [value];
  if (entries.length > bibliographyEntryLimit) throw new Error('Import at most 1,000 records at a time.');
  for (const [index, entry] of entries.entries()) {
    if (!recordObject(entry) || typeof entry.type !== 'string' || !/^[a-z][a-z0-9-]*$/i.test(entry.type) ||
      !(text(entry.title) || normalizeDoi(entry.DOI) || Array.isArray(entry.author) && entry.author.some((author) => plain(author?.family || author?.literal)))) {
      throw new SyntaxError('CSL JSON item ' + (index + 1) + ': Expected a CSL type and a title, author or DOI.');
    }
  }
  return entries;
}

const richCommands = { bold: '\\textbf', italic: '\\emph', smallcaps: '\\textsc', sup: '\\textsuperscript', sub: '\\textsubscript', span: '' };
const literalCharacters = { '\\{': '\\textbraceleft{}', '\\}': '\\textbraceright{}', '<': '\\textless{}', '>': '\\textgreater{}' };

function texTextParts(parts) {
  return parts.map((part) => {
    if (typeof part !== 'string') return richCommands[part.style] + '{' + texTextParts(part.children) + '}';
    if (!part.trim()) return part ? ' ' : '';
    const escaped = texEscape(part).replace(/\\[{}]|[<>]/g, (value) => literalCharacters[value]);
    return (/^\s/.test(part) ? ' ' : '') + escaped + (/\s$/.test(part) ? ' ' : '');
  }).join('');
}

const texLiteral = (value) => texTextParts(bibliographyTextParts(plain(value))).trim();
const accents = (value) => value.normalize('NFKD').replace(/\p{M}/gu, '').match(/[A-Za-z0-9]+/g) || [];
const abbreviate = (entry) => (accents(text(entry.author?.[0]?.family || entry.author?.[0]?.literal))[0] || 'ref')
  + (citationDetails(entry).year.match(/^-?\d{1,4}$/)?.[0] ?? '')
  + (accents(text(entry.title)).find((word) => word.length >= 3 && !/^(the|and|for|with)$/i.test(word)) || '');
const bibtexTypes = {
  'article-journal': 'article', 'article-magazine': 'article', 'article-newspaper': 'article',
  book: 'book', chapter: 'incollection', 'paper-conference': 'inproceedings',
  report: 'techreport', manuscript: 'unpublished', pamphlet: 'booklet',
};

function thesisType(genre) {
  if (/\bmaster\b|\bmsc\b|\bm\.sc\b|\bmphil\b|硕士|碩士/i.test(genre)) return 'mastersthesis';
  if (/\bph\.?\s*d\b|\bdphil\b|\bdoctor(?:al|ate)\b|博士/i.test(genre)) return 'phdthesis';
  return 'misc';
}

// BibTeX uses commas to separate name parts and a standalone "and" to start a new person.
const namePart = (value) => /,|(?:^|\s)and(?:\s|$)/iu.test(value) ? '{' + value + '}' : value;

function names(people) {
  if (!Array.isArray(people)) return '';
  return people.map((person) => {
    if (!recordObject(person)) return '';
    const family = texLiteral(person.family);
    if (person.literal || !family) {
      const label = texLiteral(person.literal || person.given);
      return label ? '{' + label + '}' : '';
    }
    const last = [texLiteral(person['non-dropping-particle']), family].filter(Boolean);
    const given = [texLiteral(person.given), texLiteral(person['dropping-particle'])].filter(Boolean);
    const suffix = texLiteral(person.suffix);
    // An empty given name after a suffix is a trailing comma in BibTeX.
    if (!given.length) return '{' + [last.join(' '), suffix].filter(Boolean).join(person['comma-suffix'] ? ', ' : ' ') + '}';
    // Keep particles outside protected words so styles can use both initials in labels.
    return [last.map(namePart).join(' '), namePart(suffix), given.map(namePart).join(' ')].filter(Boolean).join(', ');
  }).filter(Boolean).join(' and ');
}

function urlField(value) {
  const url = plain(value);
  if (!/^https?:\/\//i.test(url) || /\s/.test(url)) return '';
  return url.replace(/[{}\\]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function publicationFields(entry, details) {
  // Only emit a single calendar date. Do not collapse a range to its first day.
  if (entry.issued?.['date-parts']?.length !== 1) return {};
  const parts = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(details.date);
  if (!parts) return {};
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3] ?? 1);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return {};
  return { month: monthNames[month - 1], date: details.date };
}

function mappedRecord(entry, format) {
  const thesis = entry.type === 'thesis';
  const genre = texLiteral(entry.genre);
  const type = thesis ? thesisType(text(entry.genre)) : Object.hasOwn(bibtexTypes, entry.type) ? bibtexTypes[entry.type] : 'misc';
  const details = citationDetails(entry);
  const institution = texLiteral(entry.publisher);
  const year = details.year;
  const publication = publicationFields(entry, details);
  details.date = publication.date ?? '';
  const title = texLiteral(entry.title);
  const volume = texLiteral(entry.volume);
  const series = ['book', 'incollection', 'inproceedings'].includes(type) ? texLiteral(entry['collection-title']) : '';
  // Standard BibTeX styles accept a series number or a volume, never both.
  const number = texLiteral(entry.issue) || texLiteral(entry.number) || (series && !volume ? texLiteral(entry['collection-number']) : '');
  // Citation.js keeps some repeated RIS tags as arrays. Escape each item separately.
  const values = (value) => format === 'ris' && Array.isArray(value) ? value : [value];
  const literals = (value) => values(value).map(texLiteral).filter(Boolean).join('; ');
  // BibTeX has one URL field. Preserve other links as literal text in the note.
  const [url, ...otherUrls] = new Set(values(entry.URL).map(urlField).filter(Boolean));
  const fields = {
    title: title && '{' + title + '}',
    author: names(entry.author), editor: names(entry.editor), year: /^\d{1,4}$/.test(year) ? year : '',
    ...publication,
    [type === 'article' ? 'journal' : 'booktitle']: texLiteral(entry['container-title']),
    publisher: thesis || type === 'techreport' ? '' : institution,
    school: thesis && type !== 'misc' ? institution : '',
    type: thesis && type !== 'misc' ? genre : '',
    howpublished: thesis && type === 'misc' ? [genre || 'Thesis', institution].filter(Boolean).join(', ') : '',
    institution: type === 'techreport' ? institution : '',
    address: texLiteral(entry['publisher-place'] || entry['event-place']),
    volume, number, series, edition: texLiteral(entry.edition),
    chapter: type === 'incollection' ? texLiteral(entry['chapter-number']) : '',
    pages: texLiteral(entry.page).replace(/(\d)[–-](?=\d)/g, '$1--'),
    doi: /^[^\s{}\\]+$/.test(doiValue(entry.DOI)) ? doiValue(entry.DOI) : '',
    url, isbn: literals(entry.ISBN), issn: literals(entry.ISSN),
    abstract: literals(entry.abstract), keywords: texLiteral(entry.keyword),
    note: [literals(entry.note), ...otherUrls.map(texEscape)].filter(Boolean).join('; '),
  };
  return { key: plain(entry['citation-key'] || entry.id), suggestedKey: abbreviate(entry).slice(0, 70),
    details, prefix: '@' + type + '{',
    suffix: ',\n' + Object.entries(fields).filter(([, value]) => value)
      // Only the fixed BibTeX month macros are bare. All source text remains braced.
      .map(([field, value]) => '  ' + field + ' = ' + (field === 'month' ? value : '{' + value + '}') + ',\n').join('') + '}' };
}

function literalReferences(record) {
  const links = [];
  for (const field of record.fields) {
    if (referenceFields.has(field.name)) links.push({ name: field.name, keys: bibtexKeyList(field) });
  }
  return links;
}

function detailOccurrences(entries = []) {
  const details = new Map();
  for (const [key, value] of entries) {
    if (!details.has(key)) details.set(key, []);
    details.get(key).push(value);
  }
  const indexes = new Map();
  return (key) => {
    const index = indexes.get(key) ?? 0;
    indexes.set(key, index + 1);
    return details.get(key)?.[index];
  };
}

function nativeRecords(source) {
  const blocks = bibtexBlocks(source);
  const parseable = blocks.filter(({ type }) => type !== 'comment').map(({ from, to }) => source.slice(from, to)).join('\n');
  const nextDetails = detailOccurrences(bibliographyEntryDetails(parseable));
  let index = 0;
  return blocks.map((block) => {
    const { key, keyFrom, type, from, to } = block;
    if (!key) return { raw: source.slice(from, to), directive: type };
    const summary = nextDetails(key);
    return { index: index++, key, suggestedKey: key, details: summary || {}, type,
      prefix: source.slice(from, keyFrom), suffix: source.slice(keyFrom + key.length, to), links: literalReferences(block) };
  });
}

export function parseBibliographyInput(name, bytes) {
  const format = sourceFormat(name);
  const source = readSource(bytes);
  const blocks = format === 'bibtex' ? nativeRecords(source)
    : (format === 'ris' ? risRecords(source) : cslRecords(source)).map((entry, index) => ({ ...mappedRecord(entry, format), index }));
  const entries = blocks.filter(({ index }) => index !== undefined);
  if (!entries.length) throw new Error('No bibliography entries were found.');
  if (entries.length > bibliographyEntryLimit) throw new Error('Import at most 1,000 records at a time.');
  return { name, format, blocks, entries };
}

export function bibliographyInventory(files) {
  const { occurrences, unreadable, partial } = readBibliography(files, { retainOccurrences: true });
  const entries = [], damaged = new Set(unreadable);
  for (const [path, source] of Object.entries(files)) {
    if (!source.trim()) continue;
    let records;
    try { records = bibtexBlocks(source); }
    catch {
      damaged.add(path);
      records = bibliographyKeys(source);
    }
    const nextDetails = detailOccurrences(occurrences.get(path));
    for (const record of records) {
      if (!record.key) continue;
      const summary = nextDetails(record.key);
      entries.push({ key: record.key, path, title: summary?.title, titleParts: summary?.titleParts,
        doi: normalizeDoi(summary?.doi), type: record.type, from: record.from, to: record.to });
      for (const { name, keys } of record.fields ? literalReferences(record) : []) {
        if (name === 'ids' && keys) for (const key of keys) entries.push({ key, path });
      }
      if (entries.length > 50_000) throw new Error('The project has more than 50,000 reference keys. This review cannot compare all of them.');
    }
  }
  return { entries, damaged: [...damaged], partial: partial || damaged.size > 0 };
}
