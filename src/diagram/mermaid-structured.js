import { layoutMindMap } from './mind-map-drawing.js';
import { boundPoint, boxItem, diagramBoxLimit, diagramDefaults, diagramObjectCapacity, maxDiagramObjects } from './model.js';
import { fail, mermaidSourceLines, plainLabel, readMermaidSource } from './mermaid-source.js';
import { measureFigureText, wrapFigureText } from './scene.js';

const labels = [
  ['((', '))', 'ellipse'], ['{{', '}}', 'hexagon'], ['[', ']', 'rectangle'], ['(', ')', 'rounded'],
  ['))', '((', 'rounded'], [')', '(', 'cloud'],
];

function mindMap({ part, note, notes }, lines, direction, verify) {
  const branch = [];
  let count = 0;
  let root;
  for (const { value, line } of lines) {
    if (/^::/u.test(value)) {
      note('config', line);
      continue;
    }
    const indent = part.lines[line - part.base].match(/^\s*/u)[0].replaceAll('\t', '    ').length;
    while (branch.length && indent <= branch.at(-1).indent) branch.pop();
    if (root && !branch.length) fail('structure', line);
    const body = value.replace(/::(?:icon\(|:).*$/iu, '').trimEnd();
    if (body !== value) note('config', line);
    const rest = body.replace(/^[\p{L}\p{M}\p{N}_-]*/u, '');
    // Mermaid permits plain text without a node ID as well as id((label)).
    const pattern = labels.find(([left]) => rest.startsWith(left));
    if (pattern && !rest.endsWith(pattern[1])) fail('unclosed', line);
    const label = plainLabel(pattern ? rest.slice(pattern[0].length, -pattern[1].length) : body, line);
    if (!label) fail('structure', line);
    const topic = { id: ++count, label, notes: [], children: [] };
    if (pattern) topic.appearance = { shape: pattern[2] };
    if (branch.length) branch.at(-1).topic.children.push(topic);
    else root = topic;
    verify(count * 2 - 1, line);
    branch.push({ indent, topic });
  }
  if (!root) fail('empty');
  const objects = layoutMindMap(root, direction);
  if (!objects) fail('outlineLayout');
  return { objects, outline: root, nodeCount: count, edgeCount: count - 1, notes };
}

const header = { fill: '#245747', textColor: '#ffffff', bold: true };
const section = { fill: '#dbeee4', bold: true };
const emphasis = { fill: '#eef6f0', bold: true };
const regular = { fill: '#ffffff' };
const critical = { fill: '#fae7db', textColor: '#783812', bold: true };
const marker = { fill: '#ebe9fa', textColor: '#4a3b80', bold: true };
const finished = { fill: '#e7eee9', textColor: '#43584f' };

// Keep every date expression, duration, dependency and task tag verbatim.
// This is an editable schedule table. It never guesses dates for Mermaid's
// custom calendars, workweek exclusions, callbacks or expressions.
function schedule({ title, note, notes }, lines, gantt, verify) {
  const objects = [];
  const full = 780;
  const left = gantt ? 320 : 196;
  let y = 0, rows = 0, previous;
  function row(primary, style, line, secondary) {
    const cells = secondary === undefined ? [[primary, full, style]] :
      [[primary, left, style], [secondary, full - left - 6, regular]];
    verify(objects.length + cells.length, line);
    const fontSize = 18;
    const height = Math.max(48, ...cells.map(([label, width, paint]) =>
      wrapFigureText(label, width * .87, fontSize, (text, size) => measureFigureText(text, size, paint)).length * 26 + 20));
    if (height > diagramBoxLimit.height || y + height > 2 * (boundPoint([Infinity, Infinity])[1] - 32)) fail('sequenceLayout', line);
    let x = -full / 2;
    for (const [label, width, paint] of cells) {
      const style = { ...diagramDefaults, weight: 1.4, color: '#6c8d80', textColor: '#16382b', fontSize, ...paint };
      objects.push(boxItem(objects.length + 1, 'shape', 'rectangle', { x, y, width, height }, style, label));
      x += width + 6;
    }
    y += height + 6;
  }
  if (title) row(title, header);
  for (const { value, line } of lines) {
    if (/^click\s+/iu.test(value)) {
      note('action', line);
      continue;
    }
    if (/^(?:axisFormat|tickInterval|todayMarker|weekday|compact|topAxis|accTitle|accDescr)\b/iu.test(value)) {
      note('config', line);
      continue;
    }
    if (/^(?:title|section)\s+/iu.test(value) || gantt && /^(?:dateFormat|excludes|includes|weekend)\s+/iu.test(value)) {
      const heading = /^(?:title|section)\s+/iu.exec(value);
      row(plainLabel(value.slice(heading?.[0].length ?? 0), line), /^title\s/iu.test(value) ? header : section, line);
      previous = undefined;
      continue;
    }
    const colon = value.indexOf(':');
    if (gantt) {
      if (colon < 1) fail('structure', line);
      const label = plainLabel(value.slice(0, colon), line);
      const data = plainLabel(value.slice(colon + 1), line);
      if (!label || !data) fail('structure', line);
      const tags = data.split(',').map(word => word.trim());
      const paint = tags.includes('milestone') ? marker : tags.includes('done') ? finished :
        tags.includes('crit') ? critical : emphasis;
      row(label, paint, line, data);
    } else {
      // In timelines a period may be followed by several events, including
      // continuation lines beginning with a colon.
      const [period, ...events] = value.split(/(?<!\d):|:(?!\d)/u).map(field => field.trim());
      if (period) previous = plainLabel(period, line);
      if (!previous || events.some(item => !item)) fail('structure', line);
      if (!events.length) row(previous, emphasis, line);
      for (const event of events) row(previous, emphasis, line, plainLabel(event, line));
    }
    rows++;
  }
  if (!rows) fail('empty');
  for (const object of objects) object.y -= (y - 6) / 2;
  return { objects, nodeCount: objects.length, edgeCount: 0, notes };
}

export function planMermaidStructure(source, available = maxDiagramObjects, direction = 'right') {
  try {
    const parsed = readMermaidSource(source);
    const lines = mermaidSourceLines(parsed.part, parsed.note);
    const heading = lines.next().value;
    if (!heading || !/^(?:mindmap|timeline|gantt)$/iu.test(heading.value)) fail('structure', heading?.line);
    function verify(count, line) {
      const limit = Math.min(available, maxDiagramObjects);
      if (count > limit) fail('capacity', line, diagramObjectCapacity(limit, count));
    }
    const kind = heading.value.toLowerCase();
    return kind === 'mindmap' ? mindMap(parsed, lines, direction, verify) : schedule(parsed, lines, kind === 'gantt', verify);
  } catch (error) {
    if (!error.code) throw error;
    return { issue: { code: error.code, line: error.line, detail: error.detail } };
  }
}
