import { activeAsset, watchAssetActivity } from '../shared/asset-activity.js';
import { loadRewritablePdf } from './rewritable-pdf.js';

export const pdfCopyByteLimit = 128 * 1024 * 1024;

export async function readPdfCopyInput({ file, original }, inspectOriginal = loadRewritablePdf) {
  if (Math.max(file.size, original?.size ?? 0) > pdfCopyByteLimit) return { status: 'too-large' };
  if (original && original !== file) {
    const source = await inspectOriginal(await original.arrayBuffer());
    if (source.status !== 'ready') return { status: source.status };
  }
  return { status: 'ready', bytes: await file.arrayBuffer() };
}

export function installPdfTaskWorker(run) {
  watchAssetActivity(() => self.postMessage({ type: 'asset-download', progress: activeAsset()?.progress }));
  self.onmessage = async ({ data: { id, action, payload } }) => {
    try {
      const value = await run(action, payload, (progress) => self.postMessage({ id, progress }));
      self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
    } catch (issue) {
      self.postMessage({ id, error: { name: issue.name, message: issue.message } });
    }
  };
}

export function installPdfCopyWorker(inspect, build) {
  let bytes;
  let protection;
  installPdfTaskWorker(async (action, payload, report) => {
    if (action === 'inspect') {
      bytes = undefined;
      protection = undefined;
      const input = await readPdfCopyInput(payload);
      bytes = input.bytes;
      const value = bytes ? await inspect(bytes, payload) : input;
      protection = value.status;
      return value;
    }
    if (action !== 'fix') throw new Error('Unknown PDF delivery operation.');
    if (!bytes || protection !== 'ready') throw new Error('This PDF cannot be rewritten.');
    return build(bytes, payload, report);
  });
}
