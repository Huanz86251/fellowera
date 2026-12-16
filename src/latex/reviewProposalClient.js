import { createWorkerClient } from '../data/client.js';
import workerUrl from './review-proposal.worker.js?worker&url';

export const reviewProposalWorkerUrl = workerUrl;

export function openReviewComparison(payload, signal, onProgress) {
  if (signal.aborted) return Promise.reject(signal.reason);
  const client = createWorkerClient(new Worker(reviewProposalWorkerUrl, { type: 'module' }),
    'The review comparison stopped. Reopen the returned ZIP to try again.');
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  return client.call('compare', payload, onProgress).finally(() => {
    signal.removeEventListener('abort', stop);
    stop();
  });
}
