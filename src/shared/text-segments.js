import { graphemeSegments as fallbackSegments } from 'unicode-segmenter/grapheme';

const nativeGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

// Keep mandatory breaks in pasted text before XML cleaning strips control
// characters. A break inside a cell or hyperlink should not split the object.
export function normalizeLineBreaks(text) {
  return text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/gu, '\n');
}

export function graphemeSegments(text) {
  return nativeGraphemes?.segment(text) ?? fallbackSegments(text);
}

// Reuse one cursor for ordered offsets. Keep it local to the current render
// or search, so there is no global cache of project text.
export function graphemeClipper() {
  let previous, segments, iterator, start = 0, end = 0;
  return (text, offset, direction) => {
    if (offset <= 0) return 0;
    if (offset >= text.length) return text.length;
    if (text.charCodeAt(offset - 1) < 128 && text.charCodeAt(offset) < 128) {
      if (text[offset - 1] !== '\r' || text[offset] !== '\n') return offset;
      return direction === 'right' ? offset + 1 : offset - 1;
    }
    if (previous !== text || (!nativeGraphemes && offset < start)) {
      previous = text;
      segments = nativeGraphemes?.segment(text);
      if (!segments) iterator = fallbackSegments(text);
      start = end = 0;
    }
    if (segments) {
      const part = segments.containing(offset);
      start = part.index;
      end = start + part.segment.length;
    } else {
      // Several matches may fall inside one conjunct. Only rewind before its start.
      while (end < offset) {
        start = end;
        end += iterator.next().value.segment.length;
      }
    }
    if (offset === start || offset === end) return offset;
    return direction === 'right' ? end : start;
  };
}

// Respect UTF-16 limits without splitting user-visible characters.
export function previewPrefix(text, max) {
  if (text.length <= max) return text;
  // Include one full code point beyond the cut without segmenting a large field.
  const prefix = text.slice(0, max + 2);
  const cut = graphemeClipper();
  return prefix.slice(0, cut(prefix, max, 'left')).replace(/[\ud800-\udbff]$/, '');
}

// A byte budget can stop inside a code point or between parts of the same
// displayed character. Keep the caller's spelling and normalization.
export function utf8Prefix(text, maxBytes) {
  if (maxBytes <= 0) return '';
  const encoder = new TextEncoder();
  if (text.length <= maxBytes && encoder.encode(text).length <= maxBytes) return text;
  const { read } = encoder.encodeInto(text, new Uint8Array(maxBytes));
  return previewPrefix(text, read);
}

// Some importers count Unicode code points, so astral characters consume
// one slot. Stop as soon as we have the offset for the existing budget.
export function previewPointPrefix(text, maxPoints) {
  if (text.length <= maxPoints) return text;
  let offset = 0;
  for (const point of text) {
    if (maxPoints-- <= 0) break;
    offset += point.length;
  }
  return previewPrefix(text, offset);
}

// A textarea exposes LF for each CRLF in the file. Diagnostics still refer
// to raw UTF-16 offsets. A caret at the end of input must stay collapsed.
export function textareaDiagnosticRange(source, value, offset) {
  let at = offset;
  if (source.length !== value.length) {
    if (source[at - 1] === '\r' && source[at] === '\n') at--;
    at = source.slice(0, at).replace(/\r\n/g, '\n').length;
  }
  const clip = graphemeClipper();
  return [clip(value, at, 'left'), clip(value, at + 1, 'right')];
}

export function graphemeBoundaryTest() {
  const cut = graphemeClipper();
  return (text, offset) => cut(text, offset, 'left') === offset;
}

// Clip context inward. If one character spans the cut and the match
// itself, show that character instead of clipping the match away.
export function graphemeExcerpt(text, start, end, hitStart, hitEnd) {
  if (start <= 0 && end >= text.length) return text;
  const cut = graphemeClipper();
  let left = cut(text, start, 'right');
  if (left > hitStart) left = cut(text, hitStart, 'left');
  let right = cut(text, end, 'left');
  if (right < hitEnd) right = cut(text, hitEnd, 'right');
  return (left ? '…' : '') + text.slice(left, right) + (right < text.length ? '…' : '');
}
