const colors = {
  green: '#27815f', amber: '#c58a24', red: '#c74d3e', gray: '#737d83', black: '#30383e', pink: '#d9898a',
};
const accent = '#325f75';
const muted = '#d8e2e7';

function circle(x, y, r) {
  return `M${x - r} ${y} a${r} ${r} 0 1 0 ${2 * r} 0 a${r} ${r} 0 1 0 ${-2 * r} 0 Z`;
}

function box(x, y, width, height) {
  return `M${x} ${y} h${width} v${height} h${-width} Z`;
}

const roundFrame = circle(8, 8, 6.4);
const star = 'M8 1.5 10.1 5.8 14.8 6.5 11.4 9.8 12.2 14.5 8 12.3 3.8 14.5 4.6 9.8 1.2 6.5 5.9 5.8Z';
const paths = {
  circle: roundFrame,
  flag: 'M3 2.5H5V3H13L10 6.5 13 10H5V14H3Z',
  'arrow-down': 'M2 8H6V2H10V8H14L8 14Z',
  'arrow-downright': 'M13.5 13.5H5V11H9.1L2.2 4.1 4.1 2.2 11 9.1V5H13.5Z',
  'arrow-right': 'M8 2V6H2V10H8V14L14 8Z',
  'arrow-upright': 'M13.5 2.5H5V5H9.1L2.2 11.9 4.1 13.8 11 6.9V11H13.5Z',
  'arrow-up': 'M2 8H6V14H10V8H14L8 2Z',
  'triangle-up': 'M8 3.5 14.5 12.5H1.5Z',
  'triangle-down': 'M8 12.5 14.5 3.5H1.5Z',
  diamond: 'M8 1.5 14.5 8 8 14.5 1.5 8Z',
  dash: box(2, 6.6, 12, 2.8),
  cross: 'M5.2 3.5 8 6.3 10.8 3.5 12.5 5.2 9.7 8 12.5 10.8 10.8 12.5 8 9.7 5.2 12.5 3.5 10.8 6.3 8 3.5 5.2Z',
  check: 'M3.2 8 4.8 6.4 7 8.6 11.4 4.2 13 5.8 7 11.9Z',
  warning: box(6.9, 3.5, 2.2, 6.2) + circle(8, 11.5, 1.15),
};
const tones = { cross: 'red', warning: 'amber', check: 'green' };
const layer = (d, color) => ({ d, color });

function meter(value, squares) {
  return Array.from({ length: 4 }, (_, index) => {
    const d = squares ? box(2 + 6.5 * (index % 2), 2 + 6.5 * Math.floor(index / 2), 5.4, 5.4) :
      box(2 + index * 3.2, 10 - index * 2.4, 2.6, 4 + index * 2.4);
    return layer(d, index < value ? accent : muted);
  });
}

function quarterDisc(value) {
  const shapes = [layer(roundFrame, accent), layer(circle(8, 8, 5.25), muted)];
  const end = ['8 2.75', '13.25 8', '8 13.25', '2.75 8'][value];
  if (value === 4) return shapes.slice(0, 1);
  if (value > 0) shapes.push(layer(`M8 8V2.75A5.25 5.25 0 ${value === 3 ? 1 : 0} 1 ${end}Z`, accent));
  return shapes;
}

function iconPaths(mark) {
  const parts = mark.split('-');
  const tone = parts.pop();
  const symbol = parts.join('-');
  if (symbol === 'badge') return [layer(roundFrame, colors[tones[tone]]), layer(paths[tone], '#ffffff')];
  if (symbol === 'light') return [layer(roundFrame, '#435158'), layer(circle(8, 8, 4.9), colors[tone])];
  if (symbol === 'rating' || symbol === 'boxes') return meter(Number(tone), symbol === 'boxes');
  if (symbol === 'quarters') return quarterDisc(Number(tone));
  if (symbol === 'star') {
    if (tone === '1') return [layer(star, muted), layer('M8 1.5V12.3L3.8 14.5 4.6 9.8 1.2 6.5 5.9 5.8Z', colors.amber)];
    return [layer(star, tone === '2' ? colors.amber : muted)];
  }
  return [layer(paths[symbol], colors[tone])];
}

export function worksheetIconArtwork({ mark, rtl }, width, height) {
  const inset = 2;
  const size = Math.max(0, Math.min(14, height - 2 * inset, (width - 2 * inset) * .45));
  if (!size || mark === 'none') return undefined;
  const bounds = { x: (rtl ? width - inset - size : inset) / width, y: (height - size) / (2 * height),
    width: size / width, height: size / height };
  return { shapes: iconPaths(mark).map((part) => ({ ...bounds, ...part, mark })), size, inset };
}
