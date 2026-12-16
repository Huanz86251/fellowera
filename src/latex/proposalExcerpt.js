import { graphemeSegments } from '../shared/text-segments.js';

const clusters = text => Array.from(graphemeSegments(text), part => part.segment);
const manyLines = text => text.split(/\r\n|[\r\n]/u, 5).length > 4;
const long = text => text.length > 120 || manyLines(text);

// Keep the edges of a replacement and the closest common words. A simple
// line clamp could make a changed number at the end appear unchanged.
function excerpt(units, start, end) {
  const left = units.slice(Math.max(0, start - 20), start).join('').split(/[\r\n]/u).at(-1);
  const right = units.slice(end, end + 20).join('').split(/[\r\n]/u)[0];
  const body = units.slice(start, end);
  const original = body.join('');
  const leading = units.slice(0, start).join('').length > left.length ? '…' : '';
  const trailing = units.slice(end).join('').length > right.length ? '…' : '';
  if (body.length <= 72 && !manyLines(original)) return leading + left + original + right + trailing;
  const head = body.slice(0, 48).join('').split(/\r\n|[\r\n]/u).slice(0, 2).join('\n');
  const tail = body.slice(-20).join('').split(/[\r\n]/u).at(-1);
  return leading + left + head + '…' + tail + right + trailing;
}

export function proposalExcerpt(before, after) {
  if (!long(before) && !long(after)) return null;
  const a = clusters(before);
  const b = clusters(after);
  let start = 0;
  let suffix = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (suffix < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const prior = excerpt(a, start, a.length - suffix);
  const next = excerpt(b, start, b.length - suffix);
  return prior === next || (prior === before && next === after) ? null : { before: prior, after: next };
}
