import wasmUrl from '@embedpdf/engine-runtime-wasm32/embedpdf.wasm?url&no-inline';
import { editorRuntimeLoader } from './editor-runtime-loader.js';

export const { fetchEditorRuntime, preloadEditorRuntime } = editorRuntimeLoader(wasmUrl,
  import.meta.env?.PROD && typeof DecompressionStream === 'function');

export async function editorRuntimeBytes() {
  const response = await fetchEditorRuntime();
  if (!response.ok) throw new Error('The local PDF editing engine could not be loaded.');
  return response.arrayBuffer();
}
