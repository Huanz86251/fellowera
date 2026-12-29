import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { exportDxf } from '../../src/diagram/dxf-export.js';
import { readDxfFile } from '../../src/diagram/dxf-file.js';
import { boxItem, diagramDefaults } from '../../src/diagram/model.js';
import { plateDxf } from '../../tests/diagram-dxf-fixture.mjs';

const signal = AbortSignal.timeout(10000);
const { project } = await readDxfFile(new File([plateDxf], 'plate.dxf'), signal);
const [plate] = project.pages;
const sign = boxItem(plate.objects.length + 1, 'shape', 'rectangle',
  { x: 10, y: 10, width: 480, height: 60 }, diagramDefaults, 'A^2 %%d %%p %%c');
const custom = { ...plate.objects.find((item) => item.dimension), id: sign.id + 1, label: 'D^2 %%p' };
const page = { ...plate, objects: [...plate.objects, sign, custom] };
for (const dxfVersion of ['r2000', 'r2010']) {
  const blob = exportDxf(page, [], { dxfVersion }, signal);
  await writeFile(join(argv[2], `fellow-${dxfVersion}.dxf`), new Uint8Array(await blob.arrayBuffer()));
}
