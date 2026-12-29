import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { locateDrawio, readDrawioFile } from '../../src/diagram/drawio-file.js';
import { readExcalidrawFile } from '../../src/diagram/excalidraw-file.js';
import { drawioDocument } from '../../src/diagram/drawio.js';

const cases = await json(stdin);
const signal = AbortSignal.timeout(15_000);
globalThis.fetch = () => assert.fail('A local diagram import attempted a download');
for (const { name, label, scene } of cases) {
  const data = await readFile(join(argv[2], name));
  const image = new File([data], name, { type: 'image/png' });
  if (scene) {
    const result = await readExcalidrawFile(image, null, signal);
    assert.equal(result.project?.pages[0].objects[0]?.label, label, name);
    continue;
  }
  const detected = await locateDrawio(image, signal);
  const file = new File([data], 'Notes.drawio.png', { type: image.type });
  const explicit = await readDrawioFile(file, await locateDrawio(file, signal), signal);
  if (label === null) {
    assert.equal(detected, null, name);
    assert.equal(explicit.issue?.code, 'imageData', name);
    continue;
  }
  const opened = await readDrawioFile(image, detected, signal);
  for (const result of [opened, explicit]) {
    assert.equal(result.project?.pages[0].objects[0]?.label, label, name);
  }
  const xml = await drawioDocument(opened.project.pages, signal);
  const saved = await readDrawioFile(new File([xml], 'Edited.drawio'), null, signal);
  assert.equal(saved.project?.pages[0].objects[0]?.label, label, name);
}
console.log(`Verified ${cases.length} PNGs against ImageIO and GdkPixbuf, including plain and compressed text and ordinary images.`);
