import { loadModule } from 'libpg-query';
import { planPostgresDrawing } from './postgres-drawing.js';

self.onmessage = async ({ data: { id, payload } }) => {
  try {
    await loadModule();
    self.postMessage({ id, progress: { phase: 'objects' } });
    const value = await planPostgresDrawing(payload.source, payload.available);
    self.postMessage({ id, value });
  } catch {
    self.postMessage({ id, value: { issue: { code: 'postgresEngine' } } });
  }
};
