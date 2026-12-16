import initialize from '@embedpdf/engine-runtime-wasm32';
import { editorRuntimeBytes } from './editor-runtime.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';
import { detectPrintedWebLinks } from './printed-web-links.js';

installPdfTaskWorker(async (action, payload) => {
  if (action !== 'inspect') throw new Error('Unknown PDF address review operation.');
  let runtime;
  try {
    return await detectPrintedWebLinks(payload, async () => {
      runtime = await editorRuntimeBytes().then((wasmBinary) => initialize({ wasmBinary: new Uint8Array(wasmBinary) }));
      runtime._FPDF_InitLibrary();
      runtime._EPDF_InitThread();
      return runtime;
    });
  } finally {
    if (runtime) {
      runtime._EPDF_ShutdownThread();
      runtime._FPDF_DestroyLibrary();
    }
  }
});
