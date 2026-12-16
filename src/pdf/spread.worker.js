import initialize from '@embedpdf/engine-runtime-wasm32';
import { editorRuntimeBytes } from './editor-runtime.js';
import { installPdfCopyWorker } from './pdf-copy-worker.js';
import { inspectSpreadFile, prepareSpreadFile } from './spread-file.js';

let runtime;
installPdfCopyWorker(inspectSpreadFile, async (bytes, settings, report) => {
  runtime ??= editorRuntimeBytes().then((wasmBinary) => initialize({ wasmBinary: new Uint8Array(wasmBinary) })).then((module) => {
    module._FPDF_InitLibrary();
    module._EPDF_InitThread();
    return module;
  });
  return prepareSpreadFile(await runtime, bytes, settings, report);
});
