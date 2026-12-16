import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';

const versionKey = PDFName.of('Version');

export function pdfVersion(pdf) {
  const header = /^%PDF-(\d\.\d)\r?\n/u.exec(String(pdf.context.header))?.[1];
  const declared = pdf.catalog.lookup(versionKey);
  const catalog = declared instanceof PDFName ? /^\d\.\d$/u.exec(declared.decodeText())?.[0] : undefined;
  return Math.max(Number(header ?? 0), Number(catalog ?? 0));
}

export async function loadRewritablePdf(bytes, { inspectSigned = false } = {}) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true });
  if (pdf.isEncrypted) return { status: 'encrypted' };
  const name = PDFName.of;
  const signature = pdf.context.enumerateIndirectObjects().some(([, object]) =>
    object instanceof PDFDict && object.has(name('ByteRange'))) ||
    pdf.catalog.lookup(name('Perms'))?.has?.(name('DocMDP'));
  return { status: signature ? 'signed' : 'ready', ...(inspectSigned || !signature ? { pdf } : {}) };
}

export function saveRewritablePdf(pdf, { minimumVersion = 0, useObjectStreams = true } = {}) {
  const name = PDFName.of;
  const version = Math.max(pdfVersion(pdf), minimumVersion);
  // PDF-lib writers emit a 1.7 header. Preserve a newer effective version in the catalog.
  if (version > 1.7) pdf.catalog.set(versionKey, name(version.toFixed(1)));
  // A full rewrite changes the byte offsets recorded by the linearization dictionary.
  for (const [ref, object] of pdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.has(name('Linearized')) && object.has(name('L')) && object.has(name('H'))) {
      pdf.context.delete(ref);
    }
  }
  return pdf.save({ useObjectStreams, updateFieldAppearances: false, addDefaultPage: false });
}
