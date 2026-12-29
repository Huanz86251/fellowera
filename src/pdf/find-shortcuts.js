import { isCompositionKey } from '../shared/keyboard.js';
export const nextMatchKeys = 'F3 Control+g Meta+g';
export const previousMatchKeys = 'Shift+F3 Control+Shift+g Meta+Shift+g';

// Only the active PDF's own text search may use the browser's repeat-find keys.
export function matchDirection(event, input) {
  if (!input || event.defaultPrevented || isCompositionKey(event) || event.altKey) return 0;
  const command = event.ctrlKey || event.metaKey;
  if (command ? event.key.toLowerCase() !== 'g' : event.key !== 'F3') return 0;
  const scope = input.closest('.pdf-reading-workbench, .pdf-editor');
  const target = event.target;
  if (!scope || document.querySelector('dialog[open]')) return 0;
  if (target !== input && target !== document.body && (!scope.contains(target) ||
      target.isContentEditable || target.closest('input, textarea, select'))) return 0;
  return event.shiftKey ? -1 : 1;
}
