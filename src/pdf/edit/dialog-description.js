// Link the visible description before Dialog opens and moves focus to its first control.
export function linkDialogDescription(label) {
  const dialog = label.closest('dialog');
  if (!dialog) return;
  const previous = dialog.getAttribute('aria-describedby');
  const linked = [previous, label.id].filter(Boolean).join(' ');
  dialog.setAttribute('aria-describedby', linked);
  return () => {
    if (dialog.getAttribute('aria-describedby') !== linked) return;
    if (previous) dialog.setAttribute('aria-describedby', previous);
    else dialog.removeAttribute('aria-describedby');
  };
}
