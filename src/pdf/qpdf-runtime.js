export function qpdfRuntimeUrl() {
  return new URL('engines/pdf-security/qpdf.wasm', document.baseURI).href;
}
