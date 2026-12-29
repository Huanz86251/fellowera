import { graphemeBoundaryTest, graphemeClipper, previewPrefix } from '../shared/text-segments.js';
import { removeRecognizedCjkSpacing } from './ocr.js';

const maxTerms = 180;
const maxEdits = 160;
const maxChanges = 32;
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

export const normalizeRevisionText = (text) => text.normalize('NFC').replace(/\u00ad/g, '').replace(/\s+/gu, ' ').trim();
export const normalizeRevisionOcrText = (text) => removeRecognizedCjkSpacing(normalizeRevisionText(text));
export const revisionKey = ({ earlier, revised, sources }) => sources ?
  'text:' + sources.earlier.join(',') + '/' + sources.revised.join(',') : (earlier ?? '-') + '/' + (revised ?? '-');

export const revisionTextReadable = (page) => page && !page.textFailed && (!page.ocr || page.ocr.status === 'recognized' || page.ocr.fallback);

export function attachRevisionText(pair, earlier, revised, compareWording = true) {
  const ocr = earlier?.ocr || revised?.ocr ? { earlier: earlier?.ocr, revised: revised?.ocr } : null;
  const usesOcr = ocr?.earlier?.status === 'recognized' || ocr?.revised?.status === 'recognized';
  const read = (page) => usesOcr ? normalizeRevisionOcrText(page.text) : page.text;
  const canCompare = revisionTextReadable(earlier) && revisionTextReadable(revised);
  const text = compareWording && canCompare ? revisionTextChanges(read(earlier), read(revised)) : null;
  return { ...pair, text, ocr, textPartial: Boolean(earlier?.partial || revised?.partial),
    noText: Boolean(canCompare && !earlier.text && !revised.text), textUnavailable: Boolean(earlier?.textFailed || revised?.textFailed) };
}

function terms(text) {
  const words = text.toLowerCase().match(/\p{Script=Han}|[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const grams = new Set();
  const step = Math.max(1, Math.ceil(words.length / (maxTerms / 2)));
  for (let i = 0; i < words.length; i += step) {
    grams.add(words[i]);
    if (words[i + 1]) grams.add(words[i] + ' ' + words[i + 1]);
  }
  return grams;
}

function occurrences(pages, key) {
  const indexed = new Map();
  for (const page of pages) {
    const value = key(page);
    if (!value) continue;
    if (indexed.has(value)) indexed.get(value).push(page);
    else indexed.set(value, [page]);
  }
  return indexed;
}

export function uniqueRevisionMatches(earlier, revised, key) {
  const right = occurrences(revised, key);
  const pairs = [];
  for (const [value, candidates] of occurrences(earlier, key)) {
    const matches = right.get(value);
    if (candidates.length === 1 && matches?.length === 1) pairs.push([candidates[0], matches[0]]);
  }
  return pairs;
}

function textWeights(all) {
  const usage = new Map();
  for (const page of all) {
    for (const gram of page.terms) usage.set(gram, (usage.get(gram) ?? 0) + 1);
  }
  const weights = new Map([...usage].map(([gram, frequency]) => [gram, 1 / Math.sqrt(frequency)]));
  for (const page of all) page.weight = [...page.terms].reduce((sum, gram) => sum + weights.get(gram), 0);
  return weights;
}

function textSimilarity(a, b, weights) {
  const [small, large] = a.terms.size <= b.terms.size ? [a.terms, b.terms] : [b.terms, a.terms];
  let weight = 0;
  let shared = 0;
  for (const gram of small) {
    if (!large.has(gram)) continue;
    weight += weights.get(gram);
    shared++;
  }
  return shared >= 3 ? 2 * weight / (a.weight + b.weight) : 0;
}

export function visualSimilarity(a, b) {
  if (!a?.grid || !b?.grid || Math.abs(a.aspect - b.aspect) > .045) return 0;
  let difference = 0;
  let ink = 0;
  for (let i = 0; i < a.grid.length; i++) {
    difference += Math.abs(a.grid[i] - b.grid[i]);
    ink += Math.max(a.grid[i], b.grid[i]);
  }
  return ink > a.grid.length * 2 ? 1 - difference / ink : 0;
}

function bestMatch(candidates, page, alternative, score) {
  const best = candidates.get(page);
  if (!best || score > best.score) candidates.set(page, { alternative, score, second: best?.score ?? 0 });
  else best.second = Math.max(best.second, score);
}

function exactInOrder(left, right, pair) {
  const same = (a, b) => a.visual && b.visual ? a.visual.key === b.visual.key :
    Boolean(!a.visual && !b.visual && !a.partial && !b.partial && a.text && a.text === b.text);
  const columns = right.length + 1;
  const longest = new Uint16Array((left.length + 1) * columns);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      const cell = i * columns + j;
      longest[cell] = same(left[i], right[j]) ? 1 + longest[cell + columns + 1] : Math.max(longest[cell + 1], longest[cell + columns]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const cell = i * columns + j;
    if (same(left[i], right[j])) pair(left[i++], right[j++], 'repeated');
    else if (longest[cell + columns] >= longest[cell + 1]) i++;
    else j++;
  }
}

export function orderRevisionPairs(pairs) {
  const matched = pairs.filter((pair) => pair.earlier && pair.revised).sort((a, b) => a.earlier - b.earlier);
  const reordered = new Set();
  let most = 0;
  for (const pair of matched) {
    if (pair.revised < most) reordered.add(pair);
    most = Math.max(pair.revised, most);
  }
  let least = Infinity;
  for (const pair of [...matched].reverse()) {
    if (pair.revised > least) reordered.add(pair);
    least = Math.min(pair.revised, least);
  }
  const position = (pair) => pair.revised ?? ((matched.find((match) => match.earlier > pair.earlier)?.revised ?? Infinity) - .5);
  return [...pairs].sort((a, b) => position(a) - position(b) || (a.earlier ?? 0) - (b.earlier ?? 0))
    .map((pair) => ({ ...pair, reordered: reordered.has(pair) }));
}

export function alignRevisionPages(earlier, revised) {
  const before = earlier.map((page) => ({ ...page, terms: terms(page.text) }));
  const after = revised.map((page) => ({ ...page, terms: terms(page.text) }));
  const left = new Set(before);
  const right = new Set(after);
  const pairs = [];
  const pair = (a, b, method) => {
    left.delete(a);
    right.delete(b);
    pairs.push({ earlier: a.number, revised: b.number, method });
  };
  function exact(key, method) {
    for (const [a, b] of uniqueRevisionMatches(before, after, key)) if (left.has(a) && right.has(b)) pair(a, b, method);
  }
  exact((page) => page.visual?.key, 'appearance');
  exact((page) => !page.partial && page.text, 'text');

  const weights = textWeights([...before, ...after]);
  const bestLeft = new Map();
  const bestRight = new Map();
  for (const a of left) {
    for (const b of right) {
      let score = a.text === b.text ? 0 : textSimilarity(a, b, weights);
      if (a.terms.size < 3 && b.terms.size < 3) score = Math.max(score, visualSimilarity(a.visual, b.visual) * .88);
      if (score < .42) continue;
      bestMatch(bestLeft, a, b, score);
      bestMatch(bestRight, b, a, score);
    }
  }
  for (const [a, best] of bestLeft) {
    const b = best.alternative;
    const reverse = bestRight.get(b);
    if (best.score >= .57 && reverse.alternative === a && best.score - Math.max(best.second, reverse.second) >= .09) pair(a, b, 'similar');
  }

  function visitGaps(visit) {
    const stable = orderRevisionPairs(pairs).filter((entry) => !entry.reordered);
    const boundaries = [{ earlier: 0, revised: 0 }, ...stable, { earlier: Infinity, revised: Infinity }];
    for (let i = 1; i < boundaries.length; i++) {
      const start = boundaries[i - 1];
      const end = boundaries[i];
      const a = [...left].filter(({ number }) => number > start.earlier && number < end.earlier);
      const b = [...right].filter(({ number }) => number > start.revised && number < end.revised);
      if (a.length && b.length) visit(a, b);
    }
  }
  visitGaps((a, b) => exactInOrder(a, b, pair));
  // Infer replacements inside equal-sized gaps between stable matches.
  visitGaps((a, b) => { if (a.length === b.length) a.forEach((page, index) => pair(page, b[index], 'position')); });
  return orderRevisionPairs([
    ...pairs,
    ...[...left].map(({ number }) => ({ earlier: number, revised: null })),
    ...[...right].map(({ number }) => ({ earlier: null, revised: number })),
  ]);
}

export function tokenizeRevisionText(text) {
  if (/[^\u0000-\u007f]/u.test(text)) {
    if (segmenter) return Array.from(segmenter.segment(text), ({ segment }) => segment);
    // A word boundary inside a grapheme can make two different symbols
    // look like a shared prefix followed by an unrelated change.
    const boundary = graphemeBoundaryTest();
    const tokens = [];
    for (const { 0: part, index } of text.matchAll(/\p{Script=Han}|[\p{Alphabetic}\p{Mark}\p{Number}_]+|\s+|[^\s]/gu)) {
      if (boundary(text, index)) tokens.push(part);
      else tokens[tokens.length - 1] += part;
    }
    return tokens;
  }
  return text.match(/[A-Za-z0-9_]+|[^\s]| +/g) ?? [];
}

// Myers' shortest edit script, bounded for long or heavily rewritten pages.
function editScript(a, b) {
  const trace = [];
  let frontier = new Map([[1, 0]]);
  for (let distance = 0; distance <= Math.min(maxEdits, a.length + b.length); distance++) {
    const next = new Map();
    trace.push(frontier);
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const down = diagonal === -distance || (diagonal !== distance && frontier.get(diagonal - 1) < frontier.get(diagonal + 1));
      let x = down ? frontier.get(diagonal + 1) : frontier.get(diagonal - 1) + 1;
      let y = x - diagonal;
      while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++; }
      if (x >= a.length && y >= b.length) return backtrack(trace, a, b);
      next.set(diagonal, x);
    }
    frontier = next;
  }
  return null;
}

function backtrack(trace, a, b) {
  const edits = [];
  let x = a.length;
  let y = b.length;
  for (let distance = trace.length - 1; distance >= 0; distance--) {
    const frontier = trace[distance];
    const diagonal = x - y;
    const down = diagonal === -distance || (diagonal !== distance && frontier.get(diagonal - 1) < frontier.get(diagonal + 1));
    const previousX = frontier.get(down ? diagonal + 1 : diagonal - 1);
    const previousY = previousX - (down ? diagonal + 1 : diagonal - 1);
    while (x > previousX && y > previousY) {
      edits.push({ kind: 'same', token: a[--x] });
      y--;
    }
    if (distance > 0) edits.push(down ? { kind: 'added', token: b[--y] } : { kind: 'removed', token: a[--x] });
  }
  return edits.reverse();
}

export function revisionContext(lead, tail) {
  const start = lead.length > 150 ? graphemeClipper()(lead, lead.length - 150, 'right') : 0;
  return { lead: lead.slice(start), tail: previewPrefix(tail, 150) };
}

function context(before, after, lead, tail) {
  const excerpt = (value) => value.length > 450 ? previewPrefix(value, 448) + '…' : value;
  return { before: excerpt(before.join('')), after: excerpt(after.join('')),
    ...revisionContext(lead.slice(-20).join(''), tail.slice(0, 20).join('')) };
}

export function revisionTextChanges(earlier, revised) {
  if (earlier === revised) return { changes: [], total: 0 };
  return revisionTokenChanges(tokenizeRevisionText(earlier), tokenizeRevisionText(revised));
}

export function revisionTokenChanges(a, b, { includeRanges = false, limit = maxChanges } = {}) {
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const first = a.slice(start, a.length - end);
  const second = b.slice(start, b.length - end);
  const leading = a.slice(Math.max(0, start - 20), start);
  const trailing = a.slice(a.length - end, a.length - end + 20);
  const script = editScript(first, second);
  const excerpt = (before, after, lead, tail, earlierEnd, revisedEnd) => {
    const change = context(before, after, lead, tail);
    if (includeRanges) {
      change.earlierRange = [earlierEnd - before.length, earlierEnd];
      change.revisedRange = [revisedEnd - after.length, revisedEnd];
    }
    return change;
  };
  if (!script) return { changes: limit ? [excerpt(first, second, leading, trailing, a.length - end, b.length - end)] : [], total: 1, coarse: true };
  const changes = [];
  let total = 0;
  let lead = leading;
  let before = [];
  let after = [];
  let shared = [];
  let earlierEnd = start;
  let revisedEnd = start;
  const finish = (tail) => {
    if (changes.length < limit) changes.push(excerpt(before, after, lead, tail, earlierEnd - shared.length, revisedEnd - shared.length));
    total++;
    before = [];
    after = [];
  };
  for (const { kind, token } of script) {
    if (kind === 'same') {
      shared.push(token);
      earlierEnd++;
      revisedEnd++;
      continue;
    }
    if (shared.length) {
      if (before.length || after.length) {
        if (shared.join('').trim()) {
          finish(shared);
          lead = shared;
        } else {
          before.push(...shared);
          after.push(...shared);
        }
      } else lead = [...lead, ...shared].slice(-20);
      shared = [];
    }
    if (kind === 'removed') {
      before.push(token);
      earlierEnd++;
    } else {
      after.push(token);
      revisedEnd++;
    }
  }
  if (before.length || after.length) finish([...shared, ...trailing]);
  return { changes, total };
}
