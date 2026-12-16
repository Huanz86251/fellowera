import { installPdfTaskWorker, readPdfCopyInput } from './pdf-copy-worker.js';
import { WatermarkGlyphError } from './watermark-art.js';
import { inspectWatermarks, prepareWatermarks } from './watermark-file.js';

installPdfTaskWorker(async (action, payload) => {
  const { bytes, status } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  if (action === 'inspect') return inspectWatermarks(bytes);
  if (action !== 'prepare') throw new Error('Unknown watermark operation.');
  try {
    return await prepareWatermarks(bytes, { ...payload, signal: new AbortController().signal });
  } catch (error) {
    if (error instanceof WatermarkGlyphError) return { status: 'missing-glyphs', diagnostic: error.message };
    throw error;
  }
});
