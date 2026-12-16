import { bibtexBlocks, validBibtexFieldExpression } from './bibtexEntries.js';
import { linkedBibliographies } from './bibtexLink.js';
import { citationCommand, literalCitation } from './citationSyntax.js';
import { projectDocuments, texFile } from './project.js';
import { literalSource, sourceCommands, sourceLineRange } from './sourceSyntax.js';

export const taskCitationDocumentScope = 'citation-document-v1';
export const maxScopedBibtexEntryBytes = 8 * 1024;
const maxLibraryBytes = 4 * 1024 * 1024;
const utf8 = new TextEncoder();

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function entriesIn(text, includeFields) {
  try { return bibtexBlocks(text, includeFields); }
  catch (error) {
    if (error instanceof SyntaxError) fail('citation-unavailable');
    throw error;
  }
}

export function* scopedSourceCitationKeys(source, path, { from, to }) {
  if (!texFile(path) || typeof source !== 'string') return;
  const code = literalSource(source).slice(0, to);
  for (const command of sourceCommands(code)) {
    if (command.from < from || !citationCommand(command.name)) continue;
    const citation = literalCitation(code, command);
    if (!citation || citation.inclusion) continue;
    for (const item of citation.keys) {
      if (source.slice(item.from, item.to) === item.key) yield { key: item.key, citation };
    }
  }
}

export function requireScopedCitation(source, path, excerpt, key) {
  for (const match of scopedSourceCitationKeys(source, path, excerpt)) {
    if (match.key === key) return match.citation;
  }
  fail('citation-outside-scope');
}

export function requireScopedBibtexEntry(entry, key) {
  if (entry.length > maxScopedBibtexEntryBytes || utf8.encode(entry).byteLength > maxScopedBibtexEntryBytes) fail('citation-too-large');
  const records = entriesIn(entry, true);
  const [record] = records;
  if (records.length !== 1 || record.from !== 0 || record.to !== entry.length ||
      record.key !== key || record.type === 'xdata' || !record.fields.every(validBibtexFieldExpression)) fail('citation-unavailable');
}

export function readLinkedBibtexEntry(project, key, { includeOffsets = false, linked } = {}) {
  if (!texFile(project.main) || typeof project.files[project.main] !== 'string') fail('citation-unavailable');
  const libraries = [...(linked ?? linkedBibliographies(project))]
    .filter((path) => /\.bib$/iu.test(path) && typeof project.files[path] === 'string');
  let remaining = maxLibraryBytes;
  for (const path of libraries) {
    const text = project.files[path];
    if (text.length > remaining) fail('citation-too-large');
    remaining -= utf8.encode(text).byteLength;
    if (remaining < 0) fail('citation-too-large');
  }

  let found;
  for (const path of libraries) {
    const text = project.files[path];
    for (const { type, key: name, from, to } of entriesIn(text, false)) {
      if (name !== key || type === 'xdata') continue;
      if (found) fail('citation-ambiguous');
      found = { path, text, from, to };
    }
  }
  if (!found) fail('citation-unavailable');
  const { path, text, from, to } = found;
  const entry = text.slice(from, to);
  requireScopedBibtexEntry(entry, key);
  return { key, path, ...sourceLineRange(text, from, to), entry, ...(includeOffsets && { from, to }) };
}

export function readTaskCitationEntry(project, citation, key) {
  let context = project;
  let linked = linkedBibliographies(project, citation);
  if (linked === null) {
    for (const main of projectDocuments(project.files).roots) {
      if (main === project.main) continue;
      const alternate = { ...project, main };
      const libraries = linkedBibliographies(alternate, citation);
      if (libraries === null) continue;
      if (linked !== null) fail('citation-ambiguous');
      context = alternate;
      linked = libraries;
    }
  }
  if (linked === null) fail('citation-unavailable');
  return readLinkedBibtexEntry(context, key, { includeOffsets: true, linked });
}
