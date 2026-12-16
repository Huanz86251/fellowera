import { evidenceInSelection, publicationEvidenceRecord } from '../evidence/evidence-archive.js';
import { sourceDigest } from '../evidence/workbooks.js';
import { citationWitnesses, readCitationLinks } from '../pdf/citation-links.js';
import { numberedCitationParts } from '../pdf/citation-marker.js';
import { citationPassagePattern, withoutNumericCitation } from '../pdf/citation-passages.js';
import { findCitationPassages } from '../pdf/PdfEvidenceExcerpt.jsx';
import { pdfTopLeftPoint } from '../pdf/viewport.js';
import { literalSource, mappedTextLine, nearbySource, passageSourceFiles, plainText, sourceCommands, sourceLines, sourcePoint, texGroup, visualStyleTarget } from './authoring.js';
import { linkedBibliographies } from './bibtexLink.js';
import { bibliographyKeys } from './bibtexEntries.js';
import { citationCommand, literalCitation } from './citationSyntax.js';
import { openCompiledPdf } from './compiledPdf.js';
import { nativeTableAtPrinted } from './nativeTables.js';
import { anchorSourceRange, importedBibliography, resolveSourceRange } from './project.js';
import { reviewZipRange } from './local-version-evidence.js';
import { originalReview, reviewReferenceDigest, sealReviewEvidence } from './review-evidence-archive.js';
import { sourceCandidates } from './synctex.js';

function inlineReferenceBodies(source, key) {
  if (!source.includes('\\bibitem')) return [];
  const code = literalSource(source);
  const matches = [];
  let active = false;
  let current = null;
  for (const command of sourceCommands(code)) {
    if ((command.name === 'begin' || command.name === 'end') && texGroup(code, command.to)?.text === 'thebibliography') {
      if (command.name === 'end' && current !== null) matches.push(source.slice(current, command.from).trim());
      active = command.name === 'begin';
      current = null;
    } else if (active && command.name === 'bibitem') {
      if (current !== null) matches.push(source.slice(current, command.from).trim());
      const label = texGroup(code, command.to, '[', ']');
      current = texGroup(code, label?.to ?? command.to)?.text.trim() === key ? command.from : null;
    }
  }
  return matches;
}

function citationSources(project, { key }) {
  const imported = importedBibliography(project);
  const linked = [...linkedBibliographies(project)].sort().map((path) => [path, project.files[path]]);
  const external = linked.reduce((count, [, text]) => count + bibliographyKeys(text).filter((entry) => entry.key === key).length, 0);
  const inline = Object.entries(project.files).flatMap(([path, source]) =>
    (path === imported || /\.tex$/iu.test(path)) && typeof source === 'string' ?
      inlineReferenceBodies(source, key).map((body) => [path, body]) : []);
  if (external + inline.length !== 1) return null;
  // BibTeX strings and inherited fields can be shared by entries in different linked files.
  return external ? linked : inline;
}

function sameCitationSources(first, second) {
  return first && second && first.length === second.length && first.every(([path, text], index) =>
    second[index][0] === path && second[index][1] === text);
}

export function linkedCitationMarker(links, quote) {
  const parts = numberedCitationParts(quote?.trim() ?? '');
  if (!parts || parts.incomplete || !links?.entries.length || links.entries.some(({ name }) => !name.startsWith('cite.'))) return null;
  const keys = links.entries.map(({ key }) => key);
  const count = new Set([...parts.tokens.map(({ number }) => number), ...parts.implied]).size;
  if (count === 1 ? keys.length !== 1 || links.status !== 'linked' : keys.length < 2 || keys.length > count) return null;
  return { keys, count };
}

export function citedRange(picked, { keys, count }) {
  const { files } = picked.result.project;
  const first = nearbySource(picked.first);
  const last = nearbySource(picked.last);
  const paths = new Set(first.filter(({ path }) => last.some((place) => place.path === path)).map(({ path }) => path));
  const body = withoutNumericCitation(picked.evidence.quote);
  if (body === picked.evidence.quote.trim()) return null;
  const masked = { ...files };
  const commands = [];
  for (const path of paths) {
    const source = files[path];
    if (typeof source !== 'string') continue;
    const rows = sourceLines(source);
    const lines = new Set([...first, ...last].filter((place) => place.path === path).map(({ line }) => mappedTextLine(rows, line)));
    const code = literalSource(source);
    const spans = [...sourceCommands(code)].flatMap((command) => {
      if (!citationCommand(command.name)) return [];
      const citation = literalCitation(code, command);
      if (!citation || citation.inclusion || !lines.has(sourcePoint(source, citation.from).line)) return [];
      const authored = new Set(citation.keys.map(({ key }) => key));
      return keys.every((key) => authored.has(key)) && (count === undefined || authored.size === count) ? [citation] : [];
    });
    for (const { from, to } of spans.reverse()) {
      const raw = source.slice(from, to);
      commands.push({ path, from, to, raw });
      masked[path] = masked[path].slice(0, from) + raw.replace(/[^\r\n]/gu, ' ') + masked[path].slice(to);
    }
  }
  if (!commands.length) return null;
  return body ? visualStyleTarget(masked, picked.first, picked.last, body) : commands.length === 1 ? commands[0] : null;
}

export function captureLatexPublication(picked, note, files, mapped, name, { renderedReference, links } = {}) {
  const project = picked.result.project;
  const citation = note.evidence.citation;
  const printable = picked.evidence && picked.page === note.target.page;
  const linked = printable && linkedCitationMarker(links, picked.evidence.quote);
  const marker = printable && (picked.linkedNumber || (citation || linked) && !withoutNumericCitation(picked.evidence.quote));
  const only = links?.status === 'linked' && links.entries.length === 1 ? links.entries[0] : null;
  const anchorCitation = citation ?? (only?.name.startsWith('cite.') ? only : null);
  const selection = printable && (marker
    ? linked && (!citation || linked.keys.includes(citation.key)) && citedRange(picked, linked)
    : mapped || anchorCitation && citedRange(picked, { keys: [anchorCitation.key] }));
  const anchor = selection && anchorSourceRange(files, { ...selection,
    raw: project.files[selection.path].slice(selection.from, selection.to) });
  return { ...note, manuscript: { main: project.main, engine: project.engine, name, pages: picked.total, anchor,
    reference: citation ? citationSources(project, citation) : null, renderedReference } };
}

function sourcePages(build, range) {
  const code = build.project.files[range.path];
  if (!code || code.slice(range.from, range.to) !== range.raw) return null;
  const rows = sourceLines(code);
  const first = sourcePoint(code, range.from).line;
  const last = sourcePoint(code, range.to - 1).line;
  const reported = new Set();
  const pages = new Set();
  for (let line = first; line <= Math.min(last + 1, rows.length); line++) {
    const actual = mappedTextLine(rows, line);
    if (actual < first || actual > last) continue;
    reported.add(line);
    for (const { page } of build.map?.lines.get(range.path)?.get(line) ?? []) pages.add(page);
  }
  if (!pages.size || pages.size > 16) return null;
  return { pages, reported };
}

export function claimSourceCandidates(build, page, viewport, [left, bottom, right, top], fraction) {
  const { x, y } = pdfTopLeftPoint(viewport, left + (right - left) * fraction, bottom + (top - bottom) * .32);
  return build.map ? sourceCandidates(build.map, page, x, y) : [];
}

function matchesSource(build, page, viewport, rectangles, path, ownsLine) {
  return rectangles.every((rectangle) => [0.24, 0.56, 0.81].some((fraction) => {
    const owner = claimSourceCandidates(build, page, viewport, rectangle, fraction)
      .find(({ vertical, horizontal }) => vertical <= 6 && horizontal <= 18);
    return owner?.path === path && ownsLine(owner.line);
  }));
}

export async function locatePrintedTableSource(build, { page, rectangles }, pdf, signal) {
  if (!build.map || !rectangles?.length) return null;
  const sheet = await pdf.page(page);
  signal.throwIfAborted();
  const viewport = sheet.getViewport({ scale: 1 });
  const find = (rectangle) => nativeTableAtPrinted(build.project.files, {
    candidates: claimSourceCandidates(build, page, viewport, rectangle, .5),
  });
  const first = find(rectangles[0]);
  if (!first) return null;
  const last = rectangles.length > 1 ? find(rectangles.at(-1)) : first;
  if (!last || first.path !== last.path || first.from !== last.from || first.to !== last.to) return null;
  const { path, from, to, line } = first;
  const ownsLine = (number) => number >= line && number <= first.last;
  return matchesSource(build, page, viewport, rectangles, path, ownsLine) ? { path, from, to, line } : null;
}

export async function locateCloudEvidencePassage({ build, range }, signal) {
  const raw = range.raw.trim();
  const quote = plainText(raw);
  if (!quote || quote.length > 2500) return null;
  const from = range.from + range.raw.indexOf(raw);
  const selected = { path: range.path, from, to: from + raw.length, raw };
  const locations = sourcePages(build, selected);
  if (!locations) return null;
  const reverseFiles = passageSourceFiles(build.project.files, selected);

  const pdf = openCompiledPdf(build.pdf, signal);
  let target = null;
  try {
    await pdf.info;
    for (const page of locations.pages) {
      const sheet = await pdf.page(page);
      const viewport = sheet.getViewport({ scale: 1 });
      const passages = await findCitationPassages(sheet, quote, signal);
      if (!['located', 'absent', 'no-text'].includes(passages.status)) return null;
      for (const match of passages.matches) {
        const { rectangles } = match;
        if (!matchesSource(build, page, viewport, rectangles, selected.path, (line) => locations.reported.has(line))) continue;
        const candidates = (rect) => claimSourceCandidates(build, page, viewport, rect, .5);
        const reverse = visualStyleTarget(reverseFiles, candidates(rectangles[0]), candidates(rectangles.at(-1)), match.quote);
        if (reverse?.path !== selected.path || reverse.from !== selected.from || reverse.to !== selected.to) continue;
        if (target || !sheet.ref) return null;
        target = { page, quote: match.quote, bounds: match.bounds, rectangles,
          ref: { number: sheet.ref.num, generation: sheet.ref.gen } };
      }
    }
    return target && { ...target, revision: 'sha256:' + await sourceDigest(build.pdf, signal) };
  } finally { pdf.close(); }
}

function authoredCitationKeys(source) {
  const code = literalSource(source);
  const command = sourceCommands(code).next().value;
  if (!command || !citationCommand(command.name)) return null;
  const citation = literalCitation(code, command);
  return citation?.from === 0 && citation.to === code.length && !citation.inclusion ?
    new Set(citation.keys.map(({ key }) => key)) : null;
}

async function locateReview({ build, doc, files, pdf, note, version, cache, scope, readCitationWitness }, signal) {
  const range = resolveSourceRange(doc, files, note.manuscript.anchor);
  const locations = range && note.manuscript.engine === build.project.engine && sourcePages(build, range);
  if (!locations || scope && !locations.pages.has(scope.page)) return { issue: 'location' };
  const citation = note.evidence.citation;
  const { reference, renderedReference, referenceDigest, imported } = note.manuscript;
  const sources = citation && citationSources(build.project, citation);
  if (citation && (imported ? !sources || !referenceDigest :
    !renderedReference || !sameCitationSources(reference, sources))) return { issue: 'bibliography' };
  const { quote } = note.target;
  const marker = citation && !withoutNumericCitation(quote);
  const authored = marker && authoredCitationKeys(range.raw);
  if (marker && !authored?.has(citation.key)) return { issue: 'bibliography' };
  let located = null;
  let referenceMismatch = false;
  for (const page of locations.pages) {
    const source = await pdf.page(page);
    const key = JSON.stringify([page, quote, Boolean(citation)]);
    if (!cache.has(key)) cache.set(key, await findCitationPassages(source, quote, signal, undefined, { allowRenumbering: Boolean(citation) }));
    const view = source.getViewport({ scale: 1 });
    const passages = cache.get(key);
    if (!['located', 'absent', 'no-text'].includes(passages.status)) return { issue: 'location' };
    for (const { bounds, rectangles, quote: printed } of passages.matches) {
      if (!matchesSource(build, page, view, rectangles, range.path, (line) => locations.reported.has(line))) continue;
      const target = { ...version, page, bounds, rectangles, quote: printed,
        ref: source.ref ? { number: source.ref.num, generation: source.ref.gen } : null };
      if (marker) {
        const linked = linkedCitationMarker(await readCitationLinks(pdf, target, signal), printed);
        if (!linked?.keys.includes(citation.key) || linked.count !== authored.size ||
            linked.keys.some((key) => !authored.has(key))) {
          referenceMismatch = true;
          continue;
        }
      }
      if (located) return { issue: 'location' };
      located = target;
    }
  }
  if (!located) return { issue: referenceMismatch ? 'bibliography' : 'location' };
  if (citation) {
    if (!marker) {
      const links = await readCitationLinks(pdf, located, signal);
      if (!links?.entries.some(({ key }) => key === citation.key)) return { issue: 'bibliography' };
    }
    const rendered = await readCitationWitness(citation.key, signal);
    const same = imported ? referenceDigest === await reviewReferenceDigest(sources, rendered) : renderedReference === rendered;
    if (!same) return { issue: 'bibliography' };
  }
  return { target: located };
}

async function relocateNotes({ build, doc, files, pdf, notes, revision, total, scope }, signal) {
  const version = { kind: 'pdf', documentId: doc.guid, revision };
  const cache = new Map();
  const readCitationWitness = citationWitnesses(pdf);
  const prepared = [];
  for (const note of notes) {
    signal.throwIfAborted();
    if (note.manuscript?.main !== build.project.main) continue;
    if (scope && (!note.target.quote || !new RegExp(citationPassagePattern(note.target.quote,
      { allowRenumbering: Boolean(note.evidence.citation) }), 'u').test(scope.quote))) continue;
    if (!note.manuscript.imported && note.target.revision === revision && note.target.page <= total) {
      prepared.push(note);
      continue;
    }
    const origin = originalReview(note);
    let placement;
    try { placement = await locateReview({ build, doc, files, pdf, note, version, cache, scope, readCitationWitness }, signal); }
    catch { signal.throwIfAborted(); placement = { issue: 'read-failed' }; }
    if (placement.target) prepared.push({ ...note, origin, target: placement.target });
    else if (!scope) prepared.push({ ...note, origin, target: origin.location, historical: true, transferIssue: placement.issue });
  }
  signal.throwIfAborted();
  return prepared;
}

export async function latexSelectionEvidence({ build, doc, files, pdf, notes, scope }, signal) {
  if (!scope.quote || !notes.length) return [];
  const { total } = await pdf.info;
  const prepared = await relocateNotes({ build, doc, files, pdf, notes, revision: scope.revision, total, scope }, signal);
  return evidenceInSelection({ records: prepared.map(publicationEvidenceRecord), originalIsCurrent: true }, scope);
}

export async function prepareLatexPublication({ build, file, doc, files, notes }, signal) {
  const pdf = openCompiledPdf(file, signal);
  try {
    const [{ total }, digest] = await Promise.all([pdf.info, sourceDigest(file, signal)]);
    const revision = 'sha256:' + digest;
    const prepared = await relocateNotes({ build, doc, files, pdf, notes, revision, total }, signal);
    const target = prepared.find((note) => !note.historical)?.target ?? { kind: 'pdf', documentId: doc.guid, revision, page: 1 };
    const delivery = prepared.map((note) => !note.historical && !reviewZipRange(build.project, doc, files, note) ?
      { ...note, reviewZipHistory: true } : note);
    return { file, notes: delivery, target, total };
  } finally { pdf.close(); }
}

export async function prepareLatexReviewArchive({ build, doc, files, prepared, selected }, signal) {
  const { project } = build;
  const manuscript = { name: prepared.file.name, revision: prepared.target.revision, pages: prepared.total,
    main: project.main, engine: project.engine };
  const entries = selected.map((note) => ({ note, range: reviewZipRange(project, doc, files, note) }));
  return sealReviewEvidence({ manuscript, project, entries }, signal);
}

export async function locateLatexReview(build, { file, total }, note, signal) {
  const pdf = openCompiledPdf(file, signal);
  try {
    await pdf.info;
    const { page, quote, rectangles } = note.target;
    const pdfPage = await pdf.page(page);
    signal.throwIfAborted();
    const viewport = pdfPage.getViewport({ scale: 1 });
    const sourceAt = (rectangle) => claimSourceCandidates(build, page, viewport, rectangle, .5);
    return { result: build, page, total, text: quote, first: sourceAt(rectangles[0]), last: sourceAt(rectangles.at(-1)),
      evidence: { ...note.target, restore: () => false, fragment: () => null } };
  } finally { pdf.close(); }
}
