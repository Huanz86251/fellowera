import { deflateSync } from 'node:zlib';
import { drawioPng, pngChunk } from './diagram-drawio-fixture.mjs';

const mime = 'application/vnd.excalidraw+json';

export function excalidrawScene({ image = true } = {}) {
  const item = (id, type, x, y, width, height, settings = {}) => ({
    id, type, x, y, width, height, angle: 0, strokeColor: '#284758', backgroundColor: 'transparent',
    fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [],
    frameId: 'frame', roundness: null, isDeleted: false, boundElements: [], locked: false, ...settings,
  });
  const files = image ? { picture: { id: 'picture', mimeType: 'image/png',
    dataURL: 'data:image/png;base64,' + drawioPng().toString('base64') } } : {};
  return { type: 'excalidraw', version: 2, source: 'https://excalidraw.com', appState: { viewBackgroundColor: '#ffffff' }, files,
    elements: [
      item('start', 'rectangle', 32, 55, 152, 98, { backgroundColor: '#d9ece5', roundness: { type: 3 },
        boundElements: [{ id: 'topic', type: 'text' }, { id: 'connector', type: 'arrow' }] }),
      item('topic', 'text', 55, 91, 108, 30, { containerId: 'start', fontSize: 21, originalText: '起点 审核', text: '起点 审核' }),
      item('decision', 'diamond', 386, 105, 146, 90, { backgroundColor: '#f3e1c1' }),
      item('connector', 'arrow', 184, 104, 202, 46, { points: [[0, 0], [98, 0], [98, 46], [202, 46]], strokeStyle: 'dashed',
        startBinding: { elementId: 'start', mode: 'inside', fixedPoint: [1, .5] },
        endBinding: { elementId: 'decision', mode: 'orbit', fixedPoint: [0, .5] }, endArrowhead: 'triangle', elbowed: true }),
      item('route-label', 'text', 254, 90, 55, 20, { containerId: 'connector', fontSize: 14, text: 'Route' }),
      item('ink', 'freedraw', 169, 259, 113, 64, { points: [[0, 0], [4, 3], [13, 16], [26, 27], [49, 7], [81, -23], [113, -37]],
        pressures: [.3, .4, .6, .8, .6, .4, .3], simulatePressure: false }),
      item('note', 'text', 400, 247, 100, 27, { fontSize: 20, text: '审核草稿' }),
      item('rotated', 'rectangle', 60, 291, 74, 38, { groupIds: ['small', 'reference'], angle: .41, locked: true }),
      item('sign', 'ellipse', 153, 303, 64, 36, { groupIds: ['small', 'reference'], locked: true }),
      item('reference-note', 'text', 230, 311, 70, 29, { groupIds: ['reference'], fontSize: 17, locked: true, text: 'Note' }),
      ...(image ? [item('picture', 'image', 430, 300, 92, 72, { fileId: 'picture', status: 'saved', scale: [1, 1] })] : []),
      item('frame', 'frame', 12, 20, 540, 375, { name: 'Interview panel', frameId: null }),
      item('deleted', 'rectangle', 783, 230, 100, 80, { isDeleted: true }),
    ],
  };
}

function embeddedScene(source, compressed) {
  const bytes = Buffer.from(JSON.stringify(source));
  return Buffer.from(JSON.stringify({ version: '1', encoding: 'bstring', compressed,
    encoded: (compressed ? deflateSync(bytes) : bytes).toString('latin1') }), 'latin1');
}

export function excalidrawPng(source = excalidrawScene(), compressed = true) {
  const text = pngChunk('tEXt', Buffer.concat([Buffer.from(mime + '\0'), embeddedScene(source, compressed)]));
  const original = drawioPng();
  // Excalidraw appends its metadata after the pixel chunks.
  return Buffer.concat([original.subarray(0, -12), text, original.subarray(-12)]);
}

export function excalidrawSvg(source = excalidrawScene(), legacy = false) {
  const packet = (legacy ? Buffer.from(JSON.stringify(source)) : embeddedScene(source, true)).toString('base64');
  const marker = legacy ? '' : '<!-- payload-version:2 -->';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><metadata><!-- payload-type:' + mime + ' -->' +
    marker + '<!-- payload-start -->' + packet + '<!-- payload-end --></metadata><rect width="20" height="20" fill="#12b886"/></svg>';
}
