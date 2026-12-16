export function multilineAppearanceSize(widget, value) {
  const box = widget.box ?? widget.rect;
  const inset = 6 + (widget.strokeWidth ?? 0) * 2;
  const width = Math.max(1, box.width - inset);
  const height = Math.max(1, box.height - inset);
  const lines = value.split(/\r\n?|\n/).map((line) => [...line].length * 1.05);
  const fits = (size) => lines.reduce((rows, advance) => rows + Math.max(1, Math.ceil(advance * size / width)), 0) * size * 1.5 <= height;
  if (widget.fontSize > 0 && fits(widget.fontSize)) return null;
  const initial = Math.min(14, widget.fontSize || 14);
  for (let size = initial; size > 4; size -= .5) {
    if (fits(size)) return size;
  }
  return Math.min(4, initial);
}
