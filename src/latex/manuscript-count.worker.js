import { countManuscript } from './manuscript.js';

const files = Object.create(null);
self.addEventListener('message', ({ data: { id, action, payload } }) => {
  try {
    if (action === 'append') {
      for (const [path, source] of payload) files[path] = source;
      self.postMessage({ id, value: true });
    } else if (action === 'count') {
      self.postMessage({ id, value: countManuscript({ main: payload.main, files: payload.files ?? files }) });
    } else throw new Error('Unknown manuscript count operation.');
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
