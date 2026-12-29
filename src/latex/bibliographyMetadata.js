import { Cite } from '@citation-js/core';
import '@citation-js/plugin-bibtex';
import { bibtexBlocks, bibtexFieldLiteral } from './bibtexEntries.js';
import { bibliographyPlainText, bibliographyTextParts } from './bibliographyText.js';

const display = (value) => typeof value === 'string' ? bibliographyPlainText(bibliographyTextParts(value.slice(0, 1200))).trim().slice(0, 450) : '';

function authorLabel(person) {
  if (person?.literal) return display(person.literal);
  const name = [person?.given, person?.['dropping-particle'], person?.['non-dropping-particle'], person?.family]
    .map(display).filter(Boolean).join(' ');
  const suffix = display(person?.suffix);
  return name && suffix ? name + (person['comma-suffix'] ? ', ' : ' ') + suffix : name;
}

export function citationDetails(entry) {
  const authors = Array.isArray(entry.author) ? entry.author : [];
  const titleParts = typeof entry.title === 'string' ? bibliographyTextParts(entry.title.trim().slice(0, 1000)) : [];
  const issued = entry.issued?.['date-parts']?.[0];
  return {
    title: bibliographyPlainText(titleParts).trim().slice(0, 450),
    titleParts: titleParts.some((part) => typeof part === 'object') ? titleParts : undefined,
    author: authors.map(authorLabel).filter(Boolean).join(', ').slice(0, 450),
    year: String(issued?.[0] || ''),
    date: issued?.length > 1 ? issued.map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-') : '',
    journal: display(entry['container-title']),
    doi: display(entry.DOI),
    genre: display(entry.genre),
  };
}

export function bibliographyEntryDetails(source) {
  const entries = new Cite(source, { forceType: '@bibtex/text', generateGraph: false }).data;
  return entries.map((entry) => [entry['citation-key'] || entry.id, citationDetails(entry)]);
}

function nativePublicationFields(source, details) {
  let records;
  try { records = bibtexBlocks(source); }
  catch { return; }
  for (const { key, fields } of records) {
    const data = details.get(key);
    if (!data || !fields) continue;
    const literal = (name) => bibtexFieldLiteral(fields.find((field) => field.name === name))?.contents;
    const date = literal('date');
    if (/^\d{4}(?:-\d{2}){0,2}$/.test(date || '')) {
      data.date = date;
      data.year ||= date.slice(0, 4);
    }
    data.journal ||= display(literal('journaltitle'));
  }
}

export function readBibliography(files, { retainOccurrences = false } = {}) {
  const details = new Map();
  const occurrences = new Map();
  const unreadable = [];
  let limit = 2_000_000;
  let partial = false;
  for (const [path, source] of Object.entries(files)) {
    if (!/\.bib$/i.test(path) || typeof source !== 'string' || !source.trim()) continue;
    if (source.length > limit) { partial = true; continue; }
    limit -= source.length;
    try {
      const entries = bibliographyEntryDetails(source);
      const indexed = new Map(entries);
      nativePublicationFields(source, indexed);
      details.set(path, indexed);
      if (retainOccurrences) occurrences.set(path, entries);
    }
    catch { partial = true; unreadable.push(path); }
  }
  return { details, occurrences, unreadable, partial };
}
