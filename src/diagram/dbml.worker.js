import { planDbmlDrawing } from './dbml-drawing.js';

self.onmessage = ({ data: { id, payload } }) => {
  const value = planDbmlDrawing(payload.source, payload.available);
  self.postMessage({ id, value });
};
