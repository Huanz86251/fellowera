import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { localEngine } from '@embedpdf/engine';
import { createFormDataCopy } from '../../src/pdf/form-data-io.js';
import { exportableFormData } from '../../src/pdf/form-data-plan.js';

const folder = argv[2];
const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
try {
  const bytes = new Uint8Array(await readFile(join(folder, 'form.pdf')));
  const pdf = await engine.open({ kind: 'bytes', bytes });
  try {
    const { fields } = await pdf.forms.list();
    const { offered, excluded, withheld } = exportableFormData(fields, new Map());
    assert.equal(excluded, 2);
    assert.deepEqual(withheld, new Set(['Secret', 'Reminder']));
    for (const format of ['json', 'xfdf']) {
      const copy = createFormDataCopy(offered, format);
      await writeFile(join(folder, 'fields.' + format), new Uint8Array(await copy.arrayBuffer()));
    }
  } finally {
    await pdf.close();
  }
} finally {
  await engine.destroy();
}
