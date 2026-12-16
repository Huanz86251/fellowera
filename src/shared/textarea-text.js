export const textareaText = (text) => text.replace(/\r\n?/gu, '\n');

export function preserveTextBreaks(previous, value, caret) {
  const displayed = textareaText(previous);
  if (displayed === previous) return value;
  if (displayed === value) return previous;

  // Use the native post-edit caret to keep the right breaks in repeated runs.
  let end = displayed.length;
  let nextEnd = value.length;
  while (end > 0 && nextEnd > caret && displayed[end - 1] === value[nextEnd - 1]) { end--; nextEnd--; }
  let start = 0;
  while (start < end && start < nextEnd && displayed[start] === value[start]) start++;

  let rawStart = start;
  let rawEnd = end;
  for (let pair = previous.indexOf('\r\n'); pair !== -1 && pair < rawEnd; pair = previous.indexOf('\r\n', pair + 2)) {
    if (pair < rawStart) rawStart++;
    rawEnd++;
  }
  const left = previous.slice(0, rawStart);
  const right = value.slice(start, nextEnd) + previous.slice(rawEnd);
  // Keep both visible breaks when the splice joins a lone CR with an LF.
  return left + (left.endsWith('\r') && right.startsWith('\n') ? '\n' : '') + right;
}
