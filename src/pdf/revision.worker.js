import { alignRevisionPages, attachRevisionText } from './revision-diff.js';
import { compareContinuousWording } from './revision-continuous.js';

self.onmessage = ({ data: { id, action, payload } }) => {
  try {
    if (action === 'text') {
      self.postMessage({ id, value: attachRevisionText(payload.pair, payload.earlier, payload.revised, payload.compareWording) });
    } else if (action === 'align') {
      const before = new Map(payload.earlier.map((page) => [page.number, page]));
      const after = new Map(payload.revised.map((page) => [page.number, page]));
      const pairs = alignRevisionPages(payload.earlier, payload.revised)
        .map((pair) => attachRevisionText(pair, before.get(pair.earlier), after.get(pair.revised), !payload.continuousText));
      const wording = payload.continuousText ? compareContinuousWording(payload.earlier, payload.revised) : null;
      self.postMessage({ id, value: { pairs, wording } });
    } else throw new Error('Unknown PDF comparison operation.');
  } catch (issue) {
    self.postMessage({ id, error: { name: issue.name, message: issue.message } });
  }
};
