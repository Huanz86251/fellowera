import { fail, mermaidColor, plainLabel } from './mermaid-source.js';
import { maxDiagramObjects } from './model.js';
import { svgColor, svgLength } from './svg-style.js';

const paleColors = {
  aliceblue: '#f0f8ff', lavender: '#e6e6fa', lightblue: '#add8e6', lightcyan: '#e0ffff',
  lightgray: '#d3d3d3', lightgrey: '#d3d3d3', lightgreen: '#90ee90', lightpink: '#ffb6c1',
  lightsalmon: '#ffa07a', palegreen: '#98fb98', whitesmoke: '#f5f5f5',
};
const clip = (value, maximum) => Math.max(0, Math.min(maximum, value));

function hslChannels([hue, saturation, lightness]) {
  if (!saturation.endsWith('%') || !lightness.endsWith('%')) return [];
  const degrees = Number(hue.replace(/deg$/i, ''));
  if (!Number.isFinite(degrees)) return [];
  const turn = ((degrees % 360) + 360) % 360 / 60;
  const s = clip(svgLength(saturation, 1), 1);
  const l = clip(svgLength(lightness, 1), 1);
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const other = chroma * (1 - Math.abs(turn % 2 - 1));
  const channels = [[chroma, other, 0], [other, chroma, 0], [0, chroma, other],
    [0, other, chroma], [other, 0, chroma], [chroma, 0, other]][Math.floor(turn)];
  return channels.map((channel) => (channel + l - chroma / 2) * 255);
}

function sequenceColor(source) {
  const value = source.toLowerCase();
  const token = /^(rgb|hsl)a?\(([^)]+)\)$/.exec(value);
  if (token) {
    const fields = token[2].split(/[\s,/]+/).filter(Boolean);
    if (fields.length !== 3 && fields.length !== 4) return undefined;
    const values = fields.slice(0, 3);
    const channels = token[1] === 'hsl' ? hslChannels(values) : values.map((number) => svgLength(number, 255));
    const opacity = fields.length === 4 ? svgLength(fields[3], 1) : 1;
    if (channels.length !== 3 || ![...channels, opacity].every(Number.isFinite)) return undefined;
    const alpha = clip(opacity, 1);
    if (alpha === 0) return 'none';
    // Native fills are opaque. Composite fractional source colors against the paper.
    return '#' + channels.map((channel) => Math.round(clip(channel, 255) * alpha + 255 * (1 - alpha))
      .toString(16).padStart(2, '0')).join('');
  }
  return mermaidColor(value) ?? (Object.hasOwn(paleColors, value) ? paleColors[value] : svgColor(value, '#000000'));
}

export function sequenceBoxStyle(value, line, syntax) {
  let label = value.trim();
  let fill = 'none';
  if (syntax === 'mermaid') {
    const color = /^(?:(?:rgb|hsl)a?\([^)]*\)|[a-z]+|#[\da-f]+)(?=\s|$)/i.exec(label)?.[0];
    if (color) {
      const paint = sequenceColor(color);
      if (paint !== undefined) {
        fill = paint;
        label = label.slice(color.length).trimStart();
      } else if (/^(?:#|(?:rgb|hsl)a?\()/i.test(color)) fail('sequenceBoxColor', line);
    } else if (/^(?:#|(?:rgb|hsl)a?\()/i.test(label)) fail('sequenceBoxColor', line);
  } else {
    const color = /(?:^|\s)#([\da-z]+)$/i.exec(label);
    if (color) {
      const value = color[1];
      fill = sequenceColor(/^(?:[\da-f]{3}|[\da-f]{6})$/i.test(value) ? '#' + value : value);
      if (fill === undefined) fail('sequenceBoxColor', line);
      label = label.slice(0, color.index).trimEnd();
    }
    label = label.replace(/\\n/g, '\n');
  }
  return { label: plainLabel(label, line), fill, line };
}

export function sequenceBoxScope(capacity = maxDiagramObjects) {
  const stack = [];
  return {
    get current() { return stack.at(-1); },
    open(box) {
      if (stack.length >= capacity) fail('capacity', box.line);
      stack.push(box);
    },
    close(line) {
      if (!stack.pop()) fail('sequenceBoxClosing', line);
    },
    assign(participant, line) {
      const box = stack.at(-1);
      if (!box) return;
      const prior = participant.boxes?.at(-1);
      if (prior && prior !== box) fail('sequenceBoxMember', line);
      if (!prior) participant.boxes = stack.slice();
    },
  };
}

export function sharedBoxDepth(left = [], right = []) {
  let depth = 0;
  while (depth < left.length && left[depth] === right[depth]) depth++;
  return depth;
}

export function orderSequenceParticipants(participants) {
  const ordered = [];
  const children = new Map();
  for (const participant of participants) {
    let list = ordered;
    for (const box of participant.boxes ?? []) {
      if (!children.has(box)) {
        const group = [];
        children.set(box, group);
        list.push(group);
      }
      list = children.get(box);
    }
    list.push(participant);
  }
  return ordered.flat(Infinity);
}
