import { findClusterBreak } from '@codemirror/state';

const nativeGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function* graphemeSegments(text) {
  if (nativeGraphemes) {
    yield* nativeGraphemes.segment(text);
    return;
  }
  for (let index = 0; index < text.length;) {
    const next = findClusterBreak(text, index);
    yield { segment: text.slice(index, next), index };
    index = next;
  }
}

// Reuse the segmentation of the current line or file for a scan. Never keep
// project text in a global cache, or split a base character from its marks.
export function graphemeBoundaryTest() {
  let previous, segments, cursor = 0;
  return (text, offset) => {
    if (offset === 0 || offset === text.length) return true;
    if (text.charCodeAt(offset - 1) < 128 && text.charCodeAt(offset) < 128) {
      return text[offset - 1] !== '\r' || text[offset] !== '\n';
    }
    if (previous !== text) {
      previous = text;
      segments = nativeGraphemes?.segment(text);
      cursor = 0;
    }
    if (segments) return segments.containing(offset).index === offset;
    if (cursor > offset) cursor = 0;
    while (cursor < offset) cursor = findClusterBreak(text, cursor);
    return cursor === offset;
  };
}
