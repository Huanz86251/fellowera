import { editPageImages } from './page-images.js';

self.onmessage = async ({ data: { id, payload } }) => {
  try {
    const value = await editPageImages(payload, payload.reportProgress ? (progress) => self.postMessage({ id, progress }) : undefined);
    self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: { name: 'OperationError', message: error.message } });
  }
};
