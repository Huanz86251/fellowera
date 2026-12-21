import { createWorkerClient } from '../data/client.js';
import { isPhotoInput, photoInputAccept } from './edit/photo-settings.js';

export const photoPdfInputAccept = photoInputAccept + ',image/tiff,.tif,.tiff';
export const isTiff = file => file.type === 'image/tiff' || /\.tiff?$/iu.test(file.name);
export const isPhotoPdfInput = file => isTiff(file) || isPhotoInput(file);

export async function readTiff(file, remaining, budget, signal, progress) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./tiff-pages.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  const deadline = setTimeout(stop, 120_000);
  try { return await worker.call('read', { file, remaining, budget }, progress); }
  finally { clearTimeout(deadline); signal.removeEventListener('abort', stop); stop(); }
}
