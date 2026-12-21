import { Workbook } from './book.js';
import { readDelimitedPreview } from './delimited-preview.js';
import { worksheetIssue } from './diagnostics.js';

let workbook;
let preview;
let queue = Promise.resolve();

const previewActions = new Set(['sheet', 'window', 'readTable', 'value', 'locate', 'find', 'query', 'stats', 'export']);

self.onmessage = ({ data: { id, action, payload } }) => {
  queue = queue.then(async () => {
    const progress = (value) => self.postMessage({ id, progress: value });
    try {
      let value;
      if (action === 'open') {
        const opened = await Workbook.open(payload.file, progress, payload.languages);
        workbook = opened.book;
        preview = null;
        value = opened.info;
      } else if (action === 'openPreview') {
        const { file, format, rows, source } = payload;
        if (format !== 'csv' && format !== 'tsv') throw new Error('Choose a delimited file to preview.');
        const textSheet = await readDelimitedPreview(file, rows, source, progress);
        const next = new Workbook(file, format, undefined, source.separator, textSheet);
        value = await next.select({ index: 0 });
        workbook = next;
        preview = { rows: textSheet.height, requestedRows: rows,
          ...(textSheet.previewColumns && { columns: textSheet.previewColumns }) };
      } else {
        const methods = { sheet: 'select', window: 'window', readTable: 'readTable', value: 'value', locate: 'locate', find: 'find', stats: 'stats', edit: 'edit', previewEdit: 'previewEdit',
          paste: 'paste', replace: 'replace', query: 'query', convert: 'convert', previewNumbers: 'previewNumbers', previewColumnTypes: 'previewColumnTypes', utf8Copy: 'utf8Copy', markSaved: 'markSaved' };
        if (!workbook) throw new Error('Open a workbook first.');
        const clipboardRange = action === 'convert' && payload?.copyToClipboard && payload.format === 'tsv' && payload.scope === 'range';
        if (preview && !previewActions.has(action) && !clipboardRange) {
          throw worksheetIssue('workbook-preview-readonly', 'The preview is read-only.');
        }
        if (action === 'export') value = preview ? workbook.file : await workbook.save(progress);
        else if (action === 'undo' || action === 'redo') value = workbook.moveHistory(action === 'redo');
        else if (Object.hasOwn(methods, action)) value = await workbook[methods[action]](payload, progress);
        else throw new Error('Unknown spreadsheet action.');
      }
      if (preview && value?.mode === 'workbook') value = { ...value, preview };
      self.postMessage({ id, value });
    } catch (error) {
      self.postMessage({ id, error: { name: error.name, message: error.message, issue: error.issue, details: error.details } });
    }
  });
};
