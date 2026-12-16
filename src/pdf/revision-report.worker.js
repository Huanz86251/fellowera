import { createRevisionReport } from './revision-report.js';

let report;
const signal = new AbortController().signal;
self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    if (action === 'start') {
      report = await createRevisionReport(payload.model, signal, payload.base);
    } else if (action === 'append') {
      await report.append(payload);
    } else if (action === 'finish') {
      const value = await report.finish();
      self.postMessage({ id, value }, [value.buffer]);
      return;
    } else {
      throw new Error('Unknown comparison report command.');
    }
    self.postMessage({ id, value: null });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
