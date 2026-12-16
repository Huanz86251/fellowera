import { sourceStructure } from './sourceFoldRanges.js';

self.addEventListener('message', ({ data: { id, action, payload } }) => {
  try {
    const structure = sourceStructure(payload);
    self.postMessage({ id, value: action === 'structure' ? structure : structure.ranges });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
