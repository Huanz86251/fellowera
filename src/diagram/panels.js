export const maxFigurePanels = 240;
export const maxPanelName = 80;
export const maxPanelLabel = 12;
export const emptyFigurePanels = Object.freeze([]);
const side = 24_000;
const origin = 18_000;

export function validPanelBox({ x, y, width, height }) {
  return [x, y, width, height].every(Number.isFinite) && Math.abs(x) <= origin && Math.abs(y) <= origin &&
    width >= 16 && height >= 16 && width <= side && height <= side;
}

export function readFigurePanels(value) {
  if (value === undefined) return emptyFigurePanels;
  if (!Array.isArray(value) || value.length > maxFigurePanels) throw new Error('Invalid figure panels.');
  const seen = new Set();
  return value.map((panel) => {
    if (!Number.isInteger(panel?.id) || panel.id < 1 || panel.id > 1_000_000 || seen.has(panel.id) ||
        typeof panel.name !== 'string' || !panel.name.trim() || panel.name.length > maxPanelName ||
        typeof panel.label !== 'string' || panel.label.length > maxPanelLabel || !validPanelBox(panel)) {
      throw new Error('Invalid figure panel.');
    }
    seen.add(panel.id);
    const { id, name, label, x, y, width, height } = panel;
    return { id, name: name.trim(), label: label.trim(), x, y, width, height };
  });
}

export function panelLetter(index) {
  let label = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    label = String.fromCharCode(65 + (number - 1) % 26) + label;
  }
  return label;
}

export function overlapPanelBox(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function panelBounds(boxes) {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}
