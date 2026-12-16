import { editStructure } from './structure.js';

self.onmessage = async ({ data: { id, payload } }) => {
  try {
    const value = await editStructure(payload.bytes, payload.command, payload.pageIndex, payload.box);
    self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
  } catch (error) { self.postMessage({ id, error: { name: error.name, message: error.message } }); }
};
