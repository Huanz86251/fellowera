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

export function graphvizRecordFields(node, readBox) {
  const rectangles = (node.rects ?? '').trim().split(/\s+/).map(readBox);
  if (!rectangles.length || rectangles.some((rect) => !rect)) return [];
  const ports = graphvizRecordPorts(node.label ?? '');
  const text = (node._ldraw_ ?? []).filter(({ op }) => op === 'T');
  return rectangles.map((box, index) => ({
    box, port: ports.length === rectangles.length ? ports[index] : null,
    text: text.filter(({ pt: [x, y] }) => x >= box.left - .005 && x <= box.right + .005 &&
      y > box.bottom && y <= box.top),
  }));
}
