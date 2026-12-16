const imageData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=';
const sourcePage = 'page:build';
const reviewPage = 'page:review';

function shape(id, type, x, y, props, { parentId = sourcePage, index = 'a1', ...rest } = {}) {
  return { id: 'shape:' + id, typeName: 'shape', type, parentId, index, x, y, rotation: 0, opacity: 1, isLocked: false, props, ...rest };
}

const geo = (geo, text, format = {}) => ({
  w: 160, h: 74, geo, dash: 'solid', color: 'blue', fill: 'solid',
  labelColor: 'white', richText: richText(text, format),
});

function richText(text, { bold = false } = {}) {
  return { type: 'doc', content: text.split('\n').map((line) => ({
    type: 'paragraph', content: [{ type: 'text', text: line, ...(bold && { marks: [{ type: 'bold' }] }) }],
  })) };
}

function binding(terminal, to, options = {}) {
  return { id: 'binding:' + terminal, typeName: 'binding', type: 'arrow', fromId: 'shape:arrow', toId: 'shape:' + to,
    props: { terminal, isPrecise: false, isExact: false, normalizedAnchor: { x: .5, y: .5 }, ...options } };
}

export function tldrawStrokeEncodings() {
  // First XYZ point as little-endian Float32, followed by two XYZ Float16 deltas.
  const encoded = new DataView(new ArrayBuffer(24));
  [10, 20, .25].forEach((value, index) => encoded.setFloat32(4 * index, value, true));
  [0x4900, 0xcc00, 0x3400, 0xc500, 0x4c00, 0xb400].forEach((bits, index) => encoded.setUint16(12 + 2 * index, bits, true));
  const two = new DataView(new ArrayBuffer(16));
  [10, 20].forEach((value, index) => two.setFloat32(4 * index, value, true));
  [0x4900, 0xcc00, 0xc500, 0x4c00].forEach((bits, index) => two.setUint16(8 + 2 * index, bits, true));
  const legacy = new DataView(new ArrayBuffer(18));
  [0x4900, 0x4d00, 0x3400, 0x4d00, 0x4400, 0x3800, 0x4b80, 0x4d00, 0x3400]
    .forEach((bits, index) => legacy.setUint16(2 * index, bits, true));
  const toBase64 = (view) => Buffer.from(view.buffer).toString('base64');
  return [
    { type: 'free', path: toBase64(encoded) },
    { type: 'free', dim: 2, path: toBase64(two) },
    { type: 'free', points: toBase64(legacy) },
    { type: 'free', points: [{ x: 10, y: 20, z: .25 }, { x: 20, y: 4, z: .5 }, { x: 15, y: 20, z: .25 }] },
  ];
}

export function tldrawFixture({ image = false, extra = false, snapshot = false } = {}) {
  const records = [
    { id: 'document:document', typeName: 'document', name: 'Build review' },
    { id: reviewPage, typeName: 'page', name: '流程复核', index: 'a1b' },
    { id: sourcePage, typeName: 'page', name: 'Sketch', index: 'a1A' },
    shape('frame', 'frame', 44, 30, { w: 410, h: 290, name: '手稿区域' }),
    shape('note', 'note', 126, 58, { color: 'yellow', richText: richText('实验手稿\nVérifier') }, { parentId: 'shape:frame', index: 'a1' }),
    shape('ink', 'draw', 40, 72, { color: 'green', isPen: true, dash: 'draw', scaleX: 2,
      segments: tldrawStrokeEncodings().slice(0, 1) }, { parentId: 'shape:frame', index: 'a2' }),
    shape('target', 'geo', 330, 150, geo('rectangle', '审核节点', { bold: true }), { parentId: reviewPage, index: 'a1h' }),
    shape('arrow', 'arrow', 188, 172, { color: 'red', dash: 'dashed', arrowheadEnd: 'arrow',
      start: { x: 3, y: 2 }, end: { x: 40, y: 9 }, richText: richText('移交') }, { parentId: reviewPage, index: 'a1P' }),
    shape('source', 'geo', 40, 105, geo('ellipse', 'Local intake'), { parentId: reviewPage, index: 'a1D' }),
    binding('end', 'target'),
    binding('start', 'source'),
  ];
  if (image) records.push(
    { id: 'asset:image', typeName: 'asset', type: 'image', props: { src: imageData, mimeType: 'image/png', name: 'Image' } },
    shape('photo', 'image', 62, 148, { w: 68, h: 50, assetId: 'asset:image' }, { index: 'a2', parentId: 'shape:frame' }),
  );
  if (extra) records.push(
    { id: 'page:empty', typeName: 'page', name: 'Blank', index: 'a3' },
    shape('outer', 'group', 620, 164, {}, { parentId: reviewPage, index: 'a2', isLocked: true }),
    shape('inner', 'group', 10, 18, {}, { parentId: 'shape:outer', rotation: Math.PI / 2 }),
    shape('first', 'geo', 20, 36, geo('triangle', 'Group A'), { parentId: 'shape:inner' }),
    shape('second', 'geo', 128, 20, geo('rectangle', 'Group B'), { parentId: 'shape:inner', index: 'a2' }),
    shape('outer-note', 'text', 16, -87, { w: 139, richText: richText('Outer') }, { parentId: 'shape:outer', index: 'a2' }),
    shape('inaccessible-image', 'image', 535, 240, { assetId: 'asset:remote', w: 90, h: 70 }, { index: 'a3' }),
    { id: 'asset:remote', typeName: 'asset', type: 'image',
      props: { src: 'https://example.invalid/no-image.png' } },
    shape('embed', 'embed', 250, 60, { url: 'https://example.invalid/no-embed' }, { index: 'a4' }),
  );
  const schema = { schemaVersion: 2, sequences: {} };
  if (snapshot) return { document: { schema, store: Object.fromEntries(records.map((record) => [record.id, record])) },
    session: { currentPageId: reviewPage, isGridMode: true } };
  return { tldrawFileFormatVersion: 1, schema, records };
}

