import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { exportFigure } from '../../src/diagram/export.js';
import { readDxfFile } from '../../src/diagram/dxf-file.js';
import { visibleDiagramObjects } from '../../src/diagram/layers.js';
import { diagramFile, parseDiagram } from '../../src/diagram/model.js';

const folder = argv[2];
const signal = AbortSignal.timeout(10000);
async function reopen(name) {
  const bytes = await readFile(join(folder, name + '.dxf'));
  const { project } = await readDxfFile(new File([bytes], name + '.dxf'), signal);
  const saved = parseDiagram(await diagramFile(project.pages[0]).text());
  const visible = visibleDiagramObjects(saved.objects, saved.layers);
  const labels = visible.map(item => item.label).filter(Boolean).sort();
  await writeFile(join(folder, name + '.json'), JSON.stringify({ total: saved.objects.length, visible: visible.length, labels }));
  return saved;
}

const source = await reopen('source');
for (const dxfVersion of ['r2000', 'r2010']) {
  const options = { title: 'Layer study', format: 'dxf', dxfVersion, layers: source.layers, dimensionScale: source.dimensionScale };
  if (dxfVersion === 'r2000') options.includeHidden = true;
  const file = await exportFigure(source.objects, options, signal);
  await writeFile(join(folder, dxfVersion + '.dxf'), new Uint8Array(await file.arrayBuffer()));
  await reopen(dxfVersion);
}
