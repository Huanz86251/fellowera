import test from 'node:test';
import assert from 'node:assert/strict';
import { webLocales } from '../../src/app/web-locales.js';
import { diagnostics } from '../../src/latex/diagnostics.js';
import { compileHintText } from '../../src/latex/diagnosticText.js';
import { compileDiagnosticTranslator } from '../../src/latex/diagnosticPresentation.js';
import { baselineTiff, figureMime, figurePngPath } from '../../src/latex/figureMedia.js';
import { figureMediaCopy } from '../../src/latex/figureMediaCopy.js';
import { projectImages, figurePlan } from '../../src/latex/figures.js';

test('graphics conversion explains actual compiler failures in every workbench locale', () => {
  const project = { files: { 'main.tex': 'Example' }, main: 'main.tex', engine: 'pdflatex' };
  for (const [message, topic] of [
    ["Package pdftex.def Error: File `plot-eps-converted-to.pdf' not found: using draft setting.", 'figure-eps'],
    ['LaTeX Error: Unknown graphics extension: .eps.', 'figure-eps'],
    ...['webp', 'svg', 'GIF', 'tif', 'tiff'].map((ext) => ['LaTeX Error: Unknown graphics extension: .' + ext + '.', 'figure-raster']),
  ]) {
    const [issue] = diagnostics({ success: false, log: '! ' + message + '\nl.1 Example\n' }, project);
    assert.equal(issue.hint, topic, message);
    for (const { id, tag } of webLocales) {
      const copy = figureMediaCopy(tag);
      const t = compileDiagnosticTranslator(tag, (_zh, en) => en);
      assert.equal(compileHintText(issue.hint, t).guidance, topic === 'figure-eps' ? copy.eps : copy.raster);
      for (const [key, value] of Object.entries(copy)) {
        assert.ok(value, id);
        if (id !== 'en') assert.notEqual(value, figureMediaCopy('en')[key], id + ' ' + key);
      }
    }
  }
});

test('the image picker includes originals but TeX and missing-file suggestions use supported paths', () => {
  const paths = ['a.svg', 'b.gif', 'c.tiff', 'd.WebP', 'e.eps', 'figures/a-render.png', 'raw.TIF'];
  const project = { main: 'main.tex', files: {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nSample\n\\end{document}',
    ...Object.fromEntries(paths.map((path) => [path, new Uint8Array([1])])),
  } };
  assert.deepEqual(projectImages(project), ['figures/a-render.png']);
  assert.deepEqual(projectImages(project, { includeConvertible: true }), paths);
  assert.equal(figurePngPath('a.svg', project), 'figures/a-render-2.png');
  assert.equal(figureMime('raw.TIF'), 'image/tiff');
  assert.equal(figureMime('d.WebP'), 'image/webp');
  assert.throws(() => figurePlan(project, { asset: 'a.svg', width: .8, caption: '', label: '' }));
});

test('baseline TIFF decodes the first page without reading past a missing strip', () => {
  const data = new Uint8Array(128);
  const view = new DataView(data.buffer);
  data.set([73, 73, 42, 0, 8, 0, 0, 0, 8, 0]);
  const tags = [[256, 2], [257, 1], [258, 8], [259, 1], [262, 1], [273, 126], [277, 1], [279, 2]];
  for (const [index, [tag, value]] of tags.entries()) {
    const at = 10 + 12 * index;
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, 3, true);
    view.setUint32(at + 4, 1, true);
    view.setUint16(at + 8, value, true);
  }
  data.set([5, 210], 126);
  assert.deepEqual([...baselineTiff(data).rgba], [5, 5, 5, 255, 210, 210, 210, 255]);
  assert.throws(() => baselineTiff(data.subarray(0, 127)));
  data[10 + 3 * 12 + 8] = 5;
  assert.throws(() => baselineTiff(data));
});
