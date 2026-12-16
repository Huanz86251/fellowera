import { buildPaletteSymbols } from './paletteSymbols.js';

self.addEventListener('message', ({ data: { id, payload } }) => {
  try {
    self.postMessage({ id, value: buildPaletteSymbols(payload) });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
