import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { argv } from 'node:process';
import { SaxesParser } from 'saxes';
import { planPlantUmlSequence } from '../../src/diagram/plantuml-sequence.js';
import { diagramFile, parseDiagram } from '../../src/diagram/model.js';

// The reference renderer receives only the fixed sequences below.
function renderedLabels(source) {
  const svg = execFileSync('java', [
    '-Xmx192m', '-Djava.awt.headless=true', '-DPLANTUML_SECURITY_PROFILE=SANDBOX',
    '-jar', argv[2], '-charset', 'UTF-8', '-nometadata', '-tsvg', '-pipe',
  ], { input: source, encoding: 'utf8', timeout: 20_000 });
  const parser = new SaxesParser();
  const labels = [];
  let active = false;
  parser.on('opentag', ({ name }) => {
    if (name === 'text') {
      labels.push('');
      active = true;
    }
  });
  parser.on('text', value => { if (active) labels[labels.length - 1] += value; });
  parser.on('closetag', ({ name }) => { if (name === 'text') active = false; });
  parser.write(svg).close();
  return labels;
}

const examples = [
  [
    'title "Retry" when ready',
    'participant "Publishing desk" as Desk', 'participant "Guest" as Person',
    'autonumber 4 2', 'Person -> Desk ++ : "Draft"', 'Desk -> Desk : "Draft" now queued',
    'note over Person : State = "first"', 'note right of Desk : "Review" pending',
    'note left of Person : "No" or "Yes"', 'return "Receipt"',
    'Desk -> Person : `id`', 'Desk -> Person : "Response" sent',
  ],
  [
    'title "Épreuves"', 'participant "Proof reader" as R', 'participant "Editor" as E',
    'R -> E : "Prêt"', 'R <-- E : "Prêt"', 'note over R,E : "Ready" and waiting',
  ],
];
let compared = 0;
for (const lines of examples) {
  const source = ['@startuml', 'hide footbox', ...lines, '@enduml', ''].join('\n');
  const expected = renderedLabels(source);
  assert.ok(expected.length >= 6);
  const plan = planPlantUmlSequence(source);
  assert.equal(plan.issue, undefined);
  const board = parseDiagram(await diagramFile(plan).text());
  const labels = board.objects.map(item => item.label).filter(Boolean);
  assert.deepEqual(labels.sort(), expected.sort());
  compared += labels.length;
}
assert.equal(compared, 22);
console.log('PlantUML verified ' + compared + ' participant names, numbers, messages, titles and notes in saved sequences.');
