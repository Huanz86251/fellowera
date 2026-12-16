import { parseGraphmlSource } from './graphml-source.js';
import { maxDiagramObjects } from './model.js';
import { assembleGraphDrawing } from './positioned-graph.js';

export function planGraphmlDrawing(source, available = maxDiagramObjects) {
  return assembleGraphDrawing(parseGraphmlSource(source, available));
}
