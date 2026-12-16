import initialize from '@embedpdf/engine-runtime-wasm32';
import { editorRuntimeBytes } from '../editor-runtime.js';
import { installPdfTaskWorker, readPdfCopyInput } from '../pdf-copy-worker.js';
import { openPageReview } from '../page-removal-safety.js';
import { loadRewritablePdf } from '../rewritable-pdf.js';
import { rewriteExistingTable } from './existing-table-file.js';
import { buildReplacement } from './replacement-file.js';
import { buildBatchReplacement } from './batch-replacement-file.js';
import { openNativePdf, readNativeGlyphBoxes, withNativePage } from './native-text-edit.js';

let runtime;
function openRuntime() {
  runtime ??= editorRuntimeBytes().then((wasmBinary) => initialize({ wasmBinary: new Uint8Array(wasmBinary) })).then((module) => {
    module._FPDF_InitLibrary();
    module._EPDF_InitThread();
    return module;
  });
  return runtime;
}

let glyphSource;
installPdfTaskWorker(async (action, payload) => {
  if (action === 'prepare-runtime') {
    await openRuntime();
    return { status: 'ready' };
  }
  if (action === 'read-glyph-boxes') {
    const native = await openRuntime();
    glyphSource ??= payload.file.arrayBuffer().then((bytes) => openNativePdf(native, bytes, payload.password));
    const source = await glyphSource;
    return { boxes: withNativePage(native, source.document, payload.page - 1, (page) => readNativeGlyphBoxes(native, page)) };
  }
  if (action === 'replace-cells') {
    const input = await readPdfCopyInput(payload);
    return input.bytes ? rewriteExistingTable(await openRuntime(), input.bytes, payload) : input;
  }
  if (action === 'replace-batch') {
    const input = await readPdfCopyInput(payload, openPageReview);
    return input.bytes ? buildBatchReplacement(await openRuntime(), input.bytes, payload) : input;
  }
  if (action !== 'replace') throw new Error('Unknown original text operation.');
  if (payload.original) {
    const review = payload.choice.paragraph ? openPageReview : loadRewritablePdf;
    const source = await review(await payload.original.arrayBuffer());
    if (source.status !== 'ready') return { status: source.status };
  }
  return buildReplacement(await openRuntime(), payload.bytes, payload);
});
