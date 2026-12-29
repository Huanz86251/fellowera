const clamp = (value, lower = 0, upper = 1) => Math.max(lower, Math.min(upper, value));
const disabled = (flag) => flag === '0' || flag === 'false';
const fraction = (value) => Math.round(clamp(value) * 10_000) / 10_000;

export function readWorksheetDataBar(rule, extension, color, rightToLeft) {
  const base = rule.dataBar;
  const modern = extension?.dataBar ?? (rule.extended ? base : undefined);
  const options = modern ?? base;
  if (!options || extension && !modern) return null;
  const minLength = Number(options.minLength ?? 10) / 100;
  const maxLength = Number(options.maxLength ?? 90) / 100;
  const positive = color((modern ?? base).fillColor ?? base?.color);
  const axis = modern ? modern.axisPosition ?? 'automatic' : 'none';
  const direction = modern?.direction ?? 'context';
  if (!positive || !Number.isFinite(minLength) || !Number.isFinite(maxLength) || minLength < 0 || maxLength > 1 ||
    maxLength < minLength || !['none', 'middle', 'automatic'].includes(axis) ||
    !['context', 'leftToRight', 'rightToLeft'].includes(direction)) return null;
  const outline = modern && !disabled(modern.border) && modern.border !== undefined ? color(modern.borderColor) : undefined;
  const negative = modern && (modern.negativeBarColorSameAsPositive === undefined || disabled(modern.negativeBarColorSameAsPositive)) ?
    color(modern.negativeFillColor) ?? '#ff0000' : positive;
  const negativeOutline = outline && disabled(modern.negativeBarBorderColorSameAsPositive) ?
    color(modern.negativeBorderColor) ?? outline : outline;
  return {
    minLength, maxLength, positive, negative, outline, negativeOutline, axis,
    axisColor: color(modern?.axisColor) ?? '#000000', gradient: !disabled(modern?.gradient),
    showValue: !disabled(modern?.showValue ?? base?.showValue),
    rtl: direction === 'rightToLeft' || direction === 'context' && rightToLeft,
  };
}

// A range can overflow even when both endpoints are finite. Halving the
// coordinates before subtraction keeps all relative positions unchanged.
export const worksheetRangeScale = (low, high) => Number.isFinite(high - low) ? 1 : .5;

export function projectWorksheetDataBar(style, [low, high]) {
  const { minLength, maxLength, axis, rtl } = style;
  const spanLength = maxLength - minLength;
  const midpoint = axis === 'middle';
  const scale = midpoint ? 1 : worksheetRangeScale(low, high);
  const span = high * scale - low * scale;
  const diverging = axis === 'automatic' && low < 0 && high > 0;
  const negativeOnly = axis === 'automatic' && high <= 0 && low < 0;
  const hasAxis = midpoint || diverging;
  const halfMinimum = minLength / 2;
  const split = midpoint ? .5 : diverging ? (1 - maxLength) / 2 + halfMinimum - spanLength * (low * scale / span) : 0;
  const pivot = hasAxis ? split : negativeOnly ? 1 : 0;
  const axisColor = hasAxis ? style.axisColor : undefined;
  const origin = hasAxis ? fraction(rtl ? 1 - split : split) : undefined;
  const extent = midpoint ? Math.max(Math.abs(low), Math.abs(high)) : span;
  return (value) => {
    if (typeof value !== 'number') return undefined;
    const leftward = negativeOnly || hasAxis && value < 0;
    let length;
    if (hasAxis) {
      const magnitude = Math.abs(midpoint ? clamp(value, Math.min(0, low), Math.max(0, high)) : clamp(value, low, high));
      length = value && magnitude && extent ? halfMinimum + (midpoint ? spanLength / 2 : spanLength) * (magnitude * scale / extent) : 0;
    } else {
      const proportion = span ? clamp((negativeOnly ? high - value : value * scale - low * scale) / span) : .5;
      length = minLength + spanLength * proportion;
    }
    const tip = clamp(pivot + (leftward ? -length : length));
    const start = fraction(rtl ? 1 - pivot : pivot);
    const end = fraction(rtl ? 1 - tip : tip);
    return { start, end, origin, color: value < 0 ? style.negative : style.positive,
      outline: value < 0 ? style.negativeOutline : style.outline,
      axisColor, gradient: style.gradient, showValue: style.showValue };
  };
}

const round = (value) => Math.round(value * 10_000) / 10_000;

function gradientEnd(color) {
  // Native Excel fades toward white even on a cell with a colored background.
  return '#' + [1, 3, 5].map((offset) => {
    const channel = parseInt(color.slice(offset, offset + 2), 16);
    return Math.round(.15 * channel + .85 * 255).toString(16).padStart(2, '0');
  }).join('');
}

export function worksheetBarArtwork(bar, width, height) {
  const insetX = Math.min(.2, 2 / width);
  const top = round(Math.min(.22, 2 / height));
  const bottom = 1 - top;
  const x = (fraction) => round(insetX + (1 - 2 * insetX) * fraction);
  const left = x(Math.min(bar.start, bar.end)), right = x(Math.max(bar.start, bar.end));
  const shapes = [];
  const outlineX = .55 / width, outlineY = .55 / height;
  if (right > left) {
    const fitsOutline = right - left > 2 * outlineX && bottom - top > 2 * outlineY;
    if (bar.outline && fitsOutline) {
      shapes.push(...[top, bottom - outlineY].map((y) => ({ x: left, y: round(y), width: round(right - left),
        height: round(outlineY), color: bar.outline })));
      shapes.push(...[left, right - outlineX].map((x1) => ({ x: round(x1), y: round(top + outlineY), width: round(outlineX),
        height: round(bottom - top - 2 * outlineY), color: bar.outline })));
    }
    if (bar.outline && !fitsOutline) {
      shapes.push({ x: left, y: top, width: round(right - left), height: round(bottom - top), color: bar.outline });
    } else {
      const dx = bar.outline ? outlineX : 0;
      const dy = bar.outline ? outlineY : 0;
      shapes.push({ x: round(left + dx), y: round(top + dy), width: round(right - left - 2 * dx),
        height: round(bottom - top - 2 * dy), color: bar.color,
        ...(bar.gradient && { fade: bar.start > bar.end ? 'left' : 'right', endColor: gradientEnd(bar.color) }) });
    }
  }
  if (bar.axisColor && bar.origin !== undefined) {
    const center = x(bar.origin);
    const axisWidth = round(Math.max(.0005, .55 / width));
    const x1 = round(center - axisWidth / 2);
    const dash = 2.4 / height, step = 3.25 / height;
    for (let y = top; y < bottom; y += step) {
      shapes.push({ x: x1, y: round(y), width: axisWidth, height: round(Math.min(dash, bottom - y)), color: bar.axisColor });
    }
  }
  return shapes;
}
