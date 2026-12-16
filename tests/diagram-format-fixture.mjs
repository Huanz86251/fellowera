import { boxItem, diagramDefaults, edgeItem, throughPort } from '../src/diagram/model.js';

export function drawingFormatFixture() {
  const shape = (id, kind, label, x, y, width = 185) =>
    boxItem(id, 'shape', kind, { x, y, width, height: 86 }, diagramDefaults, label);
  const source = { ...shape(1, 'rounded', 'Style source', 45, 55), color: '#235790', weight: 4, fill: '#d4e8f8',
    strokeStyle: 'dash', fontSize: 25, textColor: '#164373', bold: true, italic: true, underline: true };
  const ellipse = { ...shape(2, 'ellipse', '复核', 305, 55), fill: '#fff3ce', note: 'Révision locale' };
  const diamond = { ...shape(3, 'diamond', 'Decision', 45, 241, 235), fill: '#e2f3e5' };
  const locked = { ...shape(4, 'rectangle', 'Reference', 305, 241), layerId: 1 };
  const edge = { ...edgeItem(5, [[398, 141], [280, 284]], diagramDefaults, [ellipse, diamond], 14, true),
    from: throughPort(ellipse, 'bottom'), to: throughPort(diamond, 'right'), label: 'Go', avoidShapes: true };
  const textOnly = { ...shape(1, 'diamond', 'Text only', 105, 80, 245), fill: '#f3dbeb', strokeStyle: 'dot' };
  const next = shape(2, 'rounded', 'Next step', 450, 80);
  const linked = edgeItem(3, [[350, 123], [450, 123]], diagramDefaults, [textOnly, next], 14, true);
  const settings = { tool: 'select', hintDismissed: true };
  const layers = [{ id: 0, name: 'Artwork' }, { id: 1, name: 'Reference', locked: true }];
  return { name: 'Drawing styles', activePageId: 'first', pages: [
    { id: 'first', name: 'Overview', layers, settings, objects: [source, ellipse, diamond, locked, edge] },
    { id: '6c0c85b59da043ea9844519f213dbd91', name: 'Next page', settings, objects: [textOnly, next, linked] },
  ] };
}
