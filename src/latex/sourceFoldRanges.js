import { headingSpans, sectionLevels, texDeclaration } from './authoring.js';
import { literalSource, sourceCommands, sourceLines, texGroup } from './sourceSyntax.js';

const structureSyntax = /\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph|begin|end)(?![A-Za-z@])|(?:^|[\r\n])[ \t]*%%/u;
const environmentName = /^[\p{L}\p{N}_.:@*-]+$/u;
const commentLine = /^[ \t]*%%/u;
const lastHeadingLevel = sectionLevels.indexOf('subsubsection');
const enclosingHeadings = new WeakMap();

function lineAt(rows, position) {
  let low = 0;
  let high = rows.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle].start <= position) low = middle;
    else high = middle;
  }
  return low;
}

function sourceEvents(source) {
  const events = [];
  const fences = [];
  let fenceStart;
  const code = literalSource(source, undefined, {
    onFenceStart(name, from, to) {
      fenceStart = from;
      events.push({ kind: 'begin', name, from, to });
    },
    onFenceEnd(name, from, to) {
      fences.push({ from: fenceStart, to });
      fenceStart = undefined;
      events.push({ kind: 'end', name, from, to });
    },
  });
  if (fenceStart !== undefined) fences.push({ from: fenceStart, to: source.length });

  const headings = new Map();
  for (const { type, from, to, title } of headingSpans(source, code)) {
    const level = sectionLevels.indexOf(type);
    headings.set(from, { kind: 'heading', level, from, to, title: title.replace(/[ \t\r\n]+/gu, ' ').trim() });
  }
  let skipUntil = 0;
  for (const command of sourceCommands(code)) {
    if (command.from < skipUntil) continue;
    const declaration = texDeclaration(code, command);
    if (declaration) {
      skipUntil = declaration.to;
      continue;
    }
    const heading = headings.get(command.from);
    if (heading) {
      // Lower-level headings did not hide environment markers from the folding scan.
      if (heading.level <= lastHeadingLevel) skipUntil = heading.to;
      events.push(heading);
      continue;
    }
    if (command.name !== 'begin' && command.name !== 'end') continue;
    const group = texGroup(code, command.to);
    if (!group || !environmentName.test(group.text)) continue;
    skipUntil = group.to;
    events.push({ kind: command.name, name: group.text, from: command.from, to: group.to });
  }
  events.sort((first, second) => first.from - second.from);
  return { events, fences };
}

function structuralRanges(source, rows, events, lastLine, addRange) {
  const headings = [];
  const scopes = [{ sections: [], outerHeading: -1 }];
  function finishHeadings({ sections }, boundaryLine, boundaryOffset, level = -1) {
    while (sections.length && headings[sections.at(-1).index].level >= level) {
      const { index, line } = sections.pop();
      const heading = headings[index];
      heading.scopeEnd = boundaryOffset;
      if (heading.level <= lastHeadingLevel) addRange('section', line, boundaryLine);
    }
  }

  for (const event of events) {
    const startLine = lineAt(rows, event.from);
    const endLine = lineAt(rows, event.to - 1);
    const current = scopes.at(-1);
    if (event.kind === 'heading') {
      finishHeadings(current, startLine - 1, event.from, event.level);
      let parent = current.sections.at(-1)?.index ?? current.outerHeading;
      while (parent >= 0 && headings[parent].level >= event.level) parent = headings[parent].parent;
      current.sections.push({ index: headings.length, line: endLine });
      headings.push({ from: event.from, to: event.to, title: event.title, level: event.level,
        scopeEnd: source.length + 1, parent });
      continue;
    }

    const standalone = !source.slice(rows[startLine].start, event.from).trim();
    if (event.kind === 'begin') {
      scopes.push({ name: event.name, sections: [], outerHeading: current.sections.at(-1)?.index ?? current.outerHeading,
        line: endLine, standalone, balanced: true });
      continue;
    }

    const matching = scopes.findLastIndex(({ name }) => name === event.name);
    if (matching < 1 || current.name !== event.name) {
      // A crossing or unmatched closer cannot produce an enclosing fold.
      for (const scope of scopes) scope.balanced = false;
    }
    if (matching < 1) continue;
    for (const scope of scopes.splice(matching)) finishHeadings(scope, startLine - 1, event.from);
    if (current.name === event.name && current.balanced && current.standalone && standalone) {
      addRange('environment', current.line, startLine);
    }
  }
  // Include a caret at EOF when the enclosing source scope reaches it.
  for (const scope of scopes) finishHeadings(scope, lastLine, source.length + 1);
  return headings;
}

function commentRanges(rows, fences, addRange) {
  let first = -1;
  let fenceIndex = 0;
  for (let line = 0; line <= rows.length; line++) {
    const row = rows[line];
    if (row && commentLine.test(row.raw)) {
      while (fences[fenceIndex]?.to <= row.start) fenceIndex++;
      if (!fences[fenceIndex] || fences[fenceIndex].from > row.end) {
        if (first === -1) first = line;
        continue;
      }
    }
    if (first !== -1 && line - first >= 3) addRange('comment', first, line - 1);
    first = -1;
  }
}

/** Both projections use UTF-16 offsets in the supplied source. */
export function sourceStructure(source) {
  if (typeof source !== 'string' || !structureSyntax.test(source)) return { ranges: [], headings: [] };
  // Normalize lone CR without moving offsets. CRLF is kept in the source span.
  const code = source.replace(/\r(?!\n)/gu, '\n');
  const rows = sourceLines(code).map(({ raw, start }) => ({ raw, start, end: start + raw.length - Number(raw.endsWith('\r')) }));
  const lastLine = rows.length - 1 - Number(rows.at(-1).raw === '');
  const ranges = [];
  function addRange(kind, header, boundary) {
    const closer = kind === 'environment';
    const hiddenLines = boundary - header - Number(closer);
    if (hiddenLines <= 0) return;
    // Start before the header's newline. A section/comment leaves the newline
    // after its last hidden line. An environment folds the newline just before
    // the closer so both delimiters remain visible on the same rendered line.
    ranges.push({ kind, line: header + 1, from: rows[header].end,
      to: closer ? rows[boundary].start : rows[boundary].end, hiddenLines });
  }

  const { events, fences } = sourceEvents(code);
  const headings = structuralRanges(code, rows, events, lastLine, addRange);
  commentRanges(rows, fences, addRange);
  ranges.sort((first, second) => first.from - second.from || second.to - first.to);
  return { ranges: ranges.filter((range, index) => index === 0 || range.line !== ranges[index - 1].line), headings };
}

/** Returns one fold per gutter line with UTF-16 offsets in the supplied source. */
export function sourceFoldRanges(source) {
  return sourceStructure(source).ranges;
}

function containingHeadings(headings) {
  let indices = enclosingHeadings.get(headings);
  if (!indices) {
    indices = new Int32Array(headings.length);
    let previous = -1;
    for (const [index, { from }] of headings.entries()) {
      while (previous >= 0 && headings[previous].scopeEnd <= from) previous = indices[previous];
      indices[index] = previous;
      previous = index;
    }
    enclosingHeadings.set(headings, indices);
  }
  return indices;
}

export function sourceHeadingPath(headings, offset) {
  if (!headings?.length || !Number.isSafeInteger(offset) || offset < 0) return [];
  let low = 0;
  let high = headings.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (headings[middle].from <= offset) low = middle + 1;
    else high = middle;
  }

  let index = low - 1;
  if (index >= 0 && headings[index].scopeEnd <= offset) {
    // A nested environment can close back into a heading of the same rank.
    const enclosing = containingHeadings(headings);
    while (index >= 0 && headings[index].scopeEnd <= offset) index = enclosing[index];
  }

  const path = [];
  while (index >= 0) {
    const heading = headings[index];
    if (heading.title) path.push(heading);
    index = heading.parent;
  }
  return path.reverse();
}
