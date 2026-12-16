import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { prepareProtectedPageReorder, verifyProtectedPageReorder } from '../src/pdf/edit/page-reorder-inheritance.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { protectedPageReorderPdf, protectedReorderPassword as password } from './pdf-protected-page-reorder-fixture.mjs';

const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const ids = (layout) => layout.pages.map(({ ref }) => ref.objectNumber);
const geometry = ({ rotation, pdfCropBox, size }) => ({ rotation, pdfCropBox, size });

for (const fixedLabels of [false, true]) {
  test(`retains authorized protected page geometry ${fixedLabels ? 'with fixed labels' : 'with physical numbering'}`, async () => {
    const input = await protectedPageReorderPdf({ fixedLabels });
    const untouched = input.slice();
    const qpdf = await openQpdf(wasm);
    const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
    try {
      const original = await engine.open({ kind: 'bytes', bytes: input }, { password });
      assert.equal(original.security.allows('doc.pages.assemble'), true);
      assert.equal(original.security.allows('doc.forms.modify'), false);
      const baseline = await original.pages.list();
      const order = [2, 0, 1, 3];
      const target = baseline.pages[2];
      const { bytes, prepared } = prepareProtectedPageReorder(qpdf, input, {
        password, pageOrder: ids(baseline), moving: [target.ref.objectNumber],
      });
      const copy = await engine.open({ kind: 'bytes', bytes }, { password });
      await copy.pages.reorder([target.ref], { before: baseline.pages[0].ref });
      const intermediate = await copy.download({ mode: 'rewrite' });
      await copy.close();
      const expected = order.map((index) => ids(baseline)[index]);
      await assert.rejects(async () => verifyProtectedPageReorder(qpdf, intermediate, prepared, ids(baseline)), /page tree could not be prepared/u);
      verifyProtectedPageReorder(qpdf, intermediate, prepared, expected);
      const output = intermediate;
      qpdf.FS.writeFile('/verified.pdf', output);
      assert.deepEqual(qpdf.withDiagnostics(['/verified.pdf', '--password=' + password, '--suppress-password-recovery', '--suppress-recovery', '--check']),
        { status: 0, stderr: '' });
      const reopened = await engine.open({ kind: 'bytes', bytes: output }, { password });
      const result = await reopened.pages.list();
      assert.deepEqual(ids(result), expected);
      assert.deepEqual(result.pages.map(geometry), order.map((index) => geometry(baseline.pages[index])));
      assert.equal(reopened.security.allows('doc.forms.modify'), false);
      assert.equal((await reopened.forms.list()).fields[0].value, '00072');
      assert.deepEqual(await original.pages.list(), baseline);
      assert.deepEqual(input, untouched);
    } finally { await engine.destroy(); }
  });
}

test('requires permission to assemble and the same page identities before preparing a protected move', async () => {
  const qpdf = await openQpdf(wasm);
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const assembly of [false, true]) {
      const input = await protectedPageReorderPdf({ assembly });
      const original = await engine.open({ kind: 'bytes', bytes: input }, { password });
      assert.equal(original.security.allows('doc.pages.assemble'), assembly);
      const pageOrder = ids(await original.pages.list());
      if (assembly) [pageOrder[0], pageOrder[1]] = [pageOrder[1], pageOrder[0]];
      assert.throws(() => prepareProtectedPageReorder(qpdf, input, { password, pageOrder, moving: [pageOrder[2]] }), /page tree could not be prepared/u);
      await original.close();
    }
  } finally { await engine.destroy(); }
});
