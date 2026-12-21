import { createWorksheetWorkerClient } from './locale-client.js';

export function createSheetPreviewClient() {
  return createWorksheetWorkerClient(new Worker(new URL('./sheet-preview.worker.js', import.meta.url), { type: 'module' }));
}

export async function withSheetPreview(asset, signal, read) {
  signal.throwIfAborted();
  const file = asset.blob instanceof File ? asset.blob : new File([asset.blob], asset.name, { type: asset.blob.type });
  const client = createSheetPreviewClient();
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const sheets = await client.call('open', { file });
    signal.throwIfAborted();
    return await read(client, sheets);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
