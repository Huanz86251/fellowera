import { graphemeSegments as fallbackSegments } from 'unicode-segmenter/grapheme';

const nativeGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function graphemeSegments(text) {
  return nativeGraphemes?.segment(text) ?? fallbackSegments(text);
}

// Keep one scan of the current line or file, never a global cache of project text.
export function graphemeBoundaryTest() {
  let previous, segments, iterator, start = 0, end = 0;
  return (text, offset) => {
    if (offset === 0 || offset === text.length) return true;
    if (text.charCodeAt(offset - 1) < 128 && text.charCodeAt(offset) < 128) {
      return text[offset - 1] !== '\r' || text[offset] !== '\n';
    }
    if (previous !== text || (!nativeGraphemes && offset < start)) {
      previous = text;
      segments = nativeGraphemes?.segment(text);
      if (!segments) iterator = fallbackSegments(text);
      start = end = 0;
    }
    if (segments) return segments.containing(offset).index === offset;
    // Several matches may fall inside one conjunct. Only rewind before its start.
    while (end < offset) {
      start = end;
      end += iterator.next().value.segment.length;
    }
    return offset === start || offset === end;
  };
}
