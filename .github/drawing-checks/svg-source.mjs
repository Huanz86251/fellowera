import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { locateDrawingImage } from '../../src/diagram/embedded-drawing.js';
import { readDrawioFile } from '../../src/diagram/drawio-file.js';
import { readExcalidrawFile } from '../../src/diagram/excalidraw-file.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { drawioPacket, editableDrawioSvg } from '../../tests/diagram-drawio-fixture.mjs';
import { excalidrawScene, excalidrawSvg } from '../../tests/diagram-excalidraw-fixture.mjs';

globalThis.fetch = () => assert.fail('An editable SVG import attempted a download');
const signal = AbortSignal.timeout(15_000);
const [, , mode, directory] = argv;
const scene = excalidrawScene({ image: false });
const samples = {
  inline: editableDrawioSvg('<!-- Revision 2 -->' + drawioPacket()),
  compressed: editableDrawioSvg(drawioPacket({ compressed: true }), true),
  scene: excalidrawSvg(scene),
  legacy: excalidrawSvg(scene, true),
};

function checkDrawing({ pages }, format, name) {
  const [page] = pages;
  const edges = page.objects.filter((item) => item.kind === 'edge');
  const index = (end) => page.objects.findIndex((item) => item.id === end.port.id);
  const links = edges.map((item) => [item.label, index(item.from), index(item.to), item.startMarker, item.endMarker]);
  if (format === 'drawio') {
    assert.deepEqual(pages.map((entry) => entry.name), ['Submission', 'Audit', 'Blank'], name);
    assert.deepEqual(pages.map((entry) => entry.objects.map((item) => item.label)), [
      ['读取', '核对并签批', 'Forward', 'Open audit', 'Sortie', 'Hidden note'], ['审核记录'], [],
    ], name);
    assert.equal(page.objects[3].targetPageId, pages[1].id, name);
    assert.deepEqual(links, [['Forward', 0, 1, 'none', 'triangle'], ['Sortie', 1, 3, 'none', 'open']], name);
  } else {
    assert.equal(pages.length, 1, name);
    assert.deepEqual(page.objects.map((item) => item.label ?? ''), ['起点 审核', '', 'Route', '', '审核草稿', '', '', 'Note'], name);
    assert.deepEqual(links, [['Route', 0, 1, 'none', 'triangle']], name);
    assert.deepEqual(page.objects[3].points[3], [195, 286, .8], name);
  }
}

for (const [sample, source] of Object.entries(samples)) {
  if (mode === 'generate') {
    await writeFile(join(directory, sample + '.svg'), source);
    continue;
  }
  assert.equal(mode, 'verify');
  const format = ['scene', 'legacy'].includes(sample) ? 'excalidraw' : 'drawio';
  for (const variant of ['regular', 'plain', 'stripped']) {
    const name = sample + '-' + variant + '.svg';
    const file = new File([await readFile(join(directory, name))], name, { type: 'image/svg+xml' });
    const located = await locateDrawingImage(file, signal);
    if (variant === 'stripped') {
      assert.equal(located, null, name);
      assert.equal((await locateDrawingImage(file, signal, format)).issue.code, 'imageData', name);
      continue;
    }
    assert.equal(located?.format, format, name);
    const read = format === 'drawio' ? readDrawioFile : readExcalidrawFile;
    const { project } = await read(file, located, signal);
    checkDrawing(project, format, name);
    const saved = await packDrawingFile('project', [project], new Map(), undefined, signal);
    const { entries } = await openDrawingFile(new File([saved], 'Proof.strata-diagram'), signal);
    checkDrawing(entries[0], format, name);
  }
}
