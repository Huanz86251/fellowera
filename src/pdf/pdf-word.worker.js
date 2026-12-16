import { createPdfWordDocument } from './pdf-word-docx.js';

self.onmessage = async ({ data: { id, payload } }) => {
  try {
    const value = await createPdfWordDocument(payload);
    self.postMessage({ id, value }, [value]);
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
