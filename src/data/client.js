import { reportAsset } from '../shared/asset-activity.js';

export function createDocumentClient() {
  return createWorkerClient(new Worker(new URL('./document.worker.js', import.meta.url), { type: 'module' }));
}

export function createWorkerClient(worker, down = 'The document worker stopped. Try reopening the file.') {
  const requests = new Map();
  let id = 0;
  let closed = false;
  const fail = (error) => {
    if (closed) return;
    closed = true;
    reportAsset(worker, null);
    worker.terminate();
    for (const request of requests.values()) request.reject(error);
    requests.clear();
  };
  worker.onmessage = ({ data }) => {
    if (closed) return;
    if (data.type === 'asset-download') return reportAsset(worker, data.progress);
    const task = requests.get(data.id);
    if (!task) return;
    if (data.progress) task.progress?.(data.progress);
    else {
      requests.delete(data.id);
      if (data.error) {
        const failure = new DOMException(data.error.message, data.error.name);
        if (data.error.issue) failure.issue = data.error.issue;
        if (data.error.details) failure.details = data.error.details;
        task.reject(failure);
      } else task.resolve(data.value);
    }
  };
  worker.onerror = () => fail(new Error(down));
  worker.onmessageerror = () => fail(new Error('The browser could not receive the document result.'));
  return {
    call(action, payload, progress, transfer = []) {
      if (closed) return Promise.reject(new DOMException('Document closed.', 'AbortError'));
      return new Promise((resolve, reject) => {
        const requestId = ++id;
        requests.set(requestId, { resolve, reject, progress });
        try { worker.postMessage({ id: requestId, action, payload }, transfer); }
        catch (error) { requests.delete(requestId); reject(error); }
      });
    },
    close() { fail(new DOMException('Document closed.', 'AbortError')); },
  };
}
