import { openDocument, openPastedDocument } from './document.js';
import { boundedDiagnostic, StructuredIssue } from './diagnostics.js';
import { convertJsonArrayToLines } from './json-array-intake.js';
import { repairIntakeJson } from './json-intake-repair.js';
import { repairJson } from './operations.js';

let document;
let editing = Promise.resolve();
const actions = new Set(['describe', 'copyOriginalSource', 'locate', 'catalog', 'page', 'scan', 'results', 'linePosition',
  'cancelSearch', 'order', 'cancelOrder', 'transcript', 'previewStringEdit', 'edit', 'undo', 'redo', 'export', 'markSaved',
  'prepareBatch', 'applyBatch', 'convert', 'cancelOperation', 'diff', 'schemaSource', 'recovery']);
const mutations = new Set(['edit', 'undo', 'redo', 'markSaved', 'applyBatch']);

self.addEventListener('message', async ({ data: { id, action, payload } }) => {
  const progress = (value) => self.postMessage({ id, progress: value });
  try {
    let value;
    if (action === 'open') {
      let last = 0;
      let phase;
      const onProgress = (result) => {
        if (phase !== result.phase || performance.now() - last > 90 || result.read === result.total) {
          phase = result.phase;
          progress(result);
          last = performance.now();
        }
      };
      const options = { encoding: payload.encoding ?? payload.recovery?.encoding,
        exactLines: payload.exactLines || payload.recovery?.mode === 'lines' };
      const opened = payload.clipboardAlternate ?
        await openPastedDocument(payload.file, payload.hint, payload.clipboardAlternate, onProgress) :
        { document: await openDocument(payload.file, payload.hint, onProgress, options) };
      if (payload.recovery != null) await opened.document.restoreRecovery(payload.recovery, onProgress);
      document = opened.document;
      value = payload.clipboardAlternate ? { ...document.info, detectedLines: opened.detectedLines } : document.info;
    } else if (action === 'repair') {
      value = await repairJson(payload);
    } else if (action === 'repair-intake') {
      value = await repairIntakeJson(payload);
    } else if (action === 'convert-json-array') {
      value = await convertJsonArrayToLines(payload.file, progress, { encoding: payload.encoding });
    } else {
      if (!document || !actions.has(action)) throw new Error('The document is unavailable.');
      if (mutations.has(action) || action === 'recovery') {
        const write = editing.then(() => document[action](payload));
        editing = write.catch(() => {});
        value = await write;
      } else {
        value = await document[action](payload, progress);
      }
    }
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: boundedDiagnostic(error.message), issue: error.issue,
      details: error instanceof StructuredIssue || error instanceof SyntaxError ? error.details : undefined } });
  }
});
