import { graphemeClipper } from '../shared/text-segments.js';

// The two edges of nearby spelling hits can overlap. A cursor per edge
// lets the fallback segmenter keep moving forward through the manuscript.
export function contextClippers() {
  return { before: graphemeClipper(), after: graphemeClipper() };
}

export function sourceChangeContext(source, from, to, width = 42, clip = contextClippers()) {
  const preceding = source.slice(Math.max(0, from - width - 1), from);
  const following = source.slice(to, to + width + 1);
  const before = preceding.slice(1 + Math.max(preceding.lastIndexOf('\r'), preceding.lastIndexOf('\n')));
  const lineEnd = following.search(/[\r\n]/u);
  const after = lineEnd === -1 ? following : following.slice(0, lineEnd);
  return {
    before: before.length > width ? '…' + source.slice(clip.before(source, from - width, 'right'), from) : before,
    value: source.slice(from, to),
    after: after.length > width ? source.slice(to, clip.after(source, to + width, 'left')) + '…' : after,
  };
}

const contextLineUnits = 320;

function sourceLineStart(source, offset) {
  return offset === 0 ? 0 : 1 + Math.max(source.lastIndexOf('\r', offset - 1), source.lastIndexOf('\n', offset - 1));
}

function sourceLineEnd(source, offset) {
  const separator = /[\r\n]/g;
  separator.lastIndex = offset;
  return separator.exec(source)?.index ?? source.length;
}

function clipComparisonSource(clip, source, from, to, keepEnd = false) {
  if (to - from <= contextLineUnits) return source.slice(from, to);
  if (keepEnd) {
    const start = to - contextLineUnits + 1;
    return '…' + source.slice(clip(source, start, 'right'), to);
  }
  const end = from + contextLineUnits - 1;
  return source.slice(from, clip(source, end, 'left')) + '…';
}

export function proposalSourceContext(source, from, to, { line, endLine, endColumn }) {
  const clip = graphemeClipper();
  const start = sourceLineStart(source, from);
  const endsAtNextLine = endColumn === 1 && endLine > line;
  const end = endsAtNextLine ? to : sourceLineEnd(source, to);
  const previousEnd = start - (source.slice(start - 2, start) === '\r\n' ? 2 : 1);
  const nextStart = endsAtNextLine ? to : end + (source.slice(end, end + 2) === '\r\n' ? 2 : 1);
  return {
    prefix: clipComparisonSource(clip, source, start, from, true),
    suffix: clipComparisonSource(clip, source, to, end),
    preceding: previousEnd < 0 ? undefined : {
      line: line - 1, text: clipComparisonSource(clip, source, sourceLineStart(source, previousEnd), previousEnd, true),
    },
    following: nextStart > source.length ? undefined : {
      line: endsAtNextLine ? endLine : endLine + 1, text: clipComparisonSource(clip, source, nextStart, sourceLineEnd(source, nextStart)),
    },
  };
}
