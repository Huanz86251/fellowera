export const card = Object.freeze({ width: 176, height: 82, gapX: 27, gapY: 68 });

const trunkWidth = 20;
const rowGap = 50;

export function graphGeometry(width, compact, font = 17, availableHeight = 0, horizontal = false) {
  const gapX = width < 425 ? 16 : card.gapX;
  const preferred = card.width + Math.max(0, font - 17) * 8 + Math.max(0, Math.min(40, Math.floor((width - 920) / 12)));
  const wrapWidth = Math.max(114, width - 24 - trunkWidth);
  const twoAcross = Math.floor((wrapWidth - gapX) / 2);
  const readableWidth = Math.min(preferred, 86 + 4 * font);
  const cardWidth = twoAcross >= readableWidth ? Math.min(preferred, twoAcross) :
    Math.min(preferred, wrapWidth);
  const across = Math.max(1, Math.floor((wrapWidth + gapX) / (cardWidth + gapX)));
  const height = Math.max(card.height, Math.ceil(font * 2 * 1.17 + Math.max(13, font - 2) * 2 * 1.24 + 24));
  const controls = compact ? 54 : width <= 560 ? 96 : 60;
  const canvasHeight = availableHeight - controls - 48;
  const rows = Math.max(1, Math.min(3, Math.floor((canvasHeight - height - card.gapY + rowGap) / (height + rowGap))));
  const verticalStack = Math.max(1, Math.floor((canvasHeight + gapX) / (height + gapX)));
  const perBranch = compact ? Math.min(2, across) : horizontal ? Math.min(24, verticalStack) : Math.min(24, across * rows);
  return { ...card, width: cardWidth, height, gapX, perBranch, nestedPageSize: horizontal ? perBranch : Math.min(across, perBranch),
    wrapWidth: !compact && !horizontal ? wrapWidth : 0 };
}

// Lay out a bounded projection. Data ownership and branch paging stay in the worker.
export function layoutTree(root, horizontal = false, geometry = card) {
  if (!root) return { nodes: [], edges: [], width: 0, height: 0, horizontal, geometry };
  const nodes = [];
  const edges = [];
  const { width, height, gapX, gapY } = geometry;
  const breadth = horizontal ? height : width;
  const depthSize = horizontal ? width : height;
  const spacing = horizontal ? gapX : gapY;
  let length = 0;
  function measure(node) {
    const children = node.children.map(measure);
    const span = children.reduce((sum, child) => sum + child.span, 0) + Math.max(0, children.length - 1) * gapX;
    const depth = children.reduce((largest, child) => Math.max(largest, child.depth), 0) + 1;
    return { node, children, span: Math.max(breadth, span), depth };
  }
  function place(branch, start, advance, parent, wrapped = false) {
    const center = start + (branch.span - breadth) / 2;
    const [x, y] = horizontal ? [advance, center] : [center, advance];
    const point = { ...branch.node, x, y };
    nodes.push(point);
    length = Math.max(length, advance + depthSize);
    if (parent) {
      edges.push(horizontal ? {
        id: point.id, parentId: parent.id,
        x1: parent.x + width,
        y1: parent.y + height / 2,
        x2: x,
        y2: y + height / 2,
      } : {
        id: point.id, parentId: parent.id,
        x1: parent.x + width / 2,
        y1: parent.y + height,
        x2: x + width / 2,
        y2: y,
        ...(wrapped ? { wrapped } : {}),
      });
    }
    let next = start;
    for (const child of branch.children) {
      place(child, next, advance + depthSize + spacing, point);
      next += child.span + gapX;
    }
  }
  const tree = measure(root);
  if (geometry.wrapWidth && tree.span > geometry.wrapWidth && tree.children.length > 1) {
    const rows = [];
    for (const child of tree.children) {
      let row = rows.at(-1);
      if (!row || row.span + gapX + child.span > geometry.wrapWidth) {
        row = { children: [], span: 0, depth: 1 };
        rows.push(row);
      }
      row.span += child.span + (row.children.length ? gapX : 0);
      row.depth = Math.max(row.depth, child.depth);
      row.children.push(child);
    }
    const breadth = Math.max(...rows.map((row) => row.span));
    const parent = { ...root, x: trunkWidth + (breadth - width) / 2, y: 0 };
    nodes.push(parent);
    let top = height + gapY;
    for (const row of rows) {
      let left = trunkWidth + (breadth - row.span) / 2;
      for (const child of row.children) {
        place(child, left, top, parent, true);
        left += child.span + gapX;
      }
      top += row.depth * height + (row.depth - 1) * gapY + rowGap;
    }
    return { nodes, edges, width: trunkWidth + breadth, height: length, horizontal, geometry };
  }
  place(tree, 0, 0);
  return { nodes, edges, width: horizontal ? length : tree.span, height: horizontal ? tree.span : length, horizontal, geometry };
}

export function connectionPath({ x1, y1, x2, y2, wrapped }, horizontal) {
  if (wrapped) return `M${x1} ${y1} V${y1 + 35} H${trunkWidth / 2} V${y2 - 13} H${x2} V${y2}`;
  const middle = horizontal ? (x1 + x2) / 2 : (y1 + y2) / 2;
  const controls = horizontal ? [middle, y1, middle, y2] : [x1, middle, x2, middle];
  return 'M' + x1 + ' ' + y1 + ' C' + controls.join(' ') + ' ' + x2 + ' ' + y2;
}

export function fitTransform(layout, width, height, overview = false) {
  const max = Math.min(1.06, (width - 24) / layout.width, (height - 32) / layout.height);
  const scale = Math.max(overview ? .83 : .94, max);
  return { scale, x: (width - layout.width * scale) / 2, y: overview ? Math.max(18, (height - layout.height * scale) / 2) : Math.min(56, Math.max(26, (height - layout.height * scale) / 3)) };
}

export const maximumGraphZoom = 2.3;

export function zoomTransform(transform, scale, x, y) {
  const next = Math.max(.24, Math.min(maximumGraphZoom, scale));
  const ratio = next / transform.scale;
  return { scale: next, x: x - (x - transform.x) * ratio, y: y - (y - transform.y) * ratio };
}
