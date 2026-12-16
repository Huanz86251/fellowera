import { boxItem, diagramDefaults, edgeItem } from '../src/diagram/model.js';

export function replacementFixture() {
  const shape = (id, label, x, y, width = 300) => boxItem(id, 'shape', 'rounded', { x, y, width, height: 64 }, diagramDefaults, label);
  const intake = { ...shape(1, '复核旧 · 复核旧', 40, 60), note: 'Révision — 复核旧', italic: true, bold: true, textColor: '#217467' };
  const downstream = shape(2, '下游', 510, 60, 140);
  const route = { ...edgeItem(5, [[340, 92], [510, 92]], diagramDefaults, [intake, downstream], 12, true), label: '复核旧连线' };
  const layers = [{ id: 0, name: 'Workflow' }, { id: 1, name: 'Reference', locked: true }, { id: 2, name: 'Draft', hidden: true }];
  return { name: 'Replacement review', activePageId: 'first', pages: [
    { id: 'first', name: 'Overview', objects: [intake, downstream,
      { ...shape(3, '复核旧 · Locked', 40, 220), layerId: 1 },
      { ...shape(4, '复核旧 · Hidden', 40, 315), layerId: 2 }, route],
      layers, settings: { tool: 'select', hintDismissed: true } },
    { id: '930f6baa5370414da68463c459ab5740', name: 'Details', objects: [
      { ...shape(1, '复核旧 · Details', 40, 60), note: '复核旧 · Details note' },
    ], settings: { tool: 'select', hintDismissed: true } },
  ] };
}
