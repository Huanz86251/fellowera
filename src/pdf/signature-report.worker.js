import { createSignatureReport } from './signature-report.js';

const signal = new AbortController().signal;

self.onmessage = async ({ data: { id, payload } }) => {
  try {
    const value = await createSignatureReport(payload.file, payload.evidence, signal, payload.base);
    self.postMessage({ id, value }, [value.buffer]);
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
