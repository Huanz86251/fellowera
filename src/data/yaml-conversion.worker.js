import { convertYamlJson } from './yaml-conversion.js';

self.onmessage = ({ data: { source, from } }) => {
  try {
    const notices = new Set();
    const output = convertYamlJson(source, from, notices);
    self.postMessage({ output, notices: [...notices] });
  } catch (error) {
    self.postMessage({ issue: error.issue || 'format', details: error.details });
  }
};
