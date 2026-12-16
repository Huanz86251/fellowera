import { parseMermaidSequence } from './mermaid-sequence-source.js';
import { maxDiagramObjects } from './model.js';
import { drawSequencePlan } from './sequence-drawing.js';

export function planMermaidSequence(source, available = maxDiagramObjects) {
  return drawSequencePlan(parseMermaidSequence(source, available), available);
}
