import { graphemeSegments as fallbackSegments } from 'unicode-segmenter/grapheme';

const nativeGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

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

export function graphemeBoundaryTest() {
  const cut = graphemeClipper();
  return (text, offset) => cut(text, offset, 'left') === offset;
}
