import { optimizePdf } from './compression.js';
import { readBlobBytes } from '../shared/io.js';

function documentRaster(port) {
  if (typeof OffscreenCanvas === 'function' || !port) return undefined;
  return (image, settings) => new Promise((resolve) => {
    port.onmessage = ({ data }) => resolve(data);
    port.onmessageerror = () => resolve(null);
    const bytes = image.bytes.slice();
    port.postMessage({ image: { ...image, bytes }, settings }, [bytes.buffer]);
  });
}

self.onmessage = async ({ data: { id, payload: { file, settings, rasterPort } } }) => {
  try {
    const report = (progress) => self.postMessage({ id, progress });
    const input = new Uint8Array(await readBlobBytes(file, (done, total) => report({ phase: 'input', done, total })));
    const value = await optimizePdf(input, settings, report, documentRaster(rasterPort));
    self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  } finally {
    rasterPort?.close();
  }
};
