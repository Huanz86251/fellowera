import { scanLiveSourceSyntax } from './liveSourceSyntax.js';

self.addEventListener('message', ({ data: { id, action, payload } }) => {
  if (action !== 'scan') return;
  try {
    self.postMessage({ id, value: scanLiveSourceSyntax(payload) });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
