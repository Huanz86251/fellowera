import { maxMermaidText } from './mermaid-source.js';
import { cleanPageName, makePage } from './pages.js';
import { parsePlantUmlSequence } from './plantuml-sequence-source.js';
import { importedProject } from './project-import.js';
import { drawSequencePlan } from './sequence-drawing.js';
import { readDrawingText } from './source-layout.js';

export function planPlantUmlSequence(source, available) {
  return drawSequencePlan(parsePlantUmlSequence(source, available), available);
}

export async function readPlantUmlFile(file, signal, labels) {
  const input = await readDrawingText(file, maxMermaidText * 4, 'sourceSize', signal);
  if (input.issue) return input;
  const plan = planPlantUmlSequence(input.text);
  if (plan.issue) return plan;
  const name = cleanPageName(file.name.replace(/\.(?:puml|plantuml)$/i, '')) || labels.drawing;
  const { objects, notes, nodeCount, edgeCount, fragmentCount } = plan;
  const page = makePage(name, { objects, settings: { tool: 'select', gridOn: false, hintDismissed: true } });
  const reviews = new Map([[page.id, { summary: { nodeCount, edgeCount, fragmentCount } }]]);
  return { project: importedProject(name, [page], new Map()), reviews, notes };
}
