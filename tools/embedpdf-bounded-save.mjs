function writeBoundedPdf({ mem, cb, fn }, doc, limit, layer = false) {
  // FPDF_FILEWRITE is 8 bytes in WASM32. A layer save also needs two i32 outputs.
  const writer = mem.alloc(layer ? 16 : 8);
  if (!writer) throw new Error('Could not allocate a PDF snapshot writer.');
  const parts = [];
  let size = 0;
  let refused = false;
  let callback;
  try {
    callback = cb.register('iiii', (_writer, data, length) => {
      if (refused || length < 0 || length > limit - size) {
        refused = true;
        return 0;
      }
      if (length) parts.push(mem.readBytes(BigInt(data >>> 0), length));
      size += length;
      return 1;
    });
    // FPDF_FILEWRITE version 1 and a WASM32 function pointer.
    mem.poke(writer, 'i32', 1, 0);
    mem.poke(writer, 'i32', Number(callback), 4);
    let saved;
    if (layer) {
      const status = writer + 8n;
      const changed = writer + 12n;
      mem.poke(status, 'i32', -1);
      mem.poke(changed, 'i32', 1);
      saved = fn.EPDFLayer_SaveLayerArtifactEx(doc, writer, status, changed);
      if (!refused && saved && Number(mem.peek(status, 'i32')) === 0 && Number(mem.peek(changed, 'i32')) === 0) {
        // The reporting API skips unmodified layers. Keep downloadLayer's complete artifact semantics.
        if (size) throw new Error('The unmodified PDF layer wrote unexpected data.');
        mem.poke(status, 'i32', -1);
        saved = fn.EPDFLayer_SaveLayerArtifact(doc, writer, status);
      }
      saved = saved && Number(mem.peek(status, 'i32')) === 0;
    } else saved = fn.FPDF_SaveAsCopy(doc, writer, 2); // FPDF_NO_INCREMENTAL
    // PDFium can report success after its final buffered write was refused.
    if (refused) return new ArrayBuffer(0);
    if (!saved || !size) throw new Error(layer ? 'Could not prepare the PDF layer snapshot.' : 'Could not prepare the PDF form snapshot.');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes.buffer;
  } finally {
    try {
      if (callback !== undefined) cb.dispose(callback);
    } finally { mem.free(writer); }
  }
}

export function writeBoundedPdfSnapshot(runtime, doc, limit) {
  return writeBoundedPdf(runtime, doc, limit);
}

function replaceOnce(source, match, replacement, description) {
  if (source.split(match).length !== 2) throw new Error('Recheck the EmbedPDF ' + description + ' compatibility patch.');
  return source.replace(match, replacement);
}

export function forwardPdfSnapshotLimit(source) {
  const rewrite = '\t\t\tkind: "document.saveBuffer",\n\t\t\teffect: "snapshot",\n\t\t\tjobId,\n\t\t\tdocId,\n\t\t\tmode';
  const layer = '\t\t\tkind: "document.saveLayerBuffer",\n\t\t\teffect: "snapshot",\n\t\t\tjobId,\n\t\t\tdocId';
  const option = ',\n\t\t\t...(options?.snapshotByteLimit !== undefined && { snapshotByteLimit: options.snapshotByteLimit })';
  source = replaceOnce(source, rewrite, rewrite + option, 'snapshot request');
  source = replaceOnce(source, '\tdownloadLayer() {', '\tdownloadLayer(options) {', 'layer download');
  return replaceOnce(source, layer, layer + option, 'layer snapshot request');
}

function boundedHandler(tag, layer = false) {
  return `
    if (req.snapshotByteLimit !== undefined) {
      const limit = req.snapshotByteLimit;
      if (${layer ? '' : 'req.mode !== "rewrite" || '}!Number.isSafeInteger(limit) || limit < 1) {
        throw new EngineError(EngineErrorCode.InvalidArg, "invalid PDF ${layer ? 'layer' : 'form'} snapshot limit");
      }
      const bytes = this.runtime.kind === "wasm"
        ? (${writeBoundedPdf.toString()})(this.runtime, session.requireDocPtr(), limit${layer ? ', true' : ''})
        : new ArrayBuffer(0);
      return wirePack({ tag: "${tag}", bytes, size: bytes.byteLength }, [bytes]);
    }`;
}

export function handlePdfSnapshotLimit(source) {
  const rewrite = '\thandleDocumentSaveBuffer(req) {\n\t\tconst session = this.requireSession(req);\n\t\tthis.assertRewriteKeepsSignatures(session, req.mode);';
  const layer = '\thandleDocumentSaveLayerBuffer(req) {\n\t\tconst session = this.requireSession(req);\n\t\tif (session.kind !== "layer") throw new EngineError(EngineErrorCode.InvalidArg, "document has no layer to export (opened without a layer)");';
  source = replaceOnce(source, rewrite, () => rewrite + boundedHandler('document.saveBuffer'), 'bounded snapshot writer');
  return replaceOnce(source, layer, () => layer + boundedHandler('document.saveLayerBuffer', true), 'bounded layer snapshot writer');
}
