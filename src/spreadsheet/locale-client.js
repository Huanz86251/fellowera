import { createWorkerClient } from '../data/client.js';

// The worker's navigator reflects the browser, not a language picked on the
// site. Snapshot both at open time so changing language never reinterprets edits.
export function createWorksheetWorkerClient(worker, down) {
  const client = createWorkerClient(worker, down);
  return {
    ...client,
    call(action, payload, ...args) {
      if (action === 'open') {
        const languages = [globalThis.document?.documentElement.lang, ...(globalThis.navigator?.languages ?? [])].filter(Boolean);
        return client.call(action, { languages, ...payload }, ...args);
      }
      return client.call(action, payload, ...args);
    },
  };
}
