const leafName = (field) => field.trimStart().match(/^<((?:\\.|[^>])*)>/)?.[1].replace(/\\(.)/g, '$1') || null;

// Match the record grammar's leaf order to the rectangles Graphviz laid out.
export function graphvizRecordPorts(label) {
  const leaves = [];
  const scopes = [{ field: '', nested: false }];
  for (const token of label.match(/\\[\s\S]|[^{}|\\]+|[{}|\\]/g) ?? []) {
    const current = scopes.at(-1);
    if (token === '{') {
      current.nested = true;
      scopes.push({ field: '', nested: false });
    } else if (token === '|' || token === '}') {
      if (!current.nested) leaves.push(leafName(current.field));
      if (token === '}' && scopes.length > 1) scopes.pop();
      else Object.assign(current, { field: '', nested: false });
    } else current.field += token;
  }
  const root = scopes[0];
  if (!root.nested) leaves.push(leafName(root.field));
  return leaves;
}

export const recordShape = (item) => item.shape === 'record' || item.shape === 'Mrecord';

// Graphviz emits rects for record, but only a curved frame and divider paths
// for Mrecord. Dividers are in field order. Split at a line that spans the
// entire current box, then visit the left or upper half first.
function roundedBoxes(node, count) {
  const paths = node._draw_ ?? [];
  const frame = paths.find(part => part.op === 'b' || part.op === 'B')?.points;
  const lines = paths.filter(part => part.op === 'L').map(part => part.points);
  if (!frame?.length || lines.length + 1 !== count || lines.some(line => line?.length !== 2)) return [];
  const xs = frame.map(([x]) => x);
  const ys = frame.map(([, y]) => y);
  const outer = { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
  // Graphviz rounds extra space between short fields to whole points.
  // The last divider endpoint can fall just short of the rounded frame.
  const spans = (a, b, low, high) => Math.abs(Math.min(a, b) - low) < 1 && Math.abs(Math.max(a, b) - high) < 1;
  const pending = [{ box: outer, first: 0, end: lines.length }];
  const fields = [];
  while (pending.length) {
    const { box, first, end } = pending.pop();
    const { left, bottom, right, top } = box;
    if (!(right > left && top > bottom)) return [];
    if (first === end) {
      fields.push(box);
      continue;
    }
    let cut = first;
    for (; cut < end; cut++) {
      const [[x, y], [u, v]] = lines[cut];
      const vertical = x === u && spans(y, v, bottom, top);
      const horizontal = y === v && spans(x, u, left, right);
      if (!vertical && !horizontal) continue;
      const before = vertical ? { ...box, right: x } : { ...box, bottom: y };
      const after = vertical ? { ...box, left: x } : { ...box, top: y };
      pending.push({ box: after, first: cut + 1, end }, { box: before, first, end: cut });
      break;
    }
    if (cut === end) return [];
  }
  return fields;
}

export function graphvizRecordFields(node, readBox, available) {
  const ports = graphvizRecordPorts(node.label ?? '');
  const rounded = node.shape === 'Mrecord' && !node.rects;
  if (rounded && ports.length > available) return null;
  const rectangles = rounded ? roundedBoxes(node, ports.length) : (node.rects ?? '').trim().split(/\s+/).map(readBox);
  if (!rectangles.length || rectangles.some(rect => !rect)) return [];
  if (rectangles.length > available) return null;
  const text = (node._ldraw_ ?? []).filter(({ op }) => op === 'T');
  return rectangles.map((box, index) => ({
    box, port: ports.length === rectangles.length ? ports[index] : null,
    text: text.filter(({ pt: [x, y] }) => x >= box.left - .005 && x <= box.right + .005 &&
      y > box.bottom && y <= box.top),
  }));
}
