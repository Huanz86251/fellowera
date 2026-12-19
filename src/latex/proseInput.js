import { isCompositionKey } from '../shared/keyboard.js';

export function proseKeys(t) {
  return t('Enter 分段，Shift+Enter 换行', 'Enter for a paragraph, Shift+Enter for a line break');
}

// The textarea also accepts pasted plain text. A blank line means a new
// paragraph. Keep native single line breaks for Shift+Enter and old drafts.
export function paragraphKey(event) {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
      event.defaultPrevented || isCompositionKey(event)) return;
  const field = event.currentTarget;
  const { value, selectionStart, selectionEnd, maxLength } = field;
  event.preventDefault();
  event.stopPropagation();
  if (maxLength >= 0 && value.length - (selectionEnd - selectionStart) + 2 > maxLength) return;
  // Native editing preserves the browser undo stack where supported.
  if (field.ownerDocument.execCommand?.('insertText', false, '\n\n')) return;
  field.setRangeText('\n\n', selectionStart, selectionEnd, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
