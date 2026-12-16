import { batchFillIndex, batchFormFields, reviewedTemplateDefaults } from './batch-fill.js';
import { writePdfBatchZip } from './compression-archive.js';
import { formCalculations } from './edit/form-calculations.js';
import { fieldKey } from './edit/form-values.js';
import { cancellable, createFormValueWriter, createLocalPdfEngine, editBytes } from './edit/session.js';

const archiveLimit = 256 * 1024 * 1024;

async function readTemplate(file, signal) {
  if (!file.size || file.size > editBytes) throw new Error('Choose a PDF template up to 128 MiB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  return bytes;
}

function openTemplate(engine, bytes, password, signal) {
  return cancellable(engine.open({ kind: 'bytes', bytes }, password ? { password } : undefined), signal);
}

export async function inspectBatchFillTemplate({ file, password, pending = [] }, signal) {
  const bytes = await readTemplate(file, signal);
  const engine = createLocalPdfEngine();
  let doc;
  try {
    doc = await openTemplate(engine, bytes, password, signal);
    if (doc.security.passwordPrompt.state === 'required') return { issue: 'password', file, pending, incorrect: Boolean(password) };
    const { permissions, encryption } = doc.security.state;
    const flags = permissions.flags;
    const allowed = encryption.state === 'none' || permissions.openedAs === 'owner' || flags?.fillForms || flags?.modifyAnnotations || flags?.modifyContents;
    if (!allowed || !doc.security.allows('doc.forms.fill')) {
      return { issue: 'restricted', file, pending, unlock: doc.security.passwordPrompt.state === 'optional' };
    }
    const { signatures } = await cancellable(doc.signatures.list(), signal);
    if (signatures.some(({ signed }) => signed)) return { issue: 'signed', file };
    const snapshot = await cancellable(doc.forms.list(), signal);
    const { fields } = snapshot;
    if (!batchFormFields(fields).some(({ allowed: usable }) => usable)) return { issue: 'no-fields', file };
    const { pages } = await cancellable(doc.pages.list(), signal);
    return { file, password, fields, pages: pages.length, encrypted: encryption.state === 'encrypted',
      defaults: reviewedTemplateDefaults(fields, pending), calculations: formCalculations(snapshot) };
  } finally {
    await doc?.close().catch(() => {});
    await engine.destroy();
  }
}

async function createBatchWriter(template, signal) {
  const source = await readTemplate(template.file, signal);
  const engine = createLocalPdfEngine();
  const { setValues } = createFormValueWriter(engine, signal);
  async function fill(row) {
    const doc = await openTemplate(engine, source.slice(), template.password, signal);
    try {
      if (row.entries.length) {
        const result = await setValues(doc, row.entries);
        if (result.meta?.missingCharacters?.length) throw new Error('A font could not display all characters in this row.');
      }
      let bytes = await cancellable(doc.download({ mode: template.encrypted ? 'incremental' : 'rewrite' }), signal);
      if (!template.encrypted) {
        const labelled = new Set(row.entries.filter(({ choiceLabel }) => choiceLabel).map(fieldKey));
        if (labelled.size) {
          const { changedChoiceFields, repairFormChoiceLabels } = await import('./edit/form-choice-appearance.js');
          const { fields } = await cancellable(doc.forms.list(), signal);
          bytes = await repairFormChoiceLabels(bytes, changedChoiceFields(fields, labelled), { signal });
        }
      }
      return new Blob([bytes], { type: 'application/pdf' });
    } finally { await doc.close().catch(() => {}); }
  }
  return { fill, close: () => engine.destroy() };
}

export async function makeBatchFillSample(template, row, signal) {
  const writer = await createBatchWriter(template, signal);
  try { return await writer.fill(row); }
  finally { await writer.close(); }
}

export async function makeBatchFillArchive(template, rows, signal, update) {
  const writer = await createBatchWriter(template, signal);
  const results = [];
  let bytes = 0;
  let completed = 0;
  async function* members() {
    for (const [index, row] of rows.entries()) {
      signal.throwIfAborted();
      update(index, row);
      let blob;
      try { blob = await writer.fill(row); }
      catch {
        signal.throwIfAborted();
        results.push({ row: row.row, name: row.name, status: 'Could not fill this row' });
        continue;
      }
      bytes += blob.size;
      if (bytes > archiveLimit) throw new Error('The copies exceed 256 MiB. Select fewer rows per ZIP.');
      completed++;
      results.push({ row: row.row, name: row.name, status: 'Ready' });
      yield { name: row.name, blob };
    }
    if (!completed) throw new Error('No rows could be filled. Review the worksheet and template.');
    yield { name: 'batch-index.csv', blob: batchFillIndex(results) };
  }
  try { return { blob: await writePdfBatchZip(members(), signal), results }; }
  finally { await writer.close(); }
}
