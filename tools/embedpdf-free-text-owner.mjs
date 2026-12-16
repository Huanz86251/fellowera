function annotationObjectNumber(fn, document, page, slot) {
  const annotation = fn.EPDFPage_GetAnnotRaw(document, page, slot);
  if (!annotation) return null;
  try { return fn.EPDFAnnot_GetObjectNumber(annotation); }
  finally { fn.FPDFPage_CloseAnnot(annotation); }
}

function hasUniqueFreeTextOwner(runtime, session, pageIndex, index, signal) {
  const { fn } = runtime;
  const document = session.requireDocPtr();
  const annotation = fn.EPDFPage_GetAnnotRaw(document, pageIndex, index);
  if (!annotation) return false;
  try {
    const objectNumber = fn.EPDFAnnot_GetObjectNumber(annotation);
    if (objectNumber > 0) {
      const slots = fn.EPDFPage_GetAnnotCountRaw(document, pageIndex);
      if (slots <= index) return false;
      for (let slot = index + 1; slot < slots; slot++) {
        if (annotationObjectNumber(fn, document, pageIndex, slot) === objectNumber) return false;
      }
    }
    const pageCount = fn.FPDF_GetPageCount(document);
    if (pageIndex >= pageCount) return false;
    for (let page = 0; page < pageCount; page++) {
      signal.throwIfAborted();
      if (page === pageIndex) continue;
      const slots = fn.EPDFPage_GetAnnotCountRaw(document, page);
      if (slots < 0) return false;
      if (objectNumber > 0) {
        if (slots && fn.EPDFPage_GetAnnotIndexByObjectNumberRaw(document, page, objectNumber) >= 0) return false;
        continue;
      }
      // An inline object can be shared through the same indirect Annots array.
      // Only an inline entry at the same slot can be that exact dictionary.
      if (index >= slots || annotationObjectNumber(fn, document, page, index) !== 0) continue;
      const peerPage = fn.FPDF_LoadPage(document, page);
      if (!peerPage) return false;
      try { if (fn.FPDFPage_GetAnnotIndex(peerPage, annotation) >= 0) return false; }
      finally { fn.FPDF_ClosePage(peerPage); }
    }
    return true;
  } finally { fn.FPDFPage_CloseAnnot(annotation); }
}

export function guardFreeTextOwner(source) {
  const entry = 'function updateAnnotation(ctx, op, opIndex) {';
  const update = '\treturn writeUpdate$2(ctx, op.ref, op.patch, "annotations.update", op.resources);';
  if (source.split(entry).length !== 2 || source.split(update).length !== 2) {
    throw new Error('Recheck the EmbedPDF FreeText ownership check.');
  }
  return source.replace(entry, () => `${annotationObjectNumber}\n${hasUniqueFreeTextOwner}\n${entry}`)
    .replace(update, () => `\tif (current.subtype === "free-text") {
    const { pageIndex, index } = resolveAnnotIndexRaw(ctx.runtime, ctx.session, op.ref);
    if (!hasUniqueFreeTextOwner(ctx.runtime, ctx.session, pageIndex, index, ctx.signal)) {
      throw new EngineError(EngineErrorCode.InvalidArg, "The text box does not have one verified owner.", { details: { field: "freeTextOwner" } });
    }
  }
${update}`);
}
