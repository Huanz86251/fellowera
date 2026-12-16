import { drawingSourceLimit } from './embedded-drawing.js';
import { assembleTldrawDrawing } from './tldraw-drawing.js';
import { sourceIssue } from './source-xml.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

function readDrawingJSON(bytes) {
  let input;
  try { input = utf8.decode(bytes); }
  catch { throw sourceIssue('encoding'); }
  try { return JSON.parse(input); }
  catch { throw sourceIssue('sceneJson'); }
}

export async function readTldrawFile(file, signal, names) {
  signal.throwIfAborted();
  try {
    if (file.size > drawingSourceLimit) throw sourceIssue('size');
    const input = readDrawingJSON(await file.arrayBuffer());
    signal.throwIfAborted();
    const fileRecords = input?.tldrawFileFormatVersion === 1 && [1, 2].includes(input.schema?.schemaVersion) && input.records;
    const store = input?.document?.store;
    const snapshot = [1, 2].includes(input?.document?.schema?.schemaVersion) && store &&
      typeof store === 'object' && !Array.isArray(store) && Object.values(store);
    const records = fileRecords || snapshot;
    if (!Array.isArray(records)) throw sourceIssue('sceneFormat');
    return await assembleTldrawDrawing(file.name, records, snapshot ? input.session : null, signal, names);
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}

