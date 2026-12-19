import { convertYamlJson } from './yaml-conversion.js';

self.onmessage = ({ data: { source, from } }) => {
  try {
    self.postMessage({ output: convertYamlJson(source, from) });
  } catch (error) {
    self.postMessage({ issue: error.issue || 'format', details: error.details });
  }
};
