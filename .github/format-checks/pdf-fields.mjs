import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName } from 'pdf-lib';
import { createFormDataCopy, parseFormData } from '../../src/pdf/form-data-io.js';
import { exportableFormData, makeFormDataPlan } from '../../src/pdf/form-data-plan.js';

const path = name => join(argv[2], name);
const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });

async function inspect(name, action) {
  const bytes = new Uint8Array(await readFile(path(name + '.pdf')));
  const pdf = await engine.open({ kind: 'bytes', bytes });
  try {
    const { fields } = await pdf.forms.list();
    const { offered, excluded, withheld } = exportableFormData(fields, new Map());
    assert.equal(excluded, 2);
    assert.deepEqual(withheld, new Set(['Secret', 'Reminder']));
    await action({ fields, offered, pdf });
  } finally {
    await pdf.close();
  }
}

async function exportFields({ offered }) {
  for (const format of ['json', 'xfdf']) {
    await writeFile(path('fields.' + format), new Uint8Array(await createFormDataCopy(offered, format).arrayBuffer()));
  }
  // A recipient that ignores the clear and keeps only the last selection.
  const incomplete = offered.filter(row => row.name !== 'Clear').map(row =>
    row.name === 'Transport' ? { ...row, xfdf: ['W'] } : row);
  await writeFile(path('incomplete.xfdf'), await createFormDataCopy(incomplete, 'xfdf').text());
}

async function verifyRefill() {
  const { entries } = parseFormData(await readFile(path('fields.xfdf'), 'utf8'));
  const changes = fields => makeFormDataPlan(fields, entries, new Map()).filter(row => row.status !== 'same');
  await inspect('target', async ({ fields, pdf }) => {
    const plan = changes(fields);
    assert.deepEqual(plan.filter(row => row.status === 'readonly').map(row => row.name), ['Fixed']);
    const writes = plan.filter(row => row.entry);
    assert.equal(writes.length, 9);
    assert.deepEqual(writes.filter(row => row.status === 'blank').map(row => row.name), ['Clear']);
    const ops = writes.map(({ entry: { ref, value } }) => ({ type: 'forms.setValue', field: ref, value }));
    await pdf.apply({ ops });
    await writeFile(path('editor.pdf'), await pdf.download({ mode: 'rewrite' }));
  });
  for (const name of ['editor', 'recipient', 'incomplete']) {
    await inspect(name, ({ fields }) => {
      const remaining = changes(fields).filter(row => row.status !== 'readonly').map(row => row.name).sort();
      assert.deepEqual(remaining, name === 'incomplete' ? ['Clear', 'Transport'] : [], name);
    });
    if (name === 'incomplete') continue;
    const copy = await PDFDocument.load(await readFile(path(name + '.pdf')), { updateMetadata: false });
    const list = copy.getForm().getOptionList('Transport');
    assert.deepEqual(list.getSelected(), ['A', 'W']);
    const indices = list.acroField.dict.lookup(PDFName.of('I')).asArray();
    assert.deepEqual(indices.map(item => item.asNumber()), [0, 2]);
  }
}

try {
  if (argv[3] === '--refill') await verifyRefill();
  else await inspect('form', exportFields);
} finally {
  await engine.destroy();
}
