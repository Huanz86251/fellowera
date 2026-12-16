export const boundPanelWidth = (value, min, max) => Math.max(min, Math.min(max, value));

export function panelWidthForKey(key, { size, min, max, inverse, step = 12, largeStep }, shift) {
  if (largeStep && key === 'Home') return min;
  if (largeStep && key === 'End') return max;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return undefined;
  const amount = shift && largeStep ? largeStep : step;
  const direction = (key === 'ArrowLeft' ? -1 : 1) * (inverse ? -1 : 1);
  return boundPanelWidth(size + direction * amount, min, max);
}

export function createPanelResizeFrame(preview, schedule = requestAnimationFrame, cancel = cancelAnimationFrame) {
  let frame = null;
  let latest;
  return {
    move(value) {
      latest = value;
      if (frame !== null) return;
      frame = schedule(() => {
        frame = null;
        preview(latest);
      });
    },
    cancel() {
      if (frame !== null) cancel(frame);
      frame = null;
    },
  };
}
