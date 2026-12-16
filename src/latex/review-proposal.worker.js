import { buildReviewProposal } from './reviewProposal.js';

self.addEventListener('message', ({ data: { id, payload } }) => {
  try {
    const { base, reviewed, current, notes } = payload;
    const value = buildReviewProposal(base, reviewed, current, notes, (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
