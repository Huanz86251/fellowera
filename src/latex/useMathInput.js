import { isCompositionKey } from '../shared/keyboard.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { editMathSlots, insertMathChoice } from './mathPalette.js';

export function useMathInput(field, value, setValue, clearError, blanks) {
  const [slots, setSlots] = useState([]);
  const [active, setActive] = useState(-1);
  const pendingSelection = useRef(null);
  function focus(selection) {
    const input = field.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(selection.from, selection.to);
    setActive(slots.findIndex((slot) => slot.from === selection.from && slot.to === selection.to));
  }
  useLayoutEffect(() => {
    if (!pendingSelection.current) return;
    const selection = pendingSelection.current;
    pendingSelection.current = null;
    focus(selection);
  }, [value, slots]);
  function choose(choice, range) {
    const input = field.current;
    const result = insertMathChoice(value, range?.from ?? input.selectionStart, range?.to ?? input.selectionEnd, choice, slots);
    pendingSelection.current = result.selection;
    setValue(result.value);
    setSlots(result.slots);
    clearError();
    return result;
  }
  function change(text) {
    setSlots(editMathSlots(value, text, slots));
    setValue(text);
    clearError();
  }
  function select() {
    const input = field.current;
    setActive(slots.findIndex((slot) => input.selectionStart >= slot.from && input.selectionEnd <= slot.to));
  }
  function step(direction, wrap = false) {
    const input = field.current;
    if (blanks.length) {
      const { selectionStart, selectionEnd } = input;
      const forward = direction > 0;
      const next = forward ? blanks.find(({ from }) => from >= selectionEnd) : blanks.findLast(({ to }) => to <= selectionStart);
      const target = next ?? (wrap ? blanks.at(forward ? 0 : -1) : null);
      if (target) focus(target);
      return Boolean(target);
    }
    const current = slots.findIndex((slot) => input.selectionStart >= slot.from && input.selectionEnd <= slot.to);
    const next = slots[current + direction];
    if (next) focus(next);
    return Boolean(next);
  }
  function keydown(event) {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || isCompositionKey(event)) return;
    if (step(event.shiftKey ? -1 : 1)) event.preventDefault();
  }
  return { slots, active, choose, change, select, step, keydown };
}
