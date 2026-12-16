import { PhotoPdfWriter } from './photo-pdf.js';

let writer;
self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    let value;
    if (action === 'begin') { writer = await PhotoPdfWriter.create(payload.options, payload.title, payload.base); value = true; }
    else if (!writer) throw new Error('Start a photo document first.');
    else if (action === 'append') value = await writer.append(payload);
    else if (action === 'finish') { value = await writer.finish(); writer = null; }
    else throw new Error('Unknown photo document request.');
    self.postMessage({ id, value });
  } catch (error) { self.postMessage({ id, error: { name: error.name, message: error.message } }); }
};
