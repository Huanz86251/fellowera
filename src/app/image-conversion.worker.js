import { convertImage } from './image-conversion.js';

self.onmessage = async ({ data: { id, payload: { file, format, settings } } }) => {
  try {
    const value = await convertImage(file, format, (phase) => self.postMessage({ id, progress: { phase } }), settings);
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message, issue: error.issue } });
  }
};
