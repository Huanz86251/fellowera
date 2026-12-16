import { lineAt, lineOffsets, reviewGroupRanges } from './reviewProposal.js';
import { pdfLineRegions } from './synctex.js';
import { plainText, stripComment } from './authoring.js';
import { texFile } from './project.js';

// TeX can attribute page numbers and other output-routine marks to a line that only breaks a page.
const layoutOnlyLine = /^\s*(?:\\(?:clearpage|cleardoublepage|newpage|pagebreak|nopagebreak|linebreak|nolinebreak|columnbreak|par|eject|vfill)\b(?:\s*\[[^\]\r\n]*\])?\s*)*(?:%[^\r\n]*)?\s*$/;
const startsNewPage = /^\s*\\(?:clearpage|cleardoublepage)\b/;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function literalSource(files, path, text, offsets, first, last) {
  if (!texFile(path)) return null;
  let best = null;
  for (let line = first; line <= last; ++line) {
    const source = stripComment(text.slice(offsets[line - 1], offsets[line])).trim();
    const raw = source.replace(startsNewPage, '').trim();
    const phrase = plainText(raw)?.trim();
    if (!phrase || (phrase.match(/\p{L}/gu)?.length ?? 0) < 4) continue;
    const eastAsian = cjk.test(phrase);
    if (!best || eastAsian && !best.eastAsian || eastAsian === best.eastAsian && phrase.length > best.phrase.length) {
      best = { source: raw, phrase, eastAsian };
    }
  }
  if (!best) return null;
  let seen = false;
  for (const [name, source] of Object.entries(files)) {
    if (!texFile(name) || typeof source !== 'string') continue;
    const first = source.indexOf(best.source);
    if (first < 0) continue;
    if (seen || source.indexOf(best.source, first + 1) >= 0) return { ...best, phrase: null };
    seen = true;
  }
  return best;
}

function previousTextPage(rows, text, offsets, line) {
  for (let previous = line - 1; previous > 0; --previous) {
    if (layoutOnlyLine.test(text.slice(offsets[previous - 1], offsets[previous]))) continue;
    const page = rows.get(previous)?.reduce((last, box) => box.kind === 'x' ? Math.max(last, box.page) : last, 0);
    if (page) return page;
  }
  return 0;
}

function sourceLocation(build, path, text, offsets, start, length) {
  if (!offsets || !length) return null;
  const first = lineAt(offsets, start);
  const last = lineAt(offsets, start + length - 1);
  const map = build?.map;
  const rows = map?.lines.get(path);
  const lines = [];
  const afterPages = new Map();
  for (let line = first; rows && line <= last; ++line) {
    const source = text.slice(offsets[line - 1], offsets[line]);
    if (layoutOnlyLine.test(source)) continue;
    if (startsNewPage.test(source)) {
      const physicalPages = new Set(rows.get(line)?.map(({ page }) => page));
      if (physicalPages.size > 1) {
        // In a leading page break, printed source follows the last visible line's physical page.
        const previous = previousTextPage(rows, text, offsets, line);
        if (!previous || ![...physicalPages].some((page) => page > previous)) continue;
        afterPages.set(line, previous);
      }
    }
    lines.push(line);
  }
  const pages = pdfLineRegions(map, path, lines, afterPages);
  const literal = build?.project && (!pages.length || build.project.engine === 'xelatex')
    ? literalSource(build.project.files, path, text, offsets, first, last) : null;
  if (literal?.eastAsian || (!pages.length && literal?.phrase)) return { first, last, pages: [], literal: literal.phrase };
  return { first, last, pages };
}

export function reviewSourceLine(build, path, line) {
  const text = build.project.files[path];
  if (!texFile(path) || typeof text !== 'string') return null;
  const offsets = lineOffsets(text);
  const start = offsets[line - 1];
  if (start === undefined) return null;
  const position = sourceLocation(build, path, text, offsets, start, (offsets[line] ?? text.length) - start);
  return position?.literal || position?.pages.length ? position : null;
}

export async function findReviewText(pdf, phrase, signal, withinPage) {
  const { matches, partialPages, skipped } = await pdf.search(phrase, () => {}, signal);
  if (partialPages || skipped) return null;
  const candidates = withinPage ? matches.filter(({ number }) => number === withinPage) : matches;
  return candidates.length === 1 && candidates[0].count === 1 ? candidates[0].number : null;
}

export function reviewTrialLocations(plan, current, trial) {
  const result = new Map();
  const fileRows = new Map();
  for (const { row } of plan.chosen) {
    if (row.kind === 'file') fileRows.set(row.path, row.id);
    if (row.kind === 'file' || row.kind === 'text' || row.kind === 'setting' && row.key !== 'title') {
      result.set(row.id, { row, current: null, trial: null });
    }
  }
  for (const { path, text, value, groups, patches } of plan.changes) {
    const before = typeof text === 'string' ? lineOffsets(text) : null;
    const after = typeof value === 'string' ? lineOffsets(value) : null;
    function locate(id, from, beforeLength, to, afterLength) {
      const change = result.get(id);
      if (!change) return;
      change.current = sourceLocation(current, path, text, before, from, beforeLength);
      change.trial = sourceLocation(trial, path, value, after, to, afterLength);
    }
    if (groups.length) {
      for (const { group, start, end } of reviewGroupRanges(groups)) {
        if (group.current !== group.saved) locate(group.reviewId, group.from, group.to - group.from, start, end - start);
      }
    } else {
      const patch = patches?.[0];
      if (patch) locate(fileRows.get(path), patch.from, patch.to - patch.from, patch.from, patch.insert.length);
      else locate(fileRows.get(path), 0, before ? text.length : 0, 0, after ? value.length : 0);
    }
  }
  return [...result.values()];
}
