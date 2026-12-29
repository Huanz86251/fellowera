// The separate libvisio reader reports visible text. An empty page would
// also omit hidden text, so require the two original editable rectangles.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVisioFile } from '../../src/diagram/visio-file.js';
import { packDrawingFile, openDrawingFile } from '../../src/diagram/project-file.js';
import { visioLabelFixture } from '../../tests/diagram-visio-fixture.mjs';

const cases = [
  {}, { hidden: 0 }, { label: 'Café 99' }, { label: 'Café<cp IX="0"/> 42\nToday' },
  { pin: .5 }, { hidden: 1 }, { hidden: 1, formula: 'TRUE' },
];
const folder = await mkdtemp(join(tmpdir(), 'visio-labels-'));
try {
  const input = join(folder, 'operations.vsdx');
  for (const sample of cases) {
    const label = sample.label ?? 'Café 42';
    const bytes = await visioLabelFixture({ ...sample, label });
    await writeFile(input, bytes);
    const reference = execFileSync('vsd2text', [input], { encoding: 'utf8', timeout: 5000 }).trim();
    assert.equal(reference, sample.hidden ? 'Check & sign' : 'Check & sign\n' + label.replace('<cp IX="0"/>', ''));
    const signal = AbortSignal.timeout(10000);
    const { project } = await readVisioFile(new File([bytes], 'operations.vsdx'), signal);
    const saved = await packDrawingFile('project', [project], project.assets, null, signal);
    const { entries: [copy] } = await openDrawingFile(new File([saved], 'review.strata-diagram'), signal);
    const [page] = copy.pages;
    assert.equal(page.name, 'Inspection');
    assert.deepEqual(page.objects.map(({ x, y, width, height }) => [x, y, width, height]),
      [[96, -624, 192, 96], [sample.pin === .5 ? 528 : 480, -336, 192, 96]]);
    assert.equal(page.objects.map(item => item.label).filter(Boolean).join('\n'), reference);
  }
  console.log('libvisio matched visible labels across seven saved drawings, including hidden and formula-cached text.');
} finally {
  await rm(folder, { recursive: true, force: true });
}
