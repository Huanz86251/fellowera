const controls = 'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"])';

function isSpace(event) {
  return event.code === 'Space' || event.key === ' ';
}

function hasModifier(event) {
  return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
}

function onScrollbar(scroller, event) {
  if (event.target !== scroller) return false;
  const box = scroller.getBoundingClientRect();
  const x = event.clientX - box.left - scroller.clientLeft;
  const y = event.clientY - box.top - scroller.clientTop;
  return x < 0 || y < 0 || x >= scroller.clientWidth || y >= scroller.clientHeight;
}

export function bindPreviewPan(scroller) {
  const document = scroller.ownerDocument;
  const binding = new AbortController();
  let held = false;
  let drag = null;

  function showCursor() {
    if (held) scroller.dataset.handPan = drag?.moving ? 'dragging' : 'ready';
    else delete scroller.dataset.handPan;
  }

  function keydown(event) {
    if (!isSpace(event) || event.target !== scroller || document.activeElement !== scroller || event.defaultPrevented ||
        hasModifier(event) || event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return;
    event.preventDefault();
    if (event.repeat) return;
    held = true;
    showCursor();
  }

  function keyup(event) {
    if (!held || !isSpace(event)) return;
    event.preventDefault();
    held = false;
    // Keep the pointer captured until release so the interrupted drag cannot activate the page underneath.
    if (drag) drag.moving = false;
    showCursor();
  }

  function pointerdown(event) {
    if (!held || drag || event.defaultPrevented || event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' ||
        hasModifier(event) || event.target.closest?.(controls) || onScrollbar(scroller, event)) return;
    scroller.setPointerCapture(event.pointerId);
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: true };
    showCursor();
  }

  function pointermove(event) {
    if (!drag?.moving || drag.id !== event.pointerId) return;
    // Physical pointer deltas apply equally to native positive LTR and negative RTL scroll offsets.
    scroller.scrollBy(drag.x - event.clientX, drag.y - event.clientY);
    drag.x = event.clientX;
    drag.y = event.clientY;
  }

  function finishDrag(event) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    showCursor();
  }

  function cancel() {
    const pointer = drag;
    drag = null;
    held = false;
    showCursor();
    if (pointer && scroller.hasPointerCapture(pointer.id)) scroller.releasePointerCapture(pointer.id);
  }

  const options = { signal: binding.signal };
  for (const [event, handle] of Object.entries({ keydown, keyup, pointerdown, pointermove, blur: cancel,
    pointerup: finishDrag, pointercancel: finishDrag, lostpointercapture: finishDrag })) {
    scroller.addEventListener(event, handle, options);
  }
  document.defaultView.addEventListener('blur', cancel, options);
  return () => { binding.abort(); cancel(); };
}
