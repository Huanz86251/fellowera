import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { exportFigure } from '../../src/diagram/export.js';
import { readOpmlFile } from '../../src/diagram/opml-file.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';

function pandoc(input, from, to) {
  const args = ['--from', from, '--to', to, '--wrap=none'];
  if (to === 'opml') args.push('--standalone');
  return execFileSync('pandoc', args, { input, encoding: 'utf8', timeout: 10_000 });
}

function inspect(xml) {
  const { blocks } = JSON.parse(pandoc(xml, 'opml', 'json'));
  const levels = blocks.filter(({ t }) => t === 'Header').map(({ c }) => c[0]);
  const text = pandoc(xml, 'opml', 'plain').trim().split(/\n\n+/);
  return { levels, text };
}

async function roundTrip(xml, levels, note) {
  const before = inspect(xml);
  assert.deepEqual(before.levels, levels);
  assert.ok(before.text.includes(note));
  const signal = AbortSignal.timeout(10_000);
  const { project } = await readOpmlFile(new File([xml], 'Study.opml'), signal);
  const topic = project.pages[0].objects.find((item) => item.note === note);
  assert.ok(topic, 'The complete note must be available in the editor: ' + note);
  topic.note += ' Verified.';
  const saved = await packDrawingFile('project', [project], new Map(), undefined, signal);
  const reopened = await openDrawingFile(new File([saved], 'Study.strata-diagram'), signal);
  const { objects, layers } = reopened.entries[0].pages[0];
  const output = await exportFigure(objects, { format: 'opml', title: project.name, layers }, signal);
  const text = before.text.map((line) => line === note ? line + ' Verified.' : line);
  assert.deepEqual(inspect(await output.text()), { levels, text });
}

// Check Pandoc's own writer and a second legal representation without inline HTML escaping.
const outline = `# Overview & timing

## Zürich

### 水温測定

Water temperature 12 ± 2 °C.

## Résumé

Confidence p < 0.05 and n > 30.

# Delivery
`;
await roundTrip(pandoc(outline, 'markdown', 'opml'), [1, 2, 3, 2, 1], 'Water temperature 12 ± 2 °C.');
await roundTrip(`<opml version="2.0"><head><title>Study</title></head><body>
  <outline text="Filter p &lt; 0.05 and n &gt; 30" _note="Keep p &lt; 0.05 and n &gt; 30."/>
</body></opml>`, [1], 'Keep p < 0.05 and n > 30.');
