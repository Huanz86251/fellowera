import { formLayoutPage } from './form-layout.js';
import { fieldAppearanceText, fieldValue, visibleFormWidget } from './form-values.js';

const styledKinds = new Set(['text', 'combobox', 'listbox', 'checkbox', 'radio', 'pushbutton', 'signature']);
const textKinds = new Set(['text', 'combobox', 'listbox', 'pushbutton']);
const markKinds = new Set(['checkbox', 'radio']);

export const formBorderStyles = ['solid', 'dashed', 'beveled', 'inset', 'underline'];
export const formMarkStyles = ['check', 'cross', 'star', 'circle', 'square', 'diamond'];
const alignment = ['left', 'center', 'right'];

export const formAppearanceHasText = (kind) => textKinds.has(kind);
export const formAppearanceHasMark = (kind) => markKinds.has(kind);

export function canStyleFormWidget(widget, encrypted) {
  const field = widget.fieldInfo;
  return visibleFormWidget(widget) && styledKinds.has(field.kind) && !widget.hasMark && !widget.locked && !widget.lockedContents &&
    (!encrypted || field.kind !== 'combobox' || fieldAppearanceText(field, fieldValue(field)) === fieldValue(field));
}

export function appearanceValuesEqual(left, right) {
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value, index) =>
    appearanceValuesEqual(value, right[index]));
  if (typeof left === 'number' && typeof right === 'number') return Math.abs(left - right) < 0.0001;
  return left === right;
}

export function commonAppearanceValue(widgets, key) {
  const value = widgets[0]?.[key];
  return widgets.every((widget) => appearanceValuesEqual(widget[key], value)) ? value : undefined;
}

function appearanceNumber(input, max) {
  const value = String(input).trim().normalize('NFKC');
  const parsed = /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value) ? Number(value) : NaN;
  return parsed >= 0 && parsed <= max ? parsed : null;
}

export function formAppearancePlan(widgets, draft) {
  const next = { ...draft };
  for (const [key, maximum] of [['fontSize', 1000], ['strokeWidth', 100]]) {
    if (!Object.hasOwn(draft, key)) continue;
    next[key] = appearanceNumber(draft[key], maximum);
    if (next[key] === null) return { issue: key, changes: [] };
  }
  for (const key of ['color', 'interiorColor', 'fontColor']) {
    if (Object.hasOwn(next, key) && next[key] !== null && !/^#[\da-f]{6}$/iu.test(next[key])) {
      return { issue: key, changes: [] };
    }
  }
  if (next.textAlign && !alignment.includes(next.textAlign)) return { issue: 'textAlign', changes: [] };
  if (next.borderStyle && !formBorderStyles.includes(next.borderStyle)) return { issue: 'borderStyle', changes: [] };
  if (next.checkStyle && !formMarkStyles.includes(next.checkStyle)) return { issue: 'checkStyle', changes: [] };

  const changes = [];
  for (const widget of widgets) {
    const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) => !appearanceValuesEqual(widget[key], value)));
    if (patch.borderStyle === 'dashed' && !widget.dashArray?.length) patch.dashArray = [3, 2];
    if (Object.keys(patch).length) changes.push({ widget, patch });
  }
  return { changes };
}

export function appearancePreviewBounds(page, widgets, viewport) {
  const { entries, width, height } = formLayoutPage(page, widgets);
  if (!entries.length || width <= 0 || height <= 0) return undefined;
  const rectangles = entries.map(({ original }) => original);
  const padding = 24;
  const left = Math.max(0, Math.min(...rectangles.map(({ x }) => x)) - padding);
  const top = Math.max(0, Math.min(...rectangles.map(({ y }) => y)) - padding);
  const right = Math.min(width, Math.max(...rectangles.map(({ x, width }) => x + width)) + padding);
  const bottom = Math.min(height, Math.max(...rectangles.map(({ y, height }) => y + height)) + padding);
  if (right <= left || bottom <= top) return undefined;
  const sx = viewport.width / width;
  const sy = viewport.height / height;
  return { x: left * sx, y: top * sy, width: (right - left) * sx, height: (bottom - top) * sy };
}
