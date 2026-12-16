import { bibliographyInventory, parseBibliographyInput } from './bibliographyImport.js';
import { readBibliography } from './bibliographyMetadata.js';

self.addEventListener('message', ({ data: { id, action, payload } }) => {
  try {
    const { file, bytes, files } = payload;
    let value;
    if (action === 'review') {
      const parsed = bytes ? parseBibliographyInput(file, bytes) : null;
      value = { parsed, inventory: bibliographyInventory(files) };
    } else if (action === 'metadata') {
      const { details, partial } = readBibliography(files);
      value = { details, partial };
    } else throw new Error('Unknown bibliography operation.');
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
