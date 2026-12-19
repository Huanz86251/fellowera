import { planDbmlDrawing } from './dbml-drawing.js';

self.onmessage = ({ data: { id, payload } }) => {
  self.postMessage({ id, progress: { phase: 'objects' } });
  const value = planDbmlDrawing(payload.source, payload.available);
  self.postMessage({ id, value });
};
