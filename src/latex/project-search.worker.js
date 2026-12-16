import { findProjectMatches } from './projectSearch.js';

self.addEventListener('message', ({ data: { id, payload } }) => {
  try {
    self.postMessage({ id, value: findProjectMatches(payload) });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
