const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;
const combiningMark = /\p{Mark}/u;

function estimatedAdvance(char) {
  if (combiningMark.test(char)) return 0;
  if (eastAsian.test(char)) return 1;
  if (/\s/u.test(char)) return 0.3;
  if (/[ilI.,'!]/.test(char)) return 0.28;
  if (/[MWmw@]/.test(char)) return 0.85;
  return /[A-Z0-9]/.test(char) ? 0.6 : 0.52;
}

function lineWidths(text) {
  let width = 0, run = 0, longest = 0;
  for (const char of text) {
    const advance = estimatedAdvance(char);
    width += advance;
    if (eastAsian.test(char)) {
      longest = Math.max(longest, run, advance);
      run = 0;
    } else if (/[^\S\u00a0\u202f]/u.test(char)) {
      longest = Math.max(longest, run);
      run = 0;
    } else run += advance;
  }
  return { width, longest: Math.max(longest, run) };
}

function columnDemand(lines) {
  const widths = [];
  let longest = 0;
  for (const { text, scale } of lines) {
    const measured = lineWidths(text);
    longest = Math.max(longest, measured.longest * scale);
    widths.push(measured.width * scale);
  }
  widths.sort((left, right) => left - right);
  // A long unbreakable value must keep its share. Wrapped prose uses a typical upper width
  // so a single long note does not take the space assigned to every other column.
  const typical = widths[Math.floor((widths.length - 1) * 0.85)] ?? 0;
  const minimum = longest + 3.5;
  return { typical: Math.max(typical, longest), weight: minimum + 4 * Math.sqrt(Math.max(0, typical - minimum)) };
}

function proportions(weights) {
  const highest = Math.max(...weights);
  const scaled = weights.map((weight) => weight / highest);
  const total = scaled.reduce((sum, weight) => sum + weight, 0);
  let used = 0, consumed = 0;
  const shares = scaled.map((weight) => {
    consumed += weight;
    const end = Math.round(1000 * (consumed / total));
    const share = end - used;
    used = end;
    return share / 1000;
  });
  return shares.every((share) => share > 0) ? shares : null;
}

export function wordColumnLayout(lines, fixedWidths, mode) {
  const equal = { sizes: null, kind: 'equal' };
  if (mode === 'equal' || lines.length < 2) return equal;
  if (mode === 'automatic' && fixedWidths) {
    const fixed = proportions(fixedWidths);
    if (fixed) return { sizes: fixedWidths.every((width) => width === fixedWidths[0]) ? null : fixed, kind: 'word' };
  }
  const demand = lines.map(columnDemand);
  const weights = demand.map(({ weight }) => weight);
  if (Math.max(...weights) < 1.2 * Math.min(...weights) ||
      mode === 'automatic' && demand.every(({ typical }) => typical < 12)) return equal;
  const sizes = proportions(weights);
  return sizes ? { sizes, kind: 'contents' } : equal;
}
