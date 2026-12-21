import { openQpdf } from './qpdf-engine.js';
import { repairPdf } from './pdf-repair.js';

self.onmessage = async ({ data: { id, payload: { file, engine } } }) => {
  try {
    if (!file.size || file.size > 100 * 1024 * 1024) throw new Error('Choose a PDF up to 100 MiB.');
    const result = await repairPdf(await openQpdf(engine), new Uint8Array(await file.arrayBuffer()));
    self.postMessage({ id, value: result }, [result.bytes.buffer]);
  } catch (issue) {
    self.postMessage({ id, error: { message: issue.message, name: 'DataError' } });
  }
};
